const assert = require('node:assert/strict');
const { visibleMaterials } = require('../material-browser.ts');
const subject = { id: 'a', name: '高数' };
const files = ['期末', '期中/测试', '', '其它'].map((folder, id) =>
  ({ courseId: id === 3 ? 'b' : 'a', folder, name: id === 2 ? '课程' : '复习提纲.pdf', id }));
const matches = visibleMaterials(files, subject, '期末', '提纲');
assert.deepEqual(matches.map(file => file.folder), ['期末', '期中/测试']);
assert.equal(matches[1], files[1]);
assert.deepEqual(visibleMaterials(files, subject, '期末', ' '), [files[0]]);
assert.deepEqual(visibleMaterials(files, subject, '', '高数'), files.slice(0, 3));
