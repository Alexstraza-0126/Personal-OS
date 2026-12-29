const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const assert = require('node:assert/strict');
const refs = [];
let cursor = 0;
let effects = [];
const scope = { exports: {}, ResizeObserver: class { observe() {} disconnect() {} }, require: (name) => name === 'react' ? {
  useState(value) {
    const index = cursor++;
    const state = refs[index] ??= { current: value };
    return [state.current, next => { state.current = next; }];
  },
  useRef(value) { const index = cursor++; return refs[index] || (refs[index] = { current: value }); },
  useLayoutEffect(fn) { effects.push(fn); },
} : { jsxs: (_tag, props) => ({ props }), jsx: (_tag, props) => ({ props }) } };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(require('node:path').join(__dirname, '../modules/assistant/chat-log.tsx'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText, scope);
const node = { scrollTop: 0, scrollHeight: 2000, clientHeight: 400 };
function render(count, lastRole = 'assistant') {
  cursor = 0; effects = [];
  const element = scope.exports.ChatLog({ count, lastRole, busy: false, children: null });
  element.props.ref.current = node;
  effects.forEach((effect) => effect());
  return element.props;
}
let props = render(20);
assert.equal(node.scrollTop, 2000, 'open at newest message');
node.scrollTop = 300;
props.onScroll({ currentTarget: node });
node.scrollHeight = 2200;
props = render(21);
assert.equal(node.scrollTop, 300, 'preserve history reading position');
props = render(22, 'user');
assert.equal(node.scrollTop, 2200, 'own message returns to bottom');
node.scrollHeight = 2500;
render(23);
assert.equal(node.scrollTop, 2500, 'follow next reply');
console.log('PASS: open at bottom, preserve historical scroll, follow own message and new replies');

node.scrollTop = 100;
props.onScroll({ currentTarget: node });
render(24);
const jump = render(24).children.at(-1);
assert.equal(node.scrollTop, 100);
let focused = false;
node.focus = () => { focused = true; };
jump.props.onClick();
assert.equal(focused, true);
assert.equal(node.scrollTop, node.scrollHeight);
assert.equal(render(24).children.at(-1), false);
