const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const PAGE_PATH = path.join(__dirname, '../app/page.tsx');
const GUARD_PATH = path.join(__dirname, '../app/shortcut-guard.ts');

function loadShortcutGuard() {
  const source = fs.readFileSync(GUARD_PATH, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const scope = { exports: {} };
  vm.runInNewContext(transpiled, scope);
  return scope.exports;
}

function readModalKinds(pageSource) {
  const sourceFile = ts.createSourceFile(PAGE_PATH, pageSource, ts.ScriptTarget.Latest, true);
  const kinds = [];
  function visit(node) {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === 'ModalKind' && ts.isUnionTypeNode(node.type)) {
      for (const member of node.type.types) {
        if (ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal)) {
          kinds.push(member.literal.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return kinds;
}

function extractShortcutHandlerSource(pageSource) {
  const sourceFile = ts.createSourceFile(PAGE_PATH, pageSource, ts.ScriptTarget.Latest, true);
  let matched = null;
  function visit(node) {
    if (ts.isArrowFunction(node)) {
      const text = node.getText(sourceFile);
      if (text.includes("event.key.toLowerCase() === 'k'") && !matched) {
        matched = text;
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  assert.ok(matched, 'expected Ctrl+K/Cmd+K keydown handler in app/page.tsx');
  return matched;
}

test('resolveSearchShortcutAction opens from null and closes when search is active', () => {
  const { resolveSearchShortcutAction } = loadShortcutGuard();
  assert.equal(resolveSearchShortcutAction({ modal: null, locked: false }), 'open');
  assert.equal(resolveSearchShortcutAction({ modal: 'search', locked: false }), 'close');
});

test('resolveSearchShortcutAction ignores every non-search modal so Ctrl+K cannot hijack open dialogs', () => {
  const { resolveSearchShortcutAction } = loadShortcutGuard();
  const pageSource = fs.readFileSync(PAGE_PATH, 'utf8');
  const declaredModals = readModalKinds(pageSource);
  assert.ok(declaredModals.length >= 20, 'expected all ModalKind string members from app/page.tsx');

  const expectedProtected = [
    'course-import',
    'course-metadata',
    'todos',
    'data',
    'add',
    'ai',
    'picker',
    'config',
    'context',
    'course',
    'custom',
    'tasks',
    'quick-course',
    'new-subfolder',
    'milestones',
    'meals',
    'batch-schedule',
    'post-class',
    'pomodoro',
    'fitness',
    'holidays',
    'suggestions',
  ];

  const nonSearchDeclared = declaredModals.filter((name) => name !== 'search');
  for (const name of nonSearchDeclared) {
    assert.ok(expectedProtected.includes(name), `unexpected modal ${name} not in protected list`);
  }

  for (const modal of new Set([...expectedProtected, ...nonSearchDeclared, '', 'future-modal'])) {
    assert.equal(
      resolveSearchShortcutAction({ modal, locked: false }),
      'ignore',
      `expected modal "${modal}" to ignore Ctrl+K`,
    );
  }
});

test('resolveSearchShortcutAction ignores shortcut whenever locked is true', () => {
  const { resolveSearchShortcutAction } = loadShortcutGuard();
  const pageSource = fs.readFileSync(PAGE_PATH, 'utf8');
  const allModals = [null, ...readModalKinds(pageSource)];
  for (const modal of allModals) {
    assert.equal(
      resolveSearchShortcutAction({ modal, locked: true }),
      'ignore',
      `expected locked state with modal "${String(modal)}" to return ignore`,
    );
  }
});

test('app/page.tsx wires global Ctrl+K/Cmd+K through resolveSearchShortcutAction and enforces all modal locks', () => {
  const pageSource = fs.readFileSync(PAGE_PATH, 'utf8');
  const handlerSource = extractShortcutHandlerSource(pageSource);
  assert.ok(
    /import\s+\{\s*resolveSearchShortcutAction\s*\}\s+from\s+'\.\/shortcut-guard'/.test(pageSource),
    'app/page.tsx must import resolveSearchShortcutAction from ./shortcut-guard',
  );
  assert.match(handlerSource, /resolveSearchShortcutAction\(/);
  assert.match(handlerSource, /devRestart\.locked/);
  assert.match(handlerSource, /courseImportLock\.current/);
  assert.match(handlerSource, /courseMetadataLock\.current/);
  assert.match(handlerSource, /importBusy/);
  assert.match(handlerSource, /backupImportLock\.current/);

  const { resolveSearchShortcutAction } = loadShortcutGuard();

  const transpiledHandler = ts.transpileModule(`globalThis.handler = ${handlerSource};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;

  function runKeyDown(state, eventOverrides) {
    const calls = [];
    let prevented = false;
    const scope = {
      modal: state.modal,
      devRestart: { locked: Boolean(state.devRestartLocked) },
      courseImportLock: { current: Boolean(state.courseImportLock) },
      courseMetadataLock: { current: Boolean(state.courseMetadataLock) },
      importBusy: Boolean(state.importBusy),
      backupImportLock: { current: Boolean(state.backupImportLock) },
      resolveSearchShortcutAction,
      setModal: (next) => {
        calls.push(next);
      },
    };
    vm.runInNewContext(transpiledHandler, scope);
    scope.handler({
      ctrlKey: true,
      metaKey: false,
      altKey: false,
      repeat: false,
      key: 'k',
      preventDefault() {
        prevented = true;
      },
      ...eventOverrides,
    });
    return { calls, prevented };
  }

  // Opens from idle and closes when search is already open.
  assert.deepEqual(runKeyDown({ modal: null }, { ctrlKey: true, key: 'k' }), { calls: ['search'], prevented: true });
  assert.deepEqual(runKeyDown({ modal: 'search' }, { ctrlKey: false, metaKey: true, key: 'K' }), {
    calls: [null],
    prevented: true,
  });

  // Key repeat while holding Ctrl+K prevents browser default without flickering toggle.
  assert.deepEqual(runKeyDown({ modal: 'search' }, { ctrlKey: true, key: 'k', repeat: true }), {
    calls: [],
    prevented: true,
  });

  // Unrelated key combos do nothing.
  assert.deepEqual(runKeyDown({ modal: null }, { ctrlKey: false, metaKey: false, key: 'k' }), {
    calls: [],
    prevented: false,
  });
  assert.deepEqual(runKeyDown({ modal: null }, { ctrlKey: true, altKey: true, key: 'k' }), {
    calls: [],
    prevented: false,
  });
  assert.deepEqual(runKeyDown({ modal: null }, { ctrlKey: true, key: 'j' }), { calls: [], prevented: false });

  // Active non-search modals must never be hijacked or unmounted by Ctrl+K.
  for (const modal of ['course-import', 'course-metadata', 'todos', 'data', 'add', 'ai', 'post-class', 'batch-schedule']) {
    assert.deepEqual(
      runKeyDown({ modal }, { ctrlKey: true, key: 'k' }),
      { calls: [], prevented: false },
      `Ctrl+K must not hijack active modal "${modal}"`,
    );
  }

  // Every lock blocks Ctrl+K even when modal is null or 'search'.
  for (const lockKey of ['devRestartLocked', 'courseImportLock', 'courseMetadataLock', 'importBusy', 'backupImportLock']) {
    for (const modal of [null, 'search']) {
      assert.deepEqual(
        runKeyDown({ modal, [lockKey]: true }, { ctrlKey: true, key: 'k' }),
        { calls: [], prevented: false },
        `${lockKey} must block Ctrl+K when modal is "${String(modal)}"`,
      );
    }
  }
});
