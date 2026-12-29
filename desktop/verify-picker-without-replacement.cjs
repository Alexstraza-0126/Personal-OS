const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { remainingChoices, finishChoice, reconcileRounds } = load(path.resolve(__dirname, '../modules/personal-tools/picker-round.ts'));
test('draws are unique within a list, animation previews do not consume choices', () => {
  const list = { id: 'one', options: ['甲','乙','丙'] };
  const other = { ...list, id: 'two' };
  let rounds = {};
  const final = [];
  for (let i = 0; i < 3; i++) {
    for (let tick = 0; tick < 8; tick++) assert.equal(remainingChoices(list, rounds).length, 3 - i);
    const result = remainingChoices(list, rounds)[0];
    final.push(result);
    rounds = finishChoice(list, rounds, result);
  }
  assert.deepEqual(final, list.options);
  assert.equal(remainingChoices(list, rounds).length, 0);
  assert.equal(remainingChoices(other, rounds).length, 3);
  assert.equal(remainingChoices(list, {}).length, 3);
  assert.equal(remainingChoices({ ...list, options: ['甲','乙'] }, rounds).length, 2);
});

test('only a changed or removed list loses its round, including inactive lists', () => {
  const first = { id: 'a', options: ['甲', '乙'] };
  const second = { id: 'b', options: ['丙', '丁'] };
  let rounds = finishChoice(second, finishChoice(first, {}, '甲'), '丙');
  rounds = finishChoice(first, rounds, '乙');
  assert.equal(reconcileRounds([{ ...first, title: '重命名' }, second], rounds), rounds);
  const added = reconcileRounds([{ ...first, options: [...first.options, '临时'] }, second], rounds);
  assert.equal(remainingChoices(first, rounds).length, 0);
  const restored = reconcileRounds([first, second], added);
  assert.deepEqual(Array.from(remainingChoices(first, restored)), first.options);
  assert.deepEqual(Array.from(remainingChoices(second, restored)), ['丁']);
  assert.deepEqual(Array.from(remainingChoices(second, reconcileRounds([first], restored))), second.options);
});
