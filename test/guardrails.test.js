'use strict';

// Repository guardrails, enforced by scanning the source tree: this is a
// research / paper-trading project. There must be no order-placement code, no
// authenticated trading endpoints, no outbound POST other than the optional
// ntfy.sh notification, and no key material committed. No database, no network.

const fs = require('fs');
const path = require('path');
const { check, finish } = require('./helpers');

const ROOT = path.join(__dirname, '..');

function files(dir, exts, skip = []) {
  const out = [];
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    if (f.name === 'node_modules' || f.name === '.git' || skip.includes(f.name)) continue;
    const p = path.join(dir, f.name);
    if (f.isDirectory()) out.push(...files(p, exts, skip));
    else if (exts.some((e) => f.name.endsWith(e))) out.push(p);
  }
  return out;
}
const rel = (p) => path.relative(ROOT, p);

const code = [...files(path.join(ROOT, 'src'), ['.js']), ...files(path.join(ROOT, 'scripts'), ['.js', '.sh'])];
const FORBIDDEN = [
  [/\/portfolio\b/i, 'Kalshi portfolio endpoints'],
  [/\/orders\b/i, 'order endpoints'],
  [/create[_-]?order|place[_-]?order|cancel[_-]?order|amend[_-]?order|batched[_-]?orders|client_order_id/i, 'order placement/cancellation'],
  [/\bmarket[_-]?order|limit[_-]?order\b/i, 'order types'],
  [/\.(buy|sell)\s*\(/, 'buy/sell calls']
];
for (const [re, what] of FORBIDDEN) {
  const hits = code.filter((f) => re.test(fs.readFileSync(f, 'utf8'))).map(rel);
  check(`no ${what} anywhere in src/ or scripts/`, hits.length === 0, hits.join(', '));
}

// Every outbound POST is the optional ntfy notification.
{
  const posts = [];
  for (const f of code) {
    const text = fs.readFileSync(f, 'utf8');
    if (/method:\s*['"]POST['"]|curl\b[^\n]*(-d|--data)/.test(text)) posts.push([rel(f), /ntfy\.sh/.test(text)]);
  }
  check('every outbound POST (JS fetch or curl) targets ntfy.sh', posts.every(([, ntfy]) => ntfy), posts.map(([f]) => f).join(', '));
  check('the only authenticated requests are the Kalshi GET signer and the websocket handshake',
    code.filter((f) => /KALSHI-ACCESS/.test(fs.readFileSync(f, 'utf8'))).map(rel).join() === path.join('src', 'lib', 'kalshi-auth.js'));
  const nonGet = code.filter((f) => /signHeaders\(\s*['"](?!GET)/.test(fs.readFileSync(f, 'utf8'))).map(rel);
  check('requests are only ever signed for GET', nonGet.length === 0, nonGet.join(', '));
}

// No key material or real secrets committed
{
  const all = files(ROOT, ['.js', '.json', '.md', '.sh', '.sql', '.html', '.yml', '.yaml', '.example']);
  const pem = all.filter((f) => /-----BEGIN [A-Z ]*(PRIVATE KEY|CERTIFICATE)-----/.test(fs.readFileSync(f, 'utf8'))).map(rel);
  check('no PEM private keys or certificates in the tree', pem.length === 0, pem.join(', '));
  const env = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  const filled = env.split('\n').filter((l) => /^(KALSHI_API_KEY_ID|PYTH_API_KEY|NTFY_TOPIC)=\S/.test(l));
  check('.env.example ships no filled-in credentials', filled.length === 0, filled.join(' | '));
  const gi = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  check('.gitignore keeps .env, keys and logs out of git', /^\.env\*/m.test(gi) && /\*\.pem/.test(gi) && /\*\.key/.test(gi) && /^logs\//m.test(gi));
}

// PM2 config and npm scripts point at files that exist
{
  const eco = require('../ecosystem.config.js');
  check('every PM2 app script exists', eco.apps.every((a) => fs.existsSync(path.join(ROOT, a.script))));
  const pkg = require('../package.json');
  const targets = Object.values(pkg.scripts).map((c) => (c.match(/^node\s+(\S+\.js)/) || [])[1]).filter(Boolean);
  check('every npm script target exists', targets.every((t) => fs.existsSync(path.join(ROOT, t))), targets.join(' '));
  check('npm test runs the whole suite', pkg.scripts.test === 'node test/run.js');
  check('Node 20+ is declared (global fetch, AbortSignal.timeout)', pkg.engines && /20/.test(pkg.engines.node));
  const stopMs = 5000;   // default shutdown timeout in src/lib/lifecycle.js
  check('PM2 gives each collector longer than the shutdown timeout before SIGKILL',
    eco.apps.every((a) => a.kill_timeout >= stopMs + 1000), eco.apps.map((a) => `${a.name}:${a.kill_timeout}`).join(' '));
}

finish();
