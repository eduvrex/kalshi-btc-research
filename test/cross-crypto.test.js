'use strict';

// The cross-crypto tests, checked on simulated markets where the truth is known, plus the small pieces
// they are built from. Synthetic data with fixed seeds; no database, no network, no downloaded files.

const { check, near, finish } = require('./helpers');
const { simulateData } = require('../src/research/cross-crypto/simulate');
const D = require('../src/research/cross-crypto/data');
const T = require('../src/research/cross-crypto/tests');
const { marketRow } = require('../src/research/cross-crypto/fetch');
const { stragglers } = require('../src/research/cross-crypto/followup');
const { mismatched } = require('../src/research/cross-crypto/stress');

const at = (iso) => Date.parse(iso) / 1000;
const quick = { draws: 200 };

// --- after hours -------------------------------------------------------------------------------------
check('9:00 to 17:00 New York on a weekday is business time (winter clock)',
  D.isBusinessTime(at('2026-12-08T14:00:00Z')) && D.isBusinessTime(at('2026-12-08T21:59:59Z')) &&
  !D.isBusinessTime(at('2026-12-08T13:59:59Z')) && !D.isBusinessTime(at('2026-12-08T22:00:00Z')));
check('the hours follow the summer clock before 1 November', D.isBusinessTime(at('2026-10-06T13:00:00Z')) && !D.isBusinessTime(at('2026-10-06T21:00:00Z')));
check('weekends and Thanksgiving are after hours', !D.isBusinessTime(at('2026-12-12T16:00:00Z')) && !D.isBusinessTime(at('2026-11-26T16:00:00Z')));

// --- download ----------------------------------------------------------------------------------------
{
  const row = marketRow({ ticker: 'KXBTC15M-X', open_time: '2026-08-28T11:45:00Z', close_time: '2026-08-28T12:00:00Z', floor_strike: 79622.71, expiration_value: '79,604.96', result: 'no', volume_fp: '1252452.87', open_interest_fp: '0.00' });
  check('a settlement written with a thousands comma stays one column', row.length === 8 && row.join(',').split(',').length === 8 && Number(row[4]) === 79604.96 && row[5] === 0);
}

// --- quotes ------------------------------------------------------------------------------------------
const quote = (bid, ask) => ({ yes: 1, bid: [undefined, bid], ask: [undefined, ask], volume: [] });
check('the price is the midpoint of a sane two-sided quote', near(D.midAt(quote(0.4, 0.44), 1), 0.42));
check('one-sided, crossed, locked and missing quotes do not count',
  [quote(0.98, 1), quote(0.5, 0.4), quote(0.5, 0.5), quote(undefined, 0.5), null].every((m) => D.midAt(m, 1) === null));

// --- set-ups -----------------------------------------------------------------------------------------
function windowOf(prices, results) {
  return { close: 900, day: 0, business: true, coins: prices.map((p, i) => ({ yes: results[i], bid: [, , , p - 0.01], ask: [, , , p + 0.01], volume: [] })) };
}
{
  const eight = Array(8).fill(0.9);
  const lone = { coins: Array(9).fill('X'), windows: [windowOf([...eight, 0.8], [1, 1, 1, 1, 1, 1, 1, 1, 0])] };
  const found = T.lateSetups(lone);
  check('nine coins agreeing gives nine set-ups, one of them flipped', found.length === 9 && found.filter((s) => s.flipped).length === 1);
  check('the flipped one is the lone coin, at its own price', found.find((s) => s.flipped).coin === 8 && near(found.find((s) => s.flipped).price, 0.8));
  const down = { coins: lone.coins, windows: [windowOf([...eight, 0.8].map((p) => 1 - p), [0, 0, 0, 0, 0, 0, 0, 0, 1])] };
  check('the same works when everything is heading down', T.lateSetups(down).length === 9 && T.lateSetups(down).filter((s) => s.flipped).length === 1 && near(T.lateSetups(down)[8].price, 0.8));
  const split = { coins: lone.coins, windows: [windowOf([0.9, 0.9, 0.9, 0.9, 0.9, 0.2, 0.2, 0.2, 0.8], Array(9).fill(1))] };
  check('no set-up when only five others agree', T.lateSetups(split).length === 0 && T.lateSetups(split, { agree: false }).length === 9);
  check('an undecided coin is not a set-up', !T.lateSetups({ coins: lone.coins, windows: [windowOf([...eight, 0.6], Array(9).fill(1))] }).some((s) => s.coin === 8));
}

// --- statistics --------------------------------------------------------------------------------------
check('Holm correction matches a worked example', T.holm([0.01, 0.04, 0.03, 0.005]).every((p, i) => near(p, [0.03, 0.06, 0.06, 0.02][i], 1e-12)));
{
  const random = T.makeRandom(4);
  let inside = 0;
  for (let run = 0; run < 200; run++) {
    const totals = T.dayTotals(2);
    for (let day = 0; day < 30; day++) totals.add(day, [random() * 2, 1]);
    const r = T.estimate(totals, (s) => s[0] / s[1], 1, { draws: 200, seed: run });
    if (r.low <= 1 && r.high >= 1) inside += 1;
  }
  check('the 95% interval covers the truth about 95% of the time', inside >= 178, `${(inside / 2).toFixed(1)}%`);
}

// --- the whole thing, on markets where the truth is known ----------------------------------------------
{
  const fair = Array.from({ length: 12 }, (_, s) => T.runPrimary(simulateData({ days: 25, seed: 500 + s }), null, quick).results);
  const mean = (runs, k) => runs.reduce((sum, r) => sum + r[k].value, 0) / runs.length;
  check('fair markets: outcomes are still linked', fair.every((r) => r.P1.low > 0.4));
  check('fair markets: lone coins flip as often as priced', Math.abs(mean(fair, 'P2') - 1) < 0.08, mean(fair, 'P2').toFixed(3));
  check('fair markets: final-minute moves do not fade more than ordinary ones', Math.abs(mean(fair, 'P3')) < 0.06, mean(fair, 'P3').toFixed(3));
  check('fair markets: results are equally predictable in every group', Math.abs(mean(fair, 'P4')) < 0.05 && Math.abs(mean(fair, 'P5')) < 0.05);
  const pushed = Array.from({ length: 12 }, (_, s) => simulateData({ days: 25, seed: 700 + s, pushes: 0.1 }));
  const caught = pushed.map((d) => T.runPrimary(d, null, quick).results);
  check('planted pushes are rare', pushed.every((d, i) => d.pushed > 0 && d.pushed / caught[i].P2.markets < 0.04));
  check('and still caught by the lone-flip test', caught.filter((r) => r.P2.z > 1.96).length >= 10, `${caught.filter((r) => r.P2.z > 1.96).length} of 12`);
  check('and they fade after the close', mean(caught, 'P3') > 0.04, mean(caught, 'P3').toFixed(3));
}
{
  const data = simulateData({ days: 6, seed: 3 });
  const first = T.runPrimary(data, null, quick);
  const again = T.runPrimary(data, first.frozen, quick);
  check('frozen settings give the same result on the same data', first.results.P3.value === again.results.P3.value && first.results.P5.value === again.results.P5.value);
  const doubled = { model: first.frozen.model.map((m) => ({ beta: 0, scale: m.scale })), cuts: first.frozen.cuts };
  check('frozen settings are really used', T.runPrimary(data, doubled, quick).results.P3.value !== first.results.P3.value);
}

// --- follow-up tests -----------------------------------------------------------------------------------
{
  const fair = Array.from({ length: 10 }, (_, s) => simulateData({ days: 30, seed: 900 + s }));
  const pushed = Array.from({ length: 10 }, (_, s) => simulateData({ days: 30, seed: 950 + s, pushes: 0.05 }));
  const mean = (list) => list.reduce((sum, v) => sum + v, 0) / list.length;
  const spikes = (d) => T.fadingSpikes([{ data: d, own: T.ownMoves(d) }], { ...quick, size: 3 });
  check('fair markets: the final minute has no extra fading spikes', Math.abs(mean(fair.map((d) => spikes(d).value)) - 1) < 0.35, mean(fair.map((d) => spikes(d).value)).toFixed(2));
  check('planted pushes in about 1 market in 200 stand out as fading spikes', pushed.every((d) => spikes(d).z > 1.96));
  const line = fair.map((d) => T.acrossTheLine(T.alignedMargins(d), quick).value);
  check('fair markets: no pile-up just across the line', Math.abs(mean(line)) < 0.03, mean(line).toFixed(3));
  const margins = T.alignedMargins(fair[0]);
  const shoved = margins.map((m, k) => (m.margin > 0 && m.margin < 0.25 && k % 4 === 0 ? { ...m, margin: -m.margin / 2 } : m));
  check('coins nudged just across the line are caught', T.acrossTheLine(shoved, quick).z < -3);
  const joined = stragglers(fair.map((data) => ({ data })));
  check('fair markets: the straggler joins the group as often as priced', Math.abs(joined.z) < 3, `${(joined.value * 100).toFixed(2)} points`);
}
{
  const data = simulateData({ days: 20, seed: 8 });
  const mixed = mismatched(data);
  check('pairing coins with other windows removes the link', Math.abs(mixed.value) < 0.05 && mixed.allSame < 0.02, mixed.value.toFixed(3));
}

finish();
