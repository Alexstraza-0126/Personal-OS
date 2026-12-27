const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { createCanvas } = require('@napi-rs/canvas');
const { deflateSync } = require('node:zlib');

// Page one contains only RGB pixels. The optional second page has native PDF text.
function scannedPdf(mixed) {
  const canvas = createCanvas(1000, 220);
  const context = canvas.getContext('2d');
  context.fillStyle = 'white';
  context.fillRect(0, 0, 1000, 220);
  context.fillStyle = 'black';
  context.font = 'bold 100px sans-serif';
  context.fillText('2027 2027', 80, 140);
  const pixels = context.getImageData(0, 0, 1000, 220).data;
  const compressed = deflateSync(Buffer.from(pixels.filter((_, index) => index % 4 !== 3)));
  const stream = (header, data) => Buffer.concat([
    Buffer.from(`<< ${header} /Length ${data.length} >>\nstream\n`), data, Buffer.from('\nendstream'),
  ]);
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [3 0 R ${mixed ? '6 0 R' : ''}] /Count ${mixed ? 2 : 1} >>`,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 110] /Resources << /XObject << /Pic 4 0 R >> >> /Contents 5 0 R >>',
    stream('/Type /XObject /Subtype /Image /Width 1000 /Height 220 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode', compressed),
    stream('', Buffer.from('q 500 0 0 110 0 0 cm /Pic Do Q')),
  ];
  if (mixed) objects.push(
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 110] /Resources << /Font << /F 7 0 R >> >> /Contents 8 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    stream('', Buffer.from('BT /F 12 Tf 20 60 Td (Native text) Tj ET')),
  );
  const parts = [Buffer.from('%PDF-1.4\n')], positions = [];
  for (const [index, object] of objects.entries()) {
    positions.push(Buffer.concat(parts).length);
    parts.push(Buffer.from((index + 1) + ' 0 obj\n'), Buffer.from(object), Buffer.from('\nendobj\n'));
  }
  const offset = Buffer.concat(parts).length;
  parts.push(Buffer.from('xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n' +
    positions.map(pos => String(pos).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + offset + '\n%%EOF\n'));
  return Buffer.concat(parts);
}

// Windows keeps the copied native canvas module mapped for the lifetime of
// the process. Finish the entire exercise in a child before removing its files.
if (process.argv[2] === '--exercise-ocr') {
  exerciseOcr(process.argv[3]).catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  test('local page OCR requires confirmation and supersedes earlier citation versions', () => {
    const work = path.resolve(__dirname, '../work');
    fs.mkdirSync(work, { recursive: true });
    const root = fs.mkdtempSync(path.join(work, 'ocr-'));
    try {
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      execFileSync(process.execPath, [__filename, '--exercise-ocr', root], { env, stdio: 'inherit' });
    } finally {
      assert.equal(path.dirname(root), work);
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });
}

async function exerciseOcr(root) {
  const runtime = path.join(root, 'desktop-dist');
  const folder = path.join(root, 'source');
  const database = path.join(root, 'test.sqlite');
  fs.mkdirSync(folder);
  const mixed = scannedPdf(true);
  fs.writeFileSync(path.join(folder, 'mixed.pdf'), mixed);
  fs.writeFileSync(path.join(folder, 'scan.pdf'), scannedPdf(false));
  let manager;
  try {
    const { buildKnowledgeRuntime } = await import('./knowledge-build.mjs');
    const { buildCourseImport } = await import('./course-import-build.mjs');
    await buildKnowledgeRuntime(runtime);
    await buildCourseImport(runtime);
    const { KnowledgeManager } = require(path.join(runtime, 'knowledge-core.cjs'));
    const open = () => new KnowledgeManager(database, {
      parserWorkerPath: path.join(runtime, 'knowledge-parser-worker.cjs'),
      searchWorkerPath: path.join(runtime, 'knowledge-search-worker.cjs'),
    });
    manager = open();
    const source = await manager.addFolder(folder);
    await manager.scanFolder(source.id);
    const files = manager.listFiles().files;
    for (const file of files) manager.parseFile(file.hash);
    await manager.whenIdle();
    const hash = files.find(file => file.filename === 'mixed.pdf').hash;
    const single = files.find(file => file.filename === 'scan.pdf').hash;
    assert.equal(manager.getPageText(hash, 1), '');
    assert.match(manager.getPageText(hash, 2), /Native text/);
    await assert.rejects(manager.previewPdfPage(hash, 2, 'native'), /文字层/);
    const pending = manager.previewPdfPage(hash, 1, 'cancel');
    manager.cancelPdfPage('cancel');
    await assert.rejects(pending, /取消/);
    const discarded = await manager.previewPdfPage(single, 1, 'discard');
    assert.match(discarded.text, /2027/);
    manager.cancelPdfPage('discard');
    await assert.rejects(manager.acceptPdfPage('discard'), /失效/);
    const preview = await manager.previewPdfPage(hash, 1, 'accept');
    assert.match(preview.text, /2027/);
    assert.equal((await manager.searchDocuments({ query: '2027' })).totalFiles, 0);
    await manager.acceptPdfPage('accept');
    const hit = (await manager.searchDocuments({ query: '2027' })).hits[0];
    assert.equal(hit.localOcr, true);
    assert.equal(hit.pageNumber, 1);
    const citation = await manager.createCitation(hit.source);
    assert((await manager.validateCitation(citation)).valid);
    await manager.previewPdfPage(hash, 1, 'again');
    await manager.acceptPdfPage('again');
    assert.equal((await manager.validateCitation(citation)).valid, false);
    await manager.close();
    manager = open();
    assert.equal((await manager.searchDocuments({ query: '2027' })).totalFiles, 1);
    assert.equal(manager.getPageText(single, 1), '');
    assert.match(manager.getPageText(hash, 2), /Native text/);
    assert.deepEqual(fs.readFileSync(path.join(folder, 'mixed.pdf')), mixed);
    const db = new DatabaseSync(database, { readOnly: true });
    try { assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []); }
    finally { db.close(); }
  } finally {
    await manager?.close();
  }
}
