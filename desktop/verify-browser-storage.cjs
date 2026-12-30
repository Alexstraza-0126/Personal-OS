const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');
const BROWSER_STORAGE_FILE = path.join(ROOT, 'app/browser-storage.ts');
const PAGE_FILE = path.join(ROOT, 'app/page.tsx');

function loadTsModule(filename, extraGlobals = {}, cache = new Map()) {
  const resolved = path.resolve(filename);
  if (cache.has(resolved)) return cache.get(resolved);
  const source = fs.readFileSync(resolved, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const mod = { exports: {} };
  const scope = {
    exports: mod.exports,
    module: mod,
    structuredClone,
    Date,
    Error,
    TypeError,
    Set,
    Map,
    Object,
    Array,
    JSON,
    Promise,
    console,
    require: (specifier) => {
      if (specifier.startsWith('.')) {
        const target = path.resolve(path.dirname(resolved), specifier);
        if (specifier.endsWith('.mjs') || specifier.endsWith('.cjs')) return require(target);
        return loadTsModule(`${target}.ts`, extraGlobals, cache);
      }
      if (specifier.startsWith('@/')) {
        const target = path.resolve(ROOT, specifier.slice(2));
        return loadTsModule(`${target}.ts`, extraGlobals, cache);
      }
      return require(specifier);
    },
    ...extraGlobals,
  };
  vm.runInNewContext(transpiled, scope, { filename: resolved });
  cache.set(resolved, mod.exports);
  return mod.exports;
}

function createMemoryStorage(initial = {}, options = {}) {
  const map = new Map(Object.entries(initial));
  const totalLength = () => {
    let bytes = 0;
    for (const [k, v] of map.entries()) bytes += k.length + v.length;
    return bytes;
  };
  const storage = {
    getItem(key) {
      if (options.onGetItem) options.onGetItem(key);
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      const text = String(value);
      if (options.onSetItem) options.onSetItem(key, text, map);
      if (typeof options.maxChars === 'number') {
        const prev = map.has(key) ? map.get(key).length : 0;
        const keyDelta = map.has(key) ? 0 : key.length;
        if (totalLength() - prev + keyDelta + text.length > options.maxChars) {
          const err = new Error(`Quota exceeded while writing ${key}`);
          err.name = 'QuotaExceededError';
          throw err;
        }
      }
      map.set(key, text);
    },
    removeItem(key) {
      if (options.onRemoveItem) options.onRemoveItem(key);
      map.delete(key);
    },
  };
  return { storage, map };
}

function sampleBackupPatch() {
  return {
    events: [{ id: 'ev-1', title: '合成复习', date: '2026-09-20', startTime: '09:00', endTime: '10:00', week: 3, day: 7, row: 1 }],
    meals: [{ id: 'meal-1', date: '2026-09-20', meal: '午餐', foods: '合成鸡胸肉沙拉', protein: 35, carbs: 40, fat: 10, calories: 390 }],
    nutritionGoals: { calories: 2100, protein: 110, carbs: 240, fat: 65 },
    materialCollections: [{ id: 'col-1', name: '高数资料', note: '合成集合', tone: 'blue' }],
    reviews: [{ id: 'rev-1', courseId: 'c-1', courseName: '高数', date: '2026-09-20', summary: '合成总结', createdAt: '2026-09-20T12:00:00Z' }],
    tasks: [{ id: 'task-1', title: '合成作业', note: '', source: '高数', status: 'inbox', createdAt: '2026-09-20T12:00:00Z' }],
    workouts: [{ id: 'wk-1', title: '合成力量训练', date: '2026-09-20', startTime: '18:00', duration: 45, exercises: '深蹲', completed: false }],
    health: { version: 1, preferences: { weeklyFrequency: 3 }, recovery: [], advice: [] },
    bodyProfile: { age: '22', height: '175', weight: '68', sex: 'male', activity: '1.375', goal: 'maintain', eligible: true },
  };
}

const EXPECTED_KEYS = {
  events: 'qishi-events',
  meals: 'qishi-meals',
  nutritionGoals: 'qishi-nutrition-goals',
  materialCollections: 'qishi-material-collections',
  reviews: 'qishi-reviews',
  tasks: 'qishi-study-tasks',
  workouts: 'qishi-workouts',
  health: 'qishi-health',
  bodyProfile: 'qishi-body-profile',
};

test('commitBrowserBackup and persistBrowserBackup write all 9 domains using lib/persistence.ts keys', async () => {
  const { commitBrowserBackup, persistBrowserBackup } = loadTsModule(BROWSER_STORAGE_FILE);
  const patch = sampleBackupPatch();
  const { storage, map } = createMemoryStorage({ 'qishi-courses': '[{"id":"keep"}]' });

  await commitBrowserBackup(patch, { storage });
  assert.equal(map.get('qishi-courses'), '[{"id":"keep"}]', 'unrelated storage keys stay untouched');
  for (const [domain, storageKey] of Object.entries(EXPECTED_KEYS)) {
    assert.equal(map.get(storageKey), JSON.stringify(patch[domain]), `${domain} must persist to ${storageKey}`);
  }

  const second = createMemoryStorage();
  await persistBrowserBackup(second.storage, patch);
  for (const [domain, storageKey] of Object.entries(EXPECTED_KEYS)) {
    assert.equal(second.map.get(storageKey), JSON.stringify(patch[domain]), `persistBrowserBackup must write ${storageKey}`);
  }

  const missingPatch = { ...patch };
  delete missingPatch.bodyProfile;
  const third = createMemoryStorage({ 'qishi-events': '["orig"]' });
  await assert.rejects(() => commitBrowserBackup(missingPatch, { storage: third.storage }), /bodyProfile/);
  assert.equal(third.map.get('qishi-events'), '["orig"]', 'missing field fails before mutating storage');

  await assert.rejects(() => commitBrowserBackup(patch, { storage: null }), /本地存储不可用/);
});

test('commitBrowserBackup rolls back all written domains on QuotaExceededError, SecurityError, or afterWrite failure', async () => {
  const { commitBrowserBackup } = loadTsModule(BROWSER_STORAGE_FILE);
  const patch = sampleBackupPatch();

  // Case 1: QuotaExceededError mid-write restores previous keys and removes newly created keys.
  const initial = {
    'qishi-events': '["old-event"]',
    'qishi-meals': '[{"id":"old-meal"}]',
    'qishi-body-profile': '{"weight":"60"}',
  };
  const case1 = createMemoryStorage(initial, {
    onSetItem(key) {
      if (key === 'qishi-workouts') {
        const err = new Error('Storage quota exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      }
    },
  });
  await assert.rejects(
    () => commitBrowserBackup(patch, { storage: case1.storage }),
    (error) => error && error.name === 'QuotaExceededError',
  );
  assert.deepEqual(Object.fromEntries(case1.map), initial, 'all written keys must roll back cleanly');
  for (const absent of ['qishi-nutrition-goals', 'qishi-material-collections', 'qishi-reviews', 'qishi-study-tasks', 'qishi-workouts', 'qishi-health']) {
    assert.equal(case1.storage.getItem(absent), null, `${absent} should be removed on rollback`);
  }

  // Case 2: Quota-constrained rollback where an earlier key shrank and a later key grew.
  const bigOldEvents = JSON.stringify([{ id: 'old', title: 'A'.repeat(120) }]);
  const smallOldMeals = JSON.stringify([{ id: 'm' }]);
  const tightInitial = { 'qishi-events': bigOldEvents, 'qishi-meals': smallOldMeals };
  const tightBudget =
    'qishi-events'.length + bigOldEvents.length + 'qishi-meals'.length + smallOldMeals.length + 12;
  const tightPatch = {
    ...patch,
    events: [{ id: 's' }],
    meals: [{ id: 'm', foods: 'B'.repeat(120) }],
    nutritionGoals: { calories: 2000, protein: 100, carbs: 200, fat: 60 },
  };
  const case2 = createMemoryStorage(tightInitial, { maxChars: tightBudget });
  await assert.rejects(
    () => commitBrowserBackup(tightPatch, { storage: case2.storage }),
    (error) => error && error.name === 'QuotaExceededError',
  );
  assert.deepEqual(
    Object.fromEntries(case2.map),
    tightInitial,
    'two-pass rollback must restore expanded and shrunk keys without overflowing tight quota',
  );

  // Case 3: SecurityError during getItem/setItem leaves storage untouched.
  const case3 = createMemoryStorage(initial, {
    onGetItem(key) {
      if (key === 'qishi-events') {
        const err = new Error('Access denied');
        err.name = 'SecurityError';
        throw err;
      }
    },
  });
  await assert.rejects(
    () => commitBrowserBackup(patch, { storage: case3.storage }),
    (error) => error && error.name === 'SecurityError',
  );
  assert.deepEqual(Object.fromEntries(case3.map), initial);

  // Case 4: afterWrite (e.g., personalTools import failure) rolls back all 9 business domains.
  const case4 = createMemoryStorage(initial);
  await assert.rejects(
    () => commitBrowserBackup(patch, {
      storage: case4.storage,
      afterWrite: async () => {
        throw new Error('VERSION_CONFLICT');
      },
    }),
    /VERSION_CONFLICT/,
  );
  assert.deepEqual(Object.fromEntries(case4.map), initial, 'afterWrite failure must roll back all 9 business domains');
});

test('commitBrowserBackup preserves concurrent other-window writes during rollback and prompts re-verification', async () => {
  const { commitBrowserBackup, BrowserBackupRollbackError } = loadTsModule(BROWSER_STORAGE_FILE);
  const patchB = {
    ...sampleBackupPatch(),
    events: [{ id: 'B' }],
  };

  // Case 1: Initial key exists ([{"id":"A"}]), import B, another tab writes [{"id":"C"}] before VERSION_CONFLICT.
  // Rollback must preserve [{"id":"C"}] (never overwrite back to A), roll back unchanged keys, and prompt to re-verify.
  const initialWithEvents = {
    'qishi-events': '[{"id":"A"}]',
    'qishi-meals': '[{"id":"old-meal"}]',
    'qishi-courses': '[{"id":"keep"}]',
  };
  const caseExisting = createMemoryStorage(initialWithEvents);
  const conflictErr1 = new Error('VERSION_CONFLICT');
  let caught1 = null;
  try {
    await commitBrowserBackup(patchB, {
      storage: caseExisting.storage,
      afterWrite: async () => {
        assert.equal(caseExisting.storage.getItem('qishi-events'), '[{"id":"B"}]');
        caseExisting.storage.setItem('qishi-events', '[{"id":"C"}]');
        throw conflictErr1;
      },
    });
  } catch (error) {
    caught1 = error;
  }
  assert.equal(caseExisting.storage.getItem('qishi-events'), '[{"id":"C"}]', 'concurrent write C must be preserved instead of restored to A');
  assert.equal(caseExisting.storage.getItem('qishi-meals'), '[{"id":"old-meal"}]', 'unmodified existing domain must still roll back');
  assert.equal(caseExisting.storage.getItem('qishi-courses'), '[{"id":"keep"}]', 'unrelated domain stays untouched');
  for (const absent of [
    'qishi-nutrition-goals',
    'qishi-material-collections',
    'qishi-reviews',
    'qishi-study-tasks',
    'qishi-workouts',
    'qishi-health',
    'qishi-body-profile',
  ]) {
    assert.equal(caseExisting.storage.getItem(absent), null, `${absent} must still be removed on rollback`);
  }
  assert(caught1 instanceof Error, 'commitBrowserBackup must throw on failure');
  assert(caught1 instanceof BrowserBackupRollbackError, 'concurrent rollback conflict must throw BrowserBackupRollbackError');
  assert.match(caught1.message, /保留/);
  assert.match(caught1.message, /重新核对/);
  assert.match(caught1.message, /VERSION_CONFLICT/);
  assert.equal(caught1.code, 'CONCURRENT_STORAGE_CHANGE');
  assert.deepEqual(Array.from(caught1.preservedKeys), ['qishi-events']);
  assert.deepEqual(Array.from(caught1.failedKeys), []);
  assert.equal(caught1.cause, conflictErr1);

  // Case 2: Initial key is absent (null), import B, another tab writes [{"id":"C"}] before VERSION_CONFLICT.
  // Rollback must preserve [{"id":"C"}] (never delete it), roll back unchanged keys, and prompt to re-verify.
  const initialWithoutEvents = {
    'qishi-meals': '[{"id":"old-meal"}]',
  };
  const caseAbsent = createMemoryStorage(initialWithoutEvents);
  const conflictErr2 = new Error('VERSION_CONFLICT');
  let caught2 = null;
  try {
    await commitBrowserBackup(patchB, {
      storage: caseAbsent.storage,
      afterWrite: async () => {
        assert.equal(caseAbsent.storage.getItem('qishi-events'), '[{"id":"B"}]');
        caseAbsent.storage.setItem('qishi-events', '[{"id":"C"}]');
        throw conflictErr2;
      },
    });
  } catch (error) {
    caught2 = error;
  }
  assert.equal(caseAbsent.storage.getItem('qishi-events'), '[{"id":"C"}]', 'concurrent write C must be preserved instead of deleted');
  assert.equal(caseAbsent.storage.getItem('qishi-meals'), '[{"id":"old-meal"}]', 'unmodified existing domain must still roll back');
  for (const absent of [
    'qishi-nutrition-goals',
    'qishi-material-collections',
    'qishi-reviews',
    'qishi-study-tasks',
    'qishi-workouts',
    'qishi-health',
    'qishi-body-profile',
  ]) {
    assert.equal(caseAbsent.storage.getItem(absent), null, `${absent} must still be removed on rollback`);
  }
  assert(caught2 instanceof Error, 'commitBrowserBackup must throw on failure');
  assert(caught2 instanceof BrowserBackupRollbackError, 'concurrent rollback conflict must throw BrowserBackupRollbackError');
  assert.match(caught2.message, /保留/);
  assert.match(caught2.message, /重新核对/);
  assert.match(caught2.message, /VERSION_CONFLICT/);
  assert.equal(caught2.code, 'CONCURRENT_STORAGE_CHANGE');
  assert.deepEqual(Array.from(caught2.preservedKeys), ['qishi-events']);
  assert.deepEqual(Array.from(caught2.failedKeys), []);
  assert.equal(caught2.cause, conflictErr2);

  // Case 3: Interleaved write occurs before a later key hits QuotaExceededError.
  // Modified keys (both previously existing and previously absent) are preserved; the failed key itself is not reported as modified.
  const caseQuotaInterleaved = createMemoryStorage({ 'qishi-events': '[{"id":"A"}]' }, {
    onSetItem(key, _value, map) {
      if (key === 'qishi-workouts') {
        map.set('qishi-events', '[{"id":"C"}]');
        map.set('qishi-meals', '[{"id":"M"}]');
        const err = new Error('Storage quota exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      }
    },
  });
  await assert.rejects(
    () => commitBrowserBackup(patchB, { storage: caseQuotaInterleaved.storage }),
    (error) => {
      assert(error instanceof BrowserBackupRollbackError);
      assert.match(error.message, /保留/);
      assert.match(error.message, /重新核对/);
      assert.equal(error.code, 'CONCURRENT_STORAGE_CHANGE');
      assert.deepEqual(Array.from(error.preservedKeys), ['qishi-events', 'qishi-meals']);
      assert.deepEqual(Array.from(error.failedKeys), []);
      assert.equal(error.cause?.name, 'QuotaExceededError');
      return true;
    },
  );
  assert.equal(caseQuotaInterleaved.storage.getItem('qishi-events'), '[{"id":"C"}]');
  assert.equal(caseQuotaInterleaved.storage.getItem('qishi-meals'), '[{"id":"M"}]');
  for (const absent of ['qishi-nutrition-goals', 'qishi-material-collections', 'qishi-reviews', 'qishi-study-tasks', 'qishi-workouts']) {
    assert.equal(caseQuotaInterleaved.storage.getItem(absent), null, `${absent} should remain rolled back / unwritten`);
  }

  // Case 4: Another tab deletes a key after this import wrote B; rollback must preserve the deletion instead of restoring A.
  const caseConcurrentDelete = createMemoryStorage({ 'qishi-events': '[{"id":"A"}]' });
  await assert.rejects(
    () => commitBrowserBackup(patchB, {
      storage: caseConcurrentDelete.storage,
      afterWrite: async () => {
        caseConcurrentDelete.storage.removeItem('qishi-events');
        throw new Error('VERSION_CONFLICT');
      },
    }),
    (error) => {
      assert(error instanceof BrowserBackupRollbackError);
      assert.match(error.message, /保留/);
      assert.match(error.message, /重新核对/);
      assert.equal(error.code, 'CONCURRENT_STORAGE_CHANGE');
      assert.deepEqual(Array.from(error.preservedKeys), ['qishi-events']);
      assert.deepEqual(Array.from(error.failedKeys), []);
      return true;
    },
  );
  assert.equal(caseConcurrentDelete.storage.getItem('qishi-events'), null, 'concurrent deletion must not be overwritten back to A');

  // Case 5: Rollback itself cannot write back a key (e.g. another tab exhausted quota in an unrelated key).
  let failEventsRollback = false;
  const caseIncompleteRollback = createMemoryStorage({ 'qishi-events': '[{"id":"A"}]' }, {
    onSetItem(key) {
      if (failEventsRollback && key === 'qishi-events') {
        const err = new Error('Quota full during rollback');
        err.name = 'QuotaExceededError';
        throw err;
      }
    },
  });
  await assert.rejects(
    () => commitBrowserBackup(patchB, {
      storage: caseIncompleteRollback.storage,
      afterWrite: async () => {
        failEventsRollback = true;
        throw new Error('VERSION_CONFLICT');
      },
    }),
    (error) => {
      assert(error instanceof BrowserBackupRollbackError);
      assert.match(error.message, /重新核对/);
      assert.equal(error.code, 'ROLLBACK_INCOMPLETE');
      assert.deepEqual(Array.from(error.preservedKeys), []);
      assert.deepEqual(Array.from(error.failedKeys), ['qishi-events']);
      return true;
    },
  );
});

test('safeReadStorage, safeWriteStorage, and safeRemoveStorage survive SSR, SecurityError, and QuotaExceededError', async () => {
  // SSR context: window is undefined.
  const ssr = loadTsModule(BROWSER_STORAGE_FILE);
  assert.equal(ssr.safeReadStorage('qishi-chat-draft', 'fallback'), 'fallback');
  assert.equal(ssr.safeReadStorage('qishi-chat-draft', null), null);
  assert.equal(ssr.safeWriteStorage('qishi-chat-draft', 'hello'), false);
  assert.equal(ssr.safeRemoveStorage('qishi-chat-draft'), false);
  await assert.rejects(() => ssr.commitBrowserBackup(sampleBackupPatch()), /本地存储不可用/);

  // Restricted browser: accessing window.localStorage getter itself throws SecurityError.
  const restrictedWindow = {};
  Object.defineProperty(restrictedWindow, 'localStorage', {
    get() {
      const err = new Error('The operation is insecure.');
      err.name = 'SecurityError';
      throw err;
    },
  });
  const blocked = loadTsModule(BROWSER_STORAGE_FILE, { window: restrictedWindow });
  assert.equal(blocked.safeReadStorage('qishi-last-library', 'default-lib'), 'default-lib');
  assert.equal(blocked.safeReadStorage('qishi-last-library', null), null);
  assert.equal(blocked.safeWriteStorage('qishi-last-library', 'lib-1'), false);
  assert.equal(blocked.safeRemoveStorage('qishi-last-library'), false);
  await assert.rejects(
    () => blocked.commitBrowserBackup(sampleBackupPatch()),
    (error) => error && error.name === 'SecurityError',
  );

  // Throwing methods: SecurityError on getItem/removeItem, QuotaExceededError on setItem.
  const failingStorage = {
    getItem() {
      const err = new Error('Denied');
      err.name = 'SecurityError';
      throw err;
    },
    setItem() {
      const err = new Error('Full');
      err.name = 'QuotaExceededError';
      throw err;
    },
    removeItem() {
      const err = new Error('Denied');
      err.name = 'SecurityError';
      throw err;
    },
  };
  const failing = loadTsModule(BROWSER_STORAGE_FILE, { window: { localStorage: failingStorage } });
  assert.equal(failing.safeReadStorage('qishi-material-sort', 'name'), 'name');
  assert.equal(failing.safeWriteStorage('qishi-material-sort', 'newest'), false);
  assert.equal(failing.safeRemoveStorage('qishi-material-sort'), false);

  // Normal browser storage: round-trips values including empty string.
  const normal = createMemoryStorage();
  const browser = loadTsModule(BROWSER_STORAGE_FILE, { window: { localStorage: normal.storage } });
  assert.equal(browser.safeReadStorage('missing', 'fb'), 'fb');
  assert.equal(browser.safeWriteStorage('qishi-chat-draft', 'hello'), true);
  assert.equal(browser.safeReadStorage('qishi-chat-draft', ''), 'hello');
  assert.equal(browser.safeWriteStorage('qishi-empty', ''), true);
  assert.equal(browser.safeReadStorage('qishi-empty', 'fallback'), '', 'empty string is a stored value, not missing');
  assert.equal(browser.safeRemoveStorage('qishi-chat-draft'), true);
  assert.equal(browser.safeReadStorage('qishi-chat-draft', 'gone'), 'gone');
});

test('app/page.tsx has zero unguarded top-level or render-time localStorage/window.qishiDesktop accesses and wires browser backup commit', () => {
  const source = fs.readFileSync(PAGE_FILE, 'utf8');
  const sf = ts.createSourceFile('app/page.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  function isTypeofWindowGuard(node) {
    if (!ts.isBinaryExpression(node)) return false;
    const isWindowTypeof = (expr) =>
      ts.isTypeOfExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === 'window';
    const isUndefinedLit = (expr) => ts.isStringLiteral(expr) && expr.text === 'undefined';
    return (isWindowTypeof(node.left) && isUndefinedLit(node.right)) || (isWindowTypeof(node.right) && isUndefinedLit(node.left));
  }

  function hasWindowGuard(node) {
    if (ts.isTypeOfExpression(node.parent)) return true;
    let cur = node;
    while (cur && cur.parent) {
      const parent = cur.parent;
      if (ts.isConditionalExpression(parent) && (cur === parent.whenTrue || cur === parent.whenFalse)) {
        if (isTypeofWindowGuard(parent.condition)) return true;
        if (ts.isBinaryExpression(parent.condition) && parent.condition.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
          let left = parent.condition;
          while (ts.isBinaryExpression(left) && left.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
            if (isTypeofWindowGuard(left.left) || isTypeofWindowGuard(left.right)) return true;
            left = left.left;
          }
        }
      }
      if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && cur === parent.right) {
        let left = parent.left;
        if (isTypeofWindowGuard(left)) return true;
        while (ts.isBinaryExpression(left) && left.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) {
          if (isTypeofWindowGuard(left.left) || isTypeofWindowGuard(left.right)) return true;
          left = left.left;
        }
      }
      cur = parent;
    }
    return false;
  }

  function isRenderTimeOrTopLevel(node) {
    let cur = node.parent;
    while (cur) {
      if (ts.isFunctionDeclaration(cur)) {
        return cur.name?.text === 'Home';
      }
      if (ts.isArrowFunction(cur) || ts.isFunctionExpression(cur)) {
        const parent = cur.parent;
        const isImmediateHookInit =
          ts.isCallExpression(parent) &&
          ts.isIdentifier(parent.expression) &&
          (parent.expression.text === 'useState' || parent.expression.text === 'useMemo') &&
          parent.arguments[0] === cur;
        if (isImmediateHookInit) {
          cur = parent.parent;
          continue;
        }
        return false;
      }
      cur = cur.parent;
    }
    return true;
  }

  function isInsideTry(node) {
    let cur = node.parent;
    while (cur) {
      if (ts.isTryStatement(cur)) return true;
      if (ts.isFunctionLike(cur)) return false;
      cur = cur.parent;
    }
    return false;
  }

  const unguardedRenderAccesses = [];
  const unguardedPreferenceWrites = [];
  const preferenceKeys = new Set(['qishi-last-library', 'qishi-chat-draft', 'qishi-material-sort', 'qishi-material-grouped']);

  function walk(node) {
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      const isPropName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        ts.isInterfaceDeclaration(parent);
      if (!isPropName) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        if (node.text === 'localStorage') {
          if (isRenderTimeOrTopLevel(node)) {
            unguardedRenderAccesses.push(`line ${line}: render/top-level localStorage access`);
          }
          if (ts.isPropertyAccessExpression(parent) && parent.expression === node && ts.isCallExpression(parent.parent)) {
            const firstArg = parent.parent.arguments[0];
            if (firstArg && ts.isStringLiteral(firstArg) && preferenceKeys.has(firstArg.text) && !isInsideTry(node)) {
              unguardedPreferenceWrites.push(`line ${line}: unguarded localStorage.${parent.name.text}('${firstArg.text}')`);
            }
          }
        }
        if (node.text === 'window' && isRenderTimeOrTopLevel(node) && !hasWindowGuard(node)) {
          unguardedRenderAccesses.push(`line ${line}: unguarded render/top-level window access`);
        }
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(sf);

  assert.deepEqual(unguardedRenderAccesses, [], `Found unguarded render/top-level accesses:\n${unguardedRenderAccesses.join('\n')}`);
  assert.deepEqual(unguardedPreferenceWrites, [], `Found unguarded preference storage calls:\n${unguardedPreferenceWrites.join('\n')}`);

  assert(
    !source.includes('const legacyHealth = !window.qishiDesktop || window.qishiDesktop.wellnessVersion'),
    'legacyHealth must not drop browser-mode health/nutrition persistence',
  );
  assert(
    source.includes('window.qishiDesktop?.wellnessVersion ? {} : { meals, nutritionGoals, workouts: linkedWorkouts, health: healthData, bodyProfile }'),
    'legacyHealth must still stay empty on desktop builds with wellnessVersion while persisting in browser mode',
  );

  const applyBackupStart = source.indexOf('const applyBackup =');
  const applyBackupEnd = source.indexOf('const exportSchedule =');
  assert(applyBackupStart !== -1 && applyBackupEnd > applyBackupStart, 'applyBackup block must exist');
  const applyBackupBody = source.slice(applyBackupStart, applyBackupEnd);
  const commitIdx = applyBackupBody.indexOf('commitBrowserBackup(');
  const setEventsIdx = applyBackupBody.indexOf('setCustomEvents(importPatch.events)');
  const showNoticeIdx = applyBackupBody.indexOf('showNotice(');
  assert(commitIdx !== -1, 'applyBackup must call commitBrowserBackup in browser mode');
  assert(commitIdx < setEventsIdx, 'commitBrowserBackup must complete before committing React state');
  assert(commitIdx < showNoticeIdx, 'commitBrowserBackup must complete before showing import success notice');
  assert(
    applyBackupBody.includes('BrowserBackupRollbackError') &&
      applyBackupBody.indexOf('setHydrated(false)', commitIdx) > commitIdx &&
      applyBackupBody.indexOf('setHydrated(false)', commitIdx) < setEventsIdx,
    'applyBackup must pause browser autosave via setHydrated(false) when BrowserBackupRollbackError preserves other-window writes',
  );
});
