'use strict';

// Fail-fast startup check for entry points. Call first thing in main():
//
//   await preflight('collector-kalshi', { kalshi: true });
//
// It checks the settings the program cannot run without, then that PostgreSQL
// is reachable, and on any problem logs a message naming the variable and
// exits with status 1 instead of failing later with a cryptic driver error.
// Secret values are never printed. See .env.example for every setting.

const config = require('./config');
const log = require('./log');
const env = require('./env');

function fail(program, problems) {
  log.error(`${program} cannot start:`);
  for (const p of problems) log.error(`  - ${p}`);
  log.error('Every setting is documented in .env.example.');
  process.exit(1);
}

// db: the program talks to PostgreSQL (needs PGUSER and a reachable server).
// kalshi: the program needs Kalshi API credentials (websocket collector).
async function preflight(program, { db = true, kalshi = false } = {}) {
  const problems = [];
  if (db) {
    for (const name of env.missingVars(process.env, ['PGUSER'])) {
      problems.push(`${name} is not set (the PostgreSQL role to connect as, e.g. btc)`);
    }
  }
  if (kalshi) problems.push(...env.kalshiCredentialProblems(process.env));
  if (problems.length) fail(program, problems);

  if (db) {
    const { pool } = require('./db');
    try {
      await pool.query('SELECT 1');
    } catch (err) {
      const { host, port, database, user } = config.pg;
      fail(program, [env.describeDbError(err, { host, port, database, user }) || `cannot query PostgreSQL: ${err.message}`]);
    }
  }
}

module.exports = { preflight };
