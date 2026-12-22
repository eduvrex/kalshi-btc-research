'use strict';

// Startup checks that fail fast with a message naming the variable (pure
// helpers; nothing here connects to anything). Messages never include secret
// values: only variable names, and the key FILE PATH (never its contents).

const fs = require('fs');
const crypto = require('crypto');

class EnvError extends Error {
  constructor(message, vars = []) {
    super(message);
    this.name = 'EnvError';
    this.vars = vars;
  }
}

function isBlank(v) {
  return v === undefined || v === null || String(v).trim() === '';
}

// Names from `names` that are unset, empty or whitespace-only in `env`.
function missingVars(env, names) {
  return names.filter((n) => isBlank(env[n]));
}

// Throws an EnvError naming every missing variable.
function requireEnv(names, env = process.env, program = 'this program') {
  const missing = missingVars(env, names);
  if (missing.length === 0) return;
  const plural = missing.length > 1;
  throw new EnvError(
    `${program}: missing required environment variable${plural ? 's' : ''}: ${missing.join(', ')}. ` +
      `Set ${plural ? 'them' : 'it'} in .env (copy .env.example to .env and fill it in) or export ${plural ? 'them' : 'it'} in the shell.`,
    missing
  );
}

// Problems with the Kalshi API credentials the websocket collector needs.
// Returns a list of human-readable problems (empty = fine). Reads the key file
// to prove it parses as an RSA private key, but never reports its contents.
function kalshiCredentialProblems(env = process.env, fsImpl = fs) {
  const problems = [];
  if (isBlank(env.KALSHI_API_KEY_ID)) {
    problems.push('KALSHI_API_KEY_ID is not set (the websocket collector needs your Kalshi API key id)');
  }
  const keyPath = env.KALSHI_PRIVATE_KEY_PATH;
  if (isBlank(keyPath)) {
    problems.push('KALSHI_PRIVATE_KEY_PATH is not set (absolute path to the RSA private key file for that key)');
    return problems;
  }
  let stat;
  try {
    stat = fsImpl.statSync(keyPath);
  } catch (err) {
    problems.push(
      err && err.code === 'EACCES'
        ? `KALSHI_PRIVATE_KEY_PATH is not readable (permission denied): ${keyPath}`
        : `KALSHI_PRIVATE_KEY_PATH points to a file that was not found: ${keyPath}`
    );
    return problems;
  }
  if (!stat.isFile()) {
    problems.push(`KALSHI_PRIVATE_KEY_PATH is a directory, not a key file: ${keyPath}`);
    return problems;
  }
  try {
    const key = crypto.createPrivateKey(fsImpl.readFileSync(keyPath, 'utf8'));
    if (key.asymmetricKeyType !== 'rsa') {
      problems.push(`KALSHI_PRIVATE_KEY_PATH must be an RSA key (found ${key.asymmetricKeyType}): ${keyPath}`);
    }
  } catch (err) {
    problems.push(`KALSHI_PRIVATE_KEY_PATH does not contain a valid PEM private key (is it the private key, not the public one?): ${keyPath}`);
  }
  return problems;
}

// A friendlier explanation of common PostgreSQL connection errors, or null if
// the error is not one we recognise. `pg` is the connection settings WITHOUT
// the password: { host, port, database, user }.
function describeDbError(err, pg) {
  if (!err) return null;
  const code = err.code;
  const msg = String(err.message || '');
  const where = `${pg.host}:${pg.port}`;
  if (code === 'ECONNREFUSED') {
    return `cannot connect to PostgreSQL at ${where}: connection refused. Is the server running? Check PGHOST and PGPORT.`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return `cannot resolve the database host "${pg.host}". Check PGHOST.`;
  }
  if (code === 'ETIMEDOUT') {
    return `timed out connecting to PostgreSQL at ${where}. Check PGHOST, PGPORT and any firewall.`;
  }
  if (msg.includes('client password must be a string')) {
    return 'PostgreSQL asked for a password but PGPASSWORD is not set. Set PGPASSWORD in .env (or use trust authentication for local development).';
  }
  if (code === '28P01') {
    return `password authentication failed for user "${pg.user || '(PGUSER not set)'}". Check PGUSER and PGPASSWORD.`;
  }
  if (code === '28000') {
    return `the PostgreSQL role "${pg.user || '(PGUSER not set)'}" does not exist or may not log in. Check PGUSER (setup: createuser btc --pwprompt).`;
  }
  if (code === '3D000') {
    return `the database "${pg.database}" does not exist. Check PGDATABASE (setup: createdb ${pg.database} --owner <role>).`;
  }
  if (code === '42P01') {
    return 'a table is missing: run `npm run migrate` to apply db/schema.sql.';
  }
  return null;
}

module.exports = { EnvError, isBlank, missingVars, requireEnv, kalshiCredentialProblems, describeDbError };
