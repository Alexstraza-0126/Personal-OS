import assert from 'node:assert/strict';
import test from 'node:test';
import { weekIcs } from '../week-ics.ts';

test('calendar omits absences and notes, preserves dates and stable distinct UIDs', () => {
  const event = { id: 'a', title: '报告,\n第二行;' + '课程'.repeat(30), note: '私人备注',
    date: '2030-01-01', startTime: '23:00', endDate: '2030-01-02', endTime: '01:00' };
  const present = { ...event, courseId: 'course', id: 'slot', title: '上课', absent: false };
  const input = { events: [event, { ...event, id: 'b' }], courses: [present, { ...present, absent: true, title: '请假课程' }] };
  const rooms = [{ id: 'course', location: 'A,203' }];
  const result = weekIcs(input, rooms, 1);
  const body = result.content.replace(/\r\n /g, '');
  assert.equal(result.count, 3);
  assert.ok(body.includes('PRODID:-//persona//Weekly Calendar//ZH\r\n'));
  assert.ok(body.includes('UID:event-a@xike.local\r\n'));
  assert.ok(body.includes('UID:class-slot@xike.local\r\n'));
  assert.doesNotMatch(body, /请假课程|私人备注/);
  assert.ok(body.includes('DTSTART:20300101T150000Z\r\nDTEND:20300101T170000Z'));
  assert.ok(body.includes('LOCATION:A\\,203'));
  assert.ok(body.includes('SUMMARY:报告\\,\\n第二行\\;'));
  const ids = value => value.match(/^UID:.*$/gm);
  assert.equal(new Set(ids(body)).size, 3);
  assert.deepEqual(ids(body), ids(weekIcs(input, rooms, 5000).content));
  assert.ok(result.content.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
});
