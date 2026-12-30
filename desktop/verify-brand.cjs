const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
const root = require('../package.json');
const desktop = require('./package.json');
for (const manifest of [root, desktop]) {
  assert.equal(manifest.build.productName, 'persona');
  assert.equal(manifest.build.win.artifactName, 'persona-${version}-portable.${ext}');
  assert.equal(manifest.build.appId, 'cn.qishi.collaboration');
}
assert.equal(root.version, desktop.version);
assert.equal(read('public/favicon.svg'), read('desktop/icon.svg'));
const png = fs.readFileSync(path.join(__dirname, 'icon.png'));
assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [512, 512]);
assert.match(read('desktop/index.html'), /<title>persona<\/title>/);
assert.match(read('app/layout.tsx'), /title: 'persona · /);
assert.match(read('app/page.tsx'), /className="brand-name">persona<\/span>/);
assert.match(read('tooling/module-dev/index.html'), /<title>persona · 模块预览<\/title>/);
for (const file of ['app/page.tsx', 'desktop/main.cjs']) {
  assert.ok(read(file).includes('persona-周日历-${startDate}.ics'), file);
}

// Rendering the initial web response must not evaluate browser-only Home state.
const ts = require('typescript');
const React = require('react');
const { renderToString } = require('react-dom/server');
const { outputText } = ts.transpileModule(read('app/browser-content.tsx'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
});
const scope = { exports: {}, require };
require('node:vm').runInNewContext(outputText, scope);
function Workspace() { throw new Error('The workspace accessed browser state during SSR'); }
const shell = React.createElement(scope.exports.BrowserContent, null, React.createElement(Workspace));
assert.match(renderToString(shell), /正在打开 persona/);
