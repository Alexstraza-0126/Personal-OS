const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const scope = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../modules/knowledge/material-browser.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, scope);
const { matchesMaterialName, materialKind, sortMaterials } = scope.exports;
assert(matchesMaterialName('半导体 第２章.PDF', '半导体 2 pdf'));
assert(!matchesMaterialName('半导体.pdf', '光学'));
const files = [
  { name: '第10章.pdf', extension: 'pdf', size: 10, addedAt: '2026-09-02' },
  { name: '第2章.pdf', extension: 'pdf', size: 20, addedAt: '2026-09-01' },
  { name: '演示.PPTX', extension: 'PPTX', size: 5, addedAt: '2026-09-03' },
];
assert.equal(sortMaterials(files.slice(0, 2), 'name', false)[0].name, '第2章.pdf');
assert.equal(sortMaterials(files, 'size', false)[0].size, 20);
assert.equal(sortMaterials(files, 'newest', false)[0].name, '演示.PPTX');
assert.equal(sortMaterials(files, 'oldest', false)[0].name, '第2章.pdf');
assert.equal(materialKind(files[2]), '演示文稿 / PPT');
const grouped = sortMaterials(files, 'name', true).map(materialKind);
assert.equal(grouped.filter((kind) => kind === 'PDF').length, 2);
assert(Math.abs(grouped.indexOf('PDF') - grouped.lastIndexOf('PDF')) === 1);
assert.equal(files[0].name, '第10章.pdf', 'Sorting must not mutate persisted metadata');
console.log('PASS: keyword search, width/case normalization, natural sorting, date/size sorting, automatic grouping and immutable metadata');
