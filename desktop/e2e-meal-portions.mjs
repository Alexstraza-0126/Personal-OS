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
const fixture = await fs.mkdtemp(path.join(work, 'meal-portions-'));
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
    window.attempts = 0;
    const request = location.search === '?incomplete'
      ? async () => '{"calories":999}'
      : location.search === '?failure' ? async () => { throw new Error('离线测试'); } : undefined;
    window.original = {
      id: 'first', date: '2026-04-01', meal: '早餐', foods: '鸡蛋',
      calories: 70, protein: 6.3, fat: 5.3, carbs: 0.4,
    };
    function Fixture() {
      const [meals, setMeals] = useState([window.original]);
      const props = useNutritionDialog({
        meals, todayIso: '2026-04-02', initialDate: '2026-04-01',
        commit: async patch => {
          if (++window.attempts === 1) throw new Error('模拟保存失败');
          window.saves.push(structuredClone(patch));
          setMeals(patch.meals);
        },
        nutritionGoals: goals, bodyProfile: { age: '', height: '', weight: '', sex: '', goal: '', activity: '', eligible: false },
        healthSummary: { nutrition: { targets: goals, reason: '' }, consumed: goals, mealAdvice: '' },
        request,
        model: '', showNotice: () => {}, openAiWithPrompt: () => {}, createRecordId: () => 'next-' + window.attempts,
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
  let estimates = 0;
  for (const mode of ['', '?failure', '?incomplete']) {
    await page.goto('https://fixture.test/' + mode);
    const food = page.getByPlaceholder('尽量写份量', { exact: false });
    const calc = page.getByRole('button', { name: mode ? 'AI 自动计算' : '本地食物库计算' });
    const note = page.locator('.nutrition-auto span');
    const kcal = page.locator('.meal-dialog > form .macro-inputs input').last();
    async function estimate(sample, calories) {
      await food.fill(sample);
      await calc.click();
      const result = await kcal.inputValue();
      assert.equal(Number(result), calories, sample);
      if (mode === '?failure') assert.match(await note.innerText(), /离线测试/);
      if (mode === '?incomplete') assert.match(await note.innerText(), /营养数据不完整/);
      estimates++;
    }
    for (const [sample, calories] of [
      ['米饭净重200克', 232], ['牛奶净含量500ml', 305], ['鸡胸肉（熟重200克）', 266],
      ['米饭约为200克', 232], ['鸡蛋（水煮蛋）1个', 70], ['鸡蛋1个，水煮蛋1个', 140],
      ['鸡蛋✕2个', 140], ['鸡蛋＊2个', 140], ['鸡蛋✖2个', 140], ['鸡蛋两个共100克', 140],
      ['鸡蛋×2个', 140], ['鸡蛋*2个', 140], ['鸡蛋X2个', 140],
      ['鸡蛋两个共80克', 112], ['鸡蛋2个共80克', 112], ['鸡蛋✕2个米饭共100克', 256],
      ['米饭一碗（200克）', 232], ['米饭大概200克', 232], ['鸡蛋两枚共100克', 140],
      ['鸡蛋两枚共80克', 112], ['鸡蛋两枚共100克米饭200克', 372],
      ['鸡胸肉约重200克', 266], ['牛奶一盒（500ml）', 305],
      ['鸡蛋1个（水煮蛋）', 70], ['鸡蛋1个+水煮蛋1个', 140],
    ]) await estimate(sample, calories);
    assert.equal(await page.evaluate(() => window.saves.length), 0);
    assert.equal(await page.evaluate(() => window.attempts), 0);

    const save = page.getByRole('button', { name: '记录这一餐' });
    for (const [sample, calories] of [
      ['米饭一碗200克', 232], ['鸡蛋两枚共100克米饭200克', 372],
      ['牛奶一盒（500ml）', 305], ['鸡蛋1个（水煮蛋）', 70], ['鸡蛋1个+水煮蛋1个', 140],
    ]) {
      await estimate(sample, calories);
      if (sample === '米饭一碗200克') {
        await save.click();
        await page.getByText('模拟保存失败', { exact: false }).waitFor();
        assert.equal(await food.inputValue(), sample);
        assert.equal(Number(await kcal.inputValue()), calories);
        assert.equal(await page.evaluate(() => window.saves.length), 0);
      }
      await save.click();
      const meals = await page.evaluate(() => window.saves.at(-1).meals);
      assert.deepEqual(meals.filter(m => m.foods === sample).map(m => m.calories), [calories]);
    }
    assert.equal(await page.evaluate(() => window.saves.length), 5);
    assert.equal(await page.evaluate(() => window.attempts), 6);
  }
  console.log('PASS:', estimates, 'estimates over three modes, 15 saved meals and 3 failed first attempts');
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await fs.rm(fixture, { recursive: true, force: true });
}
