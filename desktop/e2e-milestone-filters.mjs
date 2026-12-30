// Run with Playwright Chromium installed or point CHROMIUM_EXECUTABLE at an existing Chromium build.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../', import.meta.url));
const work = path.join(root, 'work');
await fs.mkdir(work, { recursive: true });
const fixture = await fs.mkdtemp(path.join(work, 'milestone-filters-'));
const milestones = Array.from({ length: 12 }, (_, i) => ({
  id: String(i + 1), title: '活动' + (i + 1), date: i % 2 ? '2029-12-31' : '2030-01-02',
  annual: false, note: i === 0 ? '展览' : '',
}));

// Check before clicking so Playwright's automatic scrolling cannot mask an off-screen exit.
async function assertClickable(button) {
  const bounds = await button.evaluate(el => {
    const { left, top, width, height, right, bottom } = el.getBoundingClientRect();
    return {
      left, top, right, bottom, width: innerWidth, height: innerHeight,
      hit: el.contains(document.elementFromPoint(left + width / 2, top + height / 2)),
    };
  });
  assert.ok(bounds.hit && bounds.top >= 0 && bounds.bottom <= bounds.height &&
    bounds.left >= 0 && bounds.right <= bounds.width, JSON.stringify(bounds));
}

let browser;
try {
  // Build the full Home, including the production styles and holiday disclosure.
  await build({
    configFile: path.join(root, 'desktop/vite.config.ts'), logLevel: 'error',
    build: { outDir: fixture },
  });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE || undefined });
  const page = await browser.newPage({ timezoneId: 'Asia/Shanghai' });
  await page.clock.setFixedTime(new Date('2030-01-01T10:00:00+08:00'));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://fixture.test') return route.abort();
    const file = path.resolve(fixture, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1)));
    return file.startsWith(fixture + path.sep) ? route.fulfill({ path: file }) : route.abort();
  });
  await page.addInitScript(items => {
    localStorage.setItem('qishi-courses', '[]');
    localStorage.setItem('qishi-milestones', JSON.stringify(items));
  }, milestones);
  await page.goto('https://fixture.test/');
  const dialog = page.getByRole('dialog', { name: '重要日子与倒计时' });
  const input = dialog.getByLabel('搜索重要日');
  const state = dialog.getByLabel('发生状态');
  const clear = dialog.getByRole('button', { name: '清除筛选' });
  const done = dialog.getByRole('button', { name: '完成', exact: true });
  const close = dialog.locator('[data-slot="dialog-close"]');
  const rows = dialog.locator('.milestone-list > div');

  async function open() {
    await page.getByRole('button', { name: '管理重要日' }).click();
    await rows.nth(11).waitFor({ state: 'attached' });
    await dialog.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    await assertClickable(close);
    await assertClickable(done);
  }
  async function exit(button) {
    await button.click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => localStorage.getItem('qishi-milestones')), JSON.stringify(milestones));
  }

  for (const [width, height] of [[420, 800], [1060, 700], [1100, 820]]) {
    await page.setViewportSize({ width, height });
    await open();
    const controls = await dialog.locator('.milestone-filters > *').evaluateAll(nodes =>
      nodes.map(el => ({ top: el.offsetTop, height: el.offsetHeight })));
    assert.equal(new Set(controls.map(el => el.top)).size, width === 420 ? 3 : 1);
    assert.ok(controls.every(el => el.height >= 32));

    await input.fill('展览');
    await page.keyboard.press('Tab');
    assert.ok(await state.evaluate(el => el === document.activeElement));
    await state.selectOption('past');
    await dialog.getByText(/没有匹配的重要日/).waitFor();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    assert.equal(await input.inputValue(), '');
    assert.equal(await state.inputValue(), 'all');
    assert.equal(await rows.count(), 12);

    await dialog.locator('.holiday-info summary').click();
    await dialog.locator('.holiday-info[open]').waitFor();
    const last = dialog.getByRole('button', { name: '编辑活动12', exact: true });
    await last.scrollIntoViewIfNeeded();
    await assertClickable(last);
    const scrolled = await dialog.locator('.milestone-scroll').evaluate(el =>
      el.scrollTop > 0 && el.scrollWidth === el.clientWidth);
    assert.ok(scrolled);
    await assertClickable(close);
    await assertClickable(done);
    await last.click();
    const title = dialog.getByLabel('重要日名称');
    assert.equal(await title.inputValue(), '活动12');
    assert.ok(await title.evaluate(el => el === document.activeElement));
    await assertClickable(title);
    await exit(close);

    await open();
    await state.selectOption('past');
    assert.equal(await rows.count(), 6);
    await input.fill('活动12');
    assert.equal(await rows.count(), 1);
    await assertClickable(clear);
    await clear.click();
    assert.equal(await rows.count(), 12);
    await assertClickable(close);
    await assertClickable(done);
    await exit(done);
    console.log('PASS: milestone filters, both exits and original data at', width, height);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
