'use strict';

// Probability / price-bucket assignment, calibration grids, Brier and log
// scores, trade statistics, and clustering by market. No database, no network.

const { check, near, makeRng, finish } = require('./helpers');
const C = require('../src/research/calibration');
const M = require('../src/lib/metrics');

// --- bucket tables are well formed ------------------------------------------------
function contiguous(buckets) {
  for (let i = 1; i < buckets.length; i++) if (buckets[i][0] !== buckets[i - 1][1]) return false;
  return true;
}
check('price buckets are contiguous and span [0, 1]',
  contiguous(C.PRICE_BUCKETS) && C.PRICE_BUCKETS[0][0] === 0 && C.PRICE_BUCKETS[C.PRICE_BUCKETS.length - 1][1] === 1);
check('tau buckets are contiguous and span [0, 16] minutes',
  contiguous(C.TAU_BUCKETS) && C.TAU_BUCKETS[0][0] === 0 && C.TAU_BUCKETS[C.TAU_BUCKETS.length - 1][1] === 16);

// --- bucket assignment at every boundary ----------------------------------------------
{
  let lowerEdgesOk = true;
  let belowEdgesOk = true;
  for (let i = 0; i < C.PRICE_BUCKETS.length; i++) {
    const [lo] = C.PRICE_BUCKETS[i];
    if (C.bucketIndex(C.PRICE_BUCKETS, lo) !== i) lowerEdgesOk = false;
    if (i > 0 && C.bucketIndex(C.PRICE_BUCKETS, lo - 1e-9) !== i - 1) belowEdgesOk = false;
  }
  check('every price bucket owns its lower edge (half-open on the right)', lowerEdgesOk);
  check('a hair below each lower edge falls in the previous bucket', belowEdgesOk);
}
check('price 0 lands in the first bucket', C.bucketIndex(C.PRICE_BUCKETS, 0) === 0);
check('price 1 lands in the last bucket (closed on the right only there)',
  C.bucketIndex(C.PRICE_BUCKETS, 1) === C.PRICE_BUCKETS.length - 1);
check('prices outside [0, 1] and NaN are not bucketed',
  C.bucketIndex(C.PRICE_BUCKETS, -0.001) === -1 && C.bucketIndex(C.PRICE_BUCKETS, 1.001) === -1 &&
  C.bucketIndex(C.PRICE_BUCKETS, NaN) === -1 && C.bucketIndex(C.PRICE_BUCKETS, undefined) === -1);
check('a mid of 0.5 lands in the [0.45, 0.55) bucket', C.PRICE_BUCKETS[C.bucketIndex(C.PRICE_BUCKETS, 0.5)][0] === 0.45);
check('minutes-left 0 and 16 are both bucketed; 16.01 is not',
  C.bucketIndex(C.TAU_BUCKETS, 0) === 0 && C.bucketIndex(C.TAU_BUCKETS, 16) === 3 && C.bucketIndex(C.TAU_BUCKETS, 16.01) === -1);
check('tau boundaries: 5.0 min is in [5,10), 4.999 in [2,5)',
  C.bucketIndex(C.TAU_BUCKETS, 5) === 2 && C.bucketIndex(C.TAU_BUCKETS, 4.999) === 1);

// --- the per-candle accumulator ----------------------------------------------------------
function candle(over) {
  return Object.assign({ series_ticker: 'S1', secs_left: 200, hour_utc: 14, bid: 0.40, ask: 0.44, y: 1 }, over);
}
{
  const acc = C.newAccumulator();
  check('a normal candle is used', C.accumulate(acc, candle()) === 'used' && acc.used === 1);
  const pi = C.bucketIndex(C.PRICE_BUCKETS, 0.42);
  const ti = C.bucketIndex(C.TAU_BUCKETS, 200 / 60);
  const cell = acc.bySeries.get('S1')[pi][ti];
  check('it lands in the bucket of its mid (0.42) and minutes-left (3.33)', cell.n === 1 && cell.k === 1,
    `${C.PRICE_BUCKETS[pi]} x ${C.TAU_BUCKETS[ti]}`);
  check('the cell stores the quoted mid, ask and bid',
    near(cell.sumMid, 0.42) && near(cell.sumAsk, 0.44) && near(cell.sumBid, 0.40));
  check('hour-of-day panel keys on series and UTC hour', acc.byHour.has('S1|14') && acc.byHour.get('S1|14').n === 1);
  check('a 42c market is not in the reversal panel', acc.reversal.size === 0);
}
{
  const acc = C.newAccumulator();
  check('missing quote is counted and skipped',
    C.accumulate(acc, candle({ bid: null })) === 'no_quote' && C.accumulate(acc, candle({ ask: null })) === 'no_quote' &&
    acc.skippedNoQuote === 2 && acc.used === 0);
  check('crossed book (ask <= bid) is skipped as degenerate',
    C.accumulate(acc, candle({ bid: 0.5, ask: 0.5 })) === 'crossed' && C.accumulate(acc, candle({ bid: 0.6, ask: 0.5 })) === 'crossed');
  check('a one-sided book (ask 1.00 or bid 1.00) is skipped as degenerate',
    C.accumulate(acc, candle({ bid: 0.9, ask: 1.0 })) === 'crossed' && C.accumulate(acc, candle({ bid: 1.0, ask: 1.0 })) === 'crossed');
  check('a zero ask is skipped', C.accumulate(acc, candle({ bid: 0, ask: 0 })) === 'crossed');
  check('a zero bid with a real ask IS a valid two-sided quote', C.accumulate(acc, candle({ bid: 0, ask: 0.02 })) === 'used');
  check('candles at or after the close (secs_left <= 0) are ignored, not counted as skips',
    C.accumulate(acc, candle({ secs_left: 0 })) === 'expired' && C.accumulate(acc, candle({ secs_left: -60 })) === 'expired' &&
    acc.skippedCrossed === 5 && acc.skippedNoQuote === 2);
  check('string secs_left from the driver is coerced', C.accumulate(acc, candle({ secs_left: '90' })) === 'used');
}
{
  // Reversal panel: mid <= 0.15 and 2..5 minutes left, inclusive at both time edges.
  const acc = C.newAccumulator();
  C.accumulate(acc, candle({ bid: 0.08, ask: 0.12, secs_left: 120 }));  // 2.0 min: in
  C.accumulate(acc, candle({ bid: 0.08, ask: 0.12, secs_left: 300 }));  // 5.0 min: in
  C.accumulate(acc, candle({ bid: 0.08, ask: 0.12, secs_left: 119 }));  // 1.98 min: out
  C.accumulate(acc, candle({ bid: 0.08, ask: 0.12, secs_left: 301 }));  // 5.02 min: out
  C.accumulate(acc, candle({ bid: 0.14, ask: 0.15, secs_left: 200 }));  // mid 0.145: in
  C.accumulate(acc, candle({ bid: 0.15, ask: 0.16, secs_left: 200 }));  // mid 0.155: out
  // (a mid of exactly 0.15 is deliberately not tested: (0.14 + 0.16) / 2 evaluates to
  // 0.15000000000000002 in IEEE754, so that case sits on a float edge; see the hand-over notes)
  check('reversal panel takes mid <= 15c with 2..5 minutes left (inclusive time edges)', acc.reversal.get('S1').n === 3);
}
{
  const acc = C.newAccumulator();
  C.accumulate(acc, candle({ series_ticker: 'A', bid: 0.20, ask: 0.24 }));
  C.accumulate(acc, candle({ series_ticker: 'B', bid: 0.20, ask: 0.24 }));
  C.accumulate(acc, candle({ series_ticker: 'A', bid: 0.20, ask: 0.24, hour_utc: 15 }));
  check('grids are kept per series', acc.bySeries.size === 2);
  check('hour panel is kept per (series, hour)', acc.byHour.size === 3);
}

// --- calibration cells -----------------------------------------------------------------------
{
  const cell = C.newCell();
  for (let i = 0; i < 400; i++) C.addObs(cell, 0.05, 0.06, 0.04, 0);
  const s = C.summarise(cell);
  check('k=0 cell still gets a z-score (SE comes from the quote, not the realized rate)',
    s.z !== null && s.z < 0 && near(s.realized, 0), `z=${s.z.toFixed(2)}`);
  const [lo, hi] = C.wilson(0, 400);
  check('Wilson interval for 0/400 starts at 0 and stays below 2%', near(lo, 0, 1e-12) && hi > 0 && hi < 0.02, `[${lo}, ${hi.toFixed(4)}]`);
  const [lo2, hi2] = C.wilson(400, 400);
  check('Wilson interval for 400/400 ends at 1', near(hi2, 1, 1e-12) && lo2 > 0.98);
  const [wl, wh] = C.wilson(30, 100);
  check('Wilson interval for 30/100 is symmetric about 1-p reflection',
    near(C.wilson(70, 100)[0], 1 - wh, 1e-12) && near(C.wilson(70, 100)[1], 1 - wl, 1e-12));
  check('Wilson interval for n=0 is undefined', C.wilson(0, 0)[0] === null && C.wilson(0, 0)[1] === null);
  const empty = C.summarise(C.newCell());
  check('an empty cell has no z-score', empty.z === null);
}
{
  // EV after fees on both sides for a perfectly calibrated cell with a 4c spread.
  const cell = C.newCell();
  for (let i = 0; i < 1000; i++) C.addObs(cell, 0.50, 0.52, 0.48, i < 500 ? 1 : 0);
  const s = C.summarise(cell);
  check('calibrated cell: both takers lose spread + fee', s.evYes < -0.02 && s.evNo < -0.02,
    `evYes ${s.evYes.toFixed(4)}, evNo ${s.evNo.toFixed(4)}`);
  check('calibrated cell: EV buying YES = realized - ask - fee', near(s.evYes, 0.5 - 0.52 - C.feePerContract(0.52), 1e-12));
  check('calibrated cell: EV buying NO = (1 - realized) - (1 - bid) - fee', near(s.evNo, 0.5 - 0.52 - C.feePerContract(0.52), 1e-12));
}

// --- Brier, log loss, drawdown, trade stats ---------------------------------------------------------
{
  const rows = [{ y: 1 }, { y: 0 }, { y: 1 }, { y: 0 }];
  check('Brier of a perfect forecast is 0', near(M.brier(rows, (r) => r.y), 0));
  check('Brier of the worst forecast is 1', near(M.brier(rows, (r) => 1 - r.y), 1));
  check('Brier of an uninformative 0.5 forecast is 0.25', near(M.brier(rows, () => 0.5), 0.25));
  check('Brier of the base rate equals p(1-p)', near(M.brier([{ y: 1 }, { y: 0 }, { y: 0 }, { y: 0 }], () => 0.25), 0.1875));
  check('Brier skips rows the forecaster declines (null) and averages over the scored rows',
    near(M.brier(rows, (r, i) => (r.y === 1 ? 0.5 : null)), 0.25));
  check('Brier of nothing scored is null', M.brier(rows, () => null) === null && M.brier([], () => 0.5) === null);
  check('log loss of a confident correct forecast is near 0', M.logLoss(rows, (r) => (r.y ? 0.999 : 0.001)) < 0.002);
  check('log loss is clamped, so a certain wrong forecast stays finite',
    Number.isFinite(M.logLoss([{ y: 1 }], () => 0)) && Number.isFinite(M.logLoss([{ y: 0 }], () => 1)));
  check('log loss of 0.5 everywhere is ln 2', near(M.logLoss(rows, () => 0.5), Math.LN2, 1e-12));
  check('sigmoid(0) = 0.5 and is symmetric', near(M.sigmoid(0), 0.5) && near(M.sigmoid(2) + M.sigmoid(-2), 1, 1e-12));
}
{
  // The quoted mid beats a mis-specified model on Brier, the comparison the backtest reports.
  const rnd = makeRng(11);
  const rows = [];
  for (let i = 0; i < 4000; i++) {
    const p = 0.1 + 0.8 * rnd();
    rows.push({ y: rnd() < p ? 1 : 0, mid: p, model: Math.min(0.95, Math.max(0.05, p + 0.15)) });
  }
  const bMarket = M.brier(rows, (r) => r.mid);
  const bModel = M.brier(rows, (r) => r.model);
  check('the true probability scores a lower Brier than a biased forecast', bMarket < bModel, `${bMarket.toFixed(4)} < ${bModel.toFixed(4)}`);
}
{
  check('max drawdown of all-winning trades is 0', M.maxDrawdown([1, 2, 3]) === 0);
  check('max drawdown is the worst peak-to-trough fall', near(M.maxDrawdown([1, 1, -3, 1, -1, 2]), 3));
  check('max drawdown of an initial loss counts from zero', near(M.maxDrawdown([-2, -1]), 3));
  check('max drawdown of nothing is 0', M.maxDrawdown([]) === 0);
  const t = M.tradeStats([1, -1, 1, -1]);
  check('tradeStats uses the sample sd (n - 1)', near(t.mean, 0) && near(t.sd, Math.sqrt(4 / 3), 1e-12));
  const t2 = M.tradeStats([2, 4, 6, 8]);
  check('tradeStats t-stat = mean / sd * sqrt(n)', near(t2.tstat, (5 / Math.sqrt(20 / 3)) * 2, 1e-12), t2.tstat.toFixed(4));
  check('tradeStats t-stat is null for 1 trade or zero variance',
    M.tradeStats([3]).tstat === null && M.tradeStats([2, 2, 2]).tstat === null && M.tradeStats([]).tstat === null);
}

// --- clustering by market ----------------------------------------------------------------------------
// 400 candles in a market that "stays cheap and dies" must weigh the same as a market with 1 candle.
{
  const obs = [];
  for (let i = 0; i < 400; i++) obs.push({ market: 'DEAD', mid: 0.06, ask: 0.07, bid: 0.05, y: 0 });
  obs.push({ market: 'DIP', mid: 0.14, ask: 0.15, bid: 0.13, y: 1 });
  const units = C.clusterByMarket(obs);
  check('clustering returns one unit per market', units.length === 2);
  const dead = units.find((u) => u.market === 'DEAD');
  check('a market quoted mid = mean of its candle mids; outcome counted once',
    dead.n === 400 && near(dead.mid, 0.06) && dead.y === 0);
  const flat = C.newCell();
  for (const o of obs) C.addObs(flat, o.mid, o.ask, o.bid, o.y);
  const clustered = C.clusteredCell(obs);
  check('clustered cell has one observation per market', clustered.n === 2 && clustered.k === 1);
  check('observation-level mean quote is dominated by the persistent market, clustered is not',
    flat.sumMid / flat.n < 0.062 && near(clustered.sumMid / clustered.n, 0.10, 1e-12));
  check('observation-level realized rate hides the dip, clustered shows it',
    near(C.summarise(flat).realized, 1 / 401, 1e-12) && near(C.summarise(clustered).realized, 0.5));
}
{
  // Candles in one market share an outcome, so unclustered z-scores overstate significance.
  const rnd = makeRng(5);
  const obs = [];
  for (let m = 0; m < 200; m++) {
    const y = rnd() < 0.10 ? 1 : 0;          // markets quoted ~10% really win 10%: no edge
    for (let c = 0; c < 20; c++) obs.push({ market: 'M' + m, mid: 0.10, ask: 0.11, bid: 0.09, y });
  }
  const flat = C.newCell();
  for (const o of obs) C.addObs(flat, o.mid, o.ask, o.bid, o.y);
  const zFlat = Math.abs(C.summarise(flat).z);
  const zClustered = Math.abs(C.summarise(C.clusteredCell(obs)).z);
  check('with no true edge, clustering shrinks |z| by about sqrt(candles per market)',
    zClustered < zFlat && zFlat / zClustered > 3.5 && zFlat / zClustered < 5.5, `flat ${zFlat.toFixed(2)}, clustered ${zClustered.toFixed(2)}`);
}
check('clustering nothing gives nothing', C.clusterByMarket([]).length === 0 && C.clusteredCell([]).n === 0);

// --- normal helpers used by the grid ----------------------------------------------------------------
check('bonferroniZ at the cell count of the real grid exceeds 3', C.bonferroniZ(52) > 3);
check('normalCdf inverts normInv', [0.01, 0.3, 0.5, 0.9, 0.999].every((p) => near(C.normalCdf(C.normInv(p)), p, 1e-6)));
check('normInv is NaN outside (0, 1)', Number.isNaN(C.normInv(0)) && Number.isNaN(C.normInv(1)) && Number.isNaN(C.normInv(-1)));

finish();
