/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { chatBasis, wellnessBasis } = require('../application/workflows/main/agenda-owner.cjs');

const mainSource = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function pause(ms = 20) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createHost(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xike-main-write-queue-'));
  const handlers = new Map();
  const appListeners = new Map();
  const stores = [];
  const scheduledTimeouts = [];
  let quitCount = 0;
  const quitReached = deferred();
  const readyGate = options.runWhenReady ? Promise.resolve() : new Promise(() => {});

  class TrackedStore extends PersonalOsStore {
    constructor(...args) {
      super(...args);
      stores.push(this);
    }

    async backupTo(destination) {
      if (options.onBackupTo) {
        return options.onBackupTo(this, destination, () => super.backupTo(destination));
      }
      return super.backupTo(destination);
    }

    recordSession(...args) {
      options.onWrite?.('activity');
      return super.recordSession(...args);
    }

    captureDailyPlan(...args) {
      options.onWrite?.('plan:capture');
      return super.captureDailyPlan(...args);
    }

    reviewDay(...args) {
      options.onWrite?.('review:generate');
      return super.reviewDay(...args);
    }

    createProposal(...args) {
      options.onWrite?.('proposal:create');
      return super.createProposal(...args);
    }

    updateProposal(...args) {
      options.onWrite?.('proposal:update');
      return super.updateProposal(...args);
    }

    rejectProposal(...args) {
      options.onWrite?.('proposal:reject');
      return super.rejectProposal(...args);
    }
  }

  class StubBrowserWindow {
    constructor() {
      this.webContents = {
        setWindowOpenHandler() {},
        on() {},
        getURL: () => 'file:///index.html',
      };
    }

    once() {}

    loadFile() {
      return Promise.resolve();
    }

    static getAllWindows() {
      return [];
    }
  }

  const electron = {
    app: {
      isPackaged: false,
      getPath: (name) => (name === 'documents' ? path.join(root, 'documents') : root),
      requestSingleInstanceLock: () => Boolean(options.singleInstance),
      setAppUserModelId() {},
      on: (event, listener) => {
        appListeners.set(event, listener);
      },
      whenReady: () => readyGate,
      quit: () => {
        quitCount += 1;
        quitReached.resolve(quitCount);
      },
      exit() {},
    },
    BrowserWindow: StubBrowserWindow,
    dialog: {
      showSaveDialog: (...args) =>
        options.showSaveDialog
          ? options.showSaveDialog(...args)
          : Promise.resolve({ canceled: true }),
      showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    },
    ipcMain: {
      handle: (name, handler) => {
        handlers.set(name, handler);
      },
    },
    safeStorage: {
      isEncryptionAvailable: () => false,
    },
    shell: {},
    net: {},
    Notification: { isSupported: () => false },
  };

  const sandboxSetTimeout = (callback, ms, ...args) => {
    if (options.captureTimers) {
      scheduledTimeouts.push({ callback, ms, args });
      return { unref() {} };
    }
    const timer = setTimeout(() => callback(...args), ms);
    timer.unref?.();
    return timer;
  };
  const sandboxSetInterval = (callback, ms, ...args) => {
    if (options.captureTimers) {
      return { unref() {} };
    }
    const timer = setInterval(() => callback(...args), ms);
    timer.unref?.();
    return timer;
  };

  vm.runInNewContext(mainSource, {
    require: (name) =>
      name === 'electron'
        ? electron
        : name === './personal-os-store.cjs'
          ? { PersonalOsStore: TrackedStore }
          : require(name),
    __dirname,
    process,
    Buffer,
    URL,
    AbortController,
    structuredClone,
    console,
    setTimeout: sandboxSetTimeout,
    clearTimeout,
    setInterval: sandboxSetInterval,
    clearInterval,
  });

  t.after(() => {
    for (const store of stores) store.close();
    const resolved = path.resolve(root);
    assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
    assert.ok(path.basename(resolved).startsWith('xike-main-write-queue-'));
    fs.rmSync(resolved, { recursive: true, force: true });
  });

  return {
    root,
    stores,
    scheduledTimeouts,
    getQuitCount: () => quitCount,
    quitReached: quitReached.promise,
    call: (name, ...args) => handlers.get(`qishi:${name}`)(null, ...args),
    emitBeforeQuit: () => {
      const listener = appListeners.get('before-quit');
      assert.ok(listener, 'before-quit listener must be registered');
      let prevented = false;
      listener({
        preventDefault() {
          prevented = true;
        },
      });
      return prevented;
    },
  };
}

void test('state:load queued behind state:save and proposal:apply returns fresh consistent state and baseChat', async (t) => {
  const host = createHost(t);
  const initial = await host.call('state:load');
  assert.equal(initial.calendarRevision, 1);
  assert.equal(initial.events.length, 0);

  const chatHistory = [{ role: 'user', text: '排队写入后的对话' }];
  const events = [
    {
      id: 'ev-queued-1',
      title: '排队写入日程',
      date: '2030-05-01',
      startTime: '09:00',
      endTime: '10:00',
    },
  ];
  const meals = [{ id: 'meal-queued-1', date: '2030-05-01', meal: '午餐', calories: 520 }];

  const savePromise = host.call('state:save', { chatHistory, events, meals });
  const loadPromise = host.call('state:load');
  const [saved, loaded] = await Promise.all([savePromise, loadPromise]);

  assert.equal(saved.ok, true);
  assert.equal(loaded.calendarRevision, saved.calendarRevision);
  assert.deepEqual(loaded.chatHistory, chatHistory);
  assert.equal(loaded.baseChat, chatBasis({ chatHistory: loaded.chatHistory }));
  assert.equal(loaded.baseWellness.meals, wellnessBasis({ meals: loaded.meals }).meals);
  assert.equal(loaded.events.length, 1);
  assert.equal(loaded.events[0].id, 'ev-queued-1');

  const proposal = await host.call('personal:proposal:create', [
    {
      type: 'upsert',
      title: '草案同步测试',
      date: '2030-05-02',
      startTime: '14:00',
      endTime: '15:00',
    },
  ]);
  const applyPromise = host.call('personal:proposal:apply', proposal.id, [0]);
  const afterApplyLoadPromise = host.call('state:load');
  const [applied, afterApply] = await Promise.all([applyPromise, afterApplyLoadPromise]);

  assert.equal(afterApply.calendarRevision, applied.revision);
  assert.equal(afterApply.events.length, 2);
  assert.equal(afterApply.baseChat, chatBasis({ chatHistory: afterApply.chatHistory }));
});

void test('before-quit waits for in-flight backupTo before closing SQLite', async (t) => {
  const backupStarted = deferred();
  const backupGate = deferred();
  let backupFile = '';

  const host = createHost(t, {
    singleInstance: true,
    showSaveDialog: async () => ({ canceled: false, filePath: backupFile }),
    onBackupTo: async (store, destination, runBackup) => {
      if (destination !== backupFile) return runBackup();
      backupStarted.resolve(destination);
      await backupGate.promise;
      assert.notEqual(store.db, null, 'SQLite connection must remain open while backupTo is in-flight');
      return runBackup();
    },
  });

  backupFile = path.join(host.root, 'backup-inflight.sqlite');
  await host.call('state:load');
  await host.call('state:save', { chatHistory: [{ role: 'user', text: '备份一致性测试' }] });

  const backupPromise = host.call('personal:backup');
  try {
    await backupStarted.promise;

    const prevented = host.emitBeforeQuit();
    assert.equal(prevented, true);

    await pause(30);
    assert.equal(host.getQuitCount(), 0, 'app.quit must wait for in-flight backupTo');
    assert.notEqual(host.stores[0].db, null, 'personalStore must stay open until backupTo finishes');

    backupGate.resolve();
    const backupResult = await backupPromise;
    assert.deepEqual({ ...backupResult }, { ok: true, path: backupFile });

    await host.quitReached;
    assert.equal(host.getQuitCount(), 1);
    assert.equal(host.stores[0].db, null);

    const copy = new DatabaseSync(backupFile, { readOnly: true });
    try {
      assert.equal(copy.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    } finally {
      copy.close();
    }
  } finally {
    backupGate.resolve();
    await backupPromise.catch(() => {});
  }
});

void test('before-quit during showSaveDialog aborts post-dialog backup cleanly without touching closed DB', async (t) => {
  const dialogEntered = deferred();
  const dialogGate = deferred();
  let backupFile = '';
  let backupCalled = false;

  const host = createHost(t, {
    singleInstance: true,
    showSaveDialog: async () => {
      dialogEntered.resolve();
      return dialogGate.promise;
    },
    onBackupTo: async (_store, destination, runBackup) => {
      if (destination !== backupFile) return runBackup();
      backupCalled = true;
      return runBackup();
    },
  });

  backupFile = path.join(host.root, 'backup-after-quit.sqlite');
  await host.call('state:load');

  const backupPromise = host.call('personal:backup');
  try {
    await dialogEntered.promise;

    const prevented = host.emitBeforeQuit();
    assert.equal(prevented, true);
    await host.quitReached;
    assert.equal(host.stores[0].db, null, 'before-quit should close SQLite without blocking on save dialog');

    dialogGate.resolve({ canceled: false, filePath: backupFile });
    const backupResult = await backupPromise;
    assert.deepEqual({ ...backupResult }, { ok: false, canceled: true });
    assert.equal(backupCalled, false, 'backupTo must not run after quitting');
    assert.equal(host.stores[0].db, null, 'closed SQLite store must not be reopened after quit');
    await assert.rejects(fsp.access(backupFile));
  } finally {
    dialogGate.resolve({ canceled: true });
    await backupPromise.catch(() => {});
  }
});

void test('queued backup behind an active write aborts cleanly when before-quit begins before backupTo starts', async (t) => {
  const firstStarted = deferred();
  const firstGate = deferred();
  let firstBackupFile = '';
  let secondBackupFile = '';
  let secondBackupCalled = false;
  let dialogCount = 0;

  const host = createHost(t, {
    singleInstance: true,
    showSaveDialog: async () => {
      dialogCount += 1;
      return {
        canceled: false,
        filePath: dialogCount === 1 ? firstBackupFile : secondBackupFile,
      };
    },
    onBackupTo: async (_store, destination, runBackup) => {
      if (destination === firstBackupFile) {
        firstStarted.resolve();
        await firstGate.promise;
        return runBackup();
      }
      if (destination === secondBackupFile) {
        secondBackupCalled = true;
        return runBackup();
      }
      return runBackup();
    },
  });

  firstBackupFile = path.join(host.root, 'backup-first.sqlite');
  secondBackupFile = path.join(host.root, 'backup-second-queued.sqlite');
  await host.call('state:load');

  const firstPromise = host.call('personal:backup');
  let secondPromise;
  try {
    await firstStarted.promise;
    secondPromise = host.call('personal:backup');
    await pause(15);

    const prevented = host.emitBeforeQuit();
    assert.equal(prevented, true);
    firstGate.resolve();

    const [firstResult, secondResult] = await Promise.all([firstPromise, secondPromise]);
    await host.quitReached;
    assert.deepEqual({ ...firstResult }, { ok: true, path: firstBackupFile });
    assert.deepEqual({ ...secondResult }, { ok: false, canceled: true });
    assert.equal(secondBackupCalled, false, 'second queued backup must abort once quitting is true');
    assert.equal(host.stores[0].db, null);
    await assert.rejects(fsp.access(secondBackupFile));
  } finally {
    firstGate.resolve();
    await Promise.allSettled([firstPromise, secondPromise].filter(Boolean));
  }
});

void test('state:save interleaved with proposal:apply never throws or returns stale revision', async (t) => {
  const host = createHost(t);
  await host.call('state:load');

  for (let ticks = 0; ticks <= 8; ticks += 1) {
    const day = String(ticks + 1).padStart(2, '0');
    const proposal = await host.call('personal:proposal:create', [
      {
        type: 'upsert',
        title: `草案前置-${ticks}`,
        date: `2030-06-${day}`,
        startTime: '09:00',
        endTime: '10:00',
      },
      {
        type: 'upsert',
        title: `草案并发-${ticks}`,
        date: `2030-06-${day}`,
        startTime: '11:00',
        endTime: '12:00',
      },
    ]);

    // Partial apply leaves stateCache = null and keeps the second action pending.
    const firstApply = await host.call('personal:proposal:apply', proposal.id, [0]);
    const applyPromise = host.call('personal:proposal:apply', proposal.id, [0]);
    for (let i = 0; i < ticks; i += 1) await Promise.resolve();
    const savePromise = host.call('state:save', {
      chatHistory: [{ role: 'user', text: `交错保存-${ticks}` }],
    });

    const [applied, saved] = await Promise.all([applyPromise, savePromise]);
    assert.equal(applied.revision, firstApply.revision + 1);
    assert.equal(saved.ok, true);
    assert.equal(saved.calendarRevision, applied.revision);
  }

  // Also verify state:save bumping revision followed immediately by proposal:apply on the queue.
  const latest = await host.call('state:load');
  const nextProposal = await host.call('personal:proposal:create', [
    {
      type: 'upsert',
      title: '顺序交错草案',
      date: '2030-07-01',
      startTime: '14:00',
      endTime: '15:00',
    },
  ]);
  const saveChat = host.call('state:save', {
    chatHistory: [{ role: 'user', text: '先保存再应用' }],
  });
  const applyNext = host.call('personal:proposal:apply', nextProposal.id, [0]);
  const [chatRes, applyRes] = await Promise.all([saveChat, applyNext]);
  assert.equal(chatRes.ok, true);
  assert.equal(chatRes.calendarRevision, latest.calendarRevision);
  assert.equal(applyRes.revision, latest.calendarRevision + 1);
});

void test('proposal, activity, plan-capture, review and daily-review writes serialize on writeQueue and drain on before-quit', async (t) => {
  const backupStarted = deferred();
  const backupGate = deferred();
  const order = [];
  let backupFile = '';

  const host = createHost(t, {
    singleInstance: true,
    runWhenReady: true,
    captureTimers: true,
    showSaveDialog: async () => ({ canceled: false, filePath: backupFile }),
    onBackupTo: async (_store, destination, runBackup) => {
      if (destination !== backupFile) return runBackup();
      order.push('backup:start');
      backupStarted.resolve();
      await backupGate.promise;
      const result = await runBackup();
      order.push('backup:end');
      return result;
    },
    onWrite: (label) => {
      order.push(label);
    },
  });

  backupFile = path.join(host.root, 'backup-queue-order.sqlite');
  await host.call('state:load');
  const yesterday = new Date(
    Date.parse(`${new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)}T00:00:00Z`) - 86400000,
  )
    .toISOString()
    .slice(0, 10);
  await host.call('state:save', {
    events: [
      {
        id: 'ev-daily-1',
        title: '复盘测试日程',
        date: yesterday,
        startTime: '10:00',
        endTime: '11:00',
        completed: true,
      },
    ],
  });

  const backupPromise = host.call('personal:backup');
  let createPromise;
  let activityPromise;
  let capturePromise;
  let reviewPromise;
  let updatePromise;
  let rejectPromise;
  try {
    await backupStarted.promise;

    createPromise = host.call('personal:proposal:create', [
      {
        type: 'upsert',
        title: '排队草案',
        date: '2030-08-02',
        startTime: '10:00',
        endTime: '11:00',
      },
    ]);
    activityPromise = host.call('personal:activity', { type: 'start', id: 'session-queued-1' });
    capturePromise = host.call('personal:plan:capture', '2030-08-01');
    reviewPromise = host.call('personal:review:generate', '2030-08-01', '合成复盘');
    const dailyReviewTimeout = host.scheduledTimeouts.find((entry) => entry.ms === 5000);
    assert.ok(dailyReviewTimeout, 'daily review startup timer must be scheduled');
    dailyReviewTimeout.callback();

    await pause(25);
    assert.deepEqual(
      order,
      ['backup:start'],
      'all SQLite write handlers and generateDueDailyReviews must wait for in-flight backup on writeQueue',
    );

    backupGate.resolve();
    const created = await createPromise;
    const reviewsAfterDaily = await host.call('personal:review:list');
    assert.ok(
      reviewsAfterDaily.some((item) => item.date === yesterday),
      'generateDueDailyReviews must commit yesterday review after queued backup completes',
    );
    assert.equal(
      order.filter((label) => label === 'review:generate').length,
      2,
      'both explicit review:generate and generateDueDailyReviews must run after backup:end',
    );

    updatePromise = host.call('personal:proposal:update', created.id, [
      {
        type: 'upsert',
        title: '排队草案-更新',
        date: '2030-08-02',
        startTime: '11:00',
        endTime: '12:00',
      },
    ]);
    rejectPromise = host.call('personal:proposal:reject', created.id);

    host.emitBeforeQuit();
    const [backupRes, activityRes, captureRes, reviewRes, updated, rejected] = await Promise.all([
      backupPromise,
      activityPromise,
      capturePromise,
      reviewPromise,
      updatePromise,
      rejectPromise,
    ]);
    await host.quitReached;

    assert.equal(backupRes.ok, true);
    assert.equal(activityRes.id, 'session-queued-1');
    assert.equal(captureRes.date, '2030-08-01');
    assert.equal(reviewRes.date, '2030-08-01');
    assert.equal(updated.actions[0].title, '排队草案-更新');
    assert.deepEqual(rejected, { ok: true });
    assert.equal(host.stores[0].db, null);

    const backupEndIdx = order.indexOf('backup:end');
    assert.ok(backupEndIdx >= 1);
    for (const label of ['proposal:create', 'activity', 'plan:capture', 'review:generate', 'proposal:update', 'proposal:reject']) {
      assert.ok(
        order.indexOf(label) > backupEndIdx,
        `${label} must execute strictly after backup:end (order=${order.join(',')})`,
      );
    }
  } finally {
    backupGate.resolve();
    await Promise.allSettled(
      [backupPromise, createPromise, activityPromise, capturePromise, reviewPromise, updatePromise, rejectPromise].filter(Boolean),
    );
  }
});
