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
const fixture = await fs.mkdtemp(path.join(work, 'period-presets-'));
let browser;
try {
  await fs.writeFile(path.join(fixture, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./fixture.jsx"></script></body></html>');
  await fs.writeFile(path.join(fixture, 'fixture.jsx'), `
    import { createRoot } from 'react-dom/client';
    import '@/app/globals.css';
    import { Dialog } from '@/components/ui/dialog';
    import { CourseScheduleImport } from '@/modules/calendar/components/CourseScheduleImport';
    createRoot(document.getElementById('root')).render(
      <Dialog open><CourseScheduleImport api={{}} courses={[]} busy={false} provider="synthetic" /></Dialog>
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
  const name = page.getByLabel('节次模板名称');
  const periods = page.getByLabel('节次时间映射');
  const confirmed = page.getByLabel('已核对学期和节次');
  const save = page.getByRole('button', { name: '保存节次模板' });
  const picker = page.getByLabel('已保存模板');
  for (const width of [420, 810]) {
    await page.setViewportSize({ width, height: 800 });
    const template = '合成课表-' + width;
    const original = await periods.inputValue();
    await confirmed.check();
    await page.keyboard.press('Tab');
    assert(await name.evaluate(el => {
      const css = getComputedStyle(el);
      return el === document.activeElement && el.dataset.slot === 'input' &&
        parseFloat(css.borderWidth) > 0 && parseFloat(css.borderRadius) > 0 &&
        el.getBoundingClientRect().right <= innerWidth;
    }));
    await name.fill(template);
    await save.click();
    await page.getByText('已更新本地节次模板。').waitFor();
    assert.equal(await picker.inputValue(), template);
    await page.reload();
    await picker.selectOption({ label: template });
    const preview = page.locator('.period-presets pre');
    assert.equal(await preview.textContent(), original);
    assert(await page.locator('.period-presets').evaluate(el =>
      parseFloat(getComputedStyle(el).rowGap) >= 8 && el.scrollWidth <= el.clientWidth));
    await periods.fill('1 10:00-10:45');
    await confirmed.check();
    await page.getByRole('button', { name: '应用所选模板' }).click();
    assert.equal(await periods.inputValue(), original);
    assert.equal(await confirmed.isChecked(), false);
    await name.fill('未重新核对');
    assert(await save.isDisabled());
    console.log('PASS:', width, 'template focus, save, reopen, preview and mandatory reconfirmation');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
