const path = require('node:path');
const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

function relativeWithin(root, target) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function rootsOverlap(left, right) {
  return relativeWithin(left, right) || relativeWithin(right, left);
}

async function sha256(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// All paths originate from the checked managed root. Stored records only label
// scan results, never authorize a read, even if a previous root went offline.
async function reviewManagedMaterials({ root, records, fs }) {
  const pending = new Set(records.map(record => record.storedPath).filter(file => typeof file === 'string'));
  const rows = [];
  const bySize = new Map();
  const relative = file => path.relative(root, file).split(path.sep).join('/');

  async function scan(directory, staged = false) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      const registered = pending.delete(file);
      const staging = staged || /^\.qishi-(import|copy)-/.test(entry.name);
      const row = { path: relative(file), kind: staging ? 'staged' : registered ? 'registered' : 'unknown' };
      const stat = await fs.lstat(file);
      if (stat.isSymbolicLink() || path.relative(file, await fs.realpath(file))) {
        rows.push({ ...row, kind: 'skipped' });
      } else if (stat.isDirectory()) {
        if (staging && !staged) rows.push(row);
        else if (registered) rows.push({ ...row, kind: 'missing' });
        await scan(file, staging);
      } else if (stat.isFile()) {
        row.bytes = stat.size;
        rows.push(row);
        if (!bySize.has(stat.size)) bySize.set(stat.size, []);
        bySize.get(stat.size).push({ file, row, stat });
      } else rows.push({ ...row, kind: 'skipped' });
    }
  }
  await scan(root);
  for (const file of pending) {
    const name = relative(file);
    rows.push({ kind: 'missing', path: !name || name === '..' || name.startsWith('../') || path.isAbsolute(name) ? '当前目录之外的登记记录' : name });
  }
  let group = 0;
  for (const candidates of bySize.values()) {
    if (candidates.length < 2) continue;
    const seen = new Map();
    for (const { file, row, stat } of candidates) {
      const current = await fs.lstat(file);
      if (!current.isFile() || current.ino !== stat.ino || current.mtimeMs !== stat.mtimeMs ||
          path.relative(file, await fs.realpath(file))) throw new Error('检查期间文件有变化，请重新核对');
      const digest = await sha256(file);
      const first = seen.get(digest);
      if (first) {
        first.group ??= ++group;
        row.group = first.group;
      } else seen.set(digest, row);
    }
  }
  return rows;
}

async function verifyCopiedTree(source, copy) {
  for (const entry of await fs.readdir(copy, { withFileTypes: true })) {
    const original = path.join(source, entry.name);
    const staged = path.join(copy, entry.name);
    if (entry.isDirectory()) await verifyCopiedTree(original, staged);
    else if (!entry.isFile() || await sha256(staged) !== await sha256(original)) throw new Error('托管资料复制校验失败');
  }
}

function registerManagedMaterials({ app, shell, handleMaterial, loadStateFile, persistState, chooseLocalFiles, readStateCache, checkSyncBasis, externalRoots, fileSystem = fs }) {
  const fs = fileSystem;
  function materialsRoot() {
    return readStateCache()?.materialsRoot || path.join(app.getPath('userData'), 'course-materials');
  }

  async function checkedRoot(create = false) {
    const root = path.resolve(materialsRoot());
    for (const external of await externalRoots()) {
      if (rootsOverlap(root, external)) throw new Error('托管目录与外部索引目录重叠，请先分离目录');
    }
    if (create) await fs.mkdir(root, { recursive: true });
    const actual = await fs.realpath(root);
    if (path.relative(root, actual)) throw new Error('托管资料目录不能经过链接或重定向');
    return root;
  }
  
  handleMaterial('qishi:material:review', async () => {
    const state = await loadStateFile();
    const records = state.materials ?? [];
    let root;
    try { root = await checkedRoot(); }
    catch (error) {
      if (error.code === 'ENOENT' && !state.materialsRoot && records.length === 0) return [];
      throw error;
    }
    return reviewManagedMaterials({ root, records, fs });
  });
  handleMaterial('qishi:material:root', async () => {
    await loadStateFile();
    return materialsRoot();
  });
  handleMaterial('qishi:material:choose-root', async () => {
    await loadStateFile();
    const result = await chooseLocalFiles({ title: '选择新的空文件夹（复制资料，保留原目录）', properties: ['openDirectory', 'createDirectory'] });
    if (result.canceled || !result.filePaths[0]) return { canceled: true };
    const target = await fs.realpath(result.filePaths[0]);
    const oldRoot = path.resolve(materialsRoot());
    if (target.toLowerCase() === oldRoot.toLowerCase()) return { path: oldRoot };
    if (rootsOverlap(target, oldRoot)) throw new Error('不能选择当前资料库内部的文件夹或其上级');
    if ((await externalRoots()).some(root => rootsOverlap(target, root))) throw new Error('托管目录与外部索引目录须分开');
    if ((await fs.readdir(target)).length) throw new Error('请选择一个空文件夹，避免覆盖现有文件');
    await checkedRoot(true);
    const materials = (readStateCache().materials || []).map((item) => ({ ...item, storedPath: path.join(target, path.relative(oldRoot, resolveStoredMaterial(item.storedPath))) }));
    const staging = await fs.mkdtemp(path.join(target, '.qishi-copy-'));
    const published = [];
    try {
      for (const entry of await fs.readdir(oldRoot)) {
        await fs.cp(path.join(oldRoot, entry), path.join(staging, entry), { recursive: true, force: false, errorOnExist: true, filter: async (source) => !(await fs.lstat(source)).isSymbolicLink() });
      }
      await verifyCopiedTree(oldRoot, staging);
      for (const entry of await fs.readdir(staging)) {
        const destination = path.join(target, entry);
        await fs.lstat(destination).then(() => { throw new Error('目标目录已变化，请再次选择空文件夹'); }, error => {
          if (error.code !== 'ENOENT') throw error;
        });
        await fs.rename(path.join(staging, entry), destination);
        published.push(destination);
      }
      await persistState({ materialsRoot: target, materials });
    } catch (error) {
      for (const destination of published.reverse()) await fs.rename(destination, path.join(staging, path.basename(destination)));
      throw error;
    } finally {
      // This directory is created by this operation under the chosen empty target.
      if (path.dirname(staging) === target) await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
    }
    return { path: target, materials };
  });
  
  function resolveStoredMaterial(storedPath) {
    if (typeof storedPath !== 'string' || !storedPath) throw new Error('资料路径无效');
    const root = path.resolve(materialsRoot());
    const target = path.resolve(storedPath);
    if (target === root || !relativeWithin(root, target)) throw new Error('只能访问汐刻课程资料库中的文件');
    return target;
  }
  
  function collectionDirectory(id) {
    if (typeof id !== 'string' || !id || id.length > 160) throw new Error('分类标识无效');
    return path.join(materialsRoot(), id.replace(/[^a-zA-Z0-9_-]/g, '_'));
  }
  
  async function materialSubfolder(id, folder = '') {
    await checkedRoot(true);
    const root = collectionDirectory(id);
    if (typeof folder !== 'string' || folder.length > 500 || path.isAbsolute(folder) || folder.split(/[\\/]/).some((part) => part === '..' || part === '.')) throw new Error('子文件夹路径无效');
    await fs.mkdir(root, { recursive: true });
    if ((await fs.lstat(root)).isSymbolicLink()) throw new Error('不支持链接目录');
    let current = root;
    for (const part of folder.split(/[\\/]/).filter(Boolean)) {
      current = path.join(current, part);
      const stat = await fs.lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('不支持链接或无效目录');
    }
    return current;
  }
  handleMaterial('qishi:material:mkdir', async (_event, id, parent, name) => {
    await loadStateFile();
    if (typeof name !== 'string' || !name.trim() || name.length > 80 || /[<>:"/\\|?*]/.test(name) || Array.from(name).some((character) => character.charCodeAt(0) < 32) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) throw new Error('文件夹名称无效');
    const directory = await materialSubfolder(id, parent);
    await fs.mkdir(path.join(directory, name));
    return { ok: true };
  });
  
  handleMaterial('qishi:material:folder', async (_event, id) => {
    await loadStateFile();
    const directory = await materialSubfolder(id);
    const error = await shell.openPath(directory);
    if (error) throw new Error(error);
    return { ok: true };
  });
  
  handleMaterial('qishi:material:remove-folder', async (_event, id) => {
    const state = await loadStateFile();
    await checkedRoot();
    const directory = collectionDirectory(id);
    const collection = (state.materialCollections ?? []).find(item => item.id === id);
    if (!collection) throw new Error('分类已变化，请先同步');
    const materials = (state.materials ?? []).filter(item => item.courseId !== id);
    const collections = state.materialCollections.filter(item => item.id !== id);
    await removeManagedPath(directory, { materials, materialCollections: collections },
      { materials: state.materials, materialCollections: state.materialCollections });
    return { ok: true, materials, collections };
  });
  
  handleMaterial('qishi:material:sync', async (event, input) => {
    const state = await loadStateFile();
    checkSyncBasis(event, input);
    if (event?.sender && !isDeepStrictEqual(input.expectedCollections, state.materialCollections ?? [])) {
      throw new Error('VERSION_CONFLICT：资料分类已变化，请重新打开后核对');
    }
    const automatic = input?.automatic === true;
    const reviewFirst = '登记记录与目录不一致，自动同步已暂停。请先打开“只读核对”，备份并确认后再手动同步文件夹。';
    const proposed = input?.collections ?? input;
    let collections = Array.isArray(proposed) ? proposed.slice(0, 500).map(item => ({ ...item })) : state.materialCollections || [];
    const managedRoot = await checkedRoot(true);
    const directories = await fs.readdir(managedRoot, { withFileTypes: true });
    if (automatic && directories.some(entry => /^\.qishi-(copy|import)-/.test(entry.name))) throw new Error(reviewFirst);
    collections = collections.filter((collection) => !collection.directoryReady || directories.some((entry) => entry.isDirectory() && entry.name === path.basename(collectionDirectory(collection.id))));
    for (const entry of directories.filter((item) => item.isDirectory())) {
      if (!collections.some((item) => path.basename(collectionDirectory(item.id)) === entry.name)) {
        collections.push({ id: entry.name, name: entry.name, note: '来自 Windows 文件夹', tone: 'cyan' });
      }
    }
    const materials = [], folders = [];
    const stagedCollections = new Set();
    const unknownCollections = new Set();
    async function scan(directory, collection) {
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        if (automatic && /^\.qishi-(copy|import)-/.test(entry.name)) throw new Error(reviewFirst);
        if (entry.name.startsWith('.qishi-import-')) {
          if (entry.isFile() && /^\.qishi-import-[0-9a-f-]{36}$/i.test(entry.name)) stagedCollections.add(collection.id);
          continue;
        }
        const storedPath = path.join(directory, entry.name);
        if (entry.isDirectory()) { folders.push({ courseId: collection.id, path: path.relative(collectionDirectory(collection.id), storedPath).split(path.sep).join('/') }); await scan(storedPath, collection); continue; }
        if (!entry.isFile()) continue;
        const stat = await fs.stat(storedPath);
        const prior = (state.materials || []).find((item) => item.storedPath === storedPath);
        if (!prior) unknownCollections.add(collection.id);
        const displayName = entry.name.replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i, '');
        materials.push({ ...prior, id: prior?.id || crypto.randomUUID(), courseId: collection.id, name: displayName, folder: path.relative(collectionDirectory(collection.id), directory).split(path.sep).join('/'), storedPath, size: stat.size, extension: path.extname(entry.name).slice(1).toLowerCase(), addedAt: prior?.addedAt || stat.birthtime.toISOString() });
      }
    }
    for (const collection of collections) {
      const directory = await materialSubfolder(collection.id);
      collection.directoryReady = true;
      await scan(directory, collection);
      // An interrupted publish can leave either the old file or a partial new one
      // unregistered. Neither path is safe to adopt or delete on behalf of the user.
      if (stagedCollections.has(collection.id) && unknownCollections.has(collection.id)) {
        throw new Error(`分类「${collection.name}」有未完成的暂存和未登记副本。同步未写入，请先备份，再核对登记路径、文件大小和内容。`);
      }
    }
    // Check the very snapshot about to be committed. Explicit sync remains the
    // user's choice after reviewing additions and removals against the old list.
    if (automatic) {
      const seen = new Set(materials.map(item => item.storedPath));
      if (unknownCollections.size || (state.materials ?? []).some(item => !seen.has(item.storedPath))) {
        throw new Error(reviewFirst);
      }
    }
    await persistState({ materials, materialCollections: collections });
    return { materials, collections, folders };
  });
  
  async function releaseStaging(stagedFiles) {
    await Promise.all(stagedFiles.map(file => fs.unlink(file).catch(() => {})));
  }

  async function importMaterialPaths(courseId, sources, folder = '', stagedFiles) {
    if (typeof courseId !== 'string' || !courseId || courseId.length > 160 || courseId === '.' || courseId === '..' || /[\\/]/.test(courseId) || courseId.includes(String.fromCharCode(0))) throw new Error('资料分类无效');
    if (!Array.isArray(sources) || !sources.length || sources.length > 50 || sources.some((source) => typeof source !== 'string' || !path.isAbsolute(source))) throw new Error('请每次拖入 1–50 个本地文件');
    await loadStateFile();
    const targetDirectory = await materialSubfolder(courseId, folder);
    await fs.mkdir(targetDirectory, { recursive: true });
    const materials = [], errors = [];
    for (const source of new Set(sources)) {
      try {
        const stat = await fs.lstat(source);
        if (!stat.isFile() || stat.isSymbolicLink()) { errors.push(`${path.basename(source)}：仅支持普通文件，不支持文件夹或链接`); continue; }
        const id = crypto.randomUUID(), name = path.basename(source);
        let storedPath, uncertainCopy = false;
        const staged = path.join(targetDirectory, '.qishi-import-' + id);
        try {
          await fs.copyFile(source, staged, 1);
          if (await sha256(staged) !== await sha256(source)) throw new Error('托管资料复制校验失败');
          for (let suffix = 0; suffix < 10000; suffix++) {
            const candidate = path.join(targetDirectory, suffix ? `${path.parse(name).name} (${suffix})${path.extname(name)}` : name);
            try {
              // Publish only complete, verified bytes. A link is exclusive and on the same volume.
              try {
                await fs.link(staged, candidate);
              } catch (error) {
                // Removable volumes and restricted Windows profiles may not support hard links.
                if (!['ENOTSUP', 'EPERM', 'ENOSYS', 'EXDEV', 'EINVAL'].includes(error.code)) throw error;
                try {
                  await fs.copyFile(staged, candidate, 1);
                  if (await sha256(candidate) !== await sha256(staged)) {
                    throw new Error('托管资料发布校验失败');
                  }
                } catch (copyError) {
                  if (copyError.code !== 'EEXIST') {
                    // A failed copy can leave an incomplete destination. Keep
                    // the known-good stage until a human can check both files.
                    uncertainCopy = await fs.lstat(candidate).then(() => true, cause => cause.code !== 'ENOENT');
                  }
                  throw copyError;
                }
              }
              storedPath = candidate;
              break;
            } catch (error) {
              if (error.code !== 'EEXIST') throw error;
            }
          }
        } finally {
          // Leave the existing staging copy as evidence until the database write
          // and any move cleanup are complete, even on volumes without links.
          if (storedPath) stagedFiles.push(staged);
          else if (!uncertainCopy) await fs.unlink(staged).catch(() => {});
        }
        if (!storedPath) throw new Error('同名文件过多');
        materials.push({ id, courseId, name: path.basename(storedPath), folder, storedPath, size: stat.size, extension: path.extname(name).slice(1).toLowerCase(), addedAt: new Date().toISOString() });
      } catch { errors.push(`${path.basename(source)}：无法读取或复制`); }
    }
    return { ok: materials.length > 0, materials, errors };
  }
  async function addMaterials(courseId, sources, folder) {
    const stagedFiles = [];
    const result = await importMaterialPaths(courseId, sources, folder, stagedFiles);
    if (!result.ok) return result;
    try {
      const state = await loadStateFile();
      await persistState({ materials: [...(state.materials ?? []), ...result.materials] });
    } catch (error) {
      const current = await loadStateFile();
      for (const file of result.materials) {
        if (!current.materials?.some(entry => entry.storedPath === file.storedPath)) {
          await fs.unlink(file.storedPath).catch(() => {});
        }
      }
      throw error;
    } finally {
      await releaseStaging(stagedFiles);
    }
    return result;
  }
  handleMaterial('qishi:material:drop', async (_event, courseId, sources, folder) => addMaterials(courseId, sources, folder));
  handleMaterial('qishi:material:move', async (_event, storedPath, folder) => {
    const state = await loadStateFile();
    const item = (state.materials || []).find((entry) => entry.storedPath === storedPath);
    if (!item) throw new Error('请先同步资料库后重试');
    const source = await registeredPath(storedPath);
    const destination = await materialSubfolder(item.courseId, folder);
    if (path.dirname(source) === destination) return { ok: true };
    const stagedFiles = [];
    const result = await importMaterialPaths(item.courseId, [source], folder, stagedFiles);
    if (!result.ok) throw new Error(result.errors.join('；'));
    const updated = { ...item, ...result.materials[0], id: item.id, topic: item.topic };
    try {
      await persistState({ materials: state.materials.map((entry) => entry.storedPath === source ? updated : entry) });
      try { await fs.unlink(source); }
      catch (error) {
        await persistState({ materials: state.materials });
        throw error;
      }
    } catch (error) {
      // A failed compensation leaves the new file available for the committed record.
      if (!(await loadStateFile()).materials?.some(entry => entry.storedPath === updated.storedPath)) await fs.unlink(updated.storedPath).catch(() => {});
      throw error;
    } finally {
      await releaseStaging(stagedFiles);
    }
    return { ok: true };
  });
  
  handleMaterial('qishi:material:add', async (_event, courseId, folder) => {
    if (typeof courseId !== 'string' || !courseId || courseId.length > 160) throw new Error('课程标识无效');
    const result = await chooseLocalFiles({
      title: '添加资料',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '学习资料', extensions: ['ppt', 'pptx', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'txt', 'md', 'png', 'jpg', 'jpeg'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths.length) return { ok: false, canceled: true };
    return addMaterials(courseId, result.filePaths, folder);
  });
  
  handleMaterial('qishi:material:open', async (_event, storedPath) => {
    const target = await registeredPath(storedPath);
    try { await fs.access(target); } catch { return { ok: false, error: '文件不存在，可能已在资料库外被移除' }; }
    const error = await shell.openPath(target);
    return error ? { ok: false, error } : { ok: true };
  });
  
  handleMaterial('qishi:material:remove', async (_event, storedPath) => {
    const target = await registeredPath(storedPath);
    const state = await loadStateFile();
    await removeManagedPath(target, { materials: state.materials.filter(item => item.storedPath !== storedPath) }, { materials: state.materials });
    return { ok: true };
  });

  async function registeredPath(storedPath) {
    const state = await loadStateFile();
    const root = await checkedRoot();
    const target = resolveStoredMaterial(storedPath);
    if (!state.materials?.some(entry => entry.storedPath === storedPath)) throw new Error('请先同步资料库后重试');
    const actual = await fs.realpath(target).catch(error => { if (error.code !== 'ENOENT') throw error; return target; });
    if (!relativeWithin(root, actual) || path.relative(target, actual)) throw new Error('无法访问经过链接的资料');
    return target;
  }

  async function removeManagedPath(target, patch, previous) {
    const actual = await fs.realpath(target).catch(error => { if (error.code !== 'ENOENT') throw error; return target; });
    if (path.relative(target, actual)) throw new Error('无法移除经过链接的资料');
    // Keep the filesystem entry until the database accepts the change.
    await persistState(patch);
    try { await shell.trashItem(target); }
    catch (error) {
      if (error.code === 'ENOENT') return;
      await persistState(previous);
      throw error;
    }
  }
  
}

module.exports = { registerManagedMaterials, rootsOverlap };
