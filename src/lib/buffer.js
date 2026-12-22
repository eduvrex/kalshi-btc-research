'use strict';

// In-memory row buffers for the collectors (pure helpers).

// Most rows a buffer may hold while the database is unreachable. Past this the
// OLDEST rows are dropped so a long outage cannot exhaust memory.
const MAX_BUFFERED_ROWS = 200000;

// Puts rows that failed to insert back at the FRONT of the buffer (they are
// older than anything buffered since), keeping order, and trims the oldest rows
// beyond `cap`. Returns how many rows were dropped.
function requeue(buf, rows, cap = MAX_BUFFERED_ROWS) {
  if (rows.length === 0) return 0;
  const merged = rows.concat(buf.splice(0));
  const dropped = Math.max(0, merged.length - cap);
  const kept = dropped ? merged.slice(dropped) : merged;
  // push in slices: spreading hundreds of thousands of rows overflows the call stack
  for (let i = 0; i < kept.length; i += 10000) buf.push(...kept.slice(i, i + 10000));
  return dropped;
}

module.exports = { MAX_BUFFERED_ROWS, requeue };
