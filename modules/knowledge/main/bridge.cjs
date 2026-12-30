const path = require('node:path');
const { existsSync } = require('node:fs');
const { realpath } = require('node:fs/promises');

function registerKnowledgeBridge({
  app, handle, chooseLocalFiles, getAiConfig, classificationFetch, getCourses, getManagedRoot,
  withMaterialQueue = run => run(), openPath = target => require('electron').shell.openPath(target),
}) {
  let manager, closing;
  const getManager = () => {
    if (closing) throw new Error('资料索引服务正在关闭');
    if (!manager) {
      const directory = path.resolve(__dirname, '../../../desktop-dist');
      const { KnowledgeManager } = require(path.join(directory, 'knowledge-core.cjs'));
      manager = new KnowledgeManager(path.join(app.getPath('userData'), 'qishi-knowledge.sqlite'),
        { parserWorkerPath: path.join(directory, 'knowledge-parser-worker.cjs'),
          searchWorkerPath: path.join(directory, 'knowledge-search-worker.cjs'), getAiConfig, classificationFetch, getCourses, analysisFetch: classificationFetch });
    }
    return manager;
  };
  const openCitation = async (citation, sectionId, location) => {
    const resolved = await getManager().resolveCitation(citation, location);
    const sectionCheck = sectionId ? getManager().validateSection(sectionId) : null;
    if (!resolved.valid || !resolved.file || (sectionCheck && !sectionCheck.valid)) return { status: sectionCheck && !sectionCheck.valid ? sectionCheck.status : resolved.status,
      valid: false, reason: sectionCheck?.reason || resolved.reason, opened: false, path: null, pageJumpSupported: false };
    // Only a hash-verified registered source reaches the OS opener. No renderer-supplied path.
    try {
      const error = await openPath(resolved.file.path);
      return { status: 'valid', valid: true, opened: !error, reason: error ? '系统未能打开原文件，请检查默认应用' : undefined, path: resolved.file.path, pageJumpSupported: false };
    } catch { return { status: 'valid', valid: true, opened: false, reason: '系统未能打开原文件，请检查默认应用', path: resolved.file.path, pageJumpSupported: false }; }
  };
  const commands = {
    'add-folder': async () => {
      const result = await chooseLocalFiles({ title: '添加外部资料目录（仅索引，不复制文件）', properties: ['openDirectory'] });
      if (result.canceled || !result.filePaths[0]) return null;
      const selected = await realpath(result.filePaths[0]);
      return withMaterialQueue(async () => {
        if (getManagedRoot) {
          const { rootsOverlap } = require('./managed-materials.cjs');
          const configured = await getManagedRoot();
          const managed = await realpath(configured).catch(error => { if (error.code !== 'ENOENT') throw error; return configured; });
          if (rootsOverlap(managed, selected)) throw new Error('外部索引目录须与托管资料目录分开');
        }
        return getManager().addFolder(selected);
      });
    },
    'remove-folder': id => getManager().removeFolder(id),
    'set-enabled': (id, enabled) => getManager().setFolderEnabled(id, enabled),
    'scan-progress': id => getManager().scanProgress(id),
    'cancel-scan': id => getManager().cancelScan(id),
    'scan-folder': (id, options) => getManager().scanFolder(id, options),
    'explorer-directories': id => getManager().listExplorerDirectories(id),
    'browse-explorer': options => getManager().browseExplorer(options),
    'explorer-file': (id, key) => getManager().getExplorerFile(id, key),
    'open-explorer-file': async (id, key) => {
      const source = await getManager().resolveExplorerFile(id, key);
      try { const error = await openPath(source.path); return { opened: !error, path: source.path, reason: error ? '系统未能打开原文件，请检查默认应用' : undefined }; }
      catch { return { opened: false, path: source.path, reason: '系统未能打开原文件，请检查默认应用' }; }
    },
    'list-folders': () => getManager().listFolders(),
    'list-files': options => getManager().listFiles(options),
    'search-files': (query, options) => getManager().searchFiles(query, options),
    'parse-file': hash => getManager().parseFile(hash),
    'parse-status': hash => getManager().getStatus(hash),
    'document-content': hash => getManager().getDocumentContent(hash),
    'page-text': (hash, pageNumber) => getManager().getPageText(hash, pageNumber),
    'classify-file': hash => getManager().classifyFile(hash),
    'classification': hash => getManager().getClassification(hash),
    'classifier-info': () => getManager().getClassifierInfo(),
    'set-category': (hash, category, basedOnId) => getManager().setFileCategory(hash, category, basedOnId),
    'clear-category': hash => getManager().clearFileCategory(hash),
    'tool': request => getManager().knowledgeTool(request),
    'check-context': input => getManager().checkKnowledgeContext(input),
    'search-documents': options => getManager().searchDocuments(options),
    'search-info': () => getManager().getSearchIndexInfo(),
    'rebuild-search': () => getManager().rebuildSearchIndex(),
    'check-source': (hash, folderId, location) => getManager().checkDocumentSource(hash, folderId, location),
    'analyze-file': (hash, force) => getManager().analyzeFile(hash, force),
    'document-profile': hash => getManager().getDocumentProfile(hash),
    'analyzer-info': () => getManager().getAnalyzerInfo(),
    'knowledge-courses': () => getManager().listKnowledgeCourses(),
    'set-profile-override': (hash, value) => getManager().setProfileOverride(hash, value),
    'set-profile-overrides': items => getManager().setProfileOverrides(items),
    'clear-profile-override': hash => getManager().clearProfileOverride(hash),
    'analyze-unanalyzed': options => getManager().analyzeUnanalyzed(options),
    'detect-assignment-sections': id => getManager().detectAssignmentSections(id),
    'redetect-assignment-sections': id => getManager().redetectAssignmentSections(id),
    'assignment-page-candidates': id => getManager().detectPageCandidates(id),
    'assignment-sections': id => getManager().getAssignmentSections(id),
    'validate-section': section => getManager().validateSection(section),
    'review-assignment-section': (id, status) => getManager().reviewAssignmentSection(id, status),
    'assignment-citation': (id, page) => getManager().createAssignmentCitation(id, page),
    'open-assignment-section': async (id, page) => openCitation(await getManager().createAssignmentCitation(id, page), id),
    'create-citation': (source, location) => getManager().createCitation(source, location),
    'get-citation': id => getManager().getCitation(id),
    'resolve-citation': (citation, location) => getManager().resolveCitation(citation, location),
    'validate-citation': citation => getManager().validateCitation(citation),
    'citation-source': citation => getManager().getCitationSource(citation),
    'open-citation': (citation, location) => openCitation(citation, undefined, location),
  };
  for (const [name, command] of Object.entries(commands)) {
    handle(`qishi:knowledge:${name}`, (_event, ...args) => command(...args));
  }
  return {
    assertAccessRevision: revision => {
      if (!manager || closing) throw new Error('资料库已变化，请重新提问。');
      manager.assertAccessRevision(revision);
    },
    prepareAssignmentTask: id => getManager().prepareAssignmentTask(id),
    withAssignmentTaskSource: (source, commit) => getManager().withAssignmentTaskSource(source, commit),
    resolveAssignmentTask: source => getManager().resolveAssignmentTask(source),
    openAssignmentTask: async source => {
      const checked=await getManager().resolveAssignmentTask(source);
      if (!checked.valid || !checked.file) return {...checked,opened:false,pageJumpSupported:false};
      try { const error=await openPath(checked.file.path); return {...checked,opened:!error,pageJumpSupported:false,...(error?{reason:'系统未能打开原文件，请检查默认应用'}:{})}; }
      catch { return {...checked,opened:false,pageJumpSupported:false,reason:'系统未能打开原文件，请检查默认应用'}; }
    },
    whenIdle: () => manager?.whenIdle() ?? Promise.resolve(),
    registeredRoots: async () => manager || existsSync(path.join(app.getPath('userData'), 'qishi-knowledge.sqlite'))
      ? (await getManager().listFolders()).map(folder => folder.path) : [],
    // Only the Knowledge DB is closed here; the existing Personal OS lifecycle remains independent.
    close: () => closing ??= manager?.close() ?? Promise.resolve(),
    isInitialized: () => Boolean(manager),
  };
}

module.exports = { registerKnowledgeBridge };
