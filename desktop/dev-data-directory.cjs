const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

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
  for (const [name, directory] of Object.entries(paths)) {
    fs.mkdirSync(directory, { recursive: true });
    if (path.relative(fs.realpathSync(directory), directory)) throw Error('开发目录经过重定向，已停止启动');
    app.setPath(name, directory);
  }
  return data;
}

module.exports = { configureDeveloperDataDirectory };
