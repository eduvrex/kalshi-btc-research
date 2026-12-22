'use strict';

// Time-window and settlement math (pure; no I/O). Everything is in UTC epoch
// time: nothing here depends on the host time zone, so US daylight-saving
// changes cannot shift a 15-minute window or a day bucket.
//
// Settlement recap (lessons/kalshi-settlement-window.md): a KXBTC15M market
// settles on the simple average of the 60 per-second BRTI values in
// [close - 60s, close) versus the same average over [open - 60s, open), where
// open = close - 15 minutes.

const SETTLE_AVG_S = 60;
const WINDOW_S = 900;
const SIGMA_WINDOW_S = 1800;

// Effective remaining variance horizon, in seconds, for a contract that
// settles on a 60s average. For Brownian motion
// Var(avg of the last D seconds - now) = sigma^2 * (tau - 2D/3), NOT the
// centroid heuristic tau - D/2 (proved in test/math.test.js). Floored at 1s so
// z stays finite at and after the close.
function tauEff(secsLeft, settleAvgS = SETTLE_AVG_S) {
  return Math.max(secsLeft - (2 * settleAvgS) / 3, 1);
}

// 'YYYY-MM-DD' of an instant in UTC.
function utcDayKey(d) {
  return new Date(d).toISOString().slice(0, 10);
}

// Epoch ms of 00:00:00 UTC on a 'YYYY-MM-DD' day key.
function utcDayStartMs(key) {
  return new Date(`${key}T00:00:00Z`).getTime();
}

// Daily partition for `table` containing the UTC day of `day`:
// { name: 'index_ticks_20260308', from: '2026-03-08', to: '2026-03-09' }.
function partitionSpec(table, day) {
  const from = utcDayKey(day);
  const to = utcDayKey(utcDayStartMs(from) + 86400000);
  return { name: `${table}_${from.replace(/-/g, '')}`, from, to };
}

// ---------- 1-second series ----------

// Composite membership must be stable: averaging whichever venues happen to
// have a bar that second steps the series by the cross-venue basis at every
// membership change, inflating realized sigma and breaking the
// offset-cancellation identity the dataset relies on. Forward-fill each venue
// up to ffCapS, and emit a composite second only when EVERY venue is fresh.
//
// perExch: Map(exchange -> Map(epochSec -> close)). Returns Map(epochSec -> mean).
function buildComposite(perExch, ffCapS = 60) {
  const composite = new Map();
  if (perExch.size === 0) return composite;
  let minSec = Infinity;
  let maxSec = -Infinity;
  for (const m of perExch.values()) {
    for (const sec of m.keys()) {
      if (sec < minSec) minSec = sec;
      if (sec > maxSec) maxSec = sec;
    }
  }
  const last = new Map(); // exchange -> { v, s }
  for (let s = minSec; s <= maxSec; s++) {
    let sum = 0;
    let n = 0;
    for (const [exch, m] of perExch) {
      const v = m.get(s);
      if (v !== undefined) last.set(exch, { v, s });
      const l = last.get(exch);
      if (l && s - l.s <= ffCapS) {
        sum += l.v;
        n += 1;
      }
    }
    if (n === perExch.size) composite.set(s, sum / n);
  }
  return composite;
}

// Latest composite value at or before `sec`, looking back at most maxLookback s.
function spotAt(composite, sec, maxLookback = 10) {
  for (let i = 0; i <= maxLookback; i++) {
    const v = composite.get(sec - i);
    if (v !== undefined) return v;
  }
  return null;
}

// Mean of the composite over the half-open window [fromSec, toSec) — the BRTI
// 60-second-average convention. null when less than half the seconds exist.
function spotAvg(composite, fromSec, toSec) {
  let sum = 0;
  let n = 0;
  for (let s = fromSec; s < toSec; s++) {
    const v = composite.get(s);
    if (v !== undefined) {
      sum += v;
      n += 1;
    }
  }
  return n >= (toSec - fromSec) / 2 ? sum / n : null;
}

// Per-second realized volatility of log returns over (endSec - windowS, endSec],
// each squared return divided by its elapsed seconds so gaps do not understate
// it. null when fewer than windowS / 4 returns exist.
function realizedSigma(composite, endSec, windowS) {
  let sumSq = 0;
  let n = 0;
  let prev = null;
  for (let s = endSec - windowS; s <= endSec; s++) {
    const v = composite.get(s);
    if (v === undefined) continue;
    if (prev !== null) {
      const r = Math.log(v / prev.v);
      const dt = s - prev.s;
      sumSq += (r * r) / dt;
      n += 1;
    }
    prev = { v, s };
  }
  if (n < windowS / 4) return null;
  return Math.sqrt(sumSq / n);
}

// Same estimator for irregular tick rows [{ sec, price }] ordered by time
// (the live processes read index_ticks). Steps longer than maxDt seconds are
// ignored. Returns { sigma, n, returns }: sigma is null below minN returns;
// `returns` collects the plain 1-second returns (for the bootstrap).
function sigmaFromTicks(rows, { maxDt = 10, minN = 0 } = {}) {
  let sumSq = 0;
  let n = 0;
  let prev = null;
  const returns = [];
  for (const r of rows) {
    if (prev) {
      const dt = Number(r.sec) - Number(prev.sec);
      if (dt > 0 && dt <= maxDt) {
        const ret = Math.log(r.price / prev.price);
        sumSq += (ret * ret) / dt;
        n += 1;
        if (dt === 1) returns.push(ret);
      }
    }
    prev = r;
  }
  return { sigma: n >= minN && n > 0 ? Math.sqrt(sumSq / n) : null, n, returns };
}

module.exports = {
  SETTLE_AVG_S,
  WINDOW_S,
  SIGMA_WINDOW_S,
  tauEff,
  utcDayKey,
  utcDayStartMs,
  partitionSpec,
  buildComposite,
  spotAt,
  spotAvg,
  realizedSigma,
  sigmaFromTicks
};
