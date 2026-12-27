// A separate, short-lived worker. Load the packaged OCR dependencies only on request.
const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');
const { pathToFileURL } = require('node:url');
const { createRequire } = require('node:module');
const { readIndexedSource } = require('./knowledge-core.cjs');

async function recognize({ file, pageNumber }) {
  const { data, extension } = await readIndexedSource(file);
  if (extension.toLowerCase() !== 'pdf') throw Error('仅支持 PDF');
  const runtime = path.join(__dirname, 'course-import');
  const local = createRequire(path.join(runtime, 'parsers.cjs'));
  const canvas = local('@napi-rs/canvas');
  Object.assign(globalThis, { DOMMatrix: canvas.DOMMatrix, ImageData: canvas.ImageData, Path2D: canvas.Path2D });
  const pdf = path.join(__dirname, 'pdfjs');
  const pdfjs = await import(pathToFileURL(path.join(pdf, 'pdf.mjs')).href);
  class CanvasFactory {
    create(width, height) {
      const target = canvas.createCanvas(width, height);
      return { canvas: target, context: target.getContext('2d') };
    }
    reset(target, width, height) { target.canvas.width = width; target.canvas.height = height; }
    destroy(target) { target.canvas.width = 0; target.canvas.height = 0; target.canvas = null; target.context = null; }
  }
  const assets = name => path.join(pdf, name).replace(/\\/g, '/') + '/';
  const task = pdfjs.getDocument({ data, useWorkerFetch: false, useSystemFonts: true, CanvasFactory,
    cMapUrl: assets('cmaps'), cMapPacked: true, standardFontDataUrl: assets('standard_fonts'),
    wasmUrl: assets('wasm'), verbosity: 0 });
  try {
    const document = await task.promise;
    const page = await document.getPage(pageNumber);
    const layer = await page.getTextContent();
    if (layer.items.some(item => item.str?.trim())) throw Error('此页已有文字层');
    const viewport = page.getViewport({ scale: 2 });
    if (viewport.width * viewport.height > 16000000 || Math.max(viewport.width, viewport.height) > 16000) {
      throw Error('指定页尺寸过大，请拆分后重试');
    }
    const target = canvas.createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    await page.render({ canvasContext: target.getContext('2d'), viewport }).promise;
    const { createWorker } = local('tesseract.js');
    const worker = await createWorker('chi_sim', 1, {
      langPath: path.join(runtime, 'languages'), gzip: true, cacheMethod: 'none',
    });
    try {
      await worker.setParameters({ tessedit_pageseg_mode: '6' });
      const result = await worker.recognize(target.toBuffer('image/png'));
      const text = result.data.text.trim();
      if (!text || text.length > 200000) throw Error('未识别到文字或结果过长');
      return text;
    } finally { await worker.terminate(); }
  } finally { await task.destroy(); }
}
recognize(workerData).then(text => parentPort.postMessage({ text }),
  error => parentPort.postMessage({ error: error.message || '本地识别失败' }));
