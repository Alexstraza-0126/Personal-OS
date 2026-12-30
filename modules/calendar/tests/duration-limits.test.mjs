import assert from 'node:assert/strict';
import test from 'node:test';
import { parseQuickDuration, parseQuickEvent } from '../quick-parse.ts';

test('explicit short or long durations never select the default hour', () => {
  const parse = text => parseQuickEvent('明天上午10点写程序' + text, '2024-03-05');
  for (const token of ['0分钟', '3分钟', '4分钟', '481分钟', '9小时', '5.5分钟', '-20分钟', '0个小时', '-2个小时', '−2 个钟头', '0.0个小时', '零个小时']) {
    const event = parse(token);
    assert.match(event.error, /5 至 480/);
    assert.equal(event.endTime, undefined);
    assert.equal(event.matched.duration, token);
  }
  for (const [input, end] of [['5分钟', '10:05'], ['480分钟', '18:00'], ['30分钟', '10:30'], ['0.5个小时', '10:30'], ['2个小时', '12:00'], ['半小时', '10:30'], ['一个半小时', '11:30'], ['', '11:00']]) {
    const event = parse(input);
    assert.equal(event.endTime, end);
    assert.equal(event.title, '写程序');
  }
});

test('shared duration parsing keeps the planning bounds and the measure word', () => {
  assert.throws(() => parseQuickDuration('0个小时'), /1–1440/);
  assert.throws(() => parseQuickDuration('-2个小时'), /1–1440/);
  assert.equal(parseQuickDuration('0.5个小时'), 30);
  assert.equal(parseQuickDuration('2个小时'), 120);
  assert.equal(parseQuickDuration('9个小时'), 540);
});
