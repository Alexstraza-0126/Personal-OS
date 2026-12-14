/* oxlint-disable typescript/no-require-imports */
// Real Electron, original preload and main IPC, isolated SQLite, no provider requests.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {_electron:electron}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {electronExecutable}=require('./dev-runtime.cjs');

async function verify(){
  const output=path.resolve(__dirname,'../work/task-t1/electron');fs.mkdirSync(output,{recursive:true});
  const root=fs.mkdtempSync(path.join(output,'fixture-')),data=path.join(root,'user-data');fs.mkdirSync(data);
  const createdAt=new Date().toISOString(),longText='较长描述必须完整保留，不能覆盖下一张卡片。'.repeat(25);
  const tasks=Array.from({length:18},(_,index)=>({id:`long-${index}`,title:`目标${index}：${'较长任务标题'.repeat(18)}`,note:longText,source:'验收项目',status:'inbox',createdAt}));
  tasks[17].note=longText.repeat(30).slice(0,10000);
  tasks.push({id:'legacy',title:'旧任务记录',source:'旧课程',note:'旧数据保留',status:'scheduled',scheduledEventId:'legacy-event',createdAt});
  const legacyEvent={id:'legacy-event',title:'旧任务安排',date:'2020-01-02',startTime:'09:00',endTime:'10:00'};
  fs.writeFileSync(path.join(data,'qishi-state.json'),JSON.stringify({tasks,events:[legacyEvent],courses:[]}));
  const bootstrap=path.join(root,'bootstrap.cjs');
  fs.writeFileSync(bootstrap,`const {app,BrowserWindow,net}=require('electron');app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(data)});
    global.__taskNetwork=0;net.fetch=async()=>{global.__taskNetwork++;throw new Error('Network forbidden in task acceptance');};
    BrowserWindow.prototype.show=function(){};const load=BrowserWindow.prototype.loadFile;BrowserWindow.prototype.loadFile=function(...args){this.webContents.setBackgroundThrottling(false);return load.apply(this,args);};require(${JSON.stringify(path.join(__dirname,'main.cjs'))});`);
  let app,page;const errors=[],checks=[],layouts=[];
  const launch=async()=>{const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;delete env.QISHI_DESKTOP_DEV_URL;delete env.QISHI_DEV_RESTART_SESSION;
    app=await electron.launch({executablePath:electronExecutable(),args:[bootstrap],env,timeout:30000});page=await app.firstWindow();page.setDefaultTimeout(18000);page.on('pageerror',error=>errors.push(error.message));
    await page.addLocatorHandler(page.getByRole('button',{name:'稍后再写',exact:true}),async button=>button.click());
    await page.waitForFunction(()=>Boolean(window.qishiDesktop?.getPersonalModels));};
  const state=()=>page.evaluate(()=>window.qishiDesktop.loadState());
  const board=()=>page.getByRole('region',{name:'任务板',exact:true});
  const openBoard=async()=>{await page.getByRole('button',{name:'任务',exact:true}).click();await board().waitFor();};
  const closeBoard=()=>page.locator('.quest-dialog [data-slot="dialog-footer"]').getByRole('button',{name:'关闭',exact:true}).click();
  const card=id=>page.locator(`.quest-card[data-task-id="${id}"]`);
  const ai=async text=>{await page.getByRole('button',{name:'AI 助理',exact:true}).click();await page.getByRole('textbox',{name:'AI 消息',exact:true}).fill(text);await page.getByRole('button',{name:'发送',exact:true}).click();};
  const proposal=()=>page.getByRole('region',{name:'待确认安排',exact:true});
  const confirm=async()=>{await proposal().getByRole('button',{name:'确认 1 项',exact:true}).click();await proposal().waitFor({state:'hidden'});};
  try{
    await launch();await openBoard();await board().getByRole('button',{name:'添加任务',exact:true}).click();
    await page.getByRole('textbox',{name:'任务标题',exact:true}).fill('半导体物理作业');await page.getByRole('textbox',{name:'任务描述',exact:true}).fill('独立目标，可以先接取再安排。');
    await page.getByRole('textbox',{name:'项目',exact:true}).fill('半导体课程');await page.getByLabel('优先级',{exact:true}).selectOption('high');
    await page.getByRole('button',{name:'创建任务',exact:true}).click();await page.getByText('任务已记录，等待接取。',{exact:true}).waitFor();
    const manual=(await state()).tasks.find(task=>task.title==='半导体物理作业');assert(manual);assert.equal(manual.status,'inbox');assert.equal(manual.dueAt,null);assert.equal((await state()).events.length,1);checks.push('manual task without schedule');
    await card(manual.id).getByRole('button',{name:'接取任务',exact:true}).click();await card(manual.id).getByText('进行中',{exact:true}).waitFor();
    await card(manual.id).getByRole('button',{name:'编辑任务',exact:true}).click();await page.getByRole('textbox',{name:'任务描述',exact:true}).fill('编辑后仍然没有强制执行时间');await page.getByRole('button',{name:'保存任务',exact:true}).click();await page.getByText('任务已更新。',{exact:true}).waitFor();
    await card(manual.id).getByRole('button',{name:'完成任务：半导体物理作业',exact:true}).click();await card(manual.id).waitFor({state:'hidden'});await board().getByRole('button',{name:'全部',exact:true}).click();await card(manual.id).getByText('已完成',{exact:true}).waitFor();assert((await state()).tasks.find(task=>task.id===manual.id).completedAt);checks.push('accept edit complete and retain record');
    await card(manual.id).getByRole('button',{name:'重新接取任务：半导体物理作业',exact:true}).click();await card(manual.id).getByText('进行中',{exact:true}).waitFor();
    for(const [width,height] of [[1440,1000],[1060,900],[480,800]]){
      await page.setViewportSize({width,height});await page.locator('.quest-scroll').evaluate(node=>{node.scrollTop=0;});
      const geometry=await page.locator('.quest-dialog').evaluate(dialog=>{const list=[...dialog.querySelectorAll('.quest-card')];const rect=node=>{const r=node.getBoundingClientRect();return{top:r.top,bottom:r.bottom,left:r.left,right:r.right};};
        return{cards:list.map(node=>({box:rect(node),children:[...node.children].map(rect)})),body:rect(dialog.querySelector('.quest-board')),footer:rect(dialog.querySelector('[data-slot="dialog-footer"]')),overflow:dialog.querySelector('.quest-board').scrollWidth>dialog.querySelector('.quest-board').clientWidth+1};});
      assert.equal(geometry.overflow,false);assert(geometry.body.bottom<=geometry.footer.top+1);for(let index=0;index<geometry.cards.length;index++){const current=geometry.cards[index];assert(current.children.every(child=>child.top>=current.box.top-1&&child.bottom<=current.box.bottom+1));if(index)assert(geometry.cards[index-1].box.bottom<=current.box.top);}
      await card(manual.id).getByRole('button',{name:'编辑任务',exact:true}).scrollIntoViewIfNeeded();assert(await card(manual.id).getByRole('button',{name:'编辑任务',exact:true}).isVisible());layouts.push({width,height,cards:geometry.cards.length,noOverlap:true});
      if(width===1060){await page.locator('.quest-scroll').evaluate(node=>{node.scrollTop=0;});const png=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG().toString('base64'));fs.writeFileSync(path.join(output,'task-board-1060.png'),Buffer.from(png,'base64'));}
    }
    checks.push('long titles descriptions and 20 scrolling cards at three sizes');await page.setViewportSize({width:1440,height:1000});
    await card(manual.id).getByRole('button',{name:'安排时间 / AI 排期',exact:true}).click();await page.getByRole('textbox',{name:'AI 消息',exact:true}).fill('帮我安排明天半导体物理作业60分钟，09:00-12:00');await page.getByRole('button',{name:'发送',exact:true}).click();await proposal().waitFor();
    assert.equal((await state()).events.length,1);await confirm();await openBoard();await card(manual.id).getByText('已有 1 项日程',{exact:false}).waitFor();
    const linked=(await state()).events.find(event=>event.taskId===manual.id);assert(linked);assert.equal((await state()).tasks.length,20);checks.push('existing task proposal refreshes task board');
    await card(manual.id).getByRole('button',{name:/查看关联日程：/}).click();await page.getByRole('dialog').waitFor();await page.getByRole('button',{name:'完成这项日程',exact:true}).click();await page.getByRole('button',{name:'已完成 · 点击撤销',exact:true}).waitFor();assert.equal((await state()).tasks.find(task=>task.id===manual.id).status,'in_progress');
    await page.getByRole('button',{name:'已完成 · 点击撤销',exact:true}).click();await page.getByRole('button',{name:'完成这项日程',exact:true}).waitFor();await page.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();checks.push('calendar completion is independent of task completion');
    await ai('帮我安排明天半导体物理作业60分钟，11:00-13:00');await page.getByText(/已有日程/).last().waitFor();assert.equal((await state()).events.length,2);assert.equal((await state()).tasks.length,20);checks.push('repeat task schedule creates no duplicate');
    await ai('新增一个下周五截止的实验报告，并帮我安排明天完成60分钟，13:00-16:00');await proposal().getByText('将创建任务：实验报告',{exact:true}).waitFor();assert.equal((await state()).tasks.length,20);await proposal().getByRole('button',{name:'取消全部',exact:true}).click();await proposal().waitFor({state:'hidden'});assert.equal((await state()).tasks.length,20);assert.equal((await state()).events.length,2);checks.push('cancel new task proposal has no writes');
    await ai('新增一个下周五截止的实验报告，并帮我安排明天完成60分钟，13:00-16:00');await proposal().getByText('将创建任务：实验报告',{exact:true}).waitFor();await confirm();await openBoard();await page.getByRole('heading',{name:'实验报告',exact:true}).waitFor();const report=(await state()).tasks.find(task=>task.title==='实验报告');assert.equal(report.status,'inbox');assert((await state()).events.some(event=>event.taskId===report.id));checks.push('new task and linked event confirmed together');await closeBoard();
    await ai('帮我安排明天普通会议60分钟，16:00-18:00');await proposal().waitFor();assert.equal(await proposal().locator('.proposal-new-task').count(),0);await confirm();assert.equal((await state()).tasks.length,21);assert.equal((await state()).events.length,4);checks.push('ordinary event is calendar only');
    await openBoard();await card('long-17').getByRole('button',{name:'安排时间 / AI 排期',exact:true}).click();assert((await page.getByRole('textbox',{name:'AI 消息',exact:true}).inputValue()).length<2000);await page.getByRole('textbox',{name:'AI 消息',exact:true}).fill('帮我安排明天180分钟，09:00-10:00');await page.getByRole('button',{name:'发送',exact:true}).click();await page.getByText(/没有未来空闲窗口|没有足够长的连续窗口/).last().waitFor();assert.equal((await state()).tasks.length,21);assert.equal((await state()).tasks.find(task=>task.id==='long-17').note.length,10000);assert.equal((await state()).events.length,4);checks.push('failed schedule keeps existing task and full long description');
    const saved=await state();assert.equal(saved.tasks.find(task=>task.id==='legacy').status,'scheduled');const savedLegacy=saved.events.find(event=>event.id==='legacy-event');for(const [key,value] of Object.entries(legacyEvent))assert.equal(savedLegacy[key],value);assert.equal(await app.evaluate(()=>global.__taskNetwork),0);
    await app.close();app=null;await launch();await openBoard();await card(manual.id).getByRole('button',{name:/查看关联日程：/}).waitFor();const restarted=await state();assert.equal(restarted.events.find(event=>event.id===linked.id).taskId,manual.id);assert.equal(restarted.tasks.find(task=>task.id===manual.id).note,'编辑后仍然没有强制执行时间');assert.equal(restarted.tasks.length,21);checks.push('restart preserves IDs metadata old data and associations');assert.deepEqual(errors,[]);assert.equal(await app.evaluate(()=>global.__taskNetwork),0);
    fs.writeFileSync(path.join(output,'result.json'),JSON.stringify({checks,layouts,pageErrors:errors,networkRequests:0,isolatedData:true,realElectron:true},null,2));fs.rmSync(path.join(output,'failure.json'),{force:true});console.log(`PASS: real Electron; ${checks.length} task workflows, ${layouts.length} responsive layouts, zero network/page errors`);
  }catch(error){fs.writeFileSync(path.join(output,'failure.json'),JSON.stringify({message:error.message,errors,body:await page?.locator('body').innerText().catch(()=> '')},null,2));throw error;}
  finally{if(app)await app.close();assert.equal(path.dirname(path.resolve(root)),output);assert(path.basename(root).startsWith('fixture-'));fs.rmSync(root,{recursive:true,force:true});}
}
verify().catch(error=>{console.error(error);process.exitCode=1;});
