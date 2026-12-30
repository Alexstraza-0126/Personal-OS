const { usageLabel } = require('../usage-label.ts');
const assert = require('node:assert/strict');
const record = { category: 'interaction_preference', enabled: true };
assert.match(usageLabel(record, true), /普通聊天和模型解读.*固定提示/);
assert.match(usageLabel(record, false), /总开关已关闭/);
assert.match(usageLabel({ ...record, enabled: false }, true), /此条已禁用/);
assert.match(usageLabel({ category: 'task_preference' }, true), /不会自动改写/);
