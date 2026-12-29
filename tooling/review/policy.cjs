const { scripts } = require('../../package.json');
const modules = new Map(Object.keys(scripts).flatMap(key => {
  const match = /^module:([a-z-]+):test$/.exec(key);
  return match ? [[match[1], scripts[key].split(/\s+/).filter(x => x.startsWith('desktop/verify-'))]] : [];
}));
const levels = ['低', '中', '高', '极高'];
function assess(files) {
  const affected = new Set(), reasons = new Set();
  let risk = 0;
  function mark(level, why) {
    risk = Math.max(risk, level);
    reasons.add(why);
  }
  if (!files.length) mark(2, '缺少差异');
  for (const file of files) {
    const name = /^modules\/([^/]+)\//.exec(file)?.[1];
    if (modules.has(name)) affected.add(name);
    for (const [owner, paths] of modules) if (paths.includes(file)) affected.add(owner);
    if (/dashboard|^app\/page\.tsx$|^application\/composition\/renderer/i.test(file)) affected.add('dashboard');
    if (/^\.github\/workflows\/|^tooling\/review\/|^desktop\/(main|preload|run-tests)\.|(^|[/._-])(sql(ite)?|database|db|store|backup|restore|migrat\w*|persistence|storage|autosave|credential\w*|auth|provider|ipc|managed-materials|permission\w*|agenda-owner|profile-maintenance)([/._-]|$)|^application\/workflows\/|^modules\/[^/]+\/(main[./]|repositories\/)|^app\/browser-storage/i.test(file)) {
      mark(3, '持久化、权限、跨域写入或检查链');
    } else if (/^(app|application|shared|lib|tooling|\.github)\//.test(file) ||
        /^desktop\/(?!verify-)/.test(file) || /^(package\.json|pnpm-|tsconfig|.*\.config\.)/.test(file) ||
        /^modules\/[^/]+\/(index\.|manifest\.|contracts[./])|^modules\/assistant\/.*(proposal|send-turn|agent|execut)/.test(file)) {
      mark(2, '公共接口、宿主或助手执行');
    } else if (/\.(md|css|mmd|puml)$/.test(file)) {
      mark(0, '文档或样式');
    } else if (modules.has(name) || /^desktop\/verify-/.test(file)) {
      mark(1, '模块逻辑或验证');
    } else mark(2, '未分类路径');
  }
  if (affected.size > 1) mark(2, '多个模块');
  return { risk, level: levels[risk], reasons: [...reasons], affected: [...affected].sort() };
}

// Reorder the existing checks without dropping or duplicating any entry.
function orderTests(tests, affected) {
  const wanted = new Set(affected.flatMap(name => modules.get(name) || []));
  const first = [], rest = [];
  for (const file of tests) (wanted.has('desktop/' + file) ? first : rest).push(file);
  return { first, rest };
}

function queue(rows, holds = new Set()) {
  const owners = new Map();
  for (const row of rows) for (const file of row.files) {
    if (!owners.has(file)) owners.set(file, new Set());
    owners.get(file).add(row.number);
  }
  return rows.map(row => {
    const overlaps = new Map();
    for (const file of new Set(row.files)) for (const other of owners.get(file)) {
      if (other !== row.number) overlaps.set(other, (overlaps.get(other) || 0) + 1);
    }
    const changed = row.change && row.change !== row.headRefOid;
    const pending = row.reviewDecision === 'CHANGES_REQUESTED';
    const group = holds.has(row.number) ? '暂停' : row.isDraft ? '草稿' : row.mergeable === 'CONFLICTING' ? '冲突' :
      pending && !changed ? '待作者' : changed && row.reviewDecision !== 'APPROVED' ? '复审' :
      row.reviewDecision === 'APPROVED' ? '已批准待核验' : '初审';
    return { ...row, ...assess(row.files), group, overlaps };
  }).sort((a,b) => {
    const order = ['复审','初审','已批准待核验','冲突','待作者','草稿','暂停'];
    return order.indexOf(a.group) - order.indexOf(b.group) || b.risk - a.risk ||
      a.updatedAt.localeCompare(b.updatedAt) || a.number - b.number;
  });
}
module.exports = { assess, orderTests, queue, modules };
