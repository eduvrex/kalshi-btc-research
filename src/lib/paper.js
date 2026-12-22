'use strict';

// Paper-desk fill rules (pure; no I/O). SIMULATED fills only: nothing in this
// repository places an order. The engine passes its own parameters in; none are
// fixed here.

// Prices are dollars with at most 4 decimals. Doubles cannot represent most of
// them, and 1 - 0.07 is 0.9299999999999999, so comparisons and floors are done
// on integer 1/10000-dollar units or with a small guard (the same class of
// float trap as lessons/float-ceiling-fee-bug.md).
const UNIT = 1e4;
const EPS = 1e-9;
const q = (x) => Math.round(x * UNIT);

// Resting maker bid for one side: (blend - edge) floored to the cent — never
// rounded up, which would silently shrink the edge. null when the raw bid is
// below `minRaw` (a side worth that little is not quoted: degenerate 1c bids
// only fill through adverse selection) or not a number.
function makerBid(blend, edge, { minRaw, cap }) {
  const raw = blend - edge;
  if (!(raw + EPS >= minRaw)) return null;
  return Math.min(cap, Math.floor(raw * 100 + EPS) / 100);
}

// A resting maker bid fills only when a captured trade prints STRICTLY through
// it. `restingBid` is the bid on `side`; `tradeYesPrice` is the trade's YES
// price. A YES bid at b is hit by YES trades below b; a NO bid at b is
// equivalent to a YES offer at 1 - b, hit by YES trades above 1 - b.
function tradedThrough(side, restingBid, tradeYesPrice) {
  return side === 'yes' ? q(tradeYesPrice) < q(restingBid) : q(tradeYesPrice) > q(1 - restingBid);
}

// Position size for one entry: stake = min(maxStake, stakeFrac * cash); whole
// hundredths of a contract at price + fee each. null if it cannot afford one.
function sizeEntry(cash, price, fee, { stakeFrac, maxStake }) {
  const stake = Math.min(maxStake, stakeFrac * Math.max(cash, 0));
  const perContract = price + fee;
  if (!(perContract > 0) || stake < perContract) return null;
  const contracts = Math.floor((stake / perContract) * 100) / 100;
  if (contracts <= 0) return null;
  const cost = contracts * perContract;
  if (cost > cash) return null;
  return { contracts, cost };
}

// Hold-to-settlement pnl: each contract pays 1 if its side won, else 0.
function settlePnl(side, result, contracts, cost) {
  return (result === side ? contracts : 0) - cost;
}

// Entries stop below the drawdown floor of the virtual book, or while the
// global stop file exists.
function entriesAllowed(cash, { book0, maxDrawdown, stopped }) {
  if (stopped) return false;
  return cash >= book0 * (1 - maxDrawdown);
}

module.exports = { makerBid, tradedThrough, sizeEntry, settlePnl, entriesAllowed };
