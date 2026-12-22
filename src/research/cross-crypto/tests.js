'use strict';

// The tests from PLAN.md. Pure functions over the shape described in data.js.
// Every statistic is built from per-day totals, so whole days can be resampled.

const { midAt, isBusinessTime, utcDay, MINUTE } = require('./data');
const { normalCdf } = require('../../lib/stats');

const CLEAR = 0.7;           // "clearly on one side"
const AGREE = 6;             // how many of the other coins must be
const DECISION = 3;          // minutes left at the decision quote
const CAP = 5;               // cap on standardised own moves
const FOLLOW = 5;            // minutes in which a push can fade
const PLACEBO = [7, 8, 9];   // nth minute after the close, used as ordinary minutes

function makeRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Totals per day: add(day, values) sums a fixed-length vector for that day.
function dayTotals(size) {
  const days = new Map();
  return {
    days,
    add(day, values) {
      let total = days.get(day);
      if (!total) days.set(day, (total = new Float64Array(size)));
      for (let i = 0; i < size; i++) total[i] += values[i] || 0;
    }
  };
}

// Point estimate, 95% interval from resampling days, and a two-sided p-value against `expected`.
function estimate(totals, statistic, expected, { draws = 2000, seed = 1 } = {}) {
  const days = [...totals.days.values()];
  if (days.length < 2) return null;
  const size = days[0].length;
  const sum = (list) => {
    const out = new Float64Array(size);
    for (const day of list) for (let i = 0; i < size; i++) out[i] += day[i];
    return out;
  };
  const value = statistic(sum(days));
  const random = makeRandom(seed);
  const resampled = [];
  for (let b = 0; b < draws; b++) {
    const v = statistic(sum(days.map(() => days[Math.floor(random() * days.length)])));
    if (Number.isFinite(v)) resampled.push(v);
  }
  resampled.sort((a, b) => a - b);
  const mean = resampled.reduce((s, v) => s + v, 0) / resampled.length;
  const se = Math.sqrt(resampled.reduce((s, v) => s + (v - mean) ** 2, 0) / (resampled.length - 1));
  const z = (value - expected) / se;
  return {
    value, expected, se, z,
    low: resampled[Math.floor(resampled.length * 0.025)],
    high: resampled[Math.floor(resampled.length * 0.975)],
    p: 2 * (1 - normalCdf(Math.abs(z))),
    detectable: 2.8 * se, // smallest shift seen 80% of the time at the 5% level
    days: days.length
  };
}

// Holm correction: returns adjusted p-values in the input order.
function holm(pValues) {
  const order = pValues.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]);
  const out = [];
  let running = 0;
  order.forEach(([p, i], rank) => {
    running = Math.max(running, Math.min(1, p * (pValues.length - rank)));
    out[i] = running;
  });
  return out;
}

// ---------- P1: do outcomes move together? ----------

function linkedOutcomes(data, options) {
  const n = data.coins.length;
  const pairs = [];
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) pairs.push([i, j]);
  const totals = dayTotals(pairs.length * 5 + 2 + n * 2);
  const tail = pairs.length * 5;
  for (const w of data.windows) {
    const y = w.coins.map((m) => (m ? m.yes : null));
    const row = new Float64Array(tail + 2 + n * 2);
    pairs.forEach(([i, j], k) => {
      if (y[i] === null || y[j] === null) return;
      row.set([1, y[i], y[j], y[i] * y[j], 0], k * 5);
    });
    if (y.every((v) => v !== null)) {
      row[tail] = 1;
      row[tail + 1] = y.every((v) => v === y[0]) ? 1 : 0;
      y.forEach((v, i) => { row[tail + 2 + i] = v; });
    }
    totals.add(w.day, row);
  }
  const correlation = (s, k) => {
    const [c, a, b, ab] = [s[k * 5], s[k * 5 + 1], s[k * 5 + 2], s[k * 5 + 3]];
    const [pa, pb] = [a / c, b / c];
    return (ab / c - pa * pb) / Math.sqrt(pa * (1 - pa) * pb * (1 - pb));
  };
  const result = estimate(totals, (s) => pairs.reduce((sum, _, k) => sum + correlation(s, k), 0) / pairs.length, 0, options);
  const all = [...totals.days.values()].reduce((s, d) => s.map((v, i) => v + d[i]), new Float64Array(tail + 2 + n * 2));
  const yes = data.coins.map((_, i) => all[tail + 2 + i] / all[tail]);
  return {
    ...result,
    windows: data.windows.length,
    pairs: pairs.map(([i, j], k) => ({ a: data.coins[i], b: data.coins[j], correlation: correlation(all, k) })),
    allSame: all[tail + 1] / all[tail],
    allSameIfUnrelated: yes.reduce((p, v) => p * v, 1) + yes.reduce((p, v) => p * (1 - v), 1)
  };
}

// ---------- P2: do lone coins flip more than priced? ----------

// Every market where the coin and enough of the others are clearly on the same side at `left` minutes.
// With agree = false: the coin is clearly on one side but the others are not with it.
function lateSetups(data, { left = DECISION, clear = CLEAR, need = AGREE, agree = true, skip = -1 } = {}) {
  const found = [];
  data.windows.forEach((w, index) => {
    const mids = w.coins.map((m, i) => (i === skip ? null : midAt(m, left)));
    const up = mids.filter((m) => m !== null && m >= clear).length;
    const down = mids.filter((m) => m !== null && m <= 1 - clear).length;
    const others = mids.filter((m) => m !== null).length - 1;
    mids.forEach((mid, i) => {
      if (mid === null || others < need) return;
      const yes = mid >= clear;
      if (!yes && mid > 1 - clear) return;
      const together = (yes ? up : down) - 1 >= need;
      if (together !== agree) return;
      found.push({ index, coin: i, day: w.day, business: w.business, price: yes ? mid : 1 - mid, flipped: (w.coins[i].yes === 1) !== yes });
    });
  });
  return found;
}

function flipRatio(setups, options) {
  const totals = dayTotals(3);
  for (const s of setups) totals.add(s.day, [1, s.flipped ? 1 : 0, 1 - s.price]);
  const result = estimate(totals, (s) => s[1] / s[2], 1, options);
  return result && {
    ...result,
    markets: setups.length,
    flips: setups.filter((s) => s.flipped).length,
    priced: setups.reduce((sum, s) => sum + 1 - s.price, 0)
  };
}

const loneFlips = (data, options) => flipRatio(lateSetups(data, options), options);

// ---------- P3: do late moves look like pushes? ----------

// Own moves per coin and minute. Betas and scales can be passed in, so they are only ever fitted on the development period.
function ownMoves(data, fitted) {
  const returns = data.spot.map(({ price }) => {
    const r = new Float64Array(price.length).fill(NaN);
    for (let m = 1; m < price.length; m++) r[m] = Math.log(price[m] / price[m - 1]);
    return r;
  });
  const btc = returns[0];
  const model = fitted || returns.map((r) => {
    let [xy, xx, yy, n] = [0, 0, 0, 0];
    for (let m = 0; m < r.length; m++) if (Number.isFinite(r[m]) && Number.isFinite(btc[m])) { xy += r[m] * btc[m]; xx += btc[m] ** 2; yy += r[m] ** 2; n++; }
    const beta = xy / xx;
    return { beta, scale: Math.sqrt((yy - beta * xy) / n) };
  });
  const moves = returns.map((r, i) => r.map((v, m) => v - (i === 0 ? 0 : model[i].beta) * (i === 0 ? 0 : btc[m])));
  return { moves, model };
}

const capped = (v) => Math.max(-CAP, Math.min(CAP, v));

// [how much of the move was given back, size of the move] for the minute at index m.
function giveBack(move, scale, m) {
  const x = capped(move[m] / scale);
  let after = 0;
  for (let k = 1; k <= FOLLOW; k++) after += capped(move[m + k] / scale);
  return Number.isFinite(x) && Number.isFinite(after) ? [-Math.sign(x) * after, Math.abs(x)] : null;
}

// Per-day totals, so periods can be joined before resampling.
function pushAndFadeTotals(data, own, { undecided = [0.2, 0.8], keep = () => true } = {}) {
  const totals = dayTotals(5);
  data.windows.forEach((w) => {
    const closeMinute = w.close / MINUTE - data.start;
    for (let i = 1; i < data.coins.length; i++) {
      const mid = midAt(w.coins[i], 1);
      if (mid === null || mid < undecided[0] || mid > undecided[1] || !keep(w, i)) continue;
      const { scale } = own.model[i];
      const last = giveBack(own.moves[i], scale, closeMinute - 1);
      const ordinary = PLACEBO.map((nth) => giveBack(own.moves[i], scale, closeMinute + nth - 1));
      if (!last || ordinary.some((v) => !v)) continue;
      totals.add(w.day, [last[0], last[1], ordinary.reduce((s, v) => s + v[0], 0), ordinary.reduce((s, v) => s + v[1], 0), 1]);
    }
  });
  return totals;
}

function fadeFromTotals(parts, options) {
  const totals = dayTotals(5);
  for (const part of parts) for (const [day, values] of part.days) totals.add(day, values);
  const result = estimate(totals, (s) => s[0] / s[1] - s[2] / s[3], 0, options);
  if (!result) return null;
  const all = [...totals.days.values()].reduce((s, d) => s.map((v, i) => v + d[i]), new Float64Array(5));
  return { ...result, markets: all[4], finalMinute: all[0] / all[1], ordinaryMinutes: all[2] / all[3] };
}

const pushAndFade = (data, own, options) => fadeFromTotals([pushAndFadeTotals(data, own, options)], options);

// ---------- P4 and P5: are results less predictable? ----------

function surpriseGap(data, groupOf, { left = DECISION, ...options } = {}) {
  const totals = dayTotals(6);
  data.windows.forEach((w) => {
    w.coins.forEach((market, i) => {
      const mid = midAt(market, left);
      const group = mid === null ? null : groupOf(w, i, market);
      if (group !== 0 && group !== 1) return;
      const row = [0, 0, 0, 0, 0, 0];
      row[group * 3] = (market.yes - mid) ** 2;
      row[group * 3 + 1] = mid * (1 - mid);
      row[group * 3 + 2] = 1;
      totals.add(w.day, row);
    });
  });
  const result = estimate(totals, (s) => s[0] / s[1] - s[3] / s[4], 0, options);
  if (!result) return null;
  const all = [...totals.days.values()].reduce((s, d) => s.map((v, i) => v + d[i]), new Float64Array(6));
  return { ...result, first: all[0] / all[1], second: all[3] / all[4], markets: [all[2], all[5]] };
}

const afterHoursGap = (data, options) => surpriseGap(data, (w) => (w.business ? 1 : 0), options);

const tradedBy = (market, left) => {
  let sum = 0;
  for (let l = left; l <= 14; l++) sum += market.volume[l] || 0;
  return sum;
};

// Bottom and top quarter of contracts traded by 4 minutes before the close, coin by coin.
function volumeCuts(data) {
  return data.coins.map((_, i) => {
    const v = data.windows.map((w) => w.coins[i]).filter(Boolean).map((m) => tradedBy(m, 4)).sort((a, b) => a - b);
    return [v[Math.floor(v.length * 0.25)], v[Math.floor(v.length * 0.75)]];
  });
}

const isThin = (market, cut) => tradedBy(market, 4) <= cut[0];
const isBusy = (market, cut) => tradedBy(market, 4) >= cut[1];
const thinGap = (data, cuts, options) => surpriseGap(data, (w, i, m) => (isThin(m, cuts[i]) ? 0 : isBusy(m, cuts[i]) ? 1 : null), options);

// ---------- P6: is the price easier to move after hours? ----------

const BINS = 400;
const binOf = (logValue) => Math.max(0, Math.min(BINS - 1, Math.floor((logValue + 40) * 10))); // log impact from -40 to 0

function easeOfMoving(data, own, options) {
  const n = data.coins.length - 1;
  const totals = dayTotals(n * 2 * BINS);
  for (let i = 1; i < data.coins.length; i++) {
    const { price, volume } = data.spot[i];
    for (let m = 1; m < price.length; m++) {
      const move = Math.abs(own.moves[i][m]);
      const dollars = volume[m] * price[m];
      if (!(move > 0) || !(dollars > 0)) continue;
      const t = (data.start + m) * MINUTE;
      const day = utcDay(t);
      let total = totals.days.get(day);
      if (!total) totals.days.set(day, (total = new Float64Array(n * 2 * BINS)));
      total[((i - 1) * 2 + (isBusinessTime(t) ? 1 : 0)) * BINS + binOf(Math.log(move / dollars))] += 1;
    }
  }
  const median = (s, offset) => {
    let count = 0;
    for (let b = 0; b < BINS; b++) count += s[offset + b];
    let seen = 0;
    for (let b = 0; b < BINS; b++) {
      seen += s[offset + b];
      if (seen >= count / 2) return -40 + (b + 1 - (seen - count / 2) / s[offset + b]) / 10;
    }
    return NaN;
  };
  const gaps = (s) => Array.from({ length: n }, (_, i) => median(s, i * 2 * BINS) - median(s, (i * 2 + 1) * BINS));
  const log = estimate(totals, (s) => gaps(s).reduce((a, b) => a + b, 0) / n, 0, { draws: 500, ...options });
  if (!log) return null;
  const all = new Float64Array(n * 2 * BINS);
  for (const d of totals.days.values()) for (let b = 0; b < all.length; b++) all[b] += d[b];
  return {
    ...log, value: Math.exp(log.value), low: Math.exp(log.low), high: Math.exp(log.high), expected: 1, detectable: Math.exp(log.detectable) - 1,
    coins: gaps(all).map((g, i) => ({ coin: data.coins[i + 1], ratio: Math.exp(g) }))
  };
}

// ---------- F1: finishing just across the line ----------

// Margins in the direction most other coins finished, in units of the coin's own recent typical margin.
function alignedMargins(data) {
  const recent = data.coins.map(() => []);
  const out = [];
  for (const w of data.windows) {
    w.coins.forEach((market, i) => {
      if (!market) return;
      const past = recent[i];
      if (past.length >= 96) {
        const others = w.coins.filter((m, j) => m && j !== i);
        const yes = others.filter((m) => m.yes).length;
        const side = yes >= AGREE ? 1 : others.length - yes >= AGREE ? -1 : 0;
        const typical = past.slice(-96).map(Math.abs).sort((a, b) => a - b)[48];
        if (side && typical > 0 && market.margin !== 0) out.push({ day: w.day, business: w.business, coin: i, close: w.close, margin: (side * market.margin) / typical });
      }
      past.push(market.margin);
    });
  }
  return out;
}

function acrossTheLine(margins, { width = 0.25, ...options } = {}) {
  const totals = dayTotals(4);
  for (const { day, margin } of margins) {
    const size = Math.abs(margin) / width;
    if (size >= 2) continue;
    const row = [0, 0, 0, 0];
    row[(size < 1 ? 0 : 2) + (margin > 0 ? 0 : 1)] = 1;
    totals.add(day, row);
  }
  const result = estimate(totals, (s) => (s[0] - s[1] - (s[2] - s[3]) / 3) / (s[0] + s[1]), 0, options);
  if (!result) return null;
  const [right, wrong, right2, wrong2] = [...totals.days.values()].reduce((s, d) => s.map((v, i) => v + d[i]), [0, 0, 0, 0]);
  return { ...result, markets: margins.length, right, wrong, right2, wrong2 };
}

// ---------- F2: spikes that fade ----------

function fadingSpikes(sets, { size = 4, ...options } = {}) {
  const totals = dayTotals(4);
  for (const { data, own } of sets) {
    for (const w of data.windows) {
      const m = w.close / MINUTE - data.start;
      const row = [0, 0, 0, 0];
      for (let i = 1; i < data.coins.length; i++) {
        const { scale } = own.model[i];
        for (const back of [1, 3, 4, 5, 6, 7, 8, 9, 10]) { // 1 is the final minute; the rest are minutes 13 down to 6
          const at = m - back;
          const x = own.moves[i][at] / scale;
          if (!Number.isFinite(x)) continue;
          const spot = back === 1 ? 0 : 2;
          row[spot + 1] += 1;
          if (Math.abs(x) < size) continue;
          let after = 0;
          for (let k = 1; k <= FOLLOW; k++) after += own.moves[i][at + k] / scale;
          if (-Math.sign(x) * after >= Math.abs(x) / 2) row[spot] += 1;
        }
      }
      totals.add(w.day, row);
    }
  }
  const result = estimate(totals, (s) => s[0] / s[1] / (s[2] / s[3]), 1, options);
  if (!result) return null;
  const all = [...totals.days.values()].reduce((s, d) => s.map((v, i) => v + d[i]), [0, 0, 0, 0]);
  return { ...result, spikes: all[0], minutes: all[1], ordinarySpikes: all[2], ordinaryMinutes: all[3] };
}

// ---------- all six ----------

// `frozen` carries what may only be fitted on the development period: betas, scales and volume cut-offs.
function runPrimary(data, frozen, options) {
  const own = ownMoves(data, frozen?.model);
  const cuts = frozen?.cuts || volumeCuts(data);
  const results = {
    P1: linkedOutcomes(data, options),
    P2: loneFlips(data, options),
    P3: pushAndFade(data, own, options),
    P4: afterHoursGap(data, options),
    P5: thinGap(data, cuts, options),
    P6: easeOfMoving(data, own, options)
  };
  const names = Object.keys(results);
  holm(names.map((k) => (results[k] ? results[k].p : 1))).forEach((p, i) => { if (results[names[i]]) results[names[i]].adjusted = p; });
  return { results, frozen: { model: own.model, cuts }, own };
}

module.exports = {
  runPrimary, linkedOutcomes, lateSetups, flipRatio, loneFlips, ownMoves, giveBack, pushAndFade, pushAndFadeTotals, fadeFromTotals, surpriseGap, afterHoursGap, thinGap, volumeCuts,
  easeOfMoving, alignedMargins, acrossTheLine, fadingSpikes, estimate, dayTotals, holm, makeRandom, isThin, isBusy, tradedBy, DECISION, CLEAR, AGREE
};
