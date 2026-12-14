const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

async function verify() {
  const [current, baseline, phase] = process.argv.slice(2);
  const m8 = phase === 'm8';
  if (!current || !baseline) throw new Error('Supply staged M7 and original M6 main entries');
  const directory = path.resolve(__dirname, m8 ? '../work/m8' : '../work/m7');
  fs.mkdirSync(directory, { recursive: true });
  const root = fs.mkdtempSync(path.join(directory, 'compat-'));
  for (const folder of ['data', 'session', 'documents']) fs.mkdirSync(path.join(root, folder));
  const data = path.join(root, 'data');
  fs.writeFileSync(path.join(data, 'qishi-state.json'), JSON.stringify({
    courses: [], events: [{ id: 'm7-event', title: '健身 · 合成训练', date:'2090-12-03', startTime:'11:00', endTime:'11:45' }], tasks: [],
    workouts: [{id:'m7-plan', title:'合成训练', date:'2090-12-03',startTime:'11:00',duration:45,exercises:'步行',completed:false,status:'planned',scheduleEventId:'m7-event'}], meals: [], nutritionGoals: {calories:2000,protein:90,carbs:250,fat:65},
  }));
  const database = path.join(data, 'qishi-personal-os.sqlite');
  function schema() {
    const db = new DatabaseSync(database, {readOnly:true});
    try { assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      return db.prepare('SELECT name,sql FROM sqlite_schema ORDER BY name').all(); }
    finally { db.close(); }
  }
  let app, page;
  const env = {...process.env}; delete env.ELECTRON_RUN_AS_NODE; delete env.QISHI_DESKTOP_DEV_URL;
  async function launch(entry) {
    const file = path.join(root, 'bootstrap.cjs');
    fs.writeFileSync(file, `const {app,net,BrowserWindow}=require('electron');
      app.setPath('userData',${JSON.stringify(data)});app.setPath('sessionData',${JSON.stringify(path.join(root,'session'))});
      app.setPath('documents',${JSON.stringify(path.join(root,'documents'))});BrowserWindow.prototype.show=function(){};
      net.fetch=async()=>{throw Error('Network disabled')};require(${JSON.stringify(entry)});`);
    app = await _electron.launch({executablePath:require('electron'), args:[file],env});
    page = await app.firstWindow(); await page.locator('.important-dates-card').waitFor();
    await page.addLocatorHandler(page.getByRole('button',{name:'稍后再写',exact:true}), button=>button.click());
  }
  const state = () => page.evaluate(async () => {
    const {workouts,health,meals,bodyProfile,nutritionGoals,events,tasks} = await window.qishiDesktop.loadState();
    return {workouts,health,meals,bodyProfile,nutritionGoals,events,tasks};
  });
  try {
    await launch(baseline);
    await page.waitForFunction(async()=>Boolean((await window.qishiDesktop.loadState()).health));
    await app.close(); app=null;
    await launch(current);
    const firstSchema=schema();
    const before=await state();
    await page.evaluate(async()=>{
      const api=window.qishiDesktop;
      const basis=await api.loadState();
      const command={id:crypto.randomUUID(),issuedAt:Date.now(),generation:basis.profileGeneration,baseWellness:basis.baseWellness,expectedCalendarRevision:basis.calendarRevision,
        scope:'nutrition',patch:{meals:[{id:'m7-meal',date:'2026-12-02',meal:'午餐',foods:'合成午餐',protein:20,fat:10,carbs:50,calories:370}]}};
      for (const attempt of ['submit', 'replay']) {
        const reply = await api.agenda.commit(command);
        if (!reply.ok) throw Error(attempt + ': ' + reply.message);
      }
      const result=await api.agenda.commit({...command,id:crypto.randomUUID(),patch:{meals:[]}});
      if(result.ok || !result.message.includes('VERSION_CONFLICT')) throw Error('Missing conflict');
      try { await api.saveState({workouts:[], chatHistory:[]}); } catch(error) { if(String(error).includes('OWNER_CHANGED'))return; throw error; }
      throw Error('Accepted stale autosave');
    });
    if (m8) {
      await page.evaluate(async () => {
        const api = window.qishiDesktop;
        const basis = await api.loadState();
        const messages = [{role:'user', text:'M8 合成记录'}];
        const cmd = { scope:'assistant', id:crypto.randomUUID(), generation:basis.profileGeneration, issuedAt:Date.now(),
          expectedCalendarRevision:basis.calendarRevision, baseChat:basis.baseChat, patch:{chatHistory:messages} };
        const result = await api.agenda.commit(cmd);
        if (!result.ok) throw Error('M8 chat submit: '+result.message);
        const replay = await api.agenda.commit(cmd);
        if (!replay.ok || replay.baseChat !== result.baseChat) throw Error('M8 chat replay: '+JSON.stringify(replay));
        const stale = await api.agenda.commit({...cmd,id:crypto.randomUUID(),patch:{chatHistory:[]}});
        if (stale.ok || !stale.message.includes('VERSION_CONFLICT')) throw Error('Accepted stale chat');
        await api.generateDailyReview('2030-01-01','合成复盘');
      });
    }
    const committed=await state(); assert.equal(committed.meals.length,1);
    assert.deepEqual(committed.events,before.events); await app.close(); app=null;
    await launch(baseline); assert.deepEqual(await state(),committed);
    if (m8) {
      await page.evaluate(async () => {
        const api=window.qishiDesktop, s=await api.loadState();
        if (api.assistantVersion || s.chatHistory.at(-1)?.text !== 'M8 合成记录') throw Error('M7 读取会话失败');
        await api.saveState({chatHistory:[...s.chatHistory,{role:'user',text:'M7 合成回写'}],expectedCalendarRevision:s.calendarRevision,profileGeneration:s.profileGeneration});
        const rows = await api.listDailyReviews();
        if (!rows.some(r => r.narrative==='合成复盘')) throw Error('M7 读取复盘失败');
        await api.generateDailyReview('2030-01-01','M7 回写复盘');
      });
    } else {
      await page.evaluate(async()=>{
        const api=window.qishiDesktop, s=await api.loadState();
        await api.saveState({nutritionGoals:{...s.nutritionGoals,protein:95},expectedCalendarRevision:s.calendarRevision});
      });
    }
    const legacy=await state();
    if (!m8) assert.equal(legacy.nutritionGoals.protein,95);
    await app.close(); app=null; await launch(current);
    if (m8) {
      const restored=await page.evaluate(async()=>({chat:(await window.qishiDesktop.loadState()).chatHistory,reviews:await window.qishiDesktop.listDailyReviews()}));
      assert.equal(restored.chat.at(-1)?.text,'M7 合成回写');
      assert.equal(restored.reviews[0].narrative,'M7 回写复盘');
    }
    assert.deepEqual(await state(),legacy); assert.deepEqual(schema(),firstSchema);
    fs.writeFileSync(path.join(root,'result.json'), JSON.stringify({before,committed,legacy,schema:firstSchema},null,2));
    if (m8) console.log('PASS: M8 chat and review write; original M7 reads and writes; M8 reopens both revisions, nutrition replay and retained schema. '+root);
    else console.log('PASS: actual M7 commit, replay, conflict and mixed autosave guard; original M6 reads and writes; M7 restarts with identical health documents, links and schema. '+root);
  } finally { await app?.close(); }
}
verify().catch(error=>{console.error(error);process.exitCode=1;});
