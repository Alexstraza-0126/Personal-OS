'use client';
import { useScanExclusions } from './ScanExclusions';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type {
  KnowledgeDesktopApi,
  KnowledgeFile,
  KnowledgeFolder,
} from '../contracts/knowledge-types';
import { knowledgeFileType } from '../contracts/knowledge-types';
import type {
  ExplorerNode,
  ExplorerQuery,
  ExplorerResult,
  ExplorerFile,
} from '../contracts/explorer/explorer-types';
import {
  DOCUMENT_CATEGORY_LABELS,
  type KnowledgeCourse,
} from '../contracts/analysis/analysis-types';
import { ParseFailures } from './ParseFailures';
import { KnowledgeSearch } from './KnowledgeSearch';
import { KnowledgeDocumentProfile } from './KnowledgeDocumentProfile';
import { KnowledgeAssignmentSections } from './KnowledgeAssignmentSections';
import type { AssignmentTaskActions } from '../contracts/tasks/assignment-task-types';
import { KnowledgeFileIcon, KnowledgeCategoryIcon } from './knowledge-icons';
import { KnowledgeFolderTree } from './KnowledgeFolderTree';
import { KnowledgeReviewEditor, KnowledgeReviewPanel } from './KnowledgeReview';

const statusLabels = {
  ready: '已就绪',
  pending: '待解析',
  processing: '本地识别中',
  failed: '解析失败',
  unsupported: '暂不支持预览',
  missing: '文件已不存在',
};
const sizeLabel = (value: number) =>
  value < 1024
    ? `${value} B`
    : value < 1024 * 1024
      ? `${(value / 1024).toFixed(1)} KB`
      : `${(value / 1024 / 1024).toFixed(1)} MB`;
function errorText(error: unknown) {
  return error instanceof Error ? error.message : '资料库操作失败，请重试';
}

export function KnowledgeExplorer({
  api,
  taskActions,
}: {
  api?: KnowledgeDesktopApi;
  taskActions?: AssignmentTaskActions;
}) {
  const [folders, setFolders] = useState<KnowledgeFolder[]>([]),
    [courses, setCourses] = useState<KnowledgeCourse[]>([]);
  const [folderId, setFolderId] = useState(''),
    [directoryKey, setDirectoryKey] = useState('');
  const [virtual, setVirtual] = useState(false),
    [sourceKey, setSourceKey] = useState(''),
    [reviewOpen, setReviewOpen] = useState(false),
    [reviewEntry, setReviewEntry] = useState<ExplorerFile | null>(null),
    [selectedFolderId, setSelectedFolderId] = useState('');
  const [query, setQuery] = useState(''),
    [category, setCategory] = useState(''),
    [course, setCourse] = useState('');
  const [sort, setSort] = useState<ExplorerQuery['sort']>('name'),
    [direction, setDirection] = useState<'asc' | 'desc'>('asc'),
    [offset, setOffset] = useState(0);
  const request = useMemo(() => ({
    folderId: virtual ? '' : folderId, directoryKey, query, category, course,
    sourceKey, sort, direction, limit: 25, offset,
  }), [api, folderId, virtual, directoryKey, query, category, course, sourceKey, sort, direction, offset]);
  const [browseError, setBrowseError] = useState('');
  const [snapshot, setSnapshot] = useState<{
    request: typeof request; directories: ExplorerNode[]; result: ExplorerResult;
  } | null>(null);
  const directories = snapshot?.request === request ? snapshot.directories : [];
  const
    [selected, setSelected] = useState<KnowledgeFile | null>(null),
    [selectedKey, setSelectedKey] = useState('');
  const [detailRequest, setDetailRequest] = useState(0),
    [detailLoading, setDetailLoading] = useState(false),
    [detailError, setDetailError] = useState('');
  const detailRef = useRef<HTMLElement>(null),
    errorRef = useRef<HTMLParagraphElement>(null);
  const [revision, setRevision] = useState(0),
    [loading, setLoading] = useState(false),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [error, setError] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const lock = useRef(false);
  const [showFailures, setShowFailures] = useState(false);
  const [scanning, setScanning] = useState(false);
  const folder = folders.find((item) => item.id === folderId),
    current = folder
      ? (directories.find((node) => node.key === directoryKey) ??
        directories.find((node) => node.parentKey === ''))
      : undefined;
  const result = folderId && snapshot?.request === request ? snapshot.result : null;
  const selectedEntry = result?.entries.find(
    (entry) => entry.key === selectedKey && entry.folderId === selectedFolderId,
  );
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  useEffect(() => {
    if (!api) return;
    let active = true;
    void Promise.all([api.listFolders(), api.listKnowledgeCourses()])
      .then(([next, catalog]) => {
        if (active) {
          setFolders(next);
          setCourses(catalog);
          setFolderId((value) =>
            next.some((folder) => folder.id === value)
              ? value
              : (next[0]?.id ?? ''),
          );
        }
      })
      .catch((cause) => active && setError(errorText(cause)));
    return () => {
      active = false;
    };
  }, [api, revision]);
  useEffect(() => {
    if (!api || !folderId) return;
    let active = true;
    setLoading(true);
    setBrowseError('');
    const timer = setTimeout(() => {
      void Promise.all([
        api.listExplorerDirectories(folderId),
        api.browseExplorer(request),
      ]).then(([nodes, next]) => {
        if (!active) return;
        setSnapshot({ request, directories: nodes, result: next });
        if (offset && offset >= next.total) setOffset(0);
      }).catch(cause => {
        if (!active) return;
        setSnapshot(null);
        setBrowseError(errorText(cause));
      }).finally(() => active && setLoading(false));
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, folderId, offset, request, revision]);
  useEffect(() => {
    if (!api || !folderId || !selectedKey) return;
    let active = true;
    void api
      .getExplorerFile(selectedFolderId || folderId, selectedKey)
      .then((file) => {
        if (!active) return;
        setSelected(file);
        setDetailError(
          file ? '' : '文件详情已不存在或索引不可用，请刷新资料库后重试。',
        );
      })
      .catch((cause) => {
        if (active) {
          setSelected(null);
          setDetailError(errorText(cause));
        }
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
    };
  }, [api, folderId, selectedFolderId, selectedKey, detailRequest, revision]);
  useEffect(() => {
    if (selectedKey) detailRef.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedKey, detailRequest]);
  useEffect(() => {
    if (
      !result?.recognition.running &&
      !selected?.document?.status.match(/pending|processing/)
    )
      return;
    const timer = setInterval(() => setRevision((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [result?.recognition.running, selected?.document?.status]);
  async function run(operation: () => Promise<string>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setNotice(await operation());
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      lock.current = false;
      setBusy(false);
      setRevision((value) => value + 1);
    }
  }
  function navigate(id: string, key = '') {
    setVirtual(false);
    setSourceKey('');
    setFolderId(id);
    setDirectoryKey(key);
    setCourse('');
    setCategory('');
    setQuery('');
    setOffset(0);
    setSelected(null);
    setSelectedKey('');
    setReviewEntry(null);
  }
  function openDetails(entry: Pick<ExplorerFile, 'key' | 'folderId'>) {
    if (entry.key !== selectedKey || entry.folderId !== selectedFolderId)
      setSelected(null);
    setSelectedFolderId(entry.folderId);
    setDetailError('');
    setDetailLoading(true);
    setSelectedKey(entry.key);
    setDetailRequest((value) => value + 1);
  }
  function groupBrowse(name: string, source: string, nextCategory: string) {
    setVirtual(true);
    setCourse(name);
    setSourceKey(source);
    setCategory(nextCategory);
    setQuery('');
    setOffset(0);
    setSelectedKey('');
    setSelected(null);
  }
  const exclusions = useScanExclusions();
  async function scan(id: string) {
    if (!exclusions.confirmScan()) return '已取消扫描';
    setScanning(true);
    try {
      const next = await api!.scanFolder(id, { recognize: true, ...(exclusions.paths.length ? { excludedDirectories: exclusions.paths } : {}) });
      return `扫描完成：${next.scannedFiles} 个文件位置；正在本机识别新增或变化的文档。`;
    } finally {
      setScanning(false);
    }
  }
  if (!api)
    return (
      <section className="knowledge-panel">
        <h2>智能文件资源管理器</h2>
        <p>请在桌面版选择已有资料文件夹。</p>
      </section>
    );
  return (
    <section
      className="knowledge-explorer knowledge-panel"
      aria-label="智能文件资源管理器"
      aria-busy={busy || loading}
    >
      <header>
        <div>
          <h2>我的资料文件夹</h2>
          {exclusions.editor}
          <p>浏览电脑上已有的资料，按课程和类型查找。原文件始终留在原目录。</p>
        </div>
        <div className="knowledge-actions">
          <Button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const added = await api.addFolder();
                if (!added) return '';
                navigate(added.id);
                return added.enabled
                  ? scan(added.id)
                  : '该文件夹已暂停，请在索引设置中恢复扫描。';
              })
            }
          >
            添加资料文件夹
          </Button>
          <Button
            variant="outline"
            disabled={busy || !folder?.enabled}
            onClick={() => void run(() => scan(folderId))}
          >
            {scanning ? '正在扫描…' : '扫描资料库'}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => setRevision((value) => value + 1)}
          >
            刷新
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setReviewOpen(true);
              setSelectedKey('');
            }}
          >
            核对待确认（{result?.reviewCount ?? 0}）
          </Button>
        </div>
      </header>
      <div className="knowledge-summary">
        <strong>0 MB 复制空间</strong>
        <span>扫描全部子文件夹 · 识别在本机完成 · 不自动调用 AI</span>
      </div>
      {notice && <output className="knowledge-notice">{notice}</output>}
      {browseError && folderId && <div role="alert" className="knowledge-error">
        目录加载失败：{browseError}
        <Button size="sm" onClick={() => setRevision(value => value + 1)}>重试加载目录</Button>
      </div>}
      {error && (
        <p ref={errorRef} role="alert" className="knowledge-error">
          {error}
        </p>
      )}
      {result && (
        <p className="knowledge-explorer-summary">
          找到 {result.summary.files} 个文件 ·{' '}
          {Object.entries(result.summary.types)
            .map(([type, count]) => `${count} 个 ${type.toUpperCase()}`)
            .join(' · ')}
          <br />
          已识别：{result.summary.recognized} · 待识别：{result.summary.pending}{' '}
          · <Button type="button" size="sm" variant="outline" aria-expanded={showFailures} onClick={() => setShowFailures(value => !value)}>
            解析失败：{result.summary.failed}
          </Button> · 暂不支持预览：
          {result.summary.unsupported}
          {result.summary.missing > 0 &&
            ` · 文件已不存在：${result.summary.missing}`}
          {result.recognition.running &&
            ` · 正在本地识别 ${result.recognition.processed}/${result.recognition.total}`}
        </p>
      )}
      {showFailures && <ParseFailures api={api} key={virtual ? 'all' : folderId}
        folderId={virtual ? '' : folderId} revision={revision} onRefresh={() => setRevision(value => value + 1)} />}
      {reviewOpen ? (
        <KnowledgeReviewPanel
          api={api}
          courses={courses}
          revision={revision}
          onChanged={() => setRevision((value) => value + 1)}
          onClose={() => setReviewOpen(false)}
        />
      ) : (
        <>
          <div className="knowledge-explorer-layout">
            <KnowledgeFolderTree
              api={api}
              folders={folders}
              folderId={folderId}
              directoryKey={directoryKey}
              virtual={virtual}
              course={course}
              sourceKey={sourceKey}
              category={category}
              groups={result?.groups ?? []}
              revision={revision}
              onNavigate={navigate}
              onGroup={groupBrowse}
            />
            <div className="knowledge-explorer-main">
              <nav
                className="knowledge-explorer-breadcrumb"
                aria-label="当前文件夹"
              >
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!current?.parentKey || !!course}
                  onClick={() => navigate(folderId, current!.parentKey)}
                >
                  返回上级目录
                </Button>
                <span>
                  {course
                    ? `${course}${sourceKey ? ` / 来源：${result?.groups.flatMap((group) => group.sources).find((item) => item.source.key === sourceKey)?.source.path ?? '当前来源'}` : ' / 全部来源'}${category ? ` / ${DOCUMENT_CATEGORY_LABELS[category as keyof typeof DOCUMENT_CATEGORY_LABELS] ?? '作业'}` : ''}`
                    : (current?.path ?? folder?.path ?? '请选择资料文件夹')}
                </span>
              </nav>
              <div className="knowledge-explorer-toolbar">
                <label>
                  搜索文件
                  <input
                    aria-label="搜索文件"
                    value={query}
                    placeholder="搜索当前资料库及其子目录"
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setOffset(0);
                    }}
                    maxLength={500}
                  />
                </label>
                <label>
                  排序
                  <select
                    aria-label="文件排序"
                    value={sort}
                    onChange={(event) =>
                      setSort(event.target.value as ExplorerQuery['sort'])
                    }
                  >
                    {[
                      ['name', '名称'],
                      ['extension', '类型'],
                      ['course', '课程'],
                      ['size', '大小'],
                      ['modifiedAt', '修改时间'],
                      ['status', '状态'],
                    ].map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setDirection((value) => (value === 'asc' ? 'desc' : 'asc'))
                  }
                >
                  {direction === 'asc' ? '升序' : '降序'}
                </Button>
                {(category || course) && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => navigate(folderId, directoryKey)}
                  >
                    返回文件夹浏览
                  </Button>
                )}
              </div>
              <div className="knowledge-explorer-table-wrap">
                <table className="knowledge-explorer-table">
                  <thead>
                    <tr>
                      {[
                        '名称与来源',
                        '格式',
                        '课程',
                        '大小',
                        '修改时间',
                        '状态',
                        '操作',
                      ].map((name) => (
                        <th key={name}>{name}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result?.entries.map((entry) => (
                      <tr
                        key={`${entry.folderId}:${entry.key}`}
                        aria-selected={
                          entry.key === selectedKey &&
                          entry.folderId === selectedFolderId
                        }
                        className={entry.missing ? 'missing' : ''}
                      >
                        <td>
                          <button
                            className="knowledge-file-name"
                            onClick={() =>
                              entry.kind === 'directory'
                                ? navigate(entry.folderId, entry.key)
                                : !entry.missing &&
                                  void run(async () => {
                                    const opened = await api.openExplorerFile(
                                      entry.folderId,
                                      entry.key,
                                    );
                                    if (!opened.opened)
                                      throw new Error(opened.reason);
                                    return '已使用系统默认程序打开原文件。';
                                  })
                            }
                            disabled={entry.kind === 'file' && entry.missing}
                          >
                            <KnowledgeFileIcon
                              extension={entry.extension}
                              directory={entry.kind === 'directory'}
                            />
                            <span>{entry.name}</span>
                          </button>
                          {entry.kind === 'file' && (
                            <>
                              <small
                                className="knowledge-file-source"
                                title={entry.source.path}
                              >
                                来源：{entry.source.name}
                              </small>
                              <small
                                className={`knowledge-category-label ${entry.category}`}
                              >
                                <KnowledgeCategoryIcon
                                  category={entry.category}
                                />
                                {DOCUMENT_CATEGORY_LABELS[entry.category]} ·{' '}
                                {entry.categorySource === 'user'
                                  ? '人工确认'
                                  : entry.categorySource === 'ai'
                                    ? '已有分析'
                                    : '本地规则'}
                              </small>
                              {entry.hasAssignment && (
                                <strong className="knowledge-assignment-badge">
                                  包含作业 · 已确认
                                </strong>
                              )}
                              <div className="knowledge-assignment-locations">
                                {entry.assignmentLocations.map((section) => (
                                  <button
                                    type="button"
                                    key={section.id}
                                    data-assignment-location={section.id}
                                    data-location-status={section.status}
                                    disabled={busy}
                                    onClick={() =>
                                      void run(async () => {
                                        const opened =
                                          await api.openAssignmentSection(
                                            section.id,
                                          );
                                        if (!opened.opened)
                                          throw new Error(
                                            opened.reason ||
                                              '来源不可用，请重新核验',
                                          );
                                        return `已打开原文件；请定位到${section.location}（默认应用暂不支持自动跳页）。`;
                                      })
                                    }
                                  >
                                    {section.status === 'candidate'
                                      ? '待核对 · '
                                      : ''}
                                    {
                                      {
                                        assignment: '作业',
                                        exercise: '课后习题',
                                        solution: '参考答案',
                                        mixed: '习题与答案',
                                      }[section.sectionType]
                                    }
                                    ：{section.location}
                                  </button>
                                ))}
                                {!entry.assignmentLocations.length && (
                                  <small>
                                    作业位置：
                                    {entry.status === 'ready'
                                      ? '未发现明确区域'
                                      : entry.status === 'missing'
                                        ? '来源不可用'
                                        : '暂无可用定位'}
                                  </small>
                                )}
                              </div>
                            </>
                          )}
                        </td>
                        <td>
                          {entry.kind === 'directory'
                            ? '文件夹'
                            : entry.extension.toUpperCase() || '文件'}
                        </td>
                        <td className="knowledge-course-cell">
                          {entry.kind === 'file'
                            ? (entry.course.courseName ?? '待确认')
                            : '—'}
                          {entry.kind === 'file' &&
                            entry.course.match === 'title_stem' && (
                              <small>名称相近，待确认</small>
                            )}
                        </td>
                        <td>
                          {entry.kind === 'file' ? sizeLabel(entry.size) : '—'}
                        </td>
                        <td>
                          {entry.modifiedAt
                            ? new Date(entry.modifiedAt).toLocaleString('zh-CN')
                            : '—'}
                        </td>
                        <td>
                          {entry.kind === 'directory'
                            ? entry.missing
                              ? '文件夹已不存在'
                              : '—'
                            : statusLabels[entry.status]}
                        </td>
                        <td>
                          {entry.kind === 'file' && !entry.missing && (
                            <div className="knowledge-actions">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() => {
                                  setReviewEntry(null);
                                  openDetails(entry);
                                }}
                              >
                                详情
                                {entry.assignmentLocations.length > 0 &&
                                  ' / 作业'}
                              </Button>
                              {entry.needsReview && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  disabled={busy}
                                  onClick={() => {
                                    openDetails(entry);
                                    setReviewEntry(entry);
                                  }}
                                >
                                  核对
                                </Button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {result && !result.total && (
                <p>
                  {loading
                    ? '正在读取索引…'
                    : '这里没有文件。可进入其他目录或重新扫描。'}
                </p>
              )}
              <div className="knowledge-actions">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!offset || loading}
                  onClick={() => setOffset((value) => Math.max(0, value - 25))}
                >
                  上一页
                </Button>
                <span>
                  共 {result?.total ?? 0} 项 · 第 {Math.floor(offset / 25) + 1}{' '}
                  页
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={loading || offset + 25 >= (result?.total ?? 0)}
                  onClick={() => setOffset((value) => value + 25)}
                >
                  下一页
                </Button>
              </div>
              {folder && (
                <details className="knowledge-explorer-root-settings">
                  <summary>文件夹索引设置</summary>
                  <p className="knowledge-path">{folder.path}</p>
                  <div className="knowledge-actions">
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await api.setFolderEnabled(
                            folder.id,
                            !folder.enabled,
                          );
                          return folder.enabled
                            ? '已暂停扫描。'
                            : '已恢复扫描。';
                        })
                      }
                    >
                      {folder.enabled ? '暂停' : '恢复'}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await api.removeFolder(folder.id);
                          setSelectedKey('');
                          setSelected(null);
                          return '已删除此文件夹的索引，电脑上的原文件完整保留。';
                        })
                      }
                    >
                      删除索引
                    </Button>
                  </div>
                </details>
              )}
            </div>
          </div>
          {selectedKey && (
            <section
              ref={detailRef}
              className="knowledge-explorer-details"
              aria-label="文件详情"
              aria-busy={detailLoading}
            >
              <header>
                <h3>
                  {selected?.filename ?? selectedEntry?.name ?? '文件详情'}
                </h3>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setSelectedKey('');
                    setSelected(null);
                  }}
                >
                  关闭详情
                </Button>
              </header>
              {detailLoading && <output>正在读取文件详情…</output>}
              {detailError && (
                <div>
                  <p role="alert" className="knowledge-error">
                    {detailError}
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      openDetails({
                        key: selectedKey,
                        folderId: selectedFolderId,
                      })
                    }
                  >
                    重试详情
                  </Button>
                </div>
              )}
              {reviewEntry && (
                <KnowledgeReviewEditor
                  key={reviewEntry.hash}
                  entry={reviewEntry}
                  api={api}
                  courses={courses}
                  onClose={() => setReviewEntry(null)}
                  onSaved={() => {
                    setReviewEntry(null);
                    setNotice('人工核对已保存；未确定字段继续待确认。');
                    setRevision((value) => value + 1);
                  }}
                />
              )}
              {selected && (
                <>
                  <p className="knowledge-path">{selected.path}</p>
                  {selectedEntry && (
                    <p>
                      {DOCUMENT_CATEGORY_LABELS[selectedEntry.category]} ·
                      课程：{selectedEntry.course.courseName ?? '待确认'}
                    </p>
                  )}
                  {knowledgeFileType(selected.extension) === 'unknown' ? (
                    <p>暂不支持预览；可以使用系统默认程序打开原文件。</p>
                  ) : (
                    <>
                      {selected.document?.status === 'failed' && (
                        <p className="knowledge-parse-error">
                          解析失败：{selected.document.errorMessage}
                        </p>
                      )}
                      {(!selected.document ||
                        selected.document.status === 'failed') && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await api.parseFile(selected.hash);
                              return '已加入本地解析队列。';
                            })
                          }
                        >
                          重试本地识别
                        </Button>
                      )}
                      <details>
                        <summary>人工修正与已有分析记录</summary>
                        <KnowledgeDocumentProfile
                          file={selected}
                          api={api}
                          courses={courses}
                          busy={busy}
                          configured={false}
                          showAnalysisActions={false}
                          run={run}
                        />
                      </details>
                      <KnowledgeAssignmentSections
                        key={selected.hash}
                        file={selected}
                        api={api}
                        busy={busy}
                        run={run}
                        taskActions={taskActions}
                      />
                    </>
                  )}
                  <p className="knowledge-help">
                    {selected.locations.length} 个索引位置 · SHA-256：
                    {selected.hash}
                  </p>
                </>
              )}
            </section>
          )}
        </>
      )}
      <details
        className="knowledge-local-search"
        onToggle={(event) => setSearchOpen(event.currentTarget.open)}
      >
        <summary>本地正文搜索与引用来源</summary>
        {searchOpen && (
          <KnowledgeSearch api={api} folders={folders} revision={revision} />
        )}
      </details>
    </section>
  );
}
