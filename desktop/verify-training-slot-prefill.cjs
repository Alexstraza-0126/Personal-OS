const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { slotPrefill } = load(path.resolve(__dirname, '../modules/fitness/slot-prefill.ts'));
const { validateWorkoutPlacement } = load(path.resolve(__dirname, '../modules/fitness/training-coach.ts'));
test('the prefill fits the slot and a later scheduling conflict still blocks placement', () => {
  const slot = { date: '2026-12-21', startTime: '16:00', endTime: '17:00', minutes: 60 };
  const plan = slotPrefill(slot, 90);
  assert.equal(plan.date, slot.date);
  assert.equal(plan.startTime, slot.startTime);
  assert.equal(plan.duration, 60);
  assert.equal(slotPrefill(slot, 30).duration, 30);
  const now = new Date('2026-12-20T09:00:00+08:00');
  assert.equal(validateWorkoutPlacement(plan, [], now), '');
  assert.ok(validateWorkoutPlacement(plan, [{ ...slot, id: 'new', title: '合成占用' }], now));
});

test('a 45-minute linked session can be extended in place without opening the slot to new plans', () => {
  const { trainingWindows } = load(path.resolve(__dirname, '../modules/fitness/slot-prefill.ts'));
  const now = new Date('2026-12-20T08:00:00+08:00');
  const date = '2026-12-20';
  const blocks = [
    { date, id: 'own', startTime: '08:05', endTime: '08:50' },
    ...Array.from({ length: 7 }, (_, i) => ({
      date: '2026-12-' + (20 + i), id: 'busy-' + i, startTime: i ? '00:00' : '10:00', endTime: '23:59',
    })),
  ];
  const plan = { date, startTime: '08:05', duration: 90, scheduleEventId: 'own' };
  assert.equal(trainingWindows(date, blocks, now).some(slot => slot.minutes >= 90), false);
  assert.equal(trainingWindows(date, blocks, now, plan.scheduleEventId).find(slot => slot.minutes >= 90)?.startTime, '08:05');
  assert.equal(validateWorkoutPlacement(plan, blocks, now), '');
  blocks.push({ date, id: 'other', startTime: '09:00', endTime: '09:30' });
  assert.equal(trainingWindows(date, blocks, now, 'own').some(slot => slot.minutes >= 90), false);
  assert.ok(validateWorkoutPlacement(plan, blocks, now));
});
