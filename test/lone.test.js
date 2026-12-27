'use strict';

// The strict lone-flip count and its two baselines (src/research/cross-crypto/lone.js). Hand-made windows and
// simulated markets with fixed seeds; no database, network or downloaded files.

const { check, near, finish } = require('./helpers');
const { simulateData } = require('../src/research/cross-crypto/simulate');
const T = require('../src/research/cross-crypto/tests');
const L = require('../src/research/cross-crypto/lone');

const sum = (list) => list.reduce((s, v) => s + v, 0);

// --- chances -----------------------------------------------------------------------------------------
{
  const p = [0.1, 0.2, 0.3];
  const apart = L.flipChances(p, 0);
  check('independent: only one coin flips with p times the others not flipping',
    near(apart.only[0], 0.1 * 0.8 * 0.7) && near(apart.only[2], 0.3 * 0.9 * 0.8));
  check('the chances of 0, 1, 2 and 3 flips add to 1', near(sum(apart.count), 1) && near(apart.count[1], sum(apart.only)) && near(apart.count[3], 0.006));
  const nine = Array(9).fill(0.1);
  const linked = L.flipChances(nine, 0.75);
  check('linked coins flip alone less often than independent ones', sum(linked.only) < sum(L.flipChances(nine, 0).only) / 2);
  const pair = L.flipChances([0.1, 0.1], 0.6);
  check('two linked coins: flipping alone plus flipping together is the quoted chance', near(pair.only[0] + pair.count[2], 0.1, 1e-6), (pair.only[0] + pair.count[2]).toFixed(7));
  const same = L.flipChances(p, Array(3).fill(Math.sqrt(0.5)));
  check('equal loadings are the same as one correlation', same.only.every((v, i) => near(v, L.flipChances(p, 0.5).only[i])));
}

// --- counting ----------------------------------------------------------------------------------------
function windowOf(prices, results) {
  return { close: 900, day: 0, business: true, coins: prices.map((p, i) => ({ yes: results[i], bid: [, , , p - 0.01], ask: [, , , p + 0.01], volume: [] })) };
}
const data = (w) => ({ coins: Array(w.coins.length).fill('X'), windows: [w] });
const one = (w, options) => L.loneInWindow(L.loneGroups(data(w))[0], 0.5, options).observed;
{
  const up = [...Array(8).fill(0.9), 0.5];
  const two = windowOf(up, [0, 0, 1, 1, 1, 1, 1, 1, 1]);
  check('two coins reversing together are two flips in P2', T.lateSetups(data(two)).filter((s) => s.flipped).length === 2);
  check('and no lone flip', one(two) === 0 && one(two, { strict: true }) === 0);
  const alone = windowOf(up, [0, 1, 1, 1, 1, 1, 1, 1, 1]);
  check('one coin reversing while the rest hold is a lone flip', one(alone) === 1 && one(alone, { strict: true }) === 1);
  const undecided = windowOf(up, [0, 1, 1, 1, 1, 1, 1, 1, 0]);
  check('the stricter count also needs the undecided coin to end with the group', one(undecided) === 1 && one(undecided, { strict: true }) === 0);
  const down = windowOf(up.map((p) => 1 - p), [1, 0, 0, 0, 0, 0, 0, 0, 0]);
  check('the same when the group was quoted down', one(down) === 1 && one(down, { strict: true }) === 1);
  const group = L.loneGroups(data(alone))[0];
  check('the other coin\'s chance of ending with the group is its midpoint', near(group.others[0].flipChance, 0.5) && group.coins.length === 8);
  const thin = L.loneInWindow(group, 0.5, { attribute: (c) => c.coin === 0 });
  check('the thin-market split counts one coin\'s lone flips and their share of the expectation', thin.observed === 1 && near(thin.expected, L.flipChances(Array(8).fill(0.1), 0.5).only[0]));
}

// --- simulated markets: every price is the true chance and the coins share one factor -------------------
{
  const sim = simulateData({ days: 25, seed: 11 });
  const rho = L.fitRho(sim.windows);
  check('the fitted correlation is close to the simulated one', rho > 0.7 && rho < 0.85, rho.toFixed(3));
  const groups = L.loneGroups(sim);
  // Bitcoin moves with the factor alone; the others share 0.75 of their moves with it.
  const truth = [0.995, ...Array(8).fill(Math.sqrt(0.75))];
  const fair = L.loneRatio(groups, truth, { draws: 200 });
  check('fair markets, true correlations: lone flips as often as expected', Math.abs(fair.value - 1) < 0.2, fair.value.toFixed(3));
  check('the independent baseline expects far too many', L.loneRatio(groups, 0, { draws: 200 }).value < 0.7);
  const options = { runs: 40, draws: 100 };
  const none = L.detectionRate(groups, rho, 0, options);
  const many = L.detectionRate(groups, rho, 0.08, options);
  check('planted check: rarely raised with nothing pushed, nearly always with many pushes', none < 0.15 && many > 0.9, `${none} and ${many}`);
  check('the planted check repeats with the same seed', L.detectionRate(groups, rho, 0.02, options) === L.detectionRate(groups, rho, 0.02, options));
}

finish();
