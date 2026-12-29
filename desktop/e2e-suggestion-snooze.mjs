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
const fixture = await fs.mkdtemp(path.join(work, 'suggestion-snooze-'));
let browser;
try {
  await fs.writeFile(path.join(fixture, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./fixture.jsx"></script></body></html>');
  await fs.writeFile(path.join(fixture, 'fixture.jsx'), `
    import { createRoot } from 'react-dom/client';
    import '@/app/globals.css';

    import { SuggestionCenter } from '@/modules/suggestions/renderer';
    import { emptySuggestionSnapshot, createSuggestionService } from '@/modules/suggestions/core';
    let data = emptySuggestionSnapshot();
    const service = createSuggestionService({ read: () => data, transact: (_, change) => (data = change(data)) },
      { now: () => '2030-01-01T02:00:00.000Z' });
    const expected = () => ({ expectedVersion: { generation: data.generation, revision: data.revision }, userConfirmed: true });
    service.updatePolicy({ enabled: true, scenarios: { task_risk: true } }, expected());
    service.createSuggestion({ type: 'task_risk', topicKey: 'task:t1', episodeKey: 'due:2030-01-01',
      title: 'W'.repeat(80), description: '合成任务', expiresAt: '2030-01-01T04:00:00.000Z' }, expected());
    const api = { getSnapshot: async () => ({ ok: true, snapshot: data }),
      snooze: async () => ({ ok: false, error: { message: '模拟服务错误' } }) };
    createRoot(document.getElementById('root')).render(<SuggestionCenter api={api} />);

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
  await page.clock.setFixedTime(new Date('2030-01-01T02:00:00Z'));
  await page.reload();
  await page.getByRole('button', { name: '稍后提醒' }).click();
  const input = page.locator('#suggestion-snooze');
  await input.fill('2030-01-01T10:01');
  await page.clock.setFixedTime(new Date('2030-01-01T02:01:00Z'));
  const save = page.getByRole('button', { name: '保存稍后时间' });
  await save.click();
  const alert = page.getByRole('alert');
  await alert.waitFor();
  assert.equal(await alert.count(), 1);
  await input.fill('2030-01-01T10:15');
  assert.equal(await alert.count(), 0);
  assert.equal(await save.isEnabled(), true);
  await save.click();
  await page.getByText('模拟服务错误').waitFor();
  await input.fill('2030-01-01T10:30');
  assert.equal(await alert.innerText(), '模拟服务错误');
  for (const width of [420, 1060, 1280]) {
    await page.setViewportSize({ width, height: 820 });
    assert.ok(await page.locator('.proactive-confirm h3').evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  console.log('PASS: one validation message, independent service error and wrapped title');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
