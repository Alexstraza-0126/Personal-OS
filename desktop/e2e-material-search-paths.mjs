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
const fixture = await fs.mkdtemp(path.join(work, 'material-search-paths-'));
let browser;
try {
  await fs.writeFile(path.join(fixture, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./fixture.jsx"></script></body></html>');
  await fs.writeFile(path.join(fixture, 'fixture.jsx'), `
    import { createRoot } from 'react-dom/client';
    import '@/app/globals.css';
    import { useState } from 'react';
    import { ManagedLibrary } from '@/modules/knowledge/components/ManagedLibrary';
    import { visibleMaterials } from '@/modules/knowledge/material-browser';
    const course = { id: 'class', name: '合成课程', tone: 'blue', note: '' };
    const files = ['W'.repeat(80), '第二周'].map((folder, index) => ({
      id: 'item-' + index, courseId: course.id, folder, name: '同名.pdf', extension: 'pdf',
      storedPath: folder + '/同名.pdf', size: 1234, addedAt: '2026-01-01T00:00:00Z',
    }));
    window.opened = [];
    function Example() {
      const [term, setTerm] = useState('');
      const [folder, setFolder] = useState('');
      return <ManagedLibrary materialSearch={term} setMaterialSearch={setTerm}
        activeMaterialCourse={course} sortedMaterialCollections={[course]} filteredMaterialCourses={[course]}
        courseMaterials={files} activeCourseMaterials={visibleMaterials(files, course, folder, term)}
        materialFolders={files.map(file => ({ courseId: course.id, path: file.folder }))}
        currentFolder={folder} folderKey="class/" setMaterialFolder={key => setFolder(key.slice(6))} newCollectionName="" courseCatalog={[]}
        materialGrouped={false} materialSort="name" openCourseMaterial={file => window.opened.push(file.id)} />;
    }
    createRoot(document.getElementById('root')).render(<Example />);
  `);
  await build({
    root: fixture, base: './', configFile: false, logLevel: 'warn',
    resolve: { alias: { '@': root } }, oxc: { jsx: { runtime: 'automatic' } },
    css: { postcss: { plugins: [tailwindcss({ base: root })] } },
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE || undefined });
  const page = await browser.newPage({ viewport: { width: 1060, height: 800 } });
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
  const folderName = 'W'.repeat(80);
  const panel = page.locator('.materials-browser');
  const checkPanel = async () => assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.getByRole('button', { name: folderName }).click();
  await page.getByRole('button', { name: '上一级' }).waitFor();
  await checkPanel();
  await page.getByRole('button', { name: '上一级' }).click();
  await checkPanel();
  await page.getByLabel('搜索资料分类或文件').fill('同名');
  const rows = page.locator('.materials-file-list > div').filter({ hasText: '同名.pdf' });
  await rows.nth(1).waitFor();
  assert.equal(await rows.count(), 2);
  const long = rows.filter({ has: page.locator('.file-main small[title="' + folderName + '"]') });
  const layout = await long.evaluate(row => {
    const label = row.querySelector('.file-main small[title]');
    const open = row.querySelector('button[data-slot="button"]');
    const more = row.querySelector('summary');
    const panel = row.closest('.materials-browser');
    return {
      contained: label.getBoundingClientRect().right <= Math.min(open.getBoundingClientRect().left, more.getBoundingClientRect().left),
      clipped: label.scrollWidth > label.clientWidth && getComputedStyle(label).textOverflow === 'ellipsis',
      overflow: panel.scrollWidth - panel.clientWidth,
    };
  });
  assert.deepEqual(layout, { contained: true, clipped: true, overflow: 0 });
  for (const row of await rows.all()) await row.getByRole('button', { name: '打开', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.opened), ['item-0', 'item-1']);
  await page.getByText('排序与显示', { exact: true }).click();
  await page.getByRole('button', { name: '清空搜索' }).click();
  await page.getByText('这个分类还是空的').waitFor();
  assert.equal(await rows.count(), 0);
  console.log('PASS: 1060px, 80-character folder, distinct opens, no overflow and root restored');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
