const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const { tmpdir } = require('node:os');

async function launch(t) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'qishi-export-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const handlers = new Map();
  let fault = '';
  const injected = {
    ...fs,
    async open(filename, flags, mode) {
      const handle = await fs.open(filename, flags, mode);
      const write = handle.writeFile.bind(handle);
      handle.writeFile = async data => {
        if (fault === 'short') return write(data.slice(0, 16));
        if (fault === 'partial') {
          await write(data.slice(0, 16));
          throw new Error('ENOSPC');
        }
        return write(data);
      };
      return handle;
    },
    async rename(from, to) {
      if (fault === 'publish') throw new Error('EBUSY');
      return fs.rename(from, to);
    },
    async link(from, to) {
      if (fault === 'publish') throw new Error('EBUSY');
      return fs.link(from, to);
    },
  };
  const main = await fs.readFile(require.resolve('./main.cjs'), 'utf8');
  let choice = { canceled: true };
  const owner = { webContents: { mainFrame: {} }, isDestroyed: () => false };
  const context = {
    path, fs: injected,
    app: { getPath: () => root },
    dialog: { showSaveDialog: async () => choice },
    BrowserWindow: { fromWebContents: () => owner },
    handleApplicationIpc: (name, fn) => handlers.set(name, fn),
    shanghaiDisplayTime: () => '2026-12-30T02:03:04',
    writeExportFile: require('./export-file.cjs').writeExportFile,
  };
  vm.runInNewContext(main.slice(main.indexOf("handleApplicationIpc('qishi:calendar:save-week'"),
    main.indexOf("handleApplicationIpc('qishi:calendar:planning-facts'")), context);
  return {
    root, call: (name, ...args) => handlers.get(name)({ senderFrame: owner.webContents.mainFrame }, ...args),
    select: filePath => { choice = { filePath }; },
    fail: type => { fault = type; },
  };
}

void test('week calendar export retains previous bytes after disk, readback and publish failures', async t => {
  const h = await launch(t);
  const target = path.join(h.root, 'existing.ics');
  const old = Buffer.from('既有文件内容'.repeat(12));
  await fs.writeFile(target, old);
  const content = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n';
  const save = () => h.call('qishi:calendar:save-week', '2026-12-30', content);
  assert.equal(await save(), false);
  h.select(path.join(h.root, 'wrong.txt'));
  await assert.rejects(save(), /请选择/);
  h.select(target);
  for (const [fault, error] of [['partial', /ENOSPC/], ['short', /校验/], ['publish', /EBUSY/]]) {
    h.fail(fault);
    await assert.rejects(save(), error);
    assert.deepEqual(await fs.readFile(target), old);
    assert.deepEqual(await fs.readdir(h.root), [path.basename(target)]);
  }
  h.fail('');
  await save();
  assert.equal(await fs.readFile(target, 'utf8'), content);
});
