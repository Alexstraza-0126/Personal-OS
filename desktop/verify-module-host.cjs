const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { checkGraph, checkProject } = require('../tooling/module-dev/check-dependencies.cjs');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'application/renderer-shell/registry.ts'), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const scope = { exports: {} };
vm.runInNewContext(code, scope);
const { validateRegistry } = scope.exports;
const make = (id, overrides) => ({
  id, contractVersion: 1, requires: [], optional: [], pages: [], navigation: [], dashboardCards: [], ...overrides,
});

assert.throws(() => validateRegistry([make('a'), make('a')]), /重复/);
assert.throws(() => validateRegistry([make('a', { pages: [{ id: 'x' }] }), make('b', { dashboardCards: [{ id: 'x' }] })]), /入口/);
assert.throws(() => validateRegistry([make('a', { navigation: [{ id: 'nav', target: 'x' }] })]), /导航目标/);
assert.throws(() => validateRegistry([make('a', { requires: ['b'] }), make('b', { optional: ['a'] })]), /循环/);
const states = validateRegistry([
  make('missing', { requires: ['unregistered'] }),
  make('transitive', { requires: ['missing'] }),
  make('optional', { optional: ['missing', 'unknown'] }),
  make('future', { contractVersion: 9 }),
]);
assert.equal(states.get('missing').available, false);
assert.equal(states.get('transitive').available, false);
assert.equal(states.get('optional').available, true);
assert.equal([...states.get('optional').missingOptional].join(','), 'missing,unknown');
assert.equal(states.get('future').available, false);

const options = {
  paths: { '@/*': [path.join(root, '*')], '@example-main': [path.join(root, 'modules/example/main.ts')] },
  moduleResolution: ts.ModuleResolutionKind.Bundler,
};
const virtual = new Map([
  ['modules/example/index.ts', "export { value } from './inner';"],
  ['modules/example/inner.ts', "export { value } from './index';"],
  ['modules/example/renderer.tsx', "export * from '@example-main';"],
  ['modules/example/main.ts', "export * from 'node:sqlite';"],
  ['modules/second/renderer.tsx', "import '@/modules/example/inner'; import('../example/other');"],
  ['modules/example/other.ts', 'export const value = 1;'],
  ['application/renderer-shell/example.ts', "export * from './escape';"],
  ['application/renderer-shell/escape.ts', "export * from 'node:fs';"],
  ['application/composition/legacy.ts', "import '@/app/page';"],
  ['app/page.tsx', 'export default function Home() { return null; }'],
]);
const errors = checkGraph(virtual, options, root).join('\n');
assert.match(errors, /cycle.*example\/(index|inner)/i);
assert.match(errors, /Private module import: .*second.*example\/inner/);
assert.match(errors, /Private module import: .*second.*example\/other/);
assert.match(errors, /Renderer imports main\/Node: .*renderer.*example\/main/);
assert.match(errors, /Renderer imports main\/Node: .*escape.*node:fs/);
assert.match(errors, /Undeclared legacy dependency: .*legacy.*app\/page/);
assert.deepEqual(checkProject(root), []);
console.log('PASS: static registry, required/optional dependencies, navigation, cycles, aliases, private imports and renderer boundary');
