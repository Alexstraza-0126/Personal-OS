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
const fixture = await fs.mkdtemp(path.join(work, 'task-search-'));
let browser;
try {
  await fs.writeFile(path.join(fixture, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./fixture.jsx"></script></body></html>');
  await fs.writeFile(path.join(fixture, 'fixture.jsx'), `
    import { createRoot } from 'react-dom/client';
    import '@/app/globals.css';
    import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
    import { TaskBoard } from '@/modules/tasks/components/TaskBoard';
    const courses = [{ key: 'a', name: '物理' }, { key: 'b', name: '数学' }];
    const tasks = [
      ['a', '实验报告', 'a', '光学'], ['b', '实验报告', 'b', '光学'],
      ['c', '实验报告', 'a', '电学'], ['d', '读书笔记', 'a', '光学'],
    ].map(([id, title, courseKey, project]) => ({ id, title, courseKey, project, status: 'inbox' }));
    createRoot(document.getElementById('root')).render(
      <Dialog open><DialogContent className="qishi-dialog quest-dialog">
        <DialogTitle>任务板</DialogTitle>
        <TaskBoard tasks={tasks} courses={courses} events={[]} filter="all" onDirty={() => {}} />
      </DialogContent></Dialog>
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
  page.setDefaultTimeout(6000);
  await page.goto('https://fixture.test/');
  const title = page.getByLabel('检索任务标题');
  const course = page.getByLabel('筛选课程');
  const project = page.getByLabel('检索项目');
  const cards = page.locator('[data-task-id]');
  for (const width of [420, 810]) {
    await page.setViewportSize({ width, height: 800 });
    await title.waitFor();
    const search = page.getByRole('group', { name: '组合检索任务' });
    assert(await search.evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.locator('.quest-dialog').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    await page.getByRole('group', { name: '任务状态筛选' }).getByRole('button').last().focus();
    for (const control of [title, course, project]) {
      await page.keyboard.press('Tab');
      assert(await control.evaluate(el => {
        const css = getComputedStyle(el);
        return document.activeElement === el && parseFloat(css.borderWidth) > 0 &&
          parseFloat(css.borderRadius) > 0 && css.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
          parseFloat(css.outlineWidth) >= 2 && el.getBoundingClientRect().right <= innerWidth;
      }));
    }
    await title.fill('报告');
    assert.equal(await cards.count(), 3);
    await course.selectOption('key:a');
    assert.equal(await cards.count(), 2);
    await project.fill('光学');
    assert.equal(await cards.count(), 1);
    assert.equal(await cards.first().getAttribute('data-task-id'), 'a');
    await project.fill('无匹配');
    await page.getByText('没有符合这些检索条件的任务', { exact: false }).waitFor();
    assert.equal(await cards.count(), 0);
    await page.getByRole('button', { name: '清空检索' }).click();
    assert.equal(await cards.count(), 4);
    assert.deepEqual(await Promise.all([title, course, project].map(field => field.inputValue())), ['', '', '']);
    console.log('PASS:', width, 'task search, keyboard focus, intersection, empty result and reset');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
