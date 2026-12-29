const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { load } = require('../tooling/module-dev/load-test-module.cjs');
const { ButlerRuntime } = load(path.resolve(__dirname, '../modules/assistant/butler/runtime.ts'));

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
