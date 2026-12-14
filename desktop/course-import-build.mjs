import path from 'node:path';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';

export async function buildCourseImport(outputDirectory) {
  const desktopRoot = fileURLToPath(new URL('.', import.meta.url));
  const destination = path.join(outputDirectory, 'course-import');
  await mkdir(destination, { recursive: true });
  for (const file of ['tables.cjs', 'parsers.cjs', 'parser-worker.cjs']) await cp(path.join(desktopRoot, 'course-import', file), path.join(destination, file));
  const calendarDomain = path.join(outputDirectory, 'modules/calendar');
  await mkdir(path.join(calendarDomain, 'import'), { recursive: true });
  await cp(path.join(desktopRoot, '../modules/calendar/domain.mjs'), path.join(calendarDomain, 'domain.mjs'));
  await cp(path.join(desktopRoot, '../modules/calendar/import/domain.mjs'), path.join(calendarDomain, 'import/domain.mjs'));
  // The copied desktop entry point is one level shallower than its source wrapper.
  await writeFile(path.join(outputDirectory, 'calendar-domain.mjs'), "export * from './modules/calendar/domain.mjs';\n");
  await writeFile(path.join(destination, 'domain.mjs'), "export * from '../modules/calendar/import/domain.mjs';\n");
  const require = createRequire(import.meta.url), copied = new Set();
  function packageManifest(name, from) {
    let directory = path.dirname(from.resolve(name));
    while (!existsSync(path.join(directory, 'package.json'))) {
      const parent = path.dirname(directory);
      if (parent === directory) throw new Error(`Missing package metadata for ${name}`);
      directory = parent;
    }
    return path.join(directory, 'package.json');
  }
  async function copyPackage(name, from = require) {
    if (copied.has(name)) return;
    const manifest = packageManifest(name, from), root = path.dirname(manifest);
    copied.add(name);
    await cp(root, path.join(destination, 'node_modules', name), { recursive: true, filter: source => !source.slice(root.length).split(path.sep).includes('node_modules') });
    const metadata = JSON.parse(await readFile(manifest, 'utf8')), localRequire = createRequire(manifest);
    for (const dependency of Object.keys(metadata.dependencies ?? {})) await copyPackage(dependency, localRequire);
    for (const optional of Object.keys(metadata.optionalDependencies ?? {})) {
      try { localRequire.resolve(optional); } catch { continue; }
      await copyPackage(optional, localRequire);
    }
  }
  for (const name of ['xlsx', 'tesseract.js', '@napi-rs/canvas']) await copyPackage(name);
  await mkdir(path.join(destination, 'languages'), { recursive: true });
  for (const language of ['chi_sim', 'eng']) {
    const root = path.dirname(packageManifest(`@tesseract.js-data/${language}`, require));
    await cp(path.join(root, '4.0.0_best_int', `${language}.traineddata.gz`), path.join(destination, 'languages', `${language}.traineddata.gz`));
    for (const file of await readdir(root)) if (/license|readme/i.test(file)) await cp(path.join(root, file), path.join(destination, 'languages', `${language}-${file}`));
  }
}
