const fs = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const { parseTable, spatialTable } = require('./tables.cjs');

const MAX_BYTES = 20 * 1024 * 1024;
function decodeCsv(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  if (buffer[0] === 0xfe && buffer[1] === 0xff) return new TextDecoder('utf-16be').decode(buffer);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { return new TextDecoder('gb18030', { fatal: true }).decode(buffer); }
}
function csvRows(text) {
  text = text.replace(/^\uFEFF/, '');
  const counts = new Map([',', '\t', ';', '|'].map(separator => [separator, 0]));
  let quote = false;
  for (const char of text.split(/\r?\n/).slice(0, 8).join('\n')) {
    if (char === '"') quote = !quote;
    if (!quote && counts.has(char)) counts.set(char, counts.get(char) + 1);
  }
  const separator = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cell = ''; quote = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') { if (quote && text[i + 1] === '"') { cell += '"'; i++; } else quote = !quote; }
    else if (char === separator && !quote) { row.push(cell); cell = ''; }
    else if (char === '\n' && !quote) { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += char;
    if (rows.length > 5000 || row.length > 100 || cell.length > 100000) throw new Error('CSV 超过行数或单元格限制');
  }
  if (quote) throw new Error('CSV 引号未闭合，请检查原文件');
  if (cell || row.length) rows.push([...row, cell.replace(/\r$/, '')]);
  return rows;
}
async function spreadsheets(buffer, source) {
  const XLSX = require('xlsx');
  const book = XLSX.read(buffer, { type: 'buffer', cellText: true, cellDates: false, bookVBA: false, sheetRows: 5001 });
  if (book.SheetNames.length > 30) throw new Error('工作表超过 30 张，请分批导出');
  return book.SheetNames.map(name => {
    const sheet = book.Sheets[name];
    const range = XLSX.utils.decode_range(sheet['!fullref'] || sheet['!ref'] || 'A1');
    if (range.e.r >= 5000 || range.e.c >= 100) throw new Error('工作表超过 5000 行或 100 列限制');
    return { rows: XLSX.utils.sheet_to_json(sheet, { header: 1, range: 0, raw: false, defval: '', blankrows: true }), merges: sheet['!merges'] ?? [], source: { ...source, sheet: name }, confidence: 0.98 };
  });
}
async function recognizeImage(buffer, source, runtime, progress) {
  const { createCanvas, loadImage } = require('@napi-rs/canvas');
  const image = await loadImage(buffer);
  if (image.width * image.height > 24_000_000 || image.width > 12000 || image.height > 12000) throw new Error('图片过大，请裁剪到课表区域（最多 2400 万像素）');
  const scale = image.width < 1600 ? Math.min(2, 1600 / image.width) : 1;
  const canvas = createCanvas(Math.round(image.width * scale), Math.round(image.height * scale));
  const context = canvas.getContext('2d'); context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(image, 0, 0, canvas.width, canvas.height);
  // Remove long grid rules from this in-memory copy; small printed strokes stay intact.
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height), { width, height } = canvas, marks = [];
  const dark = (x, y) => pixels.data[(y * width + x) * 4] < 210;
  for (let y = 0; y < height; y++) {
    let start = 0;
    for (let x = 0; x <= width; x++) { if (x < width && dark(x, y)) continue; if (x - start > width * 0.4) marks.push([start, y, x, y + 1]); start = x + 1; }
  }
  for (let x = 0; x < width; x++) {
    let start = 0;
    for (let y = 0; y <= height; y++) { if (y < height && dark(x, y)) continue; if (y - start > height * 0.25) marks.push([x, start, x + 1, y]); start = y + 1; }
  }
  for (const [x0, y0, x1, y1] of marks) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const offset = (y * width + x) * 4; pixels.data[offset] = pixels.data[offset + 1] = pixels.data[offset + 2] = 255;
  }
  context.putImageData(pixels, 0, 0);
  const { createWorker } = require('tesseract.js');
  // chi_sim also recognizes Latin text. Separate initialization avoids a Tesseract 7
  // multi-language initialization defect observed with chi_sim+eng on Windows.
  const worker = await createWorker('chi_sim', 1, { langPath: path.join(runtime, 'languages'), cacheMethod: 'none', gzip: true,
    logger: message => progress(`本地 OCR ${Math.round((message.progress ?? 0) * 100)}%`) });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' });
    let { data } = await worker.recognize(canvas.toBuffer('image/png'), {}, { text: true, tsv: true });
    if (!data.text.trim()) {
      await worker.reinitialize('eng', 1);
      await worker.setParameters({ tessedit_pageseg_mode: '11' });
      ({ data } = await worker.recognize(canvas.toBuffer('image/png'), {}, { text: true, tsv: true }));
    }
    const tokens = (data.tsv || '').split('\n').slice(1).map(line => line.split('\t')).filter(values => values[0] === '5' && values[11]?.trim()).map(values => ({
      text: values.slice(11).join('\t').trim(), x: Number(values[6]), y: Number(values[7]), h: Number(values[9]), w: Number(values[8]) }));
    // Tesseract splits Chinese headers into words. Join adjacent glyphs before layout detection.
    const joined = [], lines = [];
    for (const token of tokens.sort((a, b) => a.y - b.y)) {
      let line = lines.find(item => Math.abs(item.y - token.y) < Math.max(item.h, token.h) * 0.7);
      if (!line) { line = { y: token.y, h: token.h, tokens: [] }; lines.push(line); }
      line.tokens.push(token);
    }
    for (const line of lines) {
      let previous = null;
      for (const token of line.tokens.sort((a, b) => a.x - b.x)) {
        if (previous && token.x - previous.x - previous.w < Math.max(token.h, previous.h) * 0.7) {
          previous.text += (/\p{Script=Han}/u.test(previous.text + token.text) ? '' : ' ') + token.text;
          previous.w = token.x + token.w - previous.x;
        } else { previous = { ...token }; joined.push(previous); }
      }
    }
    return { ...spatialTable(joined, source, Math.min(0.95, data.confidence / 100)), ocr: true, text: data.text };
  } finally { await worker.terminate(); }
}
async function pdfTables(buffer, source, runtime, progress) {
  const canvas = require('@napi-rs/canvas');
  Object.assign(globalThis, { DOMMatrix: canvas.DOMMatrix, ImageData: canvas.ImageData, Path2D: canvas.Path2D });
  const pdfRoot = path.join(runtime, '..', 'pdfjs');
  const pdfjs = await import(pathToFileURL(path.join(pdfRoot, 'pdf.mjs')).href);
  const assets = name => path.join(pdfRoot, name).replace(/\\/g, '/') + '/';
  class CanvasFactory {
    create(width, height) { const target = canvas.createCanvas(width, height); return { canvas: target, context: target.getContext('2d') }; }
    reset(target, width, height) { target.canvas.width = width; target.canvas.height = height; }
    destroy(target) { target.canvas.width = 0; target.canvas.height = 0; target.canvas = null; target.context = null; }
  }
  const task = pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: true, isEvalSupported: false, useWorkerFetch: false,
    CanvasFactory,
    cMapUrl: assets('cmaps'), cMapPacked: true, standardFontDataUrl: assets('standard_fonts'), wasmUrl: assets('wasm'), verbosity: 0 });
  try {
    const document = await task.promise;
    if (document.numPages > 30) throw new Error('课表 PDF 超过 30 页，请拆分后导入');
    const tables = [];
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      progress(`PDF 第 ${pageNumber}/${document.numPages} 页`);
      const page = await document.getPage(pageNumber), viewport = page.getViewport({ scale: 1 });
      const text = await page.getTextContent();
      const tokens = text.items.filter(item => 'str' in item && item.str.trim()).map(item => ({ text: item.str, x: item.transform[4], y: viewport.height - item.transform[5], h: Math.abs(item.height), w: item.width }));
      let table = spatialTable(tokens, { ...source, page: pageNumber }, 0.95);
      if (tokens.map(item => item.text).join('').trim().length < 12) {
        const view = page.getViewport({ scale: 2 });
        if (view.width * view.height > 24_000_000) throw new Error('扫描页尺寸超过限制');
        const target = canvas.createCanvas(Math.ceil(view.width), Math.ceil(view.height));
        await page.render({ canvasContext: target.getContext('2d'), viewport: view }).promise;
        table = await recognizeImage(target.toBuffer('image/png'), { ...source, page: pageNumber }, runtime, progress);
      }
      tables.push(table); page.cleanup();
    }
    return tables;
  } finally { await task.destroy(); }
}
// Small adapter registry: new formats produce source tables, never database writes.
const parserAdapters = [
  { id: 'excel', extensions: ['.xlsx', '.xls'], async parse(buffer, source) {
    if (!(buffer.subarray(0, 2).toString() === 'PK' || buffer.subarray(0, 8).equals(Buffer.from('d0cf11e0a1b11ae1', 'hex')))) throw new Error('Excel 文件内容与扩展名不符');
    return spreadsheets(buffer, source);
  } },
  { id: 'csv', extensions: ['.csv'], async parse(buffer, source) { return [{ rows: csvRows(decodeCsv(buffer)), source, confidence: 0.98 }]; } },
  { id: 'pdf', extensions: ['.pdf'], async parse(buffer, source, { runtime, progress }) {
    if (!buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new Error('PDF 文件头无效');
    return pdfTables(buffer, source, runtime, progress);
  } },
  { id: 'image', extensions: ['.png', '.jpg', '.jpeg'], async parse(buffer, source, { runtime, progress }) {
    const png = buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')), jpeg = buffer[0] === 0xff && buffer[1] === 0xd8;
    if (!png && !jpeg) throw new Error('图片文件内容与扩展名不符');
    return [await recognizeImage(buffer, source, runtime, progress)];
  } },
];
async function parseFile(filename, options = {}, progress = () => {}) {
  const stat = await fs.stat(filename);
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error('请选择不超过 20 MiB 的课表文件');
  const buffer = await fs.readFile(filename), extension = path.extname(filename).toLowerCase();
  const source = { file: path.basename(filename), contentHash: createHash('sha256').update(buffer).digest('hex') }, runtime = options.runtime || __dirname;
  const adapter = parserAdapters.find(item => item.extensions.includes(extension));
  if (!adapter) throw new Error('支持 XLSX、XLS、CSV、PDF、PNG、JPG、JPEG');
  const tables = await adapter.parse(buffer, source, { runtime, progress });
  const rows = [], pages = [];
  for (const [tableIndex, table] of tables.entries()) {
    const parsed = parseTable(table, options.headers);
    rows.push(...parsed.rows.map((row, index) => ({ ...row, source: { ...row.source, recordKey: `${tableIndex}:${index}` } })));
    if (rows.length > 300) throw new Error('候选课程超过 300 条，请拆分导入');
    pages.push({ source: table.source, headers: parsed.headers, layout: parsed.layout, warning: parsed.warning, ocr: Boolean(table.ocr),
      text: (table.text || table.rows.map(row => row.join(' | ')).join('\n')).slice(0, 30000) });
  }
  return { rows, pages };
}
module.exports = { parseFile, csvRows, decodeCsv, parserAdapters };
