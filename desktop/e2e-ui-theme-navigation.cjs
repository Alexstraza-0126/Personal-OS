/* oxlint-disable typescript/no-require-imports */
// Real developer Electron/main/preload + isolated SQLite. The launcher is the normal dev runtime.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { stopElectron } = require('./dev-runtime.cjs');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'work/ui-theme-2/navigation');
const baseline = process.env.UI_THEME_BASELINE === '1';
const layoutOnly = process.env.UI_THEME_LAYOUT_ONLY === '1';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check) {
  const deadline = Date.now() + 60000;
  while(Date.now() < deadline) { try { const value = await check(); if(value) return value; } catch { /* Launching. */ } await pause(150); }
  throw Error('Developer Electron did not become ready');
}
async function verify() {
  fs.mkdirSync(output, { recursive: true });
  const fixture = fs.mkdtempSync(path.join(output, 'fixture-'));
  const data = path.join(fixture, 'data'); fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'qishi-state.json'), JSON.stringify({ tasks: [], events: [], courses: [] }));
  const bootstrap = path.join(fixture, 'bootstrap.cjs');
  const captureRequest = path.join(fixture, 'capture.json');
  fs.writeFileSync(bootstrap, `const {app,BrowserWindow}=require('electron');
    app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
    BrowserWindow.prototype.show=function(){};
    const load=BrowserWindow.prototype.loadURL;BrowserWindow.prototype.loadURL=function(...args){this.webContents.setBackgroundThrottling(false);return load.apply(this,args);};
    const fs=require('node:fs');let capturing=false;setInterval(async()=>{if(capturing||!fs.existsSync(${JSON.stringify(captureRequest)}))return;capturing=true;
      try{const name=JSON.parse(fs.readFileSync(${JSON.stringify(captureRequest)},'utf8'));const png=await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});fs.writeFileSync(name,png.toPNG());fs.unlinkSync(${JSON.stringify(captureRequest)});}finally{capturing=false;}},100);
    require(${JSON.stringify(path.join(__dirname,'main.cjs'))});`);
  const port = 15536, debugPort = 15537;
  const env = {...process.env, QISHI_DESKTOP_DEV_PORT:String(port)}; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.execPath, [path.join(__dirname, 'dev-runtime.cjs'), `--remote-debugging-port=${debugPort}`, bootstrap],
    { cwd:root, env, stdio:['ignore','pipe','pipe'], windowsHide:true });
  let logs = '', browser; const errors = [], observations = [];
  child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
  try {
    await until(async () => (await fetch(`http://localhost:${debugPort}/json/version`, {signal:AbortSignal.timeout(1000)})).ok);
    browser = await chromium.connectOverCDP(`http://localhost:${debugPort}`);
    const page = browser.contexts()[0].pages()[0]; page.setDefaultTimeout(15000);
    await page.emulateMedia({reducedMotion:'reduce'});
    page.on('pageerror', error => errors.push(error.message));
    await page.addLocatorHandler(page.getByRole('button',{name:'稍后再写',exact:true}), button=>button.click());
    await page.waitForFunction(() => !!window.qishiDesktop?.devDiagnostics && !!document.querySelector('[data-dev-restart-control]'));
    const paint = async () => {
      await page.evaluate(() => {for(const a of document.getAnimations())if(a.effect?.getTiming().iterations!==Infinity)a.finish();});
      await page.evaluate(() => new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      await pause(200);
    };
    const capture = async name => { await paint(); fs.writeFileSync(captureRequest,JSON.stringify(path.join(output,name))); await until(()=>!fs.existsSync(captureRequest)); };
    for(const size of [{width:1440,height:1000},{width:900,height:640},{width:480,height:800}]) {
      await page.setViewportSize(size); await paint();
      const result = await page.evaluate(() => {
        const setting = document.querySelector('[aria-label="设置"]'), dev = document.querySelector('[data-dev-restart-control]');
        const box = n => {const r=n.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};
        const a=box(setting), b=box(dev), hit=document.elementFromPoint(a.x+a.width/2,a.y+a.height/2);
        const sidebar=document.querySelector('.sidebar'), style=getComputedStyle(sidebar);
        return {viewport:{width:innerWidth,height:innerHeight},sidebar:box(sidebar),sidebarStyle:{position:style.position,bottom:style.bottom,height:style.height,dockHeight:style.getPropertyValue('--developer-dock-height'),alignItems:style.alignItems},setting:a,dev:b,visible:a.width>0&&a.height>0&&a.y>=0&&a.bottom<=innerHeight,
          reachable:setting===hit||setting.contains(hit),overlap:a.x<b.right&&a.right>b.x&&a.y<b.bottom&&a.bottom>b.y,
          overflow:document.documentElement.scrollWidth>innerWidth+1,
          todayOverlap:box(document.querySelector('.time-wheel')).bottom>box(document.querySelector('.daily-health-card')).y+1};
      });
      observations.push(result);
      if(!baseline)fs.writeFileSync(path.join(output,'observations.json'),JSON.stringify(observations,null,2));
      await capture(`${baseline?'before':'after'}-${size.width}.png`);
      if(baseline) continue;
      assert(result.visible && result.reachable && !result.overlap && !result.overflow && !result.todayOverlap, JSON.stringify(result));
      if(layoutOnly) { console.log(`PASS: final layout at ${size.width}x${size.height}; no overlap and Settings reachable`); continue; }
      assert.equal(await page.getByRole('button',{name:'设置',exact:true}).getAttribute('title'),'设置 · 外观与偏好');
      await page.getByRole('button',{name:'设置',exact:true}).click();
      await page.getByRole('button',{name:'外观',exact:true}).click();
      await page.locator('.theme-option').last().scrollIntoViewIfNeeded();
      assert.equal(await page.locator('.theme-option').count(),4);
      await page.getByRole('button',{name:/Lavender Night/}).click();
      assert.equal(await page.locator('html').getAttribute('data-theme'),'lavender-night');
      await page.getByRole('button',{name:/Aurora Mint/}).click();
      await page.locator('[data-slot="dialog-close"]').last().click();
      await page.locator('[data-slot="dialog-content"]').waitFor({state:'hidden'});
      for(const label of ['开发 · 安全重启','开发诊断']) {
        await page.getByRole('button',{name:label,exact:true}).click(); await paint();
        const panel=page.locator(label==='开发诊断'?'[aria-label="Developer Diagnostics"]':'.dev-restart-panel');
        await panel.waitFor();
        const b=await panel.boundingBox(); assert(b.x>=0&&b.y>=0&&b.x+b.width<=size.width&&b.y+b.height<=size.height);
        await page.getByRole('button',{name:'设置',exact:true}).click();
        await page.getByRole('button',{name:'外观',exact:true}).waitFor();
        await page.locator('[data-slot="dialog-close"]').last().click();
        await page.locator('[data-slot="dialog-content"]').waitFor({state:'hidden'});
        await page.getByRole('button',{name:label,exact:true}).click();
      }
      for(const name of ['资料库','AI 助理','周课表','今日安排']) {
        await page.getByRole('button',{name,exact:true}).click(); await paint();
        const reachable=await page.getByRole('button',{name:'设置',exact:true}).evaluate(node=>{
          const r=node.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
          return r.y>=0&&r.bottom<=innerHeight&&(node===hit||node.contains(hit));
        });
        assert(reachable,`${size.width}: Settings accessible on ${name}`);
      }
      console.log(`PASS: settings and dev tools remain accessible at ${size.width}x${size.height}`);
    }
    fs.writeFileSync(path.join(output,baseline?'before.json':layoutOnly?'layout-result.json':'result.json'),JSON.stringify({observations,errors},null,2));
    assert.deepEqual(errors,[]);
    const cdp=await browser.newBrowserCDPSession(); void cdp.send('Browser.close').catch(()=>{});
    await until(()=>child.exitCode!==null); assert.equal(child.exitCode,0);
  } finally {
    if(child.exitCode===null)await stopElectron(child);
    if(browser?.isConnected())await browser.close();
    fs.writeFileSync(path.join(output,baseline?'before-runtime.log':'runtime.log'),logs);
    assert(path.resolve(fixture).startsWith(path.join(output,'fixture-')));
    fs.rmSync(fixture,{recursive:true,force:true});
  }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});
