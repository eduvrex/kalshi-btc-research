'use strict';

// Exponential backoff delay in ms for the Nth retry (attempt >= 1): base * 2^attempt,
// capped. Pure, so the schedule can be tested.
function backoffMs(attempt, baseMs, capMs) {
  return Math.min(capMs, baseMs * 2 ** attempt);
}

module.exports = { backoffMs };
