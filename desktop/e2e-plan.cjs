/* oxlint-disable typescript/no-require-imports */
// Optional browser smoke test: run against a local Vite server using an isolated context.
// PLAYWRIGHT_MODULE may point to an installed Playwright module outside this repository.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'persona-ui-fixture-'));
  const courses = [
    { id: 'synthetic-slot-36', name: '示例课程28', day: 1, row: 1, span: 1, time: '08:30–10:05', activeWeeks: [6], tone: 'violet', location: '教室A', teacher: '教师', weeks: '第6周', code: 'fixture-1' },
    { id: 'synthetic-slot-37', name: '电介质', day: 1, row: 2, span: 1, time: '10:20–11:55', activeWeeks: [6], tone: 'orange', location: '教室B', teacher: '教师', weeks: '第6周', code: 'fixture-2' },
  ];
  await fs.writeFile(path.join(root, 'legacy.json'), JSON.stringify({ courses, events: [] }));
  const store = await new PersonalOsStore(path.join(root, 'state.sqlite')).open(path.join(root, 'legacy.json'), {});
  const fixtureNow = new Date('2026-09-28T08:01:33Z');
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true });
  let testPage;
  try {
    const context = await browser.newContext({ viewport: { width: 1366, height: 1000 }, timezoneId: 'Asia/Shanghai' });
    const page = testPage = await context.newPage();
    page.setDefaultTimeout(12000);
    await page.clock.install({ time: new Date('2026-09-28T08:01:33Z') });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const fixtureActions = [
      { type: 'holiday', title: '国庆假期', date: '2026-10-01', endDate: '2026-10-07' },
      { type: 'upsert', kind: 'travel', title: '旅游度假', date: '2026-10-01', startTime: '06:00', endDate: '2026-10-05', endTime: '23:59', returnEvidence: '10月5日回来' },
    ];
    await page.exposeFunction('fixtureDesktopCall', async (method, args) => {
      switch (method) {
        case 'loadState': return { ...store.readState(), aiConfig: { endpoint: 'https://fixture.invalid', apiKey: '', model: 'fixture', hasApiKey: true } };
        case 'saveState': {
          if (args[0].expectedCalendarRevision !== store.getRevision()) throw new Error('stale renderer snapshot');
          store.savePatch(args[0]); return { ok: true, calendarRevision: store.getRevision() };
        }
        case 'captureDailyPlan': return store.captureDailyPlan(args[0], fixtureNow);
        case 'listPlanProposals': return store.listProposals();
        case 'createPlanProposal': return store.createProposal(args[0], args[1], fixtureNow);
        case 'updatePlanProposal': return store.updateProposal(args[0], args[1]);
        case 'rejectPlanProposal': return store.rejectProposal(args[0]);
        case 'previewPlanProposal': return store.previewProposal(args[0], fixtureNow, args[1]);
        case 'applyPlanProposal': return store.applyProposal(args[0], fixtureNow, args[1], args[3]);
        case 'getStartup': return { enabled: false };
        case 'getMaterialsRoot': return root;
        case 'aiChat':
          assert.equal(args[0].responseFormat, 'json');
          return { choices: [{ message: { content: JSON.stringify({ intent: 'plan', reply: '草案', actions: fixtureActions }) } }] };
        default: throw new Error(`Unexpected desktop call: ${method}`);
      }
    });
    await page.addInitScript(() => {
      window.qishiDesktop = Object.fromEntries(['loadState','saveState','captureDailyPlan','listPlanProposals','createPlanProposal','updatePlanProposal','rejectPlanProposal','previewPlanProposal','applyPlanProposal','getStartup','getMaterialsRoot','aiChat'].map((method) => [method, (...args) => window.fixtureDesktopCall(method, args)]));
    });
    await page.goto(process.env.PLAN_TEST_URL || 'http://127.0.0.1:5176/');
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await page.getByRole('textbox', { name: 'AI 消息', exact: true }).fill('国庆10月1日至7日不去上课，课程保留。旅游10月1日06:00出发，10月5日回来。');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    const proposals = page.getByRole('region', { name: '待确认安排' });
    await proposals.getByRole('button', { name: '确认 1 项', exact: true }).waitFor();
    assert.equal(await proposals.getByLabel('返程时间', { exact: true }).inputValue(), '');
    if (process.env.PLAN_SCREENSHOT) await page.screenshot({ path: process.env.PLAN_SCREENSHOT.replace('.png', '-cards.png'), fullPage: true });
    assert.equal(await proposals.getByText('待补充', { exact: true }).count(), 1);
    assert.equal(store.readState().events.length, 0);
    await proposals.getByRole('button', { name: '确认 1 项', exact: true }).click();
    await page.waitForFunction(async () => (await window.qishiDesktop.loadState()).annotations.length === 1);
    assert.equal(store.readState().events.length, 0);
    await page.reload();
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    await proposals.getByLabel('返程时间', { exact: true }).waitFor();
    assert.equal(await proposals.getByLabel('返程时间', { exact: true }).inputValue(), '');
    await proposals.getByLabel('返程时间', { exact: true }).fill('20:00');
    await proposals.getByRole('button', { name: '确认 1 项', exact: true }).click();
    await page.waitForFunction(async () => (await window.qishiDesktop.loadState()).events.length === 1);
    const saved = store.readState();
    assert.equal(saved.events[0].endAt, '2026-10-05T12:00:00.000Z');
    assert.equal(saved.courses.length, 2);
    assert.equal(saved.annotations.length, 1);
    await page.getByRole('button', { name: '周课表', exact: true }).click();
    await page.getByRole('button', { name: '下一周', exact: true }).click();
    assert.equal(await page.locator('.course-card.holiday-absent').count(), 2);
    assert.equal(await page.locator('.course-card.custom').filter({ hasText: '旅游度假' }).count(), 1);
    await page.locator('.course-card.holiday-absent').first().click();
    assert.equal(await page.getByRole('button', { name: '编辑本节', exact: true }).count(), 0);
    await page.getByRole('button', { name: '关闭', exact: true }).first().click();
    await page.getByRole('dialog').waitFor({ state: 'hidden' });
    if (process.env.PLAN_SCREENSHOT) await page.screenshot({ path: process.env.PLAN_SCREENSHOT, fullPage: true });
    assert.deepEqual(errors, []);
    console.log('PASS: editable cards, partial confirmation, restart, cross-day display, preserved courses, no page errors');
  } catch (error) {
    if (testPage) { console.error((await testPage.locator('body').innerText()).slice(-5000)); if (process.env.PLAN_SCREENSHOT) await testPage.screenshot({ path: process.env.PLAN_SCREENSHOT, fullPage: true }); }
    throw error;
  } finally { await browser.close(); store.close(); assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep)); await fs.rm(root, { recursive: true, force: true }); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
