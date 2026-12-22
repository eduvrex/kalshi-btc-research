'use strict';

// Graceful shutdown on SIGINT/SIGTERM and last-resort handling of unhandled
// rejections / uncaught exceptions. Uses a fake process (an EventEmitter) and a
// recorded exit(), so nothing is actually signalled or terminated.

const { EventEmitter } = require('events');
const { check, finish } = require('./helpers');
const { installShutdown, nonOverlapping } = require('../src/lib/lifecycle');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function harness(onShutdown, opts = {}) {
  const proc = new EventEmitter();
  const exits = [];
  const logs = [];
  const logger = { info: (...a) => logs.push(['info', a.join(' ')]), warn: (...a) => logs.push(['warn', a.join(' ')]), error: (...a) => logs.push(['error', a.join(' ')]) };
  const handle = installShutdown({ name: 'test-proc', onShutdown, proc, exit: (c) => exits.push(c), logger, ...opts });
  return { proc, exits, logs, handle };
}

(async () => {
  {
    const calls = [];
    const h = harness(async (reason) => { calls.push(reason); await sleep(5); });
    h.proc.emit('SIGTERM');
    check('SIGTERM runs the shutdown hook with the reason', calls.join() === 'SIGTERM');
    check('the process does not exit until the hook has finished', h.exits.length === 0);
    await sleep(30);
    check('after the hook finishes the process exits 0', h.exits.join() === '0');
    check('shutdown is announced in the log', h.logs.some(([lvl, m]) => lvl === 'warn' && m.includes('test-proc') && m.includes('SIGTERM')));
  }
  {
    const calls = [];
    const h = harness(async (reason) => { calls.push(reason); });
    h.proc.emit('SIGINT');
    await sleep(10);
    check('SIGINT is handled the same way (PM2 stops with SIGINT)', calls.join() === 'SIGINT' && h.exits.join() === '0');
  }
  {
    let calls = 0;
    const h = harness(async () => { calls += 1; await sleep(50); });
    h.proc.emit('SIGTERM');
    h.proc.emit('SIGTERM');
    check('a second signal forces an immediate exit with status 1 and does not rerun the hook', calls === 1 && h.exits.join() === '1');
    await sleep(80);
  }
  {
    const h = harness(async () => { throw new Error('flush exploded'); });
    h.proc.emit('SIGTERM');
    await sleep(10);
    check('a failing hook is logged and the process still exits', h.exits.join() === '0' && h.logs.some(([lvl, m]) => lvl === 'error' && m.includes('flush exploded')));
  }
  {
    const h = harness(() => new Promise(() => {}), { timeoutMs: 25 });
    h.proc.emit('SIGTERM');
    await sleep(60);
    check('a hung hook cannot block exit forever: exits when the timeout expires', h.exits.length === 1 && h.exits[0] !== undefined);
    check('the timeout is logged', h.logs.some(([lvl, m]) => lvl === 'error' && m.includes('timed out')));
  }
  {
    const calls = [];
    const h = harness(async (reason) => { calls.push(reason); });
    h.proc.emit('unhandledRejection', new Error('nobody caught me'));
    await sleep(10);
    check('an unhandled rejection is logged, flushed and exits non-zero (PM2 restarts it)',
      calls.join() === 'unhandledRejection' && h.exits.join() === '1' && h.logs.some(([lvl, m]) => lvl === 'error' && m.includes('nobody caught me')));
  }
  {
    const h = harness(async () => {});
    h.proc.emit('uncaughtException', new Error('bad day'));
    await sleep(10);
    check('an uncaught exception is logged and exits non-zero', h.exits.join() === '1' && h.logs.some(([, m]) => m.includes('bad day')));
  }
  {
    const h = harness(async () => {});
    h.proc.emit('unhandledRejection', 'a plain string reason');
    await sleep(10);
    check('non-Error rejection reasons are handled', h.exits.join() === '1' && h.logs.some(([, m]) => m.includes('a plain string reason')));
  }
  {
    const h = harness(async () => {});
    check('stop() is available for programmatic shutdown', typeof h.handle.stop === 'function');
    await h.handle.stop('manual', 0);
    check('programmatic stop runs the same path', h.exits.join() === '0');
  }
  // --- nonOverlapping ---------------------------------------------------------------------
  {
    let started = 0;
    let finished = 0;
    const logs = [];
    const job = nonOverlapping('job', async () => { started += 1; await sleep(30); finished += 1; }, { error: (m) => logs.push(m) });
    job(); job(); job();
    check('overlapping triggers are skipped while a run is in flight', started === 1);
    await sleep(50);
    check('the run completes once', finished === 1 && job.running() === false);
    job();
    await sleep(50);
    check('the next trigger after completion runs again', started === 2 && finished === 2);
  }
  {
    const logs = [];
    const job = nonOverlapping('tick', async () => { throw new Error('db went away'); }, { error: (m) => logs.push(m) });
    await job();
    check('a rejection is logged, not left unhandled', logs.length === 1 && logs[0].includes('tick') && logs[0].includes('db went away'));
    let ran = 0;
    const job2 = nonOverlapping('tick2', () => { ran += 1; throw new Error('sync throw'); }, { error: () => {} });
    await job2(); await job2();
    check('a synchronous throw is also contained and the job stays usable', ran === 2);
  }
  {
    // a hung run must not be restarted on top of itself: the guard stays closed until it settles
    let n = 0;
    let release;
    const job = nonOverlapping('hang', () => { n += 1; return new Promise((r) => { release = r; }); }, { error: () => {} });
    job(); job(); job();
    check('a hung run blocks further runs (they are not stacked)', n === 1);
    release();
    await sleep(5);
    job();
    check('once it settles the job can run again', n === 2);
    release();
  }
  finish();
})();
