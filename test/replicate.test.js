'use strict';

// The rerun of the original Bitcoin finding (src/research/replicate.js), on hand-made candles and on the
// demo's fair simulated markets. No database, network or downloaded files.

const { check, near, finish } = require('./helpers');
const R = require('../src/research/replicate');
const { makeRandom, simulateMarket } = require('../src/research/phantom-edge');

const candle = (left, bid, ask) => ({ mins_left: left, bid_close: bid, ask_close: ask, pe: 900 - 60 * left, y: 1 });

{
  const market = { close: 900, day: 0, y: 1, rows: [candle(6, 0.3, 0.32), candle(5, 0.13, 0.15), candle(4, 0.09, 0.11)] };
  const [signal] = R.dipTrades([market], 'signal close');
  const [next] = R.dipTrades([market], 'next close');
  check('the first quote is the midpoint of the first qualifying minute', near(signal.frictionless.cost, 0.14) && near(next.frictionless.cost, 0.14));
  check('one cost uses the signal minute\'s closing ask', near(signal.slippage, 0.01), String(signal.slippage));
  check('the other uses the next minute\'s closing ask', near(next.slippage, -0.03), String(next.slippage));
  const average = R.averageDuringDip([market, { ...market, close: 1800, day: 1 }]);
  check('the average midpoint takes every dip minute, one unit per market', average.n === 2 && near(average.meanMid, 0.12));
  const grid = R.calibration([market, { ...market, close: 1800, day: 1 }]);
  check('all 13 price ranges and 52 cells are reported, small ones included',
    grid.ranges.length === 13 && grid.cells.length === 52 && grid.cells.filter((c) => c.n === 2).length === 3);
}
{
  const random = makeRandom(5);
  const markets = Array.from({ length: 6000 }, (_, i) => {
    const rows = simulateMarket(random);
    return { close: 900 * (i + 1), day: Math.floor(i / 96), y: rows[0].y, rows };
  });
  const r = R.replicate(markets);
  check('fair markets: the average midpoint during the dip still looks too cheap', r.average.gap > 0.01 && r.average.interval.low > 0, r.average.gap.toFixed(4));
  check('fair markets: the gap is gone at the first quote', Math.abs(r.first.gap.value) < 0.01, r.first.gap.value.toFixed(4));
  check('fair markets: buying does not make money', r.atSignalClose.retOnRisk < 0.05 && r.atSignalClose.n === r.atSignalClose.signals);
}

finish();
