const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { isCurrentLog } = load(path.resolve(__dirname, '../modules/fitness/log-revision.ts'));
test('the same plan, text and generation are all necessary to apply a preview', () => {
  const draft = { id: 'a', rawLog: '卧推 60kg 3×8' };
  const revision = { id: draft.id, text: draft.rawLog, token: 1 };
  assert.ok(isCurrentLog(revision, draft, 1));
  assert.ok(!isCurrentLog(revision, { ...draft, rawLog: '卧推 50kg 2×6' }, 1));
  assert.ok(!isCurrentLog(revision, { ...draft, id: 'b' }, 1));
  assert.ok(!isCurrentLog(revision, draft, 2));
  assert.ok(!isCurrentLog(revision, null, 1));
});
