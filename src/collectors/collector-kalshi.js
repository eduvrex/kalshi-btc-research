'use strict';

// Kalshi collector: maintains live order books for active short-duration BTC
// markets via the authenticated websocket, persists raw deltas, 1-second book
// snapshots, and public trades. Discovers markets via REST as windows roll.

const WebSocket = require('ws');
const config = require('../lib/config');
const log = require('../lib/log');
const db = require('../lib/db');
const auth = require('../lib/kalshi-auth');
const rest = require('../lib/kalshi-rest');
const { preflight } = require('../lib/preflight');
const OB = require('../lib/orderbook');
const { installShutdown, nonOverlapping } = require('../lib/lifecycle');

// ---------- state ----------

const books = new Map(); // ticker -> { yes: Map(price->qty), no: Map(price->qty), seq, dirty, live, lastSnapshotMs }
const activeTickers = new Set(); // tickers we want subscribed
const subscribedTickers = new Set(); // tickers the server has acked
const sids = {}; // channel -> sid
let ws = null;
let wsConnected = false;
let stopping = false; // set on SIGINT/SIGTERM: no more reconnects
let reconnectTimer = null;
let cmdId = 1;
let reconnectDelay = 1000;
// The orderbook seq counter is per subscription (sid), shared across every
// market on it — NOT per market. See lessons/kalshi-ws-seq-per-sid.md.
let lastSeq = null;
let lastBookMsgMs = 0; // any orderbook_snapshot/delta; liveness watchdog input
let livenessStrikes = 0;
let stats = { deltas: 0, snapshots: 0, trades: 0, seqGaps: 0, reconnects: 0 };

const deltaBuf = [];
const tradeBuf = [];
const snapBuf = [];

// ---------- book maintenance ----------
// The pure book logic (price keys, integer micro-contract quantities, snapshot
// rows, top of book, sequence gaps) lives in src/lib/orderbook.js.

function applySnapshot(msg, seq) {
  // Ignore snapshots for markets discovery no longer wants (a delete raced an
  // in-flight snapshot) — otherwise a zombie book leaks and persists forever.
  if (!activeTickers.has(msg.market_ticker)) return;
  books.set(msg.market_ticker, OB.bookFromSnapshot(msg, seq));
}

const darkSnapshotReqMs = new Map(); // ticker -> last get_snapshot request for a book-less market

function applyDelta(msg, seq, receivedAt) {
  const book = books.get(msg.market_ticker);
  if (!book) {
    // Deltas for a market we want but have no book for: its snapshot was
    // dropped or never sent. Request one, throttled per ticker.
    if (activeTickers.has(msg.market_ticker)) {
      const last = darkSnapshotReqMs.get(msg.market_ticker) || 0;
      if (Date.now() - last > 5000) {
        darkSnapshotReqMs.set(msg.market_ticker, Date.now());
        requestSnapshot([msg.market_ticker]);
      }
    }
    return;
  }
  book.seq = seq;
  OB.applyLevelDelta(book, msg.side, msg.price_dollars, msg.delta_fp);
  book.dirty = true;
  book.topDirty = true;

  deltaBuf.push([
    msg.market_ticker,
    seq,
    msg.side,
    msg.price_dollars,
    msg.delta_fp,
    msg.ts_ms ? new Date(msg.ts_ms) : null,
    receivedAt
  ]);
  stats.deltas += 1;
}

// ---------- websocket ----------

function send(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

function subscribe(tickers) {
  if (tickers.length === 0) return;
  send({
    id: cmdId++,
    cmd: 'subscribe',
    params: { channels: ['orderbook_delta'], market_tickers: tickers }
  });
  send({
    id: cmdId++,
    cmd: 'subscribe',
    params: { channels: ['trade'], market_tickers: tickers }
  });
}

function updateSubscription(action, tickers) {
  const sid = sids.orderbook_delta;
  if (!sid) {
    // No subscription yet: adds become a fresh subscribe; deletes are moot
    // (the open-handler resubscribes from activeTickers, which already
    // excludes them) — falling through to subscribe would re-add dead markets.
    if (action === 'add_markets') subscribe(tickers);
    return;
  }
  send({
    id: cmdId++,
    cmd: 'update_subscription',
    params: { sids: [sid], market_tickers: tickers, action }
  });
  if (sids.trade) {
    send({
      id: cmdId++,
      cmd: 'update_subscription',
      params: { sids: [sids.trade], market_tickers: tickers, action }
    });
  }
}

function requestSnapshot(tickers) {
  const sid = sids.orderbook_delta;
  if (!sid) return;
  send({
    id: cmdId++,
    cmd: 'update_subscription',
    params: { sids: [sid], market_tickers: tickers, action: 'get_snapshot' }
  });
}

function handleMessage(raw, receivedAt) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    log.warn('unparseable ws message', String(raw).slice(0, 200));
    return;
  }
  switch (data.type) {
    case 'subscribed': {
      const channel = data.msg && data.msg.channel;
      if (channel) {
        sids[channel] = data.msg.sid;
        log.info(`subscribed channel=${channel} sid=${data.msg.sid}`);
      }
      break;
    }
    case 'orderbook_snapshot':
    case 'orderbook_delta': {
      // Snapshots and deltas share one per-sid seq counter. A gap means the
      // stream dropped messages for unknown markets: invalidate every book and
      // re-snapshot them all; books stay unpersisted until rebuilt.
      lastBookMsgMs = Date.now();
      livenessStrikes = 0;
      if (typeof data.seq === 'number') {
        if (OB.isSeqGap(lastSeq, data.seq)) {
          stats.seqGaps += 1;
          log.warn(`sid seq gap: had ${lastSeq}, got ${data.seq}; invalidating all books, requesting snapshots`);
          for (const book of books.values()) book.live = false;
          requestSnapshot([...activeTickers]);
        }
        lastSeq = data.seq;
      }
      if (data.type === 'orderbook_snapshot') {
        applySnapshot(data.msg, data.seq);
        subscribedTickers.add(data.msg.market_ticker);
      } else {
        applyDelta(data.msg, data.seq, receivedAt);
      }
      break;
    }
    case 'trade': {
      const m = data.msg;
      tradeBuf.push([
        m.trade_id,
        m.market_ticker,
        m.yes_price_dollars,
        m.no_price_dollars,
        m.count_fp,
        m.taker_side,
        m.ts_ms ? new Date(m.ts_ms) : null,
        receivedAt,
        'ws',
        JSON.stringify(m)
      ]);
      stats.trades += 1;
      break;
    }
    case 'market_ticker':
      break;
    case 'error': {
      log.warn('ws error message', JSON.stringify(data));
      // Code 25 = subscription buffer overflow: the documented remedy is a
      // full reconnect and re-bootstrap. Other command errors are surfaced by
      // the data-liveness watchdog rather than guessed at here.
      const code = data.msg && data.msg.code;
      if (code === 25 && ws) ws.terminate();
      break;
    }
    default:
      break;
  }
}

function scheduleReconnect(why) {
  if (stopping) return;
  stats.reconnects += 1;
  log.warn(`ws down (${why}), reconnecting in ${reconnectDelay}ms`);
  reconnectTimer = setTimeout(connect, reconnectDelay);
  reconnectDelay = Math.min(30000, reconnectDelay * 2);
}

function connect() {
  if (stopping) return;
  let sock;
  try {
    // Signing reads the key file; a failure here must back off and retry, not
    // crash the process from inside a timer.
    const headers = auth.signHeaders('GET', config.kalshi.wsSignPath);
    sock = new WebSocket(config.kalshi.ws, { headers });
  } catch (err) {
    log.error('ws connect failed before opening:', err.message);
    scheduleReconnect('connect error');
    return;
  }
  ws = sock;
  let pongSeen = Date.now();

  sock.on('open', () => {
    wsConnected = true;
    reconnectDelay = 1000;
    pongSeen = Date.now();
    subscribedTickers.clear();
    for (const ch of Object.keys(sids)) delete sids[ch];
    lastSeq = null;
    lastBookMsgMs = Date.now();
    livenessStrikes = 0;
    log.info(`ws connected, subscribing ${activeTickers.size} markets`);
    subscribe([...activeTickers]);
  });

  sock.on('message', (raw) => {
    // One malformed message must not take the collector down.
    try {
      handleMessage(raw, new Date());
    } catch (err) {
      log.error('ws message handler error:', err.message);
    }
  });
  sock.on('pong', () => {
    pongSeen = Date.now();
  });

  const pinger = setInterval(() => {
    if (sock.readyState !== WebSocket.OPEN) return;
    if (Date.now() - pongSeen > 30000) {
      log.warn('no pong in 30s, terminating socket');
      sock.terminate();
      return;
    }
    // Data-liveness watchdog: the transport answering pongs proves nothing
    // about subscriptions (a rejected subscribe leaves a healthy-looking,
    // zero-data connection forever). First strike re-requests snapshots;
    // a second consecutive strike forces a full reconnect and re-bootstrap.
    if (activeTickers.size > 0 && Date.now() - lastBookMsgMs > 120000) {
      livenessStrikes += 1;
      lastBookMsgMs = Date.now();
      if (livenessStrikes === 1 && sids.orderbook_delta) {
        log.warn('no book messages in 120s, requesting fresh snapshots');
        requestSnapshot([...activeTickers]);
      } else {
        log.warn('book stream silent (or never subscribed), terminating for re-bootstrap');
        sock.terminate();
        return;
      }
    }
    sock.ping();
  }, 10000);

  const onDown = (why) => {
    clearInterval(pinger);
    if (ws !== sock) return; // a newer socket already replaced this one
    wsConnected = false;
    ws = null;
    // Books are frozen at pre-disconnect state; forbid persisting them until
    // fresh snapshots arrive, or the outage would be recorded as a quiet book.
    for (const book of books.values()) book.live = false;
    scheduleReconnect(why);
  };

  sock.on('close', (code) => onDown(`close ${code}`));
  sock.on('error', (err) => {
    log.error('ws error', err.message);
    sock.terminate();
  });
}

// ---------- market discovery ----------

function parseTs(s) {
  return s ? new Date(s) : null;
}

async function discoverMarkets() {
  const now = Date.now();
  const desired = new Set();
  const failedSeries = new Set();
  for (const series of config.kalshi.series) {
    for (const status of ['open', 'unopened']) {
      let markets;
      try {
        markets = await rest.getAllPages(
          `/markets?series_ticker=${series}&status=${status}&limit=200`,
          'markets',
          { maxPages: 5 }
        );
      } catch (err) {
        // A transient fetch failure must not read as "this series has no
        // markets" — that would unsubscribe and delete its live books.
        failedSeries.add(series);
        log.warn(`discovery failed for ${series}/${status}: ${err.message}`);
        continue;
      }
      for (const m of markets) {
        await db.upsertMarket(m);
        const close = parseTs(m.close_time);
        const open = parseTs(m.open_time);
        const closesInFuture = close && close.getTime() > now - 120000;
        const opensSoon = open && open.getTime() < now + 20 * 60000;
        if (closesInFuture && opensSoon) desired.add(m.ticker);
      }
    }
  }

  const toAdd = [...desired].filter((t) => !activeTickers.has(t));
  // Remove only markets whose series was fetched cleanly this run AND that are
  // genuinely past close per our own records — status-filtered listings are
  // unreliable (lessons/kalshi-status-filter-unreliable.md).
  const removeCandidates = [...activeTickers].filter((t) => {
    const dash = t.indexOf('-');
    const series = dash > 0 ? t.slice(0, dash) : t;
    return !desired.has(t) && !failedSeries.has(series);
  });
  let toRemove = [];
  if (removeCandidates.length) {
    const res = await db.pool.query(
      'SELECT ticker FROM kalshi_markets WHERE ticker = ANY($1) AND close_time > now()',
      [removeCandidates]
    );
    const stillOpen = new Set(res.rows.map((r) => r.ticker));
    toRemove = removeCandidates.filter((t) => !stillOpen.has(t));
  }
  for (const t of toAdd) activeTickers.add(t);
  for (const t of toRemove) {
    activeTickers.delete(t);
    subscribedTickers.delete(t);
    books.delete(t);
  }
  if (wsConnected && toAdd.length) {
    updateSubscription('add_markets', toAdd);
    // Snapshot-on-add is undocumented; without one an added market has no book
    // and its deltas are dropped. Explicit get_snapshot is documented and
    // harmless if the server also sends its own.
    requestSnapshot(toAdd);
  }
  if (wsConnected && toRemove.length) updateSubscription('delete_markets', toRemove);
  if (toAdd.length || toRemove.length) {
    log.info(`discovery: +${toAdd.length} -${toRemove.length}, active=${activeTickers.size}`);
  }
}

// Refresh recently closed markets until settlement data (expiration_value) lands.
async function refreshSettlements() {
  const res = await db.pool.query(
    `SELECT ticker FROM kalshi_markets
     WHERE expiration_value IS NULL
       AND close_time < now() AND close_time > now() - interval '6 hours'`
  );
  for (const row of res.rows) {
    try {
      const data = await rest.get(`/markets/${row.ticker}`);
      if (data.market) await db.upsertMarket(data.market);
    } catch (err) {
      log.warn(`settlement refresh failed for ${row.ticker}: ${err.message}`);
    }
    await rest.sleep(150);
  }
}

// ---------- persistence loops ----------

// ---------- low-latency top-of-book publisher ----------
// Every 200ms, compute tops for books whose state changed and pg_notify them.
// This feeds the live board's SSE stream so position values track the book in
// ~sub-second time instead of waiting for the 1s snapshot -> poll path.

const lastTop = new Map(); // ticker -> "bid|ask"

function topTick() {
  const changed = [];
  for (const [ticker, book] of books) {
    if (!book.live || !book.topDirty) continue;
    book.topDirty = false;
    const { bid, ask } = OB.topOfBook(book);
    const key = bid + '|' + ask;
    if (lastTop.get(ticker) === key) continue;
    lastTop.set(ticker, key);
    if (lastTop.size > 600) lastTop.clear();
    changed.push({ t: ticker, b: bid, a: ask, ts: Date.now() });
  }
  while (changed.length) {
    const chunk = changed.splice(0, 25);
    db.pool.query('SELECT pg_notify($1, $2)', ['book_top', JSON.stringify(chunk)])
      .catch((err) => log.warn('book_top notify failed: ' + err.message));
  }
}

function snapshotTick() {
  const nowMs = Date.now();
  const now = new Date(nowMs);
  for (const [ticker, book] of books) {
    if (!book.live) continue; // gapped or disconnected: state unknown, do not persist
    const stale = nowMs - book.lastSnapshotMs >= config.forceSnapshotEveryMs;
    if (!book.dirty && !stale) continue;
    snapBuf.push(OB.buildSnapshotRow(ticker, book, now, !book.dirty && stale));
    book.dirty = false;
    book.lastSnapshotMs = nowMs;
    stats.snapshots += 1;
  }
}

// Each table flushes independently; rows that fail on a transient database
// error (restart, connection reset) stay buffered and are retried next time
// instead of being dropped. See db.flushBuffer.
const flush = nonOverlapping('flush', async () => {
  await db.flushBuffer(
    deltaBuf,
    'kalshi_book_deltas',
    ['market_ticker', 'seq', 'side', 'price', 'delta', 'ts_venue', 'received_at']
  );
  await db.flushBuffer(
    tradeBuf,
    'kalshi_trades',
    ['trade_id', 'market_ticker', 'yes_price', 'no_price', 'count', 'taker_side', 'ts_venue', 'received_at', 'source', 'raw'],
    'ON CONFLICT (trade_id) DO NOTHING'
  );
  await db.flushBuffer(
    snapBuf,
    'kalshi_book_snapshots',
    ['market_ticker', 'ts', 'seq', 'forced', 'yes_bids', 'no_bids', 'best_yes_bid', 'best_yes_ask', 'mid', 'spread', 'depth_yes_5c', 'depth_no_5c'],
    'ON CONFLICT (market_ticker, ts) DO NOTHING'
  );
});

// ---------- main ----------

async function main() {
  // The websocket needs a signed handshake: fail fast, naming the variable, if
  // the Kalshi key id or private key file is missing or unreadable.
  await preflight('collector-kalshi', { kalshi: true });
  await db.ensurePartitions(1, 2);
  await discoverMarkets();

  const timers = [];
  const every = (fn, ms) => timers.push(setInterval(fn, ms));
  const discovery = nonOverlapping('discovery loop', discoverMarkets);
  const settlements = nonOverlapping('settlement loop', refreshSettlements);

  // On SIGINT/SIGTERM (PM2 stop/restart): stop reconnecting, flush what is
  // buffered, close the pool. Unhandled rejections get the same treatment.
  installShutdown({
    name: 'collector-kalshi',
    onShutdown: async () => {
      stopping = true;
      for (const t of timers) clearInterval(t);
      clearTimeout(reconnectTimer);
      if (ws) ws.terminate();
      await flush();
      await flush(); // rows buffered while the first flush was in flight
      await db.pool.end();
    }
  });

  connect();

  every(snapshotTick, config.snapshotIntervalMs);
  every(topTick, 200);
  every(flush, 500);
  every(discovery, config.discoveryIntervalMs);
  every(settlements, 60000);
  every(() => {
    db.heartbeat('collector-kalshi', { ...stats, active: activeTickers.size, connected: wsConnected })
      .catch((err) => log.error('heartbeat error', err.message));
  }, 10000);
  every(() => {
    db.ensurePartitions(0, 2).catch((err) => log.error('partition error', err.message));
  }, 3600000);

  log.info('collector-kalshi started', { series: config.kalshi.series });
}

main().catch((err) => {
  log.error('fatal', err);
  process.exit(1);
});
