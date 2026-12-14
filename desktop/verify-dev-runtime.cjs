/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const http = require('node:http');
const { electronExecutable, waitForRenderer } = require('./dev-runtime.cjs');

async function verify() {
  const source = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8');
  const windowCode = source.slice(source.indexOf('function developerRendererUrl()'), source.indexOf('if (!app.requestSingleInstanceLock())'));
  async function launch(packaged, url) {
    const calls = [], windows = [];
    class BrowserWindow {
      constructor(options) { windows.push(options); this.webContents = { setWindowOpenHandler() {}, on() {} }; }
      once() {}
      loadURL(value) { calls.push(['url', value]); return Promise.resolve(); }
      loadFile(value) { calls.push(['file', value]); return Promise.resolve(); }
    }
    vm.runInNewContext(windowCode + '\ncreateWindow();', {
      app: { isPackaged: packaged }, process: { env: url === undefined ? {} : { QISHI_DESKTOP_DEV_URL: url } },
      BrowserWindow, path, URL, __dirname, shell: {}, console: { log() {} }, developerRestart: null, developerDiagnostics: null,
    });
    await Promise.resolve();
    assert.equal(windows[0].webPreferences.contextIsolation, true);
    assert.equal(windows[0].webPreferences.nodeIntegration, false);
    assert.equal(windows[0].webPreferences.sandbox, true);
    return calls;
  }
  assert.deepEqual(await launch(false), [['file', path.join(__dirname, '../desktop-dist/index.html')]]);
  assert.deepEqual(await launch(false, 'http://localhost:5173'), [['url', 'http://localhost:5173/']]);
  for (const url of ['https://localhost:5173', 'http://example.com:5173', 'http://localhost.evil:5173',
    'http://localhost', 'http://user:password@localhost:5173', 'http://localhost:5173/remote',
    'http://localhost:5173/?remote=1', 'http://localhost:5173/#remote', 'file:///index.html']) {
    await assert.rejects(launch(false, url), /localhost/);
  }
  assert.deepEqual(await launch(true, 'http://example.com:5173'), [['file', path.join(__dirname, '../desktop-dist/index.html')]]);
  const lockCode = source.slice(source.indexOf('if (!app.requestSingleInstanceLock())'));
  for (const [packaged, developer, expected] of [[false, true, 'exit:1'], [false, false, 'quit'], [true, true, 'quit']]) {
    const actions = [];
    vm.runInNewContext(lockCode, { app: { isPackaged: packaged, requestSingleInstanceLock: () => false,
      quit: () => actions.push('quit'), exit: code => actions.push(`exit:${code}`) },
      process: { env: developer ? { QISHI_DESKTOP_DEV_URL: 'http://localhost:5173/' } : {} }, console: { error() {} } });
    assert.deepEqual(actions, [expected]);
  }
  console.log('PASS: desktop loadFile fallback, guarded localhost loadURL, packaged env ignored, sandbox preserved');

  const originalOverride = process.env.ELECTRON_OVERRIDE_DIST_PATH;
  try {
    process.env.ELECTRON_OVERRIDE_DIST_PATH = path.join(__dirname, 'missing-electron-runtime');
    assert.throws(electronExecutable, /可执行文件不存在/);
  } finally {
    if (originalOverride === undefined) delete process.env.ELECTRON_OVERRIDE_DIST_PATH;
    else process.env.ELECTRON_OVERRIDE_DIST_PATH = originalOverride;
  }
  const fixture = http.createServer((_request, response) => response.end('<html>another server</html>'));
  await new Promise(resolve => fixture.listen(0, 'localhost', resolve));
  try {
    await assert.rejects(waitForRenderer(`http://localhost:${fixture.address().port}/`, 100), /未就绪/);
  } finally { await new Promise(resolve => fixture.close(resolve)); }
  console.log('PASS: no implicit Electron download; readiness rejects unrelated HTTP pages');

  const { createServer, resolveConfig } = await import('vite');
  const configFile = path.join(__dirname, 'vite.config.ts');
  const oldPort = process.env.QISHI_DESKTOP_DEV_PORT, oldNodeEnv = process.env.NODE_ENV;
  let server;
  try {
    process.env.NODE_ENV = 'development';
    process.env.QISHI_DESKTOP_DEV_PORT = '15473';
    const production = await resolveConfig({ configFile }, 'build', 'production');
    assert.equal(production.html?.cspNonce, undefined);
    assert.equal(production.plugins.some(plugin => plugin.name === 'desktop-developer-security'), false);
    assert.equal(production.plugins.some(plugin => plugin.name === 'desktop-developer-diagnostics'), false);
    assert.equal(production.define.__QISHI_RENDERER_BUILD__, 'null');
    server = await createServer({ configFile, logLevel: 'silent' });
    await server.listen();
    const identity = JSON.parse(server.config.define.__QISHI_RENDERER_BUILD__);
    assert.equal(identity.mode, 'dev'); assert.match(identity.sessionId, /^[a-f0-9]{16}$/);
    const html = await (await fetch('http://localhost:15473/')).text();
    assert.match(html, /connect-src 'self' ws:\/\/localhost:15473/);
    const nonce = html.match(/script-src 'self' 'nonce-([^']+)'/)[1];
    assert.ok(html.includes(`nonce="${nonce}"`));
    assert.match(html, /injectIntoGlobalHook/);
    assert.equal(server.config.server.strictPort, true);
    await waitForRenderer('http://localhost:15473/');
    await server.environments.client.depsOptimizer?.scanProcessing;
  } finally {
    if (server) {
      // The HTML-only fixture can finish while transforms still register watch files.
      // Drain environments before closing their watcher; otherwise Vite can leave a late package.json watch alive.
      await Promise.all(Object.values(server.environments).map(environment => environment.close()));
      await server.close();
    }
    if (oldPort === undefined) delete process.env.QISHI_DESKTOP_DEV_PORT; else process.env.QISHI_DESKTOP_DEV_PORT = oldPort;
    if (oldNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = oldNodeEnv;
  }
  await assert.rejects(fetch('http://localhost:15473/', { signal: AbortSignal.timeout(1000) }));
  console.log('PASS: real Vite readiness, nonce + localhost WebSocket CSP, fixed strict port, production policy isolated');
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
