const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const stages = Object.freeze([
  'pnpm install --frozen-lockfile', 'pnpm exec install-electron', 'pnpm typecheck',
  'pnpm module:check',
  'node --test tooling/review/*.test.cjs modules/calendar/tests/*.test.mjs modules/character/tests/*.test.cjs',
  'pnpm test', 'pnpm desktop:renderer',
]);

// A deliberately small, reviewed profile for this one workflow. New steps need review.
function checkWindowsWorkflow(yaml) {
  const lines = yaml.split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith('#')).map(line => line.trimEnd());
  const expected = [
    'name: Windows verification', 'on:', '  pull_request:', '  push:', '    branches: [main]',
    'permissions:', '  contents: read', 'jobs:', '  check:', '    runs-on: windows-latest',
    '    timeout-minutes: 40', '    steps:', '      - uses: actions/checkout@v4', '        with:',
    '          persist-credentials: false', '          fetch-depth: 0', '      - uses: actions/setup-node@v4', '        with:',
    "          node-version: '24.21.0'", '      - run: npm install --global pnpm@12.11.2',
    ...stages.slice(0, 4).map(command => '      - run: ' + command),
    '      - name: Review policy and module-only regressions',
    '        run: ' + stages[4], '      - run: ' + stages[5],
    '        env:',
    '          C2_BASE_SHA: ${{ github.event.pull_request.base.sha }}',
    '          C2_HEAD_SHA: ${{ github.event.pull_request.head.sha }}', '          TEMP: ${{ runner.temp }}', '          TMP: ${{ runner.temp }}',
    '      - run: ' + stages.at(-1),
  ];
  if (lines.length !== expected.length || expected.some((line, i) => lines[i] !== line)) {
    throw new Error('Review the Windows workflow profile and credential isolation before accepting changes');
  }
}

function checkIsolation(names) {
  if (names.some(name => /^(?:(?:WIN_)?CSC_|GH_TOKEN$|GITHUB_TOKEN$|AZURE_|SIGNING_|PUBLISH_)/i.test(name))) {
    throw new Error('Use a clean verification host without signing or publishing variables');
  }
}

function recordStages(execute, persist) {
  const records = stages.map(command => ({ command, status: 'pending' }));
  for (const step of records) {
    step.started = new Date().toISOString();
    step.status = 'running';
    persist(records);
    try {
      if (execute(step.command) !== 0) throw new Error('Windows verification failed at ' + step.command);
      step.status = 'passed';
    } catch (error) {
      step.status = 'failed';
      throw error;
    } finally {
      step.finished = new Date().toISOString();
      persist(records);
    }
  }
}

function verify() {
  const cwd = path.resolve(__dirname, '../..');
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Requires Windows x64');
  checkIsolation(Object.keys(process.env));
  const read = command => {
    const result = spawnSync(command, { shell: true, cwd, encoding: 'utf8' });
    if (result.status !== 0) throw new Error('Preflight failed: ' + command);
    return result.stdout.trim();
  };
  if (read('git status --porcelain') || ['node_modules', 'desktop-dist', 'release', 'work'].some(name => fs.existsSync(path.join(cwd, name)))) {
    throw new Error('Use a fresh checkout');
  }
  const metadata = { commit: read('git rev-parse HEAD'), node: process.versions.node, pnpm: read('pnpm --version') };
  if (metadata.node !== '24.21.0' || metadata.pnpm !== '12.11.2') throw new Error('Match Windows CI tool versions');
  checkWindowsWorkflow(fs.readFileSync(path.join(cwd, '.github/workflows/ci.yml'), 'utf8'));
  const output = path.join(cwd, 'work', 'windows-' + Date.now() + '.json');
  fs.mkdirSync(path.dirname(output));
  recordStages(command => spawnSync(command, { cwd, shell: true, stdio: 'inherit' }).status,
    results => fs.writeFileSync(output, JSON.stringify({ ...metadata, results }, null, 2) + '\n'));
}

if (require.main === module) verify();
module.exports = { checkWindowsWorkflow, checkIsolation, recordStages };
