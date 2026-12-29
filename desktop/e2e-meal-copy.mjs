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
const fixture = await fs.mkdtemp(path.join(work, 'meal-copy-'));
let browser;
try {
  await fs.writeFile(path.join(fixture, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="./fixture.jsx"></script></body></html>');
  await fs.writeFile(path.join(fixture, 'fixture.jsx'), `
    import { createRoot } from 'react-dom/client';
    import '@/app/globals.css';
    import { useState } from 'react';
    import { Dialog } from '@/components/ui/dialog';
    import { NutritionDialog, useNutritionDialog } from '@/modules/nutrition/renderer';
    import { defaultNutritionGoals as goals } from '@/modules/nutrition';
    window.saves = [];
    window.original = {
      id: 'first', date: '2026-04-01', meal: '早餐', foods: 'W'.repeat(160),
      calories: 70, protein: 6.3, fat: 5.3, carbs: 0.4,
    };
    window.archive = [
      { id: 'old-meal', calories: 400 },
      { ...window.original, id: 'fraction', meal: '加餐', foods: '精确份量', calories: 78.5, protein: 6.34 },
      { ...window.original, id: 'zero', meal: '晚餐', foods: '零热量', calories: 0, protein: 8 },
    ];
    function Fixture() {
      const [meals, setMeals] = useState(() => location.search
        ? JSON.parse(localStorage.getItem('fixture-meals') || 'null') ?? window.archive
        : [window.original]);
      const props = useNutritionDialog({
        meals, todayIso: '2026-04-02', initialDate: '2026-04-02',
        commit: async patch => {
          window.saves.push(structuredClone(patch));
          if (location.search) localStorage.setItem('fixture-meals', JSON.stringify(patch.meals));
          setMeals(patch.meals);
        },
        nutritionGoals: goals, bodyProfile: { age: '', height: '', weight: '', sex: '', goal: '', activity: '', eligible: false },
        healthSummary: { nutrition: { targets: goals, reason: '' }, consumed: goals, mealAdvice: '' },
        model: '', showNotice: () => {}, openAiWithPrompt: () => {}, createRecordId: () => location.search ? 'new-' + meals.length : 'next',
      });
      return <Dialog open><NutritionDialog {...props} /></Dialog>;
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
  await page.goto('https://fixture.test/');
  page.setDefaultTimeout(8000);
  const date = page.locator('.meal-dialog > form input[type=date]');
  await date.waitFor();
  const original = await page.evaluate(() => window.original);
  const trigger = page.getByRole('combobox', { name: '选择历史餐次' });
  const food = page.getByPlaceholder('尽量写份量', { exact: false });
  const fits = async () => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 420);
    assert(await page.locator('.meal-dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
    for (const item of [trigger, food, page.getByRole('button', { name: '记录这一餐' })]) {
      assert(await item.evaluate(el => {
        const bounds = el.getBoundingClientRect();
        return bounds.left >= 0 && bounds.right <= innerWidth && bounds.width > 0;
      }));
    }
  };
  await trigger.waitFor();
  await fits();
  await food.fill('我的草稿');
  for (const replace of [false, true]) {
    await trigger.click();
    const option = page.getByRole('option', { name: /2026-04-01.*早餐/ });
    await option.waitFor();
    const label = option.locator('span[title]');
    assert.equal(await label.getAttribute('title'), original.foods);
    assert(await label.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'));
    const confirmation = page.waitForEvent('dialog').then(async dialog => {
      if (replace) await dialog.accept();
      else await dialog.dismiss();
      assert.match(dialog.message(), /替换当前餐次草稿/);
    });
    await Promise.all([confirmation, option.click()]);
    assert.equal(await food.inputValue(), replace ? original.foods : '我的草稿');
    assert.equal(await date.inputValue(), '2026-04-02');
    await fits();
  }
  assert.equal(await page.evaluate(() => window.saves.length), 0);
  await page.getByRole('button', { name: '记录这一餐' }).click();
  await page.waitForFunction(() => window.saves.length === 1);
  assert.deepEqual(await page.evaluate(() => window.saves), [
    { meals: [original, { ...original, id: 'next', date: '2026-04-02' }] },
  ]);
  await fits();
  console.log('PASS: 420px, 160-character food, dismiss, overwrite and save with a fresh ID');
  await page.goto('https://fixture.test/?migration');
  const archive = await page.evaluate(() => window.archive);
  const expected = [...archive];
  for (const item of archive.slice(1)) {
    await trigger.click();
    assert.equal(await page.getByRole('listbox').getByRole('option').count(), expected.length - 1);
    await page.getByRole('option', { name: new RegExp('2026-04-01.*' + item.meal) }).click();
    assert.equal(await food.inputValue(), item.foods);
    await page.getByRole('button', { name: '记录这一餐' }).click();
    await page.waitForFunction(() => window.saves.length === 1);
    expected.push({ ...item, id: 'new-' + expected.length, date: '2026-04-02' });
    assert.deepEqual(await page.evaluate(() => window.saves[0].meals), expected);
    await page.reload();
    await page.locator('.meal-list strong').getByText(item.foods).waitFor();
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('fixture-meals'))), expected);
  }
  console.log('PASS: migrated partial meal, copy, submit, reopen, fractional values and explicit zero');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
