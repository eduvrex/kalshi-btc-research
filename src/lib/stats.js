'use strict';

// Calibration statistics shared by the studies (pure; no I/O and no dependencies,
// so the demo in src/research/phantom-edge.js runs without a database or npm install).

const { feePerContract } = require('./fees');

function wilson(k, n) {
  if (n === 0) return [null, null];
  const z = 1.96;
  const p = k / n;
  const den = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const half = z * Math.sqrt(p * (1 - p) / n + (z * z) / (4 * n * n));
  return [(centre - half) / den, (centre + half) / den];
}

function newCell() {
  return { n: 0, k: 0, sumMid: 0, sumAsk: 0, sumBid: 0 };
}

function addObs(cell, mid, ask, bid, y) {
  cell.n += 1;
  cell.k += y;
  cell.sumMid += mid;
  cell.sumAsk += ask;
  cell.sumBid += bid;
}

function summarise(cell) {
  const n = cell.n;
  const realized = cell.k / n;
  const meanMid = cell.sumMid / n;
  const meanAsk = cell.sumAsk / n;
  const meanBid = cell.sumBid / n;
  // z is tested against the null "quoted price = true probability", so the SE
  // comes from the quoted price, not the realized frequency — otherwise k=0 or
  // k=n cells (the most extreme miscalibrations, and exactly the tail buckets
  // under study) get se=0 and silently drop out of the significance count.
  const se = Math.sqrt((meanMid * (1 - meanMid)) / n);
  const gap = realized - meanMid;
  const z = se > 0 ? gap / se : null;
  // EV of taking: buy YES at the ask, or buy NO at (1 - bid).
  const evYes = realized - meanAsk - feePerContract(meanAsk);
  const noPx = 1 - meanBid;
  const evNo = (1 - realized) - noPx - feePerContract(noPx);
  return { n, realized, meanMid, meanAsk, meanBid, se, gap, z, evYes, evNo };
}

// Per-market clustering, as described in
// reports/calibration-addendum-clustered-2026-08-28.md: one unit per market
// (the market's quoted price = mean of its qualifying candle quotes; the
// outcome counted once), because candles inside one market share an outcome
// and so overstate the effective sample. Not wired into the report generators;
// obs: [{ market, mid, ask, bid, y }]. Returns one record per market.
function clusterByMarket(obs) {
  const byMarket = new Map();
  for (const o of obs) {
    let c = byMarket.get(o.market);
    if (!c) {
      c = { market: o.market, n: 0, sumMid: 0, sumAsk: 0, sumBid: 0, y: o.y };
      byMarket.set(o.market, c);
    }
    c.n += 1;
    c.sumMid += o.mid;
    c.sumAsk += o.ask;
    c.sumBid += o.bid;
  }
  return [...byMarket.values()].map((c) => ({
    market: c.market,
    n: c.n,
    mid: c.sumMid / c.n,
    ask: c.sumAsk / c.n,
    bid: c.sumBid / c.n,
    y: c.y
  }));
}

// A calibration cell with one observation per market (see clusterByMarket).
function clusteredCell(obs) {
  const cell = newCell();
  for (const u of clusterByMarket(obs)) addObs(cell, u.mid, u.ask, u.bid, u.y);
  return cell;
}

// Inverse standard-normal CDF (Acklam's rational approximation, |err| < 1.2e-9).
// Used for the Bonferroni-adjusted critical value; a cruder erf-inverse
// approximation is not accurate enough that far into the tail.
function normInv(p) {
  if (!(p > 0) || !(p < 1)) return NaN;
  const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02,
             1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
  const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02,
             6.680131188771972e+01, -1.328068155288572e+01];
  const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00,
             -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
  const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00,
             3.754408661907416e+00];
  const pLow = 0.02425;
  let q;
  let x;
  if (p < pLow) {
    q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else if (p <= 1 - pLow) {
    q = p - 0.5;
    const r = q * q;
    x = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
        (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  } else {
    q = Math.sqrt(-2 * Math.log(1 - p));
    x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  return x;
}

// Two-sided critical value for family-wise alpha across nTests comparisons.
function bonferroniZ(nTests, alpha = 0.05) {
  const n = Math.max(1, nTests);
  return normInv(1 - alpha / (2 * n));
}

// Standard normal CDF via Numerical Recipes' Chebyshev erfc (frac err < 1.2e-7).
function erfc(x) {
  const z = Math.abs(x);
  const t = 2 / (2 + z);
  const ty = 4 * t - 2;
  const cof = [-1.3026537197817094, 6.4196979235649026e-1, 1.9476473204185836e-2,
    -9.561514786808631e-3, -9.46595344482036e-4, 3.66839497852761e-4, 4.2523324806907e-5,
    -2.0278578112534e-5, -1.624290004647e-6, 1.303655835580e-6, 1.5626441722e-8,
    -8.5238095915e-8, 6.529054439e-9, 5.059343495e-9, -9.91364156e-10, -2.27365122e-10,
    9.6467911e-11, 2.394038e-12, -6.886027e-12, 8.94487e-13, 3.13092e-13, -1.12708e-13,
    3.81e-16, 7.106e-15];
  let d = 0;
  let dd = 0;
  for (let j = cof.length - 1; j > 0; j--) {
    const tmp = d;
    d = ty * d - dd + cof[j];
    dd = tmp;
  }
  const ans = t * Math.exp(-z * z + 0.5 * (cof[0] + ty * d) - dd);
  return x >= 0 ? ans : 2 - ans;
}

function normalCdf(z) {
  return 0.5 * erfc(-z / Math.SQRT2);
}

module.exports = {
  wilson, newCell, addObs, summarise, clusterByMarket, clusteredCell, normInv, bonferroniZ, normalCdf
};
