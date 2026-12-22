'use strict';

// Kalshi taker fee schedule (pure; no I/O).
//
// fee for one ORDER = round_up_to_cent(0.07 * C * P * (1 - P)) dollars, for C
// contracts at price P (published schedule, effective 2026-02-05). The
// epsilon matters: 7 * 0.10 * 0.90 * 100 evaluates to 63.00000000000001 in
// IEEE754, and a naive ceil turns the official $0.63 into $0.64. See
// lessons/float-ceiling-fee-bug.md and the full-table check in
// test/math.test.js.

const EPS = 1e-9;

// Whole-order fee in dollars.
function orderFee(p, contracts) {
  if (!(p > 0) || !(p < 1) || !(contracts > 0)) return 0;
  return Math.ceil(7 * p * (1 - p) * contracts - EPS) / 100;
}

// Fee per contract when the order is `orderSize` contracts (the per-order
// ceil-to-cent is amortised over the order; a literal 1-lot pays the $0.01
// minimum, which at tail prices is many times the amortised figure).
function feePerContract(p, orderSize = 100) {
  if (!(p > 0) || !(p < 1)) return 0;
  return orderFee(p, orderSize) / orderSize;
}

module.exports = { orderFee, feePerContract };
