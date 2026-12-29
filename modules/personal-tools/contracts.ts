import type { Clock } from '../../shared/time/clock';

export type ImportantDate = { id: string; title: string; date: string; note: string; annual: boolean };
export type PickerList = { id: string; title: string; options: string[] };
export type ToolsKey = 'milestones' | 'picker';
export type ToolsValues = { milestones: ImportantDate[]; picker: PickerList[] };
export type ToolsSnapshot = {
  generation: string;
  seq: number;
  ownedKeys: ToolsKey[];
  revisions: Record<ToolsKey, string>;
  values: ToolsValues;
};
export type MilestoneDraft = Omit<ImportantDate, 'id'>;
export type ToolsCommand =
  | { type: 'saveMilestone'; id?: string; draft: MilestoneDraft }
  | { type: 'deleteMilestone'; id: string }
  | { type: 'createPicker'; title: string }
  | { type: 'renamePicker'; id: string; title: string }
  | { type: 'deletePicker'; id: string }
  | { type: 'addOption' | 'removeOption'; id: string; option: string }
  | { type: 'resetPickers' }
  | { type: 'setDrawOptions'; id?: string; options: string[] }
  | { type: 'importTools'; values: Partial<ToolsValues> };
export type ToolsRequest = {
  commandId: string;
  generation: string;
  revisions: Partial<Record<ToolsKey, string>>;
  command: ToolsCommand;
};
export type ToolsError = {
  code: 'INVALID_INPUT' | 'NOT_FOUND' | 'VERSION_CONFLICT' | 'OWNER_CHANGED' | 'COMMAND_ID_REUSED' | 'STORAGE_ERROR' | 'OUTCOME_UNKNOWN';
  message: string;
  requestId: string;
  retryAction: 'edit' | 'refresh' | 'verify' | 'retry';
};
export type ToolsResult = { ok: true; snapshot: ToolsSnapshot } | { ok: false; error: ToolsError };
export type ToolsChange = { generation: string; seq: number; keys: ToolsKey[] };
export type ToolsPort = {
  read: () => Promise<ToolsSnapshot>;
  execute: (request: ToolsRequest) => Promise<ToolsResult>;
  subscribe?: (listener: (event: ToolsChange) => void) => () => void;
};
export type ToolsModel = {
  values: ToolsValues;
  ready: boolean;
  send: (command: ToolsCommand, basis?: ToolsSnapshot) => Promise<ToolsSnapshot>;
  snapshot: ToolsSnapshot | null;
  refresh: () => Promise<ToolsSnapshot>;
};
export type CountdownTask = Readonly<{ id: string; title: string; status: string; dueAt?: string | null; priority?: string; courseName?: string; project?: string; scheduledEventId?: string; knowledgeSource?: Readonly<{ courseName: string | null }> }>;
export type CountdownEvent = Readonly<{ id: string; title: string; date?: string; startTime?: string; week?: number; day?: number; completed?: boolean; taskId?: string; important?: boolean }>;
export type CountdownItem = Readonly<{ key: string; id: string; kind: 'task' | 'event' | 'milestone'; title: string; date: string; time?: string; days: number; source: string; high: boolean }>;

export type ImportantDatesSnapshot = Readonly<{
  tasks: readonly CountdownTask[];
  events: readonly CountdownEvent[];
  milestones: readonly Readonly<Pick<ImportantDate, 'id' | 'title' | 'date' | 'annual'>>[];
}>;

// Identity stays stable between changes. A live source returns its unsubscribe function.
export type ImportantDatesReader = Readonly<{
  getSnapshot: () => ImportantDatesSnapshot;
  subscribe?: (listener: () => void) => () => void;
}>;

export type ImportantDatesProps = Readonly<{
  source: ImportantDatesReader;
  clock: Clock;
  onOpen: (item: CountdownItem) => void;
  onManage: () => void;
}>;
