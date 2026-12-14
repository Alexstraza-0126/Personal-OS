import type { RendererRestartSnapshot, RestartProbe, RestartReason, RestartReport } from './types';

export function restartBlockers(value: RendererRestartSnapshot, preserveChatDraft: boolean): RestartReason[] {
  const reasons: RestartReason[] = [];
  if (value.aiBusy) reasons.push('ai_request');
  if (value.proposalPending) reasons.push('proposal_pending');
  if (value.editorOpen) reasons.push('editor_open');
  if (value.unsavedInput) reasons.push('unsaved_input');
  if (value.operationBusy || !value.loaded) reasons.push('operation_busy');
  if (value.saveFailed) reasons.push('save_failed');
  if (value.chatDraft.trim() && !preserveChatDraft) reasons.push('chat_draft');
  return reasons;
}

// Read state, never change business state. The caller freezes input for the entire handshake.
export async function checkRendererReadiness(probe: RestartProbe, deps: {
  read: () => RendererRestartSnapshot;
  settleEffects: () => Promise<void>;
  preserveDraft: (text: string) => void;
  active: () => boolean;
}): Promise<RestartReport> {
  const report = (reasons: RestartReason[]): RestartReport => ({ requestId: probe.requestId,
    status: reasons.length ? 'waiting' : 'ready', reasons });
  await deps.settleEffects();
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!deps.active()) return report(['renderer_unavailable']);
    const before = deps.read(), blockers = restartBlockers(before, probe.preserveChatDraft);
    if (blockers.length) return report(blockers);
    try { await Promise.all(before.queues); } catch { return report(['save_failed']); }
    await deps.settleEffects();
    if (!deps.active()) return report(['renderer_unavailable']);
    const after = deps.read(), next = restartBlockers(after, probe.preserveChatDraft);
    if (next.length) return report(next);
    if (after.queues.length !== before.queues.length || after.queues.some((queue, index) => queue !== before.queues[index])) continue;
    if (probe.preserveChatDraft) {
      try { deps.preserveDraft(after.chatDraft); } catch { return report(['save_failed']); }
    }
    return report([]);
  }
  return report(['operation_busy']);
}
