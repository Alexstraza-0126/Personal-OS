const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// verify-ai-mock is an interactive fixture server, not a terminating test.
const tests = fs.readdirSync(__dirname).filter((name) => /^verify-.*\.cjs$/.test(name) && name !== 'verify-ai-mock.cjs').sort();
// The workflow still runs every verification script once, including shared checks.
const { C2_BASE_SHA: base, C2_HEAD_SHA: head } = process.env;
const ordered = base && head ? require('../tooling/review/review.cjs').plan(tests, base, head) : tests;
for (const name of ordered) {
  process.stdout.write(`${name}\n`);
  const result = spawnSync(process.execPath, [path.join(__dirname, name)], { stdio: 'inherit', timeout: 30000, windowsHide: true });
  if (result.error || result.status !== 0) {
    console.error(result.error?.message || `${name} failed`);
    process.exit(1);
  }
}
console.log(`PASS: ${tests.length} verification scripts`);
