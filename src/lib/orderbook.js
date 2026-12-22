'use strict';

// In-memory Kalshi order-book maintenance (pure; no I/O) used by the websocket
// collector. A book is { yes: Map(priceKey -> microContracts), no: Map(...),
// seq, dirty, topDirty, live, lastSnapshotMs }. Both sides hold BIDS: a YES bid
// at p is an implicit NO ask at 1 - p.

function emptyBook() {
  // live=false until a fresh server snapshot builds the book; the collector
  // refuses to persist non-live books (gapped, or frozen across an outage).
  return { yes: new Map(), no: new Map(), seq: null, dirty: true, live: false, lastSnapshotMs: 0 };
}

// Price strings have no guaranteed decimal width on the wire (doc examples mix
// "0.0800" and "0.960"); normalize numerically so snapshot and delta keys meet.
function pk(s) {
  return Number(s).toFixed(4);
}

// Quantities are decimal strings; accumulate them as integer micro-contracts.
// Accumulating doubles leaves ~1e-13 residue when a level empties, so the
// `<= 0` delete never fires and phantom dust bids poison best-bid/mid/spread
// (observed live 2026-08-28: top-of-book qty 5.68e-14, spread -0.23).
function microQty(s) {
  return Math.round(Number(s) * 1e6);
}

// A live book built from a server `orderbook_snapshot` message.
function bookFromSnapshot(msg, seq) {
  const book = emptyBook();
  for (const [price, qty] of msg.yes_dollars_fp || []) book.yes.set(pk(price), microQty(qty));
  for (const [price, qty] of msg.no_dollars_fp || []) book.no.set(pk(price), microQty(qty));
  book.seq = seq;
  book.dirty = true;
  book.topDirty = true;
  book.live = true;
  return book;
}

// Applies one `orderbook_delta` level change to the book (levels at or below
// zero are removed). Does not touch seq or the dirty flags.
function applyLevelDelta(book, side, priceDollars, deltaFp) {
  const sideMap = side === 'yes' ? book.yes : book.no;
  const key = pk(priceDollars);
  const prev = sideMap.get(key) || 0;
  const next = prev + microQty(deltaFp);
  if (next <= 0) sideMap.delete(key);
  else sideMap.set(key, next);
}

function sortedLevels(map, descending) {
  // Map values are integer micro-contracts; persist plain contract counts.
  const arr = [...map.entries()].map(([p, q]) => [Number(p), q / 1e6]);
  arr.sort((a, b) => (descending ? b[0] - a[0] : a[0] - b[0]));
  return arr;
}

// Row for kalshi_book_snapshots: [ticker, ts, seq, forced, yes_bids, no_bids,
// best_yes_bid, best_yes_ask, mid, spread, depth_yes_5c, depth_no_5c].
function buildSnapshotRow(ticker, book, now, forced) {
  const yes = sortedLevels(book.yes, true);
  const no = sortedLevels(book.no, true);
  const bestYesBid = yes.length ? yes[0][0] : null;
  const bestNoBid = no.length ? no[0][0] : null;
  const bestYesAsk = bestNoBid !== null ? Number((1 - bestNoBid).toFixed(4)) : null;
  let mid = null;
  let spread = null;
  if (bestYesBid !== null && bestYesAsk !== null) {
    mid = Number(((bestYesBid + bestYesAsk) / 2).toFixed(4));
    spread = Number((bestYesAsk - bestYesBid).toFixed(4));
  }
  let depthYes = null;
  let depthNo = null;
  if (mid !== null) {
    depthYes = yes.filter(([p]) => p >= mid - 0.05).reduce((s, [, q]) => s + q, 0);
    const noMid = 1 - mid;
    depthNo = no.filter(([p]) => p >= noMid - 0.05).reduce((s, [, q]) => s + q, 0);
  }
  return [
    ticker,
    now,
    book.seq,
    forced,
    JSON.stringify(yes),
    JSON.stringify(no),
    bestYesBid,
    bestYesAsk,
    mid,
    spread,
    depthYes,
    depthNo
  ];
}

function bestOf(map, pick) {
  let best = null;
  for (const k of map.keys()) {
    const p = Number(k);
    if (best === null || pick(p, best)) best = p;
  }
  return best;
}

// { bid, ask } of YES: the highest YES bid and 1 - the highest NO bid.
function topOfBook(book) {
  const bid = bestOf(book.yes, (p, b) => p > b);
  const noBid = bestOf(book.no, (p, b) => p > b);
  return { bid, ask: noBid === null ? null : Number((1 - noBid).toFixed(4)) };
}

// The orderbook seq counter is per subscription (sid), shared across every
// market on it — NOT per market (lessons/kalshi-ws-seq-per-sid.md). A message
// that is not exactly lastSeq + 1 means dropped (or replayed) messages.
function isSeqGap(lastSeq, seq) {
  return lastSeq !== null && seq !== lastSeq + 1;
}

module.exports = {
  emptyBook, pk, microQty, bookFromSnapshot, applyLevelDelta, sortedLevels,
  buildSnapshotRow, topOfBook, isSeqGap
};
