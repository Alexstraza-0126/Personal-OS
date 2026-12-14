export type RestartReason = 'ai_request' | 'proposal_pending' | 'chat_draft' | 'editor_open' | 'unsaved_input' |
  'operation_busy' | 'save_failed' | 'renderer_unavailable' | 'supervisor_unavailable' | 'storage_error';
export type RestartState = {
  phase: 'idle' | 'checking' | 'waiting' | 'ready' | 'closing' | 'restarting';
  requestId: string | null;
  status: 'ready' | 'waiting';
  reasons: RestartReason[];
};
export type RestartProbe = { requestId: string; preserveChatDraft: boolean };
export type RestartReport = { requestId: string; status: 'ready' | 'waiting'; reasons: RestartReason[] };
export type DevRestartApi = {
  getState: () => Promise<RestartState>;
  request: (options?: { preserveChatDraft?: boolean }) => Promise<RestartState>;
  cancel: () => Promise<RestartState>;
  respond: (report: RestartReport) => Promise<RestartState>;
  onCheck: (callback: (probe: RestartProbe) => void) => () => void;
  onState: (callback: (state: RestartState) => void) => () => void;
};
export type RendererRestartSnapshot = {
  aiBusy: boolean;
  proposalPending: boolean;
  editorOpen: boolean;
  unsavedInput: boolean;
  operationBusy: boolean;
  loaded: boolean;
  saveFailed: boolean;
  chatDraft: string;
  queues: Promise<unknown>[];
};
