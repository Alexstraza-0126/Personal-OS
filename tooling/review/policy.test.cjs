const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {assess,queue,orderTests,modules} = require('./policy.cjs');
const {trial} = require('./trial.cjs');
const {paths} = require('./review.cjs');

test('highest applicable tier wins, unknown paths require review', () => {
  for (const [file,tier] of [
    ['docs/issues/11/sequence.puml',0],['README.md',0],['modules/fitness/health.ts',1],['app/page.tsx',2],
    ['modules/tasks/contracts.ts',2],['unknown.ext',2],['desktop/preload.cjs',3],
    ['shared/ai-provider/chat-transport.ts',3],['modules/knowledge/main/knowledge-database.ts',3],
    ['.github/workflows/ci.yml',3],['application/workflows/main/agenda-owner.cjs',3],
  ]) assert.equal(assess(['README.md',file]).risk,tier,file);
  assert.equal(assess([]).risk,2);
  assert.equal(assess(['modules/tasks/a.ts','modules/calendar/b.ts']).risk,2);
});
test('shared scripts run once, no original tests omitted, all 12 owners mapped', () => {
  assert.equal(modules.size,12);
  const tests = ['other.cjs','verify-health.cjs','verify-agenda-owner.cjs'];
  const { first,rest } = orderTests(tests,['fitness','calendar']);
  assert.deepEqual(first,tests.slice(1));
  assert.deepEqual(rest,tests.slice(0,1));
  for(const [name, files] of modules) {
    assert.ok(files.length,name);
    for(const file of files) assert.ok(fs.existsSync(file),file);
  }
});
test('review priority uses the reviewed SHA, drafts and conflicts stay separate', () => {
  const item = { updatedAt:'2026-01-01',headRefOid:'new', files:['app/page.tsx'] };
  const rows = queue([item,{...item,change:'old'},{...item,isDraft:true},
    {...item,change:'new',reviewDecision:'CHANGES_REQUESTED'},
    {...item,mergeable:'CONFLICTING',files:['app/page.tsx','app/page.tsx']}]
    .map((r,i)=>({...r,number:i+1})));
  assert.deepEqual(rows.map(r=>r.group),['复审','初审','冲突','待作者','草稿']);
  assert.equal(rows[0].overlaps.get(5),1);
  assert.equal(rows[0].overlaps.has(2),false);
  assert.equal(queue([{...item,number:42,reviewDecision:'APPROVED'}],new Set([42]))[0].group,'暂停');
});
test('isolated trial combines independent commits, reports conflicts and preserves HEAD',t=>{
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(),'c2-git-'));
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}));
  const git = (...args)=>execFileSync('git',['-c','user.name=C2 test','-c','user.email=c2@example.invalid',
    '-c','commit.gpgSign=false','-c','core.hooksPath=disabled',...args],{cwd,encoding:'utf8',windowsHide:true}).trim();
  git('init','-q','-b','main');
  function save(file,value) {
    fs.writeFileSync(path.join(cwd,file),value);
    git('add','--',file);
    git('commit','-qm','synthetic');
    return git('rev-parse','HEAD');
  }
  const base = save('one.txt','A');
  const a = save('one.txt','B');
  git('switch','-q','--detach',base);
  const b = save('two.txt','C');
  const c = save('one.txt','D');
  const before = git('show-ref');
  const result = trial(base,[a,b],cwd);
  assert.equal(git('show',result+':one.txt'),'B');
  assert.equal(git('show',result+':two.txt'),'C');
  assert.throws(()=>trial(base,[a,c],cwd),/合并冲突/);
  assert.equal(git('rev-parse','HEAD'),c);
  assert.equal(git('show-ref'),before);
  assert.equal(git('status','--porcelain'),'');
  assert.throws(()=>paths('--help',base),/SHA/);
});
