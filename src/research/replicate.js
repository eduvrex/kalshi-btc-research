'use strict';

// Reruns the original Bitcoin finding (reports/calibration-2026-08-28.md and dip-backtest-2026-08-28.md) on
// windows after that sample ended, with the study's own bucketing, dip rule and statistics.
//
// Added on 27 December 2026. It was not planned before looking at other results from the same period.
//
// Data: the KXBTC15M quotes downloaded for the cross-crypto study, from 24 October 2026, where every window is
// covered. Older quotes there were downloaded only for selected windows, so they are left out. They hold each
// minute's closing bid and ask but not the opening ask the original backtest filled at, so the cost is shown
// two ways (see dipTrades).
//
// Usage: node src/research/replicate.js      (needs npm ci, then fetch.js markets and candles)

const { readRows } = require('./cross-crypto/fetch');
const T = require('./cross-crypto/tests');
const { newAccumulator, accumulate, bucketIndex, PRICE_BUCKETS, TAU_BUCKETS } = require('./calibration');
const { summarise, clusteredCell, bonferroniZ } = require('../lib/stats');
const { dipTradeForMarket, summariseTrades, DIP_MID, MIN_LEFT, MAX_LEFT } = require('../lib/dip-rule');

const FROM = Date.parse('2026-10-24T00:00:00Z') / 1000;
const TO = Date.parse('2026-12-22T00:00:00Z') / 1000;
const num = (v) => (v === '' || v === undefined ? null : Number(v));

// One entry per market: its candles in time order, in the shape dipTradeForMarket reads.
function loadMarkets({ from = FROM, to = TO } = {}) {
  const markets = new Map();
  for (const [, , close, , , yes] of readRows('markets-BTC.csv')) {
    if (Number(close) > from && Number(close) <= to) markets.set(close, { close: Number(close), day: Math.floor((close - 1) / 86400), y: Number(yes), rows: [] });
  }
  for (const [close, left, bid, ask] of readRows('candles-BTC.csv')) {
    const market = markets.get(close);
    if (market) market.rows.push({ mins_left: Number(left), bid_close: num(bid), ask_close: num(ask), pe: Number(close) - 60 * left, y: market.y });
  }
  for (const m of markets.values()) m.rows.sort((a, b) => a.pe - b.pe);
  return [...markets.values()].filter((m) => m.rows.length).sort((a, b) => a.close - b.close);
}

// Gap (realised minus quoted) with a 95% interval from resampling days.
function gapInterval(units) {
  const totals = T.dayTotals(2);
  for (const u of units) totals.add(u.day, [u.y - u.price, 1]);
  return T.estimate(totals, (s) => s[0] / s[1], 0);
}

// The calibration grid: every price range, pooled over time to expiry and split by it.
function calibration(markets) {
  const acc = newAccumulator();
  const ranges = PRICE_BUCKETS.map(() => []);
  for (const m of markets) {
    for (const r of m.rows) {
      const used = accumulate(acc, { series_ticker: 'KXBTC15M', secs_left: r.mins_left * 60, hour_utc: new Date(r.pe * 1000).getUTCHours(), bid: r.bid_close, ask: r.ask_close, y: m.y });
      if (used !== 'used') continue;
      const mid = (r.bid_close + r.ask_close) / 2;
      ranges[bucketIndex(PRICE_BUCKETS, mid)]?.push({ day: m.day, market: m.close, y: m.y, price: mid });
    }
  }
  const grid = acc.bySeries.get('KXBTC15M');
  return {
    used: acc.used,
    crossed: acc.skippedCrossed,
    missing: acc.skippedNoQuote,
    ranges: PRICE_BUCKETS.map((range, i) => {
      const units = ranges[i];
      if (!units.length) return { range, n: 0 };
      const r = gapInterval(units);
      const quoted = units.reduce((s, u) => s + u.price, 0) / units.length;
      const realised = units.reduce((s, u) => s + u.y, 0) / units.length;
      return { range, n: units.length, markets: new Set(units.map((u) => u.market)).size, quoted, realised, gap: r.value, low: r.low, high: r.high };
    }),
    cells: PRICE_BUCKETS.flatMap((range, i) => TAU_BUCKETS.map((tau, j) => ({ range, tau, ...(grid[i][j].n ? summarise(grid[i][j]) : { n: 0 }) })))
  };
}

// The average midpoint of all dip minutes, one unit per market, as in the clustered addendum.
function averageDuringDip(markets) {
  const obs = [];
  for (const m of markets) {
    for (const r of m.rows) {
      const [bid, ask] = [r.bid_close, r.ask_close];
      if (bid === null || ask === null || !(ask > bid) || !(ask > 0) || !(ask < 1) || !(bid >= 0) || !(bid < 1)) continue;
      const mid = (bid + ask) / 2;
      if (mid <= DIP_MID && r.mins_left >= MIN_LEFT && r.mins_left <= MAX_LEFT) obs.push({ market: m.close, mid, ask, bid, y: m.y });
    }
  }
  if (!obs.length) return null;
  const cell = summarise(clusteredCell(obs));
  const byMarket = new Map();
  for (const o of obs) {
    if (!byMarket.has(o.market)) byMarket.set(o.market, []);
    byMarket.get(o.market).push(o.mid);
  }
  const units = markets.filter((m) => byMarket.has(m.close)).map((m) => ({ day: m.day, y: m.y, price: byMarket.get(m.close).reduce((s, v) => s + v, 0) / byMarket.get(m.close).length }));
  return { ...cell, interval: gapInterval(units) };
}

// The original dip rule. It fills at rows[i + 1].ask_open, which these downloads do not hold, so it is given:
//   'signal close'  the signal minute's closing ask, standing in for the next minute's opening ask
//   'next close'    the next minute's closing ask, a fill up to a minute later than the original
function dipTrades(markets, fill) {
  const trades = [];
  for (const m of markets) {
    const rows = m.rows.map((r, i) => ({ ...r, ask_open: fill === 'next close' ? r.ask_close : (m.rows[i - 1]?.ask_close ?? null) }));
    const trade = dipTradeForMarket(rows);
    if (trade) trades.push({ day: m.day, ...trade });
  }
  return trades;
}

function firstQuote(trades) {
  if (!trades.length) return null;
  const summary = summariseTrades(trades.map((t) => t.frictionless));
  return { ...summary, gap: gapInterval(trades.map((t) => ({ day: t.day, y: t.frictionless.y, price: t.frictionless.cost }))) };
}

function bought(trades) {
  const filled = trades.filter((t) => t.filled);
  if (!filled.length) return null;
  const totals = T.dayTotals(2);
  for (const t of filled) totals.add(t.day, [t.filled.pnl, t.filled.cost]);
  return { ...summariseTrades(filled.map((t) => t.filled)), signals: trades.length, returnOnCost: T.estimate(totals, (s) => s[0] / s[1], 0) };
}

function replicate(markets = loadMarkets()) {
  const signal = dipTrades(markets, 'signal close');
  return {
    markets: markets.length,
    calibration: calibration(markets),
    average: averageDuringDip(markets),
    first: firstQuote(signal),
    atSignalClose: bought(signal),
    atNextClose: bought(dipTrades(markets, 'next close'))
  };
}

module.exports = { loadMarkets, calibration, averageDuringDip, dipTrades, firstQuote, bought, replicate };

function main() {
  const r = replicate();
  const c = r.calibration;
  const pct = (v, d = 1) => `${(v * 100).toFixed(d)}`;
  const signed = (v, d = 1) => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(d)}`;
  const label = (range) => `${range[0].toFixed(2)}-${range[1].toFixed(2)}`;
  console.log(`\n${r.markets} markets, ${c.used} quotes used, ${c.crossed} crossed or degenerate, ${c.missing} missing\n`);
  console.log('| quoted | quotes | markets | mean quoted % | came true % | gap, points | 95% interval |');
  console.log('| --- | --- | --- | --- | --- | --- | --- |');
  for (const x of c.ranges) console.log(x.n ? `| ${label(x.range)} | ${x.n} | ${x.markets} | ${pct(x.quoted)} | ${pct(x.realised)} | ${signed(x.gap)} | ${signed(x.low)} to ${signed(x.high)} |` : `| ${label(x.range)} | 0 | | | | | |`);
  console.log('\n| quoted | mins left | n | mean quoted % | came true % | gap, points | z |');
  console.log('| --- | --- | --- | --- | --- | --- | --- |');
  for (const x of c.cells) console.log(x.n ? `| ${label(x.range)} | ${x.tau.join('-')} | ${x.n} | ${pct(x.meanMid)} | ${pct(x.realized)} | ${signed(x.gap)} | ${x.z === null ? '' : x.z.toFixed(2)} |` : `| ${label(x.range)} | ${x.tau.join('-')} | 0 | | | | |`);

  const widest = (list, gap) => list.reduce((a, b) => (Math.abs(gap(b)) > Math.abs(gap(a)) ? b : a));
  const range = widest(c.ranges.filter((x) => x.n), (x) => x.gap);
  const filled = c.cells.filter((x) => x.n);
  const full = filled.filter((x) => x.n >= 100);
  const limit = bonferroniZ(full.length);
  console.log(`\nLargest gap, price ranges: ${signed(range.gap)} at ${label(range.range)}`);
  for (const [name, list] of [['cells with 100 quotes or more', full], ['all cells', filled]]) {
    const x = widest(list, (cell) => cell.gap);
    console.log(`Largest gap, ${name} (${list.length}): ${signed(x.gap)} at ${label(x.range)}, ${x.tau.join('-')} minutes, n ${x.n}`);
  }
  console.log(`Cells of 100 or more beyond |z| ${limit.toFixed(2)}: ${full.filter((x) => Math.abs(x.z) > limit).map((x) => `${label(x.range)} ${x.tau.join('-')} (z ${x.z.toFixed(2)})`).join(', ') || 'none'}`);

  const a = r.average;
  console.log(`\nDip, average midpoint: ${a.n} markets, quoted ${pct(a.meanMid)}%, won ${pct(a.realized)}%, gap ${signed(a.gap)} (z ${a.z.toFixed(2)}; by day ${signed(a.interval.low)} to ${signed(a.interval.high)})`);
  const f = r.first;
  console.log(`Dip, first quote: ${f.n} markets, quoted ${pct(f.meanCost)}%, won ${pct(f.winRate)}% (Wilson ${pct(f.ciLo)} to ${pct(f.ciHi)}), gap ${signed(f.gap.value)} (by day ${signed(f.gap.low)} to ${signed(f.gap.high)})`);
  for (const [name, b] of [['signal minute closing ask', r.atSignalClose], ['next minute closing ask', r.atNextClose]]) {
    console.log(`Bought at the ${name} plus fee: ${b.n} of ${b.signals} signals, cost ${pct(b.meanCost)}¢, won ${pct(b.winRate)}%, return on cost ${signed(b.retOnRisk)}% (by day ${signed(b.returnOnCost.low)} to ${signed(b.returnOnCost.high)})`);
  }
}

if (require.main === module) main();
