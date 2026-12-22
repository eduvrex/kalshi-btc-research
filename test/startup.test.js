'use strict';

// Every entry point (collectors, backfills, studies, monitor, paper engine,
// board, scripts) must refuse to start when a required setting is missing, say
// which variable, and exit non-zero WITHOUT connecting to anything. Each is run
// as a child process with a minimal environment in which the settings are
// blank; blank (not absent) variables also stop dotenv from loading a real .env
// into the child. No database, no network.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { check, finish } = require('./helpers');

const ROOT = path.join(__dirname, '..');
const ENTRY_POINTS = [
  'scripts/migrate.js',
  'scripts/dashboard-data.js',
  'src/backfill/backfill-kalshi.js',
  'src/backfill/download-spot-history.js',
  'src/collectors/collector-kalshi.js',
  'src/collectors/collector-prices.js',
  'src/research/build-dataset.js',
  'src/research/calibration.js',
  'src/research/conditional-calibration.js',
  'src/research/fit-and-backtest.js',
  'src/research/dip-backtest.js',
  'src/research/path-analysis.js',
  'src/research/prefix-quote-study.js',
  'src/research/crypto-lag-study.js',
  'src/research/live-dislocation-monitor.js',
  'src/research/paper-engine.js',
  'src/report/data-quality.js',
  'src/report/live-board.js'
];

function run(file, extraEnv) {
  const env = {
    PATH: process.env.PATH,
    PGUSER: '', PGPASSWORD: '', PGHOST: '127.0.0.1', PGPORT: '1',
    KALSHI_API_KEY_ID: '', KALSHI_PRIVATE_KEY_PATH: '', PYTH_API_KEY: '', NTFY_TOPIC: '',
    ...extraEnv
  };
  return spawnSync(process.execPath, [path.join(ROOT, file)], { cwd: ROOT, env, encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
}

for (const file of ENTRY_POINTS) {
  const res = run(file, {});
  const out = (res.stdout || '') + (res.stderr || '');
  check(`${file}: exits 1 and names PGUSER when it is missing`,
    res.status === 1 && out.includes('PGUSER'), `status ${res.status}`);
  check(`${file}: points at .env.example and prints no stack trace`,
    out.includes('.env.example') && !/\n\s+at /.test(out));
}

// The websocket collector also needs the Kalshi key: checked before any connection is attempted.
{
  const res = run('src/collectors/collector-kalshi.js', { PGUSER: 'someone' });
  const out = (res.stdout || '') + (res.stderr || '');
  check('collector-kalshi: names KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY_PATH when both are missing',
    res.status === 1 && out.includes('KALSHI_API_KEY_ID') && out.includes('KALSHI_PRIVATE_KEY_PATH'));
  check('collector-kalshi: does not mention a database error (it stopped before connecting)', !/PostgreSQL|ECONNREFUSED/.test(out));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kalshi-startup-test-'));
  const missingKey = path.join(tmp, 'absent.pem');
  const res2 = run('src/collectors/collector-kalshi.js', { PGUSER: 'someone', KALSHI_API_KEY_ID: 'abc-key-id', KALSHI_PRIVATE_KEY_PATH: missingKey });
  const out2 = (res2.stdout || '') + (res2.stderr || '');
  check('collector-kalshi: a key path that does not exist is reported by variable name',
    res2.status === 1 && out2.includes('KALSHI_PRIVATE_KEY_PATH') && out2.includes('not found'));
  check('collector-kalshi: the key id value is not echoed', !out2.includes('abc-key-id'));
  const bad = path.join(tmp, 'bad.pem');
  fs.writeFileSync(bad, 'NOT-A-KEY-TOP-SECRET');
  const res3 = run('src/collectors/collector-kalshi.js', { PGUSER: 'someone', KALSHI_API_KEY_ID: 'abc-key-id', KALSHI_PRIVATE_KEY_PATH: bad });
  const out3 = (res3.stdout || '') + (res3.stderr || '');
  check('collector-kalshi: a key file that is not a PEM key is reported, without echoing it',
    res3.status === 1 && out3.includes('KALSHI_PRIVATE_KEY_PATH') && !out3.includes('NOT-A-KEY-TOP-SECRET'));
  fs.rmSync(tmp, { recursive: true, force: true });
}

// A bad number in the environment stops any program that loads the config, naming the variable.
{
  const res = run('scripts/migrate.js', { PGUSER: 'someone', SNAPSHOT_INTERVAL_MS: 'fast' });
  const out = (res.stdout || '') + (res.stderr || '');
  check('a non-numeric SNAPSHOT_INTERVAL_MS stops startup naming the variable', res.status !== 0 && out.includes('SNAPSHOT_INTERVAL_MS'));
  const res2 = run('src/collectors/collector-prices.js', { PGUSER: 'someone', KALSHI_ENV: 'staging' });
  check('an unknown KALSHI_ENV stops startup naming the variable', res2.status !== 0 && ((res2.stdout || '') + (res2.stderr || '')).includes('KALSHI_ENV'));
}

finish();
