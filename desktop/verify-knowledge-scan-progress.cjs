const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { load } = require('../tooling/module-dev/load-test-module.cjs');

void test('slow progress responses remain visible without overlapping or outliving the scan', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { watchScanProgress } = load(path.resolve(__dirname, '../modules/knowledge/components/scan-progress.ts'));
  const labels = [];
  let reads = 0;
  const stop = watchScanProgress(async () => {
    reads++;
    await new Promise(resolve => setTimeout(resolve, 600));
    if (reads === 2) throw new Error('offline');
    return { phase: '扫描文件', checked: reads * 17 };
  }, label => labels.push(label));
  const tick = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  await tick(400);
  await tick(400);
  assert.equal(reads, 1);
  await tick(200);
  assert.match(labels[0], /17 个文件/);
  await tick(400);
  await tick(600);
  assert.match(labels[1], /暂时/);
  await tick(400);
  await tick(600);
  assert.match(labels[2], /51 个文件/);
  await tick(400);
  stop();
  await tick(600);
  await tick(400);
  assert.equal(reads, 4);
  assert.equal(labels.length, 3);
});
