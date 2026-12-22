'use strict';

// Request signing for the Kalshi websocket handshake: RSA-PSS-SHA256 over
// `${timestampMs}${METHOD}${path-without-query}`, salt length = digest length.
// Uses a throwaway key generated here and verifies the signature locally with
// the public half. Nothing is sent anywhere.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kalshi-auth-test-'));
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const keyFile = path.join(tmp, 'throwaway.pem');
fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }));
// Set before the modules are loaded: config reads the environment at require time.
process.env.KALSHI_API_KEY_ID = 'test-key-id-0000';
process.env.KALSHI_PRIVATE_KEY_PATH = keyFile;
process.env.KALSHI_ENV = 'demo';

const { check, finish } = require('./helpers');
const auth = require('../src/lib/kalshi-auth');
const config = require('../src/lib/config');

check('credentials are detected from the environment', auth.haveCredentials() === true);
check('the test is using the demo environment config', config.kalshi.env === 'demo' && config.kalshi.wsSignPath === '/trade-api/ws/v2');

const before = Date.now();
const h = auth.signHeaders('GET', config.kalshi.wsSignPath);
const after = Date.now();
check('the three documented headers are present', Object.keys(h).sort().join() === 'KALSHI-ACCESS-KEY,KALSHI-ACCESS-SIGNATURE,KALSHI-ACCESS-TIMESTAMP');
check('the key header carries the key id', h['KALSHI-ACCESS-KEY'] === 'test-key-id-0000');
const ts = Number(h['KALSHI-ACCESS-TIMESTAMP']);
check('the timestamp is epoch MILLISECONDS from now', Number.isInteger(ts) && ts >= before && ts <= after);

function verifies(headers, method, p) {
  return crypto.verify(
    'sha256',
    Buffer.from(headers['KALSHI-ACCESS-TIMESTAMP'] + method + p, 'utf8'),
    { key: publicKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST },
    Buffer.from(headers['KALSHI-ACCESS-SIGNATURE'], 'base64')
  );
}
check('the signature verifies as RSA-PSS-SHA256 (salt = digest length) over timestamp + METHOD + path', verifies(h, 'GET', '/trade-api/ws/v2'));
check('...and does not verify for a different path or method',
  !verifies(h, 'GET', '/trade-api/ws/v2/other') && !verifies(h, 'POST', '/trade-api/ws/v2'));
const h2 = auth.signHeaders('GET', '/trade-api/v2/markets');
check('each signature has its own timestamp and verifies for its own path', verifies(h2, 'GET', '/trade-api/v2/markets') && !verifies(h2, 'GET', '/trade-api/ws/v2'));
check('PSS signatures are randomized: signing the same message twice differs',
  (() => {
    const a = auth.signHeaders('GET', '/x');
    const b = auth.signHeaders('GET', '/x');
    return a['KALSHI-ACCESS-SIGNATURE'] !== b['KALSHI-ACCESS-SIGNATURE'];
  })());

fs.rmSync(tmp, { recursive: true, force: true });
finish();
