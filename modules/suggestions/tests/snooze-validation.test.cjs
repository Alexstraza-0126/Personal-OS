const assert = require('node:assert/strict');
const { snoozeIssue } = require('../snooze-validation.ts');
const expired = '2030-01-01T04:00:00.000Z';
const now = Date.parse('2030-01-01T02:00:00.000Z');
assert.match(snoozeIssue('', expired, now), /有效/);
assert.match(snoozeIssue('2030-01-01T10:00', expired, now), /晚于/);
assert.match(snoozeIssue('2030-01-01T12:00', expired, now), /早于/);
assert.equal(snoozeIssue('2030-01-01T11:59', expired, now), '');
assert.match(snoozeIssue('2030-01-01T11:59', expired, Date.parse(expired)), /到期/);

const boundary = Date.parse('2030-01-01T02:01:00Z');
assert.equal(snoozeIssue('2030-01-01T10:01', expired, boundary - 1), '');
assert.match(snoozeIssue('2030-01-01T10:01', expired, boundary), /晚于/);
assert.equal(snoozeIssue('2030-01-01T10:15', expired, boundary), '');
