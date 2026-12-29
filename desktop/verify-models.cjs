const { test } = require('node:test');

test('module models and the IPC index match the source tree', () => import('../docs/models/check.mjs'));
