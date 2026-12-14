/* oxlint-disable typescript/no-require-imports */
const { randomUUID } = require('node:crypto');
const { snapshot, validateReport } = require('./restart-state.cjs');

// No timers trigger restart. The deadline only fails a user-requested handshake safely.
function createRestartManager(deps, { timeout = 15000 } = {}) {
  let state = snapshot(), timer, locked = false;
  const operations = new Map();
  const publish = (phase, id, reasons = []) => {
    state = snapshot(phase, id, reasons); deps.publish(state); return state;
  };
  const current = id => state.requestId === id && !['idle', 'waiting'].includes(state.phase);
  const wait = (id, reasons) => {
    if (!current(id)) return state;
    clearTimeout(timer); locked = false;
    return publish('waiting', id, reasons);
  };
  const run = (channel, callback, background = false) => {
    if (locked) {
      if (background) return Promise.resolve();
      return Promise.reject(new Error('开发重启正在关闭数据连接，请稍后重试。'));
    }
    const operation = Promise.resolve().then(callback);
    operations.set(operation, channel);
    // Observe rejection without replacing the promise received by its caller.
    void operation.then(() => operations.delete(operation), () => operations.delete(operation));
    return operation;
  };
  const request = (options = {}) => {
    if (['checking', 'ready', 'closing', 'restarting'].includes(state.phase)) return state;
    const id = randomUUID();
    publish('checking', id);
    timer = setTimeout(() => wait(id, ['renderer_unavailable']), timeout);
    try { deps.check({ requestId: id, preserveChatDraft: options?.preserveChatDraft === true }); }
    catch { wait(id, ['renderer_unavailable']); }
    return state;
  };
  const respond = async report => {
    const id = state.requestId;
    if (!validateReport(report, id)) return state;
    // HMR/unmount can revoke renderer readiness while queues or parent ACK are pending.
    if (state.phase === 'ready' && report.status === 'waiting') return wait(id, report.reasons.length ? report.reasons : ['renderer_unavailable']);
    if (state.phase !== 'checking') return state;
    if (report.status === 'waiting') return wait(id, report.reasons.length ? report.reasons : ['renderer_unavailable']);
    if ([...operations.values()].some(channel => ['qishi:ai-chat', 'qishi:ai-test'].includes(channel))) return wait(id, ['ai_request']);
    publish('ready', id);
    // Close IPC admission before draining. Existing saves finish; new writes cannot race close().
    locked = true;
    try {
      await Promise.all([...operations.keys(), ...deps.queues()]);
    } catch { return wait(id, ['save_failed']); }
    if (!current(id)) return state;
    try {
      if (deps.hasPendingProposal()) return wait(id, ['proposal_pending']);
    } catch { return wait(id, ['storage_error']); }
    try { await deps.prepare(id); }
    catch { return wait(id, ['supervisor_unavailable']); }
    if (!current(id)) return state;
    clearTimeout(timer);
    publish('closing', id);
    try { deps.closeStore(); }
    catch { locked = false; return publish('waiting', id, ['storage_error']); }
    publish('restarting', id);
    // After SQLite closes, do not resume the old renderer even if the parent disappears.
    try { await deps.closed(id); } finally { deps.quit(); }
    return state;
  };
  const cancel = () => {
    if (['closing', 'restarting'].includes(state.phase)) return state;
    clearTimeout(timer); locked = false; return publish('idle', null);
  };
  return { request, respond, cancel, run, getState: () => state, isLocked: () => locked };
}

module.exports = { createRestartManager };
