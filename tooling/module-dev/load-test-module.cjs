const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file);
  const scope = { exports: {}, structuredClone, Date, Error, console, AbortController, setTimeout, clearTimeout, require: (specifier) => specifier.endsWith('.mjs') ? require(path.resolve(path.dirname(file), specifier)) : specifier.startsWith('.') ? load(path.resolve(path.dirname(file), specifier + '.ts')) : require(specifier) };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, scope);
  cache.set(file, scope.exports); return scope.exports;
}
module.exports = { load };
