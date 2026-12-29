const { execFileSync } = require('node:child_process');

// Create only unreachable local Git objects. Never check out or run the candidate.
function trial(base, heads, cwd = process.cwd()) {
  const env = { ...process.env, GIT_AUTHOR_NAME:'Local C2 trial', GIT_COMMITTER_NAME:'Local C2 trial',
    GIT_AUTHOR_EMAIL:'trial@example.invalid', GIT_COMMITTER_EMAIL:'trial@example.invalid' };
  const git = (...args) => execFileSync('git', args, {cwd, env, encoding:'utf8', windowsHide:true}).trim();
  let current = base;
  for (const head of heads) {
    if (!/^[0-9a-f]{40}$/.test(head)) throw Error('需要完整提交 SHA');
    let tree;
    try { tree = git('merge-tree','--write-tree',current,head); }
    catch (error) {
      if (error.status !== 1) throw error;
      throw Error('合并冲突 ' + head + '\n' + error.stdout);
    }
    current = git('-c','commit.gpgSign=false','commit-tree',tree,'-p',current,'-p',head,'-m','C2 local trial');
    console.log('本地试合并', head, tree);
  }
  return current;
}
module.exports = { trial };
