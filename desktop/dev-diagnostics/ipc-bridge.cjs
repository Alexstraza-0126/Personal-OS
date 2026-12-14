/* oxlint-disable typescript/no-require-imports */
function registerDiagnosticsBridge({ ipcMain, url, getSnapshot, exportSummary }) {
  let window;
  const authorize = event => {
    if (!window || window.isDestroyed() || event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== url) {
      throw new Error('Developer diagnostics is limited to the development main frame');
    }
  };
  ipcMain.handle('qishi:dev-diagnostics:snapshot', event => {
    authorize(event); return getSnapshot();
  });
  if (exportSummary) ipcMain.handle('qishi:dev-diagnostics:export', (event, input) => {
    authorize(event); return exportSummary(window, input);
  });
  return {
    attach: value => { window = value; },
    notify: () => {
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('qishi:dev-diagnostics:changed');
    },
  };
}

module.exports = { registerDiagnosticsBridge };
