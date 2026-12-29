// Run with Playwright Chromium installed or point CHROMIUM_EXECUTABLE at an existing Chromium build.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import tailwindcss from '@tailwindcss/postcss';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const work = path.join(root, 'work');
await fs.mkdir(work, { recursive: true });
const fixture = await fs.mkdtemp(path.join(work, 'knowledge-search-state-'));
let browser;
try {
  await fs.writeFile(path.join(fixture, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./fixture.jsx"></script></body></html>');
  await fs.writeFile(path.join(fixture, 'fixture.jsx'), `
    import { createRoot } from 'react-dom/client';
    import '@/app/globals.css';
    import { KnowledgeSearch } from '@/modules/knowledge/components/KnowledgeSearch';
    import '@/modules/knowledge/components/knowledge-settings.css';
    window.queries = [];
    window.infoReads = 0;
    const api = {
      async browseExplorer() {
        return { groups: [{ course: '手工课程' }, { course: '待确认' }] };
      },
      async getSearchIndexInfo() {
        if (++window.infoReads === 1) throw Error('I'.repeat(160));
        return { parsedFiles: 3, indexedPages: 4 };
      },
      searchDocuments({ query, courseName }) {
        return new Promise((resolve, reject) => {
          window.queries.push({
            query, courseName, fail: () => reject(Error('Q'.repeat(160))),
            succeed: () => resolve({ query, totalFiles: 0, totalPages: 0, hits: [], limit: 20, offset: 0 }),
          });
        });
      },
    };
    createRoot(document.getElementById('root')).render(
      <main className="knowledge-panel"><KnowledgeSearch api={api} folders={[]} courses={[{ name: '光学' }]} revision={0} /></main>
    );
  `);
  await build({
    root: fixture, base: './', configFile: false, logLevel: 'warn',
    resolve: { alias: { '@': root } }, oxc: { jsx: { runtime: 'automatic' } },
    css: { postcss: { plugins: [tailwindcss({ base: root })] } },
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE || undefined });
  const page = await browser.newPage({ viewport: { width: 420, height: 800 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // All module assets are fulfilled from this run's build. The page never reaches the network.
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://fixture.test') return route.abort();
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    return route.fulfill({ path: path.join(fixture, 'dist', file) });
  });
  await page.goto('https://fixture.test/');
  const submit = async (query, count) => {
    await page.getByLabel('正文关键词').fill(query);
    await page.getByRole('button', { name: '搜索正文' }).click();
    await page.waitForFunction(n => window.queries.length === n, count);
  };
  const fits = async () => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 420);
    for (const alert of await page.getByRole('alert').all()) {
      assert(await alert.evaluate(el => el.scrollWidth <= el.clientWidth && getComputedStyle(el).overflowWrap === 'anywhere'));
    }
  };
  await page.getByText('I'.repeat(160), { exact: false }).waitFor();
  await fits();
  await submit('旧查询', 1);
  await submit('新查询', 2);
  await page.evaluate(() => window.queries[1].succeed());
  const count = page.locator('.knowledge-search-count');
  await count.filter({ hasText: '新查询' }).waitFor();
  await page.evaluate(() => window.queries[0].succeed());
  await page.getByRole('button', { name: '重试概览' }).click();
  await page.getByText('可检索：3 个文件 · 4 页').waitFor();
  assert.match(await count.innerText(), /新查询/);
  assert.equal(await page.evaluate(() => window.queries.length), 2);
  await submit('失败后重试', 3);
  await page.evaluate(() => window.queries[2].fail());
  await page.getByText('Q'.repeat(160), { exact: false }).waitFor();
  await fits();
  await page.getByRole('button', { name: '重试查询' }).click();
  await page.waitForFunction(() => window.queries.length === 4);
  await page.evaluate(() => window.queries[3].succeed());
  await count.filter({ hasText: '失败后重试' }).waitFor();
  assert.equal(await page.evaluate(() => window.infoReads), 2);
  assert.equal(await page.getByRole('alert').count(), 0);
  const course = page.getByLabel('所属课程');
  assert.deepEqual(await course.locator('option').allTextContents(), ['全部课程', '未关联资料', '光学', '手工课程']);
  await submit('延迟查询', 5);
  await course.selectOption({ label: '光学' });
  await submit('', 6);
  assert.deepEqual(await page.evaluate(() => window.queries.map(({ query, courseName }) => [query, courseName]).at(-1)), ['', '光学']);
  await page.evaluate(() => window.queries[5].succeed());
  await count.filter({ hasText: '找到 0 个命中页' }).waitFor();
  await page.evaluate(() => window.queries[4].succeed());
  await page.waitForFunction(() => !document.querySelector('.knowledge-search-count').textContent.includes('正在检索'));
  assert.doesNotMatch(await count.innerText(), /延迟查询/);
  await fits();
  console.log('PASS: 420px, 160-character errors, independent retries and course-only search during a pending query');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
