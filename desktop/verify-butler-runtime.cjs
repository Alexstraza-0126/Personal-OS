const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { ButlerRuntime } = load(path.resolve(__dirname, '../modules/assistant/butler/runtime.ts'));
const { routeButler } = load(path.resolve(__dirname, '../modules/assistant/butler/router.ts'));

const flush = () => new Promise(resolve => setImmediate(resolve));
const job = (id, ...dependsOn) => ({ id, role: 'tasks', goal: id, dependsOn });
const start = (goal, ...jobs) => ({ type: 'NEW', goal, jobs: jobs.length ? jobs : [job(goal)] });
const done = text => ({ type: 'result', text });
const question = text => ({ type: 'question', text });

function fixture(t, overrides = {}) {
  const views = [], routes = [], events = [], messages = [], calls = [], plans = [];
  const runtime = new ButlerRuntime({
    current: () => true,
    change: value => { views.splice(0, views.length, ...value); },
    message: value => messages.push(value),
    event: value => events.push(value),
    route: async input => {
      routes.push(input);
      return plans.shift();
    },
    execute: (input, sources) => new Promise(resolve => {
      calls.push({ ...input, sources, reply: (result, scope = {}) => resolve({ result, scope }) });
    }),
    transfer: async () => null, valid: async () => true, ...overrides,
  });
  t.after(() => runtime.dispose());
  const send = (text, ...actions) => {
    plans.push(actions);
    return runtime.send(text);
  };
  return { views, routes, events, messages, calls, runtime, send };
}

void test('independent roots overlap, dependent waits, unrelated notifications never change focus or enter the next prompt', async t => {
  const { send, views, calls, messages, routes } = fixture(t);
  await send('first', start('first', job('child', 'a', 'b'), job('a'), job('b')));
  assert.deepEqual(calls.map(c => c.goal), ['a', 'b']);
  await send('second', start('second'));
  const focused = views[0].runId;
  calls[1].reply(done('private-b'));
  await flush();
  assert.equal(calls.length, 3);
  calls[0].reply(done('private-a'));
  await flush();
  assert.deepEqual(Array.from(calls[3].sources, d => d.result.text), ['private-a', 'private-b']);
  calls[3].reply(done('private-child'));
  await flush();
  assert.equal(views[1].status, 'succeeded');
  assert.equal(views[0].status, 'running');
  assert.match(messages.at(-1).text, /private-child/);
  await send('hello', { type: 'CHAT', text: 'hi' });
  assert.equal(routes.at(-1).focusedRunId, focused);
  assert.doesNotMatch(JSON.stringify(routes.at(-1)), /private-/);
  assert.ok(messages.every(message => message.butler));
});

void test('answering one question does not abort siblings or broadcast the answer', async t => {
  const { send, views, calls, routes, events } = fixture(t);
  await send('both', start('both', job('a'), job('b')));
  calls[0].reply(question('费用是多少？'), { health: true });
  await flush();
  const { runId, questions } = views[0];
  const answer = { type: 'SUPPLEMENT', content: '三十元', runId, questionId: questions[0].questionId };
  await send('三十元', answer);
  assert.doesNotMatch(JSON.stringify(routes.at(-1)), /费用是多少/);
  assert.deepEqual([...calls[2].updates], ['三十元']);
  assert.equal(calls[1].updates.length, 0);
  assert.equal(calls[1].signal.aborted, false);
  await send('三十元', answer);
  assert.equal(calls.length, 3);
  calls[1].reply(done('b'));
  calls[2].reply(done('a'));
  await flush();
  assert.equal(views[0].status, 'succeeded');
  assert.equal(events.filter(event => event.type === 'INFO_RESPONSE').length, 1);
});

void test('pause, resume, modify and cancel invalidate late callbacks, including uncooperative executors', async t => {
  const { runtime, send, calls, views, messages } = fixture(t);
  await send('one', start('one'));
  const { runId } = views[0];
  runtime.control(runId, 'PAUSE');
  assert.ok(calls[0].signal.aborted);
  runtime.control(runId, 'RESUME');
  await send('改为明天', { type: 'MODIFY', runId, content: '改为明天' });
  assert.ok(calls[1].signal.aborted);
  assert.deepEqual([...calls[2].updates], ['改为明天']);
  runtime.control(runId, 'CANCEL');
  assert.equal(views[0].status, 'cancelled');
  runtime.control(runId, 'RESUME');
  for (const old of calls.slice(0, 3)) {
    old.onProgress('stale');
    old.reply(done('stale'));
  }
  calls[3].reply(done('current'));
  await flush();
  assert.equal(views[0].detail, 'current');
  assert.doesNotMatch(JSON.stringify(messages), /stale/);
});

void test('route decisions are serialized and a stale command cannot cancel a newer attempt or dispatch half a batch', async t => {
  let release;
  const decisions = [];
  const { runtime, views, calls } = fixture(t, {
    async route({ text, runs }) {
      decisions.push(text);
      if (text === 'a') return [start('a')];
      if (text === 'stop') return new Promise(resolve => {
        release = () => resolve([{ type: 'CANCEL', runId: runs[0].runId }, start('b')]);
      });
      return [{ type: 'CHAT', text: 'ok' }];
    },
  });
  await runtime.send('a');
  const previous = runtime.send('stop');
  const next = runtime.send('chat');
  await flush();
  assert.deepEqual(decisions, ['a', 'stop']);
  runtime.control(views[0].runId, 'PAUSE');
  runtime.control(views[0].runId, 'RESUME');
  release();
  await Promise.all([previous, next]);
  assert.deepEqual(decisions, ['a', 'stop', 'chat']);
  assert.equal(views.length, 1);
  assert.equal(calls.length, 2);
  assert.equal(views[0].status, 'running');
});

void test('a failed prerequisite skips its descendants and retry reuses completed siblings', async t => {
  const { runtime, send, calls, views } = fixture(t);
  await send('try', start('try', job('c', 'b'), job('b', 'a'), job('a'), job('d')));
  calls[0].reply({ type: 'error', text: 'fail' });
  calls[1].reply(done('d'));
  await flush();
  assert.equal(views[0].status, 'failed');
  runtime.control(views[0].runId, 'RESUME');
  for (const goal of ['a', 'b', 'c']) {
    assert.equal(calls.at(-1).goal, goal);
    calls.at(-1).reply(done(goal));
    await flush();
  }
  assert.equal(calls.length, 5);
  assert.equal(views[0].status, 'succeeded');
});

void test('two cross requests cannot form a dependency cycle and repeated denials are bounded', async t => {
  const { send, calls, views } = fixture(t, {
    transfer: async ({ job }) => ({ reuseId: job.id === 'a' ? 'b' : 'a' }),
  });
  await send('cross', start('cross', job('a'), job('b')));
  calls.forEach(call => call.reply({ type: 'denied', tool: 'calendar_query' }));
  await flush();
  assert.equal(views[0].status, 'failed');
  assert.equal(calls.length, 2);
});

void test('missing facts can reuse a parallel sibling without re-running it', async t => {
  const { send, calls, views } = fixture(t, { transfer: async () => ({ reuseId: 'b' }) });
  await send('both', start('both', job('a'), job('b')));
  calls[0].reply({ ...question('需要日期'), needsLookup: true });
  await flush();
  assert.equal(calls.length, 2);
  calls[1].reply(done('周日'));
  await flush();
  assert.equal(calls[2].sources[0].result.text, '周日');
  calls[2].reply(done('ok'));
  await flush();
  assert.equal(views[0].status, 'succeeded');
});

void test('global execution limit, disposal, and no stale UI after profile switch', async t => {
  const { runtime, send, calls, messages } = fixture(t);
  await send('six', start('six', ...['a', 'b', 'c', 'd', 'e', 'f'].map(id => job(id))));
  assert.equal(calls.length, 4);
  calls[0].reply(done('a'));
  await flush();
  assert.equal(calls.length, 5);
  runtime.dispose();
  calls.slice(1).forEach(call => { assert.ok(call.signal.aborted); call.reply(done('late')); });
  await flush();
  assert.equal(messages.length, 1);
  assert.equal(calls.length, 5);
});

void test('proposals require an explicit handoff, a live scope and one successful host claim', async t => {
  let valid = false, staged = 0;
  const { runtime, send, calls, views } = fixture(t, { valid: async () => valid });
  await send('one', start('one'));
  const { runId } = views[0];
  calls[0].reply({ ...done('preview'), proposal: { status: 'proposal' } });
  await flush();
  assert.ok(views[0].hasProposal);
  const stage = async () => { staged++; };
  assert.equal(await runtime.offerProposal(runId, stage), false);
  valid = true;
  await assert.rejects(runtime.offerProposal(runId, async () => { throw Error('host refused'); }));
  await Promise.all([runtime.offerProposal(runId, stage), runtime.offerProposal(runId, stage)]);
  assert.equal(staged, 1);
  assert.equal(views[0].hasProposal, false);
});

const draft = id => ({ ...done(id), proposal: { status: 'proposal', id } });

void test('one explicit cleanup releases a slot after all 16 proposals lose authorization', async t => {
  let revision = 'before';
  const { runtime, send, calls, views, messages } = fixture(t, { valid: async scope => scope.revision === revision });
  for (let i = 0; i < 16; i++) {
    await send('plan' + i, start('plan' + i, { ...job('plan'), role: 'planning' }));
    calls[i].reply(draft('draft' + i), { revision });
    await flush();
  }
  revision = 'after';
  for (const { runId } of views) {
    assert.equal(await runtime.offerProposal(runId, async () => assert.fail('cannot stage revoked proposal')), false);
    runtime.control(runId, 'CANCEL');
  }
  await send('next', start('next'));
  assert.equal(calls.length, 16);
  assert.equal(views.filter(run => run.hasProposal).length, 16);
  assert.match(messages.at(-1).text, /清理失效草案/);
  const { runId, detail } = views[0];
  assert.equal(await runtime.clearInvalidProposals(runId), 1);
  assert.equal(await runtime.clearInvalidProposals(runId), 0);
  assert.equal(views[0].status, 'succeeded');
  assert.equal(views[0].detail, detail);
  assert.equal(views.filter(run => run.hasProposal).length, 15);
  await send('next', start('next'));
  assert.equal(calls.length, 17);
  assert.equal(views.length, 16);
  assert.equal(views[0].goal, 'next');
  assert.ok(!views.some(run => run.runId === runId));
});

void test('cleanup preserves valid siblings, does nothing on a failed check and tolerates double clicks', async t => {
  let offline = true;
  const { runtime, send, calls, views } = fixture(t, {
    async valid(scope) {
      if (offline && scope.health) throw Error('offline');
      return !scope.revision;
    },
  });
  await send('both', start('both', job('old'), job('live')));
  calls[0].reply(draft('old'), { revision: 'revoked' });
  calls[1].reply(draft('live'), { health: true });
  await flush();
  const { runId } = views[0];
  const clear = () => runtime.clearInvalidProposals(runId);
  await assert.rejects(clear(), /offline/);
  assert.ok(views[0].hasProposal);
  offline = false;
  assert.deepEqual((await Promise.all([clear(), clear()])).sort((a, b) => a - b), [0, 1]);
  assert.ok(views[0].hasProposal);
  assert.equal(await clear(), 0);
  const staged = [];
  assert.equal(await runtime.offerProposal(runId, async p => { staged.push(p.id); }), true);
  assert.deepEqual(staged, ['live']);
  assert.equal(views[0].hasProposal, false);
});

void test('late cleanup cannot remove a replacement proposal or a handoff awaiting the host', async t => {
  let finishCheck, finishStage, authorized = true;
  const { runtime, send, calls, views } = fixture(t, {
    valid: scope => scope.revision ? new Promise(resolve => { finishCheck = resolve; }) : Promise.resolve(authorized),
  });
  await send('one', start('one'));
  const { runId } = views[0];
  calls[0].reply(draft('first'), { revision: 'old' });
  await flush();
  const late = runtime.clearInvalidProposals(runId);
  await send('change', { type: 'MODIFY', content: 'change', runId });
  calls[1].reply(draft('new'));
  await flush();
  finishCheck(false);
  assert.equal(await late, 0);
  const handoff = runtime.offerProposal(runId, () => new Promise((resolve, reject) => {
    finishStage = () => reject(Error('host refused'));
  }));
  await flush();
  authorized = false;
  assert.equal(await runtime.clearInvalidProposals(runId), 0);
  runtime.control(runId, 'QUERY');
  assert.ok(views[0].hasProposal, 'an in-flight handoff must continue to reserve its slot');
  authorized = true;
  assert.equal(await runtime.offerProposal(runId, async () => assert.fail('already staging')), false);
  finishStage();
  await assert.rejects(handoff, /host refused/);
  assert.equal(await runtime.offerProposal(runId, async p => assert.equal(p.id, 'new')), true);
});

void test('knowledge answers in one message keep separate evidence numbers and citation locators', async t => {
  const { send, calls, views } = fixture(t);
  await send('docs', start('docs', job('a'), job('b')));
  for (const [index, call] of calls.entries()) {
    const text = '来源[E1]';
    call.reply({ ...done(text), knowledge: { text, citations: [{ id: 'E1', citationId: String(index) }] } });
  }
  await flush();
  assert.equal(views[0].detail, '来源[E1]\n来源[E2]');
  assert.deepEqual(Array.from(views[0].citations, c => c.id + c.citationId), ['E10', 'E21']);
});

void test('a later modification and follow-up retain ordered user corrections without replaying results', async t => {
  const { send, views, calls } = fixture(t);
  await send('date', start('date'));
  calls[0].reply(question('哪天？'));
  await flush();
  const { runId, questions } = views[0];
  await send('周一', { type: 'SUPPLEMENT', runId, questionId: questions[0].questionId, content: '周一' });
  await send('改到周二', { type: 'MODIFY', runId, content: '改到周二' });
  calls[2].reply(done('private'));
  await flush();
  await send('当天下午呢', { type: 'FOLLOW_UP', runId, content: '当天下午呢' });
  assert.deepEqual([...calls[3].updates], ['周一', '改到周二', '当天下午呢']);
  assert.equal(calls[3].sources.length, 0);
  assert.notEqual(views[0].runId, runId);
});

void test('runtime marks sensitive questions redacted so bare duration replies clarify instead of misrouting', async t => {
  const modelCalls = [];
  const nextActions = [];
  const { runtime, views, calls, messages } = fixture(t, {
    route: (input, signal) => routeButler(input, async messagesArg => {
      modelCalls.push(messagesArg[1].content);
      return { content: JSON.stringify({ actions: nextActions.shift() }), calls: [] };
    }, signal),
  });
  nextActions.push(
    [start('制定训练计划', { id: 'fit', role: 'health', goal: '制定训练计划', dependsOn: [] })],
    [start('排作业时间', { id: 'hw', role: 'planning', goal: '排作业时间', dependsOn: [] })],
  );
  await runtime.send('帮我制定训练计划');
  await runtime.send('帮我排作业时间');
  const fitRunId = views.find(v => v.goal === '制定训练计划').runId;
  const hwRunId = views.find(v => v.goal === '排作业时间').runId;
  calls[0].reply(question('每次训练几个小时？'), { health: true });
  calls[1].reply(question('作业需要几个小时？'));
  await flush();
  // Local UI keeps full question text on the sensitive run.
  assert.equal(views.find(v => v.runId === fitRunId).questions[0].text, '每次训练几个小时？');

  const countBefore = modelCalls.length;
  await runtime.send('两个小时');
  assert.equal(modelCalls.length, countBefore, 'ambiguous reply with redacted sensitive question must not call model');
  assert.equal(calls.length, 2, 'neither run should be misrouted');
  const clarifyText = messages.at(-1).text;
  assert.match(clarifyText, /你想回复哪一项？/);
  assert.match(clarifyText, /制定训练计划.*待用户补充信息/);
  assert.doesNotMatch(clarifyText, /每次训练几个小时/);

  const fitQuestionId = views.find(v => v.runId === fitRunId).questions[0].questionId;
  nextActions.push([{ type: 'SUPPLEMENT', runId: fitRunId, questionId: fitQuestionId, content: '两个小时' }]);
  await runtime.send('两个小时', fitRunId);
  assert.equal(modelCalls.length, countBefore + 1);
  assert.doesNotMatch(modelCalls.at(-1), /每次训练几个小时/);
  assert.doesNotMatch(modelCalls.at(-1), /"redacted"/);
  assert.equal(calls.length, 3);
  assert.deepEqual([...calls[2].updates], ['两个小时']);
  assert.equal(views.find(v => v.runId === hwRunId).status, 'waiting');
});

function loadPanel(overrides = {}) {
  const filename = path.resolve(__dirname, '../modules/assistant/butler/panel.tsx');
  const loaded = { exports: {} };
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInThisContext(`(function(exports, require, module) {\n${source}\n})`, { filename })(loaded.exports, name => {
    if (Object.hasOwn(overrides, name)) return overrides[name];
    if (name.endsWith('.css')) return {};
    if (name === '../knowledge-chat') return { AnswerSources: () => null };
    return require(name);
  }, loaded);
  return loaded.exports;
}

function createPanelHarness() {
  const stores = new Map();
  let currentPath = '';
  let hookIndex = 0;
  let idSerial = 0;
  const Fragment = Symbol('Fragment');
  const fakeReact = {
    useState(initial) {
      const store = stores.get(currentPath);
      const index = hookIndex++;
      if (!(index in store)) store[index] = typeof initial === 'function' ? initial() : initial;
      const setState = next => {
        store[index] = typeof next === 'function' ? next(store[index]) : next;
      };
      return [store[index], setState];
    },
    useId() {
      const store = stores.get(currentPath);
      const index = hookIndex++;
      if (!(index in store)) store[index] = 'id-' + ++idSerial;
      return store[index];
    },
  };
  const makeNode = (type, props, key) => ({ type, props: props ?? {}, key });
  const fakeJsx = { jsx: makeNode, jsxs: makeNode, Fragment };
  const icon = () => null;
  const { ButlerPanel } = loadPanel({
    react: fakeReact,
    'react/jsx-runtime': fakeJsx,
    'lucide-react': { ChevronDown: icon, Reply: icon, Workflow: icon, X: icon },
  });
  function resolve(node, prefix) {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') return node;
    if (Array.isArray(node)) return node.map((child, idx) => resolve(child, prefix + '.' + idx));
    if (typeof node.type === 'function') {
      const instanceKey = prefix + '/' + (node.type.name || 'fn') + ':' + (node.key ?? '');
      if (!stores.has(instanceKey)) stores.set(instanceKey, []);
      const prevPath = currentPath;
      const prevIndex = hookIndex;
      currentPath = instanceKey;
      hookIndex = 0;
      const rendered = node.type(node.props);
      currentPath = prevPath;
      hookIndex = prevIndex;
      return resolve(rendered, instanceKey);
    }
    return { ...node, props: { ...node.props, children: resolve(node.props.children, prefix + '/' + String(node.type)) } };
  }
  function collect(node, predicate, out = []) {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      for (const item of node) collect(item, predicate, out);
      return out;
    }
    if (predicate(node)) out.push(node);
    collect(node.props?.children, predicate, out);
    return out;
  }
  function textOf(node) {
    if (node == null || typeof node === 'boolean') return '';
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(textOf).join('');
    return textOf(node.props?.children);
  }
  return {
    render: props => resolve(makeNode(ButlerPanel, props, 'root'), 'root'),
    findAll: (tree, predicate) => collect(tree, predicate),
    textOf,
  };
}

void test('MODIFY racing with in-flight offerProposal is blocked in both orderings and post-stage disposal is respected', async t => {
  let releaseRoute, finishStage, active = true;
  const stagedIds = [];
  const { runtime, send, views, calls, messages } = fixture(t, {
    current: () => active,
    async route(input) {
      if (input.text === '改到明天下午') {
        return new Promise(resolve => {
          releaseRoute = () => resolve([{ type: 'MODIFY', runId: input.runs[0].runId, content: '改到明天下午' }]);
        });
      }
      if (input.text === '改到后天') {
        return [{ type: 'MODIFY', runId: input.runs[0].runId, content: '改到后天' }];
      }
      return [start(input.text, { ...job('plan'), role: 'planning' })];
    },
  });

  // Case A: MODIFY route starts before offerProposal claims job.staging.
  await runtime.send('plan1');
  const runId1 = views[0].runId;
  calls[0].reply(draft('p1'));
  await flush();
  assert.equal(views[0].status, 'succeeded');
  assert.equal(views[0].hasProposal, true);

  const pendingModify = runtime.send('改到明天下午');
  await flush();
  const handoff1 = runtime.offerProposal(runId1, proposal => new Promise(resolve => {
    stagedIds.push(proposal.id);
    finishStage = resolve;
  }));
  await flush();
  releaseRoute();
  await pendingModify;
  assert.equal(messages.at(-1).text, '任务状态已变化，请核对任务后再回复。');
  assert.equal(calls.length, 1);
  assert.equal(views[0].status, 'succeeded');
  assert.equal(views[0].hasProposal, true);
  finishStage();
  assert.equal(await handoff1, true);
  assert.deepEqual(stagedIds, ['p1']);
  assert.equal(views[0].hasProposal, false);

  // Case B: MODIFY starts after offerProposal already entered job.staging (before.revision === after.revision).
  await runtime.send('plan2');
  const runId2 = views[0].runId;
  calls[1].reply(draft('p2'));
  await flush();
  const handoff2 = runtime.offerProposal(runId2, proposal => new Promise(resolve => {
    stagedIds.push(proposal.id);
    finishStage = resolve;
  }));
  await flush();
  await runtime.send('改到后天');
  assert.equal(messages.at(-1).text, '任务状态已变化，请核对任务后再回复。');
  assert.equal(calls.length, 2);
  assert.equal(views[0].status, 'succeeded');
  assert.equal(views[0].hasProposal, true);
  finishStage();
  assert.equal(await handoff2, true);
  assert.deepEqual(stagedIds, ['p1', 'p2']);
  assert.equal(views[0].hasProposal, false);

  // Case C: Profile switches away (current() === false) while stage() is in flight.
  await send('plan3', start('plan3', { ...job('plan'), role: 'planning' }));
  const runId3 = views[0].runId;
  calls[2].reply(draft('p3'));
  await flush();
  const handoff3 = runtime.offerProposal(runId3, () => new Promise(resolve => {
    finishStage = resolve;
  }));
  await flush();
  const beforeSwitch = views[0].hasProposal;
  active = false;
  finishStage();
  assert.equal(await handoff3, false);
  assert.equal(beforeSwitch, true);
  assert.equal(views[0].hasProposal, true);
});

void test('stale MODIFY inference completing after a job succeeds, asks a question, or fails cannot destroy run state', async t => {
  let releaseRoute;
  const { runtime, views, calls, messages } = fixture(t, {
    async route(input) {
      if (input.text.startsWith('改')) {
        return new Promise(resolve => {
          releaseRoute = () => resolve([{ type: 'MODIFY', runId: input.runs[0].runId, content: input.text }]);
        });
      }
      if (input.text === 'pair') return [start('pair', job('a'), job('b'))];
      return [start(input.text, { ...job('plan'), role: 'planning' })];
    },
  });

  // Case A: Single running job completes with a proposal during MODIFY route().
  await runtime.send('single');
  const runId1 = views[0].runId;
  const staleModify1 = runtime.send('改到明天下午');
  await flush();
  calls[0].reply(draft('completed'));
  await flush();
  assert.equal(views[0].status, 'succeeded');
  assert.equal(views[0].hasProposal, true);
  releaseRoute();
  await staleModify1;
  assert.equal(messages.at(-1).text, '任务状态已变化，请核对任务后再回复。');
  assert.equal(calls.length, 1);
  assert.equal(views[0].status, 'succeeded');
  assert.equal(views[0].hasProposal, true);
  let stagedId;
  assert.equal(await runtime.offerProposal(runId1, async proposal => { stagedId = proposal.id; }), true);
  assert.equal(stagedId, 'completed');

  // Case B: Sibling asks a question or reaches terminal state while run.status remains running.
  await runtime.send('pair');
  assert.equal(views[0].status, 'running');
  const staleModify2 = runtime.send('改需求一');
  await flush();
  calls[1].reply(question('需要多长时间？'));
  await flush();
  assert.equal(views[0].status, 'running');
  assert.equal(views[0].questions.length, 1);
  releaseRoute();
  await staleModify2;
  assert.equal(messages.at(-1).text, '任务状态已变化，请核对任务后再回复。');
  assert.equal(calls.length, 3);
  assert.equal(calls[2].signal.aborted, false);
  assert.equal(views[0].questions.length, 1);

  const staleModify3 = runtime.send('改需求二');
  await flush();
  calls[2].reply(done('b-finished'));
  await flush();
  releaseRoute();
  await staleModify3;
  assert.equal(messages.at(-1).text, '任务状态已变化，请核对任务后再回复。');
  assert.equal(calls.length, 3);
  assert.equal(views[0].status, 'waiting');

  // Case C: Running job fails during MODIFY route().
  await runtime.send('will-fail');
  const staleModify4 = runtime.send('改需求三');
  await flush();
  calls[3].reply({ type: 'error', text: 'boom' });
  await flush();
  assert.equal(views[0].status, 'failed');
  releaseRoute();
  await staleModify4;
  assert.equal(messages.at(-1).text, '任务状态已变化，请核对任务后再回复。');
  assert.equal(calls.length, 4);
  assert.equal(views[0].status, 'failed');
  assert.equal(views[0].detail, 'boom');
});

void test('job.progress is preserved while waiting on a helper and cleared when the job resumes or completes', async t => {
  const { send, views, calls } = fixture(t, {
    transfer: async () => ({ role: 'review', goal: '补查记录' }),
  });
  await send('main', start('main', job('main')));
  calls[0].reply({ ...question('缺少历史数据'), needsLookup: true });
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].goal, '补查记录');
  assert.equal(views[0].detail, '等待管家补充查询结果');

  calls[1].reply(done('helper-data'));
  await flush();
  assert.equal(calls.length, 3);
  assert.doesNotMatch(views[0].detail, /等待管家补充查询结果/);
  assert.match(views[0].detail, /helper-data/);

  calls[2].onProgress('正在整理方案');
  assert.match(views[0].detail, /正在整理方案/);
  calls[2].reply(done('final-plan'));
  await flush();
  assert.equal(views[0].status, 'succeeded');
  assert.doesNotMatch(views[0].detail, /等待管家补充查询结果|正在整理方案/);
  assert.match(views[0].detail, /final-plan/);
});

void test('ButlerPanel forwards disabled to RunRow and target actions and clears stale cleanup feedback on revision bump', async t => {
  const { ButlerPanel } = loadPanel();
  const sampleRuns = [
    { runId: 'r1', revision: 1, goal: '运行任务', status: 'running', jobs: [{ id: 'a', role: 'tasks', status: 'running' }], questions: [], detail: '', hasProposal: false },
    { runId: 'r2', revision: 1, goal: '暂停任务', status: 'paused', jobs: [{ id: 'a', role: 'tasks', status: 'paused' }], questions: [], detail: '', hasProposal: false },
    { runId: 'r3', revision: 1, goal: '失败任务', status: 'failed', jobs: [{ id: 'a', role: 'tasks', status: 'failed' }], questions: [], detail: 'err', hasProposal: false },
    { runId: 'r4', revision: 1, goal: '完成任务', status: 'succeeded', jobs: [{ id: 'a', role: 'planning', status: 'succeeded' }], questions: [], detail: 'ok', hasProposal: true },
  ];
  const baseProps = {
    enabled: true, busy: false, runs: sampleRuns, targetId: 'r1',
    onToggle: () => {}, onTarget: () => {}, onControl: () => {}, onProposal: () => {},
    onClearInvalid: async () => 0,
  };
  const buttonTags = html => [...html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)].map(match => match[0]);
  const disabledHtml = renderToStaticMarkup(React.createElement(ButlerPanel, { ...baseProps, disabled: true }));
  const enabledHtml = renderToStaticMarkup(React.createElement(ButlerPanel, { ...baseProps, disabled: false }));
  const expectedDisabledLabels = [
    '退出管家模式',
    '回复任务 运行任务', '暂停任务 运行任务', '取消任务 运行任务',
    '回复任务 暂停任务', '继续任务 暂停任务', '取消任务 暂停任务',
    '重试任务 失败任务',
    '追问任务 完成任务', '查看排程草案 完成任务', '清理失效草案 完成任务',
  ];
  for (const label of expectedDisabledLabels) {
    const tag = buttonTags(disabledHtml).find(item => item.includes(`aria-label="${label}"`));
    assert.ok(tag, `missing button ${label}`);
    assert.match(tag, /\bdisabled=""/, `${label} must be disabled when panel disabled=true`);
    const enabledTag = buttonTags(enabledHtml).find(item => item.includes(`aria-label="${label}"`));
    assert.doesNotMatch(enabledTag, /\bdisabled=/, `${label} must be enabled when panel disabled=false`);
  }
  const cancelTargetDisabled = buttonTags(disabledHtml).find(item => item.includes('>取消指定<'));
  assert.ok(cancelTargetDisabled);
  assert.match(cancelTargetDisabled, /\bdisabled=""/, '取消指定 must be disabled when panel disabled=true');
  const cancelTargetEnabled = buttonTags(enabledHtml).find(item => item.includes('>取消指定<'));
  assert.doesNotMatch(cancelTargetEnabled, /\bdisabled=/, '取消指定 must be enabled when panel disabled=false');
  const summaryButtons = buttonTags(disabledHtml).filter(item => item.includes('class="butler-summary"'));
  assert.ok(summaryButtons.length >= 2);
  for (const summary of summaryButtons) {
    assert.doesNotMatch(summary, /\bdisabled=/, 'expand/collapse summary buttons stay usable when disabled=true');
  }

  // Stateful RunRow + real ButlerRuntime: offerProposal bumps revision and clears stale cleanup note.
  const harness = createPanelHarness();
  let allowFirst = true;
  let releaseValid;
  const { runtime, send, views, calls } = fixture(t, {
    valid: scope => {
      if (scope.revision === 'pause-check') return new Promise(resolve => { releaseValid = resolve; });
      return Promise.resolve(scope.revision === 'revoked' ? allowFirst : true);
    },
  });
  await send('plan-valid', start('plan-valid', { ...job('p'), role: 'planning' }));
  calls[0].reply(draft('valid-1'), { revision: 'pause-check' });
  await flush();
  const renderPanel = (disabled = false) => harness.render({
    enabled: true, disabled, busy: false, runs: [...views],
    onToggle: () => {}, onTarget: () => {},
    onControl: (id, action) => runtime.control(id, action),
    onProposal: id => { void runtime.offerProposal(id, async () => {}); },
    onClearInvalid: id => runtime.clearInvalidProposals(id),
  });
  let tree = renderPanel();
  const clearBtn1 = harness.findAll(tree, n => n.type === 'button' && n.props['aria-label'] === '清理失效草案 plan-valid')[0];
  const pendingClear = clearBtn1.props.onClick();
  tree = renderPanel();
  const busyProposalBtn = harness.findAll(tree, n => n.type === 'button' && n.props['aria-label'] === '查看排程草案 plan-valid')[0];
  const busyClearBtn = harness.findAll(tree, n => n.type === 'button' && n.props['aria-label'] === '清理失效草案 plan-valid')[0];
  assert.equal(busyProposalBtn.props.disabled, true);
  assert.equal(busyClearBtn.props.disabled, true);
  releaseValid(true);
  await pendingClear;
  tree = renderPanel();
  let outputs = harness.findAll(tree, n => n.type === 'output' && n.props.className === 'butler-note');
  assert.deepEqual(outputs.map(harness.textOf), ['没有可清理的失效草案。']);

  const offer1 = runtime.offerProposal(views[0].runId, async () => {});
  await flush();
  releaseValid(true);
  assert.equal(await offer1, true);
  assert.equal(views[0].hasProposal, false);
  tree = renderPanel();
  outputs = harness.findAll(tree, n => n.type === 'output' && n.props.className === 'butler-note');
  assert.deepEqual(outputs.map(harness.textOf), []);

  // Partial cleanup (count > 0) keeps its result note across its own revision bump, then clears on offerProposal.
  await send('plan-mixed', start('plan-mixed', { ...job('bad'), role: 'planning' }, { ...job('good'), role: 'planning' }));
  calls[1].reply(draft('bad-1'), { revision: 'revoked' });
  calls[2].reply(draft('good-1'));
  await flush();
  allowFirst = false;
  tree = renderPanel();
  const clearBtn2 = harness.findAll(tree, n => n.type === 'button' && n.props['aria-label'] === '清理失效草案 plan-mixed')[0];
  await clearBtn2.props.onClick();
  tree = renderPanel();
  outputs = harness.findAll(tree, n => n.type === 'output' && n.props.className === 'butler-note');
  assert.deepEqual(outputs.map(harness.textOf), ['已清理 1 份失效草案。']);
  assert.equal(views[0].hasProposal, true);

  assert.equal(await runtime.offerProposal(views[0].runId, async () => {}), true);
  assert.equal(views[0].hasProposal, false);
  tree = renderPanel();
  outputs = harness.findAll(tree, n => n.type === 'output' && n.props.className === 'butler-note');
  assert.deepEqual(outputs.map(harness.textOf), []);
});

void test('proposal-basis drift passes each proposal to valid() and reclaims 16-run slots while preserving transient retry semantics', async t => {
  let calendarRevision = 7;
  let offline = false;
  const checked = [];
  const { runtime, send, calls, views, messages } = fixture(t, {
    async valid(scope, proposal) {
      checked.push({ scope, proposal });
      if (offline) throw Error('calendar read unavailable');
      if (proposal && proposal.basis.expectedRevision !== calendarRevision) return false;
      return true;
    },
  });
  const planningDraft = id => ({
    ...done(id),
    proposal: { status: 'proposal', id, input: { actions: [], taskId: null, expectedRevision: 7 }, basis: { expectedRevision: 7, taskId: null, taskRevision: null } },
  });
  for (let i = 0; i < 16; i++) {
    await send('plan' + i, start('plan' + i, { ...job('plan'), role: 'planning' }));
    calls[i].reply(planningDraft('draft' + i), {});
    await flush();
  }
  assert.equal(await runtime.clearInvalidProposals(views[0].runId), 0);
  assert.ok(checked.at(-1).proposal, 'clearInvalidProposals must forward the pending proposal to valid()');
  calendarRevision = 8;
  const { runId } = views[0];
  assert.equal(await runtime.offerProposal(runId, async () => assert.fail('cannot stage stale calendar proposal')), false);
  assert.equal(checked.at(-1).proposal?.id, 'draft15');
  await send('next', start('next'));
  assert.equal(calls.length, 16);
  assert.equal(views.filter(run => run.hasProposal).length, 16);
  assert.match(messages.at(-1).text, /清理失效草案/);
  offline = true;
  await assert.rejects(runtime.clearInvalidProposals(runId), /calendar read unavailable/);
  assert.equal(views.filter(run => run.hasProposal).length, 16);
  offline = false;
  assert.equal(await runtime.clearInvalidProposals(runId), 1);
  assert.equal(views.filter(run => run.hasProposal).length, 15);
  await send('next', start('next'));
  assert.equal(calls.length, 17);
  assert.equal(views.length, 16);
  assert.equal(views[0].goal, 'next');
  assert.ok(!views.some(run => run.runId === runId));
});

void test('clearInvalidProposals uses proposal-level validation to drop only stale sibling proposals', async t => {
  const revisions = { t1: 1, t2: 1 };
  const { runtime, send, calls, views } = fixture(t, {
    async valid(_scope, proposal) {
      if (!proposal) return true;
      return revisions[proposal.basis.taskId] === proposal.basis.taskRevision;
    },
  });
  const taskDraft = (id, taskId, taskRevision) => ({
    ...done(id),
    proposal: { status: 'proposal', id, input: { actions: [], taskId, expectedRevision: 7 }, basis: { expectedRevision: 7, taskId, taskRevision } },
  });
  await send('pair', start('pair', job('a'), job('b')));
  calls[0].reply(taskDraft('p1', 't1', 1), {});
  calls[1].reply(taskDraft('p2', 't2', 1), {});
  await flush();
  const { runId } = views[0];
  revisions.t1 = 2;
  assert.equal(await runtime.clearInvalidProposals(runId), 1);
  assert.equal(views[0].hasProposal, true);
  const staged = [];
  assert.equal(await runtime.offerProposal(runId, async proposal => { staged.push(proposal.id); }), true);
  assert.deepEqual(staged, ['p2']);
  assert.equal(views[0].hasProposal, false);
});
