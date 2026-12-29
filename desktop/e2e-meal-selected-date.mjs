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
const fixture = await fs.mkdtemp(path.join(work, 'meal-correction-'));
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
      id: 'first', date: '2026-04-01', meal: '早餐', foods: '鸡蛋',
      calories: 70, protein: 6.3, fat: 5.3, carbs: 0.4,
    };
    function Fixture() {
      const [meals, setMeals] = useState([
        { id: 'partial', date: '2026-04-01', meal: '早餐', foods: '旧餐', calories: 99 },
        { ...window.original, id: 'zero', date: '2026-04-02', fat: 0 },
        { id: 'half', date: '2026-04-02', meal: '晚餐', foods: '旧餐2', calories: 99, protein: 0, fat: 0 },
      ]);
      const props = useNutritionDialog({
        meals, todayIso: '2026-04-02', initialDate: '2026-04-01',
        commit: async patch => { window.saves.push(structuredClone(patch)); setMeals(patch.meals); },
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
  page.setDefaultTimeout(8000);
  await page.goto('https://fixture.test/');
  const total = page.getByText(/所选日合计/);
  await total.waitFor();
  assert.match(await total.innerText(), /99 kcal.*蛋白质 未知.*碳水 未知.*脂肪 未知/s);
  await page.locator('.meal-dialog > form input[type=date]').fill('2026-04-02');
  assert.match(await total.innerText(), /169 kcal.*蛋白质 6.3g.*碳水 未知.*脂肪 0.0g/s);
  assert.doesNotMatch(await page.locator('.meal-list').innerText(), /NaN|undefined/);
  assert.equal(await page.evaluate(() => window.saves.length), 0);
  console.log('PASS: partial legacy day, mixed day, known zero, no writes');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
