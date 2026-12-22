'use strict';

// Downloads what the cross-crypto study needs, from public endpoints only: no
// API key, no database, no npm install. Safe to stop and restart.
//
//   markets   every settled 15-minute market of each coin (strike, settlement, result, volume)
//   candles   1-minute bid, ask and volume of each market since --from
//   spot      1-minute Coinbase prices of each coin since --from
//
// Usage: node src/research/cross-crypto/fetch.js <markets|candles|spot> [--from 2026-11-02] [--to 2026-12-22]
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

async function fetchMarkets(coin) {
  const series = `KX${coin}15M`;
  const seen = new Map();
  for (const base of [`${KALSHI}/markets?series_ticker=${series}&status=settled&limit=1000`, `${KALSHI}/historical/markets?series_ticker=${series}&limit=1000`]) {
    let cursor = '';
    do {
      const page = await get(cursor ? `${base}&cursor=${encodeURIComponent(cursor)}` : base);
      for (const m of page.markets || []) {
        if (m.result !== 'yes' && m.result !== 'no') continue;
        seen.set(m.ticker, [m.ticker, seconds(m.open_time), seconds(m.close_time), m.floor_strike ?? '', m.expiration_value ?? '', m.result === 'yes' ? 1 : 0, m.volume_fp ?? '', m.open_interest_fp ?? '']);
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
  const steps = { markets: fetchMarkets, candles: fetchCandles, spot: fetchSpot };
  if (!steps[step] || !(to > from)) {
    console.error('usage: node src/research/cross-crypto/fetch.js <markets|candles|spot> [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--coins BTC,ETH]');
    process.exit(1);
  }
  if (step === 'candles') await fetchCandles(coins, from, to);
  else await pool(coins, step === 'spot' ? 1 : 3, (coin) => steps[step](coin, from, to));
}

module.exports = { COINS, DATA, DAY, readRows };

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
