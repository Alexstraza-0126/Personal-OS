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
    ['slide', '第 2 张幻灯片'], ['document_text', '全文第 6–7 个字符']]) {
    assert.equal(verifiedExcerpt(make(kind)), 'notes.txt · ' + where + '\n摘录');
    assert.equal(verifiedExcerpt({ ...make(kind), valid: false }), null);
  }
});

test('a later paragraph on the single DOCX logical page uses absolute offsets', () => {
  const fullText = '甲'.repeat(480) + '\n' + '乙'.repeat(361) + '尾词';
  const result = verifiedExcerpt({ valid: true, file: { filename: '讲义.docx' },
    citation: { pageNumber: 1, locator: { kind: 'document_text', startOffset: 781, endOffset: fullText.length } },
    fragment: { text: fullText.slice(781) } });
  assert.equal(result, '讲义.docx · 全文第 782–844 个字符\n' + fullText.slice(781));
  assert.doesNotMatch(result, /第 1 段/);
});
