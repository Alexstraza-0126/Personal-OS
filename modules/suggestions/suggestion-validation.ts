import { SuggestionError } from './types';
import type { CreateSuggestionInput, DailyPlanningSuggestionDetails, Suggestion, SuggestionKey, SuggestionLedgerEntry, SuggestionPolicy,
  SuggestionPolicyUpdate, SuggestionQuery, SuggestionSnapshot, SuggestionStatus, SuggestionStatusUpdate,
  SuggestionType, SuggestionVersion, SuggestionWriteOptions, TaskRiskSuggestionDetails, UpdateSuggestionInput } from './types';

export const MAX_SUGGESTIONS = 200;
export const MAX_SUGGESTION_LEDGER = 1000;
export const MAX_COOLDOWN_MINUTES = 43200;
export const DEFAULT_COOLDOWN_MINUTES = 1440;
const types: readonly SuggestionType[] = ['task_risk', 'daily_planning', 'goal_review'];
const statuses: readonly SuggestionStatus[] = ['new', 'dismissed', 'snoozed', 'accepted', 'expired'];
const riskFields = ['taskId', 'deadline', 'priority', 'dedupeKey', 'taskRiskBasis'] as const;
const dailyFields = ['localDate', 'priority', 'dedupeKey', 'dailyPlanningBasis'] as const;
function invalid(message: string): never { throw new SuggestionError('INVALID_INPUT', message); }
function object(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid('建议数据必须是普通对象');
  const data = value as Record<string, unknown>;
  if (Object.getOwnPropertySymbols(data).length || Object.getOwnPropertyNames(data).some(key => !allowed.includes(key))
    || Object.values(Object.getOwnPropertyDescriptors(data)).some(descriptor => !('value' in descriptor))) invalid('建议数据包含不支持的字段');
  return data;
}
export function validateSuggestionId(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) invalid('建议 ID 无效');
  return value;
}
export function validateSuggestionTimestamp(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) invalid('建议时间戳必须是有效 UTC 时间');
  return value;
}
function text(value: unknown, maxLength: number, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > maxLength || (!allowEmpty && !value.trim())
    || Array.from(value).some(character => {
      const code = character.charCodeAt(0);
      return code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31) || code === 127;
    })) invalid('建议文本无效或过长');
  return value;
}
function keyText(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_%:./+-]{1,160}$/.test(value)) invalid('建议去重键无效');
  return value;
}
function bool(value: unknown): boolean {
  if (typeof value !== 'boolean') invalid('主动辅助开关必须是布尔值');
  return value;
}
function type(value: unknown): SuggestionType {
  if (!types.includes(value as SuggestionType)) invalid('建议类型不受支持');
  return value as SuggestionType;
}
function status(value: unknown): SuggestionStatus {
  if (!statuses.includes(value as SuggestionStatus)) invalid('建议状态不受支持');
  return value as SuggestionStatus;
}
function key(data: Record<string, unknown>): SuggestionKey {
  return { type: type(data.type), topicKey: keyText(data.topicKey), episodeKey: keyText(data.episodeKey) };
}
export function suggestionKeyToken(value: SuggestionKey): string {
  return JSON.stringify([value.type, value.topicKey, value.episodeKey]);
}
export function validateSuggestionKey(value: unknown): SuggestionKey {
  return Object.freeze(key(object(value, ['type', 'topicKey', 'episodeKey'])));
}
export function defaultSuggestionPolicy(): SuggestionPolicy {
  return Object.freeze({ enabled: false, scenarios: Object.freeze({ task_risk: false, daily_planning: false, goal_review: false }),
    cooldownMinutes: DEFAULT_COOLDOWN_MINUTES });
}
function cooldown(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > MAX_COOLDOWN_MINUTES) invalid('冷却时间必须是 0–43200 的整数分钟');
  return value;
}
export function validateSuggestionPolicy(value: unknown): SuggestionPolicy {
  const data = object(value, ['enabled', 'scenarios', 'cooldownMinutes']), scenarios = object(data.scenarios, types);
  return Object.freeze({ enabled: bool(data.enabled), scenarios: Object.freeze({ task_risk: bool(scenarios.task_risk),
    daily_planning: bool(scenarios.daily_planning), goal_review: bool(scenarios.goal_review) }), cooldownMinutes: cooldown(data.cooldownMinutes) });
}
export function validateSuggestionPolicyUpdate(value: unknown): SuggestionPolicyUpdate {
  const data = object(value, ['enabled', 'scenarios', 'cooldownMinutes']);
  if (!Object.keys(data).length) invalid('请指定要更新的主动辅助设置');
  const scenarios: Partial<Record<SuggestionType, boolean>> = {};
  if (Object.hasOwn(data, 'scenarios')) {
    const source = object(data.scenarios, types);
    if (!Object.keys(source).length) invalid('请指定场景开关');
    for (const name of types) if (Object.hasOwn(source, name)) scenarios[name] = bool(source[name]);
  }
  return Object.freeze({ ...(Object.hasOwn(data, 'enabled') ? { enabled: bool(data.enabled) } : {}),
    ...(Object.hasOwn(data, 'scenarios') ? { scenarios: Object.freeze(scenarios) } : {}),
    ...(Object.hasOwn(data, 'cooldownMinutes') ? { cooldownMinutes: cooldown(data.cooldownMinutes) } : {}) });
}
export function validateCreateSuggestion(value: unknown): CreateSuggestionInput {
  const data = object(value, ['type', 'topicKey', 'episodeKey', 'title', 'description', 'expiresAt', ...riskFields, ...dailyFields]);
  return Object.freeze({ ...key(data), title: text(data.title, 120), description: text(data.description, 1200, true),
    expiresAt: validateSuggestionTimestamp(data.expiresAt), ...suggestionDetails(data) });
}
function suggestionDetails(data: Record<string, unknown>): Partial<TaskRiskSuggestionDetails> & Partial<Omit<DailyPlanningSuggestionDetails, 'priority' | 'dedupeKey'>> {
  if (data.type === 'daily_planning') {
    if (['taskId', 'deadline', 'taskRiskBasis'].some(name => Object.hasOwn(data, name))) invalid('每日邀请不能混入任务风险字段');
    return dailyPlanningDetails(data);
  }
  if (['localDate', 'dailyPlanningBasis'].some(name => Object.hasOwn(data, name))) invalid('每日邀请字段与建议类型不一致');
  return taskRiskDetails(data);
}
function dailyPlanningDetails(data: Record<string, unknown>): Partial<DailyPlanningSuggestionDetails> {
  if (!dailyFields.some(name => Object.hasOwn(data, name))) return {};
  if (dailyFields.some(name => !Object.hasOwn(data, name)) || data.priority !== 'information') invalid('每日邀请依据必须完整且优先级一致');
  const date = data.localDate;
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00.000Z`))
    || new Date(`${date}T00:00:00.000Z`).toISOString().slice(0, 10) !== date) invalid('每日邀请日期无效');
  const expiry = new Date(Date.parse(`${date}T00:00:00+08:00`) + 86400000).toISOString();
  if (data.topicKey !== 'daily-planning' || data.episodeKey !== date || data.dedupeKey !== `daily-planning:${date}` || data.expiresAt !== expiry) invalid('每日邀请日期、去重键或到期不一致');
  const basis = object(data.dailyPlanningBasis, ['source', 'timeZone', 'capturedAt', 'calendarRevision', 'unfinishedTaskCount', 'todayEventCount', 'nearDeadlineTaskCount']);
  if (basis.source !== 'desktop' || basis.timeZone !== 'Asia/Shanghai' || !Number.isSafeInteger(basis.calendarRevision)
    || Number(basis.calendarRevision) < 0) invalid('每日邀请来源或版本无效');
  for (const name of ['unfinishedTaskCount', 'todayEventCount', 'nearDeadlineTaskCount']) {
    const count = basis[name];
    if (count !== null && (!Number.isSafeInteger(count) || Number(count) < 0 || Number(count) > 1000)) invalid('每日邀请事实数量无效');
  }
  if ((basis.unfinishedTaskCount === null) !== (basis.nearDeadlineTaskCount === null)
    || (basis.unfinishedTaskCount !== null && Number(basis.nearDeadlineTaskCount) > Number(basis.unfinishedTaskCount))
    || ![basis.unfinishedTaskCount, basis.todayEventCount, basis.nearDeadlineTaskCount].some(count => typeof count === 'number' && count > 0)) invalid('每日邀请缺少规划价值依据');
  return { localDate: date, priority: 'information', dedupeKey: data.dedupeKey as string,
    dailyPlanningBasis: Object.freeze({ source: 'desktop', timeZone: 'Asia/Shanghai', capturedAt: validateSuggestionTimestamp(basis.capturedAt),
      calendarRevision: basis.calendarRevision as number, unfinishedTaskCount: basis.unfinishedTaskCount as number | null,
      todayEventCount: basis.todayEventCount as number | null, nearDeadlineTaskCount: basis.nearDeadlineTaskCount as number | null }) };
}
function taskRiskDetails(data: Record<string, unknown>): Partial<TaskRiskSuggestionDetails> {
  if (!riskFields.some(name => Object.hasOwn(data, name))) return {};
  if (data.type !== 'task_risk' || riskFields.some(name => !Object.hasOwn(data, name))) invalid('任务风险依据必须完整且类型一致');
  const taskId = text(data.taskId, 100), deadline = validateSuggestionTimestamp(data.deadline);
  let encodedId: string;
  try { encodedId = encodeURIComponent(taskId); } catch { return invalid('任务 ID 编码无效'); }
  if (taskId.trim() !== taskId || data.topicKey !== `task-risk:${encodedId}` || data.episodeKey !== deadline
    || data.dedupeKey !== `task-risk:${taskId}:${deadline}` || data.expiresAt !== deadline) invalid('任务风险身份、去重键或截止不一致');
  if (data.priority !== 'attention' && data.priority !== 'information') invalid('任务风险优先级无效');
  const basis = object(data.taskRiskBasis, ['source', 'timeZone', 'capturedAt', 'calendarRevision', 'taskRevision']);
  if (basis.source !== 'desktop' || basis.timeZone !== 'Asia/Shanghai'
    || !Number.isSafeInteger(basis.calendarRevision) || Number(basis.calendarRevision) < 0
    || !Number.isSafeInteger(basis.taskRevision) || Number(basis.taskRevision) < 0) invalid('任务风险版本依据无效');
  return { taskId, deadline, priority: data.priority, dedupeKey: data.dedupeKey as string,
    taskRiskBasis: Object.freeze({ source: 'desktop', timeZone: 'Asia/Shanghai', capturedAt: validateSuggestionTimestamp(basis.capturedAt),
      calendarRevision: basis.calendarRevision as number, taskRevision: basis.taskRevision as number }) };
}
export function validateUpdateSuggestion(value: unknown): UpdateSuggestionInput {
  const data = object(value, ['title', 'description']);
  if (!Object.keys(data).length) invalid('请指定要更新的建议文案');
  return Object.freeze({ ...(Object.hasOwn(data, 'title') ? { title: text(data.title, 120) } : {}),
    ...(Object.hasOwn(data, 'description') ? { description: text(data.description, 1200, true) } : {}) });
}
export function validateSuggestionStatusUpdate(value: unknown): SuggestionStatusUpdate {
  const data = object(value, ['status', 'snoozedUntil']), next = status(data.status);
  if (next === 'snoozed') return Object.freeze({ status: next, snoozedUntil: validateSuggestionTimestamp(data.snoozedUntil) });
  if (Object.hasOwn(data, 'snoozedUntil')) invalid('只有稍后提醒状态可以设置恢复时间');
  return Object.freeze({ status: next });
}
function snoozedUntil(value: unknown, recordStatus: SuggestionStatus): string | null {
  if (recordStatus === 'snoozed') return validateSuggestionTimestamp(value);
  if (value !== null) invalid('非稍后提醒状态不能保留恢复时间');
  return null;
}
export function validateSuggestion(value: unknown): Suggestion {
  const data = object(value, ['type', 'topicKey', 'episodeKey', 'id', 'title', 'description', 'status', 'createdAt', 'updatedAt', 'expiresAt', 'snoozedUntil', 'lastAction', ...riskFields, ...dailyFields]);
  const createdAt = validateSuggestionTimestamp(data.createdAt), updatedAt = validateSuggestionTimestamp(data.updatedAt);
  const expiresAt = validateSuggestionTimestamp(data.expiresAt), recordStatus = status(data.status);
  const until = snoozedUntil(data.snoozedUntil, recordStatus);
  const details = suggestionDetails(data);
  const lastAction = data.lastAction;
  if (lastAction !== undefined && lastAction !== 'accepted' && lastAction !== 'dismissed' && lastAction !== 'snoozed')
    invalid('建议操作记录无效');
  if (lastAction && recordStatus !== 'expired' && recordStatus !== lastAction
      && !(recordStatus === 'new' && lastAction === 'snoozed')) invalid('操作与建议状态不一致');
  if (updatedAt < createdAt || expiresAt <= createdAt || (until !== null && (until <= createdAt || until >= expiresAt))) invalid('建议时间关系无效');
  if (details.taskRiskBasis && details.taskRiskBasis.capturedAt > createdAt) invalid('任务风险依据不能晚于建议创建');
  if (details.dailyPlanningBasis && (details.dailyPlanningBasis.capturedAt > createdAt
    || new Date(Date.parse(createdAt) + 8 * 3600000).toISOString().slice(0, 10) !== details.localDate)) invalid('每日邀请依据或日期与创建时间不一致');
  return Object.freeze({ ...key(data), id: validateSuggestionId(data.id), title: text(data.title, 120),
    description: text(data.description, 1200, true), status: recordStatus, createdAt, updatedAt, expiresAt, snoozedUntil: until, ...(lastAction && { lastAction }), ...details });
}
function validateLedgerEntry(value: unknown): SuggestionLedgerEntry {
  const data = object(value, ['type', 'topicKey', 'episodeKey', 'suggestionId', 'status', 'lastActivityAt', 'snoozedUntil', 'deletedAt']);
  const recordStatus = status(data.status), lastActivityAt = validateSuggestionTimestamp(data.lastActivityAt);
  const deletedAt = data.deletedAt === null ? null : validateSuggestionTimestamp(data.deletedAt);
  if (deletedAt !== null && deletedAt < lastActivityAt) invalid('建议删除记录时间无效');
  return Object.freeze({ ...key(data), suggestionId: validateSuggestionId(data.suggestionId), status: recordStatus,
    lastActivityAt, snoozedUntil: snoozedUntil(data.snoozedUntil, recordStatus), deletedAt });
}
export function validateSuggestionVersion(value: unknown): SuggestionVersion {
  const data = object(value, ['generation', 'revision']);
  const generation = data.generation === null ? null : validateSuggestionId(data.generation);
  if (typeof data.revision !== 'number' || !Number.isSafeInteger(data.revision) || data.revision < 0
    || (generation === null ? data.revision !== 0 : data.revision === 0)) invalid('建议存储版本无效');
  return Object.freeze({ generation, revision: data.revision });
}
export function validateSuggestionWriteOptions(value: unknown, requireConfirmation = false): SuggestionWriteOptions {
  const data = object(value, ['expectedVersion', 'userConfirmed']);
  if (requireConfirmation && data.userConfirmed !== true) throw new SuggestionError('CONFIRMATION_REQUIRED', '此操作需要用户明确确认');
  if (Object.hasOwn(data, 'userConfirmed') && data.userConfirmed !== true) invalid('用户确认标记无效');
  return Object.freeze({ expectedVersion: validateSuggestionVersion(data.expectedVersion), ...(data.userConfirmed === true ? { userConfirmed: true } : {}) });
}
export function validateSuggestionQuery(value: unknown): SuggestionQuery {
  const data = object(value, ['type', 'status']);
  return Object.freeze({ ...(Object.hasOwn(data, 'type') ? { type: type(data.type) } : {}),
    ...(Object.hasOwn(data, 'status') ? { status: status(data.status) } : {}) });
}
export function emptySuggestionSnapshot(): SuggestionSnapshot {
  return Object.freeze({ schemaVersion: 1, generation: null, revision: 0, lastMutationAt: null, policy: defaultSuggestionPolicy(),
    suggestions: Object.freeze([]), ledger: Object.freeze([]) });
}
export function validateSuggestionSnapshot(value: unknown): SuggestionSnapshot {
  const data = object(value, ['schemaVersion', 'generation', 'revision', 'lastMutationAt', 'policy', 'suggestions', 'ledger']);
  if (data.schemaVersion !== 1 || !Array.isArray(data.suggestions) || !Array.isArray(data.ledger)
    || data.suggestions.length > MAX_SUGGESTIONS || data.ledger.length > MAX_SUGGESTION_LEDGER) invalid('建议快照格式、版本或数量无效');
  const version = validateSuggestionVersion({ generation: data.generation, revision: data.revision });
  const policy = validateSuggestionPolicy(data.policy);
  const lastMutationAt = data.lastMutationAt === null ? null : validateSuggestionTimestamp(data.lastMutationAt);
  const suggestions = Array.from(data.suggestions, validateSuggestion), ledger = Array.from(data.ledger, validateLedgerEntry);
  if (version.generation === null ? lastMutationAt !== null || suggestions.length || ledger.length
    || JSON.stringify(policy) !== JSON.stringify(defaultSuggestionPolicy()) : lastMutationAt === null) invalid('建议快照初始化状态无效');
  if (new Set(suggestions.map(record => record.id)).size !== suggestions.length
    || new Set(ledger.map(entry => entry.suggestionId)).size !== ledger.length
    || new Set(ledger.map(suggestionKeyToken)).size !== ledger.length) invalid('建议 ID 或去重记录重复');
  const byId = new Map(suggestions.map(record => [record.id, record]));
  for (const entry of ledger) {
    const record = byId.get(entry.suggestionId);
    if (entry.deletedAt !== null ? !!record : !record) invalid('建议与删除记录不一致');
    if (lastMutationAt === null || entry.lastActivityAt > lastMutationAt || (entry.deletedAt !== null && entry.deletedAt > lastMutationAt)) invalid('建议记录晚于快照时间');
    if (record && (suggestionKeyToken(record) !== suggestionKeyToken(entry) || record.status !== entry.status
      || record.snoozedUntil !== entry.snoozedUntil || record.updatedAt < entry.lastActivityAt)) invalid('建议与去重记录不一致');
  }
  for (const record of suggestions) {
    if (!ledger.some(entry => entry.suggestionId === record.id) || lastMutationAt === null || record.updatedAt > lastMutationAt) invalid('建议缺少可靠去重依据');
  }
  return Object.freeze({ schemaVersion: 1, ...version, lastMutationAt, policy,
    suggestions: Object.freeze(suggestions), ledger: Object.freeze(ledger) });
}
