'use strict';

// Startup checks: required variables, the Kalshi private-key file, and
// friendlier explanations of common PostgreSQL connection errors. Secrets are
// never echoed. Uses temp files and a throwaway generated RSA key only: no
// database, no network, no real credentials.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { check, finish } = require('./helpers');
const E = require('../src/lib/env');

// --- required variables ---------------------------------------------------------
check('missingVars lists unset, empty and blank variables, in order',
  E.missingVars({ A: 'x', B: '', C: '   ' }, ['A', 'B', 'C', 'D']).join(',') === 'B,C,D');
check('missingVars is empty when everything is set', E.missingVars({ A: 'x', B: '0' }, ['A', 'B']).length === 0);
check('a value of "0" counts as set', E.missingVars({ A: '0' }, ['A']).length === 0);

{
  let err = null;
  try { E.requireEnv(['PGUSER', 'KALSHI_API_KEY_ID'], { PGPASSWORD: 'hunter2-secret' }, 'collector-kalshi'); } catch (e) { err = e; }
  check('requireEnv throws an EnvError naming every missing variable',
    err instanceof E.EnvError && err.message.includes('PGUSER') && err.message.includes('KALSHI_API_KEY_ID'));
  check('the message points at .env.example and the program', err.message.includes('.env.example') && err.message.includes('collector-kalshi'));
  check('the message never contains values of other variables', !err.message.includes('hunter2-secret'));
  check('EnvError.vars lists the missing names', err.vars.join(',') === 'PGUSER,KALSHI_API_KEY_ID');
  check('requireEnv passes silently when satisfied', (() => { E.requireEnv(['PGUSER'], { PGUSER: 'btc' }); return true; })());
}

// --- Kalshi credentials ----------------------------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kalshi-env-test-'));
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pemPrivate = path.join(tmp, 'private.pem');
const pemPublic = path.join(tmp, 'public.pem');
const garbage = path.join(tmp, 'garbage.pem');
const empty = path.join(tmp, 'empty.pem');
fs.writeFileSync(pemPrivate, privateKey.export({ type: 'pkcs8', format: 'pem' }));
fs.writeFileSync(pemPublic, publicKey.export({ type: 'spki', format: 'pem' }));
fs.writeFileSync(garbage, 'TOP-SECRET-GARBAGE-CONTENT-12345');
fs.writeFileSync(empty, '');

{
  const none = E.kalshiCredentialProblems({});
  check('with nothing set both variables are reported', none.length === 2 && none.join(' ').includes('KALSHI_API_KEY_ID') && none.join(' ').includes('KALSHI_PRIVATE_KEY_PATH'));
  const noPath = E.kalshiCredentialProblems({ KALSHI_API_KEY_ID: 'id' });
  check('a missing key path is reported by name', noPath.length === 1 && noPath[0].includes('KALSHI_PRIVATE_KEY_PATH'));
  const noId = E.kalshiCredentialProblems({ KALSHI_PRIVATE_KEY_PATH: pemPrivate });
  check('a missing key id is reported by name', noId.length === 1 && noId[0].includes('KALSHI_API_KEY_ID'));
  const ok = E.kalshiCredentialProblems({ KALSHI_API_KEY_ID: 'id', KALSHI_PRIVATE_KEY_PATH: pemPrivate });
  check('a readable RSA private key passes', ok.length === 0, ok.join('; '));
  const gone = E.kalshiCredentialProblems({ KALSHI_API_KEY_ID: 'id', KALSHI_PRIVATE_KEY_PATH: path.join(tmp, 'nope.pem') });
  check('a key path that does not exist is reported by variable name', gone.length === 1 && gone[0].includes('KALSHI_PRIVATE_KEY_PATH') && /not found|does not exist/i.test(gone[0]));
  const dir = E.kalshiCredentialProblems({ KALSHI_API_KEY_ID: 'id', KALSHI_PRIVATE_KEY_PATH: tmp });
  check('a directory instead of a file is reported', dir.length === 1 && dir[0].includes('KALSHI_PRIVATE_KEY_PATH'));
  const bad = E.kalshiCredentialProblems({ KALSHI_API_KEY_ID: 'id', KALSHI_PRIVATE_KEY_PATH: garbage });
  check('a file that is not a PEM private key is reported', bad.length === 1 && bad[0].includes('KALSHI_PRIVATE_KEY_PATH') && /PEM|private key/i.test(bad[0]));
  check('the file contents are never echoed', !bad.join(' ').includes('TOP-SECRET-GARBAGE'));
  check('an empty key file is reported', E.kalshiCredentialProblems({ KALSHI_API_KEY_ID: 'id', KALSHI_PRIVATE_KEY_PATH: empty }).length === 1);
  const pub = E.kalshiCredentialProblems({ KALSHI_API_KEY_ID: 'id', KALSHI_PRIVATE_KEY_PATH: pemPublic });
  check('a PUBLIC key is rejected (signing needs the private key)', pub.length === 1 && pub[0].includes('KALSHI_PRIVATE_KEY_PATH'));
  const idWithSpaces = E.kalshiCredentialProblems({ KALSHI_API_KEY_ID: '   ', KALSHI_PRIVATE_KEY_PATH: pemPrivate });
  check('a blank key id counts as missing', idWithSpaces.length === 1 && idWithSpaces[0].includes('KALSHI_API_KEY_ID'));
  const msgs = [none, noPath, noId, gone, dir, bad, pub].flat().join(' ');
  check('no problem message contains PEM material', !/BEGIN|PRIVATE KEY-----/.test(msgs));
}
fs.rmSync(tmp, { recursive: true, force: true });

// --- PostgreSQL connection errors ------------------------------------------------------------
{
  const pg = { host: 'db.example', port: 5433, database: 'btc_research', user: 'btc' };
  const refused = E.describeDbError(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5433'), { code: 'ECONNREFUSED' }), pg);
  check('connection refused points at the server and PGHOST/PGPORT', refused && refused.includes('PGHOST') && refused.includes('PGPORT') && refused.includes('db.example:5433'));
  const dns = E.describeDbError(Object.assign(new Error('getaddrinfo ENOTFOUND nohost'), { code: 'ENOTFOUND' }), pg);
  check('unknown host points at PGHOST', dns && dns.includes('PGHOST'));
  const nopw = E.describeDbError(new Error('SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string'), pg);
  check('the cryptic "client password must be a string" is explained as a missing PGPASSWORD', nopw && nopw.includes('PGPASSWORD'));
  const badpw = E.describeDbError(Object.assign(new Error('password authentication failed for user "btc"'), { code: '28P01' }), pg);
  check('a wrong password points at PGUSER/PGPASSWORD', badpw && badpw.includes('PGUSER') && badpw.includes('PGPASSWORD'));
  const norole = E.describeDbError(Object.assign(new Error('role "btc" does not exist'), { code: '28000' }), pg);
  check('a missing role points at PGUSER and the setup step', norole && norole.includes('PGUSER'));
  const nodb = E.describeDbError(Object.assign(new Error('database "btc_research" does not exist'), { code: '3D000' }), pg);
  check('a missing database points at PGDATABASE', nodb && nodb.includes('PGDATABASE') && nodb.includes('btc_research'));
  const norel = E.describeDbError(Object.assign(new Error('relation "kalshi_markets" does not exist'), { code: '42P01' }), pg);
  check('a missing table suggests npm run migrate', norel && norel.includes('npm run migrate'));
  check('unrecognised errors are left alone', E.describeDbError(new Error('something else'), pg) === null && E.describeDbError(null, pg) === null);
  check('explanations contain no password (the config handed over has none)',
    ![refused, dns, nopw, badpw, norole, nodb, norel].some((m) => /password: |hunter2/i.test(m)));
}

finish();
