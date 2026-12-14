/* oxlint-disable typescript/no-require-imports */
// Real production Electron, isolated userData/SQLite. No user files or AI requests.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { _electron: electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { electronExecutable } = require('./dev-runtime.cjs');
const output = path.resolve(__dirname, process.env.UI_THEME_OUTPUT || '../work/ui-theme/electron');
const ids = ['aurora-mint', 'lavender-night', 'sage-sand', 'sunset-coral'];
const names = ['Aurora Mint', 'Lavender Night', 'Sage Sand', 'Sunset Coral'];
const key = 'personal-os.ui-theme.v1';
const interactionOnly = process.env.UI_THEME_INTERACTIONS_ONLY === '1';

async function verify() {
  fs.mkdirSync(output, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(output, 'fixture-'));
  const data = path.join(fixture, 'data'), source = path.join(fixture, '课程资料');
  fs.mkdirSync(data); fs.mkdirSync(source);
  fs.mkdirSync(path.join(source, '课件'));
  fs.writeFileSync(path.join(source, '课件', '磁性材料笔记.txt'), '磁性材料的课堂笔记。\nHomework\n1. Explain magnetic domains');
  fs.writeFileSync(path.join(source, '复习清单.md'), '# 复习清单\n记录课程知识与练习。');
  const tasks = ['inbox', 'in_progress', 'done'].map((status, index) => ({
    id: `theme-task-${index}`, title: ['复习磁性材料知识点', '完成课程练习', '整理课堂笔记'][index],
    note: '主题验收样本：原有内容和状态必须保持。', source: '磁性材料', status,
    priority: 'high', createdAt: new Date().toISOString(), ...(status === 'done' ? { completedAt: new Date().toISOString() } : {}),
  }));
  fs.writeFileSync(path.join(data, 'qishi-state.json'), JSON.stringify({
    tasks, courses: [], events: [{ id: 'theme-event', title: '主题验收保留日程', date: '2030-01-02', startTime: '09:00', endTime: '10:00' }],
  }));
  const { KnowledgeManager } = require('../desktop-dist/knowledge-core.cjs');
  const manager = new KnowledgeManager(path.join(data, 'qishi-knowledge.sqlite'), {
    parserWorkerPath: path.resolve(__dirname, '../desktop-dist/knowledge-parser-worker.cjs'),
  });
  try { const folder = await manager.addFolder(source); await manager.scanFolder(folder.id, { recognize: true }); await manager.whenIdle(); }
  finally { await manager.close(); }
  const bootstrap = path.join(fixture, 'bootstrap.cjs');
  fs.writeFileSync(bootstrap, `const {app,BrowserWindow,net}=require('electron');
    app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
    global.__themeNetwork=0;net.fetch=async()=>{global.__themeNetwork++;throw Error('Network forbidden');};
    BrowserWindow.prototype.show=function(){};
    const load=BrowserWindow.prototype.loadFile;BrowserWindow.prototype.loadFile=function(...args){this.webContents.setBackgroundThrottling(false);return load.apply(this,args);};
    require(${JSON.stringify(path.join(__dirname, 'main.cjs'))});`);
  let app, page;
  const checks = [], metrics = [], errors = [];
  const pass = text => { checks.push(text); console.log(`PASS: ${text}`); };
  const launch = async () => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE; delete env.QISHI_DESKTOP_DEV_URL; delete env.QISHI_DEV_RESTART_SESSION;
    app = await electron.launch({ executablePath: electronExecutable(), args: [bootstrap], env, timeout: 30000 });
    page = await app.firstWindow(); page.setDefaultTimeout(15000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    page.on('pageerror', error => errors.push(error.message));
    await page.addLocatorHandler(page.getByRole('button', { name: '稍后再写', exact: true }), button => button.click());
    await page.waitForFunction(() => !!window.qishiDesktop && !!document.querySelector('.app-shell'));
    await page.setViewportSize({ width: 1440, height: 1000 });
  };
  const closeDialog = async () => { await page.locator('[data-slot="dialog-close"]').last().click(); await page.locator('[data-slot="dialog-content"]').waitFor({ state: 'hidden' }); };
  const settings = async () => {
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '外观', exact: true }).click();
  };
  const capture = async name => {
    if (interactionOnly) return;
    await page.evaluate(() => { for(const animation of document.getAnimations()) if(animation.effect?.getTiming().iterations !== Infinity)animation.finish(); });
    // Hidden Electron windows need a paint after React commits and dialog animations finish.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForTimeout(150);
    // Capture wakes a hidden compositor. Discard that first frame and wait for its new paint.
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForTimeout(250);
    const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
    fs.writeFileSync(path.join(output, name), Buffer.from(png, 'base64'));
  };
  const business = () => page.evaluate(async () => {
    const state = await window.qishiDesktop.loadState();
    return { tasks: state.tasks, events: state.events, courses: state.courses, calendarRevision: state.calendarRevision };
  });
  const geometry = async selector => {
    await page.evaluate(() => { for(const animation of document.getAnimations()) if(animation.effect?.getTiming().iterations !== Infinity)animation.finish(); });
    return page.locator(selector).evaluate(node => {
    const r=node.getBoundingClientRect();
    return { x:r.x, y:r.y, width:r.width, height:r.height, scrollWidth:node.scrollWidth, clientWidth:node.clientWidth };
    });
  };
  const contrast = async () => page.evaluate(() => {
    const css=getComputedStyle(document.documentElement), canvas=document.createElement('canvas');
    canvas.width=canvas.height=1;
    const ctx=canvas.getContext('2d');
    const rgb=value=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=value;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data].slice(0,3)};
    const token=name=>rgb(css.getPropertyValue('--color-'+name).trim());
    const lum=rgb=>rgb.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((v,c,i)=>v+c*[.2126,.7152,.0722][i],0);
    const ratio=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};
    const pairs=[['text','surface'],['text','surface-alt'],['text-secondary','surface-alt'],['text-secondary','bg'],['primary-text','surface'],['primary-text','selected'],['on-primary','primary'],['on-primary','primary-hover'],['sidebar-text','sidebar-bg'],['sidebar-muted','sidebar-bg'],['sidebar-text','sidebar-hover'],['sidebar-active-text','sidebar-active'],['accent-text','accent-soft'],['warm-text','warm-soft'],...['success','warning','error','info'].map(s=>[s+'-text',s+'-bg'])];
    return pairs.map(([fg,bg])=>({fg,bg,ratio:ratio(token(fg),token(bg))}));
  });
  const auditTokens = async () => page.evaluate(() => {
    const names = ['bg','surface','surface-alt','border','text','text-secondary','primary','primary-hover','accent','success','warning','error','info','sidebar-bg','sidebar-active','tab-active','button-primary','button-secondary','input-bg','input-border','card-bg','modal-bg','badge-bg'];
    const css=getComputedStyle(document.documentElement);
    return Object.fromEntries(names.map(name=>[name,css.getPropertyValue('--color-'+name).trim()]));
  });
  try {
    await launch();
    assert.equal(await page.locator('html').getAttribute('data-theme'), ids[0]);
    await page.waitForTimeout(400);
    const before = await business();
    let libraryGeometry, taskGeometry, aiGeometry;
    for(let i=0;i<ids.length;i++) {
      await settings();
      await page.getByRole('button', { name: new RegExp(names[i]) }).click();
      assert.equal(await page.locator('html').getAttribute('data-theme'),ids[i]);
      assert.equal(await page.evaluate(key=>localStorage.getItem(key),key),ids[i]);
      assert.equal(await page.locator('html').evaluate(n=>n.classList.contains('dark')),i===1);
      assert.equal(await page.locator('html').evaluate(n=>getComputedStyle(n).colorScheme),i===1?'dark':'light');
      const tokens=await auditTokens(); assert(Object.values(tokens).every(Boolean));
      const ratios=await contrast();
      metrics.push({theme:ids[i],tokens,contrast:ratios});
      // Save all observations before asserting, to make failures reviewable.
      fs.writeFileSync(path.join(output,'metrics.json'),JSON.stringify(metrics,null,2));
      for(const item of ratios)assert(item.ratio>=4.5,`${ids[i]} ${item.fg}/${item.bg}: ${item.ratio.toFixed(2)}`);
      await capture(`${ids[i]}-settings.png`);
      await closeDialog();
      await page.getByRole('button', { name:'今日安排',exact:true }).click();
      await page.locator('.focus-home').waitFor();
      await capture(`${ids[i]}-today.png`);
      await page.getByRole('button', { name:'每日复盘',exact:true }).click();
      await page.locator('.daily-review-panel').waitFor();
      await capture(`${ids[i]}-review.png`);
      await page.getByRole('tab', { name:'周课表',exact:true }).click();
      await page.locator('.week-grid').waitFor();
      const primary=page.locator('.toolbar-actions .add-btn');
      const normal=await primary.evaluate(n=>getComputedStyle(n).backgroundImage);
      await primary.hover(); await page.waitForTimeout(250);
      assert.notEqual(await primary.evaluate(n=>getComputedStyle(n).backgroundImage),normal,'Primary hover is visible');
      await page.mouse.move(200,200);
      await capture(`${ids[i]}-calendar.png`);
      await page.getByRole('tab', { name:'资料库',exact:true }).click();
      await page.getByRole('button', {name:'Indexed Folder · 外部资料库',exact:true}).click();
      await page.locator('.knowledge-explorer-table tbody tr').first().waitFor();
      const libraryBox=await geometry('.knowledge-explorer-layout');
      if(libraryGeometry)assert.deepEqual(libraryBox,libraryGeometry);else libraryGeometry=libraryBox;
      assert.equal(libraryBox.scrollWidth>libraryBox.clientWidth+1,false);
      await page.getByRole('textbox',{name:'搜索文件',exact:true}).focus();
      assert.equal(await page.getByRole('textbox',{name:'搜索文件',exact:true}).evaluate(n=>getComputedStyle(n).outlineStyle),'solid');
      await capture(`${ids[i]}-library.png`);
      await page.getByRole('button',{name:'任务',exact:true}).click();
      await page.getByRole('region',{name:'任务板',exact:true}).waitFor();
      const taskBox=await geometry('.quest-dialog');
      if(taskGeometry)assert.deepEqual(taskBox,taskGeometry);else taskGeometry=taskBox;
      const filters=page.locator('.quest-filters');
      assert.notEqual(await filters.getByRole('button',{name:'全部',exact:true}).evaluate(n=>getComputedStyle(n).backgroundColor),
        await filters.getByRole('button',{name:'进行中',exact:true}).evaluate(n=>getComputedStyle(n).backgroundColor));
      await page.locator('.quest-card').first().getByRole('button',{name:'编辑任务',exact:true}).click();
      await page.getByRole('form',{name:'编辑任务',exact:true}).waitFor();
      await capture(`${ids[i]}-tasks.png`);
      if(interactionOnly) {
        for(const size of [{width:1060,height:900},{width:480,height:800}]) {
          await page.setViewportSize(size);
          const bounds=await geometry('.quest-dialog');
          assert(bounds.x>=0 && bounds.width<=size.width && bounds.y>=0 && bounds.height<=size.height);
          assert.equal(await page.locator('.quest-scroll').evaluate(n=>n.scrollWidth>n.clientWidth+1),false);
        }
        await page.setViewportSize({width:1440,height:1000});
      }
      await page.getByRole('button',{name:'取消编辑',exact:true}).click();
      await closeDialog();
      await page.getByRole('tab',{name:'AI 对话',exact:true}).click();
      await page.locator('.ai-page').waitFor();
      const aiBox=await geometry('.ai-page');
      if(aiGeometry)assert.deepEqual(aiBox,aiGeometry);else aiGeometry=aiBox;
      const input=page.getByRole('textbox',{name:'AI 消息',exact:true});
      const send=page.locator('.ai-page .chat-compose > button');
      assert(await send.isDisabled());
      const disabled=await send.evaluate(n=>getComputedStyle(n).backgroundColor);
      await input.fill('仅检查主题，不发送请求'); await input.focus();
      await page.evaluate(() => { for(const animation of document.getAnimations()) if(animation.effect?.getTiming().iterations !== Infinity)animation.finish(); });
      assert.equal(await send.isDisabled(),false);
      assert.notEqual(await send.evaluate(n=>getComputedStyle(n).backgroundColor),disabled,'Disabled and enabled buttons are distinct');
      await capture(`${ids[i]}-ai.png`); await input.fill('');
      assert.deepEqual(await business(),before);
      await app.close(); app=null; await launch();
      assert.equal(await page.locator('html').getAttribute('data-theme'),ids[i]);
      pass(`${names[i]}: settings, library/tree/table, task/editor, calendar/review, AI/focus; contrast >= 4.5; geometry and domain state stable`);
    }
    // Repeated round trip exposes stale class/portal variables.
    await settings();
    for(const name of [names[1],names[0],names[3],names[2]])await page.getByRole('button',{name:new RegExp(name)}).click();
    assert.equal(await page.locator('html').getAttribute('class'),'');
    await closeDialog();
    await page.reload(); await page.locator('.app-shell').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'),ids[2]);
    await app.close(); app=null; await launch();
    assert.equal(await page.locator('html').getAttribute('data-theme'),ids[2]);
    pass('Repeated switching, renderer reload and full Electron restart preserve choice without stale dark class');
    await page.evaluate(key=>localStorage.setItem(key,'invalid-theme'),key);
    await page.reload(); await page.locator('.app-shell').waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'),ids[0]);
    pass('Unknown saved theme falls back to configured default');
    // Exercise storage events from another renderer without touching app state.
    await page.evaluate(key=>window.dispatchEvent(new StorageEvent('storage',{key,newValue:'lavender-night'})),key);
    assert.equal(await page.locator('html').getAttribute('data-theme'),ids[1]);
    await page.evaluate(()=>window.dispatchEvent(new StorageEvent('storage',{key:null,newValue:null})));
    assert.equal(await page.locator('html').getAttribute('data-theme'),ids[0]);
    pass('Other-window preference change and storage reset synchronize');
    await settings();
    await page.evaluate(()=>{Storage.prototype.setItem=function(){throw new DOMException('Unavailable','SecurityError')};});
    await page.getByRole('button',{name:/Lavender Night/}).click();
    await page.getByRole('status').filter({hasText:'当前设备无法保存偏好'}).waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'),ids[1]);
    await closeDialog();
    pass('Storage write refusal keeps current theme usable with an explicit persistence message');
    assert.deepEqual(await business(),before);
    assert.equal(await app.evaluate(()=>global.__themeNetwork),0);
    assert.deepEqual(errors,[]);
    fs.writeFileSync(path.join(output,interactionOnly?'interaction-result.json':'result.json'),JSON.stringify({checks,errors,geometry:{libraryGeometry,taskGeometry,aiGeometry},screenshots:fs.readdirSync(output).filter(n=>n.endsWith('.png'))},null,2));
    pass('No renderer errors, no AI network requests, Task/Calendar/Course state unchanged');
  } finally {
    if(app)await Promise.resolve(app.close());
    const target=path.resolve(fixture);
    assert(target.startsWith(path.resolve(output)+path.sep),'Cleanup must stay in the isolated test directory');
    fs.rmSync(target,{recursive:true,force:true});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1});
