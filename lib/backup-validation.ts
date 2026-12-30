import { normalizeTaskKnowledgeSource } from '../desktop/task-domain.mjs';
import { normalizeZonedTimestamp } from '../shared/time/deadline';
import { validateWorkout, type WorkoutSession } from './health';
// Reject the entire import before setters run. Never silently drop invalid rows.
type Row = Record<string, unknown>;
const object = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
const date = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const time = (value: unknown): value is string => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const integer = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const zonedTimestamp = (value: unknown) => {
  if (typeof value !== 'string') return false;
  const year = Number(value.slice(0, 4));
  if (!Number.isInteger(year) || year < 1 || year > 9999) return false;
  try {
    const normalized = normalizeZonedTimestamp(value);
    return Number(normalized.slice(0, 4)) >= 1;
  } catch {
    return false;
  }
};

export function validateBackupEntities(value: unknown): asserts value is Row {
  if (!object(value) || value.schema !== 'qishi.schedule') throw new Error('不是有效的汐刻日程数据');
  if (value.version !== undefined && value.version !== 1) throw new Error('不支持该备份版本，请使用兼容版本导出');
  const check = (ok: boolean, at: string) => { if (!ok) throw new Error(`导入未执行：${at} 格式无效，原数据未修改`); };
  const defaults: Array<[Row, string]> = [];
  const text = (row: Row, key: string, at: string, required = false) => {
    if (row[key] === undefined && !required) {
      defaults.push([row, key]);
      return;
    }
    check(typeof row[key] === 'string' && (!required || !!(row[key] as string).trim()), `${at}.${key}`);
  };
  const limits: Record<string, number> = { events: 2000, courses: 500, milestones: 500, picker: 200, meals: 2000, materialCollections: 500, reviews: 2000, tasks: 2000, workouts: 1000 };
  for (const [key, limit] of Object.entries(limits)) {
    const entries = value[key];
    if (entries === undefined && !['events', 'courses', 'milestones', 'picker'].includes(key)) continue;
    check(Array.isArray(entries) && entries.length <= limit, `${key}（最多 ${limit} 条）`);
    const ids = new Set<string>();
    (entries as unknown[]).forEach((entry, index) => {
      const at = `${key}[${index + 1}]`;
      if (key === 'picker' && typeof entry === 'string') {
        check((entries as unknown[]).every((item) => typeof item === 'string'), at);
        return;
      }
      check(object(entry), at);
      const row = entry as Row;
      text(row, 'id', at, true);
      check(!ids.has(row.id as string), `${at}.id（重复）`); ids.add(row.id as string);
      for (const field of ['taskId', 'scheduledEventId', 'scheduleEventId', 'materialCollectionId', 'courseKey']) if (row[field] !== undefined) text(row, field, at);
      for (const field of ['completed', 'fixed', 'isRest', 'annual']) if (row[field] !== undefined) check(typeof row[field] === 'boolean', `${at}.${field}`);
      if (key === 'events' || key === 'courses') {
        check(integer(row.row, 1, 6) && integer(row.day, 1, 7), `${at}.节次/星期`);
        if (key === 'events') {
          check(!(row.id as string).startsWith('course:'), `${at}.id`);
          text(row, 'title', at, true); text(row, 'note', at);
          check(integer(row.week, -10000, 10000), `${at}.week`);
          if (row.date !== undefined) check(date(row.date), `${at}.date`);
          if (row.endDate !== undefined) check(row.date !== undefined && date(row.endDate) && (row.endDate as string) >= (row.date as string), `${at}.endDate`);
          check((row.startTime === undefined) === (row.endTime === undefined), `${at}.起止时间`);
          for (const field of ['startTime', 'endTime']) if (row[field] !== undefined) check(time(row[field]), `${at}.${field}`);
          if (row.startTime !== undefined && row.endTime !== undefined) check((typeof row.endDate === 'string' && typeof row.date === 'string' && row.endDate > row.date) || (row.endTime as string) > (row.startTime as string) || (row.endDate === undefined && row.endTime === '00:00' && row.startTime !== '00:00'), `${at}.起止时间`);
        } else {
          for (const field of ['name', 'time']) text(row, field, at, true);
          for (const field of ['location', 'teacher', 'weeks', 'code', 'tone']) text(row, field, at);
          check(integer(row.span, 1, 6) && (row.row as number) + (row.span as number) <= 7, `${at}.span`);
          check(Array.isArray(row.activeWeeks) && row.activeWeeks.every((week) => integer(week, 1, 30)), `${at}.activeWeeks`);
          if (row.semesterStart !== undefined) check(date(row.semesterStart) && new Date(`${row.semesterStart}T12:00:00Z`).getUTCDay() === 1, `${at}.semesterStart`);
        }
      }
      if (['milestones', 'picker', 'tasks', 'workouts'].includes(key)) text(row, 'title', at, true);
      if (['milestones', 'tasks', 'materialCollections'].includes(key)) text(row, 'note', at);
      if (['milestones', 'meals', 'reviews', 'workouts'].includes(key)) check(date(row.date), `${at}.date`);
      if (key === 'picker') check(Array.isArray(row.options) && row.options.every((item) => typeof item === 'string'), `${at}.options`);
      if (key === 'materialCollections') { text(row, 'name', at, true); text(row, 'tone', at); }
      if (key === 'tasks') {
        if (row.knowledgeSource!==undefined) { try { normalizeTaskKnowledgeSource(row.knowledgeSource); } catch { check(false,`${at}.knowledgeSource`); } }
        text(row, 'source', at); text(row, 'createdAt', at);
        check(typeof row.status === 'string' && ['inbox', 'ready', 'in_progress', 'blocked', 'scheduled', 'done', 'cancelled'].includes(row.status), `${at}.status`);
        if (row.project !== undefined) text(row, 'project', at);
        if (row.priority !== undefined) check(typeof row.priority === 'string' && ['low','normal','high'].includes(row.priority), `${at}.priority`);
        if (row.dueAt !== undefined && row.dueAt !== null) check(zonedTimestamp(row.dueAt), `${at}.dueAt`);
      }
      if (key === 'reviews') for (const field of ['courseId', 'courseName', 'summary', 'createdAt']) text(row, field, at);
      if (key === 'meals') {
        text(row, 'foods', at); check(typeof row.meal === 'string' && ['早餐', '午餐', '晚餐', '加餐'].includes(row.meal), `${at}.meal`);
        for (const field of ['calories', 'protein', 'carbs', 'fat']) check(number(row[field]), `${at}.${field}`);
      }
      if (key === 'workouts') {
        if (row.recordKind !== undefined) {
          check(row.recordKind === 'actual' && typeof row.status === 'string' && ['completed', 'partial'].includes(row.status) && positive(row.actualDuration), `${at}.recordKind`);
          try { check(!validateWorkout(row as unknown as WorkoutSession), `${at}.实际训练`); } catch { check(false, `${at}.实际训练`); }
        }
        if (row.actualDuration !== undefined) check(number(row.actualDuration) && (row.actualDuration as number) <= 360, `${at}.actualDuration`);
        for (const field of ['createdAt', 'updatedAt']) if (row[field] !== undefined) check(typeof row[field] === 'string' && Number.isFinite(Date.parse(row[field] as string)), `${at}.${field}`);
        if (row.plannedSession !== undefined) {
          check(row.recordKind === 'actual' && object(row.plannedSession) && row.plannedSession.id === row.id && row.plannedSession.plannedSession === undefined && row.plannedSession.recordKind === undefined && row.plannedSession.completed !== true && (row.plannedSession.completed === undefined || typeof row.plannedSession.completed === 'boolean') && (row.plannedSession.status === undefined || (typeof row.plannedSession.status === 'string' && ['planned', 'skipped'].includes(row.plannedSession.status))), `${at}.原计划`);
          try { check(!validateWorkout(row.plannedSession as WorkoutSession), `${at}.原计划`); } catch { check(false, `${at}.原计划`); }
        }
        check(time(row.startTime) && positive(row.duration), `${at}.时间`);
        text(row, 'exercises', at);
        for (const field of ['notes', 'rawLog', 'workoutType']) if (row[field] !== undefined) text(row, field, at);
        if (row.status !== undefined) check(typeof row.status === 'string' && ['planned', 'completed', 'partial', 'skipped'].includes(row.status), `${at}.status`);
        if (row.fullPlan !== undefined) check(object(row.fullPlan) && number(row.fullPlan.duration) && Array.isArray(row.fullPlan.exercises), `${at}.fullPlan`);
        const plans = { exerciseEntries: row.exerciseEntries, fullPlan: object(row.fullPlan) ? row.fullPlan.exercises : undefined };
        for (const [field, exercises] of Object.entries(plans)) if (exercises !== undefined) {
          check(Array.isArray(exercises), `${at}.${field}`);
          (exercises as unknown[]).forEach((exercise) => {
            check(object(exercise), `${at}.动作`); const e = exercise as Row;
            text(e, 'id', at, true); text(e, 'name', at, true);
            for (const numeric of ['order', 'targetSets', 'minReps', 'maxReps', 'targetWeight', 'targetRPE', 'restSeconds']) check(number(e[numeric]), `${at}.${numeric}`);
            check(Array.isArray(e.sets) && e.sets.every((set) => object(set) && number(set.reps) && number(set.weight) && (set.rpe === undefined || number(set.rpe))), `${at}.sets`);
          });
        }
      }
    });
  }
  if (value.nutritionGoals !== undefined) {
    check(object(value.nutritionGoals), 'nutritionGoals');
    for (const field of ['calories', 'protein', 'carbs', 'fat']) check(positive((value.nutritionGoals as Row)[field]), `nutritionGoals.${field}`);
  }
  if (value.bodyProfile !== undefined) {
    check(object(value.bodyProfile), 'bodyProfile');
    const profile = value.bodyProfile as Row;
    for (const field of ['age', 'height', 'weight', 'sex', 'activity', 'goal']) text(profile, field, 'bodyProfile');
    check(typeof profile.eligible === 'boolean', 'bodyProfile.eligible');
  }
  if (value.health !== undefined) check(object(value.health) && value.health.version === 1, 'health');
  for (const [row, key] of defaults) row[key] = '';
}
