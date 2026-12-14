/* oxlint-disable typescript/no-require-imports */
// Construct every line from bounded, allowlisted scalars. Never serialize a snapshot,
// an error, a path, or arbitrary renderer text, even if new fields appear later.
const oneOf = (value, allowed) => allowed.includes(value) ? value : 'unknown';
const version = value => typeof value === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(value) ? value : 'unknown';
const identity = value => typeof value === 'string' && /^[a-f0-9]{16}$/.test(value) ? value : 'unknown';
const flag = value => value === true ? 'yes' : value === false ? 'no' : 'unknown';
const timestamp = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value))
  ? new Date(value).toISOString() : 'unobserved';
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 'unknown';

function formatDiagnosticSummary(snapshot, input) {
  const s = snapshot ?? {}, build = s.build ?? {}, runtime = s.runtime ?? {}, data = s.data ?? {};
  const restart = s.restart ?? {}, renderer = input?.renderer ?? {}, hmr = input?.hmr ?? {};
  const rows = [
    '# Personal OS — Developer Diagnostic Summary', '', 'Schema: 1',
    `Captured at (UTC): ${timestamp(s.capturedAt)}`, '', '## Build',
    `Mode: ${oneOf(build.mode, ['dev', 'prod'])}`,
    `Renderer version: ${version(renderer.version)}`,
    `Renderer mode: ${oneOf(renderer.mode, ['dev', 'prod'])}`,
    `Renderer Vite session: ${identity(renderer.sessionId)}`,
    `Renderer session started (UTC): ${timestamp(renderer.startedAt)}`,
    `Runtime version: ${version(build.runtime?.version)}`,
    `Runtime startup fingerprint (SHA-256 prefix): ${identity(build.runtime?.fingerprint)}`,
    `Runtime identity captured (UTC): ${timestamp(build.runtime?.capturedAt)}`, '', '## Runtime',
    `Electron: ${version(runtime.version)}`, `Node: ${version(runtime.nodeVersion)}`,
    `Platform: ${oneOf(runtime.platform, ['win32', 'darwin', 'linux', 'freebsd', 'openbsd', 'aix', 'sunos', 'android'])}`,
    `Supervisor connected: ${flag(runtime.supervisorConnected)}`,
    `Vite: ${oneOf(hmr.vite, ['unavailable', 'connecting', 'connected', 'disconnected'])}`,
    `HMR: ${oneOf(hmr.hmr, ['unavailable', 'idle', 'updating', 'error', 'reloading'])}`,
    `HMR update count: ${count(hmr.updateCount)}`, `Last HMR update (UTC): ${timestamp(hmr.lastUpdatedAt)}`, '', '## Data',
    `Database mode: ${oneOf(data.mode, ['dev', 'prod'])}`,
    `Storage: ${oneOf(data.database?.source, ['isolated_workspace', 'explicit_directory', 'unknown'])} (path omitted)`,
    `Database file identity: ${identity(data.database?.identity)}`,
    `SQLite: ${oneOf(data.sqlite, ['open', 'closed', 'not_initialized', 'paused', 'error'])}`,
    `Last save confirmed (UTC): ${timestamp(data.lastSavedAt)}`,
    `Last save status: ${oneOf(data.lastSaveStatus, ['unobserved', 'confirmed', 'failed'])}`, '', '## Modules',
    `Planning Agent renderer module available: ${flag(input?.agentAvailable)}`,
  ];
  for (const name of ['memory', 'proactive']) {
    const service = s.services?.[name] ?? {};
    rows.push(`${name} state: ${oneOf(service.state, ['not_initialized', 'ready', 'unavailable', 'paused', 'error'])}`,
      `${name} enabled: ${flag(service.enabled)}`, `${name} bundle: ${oneOf(service.bundle, ['prepared', 'missing'])}`,
      `${name} loaded: ${flag(service.loaded)}`);
  }
  rows.push('', '## Restart', `State: ${oneOf(restart.current?.phase, ['idle', 'checking', 'waiting', 'ready', 'closing', 'restarting'])}`,
    `Last reason: ${oneOf(restart.lastReason, ['user_requested'])}`, `Last restart (UTC): ${timestamp(restart.lastRestartAt)}`,
    '', '## Scope & privacy',
    'Renderer identity labels a Vite session, not a source revision after HMR. HMR values and Agent availability are renderer observations.',
    'Runtime fingerprint labels startup files (main, preload, store, calendar domain, Memory and Proactive bundles), not a signature or execution-success guarantee.',
    'Save observations cover this process; restart metadata covers this launcher session. Uninitialized services remain uninitialized.',
    'No calendar/task/chat/memory contents, user paths, credentials, raw errors or environment variables are included.',
    'Generated locally on explicit request. No upload, repair, cleanup or migration.', '');
  return rows.join('\n');
}

function createDiagnosticExporter({ getSnapshot, showSaveDialog, writeFile, run, paused }) {
  let busy = false;
  return async (owner, input) => {
    if (busy || paused()) return { status: 'busy' };
    busy = true;
    try {
      return await run(async () => {
        const report = formatDiagnosticSummary(getSnapshot(), input);
        const result = await showSaveDialog(owner, { title: '导出诊断摘要', defaultPath: 'Personal-OS-diagnostics.md',
          filters: [{ name: 'Markdown 诊断摘要', extensions: ['md'] }], properties: ['showOverwriteConfirmation'] });
        if (result.canceled || !result.filePath) return { status: 'cancelled' };
        await writeFile(result.filePath, report, 'utf8');
        return { status: 'saved' }; // Never send the selected path back to renderer.
      });
    } catch { return { status: 'failed' }; } // OS errors may contain user paths.
    finally { busy = false; }
  };
}

module.exports = { formatDiagnosticSummary, createDiagnosticExporter };
