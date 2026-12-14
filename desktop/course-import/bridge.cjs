const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Worker } = require('node:worker_threads');

function registerCourseImport({ app, handle, BrowserWindow, dialog, preview, apply }) {
  const sessions = new Map();
  const ownerOf = event => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || owner.isDestroyed() || event.senderFrame !== owner.webContents.mainFrame || event.senderFrame.url !== owner.webContents.getURL()) throw new Error('导入仅允许当前应用主页面操作');
    return owner;
  };
  const get = (event, id) => {
    const owner = ownerOf(event), session = sessions.get(id);
    if (!session || session.owner !== owner.id) throw new Error('导入会话已关闭，请重新选择文件');
    return session;
  };
  const publicJob = session => ({ id: session.id, status: session.status, progress: session.progress,
    files: session.files.map(({ name, error, done }) => ({ name, error, done })), rows: session.rows, pages: session.pages });
  const cancel = session => {
    session.status = 'cancelled'; session.rows = []; session.pages = [];
    session.stop?.(); session.stop = null;
    clearTimeout(session.expiry); sessions.delete(session.id);
  };
  const create = (owner, paths) => {
    if (!Array.isArray(paths) || !paths.length || paths.length > 10 || paths.some(filename => typeof filename !== 'string' || !path.isAbsolute(filename) || !/\.(xlsx|xls|csv|pdf|png|jpe?g)$/i.test(filename))) throw new Error('每次最多选择 10 个支持格式的本地课表');
    for (const session of sessions.values()) if (session.owner === owner.id) cancel(session);
    const session = { id: randomUUID(), owner: owner.id, status: 'ready', progress: '已选择文件', rows: [], pages: [], files: [...new Set(paths)].map(filename => ({ path: filename, name: path.basename(filename) })) };
    sessions.set(session.id, session);
    session.expiry = setTimeout(() => cancel(session), 30 * 60 * 1000);
    owner.once('closed', () => { if (sessions.has(session.id)) cancel(session); });
    return publicJob(session);
  };
  handle('qishi:course-import:select', async event => {
    const owner = ownerOf(event);
    const selected = await dialog.showOpenDialog(owner, { title: '导入课程表', properties: ['openFile', 'multiSelections'], filters: [{ name: '课程表', extensions: ['xlsx', 'xls', 'csv', 'pdf', 'png', 'jpg', 'jpeg'] }] });
    return selected.canceled ? null : create(owner, selected.filePaths);
  });
  handle('qishi:course-import:drop', (event, paths) => create(ownerOf(event), paths));
  handle('qishi:course-import:status', (event, id) => publicJob(get(event, id)));
  handle('qishi:course-import:cancel', (event, id) => cancel(get(event, id)));
  handle('qishi:course-import:start', (event, id, headers) => {
    const session = get(event, id);
    if (session.status === 'running') throw new Error('课表正在解析');
    if (!headers || typeof headers !== 'object' || JSON.stringify(headers).length > 2000) throw new Error('字段映射无效');
    session.status = 'running'; session.rows = []; session.pages = [];
    const runtime = app.isPackaged ? path.join(__dirname, '..', 'desktop-dist', 'course-import') : path.join(__dirname, '..', '..', 'desktop-dist', 'course-import');
    const run = async () => {
      for (const file of session.files) {
        if (session.status === 'cancelled') return;
        delete file.error; file.done = false; session.progress = `正在解析 ${file.name}`;
        try {
          const result = await new Promise((resolve, reject) => {
            const worker = new Worker(path.join(runtime, 'parser-worker.cjs'), { workerData: { path: file.path, options: { runtime, headers } }, resourceLimits: { maxOldGenerationSizeMb: 768 } });
            let settled = false;
            const finish = (error, value) => {
              if (settled) return; settled = true; clearTimeout(timeout); session.stop = null;
              void worker.terminate(); if (error) reject(error); else resolve(value);
            };
            const timeout = setTimeout(() => finish(new Error('解析超时，请裁剪课表或分批导入')), 180000);
            session.stop = () => finish(new Error('已取消导入'));
            worker.on('message', message => {
              if (message.progress) session.progress = `${file.name} · ${message.progress}`;
              if (message.error) finish(new Error(message.error));
              if (message.result) finish(null, message.result);
            });
            worker.once('error', () => finish(new Error('文件解析失败，请检查格式或重新导出文件')));
            worker.once('exit', code => { if (!settled) finish(new Error(`解析进程提前结束（${code}）`)); });
          });
          if (session.status === 'cancelled') return;
          if (session.rows.length + result.rows.length > 300) throw new Error('本批候选超过 300 条，请减少文件');
          session.rows.push(...result.rows); session.pages.push(...result.pages); file.done = true;
        } catch (error) { file.error = error.message; }
      }
      if (session.status !== 'cancelled') { session.status = 'done'; session.progress = `本地解析完成，${session.rows.length} 条候选`; }
    };
    void run();
  });
  handle('qishi:course-import:preview', (event, request) => { ownerOf(event); return preview(request); });
  handle('qishi:course-import:apply', (event, input, acceptConflicts) => { ownerOf(event); return apply(input, acceptConflicts); });
  return { close: () => { for (const session of sessions.values()) cancel(session); } };
}
module.exports = { registerCourseImport };
