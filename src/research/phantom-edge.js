'use strict';

// Can a perfectly fair market show an edge? Yes, if you measure it wrong.
//
// The calibration study found that BTC contracts quoted at 15 cents or less with
// 2 to 5 minutes left resolved YES 6.7% of the time against an average quote of
// 4.8 cents: z = 4.7, one observation per market. The fill-level backtest found
// nothing (reports/dip-backtest-2026-08-28.md). This script shows why, without
// any market data.
//
// It simulates 15-minute markets in which every price IS the true probability, so
// no rule can have an edge before costs. Then it runs the study's own code on them:
//   1. the average quote over the dip, one unit per market (src/lib/stats.js)
//   2. the midpoint at the first dip quote                  (src/lib/dip-rule.js)
//   3. the next minute's ask plus the exchange's exact fee  (src/lib/dip-rule.js)
// Test 1 reports a significant edge that cannot exist. Tests 2 and 3 don't.
//
// Why: once a contract dips, it either recovers past 15 cents and leaves the
// sample, or keeps falling and stays in. The average keeps only the falling
// quotes, so it is lower than any price a trader was first offered.
//
// No database, network or npm install needed.
// Usage: node src/research/phantom-edge.js [markets that dip = 2830] [repeats = 500] [seed = 1]

const { summarise, clusteredCell, normalCdf } = require('../lib/stats');
const { dipTradeForMarket, summariseTrades, DIP_MID, MIN_LEFT, MAX_LEFT } = require('../lib/dip-rule');

const MINUTES = 15;
const HALF_SPREAD = 0.005; // half of a one-cent spread

// What the real KXBTC15M markets showed, from the two published reports.
const REAL = { markets: 2830, averageQuote: 0.048, firstQuote: 0.068, costAtFill: 0.074, won: 0.067, z: 4.66 };

// Small seeded generator (mulberry32), so every run can be reproduced.
function makeRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(random) {
  return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}

// One market as 1-minute candles, in the shape dipTradeForMarket expects. The
// index is a random walk; YES pays if it ends above where it started. With w the
// move so far and n minutes left, the true probability of YES is Phi(w / sqrt(n)),
// and that is the quoted mid. A minute's opening quote is the previous close.
function simulateMarket(random) {
  const rows = [];
  let move = 0;
  let previousAsk = 0.5 + HALF_SPREAD;
  for (let minute = 1; minute < MINUTES; minute++) {
    move += gaussian(random);
    const fair = normalCdf(move / Math.sqrt(MINUTES - minute));
    const half = Math.min(HALF_SPREAD, fair, 1 - fair); // keeps the mid exactly fair near 0 and 1
    rows.push({ mins_left: MINUTES - minute, bid_close: fair - half, ask_close: fair + half, ask_open: previousAsk, pe: minute * 60 });
    previousAsk = fair + half;
  }
  move += gaussian(random);
  const y = move > 0 ? 1 : 0;
  for (const row of rows) row.y = y;
  return rows;
}

// Simulates markets until `target` of them have dipped, then scores them both ways.
function runExperiment(target, random) {
  const quotes = [];
  const first = [];
  const filled = [];
  let simulated = 0;
  while (first.length < target) {
    const rows = simulateMarket(random);
    simulated += 1;
    const trade = dipTradeForMarket(rows);
    if (!trade) continue;
    first.push(trade.frictionless);
    if (trade.filled) filled.push(trade.filled);
    for (const row of rows) {
      const mid = (row.bid_close + row.ask_close) / 2;
      if (row.mins_left < MIN_LEFT || row.mins_left > MAX_LEFT || mid > DIP_MID || !(row.ask_close > row.bid_close)) continue;
      quotes.push({ market: simulated, mid, ask: row.ask_close, bid: row.bid_close, y: row.y });
    }
  }
  return { simulated, average: summarise(clusteredCell(quotes)), first: summariseTrades(first), filled: summariseTrades(filled) };
}

// Runs the experiment many times and counts how often each test claims an edge.
function repeatExperiment(target, repeats, random) {
  const runs = Array.from({ length: repeats }, () => runExperiment(target, random));
  const mean = (pick) => runs.reduce((sum, run) => sum + pick(run), 0) / repeats;
  const share = (test) => runs.filter(test).length / repeats;
  return {
    runs,
    averageQuote: mean((run) => run.average.meanMid),
    firstQuote: mean((run) => run.first.meanCost),
    costAtFill: mean((run) => run.filled.meanCost),
    won: mean((run) => run.first.winRate),
    averageZ: mean((run) => run.average.z),
    averageClaimsEdge: share((run) => run.average.z > 1.96),
    firstClaimsEdge: share((run) => run.first.tstat > 1.96),
    filledClaimsEdge: share((run) => run.filled.tstat > 1.96)
  };
}

function main() {
  const [target, repeats, seed] = [2830, 500, 1].map((fallback, i) => {
    const given = process.argv[2 + i];
    if (given === undefined) return fallback;
    const value = Number(given);
    if (!Number.isInteger(value) || value < (i === 2 ? 0 : 1)) {
      console.error('usage: node src/research/phantom-edge.js [markets that dip] [repeats] [seed]   (whole numbers)');
      process.exit(1);
    }
    return value;
  });

  const sim = repeatExperiment(target, repeats, makeRandom(seed));
  const cents = (v) => `${(v * 100).toFixed(1)}¢`.padStart(6);
  const percent = (v) => `${(v * 100).toFixed(1)}%`.padStart(6);
  const row = (label, simulated, real) => console.log(`${label.padEnd(44)}${simulated.padStart(12)}${real.padStart(12)}`);

  console.log(`\nMarkets that dipped to 15¢ or less with ${MIN_LEFT}-${MAX_LEFT} minutes left`);
  console.log(`Simulated: ${repeats} datasets of ${target} markets where every price is exactly fair. Real: ${REAL.markets} Kalshi BTC markets.\n`);
  row('', 'simulated', 'real');
  row('Resolved YES', percent(sim.won), percent(REAL.won));
  row('Average quote during the dip', cents(sim.averageQuote), cents(REAL.averageQuote));
  row('Midpoint at the first dip quote', cents(sim.firstQuote), cents(REAL.firstQuote));
  row('Next ask plus fee', cents(sim.costAtFill), cents(REAL.costAtFill));
  row('Edge against the average quote (z)', sim.averageZ.toFixed(1), REAL.z.toFixed(1));

  console.log('\nHow often each test claims an edge in a market that cannot have one:');
  console.log(`  average quote        ${percent(sim.averageClaimsEdge)}`);
  console.log(`  first quote          ${percent(sim.firstClaimsEdge)}   (2.5% expected by chance)`);
  console.log(`  next ask plus fee    ${percent(sim.filledClaimsEdge)}\n`);
}

module.exports = { makeRandom, simulateMarket, runExperiment, repeatExperiment, REAL, MINUTES };

if (require.main === module) main();
