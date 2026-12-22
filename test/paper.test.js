'use strict';

// Paper-desk fill rules (simulated fills only; nothing here, or anywhere in
// this repository, places an order). Tests use arbitrary parameter values
// passed in explicitly, not the engine's own settings.

const { check, near, makeRng, finish } = require('./helpers');
const P = require('../src/lib/paper');

// --- the legacy expressions, to document why the float guards exist ---------------------------
{
  check('legacy: floor(raw * 100) / 100 drops a cent when blend - edge is a float hair below an exact cent',
    Math.floor((0.58 - 0.03) * 100) / 100 === 0.54 && Math.floor((0.60 - 0.03) * 100) / 100 === 0.56);
  check('legacy: 1 - 0.07 is 0.9299999999999999, so a trade at exactly 0.93 looked "through" a NO bid at 0.07',
    1 - 0.07 < 0.93 && 0.93 > 1 - 0.07);
}

// --- maker bid price: floor to the cent, never round up ----------------------------------------
const OPT = { minRaw: 0.05, cap: 0.9 };
check('0.58 blend with 0.03 edge rests at 0.55 (was 0.54: float noise cost a cent)', P.makerBid(0.58, 0.03, OPT) === 0.55);
check('0.60 blend with 0.03 edge rests at 0.57 (was 0.56)', P.makerBid(0.60, 0.03, OPT) === 0.57);
{
  // For every whole-cent blend, an integer-cent edge gives exactly the integer-cent difference.
  let exact = true;
  for (let b = 10; b <= 99; b++) {
    for (const e of [1, 2, 3, 5]) {
      if (b - e < 5) continue;
      const got = P.makerBid(b / 100, e / 100, { minRaw: 0.05, cap: 1 });
      if (got !== (b - e) / 100) exact = false;
    }
  }
  check('for whole-cent blends and edges the bid is exactly blend - edge (no cent lost to float error)', exact);
}
check('never rounds up: 0.5799 blend, 0.03 edge -> 0.54', P.makerBid(0.5799, 0.03, OPT) === 0.54);
check('a fractional-cent raw bid is floored: 0.557 -> 0.55', P.makerBid(0.587, 0.03, OPT) === 0.55);
check('the bid is capped', P.makerBid(0.99, 0.03, OPT) === 0.9);
check('a side worth less than the minimum is not quoted at all (no degenerate 1c bids)', P.makerBid(0.07, 0.03, OPT) === null && P.makerBid(0.01, 0.03, OPT) === null);
check('the minimum is inclusive and not lost to float error', P.makerBid(0.10, 0.05, OPT) === 0.05 && P.makerBid(0.08, 0.03, OPT) === 0.05);
check('NaN blend gives no quote', P.makerBid(NaN, 0.03, OPT) === null);

// --- trade-through: a resting bid fills only when a trade prints STRICTLY through it ---------------
check('YES bid fills on a trade strictly below it', P.tradedThrough('yes', 0.40, 0.39) === true);
check('YES bid does not fill on a trade AT its price', P.tradedThrough('yes', 0.40, 0.40) === false);
check('YES bid does not fill on a trade above it', P.tradedThrough('yes', 0.40, 0.41) === false);
check('NO bid at 0.35 (YES-equivalent 0.65) fills on a YES trade strictly above 0.65', P.tradedThrough('no', 0.35, 0.66) === true);
check('NO bid does not fill on a trade AT its price', P.tradedThrough('no', 0.35, 0.65) === false);
check('NO bid does not fill below its price', P.tradedThrough('no', 0.35, 0.64) === false);
{
  // 1 - noBid is not exactly representable for many prices; trades at exactly the resting price
  // must never count as through, whichever way the subtraction rounds.
  let spurious = 0;
  let missed = 0;
  for (let c = 1; c <= 99; c++) {
    const noBid = c / 100;
    const resting = (100 - c) / 100;           // the same price, as a YES trade price
    if (P.tradedThrough('no', noBid, resting)) spurious += 1;             // at the price: must not fill
    if (c < 99 && !P.tradedThrough('no', noBid, (100 - c + 1) / 100)) missed += 1;  // one cent through: must fill
  }
  check('NO side: no spurious fills at the resting price for any whole-cent bid (1 - 0.07 case)', spurious === 0, `${spurious} spurious`);
  check('NO side: a trade one cent through always fills', missed === 0, `${missed} missed`);
  let yesBad = 0;
  for (let c = 2; c <= 99; c++) {
    if (P.tradedThrough('yes', c / 100, c / 100)) yesBad += 1;
    if (!P.tradedThrough('yes', c / 100, (c - 1) / 100)) yesBad += 1;
  }
  check('YES side: exact at-the-price trades never fill, one cent through always fills', yesBad === 0);
}
check('tapered ticks (0.1c) are respected', P.tradedThrough('yes', 0.052, 0.051) === true && P.tradedThrough('yes', 0.052, 0.052) === false);

// --- order sizing -----------------------------------------------------------------------------------------
{
  const opt = { stakeFrac: 0.1, maxStake: 4 };
  const r = P.sizeEntry(50, 0.40, 0.02, opt);
  check('stake is the smaller of the cap and a fraction of cash; contracts are floored to 0.01', r && r.contracts === 9.52 && near(r.cost, 9.52 * 0.42, 1e-9), JSON.stringify(r));
  check('the stake never exceeds the cap', P.sizeEntry(10000, 0.5, 0.0175, opt).cost <= 4 + 1e-9);
  check('cost never exceeds cash', (() => {
    const rnd = makeRng(77);
    for (let i = 0; i < 2000; i++) {
      const cash = rnd() * 10;
      const price = 0.01 + rnd() * 0.98;
      const res = P.sizeEntry(cash, price, 0.02 * rnd(), { stakeFrac: 0.5 + rnd() * 0.5, maxStake: 5 });
      if (res && res.cost > cash + 1e-9) return false;
    }
    return true;
  })());
  check('too little cash for even one contract: no entry', P.sizeEntry(0.30, 0.40, 0.02, opt) === null);
  check('no cash or negative cash: no entry', P.sizeEntry(0, 0.4, 0.02, opt) === null && P.sizeEntry(-5, 0.4, 0.02, opt) === null);
  check('zero or negative price+fee is rejected', P.sizeEntry(100, 0, 0, opt) === null && P.sizeEntry(100, -0.1, 0, opt) === null);
  check('maker entries (no fee) size the same way', P.sizeEntry(50, 0.40, 0, opt).contracts === 10);
}

// --- settlement ----------------------------------------------------------------------------------------------
check('a winning position returns 1 per contract minus the cost', near(P.settlePnl('yes', 'yes', 10, 4.2), 5.8) && near(P.settlePnl('no', 'no', 10, 6), 4));
check('a losing position loses its cost', near(P.settlePnl('yes', 'no', 10, 4.2), -4.2) && near(P.settlePnl('no', 'yes', 10, 6), -6));

// --- drawdown stop -----------------------------------------------------------------------------------------------
check('entries are allowed above the floor', P.entriesAllowed(95, { book0: 100, maxDrawdown: 0.3, stopped: false }) === true);
check('entries stop at or below the drawdown floor', P.entriesAllowed(69.99, { book0: 100, maxDrawdown: 0.3, stopped: false }) === false);
check('the floor itself is still allowed (>=)', P.entriesAllowed(70, { book0: 100, maxDrawdown: 0.3, stopped: false }) === true);
check('the global stop file halts every strategy', P.entriesAllowed(100, { book0: 100, maxDrawdown: 0.3, stopped: true }) === false);

finish();
