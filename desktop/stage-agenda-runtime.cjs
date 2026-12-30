const fs = require('node:fs');
const path = require('node:path');

const runtimeFiles = [
  'modules/calendar/domain.mjs', 'modules/calendar/course-metadata.mjs',
  'modules/calendar/import/domain.mjs', 'modules/tasks/domain.mjs',
  'application/workflows/main/agenda-owner.cjs',
  'modules/focus-review/main.cjs', 'modules/fitness/main.cjs', 'modules/nutrition/main.cjs',
  'modules/knowledge/main.cjs', 'modules/knowledge/main/bridge.cjs', 'modules/knowledge/main/managed-materials.cjs',
];

function stageAgendaRuntime(destination) {
  for (const file of runtimeFiles) {
    const target = path.join(destination, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, '..', file), target);
  }
}

module.exports = { stageAgendaRuntime };
