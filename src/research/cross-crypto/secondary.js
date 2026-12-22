'use strict';

// The secondary checks listed in PLAN.md, on one or more periods pooled together.
// Usage: node src/research/cross-crypto/secondary.js [development,confirmation]

const fs = require('fs');
const path = require('path');
const T = require('./tests');
const { midAt } = require('./data');
const { loadPeriod, PERIODS } = require('./run');

const FROZEN = path.join(__dirname, 'frozen.json');

// Joins results from separate periods: each check gets a list of { data, own } and returns one estimate.
function pooledFlips(sets, options, keep = () => true) {
  return T.flipRatio(sets.flatMap(({ data }) => T.lateSetups(data, options).filter((s) => keep(s, data))), options);
}

function volumeBeforeFlips(sets) {
  // Contracts traded in the two minutes before the decision quote, relative to earlier trading in the same
  // market. Lone flips against markets of the same coin and 2-cent price band that did not flip.
  const bands = new Map();
  for (const { data } of sets) {
    for (const s of T.lateSetups(data)) {
      const market = data.windows[s.index].coins[s.coin];
      const before = (market.volume[4] || 0) + (market.volume[3] || 0);
      const share = Math.log((before + 1) / (T.tradedBy(market, 5) + 1));
      const key = `${s.coin}|${Math.floor(s.price * 50)}`;
      if (!bands.has(key)) bands.set(key, { flip: [], held: [] });
      bands.get(key)[s.flipped ? 'flip' : 'held'].push([s.day, share]);
    }
  }
  const totals = T.dayTotals(2);
  for (const { flip, held } of bands.values()) {
    if (!flip.length || held.length < 5) continue;
    const mean = held.reduce((sum, [, v]) => sum + v, 0) / held.length;
    for (const [day, v] of flip) totals.add(day, [v - mean, 1]);
  }
  return T.estimate(totals, (s) => s[0] / s[1], 0);
}

function pooledFade(sets, options) {
  // Resamples days across periods by joining their per-day totals through one combined data view.
  const parts = sets.map(({ data, own }) => T.pushAndFadeTotals(data, own, options));
  return T.fadeFromTotals(parts, options);
}

function secondary(names) {
  const frozen = JSON.parse(fs.readFileSync(FROZEN, 'utf8'));
  const sets = names.map((name) => {
    const data = loadPeriod(name);
    return { data, own: T.ownMoves(data, frozen.model) };
  });
  const coins = sets[0].data.coins;
  const market = (s, data) => data.windows[s.index].coins[s.coin];
  const flips = {
    'all set-ups': pooledFlips(sets, {}),
    'after hours': pooledFlips(sets, {}, (s) => !s.business),
    'business hours': pooledFlips(sets, {}, (s) => s.business),
    'thin windows': pooledFlips(sets, {}, (s, d) => T.isThin(market(s, d), frozen.cuts[s.coin])),
    'busy windows': pooledFlips(sets, {}, (s, d) => T.isBusy(market(s, d), frozen.cuts[s.coin])),
    'thin and after hours': pooledFlips(sets, {}, (s, d) => !s.business && T.isThin(market(s, d), frozen.cuts[s.coin])),
    'others do not agree': pooledFlips(sets, { agree: false }),
    'at 5 minutes left': pooledFlips(sets, { left: 5 }),
    'at 4 minutes left': pooledFlips(sets, { left: 4 }),
    'at 2 minutes left': pooledFlips(sets, { left: 2 }),
    'at 1 minute left': pooledFlips(sets, { left: 1 }),
    'cut-off 60 cents': pooledFlips(sets, { clear: 0.6 }),
    'cut-off 80 cents': pooledFlips(sets, { clear: 0.8 }),
    'cut-off 90 cents': pooledFlips(sets, { clear: 0.9 })
  };
  coins.forEach((coin, i) => { flips[`only ${coin}`] = pooledFlips(sets, {}, (s) => s.coin === i); });
  coins.forEach((coin, i) => { flips[`without ${coin}`] = pooledFlips(sets, { skip: i }); });

  const fades = {
    'all undecided': pooledFade(sets, {}),
    'after hours': pooledFade(sets, { keep: (w) => !w.business }),
    'business hours': pooledFade(sets, { keep: (w) => w.business }),
    'thin windows': pooledFade(sets, { keep: (w, i) => T.isThin(w.coins[i], frozen.cuts[i]) }),
    'busy windows': pooledFade(sets, { keep: (w, i) => T.isBusy(w.coins[i], frozen.cuts[i]) }),
    'already decided (under 5 or over 95 cents)': pooledFade(sets, { keep: (w, i) => { const m = midAt(w.coins[i], 1); return m < 0.05 || m > 0.95; }, undecided: [0, 1] })
  };
  coins.slice(1).forEach((coin, k) => { fades[`only ${coin}`] = pooledFade(sets, { keep: (w, i) => i === k + 1 }); });
  return { flips, fades, volume: volumeBeforeFlips(sets) };
}

module.exports = { secondary };

if (require.main === module) {
  const names = (process.argv[2] || 'development').split(',');
  if (names.some((n) => !PERIODS[n])) {
    console.error('usage: node src/research/cross-crypto/secondary.js [development,confirmation,replication]');
    process.exit(1);
  }
  const { flips, fades, volume } = secondary(names);
  const line = (label, r, extra) => console.log(`  ${label.padEnd(44)} ${r ? `${r.value.toFixed(3).padStart(7)}  [${r.low.toFixed(3)}, ${r.high.toFixed(3)}]  z ${r.z.toFixed(1).padStart(5)}  ${extra(r)}` : 'not enough data'}`);
  console.log(`\n${names.join(' + ')}\n\nLone flips over priced flips (fair = 1)`);
  for (const [label, r] of Object.entries(flips)) line(label, r, (x) => `${x.flips} flips, ${x.priced.toFixed(0)} priced`);
  console.log('\nExtra fade of the final-minute move (fair = 0)');
  for (const [label, r] of Object.entries(fades)) line(label, r, (x) => `${x.markets} markets`);
  console.log('\nTrading before a lone flip, log ratio to same-price markets that held (fair = 0)');
  line('minutes 4 and 3 against earlier trading', volume, () => '');
}
