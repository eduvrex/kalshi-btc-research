'use strict';

// Minimal check/finish helpers shared by the test files (same PASS/FAIL output
// style as test/math.test.js). No dependencies, no database, no network.

let fail = 0;
let total = 0;

function check(name, ok, detail) {
  total += 1;
  console.log((ok ? 'PASS' : 'FAIL') + ': ' + name + (detail ? ` (${detail})` : ''));
  if (!ok) fail += 1;
}

function near(a, b, tol = 1e-9) {
  return Math.abs(a - b) <= tol;
}

// Deterministic PRNG so synthetic-data tests are reproducible.
function makeRng(seed) {
  let s = seed;
  return function rnd() {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

function finish() {
  console.log(fail === 0 ? '\nAll checks passed.' : `\n${fail} check(s) FAILED.`);
  process.exit(fail ? 1 : 0);
}

module.exports = { check, near, makeRng, finish, count: () => total };
