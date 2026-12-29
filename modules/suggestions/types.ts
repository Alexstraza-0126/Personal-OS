export type SuggestionType = 'task_risk' | 'daily_planning' | 'goal_review';
export type SuggestionStatus = 'new' | 'dismissed' | 'snoozed' | 'accepted' | 'expired';
export type SuggestionKey = Readonly<{ type: SuggestionType; topicKey: string; episodeKey: string }>;
export type TaskRiskSuggestionBasis = Readonly<{
  source: 'desktop';
  timeZone: 'Asia/Shanghai';
  capturedAt: string;
  calendarRevision: number;
  taskRevision: number;
}>;
/** Optional as a group for backward-compatible generic E.7.1 records. */
export type TaskRiskSuggestionDetails = Readonly<{
  taskId: string;
  deadline: string;
  priority: 'attention' | 'information';
  dedupeKey: string;
  taskRiskBasis: TaskRiskSuggestionBasis;
}>;
export type DailyPlanningSuggestionBasis = Readonly<{
  source: 'desktop';
  timeZone: 'Asia/Shanghai';
  capturedAt: string;
  calendarRevision: number;
  unfinishedTaskCount: number | null;
  todayEventCount: number | null;
  nearDeadlineTaskCount: number | null;
}>;
export type DailyPlanningSuggestionDetails = Readonly<{
  localDate: string;
  priority: 'information';
  dedupeKey: string;
  dailyPlanningBasis: DailyPlanningSuggestionBasis;
}>;
type SuggestionDetails = Partial<TaskRiskSuggestionDetails>
  & Partial<Omit<DailyPlanningSuggestionDetails, 'priority' | 'dedupeKey'>>;
export type Suggestion = Readonly<SuggestionKey & {
  id: string;
  title: string;
  description: string;
  status: SuggestionStatus;
  lastAction?: 'accepted' | 'dismissed' | 'snoozed';
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  snoozedUntil: string | null;
} & SuggestionDetails>;
export type CreateSuggestionInput = Readonly<SuggestionKey & {
  title: string;
  description: string;
  expiresAt: string;
} & SuggestionDetails>;
export type UpdateSuggestionInput = Readonly<{ title?: string; description?: string }>;
export type SuggestionStatusUpdate =
  | Readonly<{ status: 'snoozed'; snoozedUntil: string }>
  | Readonly<{ status: Exclude<SuggestionStatus, 'snoozed'> }>;
export type SuggestionPolicy = Readonly<{
  enabled: boolean;
  scenarios: Readonly<Record<SuggestionType, boolean>>;
  cooldownMinutes: number;
}>;
export type SuggestionPolicyUpdate = Readonly<{
  enabled?: boolean;
  scenarios?: Readonly<Partial<Record<SuggestionType, boolean>>>;
  cooldownMinutes?: number;
}>;
/** Content deletion does not erase deduplication or user suppression. */
export type SuggestionLedgerEntry = Readonly<SuggestionKey & {
  suggestionId: string;
  status: SuggestionStatus;
  lastActivityAt: string;
  snoozedUntil: string | null;
  deletedAt: string | null;
}>;
export type SuggestionVersion = Readonly<{ generation: string | null; revision: number }>;
export type SuggestionSnapshot = Readonly<SuggestionVersion & {
  schemaVersion: 1;
  lastMutationAt: string | null;
  policy: SuggestionPolicy;
  suggestions: readonly Suggestion[];
  ledger: readonly SuggestionLedgerEntry[];
}>;
export type SuggestionWriteOptions = Readonly<{ expectedVersion: SuggestionVersion; userConfirmed?: true }>;
export type SuggestionUserWriteOptions = SuggestionWriteOptions & Readonly<{ userConfirmed: true }>;
export type SuggestionStore = Readonly<{
  read: () => SuggestionSnapshot;
  transact: (expected: SuggestionVersion, change: (current: SuggestionSnapshot) => SuggestionSnapshot) => SuggestionSnapshot;
}>;
export type SuggestionPolicyDecision =
  | Readonly<{ allowed: true }>
  | Readonly<{ allowed: false; reason: 'global_disabled' | 'scenario_disabled' | 'duplicate' | 'cooldown' | 'clock_rollback'; retryAt?: string }>;
export type SuggestionQuery = Readonly<{ type?: SuggestionType; status?: SuggestionStatus }>;
export type SuggestionServiceOptions = Readonly<{ now?: () => string; createId?: () => string }>;
export type SuggestionService = Readonly<{
  getSnapshot: () => SuggestionSnapshot;
  getPolicy: () => SuggestionPolicy;
  updatePolicy: (input: SuggestionPolicyUpdate, options: SuggestionUserWriteOptions) => SuggestionPolicy;
  checkSuggestion: (key: SuggestionKey) => SuggestionPolicyDecision;
  createSuggestion: (input: CreateSuggestionInput, options: SuggestionWriteOptions) => Suggestion;
  listSuggestions: (query?: SuggestionQuery) => readonly Suggestion[];
  listAvailableSuggestions: () => readonly Suggestion[];
  getSuggestion: (id: string) => Suggestion | null;
  updateSuggestion: (id: string, input: UpdateSuggestionInput, options: SuggestionUserWriteOptions) => Suggestion;
  updateSuggestionStatus: (id: string, input: SuggestionStatusUpdate, options: SuggestionWriteOptions) => Suggestion;
  archive: (cutoff: string, options: SuggestionUserWriteOptions) => SuggestionSnapshot;
  deleteSuggestion: (id: string, options: SuggestionUserWriteOptions) => void;
  expireSuggestions: (options: SuggestionWriteOptions) => number;
}>;
export type SuggestionErrorCode = 'INVALID_INPUT' | 'CONFIRMATION_REQUIRED' | 'NOT_FOUND' | 'INVALID_TRANSITION'
  | 'POLICY_DISABLED' | 'DUPLICATE_SUGGESTION' | 'COOLDOWN_ACTIVE' | 'CLOCK_ROLLBACK'
  | 'VERSION_CONFLICT' | 'CAPACITY_REACHED' | 'CORRUPT_STORAGE' | 'STORAGE_ERROR';
export class SuggestionError extends Error {
  constructor(public readonly code: SuggestionErrorCode, message: string) {
    super(message);
    this.name = 'SuggestionError';
  }
}
