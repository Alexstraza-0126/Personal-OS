/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const ts = require('typescript');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const {
  normalizeTaskKnowledgeSource,
  assignmentTaskKey,
} = require('./task-domain.mjs');
const cache = new Map();
function load(filename) {
  if (cache.has(filename)) return cache.get(filename).exports;
  const loaded = { exports: {} };
  cache.set(filename, loaded);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  vm.runInThisContext(`(function(exports,require,module){${source}\n})`, {
    filename,
  })(
    loaded.exports,
    (name) => {
      if (!name.startsWith('.')) return require(name);
      const full = path.resolve(path.dirname(filename), name);
      return path.extname(full) ? require(full) : load(`${full}.ts`);
    },
    loaded,
  );
  return loaded.exports;
}
const { runPlanningAgent, createDesktopContextReader } = load(
  path.resolve(__dirname, '../lib/agent/index.ts'),
);
const clock = '2030-01-01T10:00:00+08:00';

void (async () => {
  const runtime = path.resolve(__dirname, '../work/knowledge-task-runtime');
  const { buildKnowledgeRuntime } = await import('./knowledge-build.mjs');
  await buildKnowledgeRuntime(runtime);
  const { KnowledgeManager } = require(
    path.join(runtime, 'knowledge-core.cjs'),
  );
  async function fixture(run) {
    const workspace = path.resolve(__dirname, '../work/knowledge-task-tests');
    fs.mkdirSync(workspace, { recursive: true });
    const root = fs.mkdtempSync(path.join(workspace, 'fixture-')),
      data = path.join(root, 'data'),
      source = path.join(root, '星光场与磁性物理');
    fs.mkdirSync(data);
    fs.mkdirSync(source);
    const filename = '磁畴课件.pdf',
      filePath = path.join(source, filename),
      body =
        'Chapter 1 Homework\n1. Explain domains\n2. Calculate energy\fChapter 2 Homework\n1. Compare materials';
    fs.writeFileSync(filePath, body);
    const course = {
      id: 'magnetism',
      name: '星光场与磁性物理',
      code: 'EM101',
      teacher: '教师',
      day: 1,
      row: 1,
      span: 1,
      time: '08:30–10:05',
      activeWeeks: [1],
      location: '教室',
      weeks: '第1周',
      tone: 'blue',
    };
    const legacy = {
      id: 'legacy',
      title: '旧任务',
      source: '个人任务',
      note: '旧记录',
      status: 'in_progress',
      createdAt: clock,
    };
    fs.writeFileSync(
      path.join(data, 'qishi-state.json'),
      JSON.stringify({ courses: [course], tasks: [legacy], events: [] }),
    );
    const handlers = new Map(),
      stores = [];
    let manager,
      bridgeOptions,
      aiCalls = 0;
    const frame = { url: 'file:///fixture/index.html' },
      sender = { mainFrame: frame, getURL: () => frame.url },
      event = { sender, senderFrame: frame };
    const owner = {
      isDestroyed: () => false,
      webContents: { mainFrame: frame, getURL: () => frame.url },
    };
    const forbidden = () => {
      aiCalls++;
      throw new Error('No AI permitted');
    };
    function boot() {
      class TrackedStore extends PersonalOsStore {
        constructor(...args) {
          super(...args);
          stores.push(this);
        }
      }
      const electron = {
        app: {
          getPath: () => data,
          requestSingleInstanceLock: () => false,
          quit() {},
          isPackaged: false,
        },
        ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
        BrowserWindow: {
          fromWebContents: (value) => (value === sender ? owner : null),
        },
        safeStorage: { isEncryptionAvailable: () => false },
      };
      const facade = {
        prepareAssignmentTask: (id) => manager.prepareAssignmentTask(id),
        withAssignmentTaskSource: (source, commit) =>
          manager.withAssignmentTaskSource(source, commit),
        resolveAssignmentTask: (source) =>
          manager.resolveAssignmentTask(source),
        openAssignmentTask: async (source) => ({
          ...(await manager.resolveAssignmentTask(source)),
          opened: false,
          pageJumpSupported: false,
        }),
        isInitialized: () => false,
      };
      vm.runInNewContext(
        fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'),
        {
          require: (name) =>
            name === 'electron'
              ? electron
              : name === './personal-os-store.cjs'
                ? { PersonalOsStore: TrackedStore }
                : name === './knowledge-bridge.cjs'
                  ? {
                      registerKnowledgeBridge: (options) => {
                        bridgeOptions = options;
                        return facade;
                      },
                    }
                  : require(name),
          __dirname,
          process,
          Buffer,
          URL,
          AbortController,
          structuredClone,
          setTimeout,
          clearTimeout,
        },
      );
      manager = new KnowledgeManager(path.join(data, 'qishi-knowledge.sqlite'), {
        getCourses: () => bridgeOptions.getCourses(),
        searchWorkerPath: path.join(runtime, 'knowledge-search-worker.cjs'),
        documentAnalyzer: {
          getIdentity: forbidden,
          analyzeDocument: forbidden,
        },
        classificationProvider: { getProfile: forbidden, classify: forbidden },
        executeDocument: async (file) => {
          const pages = fs
            .readFileSync(file.locations[0].path, 'utf8')
            .split('\f')
            .map((text, index) => ({ pageNumber: index + 1, text }));
          return {
            fileHash: file.hash,
            parserType: 'pdf',
            title: '课件',
            status: 'completed',
            pageCount: pages.length,
            pages,
          };
        },
      });
    }
    boot();
    const call = async (name, ...args) =>
      handlers.get(`qishi:${name}`)(event, ...args);
    await call('state:load');
    let folder, file, documentId;
    try {
      folder = await manager.addFolder(source);
      await manager.scanFolder(folder.id, { recognize: true });
      await manager.whenIdle();
      file = manager.listFiles().files[0];
      documentId = `document_${file.hash}`;
    } catch (error) {
      await manager.close();
      stores.forEach((store) => store.close());
      assert.equal(path.dirname(path.resolve(root)), workspace);
      fs.rmSync(root, { recursive: true, force: true });
      throw error;
    }
    const ctx = {
      root,
      data,
      source,
      filePath,
      body,
      file,
      folder,
      documentId,
      course,
      legacy,
      event,
      get manager() {
        return manager;
      },
      get store() {
        return stores.at(-1);
      },
      call,
      async confirmed(index = 0) {
        const section = manager.getAssignmentSections(documentId)[index];
        await manager.reviewAssignmentSection(section.id, 'confirmed');
        return section;
      },
      prepare: (id) => call('personal:assignment-task:prepare', id),
      create: async (prepared, extra = {}) =>
        call('personal:assignment-task:create', {
          source: prepared.source,
          draft: {
            title: prepared.draft.title,
            note: prepared.draft.note,
            dueAt: null,
            priority: 'normal',
          },
          allowDuplicate: false,
          ...(extra.allowDuplicate === true ? {
            commandId: require('node:crypto').randomUUID(), issuedAt: Date.now(), profileGeneration: (await call('state:load')).profileGeneration,
          } : {}),
          ...extra,
        }),
      state: () => call('state:load'),
      resolve: (id) => call('personal:assignment-task:resolve', id),
      sql(run) {
        const db = new DatabaseSync(path.join(data, 'qishi-knowledge.sqlite'));
        try {
          return run(db);
        } finally {
          db.close();
        }
      },
      async restart(offline) {
        await manager.close();
        stores.forEach((store) => store.close());
        handlers.clear();
        if (offline) await offline(data);
        boot();
        await call('state:load');
      },
      async unauthorized() {
        const original = event.senderFrame;
        event.senderFrame = { url: 'https://outside.invalid' };
        try {
          await assert.rejects(
            call(
              'personal:assignment-task:prepare',
              manager.getAssignmentSections(documentId)[0].id,
            ),
            /当前应用主页面/,
          );
        } finally {
          event.senderFrame = original;
        }
      },
    };
    try {
      await run(ctx);
      assert.equal(aiCalls, 0);
    } finally {
      await manager.close();
      stores.forEach((store) => store.close());
      assert.equal(path.dirname(path.resolve(root)), workspace);
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
  void test('scan and deterministic recognition never create tasks/events; candidates require confirmation', () =>
    fixture(async (ctx) => {
      assert.equal(ctx.manager.getAssignmentSections(ctx.documentId).length, 2);
      assert.deepEqual((await ctx.state()).tasks, [ctx.legacy]);
      assert.equal((await ctx.state()).events.length, 0);
      await assert.rejects(
        ctx.prepare(ctx.manager.getAssignmentSections(ctx.documentId)[0].id),
        /先确认/,
      );
    }));
  void test('confirmed assignment prepares existing course, original file, pages and Citation without business writes', () =>
    fixture(async (ctx) => {
      const section = await ctx.confirmed(),
        prepared = await ctx.prepare(section.id);
      assert.equal(prepared.source.fileHash, ctx.file.hash);
      assert.equal(prepared.source.sectionId, section.id);
      assert.equal(prepared.source.courseId, ctx.course.id);
      assert.equal(prepared.draft.courseKey, 'EM101');
      assert.equal(prepared.draft.dueAt, null);
      assert.match(
        prepared.draft.title,
        /星光场与磁性物理.*磁畴课件.pdf.*第1页/,
      );
      assert(prepared.source.citationId);
      assert.equal((await ctx.state()).tasks.length, 1);
      assert.equal(ctx.store.listProposals().length, 0);
      assert(
        !Object.keys(prepared.source).some((key) =>
          /path|text|content/i.test(key),
        ),
      );
    }));
  void test('cancelling editable confirmation has no task or calendar write, including after restart', () =>
    fixture(async (ctx) => {
      const section = await ctx.confirmed();
      await ctx.prepare(section.id);
      const before = await ctx.state();
      await ctx.restart();
      const after = await ctx.state();
      assert.deepEqual(after.tasks, before.tasks);
      assert.deepEqual(after.events, before.events);
    }));
  void test('explicit edited confirmation creates a pending task with course and source, no calendar', () =>
    fixture(async (ctx) => {
      const section = await ctx.confirmed(),
        prepared = await ctx.prepare(section.id);
      const saved = await ctx.create(prepared, {
        draft: {
          title: '我的磁性作业',
          note: '只做指定区域',
          dueAt: '2030-01-05T23:59:59+08:00',
          priority: 'high',
        },
      });
      assert.equal(saved.created, true);
      assert.equal(saved.task.status, 'inbox');
      assert.equal(saved.task.title, '我的磁性作业');
      assert.equal(saved.task.note, '只做指定区域');
      assert.equal(saved.task.dueAt, '2030-01-05T15:59:59.000Z');
      assert.equal(saved.task.courseKey, 'EM101');
      assert.equal(saved.task.knowledgeSource.sectionId, section.id);
      assert.equal((await ctx.state()).events.length, 0);
      assert.deepEqual((await ctx.state()).tasks[0], ctx.legacy);
    }));
  void test('same region including concurrent clicks returns existing task without duplicate or overwrite', () =>
    fixture(async (ctx) => {
      const prepared = await ctx.prepare((await ctx.confirmed()).id);
      const results = await Promise.all([
        ctx.create(prepared),
        ctx.create(prepared),
      ]);
      assert.deepEqual(
        results.map((item) => item.created),
        [true, false],
      );
      assert.equal(results[0].task.id, results[1].task.id);
      assert.equal((await ctx.state()).tasks.length, 2);
      const next = await ctx.prepare(prepared.source.sectionId);
      assert.equal(next.existingTasks[0].id, results[0].task.id);
    }));
  void test('different regions in the same PDF create different tasks', () =>
    fixture(async (ctx) => {
      const first = await ctx.prepare((await ctx.confirmed(0)).id),
        second = await ctx.prepare((await ctx.confirmed(1)).id);
      assert.equal(first.source.fileHash, second.source.fileHash);
      assert.notEqual(
        assignmentTaskKey(first.source),
        assignmentTaskKey(second.source),
      );
      assert.notEqual(
        (await ctx.create(first)).task.id,
        (await ctx.create(second)).task.id,
      );
      assert.equal((await ctx.state()).tasks.length, 3);
    }));
  void test('explicit independent-repeat choice permits another task while default remains deduplicated', () =>
    fixture(async (ctx) => {
      const prepared = await ctx.prepare((await ctx.confirmed()).id);
      const first = await ctx.create(prepared),
        again = await ctx.create(prepared, { allowDuplicate: true });
      assert.equal(again.created, true);
      assert.notEqual(first.task.id, again.task.id);
      assert.equal((await ctx.state()).tasks.length, 3);
    }));
  void test('file move/rename keeps source identity and resolves latest hash location', () =>
    fixture(async (ctx) => {
      const prepared = await ctx.prepare((await ctx.confirmed()).id),
        saved = await ctx.create(prepared),
        moved = path.join(ctx.source, '移动后的课件.pdf');
      fs.renameSync(ctx.filePath, moved);
      await ctx.manager.scanFolder(ctx.folder.id);
      const resolved = await ctx.resolve(saved.task.id);
      assert.equal(resolved.valid, true);
      assert.equal(resolved.file.path, moved);
      assert.equal(resolved.file.filename, '移动后的课件.pdf');
      assert.equal(resolved.pageStart, 1);
      assert.equal(fs.readFileSync(moved, 'utf8'), ctx.body);
    }));
  void test('lost replies require fact checks across restarts and restored profiles', () =>
    fixture(async ctx => {
      const { backupProfile, restoreProfile } = require('../tooling/profile-maintenance.cjs');
      const { recheckAssignment } = load(path.resolve(__dirname, '../modules/knowledge/components/recheck-assignment.ts'));
      const section = await ctx.confirmed();
      const first = await ctx.prepare(section.id);
      const key = assignmentTaskKey(first.source);
      const read = () => recheckAssignment({ prepare: ctx.prepare }, section.id, first);
      // Interruption between Knowledge confirmation and the personal write.
      await ctx.restart();
      assert.equal((await read()).existingTasks.length, 0);
      const request = {
        source: first.source, draft: { title: '合成编辑标题', note: '保留草稿' }, allowDuplicate: false,
        commandId: require('node:crypto').randomUUID(), issuedAt: Date.now(), profileGeneration: (await ctx.state()).profileGeneration,
      };
      const send = value => ctx.call('personal:assignment-task:create', value);
      const loseReply = async value => { await send(value); throw new Error('reply dropped'); };
      await assert.rejects(loseReply(request), /reply dropped/);
      const checked = await read();
      assert.equal(checked.existingTasks.length, 1);
      const saved = checked.existingTasks[0];
      assert.equal(saved.title, request.draft.title);
      assert.equal(request.draft.note, '保留草稿');
      assert.equal((await send(request)).task.id, saved.id);
      await assert.rejects(recheckAssignment({ prepare: async () => ({
        ...checked, source: { ...checked.source, sectionFingerprint: 'different' },
      }) }, section.id, first), /来源已变化/);
      const duplicate = { ...request, allowDuplicate: true, commandId: require('node:crypto').randomUUID() };
      await assert.rejects(loseReply(duplicate), /reply dropped/);
      const pair = await read();
      assert.equal(pair.existingTasks.length, 2);
      assert.equal(new Set(pair.existingTasks.map(task => task.id)).size, 2);
      await ctx.restart();
      await assert.rejects(send(duplicate), /档案代次/);
      await assert.rejects(send({ ...duplicate, profileGeneration: (await ctx.state()).profileGeneration,
        issuedAt: Date.now() - 600001 }), /过期/);
      assert.equal((await read()).existingTasks.length, 2);

      const material = path.join(ctx.data, 'course-materials', 'test', 'synthetic.txt');
      fs.mkdirSync(path.dirname(material), { recursive: true });
      fs.writeFileSync(material, 'managed assignment');
      ctx.store.savePatch({ materials: [{ id: 'm1', name: 'synthetic.txt', courseId: 'test', storedPath: material }] });
      const bundle = path.join(ctx.root, 'offline-copy');
      await ctx.restart(async profile => {
        const manifest = await backupProfile(profile, bundle);
        assert.deepEqual(manifest.databases.map(row => row.version), [5, 8]);
        const { previous } = await restoreProfile(bundle, profile, { replace: true });
        assert.equal(fs.readFileSync(path.join(previous, 'course-materials', 'test', 'synthetic.txt'), 'utf8'), 'managed assignment');
      });
      const state = await ctx.state();
      assert.equal(state.materials[0].id, 'm1');
      assert.equal(fs.readFileSync(state.materials[0].storedPath, 'utf8'), 'managed assignment');
      assert.deepEqual((await read()).existingTasks.map(task => task.id).sort(), pair.existingTasks.map(task => task.id).sort());
      for (const task of state.tasks.filter(item => item.knowledgeSource)) {
        assert.equal(assignmentTaskKey(task.knowledgeSource), key);
        assert.equal((await ctx.resolve(task.id)).valid, true);
      }
      assert.equal(fs.readFileSync(ctx.filePath, 'utf8'), ctx.body);
      await ctx.restart(async profile => {
        await assert.rejects(restoreProfile(bundle, profile, {
          replace: true, publish: async () => { throw new Error('publication failed'); },
        }), /publication failed/);
      });
      assert.equal((await read()).existingTasks.length, 2);
      assert.equal((await ctx.resolve(saved.id)).valid, true);
      assert.equal(fs.readFileSync(material, 'utf8'), 'managed assignment');
    }));
  void test('replayed explicit duplicate confirmation returns its original Task and rejects edited or expired commands', () =>
    fixture(async (ctx) => {
      const prepared = await ctx.prepare((await ctx.confirmed()).id);
      const current = await ctx.state();
      const request = {
        source: prepared.source, draft: { title: '确认一次' }, allowDuplicate: true,
        commandId: require('node:crypto').randomUUID(), issuedAt: Date.now(), profileGeneration: current.profileGeneration,
      };
      const results = await Promise.all([ctx.call('personal:assignment-task:create', request), ctx.call('personal:assignment-task:create', request)]);
      assert.equal(results[0].task.id, results[1].task.id);
      assert.equal((await ctx.state()).tasks.length, current.tasks.length + 1);
      await assert.rejects(ctx.call('personal:assignment-task:create', { ...request, draft: { title: '换内容' } }), /同一确认编号/);
      await assert.rejects(ctx.call('personal:assignment-task:create', { ...request, issuedAt: Date.now() - 600001 }), /过期/);
      await ctx.restart();
      await assert.rejects(ctx.call('personal:assignment-task:create', request), /档案代次/);
      assert.equal((await ctx.state()).tasks.length, current.tasks.length + 1);
    }));
  void test('modified original invalidates source before scan and blocks confirmation without removing task', () =>
    fixture(async (ctx) => {
      const prepared = await ctx.prepare((await ctx.confirmed()).id),
        saved = await ctx.create(prepared);
      fs.appendFileSync(ctx.filePath, '\nChanged');
      const resolved = await ctx.resolve(saved.task.id);
      assert.equal(resolved.valid, false);
      assert.equal(resolved.status, 'invalid_file_changed');
      assert.equal(resolved.file, null);
      assert.equal(resolved.pageStart, null);
      await assert.rejects(
        ctx.create(prepared, { allowDuplicate: true }),
        /变化|匹配|修改/,
      );
      assert.equal((await ctx.state()).tasks.length, 2);
    }));
  void test('deletion and rescan preserve task but make source unavailable', () =>
    fixture(async (ctx) => {
      const prepared = await ctx.prepare((await ctx.confirmed()).id),
        saved = await ctx.create(prepared);
      fs.unlinkSync(ctx.filePath);
      await ctx.manager.scanFolder(ctx.folder.id);
      const resolved = await ctx.resolve(saved.task.id);
      assert.equal(resolved.valid, false);
      assert.equal(resolved.pageEnd, null);
      assert.equal((await ctx.state()).tasks.length, 2);
    }));
  void test('rejecting section between prepare/confirm prevents writes; rejecting after create invalidates source', () =>
    fixture(async (ctx) => {
      const section = await ctx.confirmed(),
        prepared = await ctx.prepare(section.id);
      await ctx.manager.reviewAssignmentSection(section.id, 'rejected');
      await assert.rejects(ctx.create(prepared), /忽略/);
      assert.equal((await ctx.state()).tasks.length, 1);
      await ctx.manager.reviewAssignmentSection(section.id, 'confirmed');
      const saved = await ctx.create(prepared);
      await ctx.manager.reviewAssignmentSection(section.id, 'rejected');
      const resolved = await ctx.resolve(saved.task.id);
      assert.equal(resolved.status, 'rejected_section');
      assert.equal(resolved.valid, false);
      assert.equal(resolved.pageStart, null);
    }));
  void test('identical re-detection requires new provenance confirmation but still detects duplicate region', () =>
    fixture(async (ctx) => {
      const prepared = await ctx.prepare((await ctx.confirmed()).id),
        saved = await ctx.create(prepared);
      await ctx.manager.redetectAssignmentSections(ctx.documentId);
      assert.equal((await ctx.resolve(saved.task.id)).valid, false);
      const replacement = await ctx.prepare((await ctx.confirmed()).id);
      assert.notEqual(replacement.source.sectionId, prepared.source.sectionId);
      assert.equal(
        assignmentTaskKey(replacement.source),
        assignmentTaskKey(prepared.source),
      );
      assert.equal(replacement.existingTasks[0].id, saved.task.id);
      assert.equal((await ctx.create(replacement)).created, false);
    }));
  void test('changed parsed text or parser version is detected even when file hash is unchanged', () =>
    fixture(async (ctx) => {
      const prepared = await ctx.prepare((await ctx.confirmed()).id),
        saved = await ctx.create(prepared);
      ctx.sql((db) =>
        db
          .prepare(
            'UPDATE knowledge_document_pages SET content=? WHERE document_id=? AND page_number=1',
          )
          .run('Changed parsed text', ctx.documentId),
      );
      assert.equal((await ctx.resolve(saved.task.id)).valid, false);
      ctx.sql((db) =>
        db
          .prepare(
            "UPDATE knowledge_documents SET parser_version='next-parser' WHERE id=?",
          )
          .run(ctx.documentId),
      );
      assert.equal(
        (await ctx.resolve(saved.task.id)).status,
        'invalid_parser_version',
      );
    }));
  void test('forged source metadata, mismatched Citation and arbitrary paths never become valid tasks', () =>
    fixture(async (ctx) => {
      const first = await ctx.prepare((await ctx.confirmed(0)).id),
        second = await ctx.prepare((await ctx.confirmed(1)).id);
      for (const source of [
        { ...first.source, pageEnd: 2 },
        { ...first.source, citationId: second.source.citationId },
        { ...first.source, path: ctx.filePath },
      ])
        await assert.rejects(ctx.create(first, { source }), /定位|引用|字段/);
      assert.equal((await ctx.state()).tasks.length, 1);
      await ctx.unauthorized();
    }));
  void test('Task insertion failure rolls back existing records and permits a single retry', () =>
    fixture(async (ctx) => {
      const prepared = await ctx.prepare((await ctx.confirmed()).id);
      ctx.store.db.exec(
        "CREATE TRIGGER fail_assignment_task BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT,'fixture disk failure'); END",
      );
      await assert.rejects(ctx.create(prepared), /fixture disk failure/);
      assert.deepEqual((await ctx.state()).tasks, [ctx.legacy]);
      ctx.store.db.exec('DROP TRIGGER fail_assignment_task');
      assert.equal((await ctx.create(prepared)).created, true);
      assert.equal((await ctx.state()).tasks.length, 2);
      assert.equal((await ctx.state()).events.length, 0);
    }));
  void test('task edits, completion and restart retain source metadata without modifying original bytes', () =>
    fixture(async (ctx) => {
      const prepared = await ctx.prepare((await ctx.confirmed()).id),
        saved = await ctx.create(prepared),
        state = await ctx.state(),
        tasks = state.tasks.map((task) =>
          task.id === saved.task.id
            ? {
                ...task,
                title: '手动编辑后的作业',
                status: 'done',
                completedAt: clock,
              }
            : task,
        );
      const edit = await ctx.call('agenda:commit', {
        id: require('node:crypto').randomUUID(), issuedAt: Date.now(), generation: state.profileGeneration,
        expectedCalendarRevision: state.calendarRevision, scope: 'tasks', patch: { tasks }, baseTasks: state.tasks,
      });
      assert.equal(edit.ok, true, edit.message);
      await ctx.restart();
      const task = (await ctx.state()).tasks.find(
        (task) => task.id === saved.task.id,
      );
      assert.equal(task.status, 'done');
      assert.deepEqual(task.knowledgeSource, saved.task.knowledgeSource);
      assert.equal((await ctx.resolve(task.id)).valid, true);
      assert.equal(fs.readFileSync(ctx.filePath, 'utf8'), ctx.body);
    }));
  void test('assignment task uses existing Planner/Proposal and stable ID, cancel preserves it, confirm links calendar', () =>
    fixture(async (ctx) => {
      const prepared = await ctx.prepare((await ctx.confirmed()).id),
        saved = await ctx.create(prepared);
      const reader = createDesktopContextReader(
        {
          loadState: () => ctx.call('state:load'),
          getPersonalModels: () => ctx.call('personal:models'),
        },
        () => clock,
      );
      const planned = await runPlanningAgent(
        '帮我安排明天作业60分钟，09:00-12:00',
        {
          now: () => clock,
          readContext: reader,
          selectedTaskIds: [saved.task.id],
        },
      );
      assert.equal(planned.status, 'proposal');
      assert.equal(planned.input.taskId, saved.task.id);
      const make = () =>
        ctx.call(
          'personal:proposal:create',
          planned.input.actions,
          planned.input.taskId,
          planned.input.expectedRevision,
          planned.basis,
        );
      const cancelled = await make();
      await ctx.call('personal:proposal:reject', cancelled.id);
      assert.equal((await ctx.state()).tasks.length, 2);
      assert.equal((await ctx.state()).events.length, 0);
      const proposal = await make();
      const applied = await ctx.call(
        'personal:proposal:apply',
        proposal.id,
        [0],
        planned.basis,
      );
      assert.equal(applied.events[0].taskId, saved.task.id);
      assert.equal(
        applied.tasks.find((task) => task.id === saved.task.id).status,
        'inbox',
      );
      assert.deepEqual(
        applied.tasks.find((task) => task.id === saved.task.id).knowledgeSource,
        saved.task.knowledgeSource,
      );
    }));
  void test('source metadata validates on backup and cannot store text/path payloads', () =>
    fixture(async (ctx) => {
      const source = (await ctx.prepare((await ctx.confirmed()).id)).source;
      assert.deepEqual(normalizeTaskKnowledgeSource(source), source);
      const { validateBackupEntities } = load(
        path.resolve(__dirname, '../lib/backup-validation.ts'),
      );
      const backup = {
        schema: 'qishi.schedule',
        version: 1,
        events: [],
        courses: [],
        milestones: [],
        picker: [],
        tasks: [{ ...ctx.legacy, knowledgeSource: source }],
      };
      validateBackupEntities(backup);
      assert.throws(
        () =>
          validateBackupEntities({
            ...backup,
            tasks: [
              {
                ...ctx.legacy,
                knowledgeSource: { ...source, content: 'not allowed' },
              },
            ],
          }),
        /原数据未修改/,
      );
    }));
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
