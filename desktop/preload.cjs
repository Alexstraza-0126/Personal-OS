/* oxlint-disable typescript/no-require-imports */
const { contextBridge, ipcRenderer, webUtils } = require('electron');
let profileGeneration;

contextBridge.exposeInMainWorld('qishiDesktop', {
  courseImport: {
    select: () => ipcRenderer.invoke('qishi:course-import:select'),
    drop: files => ipcRenderer.invoke('qishi:course-import:drop', files.map(file => webUtils.getPathForFile(file))),
    start: (id, headers) => ipcRenderer.invoke('qishi:course-import:start', id, headers),
    status: id => ipcRenderer.invoke('qishi:course-import:status', id),
    cancel: id => ipcRenderer.invoke('qishi:course-import:cancel', id),
    preview: request => ipcRenderer.invoke('qishi:course-import:preview', request),
    apply: (preview, acceptConflicts) => ipcRenderer.invoke('qishi:course-import:apply', preview, acceptConflicts),
  },
  assignmentTasks: {
    prepare: id => ipcRenderer.invoke('qishi:personal:assignment-task:prepare',id),
    create: request => ipcRenderer.invoke('qishi:personal:assignment-task:create',
      request?.commandId ? { ...request, profileGeneration: request.profileGeneration ?? profileGeneration } : request),
    resolve: id => ipcRenderer.invoke('qishi:personal:assignment-task:resolve',id),
    open: id => ipcRenderer.invoke('qishi:personal:assignment-task:open',id),
  },
  knowledge: {
    addFolder: () => ipcRenderer.invoke('qishi:knowledge:add-folder'),
    removeFolder: id => ipcRenderer.invoke('qishi:knowledge:remove-folder', id),
    setFolderEnabled: (id, enabled) => ipcRenderer.invoke('qishi:knowledge:set-enabled', id, enabled),
    scanFolder: (id, options) => ipcRenderer.invoke('qishi:knowledge:scan-folder', id, options),
    listExplorerDirectories: id => ipcRenderer.invoke('qishi:knowledge:explorer-directories', id),
    browseExplorer: options => ipcRenderer.invoke('qishi:knowledge:browse-explorer', options),
    getExplorerFile: (id, key) => ipcRenderer.invoke('qishi:knowledge:explorer-file', id, key),
    openExplorerFile: (id, key) => ipcRenderer.invoke('qishi:knowledge:open-explorer-file', id, key),
    listFolders: () => ipcRenderer.invoke('qishi:knowledge:list-folders'),
    listFiles: options => ipcRenderer.invoke('qishi:knowledge:list-files', options),
    searchFiles: (query, options) => ipcRenderer.invoke('qishi:knowledge:search-files', query, options),
    parseFile: hash => ipcRenderer.invoke('qishi:knowledge:parse-file', hash),
    getStatus: hash => ipcRenderer.invoke('qishi:knowledge:parse-status', hash),
    getDocumentContent: hash => ipcRenderer.invoke('qishi:knowledge:document-content', hash),
    getPageText: (hash, pageNumber) => ipcRenderer.invoke('qishi:knowledge:page-text', hash, pageNumber),
    classifyFile: hash => ipcRenderer.invoke('qishi:knowledge:classify-file', hash),
    getClassification: hash => ipcRenderer.invoke('qishi:knowledge:classification', hash),
    getClassifierInfo: () => ipcRenderer.invoke('qishi:knowledge:classifier-info'),
    setFileCategory: (hash, category, basedOnId) => ipcRenderer.invoke('qishi:knowledge:set-category', hash, category, basedOnId),
    clearFileCategory: hash => ipcRenderer.invoke('qishi:knowledge:clear-category', hash),
    knowledgeTool: request => ipcRenderer.invoke('qishi:knowledge:tool', request),
    checkKnowledgeContext: input => ipcRenderer.invoke('qishi:knowledge:check-context', input),
    searchDocuments: options => ipcRenderer.invoke('qishi:knowledge:search-documents', options),
    getSearchIndexInfo: () => ipcRenderer.invoke('qishi:knowledge:search-info'),
    rebuildSearchIndex: () => ipcRenderer.invoke('qishi:knowledge:rebuild-search'),
    checkDocumentSource: (hash, folderId, location) => ipcRenderer.invoke('qishi:knowledge:check-source', hash, folderId, location),
    createCitation: (source, location) => ipcRenderer.invoke('qishi:knowledge:create-citation', source, location),
    getCitation: id => ipcRenderer.invoke('qishi:knowledge:get-citation', id),
    resolveCitation: (citation, location) => ipcRenderer.invoke('qishi:knowledge:resolve-citation', citation, location),
    validateCitation: citation => ipcRenderer.invoke('qishi:knowledge:validate-citation', citation),
    getCitationSource: citation => ipcRenderer.invoke('qishi:knowledge:citation-source', citation),
    openCitation: (citation, location) => ipcRenderer.invoke('qishi:knowledge:open-citation', citation, location),
    analyzeFile: (hash, force) => ipcRenderer.invoke('qishi:knowledge:analyze-file', hash, force),
    getDocumentProfile: hash => ipcRenderer.invoke('qishi:knowledge:document-profile', hash),
    getAnalyzerInfo: () => ipcRenderer.invoke('qishi:knowledge:analyzer-info'),
    listKnowledgeCourses: () => ipcRenderer.invoke('qishi:knowledge:knowledge-courses'),
    setProfileOverride: (hash, value) => ipcRenderer.invoke('qishi:knowledge:set-profile-override', hash, value),
    setProfileOverrides: items => ipcRenderer.invoke('qishi:knowledge:set-profile-overrides', items),
    clearProfileOverride: hash => ipcRenderer.invoke('qishi:knowledge:clear-profile-override', hash),
    analyzeUnanalyzed: options => ipcRenderer.invoke('qishi:knowledge:analyze-unanalyzed', options),
    detectAssignmentSections: id => ipcRenderer.invoke('qishi:knowledge:detect-assignment-sections', id),
    redetectAssignmentSections: id => ipcRenderer.invoke('qishi:knowledge:redetect-assignment-sections', id),
    detectPageCandidates: id => ipcRenderer.invoke('qishi:knowledge:assignment-page-candidates', id),
    getAssignmentSections: id => ipcRenderer.invoke('qishi:knowledge:assignment-sections', id),
    validateSection: section => ipcRenderer.invoke('qishi:knowledge:validate-section', section),
    reviewAssignmentSection: (id, status) => ipcRenderer.invoke('qishi:knowledge:review-assignment-section', id, status),
    createAssignmentCitation: (id, page) => ipcRenderer.invoke('qishi:knowledge:assignment-citation', id, page),
    openAssignmentSection: (id, page) => ipcRenderer.invoke('qishi:knowledge:open-assignment-section', id, page),
  },
  ...(typeof process !== 'undefined' && process.argv?.includes('--qishi-dev-diagnostics') ? {
    devDiagnostics: {
      getSnapshot: () => ipcRenderer.invoke('qishi:dev-diagnostics:snapshot'),
      exportSummary: input => ipcRenderer.invoke('qishi:dev-diagnostics:export', input),
      onChanged: callback => {
        const listener = () => callback();
        ipcRenderer.on('qishi:dev-diagnostics:changed', listener);
        return () => ipcRenderer.removeListener('qishi:dev-diagnostics:changed', listener);
      },
    },
  } : {}),
  ...(typeof process !== 'undefined' && process.argv?.includes('--qishi-dev-restart') ? {
    devRestart: {
      getState: () => ipcRenderer.invoke('qishi:dev-restart:state'),
      request: options => ipcRenderer.invoke('qishi:dev-restart:request', options),
      cancel: () => ipcRenderer.invoke('qishi:dev-restart:cancel'),
      respond: report => ipcRenderer.invoke('qishi:dev-restart:respond', report),
      onCheck: callback => {
        const listener = (_event, packet) => callback(packet);
        ipcRenderer.on('qishi:dev-restart:check', listener);
        return () => ipcRenderer.removeListener('qishi:dev-restart:check', listener);
      },
      onState: callback => {
        const listener = (_event, state) => callback(state);
        ipcRenderer.on('qishi:dev-restart:state', listener);
        return () => ipcRenderer.removeListener('qishi:dev-restart:state', listener);
      },
    },
  } : {}),
  proactive: {
    getSnapshot: () => ipcRenderer.invoke('qishi:proactive:snapshot'),
    checkSuggestions: options => ipcRenderer.invoke('qishi:proactive:check', options),
    refresh: options => ipcRenderer.invoke('qishi:proactive:refresh', options),
    updatePolicy: (input, options) => ipcRenderer.invoke('qishi:proactive:policy', input, options),
    ignore: (id, options) => ipcRenderer.invoke('qishi:proactive:ignore', id, options),
    snooze: (id, until, options) => ipcRenderer.invoke('qishi:proactive:snooze', id, until, options),
    preparePlanning: (id, options) => ipcRenderer.invoke('qishi:proactive:prepare', id, options),
  },
  memory: {
    getSnapshot: () => ipcRenderer.invoke('qishi:memory:snapshot'),
    createMemory: (input, options) => ipcRenderer.invoke('qishi:memory:create', input, options),
    updateMemory: (id, input, options) => ipcRenderer.invoke('qishi:memory:update', id, input, options),
    deleteMemory: (id, options) => ipcRenderer.invoke('qishi:memory:delete', id, options),
    disableMemory: (id, options) => ipcRenderer.invoke('qishi:memory:disable', id, options),
    setMemoryEnabled: (enabled, options) => ipcRenderer.invoke('qishi:memory:enabled', enabled, options),
  },
  getPlanningMemoryContext: () => ipcRenderer.invoke('qishi:agent:memory:context'),
  importDroppedMaterials: (courseId, files, folder) => ipcRenderer.invoke('qishi:material:drop', courseId, files.map((file) => webUtils.getPathForFile(file)), folder),
  createMaterialSubfolder: (id, parent, name) => ipcRenderer.invoke('qishi:material:mkdir', id, parent, name),
  moveMaterial: (storedPath, folder) => ipcRenderer.invoke('qishi:material:move', storedPath, folder),
  focusInput: () => ipcRenderer.invoke('qishi:focus-input'),
  getMaterialsRoot: () => ipcRenderer.invoke('qishi:material:root'),
  chooseMaterialsRoot: () => ipcRenderer.invoke('qishi:material:choose-root'),
  loadState: async () => {
    const state = await ipcRenderer.invoke('qishi:state:load');
    profileGeneration = state.profileGeneration;
    return state;
  },
  previewCourseMetadata: (rules) => ipcRenderer.invoke('qishi:course-metadata:preview', rules),
  updateCourseMetadata: (request) => ipcRenderer.invoke('qishi:course-metadata:update', request),
  managedMaterialsVersion: 1,
  assistantVersion: 1,
  wellnessVersion: 1,
  syncMaterials: (collections, expectedCollections) => ipcRenderer.invoke('qishi:material:sync', { collections, expectedCollections, profileGeneration }),
  openMaterialFolder: (id) => ipcRenderer.invoke('qishi:material:folder', id),
  removeMaterialFolder: (id) => ipcRenderer.invoke('qishi:material:remove-folder', id),
  saveState: (patch) => ipcRenderer.invoke('qishi:state:save', { profileGeneration, ...patch }),
  agenda: {
    commit: command => ipcRenderer.invoke('qishi:agenda:commit', command),
    subscribe: listener => {
      const receive = () => listener();
      ipcRenderer.on('qishi:agenda:invalidated', receive);
      return () => ipcRenderer.removeListener('qishi:agenda:invalidated', receive);
    },
  },
  personalTools: {
    read: () => ipcRenderer.invoke('qishi:personal-tools:read'),
    execute: request => ipcRenderer.invoke('qishi:personal-tools:execute', request),
    importBackup: (request, patch) => ipcRenderer.invoke('qishi:personal-tools:import-backup', request, patch),
    subscribe: listener => {
      const receive = (_event, change) => listener(change);
      ipcRenderer.on('qishi:personal-tools:changed', receive);
      return () => ipcRenderer.removeListener('qishi:personal-tools:changed', receive);
    },
  },
  saveWeekCalendar: (startDate, content) => ipcRenderer.invoke('qishi:calendar:save-week', startDate, content),
  getPlanningCalendar: () => ipcRenderer.invoke('qishi:calendar:planning-facts'),
  getPersonalModels: () => ipcRenderer.invoke('qishi:personal:models'),
  createPlanProposal: (actions, taskId, expectedRevision, basis, newTask) => ipcRenderer.invoke('qishi:personal:proposal:create', actions, taskId, expectedRevision, basis, newTask),
  listPlanProposals: () => ipcRenderer.invoke('qishi:personal:proposal:list'),
  updatePlanProposal: (id, actions) => ipcRenderer.invoke('qishi:personal:proposal:update', id, actions),
  rejectPlanProposal: (id) => ipcRenderer.invoke('qishi:personal:proposal:reject', id),
  previewPlanProposal: (id, indices) => ipcRenderer.invoke('qishi:personal:proposal:preview', id, indices),
  applyPlanProposal: (id, indices, basis, overlapConfirmation) => ipcRenderer.invoke('qishi:personal:proposal:apply', id, indices, basis, overlapConfirmation),
  recordActivity: (command) => ipcRenderer.invoke('qishi:personal:activity', command),
  previewDailyReview: (date) => ipcRenderer.invoke('qishi:personal:review:preview', date),
  captureDailyPlan: (date) => ipcRenderer.invoke('qishi:personal:plan:capture', date),
  generateDailyReview: (date, narrative, expectedFacts) => ipcRenderer.invoke('qishi:personal:review:generate', date, narrative, expectedFacts),
  listDailyReviews: () => ipcRenderer.invoke('qishi:personal:review:list'),
  backupPersonalOs: () => ipcRenderer.invoke('qishi:personal:backup'),
  saveAiConfig: (config) => ipcRenderer.invoke('qishi:ai-config:save', config),
  clearAiConfig: () => ipcRenderer.invoke('qishi:ai-config:clear'),
  cancelAiChat: id => ipcRenderer.invoke('qishi:ai-cancel', id),
  aiChat: (request) => ipcRenderer.invoke('qishi:ai-chat', request),
  testAi: (config) => ipcRenderer.invoke('qishi:ai-test', config),
  getStartup: () => ipcRenderer.invoke('qishi:startup:get'),
  setStartup: (enabled) => ipcRenderer.invoke('qishi:startup:set', enabled),
  exportData: (data) => ipcRenderer.invoke('qishi:data:export', data),
  importData: () => ipcRenderer.invoke('qishi:data:import'),
  backupData: (data) => ipcRenderer.invoke('qishi:data:backup', data),
  addCourseMaterials: (courseId, folder) => ipcRenderer.invoke('qishi:material:add', courseId, folder),
  openCourseMaterial: (storedPath) => ipcRenderer.invoke('qishi:material:open', storedPath),
  removeCourseMaterial: (storedPath) => ipcRenderer.invoke('qishi:material:remove', storedPath),
  notify: (title, body) => ipcRenderer.invoke('qishi:notify', title, body),
});
