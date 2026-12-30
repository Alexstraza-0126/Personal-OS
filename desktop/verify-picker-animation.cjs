const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { startPickerAnimation } = load(path.resolve(__dirname, '../modules/personal-tools/picker-animation.ts'));
test('a new list cannot receive queued ticks from the previous draw', () => {
  const callbacks = new Map();
  const clock = {
    setInterval(fn, delay) { assert.equal(delay, 90); callbacks.set(fn, fn); return fn; },
    clearInterval(fn) { callbacks.delete(fn); },
  };
  let result = '';
  const stop = startPickerAnimation(clock, () => { result = '甲'; }, assert.fail);
  const tick = [...callbacks.keys()][0];
  tick();
  assert.equal(result, '甲');
  stop();
  result = '';
  tick();
  assert.equal(result, '');
  let finished = 0;
  startPickerAnimation(clock, () => { result = '乙'; }, () => finished++);
  for (let n = 0; n < 10; n++) for (const callback of callbacks.keys()) callback();
  assert.equal(result, '乙');
  assert.equal(finished, 1);
  assert.equal(callbacks.size, 0);
});
