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
const fixture = await fs.mkdtemp(path.join(work, 'milestone-filters-'));
let browser;
try {
  await fs.writeFile(path.join(fixture, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./fixture.jsx"></script></body></html>');
  await fs.writeFile(path.join(fixture, 'fixture.jsx'), `
    import { createRoot } from 'react-dom/client';
    import '@/app/globals.css';
    import { Dialog } from '@/components/ui/dialog';
    import { useState } from 'react';
    const values = { milestones: [
      { id: 'a', title: '展览', date: '2030-01-02', annual: false, note: '' },
      { id: 'b', title: '入学', date: '2029-11-01', annual: false, note: '' }],
      picker: [{ id: 'a', title: '午饭', options: ['面馆','食堂'] }, { id: 'b', title: '书目', options: ['甲','乙'] }] };
    const model = { ready: true, values, snapshot: { values } };

    import { MilestoneManager } from '@/modules/personal-tools/milestone-manager';
    createRoot(document.getElementById('root')).render(
      <Dialog open><MilestoneManager model={model} today="2030-01-01" onClose={() => {}} /></Dialog>);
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
  const input = page.getByLabel('搜索重要日');
  const state = page.getByLabel('发生状态');
  await input.fill('展览');
  await page.keyboard.press('Tab');
  assert.ok(await state.evaluate(el => el === document.activeElement));
  await state.selectOption('past');
  await page.getByText(/没有匹配的重要日/).waitFor();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  assert.equal(await input.inputValue(), '');
  assert.equal(await state.inputValue(), 'all');
  assert.equal(await page.locator('.milestone-list > div').count(), 2);
  for (const width of [420, 1100]) {
    await page.setViewportSize({ width, height: 820 });
    const rows = await page.locator('.milestone-filters > *').evaluateAll(nodes => nodes.map(el => el.offsetTop));
    assert.equal(new Set(rows).size, width === 420 ? 3 : 1);
  }
  console.log('PASS: milestone filters keyboard reset and responsive rows');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
