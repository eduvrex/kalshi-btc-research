'use strict';

// Graceful shutdown for the long-running processes (collectors, monitor, paper
// engine, board). On SIGINT/SIGTERM (what PM2 sends) it runs `onShutdown`
// (stop timers, flush buffers, close sockets and the pool), then exits 0. An
// unhandled rejection or uncaught exception is logged, gets the same flush, and
// exits 1 so the supervisor restarts the process instead of leaving it in an
// unknown state. A hook that hangs cannot block exit past `timeoutMs`; a second
// signal exits immediately.

const log = require('./log');

function installShutdown({
  name,
  onShutdown,
  timeoutMs = 5000,
  proc = process,
  exit = (code) => process.exit(code),
  logger = log
}) {
  let stopping = null;

  function stop(reason, code) {
    if (stopping) {
      if (reason === 'SIGINT' || reason === 'SIGTERM') {
        logger.warn(`${name}: second ${reason} while shutting down, exiting now`);
        exit(1);
      }
      return stopping;
    }
    logger.warn(`${name}: ${reason}, shutting down`);
    const timer = setTimeout(() => {
      logger.error(`${name}: shutdown timed out after ${timeoutMs}ms, exiting`);
      exit(code || 1);
    }, timeoutMs);
    if (timer.unref) timer.unref();
    stopping = (async () => {
      try {
        await onShutdown(reason); // starts synchronously: flushing begins at once
      } catch (err) {
        logger.error(`${name}: error during shutdown: ${err && err.message}`);
      }
      clearTimeout(timer);
      exit(code);
    })();
    return stopping;
  }

  const describe = (err) => (err && err.stack) || String(err);
  proc.on('SIGINT', () => stop('SIGINT', 0));
  proc.on('SIGTERM', () => stop('SIGTERM', 0));
  proc.on('unhandledRejection', (err) => {
    logger.error(`${name}: unhandled rejection: ${describe(err)}`);
    stop('unhandledRejection', 1);
  });
  proc.on('uncaughtException', (err) => {
    logger.error(`${name}: uncaught exception: ${describe(err)}`);
    stop('uncaughtException', 1);
  });
  return { stop };
}

// Wraps an async job so a run is skipped while the previous one is still in
// flight (a slow query must not stack up overlapping runs that double-count or
// double-enter), and so a rejection is logged instead of becoming an unhandled
// rejection. Returns a plain function suitable for setInterval; it exposes
// `.running()` for shutdown code.
function nonOverlapping(name, fn, logger = log) {
  let running = false;
  let inFlight = null;
  const run = () => {
    if (running) return inFlight;
    running = true;
    inFlight = (async () => {
      try {
        await fn(); // starts synchronously
      } catch (err) {
        logger.error(`${name} error: ${err && err.message}`);
      } finally {
        running = false;
      }
    })();
    return inFlight;
  };
  run.running = () => running;
  return run;
}

module.exports = { installShutdown, nonOverlapping };
