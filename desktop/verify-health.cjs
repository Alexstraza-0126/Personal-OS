const assert = require('node:assert/strict');
const path = require('node:path');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const h = load(path.resolve(__dirname,'../modules/fitness/health.ts')), coach = load(path.resolve(__dirname,'../modules/fitness/training-coach.ts'));
const date = '2026-09-09', now = new Date(`${date}T08:00:00+08:00`);
const entry = { ...h.exercise('卧推'), targetSets: 3, targetWeight: 60, sets: [10, 10, 10].map((reps) => ({ reps, weight: 60, rpe: 8 })) };
const workout = { id: 'w1', date: '2026-09-08', title: '上肢', workoutType: '上肢', startTime: '18:00', duration: 45, completed: true, status: 'completed', exercises: '旧描述保留', exerciseEntries: [entry] };
assert(h.progression(entry, [workout]).weight > 60);
const miss = { ...entry, sets: [8, 8, 7].map((reps) => ({ reps, weight: 60, rpe: 9 })) };
assert.equal(h.progression(entry, [{ ...workout, exerciseEntries: [miss] }]).weight, 60);
assert.equal(h.progression(entry, [1, 2].map((n) => ({ ...workout, date: `2026-09-0${n}`, exerciseEntries: [miss] }))).weight, 54);
assert.equal(h.progression(entry, []).action, 'maintain');
const maxIncrease = h.HEALTH_RULES.progression.maxIncrease;
const maxIncrement = h.HEALTH_RULES.progression.increment;
const makeEasy = (name, weight) => ({ ...h.exercise(name), targetSets: 3, targetWeight: weight, sets: [10, 10, 10].map((reps) => ({ reps, weight, rpe: 8 })) });
for (const weight of [0.25, 0.47, 0.5, 1, 1.2, 2, 3, 4, 4.5, 5, 5.1, 6, 9, 9.5, 9.52]) {
  const light = makeEasy('哑铃侧平举', weight);
  const next = h.progression(light, [{ ...workout, exerciseEntries: [light] }]);
  assert.equal(next.action, 'maintain', `expected maintain when 0.5kg step exceeds +5% cap for ${weight}kg`);
  assert.equal(next.weight, weight, `expected unchanged weight ${weight}kg on maintain, got ${next.weight}kg`);
  assert(next.weight <= weight * (1 + maxIncrease), `weight ${next.weight}kg exceeded maxIncrease for ${weight}kg`);
  assert(next.reason.includes('维持') && next.reason.includes('手动确认'), `expected maintain and manual confirmation hint for ${weight}kg, got: ${next.reason}`);
}
for (const [weight, expected] of [
  [0.48, 0.5], [9.6, 10], [10.2, 10.5], [10.3, 10.5], [19.6, 20.5], [50.3, 52.5], [60.2, 62.5],
  [10, 10.5], [15, 15.5], [20, 21], [25, 26], [30, 31.5], [50, 52.5], [60, 62.5], [100, 102.5],
]) {
  const ready = makeEasy('哑铃侧平举', weight);
  const next = h.progression(ready, [{ ...workout, exerciseEntries: [ready] }]);
  assert.equal(next.action, 'increase', `expected increase for ${weight}kg`);
  assert(next.weight > weight, `expected next weight > ${weight}kg on increase, got ${next.weight}kg`);
  assert(Number.isInteger(next.weight * 2), `expected 0.5kg step alignment for ${weight}kg, got ${next.weight}kg`);
  assert(next.weight <= weight * (1 + maxIncrease), `next weight ${next.weight}kg exceeded maxIncrease (${maxIncrease * 100}%) for ${weight}kg`);
  assert(next.weight <= weight + maxIncrement, `next weight ${next.weight}kg exceeded increment (${maxIncrement}kg) for ${weight}kg`);
  assert.equal(next.weight, expected, `unexpected increase target for ${weight}kg`);
}
for (const [weight, expected] of [[1, 0.5], [1.2, 1], [1.5, 1], [2, 1.5], [2.5, 2], [3, 2.5], [4, 3.5], [5, 4.5], [10.2, 9], [20, 18], [60, 54]]) {
  const missed = { ...h.exercise('哑铃侧平举'), targetSets: 3, targetWeight: weight, sets: [8, 8, 7].map((reps) => ({ reps, weight, rpe: 9 })) };
  const next = h.progression(missed, [1, 2].map((n) => ({ ...workout, date: `2026-09-0${n}`, exerciseEntries: [missed] })));
  assert.equal(next.action, 'reduce', `expected reduce for ${weight}kg`);
  assert(next.weight < weight && next.weight >= 0.5, `expected 0.5 <= next weight < ${weight}kg on reduce, got ${next.weight}kg`);
  assert.equal(next.weight, expected, `unexpected reduce target for ${weight}kg`);
}
for (const weight of [0.5, 0.25]) {
  const missed = { ...h.exercise('手腕弯举'), targetSets: 3, targetWeight: weight, sets: [8, 8, 7].map((reps) => ({ reps, weight, rpe: 9 })) };
  const next = h.progression(missed, [1, 2].map((n) => ({ ...workout, date: `2026-09-0${n}`, exerciseEntries: [missed] })));
  assert.equal(next.action, 'reduce', `expected reduce for ${weight}kg`);
  assert.equal(next.weight, weight, `expected positive floor ${weight}kg without dropping to 0 or increasing`);
}
const bodyweightEasy = { ...h.exercise('徒手深蹲'), targetSets: 3, targetWeight: 0, sets: [10, 10, 10].map((reps) => ({ reps, weight: 0, rpe: 7 })) };
const bodyweightNext = h.progression(bodyweightEasy, [{ ...workout, exerciseEntries: [bodyweightEasy] }]);
assert.equal(bodyweightNext.action, 'maintain', 'bodyweight exercise should not suggest weighted increase');
assert.equal(bodyweightNext.weight, 0);
const bodyweightMiss = { ...bodyweightEasy, sets: [8, 8, 7].map((reps) => ({ reps, weight: 0, rpe: 9 })) };
const bodyweightReduced = h.progression(bodyweightMiss, [1, 2].map((n) => ({ ...workout, date: `2026-09-0${n}`, exerciseEntries: [bodyweightMiss] })));
assert.equal(bodyweightReduced.action, 'reduce');
assert.equal(bodyweightReduced.weight, 0, 'bodyweight deload should preserve 0kg');
assert.equal(h.recoveryState(date, [], []).status, 'normal');
assert.equal(h.recoveryState(date, [{ date, sleep: 8, fatigue: 1, soreness: 2 }], []).status, 'good');
assert.equal(h.recoveryState(date, [{ date, sleep: 5, fatigue: 4 }], []).status, 'poor');
assert.equal(h.recoveryState(date, [], [{ ...workout, fatigue: 4, soreness: 4 }]).status, 'poor', 'yesterday feedback informs today');
const base = { calories: 2000, protein: 100, carbs: 250, fat: 65 };
const profile = { age: '21', height: '170', weight: '65', sex: 'male', activity: '1.2', goal: 'maintain', eligible: true };
const health = structuredClone(h.defaultHealth);
const high = { ...workout, date, intensity: 'high', status: 'planned', completed: false };
assert.equal(h.adjustNutrition(base, [high], health.preferences, profile).targets.calories, 2100);
assert.equal(h.adjustNutrition(base, [high], health.preferences, profile).targets.carbs, 275);
assert.equal(h.adjustNutrition(base, [high, high], health.preferences, profile).targets.carbs, 275, 'daily adjustment is capped, not multiplied by workout count');
assert.equal(base.calories, 2000, 'base formula/targets not mutated');
assert.equal(h.adjustNutrition(base, [{ ...high, status: 'skipped' }], health.preferences, profile).targets.calories, 2000);
assert.equal(h.adjustNutrition(base, [high], health.preferences, { ...profile, activity: '1.55' }).adjusted, false);
assert.equal(h.adjustNutrition(base, [high], health.preferences, { ...profile, eligible: false }).adjusted, false);
const blocks = [{ id: 'c', title: 'PRIVATE COMPANY MEETING', date, startTime: '09:00', endTime: '11:00', fixed: true }];
const windows = h.availableWindows(date, blocks, now);
assert(windows.every((slot) => !(slot.startTime < '11:10' && slot.endTime > '08:50')));
assert.equal(h.availableWindows('2026-09-08', blocks, now).length, 0);
assert.equal(h.availableWindows(date, [{ ...blocks[0], startTime: '00:00', endTime: '23:59' }], now).length, 0);
const input = { now, blocks, workouts: [workout], meals: [], base, health, profile };
const context = JSON.stringify(coach.buildTrainingCoachContext(input));
assert(!context.includes('PRIVATE COMPANY') && !context.includes('height') && !context.includes('weight":"65'));
assert.equal(coach.fallbackTraining(input).startTime, '18:00');
assert.equal(coach.fallbackTraining(input).workoutType, '下肢');
assert.equal(coach.fallbackTraining({ ...input, workouts: [] }).shouldTrain, true);
assert.equal(h.modeExercises([entry, entry, entry], 'minimum').length, 1);
const result = h.finishWorkout(high, { percent: 75, actualDuration: 30, fatigue: 4, soreness: 3 });
assert.equal(result.status, 'partial');
assert.equal(result.actualDuration, 30);
assert.throws(() => h.finishWorkout(high, { percent: 100, actualDuration: -1 }));
const migrated = h.normalizeWorkout({ ...workout, status: undefined, exerciseEntries: undefined });
assert.equal(migrated.status, 'completed');
assert.equal(migrated.exercises, '旧描述保留');
const oldEvents = [{ id: 'legacy', completed: false }];
assert.equal(h.migrateLegacyWorkoutEvents(oldEvents, [{ ...workout, status: undefined, scheduleEventId: 'legacy' }])[0].completed, true);
assert.equal(oldEvents[0].completed, false, 'migration does not mutate the old snapshot');
assert.equal(h.migrateLegacyWorkoutEvents(oldEvents, [{ ...workout, scheduleEventId: 'legacy' }])[0].completed, false, 'explicit reopen survives reload');
const full = { ...high, mode: 'full', exerciseEntries: [entry, entry, entry].map((item) => ({ ...item, sets: [] })) };
const shortened = JSON.parse(JSON.stringify(h.switchWorkoutMode(full, 'minimum')));
const restored = h.switchWorkoutMode(shortened, 'full');
assert.equal(restored.duration, 45); assert.equal(restored.exerciseEntries.length, 3);
assert.equal(h.switchWorkoutMode(workout, 'minimum'), workout, 'actual sets are never removed by a mode switch');
assert.equal(h.validateWorkout(workout), '');
for (const field of ['minReps', 'maxReps', 'targetRPE', 'restSeconds']) assert(h.validateWorkout({ ...workout, exerciseEntries: [{ ...entry, [field]: NaN }] }));
const invalidRecovery = h.normalizeHealth({ recovery: [{ date, fatigue: 99, sleep: -1 }], preferences: { preferredTime: 'bad' } });
assert.equal(invalidRecovery.recovery[0].sleep, undefined);
assert.equal(invalidRecovery.preferences.preferredTime, '18:00');
const linked = h.reconcileWorkouts([{ ...high, scheduleEventId: 'e' }], [{ id: 'e', title: '健身 · 新训练', date, startTime: '19:00', endTime: '19:30', completed: true }])[0];
assert.equal(linked.duration, 30); assert.equal(linked.status, 'planned', 'calendar completion cannot create an actual workout');
assert.equal(h.reconcileWorkouts([linked], [])[0].scheduleEventId, undefined);
assert.equal(coach.localTrainingLog('卧推60公斤三组，8、8、7，最后一组RPE 9')[0].sets[2].rpe, 9);
assert.equal(coach.localTrainingLog('今天深蹲80kg 5×5，都完成了，大概RPE8')[0].sets.length, 5);
assert.throws(() => coach.localTrainingLog('深蹲80kg 99999999×5'));
assert.throws(() => coach.parseTrainingLog('{"exercise":"深蹲","sets":[{"weight":-1,"reps":8}]}'));
assert.throws(() => coach.parseTrainingLog('null'));
assert.throws(() => coach.parseRecommendation('{}', input));
assert(coach.validateWorkoutPlacement({ ...high, startTime: '09:30' }, blocks, now));
(async () => {
  const aiInput = { ...input, health: { ...health, preferences: { ...health.preferences, shareHealth: true } } };
  const fail = await coach.recommendTraining(aiInput, async () => '{broken');
  assert.equal(fail.source, '本地'); assert(fail.warning);
  for (const invalid of ['', 'null', '{}', '{"shouldTrain":true}']) {
    assert.equal((await coach.recommendTraining(aiInput, async () => invalid)).source, '本地');
  }
  const timeout = await coach.recommendTraining(aiInput, async () => { throw new Error('timeout'); });
  assert.equal(timeout.source, '本地'); assert(timeout.warning.includes('timeout'));
  const aiPlan = { shouldTrain: true, date, startTime: '18:00', duration: 45, title: '训练', workoutType: '下肢', intensity: 'moderate', reason: '有空闲窗口', exercises: [{ name: '深蹲', targetSets: 2, minReps: 8, maxReps: 10, targetRPE: 7, restSeconds: 90 }] };
  let capturedPrompt = '';
  const validAi = await coach.recommendTraining(aiInput, async (prompt) => { capturedPrompt = prompt; return JSON.stringify(aiPlan); });
  assert.equal(validAi.source, 'AI'); assert.equal(validAi.exercises[0].targetWeight, 0);
  assert(!capturedPrompt.includes('PRIVATE COMPANY MEETING'));
  assert.throws(() => coach.parseRecommendation(JSON.stringify({ ...aiPlan, startTime: '10:00' }), aiInput));
  const log = await coach.interpretTrainingLog('卧推60kg 3×8', async () => 'null');
  assert.equal(log.entries[0].sets.length, 3);
  const summary = h.dailyHealth(date, base, [{ ...base, date }], [high], health, profile, now);
  assert.equal(summary.consumed.calories, 2000); assert.equal(summary.nutrition.targets.calories, 2000);
  assert.equal(summary.nutrition.suggestedTargets.calories, 2100, 'training adjustment is a suggestion, never an automatic target change');
  console.log('PASS: health migration, progression, recovery, nutrition adjustment, privacy, availability, workout/calendar reconciliation, feedback, JSON validation and AI fallback');
})().catch((error) => { console.error(error); process.exitCode = 1; });
