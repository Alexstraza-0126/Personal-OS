import { archivePreview } from './archive';
import { canDeferInvitation } from './snooze-window';
import { SuggestionError } from './types';
import type { Suggestion, SuggestionPolicyDecision, SuggestionService, SuggestionServiceOptions,
  SuggestionSnapshot, SuggestionStatus, SuggestionStore, SuggestionWriteOptions } from './types';
import { checkScenarioPolicy, checkTopicCooldown, evaluateSuggestionPolicy } from './suggestion-policy';
import { MAX_SUGGESTIONS, MAX_SUGGESTION_LEDGER, validateCreateSuggestion, validateSuggestion,
  validateSuggestionId, validateSuggestionKey, validateSuggestionPolicy, validateSuggestionPolicyUpdate,
  validateSuggestionQuery, validateSuggestionSnapshot, validateSuggestionStatusUpdate, validateSuggestionTimestamp,
  validateSuggestionWriteOptions, validateUpdateSuggestion } from './suggestion-validation';

function requireAllowed(decision: SuggestionPolicyDecision): void {
  if (decision.allowed) return;
  if (decision.reason === 'duplicate') throw new SuggestionError('DUPLICATE_SUGGESTION', '同一周期的建议已经记录，不重复创建');
  if (decision.reason === 'cooldown') throw new SuggestionError('COOLDOWN_ACTIVE', `此建议主题仍在冷却期，请在 ${decision.retryAt} 后重新检查`);
  if (decision.reason === 'clock_rollback') throw new SuggestionError('CLOCK_ROLLBACK', '时钟早于已保存记录，请核对后重新检查');
  throw new SuggestionError('POLICY_DISABLED', '主动辅助或对应场景尚未开启');
}
const transitions: Readonly<Record<SuggestionStatus, readonly SuggestionStatus[]>> = Object.freeze({
  new: ['dismissed', 'snoozed', 'accepted', 'expired'],
  snoozed: ['new', 'dismissed', 'expired'],
  dismissed: ['expired'], accepted: ['expired'], expired: [],
});

/** Own metadata only; no business, Chat, Memory, Planner or Proposal imports. */
export function createSuggestionService(store: SuggestionStore, options: SuggestionServiceOptions = {}): SuggestionService {
  const now = options.now ?? (() => new Date().toISOString());
  const createId = options.createId ?? (() => globalThis.crypto.randomUUID());
  const id = () => validateSuggestionId(createId());
  const read = () => validateSuggestionSnapshot(store.read());
  const find = (snapshot: SuggestionSnapshot, suggestionId: string): Suggestion => {
    const record = snapshot.suggestions.find(item => item.id === suggestionId);
    if (!record) throw new SuggestionError('NOT_FOUND', '建议不存在');
    return record;
  };
  function write(writeOptions: SuggestionWriteOptions, confirmation: boolean,
    change: (snapshot: SuggestionSnapshot, clock: string) => SuggestionSnapshot, allowDisableOnRollback = false): SuggestionSnapshot {
    const checked = validateSuggestionWriteOptions(writeOptions, confirmation);
    return store.transact(checked.expectedVersion, value => {
      const snapshot = validateSuggestionSnapshot(value);
      let clock = validateSuggestionTimestamp(now());
      if (snapshot.lastMutationAt !== null && clock < snapshot.lastMutationAt) {
        if (!allowDisableOnRollback) throw new SuggestionError('CLOCK_ROLLBACK', '时钟早于已保存记录，请核对后重试');
        clock = snapshot.lastMutationAt;
      }
      const changed = change(snapshot, clock);
      if (changed === snapshot) return snapshot;
      if (snapshot.revision === Number.MAX_SAFE_INTEGER) throw new SuggestionError('CAPACITY_REACHED', '主动辅助版本已达到上限');
      return validateSuggestionSnapshot({ ...changed, generation: snapshot.generation ?? id(), revision: snapshot.revision + 1, lastMutationAt: clock });
    });
  }
  function action(item: Suggestion, status: SuggestionStatus) {
    const confirmed = (value: SuggestionStatus) => value === 'accepted' || value === 'dismissed' || value === 'snoozed';
    const lastAction = confirmed(status) ? status : item.lastAction ?? (confirmed(item.status) ? item.status : undefined);
    return lastAction ? { lastAction } : {};
  }
  function replace(snapshot: SuggestionSnapshot, record: Suggestion, clock: string): SuggestionSnapshot {
    return { ...snapshot, suggestions: snapshot.suggestions.map(item => item.id === record.id ? record : item),
      ledger: snapshot.ledger.map(entry => entry.suggestionId === record.id
        ? { ...entry, status: record.status, snoozedUntil: record.snoozedUntil,
          lastActivityAt: record.status === 'expired' ? entry.lastActivityAt : clock } : entry) };
  }

  return Object.freeze({
    getSnapshot: read,
    getPolicy: () => read().policy,
    updatePolicy: (input, writeOptions) => {
      const patch = validateSuggestionPolicyUpdate(input);
      const onlyDisabling = patch.enabled === false || (patch.enabled === undefined && patch.cooldownMinutes === undefined
        && patch.scenarios !== undefined && Object.values(patch.scenarios).every(enabled => !enabled));
      return write(writeOptions, true, snapshot => {
        const policy = validateSuggestionPolicy({ ...snapshot.policy, ...patch,
          scenarios: { ...snapshot.policy.scenarios, ...patch.scenarios } });
        return JSON.stringify(policy) === JSON.stringify(snapshot.policy) ? snapshot : { ...snapshot, policy };
      }, onlyDisabling).policy;
    },
    checkSuggestion: key => {
      const target = validateSuggestionKey(key), snapshot = read();
      const enabled = checkScenarioPolicy(snapshot.policy, target);
      return enabled.allowed ? evaluateSuggestionPolicy(snapshot, target, now()) : enabled;
    },
    createSuggestion: (input, writeOptions) => {
      const data = validateCreateSuggestion(input);
      let suggestionId = '';
      const next = write(writeOptions, false, (snapshot, clock) => {
        if (data.expiresAt <= clock) throw new SuggestionError('INVALID_INPUT', '新建议必须在未来过期');
        requireAllowed(evaluateSuggestionPolicy(snapshot, { type: data.type, topicKey: data.topicKey, episodeKey: data.episodeKey }, clock));
        if (snapshot.suggestions.length >= MAX_SUGGESTIONS || snapshot.ledger.length >= MAX_SUGGESTION_LEDGER) {
          throw new SuggestionError('CAPACITY_REACHED', '主动辅助记录达到上限，未自动清除忽略记录');
        }
        suggestionId = id();
        if (snapshot.ledger.some(entry => entry.suggestionId === suggestionId)) throw new SuggestionError('DUPLICATE_SUGGESTION', '建议 ID 重复');
        const record = validateSuggestion({ ...data, id: suggestionId, status: 'new', createdAt: clock, updatedAt: clock, snoozedUntil: null });
        return { ...snapshot, suggestions: [...snapshot.suggestions, record], ledger: [...snapshot.ledger,
          { type: record.type, topicKey: record.topicKey, episodeKey: record.episodeKey, suggestionId, status: record.status,
            lastActivityAt: clock, snoozedUntil: null, deletedAt: null }] };
      });
      return find(next, suggestionId);
    },
    listSuggestions: (query = {}) => {
      const filter = validateSuggestionQuery(query);
      return Object.freeze(read().suggestions.filter(record => (!filter.type || record.type === filter.type) && (!filter.status || record.status === filter.status)));
    },
    listAvailableSuggestions: () => {
      const snapshot = read();
      if (!snapshot.policy.enabled) return Object.freeze([]);
      const clock = validateSuggestionTimestamp(now());
      if (snapshot.lastMutationAt !== null && clock < snapshot.lastMutationAt) return Object.freeze([]);
      return Object.freeze(snapshot.suggestions.filter(record => snapshot.policy.scenarios[record.type] && record.status === 'new' && record.expiresAt > clock));
    },
    getSuggestion: suggestionId => {
      validateSuggestionId(suggestionId);
      return read().suggestions.find(record => record.id === suggestionId) ?? null;
    },
    updateSuggestion: (suggestionId, input, writeOptions) => {
      validateSuggestionId(suggestionId);
      const patch = validateUpdateSuggestion(input);
      const next = write(writeOptions, true, (snapshot, clock) => {
        const current = find(snapshot, suggestionId);
        if (current.status === 'expired' || current.expiresAt <= clock) throw new SuggestionError('INVALID_TRANSITION', '已过期建议不能编辑');
        if (Object.entries(patch).every(([name, value]) => current[name as 'title' | 'description'] === value)) return snapshot;
        // Editing text does not extend cooldown, identity, expiry or a dismissal.
        const record = validateSuggestion({ ...current, ...patch, updatedAt: clock });
        return { ...snapshot, suggestions: snapshot.suggestions.map(item => item.id === suggestionId ? record : item) };
      });
      return find(next, suggestionId);
    },
    updateSuggestionStatus: (suggestionId, input, writeOptions) => {
      validateSuggestionId(suggestionId);
      const patch = validateSuggestionStatusUpdate(input);
      const next = write(writeOptions, patch.status !== 'expired' && patch.status !== 'new', (snapshot, clock) => {
        const current = find(snapshot, suggestionId);
        if (current.status === patch.status) throw new SuggestionError('INVALID_TRANSITION', '建议已经处于此状态');
        if (!transitions[current.status].includes(patch.status)) throw new SuggestionError('INVALID_TRANSITION', '不支持此建议状态流转');
        if (patch.status !== 'expired' && current.expiresAt <= clock) throw new SuggestionError('INVALID_TRANSITION', '已到期建议只能过期或删除');
        if (patch.status === 'new' || patch.status === 'accepted') requireAllowed(checkScenarioPolicy(snapshot.policy,
          { type: current.type, topicKey: current.topicKey, episodeKey: current.episodeKey }));
        if (patch.status === 'new' && (current.snoozedUntil === null || current.snoozedUntil > clock)) {
          throw new SuggestionError('INVALID_TRANSITION', '稍后提醒时间尚未到达');
        }
        if (patch.status === 'new') requireAllowed(checkTopicCooldown(snapshot,
          { type: current.type, topicKey: current.topicKey, episodeKey: current.episodeKey }, clock));
        if (patch.status === 'snoozed' && !canDeferInvitation(current, snapshot.policy, clock)) {
          throw new SuggestionError('COOLDOWN_ACTIVE', '邀请到期前没有可用的恢复时间，请直接处理或忽略。');
        }
        if (patch.status === 'snoozed' && (patch.snoozedUntil <= clock || patch.snoozedUntil >= current.expiresAt)) {
          throw new SuggestionError('INVALID_INPUT', '稍后提醒时间必须在当前时间之后、建议到期之前');
        }
        const record = validateSuggestion({ ...current, ...action(current, patch.status), status: patch.status, updatedAt: clock,
          snoozedUntil: patch.status === 'snoozed' ? patch.snoozedUntil : null });
        return replace(snapshot, record, clock);
      });
      return find(next, suggestionId);
    },
    archive: (cutoff, writeOptions) => write(writeOptions, true, (snapshot, clock) => {
      if (validateSuggestionTimestamp(cutoff) > clock) throw new SuggestionError('CLOCK_ROLLBACK', '清理范围晚于当前时间，请核对时钟');
      return archivePreview(snapshot, cutoff);
    }),
    deleteSuggestion: (suggestionId, writeOptions) => {
      validateSuggestionId(suggestionId);
      write(writeOptions, true, (snapshot, clock) => {
        find(snapshot, suggestionId);
        return { ...snapshot, suggestions: snapshot.suggestions.filter(record => record.id !== suggestionId),
          ledger: snapshot.ledger.map(entry => entry.suggestionId === suggestionId ? { ...entry, deletedAt: clock, lastActivityAt: clock } : entry) };
      });
    },
    expireSuggestions: writeOptions => {
      let count = 0;
      write(writeOptions, false, (snapshot, clock) => {
        let next = snapshot;
        for (const record of snapshot.suggestions) {
          if (record.expiresAt > clock || record.status === 'expired') continue;
          count++;
          next = replace(next, validateSuggestion({ ...record, ...action(record, 'expired'), status: 'expired', updatedAt: clock, snoozedUntil: null }), clock);
        }
        return next;
      });
      return count;
    },
  } satisfies SuggestionService);
}
