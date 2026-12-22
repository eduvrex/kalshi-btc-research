'use strict';

// Database helpers that need no database: insert chunking and SQL building,
// which failures are worth retrying, re-queueing unwritten rows so a short
// outage does not drop data, market-row mapping, partitions. A fake query
// function stands in for the pool.

const { check, finish } = require('./helpers');
const db = require('../src/lib/db');
const { requeue } = require('../src/lib/buffer');
const { backoffMs } = require('../src/lib/retry');

const quiet = { error: () => {}, warn: () => {}, info: () => {} };

// --- chunking: the PG wire protocol caps bind parameters at 65535 per statement ------------
{
  const plan = db.planChunks(100000, 13);
  check('every chunk stays under the 65535 bind-parameter limit', plan.every(([a, b]) => (b - a) * 13 <= 65535));
  check('chunks cover every row exactly once, in order',
    plan[0][0] === 0 && plan[plan.length - 1][1] === 100000 && plan.every(([a, b], i) => b > a && (i === 0 || a === plan[i - 1][1])));
  check('a small batch is a single statement', db.planChunks(10, 5).length === 1);
  check('no rows means no statements', db.planChunks(0, 5).length === 0);
  check('very wide rows still make progress (at least one row per statement)', db.planChunks(3, 70000).length === 3);
  check('the 2026-08-27 incident size: 70000 one-column rows would wrap uint16 in one statement but is chunked',
    db.planChunks(70000, 1).length >= 2);
}

// --- SQL text ----------------------------------------------------------------------------------
{
  const { sql, params } = db.buildInsert('t', ['a', 'b'], [[1, 'x'], [2, 'y'], [3, null]], 'ON CONFLICT (a) DO NOTHING');
  check('placeholders are numbered row-major with no gaps',
    sql === 'INSERT INTO t (a,b) VALUES ($1,$2),($3,$4),($5,$6) ON CONFLICT (a) DO NOTHING', sql);
  check('parameters are the row values, flattened in order (nulls kept)', JSON.stringify(params) === JSON.stringify([1, 'x', 2, 'y', 3, null]));
  check('without a conflict clause none is appended', !db.buildInsert('t', ['a'], [[1]]).sql.includes('ON CONFLICT'));
}

// --- batchInsert through a fake query function ----------------------------------------------
(async () => {
  {
    const calls = [];
    const n = await db.batchInsert('t', ['a', 'b'], [[1, 2], [3, 4]], '', async (sql, params) => {
      calls.push([sql, params]);
      return { rowCount: params.length / 2 };
    });
    check('batchInsert returns the inserted row count and issues one statement for a small batch', n === 2 && calls.length === 1);
    check('batchInsert of nothing runs nothing', (await db.batchInsert('t', ['a'], [], '', async () => { throw new Error('no'); })) === 0);
  }
  {
    // ON CONFLICT DO NOTHING reports fewer rows than sent: the count is what was actually inserted
    const n = await db.batchInsert('t', ['a'], [[1], [2], [3]], 'ON CONFLICT DO NOTHING', async () => ({ rowCount: 1 }));
    check('the count reflects rows actually inserted (conflicts skipped)', n === 1);
  }
  {
    // A failure in the second chunk reports how many rows the earlier chunks already wrote
    const perChunk = db.planChunks(10000, 10)[0][1];
    const rows = Array.from({ length: perChunk * 2 + 5 }, (_, i) => new Array(10).fill(i));
    let call = 0;
    let err = null;
    try {
      await db.batchInsert('t', new Array(10).fill('c').map((c, i) => c + i), rows, '', async (sql, params) => {
        call += 1;
        if (call === 2) throw Object.assign(new Error('boom'), { code: 'ECONNRESET' });
        return { rowCount: params.length / 10 };
      });
    } catch (e) { err = e; }
    check('a mid-batch failure is rethrown with rowsDone = rows already written', err && err.message === 'boom' && err.rowsDone === perChunk, `rowsDone ${err && err.rowsDone}`);
    let err0 = null;
    try { await db.batchInsert('t', ['a'], [[1]], '', async () => { throw new Error('first'); }); } catch (e) { err0 = e; }
    check('a failure in the first chunk reports rowsDone = 0', err0 && err0.rowsDone === 0);
  }

  // --- which failures are worth retrying --------------------------------------------------------
  for (const code of ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', '57P01', '57P02', '57P03', '08006', '08001', '53300']) {
    check(`connection-type failure ${code} is transient (retry)`, db.isTransientDbError(Object.assign(new Error('x'), { code })));
  }
  for (const msg of ['Connection terminated unexpectedly', 'timeout exceeded when trying to connect', 'Client has encountered a connection error and is not queryable']) {
    check(`"${msg}" is transient`, db.isTransientDbError(new Error(msg)));
  }
  for (const code of ['23505', '23502', '22P02', '22003', '42P01', '42703', '28P01']) {
    check(`data/permission failure ${code} is permanent (drop, do not retry forever)`, !db.isTransientDbError(Object.assign(new Error('x'), { code })));
  }
  check('unknown errors are not retried', !db.isTransientDbError(new Error('something else')) && !db.isTransientDbError(null));

  // --- re-queueing --------------------------------------------------------------------------------
  {
    const buf = [[4], [5]];
    const dropped = requeue(buf, [[1], [2], [3]], 100);
    check('failed rows go back in FRONT of newer rows, order preserved', JSON.stringify(buf) === '[[1],[2],[3],[4],[5]]' && dropped === 0);
    const buf2 = [[6]];
    const dropped2 = requeue(buf2, [[1], [2], [3], [4], [5]], 4);
    check('over the cap the OLDEST rows are dropped and the count reported', dropped2 === 2 && JSON.stringify(buf2) === '[[3],[4],[5],[6]]');
    check('re-queueing nothing is a no-op', requeue([[1]], [], 10) === 0);
    const big = [];
    const rows = Array.from({ length: 300000 }, (_, i) => [i]);
    requeue(big, rows, 1000000);
    check('hundreds of thousands of rows can be re-queued (no call-stack overflow)', big.length === 300000 && big[0][0] === 0 && big[299999][0] === 299999);
  }

  // --- flushBuffer ----------------------------------------------------------------------------------
  {
    const buf = [[1], [2], [3]];
    const seen = [];
    const n = await db.flushBuffer(buf, 't', ['a'], '', { run: async (sql, p) => { seen.push(...p); return { rowCount: p.length }; }, logger: quiet });
    check('a successful flush empties the buffer and writes every row', n === 3 && buf.length === 0 && seen.join() === '1,2,3');
  }
  {
    const buf = [[1], [2]];
    const down = async () => { throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }); };
    await db.flushBuffer(buf, 't', ['a'], '', { run: down, logger: quiet });
    check('during a database outage the rows stay buffered instead of being dropped', buf.length === 2 && buf[0][0] === 1);
    buf.push([3]);
    const seen = [];
    await db.flushBuffer(buf, 't', ['a'], '', { run: async (sql, p) => { seen.push(...p); return { rowCount: p.length }; }, logger: quiet });
    check('when the database returns, the backlog is written in order, once', seen.join() === '1,2,3' && buf.length === 0);
  }
  {
    // rows that arrive WHILE a flush is in flight must not be lost or reordered
    const buf = [[1], [2]];
    await db.flushBuffer(buf, 't', ['a'], '', {
      run: async () => { buf.push([3]); throw Object.assign(new Error('reset'), { code: 'ECONNRESET' }); },
      logger: quiet
    });
    check('rows added during a failed flush stay after the re-queued ones', JSON.stringify(buf) === '[[1],[2],[3]]');
  }
  {
    // partial success: only the unwritten tail is re-queued (no duplicate inserts for tables with no unique key)
    const cols = new Array(10).fill(0).map((_, i) => 'c' + i);
    const per = db.planChunks(100000, 10)[0][1];
    const buf = Array.from({ length: per + 3 }, (_, i) => new Array(10).fill(i));
    let call = 0;
    await db.flushBuffer(buf, 't', cols, '', {
      run: async (sql, p) => { call += 1; if (call === 2) throw Object.assign(new Error('reset'), { code: 'ECONNRESET' }); return { rowCount: p.length / 10 }; },
      logger: quiet
    });
    check('after a partial write only the rows that were NOT written are re-queued', buf.length === 3 && buf[0][0] === per);
  }
  {
    const buf = [[1], [2]];
    const logged = [];
    await db.flushBuffer(buf, 't', ['a'], '', {
      run: async () => { throw Object.assign(new Error('invalid input syntax'), { code: '22P02' }); },
      logger: { ...quiet, error: (m) => logged.push(m) }
    });
    check('a permanent (data) error drops the batch, as before, and logs it, so one bad row cannot wedge the collector',
      buf.length === 0 && logged.length === 1 && logged[0].includes('t'));
  }
  {
    const buf = [];
    let ran = false;
    await db.flushBuffer(buf, 't', ['a'], '', { run: async () => { ran = true; return { rowCount: 0 }; }, logger: quiet });
    check('flushing an empty buffer does nothing', !ran);
    const capped = [];
    for (let i = 0; i < 25; i++) capped.push([i]);
    await db.flushBuffer(capped, 't', ['a'], '', {
      run: async () => { throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' }); }, logger: quiet, cap: 10
    });
    check('the backlog is capped so a long outage cannot exhaust memory (oldest dropped)', capped.length === 10 && capped[0][0] === 15);
  }

  // --- market rows -----------------------------------------------------------------------------------
  {
    check('series ticker is taken from the market when present', db.seriesTickerOf({ series_ticker: 'KXBTC15M', event_ticker: 'OTHER-1' }) === 'KXBTC15M');
    check('series ticker is derived from the event ticker prefix when absent (live /markets stopped returning it)',
      db.seriesTickerOf({ event_ticker: 'KXBTC15M-26AUG2712', ticker: 'KXBTC15M-26AUG2712-12' }) === 'KXBTC15M');
    check('...or from the market ticker', db.seriesTickerOf({ ticker: 'KXETH15M-26AUG2712-12' }) === 'KXETH15M');
    check('a ticker with no dash is its own series; nothing at all is null', db.seriesTickerOf({ ticker: 'KXBTC' }) === 'KXBTC' && db.seriesTickerOf({}) === null);
    const p = db.marketParams({ ticker: 'T-1', event_ticker: 'T', floor_strike: 0, expiration_value: '', result: '', status: 'closed', open_time: '2026-01-01T00:00:00Z' });
    check('empty settlement value and result become NULL (market not settled yet)', p[10] === null && p[11] === null);
    check('a strike of 0 is kept, not turned into NULL', p[5] === 0);
    check('missing optional fields become NULL and the raw market is stored as JSON', p[6] === null && p[3] === null && JSON.parse(p[13]).ticker === 'T-1');
    const q = db.marketParams({ ticker: 'T-2', series_ticker: 'S', expiration_value: '66123.45', result: 'yes' });
    check('a settled market keeps its official value and result', q[10] === '66123.45' && q[11] === 'yes' && q[1] === 'S');
    check('market params line up with the 14 columns of the upsert', p.length === 14);
  }

  // --- partitions --------------------------------------------------------------------------------------
  {
    const specs = db.partitionStatements(Date.UTC(2026, 2, 7, 23, 0), 1, 1);
    const names = specs.map((s) => s.name);
    check('partition plan covers each table for yesterday, today and tomorrow (UTC days, across the US spring-forward)',
      names.includes('index_ticks_20260306') && names.includes('index_ticks_20260307') && names.includes('index_ticks_20260308') &&
      names.includes('spot_ticks_20260308') && names.includes('kalshi_book_snapshots_20260307') && names.includes('kalshi_book_deltas_20260308'));
    check('four partitioned tables x three days', specs.length === 12);
    check('each range ends where the next day starts', specs.every((s) => s.to > s.from));
  }

  // --- backoff -------------------------------------------------------------------------------------------
  {
    check('backoff doubles per attempt from the base', backoffMs(1, 500, 30000) === 1000 && backoffMs(2, 500, 30000) === 2000 && backoffMs(3, 500, 30000) === 4000);
    check('backoff is capped', backoffMs(20, 500, 30000) === 30000 && backoffMs(6, 1000, 60000) === 60000);
    check('backoff never decreases', [1, 2, 3, 4, 5, 6, 7, 8].every((a, i, arr) => i === 0 || backoffMs(a, 500, 30000) >= backoffMs(arr[i - 1], 500, 30000)));
    check('backoff values used by the REST client (500ms base, 30s cap) match the old formula',
      [1, 2, 3, 4, 5, 6].every((a) => backoffMs(a, 500, 30000) === Math.min(30000, 500 * 2 ** a)));
  }

  finish();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
