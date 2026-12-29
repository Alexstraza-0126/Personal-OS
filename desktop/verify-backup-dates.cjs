const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const main = fs.readFileSync(require.resolve('./main.cjs'), 'utf8');
const page = fs.readFileSync(require.resolve('../app/page.tsx'), 'utf8');
const { shanghaiClock } = require('../shared/time/clock.ts');
const labels = [
  ...main.matchAll(/`persona-(?:日程|数据库)-\$\{[^}]+\}\.(?:json|sqlite)`/g),
  ...page.matchAll(/`persona-(?:日程|导入前备份)-\$\{[^}]+\}\.json`/g),
];
assert.equal(labels.length, 4);
for (const time of ['00:30', '07:59', '08:00', '23:59']) {
  const now = new Date('2027-01-01T' + time + ':00+08:00');
  const scope = { Date: class extends Date {
    constructor(...args) { super(...(args.length ? args : [now.getTime()])); }
  }, shanghaiClock: () => shanghaiClock(now) };
  vm.runInNewContext(main.match(/function shanghaiDisplayTime[^]+?\n}/)[0], scope);
  for (const [label] of labels) assert.match(vm.runInNewContext(label, scope), /2027-01-01\./);
  assert.equal(vm.runInNewContext(main.match(/const stamp = (shanghaiDisplayTime[^;]+)/)[1], scope),
    '2027-01-01-' + time.replace(':', '-') + '-00');
}
assert.match(page, /exportedAt: new Date\(\).toISOString\(\)/);
