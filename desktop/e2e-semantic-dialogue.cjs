/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable } = require('./dev-runtime.cjs');
const { positionForDate, shiftDate } = require('./calendar-domain.mjs');

async function verify() {
  const live = process.env.QISHI_LIVE_DIALOGUE === '1';
  const output = path.resolve(__dirname, '../work/semantic-dialogue');
  fs.mkdirSync(output, { recursive: true });
  const profile = fs.mkdtempSync(
    path.join(live ? require('node:os').tmpdir() : output, 'persona-dialogue-'),
  );
  if (live && !process.env.QISHI_TEST_MODEL_KEY)
    throw Error('Live dialogue needs a dedicated QISHI_TEST_MODEL_KEY');
  const date = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
  }).format(new Date());
  const tomorrow = shiftDate(date, 1);
  const position = positionForDate(tomorrow);
  fs.writeFileSync(
    path.join(profile, 'qishi-state.json'),
    JSON.stringify({
      ai: {
        endpoint: 'https://synthetic.invalid',
        model: 'test',
        encryptedKey: '',
      },
      tasks: [],
      events: [],
      chatHistory: [],
      courses: [
        {
          id: 'lab',
          code: 'lab-code',
          name: '量子实验',
          teacher: '测试',
          location: '测试',
          weeks: '测试',
          tone: 'blue',
          time: '10:20–11:37',
          row: 2,
          span: 1,
          day: position.day,
          activeWeeks: [position.week],
        },
      ],
    }),
  );
  const bootstrap = path.join(profile, 'bootstrap.cjs');
  const main = path.join(__dirname, 'main.cjs');
  fs.writeFileSync(
    bootstrap,
    [
      "const {app,net,BrowserWindow}=require('electron');",
      "app.setPath('userData'," +
        JSON.stringify(profile) +
        ");app.setPath('sessionData'," +
        JSON.stringify(profile) +
        ');',
      'BrowserWindow.prototype.show=function(){};global.turns=[];',
      "const fetch=net.fetch.bind(net);net.fetch=async(url,options)=>{const input=JSON.parse(options.body);const facts=JSON.parse(input.messages.at(-1).content);global.turns.push({message:facts.message,sections:facts.sections.length,course:facts.schedule.includes('11:37')});",
      "if(process.env.QISHI_LIVE_DIALOGUE==='1')return fetch(url,options);return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(global.nextTurn)}}]}));};",
      'require(' + JSON.stringify(main) + ');',
    ].join('\n'),
  );
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.QISHI_DESKTOP_DEV_URL;
  delete env.QISHI_DEV_RESTART_SESSION;
  const app = await _electron.launch({
    executablePath: process.env.QISHI_TEST_PACKAGED_EXE || electronExecutable(),
    args: process.env.QISHI_TEST_PACKAGED_EXE
      ? ['--user-data-dir=' + profile]
      : [bootstrap],
    env,
  });
  const checks = [];
  try {
    const page = await app.firstWindow();
    if (process.env.QISHI_TEST_PACKAGED_EXE) {
      await app.evaluate(({ net }, liveMode) => {
        global.turns = [];
        const fetch = net.fetch.bind(net);
        net.fetch = async (url, options) => {
          const facts = JSON.parse(
            JSON.parse(options.body).messages.at(-1).content,
          );
          global.turns.push({
            message: facts.message,
            sections: facts.sections.length,
            course: facts.schedule.includes('11:37'),
          });
          if (liveMode) return fetch(url, options);
          return new Response(
            JSON.stringify({
              choices: [
                { message: { content: JSON.stringify(global.nextTurn) } },
              ],
            }),
          );
        };
      }, live);
      await page.waitForFunction(
        () => !!window.qishiDesktop && document.querySelector('.view-tabs'),
      );
      await page.evaluate(() =>
        window.qishiDesktop.saveState({ chatHistory: [] }),
      );
      await page.reload();
    }
    page.setDefaultTimeout(live ? 185000 : 12000);
    await page.addLocatorHandler(
      page.getByRole('button', { name: '稍后再写', exact: true }),
      (node) => node.click(),
    );
    await page.waitForFunction(
      () => document.querySelector('.view-tabs') && window.qishiDesktop,
    );
    if (live) {
      await page.evaluate(async (key) => {
        await window.qishiDesktop.saveAiConfig({
          endpoint: 'https://api.deepseek.com',
          model: 'deepseek-v4-flash',
          apiKey: key,
        });
      }, process.env.QISHI_TEST_MODEL_KEY);
      await page.reload();
    }
    await page.getByRole('button', { name: 'AI 助理', exact: true }).click();
    const send = async (message, answer) => {
      await app.evaluate((_, value) => {
        global.nextTurn = value;
      }, answer);
      const replies = page
        .locator('.chat-message.assistant')
        .filter({ hasNot: page.locator('.typing') });

      await page
        .getByRole('textbox', { name: 'AI 消息', exact: true })
        .fill(message);
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await page.getByText(message, { exact: true }).last().waitFor();
      await page
        .getByText('正在思考…', { exact: true })
        .waitFor({ state: 'hidden' });
      return replies.last().innerText();
    };
    const proposals = () =>
      page.evaluate(() => window.qishiDesktop.listPlanProposals());
    const state = () => page.evaluate(() => window.qishiDesktop.loadState());
    const pass = (name) => {
      checks.push(name);
      console.log('PASS ' + name);
    };
    const schedule = {
      kind: 'schedule',
      title: '实验笔记',
      day: 1,
      mode: 'exact',
      start: { courseId: 'lab', edge: 'end' },
      minutes: 23,
    };
    await send(
      '明天那堂量子实验一下课，我就想花二十三分钟整理实验笔记，替我留出这段时间。',
      schedule,
    );
    let [proposal] = await proposals();
    assert.ok(proposal, 'expected course-anchored proposal');
    assert.equal(proposal.actions[0].date, tomorrow);
    assert.equal(proposal.actions[0].startTime, '11:37');
    assert.equal(proposal.actions[0].endTime, '12:00');
    assert.equal((await state()).events.length, 0);
    pass('nonstandard real course end 11:37 + 23 minutes, proposal only');
    await page.getByRole('button', { name: '取消全部', exact: true }).click();
    await send(
      '离散数学习题明天就要交了，想到这个有点紧张，我只是想跟你聊聊。',
      { kind: 'reply', text: '临近截止觉得紧张很正常。哪部分最让你担心？' },
    );
    assert.equal((await proposals()).length, 0);
    assert.equal((await state()).tasks.length, 0);
    pass('mentioning a deadline while venting does not schedule or capture');
    await send('明天下午给写阅读笔记腾出一段时间，具体写多久我还没定。', {
      kind: 'reply',
      text: '你想给阅读笔记留多少分钟？',
    });
    assert.equal((await proposals()).length, 0);
    pass('missing duration does not default to an hour');
    await send('那就十七分钟吧，从十五点零七开始。', {
      kind: 'schedule',
      title: '阅读笔记',
      mode: 'exact',
      day: 1,
      start: '15:07',
      minutes: 17,
    });
    [proposal] = await proposals();
    assert.ok(proposal);
    assert.equal(proposal.actions[0].startTime, '15:07');
    assert.equal(proposal.actions[0].endTime, '15:24');
    pass('follow-up retains date/goal, exact 15:07–15:24');
    await page.getByRole('button', { name: '取消全部', exact: true }).click();
    await send('明天十点半开始写报告，只能那个时间，要二十分钟。', {
      ...schedule,
      start: '10:30',
      minutes: 20,
    });
    assert.equal((await proposals()).length, 0);
    pass('occupied exact time is never moved to another slot');
    await send(
      '替我留一下明天第四节刚开始的十分钟，不清楚第四节几点开始的话就问我。',
      { ...schedule, start: { section: 4, edge: 'start' }, minutes: 10 },
    );
    assert.equal((await proposals()).length, 0);
    pass('unknown individual period boundary asks for clarification');
    await send(
      '帮我把量子实验的第二份作业存个待办，后天十六点十分要交，先不用给它找时间。',
      {
        kind: 'capture',
        task: {
          title: '量子实验第二份作业',
          courseKey: 'lab-code',
          note: '',
          deadline: { day: 2, time: '16:10' },
        },
      },
    );
    const card = page.getByRole('region', {
      name: '任务登记确认',
      exact: true,
    });
    await card.waitFor();
    assert.equal((await state()).tasks.length, 0);
    assert.equal((await proposals()).length, 0);
    assert.equal(
      await card.getByLabel('登记任务课程').inputValue(),
      'lab-code',
    );
    await card
      .getByRole('button', { name: '确认登记任务', exact: true })
      .click();
    await card.waitFor({ state: 'hidden' });
    const saved = (await state()).tasks[0];
    assert.equal(saved.dueAt, shiftDate(date, 2) + 'T08:10:00.000Z');
    pass(
      'semantic task capture retains deadline and course without scheduling',
    );
    await send('这份我刚交上去，帮我勾掉吧。', {
      kind: 'complete',
      taskId: saved.id,
    });
    const choice = page.getByRole('region', {
      name: '选择作业任务',
      exact: true,
    });
    await choice.waitFor();
    assert.notEqual((await state()).tasks[0].status, 'done');
    await choice.getByRole('button', { name: new RegExp(saved.title) }).click();
    await choice.waitFor({ state: 'hidden' });
    assert.equal((await state()).tasks[0].status, 'done');
    pass('completion is scoped to a saved ID and confirmed before persistence');
    const turns = await app.evaluate(() => global.turns);
    assert.equal(turns.length, 8);
    assert.ok(turns.every((turn) => turn.sections === 6 && turn.course));
    fs.writeFileSync(
      path.join(output, live ? 'live-result.json' : 'mock-result.json'),
      JSON.stringify({ live, checks, turns }, null, 2),
    );
  } catch (error) {
    const page = await app.firstWindow();
    console.error(
      (
        await page
          .locator('.chat-message.assistant')
          .last()
          .innerText({ timeout: 1000 })
          .catch(() => '')
      ).slice(-500),
    );
    throw error;
  } finally {
    if (live) {
      const page = await app.firstWindow();
      await page
        .evaluate(() => window.qishiDesktop.clearAiConfig())
        .catch(() => {});
    }
    await app.close();
  }
}
void verify().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
