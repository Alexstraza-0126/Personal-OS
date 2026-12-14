// Run after the isolated --dir desktop package build. Electron's asar loader is
// required: plain Node cannot exercise native modules and Workers inside asar.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { Worker } = require('node:worker_threads');
const root = path.resolve(__dirname, '..'), output = path.join(root, 'work/course-import');
if (!process.versions.electron) {
  const { createFixtures } = require('./course-import-fixtures.cjs');
  createFixtures(path.join(output, 'fixtures'));
  const { spawn } = require('node:child_process');
  const child = spawn(require('electron'), [__filename], { cwd: root, windowsHide: true, stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  child.on('error', error => { console.error(error); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
} else {
  (async () => {
    const runtime = path.join(output, 'package/win-unpacked/resources/app.asar/desktop-dist/course-import');
    const results = [];
    for (const [file, expected] of [['synthetic.xlsx', 3], ['text.pdf', 2], ['image.png', 2], ['scanned.pdf', 2]]) {
      const result = await new Promise((resolve, reject) => {
        const worker = new Worker(path.join(runtime, 'parser-worker.cjs'), { workerData: { path: path.join(output, 'fixtures', file), options: { runtime } } });
        let settled = false;
        const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); void worker.terminate(); if (error) reject(error); else resolve(value); };
        const timer = setTimeout(() => finish(new Error(`Packaged parser timeout: ${file}`)), 30000);
        worker.on('error', error => finish(error));
        worker.on('exit', code => { if (!settled) finish(new Error(`Packaged parser exited ${code}: ${file}`)); });
        worker.on('message', message => { if (message.error) finish(new Error(message.error)); if (message.result) finish(null, message.result); });
      });
      assert.equal(result.rows.length, expected);
      console.log(`PASS packaged Electron parser: ${file} (${expected})`);
      results.push({ file, rows: result.rows.length });
    }
    fs.writeFileSync(path.join(output, 'packaged-parser-results.json'), JSON.stringify({ passed: true, electron: process.versions.electron, results }, null, 2));
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
