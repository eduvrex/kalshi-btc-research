'use strict';

// Runs every test/*.test.js in its own process (so each file can set its own
// environment) and fails if any of them fails. Needs no database or network.
// Run: npm test   (or: node test/run.js [name-filter])

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const filter = process.argv[2] || '';
const files = fs
  .readdirSync(__dirname)
  .filter((f) => f.endsWith('.test.js') && f.includes(filter))
  .sort();

let pass = 0;
let fail = 0;
const failedFiles = [];
for (const f of files) {
  console.log(`\n=== ${f}`);
  const res = spawnSync(process.execPath, [path.join(__dirname, f)], { encoding: 'utf8' });
  process.stdout.write(res.stdout || '');
  process.stderr.write(res.stderr || '');
  for (const line of (res.stdout || '').split('\n')) {
    if (line.startsWith('PASS:')) pass += 1;
    else if (line.startsWith('FAIL:')) fail += 1;
  }
  if (res.status !== 0) failedFiles.push(f);
}

console.log(`\n${files.length} test files, ${pass} checks passed, ${fail} failed.`);
if (failedFiles.length) {
  console.log(`FAILED files: ${failedFiles.join(', ')}`);
  process.exit(1);
}
