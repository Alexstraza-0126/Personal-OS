const fs = require('node:fs');
const path = require('node:path');
const { isBuiltin } = require('node:module');
const ts = require('typescript');

// Transitional edges only. Each is a single importer and a single target.
const compatibility = new Map([
  ['modules/assistant/send-turn.ts → lib/ai-schedule.ts', 'Existing turn input or schedule contract'],
  ['modules/assistant/send-turn.ts → lib/personal-os-model.ts', 'Existing turn input or schedule contract'],

  ['modules/assistant/ai-conversation.ts → lib/personal-os-model.ts', 'Existing planning adapter or model contract'],
  ['modules/assistant/ai-conversation.ts → lib/quick-parse.ts', 'Existing planning adapter or model contract'],
  ['modules/assistant/planning-response-guard.ts → lib/ai-schedule.ts', 'Existing planning adapter or model contract'],
  ['modules/assistant/planning-response-guard.ts → lib/personal-os-model.ts', 'Existing planning adapter or model contract'],
  ['modules/assistant/planning-response-guard.ts → lib/quick-parse.ts', 'Existing planning adapter or model contract'],
  ['modules/assistant/planning/calendar-read-adapter.ts → lib/personal-os-model.ts', 'Existing planning adapter or model contract'],
  ['modules/assistant/planning/context-types.ts → lib/personal-os-model.ts', 'Existing planning adapter or model contract'],
  ['modules/assistant/planning/memory/memory-context-validation.ts → lib/memory/context/memory-context-types.ts', 'Existing planning adapter or model contract'],
  ['modules/assistant/planning/memory/types.ts → lib/memory/context/memory-context-types.ts', 'Existing planning adapter or model contract'],
  ['modules/assistant/planning/proposal/types.ts → lib/personal-os-model.ts', 'Existing planning adapter or model contract'],
  ['modules/assistant/planning/service/interpreted-turn.ts → lib/schedule-safety.ts', 'Existing planning adapter or model contract'],
  ['modules/assistant/planning/service/planning-dialogue.ts → lib/personal-os-model.ts', 'Existing planning adapter or model contract'],
  ['modules/assistant/planning/service/planning-dialogue.ts → lib/quick-parse.ts', 'Existing planning adapter or model contract'],
  ['modules/assistant/planning/service/task-capture.ts → lib/homework-deadlines.ts', 'Existing planning adapter or model contract'],
  ['modules/assistant/planning/task-read-adapter.ts → lib/personal-os-model.ts', 'Existing planning adapter or model contract'],
  ['modules/assistant/plan-proposal-cards.tsx → lib/personal-os-model.ts', 'Existing stored Proposal and overlap contract'],
  ['modules/suggestions/main/experience-reader.ts → lib/agent/calendar-read-adapter.ts', 'Existing scoped planning context contract'],
  ['modules/suggestions/main/experience-reader.ts → lib/agent/context-types.ts', 'Existing scoped planning context contract'],
  ['modules/suggestions/task-risk/types.ts → lib/agent/context-types.ts', 'Existing scoped planning context contract'],
  ['modules/suggestions/daily-planning/types.ts → lib/agent/context-types.ts', 'Existing scoped planning context contract'],
  ['modules/preferences/context/memory-policy.ts → lib/agent/request-types.ts', 'Existing scoped planning context contract'],
  ['modules/preferences/context/memory-context-types.ts → lib/agent/request-types.ts', 'Existing scoped planning context contract'],
  ['modules/preferences/context/memory-context-reader.ts → lib/agent/request-types.ts', 'Existing scoped planning context contract'],
  ['modules/focus-review/daily-review-panel.tsx → lib/personal-os-model.ts', 'Existing daily review record contract'],
  ['modules/suggestions/experience/experience-types.ts → lib/agent/context-types.ts', 'Existing restricted Calendar and Task fact types'],
  ['modules/calendar/contracts.ts → lib/personal-os-model.ts', 'Calendar: retain the existing holiday record contract'],
  ['modules/calendar/domain.d.mts → lib/personal-os-model.ts', 'Calendar: retain existing proposal and holiday types'],
  ['modules/calendar/import/domain.d.mts → lib/personal-os-model.ts', 'Calendar: retain existing holiday types'],
  ['modules/tasks/domain.d.mts → lib/personal-os-model.ts', 'Tasks: retain the stored task statuses'],
  ['application/composition/personal-tools-session.ts → lib/persistence.ts', 'PersonalTools host: retain the existing browser storage keys and codec (M3)'],
  ['tooling/module-dev/preview.tsx → lib/theme/themes.css', 'Renderer: reuse desktop theme tokens during the pilot (M3 review)'],
]);

const scoped = /^(modules|application|shared)\//;
const mainOnly = /(^|\/)(main\.[^/]+|main\/|preload\.[^/]+|repositories\/|migrations\/|platform\/(database|ipc|ai-provider)\/)/;
const ownerOf = file => /^modules\/([^/]+)\//.exec(file)?.[1];
const publicEntry = /^modules\/[^/]+\/(index|manifest|renderer|display|main)\.[^/]+$|^modules\/(calendar|tasks)\/domain\.mjs$/;
const domainCompatibility = new Map([
  ['lib/agent/availability-calculator.ts', 'modules/assistant/planning/availability-calculator.ts'],
  ['lib/agent/calendar-read-adapter.ts', 'modules/assistant/planning/calendar-read-adapter.ts'],
  ['lib/agent/context-policy.ts', 'modules/assistant/planning/context-policy.ts'],
  ['lib/agent/context-types.ts', 'modules/assistant/planning/context-types.ts'],
  ['lib/agent/context-validation.ts', 'modules/assistant/planning/context-validation.ts'],
  ['lib/agent/index.ts', 'modules/assistant/planning/index.ts'],
  ['lib/agent/intent-router.ts', 'modules/assistant/planning/intent-router.ts'],
  ['lib/agent/planning-request.ts', 'modules/assistant/planning/planning-request.ts'],
  ['lib/agent/request-types.ts', 'modules/assistant/planning/request-types.ts'],
  ['lib/agent/task-intent.ts', 'modules/assistant/planning/task-intent.ts'],
  ['lib/agent/task-read-adapter.ts', 'modules/assistant/planning/task-read-adapter.ts'],
  ['lib/agent/memory/index.ts', 'modules/assistant/planning/memory/index.ts'],
  ['lib/agent/memory/memory-context-validation.ts', 'modules/assistant/planning/memory/memory-context-validation.ts'],
  ['lib/agent/memory/planning-influence.ts', 'modules/assistant/planning/memory/planning-influence.ts'],
  ['lib/agent/memory/proposal-memory-basis.ts', 'modules/assistant/planning/memory/proposal-memory-basis.ts'],
  ['lib/agent/memory/types.ts', 'modules/assistant/planning/memory/types.ts'],
  ['lib/agent/planner/candidate-builder.ts', 'modules/assistant/planning/planner/candidate-builder.ts'],
  ['lib/agent/planner/planner-validation.ts', 'modules/assistant/planning/planner/planner-validation.ts'],
  ['lib/agent/planner/planning-engine.ts', 'modules/assistant/planning/planner/planning-engine.ts'],
  ['lib/agent/planner/slot-selector.ts', 'modules/assistant/planning/planner/slot-selector.ts'],
  ['lib/agent/planner/types.ts', 'modules/assistant/planning/planner/types.ts'],
  ['lib/agent/proposal/candidate-validation.ts', 'modules/assistant/planning/proposal/candidate-validation.ts'],
  ['lib/agent/proposal/proposal-adapter.ts', 'modules/assistant/planning/proposal/proposal-adapter.ts'],
  ['lib/agent/proposal/types.ts', 'modules/assistant/planning/proposal/types.ts'],
  ['lib/agent/service/calendar-query.ts', 'modules/assistant/planning/service/calendar-query.ts'],
  ['lib/agent/service/desktop-context-reader.ts', 'modules/assistant/planning/service/desktop-context-reader.ts'],
  ['lib/agent/service/interpreted-turn.ts', 'modules/assistant/planning/service/interpreted-turn.ts'],
  ['lib/agent/service/planning-dialogue.ts', 'modules/assistant/planning/service/planning-dialogue.ts'],
  ['lib/agent/service/planning-service.ts', 'modules/assistant/planning/service/planning-service.ts'],
  ['lib/agent/service/task-capture.ts', 'modules/assistant/planning/service/task-capture.ts'],
  ['lib/agent/service/types.ts', 'modules/assistant/planning/service/types.ts'],
  ['lib/ai-conversation.ts', 'modules/assistant/ai-conversation.ts'],
  ['lib/chat-message.ts', 'modules/assistant/chat-message.ts'],
  ['lib/conversation-policy.ts', 'modules/assistant/conversation-policy.ts'],
  ['lib/planning-response-guard.ts', 'modules/assistant/planning-response-guard.ts'],
  ['lib/conversation-persistence.ts', 'modules/assistant/conversation-persistence.ts'],
  ['lib/agent/proactive/index.ts', 'modules/suggestions/core.ts'],
  ['lib/memory/context/memory-policy.ts', 'modules/preferences/context/memory-policy.ts'],
  ['lib/memory/context/memory-context-types.ts', 'modules/preferences/context/memory-context-types.ts'],
  ['lib/memory/context/memory-context-reader.ts', 'modules/preferences/context/memory-context-reader.ts'],
  ['lib/memory/context/index.ts', 'modules/preferences/context/index.ts'],
  ['lib/agent/proactive/task-risk/types.ts', 'modules/suggestions/task-risk/types.ts'],
  ['lib/agent/proactive/task-risk/task-risk-validation.ts', 'modules/suggestions/task-risk/task-risk-validation.ts'],
  ['lib/agent/proactive/task-risk/task-risk-suggestion-service.ts', 'modules/suggestions/task-risk/task-risk-suggestion-service.ts'],
  ['lib/agent/proactive/task-risk/task-risk-policy.ts', 'modules/suggestions/task-risk/task-risk-policy.ts'],
  ['lib/agent/proactive/task-risk/task-risk-detector.ts', 'modules/suggestions/task-risk/task-risk-detector.ts'],
  ['lib/agent/proactive/task-risk/index.ts', 'modules/suggestions/task-risk/index.ts'],
  ['lib/agent/proactive/experience/experience-service.ts', 'modules/suggestions/experience/experience-service.ts'],
  ['lib/agent/proactive/experience/experience-reader.ts', 'modules/suggestions/main/experience-reader.ts'],
  ['lib/agent/proactive/daily-planning/types.ts', 'modules/suggestions/daily-planning/types.ts'],
  ['lib/agent/proactive/daily-planning/index.ts', 'modules/suggestions/daily-planning/index.ts'],
  ['lib/agent/proactive/daily-planning/daily-planning-validation.ts', 'modules/suggestions/daily-planning/daily-planning-validation.ts'],
  ['lib/agent/proactive/daily-planning/daily-planning-suggestion-service.ts', 'modules/suggestions/daily-planning/daily-planning-suggestion-service.ts'],
  ['lib/agent/proactive/daily-planning/daily-planning-policy.ts', 'modules/suggestions/daily-planning/daily-planning-policy.ts'],
  ['lib/agent/proactive/daily-planning/daily-planning-detector.ts', 'modules/suggestions/daily-planning/daily-planning-detector.ts'],
  ['lib/agent/proactive/check-service.ts', 'modules/suggestions/check-service.ts'],
  ['lib/agent/proactive/suggestion-policy.ts', 'modules/suggestions/suggestion-policy.ts'],
  ['lib/agent/proactive/suggestion-store.ts', 'modules/suggestions/suggestion-store.ts'],
  ['lib/agent/proactive/suggestion-service.ts', 'modules/suggestions/suggestion-service.ts'],
  ['lib/memory/memory-store.ts', 'modules/preferences/memory-store.ts'],
  ['lib/memory/memory-service.ts', 'modules/preferences/memory-service.ts'],
  ['lib/memory/memory-client.ts', 'modules/preferences/memory-client.ts'],
  ['lib/memory/types.ts', 'modules/preferences/types.ts'],
  ['lib/memory/memory-validation.ts', 'modules/preferences/memory-validation.ts'],
  ['lib/agent/proactive/types.ts', 'modules/suggestions/types.ts'],
  ['lib/agent/proactive/suggestion-validation.ts', 'modules/suggestions/suggestion-validation.ts'],
  ['lib/agent/proactive/experience/experience-client.ts', 'modules/suggestions/experience/experience-client.ts'],
  ['lib/agent/proactive/experience/experience-types.ts', 'modules/suggestions/experience/experience-types.ts'],
  ['lib/agent/proactive/experience/experience-presentation.ts', 'modules/suggestions/experience/experience-presentation.ts'],
  ['lib/agent/proactive/experience/home-preview.ts', 'modules/suggestions/experience/home-preview.ts'],

  ['lib/health.ts', 'modules/fitness/health.ts'],
  ['lib/training-coach.ts', 'modules/fitness/training-coach.ts'],
  ['lib/workout-records.ts', 'modules/fitness/workout-records.ts'],
  ['lib/workout-draft.ts', 'modules/fitness/workout-draft.ts'],
  ['desktop/knowledge-bridge.cjs', 'modules/knowledge/main/bridge.cjs'],
  ['lib/schedule-safety.ts', 'modules/calendar/schedule-safety.ts'],
  ['lib/quick-parse.ts', 'modules/calendar/quick-parse.ts'],
  ['lib/china-holidays.ts', 'modules/calendar/china-holidays.ts'],
  ['lib/homework-deadlines.ts', 'modules/tasks/homework.ts'],
  ['desktop/course-metadata.mjs', 'modules/calendar/course-metadata.mjs'],
  ['desktop/course-metadata.d.mts', 'modules/calendar/course-metadata.mjs'],
  ['desktop/course-import/domain.mjs', 'modules/calendar/import/domain.mjs'],
  ['desktop/course-import/domain.d.mts', 'modules/calendar/import/domain.mjs'],
]);
// Only each original shim may reach its corresponding migrated implementation.
function characterCompatibility(file, target) {
  if (file.startsWith('lib/knowledge/') && file.endsWith('.ts')) {
    const name = file.slice('lib/knowledge/'.length);
    return target === 'modules/knowledge/' + (/-types\.ts$/.test(name) ? 'contracts/' : 'main/') + name;
  }
  if (/^components\/settings\/(Knowledge\w+|AssignmentTaskButton|knowledge-icons)\.tsx$/.test(file)) {
    return target === 'modules/knowledge/components/' + file.slice('components/settings/'.length);
  }
  if (/^desktop\/knowledge-(parser|search)-worker\.ts$/.test(file)) {
    return target === 'modules/knowledge/main/workers/' + file.slice('desktop/'.length);
  }
  if (file.startsWith('lib/character/') && file.endsWith('.ts')) {
    return target === 'modules/character/core/' + file.slice('lib/character/'.length);
  }
  if (file.startsWith('components/character/') && /\.tsx?$/.test(file)) {
    return target === 'modules/character/components/' + file.slice('components/character/'.length);
  }
  return false;
}
const sourceFile = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const testFile = /^modules\/[^/]+\/tests\//;
const rendererEntry = file => scoped.test(file) && !mainOnly.test(file) && !testFile.test(file) || /^(app\/|components\/|hooks\/|desktop\/renderer\.tsx$|tooling\/module-dev\/[^/]*preview\.tsx$)/.test(file);

function dependencies(filename, source) {
  const file = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  const imports = [];
  function add(value) {
    imports.push(value && ts.isStringLiteralLike(value) ? value.text : null);
  }
  function walk(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) add(node.moduleSpecifier);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal);
    } else if (ts.isCallExpression(node) && (
      node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      ts.isIdentifier(node.expression) && node.expression.text === 'require'
    )) {
      add(node.arguments[0]);
    }
    ts.forEachChild(node, walk);
  }
  walk(file);
  return imports;
}

function checkGraph(files, options, root, exceptions = compatibility) {
  const errors = new Set();
  const graph = new Map();
  const opts = { ...options, allowJs: true };
  const relative = filename => path.relative(root, filename).replaceAll('\\', '/');
  const directories = new Set();
  for (const file of files.keys()) {
    for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) directories.add(dir);
  }
  const host = {
    ...ts.sys,
    fileExists: filename => files.has(relative(filename)) || ts.sys.fileExists(filename),
    directoryExists: directory => directories.has(relative(directory)) || ts.sys.directoryExists(directory),
  };
  const cache = ts.createModuleResolutionCache(root, key => key, opts);

  for (const [file, source] of files) {
    const edges = [];
    for (const specifier of dependencies(file, source)) {
      if (!specifier) {
        if (scoped.test(file) && !(file === 'modules/knowledge/main/parser/pdf-parser.ts' || file === 'modules/knowledge/main/bridge.cjs')) errors.add(`${file}: import or require must use a literal`);
        continue;
      }
      if (isBuiltin(specifier) || /^electron(?:\/|$)/.test(specifier)) {
        edges.push(specifier.startsWith('node:') ? specifier : `node:${specifier}`);
        continue;
      }
      const clean = specifier.split('?')[0];
      const importer = path.join(root, file);
      const resolved = ts.resolveModuleName(clean, importer, opts, host, cache).resolvedModule;
      const direct = clean.startsWith('@/') ? clean.slice(2)
        : clean.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(file), clean))
          : null;
      const resolvedPath = resolved && !resolved.isExternalLibraryImport ? relative(resolved.resolvedFileName) : direct;
      const runtimePath = resolvedPath?.replace(/\.d\.([cm])ts$/, '.$1js');
      const target = runtimePath && files.has(runtimePath) ? runtimePath : resolvedPath;
      if (target == null) continue;
      edges.push(target);
      // Declaration resolution can resolve .mjs to .d.mts. Inspect the runtime .mjs when present.
      if (direct && files.has(direct) && direct !== target) edges.push(direct);
    }
    graph.set(file, edges);
  }

  for (const [file, edges] of graph) {
    for (const target of edges) {
      const edge = `${file} → ${target}`;
      const targetOwner = ownerOf(target);
      if (targetOwner && ownerOf(file) !== targetOwner && !publicEntry.test(target) && !characterCompatibility(file, target)
          && domainCompatibility.get(file) !== target) {
        errors.add(`Private module import: ${edge}`);
      }
      if ((scoped.test(file) || file === 'tooling/module-dev/preview.tsx') &&
          !scoped.test(target) && !target.startsWith('components/ui/') &&
          !(file.startsWith('tooling/module-dev/') && target.startsWith('tooling/module-dev/')) &&
          !target.startsWith('node:') && !exceptions.has(edge)) {
        errors.add(`Undeclared legacy dependency: ${edge}`);
      }
    }
  }

  const visited = new Set(), active = new Set();
  function visit(file) {
    if (active.has(file)) {
      errors.add(`Renderer dependency cycle: ${[...active, file].join(' → ')}`);
      return;
    }
    if (visited.has(file)) return;
    active.add(file);
    for (const target of graph.get(file) ?? []) {
      if (target.startsWith('node:') || mainOnly.test(target) || testFile.test(target) || /(?:personal-os-store|knowledge-database)\.[^/]+$/.test(target)) {
        errors.add(`Renderer imports main/Node: ${file} → ${target}`);
      } else if (graph.has(target)) {
        visit(target);
      }
    }
    active.delete(file);
    visited.add(file);
  }
  // Audit full reachable graphs from new renderer surfaces. Check direct edges from legacy
  // renderer files into the new source too, without adopting unrelated historical graphs.
  for (const file of graph.keys()) {
    if (rendererEntry(file) && (scoped.test(file) || file.startsWith('tooling/'))) visit(file);
    if (rendererEntry(file)) for (const target of graph.get(file)) {
      if (scoped.test(target) && mainOnly.test(target)) errors.add(`Renderer imports main/Node: ${file} → ${target}`);
    }
  }
  const checked = new Set(), visiting = new Set();
  function checkCycle(file) {
    if (visiting.has(file)) {
      errors.add(`Module source cycle: ${[...visiting, file].join(' → ')}`);
      return;
    }
    if (checked.has(file)) return;
    visiting.add(file);
    for (const target of graph.get(file) ?? []) if (scoped.test(target) && graph.has(target)) checkCycle(target);
    visiting.delete(file);
    checked.add(file);
  }
  for (const file of graph.keys()) if (scoped.test(file)) checkCycle(file);
  return [...errors].sort((left, right) => left.localeCompare(right));
}

// Historical inventory is a ceiling only. It must never grant an exception.
function reviewCompatibility(edges = compatibility) {
  const baseline = require('./c0-compatibility.json');
  const current = Object.fromEntries(Object.keys(baseline).map(owner => [owner, 0]));
  const errors = [];
  const registered = Object.values(baseline).flat();
  if (registered.length !== 33 || new Set(registered).size !== 33) errors.push('Invalid C0 compatibility inventory');
  for (const [edge, reason] of edges) {
    const owner = ownerOf(edge) ?? 'integration';
    if (!Object.hasOwn(baseline, owner) || !baseline[owner].includes(edge) || !reason.trim()) {
      errors.push(`Unapproved compatibility edge: ${owner}: ${edge}`);
    } else current[owner]++;
  }
  return { current, errors };
}

function checkProject(root) {
  const config = ts.readConfigFile(path.join(root, 'tsconfig.json'), filename => ts.sys.readFile(filename));
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const files = new Map();
  function read(directory) {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const file = `${directory}/${entry.name}`;
      if (entry.isDirectory()) read(file);
      else if (entry.isFile() && sourceFile.test(file)) files.set(file, fs.readFileSync(path.join(root, file), 'utf8'));
    }
  }
  for (const directory of ['modules', 'application', 'shared', 'app', 'components', 'desktop', 'hooks', 'lib', 'tooling']) {
    if (fs.existsSync(path.join(root, directory))) read(directory);
  }
  return [...reviewCompatibility().errors, ...checkGraph(files, options, root)];
}

if (require.main === module) {
  const errors = checkProject(path.resolve(__dirname, '../..'));
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log(`PASS: module dependencies (${compatibility.size} registered legacy edges)`);
    for (const [owner, count] of Object.entries(reviewCompatibility().current)) console.log(`  ${owner}: ${count}`);
    for (const [edge, reason] of compatibility) console.log(`  ${edge} — ${reason}`);
  }
}

module.exports = { checkGraph, checkProject, reviewCompatibility };
