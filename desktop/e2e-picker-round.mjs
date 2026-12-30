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
const fixture = await fs.mkdtemp(path.join(work, 'picker-round-'));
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
    import { applyToolsCommand } from '@/modules/personal-tools/service';
    import { PickerManager } from '@/modules/personal-tools/picker-manager';
    function Fixture() {
      const [activeId, select] = useState('a');
      const [result, setResult] = useState('');
      const [current, update] = useState(values);
      const model = { ready: true, values: current, snapshot: { values: current }, async send(command) {
        if (window.failNextWrite) {
          window.failNextWrite = false;
          throw new Error('模拟写入失败');
        }
        const next = { ...current, ...applyToolsCommand(current, command, prefix => prefix + '-fixture') };
        update(next);
        return { values: next };
      } };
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
  const button = name => page.getByRole('button', { name, exact: true });
  const book = button('书目');
  for (const unique of [false, true]) {
    await page.getByLabel('本轮不重复').setChecked(unique);
    await button('抽取“午饭”').click();
    assert.equal(await book.isDisabled(), true);
    await page.getByText('今天就决定是它').waitFor();
    await book.click();
    await page.getByText('准备好了吗？').waitFor();
    await button('午饭').click();
  }
  console.log('PASS: both modes prevent switching mid-draw and clear results afterwards');
  await page.reload();
  await page.getByLabel('本轮不重复').check();
  await book.click();
  await button('抽取“书目”').click();
  await page.getByText('还剩 1 项').waitFor();
  await button('午饭').click();
  const lunch = button('抽取“午饭”');
  await lunch.click();
  await page.getByText('还剩 1 项').waitFor();
  await lunch.click();
  await page.getByText('本轮已抽完').waitFor();
  page.once('dialog', dialog => dialog.dismiss());
  await button('恢复示例').click();
  assert.equal(await lunch.isDisabled(), true);
  await page.getByPlaceholder('添加一个候选项').fill('临时');
  await page.evaluate(() => { window.failNextWrite = true; });
  await button('添加').click();
  await page.getByText('模拟写入失败').waitFor();
  assert.equal(await lunch.isDisabled(), true);
  await page.getByText('本轮已抽完').waitFor();
  await button('添加').click();
  await page.getByText('还剩 3 项').waitFor();
  await button('删除临时').click();
  await button('删除临时').waitFor({ state: 'detached' });
  assert.equal(await page.getByRole('status').textContent(), '还剩 2 项');
  assert.equal(await lunch.isEnabled(), true);
  await lunch.click();
  await page.getByText('还剩 1 项').waitFor();
  await book.click();
  assert.equal(await page.getByRole('status').textContent(), '还剩 1 项');
  console.log('PASS: cancel and failed writes preserve progress, restoring old options does not restore a spent round');

  await button('午饭').click();
  await lunch.click();
  await page.getByText('本轮已抽完').waitFor();
  const paste = async () => {
    await button('批量添加').click();
    await page.locator('textarea').fill('食堂\n临时\n临时\n\n新增');
    await page.getByText(/净新增 2 项，合计 4 项/).waitFor();
  }
  await paste();
  await button('取消批量添加').click();
  await page.getByText('本轮已抽完').waitFor();
  assert.equal(await lunch.isDisabled(), true);
  await paste();
  await page.evaluate(()=>{ window.failNextWrite = true; });
  await button('确认添加有效项').click();
  await page.getByText('模拟写入失败').waitFor();
  assert.equal(await page.locator('textarea').inputValue(), '食堂\n临时\n临时\n\n新增');
  await button('取消批量添加').click();
  await page.getByText('本轮已抽完').waitFor();
  assert.equal(await lunch.isDisabled(), true);
  await paste();
  await button('确认添加有效项').click();
  await page.getByText('还剩 4 项').waitFor();
  await button('删除临时').click();
  await page.getByText('还剩 3 项').waitFor();
  await button('删除新增').click();
  await page.getByText('还剩 2 项').waitFor();
  await lunch.click();
  await page.getByText('还剩 1 项').waitFor();
  await book.click();
  assert.equal(await page.getByRole('status').textContent(), '还剩 1 项');
  console.log('PASS: round preserved when bulk save failed or was cancelled and cleared after adding 2 then removing both; progress preserved for other list');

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
      for (const unique of [false, true]) {
        await page.getByLabel('本轮不重复').setChecked(unique);
        await mouseClick(button('抽取“午饭”'));
        await page.getByText('今天就决定是它').waitFor();
        if (unique) {
          await page.getByText('还剩 ' + (count - 1) + ' 项').waitFor();
          await mouseClick(button('重新开始本轮'));
          await page.getByText('还剩 ' + count + ' 项').waitFor();
        }
      }
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
