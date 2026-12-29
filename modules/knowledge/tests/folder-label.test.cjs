const assert = require('node:assert/strict');
const { folderLabel } = require('../components/folder-label.ts');
const roots = ['D:/甲/课程/资料', 'E:\\乙\\课程\\资料', '/本地/论文/'].map((path, i) => ({ id: String(i), path }));
assert.deepEqual(roots.map(root => folderLabel(root, roots)), ['甲/课程/资料', '乙/课程/资料', '论文']);
assert.equal(folderLabel(roots[0], roots.slice(0, 1)), '资料');
