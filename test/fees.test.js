'use strict';

// Kalshi fee schedule: whole-order fees, amortised per-contract fees, and the
// float-rounding traps around them. No database, no network.

const { check, near, finish } = require('./helpers');
const { orderFee, feePerContract } = require('../src/lib/fees');
const C = require('../src/research/calibration');

// Published "fee for 100 contracts" table (same rows as test/math.test.js).
const TABLE = [
  [0.01, 0.07], [0.05, 0.34], [0.10, 0.63], [0.15, 0.90], [0.20, 1.12],
  [0.25, 1.32], [0.30, 1.47], [0.35, 1.60], [0.40, 1.68], [0.45, 1.74],
  [0.50, 1.75], [0.55, 1.74], [0.60, 1.68], [0.65, 1.60], [0.70, 1.47],
  [0.75, 1.32], [0.80, 1.12], [0.85, 0.90], [0.90, 0.63], [0.95, 0.34],
  [0.99, 0.07]
];

// --- whole-order fee against the published table -----------------------------
let tableOk = true;
for (const [p, fee] of TABLE) {
  if (!near(orderFee(p, 100), fee, 1e-9)) {
    tableOk = false;
    console.log(`  orderFee(${p}, 100) = ${orderFee(p, 100)}, official ${fee}`);
  }
}
check(`orderFee(p, 100) matches all ${TABLE.length} rows of the published table`, tableOk);

// The three prices where a naive Math.ceil overcharges a cent (float-ceiling lesson).
for (const p of [0.10, 0.20, 0.40]) {
  const naive = Math.ceil(7 * p * (1 - p) * 100) / 100;
  const official = TABLE.find(([q]) => q === p)[1];
  check(`naive ceil would be wrong at p=${p} but orderFee is exact`,
    naive > official + 1e-9 && near(orderFee(p, 100), official),
    `naive ${naive}, fee ${orderFee(p, 100)}`);
}

// --- per-order rounding: a small order pays the 1-cent minimum -----------------
check('a 1-lot at 50c pays 2c (1.75c rounded up)', near(orderFee(0.5, 1), 0.02));
check('a 1-lot at 10c pays the 1c minimum (0.63c rounded up)', near(orderFee(0.1, 1), 0.01));
check('a 1-lot at 1c still pays the 1c minimum', near(orderFee(0.01, 1), 0.01));
check('fee is never below 1c for any real order at a priced contract',
  [0.001, 0.01, 0.5, 0.99, 0.999].every((p) => orderFee(p, 1) >= 0.01 - 1e-12));
// Comment in fit-and-backtest says a 1-lot costs "1.6-14x the amortised figure" at tail prices.
const ratio10 = orderFee(0.10, 1) / feePerContract(0.10, 100);
const ratio01 = orderFee(0.01, 1) / feePerContract(0.01, 100);
check('1-lot vs 100-lot fee ratio at 10c is ~1.6x', near(ratio10, 1.587, 0.01), ratio10.toFixed(3));
check('1-lot vs 100-lot fee ratio at 1c is ~14x', near(ratio01, 14.29, 0.05), ratio01.toFixed(2));
check('fee scales with size: 1000 contracts at 50c = $17.50', near(orderFee(0.5, 1000), 17.5));
check('fee is monotone non-decreasing in order size',
  (() => {
    let last = 0;
    for (let n = 1; n <= 500; n++) {
      const f = orderFee(0.37, n);
      if (f < last - 1e-12) return false;
      last = f;
    }
    return true;
  })());

// --- shape of the schedule ------------------------------------------------------
let symmetric = true;
for (let c = 1; c <= 99; c++) {
  const p = c / 100;
  if (!near(orderFee(p, 100), orderFee(1 - p, 100), 1e-12)) symmetric = false;
}
check('fee(p) == fee(1 - p) at every whole cent (YES and NO cost the same)', symmetric);
check('fee peaks at 50c', [0.3, 0.4, 0.45, 0.55, 0.6, 0.7].every((p) => orderFee(p, 100) < orderFee(0.5, 100)));
check('fee is zero outside (0, 1) and for bad input',
  [0, 1, -0.2, 1.5, NaN, undefined].every((p) => orderFee(p, 100) === 0 && feePerContract(p) === 0));
check('fee is zero for a non-positive or non-numeric size',
  [0, -5, NaN, undefined].every((n) => orderFee(0.5, n) === 0));

// --- amortised per-contract fee ---------------------------------------------------
check('feePerContract defaults to a 100-contract order', feePerContract(0.5) === feePerContract(0.5, 100));
check('feePerContract(0.5) = $0.0175 per contract', near(feePerContract(0.5), 0.0175));
check('feePerContract(p, n) == orderFee(p, n) / n',
  [[0.2, 7], [0.5, 33], [0.83, 250]].every(([p, n]) => near(feePerContract(p, n), orderFee(p, n) / n, 1e-15)));
check('1-lot amortised fee at 50c is 2c per contract', near(feePerContract(0.5, 1), 0.02));

// calibration.js re-exports the same function (studies and the old tests import it there)
check('calibration.feePerContract is the shared implementation', C.feePerContract === feePerContract);

// --- fill math: cost of taking each side of a YES-denominated quote ----------------
// YES buys lift the ask; NO buys lift the NO ask, which is 1 - YES bid.
const bid = 0.42;
const ask = 0.45;
const yesCost = ask + feePerContract(ask);
const noPrice = 1 - bid;
const noCost = noPrice + feePerContract(noPrice);
check('buying YES costs the ask plus its fee', near(yesCost, 0.45 + 0.0174));
check('buying NO costs 1 - bid plus the fee at the NO price', near(noCost, 0.58 + feePerContract(0.58)));
check('crossing the spread both ways locks in a loss of at least the spread', yesCost + noCost > 1.0);

finish();
