'use strict';

// Secondary check from PLAN.md: ZEC and NEAR got 15-minute Kalshi markets on 30 June 2026. If traders push
// coin prices at the quarter hour to win those markets, final-minute moves should fade more after that date
// than before it. DOGE and HYPE already had markets, so they show what changed for everyone.
//
// Before the launch there is no Kalshi price, so "undecided" is judged from Coinbase alone, the same way on both
// sides: the coin is within one typical 1-minute own move of where the window started, with 1 minute left.
//
// Needs: node src/research/cross-crypto/fetch.js spot --from 2026-05-31 --to 2026-08-02 --coins BTC,DOGE,HYPE,ZEC,NEAR
// Usage: node src/research/cross-crypto/launch.js

const T = require('./tests');
const { loadData, MINUTE, utcDay } = require('./data');

const COINS = ['BTC', 'DOGE', 'HYPE', 'ZEC', 'NEAR'];
const NEW = ['ZEC', 'NEAR'];

function fadeTotals(from, to, picked) {
  const data = loadData({ from, to, coins: COINS });
  const own = T.ownMoves(data);
  const totals = T.dayTotals(5);
  for (let close = Date.parse(`${from}T00:15:00Z`) / 1000; close <= Date.parse(`${to}T00:00:00Z`) / 1000; close += 900) {
    const m = close / MINUTE - data.start;
    COINS.forEach((coin, i) => {
      if (!picked.includes(coin)) return;
      const { price } = data.spot[i];
      if (!(Math.abs(Math.log(price[m - 2] / price[m - 16])) < own.model[i].scale)) return;
      const last = T.giveBack(own.moves[i], own.model[i].scale, m - 1);
      const ordinary = [6, 7, 8].map((k) => T.giveBack(own.moves[i], own.model[i].scale, m + k));
      if (!last || ordinary.some((v) => !v)) return;
      totals.add(utcDay(close - 1), [last[0], last[1], ordinary.reduce((s, v) => s + v[0], 0), ordinary.reduce((s, v) => s + v[1], 0), 1]);
    });
  }
  return totals;
}

function launchCheck() {
  const out = {};
  for (const [group, picked] of [['new on Kalshi (ZEC, NEAR)', NEW], ['already there (DOGE, HYPE)', ['DOGE', 'HYPE']]]) {
    const before = T.fadeFromTotals([fadeTotals('2026-06-01', '2026-06-30', picked)]);
    const after = T.fadeFromTotals([fadeTotals('2026-07-01', '2026-08-01', picked)]);
    const change = after.value - before.value;
    const se = Math.hypot(before.se, after.se);
    out[group] = { before, after, change, low: change - 1.96 * se, high: change + 1.96 * se, z: change / se };
  }
  return out;
}

module.exports = { launchCheck };

if (require.main === module) {
  for (const [group, r] of Object.entries(launchCheck())) {
    const f = (v) => `${v.value.toFixed(3)} [${v.low.toFixed(3)}, ${v.high.toFixed(3)}], ${v.markets} windows`;
    console.log(`${group}\n  before 30 June  ${f(r.before)}\n  after           ${f(r.after)}\n  change          ${r.change.toFixed(3)} [${r.low.toFixed(3)}, ${r.high.toFixed(3)}] z ${r.z.toFixed(1)}`);
  }
}
