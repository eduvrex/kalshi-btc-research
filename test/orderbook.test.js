'use strict';

// Order-book maintenance used by the Kalshi collector: price keys, integer
// micro-contract quantities (no float dust), snapshot rows, top of book, and
// per-subscription sequence-gap detection. No network, no database.

const { check, near, makeRng, finish } = require('./helpers');
const OB = require('../src/lib/orderbook');

// --- price keys: wire strings have no fixed decimal width -----------------------------
check('"0.08" and "0.0800" are the same price key', OB.pk('0.08') === OB.pk('0.0800') && OB.pk('0.08') === '0.0800');
check('"0.960" and "0.96" are the same price key', OB.pk('0.960') === OB.pk('0.96'));
check('different prices get different keys', OB.pk('0.5') !== OB.pk('0.51') && OB.pk('0.001') !== OB.pk('0.002'));
check('tapered tick (0.001) survives', OB.pk('0.123') === '0.1230' && Number(OB.pk('0.001')) === 0.001);

// --- quantities as integer micro-contracts ------------------------------------------------
check('micro-contract conversion', OB.microQty('1.5') === 1500000 && OB.microQty('0.000001') === 1 && OB.microQty('100') === 100000000);
check('sub-micro dust rounds to zero', OB.microQty('5.68e-14') === 0);
check('integer micro-contracts have no float residue where doubles do', (0.1 + 0.2) - 0.3 !== 0 && OB.microQty('0.1') + OB.microQty('0.2') - OB.microQty('0.3') === 0);

// --- applying snapshots and deltas ----------------------------------------------------------
{
  const book = OB.bookFromSnapshot({
    market_ticker: 'M',
    yes_dollars_fp: [['0.4000', '10.00'], ['0.390', '5']],
    no_dollars_fp: [['0.55', '7.5']]
  }, 41);
  check('a snapshot builds both sides, normalizing keys and quantities',
    book.yes.get('0.4000') === 10000000 && book.yes.get('0.3900') === 5000000 && book.no.get('0.5500') === 7500000);
  check('a snapshot book is live, dirty, and carries the sequence number', book.live === true && book.dirty === true && book.topDirty === true && book.seq === 41);
  const empty = OB.bookFromSnapshot({ market_ticker: 'M' }, 1);
  check('a snapshot with no levels is a valid empty book', empty.yes.size === 0 && empty.no.size === 0 && empty.live === true);
  check('emptyBook is not live until a snapshot arrives', OB.emptyBook().live === false && OB.emptyBook().seq === null);

  OB.applyLevelDelta(book, 'yes', '0.40', '2.5');
  check('a delta adds to an existing level (width-insensitive key)', book.yes.get('0.4000') === 12500000);
  OB.applyLevelDelta(book, 'yes', '0.4', '-12.5');
  check('removing exactly the resting quantity deletes the level', !book.yes.has('0.4000'));
  OB.applyLevelDelta(book, 'no', '0.60', '3');
  check('deltas on the NO side go to the NO book', book.no.get('0.6000') === 3000000 && !book.yes.has('0.6000'));
  OB.applyLevelDelta(book, 'yes', '0.39', '-99');
  check('a delta that would take a level below zero deletes it (never a negative level)', !book.yes.has('0.3900'));
}
{
  // The 2026-08-28 incident: float accumulation left 5.68e-14 at the top of book and a negative spread.
  const book = OB.emptyBook();
  OB.applyLevelDelta(book, 'yes', '0.50', '0.1');
  OB.applyLevelDelta(book, 'yes', '0.50', '0.2');
  OB.applyLevelDelta(book, 'yes', '0.50', '-0.3');
  check('0.1 + 0.2 - 0.3 leaves no dust: the level is gone', book.yes.size === 0);
  const rnd = makeRng(17);
  let clean = true;
  for (let i = 0; i < 2000; i++) {
    const b = OB.emptyBook();
    const q = [];
    for (let k = 0; k < 6; k++) {
      const v = (1 + Math.floor(rnd() * 99999)) / 1000; // three-decimal sizes
      q.push(v);
      OB.applyLevelDelta(b, 'yes', '0.30', String(v));
    }
    for (const v of q.sort(() => rnd() - 0.5)) OB.applyLevelDelta(b, 'yes', '0.30', String(-v));
    if (b.yes.size !== 0) clean = false;
  }
  check('adding then removing the same sizes in any order always empties the level (2000 random books)', clean);
}

// --- snapshot rows ------------------------------------------------------------------------------
{
  const book = OB.bookFromSnapshot({
    market_ticker: 'M',
    yes_dollars_fp: [['0.40', '10'], ['0.39', '5'], ['0.30', '100']],
    no_dollars_fp: [['0.55', '7'], ['0.50', '2']]
  }, 7);
  const now = new Date('2026-08-28T12:00:00Z');
  const row = OB.buildSnapshotRow('M', book, now, false);
  check('snapshot row layout: ticker, ts, seq, forced, yes, no, bid, ask, mid, spread, depths', row.length === 12 && row[0] === 'M' && row[1] === now && row[2] === 7 && row[3] === false);
  check('levels are stored best-first as [price, size] with real contract counts',
    row[4] === JSON.stringify([[0.4, 10], [0.39, 5], [0.3, 100]]) && row[5] === JSON.stringify([[0.55, 7], [0.5, 2]]));
  check('best YES bid, ask (= 1 - best NO bid), mid and spread', row[6] === 0.4 && row[7] === 0.45 && row[8] === 0.425 && near(row[9], 0.05, 1e-12));
  check('depth within 5c of the mid on each side', near(row[10], 15) && near(row[11], 7), `${row[10]} / ${row[11]}`);
  check('the forced flag is passed through', OB.buildSnapshotRow('M', book, now, true)[3] === true);
}
{
  const row = OB.buildSnapshotRow('M', OB.bookFromSnapshot({ market_ticker: 'M' }, 3), new Date(0), true);
  check('an empty book writes null prices and empty level lists', row[4] === '[]' && row[5] === '[]' && row.slice(6).every((v) => v === null));
  const oneSided = OB.buildSnapshotRow('M', OB.bookFromSnapshot({ market_ticker: 'M', yes_dollars_fp: [['0.30', '4']] }, 3), new Date(0), false);
  check('a one-sided book has a bid but no ask, mid, spread or depth', oneSided[6] === 0.3 && oneSided[7] === null && oneSided[8] === null && oneSided[9] === null && oneSided[10] === null);
}

// --- top of book agrees with the snapshot row (the live board and the stored rows must match) ---
{
  const rnd = makeRng(99);
  let agree = true;
  let bookCount = 0;
  for (let i = 0; i < 500; i++) {
    const yes = [];
    const no = [];
    for (let k = 0; k < 1 + Math.floor(rnd() * 5); k++) yes.push([(Math.floor(rnd() * 480) / 1000 + 0.01).toFixed(3), String(1 + Math.floor(rnd() * 50))]);
    for (let k = 0; k < Math.floor(rnd() * 5); k++) no.push([(Math.floor(rnd() * 480) / 1000 + 0.01).toFixed(3), String(1 + Math.floor(rnd() * 50))]);
    const book = OB.bookFromSnapshot({ market_ticker: 'M', yes_dollars_fp: yes, no_dollars_fp: no }, i);
    const top = OB.topOfBook(book);
    const row = OB.buildSnapshotRow('M', book, new Date(0), false);
    bookCount += 1;
    if (top.bid !== row[6] || top.ask !== row[7]) agree = false;
  }
  check(`topOfBook equals the snapshot row's best bid/ask on ${bookCount} random books`, agree);
  check('topOfBook of an empty book is null/null', JSON.stringify(OB.topOfBook(OB.emptyBook())) === '{"bid":null,"ask":null}');
  const b = OB.bookFromSnapshot({ market_ticker: 'M', yes_dollars_fp: [['0.40', '1'], ['0.42', '1']], no_dollars_fp: [['0.55', '1'], ['0.52', '1']] }, 1);
  check('top of book takes the highest YES bid and the highest NO bid', OB.topOfBook(b).bid === 0.42 && OB.topOfBook(b).ask === 0.45);
}

// --- sequence gaps (one counter per subscription, shared by every market on it) ---------------------
check('the first message on a subscription is never a gap', OB.isSeqGap(null, 17) === false);
check('the next integer is not a gap', OB.isSeqGap(41, 42) === false);
check('a skipped number is a gap', OB.isSeqGap(41, 43) === true);
check('a repeated or going-back number is treated as a gap too (re-bootstrap)', OB.isSeqGap(41, 41) === true && OB.isSeqGap(41, 7) === true);

finish();
