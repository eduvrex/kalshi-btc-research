'use strict';

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const KALSHI_BASES = {
  prod: {
    rest: 'https://api.elections.kalshi.com/trade-api/v2',
    ws: 'wss://api.elections.kalshi.com/trade-api/ws/v2',
    wsSignPath: '/trade-api/ws/v2'
  },
  demo: {
    rest: 'https://demo-api.kalshi.co/trade-api/v2',
    ws: 'wss://demo-api.kalshi.co/trade-api/ws/v2',
    wsSignPath: '/trade-api/ws/v2'
  }
};

class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

// Text setting: empty/blank falls back to the default (as .env.example says).
function text(env, name, def = '') {
  const v = env[name];
  return v === undefined || v === null || String(v).trim() === '' ? def : String(v);
}

// Optional text setting with no default: undefined when blank, so the pg
// driver can still fall back to its own PGUSER/PGPASSWORD handling.
function optText(env, name) {
  const v = env[name];
  return v === undefined || v === null || String(v).trim() === '' ? undefined : String(v);
}

// Numeric setting: blank falls back to the default; anything that is not a
// finite number within the stated bounds is a startup error naming the
// variable (the value is not echoed: it might be a mis-pasted secret). A
// NaN here used to slip through to setInterval(fn, NaN), which runs every 1ms.
function num(env, name, def, { min, gt, max, integer } = {}) {
  const raw = env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return def;
  const v = Number(raw);
  const bounds = [];
  if (integer) bounds.push('a whole number');
  else bounds.push('a number');
  if (gt !== undefined) bounds.push(`greater than ${gt}`);
  if (min !== undefined) bounds.push(`at least ${min}`);
  if (max !== undefined) bounds.push(`at most ${max}`);
  const need = `${name} must be ${bounds.join(', ')} (leave it blank for the default ${def})`;
  if (!Number.isFinite(v)) throw new ConfigError(`${need}; the value given is not a valid number`);
  if (integer && !Number.isInteger(v)) throw new ConfigError(`${need}; the value given is not a whole number`);
  if ((min !== undefined && v < min) || (gt !== undefined && v <= gt) || (max !== undefined && v > max)) {
    throw new ConfigError(`${need}; the value given is out of range`);
  }
  return v;
}

// Pure: builds the configuration from an environment object (no dotenv, no
// process access), so it can be tested with any input.
function buildConfig(env) {
  const kalshiEnv = text(env, 'KALSHI_ENV', 'prod').toLowerCase();
  if (!KALSHI_BASES[kalshiEnv]) {
    throw new ConfigError(`KALSHI_ENV must be prod or demo, got: ${kalshiEnv}`);
  }
  const series = text(env, 'KALSHI_SERIES', 'KXBTC15M,KXBTC')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (series.length === 0) {
    throw new ConfigError('KALSHI_SERIES must list at least one series ticker, e.g. KXBTC15M,KXBTC (leave it blank for the default)');
  }
  return {
    pg: {
      host: text(env, 'PGHOST', '127.0.0.1'),
      port: num(env, 'PGPORT', 5432, { integer: true, min: 1, max: 65535 }),
      database: text(env, 'PGDATABASE', 'btc_research'),
      user: optText(env, 'PGUSER'),
      password: optText(env, 'PGPASSWORD')
    },
    kalshi: {
      env: kalshiEnv,
      rest: KALSHI_BASES[kalshiEnv].rest,
      ws: KALSHI_BASES[kalshiEnv].ws,
      wsSignPath: KALSHI_BASES[kalshiEnv].wsSignPath,
      apiKeyId: text(env, 'KALSHI_API_KEY_ID'),
      privateKeyPath: text(env, 'KALSHI_PRIVATE_KEY_PATH'),
      series
    },
    backfillDays: num(env, 'BACKFILL_DAYS', 90, { gt: 0 }),
    pythApiKey: text(env, 'PYTH_API_KEY'),
    ntfyTopic: text(env, 'NTFY_TOPIC'),
    dislocation: {
      minGap: num(env, 'DISLOC_MIN_GAP', 0.03, { min: 0 }),
      minRunS: num(env, 'DISLOC_MIN_RUN_S', 3, { min: 0 }),
      alertCooldownS: num(env, 'DISLOC_ALERT_COOLDOWN_S', 60, { min: 0 })
    },
    snapshotIntervalMs: num(env, 'SNAPSHOT_INTERVAL_MS', 1000, { integer: true, min: 1 }),
    forceSnapshotEveryMs: num(env, 'FORCE_SNAPSHOT_EVERY_MS', 30000, { integer: true, min: 1 }),
    discoveryIntervalMs: num(env, 'DISCOVERY_INTERVAL_MS', 30000, { integer: true, min: 1 }),
    liveBoard: {
      host: text(env, 'LIVE_BOARD_HOST', '127.0.0.1'),
      port: num(env, 'LIVE_BOARD_PORT', 8791, { integer: true, min: 1, max: 65535 })
    }
  };
}

// A bad setting is a startup error, not a stack trace: say which variable and stop.
let config;
try {
  config = buildConfig(process.env);
} catch (err) {
  if (!(err instanceof ConfigError)) throw err;
  require('./log').error(`configuration error: ${err.message}. Every setting is documented in .env.example.`);
  process.exit(1);
}

// Exposed for tests without changing the shape of the config object itself.
Object.defineProperty(config, 'buildConfig', { value: buildConfig, enumerable: false });
Object.defineProperty(config, 'ConfigError', { value: ConfigError, enumerable: false });

module.exports = config;
