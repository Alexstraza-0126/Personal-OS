const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

async function verify() {
  const root = path.resolve(process.argv[2] || path.join(__dirname, '../work/m6'));
  fs.mkdirSync(root, { recursive: true });
  const run = fs.mkdtempSync(path.join(root, 'preview-'));
  const profile = path.join(run, 'profile');
  fs.mkdirSync(profile);
  const previewUrl = 'http://127.0.0.1:5187/';
  const bootstrap = path.join(run, 'start.cjs');
  fs.writeFileSync(bootstrap, `
    const { app, BrowserWindow } = require('electron');
    app.setPath('userData', ${JSON.stringify(profile)});
    app.setPath('sessionData', ${JSON.stringify(profile)});
    void app.whenReady().then(() => new BrowserWindow({
      show: false, width: 810, height: 640, webPreferences: {
        nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false,
      },
    }).loadURL(${JSON.stringify(previewUrl)})).catch(error => { console.error(error); app.exit(1); });`);
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const project = path.resolve(__dirname, '..');
  const vite = path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js');
  const log = fs.openSync(path.join(run, 'vite.log'), 'w');
  const server = spawn(process.execPath, [vite, '--config', 'tooling/module-dev/vite.config.ts', '--port', '5187'], {
    cwd: project, windowsHide: true, stdio: ['ignore', log, log],
  });
  fs.closeSync(log);
  let app;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 60 && server.exitCode === null; attempt++) {
      const response = await fetch(previewUrl, { signal: AbortSignal.timeout(500) }).catch(() => null);
      if (response?.ok && (await response.text()).includes('<title>persona · 模块预览</title>')) {
        ready = true;
        break;
      }
      await delay(200);
    }
    assert.ok(ready && server.exitCode === null, 'Vite preview did not start');
    app = await _electron.launch({ executablePath: require('electron'), args: [bootstrap], env });
    const page = await app.firstWindow();
    const card = page.getByRole('region', { name: '近期重要日' });
    const mode = page.getByLabel('卡片状态');
    await card.getByText('项目纪念日').waitFor();
    assert.match(await card.innerText(), /今天/);
    await card.getByRole('button', { name: /模拟考试/ }).click();
    const feedback = page.getByRole('status', { name: '预览操作结果' });
    assert.equal(await feedback.innerText(), '模拟考试');
    const subscribers = async expected => {
      await page.getByRole('button', { name: '查看订阅数' }).click();
      assert.equal(await feedback.innerText(), `订阅数：${expected}`);
    };
    await subscribers(1);
    await page.getByRole('button', { name: '空数据' }).click();
    await card.getByRole('button', { name: '添加重要日期' }).click();
    assert.equal(await feedback.innerText(), '管理入口');
    await mode.selectOption('missing');
    await page.getByRole('status', { name: '重要日' }).filter({ hasText: '缺少必需模块' }).waitFor();
    await subscribers(0);
    await mode.selectOption('broken');
    await page.getByRole('status', { name: '重要日' }).filter({ hasText: '暂时无法加载' }).waitFor();
    await subscribers(0);
    await mode.selectOption('ready');
    await page.getByRole('button', { name: '合成数据' }).click();
    await card.getByText('项目纪念日').waitFor();
    await subscribers(1);
    await mode.selectOption('off');
    await subscribers(0);
    await mode.selectOption('ready');
    await card.getByText('项目纪念日').waitFor();
    await subscribers(1);
    assert.equal(await page.evaluate(() => typeof window.qishiDesktop), 'undefined');
    assert.equal(await card.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.getByRole('button', { name: '编辑合成重要日' }).click();
    const manager = page.getByRole('dialog', { name: '重要日子与倒计时' });
    await manager.getByRole('button', { name: '编辑项目纪念日' }).click();
    await manager.getByLabel('重要日名称').fill('模拟草稿保持');
    await manager.getByRole('button', { name: '模拟另一窗口保存' }).click();
    await manager.getByText('模拟另一窗口已保存').waitFor();
    await manager.getByRole('button', { name: '保存重要日' }).click();
    await manager.getByRole('alert').filter({ hasText: '草稿已保留' }).waitFor();
    assert.equal(await manager.getByLabel('重要日名称').inputValue(), '模拟草稿保持');
    await manager.getByRole('button', { name: '模拟保存失败' }).click();
    await manager.getByRole('button', { name: '保存重要日' }).click();
    await manager.getByRole('alert').filter({ hasText: '保存失败' }).waitFor();
    await manager.getByRole('button', { name: '保存重要日' }).click();
    await manager.getByRole('button', { name: '删除模拟草稿保持' }).click();
    await manager.getByText('还没有重要日子').waitFor();
    await manager.getByLabel('重要日名称').fill('  ');
    await manager.getByLabel('重要日日期').fill('2026-11-28');
    await manager.getByRole('button', { name: '添加', exact: true }).click();
    await manager.getByRole('alert').filter({ hasText: '重要日名称' }).waitFor();
    await manager.getByLabel('重要日名称').fill('预览本地新增');
    await manager.getByRole('button', { name: '添加', exact: true }).click();
    await manager.getByRole('button', { name: '删除预览本地新增' }).waitFor();
    await manager.getByRole('button', { name: '完成' }).click();
    const capture = () => app.evaluate(async ({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      const options = { stayHidden: true, stayAwake: true };
      await contents.capturePage(undefined, options);
      const capture = await contents.capturePage(undefined, options);
      return capture.toPNG().toString('base64');
    });
    const png = await capture();
    assert.ok(png.length > 500);
    fs.writeFileSync(path.join(run, 'important-dates.png'), Buffer.from(png, 'base64'));
    console.log(`PASS: isolated preview, module fallback, unsubscribe/remount and editable fake-port CRUD, invalid input and conflict/failure retry. Evidence: ${run}`);

    const moduleChoice = page.getByLabel('预览模块');
    await moduleChoice.selectOption('character');
    const stage = page.locator('.character-motion-stage');
    const portrait = stage.locator('.character-sprite');
    const pose = page.getByLabel('角色状态');
    const press = name => page.getByRole('button', { name, exact: true }).click();
    const attr = (selector, name, value) => page.waitForFunction(({ selector, name, value }) =>
      document.querySelector(selector)?.getAttribute(name) === value, { selector, name, value });
    const semantic = value => attr('.character-motion-stage', 'data-semantic-state', value);
    await stage.waitFor();
    const states = ['idle', 'listening', 'happy', 'thinking', 'speaking', 'curious', 'shy', 'sleepy', 'surprised', 'celebrating'];
    for (const state of states) {
      await pose.selectOption(state);
      await attr('.character-sprite', 'data-character-state', state);
      await page.waitForFunction(() => document.querySelector('.character-sprite')?.naturalWidth > 0);
    }
    await page.getByLabel('模拟缺少思考素材').check();
    await attr('.character-motion-stage', 'data-character-asset', 'main-neutral');
    assert.equal(await stage.getAttribute('data-motion-preset'), 'thinking');
    await page.getByLabel('模拟缺少思考素材').uncheck();
    await page.getByLabel('模拟角色模块加载失败').check();
    await page.getByText('persona 角色 · 暂时无法加载').waitFor();
    await page.getByLabel('模拟角色模块加载失败').uncheck();
    await stage.waitFor();
    await press('模拟完整对话');
    await semantic('speaking');
    await press('前进 6 秒');
    await semantic('idle');
    await press('模拟交错请求');
    await semantic('thinking');
    await press('前进 60 秒');
    await attr('.character-motion-stage', 'data-thinking-stage', 'reassuring');
    await press('模拟请求失败');
    await semantic('surprised');
    await press('前进 6 秒');
    await press('模拟保存失败');
    assert.notEqual(await stage.getAttribute('data-semantic-state'), 'celebrating');
    await press('任务完成已保存');
    await semantic('celebrating');
    await press('前进 6 秒');
    await press('日程已保存');
    await semantic('celebrating');
    await press('卸载角色');
    await stage.waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('status', { name: '角色计时器' }).innerText(), '0');
    await press('重新挂载角色');
    await stage.waitFor();
    await pose.selectOption('thinking');
    await attr('.character-motion-stage', 'data-character-asset', 'thinking');
    const sizes = [];
    for (const width of [1440, 1060, 940, 680]) {
      await page.setViewportSize({ width, height: 850 });
      const box = await portrait.boundingBox();
      assert.ok(box && box.width > 0 && box.width <= width && box.x >= 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      sizes.push({ width, sprite: box.width });
    }
    const motion = stage.locator('.character-motion-layer--current .character-motion');
    assert.equal(await motion.evaluate(node => getComputedStyle(node).animationName), 'character-motion-think');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await motion.evaluate(node => getComputedStyle(node).animationName), 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 810, height: 760 });
    fs.writeFileSync(path.join(run, 'character.png'), Buffer.from(await capture(), 'base64'));
    assert.equal(await page.evaluate(() => typeof window.qishiDesktop), 'undefined');
    await moduleChoice.selectOption('personal-tools');
    await page.getByRole('region', { name: '近期重要日' }).waitFor();
    fs.writeFileSync(path.join(run, 'character-result.json'), JSON.stringify({ states, sizes, unloadedTimers: 0, rendererFallback: true }, null, 2));
    console.log(`PASS: both module previews, Character states, fallback, stale requests, timers, animations and viewport sizes. Evidence: ${run}`);

    await moduleChoice.selectOption('calendar');
    await page.getByRole('button', { name: /合成课程/ }).waitFor();
    await press('查看空闲时间');
    await page.getByRole('list', { name: '空闲时间' }).getByText('11:30–18:00').waitFor();
    await press('新建日程');
    const form = page.getByRole('dialog', { name: '安排一段时间' });
    await form.getByLabel('做什么').fill('预览新增日程');
    await form.getByLabel('开始时间').fill('10:45');
    await form.getByLabel('结束时间').fill('11:15');
    await form.getByRole('button', { name: '加入日程' }).click();
    await form.getByText(/与“合成日程”冲突/).waitFor();
    await form.getByLabel('开始时间').fill('12:00');
    await form.getByLabel('结束时间').fill('13:00');
    await form.getByRole('button', { name: '加入日程' }).click();
    await form.waitFor({ state: 'hidden' });
    await press('模拟版本冲突');
    await page.getByRole('button', { name: /预览新增日程/ }).click();
    const edit = page.getByRole('dialog', { name: '编辑安排' });
    await edit.getByLabel('做什么').fill('预览改名日程');
    await edit.getByRole('button', { name: '保存修改' }).click();
    await edit.getByText(/版本冲突/).waitFor();
    await edit.getByRole('button', { name: '保存修改' }).click();
    await page.getByRole('button', { name: /预览改名日程/ }).waitFor();
    fs.writeFileSync(path.join(run, 'calendar.png'), Buffer.from(await capture(), 'base64'));

    await moduleChoice.selectOption('tasks');
    const board = page.getByRole('region', { name: '任务板' });
    await board.getByText('合成作业', { exact: true }).waitFor();
    await press('模拟保存失败');
    await board.getByRole('button', { name: '接取任务', exact: true }).click();
    await board.getByRole('alert').filter({ hasText: '模拟保存失败' }).waitFor();
    await board.getByRole('button', { name: '接取任务', exact: true }).click();
    await board.getByRole('button', { name: '完成任务', exact: true }).waitFor();
    await board.getByRole('button', { name: '完成任务', exact: true }).click();
    await board.getByRole('button', { name: '已完成', exact: true }).click();
    await board.getByText('合成作业', { exact: true }).waitFor();
    await board.getByRole('button', { name: /查看关联日程/ }).click();
    await page.getByText(/已请求打开 Calendar 日程/).waitFor();
    fs.writeFileSync(path.join(run, 'tasks.png'), Buffer.from(await capture(), 'base64'));
    assert.equal(await page.evaluate(() => typeof window.qishiDesktop), 'undefined');
    console.log(`PASS: Calendar and Tasks previews with registered UI, fake ports, CRUD, conflict, retry, free time and linked schedule. Evidence: ${run}`);

    await moduleChoice.selectOption('knowledge');
    const explorer = page.getByRole('region', { name: '智能文件资源管理器' });
    await explorer.getByText('实验讲义.pdf', { exact: true }).waitFor();
    await page.getByRole('button', { name: /展开课程 实验物理/ }).click();
    await page.getByRole('button', { name: /折叠课程 实验物理/ }).waitFor();
    await explorer.getByRole('button', { name: '详情 / 作业', exact: true }).click();
    const detail = page.getByRole('region', { name: '文件详情' });
    await detail.getByRole('button', { name: '添加到任务板', exact: true }).click();
    await detail.getByRole('button', { name: '确认添加任务', exact: true }).click();
    await detail.getByText('已添加到任务板，尚未创建日程。').waitFor();
    await detail.getByRole('button', { name: '关闭详情', exact: true }).click();
    await page.getByText('本地正文搜索与引用来源', { exact: true }).click();
    await page.getByLabel('正文关键词').fill('实验');
    await page.getByRole('button', { name: '搜索正文', exact: true }).click();
    await page.locator('.knowledge-search-results mark').filter({ hasText: '实验' }).waitFor();
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    fs.writeFileSync(path.join(run, 'knowledge.png'), Buffer.from(await capture(), 'base64'));
    await page.getByLabel('合成资料状态').selectOption('index-error');
    await page.getByText('合成索引暂不可用', { exact: true }).waitFor();
    await page.getByRole('button', { name: '托管资料', exact: true }).click();
    await page.getByText('更多', { exact: true }).click();
    await page.getByRole('button', { name: '移除本地副本.txt', exact: true }).click();
    await page.getByText('这个分类还是空的').waitFor();
    await page.getByRole('button', { name: '添加第一份资料', exact: true }).click();
    await page.getByText('新增资料.txt', { exact: true }).click();
    await page.getByText('已打开合成文件 新增资料.txt', { exact: true }).waitFor();
    console.log(`PASS: Knowledge preview, course tree, document and task confirmation, search highlight, index errors and managed file controls. Evidence: ${run}`);
    await moduleChoice.selectOption('fitness');
    await page.getByRole('button', { name: '记录锻炼', exact: true }).waitFor();
    const captureWellness = async name => {
      await capture();
      await page.waitForTimeout(400);
      fs.writeFileSync(path.join(run, name), Buffer.from(await capture(), 'base64'));
    };
    await captureWellness('fitness.png');
    await press('记录锻炼'); await page.getByRole('form', { name: '记录实际锻炼' }).waitFor();
    await moduleChoice.selectOption('nutrition');
    await press('断开训练摘要'); await press('打开饮食与营养');
    const nutrition = page.getByRole('dialog');
    await nutrition.getByText('鸡蛋与米饭', { exact: true }).waitFor();
    await captureWellness('nutrition.png');
    await page.keyboard.press('Escape');
    await press('保存失败'); await press('打开饮食与营养');
    await nutrition.getByLabel('吃了什么').fill('合成午餐');
    await nutrition.getByRole('button', { name: '记录这一餐' }).click();
    await nutrition.getByRole('alert').waitFor();
    assert.equal(await nutrition.getByLabel('吃了什么').inputValue(), '合成午餐');
    await nutrition.getByRole('button', { name: '记录这一餐' }).click();
    await nutrition.getByText('合成午餐', { exact: true }).waitFor();
    console.log(`PASS: Fitness and Nutrition previews with real controls, missing training summary, failed meal save and draft retry. Evidence: ${run}`);

    await moduleChoice.selectOption('assistant');
    await page.getByLabel('AI 消息').fill('合成消息');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await page.getByText('已收到合成消息。', { exact: true }).waitFor();
    await moduleChoice.selectOption('preferences');
    await page.getByRole('button', { name: '重新载入' }).click();
    await moduleChoice.selectOption('suggestions');
    await page.getByRole('button', { name: '合成时钟前进一天' }).waitFor();
    await moduleChoice.selectOption('focus-review');
    await page.getByRole('button', { name: '开始合成专注' }).click();
    await page.getByRole('button', { name: '合成时钟前进五分钟' }).click();
    await page.getByRole('button', { name: '暂停合成专注' }).click();
    await page.getByRole('button', { name: '生成今日复盘' }).click();
    await page.getByText(/计划时间块 2 项，已标记完成 1 项；有记录的专注时长 5 分钟/).waitFor();
    await moduleChoice.selectOption('dashboard');
    await page.getByRole('heading', { name: 'Dashboard' }).waitFor();
    await page.getByText('项目纪念日', { exact: true }).first().waitFor();
    await page.getByRole('button', { name: '显示空状态' }).click();
    await page.getByRole('button', { name: '显示样例' }).waitFor();
    await page.getByRole('button', { name: '显示样例' }).click();
    const tasksCard = page.getByRole('region', { name: '作业与截止提醒' });
    await tasksCard.getByText(/合成课程/).waitFor();
    await page.getByRole('button', { name: '移除可选课程目录' }).click();
    await tasksCard.getByText(/未关联课程/).waitFor();
    await page.getByRole('button', { name: '模拟重要日加载失败' }).click();
    await page.getByText(/重要日 · 暂时无法加载/).waitFor();
    await tasksCard.getByRole('button', { name: '查看任务' }).click();
    await page.getByText('查看合成任务', { exact: true }).waitFor();
    await page.getByRole('button', { name: '卸载重要日' }).click();
    await page.getByText(/重要日 · 暂时无法加载/).waitFor({ state: 'detached' });
    await page.getByRole('button', { name: '重新挂载重要日' }).click();
    await page.getByText('项目纪念日', { exact: true }).first().waitFor();
    await tasksCard.getByText(/未关联课程/).waitFor();
    console.log('PASS: Dashboard empty, optional dependency, isolated failure and remount');
    console.log('PASS: all eleven independent module previews rendered in isolated Electron');

  } finally {
    try { await app?.close(); }
    finally { server.kill(); }
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
