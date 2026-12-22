'use strict';

// Downloads what the cross-crypto study needs, from public endpoints only: no
// API key, no database, no npm install. Safe to stop and restart.
//
//   markets   every settled 15-minute market of each coin (strike, settlement, result, volume)
//   candles   1-minute bid, ask and volume of each market since --from
//   spot      1-minute Coinbase prices of each coin since --from
//   archive   the last minutes of older markets, one request each, only for windows that may have a straggler (see PLAN.md)
//
// Usage: node src/research/cross-crypto/fetch.js <markets|candles|spot|archive> [--from 2026-11-02] [--to 2026-12-22]
// Files go to data/cross-crypto/ (ignored by git; about 100 MB).

const fs = require('fs');
const path = require('path');

const COINS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'HYPE', 'ZEC', 'NEAR'];
const KALSHI = 'https://api.elections.kalshi.com/trade-api/v2';
const COINBASE = 'https://api.exchange.coinbase.com';
const DATA = path.join(__dirname, '..', '..', '..', 'data', 'cross-crypto');
const DAY = 86400;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function get(url, attempts = 40) { // a rate limit is waited out, not treated as a failure
  for (let i = 0; ; i++) {
    let status = 0;
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'cross-crypto-study' }, signal: AbortSignal.timeout(20000) });
      if (res.ok) return await res.json();
      status = res.status;
    } catch {
      // network trouble: retry below
    }
    if (i >= attempts || (status >= 400 && status < 500 && status !== 429)) throw new Error(`GET ${url} failed (${status || 'network'})`);
    await sleep(Math.min(15000, 500 * 2 ** i));
  }
}

// Runs `work` over the items with a few requests in flight at a time.
async function pool(items, size, work) {
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) await work(items[next++]);
  }));
}

const seconds = (iso) => Math.floor(Date.parse(iso) / 1000);
const file = (name) => path.join(DATA, name);
const readRows = (name) => (fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8').trim().split('\n').slice(1).filter(Boolean).map((l) => l.split(',')) : []);

function writeRows(name, header, rows) {
  fs.mkdirSync(DATA, { recursive: true });
  const temporary = `${file(name)}.part`;
  fs.writeFileSync(temporary, `${header}\n${rows.map((r) => r.join(',')).join('\n')}\n`);
  fs.renameSync(temporary, file(name));
}

// A few settlements come back with a thousands separator ("79,604.96"), which would split the column.
const plain = (value) => String(value ?? '').replaceAll(',', '');

function marketRow(m) {
  return [m.ticker, seconds(m.open_time), seconds(m.close_time), plain(m.floor_strike), plain(m.expiration_value), m.result === 'yes' ? 1 : 0, plain(m.volume_fp), plain(m.open_interest_fp)];
}

async function fetchMarkets(coin) {
  const series = `KX${coin}15M`;
  const seen = new Map();
  for (const base of [`${KALSHI}/markets?series_ticker=${series}&status=settled&limit=1000`, `${KALSHI}/historical/markets?series_ticker=${series}&limit=1000`]) {
    let cursor = '';
    do {
      const page = await get(cursor ? `${base}&cursor=${encodeURIComponent(cursor)}` : base);
      for (const m of page.markets || []) {
        if (m.result !== 'yes' && m.result !== 'no') continue;
        seen.set(m.ticker, marketRow(m));
      }
      cursor = page.markets && page.markets.length ? page.cursor : '';
    } while (cursor);
  }
  const rows = [...seen.values()].sort((a, b) => a[2] - b[2]);
  writeRows(`markets-${coin}.csv`, 'ticker,open,close,strike,settle,yes,volume,open_interest', rows);
  console.log(`${coin}: ${rows.length} settled markets, ${new Date(rows[0][2] * 1000).toISOString().slice(0, 10)} to ${new Date(rows.at(-1)[2] * 1000).toISOString().slice(0, 10)}`);
}

// One request may cover at most 10,000 market-minutes, so it asks for every coin over a few windows at a time.
async function fetchCandles(coins, from, to) {
  // Keep what an earlier run saved, and skip the windows it finished.
  const rows = new Map(coins.map((coin) => [coin, readRows(`candles-${coin}.csv`)]));
  const have = new Map(coins.map((coin) => [coin, new Set(rows.get(coin).map((row) => Number(row[0])))]));
  const save = () => {
    for (const coin of coins) {
      rows.get(coin).sort((a, b) => Number(a[0]) - Number(b[0]) || Number(b[1]) - Number(a[1]));
      writeRows(`candles-${coin}.csv`, 'close,minutes_left,bid,ask,volume', rows.get(coin));
    }
  };
  const byClose = new Map();
  for (const coin of coins) {
    for (const [ticker, , closeText] of readRows(`markets-${coin}.csv`)) {
      const close = Number(closeText);
      if (close <= from || close > to || have.get(coin).has(close)) continue;
      if (!byClose.has(close)) byClose.set(close, []);
      byClose.get(close).push({ ticker, coin, close });
    }
  }
  const closes = [...byClose.keys()].sort((a, b) => a - b);
  const batches = [];
  let opened = -Infinity;
  for (const close of closes) { // by clock time, because exchange maintenance leaves gaps
    if (close - opened > 7 * 900) {
      opened = close;
      batches.push([]);
    }
    batches.at(-1).push(...byClose.get(close));
  }
  let done = 0;
  await pool(batches, 2, async (batch) => {
    const markets = new Map(batch.map((m) => [m.ticker, m]));
    const [first, last] = [Math.min(...batch.map((m) => m.close)), Math.max(...batch.map((m) => m.close))];
    const url = `${KALSHI}/markets/candlesticks?market_tickers=${[...markets.keys()].join(',')}&start_ts=${first - 840}&end_ts=${last}&period_interval=1`;
    for (const m of (await get(url)).markets || []) {
      const market = markets.get(m.market_ticker || m.ticker);
      for (const c of market ? m.candlesticks || [] : []) {
        const left = Math.round((market.close - c.end_period_ts) / 60);
        if (left < 0 || left > 14) continue;
        rows.get(market.coin).push([market.close, left, c.yes_bid.close_dollars, c.yes_ask.close_dollars, c.volume_fp].map((v) => (v === null || v === undefined ? '' : Number(v))));
      }
    }
    if (++done % 100 === 0) {
      save();
      console.log(`candles: ${done} of ${batches.length} requests`);
    }
    await sleep(250);
  });
  save();
  for (const coin of coins) console.log(`${coin}: ${rows.get(coin).length} candles for ${new Set(rows.get(coin).map((row) => Number(row[0]))).size} markets`);
}

// Windows where Coinbase prices at 3 minutes left suggest that most coins agree and one is undecided.
function stragglerWindows(coins, from, to, { clearly = 0.4, undecided = 0.5, need = 6 } = {}) {
  const spot = coins.map((coin) => {
    const price = new Map(readRows(`spot-${coin}.csv`).map((row) => [Number(row[0]), Number(row[4])]));
    let last = NaN;
    const filled = new Map();
    for (let t = from - 2 * DAY; t <= to; t += 60) {
      last = price.get(t) ?? last;
      filled.set(t, last);
    }
    return filled;
  });
  const typical = (prices, t) => {
    let [sum, n] = [0, 0];
    for (let u = t - DAY; u < t; u += 60) {
      const move = Math.log(prices.get(u) / prices.get(u - 60));
      if (Number.isFinite(move)) { sum += move * move; n++; }
    }
    return Math.sqrt((sum / n) * 3);
  };
  const picked = [];
  for (let close = from + 900; close <= to; close += 900) {
    const lead = spot.map((prices) => Math.log(prices.get(close - 240) / prices.get(close - 960)) / typical(prices, close - 240));
    const clear = (sign, skip) => lead.filter((v, i) => i !== skip && v * sign > clearly).length;
    if (lead.some((v, i) => Math.abs(v) < undecided && Math.max(clear(1, i), clear(-1, i)) >= need)) picked.push(close);
  }
  return picked;
}

async function fetchArchive(coins, from, to) {
  const rows = new Map(coins.map((coin) => [coin, readRows(`candles-${coin}.csv`)]));
  const have = new Map(coins.map((coin) => [coin, new Set(rows.get(coin).map((row) => Number(row[0])))]));
  const tickers = new Map(coins.map((coin) => [coin, new Map(readRows(`markets-${coin}.csv`).map((row) => [Number(row[2]), row[0]]))]));
  const jobs = stragglerWindows(coins, from, to).flatMap((close) => coins.map((coin) => ({ coin, close, ticker: tickers.get(coin).get(close) }))).filter((j) => j.ticker && !have.get(j.coin).has(j.close));
  console.log(`archive: ${jobs.length} requests`);
  const save = () => coins.forEach((coin) => {
    rows.get(coin).sort((a, b) => Number(a[0]) - Number(b[0]) || Number(b[1]) - Number(a[1]));
    writeRows(`candles-${coin}.csv`, 'close,minutes_left,bid,ask,volume', rows.get(coin));
  });
  let done = 0;
  for (const { coin, close, ticker } of jobs) {
    const data = await get(`${KALSHI}/historical/markets/${ticker}/candlesticks?start_ts=${close - 240}&end_ts=${close}&period_interval=1`);
    for (const c of data.candlesticks || []) {
      const left = Math.round((close - c.end_period_ts) / 60);
      if (left >= 0 && left <= 14) rows.get(coin).push([close, left, Number(c.yes_bid.close), Number(c.yes_ask.close), Number(c.volume)]);
    }
    if (++done % 1000 === 0) {
      save();
      console.log(`archive: ${done} of ${jobs.length}`);
    }
    await sleep(110);
  }
  save();
  console.log(`archive: finished ${done}`);
}

async function fetchSpot(coin, from, to) {
  const starts = [];
  for (let t = from; t < to; t += 300 * 60) starts.push(t);
  const rows = new Map(readRows(`spot-${coin}.csv`).map((row) => [Number(row[0]), row])); // keep what an earlier run downloaded
  await pool(starts, 3, async (start) => {
    const iso = (t) => new Date(t * 1000).toISOString();
    for (const [t, low, high, open, close, volume] of await get(`${COINBASE}/products/${coin}-USD/candles?granularity=60&start=${iso(start)}&end=${iso(Math.min(to, start + 299 * 60))}`)) {
      rows.set(t, [t, open, high, low, close, volume]);
    }
    await sleep(330);
  });
  writeRows(`spot-${coin}.csv`, 'start,open,high,low,close,volume', [...rows.values()].sort((a, b) => Number(a[0]) - Number(b[0])));
  console.log(`${coin}: ${rows.size} spot minutes`);
}

async function main() {
  const [step, ...rest] = process.argv.slice(2);
  const option = (name, fallback) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : fallback);
  const from = seconds(`${option('--from', '2026-11-02')}T00:00:00Z`);
  const to = seconds(`${option('--to', '2026-12-22')}T00:00:00Z`);
  const coins = option('--coins', COINS.join(',')).split(',');
  const steps = { markets: fetchMarkets, candles: fetchCandles, spot: fetchSpot, archive: fetchArchive };
  if (!steps[step] || !(to > from)) {
    console.error('usage: node src/research/cross-crypto/fetch.js <markets|candles|spot|archive> [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--coins BTC,ETH]');
    process.exit(1);
  }
  if (step === 'candles' || step === 'archive') await steps[step](coins, from, to);
  else await pool(coins, step === 'spot' ? 1 : 3, (coin) => steps[step](coin, from, to));
}

module.exports = { COINS, DATA, DAY, readRows, marketRow, stragglerWindows };

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
