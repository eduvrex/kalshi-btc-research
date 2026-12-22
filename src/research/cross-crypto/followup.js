'use strict';

// The follow-up tests from PLAN.md: F1 (finishing just across the line), F2 (spikes that fade) and F3
// (overpaying for the straggler), plus the descriptive comparison of hours.
// Usage: node src/research/cross-crypto/followup.js [confirm]
//   confirm   runs F3 once on 1 September to 1 November, after fetch.js archive has finished

const fs = require('fs');
const path = require('path');
const { feePerContract } = require('../../lib/fees');
const T = require('./tests');
const { loadData, loadSettlements, midAt } = require('./data');
const { loadPeriod } = require('./run');

const FROZEN = path.join(__dirname, 'frozen.json');

// The undecided coin while the others agree: did it finish with them as often as its price said?
function stragglers(sets, keep = () => true) {
  const totals = T.dayTotals(4);
  for (const { data, own } of sets) {
    for (const w of data.windows) {
      const mids = w.coins.map((m) => midAt(m, T.DECISION));
      mids.forEach((mid, i) => {
        if (mid === null || !(mid > 1 - T.CLEAR && mid < T.CLEAR) || !keep(w, i, own)) return;
        const up = mids.filter((m, j) => j !== i && m !== null && m >= T.CLEAR).length;
        const down = mids.filter((m, j) => j !== i && m !== null && m <= 1 - T.CLEAR).length;
        if (Math.max(up, down) < T.AGREE) return;
        const joined = up > down ? w.coins[i].yes : 1 - w.coins[i].yes;
        const half = (w.coins[i].ask[T.DECISION] - w.coins[i].bid[T.DECISION]) / 2;
        const cost = half + feePerContract(mid + half);
        totals.add(w.day, [1, joined, up > down ? mid : 1 - mid, cost]);
      });
    }
  }
  const result = T.estimate(totals, (s) => (s[1] - s[2]) / s[0], 0);
  const all = [...totals.days.values()].reduce((s, d) => s.map((v, i) => v + d[i]), [0, 0, 0, 0]);
  return result && { ...result, markets: all[0], joined: all[1] / all[0], price: all[2] / all[0], cost: all[3] / all[0] };
}

function describeHours(sets) {
  const median = (list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];
  return Object.fromEntries([['after hours', false], ['business hours', true]].map(([label, business]) => {
    const [volume, spread] = [[], []];
    let [setups, flips, priced] = [0, 0, 0];
    for (const { data } of sets) {
      for (const w of data.windows) {
        if (w.business !== business) continue;
        w.coins.forEach((m, i) => {
          if (!m || i === 0) return; // Bitcoin trades about 30 times more than the rest
          volume.push(T.tradedBy(m, 0));
          if (midAt(m, 3) !== null) spread.push(m.ask[3] - m.bid[3]);
        });
      }
      for (const s of T.lateSetups(data)) if (s.business === business) { setups++; flips += s.flipped ? 1 : 0; priced += 1 - s.price; }
    }
    return [label, { volume: median(volume), spread: median(spread), flipRate: flips / setups, pricedRate: priced / setups, setups }];
  }));
}

function followup() {
  const data = loadSettlements({ from: '2026-07-01', to: '2026-12-22' });
  const margins = T.alignedMargins(data);
  const split = Date.parse('2026-10-01T00:00:00Z') / 1000;
  const pick = (keep) => T.acrossTheLine(margins.filter(keep));
  const line = {
    'all markets': T.acrossTheLine(margins),
    'narrower band (0.1)': T.acrossTheLine(margins, { width: 0.1 }),
    'July to September': pick((m) => m.close <= split),
    'October to December': pick((m) => m.close > split),
    'after hours': pick((m) => !m.business),
    'business hours': pick((m) => m.business)
  };
  data.coins.forEach((coin, i) => { line[`only ${coin}`] = pick((m) => m.coin === i); });

  const frozen = JSON.parse(fs.readFileSync(FROZEN, 'utf8'));
  const sets = ['development', 'confirmation'].map((name) => {
    const d = loadPeriod(name);
    return { data: d, own: T.ownMoves(d, frozen.model) };
  });
  const only = (keep) => sets.map((s) => ({ ...s, data: { ...s.data, windows: s.data.windows.filter(keep) } }));
  const spikes = {
    'both periods': T.fadingSpikes(sets),
    November: T.fadingSpikes([sets[0]]),
    December: T.fadingSpikes([sets[1]]),
    'after hours': T.fadingSpikes(only((w) => !w.business)),
    'business hours': T.fadingSpikes(only((w) => w.business)),
    '3 standard deviations': T.fadingSpikes(sets, { size: 3 }),
    '6 standard deviations': T.fadingSpikes(sets, { size: 6 })
  };
  const thin = (w, i) => T.isThin(w.coins[i], frozen.cuts[i]);
  const straggler = {
    'both periods': stragglers(sets),
    November: stragglers([sets[0]]),
    December: stragglers([sets[1]]),
    'after hours': stragglers(sets, (w) => !w.business),
    'business hours': stragglers(sets, (w) => w.business),
    'thin windows': stragglers(sets, thin)
  };
  return { line, spikes, straggler, hours: describeHours(sets) };
}

// The one confirmation run of F3, on quotes nobody had looked at.
const unseen = () => ({ data: loadData({ from: '2026-09-01', to: '2026-11-02' }) });
const confirmStraggler = () => stragglers([unseen()]);

// All four months. Not planned, and half of it is the data that suggested the test, so it confirms nothing.
const combinedStraggler = () => stragglers([unseen(), ...['development', 'confirmation'].map((name) => ({ data: loadPeriod(name) }))]);

module.exports = { followup, confirmStraggler, combinedStraggler, stragglers };

function main() {
  const show = (label, r, extra) => console.log(`  ${label.padEnd(24)} ${r.value.toFixed(3).padStart(7)}  [${r.low.toFixed(3)}, ${r.high.toFixed(3)}]  z ${r.z.toFixed(1).padStart(5)}  could detect ${r.detectable.toFixed(3)}  ${extra}`);
  if (process.argv[2] === 'confirm') {
    console.log('\nF3 on unseen data, 1 September to 1 November (fair = 0, thesis = negative)');
    for (const [label, r] of [['confirmation', confirmStraggler()], ['all months, not planned', combinedStraggler()]]) {
      show(label, r, `joined ${(r.joined * 100).toFixed(1)}%, priced ${(r.price * 100).toFixed(1)}%, ${r.markets} markets, ${r.days} days`);
    }
    return;
  }
  const { line, spikes, straggler, hours } = followup();
  console.log('\nF1 finishing just across the line (fair = 0, thesis = negative)');
  for (const [label, r] of Object.entries(line)) show(label, r, `right side ${r.right}, wrong side ${r.wrong}, ${r.markets} markets`);
  console.log('\nF2 fading spikes, final minute over ordinary minutes (fair = 1, thesis = above 1)');
  for (const [label, r] of Object.entries(spikes)) show(label, r, `${r.spikes} in ${r.minutes} final minutes, ${r.ordinarySpikes} in ${r.ordinaryMinutes} ordinary`);
  console.log('\nF3 the undecided coin joins the group, minus its price (fair = 0, thesis = negative)');
  for (const [label, r] of Object.entries(straggler)) show(label, r, `joined ${(r.joined * 100).toFixed(1)}%, priced ${(r.price * 100).toFixed(1)}%, ${r.markets} markets`);
  console.log('\nHours compared (medians per market, without Bitcoin)');
  for (const [label, h] of Object.entries(hours)) console.log(`  ${label.padEnd(16)} ${Math.round(h.volume)} contracts, spread ${(h.spread * 100).toFixed(1)} cents, lone flips ${(h.flipRate * 100).toFixed(2)}% of ${h.setups} set-ups (priced ${(h.pricedRate * 100).toFixed(2)}%)`);
}

if (require.main === module) main();
