'use strict';

// Lone flips, strictly: one coin settles against its quote and the coins quoted with it settle as quoted.
// P2 in tests.js counts every set-up coin that reverses, also when several reverse together.
//
// Added on 27 December 2026, after the results were known and after an outside review. Not one of the planned tests.
//
// Two fair baselines, both with the quoted midpoints as each coin's chance of ending on its quoted side:
//   independent  the coins end independently of each other (not true of these coins; shown for comparison)
//   linked       a one-factor Gaussian copula with one correlation, fitted on the development period only
//
// Usage: node src/research/cross-crypto/lone.js   (needs the markets and candles downloads; takes a few minutes)

const T = require('./tests');
const { midAt } = require('./data');
const { loadPeriod, PERIODS } = require('./run');
const { normalCdf, normInv } = require('../../lib/stats');

// The common factor, integrated on a fixed grid.
const NODES = Array.from({ length: 161 }, (_, i) => -8 + i * 0.1);
const WEIGHTS = NODES.map((x) => (0.1 * Math.exp((-x * x) / 2)) / Math.sqrt(2 * Math.PI));

const clip = (p) => Math.min(1 - 1e-12, Math.max(1e-12, p));
const threshold = (p) => normInv(clip(p));
const given = (t, rho, factor) => clip(normalCdf((t - Math.sqrt(rho) * factor) / Math.sqrt(1 - rho)));

// For coins that each flip with chance p[i]: the chance that only coin i flips, for each i, and the
// chances of 0, 1, 2 and 3 or more flips. rho is one correlation for every pair, or one loading per coin.
function flipChances(p, rho) {
  const only = p.map(() => 0);
  const count = [0, 0, 0, 0];
  const t = p.map(threshold);
  const squared = p.map((_, i) => (Array.isArray(rho) ? rho[i] ** 2 : rho));
  const linked = squared.some((v) => v > 0);
  (linked ? NODES : [0]).forEach((factor, k) => {
    const weight = linked ? WEIGHTS[k] : 1;
    const q = linked ? t.map((v, i) => given(v, squared[i], factor)) : p.map(clip);
    const none = q.reduce((product, v) => product * (1 - v), 1);
    const dist = [1, 0, 0, 0];
    for (const v of q) {
      dist[3] += dist[2] * v;
      for (let m = 2; m > 0; m--) dist[m] = dist[m] * (1 - v) + dist[m - 1] * v;
      dist[0] *= 1 - v;
    }
    q.forEach((v, i) => { only[i] += weight * none * (v / (1 - v)); });
    dist.forEach((v, m) => { count[m] += weight * v; });
  });
  return { only, count };
}

// Golden-section search for the highest point between 0 and 0.99.
function maximise(f) {
  let [low, high] = [0, 0.99];
  const golden = (Math.sqrt(5) - 1) / 2;
  let [a, b] = [high - golden * (high - low), low + golden * (high - low)];
  let [fa, fb] = [f(a), f(b)];
  while (high - low > 0.002) {
    if (fa < fb) {
      [low, a, fa] = [a, b, fb];
      b = low + golden * (high - low);
      fb = f(b);
    } else {
      [high, b, fb] = [b, a, fa];
      a = high - golden * (high - low);
      fa = f(a);
    }
  }
  return (low + high) / 2;
}

// The correlation that makes the yes/no results of all quoted coins most likely, given their midpoints.
function fitRho(windows, left = T.DECISION) {
  const rows = windows.map((w) => w.coins.flatMap((m) => {
    const mid = midAt(m, left);
    return mid === null ? [] : [[threshold(mid), m.yes]];
  })).filter((row) => row.length > 1);
  const logLikelihood = (rho) => rows.reduce((sum, row) => sum + Math.log(NODES.reduce((total, factor, k) =>
    total + WEIGHTS[k] * row.reduce((product, [t, yes]) => {
      const q = given(t, rho, factor);
      return product * (yes ? q : 1 - q);
    }, 1), 0)), 0);
  return maximise(logLikelihood);
}

// The same likelihood with a loading for each coin (two coins' correlation is the product of theirs), so
// coins that move with the others less are allowed to flip alone more often.
function fitLoadings(windows, start, left = T.DECISION) {
  const rows = windows.map((w) => w.coins.flatMap((m, i) => {
    const mid = midAt(m, left);
    return mid === null ? [] : [[i, threshold(mid), m.yes]];
  })).filter((row) => row.length > 1);
  const loadings = Array(windows[0].coins.length).fill(start);
  const chance = (a, [, t, yes], factor) => {
    const q = given(t, a * a, factor);
    return yes ? q : 1 - q;
  };
  for (let sweep = 0; sweep < 3; sweep++) {
    for (let coin = 0; coin < loadings.length; coin++) {
      // Everything but this coin, per window and factor node, is worked out once.
      const mine = rows.flatMap((row) => {
        const own = row.find((r) => r[0] === coin);
        if (!own) return [];
        const rest = NODES.map((factor, k) => row.reduce((product, r) => (r === own ? product : product * chance(loadings[r[0]], r, factor)), WEIGHTS[k]));
        return [{ own, rest }];
      });
      const logLikelihood = (a) => mine.reduce((sum, { own, rest }) =>
        sum + Math.log(NODES.reduce((total, factor, k) => total + rest[k] * chance(a, own, factor), 0)), 0);
      loadings[coin] = maximise(logLikelihood);
    }
  }
  return loadings;
}

// One group per window: the set-up coins (quoted 70¢ or more on the same side as at least 6 others), and the
// other quoted coins with their chance of ending on that side.
function loneGroups(data, cuts, { left = T.DECISION } = {}) {
  const byWindow = new Map();
  for (const s of T.lateSetups(data, { left })) {
    if (!byWindow.has(s.index)) byWindow.set(s.index, []);
    byWindow.get(s.index).push(s);
  }
  return [...byWindow].map(([index, setups]) => {
    const w = data.windows[index];
    const side = (w.coins[setups[0].coin].yes === 1) !== setups[0].flipped; // true: the group was quoted YES
    const inGroup = new Set(setups.map((s) => s.coin));
    const others = w.coins.flatMap((market, i) => {
      const mid = midAt(market, left);
      if (mid === null || inGroup.has(i)) return [];
      return [{ coin: i, flipChance: side ? 1 - mid : mid, flipped: (market.yes === 1) !== side }];
    });
    return {
      index, day: w.day, business: w.business, others,
      coins: setups.map((s) => ({
        coin: s.coin, flipChance: 1 - s.price, flipped: s.flipped,
        thin: Boolean(cuts) && T.isThin(w.coins[s.coin], cuts[s.coin])
      }))
    };
  });
}

const loadingsFor = (coins, rho) => (Array.isArray(rho) ? coins.map((c) => rho[c.coin]) : rho);

// Observed and expected lone flips in one window.
//   strict    false: exactly one set-up coin flips and the other set-up coins do not
//             true:  as well, every other quoted coin ends on the group's side
//   attribute which lone coin to count, for the thin-market split
function loneInWindow(group, rho, { strict = false, attribute = () => true } = {}) {
  const all = strict ? [...group.coins, ...group.others] : group.coins;
  const { only } = flipChances(all.map((c) => c.flipChance), loadingsFor(all, rho));
  const flipped = all.filter((c) => c.flipped);
  const observed = flipped.length === 1 && group.coins.includes(flipped[0]) && attribute(flipped[0]) ? 1 : 0;
  const expected = group.coins.reduce((sum, c, i) => sum + (attribute(c) ? only[i] : 0), 0);
  return { observed, expected };
}

function loneRatio(groups, rho, { strict, attribute, ...options } = {}) {
  const totals = T.dayTotals(2);
  let [observed, expected] = [0, 0];
  for (const group of groups) {
    const r = loneInWindow(group, rho, { strict, attribute });
    totals.add(group.day, [r.observed, r.expected]);
    observed += r.observed;
    expected += r.expected;
  }
  const result = T.estimate(totals, (s) => s[0] / s[1], 1, options);
  return result && { ...result, observed, expected, windows: groups.length };
}

// How many set-up coins flipped together, against what each baseline expects.
function togetherness(groups, rho) {
  const observed = [0, 0, 0, 0];
  const expected = [0, 0, 0, 0];
  for (const group of groups) {
    observed[Math.min(3, group.coins.filter((c) => c.flipped).length)] += 1;
    flipChances(group.coins.map((c) => c.flipChance), loadingsFor(group.coins, rho)).count.forEach((v, m) => { expected[m] += v; });
  }
  return { observed, expected };
}

// Planted check. Outcomes are simulated from the linked baseline on the real quotes. In a share of the
// set-up windows one set-up coin, picked at random, is then made to settle against its quote. The quotes do
// not move. Returns how often the 95% interval of the strict-group ratio ends up entirely above 1.
function detectionRate(groups, rho, share, { runs = 200, seed = 1, draws = 400 } = {}) {
  const random = T.makeRandom(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const prepared = groups.map((g) => ({
    day: g.day,
    thresholds: g.coins.map((c) => threshold(c.flipChance)),
    loadings: g.coins.map((c) => Math.sqrt(Array.isArray(rho) ? rho[c.coin] ** 2 : rho)),
    expected: loneInWindow(g, rho).expected
  }));
  let caught = 0;
  for (let run = 0; run < runs; run++) {
    const totals = T.dayTotals(2);
    for (const g of prepared) {
      const factor = gauss();
      const flipped = g.thresholds.map((t, i) => g.loadings[i] * factor + Math.sqrt(1 - g.loadings[i] ** 2) * gauss() < t);
      if (random() < share) flipped[Math.floor(random() * flipped.length)] = true;
      totals.add(g.day, [flipped.filter(Boolean).length === 1 ? 1 : 0, g.expected]);
    }
    if (T.estimate(totals, (s) => s[0] / s[1], 1, { draws, seed: run + 1 }).low > 1) caught += 1;
  }
  return caught / runs;
}

module.exports = { flipChances, fitRho, fitLoadings, loneGroups, loneInWindow, loneRatio, togetherness, detectionRate };

function main() {
  const fs = require('fs');
  const path = require('path');
  const { cuts } = JSON.parse(fs.readFileSync(path.join(__dirname, 'frozen.json'), 'utf8'));
  const data = Object.fromEntries(Object.keys(PERIODS).map((name) => [name, loadPeriod(name)]));
  const groups = Object.fromEntries(Object.entries(data).map(([name, d]) => [name, loneGroups(d, cuts)]));
  const all = Object.values(groups).flat();
  const rho = fitRho(data.development.windows);
  const setupWindows = new Set(groups.development.map((g) => g.index));
  const rhoSetups = fitRho(data.development.windows.filter((_, i) => setupWindows.has(i)));

  const flips = all.reduce((sum, g) => sum + g.coins.filter((c) => c.flipped).length, 0);
  console.log(`\nSet-up windows ${all.length}, set-up coins ${all.reduce((s, g) => s + g.coins.length, 0)}, coin flips ${flips}`);
  console.log(`Correlation fitted on the development period: ${rho.toFixed(3)} (on its set-up windows only: ${rhoSetups.toFixed(3)})`);

  const show = (label, list, options = {}) => {
    const linked = loneRatio(list, rho, options);
    const apart = loneRatio(list, 0, options);
    console.log(`  ${label.padEnd(36)} observed ${String(linked.observed).padStart(4)} | linked ${linked.expected.toFixed(1).padStart(6)}, ratio ${linked.value.toFixed(2)} [${linked.low.toFixed(2)}, ${linked.high.toFixed(2)}] | independent ${apart.expected.toFixed(1).padStart(6)}, ratio ${apart.value.toFixed(2)} [${apart.low.toFixed(2)}, ${apart.high.toFixed(2)}]`);
  };
  const sets = [['all three periods', all], ['November (development)', groups.development], ['December (confirmation)', groups.confirmation], ['23 Oct to 1 Nov (replication)', groups.replication]];
  for (const strict of [false, true]) {
    console.log(strict ? '\nOne set-up coin flips and every other quoted coin ends on the quoted side' : '\nExactly one set-up coin flips');
    for (const [label, list] of sets) show(label, list, { strict });
    show('after hours', all.filter((g) => !g.business), { strict });
    show('business hours', all.filter((g) => g.business), { strict });
    show('the lone coin was thin', all, { strict, attribute: (c) => c.thin });
  }

  console.log('\nSet-up coins flipping together: windows with 0, 1, 2, 3 or more flips');
  const linked = togetherness(all, rho);
  const apart = togetherness(all, 0);
  console.log(`  observed     ${linked.observed.join(', ')}`);
  console.log(`  linked       ${linked.expected.map((v) => v.toFixed(0)).join(', ')}`);
  console.log(`  independent  ${apart.expected.map((v) => v.toFixed(0)).join(', ')}`);

  console.log('\nSame ratio (all periods, exactly one) at other correlations');
  for (const other of [rho - 0.1, rho - 0.05, rhoSetups, rho + 0.05, rho + 0.1]) {
    const r = loneRatio(all, other);
    console.log(`  ${other.toFixed(3)}  ${r.value.toFixed(2)} [${r.low.toFixed(2)}, ${r.high.toFixed(2)}]`);
  }

  console.log('\nWith a loading for each coin, fitted on the development period');
  const loadings = fitLoadings(data.development.windows, Math.sqrt(rho));
  console.log(`  loadings ${loadings.map((v, i) => `${data.development.coins[i]} ${v.toFixed(3)}`).join(', ')}`);
  for (const [label, list] of sets) {
    const [a, b] = [false, true].map((strict) => loneRatio(list, loadings, { strict }));
    console.log(`  ${label.padEnd(36)} exactly one ${a.value.toFixed(2)} [${a.low.toFixed(2)}, ${a.high.toFixed(2)}], all others too ${b.value.toFixed(2)} [${b.low.toFixed(2)}, ${b.high.toFixed(2)}]`);
  }

  console.log('\nEach period with a correlation fitted on itself');
  for (const [name, d] of Object.entries(data)) {
    const own = fitRho(d.windows);
    const r = loneRatio(groups[name], own);
    console.log(`  ${name.padEnd(14)} ${own.toFixed(3)}  ${r.value.toFixed(2)} [${r.low.toFixed(2)}, ${r.high.toFixed(2)}]`);
  }

  console.log('\nPlanted check: share of set-up windows with one random set-up coin pushed, and how often it is caught');
  for (const share of [0, 0.0025, 0.005, 0.0075, 0.01, 0.015, 0.02, 0.025, 0.03]) {
    console.log(`  ${(share * 100).toFixed(2).padStart(5)}% (${Math.round(share * all.length)} windows)  caught in ${(100 * detectionRate(all, rho, share)).toFixed(1)}% of 200 runs`);
  }
}

if (require.main === module) main();
