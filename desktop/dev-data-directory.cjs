const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const REDIRECT_ERROR = '开发目录经过重定向，已停止启动';

function assertCanonicalPath(target) {
  if (path.relative(fs.realpathSync(target), target)) {
    throw new Error(REDIRECT_ERROR);
  }
}

function assertPathNotRedirected(directory) {
  let current = path.resolve(directory);
  let previous = '';
  while (current !== previous) {
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error?.code === 'ELOOP') throw new Error(REDIRECT_ERROR);
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
        previous = current;
        current = path.dirname(current);
        continue;
      }
      throw error;
    }
    if (stat.isSymbolicLink()) throw new Error(REDIRECT_ERROR);
    assertCanonicalPath(current);
    return;
  }
}

function configureDeveloperDataDirectory(app, workspace = path.resolve(__dirname, '..')) {
  const identity = createHash('sha256').update(workspace).digest('hex').slice(0, 24);
  const root = path.join(app.getPath('appData'), 'PersonalOS-Development', identity);
  // Electron test bootstraps explicitly create their fixture below this checkout.
  const selected = app.getPath('userData');
  const relative = path.relative(path.join(workspace, 'work'), selected);
  const fixture = relative && !relative.startsWith('..') && !path.isAbsolute(relative);
  const data = fixture ? selected : path.join(root, 'data');
  const profile = fixture ? selected : root;
  const paths = {
    userData: data,
    sessionData: path.join(profile, 'session'),
    documents: path.join(profile, 'documents'),
  };
  const entries = Object.entries(paths);
  for (const [, directory] of entries) {
    assertPathNotRedirected(directory);
  }
  for (const [, directory] of entries) {
    fs.mkdirSync(directory, { recursive: true });
  }
  for (const [, directory] of entries) {
    const resolved = path.resolve(directory);
    if (fs.lstatSync(resolved).isSymbolicLink()) throw new Error(REDIRECT_ERROR);
    assertCanonicalPath(resolved);
  }
  for (const [name, directory] of entries) {
    app.setPath(name, directory);
  }
  return data;
}

module.exports = { configureDeveloperDataDirectory };
