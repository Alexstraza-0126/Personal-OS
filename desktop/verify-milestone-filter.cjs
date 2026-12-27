const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { filterMilestones } = load(path.resolve(__dirname, '../modules/personal-tools/milestone-filter.ts'));
test('combine keyword and occurrence date, keeping the original milestone identities', () => {
  const items = Array.from({ length: 80 }, (_, n) => ({
    id: String(n), date: '2024-02-29', title: '条目' + n, note: n < 2 ? 'Exam' : '', annual: n % 2 === 0,
  }));
  const filter = (text, status) => filterMilestones(items, '2026-02-28', text, status);
  assert.equal(filter(' exam ', 'upcoming')[0], items[0]);
  assert.equal(filter('exam', 'past')[0], items[1]);
  assert.equal(filter('条目77', 'past')[0], items[77]);
  assert.equal(filter('未知', 'all').length, 0);
  assert.equal(filter('', 'all').length, 80);
});
