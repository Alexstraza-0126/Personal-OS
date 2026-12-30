const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createRequire } = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const builder = createRequire(require.resolve('electron-builder'));
const { getFileMatchers, copyFiles } = builder('app-builder-lib/out/fileMatcher');

void test('desktop build stages a loadable main entry with its export dependency', async t => {
  const stage = await fs.mkdtemp(path.join(os.tmpdir(), 'personal-os-export-package-'));
  t.after(() => fs.rm(stage, { recursive: true, force: true }));

  // desktop:build uses --projectDir desktop, not the repository root.
  const { build, main } = require('./package.json');
  const matchers = getFileMatchers(build, 'files', stage, {
    macroExpander: value => value,
    customBuildOptions: build.win,
    defaultSrc: __dirname,
    globalOutDir: path.resolve(__dirname, build.directories.output),
  });
  // CI checks the main entry before building the lazy-loaded renderer bundle.
  const renderer = path.resolve(__dirname, '../desktop-dist');
  await copyFiles(matchers.filter(matcher => matcher.from !== renderer), null, false);

  // Substitute only Electron. All application modules must resolve inside the staged package.
  const host = path.join(stage, 'node_modules', 'electron');
  await fs.mkdir(host, { recursive: true });
  await fs.writeFile(path.join(host, 'index.js'), `
    const handlers = new Set();
    module.exports = {
      handlers, app: { getPath: () => __dirname, requestSingleInstanceLock: () => false, quit() {} },
      ipcMain: { handle(name) { handlers.add(name); } },
    };
  `);
  const load = createRequire(path.join(stage, 'package.json'));
  assert.equal(load.resolve('./'), path.join(stage, main));
  load('./');
  assert.ok(load('electron').handlers.has('qishi:data:export'));
  assert.equal(typeof load('./desktop/export-file.cjs').writeExportFile, 'function');
});
