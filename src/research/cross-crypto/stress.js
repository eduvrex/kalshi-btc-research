'use strict';

// Attempts to break the two findings that held: linked outcomes (P1) and prices that move more easily after
// hours (P6). Exploratory: written after both were seen. Usage: node src/research/cross-crypto/stress.js

const fs = require('fs');
const path = require('path');
const T = require('./tests');
const { isBusinessTime, loadSettlements, MINUTE } = require('./data');
const { loadPeriod } = require('./run');

const median = (list) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];

// Pairs each coin with a different window of the others. Real links must vanish.
function mismatched(data) {
  const windows = data.windows.map((w, k) => ({ ...w, coins: w.coins.map((_, i) => data.windows[(k + i * 7) % data.windows.length].coins[i]) }));
  return T.linkedOutcomes({ ...data, windows });
}

// Does the coins' own share, after taking out Bitcoin's direction, still move together?
function linkedWithoutBitcoin(data) {
  const out = {};
  for (const [label, side] of [['Bitcoin up', 1], ['Bitcoin down', 0]]) {
    const windows = data.windows.filter((w) => w.coins[0]?.yes === side).map((w) => ({ ...w, coins: w.coins.slice(1) }));
    out[label] = T.linkedOutcomes({ coins: data.coins.slice(1), windows });
  }
  return out;
}

// P6 at equal trading: split each coin's minutes into ten groups by dollars traded, then compare hours inside each group.
function easeAtEqualTrading(sets) {
  const rows = [];
  for (let i = 1; i < sets[0].data.coins.length; i++) {
    const minutes = [];
    for (const { data, own } of sets) {
      const { price, volume } = data.spot[i];
      for (let m = 1; m < price.length; m++) {
        const dollars = price[m] * volume[m];
        const move = Math.abs(own.moves[i][m]);
        if (dollars > 0 && move > 0) minutes.push([dollars, move, isBusinessTime((data.start + m) * MINUTE)]);
      }
    }
    const traded = (business) => median(minutes.filter((x) => x[2] === business).map((x) => x[0]));
    const size = (business) => median(minutes.filter((x) => x[2] === business).map((x) => x[1]));
    minutes.sort((a, b) => a[0] - b[0]);
    const gaps = [];
    for (let g = 0; g < 10; g++) {
      const group = minutes.slice(Math.floor((g * minutes.length) / 10), Math.floor(((g + 1) * minutes.length) / 10));
      const [after, work] = [false, true].map((b) => median(group.filter((x) => x[2] === b).map((x) => x[1])));
      gaps.push(Math.log(after / work));
    }
    rows.push({ coin: sets[0].data.coins[i], traded: traded(false) / traded(true), moved: size(false) / size(true), equalTrading: Math.exp(gaps.reduce((a, b) => a + b, 0) / 10) });
  }
  return rows;
}

function stress() {
  const frozen = JSON.parse(fs.readFileSync(path.join(__dirname, 'frozen.json'), 'utf8'));
  const sets = ['development', 'confirmation', 'replication'].map((name) => {
    const data = loadPeriod(name);
    return { data, own: T.ownMoves(data, frozen.model) };
  });
  const all = loadSettlements({ from: '2026-07-01', to: '2026-12-22' });
  return { linked: T.linkedOutcomes(all), mismatched: mismatched(all), withoutBitcoin: linkedWithoutBitcoin(all), ease: easeAtEqualTrading(sets) };
}

module.exports = { stress, mismatched, easeAtEqualTrading };

if (require.main === module) {
  const s = stress();
  const show = (r) => `${r.value.toFixed(3)} [${r.low.toFixed(3)}, ${r.high.toFixed(3)}]`;
  console.log(`Links, 1 July to 21 December, ${s.linked.windows} windows: ${show(s.linked)}, all the same ${(s.linked.allSame * 100).toFixed(1)}% (unrelated: ${(s.linked.allSameIfUnrelated * 100).toFixed(1)}%)`);
  console.log(`  each coin paired with other windows:  ${show(s.mismatched)}, all the same ${(s.mismatched.allSame * 100).toFixed(1)}%`);
  for (const [label, r] of Object.entries(s.withoutBitcoin)) console.log(`  other eight, ${label.padEnd(13)}            ${show(r)}`);
  console.log(`  strongest ${[...s.linked.pairs].sort((a, b) => b.correlation - a.correlation).slice(0, 3).map((p) => `${p.a}-${p.b} ${p.correlation.toFixed(2)}`).join(', ')}; weakest ${[...s.linked.pairs].sort((a, b) => a.correlation - b.correlation).slice(0, 3).map((p) => `${p.a}-${p.b} ${p.correlation.toFixed(2)}`).join(', ')}`);
  console.log('\nCoinbase after hours over business hours: dollars traded, size of own move, own move at equal dollars traded');
  for (const r of s.ease) console.log(`  ${r.coin.padEnd(5)} ${r.traded.toFixed(2)}  ${r.moved.toFixed(2)}  ${r.equalTrading.toFixed(2)}`);
}
