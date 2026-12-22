'use strict';

// The dip rule: buy YES at the first moment a contract is quoted at 15 cents or
// less with 2 to 5 minutes left. Pure (no I/O and no dependencies), so the real
// backtest (src/research/dip-backtest.js) and the fair-market demo
// (src/research/phantom-edge.js) run exactly the same code.

const { feePerContract } = require('./fees');
const { tradeStats } = require('./metrics');
const { wilson } = require('./stats');

const DIP_MID = 0.15;
const MIN_LEFT = 2;
const MAX_LEFT = 5;

// One market's dip trade, look-ahead-free. rows: that market's candles in
// time order: { mins_left, bid_close, ask_close, ask_open, pe (period end,
// epoch s), y }. The signal is the first candle whose CLOSE state has a sane
// two-sided book, mid <= DIP_MID and MIN_LEFT..MAX_LEFT minutes to close; the
// fill is the NEXT candle's opening ask (only if that candle is the adjacent
// minute) plus the exact taker fee. Returns null when there is no signal,
// otherwise { frictionless, filled | null, slippage }.
function dipTradeForMarket(rows) {
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const mins = Number(r.mins_left);
    if (mins < MIN_LEFT || mins > MAX_LEFT) continue;
    const bid = r.bid_close;
    const ask = r.ask_close;
    if (bid === null || ask === null) continue;
    if (!(ask > bid) || !(ask > 0) || !(ask < 1) || !(bid >= 0)) continue;
    const mid = (bid + ask) / 2;
    if (mid > DIP_MID) continue;
    // Signal at candle close i; one trade per market, then stop.
    const frictionless = { y: r.y, cost: mid, pnl: r.y ? 1 - mid : -mid };
    const next = rows[i + 1];
    const nextIsAdjacent = next && Number(next.pe) - Number(r.pe) === 60;
    const fillAsk = nextIsAdjacent ? next.ask_open : null;
    if (fillAsk === null || !(fillAsk > 0) || !(fillAsk < 1)) {
      return { frictionless, filled: null, slippage: 0 };
    }
    const fee = feePerContract(fillAsk);
    const cost = fillAsk + fee;
    return { frictionless, filled: { y: r.y, cost, pnl: r.y ? 1 - cost : -cost }, slippage: fillAsk - mid };
  }
  return null;
}

function summariseTrades(trades) {
  const n = trades.length;
  if (!n) return null;
  const pnls = trades.map((t) => t.pnl);
  const { mean, tstat } = tradeStats(pnls);
  const wins = trades.filter((t) => t.y === 1).length;
  const meanCost = trades.reduce((s, t) => s + t.cost, 0) / n;
  const [lo, hi] = wilson(wins, n);
  return {
    n,
    winRate: wins / n,
    ciLo: lo,
    ciHi: hi,
    meanCost,
    mean,
    total: mean * n,
    tstat,
    retOnRisk: mean / meanCost
  };
}

module.exports = { dipTradeForMarket, summariseTrades, DIP_MID, MIN_LEFT, MAX_LEFT };
