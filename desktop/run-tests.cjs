const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// verify-ai-mock is an interactive fixture server, not a terminating test.
const tests = fs.readdirSync(__dirname).filter((name) => /^verify-.*\.cjs$/.test(name) && name !== 'verify-ai-mock.cjs').sort();
for (const name of tests) {
  process.stdout.write(`${name}\n`);
  const result = spawnSync(process.execPath, [path.join(__dirname, name)], { stdio: 'inherit', timeout: 30000, windowsHide: true });
  if (result.error || result.status !== 0) {
    console.error(result.error?.message || `${name} failed`);
    process.exit(1);
  }
}
console.log(`PASS: ${tests.length} verification scripts`);
