export type ProposalCommands = Readonly<{
  busy: () => boolean;
  pending: () => Promise<unknown>;
  enqueueEdit: (save: () => Promise<unknown>) => Promise<unknown>;
  exclusive: <T>(command: () => Promise<T>) => Promise<T>;
}>;

/** One coordinator per host. Failed autosaves must not prevent cancellation or a fresh explicit save. */
export function createProposalCommands(setBusy: (value: boolean) => void): ProposalCommands {
  let locked = false;
  let queue: Promise<unknown> = Promise.resolve();
  const drain = () => queue.catch(() => undefined);
  return Object.freeze({
    busy: () => locked,
    pending: () => queue,
    enqueueEdit(save: () => Promise<unknown>) {
      if (locked) return Promise.reject(new Error('草案正在处理中'));
      queue = drain().then(save);
      return queue;
    },
    async exclusive<T>(command: () => Promise<T>): Promise<T> {
      if (locked) throw new Error('草案正在处理中');
      locked = true;
      try {
        setBusy(true);
        await drain();
        return await command();
      } finally {
        locked = false;
        setBusy(false);
      }
    },
  });
}

export function checkProposalSelection(total: number, indices: readonly number[]) {
  if (!indices.length || new Set(indices).size !== indices.length
    || indices.some(index => !Number.isInteger(index) || index < 0 || index >= total)) {
    throw new Error('草案选择已变化，请重新核对。');
  }
}

export function checkPendingProposal(proposal: { status: string; expiresAt: string }, now = Date.now()) {
  const expiry = Date.parse(proposal.expiresAt);
  if (proposal.status !== 'pending' || !Number.isFinite(expiry) || expiry <= now) {
    throw new Error('草案已过期或已处理，请重新规划。');
  }
}

/** Return the number actually removed by the committed write, never the requested count. */
export function savedProposalCount(before: number, remaining: number) {
  const saved = before - remaining;
  if (!Number.isSafeInteger(saved) || saved <= 0 || remaining < 0) {
    throw new Error('未收到有效保存回执，请核对草案后重试。');
  }
  return saved;
}
