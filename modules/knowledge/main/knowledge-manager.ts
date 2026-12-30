import { randomUUID } from 'node:crypto';
import { KnowledgeDatabase } from './knowledge-database';
import { resolveKnowledgeFolder, scanKnowledgeFolder } from './knowledge-indexer';
import { knowledgeFileType, type KnowledgeFileQuery } from '../contracts/knowledge-types';
import { ParserQueue } from './parser/parser-queue';
import { createWorkerExecutor } from './parser/worker-executor';
import type { DocumentExecutor, ParserFile } from '../contracts/parser/document-types';
import { ClassificationQueue } from './classification/classification-queue';
import { createClassificationProvider } from './classification/classification-provider';
import type { ClassificationAiConfig, ClassificationProvider, KnowledgeCategory } from '../contracts/classification/classification-types';
import type { KnowledgeContextRequest, KnowledgeContextResult, KnowledgeToolRequest, KnowledgeToolResult } from '../contracts/retrieval';
import { checkKnowledgeContext, runKnowledgeTool } from './retrieval';
import { SearchService } from './search/search-service';
import { checkSearchSource } from './search/search-source';
import type { KnowledgeSearchQuery, SearchLocation } from '../contracts/search/search-types';
import { validateHash } from './parser/document-store';
import { KnowledgeCitationResolver } from './citation/knowledge-citation-resolver';
import type { KnowledgeCitation, KnowledgeCitationSource } from '../contracts/citation/citation-types';
import { AnalysisQueue } from './analysis/analysis-queue';
import { createDocumentAnalyzer } from './analysis/document-analyzer';
import { normalizeCourses } from './analysis/course-association';
import { AnalysisError, type AnalysisBatchRequest, type AnalysisBatchResult, type DocumentAnalyzer, type DocumentCategory, type KnowledgeCourse } from '../contracts/analysis/analysis-types';
import type { AssignmentSection } from '../contracts/assignment/assignment-types';
import { CURRENT_PARSER_VERSION } from '../contracts/parser/document-types';
import { verifyCitationSource } from './citation/citation-source';
import { explorerView } from './explorer/explorer-view';
import { assignmentLocation } from './explorer/explorer-metadata';
import type { ExplorerQuery, ExplorerResult } from '../contracts/explorer/explorer-types';
import { DOCUMENT_CATEGORIES } from '../contracts/analysis/analysis-types';
import { AssignmentTaskSources } from './tasks/assignment-task-source';
import { normalizeTaskKnowledgeSource, type TaskKnowledgeSource } from '../../tasks/domain.mjs';

/** All mutations are serialized; disk I/O yields to Electron and commits have no async gaps. */
export class KnowledgeManager {
  private readonly database: KnowledgeDatabase;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private accessRevision = randomUUID();
  private closing: Promise<void> | null = null;
  private readonly parserQueue: ParserQueue;
  private readonly classificationQueue: ClassificationQueue;
  private readonly classificationProvider: ClassificationProvider;
  private readonly searchService: SearchService;
  private readonly citationResolver: KnowledgeCitationResolver;
  private readonly analysisQueue: AnalysisQueue;
  private readonly documentAnalyzer: DocumentAnalyzer;
  private readonly getCourses: () => Promise<unknown>;
  private courses: KnowledgeCourse[] = [];
  private recognition: Promise<void> = Promise.resolve();
  private readonly recognitionStates = new Map<string, ExplorerResult['recognition']>();

  constructor(filename: string, options: { parserWorkerPath?: string; executeDocument?: DocumentExecutor;
    getAiConfig?: () => Promise<ClassificationAiConfig>; classificationFetch?: typeof fetch;
    classificationProvider?: ClassificationProvider; classificationTimeoutMs?: number;
    searchWorkerPath?: string; searchTimeoutMs?: number; getCourses?: () => Promise<unknown>;
    documentAnalyzer?: DocumentAnalyzer; analysisFetch?: typeof fetch; analysisTimeoutMs?: number } = {}) {
    this.database = new KnowledgeDatabase(filename);
    this.parserQueue = new ParserQueue(this.database.documents, hash => this.parserFile(hash),
      options.executeDocument ?? createWorkerExecutor(options.parserWorkerPath));
    this.classificationProvider = options.classificationProvider ?? createClassificationProvider(
      options.getAiConfig ?? (() => Promise.resolve({ endpoint: '', model: '', apiKey: '' })), options.classificationFetch);
    this.classificationQueue = new ClassificationQueue(this.database.classifications, this.database.documents,
      this.classificationProvider, hash => this.database.hasActiveFile(hash), options.classificationTimeoutMs);
    this.searchService = new SearchService(filename, options.searchWorkerPath, options.searchTimeoutMs);
    this.citationResolver = new KnowledgeCitationResolver(this.database.citations, hash => this.database.getFile(hash), () => this.database.listFolders());
    this.getCourses = options.getCourses ?? (() => Promise.resolve([]));
    this.documentAnalyzer = options.documentAnalyzer ?? createDocumentAnalyzer(options.getAiConfig ?? (() => Promise.resolve({ endpoint: '', model: '', apiKey: '' })), options.analysisFetch);
    this.analysisQueue = new AnalysisQueue(this.database.profiles, this.documentAnalyzer,
      hash => ({ file: this.database.getFile(hash), folders: this.database.listFolders(), courses: this.courses }), () => this.listKnowledgeCourses(), options.analysisTimeoutMs);
  }

  private parserFile(hash: string): ParserFile | null {
    const file = this.database.getFile(hash);
    if (!file?.locations.length) return null;
    const folders = this.database.listFolders();
    return { hash: file.hash, filename: file.filename, extension: file.extension,
      locations: file.locations.map(item => ({ path: item.path, rootPath: folders.find(folder => folder.id === item.sourceFolderId)!.path,
        extension: item.extension })) };
  }

  private enqueue<T>(operation: () => T | Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error('资料索引服务已关闭'));
    const result = this.queue.catch(() => {}).then(operation);
    this.queue = result;
    return result;
  }

  // Invalidate earlier results in the same synchronous step as the folder commit.
  private commitFolderChange<T>(write: () => T): T {
    const result = write();
    this.accessRevision = randomUUID();
    return result;
  }

  addFolder(folderPath: string) {
    return this.enqueue(async () => {
      const resolved = await resolveKnowledgeFolder(folderPath);
      return this.commitFolderChange(() => this.database.addFolder(resolved));
    });
  }
  removeFolder(id: string) {
    return this.enqueue(() => this.commitFolderChange(() => this.database.removeFolder(id)));
  }
  setFolderEnabled(id: string, enabled: boolean) {
    return this.enqueue(() => this.commitFolderChange(() => this.database.setFolderEnabled(id, enabled)));
  }
  private readonly scans = new Map<string, {
    controller: AbortController; checked: number; phase: string;
  }>();

  scanProgress(scanId: string) {
    const state = this.scans.get(scanId);
    return state ? { checked: state.checked, phase: state.phase } : null;
  }

  cancelScan(scanId: string) {
    const state = this.scans.get(scanId);
    if (!state || state.controller.signal.aborted) return false;
    state.controller.abort();
    return true;
  }

  scanFolder(id: string, options: { recognize?: boolean; scanId?: string } = {}) {
    const scanId = options?.scanId ?? randomUUID();
    if (typeof scanId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(scanId) || this.scans.has(scanId)) {
      return Promise.reject(new Error('无效或重复的扫描编号'));
    }
    const state = { controller: new AbortController(), phase: '等待扫描', checked: 0 };
    this.scans.set(scanId, state);
    const signal = state.controller.signal;
    return this.enqueue(async () => {
      signal.throwIfAborted();
      if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => key !== 'recognize' && key !== 'scanId') || typeof options.recognize !== 'undefined' && typeof options.recognize !== 'boolean') throw new Error('扫描参数无效');
      const folder = this.database.getFolder(id);
      if (!folder.enabled) throw new Error('该目录已暂停索引');
      state.phase = '正在检查文件';
      const scan = await scanKnowledgeFolder(folder.path, id, {
        signal, checked: count => { state.checked = count; },
      });
      signal.throwIfAborted();
      this.scans.delete(scanId); // synchronous snapshot publication starts here
      const updated = this.commitFolderChange(() =>
        this.database.replaceFolderSnapshot(id, scan.files, new Date().toISOString(), scan.directories));
      if (options.recognize && !this.closed) this.scheduleRecognition(id);
      return { folder: updated,
        scannedFiles: scan.files.length, skippedLinks: scan.skippedLinks };
    }).catch(error => {
      if (signal.aborted) throw new Error('扫描已取消，保留原索引');
      throw error;
    }).finally(() => {
      if (this.scans.get(scanId) === state) this.scans.delete(scanId);
    });
  }
  private scheduleRecognition(id: string) {
    const state = { running: true, processed: 0, total: 0 }; this.recognitionStates.set(id, state);
    this.recognition = this.recognition.catch(() => {}).then(async () => {
      const nodes = [...new Map(this.database.explorer.snapshot(id).filter(node => node.kind === 'file' && !node.missing && knowledgeFileType(node.extension) !== 'unknown').map(node => [node.hash!, node])).values()];
      state.total = nodes.length;
      try { for (const node of nodes) {
        if (this.closed) break;
        try {
          const file = this.database.getFile(node.hash!); if (!file) continue;
          const status = this.database.documents.getStatus(file.hash);
          const needsParse = !status || status.status !== 'failed' && status.parserVersion !== CURRENT_PARSER_VERSION;
          if (needsParse) this.parserQueue.enqueueParse(file.hash);
          await this.parserQueue.whenIdle();
          if (this.closed) break;
          if (this.database.getFile(file.hash) && this.database.documents.getStatus(file.hash)?.status === 'completed' && (needsParse || node.recognizedHash !== file.hash)) {
            this.database.assignments.detectAssignmentSections(`document_${file.hash}`);
            this.database.explorer.markRecognized(file.hash);
          }
        } catch { /* A failed parse/detection never stops other files or removes the index. */ }
        finally { state.processed++; }
      } } finally { state.running = false; }
    });
  }
  listExplorerDirectories(folderId: string) { this.database.getFolder(folderId); return this.database.explorer.directories(folderId); }
  private explorerCache?: {
    revision: string;
    value: ReturnType<KnowledgeManager['buildExplorerView']>;
  };

  private buildExplorerView() {
    const folders = this.database.listFolders(), sections = new Map<string, ReturnType<typeof this.database.assignments.getAssignmentSections>>();
    const global = folders.flatMap(root => this.database.explorer.snapshot(root.id).map(node => {
      const file = explorerView(node, folders, this.courses);
      if (node.kind === 'file' && !node.missing && node.assignmentCount) {
        let found = sections.get(node.hash!);
        if (!found) { found = this.database.assignments.getAssignmentSections(`document_${node.hash}`); sections.set(node.hash!, found); }
        file.assignmentLocations = found.filter(section => section.status === 'candidate' || section.status === 'confirmed').map(section => ({ id: section.id, sectionType: section.sectionType, status: section.status, pageStart: section.pageStart, pageEnd: section.pageEnd, location: assignmentLocation(section) }));
      }
      file.assignmentCount = file.assignmentLocations.filter(section => section.sectionType !== 'solution').length;
      file.hasAssignment = file.assignmentLocations.some(section => section.sectionType === 'assignment' && section.status === 'confirmed');
      return file;
    }));
    const globalActive = global.filter(node => node.kind === 'file' && !node.missing);
    const groups = new Map<string, { course: string; total: number; categories: Map<string, number>; sources: Map<string, { source: typeof globalActive[number]['source']; total: number; categories: Map<string, number> }> }>();
    for (const file of globalActive) {
      const name = file.course.courseName ?? '待确认', group = groups.get(name) ?? { course: name, total: 0, categories: new Map(), sources: new Map() }; group.total++;
      const key = file.category === 'course_material' ? 'lecture_slide' : file.category;
      group.categories.set(key, (group.categories.get(key) ?? 0) + 1);
      if (file.assignmentCount && key !== 'assignment') group.categories.set('assignment', (group.categories.get('assignment') ?? 0) + 1);
      if (key !== 'solution' && file.assignmentLocations.some(section => section.sectionType === 'solution' || section.sectionType === 'mixed')) group.categories.set('solution', (group.categories.get('solution') ?? 0) + 1);
      const source = group.sources.get(file.source.key) ?? { source: file.source, total: 0, categories: new Map() }; source.total++;
      source.categories.set(key, (source.categories.get(key) ?? 0) + 1);
      if (file.assignmentCount && key !== 'assignment') source.categories.set('assignment', (source.categories.get('assignment') ?? 0) + 1);
      if (key !== 'solution' && file.assignmentLocations.some(section => section.sectionType === 'solution' || section.sectionType === 'mixed')) source.categories.set('solution', (source.categories.get('solution') ?? 0) + 1);
      group.sources.set(file.source.key, source);
      groups.set(name, group);
    }
    return { global,
      groups: [...groups.values()].sort((a,b) => a.course.localeCompare(b.course, 'zh-CN')).map(group => ({ course: group.course, total: group.total, categories: [...group.categories].map(([category, count]) => ({ category, count })),
        sources: [...group.sources.values()].sort((a,b) => a.source.path.localeCompare(b.source.path, 'zh-CN')).map(source => ({ ...source, categories: [...source.categories].map(([category, count]) => ({ category, count })) })) })),
      reviewCount: new Set(globalActive.filter(node => node.needsReview).map(node => node.hash)).size,
    };
  }
  browseExplorer(options: ExplorerQuery): ExplorerResult {
    if (!options || typeof options !== 'object') throw new Error('浏览参数无效');
    const { folderId, directoryKey = '', query = '', category = '', course = '', sourceKey = '', pendingOnly = false, sort = 'name', direction = 'asc', limit = 25, offset = 0 } = options;
    if (typeof folderId !== 'string') throw new Error('浏览参数无效');
    const folder = folderId ? this.database.getFolder(folderId) : null;
    if ([directoryKey, query, category, course, sourceKey].some(value => typeof value !== 'string' || value.length > 32768) || query.length > 500 || typeof pendingOnly !== 'boolean' || (options.failedOnly !== undefined && typeof options.failedOnly !== 'boolean')
      || !['name','extension','course','size','modifiedAt','status'].includes(sort) || !['asc','desc'].includes(direction)
      || !Number.isInteger(limit) || limit < 1 || limit > 100 || !Number.isInteger(offset) || offset < 0
      || category && ![...DOCUMENT_CATEGORIES, 'assignments'].includes(category)) throw new Error('浏览参数无效');
    const revision = JSON.stringify([this.database.explorerRevision(), this.courses]);
    if (this.explorerCache?.revision !== revision) {
      this.explorerCache = { revision, value: this.buildExplorerView() };
    }
    const { global, groups, reviewCount } = this.explorerCache.value;
    const all = folderId ? global.filter(node => node.folderId === folderId) : global;
    const files = all.filter(node => node.kind === 'file'), active = files.filter(node => !node.missing);
    const summary: ExplorerResult['summary'] = { files: active.length, types: {}, recognized: 0, pending: 0, failed: 0, unsupported: 0, missing: files.length - active.length };
    for (const file of active) {
      summary.types[file.extension || '无扩展名'] = (summary.types[file.extension || '无扩展名'] ?? 0) + 1;
      if (file.category === 'unknown' || file.category === 'other' && file.categorySource !== 'user') summary.pending++; else summary.recognized++;
      if (file.status === 'failed') summary.failed++; if (file.status === 'unsupported') summary.unsupported++;
    }
    const current = directoryKey || (folder ? this.database.explorer.directories(folder.id).find(node => node.parentKey === '')?.key : '') || '';
    let filtered = all.filter(node => node.key !== current && (!options.failedOnly || (!node.missing && node.status === 'failed')) && (!folder || options.failedOnly || query || category || course || sourceKey || pendingOnly ? node.kind === 'file' : node.parentKey === current)
      && (!query || `${node.name}\n${node.path}`.toLowerCase().includes(query.trim().toLowerCase()))
      && (!category || node.category === category || category === 'lecture_slide' && node.category === 'course_material' || (category === 'assignment' || category === 'assignments') && node.assignmentCount > 0 || category === 'solution' && node.assignmentLocations.some(section => section.sectionType === 'solution' || section.sectionType === 'mixed'))
      && (!course || (node.course.courseName ?? '待确认') === course) && (!sourceKey || node.source.key === sourceKey) && (!pendingOnly || node.needsReview));
    filtered.sort((a, b) => a.kind !== b.kind ? a.kind === 'directory' ? -1 : 1 : (direction === 'desc' ? -1 : 1) *
      (sort === 'size' ? a.size - b.size : String(sort === 'course' ? a.course.courseName ?? '' : a[sort]).localeCompare(String(sort === 'course' ? b.course.courseName ?? '' : b[sort]), 'zh-CN', { numeric: true })) || a.key.localeCompare(b.key));
    if (pendingOnly) filtered = [...new Map(filtered.map(node => [node.hash, node])).values()];
    const entries = structuredClone(filtered.slice(offset, offset + limit));
    if (options.failedOnly) {
      for (const entry of entries) {
        if (!entry.hash) continue;
        const status = this.database.documents.getStatus(entry.hash);
        entry.failure = { code: status?.errorCode || '', reason: status?.errorMessage || '未能解析文件' };
      }
    }
    return { entries, total: filtered.length, summary,
      groups: structuredClone(groups), reviewCount,
      recognition: this.recognitionStates.get(folderId) ?? { running: false, processed: 0, total: 0 } };
  }
  getExplorerFile(folderId: string, key: string) {
    this.database.getFolder(folderId); if (typeof key !== 'string' || key.length > 32768) throw new Error('文件位置无效');
    const node = this.database.explorer.get(folderId, key); if (!node || node.kind !== 'file' || node.missing) throw new Error('文件已不存在，请重新扫描');
    const file = this.database.getFile(node.hash!); if (!file || !file.locations.some(location => location.sourceFolderId === folderId && location.path === node.path)) throw new Error('文件已不在索引中');
    return { ...file, path: node.path, filename: node.name, extension: node.extension, sourceFolderId: folderId, document: this.getStatus(file.hash), profile: this.getDocumentProfile(file.hash),
      classification: this.getClassification(file.hash), assignmentSections: this.getAssignmentSections(`document_${file.hash}`) };
  }
  resolveExplorerFile(folderId: string, key: string) {
    return this.enqueue(async () => {
      const file = this.getExplorerFile(folderId, key);
      const current = await verifyCitationSource({ ...file, locations: file.locations.filter(location => location.sourceFolderId === folderId && location.path === file.path) }, this.listFolders(), { maxBytes: Number.MAX_SAFE_INTEGER });
      if (current.status !== 'valid') throw new Error(current.reason);
      if (this.getExplorerFile(folderId, key).hash !== file.hash) throw new Error('文件已变化，请重新扫描');
      return current;
    });
  }
  // Reads can show the last committed snapshot while a scan is running.
  listFolders() { return this.database.listFolders(); }
  listFiles(options?: KnowledgeFileQuery) {
    const page = this.database.listFiles(options);
    return { ...page, files: page.files.map(file => ({ ...file, document: this.database.documents.getStatus(file.hash),
      classification: this.database.classifications.get(file.hash), profile: this.getDocumentProfile(file.hash),
      assignmentSections: this.database.assignments.getAssignmentSections(`document_${file.hash}`) })) };
  }
  searchFiles(query: string, options?: Omit<KnowledgeFileQuery, 'query'>) { return this.listFiles({ ...options, query }); }
  parseFile(fileHash: string) {
    if (this.closed) throw new Error('资料索引服务已关闭');
    return this.parserQueue.enqueueParse(fileHash);
  }
  getStatus(fileHash: string) { return this.parserQueue.getStatus(fileHash); }
  getDocumentContent(fileHash: string) { return this.database.documents.getDocumentContent(fileHash); }
  getPageText(fileHash: string, pageNumber: number) { return this.database.documents.getPageText(fileHash, pageNumber); }
  detectAssignmentSections(documentId: string) { return this.enqueue(() => this.database.assignments.detectAssignmentSections(documentId)); }
  redetectAssignmentSections(documentId: string) { return this.enqueue(() => this.database.assignments.detectAssignmentSections(documentId, true)); }
  detectPageCandidates(documentId: string) { return this.database.assignments.detectPageCandidates(documentId); }
  getAssignmentSections(documentId: string) { return this.database.assignments.getAssignmentSections(documentId); }
  prepareAssignmentTask(sectionId:string) {
    return this.enqueue(async()=>{
      await this.listKnowledgeCourses();
      const prepared=await new AssignmentTaskSources(this.database,this.citationResolver).prepare(sectionId);
      const association=this.getDocumentProfile(prepared.section.fileHash).course;
      const course=association.match==='title_stem'?null:association;
      return normalizeTaskKnowledgeSource({kind:'knowledge_assignment',fileHash:prepared.section.fileHash,documentId:prepared.section.documentId,
        sectionId:prepared.section.id,citationId:prepared.citation.citationId,parserVersion:prepared.section.sourceParserVersion,
        sectionFingerprint:prepared.sectionFingerprint,pageStart:prepared.section.pageStart,pageEnd:prepared.section.pageEnd,
        filename:prepared.file.filename,courseId:course?.courseId??null,courseName:course?.courseName??null});
    });
  }
  resolveAssignmentTask(source:TaskKnowledgeSource) { return this.enqueue(()=>new AssignmentTaskSources(this.database,this.citationResolver).resolve(source)); }
  withAssignmentTaskSource<T>(input:TaskKnowledgeSource, commit:(source:TaskKnowledgeSource)=>T) {
    return this.enqueue(async()=>{
      const source=normalizeTaskKnowledgeSource(input);
      await this.listKnowledgeCourses();
      const checked=await new AssignmentTaskSources(this.database,this.citationResolver).resolve(source);
      if (!checked.valid || !checked.file) throw new Error(checked.reason || '作业来源不可用，请重新确认');
      const association=this.getDocumentProfile(source.fileHash).course;
      const course=association.match==='title_stem'?null:association;
      // The synchronous Task write completes before queued source reviews/removals can run.
      return commit({...source,filename:checked.file.filename,courseId:course?.courseId??null,courseName:course?.courseName??null});
    });
  }
  validateSection(section: AssignmentSection | string) { return this.database.assignments.validateSection(section); }
  reviewAssignmentSection(id: string, status: 'confirmed' | 'rejected') { return this.enqueue(() => this.database.assignments.review(id, status)); }
  createAssignmentCitation(id: string, pageNumber?: number) {
    return this.enqueue(async () => {
      const source = this.database.assignments.citationSource(id, pageNumber);
      const citation = await this.citationResolver.createCitation(source);
      const checked = this.database.assignments.validateSection(id);
      if (!checked.valid) throw new Error(checked.reason);
      return citation;
    });
  }
  classifyFile(fileHash: string) {
    if (this.closed) throw new Error('资料索引服务已关闭');
    return this.classificationQueue.enqueue(fileHash);
  }
  getClassification(fileHash: string) { return this.database.classifications.get(fileHash); }
  async getClassifierInfo() {
    try { const profile = await this.classificationProvider.getProfile(); return { configured: true, service: profile.service, model: profile.model }; }
    catch { return { configured: false, service: '', model: '' }; }
  }
  setFileCategory(fileHash: string, category: KnowledgeCategory, basedOnId?: string | null) {
    return this.enqueue(() => this.database.classifications.setReview(fileHash, category, basedOnId));
  }
  clearFileCategory(fileHash: string) { return this.enqueue(() => this.database.classifications.clearReview(fileHash)); }
  async listKnowledgeCourses() {
    if (this.closed) throw new AnalysisError('CLOSED', '资料服务已关闭');
    try { this.courses = normalizeCourses(await this.getCourses()); } catch { this.courses = []; }
    return this.courses.map(course => ({ ...course }));
  }
  async getAnalyzerInfo() {
    try { const identity = await this.documentAnalyzer.getIdentity(); return { configured: true, service: identity.service, model: identity.model }; }
    catch { return { configured: false, service: '', model: '' }; }
  }
  analyzeFile(hash: string, force = false) { return this.analysisQueue.enqueue(hash, force); }
  getDocumentProfile(hash: string) { return this.database.profiles.view(hash, this.database.getFile(hash), this.database.listFolders(), this.courses); }
  setProfileOverride(hash: string, value: { category: DocumentCategory | null; courseName: string | null }) { return this.enqueue(() => this.database.profiles.setOverride(hash, value)); }
  setProfileOverrides(items: import('../contracts/analysis/analysis-types').ProfileOverrideChange[]) { return this.enqueue(() => this.database.profiles.setOverrides(items)); }
  clearProfileOverride(hash: string) { return this.enqueue(() => this.database.profiles.clearOverride(hash)); }
  analyzeUnanalyzed(options: AnalysisBatchRequest = {}): Promise<AnalysisBatchResult> {
    return this.enqueue(async () => {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new AnalysisError('INVALID_REQUEST', '批量分析参数无效');
    const { folderId = '', limit = 20 } = options;
    if (typeof folderId !== 'string' || folderId.length > 100 || !Number.isInteger(limit) || limit < 1 || limit > 50) throw new AnalysisError('INVALID_REQUEST', '每批最多分析 50 个文件');
    if (folderId) this.database.getFolder(folderId);
    const candidates = this.database.profiles.candidates(folderId, limit), result = { queued: 0, remaining: candidates.total, skipped: 0, errors: [] as string[] };
    for (const hash of candidates.hashes) {
      try { const next = await this.analyzeFile(hash); if (next.status === 'completed') result.skipped++; else result.queued++; }
      catch (error) { result.skipped++; if (result.errors.length < 3) result.errors.push(error instanceof AnalysisError ? error.message : '部分文件无法加入分析队列'); }
    }
      result.remaining = this.database.profiles.candidates(folderId, 1).total; return result;
    });
  }
  knowledgeTool(request: KnowledgeToolRequest): Promise<KnowledgeToolResult> {
    // Serialize with folder rescans and enable/disable changes.
    return this.enqueue(async () => {
      const result = await runKnowledgeTool(request, this.database, this.searchService,
        this.citationResolver, () => this.listKnowledgeCourses());
      return { ...result, accessRevision: this.accessRevision };
    });
  }
  checkKnowledgeContext(input: KnowledgeContextRequest): Promise<KnowledgeContextResult> {
    return this.enqueue(async () => {
      const result = await checkKnowledgeContext(input, this.database, this.citationResolver);
      return { ...result, accessRevision: this.accessRevision };
    });
  }
  assertAccessRevision(revision: unknown): void {
    if (this.closed || revision !== this.accessRevision) throw new Error('资料库已变化，请重新提问。');
  }
  searchDocuments(options: KnowledgeSearchQuery) { return this.searchService.search(options); }
  createCitation(source: KnowledgeCitationSource, location?: SearchLocation) {
    return this.enqueue(() => this.citationResolver.createCitation(source, location));
  }
  getCitation(id: string) { return this.database.citations.get(id); }
  resolveCitation(citation: KnowledgeCitation, location?: SearchLocation) {
    return this.enqueue(() => this.citationResolver.resolveCitation(citation, location));
  }
  validateCitation(citation: KnowledgeCitation) { return this.enqueue(() => this.citationResolver.validateCitation(citation)); }
  getCitationSource(citation: KnowledgeCitation) { return this.enqueue(() => this.citationResolver.getCitationSource(citation)); }
  getSearchIndexInfo() { return this.database.search.getInfo(); }
  rebuildSearchIndex() { return this.enqueue(() => this.database.search.rebuild()); }
  checkDocumentSource(fileHash: string, folderId = '', location?: SearchLocation) {
    if (this.closed) throw new Error('资料索引服务已关闭');
    validateHash(fileHash);
    if (typeof folderId !== 'string' || folderId.length > 100) throw new Error('资料目录 ID 无效');
    return checkSearchSource(fileHash, this.database.getFile(fileHash), this.database.listFolders(), folderId, location);
  }
  async whenIdle() { await this.queue.catch(() => {}); await this.recognition.catch(() => {}); await Promise.all([this.parserQueue.whenIdle(), this.classificationQueue.whenIdle(), this.searchService.whenIdle(), this.analysisQueue.whenIdle()]); }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    this.closing = Promise.all([this.queue.catch(() => {}), this.recognition.catch(() => {}), this.parserQueue.close(), this.classificationQueue.close(), this.searchService.close(), this.analysisQueue.close()]).then(() => this.database.close());
    return this.closing;
  }
}
