'use strict';

const { Pool } = require('pg');
const config = require('./config');
const log = require('./log');
const { partitionSpec } = require('./windows');
const { requeue, MAX_BUFFERED_ROWS } = require('./buffer');

const pool = new Pool(config.pg);

pool.on('error', (err) => {
  log.error('pg pool error', err.message);
});

const PARTITIONED_TABLES = [
  { table: 'kalshi_book_snapshots', column: 'ts' },
  { table: 'kalshi_book_deltas', column: 'received_at' },
  { table: 'index_ticks', column: 'ts' },
  { table: 'spot_ticks', column: 'ts_venue' }
];

// Daily partitions to ensure for every partitioned table, in UTC days from
// `daysBack` before to `daysAhead` after the day containing nowMs.
function partitionStatements(nowMs, daysBack, daysAhead) {
  const out = [];
  for (const { table } of PARTITIONED_TABLES) {
    for (let i = -daysBack; i <= daysAhead; i++) {
      out.push({ table, ...partitionSpec(table, nowMs + i * 86400000) });
    }
  }
  return out;
}

async function ensurePartitions(daysBack, daysAhead) {
  const client = await pool.connect();
  try {
    for (const { table, name, from, to } of partitionStatements(Date.now(), daysBack, daysAhead)) {
      await client.query(
        `CREATE TABLE IF NOT EXISTS ${name} PARTITION OF ${table}
         FOR VALUES FROM ('${from}') TO ('${to}')`
      );
    }
  } finally {
    client.release();
  }
}

// Row ranges [start, end) for a multi-row insert. The PG wire protocol caps
// bind parameters at 65535 per statement (the count is a uint16 and silently
// wraps past that — hit live 2026-08-27), so statements are chunked.
function planChunks(nRows, nCols) {
  const rowsPerChunk = Math.max(1, Math.floor(60000 / nCols));
  const out = [];
  for (let start = 0; start < nRows; start += rowsPerChunk) out.push([start, Math.min(nRows, start + rowsPerChunk)]);
  return out;
}

function buildInsert(table, columns, rows, conflictClause) {
  const params = [];
  const tuples = rows.map((row) => {
    const ph = row.map((v) => {
      params.push(v);
      return `$${params.length}`;
    });
    return `(${ph.join(',')})`;
  });
  const sql = `INSERT INTO ${table} (${columns.join(',')}) VALUES ${tuples.join(',')} ${conflictClause || ''}`;
  return { sql, params };
}

// Multi-row insert: rows is an array of arrays matching columns order.
// Chunked (see planChunks). If a chunk fails, the error is rethrown with
// `rowsDone` = how many leading rows earlier chunks already wrote, so a caller
// that retries can skip them (tables without a unique key would duplicate).
// `run` is the query function (defaults to the pool; tests pass a fake).
async function batchInsert(table, columns, rows, conflictClause, run = (sql, params) => pool.query(sql, params)) {
  if (rows.length === 0) return 0;
  let count = 0;
  for (const [start, end] of planChunks(rows.length, columns.length)) {
    const { sql, params } = buildInsert(table, columns, rows.slice(start, end), conflictClause);
    try {
      const res = await run(sql, params);
      count += res.rowCount;
    } catch (err) {
      err.rowsDone = start;
      throw err;
    }
  }
  return count;
}

// Failures worth retrying: the connection or server is unavailable. Data
// errors (constraint violations, bad values, missing tables, bad credentials)
// are permanent: retrying the same rows forever would wedge the collector.
const TRANSIENT_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN',
  '57P01', '57P02', '57P03', // admin shutdown, crash shutdown, cannot connect now
  '53300', // too many connections
  '08000', '08001', '08003', '08004', '08006', '08007' // connection exceptions
]);
const TRANSIENT_MESSAGES = /connection terminated|timeout exceeded when trying to connect|not queryable|connection error/i;

function isTransientDbError(err) {
  if (!err) return false;
  if (TRANSIENT_CODES.has(err.code)) return true;
  return TRANSIENT_MESSAGES.test(String(err.message || ''));
}

// At most one error line per table per 10 s, so a long outage is not 2 lines/s.
const lastFailureLog = new Map();
function shouldLogFailure(table, now = Date.now()) {
  if (now - (lastFailureLog.get(table) || 0) < 10000) return false;
  lastFailureLog.set(table, now);
  return true;
}

// Flushes a collector's row buffer into `table`. On a transient failure
// (database restarting, connection reset) the rows that were NOT written are
// put back at the front of the buffer for the next flush instead of being
// dropped; on a permanent failure the batch is dropped and logged, as before.
async function flushBuffer(buf, table, columns, conflictClause, { run, logger = log, cap = MAX_BUFFERED_ROWS } = {}) {
  const rows = buf.splice(0);
  if (rows.length === 0) return 0;
  try {
    return await batchInsert(table, columns, rows, conflictClause, run);
  } catch (err) {
    if (isTransientDbError(err)) {
      const done = err.rowsDone || 0;
      const dropped = requeue(buf, rows.slice(done), cap);
      if (shouldLogFailure(table)) {
        logger.error(`flush ${table} failed (${err.message}); ${rows.length - done} rows kept for retry${dropped ? `, ${dropped} oldest dropped (buffer cap)` : ''}`);
      }
    } else {
      logger.error(`flush ${table} failed, ${rows.length} rows dropped: ${err.message}`);
    }
    return 0;
  }
}

async function heartbeat(collector, detail) {
  await pool.query(
    'INSERT INTO collector_heartbeats (collector, detail) VALUES ($1, $2)',
    [collector, detail ? JSON.stringify(detail) : null]
  );
}

// The live /markets response stopped including series_ticker (observed
// 2026-08-27); derive it from the event_ticker/ticker prefix when absent.
function seriesTickerOf(m) {
  if (m.series_ticker) return m.series_ticker;
  const src = m.event_ticker || m.ticker || '';
  const i = src.indexOf('-');
  return i > 0 ? src.slice(0, i) : src || null;
}

// Column values for one kalshi_markets upsert (pure; empty-string settlement
// fields mean "not settled yet" and become NULL).
function marketParams(m) {
  return [
    m.ticker,
    seriesTickerOf(m),
    m.event_ticker || null,
    m.market_type || null,
    m.strike_type || null,
    m.floor_strike == null ? null : m.floor_strike,
    m.cap_strike == null ? null : m.cap_strike,
    m.open_time || null,
    m.close_time || null,
    m.expected_expiration_time || null,
    m.expiration_value === '' ? null : m.expiration_value || null,
    m.result === '' ? null : m.result || null,
    m.status || null,
    JSON.stringify(m)
  ];
}

async function upsertMarket(m) {
  await pool.query(
    `INSERT INTO kalshi_markets
       (ticker, series_ticker, event_ticker, market_type, strike_type,
        floor_strike, cap_strike, open_time, close_time,
        expected_expiration_time, expiration_value, result, status, raw, last_updated)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14, now())
     ON CONFLICT (ticker) DO UPDATE SET
       expiration_value = EXCLUDED.expiration_value,
       result = EXCLUDED.result,
       status = EXCLUDED.status,
       floor_strike = EXCLUDED.floor_strike,
       cap_strike = EXCLUDED.cap_strike,
       close_time = EXCLUDED.close_time,
       expected_expiration_time = EXCLUDED.expected_expiration_time,
       raw = EXCLUDED.raw,
       last_updated = now()`,
    marketParams(m)
  );
}

module.exports = {
  pool, ensurePartitions, partitionStatements, planChunks, buildInsert, batchInsert, flushBuffer,
  isTransientDbError, heartbeat, seriesTickerOf, marketParams, upsertMarket
};
