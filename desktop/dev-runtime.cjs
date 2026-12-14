/* oxlint-disable typescript/no-require-imports */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { attachRestartProtocol } = require('./dev-restart/supervisor.cjs');

const projectRoot = path.resolve(__dirname, '..');
const configFile = path.join(__dirname, 'vite.config.ts');

function electronExecutable() {
  const packageRoot = path.dirname(require.resolve('electron/package.json'));
  const pathFile = path.join(packageRoot, 'path.txt');
  const name = fs.existsSync(pathFile) ? fs.readFileSync(pathFile, 'utf8').trim()
    : process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron';
  const executable = path.join(process.env.ELECTRON_OVERRIDE_DIST_PATH || path.join(packageRoot, 'dist'), name);
  // Electron's package entry downloads missing binaries. This launcher never installs dependencies.
  if (!fs.existsSync(executable)) throw new Error(`Electron 可执行文件不存在：${executable}。请先准备已安装的 Electron，或设置 ELECTRON_OVERRIDE_DIST_PATH。`);
  return executable;
}

async function waitForRenderer(url, timeout = 15000, stopped = () => false) {
  const deadline = Date.now() + timeout;
  while (!stopped() && Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (response.ok && (await response.text()).includes('/@vite/client')) return;
    } catch { /* The server may still be starting. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (!stopped()) throw new Error(`Vite 开发页面未就绪：${url}`);
}

function waitForExit(child, timeout) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); child.removeListener('exit', done); resolve(true); };
    const timer = setTimeout(() => { child.removeListener('exit', done); resolve(false); }, timeout);
    child.once('exit', done);
  });
}

async function stopElectron(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    const terminate = force => new Promise(resolve => {
      // Only this launcher's child tree is targeted; no process-name based cleanup.
      const task = spawn('taskkill.exe', ['/pid', String(child.pid), '/t', ...(force ? ['/f'] : [])], { stdio: 'ignore', windowsHide: true });
      task.once('error', resolve); task.once('close', resolve);
    });
    await terminate(false);
    if (!await waitForExit(child, 2000)) { await terminate(true); await waitForExit(child, 2000); }
  } else {
    child.kill('SIGTERM');
    if (!await waitForExit(child, 2000)) { child.kill('SIGKILL'); await waitForExit(child, 2000); }
  }
}

async function startDeveloperRuntime({ electronArgs = [] } = {}) {
  let server, electron, preparation, stopping = false, cleanupQueue = Promise.resolve();
  const cleanup = () => {
    cleanupQueue = cleanupQueue.catch(() => {}).then(async () => {
      await stopElectron(electron);
      await stopElectron(preparation);
      if (server) await server.close();
    });
    return cleanupQueue;
  };
  const interrupt = () => {
    if (stopping) return;
    stopping = true;
    void cleanup().catch(error => console.error(error));
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    const executable = electronExecutable();
    // Prepare once at startup and again only after a controlled clean exit.
    // Keep production PostCSS caches and NODE_ENV out of the long-lived development server.
    const viteCli = path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js');
    const prepareRuntime = async () => {
      preparation = spawn(process.execPath, [viteCli, 'build', '--config', configFile], {
        cwd: projectRoot, env: { ...process.env, NODE_ENV: 'production' }, stdio: 'inherit', windowsHide: true,
      });
      const prepared = await new Promise((resolve, reject) => {
        preparation.once('error', reject);
        preparation.once('exit', code => resolve(code));
      });
      if (!stopping && prepared !== 0) throw new Error('桌面运行包准备失败，未启动 Electron；请修复后手动启动。');
    };
    await prepareRuntime();
    if (stopping) return;
    process.env.NODE_ENV = 'development';
    process.env.QISHI_DESKTOP_DEV_PORT ||= String(20000 +
      require('node:crypto').createHash('sha256').update(projectRoot).digest().readUInt16BE() % 20000);
    const { createServer } = await import('vite');
    server = await createServer({ configFile, mode: 'development' });
    if (stopping) return;
    await server.listen();
    const url = `http://localhost:${server.config.server.port}/`;
    await waitForRenderer(url, 15000, () => stopping);
    if (stopping) return;
    const env = { ...process.env, QISHI_DESKTOP_DEV_URL: url, QISHI_DEV_RESTART_SESSION: randomUUID() };
    delete env.QISHI_DEV_LAST_RESTART_AT;
    delete env.QISHI_DEV_LAST_RESTART_REASON;
    delete env.ELECTRON_RUN_AS_NODE;
    console.log(`Developer Runtime: ${url}（关闭窗口或 Ctrl+C 退出）`);
    let controlledRestart = false;
    while (!stopping) {
      if (controlledRestart) {
        env.QISHI_DEV_LAST_RESTART_AT = new Date().toISOString();
        env.QISHI_DEV_LAST_RESTART_REASON = 'user_requested';
      }
      electron = spawn(executable, [...electronArgs, projectRoot], {
        // Electron owns a visible GUI. windowsHide suppresses its first native window.show() on Windows.
        // Keep console-only build/cleanup helpers hidden, and retain the independent process group.
        cwd: projectRoot, env, stdio: ['inherit', 'inherit', 'inherit', 'ipc'], windowsHide: false, detached: process.platform === 'win32',
      });
      const protocol = attachRestartProtocol(electron, env.QISHI_DEV_RESTART_SESSION);
      const exit = await new Promise((resolve, reject) => {
        electron.once('error', reject);
        electron.once('exit', (code, signal) => resolve({ code, signal }));
      });
      const restart = protocol.consume(exit.code);
      if (stopping || exit.signal || !restart) { process.exitCode = stopping || exit.signal ? 0 : exit.code ?? 1; break; }
      console.log('Developer Runtime: 安全关闭完成，准备运行包并重启 Electron');
      await prepareRuntime();
      controlledRestart = true;
    }
  } finally {
    await cleanup();
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
  }
}

module.exports = { electronExecutable, waitForRenderer, stopElectron, startDeveloperRuntime };
if (require.main === module) startDeveloperRuntime({ electronArgs: process.argv.slice(2) }).catch(error => { console.error(error.message); process.exitCode = 1; });
