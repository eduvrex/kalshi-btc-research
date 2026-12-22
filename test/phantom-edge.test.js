'use strict';

// The fair-market demo: the simulated prices really are fair, the average-quote
// test really does find an edge in them, and the tradable tests don't. Synthetic
// data with fixed seeds; no database, no network, no installed packages.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const P = require('../src/research/phantom-edge');
const { check, near, finish } = require('./helpers');

const loaded = Object.keys(require.cache);
check('the demo loads without any installed package', !loaded.some((f) => f.includes(`${path.sep}node_modules${path.sep}`)));
check('the demo loads no database or network module', !loaded.some((f) => /[\\/](db|kalshi-rest|kalshi-auth|config)\.js$/.test(f)));

// --- the simulated market is fair ---------------------------------------------------------------
{
  const random = P.makeRandom(11);
  const bins = Array.from({ length: 10 }, () => ({ n: 0, quoted: 0, yes: 0 }));
  for (let i = 0; i < 40000; i++) {
    const rows = P.simulateMarket(random);
    const row = rows[i % rows.length]; // one minute per market, so observations are independent
    const mid = (row.bid_close + row.ask_close) / 2;
    const bin = bins[Math.min(9, Math.floor(mid * 10))];
    bin.n += 1;
    bin.quoted += mid;
    bin.yes += row.y;
  }
  const worst = Math.max(...bins.map((b) => Math.abs(b.yes - b.quoted) / Math.sqrt(b.quoted * (1 - b.quoted / b.n))));
  check('contracts quoted at X% resolve YES X% of the time in every price range', worst < 3.5, `largest |z| ${worst.toFixed(2)}`);
}
{
  const random = P.makeRandom(12);
  let ok = true;
  for (let i = 0; i < 500; i++) {
    const rows = P.simulateMarket(random);
    ok = ok && rows.length === P.MINUTES - 1 && rows.every((r, m) =>
      r.bid_close >= 0 && r.ask_close <= 1 && r.ask_close >= r.bid_close && r.mins_left === P.MINUTES - 1 - m && r.y === rows[0].y &&
      (m === 0 || (r.pe - rows[m - 1].pe === 60 && near(r.ask_open, rows[m - 1].ask_close))));
  }
  check('candles have valid quotes, one outcome, and open at the previous close', ok);
}

// --- what each test says about it -----------------------------------------------------------------
{
  const run = P.runExperiment(30000, P.makeRandom(5));
  check('the average quote sits more than a point below the win rate', run.average.gap > 0.01, `gap ${(run.average.gap * 100).toFixed(2)} points`);
  check('and looks overwhelmingly significant', run.average.z > 8, `z ${run.average.z.toFixed(1)}`);
  check('the first quote matches the win rate', Math.abs(run.first.tstat) < 3, `t ${run.first.tstat.toFixed(2)}`);
  check('the next ask plus fee loses money', run.filled.mean < 0 && run.filled.meanCost > run.first.meanCost + 0.005,
    `${(run.filled.mean * 100).toFixed(2)} cents a contract`);
  check('both tests score the same markets', run.average.n === 30000 && run.first.n === 30000);
}
{
  const sim = P.repeatExperiment(2830, 60, P.makeRandom(3));
  check('at the study\'s sample size the average-quote test nearly always claims an edge', sim.averageClaimsEdge > 0.8, `${(sim.averageClaimsEdge * 100).toFixed(0)}%`);
  check('and the tradable tests almost never do', sim.firstClaimsEdge < 0.15 && sim.filledClaimsEdge < 0.05,
    `${(sim.firstClaimsEdge * 100).toFixed(0)}% and ${(sim.filledClaimsEdge * 100).toFixed(0)}%`);
  check('the real z-score is within the range fair markets produce',
    Math.min(...sim.runs.map((r) => r.average.z)) < P.REAL.z && Math.max(...sim.runs.map((r) => r.average.z)) > P.REAL.z);
}

// --- repeatable, and faithful to the published reports --------------------------------------------
{
  const a = P.runExperiment(500, P.makeRandom(9));
  const b = P.runExperiment(500, P.makeRandom(9));
  const c = P.runExperiment(500, P.makeRandom(10));
  check('the same seed gives the same result, another seed does not',
    a.average.meanMid === b.average.meanMid && a.simulated === b.simulated && a.average.meanMid !== c.average.meanMid);
}
{
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'reports', f), 'utf8');
  const cells = (text, start) => text.split('\n').find((l) => l.startsWith(start)).split('|').map((s) => s.replace(/[*,%$+]/g, '').trim());
  const clustered = cells(read('calibration-addendum-clustered-2026-08-28.md'), '| KXBTC15M | 2,830');
  const filled = cells(read('dip-backtest-2026-08-28.md'), '| KXBTC15M — filled');
  const mid = cells(read('dip-backtest-2026-08-28.md'), '| KXBTC15M — frictionless');
  const R = P.REAL;
  check('the "real" column matches the published reports',
    R.markets === Number(clustered[2]) && R.averageQuote === Number(clustered[3]) && R.won === Number(clustered[4]) && R.z === Number(clustered[5]) &&
    R.costAtFill === Number(filled[3]) && R.firstQuote === Number(mid[3]) && near(R.won * 100, Number(mid[4]), 1e-9));
}

// --- command line -----------------------------------------------------------------------------------
{
  const script = path.join(__dirname, '..', 'src', 'research', 'phantom-edge.js');
  const text = execFileSync(process.execPath, [script, '300', '5', '2'], { encoding: 'utf8' });
  check('it prints a table with no missing values', /Resolved YES/.test(text) && /average quote/.test(text) && !/NaN|undefined|null/.test(text));
  let status = 0;
  try {
    execFileSync(process.execPath, [script, 'lots'], { stdio: 'pipe' });
  } catch (err) {
    status = err.status;
  }
  check('bad arguments stop with a usage message', status === 1);
}

finish();
