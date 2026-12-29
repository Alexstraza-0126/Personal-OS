const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { reviewCompatibility } = require('../tooling/module-dev/check-dependencies.cjs');
const { checkWindowsWorkflow, checkIsolation, recordStages } = require('../tooling/module-dev/windows-verification.cjs');

test('C0 permits retiring entries, blocks new importers and same-size substitutions', () => {
  const inventory = require('../tooling/module-dev/c0-compatibility.json');
  const approved = Object.values(inventory).flat().map(edge => [edge, 'documented']);
  assert.deepEqual(reviewCompatibility().errors, []);
  assert.equal(approved.length, 33);
  const extra = ['modules/assistant/other.ts → lib/ai-schedule.ts', 'new'];
  assert.deepEqual(reviewCompatibility(approved.slice(1)).errors, []);
  assert.match(reviewCompatibility([...approved, extra]).errors.join(), /Unapproved/);
  assert.match(reviewCompatibility([...approved.slice(1), extra]).errors.join(), /Unapproved/);
});

test('ordinary PR verification excludes signing, publishing and persisted credentials', () => {
  const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/ci.yml'), 'utf8');
  checkWindowsWorkflow(workflow);
  for (const change of [
    workflow.replace('contents: read', 'contents: write'), workflow.replace('credentials: false', 'credentials: true'),
    workflow.replace('--frozen-lockfile', '--no-frozen-lockfile'), workflow.replace('pnpm test', 'pnpm desktop:build'),
    ...['fetch-depth: 0', 'Review policy and module-only regressions', 'run: node --test tooling/review/',
      'C2_BASE_SHA:', 'C2_HEAD_SHA:'].map(marker => workflow.split('\n').filter(line => !line.includes(marker)).join('\n')),
    workflow + '\n      - run: echo ${{ secrets.SYNTHETIC }}',
  ]) assert.throws(() => checkWindowsWorkflow(change), /credential isolation/);
  checkIsolation(['PATH', 'TMP']);
  for (const name of ['WIN_CSC_LINK', 'csc_key_password', 'GH_TOKEN', 'AZURE_CLIENT_SECRET']) {
    assert.throws(() => checkIsolation([name]), /clean verification host/);
  }
});

test('Windows verification preserves failed steps and never marks a skipped build successful', () => {
  const reports = [];
  const record = rows => reports.push(structuredClone(rows));
  assert.throws(() => recordStages(command => command === 'pnpm test' ? 1 : 0, record), /pnpm test/);
  assert.deepEqual(reports.at(-1).map(step => step.status), ['passed','passed','passed','passed','passed','failed','pending']);
  assert.match(reports.at(-1)[4].command, /tooling\/review/);
  recordStages(() => 0, record);
  assert.ok(reports.at(-1).every(step => step.status === 'passed'));
});
