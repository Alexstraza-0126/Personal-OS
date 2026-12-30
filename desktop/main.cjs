/* oxlint-disable typescript/no-require-imports */
const { app, BrowserWindow, dialog, ipcMain, net, Notification, safeStorage, shell } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { writeExportFile } = require('./export-file.cjs');
const aiDefaults = require('./ai-defaults.json');
const { PersonalOsStore } = require('./personal-os-store.cjs');
const { createPersonalToolsAuthority, createBackupImportCheck } = require('./personal-tools-bridge.cjs');
const { chatBasis, wellnessBasis, createAgendaOwner } = require('../application/workflows/main/agenda-owner.cjs');

// Set paths before acquiring the instance lock or opening either database.
const desktopDataDirectory = process.versions?.electron
  ? require('./dev-data-directory.cjs').configureDeveloperDataDirectory(app)
  : null;

const defaultState = { events: [], picker: undefined, courses: undefined, materials: [], materialCollections: undefined, milestones: [], meals: [], reviews: [], tasks: [], workouts: [], nutritionGoals: { calories: 2000, protein: 90, carbs: 250, fat: 65 }, ai: { endpoint: aiDefaults.endpoint, model: aiDefaults.model, encryptedKey: '' } };
let stateCache;
let stateLoadPromise;
let writeQueue = Promise.resolve();
let materialQueue = Promise.resolve();
let personalStore;
let memoryCore;
let memoryService;
let proactiveCore;
let proactiveExperience;
let proactiveCheck;
let developerRestart;
let developerDiagnostics;
let personalToolsCore;
let quitting = false;
const personalTools = createPersonalToolsAuthority(['milestones', 'picker'], () => {
  const directory = path.join(__dirname, '..', 'desktop-dist');
  return personalToolsCore ??= require(path.join(directory, 'personal-tools-core.cjs'));
});
const toolReaders = new Set();
const agendaOwner = createAgendaOwner(personalTools.generation);

// Never let a renderer lifecycle error turn a successful transaction into a failed command.
function invalidateAgenda(sender) {
  for (const window of BrowserWindow?.getAllWindows?.() ?? []) {
    try {
      const target = window.webContents;
      if (target && target !== sender && !target.isDestroyed()) target.send('qishi:agenda:invalidated');
    } catch { /* A closing window will hydrate its next instance normally. */ }
  }
}

const courseImporter = require('./course-import/bridge.cjs').registerCourseImport({ app, handle: handleApplicationIpc, BrowserWindow, dialog,
  preview: request => {
    const pending = writeQueue.catch(() => {}).then(async () => { await loadStateFile(); return personalStore.previewCourseImport(request); });
    writeQueue = pending; return pending;
  },
  apply: (input, acceptConflicts) => {
    const pending = writeQueue.catch(() => {}).then(async () => {
      await loadStateFile();
      const result = personalStore.applyCourseImport(input, acceptConflicts);
      stateCache = null; stateLoadPromise = undefined;
      if (result.count) invalidateAgenda();
      return result;
    });
    writeQueue = pending; return pending;
  },
});

// Production retains its original handlers. Development tracks in-flight work and gates close().
function handleApplicationIpc(channel, handler) {
  ipcMain.handle(channel, (...args) => {
    if (quitting) throw new Error('档案正在关闭，请重启后再操作');
    if (!developerRestart) return handler(...args);
    const operation = developerRestart.run(channel, () => handler(...args));
    developerDiagnostics?.observe(channel, operation);
    return operation;
  });
}

function runDailyReview() {
  if (quitting) return Promise.resolve();
  return developerRestart ? developerRestart.run('daily-review', generateDueDailyReviews, true) : generateDueDailyReviews();
}


function getProactiveExperience() {
  if (!proactiveExperience) {
    const directory = path.join(__dirname, '..', 'desktop-dist');
    proactiveCore = require(path.join(directory, 'proactive-core.cjs'));
    const store = proactiveCore.createSqliteSuggestionStore(personalStore.db);
    const service = proactiveCore.createSuggestionService(store);
    proactiveCheck = proactiveCore.createSuggestionCheckService(service, proactiveCore.createSuggestionCheckContextReader(personalStore.db),
      () => new Date().toISOString(), clock => proactiveCore.createSuggestionService(store, { now: () => clock }));
    proactiveExperience = proactiveCore.createProactiveExperience(service, proactiveCore.createProactiveFactReader(personalStore.db),
      () => Boolean(personalStore.db.prepare("SELECT id FROM plan_proposals WHERE status='pending' AND expires_at>? LIMIT 1").get(new Date().toISOString())));
  }
  return proactiveExperience;
}

function handleProactive(name, command) {
  handleApplicationIpc(`qishi:proactive:${name}`, (_event, ...args) => {
    const result = writeQueue.catch(() => {}).then(async () => {
      try {
        if (!personalStore?.db) await loadStateFile();
        const service = getProactiveExperience(), value = await command(service, ...args);
        return { ok: true, snapshot: value?.snapshot ?? value, ...(value?.draft ? { draft: value.draft } : {}), ...(value?.check ? { check: value.check } : {}) };
      } catch (error) {
        const known = proactiveCore && error instanceof proactiveCore.SuggestionError;
        return { ok: false, error: { code: known ? error.code : 'STORAGE_ERROR',
          message: known ? error.message : '主动辅助服务暂不可用，未确认操作成功，请重新载入。' } };
      }
    });
    writeQueue = result; return result;
  });
}
handleProactive('snapshot', service => service.getSnapshot());
handleProactive('check', (_service, options) => proactiveCheck.check(options));
handleProactive('refresh', (service, options) => service.refresh(options));
handleProactive('policy', (service, input, options) => service.updatePolicy(input, options));
handleProactive('ignore', (service, id, options) => service.ignore(id, options));
handleProactive('snooze', (service, id, until, options) => service.snooze(id, until, options));
handleProactive('prepare', (service, id, options) => service.preparePlanning(id, options));
// Durable protocol names also identify a dependent draft if its guard document is missing.
const memoryProposalGuardPrefix = 'agentProposalMemoryGuard:';
const memoryProposalNotePrefix = 'Memory 偏好参考：';

function getMemoryService() {
  if (!memoryService) {
    const directory = path.join(__dirname, '..', 'desktop-dist');
    memoryCore = require(path.join(directory, 'memory-core.cjs'));
    memoryService = memoryCore.createMemoryService(memoryCore.createSqliteMemoryStore(personalStore.db));
  }
  return memoryService;
}

function getPlanningMemoryContext() {
  const snapshot = getMemoryService().getSnapshot();
  return memoryCore.restrictPlanningMemoryContext(memoryCore.readMemoryContext(snapshot, { intent: 'schedule_planning', now: new Date().toISOString() }));
}

handleApplicationIpc('qishi:agent:memory:context', () => {
  const result = writeQueue.catch(() => {}).then(async () => {
    await loadStateFile();
    return getPlanningMemoryContext();
  });
  writeQueue = result;
  return result;
});

function readProposalMemoryGuard(id) {
  const row = personalStore.db.prepare('SELECT value FROM metadata WHERE key=?').get(`${memoryProposalGuardPrefix}${id}`);
  if (!row) return null;
  getMemoryService();
  const entries = memoryCore.parseProposalMemoryGuards(row.value).entries;
  if (entries.length !== 1 || entries[0].proposalId !== id) throw new Error('草案 Memory 依据不一致，请重新规划');
  return entries[0];
}

function createGuardedMemoryProposal(actions, taskId, basis, newTask) {
  const marked = actions.some(action => typeof action.note === 'string' && action.note.startsWith(memoryProposalNotePrefix));
  if (basis?.memory === undefined) {
    if (marked) throw new Error('Memory 草案缺少版本依据，请重新规划');
    return personalStore.createProposal(actions, taskId, new Date(), newTask);
  }
  const database = personalStore.db;
  database.exec('BEGIN IMMEDIATE');
  try {
    // Repeat all facts after taking the write reservation, before creating a pending draft.
    assertProposalBasis(basis, taskId, actions);
    const proposal = personalStore.createProposal(actions, taskId, new Date(), newTask);
    const entry = { proposalId: proposal.id, basis: memoryCore.validatePlanningMemoryBasis(basis.memory),
      expectedRevision: basis.expectedRevision, taskId: basis.taskId, taskRevision: basis.taskRevision };
    database.prepare('INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(memoryCore.proposalMemoryGuardKey(proposal.id), memoryCore.encodeProposalMemoryGuards([entry]));
    database.exec('COMMIT');
    return proposal;
  } catch (error) { database.exec('ROLLBACK'); throw error; }
}

function assertStoredProposalMemory(id, basis) {
  const proposal = personalStore.getProposal(id);
  const entry = readProposalMemoryGuard(id);
  if (!entry) {
    if (basis?.memory !== undefined || proposal?.actions.some(action => typeof action.note === 'string' && action.note.startsWith(memoryProposalNotePrefix))) {
      throw new Error('草案 Memory 依据缺失，请重新规划');
    }
    return;
  }
  if (!proposal || proposal.baseRevision !== entry.expectedRevision || proposal.taskId !== entry.taskId) throw new Error('草案依据不一致，请重新规划');
  if (basis?.memory !== undefined) {
    const current = memoryCore.validatePlanningMemoryBasis(basis.memory);
    if (current.generation !== entry.basis.generation || current.revision !== entry.basis.revision || current.preferenceId !== entry.basis.preferenceId) {
      throw new Error('草案 Memory 依据不一致，请重新规划');
    }
  }
  // A recovered draft cannot bypass either Memory or independent Task facts by omitting page-local evidence.
  assertProposalBasis({ expectedRevision: entry.expectedRevision, taskId: entry.taskId, taskRevision: entry.taskRevision, memory: entry.basis },
    proposal.taskId, proposal.actions);
}

function handleMemory(name, command) {
  handleApplicationIpc(`qishi:memory:${name}`, (_event, ...args) => {
    const result = writeQueue.catch(() => {}).then(async () => {
      try {
        await loadStateFile();
        const service = getMemoryService();
        command(service, ...args);
        return { ok: true, snapshot: service.getSnapshot() };
      } catch (error) {
        if (memoryCore && error instanceof memoryCore.MemoryError) {
          return { ok: false, error: { code: error.code, message: error.message } };
        }
        return { ok: false, error: { code: 'STORAGE_ERROR', message: '偏好服务暂不可用，未确认保存成功，请重试。' } };
      }
    });
    writeQueue = result;
    return result;
  });
}

handleMemory('snapshot', () => {});
handleMemory('create', (service, input, options) => service.createMemory(input, options));
handleMemory('update', (service, id, input, options) => service.updateMemory(id, input, options));
handleMemory('delete', (service, id, options) => service.deleteMemory(id, options));
handleMemory('disable', (service, id, options) => service.disableMemory(id, options));
handleMemory('enabled', (service, enabled, options) => service.setMemoryEnabled(enabled, options));

function withMaterialQueue(run) {
  const result = materialQueue.catch(() => {}).then(run);
  materialQueue = result;
  return result;
}

function handleMaterial(name, handler) {
  handleApplicationIpc(name, (...args) => {
    const event = args[0];
    if (event?.sender) {
      const owner = BrowserWindow.fromWebContents(event.sender);
      if (!owner || owner.isDestroyed() || event.senderFrame !== owner.webContents.mainFrame ||
          event.senderFrame.url !== owner.webContents.getURL()) throw new Error('资料操作仅允许当前应用主页面使用');
    }
    return withMaterialQueue(() => handler(...args));
  });
}

const knowledge = require('./knowledge-bridge.cjs').registerKnowledgeBridge({ app, handle: handleApplicationIpc, chooseLocalFiles,
  getAiConfig: async () => {
    const state = await loadStateFile();
    return { endpoint: state.ai.endpoint || '', model: state.ai.model || '', apiKey: decryptKey(state.ai.encryptedKey) };
  },
  classificationFetch: (...args) => net.fetch(...args),
  // Read-only course catalog for the independent Knowledge association layer.
  getCourses: async () => require('./calendar-domain.mjs').courseCatalogReferences((await loadStateFile()).courses),
  getManagedRoot: async () => (await loadStateFile()).materialsRoot || path.join(app.getPath('userData'), 'course-materials'),
  withMaterialQueue,
});

function assignmentTaskDraft(source, courses) {
  const course=courses.find(course=>course.id===source.courseId);
  const page=source.pageStart===source.pageEnd?`${source.pageStart}`:`${source.pageStart}–${source.pageEnd}`;
  return {title:`${course?.name || source.courseName || '作业'} · ${source.filename} · 第${page}页`.slice(0,500),
    note:`作业来源：${source.filename}\n作业页码：第 ${page} 页\n请在任务来源中核验当前位置与区域；截止日期由你填写。`,
    source:course?.name || source.courseName || '资料库作业',courseKey:course?(course.code?.trim() || course.name.trim() || course.id):'',dueAt:null};
}
const assignmentReceipts = new Map();
const assignmentRetryWindowMs = 10 * 60_000;
for (const operation of ['prepare','create','resolve','open']) {
  handleApplicationIpc(`qishi:personal:assignment-task:${operation}`, (event,input)=>{
    const owner=BrowserWindow.fromWebContents(event.sender);
    if (!owner || owner.isDestroyed() || event.senderFrame!==owner.webContents.mainFrame || event.senderFrame.url!==owner.webContents.getURL()) throw new Error('作业任务仅允许当前应用主页面操作');
    const pending=writeQueue.catch(()=>{}).then(async()=>{
      await loadStateFile();
      if (operation==='prepare') {
        const source=await knowledge.prepareAssignmentTask(input);
        return {source,draft:assignmentTaskDraft(source,personalStore.readState().courses??[]),existingTasks:personalStore.findAssignmentTasks(source).map(({id,title,status})=>({id,title,status})),profileGeneration:personalTools.generation};
      }
      if (operation==='create') {
        if (!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).some(key=>!['source','draft','allowDuplicate','commandId','issuedAt','profileGeneration'].includes(key))
          || !input.draft || typeof input.draft!=='object' || Array.isArray(input.draft) || Object.keys(input.draft).some(key=>!['title','note','dueAt','priority'].includes(key))
          || typeof input.allowDuplicate!=='boolean') throw new Error('作业任务确认信息无效');
        const now = Date.now();
        const { commandId, issuedAt } = input;
        if (input.allowDuplicate && !commandId) throw new Error('创建独立重复任务需要重新确认');
        let signature;
        if (commandId !== undefined) {
          personalTools.assertLegacy(input, true);
          if (typeof commandId !== 'string' || !/^[0-9a-f-]{36}$/i.test(commandId) ||
              !Number.isSafeInteger(issuedAt) || issuedAt > now || now - issuedAt >= assignmentRetryWindowMs) {
            throw new Error('作业确认请求已过期，请重新核对来源及任务记录');
          }
          for (const [id, entry] of assignmentReceipts) if (entry.expires <= now) assignmentReceipts.delete(id);
          signature = JSON.stringify([input.source, input.draft, input.allowDuplicate, issuedAt]);
          const previous = assignmentReceipts.get(commandId);
          if (previous) {
            if (previous.signature !== signature) throw new Error('同一确认编号不可用于另一项任务修改');
            const state = personalStore.readState();
            return { ...previous.result, tasks: state.tasks, calendarRevision: state.calendarRevision };
          }
          if (assignmentReceipts.size >= 2048) throw new Error('当前确认请求过多，请稍后重试');
        }
        const result=await knowledge.withAssignmentTaskSource(input.source,source=>personalStore.createAssignmentTask(
          {...assignmentTaskDraft(source,personalStore.readState().courses??[]),...input.draft},source,input.allowDuplicate));
        stateCache=null;stateLoadPromise=undefined;
        if (result.created) invalidateAgenda(event.sender);
        if (commandId) assignmentReceipts.set(commandId, { signature, result: { created: result.created, task: result.task }, expires: issuedAt + assignmentRetryWindowMs });
        return result;
      }
      if (typeof input!=='string') throw new Error('任务 ID 无效');
      const task=personalStore.readState().tasks.find(task=>task.id===input);
      if (!task?.knowledgeSource) throw new Error('任务没有资料来源或已被删除');
      return operation==='open'?knowledge.openAssignmentTask(task.knowledgeSource):knowledge.resolveAssignmentTask(task.knowledgeSource);
    });
    writeQueue=pending;return pending;
  });
}

function sameEndpoint(left, right) {
  return left.replace(/\/+$/, '') === (right || '').replace(/\/+$/, '');
}

function publicAiConfig(config) {
  return { endpoint: config.endpoint || '', model: config.model || defaultState.ai.model, apiKey: '', hasApiKey: Boolean(decryptKey(config.encryptedKey)) };
}

async function requestAiConfig(input) {
  const config = normalizeAiConfig(input);
  if (config.apiKey) return config;
  const state = await loadStateFile();
  if (sameEndpoint(config.endpoint, state.ai.endpoint)) config.apiKey = decryptKey(state.ai.encryptedKey);
  return config;
}

handleApplicationIpc('qishi:focus-input', (event) => {
  const owner = BrowserWindow.fromWebContents(event.sender);
  if (owner && !owner.isDestroyed()) { owner.focus(); event.sender.focus(); }
});

async function chooseLocalFiles(options) {
  const owner = BrowserWindow?.getFocusedWindow?.() || BrowserWindow?.getAllWindows?.()[0];
  try { return owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options); }
  finally { if (owner && !owner.isDestroyed()) { owner.focus(); owner.webContents.focus(); } }
}

function statePath() {
  return path.join(app.getPath('userData'), 'qishi-state.json');
}

async function loadStateFile() {
  if (stateCache) return stateCache;
  stateLoadPromise ??= (async () => {
    personalStore ??= new PersonalOsStore(path.join(app.getPath('userData'), 'qishi-personal-os.sqlite'));
    await personalStore.open(statePath(), defaultState);
    const parsed = personalStore.readState();
    stateCache = { ...defaultState, ...parsed, ai: { ...defaultState.ai, ...parsed.ai } };
    return stateCache;
  })().catch((error) => { stateLoadPromise = undefined; throw error; });
  return stateLoadPromise;
}

function refreshStateCache(next) {
  stateCache = { ...defaultState, ...next, ai: { ...defaultState.ai, ...next.ai } };
}

function persistState(patch, expectedCalendarRevision, legacyRequest, requireGeneration) {
  writeQueue = writeQueue.catch(() => {}).then(async () => {
    await loadStateFile();
    if (legacyRequest) personalTools.assertLegacy(legacyRequest, requireGeneration);
    if (legacyRequest && requireGeneration) agendaOwner.assertLegacy(legacyRequest);
    if (expectedCalendarRevision !== undefined && expectedCalendarRevision !== personalStore.getRevision()) throw new Error('日程已在其他操作中变化，请重新打开应用以同步数据');
    refreshStateCache(personalStore.savePatch(patch));
  });
  return writeQueue;
}

function decryptKey(value) {
  if (!value || !safeStorage.isEncryptionAvailable()) return '';
  try {
    return safeStorage.decryptString(Buffer.from(value, 'base64'));
  } catch {
    return '';
  }
}

function normalizeAiConfig(input) {
  const endpoint = typeof input?.endpoint === 'string' ? input.endpoint.trim() : '';
  const apiKey = typeof input?.apiKey === 'string' ? input.apiKey.trim() : '';
  const model = typeof input?.model === 'string' && input.model.trim() ? input.model.trim() : aiDefaults.model;
  if (endpoint) {
    let url;
    try { url = new URL(endpoint); } catch { throw new Error('接口地址无效，请填写完整的 https:// 或 http:// 地址'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('AI 接口只支持 HTTP 或 HTTPS 地址');
  }
  if (endpoint.length > 500 || apiKey.length > 4000 || model.length > 120) throw new Error('AI 设置内容过长');
  return { endpoint, apiKey, model };
}

handleApplicationIpc('qishi:state:load', async () => {
  const state = await loadStateFile();
  return {
    profileGeneration: personalTools.generation,
    calendarRevision: state.calendarRevision,
    annotations: state.annotations || [],
    baseChat: chatBasis(personalStore.readState()),
    baseWellness: wellnessBasis(personalStore.readState()),
    events: Array.isArray(state.events) ? state.events : [],
    picker: Array.isArray(state.picker) ? state.picker : undefined,
    courses: Array.isArray(state.courses) ? state.courses : undefined,
    chatHistory: Array.isArray(state.chatHistory) ? state.chatHistory : undefined,
    materials: Array.isArray(state.materials) ? state.materials : [],
    materialCollections: Array.isArray(state.materialCollections) ? state.materialCollections : undefined,
    milestones: Array.isArray(state.milestones) ? state.milestones : [],
    meals: Array.isArray(state.meals) ? state.meals : [],
    reviews: Array.isArray(state.reviews) ? state.reviews : [],
    tasks: Array.isArray(state.tasks) ? state.tasks : [],
    workouts: Array.isArray(state.workouts) ? state.workouts : [],
    health: state.health,
    bodyProfile: state.bodyProfile,
    nutritionGoals: state.nutritionGoals && typeof state.nutritionGoals === 'object' ? state.nutritionGoals : defaultState.nutritionGoals,
    aiConfig: publicAiConfig(state.ai),
  };
});

function sanitizeStatePatch(patch) {
  const limits = { chatHistory: 1000, events: 100000, picker: 200, courses: 500, materials: 5000, materialCollections: 500, milestones: 500, meals: 100000, reviews: 100000, tasks: 100000, workouts: 100000 };
  for (const [key, limit] of Object.entries(limits)) {
    if (Array.isArray(patch?.[key]) && patch[key].length > limit) throw new Error(`STATE_TOO_LARGE：${key} 超过 ${limit} 条，未截断或覆盖原数据，请先导出备份`);
  }
  const safePatch = {};
  if (Array.isArray(patch?.chatHistory)) safePatch.chatHistory = patch.chatHistory.slice(-1000);
  if (Array.isArray(patch?.events)) safePatch.events = patch.events;
  if (Array.isArray(patch?.picker)) safePatch.picker = patch.picker.slice(0, 200);
  if (Array.isArray(patch?.courses)) safePatch.courses = patch.courses.slice(0, 500);
  if (Array.isArray(patch?.materials)) safePatch.materials = patch.materials.slice(0, 5000);
  if (Array.isArray(patch?.materialCollections)) safePatch.materialCollections = patch.materialCollections.slice(0, 500);
  if (Array.isArray(patch?.milestones)) safePatch.milestones = patch.milestones.slice(0, 500);
  if (Array.isArray(patch?.meals)) safePatch.meals = patch.meals;
  if (Array.isArray(patch?.reviews)) safePatch.reviews = patch.reviews;
  if (Array.isArray(patch?.tasks)) safePatch.tasks = patch.tasks;
  if (Array.isArray(patch?.workouts)) safePatch.workouts = patch.workouts;
  if (patch?.health && typeof patch.health === 'object' && patch.health.version === 1) safePatch.health = patch.health;
  if (patch?.bodyProfile && typeof patch.bodyProfile === 'object') safePatch.bodyProfile = patch.bodyProfile;
  if (patch?.nutritionGoals && typeof patch.nutritionGoals === 'object') safePatch.nutritionGoals = patch.nutritionGoals;
  return safePatch;
}

handleApplicationIpc('qishi:state:save', async (event, patch) => {
  personalTools.assertAdmission();
  personalTools.assertLegacy(patch, Boolean(event?.sender));
  if (event?.sender) agendaOwner.assertLegacy(patch);
  if (event?.sender && ['materials', 'materialCollections', 'materialsRoot'].some(key => Object.hasOwn(patch ?? {}, key))) {
    throw new Error('OWNER_CHANGED：请通过资料库保存托管资料');
  }
  const safePatch = sanitizeStatePatch(patch);
  await persistState(safePatch, Number.isInteger(patch?.expectedCalendarRevision) ? patch.expectedCalendarRevision : undefined, patch, Boolean(event?.sender));
  return { ok: true, calendarRevision: stateCache.calendarRevision };
});

handleApplicationIpc('qishi:agenda:commit', (event, request) => {
  const sender = event.sender;
  const owner = sender && BrowserWindow.fromWebContents(sender);
  if (!owner || owner.isDestroyed() || event.senderFrame !== sender.mainFrame || event.senderFrame.url !== sender.getURL()) {
    throw new Error('业务保存仅允许当前应用主页面');
  }
  personalTools.assertAdmission();
  const pending = writeQueue.catch(() => {}).then(async () => {
    await loadStateFile();
    let committed;
    try { committed = agendaOwner.execute(personalStore, request, sanitizeStatePatch); }
    catch (error) { return { ok: false, message: error instanceof Error ? error.message : '保存未通过' }; }
    const { state, result } = committed;
    if (state) { refreshStateCache(state); invalidateAgenda(sender); }
    return result;
  });
  writeQueue = pending;
  return pending;
});

function handlePersonalTools(name, run) {
  handleApplicationIpc(`qishi:personal-tools:${name}`, (event, ...args) => {
    const sender = event?.sender;
    const owner = sender && BrowserWindow.fromWebContents(sender);
    if (!owner || owner.isDestroyed() || event.senderFrame !== sender.mainFrame || event.senderFrame.url !== sender.getURL()) {
      throw new Error('工具操作仅允许当前应用主页面');
    }
    personalTools.assertAdmission();
    const write = () => {
      const pending = writeQueue.catch(() => {}).then(async () => { await loadStateFile(); return run(sender, ...args); });
      writeQueue = pending;
      return pending;
    };
    return name === 'import-backup' ? withMaterialQueue(write) : write();
  });
}

handlePersonalTools('read', sender => {
  if (!toolReaders.has(sender)) {
    toolReaders.add(sender);
    sender.once('destroyed', () => toolReaders.delete(sender));
  }
  return personalTools.snapshot(personalStore);
});
function executeToolCommand(request, extraPatch, checkExtra) {
  return personalTools.execute(personalStore, request, {
    extraPatch, checkExtra, committed: state => {
      refreshStateCache(state);
      if (extraPatch) invalidateAgenda();
    }, publish: change => {
      for (const target of toolReaders) {
        try { if (!target.isDestroyed()) target.send('qishi:personal-tools:changed', change); }
        catch { /* The commit is independent of renderer lifecycle. */ }
      }
    },
  });
}
handlePersonalTools('execute', (_sender, request) => executeToolCommand(request));
handlePersonalTools('import-backup', (_sender, request, legacyPatch) => {
  if (request?.command?.type !== 'importTools' || !Number.isSafeInteger(legacyPatch?.expectedCalendarRevision) ||
      legacyPatch.expectedCalendarRevision !== personalStore.getRevision()) {
    throw new Error('日程已在其他操作中变化，请重新核对备份');
  }
  personalTools.assertLegacy(legacyPatch, true);
  const patch = sanitizeStatePatch(legacyPatch);
  if (Object.hasOwn(legacyPatch, 'materials') || Object.hasOwn(legacyPatch, 'materialsRoot')) {
    throw new Error('备份导入不能直接替换托管文件或资料路径');
  }
  const result = executeToolCommand(request, patch, createBackupImportCheck(personalStore, legacyPatch, patch));
  return { result, calendarRevision: personalStore.getRevision(), wellness: wellnessBasis(personalStore.readState()) };
});

handleApplicationIpc('qishi:calendar:save-week', async (event, startDate, content) => {
  const owner = BrowserWindow.fromWebContents(event.sender);
  if (!owner || owner.isDestroyed() || event.senderFrame !== owner.webContents.mainFrame) throw new Error('请从日历窗口导出');
  if (typeof startDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(startDate) ||
      typeof content !== 'string' || content.length > 8000000 ||
      !content.startsWith('BEGIN:VCALENDAR\r\n') || !content.endsWith('END:VCALENDAR\r\n')) {
    throw new Error('日历内容无效或过大');
  }
  const choice = await dialog.showSaveDialog(owner, {
    title: '保存本周日历', defaultPath: path.join(app.getPath('documents'), `汐刻周日历-${startDate}.ics`),
    filters: [{ name: 'iCalendar', extensions: ['ics'] }],
  });
  if (choice.canceled || !choice.filePath) return false;
  if (path.extname(choice.filePath).toLowerCase() !== '.ics') throw new Error('请选择 .ics 文件');
  await writeExportFile(fs, choice.filePath, content);
  return true;
});

handleApplicationIpc('qishi:calendar:planning-facts', async () => {
  await writeQueue.catch(() => {});
  const state = await loadStateFile();
  return { calendarRevision: state.calendarRevision, courses: state.courses, events: state.events, annotations: state.annotations || [] };
});

handleApplicationIpc('qishi:personal:models', async () => {
  await writeQueue.catch(() => {});
  await loadStateFile();
  return personalStore.listModels();
});

for (const [operation, method] of [['preview', 'previewCourseMetadata'], ['update', 'updateCourseMetadata']]) {
  handleApplicationIpc(`qishi:course-metadata:${operation}`, (event, input) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || owner.isDestroyed() || event.senderFrame !== owner.webContents.mainFrame || event.senderFrame.url !== owner.webContents.getURL()) throw new Error('课程编辑仅允许当前应用主页面使用');
    const pending = writeQueue.catch(() => {}).then(async () => {
      try {
        await loadStateFile();
        const value = personalStore[method](input);
        if (operation === 'update') { stateCache = null; stateLoadPromise = undefined; invalidateAgenda(event.sender); }
        return { ok: true, value };
      } catch (error) {
        const { CourseMetadataError } = require('./course-metadata.mjs');
        return { ok: false, error: error instanceof CourseMetadataError ? error.message : '课程信息保存或读取失败，修改未确认成功，请重试' };
      }
    });
    writeQueue = pending;
    return pending;
  });
}

// Optional Agent preconditions. Check synchronously immediately before the existing write.
function assertProposalBasis(basis, taskId, actions) {
  if (basis === undefined) return;
  if (!basis || !Number.isSafeInteger(basis.expectedRevision) || basis.expectedRevision < 0
    || basis.taskId !== (taskId || null)
    || (basis.taskId === null ? basis.taskRevision !== null : !Number.isSafeInteger(basis.taskRevision) || basis.taskRevision < 0)) {
    throw new Error('草案校验依据缺失，请重新规划');
  }
  const models = personalStore.listModels();
  if (models.revision !== basis.expectedRevision) throw new Error('日程已变化，请重新规划');
  if (basis.taskId !== null) {
    const task = models.tasks.find((item) => item.id === basis.taskId);
    if (!task || task.revision !== basis.taskRevision || !['inbox', 'ready', 'in_progress'].includes(task.status)
      || task.remainingMinutes === 0 || models.calendarBlocks.some((block) => block.taskId === task.id)) {
      throw new Error('任务已变化或已有安排，请重新规划');
    }
    if (task.dueAt !== null && actions.some((action) => action.type === 'upsert'
      && require('./calendar-domain.mjs').interval(action).end > Date.parse(task.dueAt))) {
      throw new Error('安排超出任务截止时间，请重新规划');
    }
  }
  if (basis.memory !== undefined) {
    const snapshot = getMemoryService().getSnapshot();
    const expected = memoryCore.validatePlanningMemoryBasis(basis.memory);
    const record = snapshot.memories.find(item => item.id === expected.preferenceId);
    if (record?.category === 'task_preference' && record.key === 'preferred_focus_minutes') {
      // A single document revision covers both focus minutes and any planning window.
      if (!snapshot.enabled || !record.enabled || snapshot.generation !== expected.generation || snapshot.revision !== expected.revision)
        throw new Error('专注时长偏好已修改或关闭，请重新规划');
    } else {
      memoryCore.assertPlanningMemoryCurrent(expected, getPlanningMemoryContext());
    }
  }
}

handleApplicationIpc('qishi:personal:proposal:create', async (_event, actions, taskId, expectedRevision, basis, newTask) => {
  await writeQueue.catch(() => {});
  await loadStateFile();
  if (expectedRevision !== undefined && expectedRevision !== personalStore.getRevision()) throw new Error('日程已变化，请重新生成草案');
  if (basis !== undefined && basis?.expectedRevision !== expectedRevision) throw new Error('草案版本依据不一致，请重新规划');
  assertProposalBasis(basis, taskId, actions);
  return createGuardedMemoryProposal(actions, taskId, basis, newTask);
});

handleApplicationIpc('qishi:personal:proposal:list', async () => {
  await writeQueue.catch(() => {});
  await loadStateFile();
  return personalStore.listProposals().map(proposal => {
    try {
      assertStoredProposalMemory(proposal.id);
      return proposal;
    } catch {
      // Keep stale drafts discoverable for inspection or rejection. Apply checks again.
      return { ...proposal, memoryReplanRequired: true };
    }
  });
});

handleApplicationIpc('qishi:personal:proposal:update', async (_event, id, actions) => {
  await writeQueue.catch(() => {});
  await loadStateFile();
  return personalStore.updateProposal(id, actions);
});

handleApplicationIpc('qishi:personal:proposal:reject', async (_event, id) => {
  await writeQueue.catch(() => {});
  await loadStateFile();
  return personalStore.rejectProposal(id);
});

handleApplicationIpc('qishi:personal:proposal:preview', async (_event, id, indices) => {
  await writeQueue.catch(() => {});
  await loadStateFile();
  return personalStore.previewProposal(id, new Date(), indices);
});

handleApplicationIpc('qishi:personal:proposal:apply', async (_event, id, indices, basis, overlapConfirmation) => {
  await writeQueue.catch(() => {});
  await loadStateFile();
  if (basis !== undefined) {
    const proposal = personalStore.getProposal(id);
    if (!proposal || proposal.baseRevision !== basis?.expectedRevision) throw new Error('草案版本已变化，请重新规划');
    if (indices !== undefined && !Array.isArray(indices)) throw new Error('请选择有效的草案事项');
    assertProposalBasis(basis, proposal.taskId, proposal.actions.filter((_, index) => indices === undefined || indices.includes(index)));
  }
  assertStoredProposalMemory(id, basis);
  const previous = wellnessBasis(personalStore.readState()).workouts;
  const result = personalStore.applyProposal(id, new Date(), indices, overlapConfirmation);
  stateCache = null;
  stateLoadPromise = undefined;
  const after = personalStore.readState();
  invalidateAgenda(_event?.sender);
  const version = wellnessBasis(after).workouts;
  return previous === version ? result : { ...result, workouts: after.workouts, workoutVersion: version };
});

handleApplicationIpc('qishi:personal:activity', async (_event, command) => {
  await writeQueue.catch(() => {});
  await loadStateFile();
  return personalStore.recordSession(command);
});

handleApplicationIpc('qishi:personal:review:generate', async (_event, localDate, narrative, expectedFacts) => {
  await writeQueue.catch(() => {});
  await loadStateFile();
  return personalStore.reviewDay(localDate, narrative, expectedFacts);
});

handleApplicationIpc('qishi:personal:review:preview', async (_event, localDate) => {
  await writeQueue.catch(() => {});
  await loadStateFile();
  const facts = personalStore.factsForDay(localDate);
  return { ...facts, hasFocusRecord: facts.focusSeconds > 0 || personalStore.focusReview.hasFocusRecord(localDate) };
});

handleApplicationIpc('qishi:personal:plan:capture', async (_event, localDate) => {
  await writeQueue.catch(() => {});
  await loadStateFile();
  return personalStore.captureDailyPlan(localDate);
});

handleApplicationIpc('qishi:personal:review:list', async () => {
  await writeQueue.catch(() => {});
  await loadStateFile();
  return personalStore.listReviews();
});

// For labels only. Persist instants in the original ISO time zone.
function shanghaiDisplayTime(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 19);
}

handleApplicationIpc('qishi:personal:backup', async () => {
  await writeQueue.catch(() => {});
  await loadStateFile();
  const result = await dialog.showSaveDialog({ title: '备份 Personal OS 数据库', defaultPath: path.join(app.getPath('documents'), `汐刻-Personal-OS-${shanghaiDisplayTime().slice(0, 10)}.sqlite`), filters: [{ name: 'SQLite 数据库', extensions: ['sqlite'] }] });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  await personalStore.backupTo(result.filePath);
  return { ok: true, path: result.filePath };
});

async function generateDueDailyReviews(now = new Date()) {
  await writeQueue.catch(() => {});
  await loadStateFile();
  const local = shanghaiDisplayTime(now);
  const today = local.slice(0, 10);
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const dates = [yesterday, ...(local.slice(11, 16) >= '21:30' ? [today] : [])];
  for (const date of dates) {
    if (personalStore.listReviews(100).some((item) => item.date === date)) continue;
    const facts = personalStore.factsForDay(date);
    if (!facts.scheduledBlocks && !facts.addedBlocks && !facts.focusSeconds) continue;
    const narrative = `计划时间块 ${facts.scheduledBlocks} 项，已标记完成 ${facts.completedBlocks} 项；已记录专注 ${Math.floor(facts.focusSeconds / 60)} 分钟。${facts.planSource === 'reconstructed' ? '当天缺少计划快照，计划数根据当前日程重建。' : ''}`;
    personalStore.reviewDay(date, narrative, facts);
  }
}

handleApplicationIpc('qishi:ai-config:save', async (_event, input) => {
  const config = normalizeAiConfig(input);
  const previous = await loadStateFile();
  if (config.apiKey && !safeStorage.isEncryptionAvailable()) throw new Error('系统加密不可用，未覆盖原密钥，请重启后重试');
  const encryptedKey = config.apiKey ? safeStorage.encryptString(config.apiKey).toString('base64') : sameEndpoint(config.endpoint, previous.ai.endpoint) ? previous.ai.encryptedKey : '';
  await persistState({ ai: { endpoint: config.endpoint, model: config.model, encryptedKey } });
  return publicAiConfig({ ...config, encryptedKey });
});

handleApplicationIpc('qishi:ai-config:clear', async () => {
  await persistState({ ai: { ...defaultState.ai, endpoint: '' } });
  return { ok: true };
});

const pendingAi = new Map();
function isDeepSeekEndpoint(endpoint) {
  return new URL(endpoint).hostname === 'api.deepseek.com';
}
function parseAiJsonObject(body, message) {
  let data;
  try { data = JSON.parse(body); }
  catch { throw new Error(message); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(message);
  return data;
}
handleApplicationIpc('qishi:ai-cancel', (event, id) => {
  const pending = pendingAi.get(id);
  if (pending && event?.sender && pending.sender === event.sender) pending.cancel();
});
handleApplicationIpc('qishi:ai-chat', async (event, input) => {
  const controller = new AbortController();
  let cancelled = false;
  let timedOut = false;
  const cancel = () => {
    if (controller.signal.aborted) return;
    cancelled = true;
    controller.abort('user-cancelled');
  };
  const id = input?.requestId;
  if (id !== undefined && (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id) || pendingAi.has(id))) throw Error('请求编号无效');
  if (id) pendingAi.set(id, { sender: event?.sender, controller, cancel });
  let timeout;
  try {
    const config = await requestAiConfig(input);
    if (!config.endpoint) throw new Error('尚未配置 AI 接口');
    if (!Array.isArray(input?.messages) || input.messages.length > 30) throw new Error('消息格式无效');
    // This bridge only forwards function declarations. It never dispatches model output to IPC.
    const tools = input.tools;
    if (tools !== undefined && (!Array.isArray(tools) || tools.length > 32 || input.responseFormat ||
        tools.some(tool => tool?.type !== 'function' || typeof tool.function?.name !== 'string' ||
          !/^[a-zA-Z0-9_-]{1,64}$/.test(tool.function.name) || tool.function.parameters?.type !== 'object') ||
        JSON.stringify(tools).length > 65536)) throw new Error('工具定义无效');
    const base = config.endpoint.replace(/\/+$/, '');
    const target = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
    timeout = setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      controller.abort('timeout');
    }, 180_000);
    // Keep the last access check synchronous with dispatch, after the async config lookup.
    controller.signal.throwIfAborted();
    if (input.knowledgeRevision !== undefined) {
      try { knowledge.assertAccessRevision(input.knowledgeRevision); }
      catch { return { knowledgeRefreshRequired: true }; } // Nothing was sent. The host may rebuild the request.
    }
    const response = await net.fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}) },
      body: JSON.stringify({
        model: config.model, messages: input.messages, max_tokens: 4096,
        ...(tools?.length ? { tools } : {}),
        ...(isDeepSeekEndpoint(config.endpoint) ? { thinking: { type: 'disabled' } } : {}),
        ...(input.responseFormat === 'json' ? { response_format: { type: 'json_object' }, max_tokens: input.responseTokens === 4096 ? 4096 : 1024 } : {}),
      }),
      signal: controller.signal,
    });
    const body = await response.text();
    controller.signal.throwIfAborted();
    if (!response.ok) {
      let detail = '';
      try { detail = JSON.parse(body)?.error?.message || ''; } catch { detail = body.slice(0, 180); }
      throw new Error(response.status === 401 ? '401：API Key 无效或已撤销，请在设置中更换有效密钥' : `AI 接口返回 ${response.status}${detail ? `：${detail}` : ''}`);
    }
    const data = parseAiJsonObject(body, 'AI 接口返回了无效的响应格式（非 JSON 对象），请检查接口地址或网络代理后重试；当前安排未修改');
    const message = Array.isArray(data.choices) ? data.choices[0]?.message : undefined;
    const hasCalls = tools?.length && Array.isArray(message?.tool_calls) && message.tool_calls.length;
    if (!hasCalls && (typeof message?.content !== 'string' || !message.content.trim())) throw new Error('接口已响应，但未返回完整正文；当前安排未修改，可以重试');
    return data;
  } catch (error) {
    if (cancelled || controller.signal.reason === 'user-cancelled') throw new Error('AI 请求已取消');
    if (timedOut || controller.signal.aborted || error?.name === 'AbortError') throw new Error('AI 生成超时（已等待 180 秒）。基础连接可能正常，但完整排程耗时较长或服务繁忙；请重试，或减少本次安排的事项。原日程未被修改。');
    throw error;
  } finally {
    if (id) pendingAi.delete(id);
    clearTimeout(timeout);
  }
});

handleApplicationIpc('qishi:ai-test', async (_event, input) => {
  let timedOut = false;
  try {
    const config = await requestAiConfig(input);
    if (!config.endpoint) return { ok: false, error: '请先填写接口地址' };
    const deepSeek = isDeepSeekEndpoint(config.endpoint);
    if (deepSeek && !config.apiKey) return { ok: false, error: '请先填写 DeepSeek API Key' };
    const base = config.endpoint.replace(/\/+$/, '');
    const target = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort('timeout');
    }, 20_000);
    try {
      const response = await net.fetch(target, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}) }, body: JSON.stringify({ model: config.model, messages: [{ role: 'user', content: '请只回复：连接成功' }], max_tokens: 64, ...(deepSeek ? { thinking: { type: 'disabled' } } : {}) }), signal: controller.signal });
      const body = await response.text();
      controller.signal.throwIfAborted();
      if (!response.ok) {
        let detail = '';
        try { detail = JSON.parse(body)?.error?.message || ''; } catch { detail = body.slice(0, 180); }
        return { ok: false, error: `${response.status}${detail ? `：${detail}` : ''}` };
      }
      const data = parseAiJsonObject(body, '接口返回了无效的响应格式（非 JSON 对象），请检查接口地址或网络代理');
      const content = Array.isArray(data.choices) ? data.choices[0]?.message?.content : undefined;
      if (typeof content !== 'string' || !content.trim()) return { ok: false, error: '接口已响应，但未返回正文，请检查模型配置' };
      return { ok: true, model: typeof data.model === 'string' && data.model.trim() ? data.model : config.model, message: content };
    } finally { clearTimeout(timeout); }
  } catch (error) {
    return { ok: false, error: timedOut || error?.name === 'AbortError' ? '连接超时，请检查网络' : (error?.message || '连接失败') };
  }
});

function validateBackup(input) {
  if (!input || input.schema !== 'qishi.schedule' || !Array.isArray(input.events) || !Array.isArray(input.courses) || !Array.isArray(input.milestones) || !Array.isArray(input.picker)) throw new Error('不是有效的汐刻日程文件');
  const serialized = JSON.stringify(input, null, 2);
  if (serialized.length > 2_000_000) throw new Error('日程文件过大');
  return serialized;
}

function startupExecutable() {
  return process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
}

function readStartupSetting() {
  if (process.platform !== 'win32') return false;
  const settings = app.getLoginItemSettings({ path: startupExecutable(), args: [] });
  return Boolean(settings.openAtLogin || settings.executableWillLaunchAtLogin);
}

handleApplicationIpc('qishi:startup:get', () => {
  try { return { enabled: readStartupSetting() }; }
  catch (error) { return { enabled: false, error: error?.message || '无法读取 Windows 开机启动设置' }; }
});

handleApplicationIpc('qishi:startup:set', (_event, enabled) => {
  if (process.platform !== 'win32') return { enabled: false };
  try {
    const executable = startupExecutable();
    app.setLoginItemSettings({ openAtLogin: Boolean(enabled), enabled: Boolean(enabled), path: executable, args: [] });
    return { enabled: readStartupSetting() };
  } catch (error) {
    return { enabled: false, error: error?.message || 'Windows 未能保存开机启动设置' };
  }
});


require('../modules/knowledge/main.cjs').registerManagedMaterials({
  app, shell, handleMaterial, loadStateFile, persistState, chooseLocalFiles, readStateCache: () => stateCache,
  fileSystem: fs,
  checkSyncBasis: (event, request) => { if (event?.sender) personalTools.assertLegacy(request, true); },
  externalRoots: () => knowledge.registeredRoots?.() ?? [],
});

handleApplicationIpc('qishi:data:export', async (_event, data) => {
  const serialized = validateBackup(data);
  const result = await dialog.showSaveDialog({ title: '导出汐刻日程', defaultPath: path.join(app.getPath('documents'), `汐刻日程-${shanghaiDisplayTime().slice(0, 10)}.json`), filters: [{ name: '汐刻日程 JSON', extensions: ['json'] }] });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  await fs.writeFile(result.filePath, serialized, 'utf8');
  return { ok: true, path: result.filePath };
});

handleApplicationIpc('qishi:data:import', async () => {
  const result = await chooseLocalFiles({ title: '导入汐刻日程', properties: ['openFile'], filters: [{ name: '汐刻日程 JSON', extensions: ['json'] }] });
  if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
  const raw = await fs.readFile(result.filePaths[0], 'utf8');
  if (raw.length > 2_000_000) throw new Error('日程文件过大');
  const data = JSON.parse(raw);
  validateBackup(data);
  return { ok: true, data };
});

handleApplicationIpc('qishi:data:backup', async (_event, data) => {
  const serialized = validateBackup(data);
  const backupDirectory = path.join(app.getPath('documents'), '汐刻备份');
  await fs.mkdir(backupDirectory, { recursive: true });
  const stamp = shanghaiDisplayTime().replace(/[:T]/g, '-');
  const target = path.join(backupDirectory, `汐刻备份-${stamp}.json`);
  await fs.writeFile(target, serialized, 'utf8');
  return { ok: true, path: target };
});

handleApplicationIpc('qishi:notify', (_event, title, body) => {
  if (!Notification.isSupported()) return { ok: false };
  const safeTitle = typeof title === 'string' ? title.slice(0, 80) : '汐刻提醒';
  const safeBody = typeof body === 'string' ? body.slice(0, 240) : '';
  new Notification({ title: safeTitle, body: safeBody, icon: path.join(__dirname, 'icon.png') }).show();
  return { ok: true };
});

function developerRendererUrl() {
  if (app.isPackaged || !process.env.QISHI_DESKTOP_DEV_URL) return null;
  const url = new URL(process.env.QISHI_DESKTOP_DEV_URL);
  if (url.protocol !== 'http:' || url.hostname !== 'localhost' || !url.port ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('桌面开发页面只能使用 http://localhost:<port>/');
  }
  return url.href;
}

function createWindow() {
  const developerUrl = developerRendererUrl();
  const rendererDirectory = path.join(__dirname, '..', 'desktop-dist');
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1060,
    minHeight: 700,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#d8e4e8',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      ...(developerRestart ? { additionalArguments: ['--qishi-dev-restart', ...(developerDiagnostics ? ['--qishi-dev-diagnostics'] : [])] } : {}),
    },
  });

  developerRestart?.attach(window);
  developerDiagnostics?.attach(window);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== window.webContents.getURL()) event.preventDefault();
  });
  window.once('ready-to-show', () => window.show());
  if (developerUrl) {
    void window.loadURL(developerUrl).then(() => console.log(`Developer Runtime: ${developerUrl}`)).catch((error) => {
      console.error('桌面开发页面加载失败', error);
      app.quit();
    });
  } else {
    void window.loadFile(path.join(rendererDirectory, 'index.html'));
  }
}

if (!app.requestSingleInstanceLock()) {
  if (!app.isPackaged && process.env.QISHI_DESKTOP_DEV_URL) {
    console.error('已有桌面实例正在运行，请先关闭该实例，再启动 pnpm desktop:dev。');
    app.exit(1);
  } else {
    app.quit();
  }
} else {
  app.setAppUserModelId('cn.qishi.calendar');
  let drained = false;
  let draining;
  app.on('before-quit', event => {
    if (drained) return;
    event.preventDefault();
    quitting = true;
    personalTools.freeze();
    draining ??= (async () => {
      courseImporter.close();
      await materialQueue.catch(() => {});
      await writeQueue.catch(() => {});
      await stateLoadPromise?.catch(() => {});
      if (knowledge.isInitialized()) await knowledge.close();
      personalStore?.close();
      drained = true;
      app.quit();
    })().catch(error => { draining = undefined; console.error('关闭档案失败', error); });
  });
  void app.whenReady().then(() => {
    if (developerRendererUrl() && process.connected && process.env.QISHI_DEV_RESTART_SESSION) {
      const { createDeveloperRestart } = require('./dev-restart/main-bridge.cjs');
      developerRestart = createDeveloperRestart({ app, ipcMain, process, url: developerRendererUrl(),
        queues: () => [writeQueue, materialQueue, knowledge.whenIdle(), ...(stateLoadPromise ? [stateLoadPromise] : [])],
        hasPendingProposal: () => Boolean(personalStore?.db?.prepare("SELECT 1 FROM plan_proposals WHERE status='pending' AND expires_at>? LIMIT 1").get(new Date().toISOString())),
        closeStore: () => personalStore?.close(),
      });
      const { createDiagnosticsService } = require('./dev-diagnostics/diagnostics-service.cjs');
      const { registerDiagnosticsBridge } = require('./dev-diagnostics/ipc-bridge.cjs');
      const { captureRuntimeIdentity } = require('./dev-diagnostics/build-identity.cjs');
      const { createDiagnosticExporter } = require('./dev-diagnostics/diagnostic-export.cjs');
      const runtimeDirectory = path.join(__dirname, '..', 'desktop-dist');
      const service = createDiagnosticsService({ process, runtimeDirectory,
        desktopDataDirectory,
        runtimeIdentity: captureRuntimeIdentity(__dirname, runtimeDirectory),
        store: () => personalStore, paused: () => developerRestart.isLocked(), restart: () => developerRestart.getState(),
        resources: () => ({ memory: memoryService, proactive: proactiveExperience, memoryLoaded: Boolean(memoryCore), proactiveLoaded: Boolean(proactiveCore) }),
        notify: () => developerDiagnostics?.notify(),
      });
      const exportSummary = createDiagnosticExporter({ getSnapshot: service.getSnapshot,
        showSaveDialog: (owner, options) => dialog.showSaveDialog(owner, options), writeFile: fs.writeFile,
        run: callback => developerRestart.run('qishi:dev-diagnostics:export', callback), paused: () => developerRestart.isLocked(),
      });
      developerDiagnostics = { ...service, ...registerDiagnosticsBridge({ ipcMain, url: developerRendererUrl(), getSnapshot: service.getSnapshot, exportSummary }) };
    }
    createWindow();
    const reviewTimer = setInterval(() => void runDailyReview().catch((error) => console.error('每日复盘生成失败', error)), 15 * 60 * 1000);
    reviewTimer.unref?.();
    setTimeout(() => void runDailyReview().catch((error) => console.error('每日复盘生成失败', error)), 5000);
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on('second-instance', () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (window) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
