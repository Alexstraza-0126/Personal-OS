/* oxlint-disable typescript/no-require-imports */
const { createRestartManager } = require('./restart-manager.cjs');

function createDeveloperRestart({ app, ipcMain, process: parent, url, queues, hasPendingProposal, closeStore }) {
  let window;
  const session = parent.env.QISHI_DEV_RESTART_SESSION;
  const send = packet => new Promise((resolve, reject) => {
    if (!parent.connected || !parent.send) return reject(new Error('Developer supervisor disconnected'));
    parent.send({ ...packet, session }, error => error ? reject(error) : resolve());
  });
  const prepare = requestId => new Promise((resolve, reject) => {
    const done = error => { clearTimeout(timer); parent.removeListener('message', receive); if (error) reject(error); else resolve(); };
    const receive = packet => {
      if (packet?.kind === 'dev-restart:prepared' && packet.session === session && packet.requestId === requestId) done();
    };
    const timer = setTimeout(() => done(new Error('Developer supervisor timeout')), 2000);
    parent.on('message', receive);
    void send({ kind: 'dev-restart:prepare', requestId }).catch(done);
  });
  const deliver = (channel, packet) => {
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) throw new Error('Renderer unavailable');
    window.webContents.send(channel, packet);
  };
  const manager = createRestartManager({ queues, hasPendingProposal, closeStore, prepare,
    check: packet => deliver('qishi:dev-restart:check', packet),
    publish: state => { try { deliver('qishi:dev-restart:state', state); } catch { /* Renderer closed. */ } },
    closed: requestId => send({ kind: 'dev-restart:closed', requestId }), quit: () => app.quit(),
  });
  const authorized = event => window && !window.isDestroyed() && event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame && event.senderFrame.url === url;
  for (const [name, handler] of Object.entries({ state: () => manager.getState(), request: options => manager.request(options),
    cancel: () => manager.cancel(), respond: report => manager.respond(report) })) {
    ipcMain.handle(`qishi:dev-restart:${name}`, (event, argument) => {
      if (!authorized(event)) throw new Error('Developer restart is limited to the development main frame');
      return handler(argument);
    });
  }
  return { ...manager, attach: value => {
    window = value;
    const unavailable = () => {
      const state = manager.getState();
      if (['checking', 'ready'].includes(state.phase)) void manager.respond({ requestId: state.requestId,
        status: 'waiting', reasons: ['renderer_unavailable'] }).catch(() => {});
    };
    window.webContents.on('did-start-loading', unavailable);
    window.webContents.on('render-process-gone', unavailable);
  } };
}

module.exports = { createDeveloperRestart };
