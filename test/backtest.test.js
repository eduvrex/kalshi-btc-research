'use strict';

// The backtests' fill logic: decisions use only information available at the
// decision time, fills happen at the NEXT minute's opening quote with the exact
// taker fee, one trade per market, and outcomes never influence which trade is
// taken. All inputs are synthetic; no database, no network.

// Day buckets must be UTC whatever the host zone is.
process.env.TZ = 'America/Denver';

const { check, near, makeRng, finish } = require('./helpers');
const { feePerContract } = require('../src/lib/fees');
const { sigmoid } = require('../src/lib/metrics');
const FB = require('../src/research/fit-and-backtest');
const DIP = require('../src/research/dip-backtest');
const PQ = require('../src/research/prefix-quote-study');
const CL = require('../src/research/crypto-lag-study');

// =============================================================================
// fit-and-backtest: backtest(testByMarket, model, threshold)
// =============================================================================
const MODEL = { a: 0, b: 1 }; // fair = sigmoid(z)

function btRow(over) {
  return Object.assign({
    market_ticker: 'M1', ts: 1000, tau_s: 600, z: 2,
    yes_bid_close: 0.20, yes_ask_close: 0.22,          // same-minute quote: must never be used to fill
    next_yes_bid_open: 0.68, next_yes_ask_open: 0.70,  // the quote the fill happens at
    y: 1
  }, over);
}
function byMarket(rows) {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.market_ticker)) m.set(r.market_ticker, []);
    m.get(r.market_ticker).push(r);
  }
  for (const arr of m.values()) arr.sort((a, b) => a.ts - b.ts);
  return m;
}

{
  const fair = sigmoid(2);
  const fee70 = feePerContract(0.70);
  const res = FB.backtest(byMarket([btRow()]), MODEL, 0);
  check('a clear positive edge takes exactly one YES trade', res.n === 1 && res.trades[0].side === 'yes');
  const t = res.trades[0];
  check('the fill price is the NEXT minute\'s opening ask, not the same-minute quote', near(t.px, 0.70), `px ${t.px}`);
  check('the fee is the exact per-contract taker fee at the fill price (100-lot)', near(t.fee, fee70, 1e-15) && near(t.fee, 0.0147, 1e-12));
  check('the recorded edge is fair - ask - fee', near(t.edge, fair - 0.70 - fee70, 1e-12));
  check('winning YES pays 1 - ask - fee', near(t.pnl, 1 - 0.70 - fee70, 1e-12));
  const lose = FB.backtest(byMarket([btRow({ y: 0 })]), MODEL, 0).trades[0];
  check('losing YES costs ask + fee', near(lose.pnl, -0.70 - fee70, 1e-12));
}
{
  // The same-minute close quote looks like a 12c edge; the fillable next-open quote has none.
  const rows = [btRow({ z: 1, yes_ask_close: 0.10, next_yes_ask_open: 0.74, next_yes_bid_open: 0.70 })];
  const res = FB.backtest(byMarket(rows), MODEL, 0);
  check('no trade when only the (unfillable) same-minute quote shows an edge', res.n === 0, `fair ${sigmoid(1).toFixed(3)} vs fill quote 0.70/0.74`);
}
{
  const fee70 = feePerContract(0.70);
  const res = FB.backtest(byMarket([btRow({ z: -2, next_yes_bid_open: 0.30, next_yes_ask_open: 0.32, y: 0 })]), MODEL, 0);
  const t = res.trades[0];
  check('a clear negative edge takes a NO trade at 1 - next-open bid', res.n === 1 && t.side === 'no' && near(t.px, 0.70));
  check('NO edge is bid - fair - fee(1 - bid)', near(t.edge, 0.30 - sigmoid(-2) - fee70, 1e-12));
  check('winning NO (market resolves NO) pays bid - fee', near(t.pnl, 0.30 - fee70, 1e-12));
  const lose = FB.backtest(byMarket([btRow({ z: -2, next_yes_bid_open: 0.30, next_yes_ask_open: 0.32, y: 1 })]), MODEL, 0).trades[0];
  check('losing NO costs (1 - bid) + fee', near(lose.pnl, -0.70 - fee70, 1e-12));
}
{
  // One trade per market, at the FIRST qualifying minute; later (better) rows are never used.
  const rows = [
    btRow({ ts: 1000, z: 0, next_yes_bid_open: 0.49, next_yes_ask_open: 0.51 }),  // no edge
    btRow({ ts: 1060, z: 2 }),                                                      // first edge
    btRow({ ts: 1120, z: 4, next_yes_bid_open: 0.20, next_yes_ask_open: 0.22 })     // better, but too late
  ];
  const res = FB.backtest(byMarket(rows), MODEL, 0);
  check('one trade per market, taken at the first row with an edge', res.n === 1 && res.trades[0].ts === 1060 && near(res.trades[0].px, 0.70));
}
{
  // Unusable next-open quotes are skipped and the search continues to a later minute.
  const bad = [
    btRow({ ts: 1000, next_yes_ask_open: null }),
    btRow({ ts: 1060, next_yes_bid_open: null }),
    btRow({ ts: 1120, next_yes_bid_open: 0.71, next_yes_ask_open: 0.70 }),   // crossed
    btRow({ ts: 1180, next_yes_ask_open: 1.0, next_yes_bid_open: 0.9 }),     // ask at the ceiling
    btRow({ ts: 1240, next_yes_ask_open: 0, next_yes_bid_open: 0 }),         // ask at the floor
    btRow({ ts: 1300 })                                                      // good
  ];
  const res = FB.backtest(byMarket(bad), MODEL, 0);
  check('rows with missing, crossed or degenerate next-open quotes never trade', res.n === 1 && res.trades[0].ts === 1300);
}
{
  const rows = [btRow()];
  const edge = FB.backtest(byMarket(rows), MODEL, 0).trades[0].edge;
  check('threshold below the edge trades', FB.backtest(byMarket(rows), MODEL, edge - 1e-6).n === 1);
  check('threshold above the edge does not trade', FB.backtest(byMarket(rows), MODEL, edge + 1e-6).n === 0);
  let monotone = true;
  const rnd = makeRng(3);
  const many = [];
  for (let i = 0; i < 200; i++) {
    const mid = 0.2 + 0.6 * rnd();
    many.push(btRow({ market_ticker: 'X' + i, ts: i, z: (rnd() - 0.5) * 4, next_yes_bid_open: mid - 0.01, next_yes_ask_open: mid + 0.01, y: rnd() < mid ? 1 : 0 }));
  }
  let last = Infinity;
  for (const th of FB.THRESHOLDS) {
    const n = FB.backtest(byMarket(many), MODEL, th).n;
    if (n > last) monotone = false;
    last = n;
  }
  check('trade count never increases as the threshold rises', monotone);
}
{
  // The decision must not depend on the outcome, nor on anything after the trade row.
  const rnd = makeRng(9);
  const rows = [];
  for (let m = 0; m < 60; m++) {
    for (let k = 0; k < 6; k++) {
      const mid = 0.25 + 0.5 * rnd();
      rows.push(btRow({ market_ticker: 'A' + m, ts: 10000 + m * 1000 + k * 60, z: (rnd() - 0.5) * 5,
        next_yes_bid_open: mid - 0.015, next_yes_ask_open: mid + 0.015, y: rnd() < 0.5 ? 1 : 0 }));
    }
  }
  const base = FB.backtest(byMarket(rows), MODEL, 0.02);
  const flipped = FB.backtest(byMarket(rows.map((r) => Object.assign({}, r, { y: 1 - r.y }))), MODEL, 0.02);
  const pick = (res) => res.trades.map((t) => `${t.ticker}|${t.ts}|${t.side}|${t.px}`).join(',');
  check('flipping every outcome changes pnl but not which trades are taken (no outcome look-ahead)',
    pick(base) === pick(flipped) && base.n > 20 && base.trades.some((t, i) => t.pnl !== flipped.trades[i].pnl));

  // Scramble everything strictly after each market's chosen row: the choice must not move.
  const chosen = new Map(base.trades.map((t) => [t.ticker, t.ts]));
  const scrambled = rows.map((r) => {
    const ts = chosen.get(r.market_ticker);
    return ts !== undefined && r.ts > ts ? Object.assign({}, r, { z: 9, next_yes_ask_open: 0.05, next_yes_bid_open: 0.03 }) : r;
  });
  check('changing rows after the trade row cannot change the trade',
    pick(FB.backtest(byMarket(scrambled), MODEL, 0.02)) === pick(base));
}
{
  // Summary statistics over several markets, ordered by decision time.
  const rows = [
    btRow({ market_ticker: 'B', ts: 2000, y: 0 }),
    btRow({ market_ticker: 'A', ts: 1000, y: 1 }),
    btRow({ market_ticker: 'C', ts: 3000, y: 1 })
  ];
  const res = FB.backtest(byMarket(rows), MODEL, 0);
  const fee = feePerContract(0.70);
  const win = 1 - 0.70 - fee;
  const loss = -0.70 - fee;
  check('trades are ordered by decision time across markets', res.trades.map((t) => t.ticker).join('') === 'ABC');
  check('hit rate, mean and total PnL are computed over trades',
    res.n === 3 && near(res.hit, 2 / 3) && near(res.mean, (2 * win + loss) / 3, 1e-12) && near(res.total, 2 * win + loss, 1e-12));
  check('max drawdown is the loss after the first win', near(res.mdd, -loss, 1e-12), res.mdd.toFixed(4));
  check('fees paid = trades x per-contract fee', near(res.fees, 3 * fee, 1e-12));
  check('t-stat is defined with 3 trades and variance', res.tstat !== null && near(res.tstat, (res.mean / Math.sqrt(((win - res.mean) ** 2 * 2 + (loss - res.mean) ** 2) / 2)) * Math.sqrt(3), 1e-9));
  const none = FB.backtest(byMarket([btRow({ z: 0, next_yes_bid_open: 0.49, next_yes_ask_open: 0.51 })]), MODEL, 0);
  check('an empty backtest reports n=0 with null hit rate and t-stat', none.n === 0 && none.hit === null && none.tstat === null && none.total === 0);
}
check('the backtest assumes a 100-contract order for amortised fees', FB.ORDER_SIZE === 100);

// --- calendar-day split ---------------------------------------------------------------------------
{
  const day = (d, h = 12, m = 0, s = 0) => Date.UTC(2026, 2, d, h, m, s) / 1000; // March 2026 incl. the US spring-forward on the 8th
  const rows = [];
  for (let d = 1; d <= 10; d++) rows.push({ ts: day(d), z: 0 });
  rows.push({ ts: day(7, 23, 59, 59), z: 0 }, { ts: day(8, 0, 0, 0), z: 0 });
  const sp = FB.splitByDay(rows);
  check('the cut day is the first test day (day index floor(10 * 0.7) = 7)', sp.cutDay === '2026-03-08', sp.cutDay);
  check('train and test partition the rows with no overlap', sp.train.length + sp.test.length === rows.length);
  check('23:59:59Z the day before the cut is train, 00:00:00Z of the cut day is test',
    sp.train.some((r) => r.ts === day(7, 23, 59, 59)) && sp.test.some((r) => r.ts === day(8, 0, 0, 0)));
  check('every train row is strictly before every test row', Math.max(...sp.train.map((r) => r.ts)) < Math.min(...sp.test.map((r) => r.ts)));
  check('one calendar day of data cannot be split', FB.splitByDay([{ ts: day(1, 1) }, { ts: day(1, 20) }]) === null);
  check('two calendar days split one and one', (() => {
    const two = FB.splitByDay([{ ts: day(1) }, { ts: day(2) }]);
    return two && two.train.length === 1 && two.test.length === 1;
  })());
}

// --- logistic fit ------------------------------------------------------------------------------------
{
  const rnd = makeRng(21);
  const rows = [];
  for (let i = 0; i < 4000; i++) {
    const z = (rnd() - 0.5) * 6;
    rows.push({ z, y: rnd() < sigmoid(0.3 + 1.2 * z) ? 1 : 0 });
  }
  const m = FB.fitLogistic(rows);
  check('fitLogistic recovers intercept and slope from synthetic data', near(m.a, 0.3, 0.15) && near(m.b, 1.2, 0.15),
    `a=${m.a.toFixed(3)} b=${m.b.toFixed(3)}`);
  const noise = [];
  for (let i = 0; i < 3000; i++) noise.push({ z: (rnd() - 0.5) * 6, y: rnd() < 0.5 ? 1 : 0 });
  const mn = FB.fitLogistic(noise);
  check('fitLogistic finds ~no slope when z carries no information', Math.abs(mn.b) < 0.12 && Math.abs(mn.a) < 0.12,
    `a=${mn.a.toFixed(3)} b=${mn.b.toFixed(3)}`);
}

// =============================================================================
// dip-backtest: dipTradeForMarket(rows)
// =============================================================================
function dipRow(over) {
  return Object.assign({ mins_left: 4, bid_close: 0.09, ask_close: 0.11, ask_open: 0.12, pe: 1000, y: 1 }, over);
}
{
  const rows = [
    dipRow({ mins_left: 4, pe: 1000, ask_open: 0.01, y: 1 }),         // signal candle (its own open ask must not be used)
    dipRow({ mins_left: 3, pe: 1060, ask_open: 0.13, bid_close: 0.5, ask_close: 0.52 })
  ];
  const t = DIP.dipTradeForMarket(rows);
  const fee = feePerContract(0.13);
  check('a dip signal fills at the NEXT candle\'s opening ask plus the exact fee', t && t.filled && near(t.filled.cost, 0.13 + fee, 1e-12));
  check('winning dip trade pays 1 - cost; losing pays -cost',
    near(t.filled.pnl, 1 - 0.13 - fee, 1e-12) && near(DIP.dipTradeForMarket(rows.map((r) => Object.assign({}, r, { y: 0 }))).filled.pnl, -0.13 - fee, 1e-12));
  check('slippage is next-open ask minus the signal mid', near(t.slippage, 0.13 - 0.10, 1e-12));
  check('the frictionless twin fills at the signal mid with no fee', near(t.frictionless.cost, 0.10, 1e-12) && near(t.frictionless.pnl, 0.90, 1e-12));
}
{
  const gap = [dipRow({ pe: 1000 }), dipRow({ pe: 1120, mins_left: 2 })];
  const t = DIP.dipTradeForMarket(gap);
  check('a non-adjacent next candle is unfillable (the signal is kept for the frictionless twin)', t && t.filled === null && t.frictionless);
  check('the last candle of a market has no next candle: unfillable', DIP.dipTradeForMarket([dipRow()]).filled === null);
  for (const bad of [null, 0, 1, 1.2]) {
    const t2 = DIP.dipTradeForMarket([dipRow({ pe: 1000 }), dipRow({ pe: 1060, mins_left: 3, ask_open: bad })]);
    check(`a next-open ask of ${bad} is unfillable`, t2.filled === null);
  }
}
{
  // time window and book sanity
  const inWin = (mins) => DIP.dipTradeForMarket([dipRow({ mins_left: mins, pe: 1000 })]) !== null;
  check('signal needs 2..5 minutes left, inclusive', inWin(2) && inWin(5) && inWin(3.5));
  check('no signal at 1.99 or 5.01 minutes left', !inWin(1.99) && !inWin(5.01));
  const crossed = DIP.dipTradeForMarket([dipRow({ bid_close: 0.12, ask_close: 0.10 }), dipRow({ pe: 1060, mins_left: 3 })]);
  check('a crossed book does not signal, and the next sane candle can', crossed === null || crossed.frictionless.cost > 0);
  const seq = DIP.dipTradeForMarket([
    dipRow({ bid_close: 0.12, ask_close: 0.10, pe: 1000 }),   // crossed
    dipRow({ bid_close: null, ask_close: 0.10, pe: 1060, mins_left: 3.5 }), // missing
    dipRow({ bid_close: 0.09, ask_close: 0.11, pe: 1120, mins_left: 3, y: 0 }),
    dipRow({ pe: 1180, mins_left: 2, ask_open: 0.14 })
  ]);
  check('crossed and missing books are skipped until a sane one signals', seq && near(seq.frictionless.cost, 0.10) && seq.frictionless.y === 0);
  check('a mid above the dip level does not signal',
    DIP.dipTradeForMarket([dipRow({ bid_close: 0.20, ask_close: 0.22 }), dipRow({ pe: 1060, mins_left: 3, bid_close: 0.20, ask_close: 0.22 })]) === null);
  check('no signal at all returns null', DIP.dipTradeForMarket([dipRow({ mins_left: 9 })]) === null && DIP.dipTradeForMarket([]) === null);
}
{
  // One trade per market and no use of later rows or of the outcome.
  const rows = [
    dipRow({ pe: 1000, mins_left: 4 }),
    dipRow({ pe: 1060, mins_left: 3, ask_open: 0.13 }),
    dipRow({ pe: 1120, mins_left: 2, bid_close: 0.01, ask_close: 0.03, ask_open: 0.02 })   // a "better" later dip
  ];
  const a = DIP.dipTradeForMarket(rows);
  const mutated = rows.map((r, i) => (i >= 2 ? Object.assign({}, r, { ask_open: 0.99, ask_close: 0.5 }) : r));
  const b = DIP.dipTradeForMarket(mutated);
  check('the first signal is the only trade; later candles cannot change it', near(a.filled.cost, b.filled.cost) && near(a.frictionless.cost, b.frictionless.cost));
  const flipped = DIP.dipTradeForMarket(rows.map((r) => Object.assign({}, r, { y: 0 })));
  check('the outcome never changes the fill price, only the pnl', near(flipped.filled.cost, a.filled.cost) && flipped.filled.pnl !== a.filled.pnl);
}

// =============================================================================
// prefix-quote-study: empiricalLookup + disagreementTrade
// =============================================================================
function neighbours(n, pYes, f = 0.5, w = 10) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ f, w, y: i < Math.round(n * pYes) ? 1 : 0 });
  return out;
}
{
  const train = { 3: neighbours(60, 0.75), 6: [] };
  const e = PQ.empiricalLookup(train, 3, 0.5, 10);
  check('empirical lookup averages the outcomes of similar train windows', e.n === 60 && near(e.p, 0.75));
  check('an empty mark has no estimate', PQ.empiricalLookup(train, 6, 0.5, 10).p === null && PQ.empiricalLookup(train, 6, 0.5, 10).n === 0);
  const edge = { 3: [{ f: 0.62, w: 30, y: 1 }, { f: 0.5, w: 30.0001, y: 1 }, { f: 0.63, w: 10, y: 1 }] };
  check('neighbour band: |dF| <= 0.12 and |dW| <= max(20, 0.6|w|), inclusive at the edge',
    PQ.empiricalLookup(edge, 3, 0.5, 10).n === 1);   // (0.62,30): dF 0.12 ok, dW 20 ok; others out
  check('neighbour band widens with |w|', PQ.empiricalLookup({ 3: [{ f: 0.5, w: 160, y: 1 }] }, 3, 0.5, 100).n === 1);  // band 60 -> dW 60 ok
  check('neighbour band is symmetric', PQ.empiricalLookup({ 3: [{ f: 0.5, w: -10, y: 1 }] }, 3, 0.5, 10).n === 1);
}
function pqRow(over) {
  return Object.assign({ mark: 3, f: 0.5, w: 10, y: 1, mid: 0.50, fill_bid: 0.48, fill_ask: 0.52 }, over);
}
{
  const train = { 3: neighbours(60, 0.75), 6: neighbours(60, 0.75), 9: [], 12: [] };
  const fee = feePerContract(0.52);
  const t = PQ.disagreementTrade([pqRow()], train, 0.10);
  check('empirical 75% vs quoted 50%: buys YES at the next-candle open ask + fee', t && t.side === 'yes' && near(t.cost, 0.52 + fee, 1e-12));
  check('winning YES pays 1 - cost', near(t.pnl, 1 - 0.52 - fee, 1e-12) && t.won === true);
  const loser = PQ.disagreementTrade([pqRow({ y: 0 })], train, 0.10);
  check('losing YES costs the full cost', near(loser.pnl, -(0.52 + fee), 1e-12) && loser.won === false);
  check('the outcome does not change whether or at what price the trade is taken',
    near(loser.cost, t.cost) && loser.side === t.side);

  const lowTrain = { 3: neighbours(60, 0.25) };
  const no = PQ.disagreementTrade([pqRow()], lowTrain, 0.10);
  const px = 1 - 0.48;
  check('empirical 25% vs quoted 50%: buys NO at 1 - next-open bid + fee', no && no.side === 'no' && near(no.cost, px + feePerContract(px), 1e-12));
  check('NO wins when the market resolves NO', PQ.disagreementTrade([pqRow({ y: 0 })], lowTrain, 0.10).won === true &&
    near(PQ.disagreementTrade([pqRow({ y: 0 })], lowTrain, 0.10).pnl, 1 - no.cost, 1e-12));

  check('no trade when the gap is within the threshold', PQ.disagreementTrade([pqRow()], train, 0.30) === null);
  check('no trade when the lookup has too few neighbours', PQ.disagreementTrade([pqRow()], { 3: neighbours(PQ.MIN_NEIGHBORS - 1, 0.75) }, 0.10) === null);
  check('exactly the minimum neighbours is enough', PQ.disagreementTrade([pqRow()], { 3: neighbours(PQ.MIN_NEIGHBORS, 0.75) }, 0.10) !== null);

  // first qualifying mark only; an unusable fill at that mark ends the search for the window
  const marks = [pqRow({ mark: 3, mid: 0.74 }), pqRow({ mark: 6, mid: 0.50, fill_ask: 0.55 }), pqRow({ mark: 9, mid: 0.4 })];
  const first = PQ.disagreementTrade(marks, train, 0.10);
  check('the first mark with a sufficient gap is the only one used', first && near(first.cost, 0.55 + feePerContract(0.55), 1e-12));
  const unusable = PQ.disagreementTrade([pqRow({ mark: 3, fill_ask: null }), pqRow({ mark: 6 })], train, 0.10);
  check('an unusable fill quote at the trigger mark means no trade (later marks are not tried)', unusable === null);
  check('an invalid NO fill quote also means no trade',
    PQ.disagreementTrade([pqRow({ fill_bid: null })], lowTrain, 0.10) === null && PQ.disagreementTrade([pqRow({ fill_bid: 1 })], lowTrain, 0.10) === null);
  check('marks without train data are skipped', PQ.disagreementTrade([pqRow({ mark: 9 })], train, 0.10) === null);
}

// =============================================================================
// crypto-lag-study: bucketOf, btcAt, backtest
// =============================================================================
{
  check('BTC-move buckets: edges belong to the upper bucket', CL.bucketOf(-40) === 1 && CL.bucketOf(8) === 4 && CL.bucketOf(-8) === 3 && CL.bucketOf(40) === 6);
  check('BTC-move buckets: extremes and zero', CL.bucketOf(-1000) === 0 && CL.bucketOf(0) === 3 && CL.bucketOf(1000) === 6);
  const bars = new Map([[100, 5], [120, 6]]);
  check('btcAt only looks BACK within the cap', CL.btcAt(bars, 130) === 6 && CL.btcAt(bars, 125) === 6 && CL.btcAt(bars, 119) === 5 && CL.btcAt(bars, 99) === null);
  check('btcAt gives up after the forward-fill cap', CL.btcAt(bars, 120 + CL.FF_CAP_S) === 6 && CL.btcAt(bars, 120 + CL.FF_CAP_S + 1) === null);

  const row = (over) => Object.assign({ ticker: 'T', mark: 3, bps: 30, y: 1, fill_bid: 0.40, fill_ask: 0.42 }, over);
  const up = CL.backtest([row()], 25);
  check('a big BTC up-move buys YES at the next-open ask + fee', up && up.n === 1 && near(up.meanCost, 0.42 + feePerContract(0.42), 1e-12));
  const down = CL.backtest([row({ bps: -30, y: 0 })], 25);
  check('a big BTC down-move buys NO at 1 - next-open bid + fee, and wins when the market resolves NO',
    down && near(down.meanCost, 0.60 + feePerContract(0.60), 1e-12) && down.wins === 1);
  check('moves under the threshold do not trade', CL.backtest([row({ bps: 24.9 })], 25) === null);
  const firstOnly = CL.backtest([row({ mark: 5, fill_ask: 0.90 }), row({ mark: 3, fill_ask: 0.42 })], 25);
  check('trades the earliest mark that clears the threshold, one trade per window', firstOnly.n === 1 && near(firstOnly.meanCost, 0.42 + feePerContract(0.42), 1e-12));
  check('an unusable fill at the trigger mark ends the window without a trade',
    CL.backtest([row({ fill_ask: null }), row({ mark: 4 })], 25) === null);
  check('windows are independent', CL.backtest([row({ ticker: 'A' }), row({ ticker: 'B', y: 0 })], 25).n === 2);
}

finish();
