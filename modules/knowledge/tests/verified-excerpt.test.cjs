const { test } = require('node:test');
const assert = require('node:assert/strict');
const { verifiedExcerpt } = require('../components/verified-excerpt.ts');

test('verified excerpt uses public location and refuses stale data', () => {
  const make = kind => ({
    valid: true, file: { filename: 'notes.txt', path: '/private/notes.txt' },
    citation: { citationId: 'internal', fileHash: 'hash', pageNumber: 2,
      locator: { kind, startLine: 8, endLine: 9, startOffset: 5, endOffset: 7 } },
    fragment: { text: '摘录', fragmentId: 'internal' },
  });
  for (const [kind, where] of [['line_range', '第 8–9 行'], ['page', 'PDF 第 2 页（文件页序）'],
    ['slide', '第 2 张幻灯片'], ['document_text', '逻辑位置 · 第 2 段，第 6–7 个字符']]) {
    assert.equal(verifiedExcerpt(make(kind)), 'notes.txt · ' + where + '\n摘录');
    assert.equal(verifiedExcerpt({ ...make(kind), valid: false }), null);
  }
});
