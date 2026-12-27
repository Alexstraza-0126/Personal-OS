import { useMemo, useState } from 'react';
import { KnowledgeSettings } from '../../application/composition/renderer';
import { ManagedLibrary } from '../../modules/knowledge/renderer';
import type {
  AssignmentSection, AssignmentTaskActions, AssignmentTaskPreparation, CourseMaterial, ExplorerFile, ExplorerNode,
  KnowledgeCitation, KnowledgeCitationSource, KnowledgeDesktopApi, KnowledgeFile, KnowledgeFolder, KnowledgeSearchHit, MaterialCollection,
} from '../../modules/knowledge';
import type { StudyTask } from '../../modules/tasks';

const timestamp = '2026-12-02T09:00:00+08:00';
const hash = 'a'.repeat(64);
const course = { id: 'sample-course', name: '实验物理' };
const folder: KnowledgeFolder = { id: 'sample-folder', path: '/fixtures/课程资料', enabled: true, createdAt: timestamp, lastScanTime: timestamp, fileCount: 1, locationCount: 1 };
const filePath = folder.path + '/实验/实验讲义.pdf';
const cite: KnowledgeCitationSource = { fileHash: hash, documentId: 'document_' + hash, parserVersion: 'document-parser-v1',
  pageNumber: 2, locator: { kind: 'page', startOffset: 0, endOffset: 6, offsetUnit: 'unicode-codepoint' }, contentFingerprint: 'b'.repeat(64) };
const citation: KnowledgeCitation = { ...cite, citationId: 'preview-citation', createdAt: timestamp };
const fragment = { ...cite.locator, fragmentId: 'preview-fragment', documentId: cite.documentId, pageNumber: 2, contentFingerprint: cite.contentFingerprint };
const node: ExplorerNode = { folderId: folder.id, key: '实验', parentKey: '', path: folder.path + '/实验', name: '实验',
  kind: 'directory', hash: null, extension: '', size: 0, modifiedAt: timestamp, missing: false, recognizedHash: null };
const source = { key: 'sample-source', folderId: folder.id, directoryKey: node.key, path: node.path, name: '实验' };
const preparation: AssignmentTaskPreparation = {
  source: { kind: 'knowledge_assignment', documentId: cite.documentId, citationId: citation.citationId, fileHash: hash,
    sectionId: 'sample-assignment', parserVersion: cite.parserVersion, sectionFingerprint: cite.contentFingerprint, pageStart: 2, pageEnd: 2,
    filename: '实验讲义.pdf', courseId: course.id, courseName: course.name },
  draft: { title: '实验作业', source: course.name }, existingTasks: [],
};

function previewPort(mode: string) {
  let state: AssignmentSection['status'] = mode === 'changed' ? 'invalid' : 'confirmed';
  const sections = (): AssignmentSection[] => [{
    id: preparation.source.sectionId, fileHash: hash, documentId: cite.documentId, sourceParserVersion: cite.parserVersion,
    detectorVersion: 'assignment-sections-v1', sectionType: 'assignment', pageStart: 2, pageEnd: 2,
    locator: { version: 1, ranges: [{ pageNumber: 2, location: cite.locator, contentFingerprint: cite.contentFingerprint }] },
    confidence: .95, evidence: [{ pageNumber: 2, reason: '标题', quote: '整理实验报告' }],
    detectionMethod: 'deterministic', status: state, createdAt: timestamp, updatedAt: timestamp,
  }];
  const file = (): KnowledgeFile => {
    const location = { path: filePath, filename: preparation.source.filename, extension: 'pdf', size: 2032,
      createdAt: timestamp, modifiedAt: timestamp, sourceFolderId: folder.id };
    return { ...location, id: hash, hash, indexedAt: timestamp, locations: [location], assignmentSections: sections(),
      document: { fileHash: hash, title: location.filename, parserType: 'pdf', status: mode === 'failed' ? 'failed' : 'completed',
        pageCount: 2, parserVersion: cite.parserVersion, errorCode: null, errorMessage: mode === 'failed' ? '合成文件解析失败' : null } };
  };
  const providers = async () => ({ configured: false, service: '', model: '' });
  const index = async () => ({ version: 'page-trigram-v1', rebuiltAt: timestamp, indexedPages: 2, parsedFiles: 1 });
  const openSource = async () => ({ opened: mode !== 'changed', path: filePath, valid: mode !== 'changed',
    status: mode === 'changed' ? 'invalid_file_changed' as const : 'valid' as const,
    reason: mode === 'changed' ? '原文件内容已变化' : undefined, pageJumpSupported: false as const });
  const methods = {
    listFolders: async () => {
      if (mode === 'index-error') throw new Error('合成索引暂不可用');
      return [folder];
    },
    listKnowledgeCourses: async () => [course],
    browseExplorer: async query => {
      const entry: ExplorerFile = { ...node, key: node.key + '/实验讲义.pdf', parentKey: node.key, path: filePath, name: file().filename,
        kind: 'file', hash, recognizedHash: hash, extension: 'pdf', size: 2032, category: 'course_material', categorySource: 'rule',
        course: { courseId: course.id, courseName: course.name, source: 'existing' }, status: mode === 'failed' ? 'failed' : 'ready',
        assignmentCount: 1, hasAssignment: state === 'confirmed', source, needsReview: state !== 'confirmed', confidence: .95,
        reviewReasons: [], assignmentLocations: sections().map(section => ({ id: section.id, sectionType: section.sectionType,
          status: section.status, pageStart: 2, pageEnd: 2, location: '第 2 页' })),
      };
      const entries = !query.query || file().filename.includes(query.query) ? [entry] : [];
      return { entries, total: entries.length, reviewCount: entry.needsReview ? 1 : 0,
        groups: [{ course: course.name, total: 1, categories: [{ category: entry.category, count: 1 }],
          sources: [{ source, total: 1, categories: [{ category: entry.category, count: 1 }] }] }],
        summary: { files: 1, types: { pdf: 1 }, recognized: 1, pending: 0, failed: mode === 'failed' ? 1 : 0, unsupported: 0, missing: 0 },
        recognition: { running: false, processed: 1, total: 1 } };
    },
    listExplorerDirectories: async () => [node],
    getExplorerFile: async () => file(),
    openExplorerFile: openSource,
    listFiles: async () => ({ files: [file()], total: 1 }),
    searchFiles: async () => ({ files: [file()], total: 1 }),
    getAnalyzerInfo: providers,
    getClassifierInfo: providers,
    getSearchIndexInfo: index,
    rebuildSearchIndex: index,
    parseFile: async () => file().document!,
    detectAssignmentSections: async () => sections(),
    reviewAssignmentSection: async (_id, status) => { state = status; return sections()[0]; },
    openAssignmentSection: openSource,
    createCitation: async () => citation,
    resolveCitation: async () => ({ ...await openSource(), citation, file: { filename: file().filename, path: filePath },
      pageNumber: 2, sourceType: 'pdf' as const, fragment: { ...fragment, text: '整理实验报告' } }),
    openCitation: openSource,
    checkDocumentSource: async () => ({ fileHash: hash, path: filePath, status: mode === 'changed' ? 'changed' : 'available' }),
    searchDocuments: async ({ query }) => {
      const hits: KnowledgeSearchHit[] = query.trim() ? [{ source: cite, fragment, fileHash: hash, filename: file().filename, path: filePath,
        locationCount: 1, title: file().filename, parserType: 'pdf', parserVersion: cite.parserVersion, pageNumber: 2,
        category: 'course_material', categorySource: null, snippet: '整理实验报告', highlights: [{ start: 2, end: 4 }], before: false, after: false }] : [];
      return { hits, query, totalPages: hits.length, totalFiles: hits.length, limit: 20, offset: 0 };
    },
  } satisfies Partial<KnowledgeDesktopApi>;
  return new Proxy(methods, {
    get(target, name, receiver) {
      if (Reflect.has(target, name)) return Reflect.get(target, name, receiver);
      return async () => { throw new Error('该命令需要桌面文件服务'); };
    },
  }) as unknown as KnowledgeDesktopApi;
}

const managedCollection: MaterialCollection = { id: 'managed', name: '合成托管分类', note: '独立预览', tone: 'blue' };
const managedFile: CourseMaterial = { id: 'managed-file', courseId: managedCollection.id, name: '本地副本.txt', size: 21, extension: 'txt',
  storedPath: '/fixtures/managed/本地副本.txt', addedAt: timestamp };
const noop = () => {};

function ManagedPreview() {
  const [materials, setMaterials] = useState([managedFile]);
  const [message, setMessage] = useState('');
  const [folderName, setFolder] = useState('');
  const [query, search] = useState('');
  const visible = materials.filter(item => item.name.includes(query) && (item.folder ?? '') === folderName);
  return <>
    <output>{message}</output>
    <ManagedLibrary review={{
      inspect: async () => [
        { path: '示例课/.qishi-import-001', kind: 'staged', bytes: 12, group: 1 },
        { path: '示例课/复习.txt', kind: 'registered', bytes: 12, group: 1 },
        { path: '示例课/复习 (2).txt', kind: 'unknown', bytes: 12, group: 1 },
        { path: '示例课/上周练习.txt', kind: 'missing' },
      ],
      sources: [{ id: 'fixture-source', title: '合成作业' }],
      resolve: async () => ({ valid: false, reason: '外部文件夹已离线' }),
    }} materialsPath="/fixtures/managed" movingMaterials={false} changeMaterialsPath={() => setMessage('已保留合成托管根目录')}
      materialSearch={query} setMaterialSearch={search} sortedMaterialCollections={[managedCollection]} filteredMaterialCourses={[managedCollection]}
      activeMaterialCourse={managedCollection} setActiveMaterialCourseKey={noop} courseMaterials={materials} activeCourseMaterials={visible}
      refreshMaterials={() => setMessage('已同步合成资料')} newCollectionName="" setNewCollectionName={noop} addMaterialCollection={noop}
      materialDragOver={false} setMaterialDragOver={noop} materialImportBusy={false} dropMaterials={() => setMaterials(items => [...items, {
        ...managedFile, id: crypto.randomUUID(), name: '合成导入.txt', folder: folderName,
      }])} materialImportResult="" materialFolders={[{ courseId: managedCollection.id, path: '实验' }]}
      setMaterialFolder={setFolder} folderKey="" currentFolder={folderName} materialSort="name" setMaterialSort={noop}
      materialGrouped={false} setMaterialGrouped={noop} focusInput={noop} onQuickCourse={noop} onNewFolder={() => setFolder('实验')}
      openFolder={() => setMessage('已定位合成目录')} courseCatalog={[{ key: course.id, name: course.name }]}
      associateCourse={() => setMessage('已关联实验物理')}
      moveMaterial={(path, folder) => setMaterials(items => items.map(item => item.storedPath === path ? { ...item, folder } : item))}
      deleteMaterialCollection={() => setMaterials([])} openCourseMaterial={file => setMessage(`已打开合成文件 ${file.name}`)}
      removeCourseMaterial={file => setMaterials(items => items.filter(item => item.id !== file.id))}
      addCourseMaterials={() => setMaterials(items => [...items, { ...managedFile, id: crypto.randomUUID(), name: '新增资料.txt' }])} />
  </>;
}

export function KnowledgePreview() {
  const [mode, setMode] = useState('ready');
  const [managed, setManaged] = useState(false);
  const [message, setMessage] = useState('');
  const api = useMemo(() => previewPort(mode), [mode]);
  const taskActions = {
    api: {
      prepare: async () => preparation,
      create: async () => { throw new Error('请从预览确认表单创建'); },
      open: async () => { throw new Error('合成来源无系统应用'); },
      resolve: async () => { throw new Error('合成来源仅用于预览'); },
    },
    onCreate: async ({ draft, source }) => {
      const task: StudyTask = { ...draft, id: crypto.randomUUID(), status: 'inbox', source: course.name,
        note: draft.note ?? '', createdAt: timestamp, knowledgeSource: source };
      return { created: true, task, tasks: [task], calendarRevision: 1 };
    },
    onViewTask: () => setMessage('已请求打开合成任务'),
  } satisfies AssignmentTaskActions;
  return <main className="agenda-preview">
    <h1>Knowledge 独立预览</h1>
    <div className="preview-controls">
      <label>合成资料状态 <select value={mode} onChange={event => setMode(event.target.value)}>
        <option value="ready">已索引</option><option value="changed">来源失效</option>
        <option value="failed">解析失败</option><option value="index-error">索引异常</option>
      </select></label>
      <button onClick={() => setManaged(value => !value)}>{managed ? '外部索引' : '托管资料'}</button>
    </div>
    <output>{message}</output>
    {managed ? <ManagedPreview /> : <KnowledgeSettings key={mode} api={api} taskActions={taskActions} />}
  </main>;
}
