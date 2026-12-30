const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

function writeFiles(root, files) {
  for (const [relativePath, content] of Object.entries(files)) {
    const target = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
  }
}

function createSyntheticRepo(root, modules) {
  const coreSections = ['host', 'storage', 'workflows', 'runtime'];
  const allSections = [...modules.map(mod => mod.id), ...coreSections];
  const files = {
    'application/module-registry.ts': modules
      .map(mod => `import { ${mod.id} } from '../modules/${mod.id}/manifest';`)
      .join('\n') + '\n',
    'desktop/preload.cjs': [
      "ipcRenderer.invoke('qishi:ping');",
      "ipcRenderer.on('qishi:event', () => {});",
    ].join('\n') + '\n',
    'docs/models/README.md': [
      '# Models',
      '```mermaid',
      'flowchart LR',
      '  A --> B',
      '```',
      ...allSections.map(id => `- [${id}](${id}/README.md)`),
    ].join('\n') + '\n',
    'docs/models/runtime/ipc.md': [
      '# IPC',
      '',
      '## Invoke',
      '| qishi | ping |',
      '',
      '## On',
      '| qishi | event |',
    ].join('\n') + '\n',
  };

  for (const section of coreSections) {
    files[`docs/models/${section}/README.md`] = [
      `# ${section}`,
      '```mermaid',
      'flowchart LR',
      '  A --> B',
      '```',
      '[flow](flow.mmd) [domain](domain.puml)',
    ].join('\n') + '\n';
    files[`docs/models/${section}/flow.mmd`] = 'flowchart LR\n  A --> B\n';
    files[`docs/models/${section}/domain.puml`] = '@startuml\nclass A\n@enduml\n';
  }

  for (const mod of modules) {
    if (mod.manifestFile) {
      files[`modules/${mod.id}/${mod.manifestFile}`] = mod.manifestContent;
    } else {
      fs.mkdirSync(path.join(root, 'modules', mod.id), { recursive: true });
    }
    files[`docs/models/${mod.id}/README.md`] = [
      `# ${mod.id}`,
      '```mermaid',
      'flowchart LR',
      '  A --> B',
      '```',
      '[flow](flow.mmd) [domain](domain.puml)',
      ...(mod.documentedIds ?? []),
    ].join('\n') + '\n';
    files[`docs/models/${mod.id}/flow.mmd`] = 'flowchart LR\n  A --> B\n';
    files[`docs/models/${mod.id}/domain.puml`] = '@startuml\nclass A\n@enduml\n';
  }

  writeFiles(root, files);
}

void test('module models and the IPC index match the source tree', async () => {
  const { checkModels } = await import('../docs/models/check.mjs');
  const summary = checkModels();
  assert.match(summary, /^\d+ modules, \d+ diagram files, \d+ inline diagrams, \d+ local links, \d+ invoke, \d+ on$/);
  console.log(summary);
});

void test('resolveManifestFile supports manifest.ts, manifest.tsx, and reports missing manifests clearly', async () => {
  const { resolveManifestFile } = await import('../docs/models/check.mjs');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-os-models-'));
  try {
    writeFiles(tmpRoot, {
      'modules/ts-mod/manifest.ts': "export const tsMod = { id: 'ts-mod' };\n",
      'modules/tsx-mod/manifest.tsx': "export const tsxMod = { id: 'tsx-mod' };\n",
    });
    fs.mkdirSync(path.join(tmpRoot, 'modules/empty-mod'), { recursive: true });
    fs.mkdirSync(path.join(tmpRoot, 'modules/dir-mod/manifest.ts'), { recursive: true });

    assert.equal(resolveManifestFile(tmpRoot, 'ts-mod'), path.resolve(tmpRoot, 'modules/ts-mod/manifest.ts'));
    assert.equal(resolveManifestFile(tmpRoot, 'tsx-mod'), path.resolve(tmpRoot, 'modules/tsx-mod/manifest.tsx'));
    assert.throws(
      () => resolveManifestFile(tmpRoot, 'empty-mod'),
      error => error instanceof Error && /Missing manifest\.ts or manifest\.tsx for empty-mod/.test(error.message) && !/ENOENT/.test(error.message),
    );
    assert.throws(
      () => resolveManifestFile(tmpRoot, 'dir-mod'),
      error => error instanceof Error && /Missing manifest\.ts or manifest\.tsx for dir-mod/.test(error.message) && !/ENOENT/.test(error.message),
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

void test('checkModels accepts both manifest.ts and standalone manifest.tsx and reports missing manifests cleanly', async () => {
  const { checkModels } = await import('../docs/models/check.mjs');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-os-models-'));
  try {
    const betaManifest = "export const beta = { id: 'beta', pages: [{ id: 'beta.page' }], dashboardCards: [{ id: 'beta.card', load: async () => ({ default: () => <p>ok</p> }) }] };\n";
    createSyntheticRepo(tmpRoot, [
      {
        id: 'alpha',
        manifestFile: 'manifest.ts',
        manifestContent: "export const alpha = { id: 'alpha', pages: [{ id: 'alpha.page' }] };\n",
        documentedIds: ['alpha', 'alpha.page'],
      },
      {
        id: 'beta',
        manifestFile: 'manifest.tsx',
        manifestContent: betaManifest,
        documentedIds: ['beta', 'beta.page', 'beta.card'],
      },
    ]);

    const summary = checkModels(tmpRoot);
    assert.match(summary, /^2 modules, 12 diagram files, 7 inline diagrams, \d+ local links, 1 invoke, 1 on$/);

    fs.writeFileSync(
      path.join(tmpRoot, 'modules/beta/manifest.tsx'),
      `${betaManifest}export const extra = { id: 'beta.undocumented' };\n`,
      'utf8',
    );
    assert.throws(() => checkModels(tmpRoot), /Undocumented entry: beta\.undocumented/);

    fs.unlinkSync(path.join(tmpRoot, 'modules/beta/manifest.tsx'));
    assert.throws(
      () => checkModels(tmpRoot),
      error => error instanceof Error && /Missing manifest\.ts or manifest\.tsx for beta/.test(error.message) && !/ENOENT/.test(error.message),
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
