/* oxlint-disable typescript/no-require-imports */
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { configureDeveloperDataDirectory } = require('./dev-data-directory.cjs');

const root = path.resolve(__dirname, '../work/shared-desktop-data');
fs.mkdirSync(root, { recursive: true });
const fixture = fs.mkdtempSync(path.join(root, 'path-fixture-'));
const desktop = path.join(fixture, 'qishi-calendar-desktop');
const old = path.join(fixture, 'qishi-calendar');
fs.mkdirSync(desktop); fs.mkdirSync(old);
const original = Buffer.from('untouched desktop database fixture'), oldBytes = Buffer.from('untouched development fixture');
fs.writeFileSync(path.join(desktop, 'qishi-personal-os.sqlite'), original);
fs.writeFileSync(path.join(old, 'qishi-personal-os.sqlite'), oldBytes);
const paths = { appData: fixture, userData: old, sessionData: old };
const app = { getPath: name => paths[name], setPath: (name, value) => { paths[name] = value; } };
const first = configureDeveloperDataDirectory(app, path.join(fixture, 'checkout-a'));
assert.equal(paths.userData, first);
assert.notEqual(first, desktop);
assert.notEqual(first, old);
assert.notEqual(paths.sessionData, first);
const session = paths.sessionData;
const documents = paths.documents;
assert.equal(configureDeveloperDataDirectory(app, path.join(fixture, 'checkout-a')), first);
paths.userData = desktop;
const second = configureDeveloperDataDirectory(app, path.join(fixture, 'checkout-b'));
assert.notEqual(second, first);
assert.notEqual(second, desktop);
assert.notEqual(session, paths.sessionData);
assert.notEqual(documents, paths.documents);
assert.deepEqual(fs.readdirSync(second), []);
assert.ok(fs.readFileSync(path.join(desktop, 'qishi-personal-os.sqlite')).equals(original));
assert.ok(fs.readFileSync(path.join(old, 'qishi-personal-os.sqlite')).equals(oldBytes));
assert.equal(fs.readdirSync(desktop).length, 1);
assert.equal(fs.readdirSync(old).length, 1);
const other = path.join(fixture, 'third');
paths.userData = path.join(other, 'work', 'fixture');
assert.equal(configureDeveloperDataDirectory(app, other), path.join(other, 'work', 'fixture'));
assert.ok(!fs.existsSync(path.join(fixture, 'missing-desktop')));
console.log('PASS: blank isolated checkouts, explicit fixture, both legacy databases untouched');

const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
const redirectError = /开发目录经过重定向，已停止启动/;
const identityOf = workspace => createHash('sha256').update(workspace).digest('hex').slice(0, 24);

function createTrackingApp(appData, userData) {
  const state = { appData, userData, sessionData: userData };
  const calls = [];
  return {
    state,
    calls,
    app: {
      getPath: name => state[name],
      setPath: (name, value) => {
        calls.push([name, value]);
        state[name] = value;
      },
    },
  };
}

// (a) Symlinked <hash> directory must reject BEFORE creating any subdirectory inside the target.
{
  const appData = fs.mkdtempSync(path.join(fixture, 'symlink-hash-appdata-'));
  const victim = fs.mkdtempSync(path.join(fixture, 'victim-hash-'));
  const workspace = path.join(fixture, 'checkout-symlink-hash');
  const devRoot = path.join(appData, 'PersonalOS-Development');
  fs.mkdirSync(devRoot, { recursive: true });
  fs.symlinkSync(victim, path.join(devRoot, identityOf(workspace)), symlinkType);
  const tracker = createTrackingApp(appData, desktop);
  assert.throws(() => configureDeveloperDataDirectory(tracker.app, workspace), redirectError);
  assert.deepEqual(fs.readdirSync(victim), []);
  assert.equal(tracker.calls.length, 0);
  assert.equal(tracker.state.userData, desktop);
}

// (b) Symlinked session subdir must reject atomically with ZERO app.setPath calls and ZERO sibling writes.
{
  const appData = fs.mkdtempSync(path.join(fixture, 'symlink-session-appdata-'));
  const victim = fs.mkdtempSync(path.join(fixture, 'victim-session-'));
  const workspace = path.join(fixture, 'checkout-symlink-session');
  const profileRoot = path.join(appData, 'PersonalOS-Development', identityOf(workspace));
  fs.mkdirSync(profileRoot, { recursive: true });
  fs.symlinkSync(victim, path.join(profileRoot, 'session'), symlinkType);
  const tracker = createTrackingApp(appData, desktop);
  assert.throws(() => configureDeveloperDataDirectory(tracker.app, workspace), redirectError);
  assert.equal(tracker.calls.length, 0);
  assert.equal(tracker.state.userData, desktop);
  assert.equal(fs.existsSync(path.join(profileRoot, 'data')), false);
  assert.equal(fs.existsSync(path.join(profileRoot, 'documents')), false);
  assert.deepEqual(fs.readdirSync(victim), []);

  // Even when data already exists as a normal directory, symlinked session must still be atomic.
  fs.mkdirSync(path.join(profileRoot, 'data'));
  const secondTracker = createTrackingApp(appData, desktop);
  assert.throws(() => configureDeveloperDataDirectory(secondTracker.app, workspace), redirectError);
  assert.equal(secondTracker.calls.length, 0);
  assert.equal(secondTracker.state.userData, desktop);
  assert.equal(fs.existsSync(path.join(profileRoot, 'documents')), false);
}

// (c) Dangling symlink at data must throw redirect error without creating target or sibling dirs.
{
  const appData = fs.mkdtempSync(path.join(fixture, 'dangling-data-appdata-'));
  const workspace = path.join(fixture, 'checkout-dangling-data');
  const profileRoot = path.join(appData, 'PersonalOS-Development', identityOf(workspace));
  const missingTarget = path.join(fixture, 'never-created-dangling-target');
  fs.mkdirSync(profileRoot, { recursive: true });
  fs.symlinkSync(missingTarget, path.join(profileRoot, 'data'), symlinkType);
  const tracker = createTrackingApp(appData, desktop);
  assert.throws(() => configureDeveloperDataDirectory(tracker.app, workspace), redirectError);
  assert.equal(fs.existsSync(missingTarget), false);
  assert.equal(fs.existsSync(path.join(profileRoot, 'session')), false);
  assert.equal(fs.existsSync(path.join(profileRoot, 'documents')), false);
  assert.equal(tracker.calls.length, 0);
}

// (d) Symlinked PersonalOS-Development ancestor and explicit fixture symlink must not touch targets.
{
  const appData = fs.mkdtempSync(path.join(fixture, 'symlink-devroot-appdata-'));
  const victim = fs.mkdtempSync(path.join(fixture, 'victim-devroot-'));
  const workspace = path.join(fixture, 'checkout-symlink-devroot');
  fs.symlinkSync(victim, path.join(appData, 'PersonalOS-Development'), symlinkType);
  const tracker = createTrackingApp(appData, desktop);
  assert.throws(() => configureDeveloperDataDirectory(tracker.app, workspace), redirectError);
  assert.deepEqual(fs.readdirSync(victim), []);
  assert.equal(tracker.calls.length, 0);
}

{
  const workspace = fs.mkdtempSync(path.join(fixture, 'checkout-symlink-fixture-'));
  const victim = fs.mkdtempSync(path.join(fixture, 'victim-fixture-'));
  const workDir = path.join(workspace, 'work');
  const linkedFixture = path.join(workDir, 'linked');
  fs.mkdirSync(workDir, { recursive: true });
  fs.symlinkSync(victim, linkedFixture, symlinkType);
  const tracker = createTrackingApp(fixture, linkedFixture);
  assert.throws(() => configureDeveloperDataDirectory(tracker.app, workspace), redirectError);
  assert.deepEqual(fs.readdirSync(victim), []);
  assert.equal(tracker.calls.length, 0);
}

if (process.platform !== 'win32') {
  // Symlink-to-file (ENOTDIR during child lstat) and circular symlink (ELOOP) at <hash>.
  const appData = fs.mkdtempSync(path.join(fixture, 'symlink-special-appdata-'));
  const devRoot = path.join(appData, 'PersonalOS-Development');
  fs.mkdirSync(devRoot, { recursive: true });

  const fileTarget = path.join(fixture, 'regular-target.txt');
  fs.writeFileSync(fileTarget, 'untouched');
  const fileWorkspace = path.join(fixture, 'checkout-file-symlink');
  fs.symlinkSync(fileTarget, path.join(devRoot, identityOf(fileWorkspace)));
  const fileTracker = createTrackingApp(appData, desktop);
  assert.throws(() => configureDeveloperDataDirectory(fileTracker.app, fileWorkspace), redirectError);
  assert.equal(fileTracker.calls.length, 0);

  const loopWorkspace = path.join(fixture, 'checkout-loop-symlink');
  const loopPath = path.join(devRoot, identityOf(loopWorkspace));
  fs.symlinkSync(loopPath, loopPath);
  const loopTracker = createTrackingApp(appData, desktop);
  assert.throws(() => configureDeveloperDataDirectory(loopTracker.app, loopWorkspace), redirectError);
  assert.equal(loopTracker.calls.length, 0);
}

// (e) Symlinked appData, dangling <hash> ancestor, and symlinked <hash> with pre-existing victim/data.
{
  const victim = fs.mkdtempSync(path.join(fixture, 'victim-appdata-'));
  const linkedAppData = path.join(fixture, 'linked-appdata');
  fs.symlinkSync(victim, linkedAppData, symlinkType);
  const tracker = createTrackingApp(linkedAppData, desktop);
  assert.throws(() => configureDeveloperDataDirectory(tracker.app, path.join(fixture, 'checkout-linked-appdata')), redirectError);
  assert.deepEqual(fs.readdirSync(victim), []);
  assert.equal(tracker.calls.length, 0);
}

{
  const appData = fs.mkdtempSync(path.join(fixture, 'dangling-hash-appdata-'));
  const workspace = path.join(fixture, 'checkout-dangling-hash');
  const devRoot = path.join(appData, 'PersonalOS-Development');
  const missingTarget = path.join(fixture, 'never-created-dangling-hash');
  fs.mkdirSync(devRoot, { recursive: true });
  fs.symlinkSync(missingTarget, path.join(devRoot, identityOf(workspace)), symlinkType);
  const tracker = createTrackingApp(appData, desktop);
  assert.throws(() => configureDeveloperDataDirectory(tracker.app, workspace), redirectError);
  assert.equal(fs.existsSync(missingTarget), false);
  assert.equal(tracker.calls.length, 0);
}

{
  const appData = fs.mkdtempSync(path.join(fixture, 'prepopulated-victim-appdata-'));
  const victim = fs.mkdtempSync(path.join(fixture, 'victim-prepopulated-'));
  fs.mkdirSync(path.join(victim, 'data'));
  const workspace = path.join(fixture, 'checkout-prepopulated-victim');
  const devRoot = path.join(appData, 'PersonalOS-Development');
  fs.mkdirSync(devRoot, { recursive: true });
  fs.symlinkSync(victim, path.join(devRoot, identityOf(workspace)), symlinkType);
  const tracker = createTrackingApp(appData, desktop);
  assert.throws(() => configureDeveloperDataDirectory(tracker.app, workspace), redirectError);
  assert.deepEqual(fs.readdirSync(victim), ['data']);
  assert.equal(tracker.calls.length, 0);
}

console.log('PASS: symlink/dangling-symlink guards prevent writes to redirected targets and keep app.setPath atomic');
