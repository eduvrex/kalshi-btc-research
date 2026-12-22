'use strict';

// Time-window and settlement math: BRTI 60-second averages, 15-minute window
// boundaries, UTC day buckets and daily partitions under US daylight-saving
// changes. The suite runs under several host time zones (the code must not
// care which). No database, no network.

const { check, near, finish } = require('./helpers');
const W = require('../src/lib/windows');

// --- effective horizon ---------------------------------------------------------
check('tauEff(900) = 860: a 60s average shortens the variance horizon by 2D/3 = 40s', W.tauEff(900) === 860);
check('tauEff subtracts 2D/3 for a different averaging window', W.tauEff(900, 30) === 880);
check('tauEff is floored at 1s at the close', W.tauEff(40) === 1 && W.tauEff(0) === 1);
check('tauEff is floored at 1s after the close (negative time left)', W.tauEff(-300) === 1);
check('tauEff is strictly increasing before the floor', W.tauEff(500) > W.tauEff(400));

// --- UTC day buckets and partitions across daylight-saving changes ------------------
// US spring-forward 2026-03-08 07:00Z (02:00 EST -> 03:00 EDT);
// fall-back 2026-11-01 06:00Z (02:00 EDT -> 01:00 EST).
const ZONES = ['UTC', 'America/New_York', 'America/Denver', 'Asia/Tokyo', 'Pacific/Auckland'];
const originalTz = process.env.TZ;
for (const tz of ZONES) {
  process.env.TZ = tz;
  // Prove the zone really took effect, so the checks below are not vacuous.
  const localHour = new Date('2026-07-01T12:00:00Z').getHours();
  const effective = tz === 'UTC' ? localHour === 12 : localHour !== 12;
  check(`[TZ=${tz}] host time zone is in effect for this check`, effective, `local hour ${localHour}`);

  check(`[TZ=${tz}] utcDayKey of 23:59:59Z stays on that UTC day`,
    W.utcDayKey('2026-03-07T23:59:59Z') === '2026-03-07');
  check(`[TZ=${tz}] utcDayKey flips exactly at 00:00:00Z`,
    W.utcDayKey('2026-03-08T00:00:00Z') === '2026-03-08' && W.utcDayKey('2026-03-07T23:59:59.999Z') === '2026-03-07');
  check(`[TZ=${tz}] utcDayKey is stable across the spring-forward instant`,
    W.utcDayKey('2026-03-08T06:59:59Z') === '2026-03-08' && W.utcDayKey('2026-03-08T07:00:00Z') === '2026-03-08');
  check(`[TZ=${tz}] utcDayKey is stable across the fall-back instant`,
    W.utcDayKey('2026-11-01T05:59:59Z') === '2026-11-01' && W.utcDayKey('2026-11-01T06:00:00Z') === '2026-11-01');
  check(`[TZ=${tz}] utcDayKey accepts epoch ms and Date objects`,
    W.utcDayKey(Date.UTC(2026, 10, 1, 3, 59, 59)) === '2026-11-01' && W.utcDayKey(new Date('2026-11-01T03:59:59Z')) === '2026-11-01');

  check(`[TZ=${tz}] utcDayStartMs is UTC midnight`,
    W.utcDayStartMs('2026-11-01') === Date.UTC(2026, 10, 1) && W.utcDayStartMs('2026-03-08') === Date.UTC(2026, 2, 8));
  check(`[TZ=${tz}] consecutive UTC days are exactly 86400s apart, even over DST dates`,
    W.utcDayStartMs('2026-03-09') - W.utcDayStartMs('2026-03-08') === 86400000 &&
    W.utcDayStartMs('2026-11-02') - W.utcDayStartMs('2026-11-01') === 86400000);

  // 15-minute windows closing around the transitions are exactly 900s long in epoch time.
  let windowsOk = true;
  for (const base of [Date.UTC(2026, 2, 8, 6, 0), Date.UTC(2026, 10, 1, 5, 30)]) {
    for (let i = 0; i < 12; i++) {
      const closeSec = base / 1000 + i * 900;
      const openSec = closeSec - W.WINDOW_S;
      if (closeSec - openSec !== 900) windowsOk = false;
      // the 60s anchor and settlement windows never overlap the trading window incorrectly
      if (openSec - W.SETTLE_AVG_S !== closeSec - 900 - 60) windowsOk = false;
    }
  }
  check(`[TZ=${tz}] 15-minute windows across both DST transitions are 900s of epoch time`, windowsOk);

  const springNext = W.partitionSpec('index_ticks', Date.UTC(2026, 2, 8, 23, 30));
  check(`[TZ=${tz}] partition for 2026-03-08 spans exactly that UTC day`,
    springNext.name === 'index_ticks_20260308' && springNext.from === '2026-03-08' && springNext.to === '2026-03-09',
    JSON.stringify(springNext));
  const fallPart = W.partitionSpec('spot_ticks', new Date('2026-11-01T00:00:00Z'));
  check(`[TZ=${tz}] partition for 2026-11-01 spans exactly that UTC day`,
    fallPart.name === 'spot_ticks_20261101' && fallPart.from === '2026-11-01' && fallPart.to === '2026-11-02');
}
if (originalTz === undefined) delete process.env.TZ;
else process.env.TZ = originalTz;

{
  const eom = W.partitionSpec('kalshi_book_deltas', Date.UTC(2026, 11, 31, 12));
  check('partition range rolls over a month/year boundary', eom.to === '2027-01-01' && eom.name === 'kalshi_book_deltas_20261231');
  const leap = W.partitionSpec('index_ticks', Date.UTC(2028, 1, 28, 12));
  check('partition range handles a leap day', leap.to === '2028-02-29');
}

// --- BRTI 60-second average convention: half-open [from, to) -----------------------
{
  const closeSec = 1_800_000_000;
  const comp = new Map();
  for (let s = closeSec - 120; s < closeSec + 120; s++) comp.set(s, 100);
  comp.set(closeSec, 1_000_000);     // the close second itself: NOT part of the settlement window
  comp.set(closeSec - 1, 160);       // the last second inside the window
  const avg = W.spotAvg(comp, closeSec - 60, closeSec);
  check('settlement average covers [close-60, close): includes close-1, excludes close',
    near(avg, (59 * 100 + 160) / 60, 1e-9), avg.toFixed(4));
  comp.set(closeSec - 60, 700);      // the first second inside the window
  comp.set(closeSec - 61, 9_000_000); // one second before it: excluded
  check('settlement average includes close-60 and excludes close-61',
    near(W.spotAvg(comp, closeSec - 60, closeSec), (58 * 100 + 160 + 700) / 60, 1e-9));
  check('settlement average of a flat series is that level', near(W.spotAvg(comp, closeSec + 1, closeSec + 61), 100, 1e-9));
}
{
  // Coverage rule: need at least half of the seconds in the window.
  const half = new Map();
  for (let s = 0; s < 30; s++) half.set(s, 10);
  check('spotAvg returns a value with exactly half coverage', near(W.spotAvg(half, 0, 60), 10));
  half.delete(0);
  check('spotAvg returns null with less than half coverage', W.spotAvg(half, 0, 60) === null);
  check('spotAvg returns null for an empty window', W.spotAvg(new Map(), 0, 60) === null);
}
{
  // The strike is the average over [open-60, open); the settlement over [close-60, close).
  const openSec = 1_800_000_000;
  const closeSec = openSec + W.WINDOW_S;
  const comp = new Map();
  for (let s = openSec - 60; s < openSec; s++) comp.set(s, 100 + (s - (openSec - 60)));       // 100..159
  for (let s = closeSec - 60; s < closeSec; s++) comp.set(s, 200 + (s - (closeSec - 60)));    // 200..259
  const strike = W.spotAvg(comp, openSec - W.SETTLE_AVG_S, openSec);
  const settle = W.spotAvg(comp, closeSec - W.SETTLE_AVG_S, closeSec);
  check('strike = mean of the 60 seconds before open (129.5)', near(strike, 129.5, 1e-9), strike);
  check('settlement = mean of the 60 seconds before close (229.5)', near(settle, 229.5, 1e-9), settle);
  check('window length constant is 15 minutes', W.WINDOW_S === 900 && closeSec - openSec === 900);
}

// --- spotAt: latest value at or before a second --------------------------------------
{
  const comp = new Map([[100, 5], [105, 7]]);
  check('spotAt returns the exact second when present', W.spotAt(comp, 105) === 7);
  check('spotAt falls back to an earlier second within the lookback', W.spotAt(comp, 108) === 7 && W.spotAt(comp, 103) === 5);
  check('spotAt never uses a LATER second (no look-ahead)', W.spotAt(comp, 104) === 5 && W.spotAt(comp, 99) === null);
  check('spotAt gives up beyond the lookback', W.spotAt(comp, 120, 10) === null && W.spotAt(comp, 115, 10) === 7);
}

// --- composite across venues ------------------------------------------------------------
{
  const a = new Map([[0, 100], [1, 100], [2, 100], [3, 100], [4, 100]]);
  const b = new Map([[2, 110], [3, 110], [4, 110]]);
  const comp = W.buildComposite(new Map([['a', a], ['b', b]]), 60);
  check('composite emits nothing until EVERY venue has reported', !comp.has(0) && !comp.has(1) && comp.has(2));
  check('composite is the mean of the venues', near(comp.get(2), 105) && near(comp.get(4), 105));
}
{
  // A venue that goes quiet is forward-filled up to the cap and then drops the composite.
  const a = new Map();
  for (let s = 0; s <= 200; s++) a.set(s, 100);
  const b = new Map([[0, 110]]);
  const comp = W.buildComposite(new Map([['a', a], ['b', b]]), 60);
  check('quiet venue is forward-filled up to the cap', comp.has(60) && near(comp.get(60), 105));
  check('composite stops when a venue is staler than the cap (no silent change of membership)',
    !comp.has(61) && !comp.has(200));
  check('empty input gives an empty composite', W.buildComposite(new Map()).size === 0);
}

// --- realized sigma ----------------------------------------------------------------------
{
  // Alternating +/-r log returns every second: realized per-second sigma = r.
  const r = 0.0001;
  const comp = new Map();
  let price = 100;
  for (let s = 0; s <= 2000; s++) {
    comp.set(s, price);
    price *= Math.exp(s % 2 === 0 ? r : -r);
  }
  check('realizedSigma recovers the per-second return size', near(W.realizedSigma(comp, 1800, 1800), r, 1e-12),
    W.realizedSigma(comp, 1800, 1800));
  // Diffusion scales with sqrt(time): a 2-second step of size r*sqrt(2) is the same sigma.
  const gappy = new Map();
  let gp = 100;
  for (let s = 0; s <= 2000; s += 2) {
    gappy.set(s, gp);
    gp *= Math.exp((s % 4 === 0 ? 1 : -1) * r * Math.SQRT2);
  }
  check('realizedSigma divides squared returns by elapsed seconds, so gaps do not understate sigma',
    near(W.realizedSigma(gappy, 1800, 1800), r, 1e-12));
  // Contrast: without the dt normalization the same data would read sqrt(2) too high.
  check('realizedSigma is null with too few returns', W.realizedSigma(new Map([[0, 1], [1, 1.1]]), 1, 1800) === null);
  check('realizedSigma ignores seconds after endSec (no look-ahead)',
    (() => {
      const withFuture = new Map(comp);
      withFuture.set(1801, 5000);
      return near(W.realizedSigma(withFuture, 1800, 1800), W.realizedSigma(comp, 1800, 1800), 1e-15);
    })());
}

// --- sigma from irregular ticks (live processes) --------------------------------------------
{
  const rows = [];
  let price = 80000;
  for (let i = 0; i < 100; i++) {
    rows.push({ sec: String(1000 + i), price }); // pg returns bigint as a string
    price *= Math.exp(i % 2 === 0 ? 0.0002 : -0.0002);
  }
  const res = W.sigmaFromTicks(rows, { maxDt: 10, minN: 50 });
  check('sigmaFromTicks recovers the per-second return and collects 1s returns',
    near(res.sigma, 0.0002, 1e-12) && res.n === 99 && res.returns.length === 99);
  check('sigmaFromTicks is null below the minimum sample', W.sigmaFromTicks(rows.slice(0, 20), { minN: 50 }).sigma === null);
  const gap = [{ sec: 0, price: 100 }, { sec: 1, price: 101 }, { sec: 500, price: 150 }, { sec: 501, price: 150 }];
  const g = W.sigmaFromTicks(gap, { maxDt: 10 });
  check('sigmaFromTicks skips steps longer than maxDt instead of treating them as one move', g.n === 2);
  check('sigmaFromTicks ignores duplicate/out-of-order seconds',
    W.sigmaFromTicks([{ sec: 5, price: 1 }, { sec: 5, price: 2 }, { sec: 4, price: 3 }]).n === 0);
  check('sigmaFromTicks with no rows is null and finite-safe', W.sigmaFromTicks([]).sigma === null);
}

finish();
