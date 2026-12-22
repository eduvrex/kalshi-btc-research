'use strict';

// Runs the six primary tests on one period. Betas, scales and volume cut-offs are fitted on the development
// period, saved to frozen.json, and reused unchanged on the other periods.
//
// Usage: node src/research/cross-crypto/run.js <coverage|development|confirmation|replication>

const fs = require('fs');
const path = require('path');
const { COINS, readRows } = require('./fetch');
const { loadData, midAt, MINUTE } = require('./data');
const { runPrimary } = require('./tests');

const PERIODS = {
  development: { from: '2026-11-02', to: '2026-12-01' },
  confirmation: { from: '2026-12-01', to: '2026-12-22' },
  replication: { from: '2026-10-23', to: '2026-11-02' }
};
const FROZEN = path.join(__dirname, 'frozen.json');

// Kalshi's bulk quotes start on 24 October. Older ones come from the archive, for likely stragglers only, so the
// primary tests must not see them.
const BULK_QUOTES = Date.parse('2026-10-24T00:00:00Z') / 1000;

function loadPeriod(name) {
  const data = loadData(PERIODS[name]);
  for (const w of data.windows) {
    if (w.close < BULK_QUOTES) for (const m of w.coins) if (m) Object.assign(m, { bid: [], ask: [], volume: [] });
  }
  return data;
}

function runPeriod(name, options) {
  const data = loadPeriod(name);
  const frozen = name === 'development' ? null : JSON.parse(fs.readFileSync(FROZEN, 'utf8'));
  return { data, ...runPrimary(data, frozen, options) };
}

// Looks only at whether data is present and consistent, never at outcomes against prices.
function coverage() {
  for (const [name, { from, to }] of Object.entries(PERIODS)) {
    const data = loadPeriod(name);
    const expected = (Date.parse(to) - Date.parse(from)) / 900000;
    console.log(`\n${name}: ${data.windows.length} of ${expected} windows`);
    COINS.forEach((coin, i) => {
      const markets = data.windows.map((w) => w.coins[i]).filter(Boolean);
      const quoted = (left) => ((100 * markets.filter((m) => midAt(m, left) !== null).length) / (markets.length || 1)).toFixed(1);
      const quiet = data.spot[i].volume.filter((v) => v === 0).length / data.spot[i].volume.length;
      const missing = data.spot[i].price.filter((v) => Number.isNaN(v)).length;
      console.log(`  ${coin.padEnd(5)} ${String(markets.length).padStart(5)} markets | sane quote at 3 min ${quoted(3)}%, at 1 min ${quoted(1)}% | Coinbase minutes with no trade ${(quiet * 100).toFixed(1)}%, missing ${missing}`);
    });
  }
  console.log('\nOfficial data against itself and against Coinbase:');
  const all = loadData({ from: PERIODS.replication.from, to: PERIODS.confirmation.to });
  COINS.forEach((coin, i) => {
    const rows = readRows(`markets-${coin}.csv`).map((r) => ({ close: +r[2], strike: +r[3], settle: +r[4], yes: +r[5] })).filter((r) => r.strike > 0 && r.settle > 0);
    const bySettle = new Map(rows.map((r) => [r.close, r]));
    let [chain, chained, rule, side, sided] = [0, 0, 0, 0, 0];
    for (const r of rows) {
      const before = bySettle.get(r.close - 900);
      if (before) { chained++; if (Math.abs(before.settle / r.strike - 1) < 2e-5) chain++; }
      if ((r.settle >= r.strike) === (r.yes === 1)) rule++;
      const m = r.close / MINUTE - all.start;
      const [a, b] = [all.spot[i].price[m - 1], all.spot[i].price[m - 16]];
      if (m > 16 && m < all.spot[i].price.length && Number.isFinite(a) && Number.isFinite(b) && Math.abs(Math.log(r.settle / r.strike)) > 5e-4) { sided++; if ((a > b) === (r.yes === 1)) side++; }
    }
    const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : 'n/a');
    console.log(`  ${coin.padEnd(5)} strike = previous settlement ${pct(chain, chained)} | result follows the rule ${pct(rule, rows.length)} | Coinbase moved the same way ${pct(side, sided)}`);
  });
}

const show = (r, digits = 3) => (r ? `${r.value.toFixed(digits)}  [${r.low.toFixed(digits)}, ${r.high.toFixed(digits)}]  fair ${r.expected}  adjusted p ${r.adjusted < 0.0001 ? '<0.0001' : r.adjusted.toFixed(4)}  could detect ${r.detectable.toFixed(digits)}` : 'not enough data');

function main() {
  const name = process.argv[2];
  if (name === 'coverage') return coverage();
  if (!PERIODS[name]) {
    console.error('usage: node src/research/cross-crypto/run.js <coverage|development|confirmation|replication>');
    process.exit(1);
  }
  const { results: r, frozen, data } = runPeriod(name);
  if (name === 'development') fs.writeFileSync(FROZEN, `${JSON.stringify(frozen, null, 1)}\n`);
  console.log(`\n${name}: ${PERIODS[name].from} to ${PERIODS[name].to}, ${data.windows.length} windows\n`);
  console.log(`P1 linked outcomes         ${show(r.P1)}`);
  console.log(`   all nine the same way   ${(r.P1.allSame * 100).toFixed(1)}% of windows, ${(r.P1.allSameIfUnrelated * 100).toFixed(1)}% if unrelated`);
  console.log(`P2 lone flips / priced     ${show(r.P2)}`);
  console.log(`   ${r.P2.flips} flips, ${r.P2.priced.toFixed(0)} priced, ${r.P2.markets} set-ups`);
  console.log(`P3 extra fade after close  ${show(r.P3)}`);
  console.log(`   final minute gives back ${(r.P3.finalMinute * 100).toFixed(1)}%, ordinary minutes ${(r.P3.ordinaryMinutes * 100).toFixed(1)}%, ${r.P3.markets} undecided markets`);
  console.log(`P4 surprise, after - work  ${show(r.P4)}\n   after hours ${r.P4.first.toFixed(3)}, business hours ${r.P4.second.toFixed(3)}`);
  console.log(`P5 surprise, thin - busy   ${show(r.P5)}\n   thin ${r.P5.first.toFixed(3)}, busy ${r.P5.second.toFixed(3)}`);
  console.log(`P6 ease of moving, ratio   ${show(r.P6)}\n   ${r.P6.coins.map((c) => `${c.coin} ${c.ratio.toFixed(2)}`).join(', ')}\n`);
  return null;
}

module.exports = { PERIODS, runPeriod, loadPeriod };

if (require.main === module) main();
