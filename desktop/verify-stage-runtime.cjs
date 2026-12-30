const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { stageAgendaRuntime } = require('./stage-agenda-runtime.cjs');

const repoRoot = path.resolve(__dirname, '..');

function collectDesktopManifestRuntimeFiles() {
  const desktopPkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
  const files = [];
  for (const entry of desktopPkg.build.files) {
    if (typeof entry !== 'object' || !entry || !Array.isArray(entry.filter)) continue;
    if (entry.to !== 'modules' && !entry.to.startsWith('application/')) continue;
    for (const item of entry.filter) {
      files.push(`${entry.to}/${item}`);
    }
  }
  return files;
}

function collectRootManifestRuntimeFiles() {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  return rootPkg.build.files.filter(
    entry => typeof entry === 'string' && /^(modules|application)\//.test(entry),
  );
}

function copyDesktopFiles(targetDesktopDir) {
  const files = [
    'personal-os-store.cjs',
    'calendar-domain.mjs',
    'course-metadata.mjs',
    'task-domain.mjs',
    'course-import/domain.mjs',
    'knowledge-bridge.cjs',
  ];
  for (const file of files) {
    const dest = path.join(targetDesktopDir, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(__dirname, file), dest);
  }
}

void test('stageAgendaRuntime stages every module and workflow runtime file declared in package manifests', () => {
  const staged = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-stage-runtime-manifest-'));
  try {
    stageAgendaRuntime(staged);

    const desktopRuntimeFiles = collectDesktopManifestRuntimeFiles();
    assert.ok(desktopRuntimeFiles.length > 0, 'desktop/package.json must declare module/workflow runtime files');
    const moduleMainFiles = desktopRuntimeFiles.filter(file => /^modules\/[^/]+\/main\.cjs$/.test(file));
    assert.ok(moduleMainFiles.includes('modules/focus-review/main.cjs'));
    assert.ok(moduleMainFiles.includes('modules/knowledge/main.cjs'));

    const missingDesktopFiles = desktopRuntimeFiles.filter(file => !fs.existsSync(path.join(staged, file)));
    assert.deepEqual(
      missingDesktopFiles,
      [],
      `stageAgendaRuntime omitted files declared in desktop/package.json: ${missingDesktopFiles.join(', ')}`,
    );

    const rootRuntimeFiles = collectRootManifestRuntimeFiles();
    const missingRootFiles = rootRuntimeFiles.filter(file => !fs.existsSync(path.join(staged, file)));
    assert.deepEqual(
      missingRootFiles,
      [],
      `stageAgendaRuntime omitted files declared in package.json: ${missingRootFiles.join(', ')}`,
    );
  } finally {
    fs.rmSync(staged, { recursive: true, force: true });
  }
});

void test('isolated staged desktop copy loads personal-os-store.cjs and main-process module entrypoints cleanly', async () => {
  const staged = fs.mkdtempSync(path.join(os.tmpdir(), 'qishi-stage-runtime-load-'));
  let store = null;
  try {
    stageAgendaRuntime(staged);
    copyDesktopFiles(path.join(staged, 'desktop'));

    const { PersonalOsStore } = require(path.join(staged, 'desktop', 'personal-os-store.cjs'));
    const { registerManagedMaterials } = require(path.join(staged, 'modules', 'knowledge', 'main.cjs'));
    const { registerKnowledgeBridge } = require(path.join(staged, 'desktop', 'knowledge-bridge.cjs'));
    const { createAgendaOwner, wellnessBasis } = require(
      path.join(staged, 'application', 'workflows', 'main', 'agenda-owner.cjs'),
    );

    assert.equal(typeof PersonalOsStore, 'function');
    assert.equal(typeof registerManagedMaterials, 'function');
    assert.equal(typeof registerKnowledgeBridge, 'function');
    assert.equal(typeof createAgendaOwner, 'function');

    const dbPath = path.join(staged, 'profile', 'synthetic.sqlite');
    const legacyPath = path.join(staged, 'profile', 'missing-legacy.json');
    store = await new PersonalOsStore(dbPath).open(legacyPath, { courses: [] });

    // Exercise staged FocusReviewStore integration.
    const started = store.recordSession(
      { type: 'start', id: 'stage-focus-1' },
      new Date('2026-09-09T01:00:00Z'),
    );
    assert.equal(started.status, 'running');
    const finished = store.recordSession(
      { type: 'finish', sessionId: 'stage-focus-1' },
      new Date('2026-09-09T01:25:00Z'),
    );
    assert.equal(finished.status, 'completed');
    assert.equal(finished.activeSeconds, 1500);
    assert.deepEqual(store.listReviews(), []);

    // Exercise staged agenda-owner + nutrition/fitness main validators + training reconciliation.
    const generation = randomUUID();
    const owner = createAgendaOwner(generation);
    const seedState = store.readState();
    const trainingEvent = {
      id: 'stage-evt-1',
      title: '健身 · 核心训练',
      date: '2026-09-09',
      startTime: '18:00',
      endTime: '18:45',
      note: '',
    };
    const workout = {
      id: 'stage-wk-1',
      title: '核心训练',
      date: '2026-09-09',
      startTime: '18:00',
      duration: 45,
      status: 'planned',
      scheduleEventId: 'stage-evt-1',
    };
    owner.execute(
      store,
      {
        scope: 'training',
        patch: { events: [trainingEvent], workouts: [workout], health: { version: 1, advice: [] } },
        id: randomUUID(),
        generation,
        issuedAt: Date.now(),
        expectedCalendarRevision: store.getRevision(),
        baseWellness: wellnessBasis(seedState),
        baseTasks: seedState.tasks,
        baseReviews: seedState.reviews ?? [],
      },
      patch => patch,
    );

    const movedState = store.savePatch({
      events: [{ ...trainingEvent, startTime: '19:00', endTime: '19:45' }],
    });
    assert.equal(movedState.workouts[0].startTime, '19:00');
    assert.equal(movedState.workouts[0].duration, 45);

    const afterMove = store.readState();
    owner.execute(
      store,
      {
        scope: 'nutrition',
        patch: {
          meals: [
            {
              id: 'stage-meal-1',
              date: '2026-09-09',
              meal: '午餐',
              foods: '米饭、鸡胸肉',
              calories: 620,
              protein: 45,
              carbs: 72,
              fat: 14,
            },
          ],
        },
        id: randomUUID(),
        generation,
        issuedAt: Date.now(),
        expectedCalendarRevision: store.getRevision(),
        baseWellness: wellnessBasis(afterMove),
        baseTasks: afterMove.tasks,
        baseReviews: afterMove.reviews ?? [],
      },
      patch => patch,
    );
    assert.equal(store.readState().meals.length, 1);
  } finally {
    store?.close();
    fs.rmSync(staged, { recursive: true, force: true });
  }
});
