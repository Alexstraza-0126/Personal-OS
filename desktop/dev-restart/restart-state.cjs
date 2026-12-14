/* oxlint-disable typescript/no-require-imports */
const reasons = new Set(['ai_request', 'proposal_pending', 'chat_draft', 'editor_open', 'unsaved_input',
  'operation_busy', 'save_failed', 'renderer_unavailable', 'supervisor_unavailable', 'storage_error']);

function validateReport(value, id) {
  return value?.requestId === id && (value.status === 'ready' || value.status === 'waiting') &&
    Array.isArray(value.reasons) && value.reasons.length <= reasons.size &&
    value.reasons.every(reason => reasons.has(reason)) &&
    (value.status !== 'ready' || value.reasons.length === 0);
}

function snapshot(phase = 'idle', requestId = null, blockers = []) {
  return { phase, requestId, status: ['ready', 'closing', 'restarting'].includes(phase) ? 'ready' : 'waiting',
    reasons: [...new Set(blockers)] };
}

module.exports = { validateReport, snapshot };
