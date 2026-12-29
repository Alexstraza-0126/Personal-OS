/* oxlint-disable typescript/no-require-imports */
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const {test}=require('node:test'),{PersonalOsStore}=require('./personal-os-store.cjs');const cache=new Map();
function loadTs(file){if(cache.has(file))return cache.get(file).exports;const loaded={exports:{}};cache.set(file,loaded);const output=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  vm.runInThisContext(`(function(exports,require,module){${output}\n})`,{filename:file})(loaded.exports,name=>{if(!name.startsWith('.'))return require(name);const target=path.resolve(path.dirname(file),name);return path.extname(target)?require(target):loadTs(`${target}.ts`);},loaded);return loaded.exports;}
const core=loadTs(path.join(__dirname,'proactive-runtime.ts'));const clock='2030-01-01T00:00:00.000Z';
const confirmed=service=>{const value=service.getSnapshot();return {userConfirmed:true,expectedVersion:{generation:value.generation,revision:value.revision}};};
const task=(id='t1',extra={})=>({id,title:`复习 ${id}`,status:'inbox',dueAt:'2030-01-02T12:00:00.000Z',source:'manual',note:'PRIVATE_NOTE',estimatedMinutes:45,...extra});
async function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qishi-suggestion-check-'));const personal=new PersonalOsStore(path.join(dir,'test.sqlite'));await personal.open(path.join(dir,'absent.json'),{courses:[]});let now=clock,reads=0,lastScope=null;
  const service=core.createSuggestionService(core.createSqliteSuggestionStore(personal.db),{now:()=>now}),read=core.createSuggestionCheckContextReader(personal.db);
  const reader=(scope,at)=>{reads++;lastScope=scope;return read(scope,at);},checker=core.createSuggestionCheckService(service,reader,()=>now);
  t.after(()=>{personal.close();assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('qishi-suggestion-check-'));fs.rmSync(dir,{recursive:true,force:true});});
  const enable=(scenes={task_risk:true,daily_planning:true})=>service.updatePolicy({enabled:true,scenarios:scenes},confirmed(service));return {personal,service,read,reader,checker,enable,reads:()=>reads,scope:()=>lastScope,setClock:value=>{now=value;}};}
test('disabled global and disabled scenes never read facts or create a suggestion document',async t=>{const f=await fixture(t);let result=await f.checker.check(confirmed(f.service));assert.equal(result.check.status,'disabled');assert.match(result.check.message,/已关闭/);assert.equal(f.reads(),0);assert.equal(f.personal.db.prepare('SELECT value FROM documents WHERE key=?').get(core.SUGGESTION_DOCUMENT_KEY),undefined);
  f.enable({task_risk:false,daily_planning:false});result=await f.checker.check(confirmed(f.service));assert.equal(result.check.status,'disabled');assert.equal(f.reads(),0);});
test('creating a checker, reading management state and enabling settings never run detection',async t=>{const f=await fixture(t);f.enable();f.personal.savePatch({tasks:[task()]});assert.equal(f.reads(),0);assert.equal(f.service.listSuggestions().length,0);});
test('user check creates both factual scenes and returns the refreshed snapshot',async t=>{const f=await fixture(t);f.enable();f.personal.savePatch({tasks:[task()]});const result=await f.checker.check(confirmed(f.service));assert.equal(result.check.status,'completed');assert.equal(result.check.createdCount,2);assert.equal(f.reads(),1);assert.deepEqual(result.snapshot.suggestions.map(x=>x.type),['task_risk','daily_planning']);assert.equal(result.snapshot.suggestions[0].dedupeKey,'task-risk:t1:2030-01-02T12:00:00.000Z');assert.equal(result.snapshot.suggestions[1].dedupeKey,'daily-planning:2030-01-01');});
test('repeat, ignore and delete never bypass durable dedupe or change a successful empty check',async t=>{const f=await fixture(t);f.enable();f.personal.savePatch({tasks:[task()]});await f.checker.check(confirmed(f.service));const first=f.service.getSnapshot();let result=await f.checker.check(confirmed(f.service));assert.equal(result.check.createdCount,0);assert.equal(result.check.message,'暂无新的建议');assert.deepEqual(result.snapshot,first);
  const risk=first.suggestions[0];f.service.updateSuggestionStatus(risk.id,{status:'dismissed'},confirmed(f.service));f.service.deleteSuggestion(risk.id,confirmed(f.service));result=await f.checker.check(confirmed(f.service));assert.equal(result.check.createdCount,0);});
test('Task Risk only reads Task associations; Calendar documents are not inspected',async t=>{const f=await fixture(t);f.enable({task_risk:true,daily_planning:false});f.personal.savePatch({tasks:[task()]});f.personal.db.prepare("UPDATE documents SET value='corrupt calendar' WHERE key='courses'").run();const result=await f.checker.check(confirmed(f.service));assert.equal(result.check.status,'completed');assert.equal(result.check.createdCount,1);assert.equal(f.scope().dailyPlanning,false);assert.equal(result.snapshot.suggestions[0].type,'task_risk');});
test('Daily only does not inspect Task association IDs and supports a Calendar-only invitation',async t=>{const f=await fixture(t);f.enable({task_risk:false,daily_planning:true});f.personal.savePatch({events:[{id:'e1',title:'PRIVATE_CALENDAR',note:'PRIVATE_NOTE',date:'2030-01-01',startTime:'10:00',endTime:'11:00'}]});const result=await f.checker.check(confirmed(f.service));assert.equal(result.check.createdCount,1);assert.equal(result.snapshot.suggestions[0].type,'daily_planning');assert.equal(f.scope().taskRisk,false);assert.doesNotMatch(JSON.stringify(result.snapshot),/PRIVATE/);});
test('empty, duplicate and cooldown explanations preserve the legacy summary', async t => {
  const f = await fixture(t);
  f.enable({ task_risk: false, daily_planning: true });
  assert.match((await f.checker.check(confirmed(f.service))).check.explanation, /没有符合条件/);
  f.personal.savePatch({ tasks: [task()] });
  await f.checker.check(confirmed(f.service));
  const repeated = await f.checker.check(confirmed(f.service));
  assert.equal(repeated.check.message, '暂无新的建议');
  assert.match(repeated.check.explanation, /同周期.*待处理/);
  f.setClock('2030-01-01T16:30:00.000Z');
  const cooled = await f.checker.check(confirmed(f.service));
  assert.match(cooled.check.explanation, /冷却.*北京时间/);
});

test('blank date creates nothing and consumes no date ledger or storage revision',async t=>{const f=await fixture(t);f.enable();const before=f.service.getSnapshot(),result=await f.checker.check(confirmed(f.service));assert.equal(result.check.message,'暂无新的建议');assert.deepEqual(result.snapshot,before);});
test('explicit linked review requires permission and complete, strictly late intervals', async t => {
  const f = await fixture(t);
  const review = (db = f.personal.db, options = confirmed(f.service)) =>
    core.checkLateSchedules(db, f.service.getSnapshot, options, clock);
  const denied = { exec: () => assert.fail('unexpected business read') };
  const stale = confirmed(f.service);
  assert.throws(() => review(denied), e => e.code === 'POLICY_DISABLED');
  f.enable({ task_risk: true });
  assert.throws(() => review(denied, stale), e => e.code === 'VERSION_CONFLICT');
  assert.throws(() => review(denied, { ...confirmed(f.service), userConfirmed: false }), e => e.code === 'CONFIRMATION_REQUIRED');
  const event = (taskId, startTime, endTime) => ({ id: taskId + startTime, title: 'PRIVATE_BLOCK',
    taskId, date: '2030-01-02', startTime, endTime });
  f.personal.savePatch({ tasks: [task('late'), task('mixed'), task('equal'), task('unlinked'), task('missing')],
    events: [event('late','21:00','21:30'), event('late','22:00','22:30'), event('mixed','19:00','19:30'),
      event('mixed','21:30','22:00'), event('equal','20:00','20:30'), event('missing','22:30','23:00')] });
  f.personal.db.exec("UPDATE calendar_blocks SET start_at='' WHERE task_id='missing'");
  const snapshot = f.service.getSnapshot();
  const events = () => f.personal.db.prepare('SELECT * FROM calendar_blocks ORDER BY id').all();
  const before = events();
  const result = review();
  assert.deepEqual(result.check.linkedWarnings.map(w => [w.taskId, w.reason]), [['late','late'], ['missing','incomplete']]);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  assert.deepEqual(f.service.getSnapshot(), snapshot);
  assert.deepEqual(events(), before);
});

test('completed/cancelled/no-deadline/linked tasks do not produce new risk',async t=>{const f=await fixture(t);f.enable({task_risk:true,daily_planning:false});f.personal.savePatch({tasks:[task('completed',{status:'done'}),task('cancelled',{status:'cancelled'}),task('none',{dueAt:null}),task('linked')],events:[{id:'linked-block',taskId:'linked',title:'已安排',date:'2030-01-01',startTime:'09:00',endTime:'10:00'}]});const result=await f.checker.check(confirmed(f.service));assert.equal(result.check.createdCount,0);});
test('explicitly rechecked completed tasks invalidate old risk without inventing new suggestions',async t=>{const f=await fixture(t);f.enable({task_risk:true,daily_planning:false});f.personal.savePatch({tasks:[task()]});await f.checker.check(confirmed(f.service));f.personal.savePatch({tasks:[task('t1',{status:'done'})]});const result=await f.checker.check(confirmed(f.service));assert.equal(result.check.invalidatedCount,1);assert.equal(result.snapshot.suggestions[0].status,'expired');});
test('SQL save failure rolls back and the next explicit retry succeeds once',async t=>{const f=await fixture(t);f.enable();f.personal.savePatch({tasks:[task()]});f.personal.db.exec("CREATE TRIGGER reject_check BEFORE UPDATE ON documents WHEN NEW.key='proactiveSuggestions' BEGIN SELECT RAISE(FAIL,'test save failure'); END;");const before=f.service.getSnapshot();let result=await f.checker.check(confirmed(f.service));assert.equal(result.check.status,'error');assert.equal(result.check.errorCode,'STORAGE_ERROR');assert.equal(result.check.createdCount,0);assert.deepEqual(result.snapshot,before);
  f.personal.db.exec('DROP TRIGGER reject_check');result=await f.checker.check(confirmed(f.service));assert.equal(result.check.createdCount,2);assert.equal((await f.checker.check(confirmed(f.service))).check.createdCount,0);});
test('partial save receipts are truthful and retry creates only the missing Daily invitation',async t=>{const f=await fixture(t);f.enable();f.personal.savePatch({tasks:[task()]});f.personal.db.exec("CREATE TRIGGER reject_daily BEFORE UPDATE ON documents WHEN NEW.key='proactiveSuggestions' AND json_extract(NEW.value,'$.suggestions[#-1].type')='daily_planning' BEGIN SELECT RAISE(FAIL,'daily failure'); END;");let result=await f.checker.check(confirmed(f.service));assert.equal(result.check.status,'error');assert.equal(result.check.createdCount,1);assert.match(result.check.message,/已保存 1/);assert.equal(result.snapshot.suggestions.length,1);
  f.personal.db.exec('DROP TRIGGER reject_daily');result=await f.checker.check(confirmed(f.service));assert.equal(result.check.createdCount,1);assert.equal(result.snapshot.suggestions.length,2);});
test('authorization change during an awaited read rejects all writes from old Context',async t=>{const f=await fixture(t);f.enable();f.personal.savePatch({tasks:[task()]});let release;const checker=core.createSuggestionCheckService(f.service,(scope,at)=>new Promise(resolve=>{release=()=>resolve(f.read(scope,at));}),()=>clock);const pending=checker.check(confirmed(f.service));f.service.updatePolicy({enabled:false},confirmed(f.service));release();const result=await pending;assert.equal(result.check.status,'error');assert.equal(result.check.errorCode,'VERSION_CONFLICT');assert.equal(result.check.createdCount,0);assert.equal(f.service.listSuggestions().length,0);});
test('concurrent checks are rejected, not queued as a second automatic run',async t=>{const f=await fixture(t);f.enable();let release;const checker=core.createSuggestionCheckService(f.service,(scope,at)=>new Promise(resolve=>{release=()=>resolve(f.read(scope,at));}),()=>clock);const first=checker.check(confirmed(f.service));await assert.rejects(checker.check(confirmed(f.service)),error=>error.code==='INVALID_TRANSITION');release();await first;});
test('unconfirmed or stale user commands cannot read Context',async t=>{const f=await fixture(t);f.enable();const stale=confirmed(f.service);f.service.updatePolicy({scenarios:{daily_planning:false}},confirmed(f.service));let result=await f.checker.check(stale);assert.equal(result.check.errorCode,'VERSION_CONFLICT');result=await f.checker.check({...confirmed(f.service),userConfirmed:false});assert.equal(result.check.errorCode,'CONFIRMATION_REQUIRED');assert.equal(f.reads(),0);});
test('overflow and corrupt Context are failures rather than empty success; no partial generation',async t=>{const f=await fixture(t);f.enable();f.personal.savePatch({tasks:Array.from({length:101},(_,i)=>task(`t${i}`))});let result=await f.checker.check(confirmed(f.service));assert.equal(result.check.status,'error');assert.equal(result.check.createdCount,0);f.personal.savePatch({tasks:[task()]});f.personal.db.prepare("UPDATE documents SET value='bad JSON' WHERE key='courses'").run();result=await f.checker.check(confirmed(f.service));assert.equal(result.check.status,'error');assert.equal(result.check.createdCount,0);});
test('Beijing midnight during the read aborts before either scene writes',async t=>{const f=await fixture(t);f.enable();f.setClock('2030-01-01T15:59:59.000Z');
  let now='2030-01-01T15:59:59.000Z';const crossing=core.createSuggestionCheckService(f.service,(scope,at)=>{const data=f.read(scope,at);now='2030-01-01T16:00:00.000Z';return data;},()=>now);const result=await crossing.check(confirmed(f.service));assert.equal(result.check.status,'error');assert.equal(result.check.createdCount,0);});
test('narrow check reads expose no notes or workload, and both scenes share the same metadata',async t=>{const f=await fixture(t);f.personal.savePatch({tasks:[task()]});const context=f.read({taskRisk:true,dailyPlanning:true,riskTaskIds:[]},clock);assert.equal(context.taskRisk.calendarRevision,context.dailyPlanning.calendar.calendarRevision);assert.equal(context.taskRisk.capturedAt,context.dailyPlanning.calendar.capturedAt);assert.doesNotMatch(JSON.stringify(context),/PRIVATE_NOTE/);assert.equal(context.taskRisk.tasks[0].estimatedMinutes,null);});
test('checking writes only Suggestion metadata; schema, Chat, Memory, Task, Calendar and Proposal are unchanged',async t=>{const f=await fixture(t);f.enable();f.personal.savePatch({tasks:[task()],chatHistory:[{role:'user',text:'PRIVATE_CHAT'}]});const rows=()=>f.personal.db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name").all().map(({name,sql})=>({name,sql,rows:name==='documents'?f.personal.db.prepare('SELECT * FROM documents WHERE key<>? ORDER BY key').all(core.SUGGESTION_DOCUMENT_KEY):f.personal.db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()}));const before=rows();await f.checker.check(confirmed(f.service));assert.deepEqual(rows(),before);});
test('a moving real clock still creates multiple risks and Daily with one truthful check instant',async t=>{const f=await fixture(t);f.enable();f.personal.savePatch({tasks:[task('t1'),task('t2')]});let tick=0;const now=()=>new Date(Date.parse(clock)+ ++tick).toISOString(),store=core.createSqliteSuggestionStore(f.personal.db),service=core.createSuggestionService(store,{now});
  const checker=core.createSuggestionCheckService(service,f.read,now,at=>core.createSuggestionService(store,{now:()=>at}));const result=await checker.check(confirmed(service));assert.equal(result.check.status,'completed');assert.equal(result.check.createdCount,3);assert.equal(new Set(result.snapshot.suggestions.map(x=>x.createdAt)).size,1);assert.ok(tick>3);});
test('logical batch clock cannot bypass real expiry before a write',async t=>{const f=await fixture(t);f.enable({task_risk:true,daily_planning:false});f.personal.savePatch({tasks:[task('soon',{dueAt:'2030-01-01T00:00:00.010Z'})]});let calls=0;const now=()=>calls++<2?clock:'2030-01-01T00:00:00.011Z',store=core.createSqliteSuggestionStore(f.personal.db);
  const checker=core.createSuggestionCheckService(f.service,f.read,now,at=>core.createSuggestionService(store,{now:()=>at}));const result=await checker.check(confirmed(f.service));assert.equal(result.check.status,'error');assert.equal(result.check.createdCount,0);});
test('check orchestration has no Planner, Proposal, Memory, UI, timers or notifications',()=>{const code=fs.readFileSync(path.join(__dirname,'../modules/suggestions/check-service.ts'),'utf8');assert.doesNotMatch(code,/setInterval\(|setTimeout\(|Notification|runPlanningAgent|from ['"][^'"]*(?:planner|proposal|memory|components|character)/);const preload=fs.readFileSync(path.join(__dirname,'preload.cjs'),'utf8');assert.match(preload,/checkSuggestions: options => ipcRenderer.invoke\('qishi:proactive:check', options\)/);});

test('task cooldown cannot advertise a retry at or after a revised deadline', async t => {
  for (const deadlines of [
    ['2030-01-02T00:00:00.000Z'], ['2030-01-01T02:00:00.000Z'],
    ['2030-01-01T02:00:00.000Z', '2030-01-02T01:00:00.000Z'],
  ]) {
    const f = await fixture(t);
    f.enable({ task_risk: true, daily_planning: false });
    f.personal.savePatch({ tasks: deadlines.map((_, i) => task('t'+i)) });
    await f.checker.check(confirmed(f.service));
    f.setClock('2030-01-01T00:01:00.000Z');
    f.personal.savePatch({ tasks: deadlines.map((dueAt, i) => task('t'+i, { dueAt })) });
    const { check } = await f.checker.check(confirmed(f.service));
    assert.equal(check.status, 'completed');
    assert.match(check.explanation, /1 项在截止前冷却不会结束/);
    assert.equal(check.explanation.includes('最早可于'), deadlines.length > 1);
  }
});
