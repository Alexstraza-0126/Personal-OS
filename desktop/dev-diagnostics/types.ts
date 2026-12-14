import type { RestartState } from '../dev-restart/types';

export type RendererIdentity = { mode: 'dev' | 'prod'; version: string; sessionId: string; startedAt: string };
export type DiagnosticsExportInput = { renderer: RendererIdentity | null; hmr: HmrSnapshot; agentAvailable: boolean };
export type DiagnosticsExportResult = { status: 'saved' | 'cancelled' | 'busy' | 'failed' };

export type ServiceDiagnostics = {
  state: 'not_initialized' | 'ready' | 'unavailable' | 'paused' | 'error';
  enabled: boolean | null;
  bundle: 'prepared' | 'missing';
  loaded: boolean;
};
export type DiagnosticsSnapshot = {
  capturedAt: string;
  build: { mode: 'dev' | 'prod'; runtime: { version: string; fingerprint: string | null; capturedAt: string } };
  runtime: { mode: 'dev'; electron: 'running'; pid: number; version: string; nodeVersion: string; platform: string; startedAt: string; supervisorConnected: boolean };
  data: { mode: 'dev'; database: { path: string | null; identity: string | null; identityBasis: 'filesystem_file_id';
      source: 'isolated_workspace' | 'explicit_directory' | 'unknown'; schemaVersion: string | null };
    sqlite: 'open' | 'closed' | 'not_initialized' | 'paused' | 'error';
    lastSavedAt: string | null; lastSaveStatus: 'unobserved' | 'confirmed' | 'failed'; saveScope: 'current_process' };
  services: { memory: ServiceDiagnostics; proactive: ServiceDiagnostics };
  restart: { current: RestartState; lastRestartAt: string | null; lastReason: 'user_requested' | null; scope: 'launcher_session' };
};
export type DevDiagnosticsApi = {
  getSnapshot: () => Promise<DiagnosticsSnapshot>;
  exportSummary: (input: DiagnosticsExportInput) => Promise<DiagnosticsExportResult>;
  onChanged: (callback: () => void) => () => void;
};
export type HmrSnapshot = {
  vite: 'unavailable' | 'connecting' | 'connected' | 'disconnected';
  hmr: 'unavailable' | 'idle' | 'updating' | 'error' | 'reloading';
  updateCount: number;
  lastUpdatedAt: string | null;
};
