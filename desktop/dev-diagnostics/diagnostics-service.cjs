/* oxlint-disable typescript/no-require-imports */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const saveChannels = new Set(['qishi:state:save', 'qishi:agenda:commit', 'qishi:personal-tools:execute', 'qishi:personal-tools:import-backup',
  'qishi:course-import:apply', 'qishi:course-metadata:update', 'qishi:ai-config:save', 'qishi:ai-config:clear',
  'qishi:personal:assignment-task:create', 'qishi:personal:proposal:create', 'qishi:personal:proposal:update', 'qishi:personal:proposal:reject',
  'qishi:personal:proposal:apply', 'qishi:personal:activity', 'qishi:personal:plan:capture', 'qishi:personal:review:generate',
  ...['create', 'update', 'delete', 'disable', 'enabled'].map(name => `qishi:memory:${name}`),
  ...['check', 'refresh', 'policy', 'ignore', 'snooze', 'prepare'].map(name => `qishi:proactive:${name}`)]);

// Observe completion only. No business arguments/results/content are retained or exposed.
function createDiagnosticsService(deps) {
  const now = deps.now ?? (() => new Date().toISOString());
  const startedAt = now();
  const runtimeIdentity = deps.runtimeIdentity ?? { version: 'unknown', fingerprint: null, capturedAt: startedAt };
  let lastSavedAt = null, lastSaveStatus = 'unobserved';
  let database = { path: null, identity: null, identityBasis: 'filesystem_file_id', source: 'unknown', schemaVersion: null };
  function databaseDetails(store, connection) {
    // Reuse the last confirmed identity while closing; no SQL or filesystem reads during restart.
    if (connection !== 'open') return database;
    try {
      const file = store.db.prepare('PRAGMA database_list').all().find(row => row.name === 'main')?.file;
      if (!file) return database;
      const actualPath = fs.realpathSync(file), stat = fs.statSync(actualPath, { bigint: true });
      const normalize = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
      const source = deps.desktopDataDirectory && normalize(path.dirname(actualPath)) === normalize(fs.realpathSync(deps.desktopDataDirectory))
        ? 'isolated_workspace' : 'explicit_directory';
      const schema = store.db.prepare("SELECT value FROM metadata WHERE key='schema_version'").get()?.value;
      database = { path: actualPath,
        identity: stat.ino > 0n ? crypto.createHash('sha256').update(`${stat.dev}:${stat.ino}`).digest('hex').slice(0, 16) : null,
        identityBasis: 'filesystem_file_id', source, schemaVersion: typeof schema === 'string' && /^\d+$/.test(schema) ? schema : null };
    } catch { database = { path: null, identity: null, identityBasis: 'filesystem_file_id', source: 'unknown', schemaVersion: null }; }
    return database;
  }
  function record(result, failed) {
    if (result?.canceled) return;
    lastSaveStatus = failed || result?.ok === false || result?.result?.ok === false ? 'failed' : 'confirmed';
    if (lastSaveStatus === 'confirmed') lastSavedAt = now();
    try { deps.notify(); } catch { /* Diagnostics cannot affect a completed command. */ }
  }
  function observe(channel, promise) {
    if (!saveChannels.has(channel)) return;
    void promise.then(result => record(result, false), () => record(null, true)).catch(() => {});
  }
  function sqliteStatus(store, paused) {
    if (paused) return 'paused';
    if (!store) return 'not_initialized';
    if (!store.db) return 'closed';
    try { store.db.prepare('SELECT 1').get(); return 'open'; } catch { return 'error'; }
  }
  function serviceStatus(service, connection, kind) {
    if (!service) return { state: 'not_initialized', enabled: null };
    if (connection !== 'open') return { state: connection === 'paused' ? 'paused' : 'unavailable', enabled: null };
    try {
      // Existing getSnapshot methods are read-only; never invoke a lazy service factory.
      const snapshot = service.getSnapshot();
      const enabled = kind === 'memory' ? snapshot.enabled : snapshot.policy?.enabled;
      return { state: typeof enabled === 'boolean' ? 'ready' : 'error', enabled: typeof enabled === 'boolean' ? enabled : null };
    } catch { return { state: 'error', enabled: null }; }
  }
  function getSnapshot() {
    const paused = deps.paused(), store = deps.store(), connection = sqliteStatus(store, paused);
    const resources = deps.resources();
    const prepared = name => {
      try { return fs.existsSync(path.join(deps.runtimeDirectory, name)); } catch { return false; }
    };
    const lastRestartAt = deps.process.env.QISHI_DEV_LAST_RESTART_AT;
    const validRestart = deps.process.env.QISHI_DEV_LAST_RESTART_REASON === 'user_requested' &&
      typeof lastRestartAt === 'string' && Number.isFinite(Date.parse(lastRestartAt));
    return {
      capturedAt: now(), build: { mode: 'dev', runtime: runtimeIdentity },
      runtime: { mode: 'dev', electron: 'running', pid: deps.process.pid,
        version: deps.process.versions.electron ?? 'unknown', nodeVersion: deps.process.versions.node ?? 'unknown',
        platform: deps.process.platform ?? 'unknown', startedAt, supervisorConnected: deps.process.connected === true },
      data: { mode: 'dev', database: databaseDetails(store, connection), sqlite: connection, lastSavedAt, lastSaveStatus, saveScope: 'current_process' },
      services: {
        memory: { ...serviceStatus(resources.memory, connection, 'memory'), bundle: prepared('memory-core.cjs') ? 'prepared' : 'missing', loaded: resources.memoryLoaded },
        proactive: { ...serviceStatus(resources.proactive, connection, 'proactive'), bundle: prepared('proactive-core.cjs') ? 'prepared' : 'missing', loaded: resources.proactiveLoaded },
      },
      restart: { current: deps.restart(), lastRestartAt: validRestart ? new Date(lastRestartAt).toISOString() : null,
        lastReason: validRestart ? 'user_requested' : null, scope: 'launcher_session' },
    };
  }
  return { observe, getSnapshot };
}

module.exports = { createDiagnosticsService };
