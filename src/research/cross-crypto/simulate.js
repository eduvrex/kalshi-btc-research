'use strict';

// Simulated markets for checking the tests themselves. Coins share a common factor, every Kalshi price is
// the true probability, and nobody pushes anything unless `pushes` is above zero.
//
// With pushes, a share of the lone coins that everyone expects to finish with the others get shoved across the
// line in the final minute, and the shove fades over the next four minutes. The quotes don't see it coming.

const { normalCdf } = require('../../lib/stats');
const { COINS } = require('./fetch');
const { midAt, isBusinessTime, utcDay, MINUTE } = require('./data');
const { makeRandom, CLEAR, AGREE } = require('./tests');

function simulateData({ days = 20, seed = 1, pushes = 0, shared = 0.75, from = Date.parse('2026-11-02T00:00:00Z') / 1000 } = {}) {
  const random = makeRandom(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const minutes = days * 1440 + 120;
  const start = from / MINUTE - 60;
  const n = COINS.length;
  const sigma = 0.0006;
  const path = COINS.map(() => new Float64Array(minutes));
  const volume = COINS.map(() => new Float64Array(minutes));
  for (let m = 1; m < minutes; m++) {
    const factor = gauss();
    const quiet = isBusinessTime((start + m) * MINUTE) ? 1 : 0.4;
    for (let i = 0; i < n; i++) {
      const own = gauss();
      path[i][m] = path[i][m - 1] + sigma * (i === 0 ? factor : Math.sqrt(shared) * factor + Math.sqrt(1 - shared) * own);
      volume[i][m] = quiet * Math.exp(gauss()) * 50;
    }
  }

  const windows = [];
  let pushed = 0;
  for (let close = 60 + 15; close <= minutes - 60; close += 15) {
    const t = (start + close) * MINUTE;
    const w = { close: t, day: utcDay(t - 1), business: isBusinessTime(t - 1), coins: [] };
    for (let i = 0; i < n; i++) {
      const strike = path[i][close - 16];
      const market = { yes: 0, bid: [], ask: [], volume: [] };
      for (let left = 1; left <= 14; left++) {
        const fair = normalCdf((path[i][close - 1 - left] - strike) / (sigma * Math.sqrt(left)));
        const half = Math.min(0.005, fair, 1 - fair);
        market.bid[left] = fair - half;
        market.ask[left] = fair + half;
        market.volume[left] = Math.exp(gauss()) * 1000;
      }
      w.coins.push(market);
    }
    // Plant pushes on coins that agree with the rest at 3 minutes left and are still close at 1 minute left.
    const mids = w.coins.map((m) => midAt(m, 3));
    for (let i = 1; i < n && pushes > 0; i++) {
      const up = mids[i] >= CLEAR;
      if (mids[i] === null || (!up && mids[i] > 1 - CLEAR)) continue;
      const others = mids.filter((m, j) => j !== i && m !== null && (up ? m >= CLEAR : m <= 1 - CLEAR)).length;
      const strike = path[i][close - 16];
      const lead = Math.abs(path[i][close - 2] - strike);
      if (others < AGREE || lead > 2 * sigma || random() >= pushes) continue;
      const shove = (up ? -1 : 1) * (lead + 1.5 * sigma);
      [1, 0.75, 0.5, 0.25].forEach((share, k) => { path[i][close - 1 + k] += shove * share; });
      pushed += 1;
    }
    w.coins.forEach((market, i) => {
      market.yes = path[i][close - 1] >= path[i][close - 16] ? 1 : 0;
      market.margin = path[i][close - 1] - path[i][close - 16];
    });
    windows.push(w);
  }
  const spot = path.map((p, i) => ({ price: p.map((v) => 100 * Math.exp(v)), volume: volume[i] }));
  return { coins: COINS, windows, spot, start, pushed };
}

module.exports = { simulateData };
