'use strict';

// Scoring and trade-statistics helpers shared by the studies (pure; no I/O).

function sigmoid(v) {
  return 1 / (1 + Math.exp(-v));
}

// Mean squared error of a probability forecast. probOf(row) may return null to
// exclude a row; the score is over the rows that were scored. null if none.
function brier(rows, probOf) {
  let s = 0;
  let n = 0;
  for (const r of rows) {
    const p = probOf(r);
    if (p === null) continue;
    s += (p - r.y) ** 2;
    n += 1;
  }
  return n ? s / n : null;
}

// Mean negative log-likelihood; probabilities are clamped away from 0 and 1.
function logLoss(rows, probOf) {
  let s = 0;
  let n = 0;
  for (const r of rows) {
    const p = Math.min(1 - 1e-6, Math.max(1e-6, probOf(r)));
    s += r.y ? -Math.log(p) : -Math.log(1 - p);
    n += 1;
  }
  return n ? s / n : null;
}

// Largest peak-to-trough fall of the cumulative sum of pnls, in pnl units.
function maxDrawdown(pnls) {
  let cum = 0;
  let peak = 0;
  let mdd = 0;
  for (const p of pnls) {
    cum += p;
    if (cum > peak) peak = cum;
    if (peak - cum > mdd) mdd = peak - cum;
  }
  return mdd;
}

// Mean, sample standard deviation (n - 1) and t-statistic of per-trade pnls.
// tstat is null when it is undefined (fewer than 2 trades, or zero variance).
function tradeStats(pnls) {
  const n = pnls.length;
  const mean = n ? pnls.reduce((s, v) => s + v, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(pnls.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)) : 0;
  return { n, mean, sd, tstat: n > 1 && sd > 0 ? (mean / sd) * Math.sqrt(n) : null };
}

module.exports = { sigmoid, brier, logLoss, maxDrawdown, tradeStats };
