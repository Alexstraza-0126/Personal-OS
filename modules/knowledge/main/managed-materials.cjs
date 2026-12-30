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

function isSafeDirectorySegment(name, maxLength) {
  return typeof name === 'string'
    && Boolean(name.trim())
    && name.length <= maxLength
    && name !== '.'
    && name !== '..'
    && !/[<>:"/\\|?*]/.test(name)
    && !Array.from(name).some((character) => character.charCodeAt(0) < 32)
    && !/[. ]$/.test(name)
    && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
}

function legacyDirectorySegment(id) {
  return id.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function materialTopSegment(managedRoot, storedPath) {
  if (typeof storedPath !== 'string' || !storedPath) return null;
  const resolvedRoot = path.resolve(managedRoot);
  const resolvedTarget = path.resolve(storedPath);
  if (resolvedTarget === resolvedRoot || !relativeWithin(resolvedRoot, resolvedTarget)) return null;
  const parts = path.relative(resolvedRoot, resolvedTarget).split(path.sep);
  return parts.length >= 2 && parts[0] ? parts[0] : null;
}

async function sha256(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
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

  function assertCollectionId(id) {
    if (!isSafeDirectorySegment(id, 160)) throw new Error('分类标识无效');
    return id;
  }

  function segmentDirectory(managedRoot, segment) {
    if (!isSafeDirectorySegment(segment, 160)) throw new Error('分类标识无效');
    const root = path.resolve(managedRoot);
    const resolved = path.resolve(root, segment);
    if (path.dirname(resolved) !== root || path.basename(resolved) !== segment) throw new Error('分类标识无效');
    return path.join(root, segment);
  }

  async function readManagedTopLevelDirs(managedRoot) {
    const entries = await fs.readdir(managedRoot, { withFileTypes: true }).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    return entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.qishi-') && isSafeDirectorySegment(entry.name, 160));
  }

  async function collectLiveMaterialSegments(managedRoot, materials, existingDirNames) {
    const dirsByCourseId = new Map();
    const coursesByDir = new Map();
    for (const item of materials || []) {
      if (typeof item?.courseId !== 'string' || !item.courseId) continue;
      const segment = materialTopSegment(managedRoot, item.storedPath);
      if (!segment || !existingDirNames.has(segment)) continue;
      const exists = await fs.lstat(path.resolve(item.storedPath)).then(
        (stat) => stat.isFile() && !stat.isSymbolicLink(),
        (error) => {
          if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
          throw error;
        },
      );
      if (!exists) continue;
      if (!dirsByCourseId.has(item.courseId)) dirsByCourseId.set(item.courseId, new Set());
      dirsByCourseId.get(item.courseId).add(segment);
      if (!coursesByDir.has(segment)) coursesByDir.set(segment, new Set());
      coursesByDir.get(segment).add(item.courseId);
    }
    return { dirsByCourseId, coursesByDir };
  }

  async function resolveCollectionDirectories({ collections, state, managedRoot, existingDirNames, adoptUnclaimed = false }) {
    const list = Array.isArray(collections) ? collections : [];
    const seenIds = new Set();
    for (const collection of list) {
      const id = assertCollectionId(collection?.id);
      if (seenIds.has(id)) {
        throw new Error(`分类「${collection.name || id}」存在重复标识「${id}」，未写入任何更改，请先核对分类与目录对应关系。`);
      }
      seenIds.add(id);
    }

    const persistedById = new Map();
    for (const item of state?.materialCollections || []) {
      if (typeof item?.id === 'string' && item.id) persistedById.set(item.id, item);
    }

    const { dirsByCourseId, coursesByDir } = await collectLiveMaterialSegments(managedRoot, state?.materials, existingDirNames);
    const directClaims = new Map();
    const anchoredLegacyClaims = new Map();
    const unanchoredLegacyClaims = new Map();
    const addClaim = (map, segment, collection) => {
      if (!map.has(segment)) map.set(segment, []);
      map.get(segment).push(collection);
    };
    const collectionLabel = (collection) => collection.name && collection.name !== collection.id
      ? `${collection.name}（${collection.id}）`
      : collection.id;

    for (const collection of list) {
      const id = collection.id;
      const legacy = legacyDirectorySegment(id);
      const hasDistinctLegacy = legacy !== id && isSafeDirectorySegment(legacy, 160);
      const directExists = existingDirNames.has(id);
      const legacyExists = hasDistinctLegacy && existingDirNames.has(legacy);
      const liveDirs = dirsByCourseId.get(id) || new Set();

      if (liveDirs.size > 1) {
        throw new Error(`分类「${collectionLabel(collection)}」的已登记资料分布在多个目录（${[...liveDirs].join('、')}），未写入任何更改，请先核对目录与分类对应关系。`);
      }
      if (liveDirs.size === 1) {
        const [liveDir] = liveDirs;
        if (liveDir !== id && (!hasDistinctLegacy || liveDir !== legacy)) {
          throw new Error(`分类「${collectionLabel(collection)}」的已登记资料位于目录「${liveDir}」，与预期目录不一致，未写入任何更改，请先核对目录与分类对应关系。`);
        }
        if (hasDistinctLegacy && liveDir === legacy && directExists) {
          throw new Error(`分类「${collectionLabel(collection)}」同时存在目录「${id}」与旧目录「${legacy}」，存在多义映射，未写入任何更改，请先核对目录与分类对应关系。`);
        }
      }

      if (!hasDistinctLegacy || directExists || liveDirs.has(id)) {
        addClaim(directClaims, id, collection);
      } else if (legacyExists) {
        const persisted = persistedById.get(id);
        const isAnchored = Boolean(collection.directoryReady || persisted?.directoryReady || persisted || liveDirs.has(legacy));
        addClaim(isAnchored ? anchoredLegacyClaims : unanchoredLegacyClaims, legacy, collection);
      } else {
        addClaim(directClaims, id, collection);
      }
    }

    const segmentById = new Map();
    const ownerBySegment = new Map();
    const allSegments = new Set([...directClaims.keys(), ...anchoredLegacyClaims.keys(), ...unanchoredLegacyClaims.keys()]);

    for (const segment of allSegments) {
      const direct = directClaims.get(segment) || [];
      const anchored = anchoredLegacyClaims.get(segment) || [];
      const unanchored = unanchoredLegacyClaims.get(segment) || [];
      const strongClaims = [...direct, ...anchored];

      if (strongClaims.length > 1) {
        throw new Error(`目录「${segment}」同时对应多个分类（${strongClaims.map(collectionLabel).join('、')}），存在多义映射，未写入任何更改，请先核对分类与目录对应关系。`);
      }
      if (strongClaims.length === 1) {
        const owner = strongClaims[0];
        segmentById.set(owner.id, segment);
        ownerBySegment.set(segment, owner);
        for (const newcomer of unanchored) {
          segmentById.set(newcomer.id, newcomer.id);
          ownerBySegment.set(newcomer.id, newcomer);
        }
        continue;
      }
      if (unanchored.length > 1) {
        throw new Error(`旧目录「${segment}」同时匹配多个分类（${unanchored.map(collectionLabel).join('、')}），存在多义映射，未写入任何更改，请先核对分类与目录对应关系。`);
      }
      if (unanchored.length === 1) {
        const owner = unanchored[0];
        segmentById.set(owner.id, segment);
        ownerBySegment.set(segment, owner);
      }
    }

    for (const collection of list) {
      const id = collection.id;
      const legacy = legacyDirectorySegment(id);
      if (segmentById.get(id) === id && legacy !== id && existingDirNames.has(legacy) && !ownerBySegment.has(legacy)) {
        throw new Error(`分类「${collectionLabel(collection)}」同时存在目录「${id}」与未归属旧目录「${legacy}」，存在多义映射，未写入任何更改，请先核对目录与分类对应关系。`);
      }
    }

    const segmentsToVerify = adoptUnclaimed
      ? existingDirNames
      : new Set([...ownerBySegment.keys()].filter((seg) => existingDirNames.has(seg)));
    for (const segment of segmentsToVerify) {
      const liveCourses = coursesByDir.get(segment);
      if (!liveCourses || !liveCourses.size) continue;
      const expectedCourseId = ownerBySegment.get(segment)?.id ?? segment;
      const conflicting = [...liveCourses].filter((courseId) => courseId !== expectedCourseId);
      if (conflicting.length) {
        throw new Error(`目录「${segment}」内存在属于其他分类（${conflicting.join('、')}）的已登记资料，与当前映射「${expectedCourseId}」冲突，未写入任何更改，请先核对分类与目录对应关系。`);
      }
    }

    return { segmentById, ownerBySegment };
  }

  async function resolveSingleCollectionDirectory(id, state, managedRoot) {
    assertCollectionId(id);
    const topLevelDirs = await readManagedTopLevelDirs(managedRoot);
    const existingDirNames = new Set(topLevelDirs.map((entry) => entry.name));
    const currentCollections = Array.isArray(state?.materialCollections) ? state.materialCollections : [];
    const targetCollections = currentCollections.some((item) => item?.id === id)
      ? currentCollections
      : [...currentCollections, { id }];
    const { segmentById } = await resolveCollectionDirectories({
      collections: targetCollections,
      state,
      managedRoot,
      existingDirNames,
      adoptUnclaimed: false,
    });
    return segmentDirectory(managedRoot, segmentById.get(id));
  }
  
  async function materialSubfolder(id, folder = '', resolvedRoot) {
    assertCollectionId(id);
    if (typeof folder !== 'string' || folder.length > 500 || path.isAbsolute(folder) || folder.split(/[\\/]/).some((part) => part === '..' || part === '.')) throw new Error('子文件夹路径无效');
    const managedRoot = await checkedRoot(true);
    const root = resolvedRoot ?? await resolveSingleCollectionDirectory(id, readStateCache(), managedRoot);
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
    if (!isSafeDirectorySegment(name, 80)) throw new Error('文件夹名称无效');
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
    assertCollectionId(id);
    const managedRoot = await checkedRoot();
    const collection = (state.materialCollections ?? []).find(item => item.id === id);
    if (!collection) throw new Error('分类已变化，请先同步');
    const directory = await resolveSingleCollectionDirectory(id, state, managedRoot);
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
    const proposed = input?.collections ?? input;
    let collections = Array.isArray(proposed)
      ? proposed.slice(0, 500).map(item => ({ ...item }))
      : (state.materialCollections || []).map(item => ({ ...item }));
    for (const collection of collections) assertCollectionId(collection?.id);
    const managedRoot = await checkedRoot(true);
    const topLevelDirectories = await readManagedTopLevelDirs(managedRoot);
    const existingDirNames = new Set(topLevelDirectories.map((entry) => entry.name));
    const { segmentById, ownerBySegment } = await resolveCollectionDirectories({
      collections,
      state,
      managedRoot,
      existingDirNames,
      adoptUnclaimed: true,
    });
    collections = collections.filter((collection) => !collection.directoryReady || existingDirNames.has(segmentById.get(collection.id)));
    for (const entry of topLevelDirectories) {
      if (!ownerBySegment.has(entry.name)) {
        collections.push({ id: entry.name, name: entry.name, note: '来自 Windows 文件夹', tone: 'cyan' });
        segmentById.set(entry.name, entry.name);
      }
    }
    const materials = [], folders = [];
    const stagedCollections = new Set();
    const unknownCollections = new Set();
    async function scan(directory, collection, collectionRoot) {
      for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) continue;
        if (entry.name.startsWith('.qishi-import-')) {
          if (entry.isFile() && /^\.qishi-import-[0-9a-f-]{36}$/i.test(entry.name)) stagedCollections.add(collection.id);
          continue;
        }
        const storedPath = path.join(directory, entry.name);
        if (entry.isDirectory()) { folders.push({ courseId: collection.id, path: path.relative(collectionRoot, storedPath).split(path.sep).join('/') }); await scan(storedPath, collection, collectionRoot); continue; }
        if (!entry.isFile()) continue;
        const stat = await fs.stat(storedPath);
        const prior = (state.materials || []).find((item) => item.storedPath === storedPath);
        if (prior && prior.courseId !== collection.id) {
          throw new Error(`目录「${path.basename(collectionRoot)}」内文件「${entry.name}」已登记给分类「${prior.courseId}」，与当前分类「${collection.id}」冲突，同步未写入，请先核对。`);
        }
        if (!prior) unknownCollections.add(collection.id);
        const displayName = entry.name.replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/i, '');
        materials.push({ ...prior, id: prior?.id || crypto.randomUUID(), courseId: collection.id, name: displayName, folder: path.relative(collectionRoot, directory).split(path.sep).join('/'), storedPath, size: stat.size, extension: path.extname(entry.name).slice(1).toLowerCase(), addedAt: prior?.addedAt || stat.birthtime.toISOString() });
      }
    }
    for (const collection of collections) {
      const directory = await materialSubfolder(collection.id, '', segmentDirectory(managedRoot, segmentById.get(collection.id)));
      collection.directoryReady = true;
      await scan(directory, collection, directory);
      // An interrupted publish can leave either the old file or a partial new one
      // unregistered. Neither path is safe to adopt or delete on behalf of the user.
      if (stagedCollections.has(collection.id) && unknownCollections.has(collection.id)) {
        throw new Error(`分类「${collection.name}」有未完成的暂存和未登记副本。同步未写入，请先备份，再核对登记路径、文件大小和内容。`);
      }
    }
    await persistState({ materials, materialCollections: collections });
    return { materials, collections, folders };
  });
  
  async function releaseStaging(stagedFiles) {
    await Promise.all(stagedFiles.map(file => fs.unlink(file).catch(() => {})));
  }

  async function importMaterialPaths(courseId, sources, folder = '', stagedFiles) {
    if (!isSafeDirectorySegment(courseId, 160)) throw new Error('资料分类无效');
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
    if (!isSafeDirectorySegment(courseId, 160)) throw new Error('课程标识无效');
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
