const assert = require('node:assert/strict');
const test = require('node:test');
const ts = require('typescript');
const src = require('node:fs').readFileSync(require.resolve('../app/page.tsx'), 'utf8');
const fn = src.slice(src.indexOf('const saveScheduleFile ='), src.indexOf('const importScheduleFile ='));
for (const [mode, port] of [['导出兼容日程', 'exportData'], ['兼容格式备份', 'backupData']]) {
  test(mode, async () => {
    const notices = [];
    let response;
    const scope = {
      Error, makeBackup: () => ({}), tools: { refresh: async () => ({ values: {} }) },
      showNotice: message => notices.push(message),
      window: { qishiDesktop: { [port]: async () => {
        if (response instanceof Error) throw response;
        return response;
      } } },
    };
    const save = require('node:vm').runInNewContext(ts.transpile(fn, { target: ts.ScriptTarget.ES2022 }) + '\nsaveScheduleFile', scope);
    response = { ok: false, canceled: true };
    await save(mode);
    assert.deepEqual(notices, []);
    response = new Error('日程文件过大');
    await save(mode);
    assert.match(notices.pop(), /日程文件过大.*再次点击/);
    response = { ok: true };
    await save(mode);
    assert.match(notices.pop(), /已备份|导出成功/);
    scope.tools.refresh = async () => { throw Error('读取失败'); };
    await save(mode);
    assert.match(notices.pop(), /读取失败/);
  });
}
