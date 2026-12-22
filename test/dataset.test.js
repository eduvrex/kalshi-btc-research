'use strict';

// Dataset construction (build-dataset), path statistics (path-analysis), the
// freshness/panel rules (conditional-calibration) and the Monte Carlo fair
// value (mc-fair). Synthetic inputs only; no database, no network.

const { check, near, makeRng, finish } = require('./helpers');
const { normalCdf } = require('../src/research/calibration');
const { tauEff } = require('../src/lib/windows');
const BD = require('../src/research/build-dataset');
const PA = require('../src/research/path-analysis');
const CC = require('../src/research/conditional-calibration');
const { mcFair } = require('../src/research/mc-fair');

// =============================================================================
// build-dataset: processMarket(market, composite, candles)
// =============================================================================
const CLOSE = 1_800_000_000;       // a multiple of 900: a real 15-minute boundary
const OPEN = CLOSE - 900;
const iso = (sec) => new Date(sec * 1000).toISOString();
const MARKET = { ticker: 'KXTEST-1', open_time: iso(OPEN), close_time: iso(CLOSE), result: 'yes', floor_strike: 100, expiration_value: '100.5' };
const NOISE = 0.00005;

// price level by second; tiny alternating noise so realized sigma is positive
function makeComposite(level, from = OPEN - 2400, to = CLOSE + 200) {
  const comp = new Map();
  for (let s = from; s <= to; s++) comp.set(s, level(s) * Math.exp(s % 2 === 0 ? NOISE : -NOISE));
  return comp;
}
function candleEndingAt(e) {
  const k = (e - OPEN) / 60;
  return {
    period_end_sec: e,
    yes_bid_close: 0.10 + k / 1000, yes_ask_close: 0.12 + k / 1000, price_close: 0.11 + k / 1000,
    yes_bid_open: 0.50 + k / 1000, yes_ask_open: 0.52 + k / 1000, volume: 10 + k
  };
}
const CANDLES = [];
for (let e = OPEN + 60; e <= CLOSE; e += 60) CANDLES.push(candleEndingAt(e));

{
  const comp = makeComposite((s) => (s < OPEN + 300 ? 100 : 101));
  const out = BD.processMarket(MARKET, comp, CANDLES);
  check('a market yields one row per minute mark from open+1min to close-2min (13 rows)', out.rows.length === 13 && out.skipped === null);
  const ts = out.rows.map((r) => r[1].getTime() / 1000);
  check('row timestamps run open+60 ... close-120 in 60s steps', ts[0] === OPEN + 60 && ts[ts.length - 1] === CLOSE - 120 && ts.every((t, i) => i === 0 || t - ts[i - 1] === 60));
  check('the final two minutes are excluded by construction', Math.max(...ts) <= CLOSE - 120);
  check('tau_s is the time left to the close at each row', out.rows.every((r) => r[2] === CLOSE - r[1].getTime() / 1000));
  check('the outcome y comes from the settled result (yes -> 1, no -> 0)',
    out.rows.every((r) => r[12] === 1) && BD.processMarket(Object.assign({}, MARKET, { result: 'no' }), comp, CANDLES).rows.every((r) => r[12] === 0));

  const r0 = out.rows[0];
  const t0 = OPEN + 60;
  const cur = candleEndingAt(t0);
  const next = candleEndingAt(t0 + 60);
  check('decision-time quote = the candle CLOSING at t (its close bid/ask/price)',
    r0[6] === cur.yes_bid_close && r0[7] === cur.yes_ask_close && r0[8] === cur.price_close);
  check('fill quote = the NEXT candle\'s OPEN bid/ask (not this candle\'s open, not the next close)',
    r0[9] === next.yes_bid_open && r0[10] === next.yes_ask_open && r0[9] !== cur.yes_bid_open && r0[9] !== next.yes_bid_close);
  check('volume is the decision-minute candle\'s', r0[11] === cur.volume);

  // x is the log distance of spot-now from the 60s average BEFORE the open (the strike proxy)
  const anchor = BD.processMarket(MARKET, comp, CANDLES);
  const sOpenAvg = (() => { let s = 0; for (let t = OPEN - 60; t < OPEN; t++) s += comp.get(t); return s / 60; })();
  const row = out.rows.find((r) => r[1].getTime() / 1000 === OPEN + 360);   // after the jump to 101
  check('x = ln(spot at t / 60s pre-open average)', near(row[3], Math.log(comp.get(OPEN + 360) / sOpenAvg), 1e-12), row[3].toFixed(6));
  check('x reflects the jump: ~ ln(1.01) after it, ~0 before it',
    near(row[3], Math.log(1.01), 2e-4) && Math.abs(anchor.rows[0][3]) < 2e-4);
  check('z = x / (sigma * sqrt(tauEff)) with tauEff = tau - 40s',
    near(row[5], row[3] / (row[4] * Math.sqrt(tauEff(row[2]))), 1e-12) && row[4] > 0);
  check('sigma recovers the per-second noise size (before the jump enters its window)', near(anchor.rows[0][4], 2 * NOISE, 1e-6), anchor.rows[0][4]);

  // No look-ahead: a price spike one second AFTER decision time cannot touch that row.
  const tDecide = OPEN + 420;
  const spiked = new Map(comp);
  spiked.set(tDecide + 1, 1_000_000);
  const sp = BD.processMarket(MARKET, spiked, CANDLES);
  const at = (res, t) => res.rows.find((r) => r[1].getTime() / 1000 === t);
  check('a spike 1s after the decision time leaves that row\'s x, sigma and z unchanged',
    at(sp, tDecide)[3] === at(out, tDecide)[3] && at(sp, tDecide)[4] === at(out, tDecide)[4] && at(sp, tDecide)[5] === at(out, tDecide)[5]);
  check('...and does change the following row (the data is used once it is in the past)', at(sp, tDecide + 60)[4] !== at(out, tDecide + 60)[4]);
  // The outcome and the post-close path never influence a decision-time row.
  const noPost = new Map([...comp].filter(([s]) => s <= CLOSE - 120));
  const early = BD.processMarket(Object.assign({}, MARKET, { result: 'no' }), noPost, CANDLES);
  check('rows do not depend on anything after close-120 except the outcome label',
    early.rows.every((r, i) => r[3] === out.rows[i][3] && r[4] === out.rows[i][4] && r[5] === out.rows[i][5]));

  // Missing candles leave the quote columns null but keep the row
  const sparse = BD.processMarket(MARKET, comp, CANDLES.filter((c) => c.period_end_sec !== OPEN + 120));
  const r1 = sparse.rows.find((r) => r[1].getTime() / 1000 === OPEN + 120);
  const r2 = sparse.rows.find((r) => r[1].getTime() / 1000 === OPEN + 60);
  check('a missing decision candle gives null quotes but keeps the row', r1 && r1[6] === null && r1[7] === null && r1[8] === null && r1[11] === null);
  check('a missing NEXT candle gives a null fill quote for the previous minute (never reaches further ahead)', r2[9] === null && r2[10] === null);
}
{
  // Settlement screen: 60s windows [close-120,close-60) prior, [close-60,close) settle, [close+60,close+120) after.
  const comp = makeComposite((s) => (s < CLOSE - 60 ? 100 : s < CLOSE + 60 ? 100.5 : 99));
  const out = BD.processMarket(MARKET, comp, CANDLES);
  const [ticker, closeTime, strike, settle, result, rSettle, rAfter, spotClose] = out.screen;
  check('screen identifies the market and carries the official strike and settlement',
    ticker === MARKET.ticker && closeTime === MARKET.close_time && strike === 100 && settle === '100.5' && result === 'yes');
  check('r_settle = ln(avg[close-60,close) / avg[close-120,close-60))', near(rSettle, Math.log(100.5 / 100), 1e-12), rSettle);
  check('r_after = ln(avg[close+60,close+120) / settle average): the post-close reversal', near(rAfter, Math.log(99 / 100.5), 1e-12), rAfter);
  check('spot_at_close is the value at the close second', spotClose === comp.get(CLOSE));
  // A spike exactly at the close second sits outside the half-open settlement window.
  const spiked = new Map(comp);
  spiked.set(CLOSE, 1_000_000);
  check('a print at the close second itself is not part of the settlement average',
    near(BD.processMarket(MARKET, spiked, CANDLES).screen[5], rSettle, 1e-12));
  const noAfter = new Map([...comp].filter(([s]) => s < CLOSE + 60));
  const half = BD.processMarket(MARKET, noAfter, CANDLES).screen;
  check('r_after is null when the post-close window has no data, the screen survives', half && half[6] === null && half[5] !== null);
}
{
  const empty = BD.processMarket(MARKET, new Map(), CANDLES);
  check('no spot data before the open: the market is skipped with a reason',
    empty.rows.length === 0 && empty.screen === null && empty.skipped === 'no_open_avg');
  const lateOnly = makeComposite(() => 100, OPEN, CLOSE + 200);
  check('without the 60s pre-open window there is no strike proxy and nothing is emitted', BD.processMarket(MARKET, lateOnly, CANDLES).skipped === 'no_open_avg');
  const noSigma = BD.processMarket(MARKET, makeComposite(() => 100, OPEN - 60, CLOSE + 200), CANDLES);
  check('too little history for sigma gives a row with null sigma and z (not NaN)',
    noSigma.rows.length > 0 && noSigma.rows[0][4] === null && noSigma.rows[0][5] === null);
}

// =============================================================================
// path-analysis: processWindow(market, bars)
// =============================================================================
const PM = { ticker: 'KXPATH-1', close_time: iso(CLOSE), floor_strike: 100, expiration_value: '100.5', result: 'yes' };
function bars(level) {
  const m = new Map();
  for (let s = OPEN - 120; s < CLOSE + 60; s++) m.set(s, level(s));
  return m;
}
{
  const out = PA.processWindow(PM, bars((s) => (s < OPEN ? 100 : 101)));
  const [ticker, closeTime, strike, settle, result, source, nSecs, secsAbove, avgAbove, avgBelow, twad] = out.stats;
  check('a window spent entirely above the anchor: 900 secs, all above, +1 average distance',
    ticker === PM.ticker && source === 'kraken' && nSecs === 900 && secsAbove === 900 && near(avgAbove, 1) && avgBelow === null && near(twad, 1));
  check('official strike/settle/result pass through untouched', closeTime === PM.close_time && strike === 100 && settle === '100.5' && result === 'yes');
  check('prefix rows exist at minute marks 3, 6, 9 and 12', out.prefixes.map((p) => p[1]).join(',') === '3,6,9,12');
  check('prefix n_secs = mark x 60 and secs_above = n_secs here', out.prefixes.every((p) => p[2] === p[1] * 60 && p[3] === p[2]));
  check('prefix rows carry the outcome', out.prefixes.every((p) => p[5] === 'yes' && p[0] === PM.ticker));
}
{
  // Prefix rows must use only seconds BEFORE their mark (no look-ahead).
  const spikeAt = OPEN + 180;                      // exactly the 3-minute mark
  const out = PA.processWindow(PM, bars((s) => (s === spikeAt ? 500 : s < OPEN ? 100 : 101)));
  const p3 = out.prefixes.find((p) => p[1] === 3);
  const p6 = out.prefixes.find((p) => p[1] === 6);
  check('a price at the 3-minute mark itself is excluded from the 3-minute prefix', near(p3[4], 1) && p3[2] === 180);
  check('...and included once the mark has passed (6-minute prefix)', p6[4] > 1.5);
  const out2 = PA.processWindow(PM, bars((s) => (s >= OPEN + 400 ? 150 : s < OPEN ? 100 : 101)));
  const p = out2.prefixes;
  check('moves after a mark never alter that mark\'s prefix', near(p.find((x) => x[1] === 3)[4], 1) && near(p.find((x) => x[1] === 6)[4], 1) && p.find((x) => x[1] === 9)[4] > 1);
}
{
  // Mixed path: half above (+2), half below (-2).
  const out = PA.processWindow(PM, bars((s) => (s < OPEN ? 100 : s < OPEN + 450 ? 102 : 98)));
  const [, , , , , , nSecs, secsAbove, avgAbove, avgBelow, twad] = out.stats;
  check('time above, mean distance above/below and time-weighted average distance',
    nSecs === 900 && secsAbove === 450 && near(avgAbove, 2) && near(avgBelow, -2) && near(twad, 0, 1e-12));
  const tie = PA.processWindow(PM, bars((s) => 100));
  check('a price exactly at the anchor counts as NOT above', tie.stats[7] === 0 && near(tie.stats[10], 0) && tie.stats[8] === null);
}
{
  // Anchor and coverage requirements
  check('too few pre-open seconds to build the anchor: window skipped',
    PA.processWindow(PM, (() => { const m = bars(() => 100); for (let s = OPEN - 60; s < OPEN - 20; s++) m.delete(s); return m; })()) === null);
  const lowCov = bars(() => 100);
  for (let s = OPEN + 100; s < OPEN + 400; s++) lowCov.delete(s);
  check('forward-fill covers short gaps (sparse trade-driven bars)', PA.processWindow(PM, (() => {
    const m = new Map();
    for (let s = OPEN - 120; s < CLOSE + 60; s += 20) m.set(s, 100);
    return m;
  })()) !== null);
  check('a long outage (> the forward-fill cap) lowers coverage below the minimum and skips the window',
    PA.processWindow(PM, (() => { const m = bars(() => 100); for (let s = OPEN + 100; s < OPEN + 400; s++) m.delete(s); return m; })()) === null);
  check('no bars at all: skipped', PA.processWindow(PM, new Map()) === null);
  const gapCap = (() => {
    const m = new Map();
    m.set(OPEN - 50, 100);
    return PA.processWindow(PM, m);
  })();
  check('a single stale print cannot be forward-filled across the whole window', gapCap === null);
  check('the window is exactly 15 minutes: nothing after the close counts',
    PA.processWindow(PM, bars((s) => (s >= CLOSE ? 9999 : s < OPEN ? 100 : 101))).stats[6] === 900);
}

// =============================================================================
// conditional-calibration: freshnessDz, panelOf
// =============================================================================
{
  const base = { ts: 1000, tau_s: 600, x: 0.002, sigma: 0.0001, prev_x: 0.001, prev_ts: 880 };
  const expected = 0.001 / (0.0001 * Math.sqrt(600 - 40));
  check('freshness = index move over exactly the prior 120s, scaled at the CURRENT horizon', near(CC.freshnessDz(base), expected, 1e-12));
  check('a lagged row that is not exactly 120s back gives no freshness',
    CC.freshnessDz(Object.assign({}, base, { prev_ts: 820 })) === null && CC.freshnessDz(Object.assign({}, base, { prev_ts: 940 })) === null);
  check('missing lag or sigma gives no freshness',
    CC.freshnessDz(Object.assign({}, base, { prev_ts: null })) === null && CC.freshnessDz(Object.assign({}, base, { prev_x: null })) === null &&
    CC.freshnessDz(Object.assign({}, base, { sigma: 0 })) === null && CC.freshnessDz(Object.assign({}, base, { sigma: null })) === null);
  // A frozen index must show zero freshness at any horizon, although z itself drifts with time decay.
  const frozen = { ts: 5000, tau_s: 300, x: 0.002, sigma: 0.0001, prev_x: 0.002, prev_ts: 4880 };
  const zNow = frozen.x / (frozen.sigma * Math.sqrt(tauEff(300)));
  const zThen = frozen.prev_x / (frozen.sigma * Math.sqrt(tauEff(420)));
  check('a frozen index has zero freshness even though the naive z difference is positive',
    CC.freshnessDz(frozen) === 0 && zNow - zThen > 0.1, `naive dz ${(zNow - zThen).toFixed(3)}`);
  check('string inputs from the driver (numeric epochs) are accepted',
    near(CC.freshnessDz({ ts: '1000', tau_s: '600', x: '0.002', sigma: '0.0001', prev_x: '0.001', prev_ts: '880' }), expected, 1e-12));
}
{
  check('panel yes: index above strike, market below 50c', CC.panelOf({ z: 0.4, mid: 0.45 }) === 'yes');
  check('panel no: index below strike, market above 50c', CC.panelOf({ z: -0.4, mid: 0.55 }) === 'no');
  check('panel agree: index above strike, market 50-60c', CC.panelOf({ z: 0.4, mid: 0.5 }) === 'agree' && CC.panelOf({ z: 0.4, mid: 0.59 }) === 'agree');
  check('a 50c market with the index below is not a disagreement', CC.panelOf({ z: -0.4, mid: 0.5 }) === null);
  check('a 60c market with the index above is outside the agreement band', CC.panelOf({ z: 0.4, mid: 0.6 }) === null);
  check('z = 0 belongs to no panel', CC.panelOf({ z: 0, mid: 0.4 }) === null && CC.panelOf({ z: 0, mid: 0.6 }) === null);
  check('z buckets: |z| = 0.05 opens the second bucket, and large z stays inside the last',
    require('../src/research/calibration').bucketIndex(CC.Z_BUCKETS, 0.05) === 1 &&
    require('../src/research/calibration').bucketIndex(CC.Z_BUCKETS, 8) === CC.Z_BUCKETS.length - 1 &&
    require('../src/research/calibration').bucketIndex(CC.Z_BUCKETS, 8.5) === -1);
}

// =============================================================================
// mc-fair: block-bootstrap Monte Carlo fair value (seeded RNG)
// =============================================================================
function gaussianReturns(n, sigma, rnd) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const u = Math.max(rnd(), 1e-12);
    out.push(sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()));
  }
  return out;
}
{
  const flat = new Array(400).fill(0);
  const rnd = makeRng(1);
  check('MC with a price above the strike and no volatility is certain YES', mcFair({ price: 101, strike: 100, secsLeft: 600, returns: flat }, 300, rnd).p === 1);
  check('MC with a price below the strike and no volatility is certain NO', mcFair({ price: 99, strike: 100, secsLeft: 600, returns: flat }, 300, rnd).p === 0);
  check('MC at exactly the strike with no volatility resolves YES (>= at a tie)', mcFair({ price: 100, strike: 100, secsLeft: 600, returns: flat }, 300, rnd).p === 1);
  check('MC refuses too few returns, bad prices', mcFair({ price: 100, strike: 100, secsLeft: 600, returns: flat.slice(0, 299) }) === null &&
    mcFair({ price: 0, strike: 100, secsLeft: 600, returns: flat }) === null && mcFair({ price: 100, strike: -1, secsLeft: 600, returns: flat }) === null);
  const same = () => mcFair({ price: 100, strike: 100.02, secsLeft: 300, returns: gaussianReturns(600, 0.0002, makeRng(8)) }, 500, makeRng(2));
  check('MC is deterministic for a given RNG', same().p === same().p);
  const r = mcFair({ price: 100, strike: 100, secsLeft: 300, returns: flat }, 1);
  check('MC reports its standard error and path count', r.nPaths === 1 && r.se === 0);
}
{
  // Drift must be removed (a fair value is a martingale quantity): a strongly trending sample
  // must not push a 50/50 window towards certainty.
  const rnd = makeRng(4);
  const trend = gaussianReturns(900, 0.0002, rnd).map((v) => v + 0.0005);
  const p = mcFair({ price: 100, strike: 100, secsLeft: 600, returns: trend }, 3000, makeRng(6)).p;
  check('a sample with strong drift still gives ~50% at the money (drift is de-meaned)', p > 0.42 && p < 0.58, p.toFixed(3));
}
{
  // Agreement with the analytic fair value Phi(ln(S/K) / (sigma * sqrt(tau - 2D/3))) under iid normal returns.
  const sigma = 0.0002;
  const rets = gaussianReturns(3000, sigma, makeRng(12));
  const empSigma = Math.sqrt(rets.reduce((s, v) => s + v * v, 0) / rets.length);
  const price = 100;
  const secsLeft = 600;
  for (const k of [100.00, 100.02, 99.97]) {
    const analytic = normalCdf(Math.log(price / k) / (empSigma * Math.sqrt(tauEff(secsLeft))));
    const mc = mcFair({ price, strike: k, secsLeft, returns: rets }, 6000, makeRng(31)).p;
    check(`MC agrees with the analytic fair value (strike ${k}): ${mc.toFixed(3)} vs ${analytic.toFixed(3)}`, Math.abs(mc - analytic) < 0.04);
  }
}

finish();
