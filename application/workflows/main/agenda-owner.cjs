const { createHash } = require('node:crypto');

const wellnessKeys = ['workouts', 'health', 'meals', 'nutritionGoals', 'bodyProfile'];
const owned = ['chatHistory', ...wellnessKeys, 'courses', 'reviews', 'tasks', 'events', 'annotations'];
// Chromium and Node may round their readings of the same Windows clock differently.
const maxFutureSkew = 1000;
const retryWindow = 10 * 60 * 1000;
const scopes = {
  assistant: ['chatHistory'],
  tasks: ['tasks'],
  calendar: ['events', 'tasks'],
  review: ['reviews', 'tasks'],
  fitness: ['workouts', 'health'],
  nutrition: ['meals', 'nutritionGoals', 'bodyProfile'],
  training: ['events', 'workouts', 'health'],
};

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  try {
    const proto = Object.getPrototypeOf(value);
    if (proto === null) return true;
    return Object.getPrototypeOf(proto) === null && Object.prototype.toString.call(value) === '[object Object]';
  } catch {
    return false;
  }
}

function getRecordId(entry) {
  if (!isPlainObject(entry) || !Object.hasOwn(entry, 'id')) return null;
  try {
    return typeof entry.id === 'string' ? entry.id : null;
  } catch {
    return null;
  }
}

function tryFingerprint(value) {
  try {
    const serialized = JSON.stringify(value);
    return typeof serialized === 'string'
      ? createHash('sha256').update(serialized).digest('hex')
      : null;
  } catch {
    return null;
  }
}

function fingerprint(value) {
  const hash = tryFingerprint(value);
  if (hash === null) throw new Error('INVALID_INPUT：数据无法序列化为有效指纹');
  return hash;
}

function recordsMatch(before, current) {
  if (!Array.isArray(before) || !Array.isArray(current) || before.length !== current.length) return false;
  const entries = new Map();
  for (const entry of before) {
    const id = getRecordId(entry);
    if (id === null || entries.has(id)) return false;
    const hash = tryFingerprint(entry);
    if (hash === null) return false;
    entries.set(id, hash);
  }
  for (const entry of current) {
    const id = getRecordId(entry);
    if (id === null) return false;
    const expected = entries.get(id);
    if (expected === undefined) return false;
    const hash = tryFingerprint(entry);
    if (hash === null || expected !== hash) return false;
    entries.delete(id);
  }
  return entries.size === 0;
}

function chatBasis(state) { return fingerprint(state?.chatHistory ?? null); }

function wellnessBasis(state) {
  return Object.fromEntries(wellnessKeys.map(key => [key, fingerprint(state?.[key] ?? null)]));
}

function assertAgendaBasis(store, request, keys) {
  if (!Array.isArray(keys)) throw new Error('INVALID_INPUT：保存字段列表无效');
  const current = store.readState();
  const basis = isPlainObject(request) ? request : null;
  if (keys.includes('chatHistory') && basis?.baseChat !== chatBasis(current)) {
    throw new Error('VERSION_CONFLICT：对话已在其他窗口更改，请核对当前草稿');
  }
  if (keys.length === 1 && keys[0] === 'chatHistory') return;
  const healthKeys = keys.filter(key => wellnessKeys.includes(key));
  const baseWellness = isPlainObject(basis?.baseWellness) ? basis.baseWellness : null;
  if (healthKeys.some(key => !baseWellness || !Object.hasOwn(baseWellness, key) || baseWellness[key] !== fingerprint(current[key] ?? null))) {
    throw new Error('VERSION_CONFLICT：健康记录已变化，请重新读取并核对草稿');
  }
  if (current.calendarRevision !== basis?.expectedCalendarRevision
    || (keys.includes('tasks') && !recordsMatch(basis?.baseTasks, current.tasks))
    || (keys.includes('reviews') && !recordsMatch(basis?.baseReviews, current.reviews ?? []))) {
    throw new Error('VERSION_CONFLICT：日程或任务已在其他操作中变化，请重新打开应用核对未保存修改');
  }
}

function createAgendaOwner(generation) {
  const receipts = new Map();
  return {
    assertLegacy(patch) {
      if (owned.some(key => Object.hasOwn(patch ?? {}, key))) {
        throw new Error('OWNER_CHANGED：业务数据须通过所属模块的保存入口，请重新打开应用');
      }
    },
    execute(store, request, sanitize) {
      if (!isPlainObject(request) || request.generation !== generation) throw new Error('OWNER_CHANGED：档案已重新打开，请重读并核对');
      if (typeof request.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(request.id)) throw new Error('INVALID_INPUT：保存编号无效');
      const scope = Object.hasOwn(scopes, request.scope) ? scopes[request.scope] : null;
      const patch = request.patch;
      const keys = isPlainObject(patch) ? Object.keys(patch) : [];
      const allowsPartial = request.scope === 'fitness' || request.scope === 'nutrition';
      if (!scope || !keys.length || (!allowsPartial && !keys.includes(scope[0])) || keys.some(key => !scope.includes(key))) throw new Error('FORBIDDEN：保存包含未授权的字段');
      if (request.scope === 'training' && keys.length !== scope.length) throw new Error('INVALID_INPUT：训练、健康和日程须一并保存');
      if (!Number.isSafeInteger(request.expectedCalendarRevision)) throw new Error('INVALID_INPUT：保存版本无效');
      const now = Date.now();
      if (!Number.isSafeInteger(request.issuedAt) || request.issuedAt > now + maxFutureSkew || request.issuedAt + retryWindow <= now) {
        throw new Error('COMMAND_EXPIRED：保存请求已过期，请重读后核对');
      }
      for (const [id, receipt] of receipts) if (receipt.expiresAt <= now) receipts.delete(id);
      const safePatch = sanitize(patch);
      if (!isPlainObject(safePatch) || keys.some(key => !Object.hasOwn(safePatch, key))) throw new Error('INVALID_INPUT：保存字段格式无效');
      const signature = tryFingerprint(request);
      if (signature === null) throw new Error('INVALID_INPUT：保存请求格式无效');
      const previous = receipts.get(request.id);
      if (previous) {
        if (previous.signature !== signature) throw new Error('COMMAND_ID_REUSED：保存编号已用于不同操作');
        return { state: null, result: previous.result };
      }
      if (receipts.size >= 2048) throw new Error('STORAGE_BUSY：保存队列繁忙，请稍后重新核对');
      const priorWorkouts = keys.includes('events') ? fingerprint(store.readState().workouts ?? null) : null;
      const state = store.savePatch(safePatch, value => {
        assertAgendaBasis(store, request, keys);
        if (request.scope === 'nutrition') require('../../../modules/nutrition/main.cjs').assertNutritionWrite(value, store.readState());
        if (request.scope === 'fitness' || request.scope === 'training') require('../../../modules/fitness/main.cjs').assertFitnessWrite(value, store.readState());
        return value;
      });
      const changed = keys.filter(key => wellnessKeys.includes(key));
      const relinked = priorWorkouts && !keys.includes('workouts') && priorWorkouts !== fingerprint(state.workouts ?? null);
      if (relinked) changed.push('workouts');
      const result = { ...(request.scope === 'assistant' && { baseChat: chatBasis(state) }), ...(relinked && { workouts: state.workouts }), ok: true, calendarRevision: state.calendarRevision,
        ...(changed.length && { wellness: Object.fromEntries(changed.map(key => [key, fingerprint(state[key] ?? null)])) }) };
      receipts.set(request.id, { signature, result, expiresAt: request.issuedAt + retryWindow });
      return { state, result };
    },
  };
}

module.exports = { chatBasis, wellnessBasis, assertAgendaBasis, createAgendaOwner };
