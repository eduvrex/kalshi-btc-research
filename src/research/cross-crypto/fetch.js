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

async function get(url, attempts = 8) {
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

async function fetchCandles(coin, from, to) {
  const markets = readRows(`markets-${coin}.csv`).map(([ticker, , close]) => ({ ticker, close: Number(close) })).filter((m) => m.close > from && m.close <= to);
  const batches = [];
  for (let i = 0; i < markets.length; i += 100) batches.push(markets.slice(i, i + 100));
  const rows = [];
  await pool(batches, 2, async (batch) => {
    const closes = new Map(batch.map((m) => [m.ticker, m.close]));
    const url = `${KALSHI}/markets/candlesticks?market_tickers=${batch.map((m) => m.ticker).join(',')}&start_ts=${batch[0].close - 900}&end_ts=${batch.at(-1).close + 60}&period_interval=1`;
    for (const m of (await get(url)).markets || []) {
      const close = closes.get(m.market_ticker || m.ticker);
      for (const c of m.candlesticks || []) {
        const left = Math.round((close - c.end_period_ts) / 60);
        if (close === undefined || left < 0 || left > 14) continue;
        rows.push([close, left, c.yes_bid.close_dollars, c.yes_ask.close_dollars, c.volume_fp].map((v) => (v === null || v === undefined ? '' : Number(v))));
      }
    }
    await sleep(120);
  });
  rows.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  writeRows(`candles-${coin}.csv`, 'close,minutes_left,bid,ask,volume', rows);
  console.log(`${coin}: ${rows.length} candles for ${new Set(rows.map((r) => r[0])).size} of ${markets.length} markets`);
}

async function fetchSpot(coin, from, to) {
  const starts = [];
  for (let t = from; t < to; t += 300 * 60) starts.push(t);
  const rows = new Map();
  await pool(starts, 3, async (start) => {
    const iso = (t) => new Date(t * 1000).toISOString();
    for (const [t, low, high, open, close, volume] of await get(`${COINBASE}/products/${coin}-USD/candles?granularity=60&start=${iso(start)}&end=${iso(Math.min(to, start + 299 * 60))}`)) {
      rows.set(t, [t, open, high, low, close, volume]);
    }
    await sleep(330);
  });
  writeRows(`spot-${coin}.csv`, 'start,open,high,low,close,volume', [...rows.values()].sort((a, b) => a[0] - b[0]));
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
  await pool(coins, step === 'spot' ? 1 : 3, (coin) => steps[step](coin, from, to));
}

module.exports = { COINS, DATA, DAY, readRows };

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
