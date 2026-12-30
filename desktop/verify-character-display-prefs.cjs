/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const repoRoot = path.resolve(__dirname, '..');
const cache = new Map();

function loadModule(filename) {
  if (cache.has(filename)) return cache.get(filename).exports;
  const loaded = { exports: {} };
  cache.set(filename, loaded);
  try {
    const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    }).outputText;
    vm.runInThisContext(`(function(exports, require, module) {\n${source}\n})`, { filename })(
      loaded.exports,
      (name) => {
        assert(!name.endsWith('.css'), `Node-tested module ${filename} must not import CSS directly: ${name}`);
        if (name.endsWith('.png?url')) {
          return { __esModule: true, default: path.basename(name.slice(0, -4)) };
        }
        if (name === '@/components/ui/button') {
          return {
            __esModule: true,
            Button: ({ variant: _variant, size: _size, ...props }) => React.createElement('button', props),
          };
        }
        if (!name.startsWith('.')) return require(name);
        const target = path.resolve(path.dirname(filename), name);
        for (const candidate of [`${target}.ts`, `${target}.tsx`, path.join(target, 'index.ts')]) {
          if (fs.existsSync(candidate)) return loadModule(candidate);
        }
        return require(target);
      },
      loaded,
    );
  } catch (error) {
    cache.delete(filename);
    throw error;
  }
  return loaded.exports;
}

function createMemoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(String(key), String(value));
    },
    removeItem(key) {
      data.delete(String(key));
    },
  };
}

function createEventTargetMock() {
  const listeners = new Map();
  const addEventListener = (type, listener) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(listener);
  };
  const removeEventListener = (type, listener) => {
    listeners.get(type)?.delete(listener);
  };
  return {
    listeners,
    addEventListener,
    removeEventListener,
    dispatch(type, event) {
      const bucket = listeners.get(type);
      if (!bucket) return;
      for (const listener of Array.from(bucket)) listener(event);
    },
    count(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function createCharacterRig() {
  const { createCharacterSession } = loadModule(path.join(repoRoot, 'modules/character/index.ts'));
  const { resolveCharacterRenderModel } = loadModule(
    path.join(repoRoot, 'modules/character/core/presentation/render-model.ts'),
  );
  let now = 0;
  let seq = 0;
  const timers = new Map();
  const session = createCharacterSession({
    now: () => now,
    schedule: (callback, delay) => {
      const id = ++seq;
      timers.set(id, { callback, at: now + delay, active: true });
      return id;
    },
    cancel: (handle) => {
      const entry = timers.get(handle);
      if (entry) entry.active = false;
    },
  });
  return {
    session,
    emit: (event) => session.emit(event),
    snapshot: () => session.source.getSnapshot(),
    model: (options) => resolveCharacterRenderModel(session.source.getSnapshot(), options),
    advance(target) {
      now = target;
      for (const timer of timers.values()) {
        if (timer.active && timer.at <= now) {
          timer.active = false;
          timer.callback();
        }
      }
    },
  };
}

test('display-preferences: defaults, round-trip persistence and strict key isolation', () => {
  const prefs = loadModule(path.join(repoRoot, 'modules/character/core/display-preferences.ts'));
  assert.equal(prefs.CHARACTER_DISPLAY_STORAGE_KEY, 'personal-os.character-display.v1');
  assert.deepEqual(prefs.REDUCED_MOTION_MODES, ['system', 'reduce', 'full']);
  assert.deepEqual(prefs.DEFAULT_CHARACTER_DISPLAY_PREFERENCES, {
    ambientEnabled: true,
    reducedMotionMode: 'system',
    showStatusCaption: true,
  });
  assert(Object.isFrozen(prefs.DEFAULT_CHARACTER_DISPLAY_PREFERENCES));

  const storage = createMemoryStorage();
  assert.deepEqual(prefs.readCharacterDisplayPreferences(storage), prefs.DEFAULT_CHARACTER_DISPLAY_PREFERENCES);

  const saved = prefs.writeCharacterDisplayPreferences(
    { ambientEnabled: false, reducedMotionMode: 'reduce', showStatusCaption: false },
    storage,
  );
  assert.equal(saved.persisted, true);
  assert(Object.isFrozen(saved.preferences));
  assert.equal(storage.data.size, 1);
  assert(storage.data.has('personal-os.character-display.v1'));

  const loaded = prefs.readCharacterDisplayPreferences(storage);
  assert(Object.isFrozen(loaded));
  assert.deepEqual(loaded, {
    ambientEnabled: false,
    reducedMotionMode: 'reduce',
    showStatusCaption: false,
  });
});

test('display-preferences: corrupt JSON, wrong types, and prototype payloads are sanitized cleanly', () => {
  const prefs = loadModule(path.join(repoRoot, 'modules/character/core/display-preferences.ts'));

  for (const invalid of [null, undefined, '', '   ', '{broken', 'null', '[]', '"reduce"', '123', 'true']) {
    assert.deepEqual(prefs.parseCharacterDisplayPreferences(invalid), prefs.DEFAULT_CHARACTER_DISPLAY_PREFERENCES);
  }

  // Valid fields survive while invalid fields revert to defaults.
  assert.deepEqual(
    prefs.parseCharacterDisplayPreferences(
      JSON.stringify({ ambientEnabled: false, reducedMotionMode: 'turbo', showStatusCaption: 'yes' }),
    ),
    { ambientEnabled: false, reducedMotionMode: 'system', showStatusCaption: true },
  );

  // Prototype properties must never be accepted.
  const inherited = Object.create({
    ambientEnabled: false,
    reducedMotionMode: 'reduce',
    showStatusCaption: false,
  });
  assert.deepEqual(
    prefs.sanitizeCharacterDisplayPreferences(inherited),
    prefs.DEFAULT_CHARACTER_DISPLAY_PREFERENCES,
  );
  assert.deepEqual(
    prefs.parseCharacterDisplayPreferences('{"__proto__":{"ambientEnabled":false,"reducedMotionMode":"reduce"}}'),
    prefs.DEFAULT_CHARACTER_DISPLAY_PREFERENCES,
  );

  for (const badMode of ['constructor', '__proto__', 'toString', '', null, undefined, true, ['reduce']]) {
    assert.equal(prefs.isReducedMotionMode(badMode), false);
  }
  for (const goodMode of ['system', 'reduce', 'full']) {
    assert.equal(prefs.isReducedMotionMode(goodMode), true);
  }
});

test('display-preferences: SSR null storage, SecurityError and QuotaExceededError fall back to memory without throwing', () => {
  const prefs = loadModule(path.join(repoRoot, 'modules/character/core/display-preferences.ts'));

  // SSR / missing storage
  assert.deepEqual(prefs.readCharacterDisplayPreferences(null), prefs.DEFAULT_CHARACTER_DISPLAY_PREFERENCES);
  const ssrWrite = prefs.writeCharacterDisplayPreferences(
    { ambientEnabled: false, reducedMotionMode: 'full', showStatusCaption: false },
    null,
  );
  assert.equal(ssrWrite.persisted, false);
  assert.deepEqual(ssrWrite.preferences, {
    ambientEnabled: false,
    reducedMotionMode: 'full',
    showStatusCaption: false,
  });

  const ssrStore = prefs.createCharacterDisplayPreferencesStore({ storage: null, target: null });
  assert.deepEqual(ssrStore.getSnapshot(), prefs.DEFAULT_CHARACTER_DISPLAY_PREFERENCES);
  const observed = [];
  const off = ssrStore.subscribe((next) => observed.push(next));
  ssrStore.update({ ambientEnabled: false, reducedMotionMode: 'reduce' });
  assert.equal(ssrStore.isMemoryFallback(), true);
  assert.deepEqual(ssrStore.getSnapshot(), {
    ambientEnabled: false,
    reducedMotionMode: 'reduce',
    showStatusCaption: true,
  });
  assert.equal(observed.length, 1);
  off();

  // QuotaExceededError on setItem
  const quotaStorage = {
    getItem: () => JSON.stringify({ ambientEnabled: true, reducedMotionMode: 'system', showStatusCaption: true }),
    setItem: () => {
      const error = new Error('Storage quota exceeded');
      error.name = 'QuotaExceededError';
      throw error;
    },
  };
  const quotaWrite = prefs.writeCharacterDisplayPreferences(
    { ambientEnabled: false, reducedMotionMode: 'reduce', showStatusCaption: false },
    quotaStorage,
  );
  assert.equal(quotaWrite.persisted, false);

  const quotaStore = prefs.createCharacterDisplayPreferencesStore({ storage: quotaStorage, target: null });
  quotaStore.update({ reducedMotionMode: 'reduce', showStatusCaption: false });
  assert.equal(quotaStore.isMemoryFallback(), true);
  // Subsequent snapshot reads preserve in-memory choice instead of reverting to stale storage.
  assert.deepEqual(quotaStore.getSnapshot(), {
    ambientEnabled: true,
    reducedMotionMode: 'reduce',
    showStatusCaption: false,
  });

  // SecurityError on getItem
  const throwingStorage = {
    getItem: () => {
      const error = new Error('Access denied');
      error.name = 'SecurityError';
      throw error;
    },
    setItem: () => {
      throw new Error('Access denied');
    },
  };
  assert.deepEqual(
    prefs.readCharacterDisplayPreferences(throwingStorage),
    prefs.DEFAULT_CHARACTER_DISPLAY_PREFERENCES,
  );
});

test('display-preferences: cross-tab storage event sync updates subscribers and detaches cleanly', () => {
  const prefs = loadModule(path.join(repoRoot, 'modules/character/core/display-preferences.ts'));
  const storage = createMemoryStorage();
  const target = createEventTargetMock();
  const store = prefs.createCharacterDisplayPreferencesStore({ storage, target });

  assert.equal(target.count('storage'), 0, 'listener attaches lazily when subscribed');
  const seen = [];
  const unsubscribe = store.subscribe((next) => seen.push(next));
  assert.equal(target.count('storage'), 1);

  // Unrelated key does not fire updates.
  target.dispatch('storage', { key: 'unrelated-key', newValue: '{"ambientEnabled":false}', storageArea: storage });
  assert.equal(seen.length, 0);

  // Same key updates store with sanitized payload.
  const payload = JSON.stringify({ ambientEnabled: false, reducedMotionMode: 'full', showStatusCaption: false });
  storage.setItem(prefs.CHARACTER_DISPLAY_STORAGE_KEY, payload);
  target.dispatch('storage', {
    key: prefs.CHARACTER_DISPLAY_STORAGE_KEY,
    newValue: payload,
    storageArea: storage,
  });
  assert.equal(seen.length, 1);
  assert.deepEqual(store.getSnapshot(), {
    ambientEnabled: false,
    reducedMotionMode: 'full',
    showStatusCaption: false,
  });

  // Clear storage event (key === null) resets to defaults.
  storage.removeItem(prefs.CHARACTER_DISPLAY_STORAGE_KEY);
  target.dispatch('storage', { key: null, newValue: null, storageArea: storage });
  assert.equal(seen.length, 2);
  assert.deepEqual(store.getSnapshot(), prefs.DEFAULT_CHARACTER_DISPLAY_PREFERENCES);

  // Corrupted cross-tab payload falls back safely.
  store.update({ ambientEnabled: false });
  target.dispatch('storage', {
    key: prefs.CHARACTER_DISPLAY_STORAGE_KEY,
    newValue: '{corrupt-json',
    storageArea: storage,
  });
  assert.deepEqual(store.getSnapshot(), prefs.DEFAULT_CHARACTER_DISPLAY_PREFERENCES);

  unsubscribe();
  assert.equal(target.count('storage'), 0, 'listener cleans up once all subscribers detach');
});

test('resolveReducedMotion covers all 3 modes and system matchMedia helpers are SSR-safe', () => {
  const prefs = loadModule(path.join(repoRoot, 'modules/character/core/display-preferences.ts'));

  assert.equal(prefs.resolveReducedMotion('system', false), false);
  assert.equal(prefs.resolveReducedMotion('system', true), true);
  assert.equal(prefs.resolveReducedMotion('reduce', false), true);
  assert.equal(prefs.resolveReducedMotion('reduce', true), true);
  assert.equal(prefs.resolveReducedMotion('full', false), false);
  assert.equal(prefs.resolveReducedMotion('full', true), false);

  // Guarded when window or matchMedia is absent.
  assert.equal(prefs.readSystemReducedMotion(null), false);
  assert.equal(prefs.readSystemReducedMotion({}), false);
  assert.equal(
    prefs.readSystemReducedMotion({
      matchMedia: () => {
        throw new Error('unsupported');
      },
    }),
    false,
  );
  const noop = prefs.subscribeSystemReducedMotion(() => {
    assert.fail('must not fire without matchMedia');
  }, null);
  assert.doesNotThrow(noop);

  // Modern MediaQueryList addEventListener / removeEventListener
  const mediaTarget = createEventTargetMock();
  let matches = true;
  const modernWindow = {
    matchMedia(query) {
      assert.equal(query, '(prefers-reduced-motion: reduce)');
      return {
        get matches() {
          return matches;
        },
        addEventListener: mediaTarget.addEventListener,
        removeEventListener: mediaTarget.removeEventListener,
      };
    },
  };
  assert.equal(prefs.readSystemReducedMotion(modernWindow), true);
  const updates = [];
  const stopModern = prefs.subscribeSystemReducedMotion((value) => updates.push(value), modernWindow);
  assert.equal(mediaTarget.count('change'), 1);
  matches = false;
  mediaTarget.dispatch('change', { matches: false });
  matches = true;
  mediaTarget.dispatch('change', { matches: true });
  assert.deepEqual(updates, [false, true]);
  stopModern();
  assert.equal(mediaTarget.count('change'), 0);

  // Legacy addListener / removeListener fallback
  let legacyListener = null;
  const legacyWindow = {
    matchMedia: () => ({
      matches: false,
      addListener: (fn) => {
        legacyListener = fn;
      },
      removeListener: (fn) => {
        if (legacyListener === fn) legacyListener = null;
      },
    }),
  };
  const legacyUpdates = [];
  const stopLegacy = prefs.subscribeSystemReducedMotion((value) => legacyUpdates.push(value), legacyWindow);
  assert.equal(typeof legacyListener, 'function');
  legacyListener({ matches: true });
  assert.deepEqual(legacyUpdates, [true]);
  stopLegacy();
  assert.equal(legacyListener, null);
});

test('describeCharacterStatus produces concise, frozen Chinese companion captions across key states', () => {
  const { describeCharacterStatus } = loadModule(path.join(repoRoot, 'modules/character/core/status-caption.ts'));
  const rig = createCharacterRig();

  // Idle daytime
  const idleCaption = describeCharacterStatus(rig.model());
  assert(Object.isFrozen(idleCaption));
  assert.equal(idleCaption.label, '待机');
  assert(idleCaption.detail.length > 0);
  assert.equal(idleCaption.announcement, `${idleCaption.label}：${idleCaption.detail}`);

  // Morning & evening idle
  rig.emit({ type: 'morning_period' });
  const morning = describeCharacterStatus(rig.model());
  assert.equal(morning.label, '待机');
  assert.match(morning.detail, /早安/);

  rig.emit({ type: 'evening_period' });
  const evening = describeCharacterStatus(rig.model());
  assert.equal(evening.label, '待机');
  assert.match(evening.detail, /晚间/);
  rig.emit({ type: 'daytime_period' });

  // Hover companion state
  rig.emit({ type: 'user_hover_character' });
  assert.equal(describeCharacterStatus(rig.model()).label, '专注陪伴');
  rig.emit({ type: 'user_leave_character' });

  // Typing listening state
  rig.emit({ type: 'user_interaction_started' });
  assert.equal(describeCharacterStatus(rig.model()).label, '专注陪伴');
  rig.emit({ type: 'user_interaction_ended' });

  // Thinking stages: normal -> waiting (10s) -> reassuring (30s)
  rig.emit({ type: 'user_message_received', requestId: 'req-1', empathy: true });
  rig.emit({ type: 'ai_thinking_start', requestId: 'req-1' });
  const empathyListen = describeCharacterStatus(rig.model());
  assert.equal(empathyListen.label, '专注陪伴');
  assert.equal(empathyListen.tone, 'warm');

  rig.advance(360);
  const thinkingNormal = describeCharacterStatus(rig.model());
  assert.equal(thinkingNormal.label, '思考中');

  rig.advance(10000);
  const thinkingWaiting = describeCharacterStatus(rig.model());
  assert.equal(thinkingWaiting.label, '思考中');
  assert.notEqual(thinkingWaiting.detail, thinkingNormal.detail);

  rig.advance(30000);
  const thinkingReassuring = describeCharacterStatus(rig.model());
  assert.equal(thinkingReassuring.label, '思考中');
  assert.notEqual(thinkingReassuring.detail, thinkingWaiting.detail);

  // Speaking with empathy
  rig.emit({ type: 'ai_response_start', requestId: 'req-1' });
  const empathySpeak = describeCharacterStatus(rig.model());
  assert.equal(empathySpeak.label, '温柔回应');
  assert.equal(empathySpeak.tone, 'warm');
  rig.emit({ type: 'ai_response_end', requestId: 'req-1' });

  // Celebrating (business_completed)
  rig.emit({ type: 'business_completed' });
  const celebrating = describeCharacterStatus(rig.model());
  assert.equal(celebrating.label, '轻度庆祝');
  assert.equal(celebrating.tone, 'celebrate');
  rig.advance(35000);

  // Sleepy (idle after 60s)
  rig.advance(95000);
  const sleepy = describeCharacterStatus(rig.model());
  assert.equal(sleepy.label, '休息中');
  assert.equal(sleepy.tone, 'rest');

  // Click to wake -> curious
  rig.emit({ type: 'user_clicked_character' });
  const waking = describeCharacterStatus(rig.model());
  assert.equal(waking.label, '醒来回应');

  // Planning failure -> surprised
  rig.emit({ type: 'planning_failed' });
  const surprised = describeCharacterStatus(rig.model());
  assert.equal(surprised.tone, 'alert');

  // Planning success -> happy
  rig.emit({ type: 'planning_success' });
  const happy = describeCharacterStatus(rig.model());
  assert.equal(happy.tone, 'celebrate');

  rig.session.dispose();
});

test('CharacterView wires reducedMotion into resolveCharacterRenderModel and renders subtle aria-live caption', () => {
  const { CharacterView } = loadModule(path.join(repoRoot, 'modules/character/components/CharacterView.tsx'));
  const { SpriteCharacterRenderer } = loadModule(
    path.join(repoRoot, 'modules/character/components/SpriteCharacterRenderer.tsx'),
  );
  const rig = createCharacterRig();
  rig.emit({ type: 'ai_thinking_start', requestId: 'r1' });

  // Capture resolved render model with explicit reducedMotion=true
  let capturedReduced = null;
  const spyRenderer = ({ model }) => {
    capturedReduced = model;
    return React.createElement('span', { className: 'spy-renderer' });
  };
  const reducedHtml = renderToStaticMarkup(
    React.createElement(CharacterView, {
      source: rig.session.source,
      renderer: spyRenderer,
      variant: 'chat',
      reducedMotion: true,
      reducedMotionMode: 'reduce',
      showStatusCaption: true,
    }),
  );
  assert.equal(capturedReduced.reducedMotion, true);
  assert.equal(capturedReduced.motionMode, 'reduce');
  assert.equal(capturedReduced.transition.durationMs, 0);
  assert.match(reducedHtml, /aria-live="polite"/);
  assert.match(reducedHtml, /思考中/);

  // Explicit reducedMotion=false keeps animated transition duration (200ms)
  let capturedFull = null;
  renderToStaticMarkup(
    React.createElement(CharacterView, {
      source: rig.session.source,
      renderer: ({ model }) => {
        capturedFull = model;
        return React.createElement('span');
      },
      variant: 'chat',
      reducedMotion: false,
      reducedMotionMode: 'full',
      showStatusCaption: false,
    }),
  );
  assert.equal(capturedFull.reducedMotion, false);
  assert.equal(capturedFull.motionMode, 'full');
  assert.equal(capturedFull.transition.durationMs, 200);

  // SpriteCharacterRenderer reflects reducedMotion attributes & caption toggles off cleanly
  const spriteReduced = renderToStaticMarkup(
    React.createElement(CharacterView, {
      source: rig.session.source,
      renderer: SpriteCharacterRenderer,
      variant: 'chat',
      reducedMotion: true,
      reducedMotionMode: 'reduce',
      showStatusCaption: false,
    }),
  );
  assert.match(spriteReduced, /data-reduced-motion="true"/);
  assert.match(spriteReduced, /data-motion-mode="reduce"/);
  assert.doesNotMatch(spriteReduced, /character-status-caption/);

  // Backward-compatible minimal call (no new props) renders safely in SSR without window/matchMedia
  const defaultHtml = renderToStaticMarkup(
    React.createElement(CharacterView, {
      source: rig.session.source,
      renderer: SpriteCharacterRenderer,
      variant: 'chat',
    }),
  );
  assert.match(defaultHtml, /character-motion-stage/);
  assert.match(defaultHtml, /data-reduced-motion="false"/);
  assert.match(defaultHtml, /aria-live="polite"/);

  rig.session.dispose();
});

test('useCharacterDisplay & CharacterDisplayOptions preserve backward compatibility and persist preferences', () => {
  const display = loadModule(path.join(repoRoot, 'modules/character/components/character-display.tsx'));
  const prefs = loadModule(path.join(repoRoot, 'modules/character/core/display-preferences.ts'));

  // Isolated store backing useCharacterDisplay
  const storage = createMemoryStorage();
  const store = prefs.createCharacterDisplayPreferencesStore({ storage, target: null });
  let controls = null;
  function Harness() {
    controls = display.useCharacterDisplay(store);
    return React.createElement(display.CharacterDisplayOptions, controls);
  }

  const initialHtml = renderToStaticMarkup(React.createElement(Harness));
  // Backward-compatible keys
  assert.equal(controls.ambientEnabled, true);
  assert.equal(typeof controls.toggleAmbient, 'function');
  // Extended controls
  assert.equal(controls.reducedMotionMode, 'system');
  assert.equal(controls.reducedMotion, false);
  assert.equal(controls.systemReducedMotion, false);
  assert.equal(controls.showStatusCaption, true);
  assert.equal(typeof controls.setReducedMotionMode, 'function');
  assert.equal(typeof controls.cycleReducedMotionMode, 'function');
  assert.equal(typeof controls.toggleStatusCaption, 'function');
  assert.equal(typeof controls.resetDisplayPreferences, 'function');

  // Accessible controls rendered
  assert.match(initialHtml, /aria-label="角色环境光"/);
  assert.match(initialHtml, /aria-label="角色动效模式"/);
  assert.match(initialHtml, /aria-label="角色陪伴状态提示"/);
  assert.match(initialHtml, /跟随系统/);
  assert.match(initialHtml, /减弱动效/);
  assert.match(initialHtml, /完整动效/);

  // Mutating through hook controls persists under personal-os.character-display.v1
  controls.toggleAmbient();
  controls.setReducedMotionMode('reduce');
  controls.toggleStatusCaption();
  assert.deepEqual(JSON.parse(storage.getItem('personal-os.character-display.v1')), {
    ambientEnabled: false,
    reducedMotionMode: 'reduce',
    showStatusCaption: false,
  });

  // Cycle mode helper cycles reduce -> full -> system -> reduce
  controls.cycleReducedMotionMode();
  assert.equal(store.getSnapshot().reducedMotionMode, 'full');
  controls.cycleReducedMotionMode();
  assert.equal(store.getSnapshot().reducedMotionMode, 'system');

  // Reset restores defaults
  controls.resetDisplayPreferences();
  assert.deepEqual(store.getSnapshot(), prefs.DEFAULT_CHARACTER_DISPLAY_PREFERENCES);

  // Cycle-button fallback when setReducedMotionMode is omitted
  const cycleBtnHtml = renderToStaticMarkup(
    React.createElement(display.CharacterDisplayOptions, {
      ambientEnabled: true,
      toggleAmbient: () => {},
      reducedMotionMode: 'reduce',
      cycleReducedMotionMode: () => {},
      reducedMotion: true,
    }),
  );
  assert.match(cycleBtnHtml, /aria-label="角色动效模式"/);
  assert.match(cycleBtnHtml, /减弱动效/);

  // Explicit setters and syncFromStorage
  controls.setAmbientEnabled(false);
  controls.setShowStatusCaption(false);
  assert.equal(store.getSnapshot().ambientEnabled, false);
  assert.equal(store.getSnapshot().showStatusCaption, false);
  storage.setItem(
    'personal-os.character-display.v1',
    JSON.stringify({ ambientEnabled: true, reducedMotionMode: 'full', showStatusCaption: true }),
  );
  store.syncFromStorage();
  assert.deepEqual(store.getSnapshot(), {
    ambientEnabled: true,
    reducedMotionMode: 'full',
    showStatusCaption: true,
  });

  // Legacy CharacterDisplayOptions call with ONLY { ambientEnabled, toggleAmbient } still works cleanly
  const legacyHtml = renderToStaticMarkup(
    React.createElement(
      display.CharacterDisplayOptions,
      { ambientEnabled: false, toggleAmbient: () => {} },
      React.createElement('span', null, '连接设置'),
    ),
  );
  assert.match(legacyHtml, /aria-label="角色环境光"/);
  assert.match(legacyHtml, /aria-pressed="false"/);
  assert.match(legacyHtml, /连接设置/);
  assert.doesNotMatch(legacyHtml, /角色动效模式/);
});

test('CharacterView client subscription reacts to matchMedia and shared preference store updates', () => {
  const filename = path.join(repoRoot, 'modules/character/components/CharacterView.tsx');
  const prefs = loadModule(path.join(repoRoot, 'modules/character/core/display-preferences.ts'));
  const rig = createCharacterRig();
  rig.emit({ type: 'ai_thinking_start', requestId: 'client-1' });

  // Simulate client-side React useSyncExternalStore (invoking getSnapshot, not getServerSnapshot)
  const cleanups = [];
  const clientReact = {
    ...React,
    useSyncExternalStore(subscribe, getSnapshot) {
      cleanups.push(subscribe(() => {}));
      return getSnapshot();
    },
  };
  const transpiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  const viewExports = {};
  vm.runInThisContext(`(function(exports, require) {\n${transpiled}\n})`, { filename })(viewExports, (name) => {
    if (name === 'react') return clientReact;
    if (!name.startsWith('.')) return require(name);
    const target = path.resolve(path.dirname(filename), name);
    for (const candidate of [`${target}.ts`, `${target}.tsx`, path.join(target, 'index.ts')]) {
      if (fs.existsSync(candidate)) return loadModule(candidate);
    }
    return require(target);
  });

  const previousWindow = globalThis.window;
  const mediaTarget = createEventTargetMock();
  let systemPrefersReduced = true;
  globalThis.window = {
    addEventListener: mediaTarget.addEventListener,
    removeEventListener: mediaTarget.removeEventListener,
    matchMedia: () => ({
      get matches() {
        return systemPrefersReduced;
      },
      addEventListener: mediaTarget.addEventListener,
      removeEventListener: mediaTarget.removeEventListener,
    }),
  };

  try {
    prefs.characterDisplayPreferencesStore.reset();
    let captured = null;
    const spy = ({ model }) => {
      captured = model;
      return React.createElement('span');
    };

    // Default 'system' mode with OS prefers-reduced-motion: reduce -> reducedMotion=true, durationMs=0
    const sysReducedHtml = renderToStaticMarkup(
      React.createElement(viewExports.CharacterView, { source: rig.session.source, renderer: spy, variant: 'chat' }),
    );
    assert.equal(captured.reducedMotion, true);
    assert.equal(captured.motionMode, 'system');
    assert.equal(captured.transition.durationMs, 0);
    assert.match(sysReducedHtml, /aria-live="polite"/);

    // Switching shared store to 'full' overrides OS reduced motion -> reducedMotion=false, durationMs=200
    prefs.characterDisplayPreferencesStore.update({ reducedMotionMode: 'full', showStatusCaption: false, ambientEnabled: false });
    const fullHtml = renderToStaticMarkup(
      React.createElement(viewExports.CharacterView, { source: rig.session.source, renderer: spy, variant: 'chat' }),
    );
    assert.equal(captured.reducedMotion, false);
    assert.equal(captured.motionMode, 'full');
    assert.equal(captured.transition.durationMs, 200);
    assert.equal(captured.ambientMode, 'off');
    assert.doesNotMatch(fullHtml, /character-status-caption/);

    // Switching OS to no-preference + store to 'reduce' still forces reducedMotion=true
    systemPrefersReduced = false;
    prefs.characterDisplayPreferencesStore.update({ reducedMotionMode: 'reduce', showStatusCaption: true, ambientEnabled: true });
    const forcedReduceHtml = renderToStaticMarkup(
      React.createElement(viewExports.CharacterView, { source: rig.session.source, renderer: spy, variant: 'chat' }),
    );
    assert.equal(captured.reducedMotion, true);
    assert.equal(captured.motionMode, 'reduce');
    assert.equal(captured.transition.durationMs, 0);
    assert.equal(captured.ambientMode, 'focused');
    assert.match(forcedReduceHtml, /思考中/);
  } finally {
    for (const stop of cleanups) stop();
    prefs.characterDisplayPreferencesStore.reset();
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    rig.session.dispose();
  }
});

test('describeCharacterStatus covers startup, shy, reminding, suggestion and non-empathy speech cleanly', () => {
  const { describeCharacterStatus } = loadModule(path.join(repoRoot, 'modules/character/core/status-caption.ts'));

  assert.equal(describeCharacterStatus({ state: 'idle', startupActive: true }).label, '准备就绪');
  assert.equal(describeCharacterStatus({ state: 'idle', transition: { waking: true } }).label, '重新就位');
  assert.equal(describeCharacterStatus({ state: 'shy' }).label, '轻轻点头');
  assert.equal(describeCharacterStatus({ state: 'reminding' }).label, '轻声提醒');
  assert.equal(describeCharacterStatus({ state: 'curious', interactionSequence: 'attention-curious' }).label, '互动回应');
  assert.equal(describeCharacterStatus({ state: 'curious' }).label, '发现线索');
  assert.equal(describeCharacterStatus({ state: 'speaking', empathyActive: false }).label, '回应中');
  assert.equal(describeCharacterStatus({ state: 'listening', conversationPhase: 'listening', empathyActive: false }).label, '倾听中');
});

test('public character index exports pure preference & caption APIs and CSS stays theme-token-only', () => {
  const entry = loadModule(path.join(repoRoot, 'modules/character/index.ts'));
  assert.equal(entry.CHARACTER_DISPLAY_STORAGE_KEY, 'personal-os.character-display.v1');
  assert.equal(typeof entry.resolveReducedMotion, 'function');
  assert.equal(typeof entry.describeCharacterStatus, 'function');
  assert.equal(typeof entry.createCharacterDisplayPreferencesStore, 'function');

  const css = fs.readFileSync(path.join(repoRoot, 'modules/character/components/character.css'), 'utf8');
  assert.match(css, /\.character-status-caption/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, 'character.css must use theme tokens, not hardcoded hex colors');
});
