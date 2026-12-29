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
const fixture = await fs.mkdtemp(path.join(work, 'custom-focus-duration-'));
let browser;
try {
  await fs.writeFile(path.join(fixture, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./fixture.jsx"></script></body></html>');
  await fs.writeFile(path.join(fixture, 'fixture.jsx'), `
    import { createRoot } from 'react-dom/client';
    import '@/app/globals.css';
    import { Dialog } from '@/components/ui/dialog';
    import { FocusTimerDialog, useFocusTimer } from '@/modules/focus-review/focus-timer';
    window.pending = [];
    const bridge = {
      recordActivity: ({ type }) => new Promise((resolve, reject) => window.pending.push({ type, resolve, reject })),
      notify: async () => {},
    };
    function Fixture() {
      const timer = useFocusTimer(location.search ? bridge : undefined, undefined, () => {}, () => 0);
      window.tryReentry = () => {
        void timer.choosePomodoroMinutes(33);
        void timer.choosePomodoroMinutes(25);
        void timer.togglePomodoro();
      };
      return <Dialog open><FocusTimerDialog {...timer} /></Dialog>;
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
  const input = page.getByLabel('自定义专注分钟');
  const submit = page.getByRole('button', { name: '应用时长' });
  const clock = page.locator('.pomodoro-clock strong');
  for (const width of [420, 810]) {
    await page.setViewportSize({ width, height: 800 });
    await submit.focus();
    await page.keyboard.press('Shift+Tab');
    assert(await input.evaluate(el => {
      const css = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      return el === document.activeElement && el.dataset.slot === 'input' &&
        parseFloat(css.borderWidth) > 0 && css.backgroundColor !== 'rgba(0, 0, 0, 0)' &&
        rect.width >= 80 && rect.right <= innerWidth && el.form.scrollWidth <= el.form.clientWidth;
    }));
    for (const value of ['1', '180', '33']) {
      await input.fill(value);
      await input.press('Enter');
      assert.equal(await clock.innerText(), value.padStart(2, '0') + ':00');
    }
    for (const value of ['', '0', '181', '1.5']) {
      await input.fill(value);
      await submit.click();
      assert.equal(await input.evaluate(el => el.validity.valid), false);
      assert.equal(await clock.innerText(), '33:00');
    }
    await page.getByRole('button', { name: '开始专注' }).click();
    await page.getByRole('button', { name: '暂停' }).click();
    await input.fill('12');
    page.once('dialog', dialog => dialog.dismiss());
    await submit.click();
    assert.equal(await clock.innerText(), '33:00');
    await page.getByRole('button', { name: '继续专注' }).waitFor();
    page.once('dialog', dialog => dialog.accept());
    await submit.click();
    assert.equal(await clock.innerText(), '12:00');
    console.log('PASS:', width, 'focus, keyboard, bounds, pause, cancel and confirmed reset');
  }
  await page.goto('https://fixture.test/?delay=1');
  await input.fill('180');
  await input.press('Enter');
  const presets = page.locator('.pomodoro-presets button');
  const reset = page.getByRole('button', { name: '重置' });
  const delayed = async (name, action, shouldFail) => {
    const trigger = page.getByRole('button', { name });
    await trigger.click();
    assert.deepEqual(await page.evaluate(() => window.pending.map(q => q.type)), [action]);
    if (await input.isEnabled()) {
      await input.fill('33');
      await input.press('Enter');
    }
    assert.equal(await clock.innerText(), '180:00');
    for (const control of [trigger, input, submit, reset, ...await presets.all()]) {
      assert.equal(await control.isDisabled(), true);
    }
    await page.evaluate(() => window.tryReentry());
    assert.deepEqual(await page.evaluate(() => window.pending.map(q => q.type)), [action]);
    assert.equal(await clock.innerText(), '180:00');
    await page.evaluate(failure => {
      const pending = window.pending.shift();
      if (failure) pending.reject(new Error('故障注入'));
      else pending.resolve({ id: 'synthetic' });
    }, shouldFail);
    await page.waitForFunction(() => !document.querySelector('input[name=minutes]').disabled);
    assert.equal(await clock.innerText(), '180:00');
    if (shouldFail) assert.equal(await trigger.isEnabled(), true);
  };
  for (const [name, action] of [['开始专注', 'start'], ['暂停', 'pause'], ['继续专注', 'resume']]) {
    await delayed(name, action, true);
    await delayed(name, action, false);
  }
  page.once('dialog', dialog => dialog.accept());
  await reset.click();
  assert.deepEqual(await page.evaluate(() => window.pending.map(q => q.type)), ['cancel']);
  assert.equal(await input.isDisabled(), true);
  await page.evaluate(() => window.pending.shift().reject(new Error('暂时无法取消')));
  await page.waitForFunction(() => !document.querySelector('input[name=minutes]').disabled);
  assert.equal(await page.getByRole('button', { name: '暂停' }).isEnabled(), true);
  console.log('PASS: deferred start, pause, resume, cancel, re-entry and failure recovery');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
