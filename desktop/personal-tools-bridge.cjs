const { createHash, randomUUID } = require('node:crypto');
const keys = ['milestones', 'picker'];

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
        return failure(requestId, 'STORAGE_ERROR', '保存失败，请重读数据后重试');
      }
    },
  };
}

module.exports = { createPersonalToolsAuthority };
