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
        if (fault === 'short') return write(data.slice(0, 23));
        if (fault === 'partial') {
          await write(data.slice(0, 23));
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
  vm.runInNewContext(main.match(/function validateBackup[^]+?\n}/)[0] + '\n' +
    main.slice(main.indexOf("handleApplicationIpc('qishi:data:export'"), main.indexOf("handleApplicationIpc('qishi:notify'")), context);
  return {
    root, call: (name, ...args) => handlers.get(name)({ senderFrame: owner.webContents.mainFrame }, ...args),
    select: filePath => { choice = { filePath }; },
    fail: type => { fault = type; },
  };
}

const data = { schema: 'qishi.schedule', version: 1, events: [], courses: [], milestones: [], picker: [] };

void test('schedule export retains previous bytes after disk, readback and publish failures', async t => {
  const h = await launch(t);
  const target = path.join(h.root, 'existing.json');
  const old = Buffer.from('既有文件内容'.repeat(12));
  await fs.writeFile(target, old);
  const save = () => h.call('qishi:data:export', data);
  assert.equal((await save()).canceled, true);
  h.select(target);
  for (const [fault, error] of [['partial', /ENOSPC/], ['short', /校验/], ['publish', /EBUSY/]]) {
    h.fail(fault);
    await assert.rejects(save(), error);
    assert.deepEqual(await fs.readFile(target), old);
    assert.deepEqual(await fs.readdir(h.root), [path.basename(target)]);
  }
  h.fail('');
  await save();
  assert.equal(await fs.readFile(target, 'utf8'), JSON.stringify(data, null, 2));
});

void test('same-second backups never replace each other or an earlier backup', async t => {
  const h = await launch(t);
  const dir = path.join(h.root, 'persona 备份');
  await fs.mkdir(dir);
  const old = path.join(dir, 'persona-备份-2026-12-30-02-03-04.json');
  const bytes = Buffer.from(JSON.stringify(data));
  await fs.writeFile(old, bytes);
  const backup = events => h.call('qishi:data:backup', { ...data, events });
  for (const [fault, reason] of [['partial', /ENOSPC/], ['short', /校验/], ['publish', /EBUSY/]]) {
    h.fail(fault);
    await assert.rejects(backup([]), reason);
    assert.deepEqual(await fs.readFile(old), bytes);
    assert.deepEqual(await fs.readdir(dir), [path.basename(old)]);
  }
  h.fail('');
  const outputs = await Promise.all([backup([{ id: '一' }]), backup([{ id: '二' }])]);
  assert.equal(new Set([old, ...outputs.map(x => x.path)]).size, 3);
  for (const [index, file] of outputs.entries()) {
    assert.equal(JSON.parse(await fs.readFile(file.path, 'utf8')).events[0].id, ['一', '二'][index]);
  }
  assert.deepEqual(await fs.readFile(old), bytes);
  assert.equal((await fs.readdir(dir)).length, 3);
});
