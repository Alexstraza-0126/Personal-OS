// Run with Playwright Chromium installed or point CHROMIUM_EXECUTABLE at an existing Chromium build.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import tailwindcss from '@tailwindcss/postcss';
import { chromium } from 'playwright';
import { PersonalOsStore } from './personal-os-store.cjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const work = path.join(root, 'work');
await fs.mkdir(work, { recursive: true });
const fixture = await fs.mkdtemp(path.join(work, 'meal-correction-'));
let browser;
let db;
const open = () => new PersonalOsStore(path.join(fixture, 'test.sqlite')).open(path.join(fixture, 'state.json'), {});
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
      id: 'first', date: '2026-04-01', meal: '早餐', foods: '鸡蛋',
      calories: 70, protein: 6.3, fat: 5.3, carbs: 0.4,
    };
    function Fixture() {
      const [meals, setMeals] = useState(() => location.search === '?failure' ? window.initialMeals : location.search
        ? ['早餐', '午餐', '晚餐', '加餐'].map((meal, i) => ({ ...window.original, id: 'm' + i, meal,
          foods: location.search === '?long' && i === 1 ? '长名称'.repeat(50) : '食物' + i }))
        : [window.original]);
      const props = useNutritionDialog({
        meals, todayIso: '2026-04-02', initialDate: '2026-04-01',
        commit: async patch => {
          window.saves.push(structuredClone(patch));
          if (location.search === '?failure') await window.commitPatch(patch);
          setMeals(patch.meals);
        },
        nutritionGoals: goals, bodyProfile: { age: '', height: '', weight: '', sex: '', goal: '', activity: '', eligible: false },
        healthSummary: { nutrition: { targets: goals, reason: '' }, consumed: goals, mealAdvice: '' },
        model: '', showNotice: () => {}, openAiWithPrompt: () => {}, createRecordId: () => 'next',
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
  const edit = page.getByRole('button', { name: '更正', exact: true });
  await edit.click();
  const row = page.locator('.meal-list form');
  const input = key => row.locator('input[name=' + key + ']');
  const slot = row.getByRole('combobox');
  await input('foods').fill('鸡蛋两个');
  await input('calories').fill('140');
  await input('date').fill('2026-04-03');
  await slot.click();
  await page.getByRole('option', { name: '晚餐' }).click();
  await date.fill('2026-04-02');
  await page.getByText('当天暂无饮食记录').waitFor();
  assert(!await row.isVisible());
  await date.fill('2026-04-01');
  await row.waitFor();
  assert.equal(await input('foods').inputValue(), '鸡蛋两个');
  assert.equal(await input('date').inputValue(), '2026-04-03');
  assert.equal(await input('calories').inputValue(), '140');
  assert.equal(await slot.innerText(), '晚餐');
  assert.equal(await page.evaluate(() => window.saves.length), 0);
  await row.getByRole('button', { name: '保存更正' }).click();
  await page.waitForFunction(() => window.saves.length === 1);
  assert.deepEqual(await page.evaluate(() => window.saves), [
    { meals: [{ ...original, date: '2026-04-03', meal: '晚餐', foods: '鸡蛋两个', calories: 140 }] },
  ]);
  await page.getByText('当天暂无饮食记录').waitFor();
  await date.fill('2026-04-03');
  await edit.click();
  await input('foods').fill('取消本次修改');
  await row.getByRole('button', { name: '取消' }).click();
  await page.locator('.meal-list strong').getByText('鸡蛋两个').waitFor();
  assert.equal(await page.evaluate(() => window.saves.length), 1);
  console.log('PASS: date round-trip, new meal slot, move by original ID, cancel without a write');
  const list = page.locator('.meal-list');
  for (const width of [420, 810]) {
    await page.setViewportSize({ width, height: 800 });
    for (const variant of ['four', 'long']) {
      await page.goto('https://fixture.test/?' + variant);
      await edit.nth(3).waitFor();
      assert.equal(await edit.count(), 4);
      assert(await list.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollWidth <= el.clientWidth));
      const bounds = await list.evaluate(el => Array.from(el.children).map(row => {
        const box = row.getBoundingClientRect();
        return [...row.querySelectorAll('button')].every(button => {
          const rect = button.getBoundingClientRect();
          return rect.top >= box.top && rect.bottom <= box.bottom && rect.left >= box.left && rect.right <= box.right;
        });
      }));
      assert.deepEqual(bounds, [true, true, true, true], width + 'px ' + variant);
      await edit.last().click();
      assert.equal(await input('foods').inputValue(), '食物0');
      await row.getByRole('button', { name: '取消' }).click();
      assert(await list.evaluate(el => el.scrollTop > 0));
      assert.equal(await page.evaluate(() => window.saves.length), 0);
    }
  }
  console.log('PASS: four meals and long names, 420 / 810 px, contained controls, scroll, edit and cancel');
  db = await open();
  db.savePatch({ meals: [original] });
  let fail = true;
  let attempts = 0;
  await page.exposeFunction('commitPatch', patch => {
    attempts++;
    if (fail) throw new Error('模拟保存失败');
    db.savePatch(patch);
  });
  await page.addInitScript(meals => { window.initialMeals = meals; }, db.readState().meals);
  await page.goto('https://fixture.test/?failure');
  await edit.click();
  await input('foods').fill('已取消的更正');
  await row.getByRole('button', { name: '保存更正' }).click();
  await row.getByRole('alert').waitFor();
  const correctionRetry = row.getByRole('button', { name: '重试更正餐次' });
  await correctionRetry.waitFor();
  assert.equal(await page.getByRole('button', { name: '重试删除餐次' }).count(), 0);
  assert.equal(await input('foods').inputValue(), '已取消的更正');
  await row.getByRole('button', { name: '取消' }).click();
  await edit.waitFor();
  fail = false;
  assert.equal(await page.getByRole('button', { name: /重试/ }).count(), 0);
  assert.equal(await page.getByRole('alert').count(), 0);
  assert.equal(attempts, 1);
  db.close();
  db = await open();
  assert.deepEqual(db.readState().meals, [original]);
  await edit.click();
  assert.equal(await input('foods').inputValue(), original.foods);
  assert.equal(await correctionRetry.count(), 0);

  fail = true;
  await input('foods').fill('过期的更正');
  await row.getByRole('button', { name: '保存更正' }).click();
  await correctionRetry.waitFor();
  await input('foods').fill('鸡蛋和豆浆');
  fail = false;
  await correctionRetry.click();
  await edit.waitFor();
  assert.equal(attempts, 3);
  db.close();
  db = await open();
  assert.deepEqual(db.readState().meals, [{ ...original, foods: '鸡蛋和豆浆' }]);
  console.log('PASS: failed correction cancelled, no stale retry, inline retry uses current input, SQLite reopened twice');
  assert.deepEqual(errors, []);
} finally {
  db?.close();
  await browser?.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
