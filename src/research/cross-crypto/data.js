'use strict';

// One in-memory shape for real and simulated markets, so both go through the same tests.
//
//   coins      ['BTC', ...]; Bitcoin is always first
//   windows    [{ close, day, business, coins: [{ yes, bid[], ask[], volume[] } | null, ...] }]
//              bid[L], ask[L] and volume[L] belong to the 1-minute candle ending L minutes before the close
//   spot       [{ price: Float64Array, volume: Float64Array }, ...], one entry per minute
//   start      the first spot minute, in epoch minutes

const { COINS, readRows } = require('./fetch');

const MINUTE = 60;
const HOLIDAYS = new Set(['2026-09-07', '2026-11-26', '2026-12-25']); // Labor Day, Thanksgiving, Christmas

const newYork = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short'
});
const hourCache = new Map();

// Monday to Friday, 9:00 to 17:00 in New York, holidays excluded.
function isBusinessTime(seconds) {
  const hour = Math.floor(seconds / 3600);
  if (!hourCache.has(hour)) {
    const p = Object.fromEntries(newYork.formatToParts(new Date(hour * 3600000)).map((x) => [x.type, x.value]));
    hourCache.set(hour, !['Sat', 'Sun'].includes(p.weekday) && Number(p.hour) >= 9 && Number(p.hour) < 17 && !HOLIDAYS.has(`${p.year}-${p.month}-${p.day}`));
  }
  return hourCache.get(hour);
}

const utcDay = (seconds) => Math.floor(seconds / 86400);
const epoch = (date) => Date.parse(`${date}T00:00:00Z`) / 1000;

// Loads windows closing in (from, to], with spot prices for a margin around them.
function loadData({ from, to, coins = COINS }) {
  const [first, last] = [epoch(from), epoch(to)];
  const windows = new Map();
  coins.forEach((coin, i) => {
    const slot = (close) => {
      if (!windows.has(close)) windows.set(close, { close, day: utcDay(close - 1), business: isBusinessTime(close - 1), coins: coins.map(() => null) });
      return windows.get(close).coins;
    };
    for (const [, , close, , , yes] of readRows(`markets-${coin}.csv`)) {
      if (close > first && close <= last) slot(Number(close))[i] = { yes: Number(yes), bid: [], ask: [], volume: [] };
    }
    for (const [close, left, bid, ask, volume] of readRows(`candles-${coin}.csv`)) {
      const market = windows.get(Number(close))?.coins[i];
      if (!market) continue;
      if (bid !== '') market.bid[left] = Number(bid);
      if (ask !== '') market.ask[left] = Number(ask);
      market.volume[left] = Number(volume || 0);
    }
  });

  const start = first / MINUTE - 60;
  const minutes = (last - first) / MINUTE + 120;
  const spot = coins.map((coin) => {
    const price = new Float64Array(minutes).fill(NaN);
    const volume = new Float64Array(minutes);
    for (const [t, , , , close, traded] of readRows(`spot-${coin}.csv`)) {
      const at = Number(t) / MINUTE - start;
      if (at < 0 || at >= minutes) continue;
      price[at] = Number(close);
      volume[at] = Number(traded);
    }
    for (let m = 1; m < minutes; m++) if (Number.isNaN(price[m])) price[m] = price[m - 1]; // no trades that minute
    return { price, volume };
  });
  return { coins, windows: [...windows.values()].sort((a, b) => a.close - b.close), spot, start };
}

// Official strikes and settlements only: no quotes, no Coinbase. Same window shape, with a margin per market.
function loadSettlements({ from, to, coins = COINS }) {
  const [first, last] = [epoch(from), epoch(to)];
  const windows = new Map();
  coins.forEach((coin, i) => {
    for (const [, , closeText, strike, settle, yes] of readRows(`markets-${coin}.csv`)) {
      const close = Number(closeText);
      if (close <= first || close > last || !(strike > 0) || !(settle > 0)) continue;
      if (!windows.has(close)) windows.set(close, { close, day: utcDay(close - 1), business: isBusinessTime(close - 1), coins: coins.map(() => null) });
      windows.get(close).coins[i] = { yes: Number(yes), margin: Math.log(Number(settle) / Number(strike)) };
    }
  });
  return { coins, windows: [...windows.values()].sort((a, b) => a.close - b.close) };
}

// Midpoint at `left` minutes before the close, or null when there is no sane two-sided quote.
function midAt(market, left) {
  if (!market) return null;
  const bid = market.bid[left];
  const ask = market.ask[left];
  if (bid === undefined || ask === undefined || !(bid >= 0) || !(ask > bid) || !(ask < 1)) return null;
  return (bid + ask) / 2;
}

module.exports = { loadData, loadSettlements, midAt, isBusinessTime, utcDay, epoch, MINUTE };
