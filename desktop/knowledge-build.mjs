import path from 'node:path';
import { cp, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

/** Shared by desktop packaging and parser tests; includes all runtime assets, without downloading. */
export async function buildKnowledgeRuntime(outputDirectory) {
  const desktopRoot = fileURLToPath(new URL('.', import.meta.url));
  for (const [entry, output] of [['knowledge-runtime.ts', 'knowledge-core.cjs'], ['knowledge-parser-worker.ts', 'knowledge-parser-worker.cjs'],
    ['knowledge-search-worker.ts', 'knowledge-search-worker.cjs']]) {
    await build({ configFile: false, logLevel: 'warn',
      build: { outDir: outputDirectory, emptyOutDir: false, minify: false, target: 'node22',
        lib: { entry: path.join(desktopRoot, entry), formats: ['cjs'], fileName: () => output },
        rolldownOptions: { external: [/^node:/] } },
    });
  }
  await cp(path.join(desktopRoot, 'knowledge-ocr-worker.cjs'), path.join(outputDirectory, 'knowledge-ocr-worker.cjs'));
  const vendor = path.join(outputDirectory, 'pdfjs'); await mkdir(vendor, { recursive: true });
  const pdfRoot = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  for (const name of ['pdf.mjs', 'pdf.worker.mjs']) await cp(path.join(pdfRoot, 'legacy/build', name), path.join(vendor, name));
  for (const name of ['cmaps', 'standard_fonts', 'wasm']) await cp(path.join(pdfRoot, name), path.join(vendor, name), { recursive: true });
  await cp(path.join(pdfRoot, 'LICENSE'), path.join(vendor, 'LICENSE'));
}
