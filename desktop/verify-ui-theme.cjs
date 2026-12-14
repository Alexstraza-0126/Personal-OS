/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const postcss = require('postcss');
const { test } = require('node:test');
const root = path.resolve(__dirname, '..');
function moduleFor(file, globals = {}) {
  const scope = { exports: {}, ...globals };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, scope);
  return scope.exports;
}
const registry = moduleFor('lib/theme/themes.ts');
function fixture(saved, denied = {}) {
  const classes = new Set(['other-app-class']), values = new Map(), handlers = {};
  const document = { documentElement: { dataset: {}, classList: { toggle(name, on) { if(on) classes.add(name); else classes.delete(name); } } }, querySelector: () => null };
  const storage = { getItem() { if (denied.read) throw Error('read denied'); return saved; }, setItem(key, value) { if (denied.write) throw Error('write denied'); values.set(key, value); } };
  let subscriptions = 0;
  const api = moduleFor('lib/theme/theme-store.ts', {
    document, localStorage: storage,
    window: { addEventListener(name, callback) { handlers[name] = callback; subscriptions++; } },
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    require: name => name === './themes' ? registry : { useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot() },
  });
  return { api, classes, values, handlers, document, subscriptions: () => subscriptions };
}

void test('every registered preset supplies the same complete palette; no missing color tokens', () => {
  const css = postcss.parse(fs.readFileSync(path.join(root, 'lib/theme/themes.css'), 'utf8'));
  let contract;
  for (const theme of registry.themes) {
    const rule = css.nodes.find(node => node.type === 'rule' && node.selector.includes(`[data-theme='${theme.id}']`));
    assert(rule, theme.id);
    const names = rule.nodes.filter(node => node.prop?.startsWith('--theme-')).map(node => node.prop).sort();
    if (contract) assert.deepEqual(names, contract); else contract = names;
    assert.equal(rule.nodes.find(node => node.prop === 'color-scheme').value, theme.mode);
  }
  const files = ['lib/theme/themes.css', 'lib/theme/theme-controls.css', 'lib/theme/shell-navigation.css', 'app/globals.css', 'modules/knowledge/components/knowledge-settings.css', 'modules/fitness/styles.css', 'modules/nutrition/styles.css'];
  const all = files.map(file => fs.readFileSync(path.join(root, file), 'utf8')).join('\n');
  const defined = new Set([...all.matchAll(/(--color-[\w-]+):/g)].map(match => match[1]));
  for (const [, token] of all.matchAll(/var\((--color-[\w-]+)/g)) assert(defined.has(token), token);
  for (const file of files.slice(2)) postcss.parse(fs.readFileSync(path.join(root, file), 'utf8')).walkDecls(decl => {
    if (!/mask/.test(decl.prop)) assert.doesNotMatch(decl.value, /#[\da-f]{3,8}\b|rgba?\(/i, `${file}: ${decl.prop}`);
  });
});

void test('restore is idempotent; switching removes only the dark class and persists an isolated preference', () => {
  const f = fixture('lavender-night'); f.api.initializeTheme(); f.api.initializeTheme();
  assert.equal(f.subscriptions(), 1); assert(f.classes.has('dark'));
  for (const theme of registry.themes) {
    f.api.setTheme(theme.id);
    assert.equal(f.document.documentElement.dataset.theme, theme.id);
    assert.equal(f.classes.has('dark'), theme.mode === 'dark');
    assert(f.classes.has('other-app-class'));
    assert.equal(f.values.get(registry.THEME_STORAGE_KEY), theme.id);
  }
  assert.equal(f.values.size, 1);
  const before = f.document.documentElement.dataset.theme;
  f.api.setTheme('unknown-theme'); assert.equal(f.document.documentElement.dataset.theme, before);
});

void test('invalid saved choice and denied storage keep the app usable', () => {
  for (const saved of [null, '', 'unknown']) {
    const f = fixture(saved); f.api.initializeTheme();
    assert.equal(f.document.documentElement.dataset.theme, registry.themeConfig.defaultTheme);
  }
  const f = fixture('lavender-night', { read: true, write: true });
  f.api.initializeTheme(); assert.equal(f.api.useTheme().persistent, false);
  f.api.setTheme('sage-sand'); assert.equal(f.document.documentElement.dataset.theme, 'sage-sand');
  assert.equal(f.api.useTheme().persistent, false);
});

void test('unrelated storage events are ignored; valid choice and clear synchronize across windows', () => {
  const f = fixture(null); f.api.initializeTheme();
  f.handlers.storage({ key: 'tasks', newValue: 'lavender-night' });
  assert.equal(f.document.documentElement.dataset.theme, 'aurora-mint');
  f.handlers.storage({ key: registry.THEME_STORAGE_KEY, newValue: 'lavender-night' });
  assert(f.classes.has('dark'));
  f.handlers.storage({ key: null, newValue: null });
  assert.equal(f.document.documentElement.dataset.theme, registry.themeConfig.defaultTheme);
  assert.equal(f.classes.has('dark'), false);
});

void test('server import/initialization requires no browser storage or document', () => {
  const api = moduleFor('lib/theme/theme-store.ts', { require: name => name === './themes' ? registry : {} });
  assert.doesNotThrow(() => api.initializeTheme());
  assert.doesNotThrow(() => api.setTheme('lavender-night'));
});
