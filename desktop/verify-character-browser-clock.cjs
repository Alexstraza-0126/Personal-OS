const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const root = path.resolve(__dirname, '../modules/character/core');
const cache = new Map();
function load(filename) {
  if (cache.has(filename)) return cache.get(filename);
  const exports = {};
  cache.set(filename, exports);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInThisContext(`(function(exports, require) {\n${source}\n})`, { filename })(exports,
    name => load(path.resolve(path.dirname(filename), `${name}.ts`)));
  return exports;
}

test('default browser time observer clears timers with a valid native receiver through StrictMode setup/cleanup', () => {
  const timers = new Map(), events = [];
  let id = 0;
  const cancelNative = function(handle) {
    'use strict';
    // Browser Web IDL accepts a global invocation; an arbitrary clock-object receiver is illegal.
    if (this !== undefined && this.clearTimeout !== cancelNative) throw new TypeError('Illegal invocation');
    timers.delete(handle);
  };
  const target = new EventTarget(); target.document = new EventTarget(); target.document.visibilityState = 'visible';
  const filename = path.join(root, 'session.ts');
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const scope = { exports: {}, Date, console,
    setTimeout: callback => { timers.set(++id, callback); return id; },
    clearTimeout: cancelNative,
    require: name => load(path.resolve(root, `${name}.ts`)),
  };
  vm.runInNewContext(source, scope, { filename });
  const { bindCharacterTimeContext } = scope.exports;
  const channel = { emit: event => events.push(event.type) };
  // React dev StrictMode runs setup → cleanup → setup on the same owner.
  const firstCleanup = bindCharacterTimeContext(channel, target);
  assert.equal(timers.size, 1);
  assert.doesNotThrow(firstCleanup);
  assert.equal(timers.size, 0);
  const nextCleanup = bindCharacterTimeContext(channel, target);
  assert.equal(timers.size, 1);
  assert.doesNotThrow(() => target.dispatchEvent(new Event('focus')));
  assert.equal(timers.size, 1, 'focus replaces its own timer rather than leaking one');
  const callback = [...timers.values()][0];
  assert.doesNotThrow(callback, 'time-boundary rescheduling also uses the native API correctly');
  assert.equal(timers.size, 1);
  assert.doesNotThrow(nextCleanup);
  assert.equal(timers.size, 0);
  const count = events.length;
  callback(); target.dispatchEvent(new Event('focus'));
  assert.equal(events.length, count, 'disposed callbacks and focus listeners cannot revive the owner');
});
