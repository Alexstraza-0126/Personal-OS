const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { assess, queue, orderTests } = require('./policy.cjs');
const repo = 'Alexstraza-0126/Personal-OS';
const options = { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true };
const git = (...args) => execFileSync('git', args, options).trimEnd();
function oid(value) {
  if (!/^[a-f0-9]{40}$/.test(value)) throw Error('需要完整的 Git 提交 SHA');
  return value;
}
function paths(base, head) {
  // --no-renames includes both the old and new owner of a moved file.
  return git('diff','--no-ext-diff','--no-renames','--name-only','-z',oid(base)+'...'+oid(head),'--')
    .split('\0').filter(Boolean);
}
function plan(tests, base, head) {
  const risk = assess(paths(base, head));
  const { first, rest } = orderTests(tests, risk.affected);
  const summary = ['### C2 变更初筛', '风险 ' + risk.level + ' · ' + risk.reasons.join('、'),
    '影响模块 ' + (risk.affected.join('、') || '公共或未映射'),
    '优先执行 ' + first.length + ' 项，继续执行其余 ' + rest.length + ' 项。仍需人工审核。'].join('\n\n');
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n');
  return [...first, ...rest];
}
function readQueue() {
  const fields = 'number,author,isDraft,headRefOid,updatedAt,mergeable,reviewDecision,reviews';
  const query = '[.[] | {number,author:.author.login,isDraft,headRefOid,updatedAt,mergeable,reviewDecision,change:([.reviews[]|select(.state=="CHANGES_REQUESTED")|.commit.oid]|last)}]';
  const rows = JSON.parse(execFileSync('gh', ['pr','list','-R',repo,'--state','open','--base','main',
    '--limit','500','--json',fields,'--jq',query], options));
  if (rows.length === 500) throw Error('队列达到读取上限，请分页复核');
  return rows;
}
function board(rows, base, holds) {
  const items = queue(rows.map(row => ({ ...row, files: paths(base, row.headRefOid) })), holds);
  const authors = new Map();
  for (const item of items) if (!item.isDraft) authors.set(item.author, (authors.get(item.author) || 0) + 1);
  const lines = ['# Personal OS 复审队列', '',
    '基线 ' + base + ' · ' + items.length + ' 个开放 PR。重叠为同路径文件数，不代表内容冲突。未知状态须重新核实。','',
    '非草稿数量（含待作者） ' + [...authors].map(([name,n]) => name + ' ' + n).join('、'), '',
    '|队列|PR|提交|作者|风险|影响模块|原因|GitHub 合并状态|重叠 PR（文件数）|',
    '|---|---|---|---|---|---|---|---|---|'];
  for (const item of items) {
    const refs = [...item.overlaps].sort((a,b) => b[1]-a[1]).map(([n,count]) => '#' + n + '(' + count + ')');
    lines.push('|' + [item.group,'[#'+item.number+'](https://github.com/'+repo+'/pull/'+item.number+')',
      item.headRefOid.slice(0,10),item.author,item.level,item.affected.join('、') || '公共或未映射',
      item.reasons.join('、'),item.mergeable || 'UNKNOWN',refs.join(' ') || '—'].join('|') + '|');
  }
  return lines.join('\n');
}
if (require.main === module) {
  const [command, ...args] = process.argv.slice(2);
  const main = git('rev-parse','refs/remotes/origin/main');
  if (command === 'queue') {
    const rows = args.length ? JSON.parse(fs.readFileSync(args[0], 'utf8')) : readQueue();
    const holds = new Set((process.env.C2_HOLD || '').split(',').filter(Boolean).map(value => {
      if (!/^\d+$/.test(value.trim())) throw Error('C2_HOLD 需要逗号分隔的 PR 编号');
      return Number(value);
    }));
    console.log(board(rows, main, holds));
  } else if (command === 'trial' && args.length) {
    require('./trial.cjs').trial(main, args.map(oid));
  } else if (command === 'risk') {
    console.log(assess(paths(main, git('rev-parse','HEAD'))));
  } else throw Error('使用 risk、queue [快照.json] 或 trial <完整 SHA> ...');
}
module.exports = { paths, plan, board };
