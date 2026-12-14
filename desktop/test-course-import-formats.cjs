const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { createHash } = require('node:crypto');
const { createFixtures } = require('./course-import-fixtures.cjs');
const { parseWeekList } = require('./course-import/domain.mjs');
const output = path.resolve(__dirname, '../work/course-import');
const runtime = path.resolve(__dirname, '../desktop-dist/course-import');
function parse(filename, headers = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(runtime, 'parser-worker.cjs'), { workerData: { path: filename, options: { runtime, headers } } });
    const timer = setTimeout(() => { void worker.terminate(); reject(new Error('Parser timed out')); }, 180000);
    worker.on('error', reject);
    worker.on('message', message => {
      if (message.result || message.error) { clearTimeout(timer); void worker.terminate(); if (message.error) reject(new Error(message.error)); else resolve(message.result); }
    });
  });
}
(async () => {
  const fixtures = createFixtures(path.join(output, 'fixtures')), results = [];
  for (const [format, expected] of [['xlsx', 3], ['xls', 3], ['csv', 2], ['gb', 1], ['pdf', 2], ['png', 2], ['jpg', 2], ['jpeg', 2], ['scan', 2], ['chinesePng', 1]]) {
    const hash = () => createHash('sha256').update(fs.readFileSync(fixtures[format])).digest('hex');
    const originalHash = hash(), start = Date.now(), result = await parse(fixtures[format]);
    fs.writeFileSync(path.join(output, `parsed-${format}.json`), JSON.stringify(result, null, 2));
    assert.equal(result.rows.length, expected, `${format}: actual candidates ${JSON.stringify(result.rows)}`);
    assert.equal(hash(), originalHash, 'original file must not change');
    assert.ok(result.rows.every(row => row.source.contentHash === originalHash && row.source.recordKey));
    for (const row of result.rows) { assert.ok(row.name); assert.ok(row.day); assert.ok(row.startPeriod); assert.ok(row.endPeriod); assert.ok(parseWeekList(row.weeksText).length); }
    if (['xlsx', 'xls'].includes(format)) { assert.equal(result.pages.length, 2); assert.equal(result.rows[2].endPeriod, 6); assert.equal(result.rows[2].name, 'Merged Lab'); }
    if (format === 'pdf') assert.equal(result.pages.length, 2);
    if (['png', 'jpg', 'jpeg', 'scan', 'chinesePng'].includes(format)) assert.ok(result.pages.every(page => page.ocr));
    if (format === 'chinesePng') assert.equal(result.rows[0].name, '合成数学');
    results.push({ format, candidates: result.rows.length, pages: result.pages.length, milliseconds: Date.now() - start });
    console.log(`PASS real parser ${format}: ${result.rows.length} candidates`);
  }
  const custom = await parse(fixtures.custom, { name: 'Title', teacher: 'Professor', periods: 'Session', location: 'Building', weeksText: 'TeachingWeeks' });
  assert.equal(custom.rows.length, 1); assert.equal(custom.rows[0].endPeriod, 4);
  fs.writeFileSync(path.join(output, 'format-results.json'), JSON.stringify({ passed: true, offlineOcr: true, results, customMapping: true }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
