const { createHash, randomUUID } = require('node:crypto');
const { isDeepStrictEqual, types } = require('node:util');

const keys = ['milestones', 'picker'];
const nutritionKeys = ['meals', 'nutritionGoals', 'bodyProfile'];
const fitnessKeys = ['workouts', 'health'];
const backupWellnessFieldMessages = {
  meals: '请核对餐次、日期和营养数据',
  nutritionGoals: '营养目标无效',
  bodyProfile: '身体资料格式无效',
  workouts: '训练日期、时间或时长无效',
  health: '训练健康文档无效',
};
const versionConflictPattern = /^VERSION_CONFLICT(?:[：:]|\b)|已变化/;
const ownerChangedPattern = /^OWNER_CHANGED(?:[：:]|\b)/;
const domainValidationPatterns = [
  /^INVALID_INPUT(?:[：:]|\b)/,
  /^STATE_TOO_LARGE(?:[：:]|\b)/,
  /^营养目标无效$/,
  /^身体资料格式无效$/,
  /^饮食记录编号无效$/,
  /^请核对餐次、日期和营养数据$/,
  /^训练健康文档无效$/,
  /^训练编号无效$/,
  /^训练日期、时间或时长无效$/,
  /^请核对训练实绩$/,
  /^课程数据格式无效$/,
  /^课程记录保持固定/,
  /^个人日程 ID 无效$/,
  /^请补充有效的开始和结束日期、时间$/,
  /^时间无效：/,
  /^“[\s\S]*”与“[\s\S]*”冲突，请调整时间或先确认假期标注$/,
  /^任务 ID 无效或重复$/,
  /^日程 ID 重复$/,
  /^备份字段格式无效$/,
];

function isStorageOrRuntimeError(error) {
  if (!types.isNativeError(error) || error.name !== 'Error') return true;
  if (typeof error.code === 'string' || typeof error.errcode === 'number' || typeof error.errno === 'number') return true;
  return false;
}

function taggedDomainError(code, message) {
  const error = new Error(message);
  error.personalToolsCode = code;
  return error;
}

function runDomainValidator(validate) {
  try {
    validate();
  } catch (error) {
    if (!isStorageOrRuntimeError(error) && typeof error.message === 'string' && error.message) {
      throw taggedDomainError('INVALID_INPUT', error.message);
    }
    throw error;
  }
}

function classifyWriteError(error, core) {
  if (error instanceof core.PersonalToolsError) return error;
  if (isStorageOrRuntimeError(error) || typeof error.message !== 'string' || !error.message) return null;
  if (error.personalToolsCode === 'INVALID_INPUT' || error.personalToolsCode === 'VERSION_CONFLICT' || error.personalToolsCode === 'OWNER_CHANGED') {
    return new core.PersonalToolsError(error.personalToolsCode, error.message);
  }
  if (domainValidationPatterns.some(pattern => pattern.test(error.message))) {
    return new core.PersonalToolsError('INVALID_INPUT', error.message);
  }
  if (ownerChangedPattern.test(error.message)) {
    return new core.PersonalToolsError('OWNER_CHANGED', error.message);
  }
  if (versionConflictPattern.test(error.message)) {
    return new core.PersonalToolsError('VERSION_CONFLICT', error.message);
  }
  return null;
}

function createBackupImportCheck(store, legacyPatch, patch) {
  return () => {
    const patchKeys = Object.keys(patch);
    require('../application/workflows/main/agenda-owner.cjs').assertAgendaBasis(store, legacyPatch, patchKeys);
    const current = store.readState();
    if (Object.hasOwn(patch, 'materialCollections') &&
        !isDeepStrictEqual(legacyPatch?.baseMaterialCollections, current.materialCollections ?? [])) {
      throw taggedDomainError('VERSION_CONFLICT', '资料分类已变化，请重新核对备份');
    }
    for (const key of [...nutritionKeys, ...fitnessKeys]) {
      if (Object.hasOwn(legacyPatch ?? {}, key) && legacyPatch[key] !== undefined && !Object.hasOwn(patch, key)) {
        throw taggedDomainError('INVALID_INPUT', backupWellnessFieldMessages[key]);
      }
    }
    if (nutritionKeys.some(key => Object.hasOwn(patch, key))) {
      runDomainValidator(() => require('../modules/nutrition/main.cjs').assertNutritionWrite(patch, current));
    }
    if (fitnessKeys.some(key => Object.hasOwn(patch, key))) {
      runDomainValidator(() => require('../modules/fitness/main.cjs').assertFitnessWrite(patch, current));
    }
  };
}

function createPersonalToolsAuthority(ownedKeys, getCore) {
  const generation = randomUUID();
  const version = { milestones: 0, picker: 0 };
  let seq = 0;
  let accepting = true;
  const receipts = new Map();

  const revisions = raw => Object.fromEntries(keys.map(key => [
    key, `${version[key]}:${createHash('sha256').update(raw[key] ?? 'undefined').digest('hex')}`,
  ]));
  const owned = ownedKeys.slice();
  const values = raw => getCore().readToolsValues(Object.fromEntries(keys.map(key => [
    key, raw[key] === undefined ? undefined : JSON.parse(raw[key]),
  ])));
  const snapshot = store => {
    const raw = store.readPersonalToolsDocuments();
    return { generation, seq, ownedKeys: owned.slice(), revisions: revisions(raw), values: values(raw) };
  };
  function failure(requestId, code, message) {
    const retryAction = code === 'OUTCOME_UNKNOWN' ? 'verify' : code === 'STORAGE_ERROR' ? 'retry' : code === 'INVALID_INPUT' ? 'edit' : 'refresh';
    return { ok: false, error: { code, message, requestId, retryAction } };
  }

  return {
    generation, owned,
    freeze() { accepting = false; },
    assertAdmission() { if (!accepting) throw new Error('OWNER_CHANGED：应用正在关闭，请在重启后重新加载'); },
    assertLegacy(patch, requireGeneration = false) {
      const blocked = owned.filter(key => Object.hasOwn(patch ?? {}, key));
      if (blocked.length) throw new Error(`OWNER_CHANGED：请重读 ${blocked.join('、')}，整个请求未保存`);
      if ((requireGeneration || patch?.profileGeneration !== undefined) && patch?.profileGeneration !== generation) {
        throw new Error('OWNER_CHANGED：档案代次已变化，请重新读取，整个请求未保存');
      }
    },
    snapshot,
    execute(store, request, { extraPatch, checkExtra, committed, publish }) {
      const requestId = typeof request?.commandId === 'string' ? request.commandId.slice(0, 128) : 'missing';
      if (!request || !/^[a-zA-Z0-9_-]{1,128}$/.test(request.commandId ?? '')) return failure(requestId, 'INVALID_INPUT', '命令编号无效');
      if (request.generation !== generation) return failure(requestId, 'OWNER_CHANGED', '档案已重新打开，请重读并核对');
      const core = getCore();
      let didCommit = false;
      try {
        const writeKeys = core.keysForCommand(request.command);
        if (writeKeys.some(key => !owned.includes(key))) return failure(requestId, 'OWNER_CHANGED', '写入方已变更，请重读并核对');
        const digest = JSON.stringify({ command: request.command, revisions: request.revisions, extraPatch });
        const previous = receipts.get(requestId);
        if (previous) return previous.digest === digest ? previous.result : failure(requestId, 'COMMAND_ID_REUSED', '命令编号不能用于另一项修改');
        let before;
        const state = store.savePatch(extraPatch ?? {}, patch => {
          checkExtra?.();
          before = store.readPersonalToolsDocuments();
          const current = revisions(before);
          if (writeKeys.some(key => request.revisions?.[key] !== current[key])) {
            throw new core.PersonalToolsError('VERSION_CONFLICT', '数据已在其他操作中更新。草稿已保留，请核对后重试');
          }
          return { ...patch, ...core.applyToolsCommand(values(before), request.command, prefix => `${prefix}_${randomUUID()}`) };
        });
        didCommit = true;
        const after = store.readPersonalToolsDocuments();
        const changed = writeKeys.filter(key => before[key] !== after[key]);
        for (const key of changed) version[key]++;
        if (changed.length) seq++;
        committed(state);
        const result = { ok: true, snapshot: snapshot(store) };
        receipts.set(requestId, { digest, result });
        if (receipts.size > 64) receipts.delete(receipts.keys().next().value);
        if (changed.length) publish({ generation, seq, keys: changed });
        return result;
      } catch (error) {
        if (error instanceof core.PersonalToolsError) return failure(requestId, error.code, error.message);
        if (didCommit) return failure(requestId, 'OUTCOME_UNKNOWN', '无法确认提交结果。请重读并核对，避免重复提交');
        const mapped = classifyWriteError(error, core);
        if (mapped) return failure(requestId, mapped.code, mapped.message);
        return failure(requestId, 'STORAGE_ERROR', '保存失败，请重读数据后重试');
      }
    },
  };
}

module.exports = { createPersonalToolsAuthority, createBackupImportCheck };
