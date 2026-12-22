'use strict';

// Environment parsing (src/lib/config.js -> buildConfig) and its agreement with
// .env.example. buildConfig takes the environment as an argument, so none of
// this depends on the developer's real .env. No database, no network.

const fs = require('fs');
const path = require('path');
const { check, near, finish } = require('./helpers');
const { buildConfig, ConfigError } = require('../src/lib/config');

const ROOT = path.join(__dirname, '..');

function throwsNaming(env, name) {
  try {
    buildConfig(env);
    return false;
  } catch (err) {
    return err instanceof ConfigError && err.message.includes(name);
  }
}

// --- defaults ------------------------------------------------------------------
{
  const c = buildConfig({});
  check('database defaults: local host, 5432, btc_research', c.pg.host === '127.0.0.1' && c.pg.port === 5432 && c.pg.database === 'btc_research');
  check('database user and password are left to the environment (undefined, not an empty string)', c.pg.user === undefined && c.pg.password === undefined);
  check('Kalshi defaults to prod with the documented REST and WebSocket URLs',
    c.kalshi.env === 'prod' && c.kalshi.rest === 'https://api.elections.kalshi.com/trade-api/v2' &&
    c.kalshi.ws === 'wss://api.elections.kalshi.com/trade-api/ws/v2' && c.kalshi.wsSignPath === '/trade-api/ws/v2');
  check('the WebSocket signature path matches the URL path', new URL(c.kalshi.ws).pathname === c.kalshi.wsSignPath);
  check('default series are KXBTC15M and KXBTC', c.kalshi.series.join(',') === 'KXBTC15M,KXBTC');
  check('no credentials by default', c.kalshi.apiKeyId === '' && c.kalshi.privateKeyPath === '' && c.pythApiKey === '' && c.ntfyTopic === '');
  check('backfill window defaults to 90 days', c.backfillDays === 90);
  check('monitor defaults', c.dislocation.minGap === 0.03 && c.dislocation.minRunS === 3 && c.dislocation.alertCooldownS === 60);
  check('collector tuning defaults', c.snapshotIntervalMs === 1000 && c.forceSnapshotEveryMs === 30000 && c.discoveryIntervalMs === 30000);
  check('live board listens on localhost:8791 by default (no auth, so not public)', c.liveBoard.host === '127.0.0.1' && c.liveBoard.port === 8791);
}

// --- blank values fall back, exactly as .env.example promises ----------------------------
{
  const blanks = {};
  for (const line of fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8').split('\n')) {
    const m = /^([A-Z][A-Z0-9_]*)=/.exec(line);
    if (m) blanks[m[1]] = '';
  }
  check('every variable blank (or whitespace) gives the same config as an empty environment',
    JSON.stringify(buildConfig(blanks)) === JSON.stringify(buildConfig({})) &&
    JSON.stringify(buildConfig({ PGPORT: '  ', BACKFILL_DAYS: ' ' })) === JSON.stringify(buildConfig({})));
}

// --- overrides -----------------------------------------------------------------------------
{
  const c = buildConfig({
    PGHOST: 'db.internal', PGPORT: '5433', PGDATABASE: 'research', PGUSER: 'btc', PGPASSWORD: 'pw',
    KALSHI_API_KEY_ID: 'key-id', KALSHI_PRIVATE_KEY_PATH: '/keys/k.pem', KALSHI_ENV: 'DEMO',
    KALSHI_SERIES: ' kxbtc15m , KXETH15M ,, ', BACKFILL_DAYS: '30', PYTH_API_KEY: 'p', NTFY_TOPIC: 't',
    DISLOC_MIN_GAP: '0.05', DISLOC_MIN_RUN_S: '5', DISLOC_ALERT_COOLDOWN_S: '120',
    SNAPSHOT_INTERVAL_MS: '500', FORCE_SNAPSHOT_EVERY_MS: '10000', DISCOVERY_INTERVAL_MS: '15000',
    LIVE_BOARD_PORT: '9000', LIVE_BOARD_HOST: '0.0.0.0'
  });
  check('database overrides are parsed (port becomes a number)', c.pg.host === 'db.internal' && c.pg.port === 5433 && c.pg.database === 'research' && c.pg.user === 'btc' && c.pg.password === 'pw');
  check('KALSHI_ENV is case-insensitive and selects the demo hosts', c.kalshi.env === 'demo' && c.kalshi.rest.includes('demo-api.kalshi.co') && c.kalshi.ws.startsWith('wss://demo-api.kalshi.co'));
  check('series list is trimmed and empty entries dropped', c.kalshi.series.length === 2 && c.kalshi.series[0] === 'kxbtc15m' && c.kalshi.series[1] === 'KXETH15M');
  check('credentials are passed through', c.kalshi.apiKeyId === 'key-id' && c.kalshi.privateKeyPath === '/keys/k.pem' && c.pythApiKey === 'p' && c.ntfyTopic === 't');
  check('numeric settings are parsed as numbers',
    c.backfillDays === 30 && near(c.dislocation.minGap, 0.05) && c.dislocation.minRunS === 5 && c.dislocation.alertCooldownS === 120 &&
    c.snapshotIntervalMs === 500 && c.forceSnapshotEveryMs === 10000 && c.discoveryIntervalMs === 15000 && c.liveBoard.port === 9000 && c.liveBoard.host === '0.0.0.0');
}
{
  const c = buildConfig({ DISLOC_MIN_GAP: '0', DISLOC_ALERT_COOLDOWN_S: '0', DISLOC_MIN_RUN_S: '0' });
  check('an explicit 0 is honoured where 0 is meaningful (not replaced by the default)',
    c.dislocation.minGap === 0 && c.dislocation.alertCooldownS === 0 && c.dislocation.minRunS === 0);
}

// --- invalid values fail fast, naming the variable ----------------------------------------------
{
  check('an unknown KALSHI_ENV names KALSHI_ENV and the allowed values',
    (() => { try { buildConfig({ KALSHI_ENV: 'staging' }); return false; } catch (e) { return e.message.includes('KALSHI_ENV') && e.message.includes('prod') && e.message.includes('demo') && e.message.includes('staging'); } })());
  // These all used to become NaN (or 1ms timers, or an Invalid Date) without any message.
  check('legacy behaviour check: Number("abc") is NaN and setInterval would treat it as 1ms', Number.isNaN(Number('abc')));
  const numericVars = ['PGPORT', 'BACKFILL_DAYS', 'DISLOC_MIN_GAP', 'DISLOC_MIN_RUN_S', 'DISLOC_ALERT_COOLDOWN_S',
    'SNAPSHOT_INTERVAL_MS', 'FORCE_SNAPSHOT_EVERY_MS', 'DISCOVERY_INTERVAL_MS', 'LIVE_BOARD_PORT'];
  for (const name of numericVars) {
    check(`${name}=abc is rejected, naming ${name}`, throwsNaming({ [name]: 'abc' }, name));
    check(`${name}=Infinity is rejected`, throwsNaming({ [name]: 'Infinity' }, name));
  }
  for (const name of ['PGPORT', 'LIVE_BOARD_PORT']) {
    check(`${name} must be a whole port number in 1..65535`,
      throwsNaming({ [name]: '0' }, name) && throwsNaming({ [name]: '70000' }, name) && throwsNaming({ [name]: '54.5' }, name) && throwsNaming({ [name]: '-1' }, name));
  }
  for (const name of ['SNAPSHOT_INTERVAL_MS', 'FORCE_SNAPSHOT_EVERY_MS', 'DISCOVERY_INTERVAL_MS']) {
    check(`${name} must be a positive whole number of ms (0 would spin the event loop)`,
      throwsNaming({ [name]: '0' }, name) && throwsNaming({ [name]: '-5' }, name) && throwsNaming({ [name]: '1.5' }, name));
  }
  check('BACKFILL_DAYS must be positive', throwsNaming({ BACKFILL_DAYS: '0' }, 'BACKFILL_DAYS') && throwsNaming({ BACKFILL_DAYS: '-3' }, 'BACKFILL_DAYS'));
  check('monitor thresholds may not be negative',
    throwsNaming({ DISLOC_MIN_GAP: '-0.1' }, 'DISLOC_MIN_GAP') && throwsNaming({ DISLOC_MIN_RUN_S: '-1' }, 'DISLOC_MIN_RUN_S') && throwsNaming({ DISLOC_ALERT_COOLDOWN_S: '-1' }, 'DISLOC_ALERT_COOLDOWN_S'));
  check('a series list with no series is rejected, naming KALSHI_SERIES', throwsNaming({ KALSHI_SERIES: ' , ,' }, 'KALSHI_SERIES'));
  check('ConfigError is an Error with a name', (() => { try { buildConfig({ PGPORT: 'x' }); } catch (e) { return e instanceof Error && e.name === 'ConfigError'; } return false; })());
}
{
  // Error messages must not leak other settings (the password is in the same environment).
  let msg = '';
  try { buildConfig({ PGPASSWORD: 'hunter2-secret', KALSHI_API_KEY_ID: 'abcd-1234-uuid', PYTH_API_KEY: 'pyth-secret', PGPORT: 'oops' }); } catch (e) { msg = e.message; }
  check('a config error does not echo passwords, key ids or API keys', msg.includes('PGPORT') && !/hunter2|abcd-1234|pyth-secret/.test(msg), msg);
  const env = { PGPASSWORD: 'x', PGPORT: '5433' };
  const before = JSON.stringify(env);
  buildConfig(env);
  check('buildConfig does not modify its input', JSON.stringify(env) === before);
}

// --- .env.example and the code agree ---------------------------------------------------------------
{
  const documented = new Set();
  for (const line of fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8').split('\n')) {
    const m = /^([A-Z][A-Z0-9_]*)=/.exec(line);
    if (m) documented.add(m[1]);
  }
  // Every variable buildConfig reads
  const read = new Set();
  buildConfig(new Proxy({}, { get(_, name) { if (typeof name === 'string') read.add(name); return undefined; } }));
  const undocumented = [...read].filter((n) => !documented.has(n));
  check('every variable config.js reads is documented in .env.example', undocumented.length === 0, undocumented.join(', '));

  // Every variable the code or scripts read: process.env.NAME in JS, and the
  // `grep "^NAME=" .env` / ${NAME:-...} patterns the shell scripts use for .env values.
  const used = new Set();
  let allText = '';
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) walk(p);
      else if (/\.(js|sh)$/.test(f.name)) {
        const text = fs.readFileSync(p, 'utf8');
        allText += text + '\n';
        for (const m of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) used.add(m[1]);
        if (f.name.endsWith('.sh')) {
          for (const m of text.matchAll(/grep\s+["']\^([A-Z][A-Z0-9_]*)=/g)) used.add(m[1]);
          for (const m of text.matchAll(/\$\{(NPM_GLOBAL_BIN):-/g)) used.add(m[1]);
        }
      }
    }
  };
  walk(path.join(ROOT, 'src'));
  walk(path.join(ROOT, 'scripts'));
  const ignorable = new Set(['HOME', 'PATH', 'TZ', 'NODE_ENV']);
  const missingDocs = [...used].filter((n) => !documented.has(n) && !ignorable.has(n) && !read.has(n));
  check('every environment variable the code or scripts read is documented in .env.example', missingDocs.length === 0, missingDocs.join(', '));
  const dead = [...documented].filter((n) => !read.has(n) && !new RegExp(`\\b${n}\\b`).test(allText));
  check('every variable in .env.example is actually used somewhere', dead.length === 0, dead.join(', '));
  check('.env.example documents the Postgres role and the Kalshi key variables',
    ['PGUSER', 'PGPASSWORD', 'KALSHI_API_KEY_ID', 'KALSHI_PRIVATE_KEY_PATH'].every((n) => documented.has(n)));
}

finish();
