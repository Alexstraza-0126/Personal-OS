import assert from 'node:assert/strict';
import test from 'node:test';
import { checkedPreset, decodeBackup, decodePresets } from '../import/period-presets.ts';

test('templates retain only approved fields and round-trip through a versioned backup', () => {
  const fields = { name: '校区', periodMap: '1-2 08:00-09:35' };
  const template = checkedPreset({ ...fields, raw: '课表原文', semesterStart: '2030-01-01' });
  assert.deepEqual(template, fields);
  assert.deepEqual(decodePresets(null), []);
  assert.deepEqual(decodePresets(JSON.stringify([fields])), [fields]);
  assert.deepEqual(decodeBackup(JSON.stringify({ version: 1, template })), fields);
  assert.throws(() => decodeBackup(JSON.stringify({ version: 2, template })));
  assert.throws(() => decodePresets(JSON.stringify([fields, fields])));
  assert.throws(() => checkedPreset({ name: '错误', periodMap: '1 10:00-09:00' }));
});
