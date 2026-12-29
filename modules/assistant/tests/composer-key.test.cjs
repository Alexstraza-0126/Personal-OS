const { test } = require('node:test');
const assert = require('node:assert/strict');
const { handleComposerKey } = require('../composer-key.ts');

void test('composition, shift and held enter cannot submit a draft twice', () => {
  let sent = 0, prevented = 0;
  const press = (nativeEvent, rest = {}) => handleComposerKey({
    key: 'Enter', nativeEvent, preventDefault: () => prevented++, ...rest,
  }, () => sent++);
  press({ isComposing: true, keyCode: 229 });
  press({ isComposing: true });
  press({ keyCode: 229 });
  press({}, { shiftKey: true });
  press({}, { key: 'Tab' });
  assert.equal(prevented, 0);
  assert.equal(sent, 0);
  press({ isComposing: false, keyCode: 13 });
  press({}, { repeat: true });
  assert.equal(sent, 1);
  assert.equal(prevented, 2);
});
