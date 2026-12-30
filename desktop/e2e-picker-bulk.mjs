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
const fixture = await fs.mkdtemp(path.join(work, 'picker-bulk-'));
let browser;
try {
  await fs.writeFile(path.join(fixture, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./fixture.jsx"></script></body></html>');
  await fs.writeFile(path.join(fixture, 'fixture.jsx'), `
    import { createRoot } from 'react-dom/client';
    import '@/app/globals.css';
    import '@/modules/personal-tools/management.css';
    import { Dialog } from '@/components/ui/dialog';
    import { useState } from 'react';
    const values = { milestones: [
      { id: 'a', title: '展览', date: '2030-01-02', annual: false, note: '' },
      { id: 'b', title: '入学', date: '2029-11-01', annual: false, note: '' }],
      picker: [{ id: 'a', title: '午饭', options: ['面馆','食堂'] }, { id: 'b', title: '书目', options: ['甲','乙'] }] };
    const count = Number(new URLSearchParams(location.search).get('count'));
    if (count) values.picker[0].options = Array.from({ length: count }, (_, i) => '旧选项-' + i);
    const model = { ready: true, values, snapshot: { values }, async send(command) {
      if (command.type !== 'setDrawOptions') throw new Error('unexpected change');
      values.picker[0].options = command.options;
      return { values };
    } };

    import { PickerManager } from '@/modules/personal-tools/picker-manager';
    function Fixture() {
      const [activeId, select] = useState('a');
      const [result, setResult] = useState('');
      return <Dialog open><PickerManager model={model} session={{ activeId, select, result, setResult }} /></Dialog>;
    }
    createRoot(document.getElementById('root')).render(<Fixture />);
  `);
  await build({
    root: fixture, base: './', configFile: false, logLevel: 'warn',
    resolve: { alias: { '@': root } }, oxc: { jsx: { runtime: 'automatic' } },
    css: { postcss: { plugins: [tailwindcss({ base: root })] } },
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE || undefined });
  const page = await browser.newPage({ viewport: { width: 420, height: 800 } });
  page.setDefaultTimeout(6000);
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
  await page.getByRole('button', { name: '批量添加' }).click();
  const input = page.locator('textarea');
  await input.fill('食堂\n中餐\n中餐\n\n西餐');
  await page.getByText(/净新增 2 项/).waitFor();
  assert.ok(await input.evaluate(el => el.clientWidth >= el.parentElement.clientWidth - 4));
  assert.ok(await input.evaluate(el => el === document.activeElement));
  await page.keyboard.press('Tab');
  assert.ok(await page.getByRole('button', { name: '确认添加有效项' }).evaluate(el => el === document.activeElement));
  await page.getByRole('button', { name: '取消批量添加' }).click();
  assert.equal(await input.count(), 0);
  console.log('PASS: bulk entry width, preview, focus and cancellation');
  async function mouseClick(control) {
    await control.scrollIntoViewIfNeeded();
    const point = await control.evaluate(el => {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      return { x, y, hit: el.contains(document.elementFromPoint(x, y)) };
    });
    assert.equal(point.hit, true, JSON.stringify(point));
    await page.mouse.click(point.x, point.y);
  }
  for (const [width, height] of [[1060,700], [420,800]]) {
    await page.setViewportSize({ width, height });
    for (const count of [25, 48]) {
      await page.goto('https://fixture.test/?count=' + count);
      await page.getByText('旧选项-0', { exact: true }).first().waitFor();
      await page.locator('[data-slot="dialog-content"]').evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
      const click = name => mouseClick(page.getByRole('button', { name, exact: true }));
      for (const confirm of [false, true]) {
        await click('批量添加');
        await input.fill('旧选项-0\n中餐\n中餐\n\n西餐');
        await page.getByText(/净新增 2 项/).waitFor();
        await click(confirm ? '确认添加有效项' : '取消批量添加');
        await input.waitFor({ state: 'detached' });
        assert.equal(await page.locator('.picker-options > span').count(), count + (confirm ? 2 : 0));
      }
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
