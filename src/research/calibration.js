'use strict';

// Calibration test: do quoted prices match realized outcome frequencies?
//
// This is the decisive coarse test for both of Eduardo's observations, and it
// needs NO external price data -- the quoted price comes from Kalshi's own
// 1-minute candles and the outcome from the settled market record. No BRTI
// licence, no Pyth key, no order-book depth, no spot feed.
//
// If contracts quoted at 10c resolve YES ~10% of the time, there is no edge no
// matter how manipulated the market is. If they resolve YES 15% of the time,
// there is a large edge no matter why.
//
// Usage: node src/research/calibration.js [series,series,...]
//        defaults to KALSHI_SERIES from .env

const fs = require('fs');
const path = require('path');
const config = require('../lib/config');
const db = require('../lib/db');
const log = require('../lib/log');
const { preflight } = require('../lib/preflight');
const { feePerContract } = require('../lib/fees');
const {
  wilson, newCell, addObs, summarise, clusterByMarket, clusteredCell, normInv, bonferroniZ, normalCdf
} = require('../lib/stats');

const PRICE_BUCKETS = [
  [0.00, 0.05], [0.05, 0.10], [0.10, 0.15], [0.15, 0.25], [0.25, 0.35],
  [0.35, 0.45], [0.45, 0.55], [0.55, 0.65], [0.65, 0.75], [0.75, 0.85],
  [0.85, 0.90], [0.90, 0.95], [0.95, 1.00]
];
const TAU_BUCKETS = [
  [0, 2], [2, 5], [5, 10], [10, 16]
];
const MIN_N = 100;

const lines = [];
function out(s = '') {
  lines.push(s);
}

// Fees and calibration statistics live in src/lib/fees.js and src/lib/stats.js.
// They are re-exported below so studies and tests keep one import.

function bucketIndex(buckets, v) {
  for (let i = 0; i < buckets.length; i++) {
    const [lo, hi] = buckets[i];
    if (v >= lo && (v < hi || (i === buckets.length - 1 && v <= hi))) return i;
  }
  return -1;
}

function fmt(v, d = 4) {
  return v === null || v === undefined || Number.isNaN(v) ? '—' : Number(v).toFixed(d);
}

// One accumulator holds every grid the report prints. `accumulate` is the
// pure per-candle step (no DB), so the bucketing rules can be tested directly.
function newAccumulator() {
  return {
    bySeries: new Map(), // series -> PRICE_BUCKETS x TAU_BUCKETS grid of cells
    reversal: new Map(), // series -> cell: mid <= 15c with 2-5 minutes left
    byHour: new Map(),   // "series|hourUTC" -> cell
    used: 0,
    skippedNoQuote: 0,
    skippedCrossed: 0
  };
}

// r: { series_ticker, secs_left, hour_utc, bid, ask, y } for one 1-minute
// candle close. Returns what happened to the row, for tests and counters.
function accumulate(acc, r) {
  const secs = Number(r.secs_left);
  if (!(secs > 0)) return 'expired';
  const bid = r.bid;
  const ask = r.ask;
  if (bid === null || ask === null) {
    acc.skippedNoQuote += 1;
    return 'no_quote';
  }
  // Require a sane two-sided market: a real bid, a real ask, ask above bid.
  if (!(ask > bid) || !(ask > 0) || !(ask < 1) || !(bid >= 0) || !(bid < 1)) {
    acc.skippedCrossed += 1;
    return 'crossed';
  }
  const mid = (bid + ask) / 2;
  const mins = secs / 60;
  const y = Number(r.y);
  const series = r.series_ticker;

  if (!acc.bySeries.has(series)) {
    acc.bySeries.set(series, PRICE_BUCKETS.map(() => TAU_BUCKETS.map(() => newCell())));
  }
  const pi = bucketIndex(PRICE_BUCKETS, mid);
  const ti = bucketIndex(TAU_BUCKETS, mins);
  if (pi >= 0 && ti >= 0) {
    addObs(acc.bySeries.get(series)[pi][ti], mid, ask, bid, y);
    acc.used += 1;
  }

  if (mid <= 0.15 && mins >= 2 && mins <= 5) {
    if (!acc.reversal.has(series)) acc.reversal.set(series, newCell());
    addObs(acc.reversal.get(series), mid, ask, bid, y);
  }

  const hourKey = `${series}|${Number(r.hour_utc)}`;
  if (!acc.byHour.has(hourKey)) acc.byHour.set(hourKey, newCell());
  addObs(acc.byHour.get(hourKey), mid, ask, bid, y);
  return 'used';
}

// ---------- report sections ----------

function calibrationTable(series, cells, critZ) {
  out(`### ${series}`);
  out();
  out('| quoted | mins left | n | mean quoted | realized | gap | z | 95% CI on realized | EV buy YES | EV buy NO |');
  out('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  let flagged = 0;
  for (let pi = 0; pi < PRICE_BUCKETS.length; pi++) {
    for (let ti = 0; ti < TAU_BUCKETS.length; ti++) {
      const cell = cells[pi][ti];
      if (cell.n < MIN_N) continue;
      const s = summarise(cell);
      const [lo, hi] = wilson(cell.k, cell.n);
      const sig = s.z !== null && Math.abs(s.z) > critZ;
      if (sig) flagged += 1;
      const pb = PRICE_BUCKETS[pi];
      const tb = TAU_BUCKETS[ti];
      out(
        `| ${pb[0].toFixed(2)}–${pb[1].toFixed(2)} | ${tb[0]}–${tb[1]} | ${s.n} | ${fmt(s.meanMid, 3)} | ` +
        `${fmt(s.realized, 3)} | ${s.gap >= 0 ? '+' : ''}${fmt(s.gap, 3)} | ${s.z === null ? '—' : s.z.toFixed(2)}${sig ? ' **' : ''} | ` +
        `${fmt(lo, 3)}–${fmt(hi, 3)} | ${s.evYes >= 0 ? '+' : ''}$${fmt(s.evYes, 4)} | ${s.evNo >= 0 ? '+' : ''}$${fmt(s.evNo, 4)} |`
      );
    }
  }
  out();
  out(`Cells exceeding the multiple-comparison-adjusted threshold (|z| > ${critZ.toFixed(2)}): **${flagged}**. Cells with n < ${MIN_N} are omitted.`);
  out();
}

function reversalPanel(bySeries) {
  out('## Reversal panel — the specific claim about commodities');
  out();
  out('Contracts quoted at 15c or below with 2–5 minutes left. The claim under test: these resolve YES more often than the quoted price implies. Positive "EV buy YES" here is the edge; negative means the market is priced correctly and the reversals you noticed were the expected minority of cases.');
  out();
  out('| series | n | mean quoted | realized YES | gap | z | EV per contract buying YES | EV per $100 risked |');
  out('| --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const [series, cell] of bySeries) {
    if (cell.n < 30) {
      out(`| ${series} | ${cell.n} | — | — | — | — | _insufficient data_ | — |`);
      continue;
    }
    const s = summarise(cell);
    const perDollar = s.meanAsk > 0 ? (s.evYes / (s.meanAsk + feePerContract(s.meanAsk))) * 100 : null;
    out(
      `| ${series} | ${s.n} | ${fmt(s.meanMid, 3)} | ${fmt(s.realized, 3)} | ${s.gap >= 0 ? '+' : ''}${fmt(s.gap, 3)} | ` +
      `${s.z === null ? '—' : s.z.toFixed(2)} | ${s.evYes >= 0 ? '+' : ''}$${fmt(s.evYes, 4)} | ${perDollar === null ? '—' : (perDollar >= 0 ? '+' : '') + perDollar.toFixed(1) + '%'} |`
    );
  }
  out();
}

function hourPanel(byHour) {
  out('## By hour of day (UTC) — testing the "thin overnight session" claim');
  out();
  out('All quoted prices, all times to expiry, bucketed by the hour the candle closed. A systematic gap concentrated in particular hours is consistent with the low-liquidity mispricing thesis.');
  out();
  out('| series | hour UTC | n | mean quoted | realized | gap | z |');
  out('| --- | --- | --- | --- | --- | --- | --- |');
  for (const [key, cell] of byHour) {
    if (cell.n < MIN_N) continue;
    const s = summarise(cell);
    const [series, hour] = key.split('|');
    out(
      `| ${series} | ${String(hour).padStart(2, '0')}:00 | ${s.n} | ${fmt(s.meanMid, 3)} | ${fmt(s.realized, 3)} | ` +
      `${s.gap >= 0 ? '+' : ''}${fmt(s.gap, 3)} | ${s.z === null ? '—' : s.z.toFixed(2)} |`
    );
  }
  out();
}

async function staleSettlementScan(seriesList) {
  out('## Stale-settlement scan');
  out();
  out('Kalshi resolves against "the most recently available data" when the source feed publishes nothing. If a feed ever froze across a window, settlement would equal the strike exactly and — because strike_type is greater_or_equal — the contract would mechanically resolve YES. Any row here with a low traded price is free money that was left on the table.');
  out();
  const res = await db.pool.query(
    `SELECT series_ticker,
            count(*) AS n_total,
            count(*) FILTER (WHERE expiration_value ~ '^[0-9.]+$'
                             AND floor_strike IS NOT NULL
                             AND expiration_value::numeric = floor_strike) AS n_exact_tie,
            count(*) FILTER (WHERE expiration_value ~ '^[0-9.]+$'
                             AND floor_strike IS NOT NULL
                             AND expiration_value::numeric = floor_strike
                             AND result = 'yes') AS n_tie_yes
     FROM kalshi_markets
     WHERE series_ticker = ANY($1) AND result IN ('yes','no')
     GROUP BY series_ticker ORDER BY series_ticker`,
    [seriesList]
  );
  out('| series | settled markets | settlement == strike exactly | of those, resolved YES |');
  out('| --- | --- | --- | --- |');
  for (const r of res.rows) {
    out(`| ${r.series_ticker} | ${r.n_total} | ${r.n_exact_tie} | ${r.n_tie_yes} |`);
  }
  out();

  const detail = await db.pool.query(
    `SELECT m.ticker, m.series_ticker, m.close_time, m.floor_strike, m.expiration_value, m.result,
            (SELECT max(c.yes_ask_close) FROM (
               SELECT (raw->'yes_ask'->>'close_dollars')::float8 AS yes_ask_close, period_end
               FROM kalshi_candles_1m WHERE market_ticker = m.ticker
             ) c WHERE c.period_end > m.close_time - interval '5 minutes'
               AND c.period_end <= m.close_time) AS late_ask
     FROM kalshi_markets m
     WHERE m.series_ticker = ANY($1)
       AND m.result IN ('yes','no')
       AND m.expiration_value ~ '^[0-9.]+$'
       AND m.floor_strike IS NOT NULL
       AND m.expiration_value::numeric = m.floor_strike
     ORDER BY m.close_time DESC LIMIT 25`,
    [seriesList]
  );
  if (detail.rows.length) {
    out('Most recent exact ties (late_ask = highest YES ask in the final 5 minutes; a low value on a YES resolution is a missed free trade):');
    out();
    out('| ticker | close | strike | settle | result | late YES ask |');
    out('| --- | --- | --- | --- | --- | --- |');
    for (const r of detail.rows) {
      out(`| ${r.ticker} | ${new Date(r.close_time).toISOString()} | ${r.floor_strike} | ${r.expiration_value} | ${r.result} | ${r.late_ask === null ? '—' : fmt(r.late_ask, 3)} |`);
    }
    out();
  } else {
    out('_No exact strike/settlement ties found in the backfilled window._');
    out();
  }
}

// ---------- main ----------

async function main() {
  await preflight('calibration');
  const seriesArg = process.argv[2];
  const seriesList = seriesArg ? seriesArg.split(',').map((s) => s.trim()).filter(Boolean) : config.kalshi.series;

  const acc = newAccumulator();
  let totalRows = 0;

  // Chunked accumulation: the full candle join is tens of millions of rows
  // once the KXBTC hourly universe is backfilled — far past Node's heap.
  // Per-series windows of a few days keep memory flat; the cell sums are
  // incremental so the statistics are identical.
  const CHUNK_DAYS = 3;
  const nowMs = Date.now();
  const horizonMs = nowMs - config.backfillDays * 86400000;
  for (const seriesTicker of seriesList) {
    for (let t0 = horizonMs; t0 < nowMs; t0 += CHUNK_DAYS * 86400000) {
      const res = await db.pool.query(
        `SELECT m.series_ticker,
            m.ticker,
            extract(epoch FROM (m.close_time - c.period_end)) AS secs_left,
            extract(hour FROM c.period_end AT TIME ZONE 'UTC') AS hour_utc,
            (c.raw->'yes_bid'->>'close_dollars')::float8 AS bid,
            (c.raw->'yes_ask'->>'close_dollars')::float8 AS ask,
            c.volume::float8 AS volume,
            CASE WHEN m.result = 'yes' THEN 1 ELSE 0 END AS y
     FROM kalshi_candles_1m c
     JOIN kalshi_markets m ON m.ticker = c.market_ticker
     WHERE m.series_ticker = $1
       AND m.close_time >= $2 AND m.close_time < $3
       AND m.result IN ('yes','no')
       AND c.period_end > m.open_time
       AND c.period_end <= m.close_time`,
        [seriesTicker, new Date(t0), new Date(t0 + CHUNK_DAYS * 86400000)]
      );
      totalRows += res.rows.length;
      for (const r of res.rows) accumulate(acc, r);
    }
  }
  const { bySeries, reversal, byHour, used, skippedNoQuote, skippedCrossed } = acc;

  if (totalRows === 0) {
    log.error(`no candle rows found for series ${seriesList.join(',')}. Run src/backfill/backfill-kalshi.js first.`);
    process.exit(1);
  }

  let nCells = 0;
  for (const cells of bySeries.values()) {
    for (const row of cells) for (const c of row) if (c.n >= MIN_N) nCells += 1;
  }
  // Bonferroni-adjusted two-sided critical value for alpha = 0.05 across nCells.
  const critZ = bonferroniZ(nCells);

  out('# Calibration report — are quoted prices honest?');
  out();
  out(`Generated ${new Date().toISOString()}. Series: ${seriesList.join(', ')}.`);
  out(`Observations used: ${used} (skipped ${skippedNoQuote} with a missing quote, ${skippedCrossed} with a crossed or degenerate book).`);
  out();
  out('Each row asks one question: of all the moments when the market quoted roughly X, how often did the contract actually resolve YES? "Gap" is realized minus quoted — positive means the market was too cheap. EV columns apply Kalshi\'s exact taker fee, computed per 100 contracts and amortised per contract.');
  out();

  out('## Calibration grid');
  out();
  for (const [series, cells] of bySeries) calibrationTable(series, cells, critZ);

  reversalPanel(reversal);
  hourPanel(byHour);
  await staleSettlementScan(seriesList);

  out('## How to read this');
  out();
  out(`- **Multiple comparisons.** ${nCells} cells were tested. At the conventional |z| > 1.96 threshold roughly ${(nCells * 0.05).toFixed(1)} cells would look "significant" by pure chance, which is why the adjusted threshold |z| > ${critZ.toFixed(2)} is used and marked with **.`);
  out('- **Independence is violated.** Consecutive candles within one market share the same outcome, so effective sample size is smaller than n and the z-scores are optimistic. Treat them as a ranking device, not a p-value. A proper test would cluster standard errors by market; the reversal panel is the cleanest cell because it draws at most a few observations per market.');
  out('- **Survivorship and selection.** Only settled markets with a two-sided quote appear. Windows that never developed a real market are excluded, which biases toward the liquid regime — the opposite of the thin-market regime under investigation.');
  out('- **This test cannot see sub-minute dislocations.** It uses 1-minute candle closes. A negative result here kills the coarse thesis, not the second-scale one, which needs the live order-book collectors.');
  out('- **A flat result is a real result.** If quoted prices match realized frequencies, these markets are efficient at this granularity and the correct decision is to stop, not to search harder for a pattern.');
  out();

  const dir = path.join(__dirname, '..', '..', 'reports');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `calibration-${new Date().toISOString().slice(0, 10)}.md`);
  fs.writeFileSync(file, lines.join('\n') + '\n');
  console.log(lines.join('\n'));
  log.info(`report written to ${file}`);
  await db.pool.end();
}

module.exports = {
  feePerContract, bucketIndex, wilson, summarise, addObs, newCell, normInv, bonferroniZ, normalCdf,
  newAccumulator, accumulate, clusterByMarket, clusteredCell, PRICE_BUCKETS, TAU_BUCKETS
};

if (require.main === module) {
  main().catch((err) => {
    log.error('fatal', err);
    process.exit(1);
  });
}
