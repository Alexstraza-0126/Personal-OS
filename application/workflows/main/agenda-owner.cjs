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

function fingerprint(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function recordsMatch(before, current) {
  if (!Array.isArray(before) || before.length !== current.length) return false;
  const entries = new Map(before.map(entry => [entry?.id, fingerprint(entry)]));
  return current.every(entry => entries.get(entry.id) === fingerprint(entry));
}

function chatBasis(state) { return fingerprint(state.chatHistory ?? null); }

function wellnessBasis(state) {
  return Object.fromEntries(wellnessKeys.map(key => [key, fingerprint(state[key] ?? null)]));
}

function assertAgendaBasis(store, request, keys) {
  const current = store.readState();
  if (keys.includes('chatHistory') && request.baseChat !== chatBasis(current)) {
    throw new Error('VERSION_CONFLICT：对话已在其他窗口更改，请核对当前草稿');
  }
  if (keys.length === 1 && keys[0] === 'chatHistory') return;
  const healthKeys = keys.filter(key => wellnessKeys.includes(key));
  if (healthKeys.some(key => request.baseWellness?.[key] !== fingerprint(current[key] ?? null))) {
    throw new Error('VERSION_CONFLICT：健康记录已变化，请重新读取并核对草稿');
  }
  if (current.calendarRevision !== request.expectedCalendarRevision
    || (keys.includes('tasks') && !recordsMatch(request.baseTasks, current.tasks))
    || (keys.includes('reviews') && !recordsMatch(request.baseReviews, current.reviews ?? []))) {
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
      if (request?.generation !== generation) throw new Error('OWNER_CHANGED：档案已重新打开，请重读并核对');
      if (typeof request.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(request.id)) throw new Error('INVALID_INPUT：保存编号无效');
      const scope = Object.hasOwn(scopes, request.scope) ? scopes[request.scope] : null;
      const patch = request.patch;
      const keys = patch && typeof patch === 'object' && !Array.isArray(patch) ? Object.keys(patch) : [];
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
      if (keys.some(key => !Object.hasOwn(safePatch, key))) throw new Error('INVALID_INPUT：保存字段格式无效');
      const signature = fingerprint(request);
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
