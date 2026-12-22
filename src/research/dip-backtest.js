'use strict';

// Look-ahead-free backtest of the calibration addendum's surviving finding:
// markets whose quoted mid DIPS to <= 15c with 2-5 minutes left resolve YES
// more often than the quote implies (BTC15M: 6.7% realized vs 4.8% quoted,
// z=+4.7 clustered). This tests whether the gap survives real fills.
//
// Rule, one trade max per market:
//   - signal: first 1-min candle whose CLOSE state has a sane two-sided book,
//     mid <= DIP_MID, and 2..5 minutes to market close;
//   - fill: buy YES at the NEXT candle's opening ask (never the signal candle),
//     exact taker fee; hold to settlement.
// A frictionless twin (fill at signal mid, no fee) separates edge from cost.
//
// Uses only Kalshi candles + settled results -- no spot data required.
//
// Usage: node src/research/dip-backtest.js [series,series,...]

const fs = require('fs');
const path = require('path');
const config = require('../lib/config');
const db = require('../lib/db');
const log = require('../lib/log');
const { preflight } = require('../lib/preflight');
const { dipTradeForMarket, summariseTrades, DIP_MID, MIN_LEFT, MAX_LEFT } = require('../lib/dip-rule');

const lines = [];
function out(s = '') {
  lines.push(s);
}

function fmt(v, d = 4) {
  return v === null || v === undefined || Number.isNaN(v) ? '—' : Number(v).toFixed(d);
}

function tradeLine(label, s) {
  if (!s) return `| ${label} | 0 | — | — | — | — | — | — | — |`;
  return (
    `| ${label} | ${s.n} | ${fmt(s.meanCost, 3)} | ${(s.winRate * 100).toFixed(1)}% | ` +
    `${fmt(s.ciLo, 3)}–${fmt(s.ciHi, 3)} | ${s.mean >= 0 ? '+' : ''}$${fmt(s.mean)} | ` +
    `${s.total >= 0 ? '+' : ''}$${fmt(s.total, 2)} | ${s.tstat === null ? '—' : s.tstat.toFixed(2)} | ` +
    `${(s.retOnRisk * 100).toFixed(1)}% |`
  );
}

async function runSeries(seriesTicker) {
  const res = await db.pool.query(
    `SELECT c.market_ticker,
            extract(epoch FROM (m.close_time - c.period_end)) / 60 AS mins_left,
            (c.raw->'yes_bid'->>'close_dollars')::float8 AS bid_close,
            (c.raw->'yes_ask'->>'close_dollars')::float8 AS ask_close,
            (c.raw->'yes_ask'->>'open_dollars')::float8 AS ask_open,
            extract(epoch FROM c.period_end) AS pe,
            CASE WHEN m.result = 'yes' THEN 1 ELSE 0 END AS y
     FROM kalshi_candles_1m c
     JOIN kalshi_markets m ON m.ticker = c.market_ticker
     WHERE m.series_ticker = $1
       AND m.result IN ('yes','no')
       AND c.period_end > m.open_time
       AND c.period_end <= m.close_time
     ORDER BY c.market_ticker, c.period_end`,
    [seriesTicker]
  );

  const filled = [];
  const frictionless = [];
  let signals = 0;
  let unfillable = 0;
  let slippageSum = 0;

  const processMarket = (rows) => {
    const t = dipTradeForMarket(rows);
    if (!t) return;
    signals += 1;
    frictionless.push(t.frictionless);
    if (t.filled === null) {
      unfillable += 1;
    } else {
      filled.push(t.filled);
      slippageSum += t.slippage;
    }
  };
  let curMarket = null;
  let rows = [];
  for (const r of res.rows) {
    if (r.market_ticker !== curMarket) {
      if (curMarket !== null) processMarket(rows);
      curMarket = r.market_ticker;
      rows = [];
    }
    rows.push(r);
  }
  if (curMarket !== null) processMarket(rows);

  return { signals, unfillable, filled, frictionless, slippageSum };
}

async function main() {
  await preflight('dip-backtest');
  const seriesArg = process.argv[2];
  const seriesList = seriesArg
    ? seriesArg.split(',').map((s) => s.trim()).filter(Boolean)
    : config.kalshi.series.filter((s) => s !== 'KXBTC');

  out('# Dip backtest — buy YES at the next-minute ask after a ≤15¢ dip (2–5 min left)');
  out();
  out(`Generated ${new Date().toISOString()}. One trade max per market; fill at the NEXT candle's opening ask + exact taker fee; hold to settlement. "Frictionless" fills at the signal mid with no fee — the difference is what spread+fees eat.`);
  out();
  out('| series / variant | trades | mean cost | win rate | 95% CI | EV/contract | total PnL | t-stat | return on risk |');
  out('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');

  for (const s of seriesList) {
    const r = await runSeries(s);
    const f = summariseTrades(r.filled);
    const fl = summariseTrades(r.frictionless);
    out(tradeLine(`${s} — filled`, f));
    out(tradeLine(`${s} — frictionless`, fl));
    const avgSlip = r.filled.length ? r.slippageSum / r.filled.length : null;
    out(`| ${s} — notes | signals ${r.signals}, unfillable ${r.unfillable} | avg slip vs mid ${avgSlip === null ? '—' : '$' + fmt(avgSlip)} | | | | | | |`);
  }
  out();
  out('## How to read this');
  out();
  out('- The clustered calibration gap (+1.9 pts on BTC15M) is the ceiling; fills at the ask plus the per-order fee must clear it for the edge to be real.');
  out('- "Unfillable" = no adjacent next candle or degenerate next-open ask — those signals are dropped from the filled variant but kept in frictionless; a large gap between the two trade counts is itself evidence the dip state is fleeting.');
  out('- One trade per market keeps units independent; the t-stat is honest at market granularity but adjacent 15-min windows still share volatility regimes.');
  out('- Candle opens are the first trade/quote state of the minute, not a guaranteed resting quote; live fills could be worse. Depth is unknown until the order-book collector runs.');
  out();

  const dir = path.join(__dirname, '..', '..', 'reports');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `dip-backtest-${new Date().toISOString().slice(0, 10)}.md`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  console.log(lines.join('\n'));
  log.info(`report written to ${file}`);
  await db.pool.end();
}

module.exports = { dipTradeForMarket, summariseTrades, DIP_MID, MIN_LEFT, MAX_LEFT };

if (require.main === module) {
  main().catch((err) => {
    log.error('fatal', err);
    process.exit(1);
  });
}
