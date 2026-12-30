'use client';
import { useScanExclusions } from './ScanExclusions';

import { folderLabel } from './folder-label';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { KnowledgeDesktopApi, KnowledgeFilePage, KnowledgeFolder } from '../contracts/knowledge-types';
import type { DocumentStatus } from '../contracts/parser/document-types';
import { KnowledgeClassification } from './KnowledgeClassification';
import { KnowledgeSearch } from './KnowledgeSearch';
import { KnowledgeDocumentProfile } from './KnowledgeDocumentProfile';
import { KnowledgeAssignmentSections } from './KnowledgeAssignmentSections';
import type { KnowledgeCourse } from '../contracts/analysis/analysis-types';
import { CURRENT_PARSER_VERSION } from '../contracts/parser/document-types';
import './knowledge-settings.css';
import { KnowledgeExplorer } from './KnowledgeExplorer';
import type { AssignmentTaskActions } from '../contracts/tasks/assignment-task-types';

function errorMessage(error: unknown) { return error instanceof Error ? error.message : '资料索引操作失败，请重试'; }
function folderName(value: string) { return value.split(/[\\/]/).filter(Boolean).pop() || value; }
function parseLabel(document?: DocumentStatus | null) {
  if (!document) return '未解析';
  return { pending: '未解析 · 等待中', processing: '解析中', completed: '已完成', failed: '失败' }[document.status];
}
function pageLabel(document: DocumentStatus) {
  if (document.parserType === 'pptx') return `${document.pageCount} 张幻灯片`;
  if (document.parserType === 'pdf') return `${document.pageCount} 页`;
  return `${document.pageCount} 个文本页`;
}

function KnowledgeAdvancedSettings({ api, taskActions }: { api?: KnowledgeDesktopApi;taskActions?:AssignmentTaskActions }) {
  const [folders, setFolders] = useState<KnowledgeFolder[]>([]);
  const [page, setPage] = useState<KnowledgeFilePage>({ files: [], total: 0 });
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [notice, setNotice] = useState('');
  const [classifier, setClassifier] = useState({ configured: false, service: '', model: '' });
  const [analyzer, setAnalyzer] = useState({ configured: false, service: '', model: '' });
  const [courses, setCourses] = useState<KnowledgeCourse[]>([]), [analysisFolderId, setAnalysisFolderId] = useState('');
  const lock = useRef(false);
  const searchId = useId();
  const pageSize = 25;

  useEffect(() => {
    if (!api) return;
    let active = true;
    const timer = setTimeout(() => {
      setLoading(true);
      void api.listKnowledgeCourses().then(nextCourses => Promise.all([api.listFolders(), api.searchFiles(query, { limit: pageSize, offset }), api.getClassifierInfo(), api.getAnalyzerInfo()])
        .then(([nextFolders, nextPage, nextClassifier, nextAnalyzer]) => {
        if (!active) return;
        setFolders(nextFolders); setPage(nextPage); setLoadError(''); setLoading(false);
        setClassifier(nextClassifier);
        setCourses(nextCourses); setAnalyzer(nextAnalyzer);
        if (offset && offset >= nextPage.total) setOffset(0);
      })).catch(cause => { if (active) { setLoadError(errorMessage(cause)); setLoading(false); } });
    }, 150);
    return () => { active = false; clearTimeout(timer); };
  }, [api, query, offset, revision]);

  const parsing = page.files.some(file => file.document?.status === 'pending' || file.document?.status === 'processing'
    || file.classification?.suggestion?.status === 'pending' || file.classification?.suggestion?.status === 'processing'
    || file.profile?.analysis?.status === 'pending' || file.profile?.analysis?.status === 'processing');
  useEffect(() => {
    if (!parsing) return;
    const timer = setInterval(() => setRevision(value => value + 1), 1000);
    return () => clearInterval(timer);
  }, [parsing]);

  async function run(operation: () => Promise<string>) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try { setNotice(await operation()); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { lock.current = false; setBusy(false); setRevision(value => value + 1); }
  }
  const exclusions = useScanExclusions();
  async function scan(id: string): Promise<string> {
    if (!exclusions.confirmScan()) return '已取消扫描';
    const result = await api!.scanFolder(id, exclusions.paths.length ? { excludedDirectories: exclusions.paths } : undefined);
    return `扫描完成：${result.folder.fileCount} 个不同文件，${result.scannedFiles} 个文件位置。${result.skippedLinks ? `已跳过 ${result.skippedLinks} 个符号链接。` : ''}`;
  }

  if (!api) return <section className="knowledge-panel"><h2>External Library · Indexed Folder</h2><p>外部目录索引仅在桌面应用中可用。请在桌面版添加资料目录。</p></section>;
  return <section className="knowledge-panel" aria-label="外部资料库设置" aria-busy={busy || loading}>
    <header><div><h2>External Library · Indexed Folder</h2><p>资料保留在原目录，按需提取文本并保存在本机。</p></div>
      {exclusions.editor}
      <Button disabled={busy} onClick={() => void run(async () => {
        const folder = await api.addFolder();
        if (!folder) return '';
        if (!folder.enabled) return '该目录已添加但处于暂停状态，请先恢复索引。';
        return scan(folder.id);
      })}>{busy ? '正在处理…' : '添加资料目录'}</Button></header>
    <div className="knowledge-summary"><strong>0 MB 复制空间</strong><span>支持 PDF、DOCX、PPTX、TXT、MD · 手动扫描子目录</span></div>
    <p className="knowledge-help">相同内容只计为一个文件；不同路径仍会保留。移除目录只移除索引，原文件不受影响。暂停目录保留上次索引。</p>
    <p className="knowledge-help">点击“解析文本”后保存页文本，列表仅显示状态和页数。DOCX、TXT、MD 按一个逻辑文本页提取；扫描图片 PDF 暂不识别文字。</p>
    <p className="knowledge-analysis-disclosure">AI 文档分析按需运行，发送文件名、有限目录名、标题、匹配的课程名称和最多 8 页的文字片段（9,600 字符）；
      仅在判断不确定时补充至最多 12 页（14,400 字符），每次操作最多两轮。接口：{analyzer.configured ? `${analyzer.service}，模型 ${analyzer.model}` : '尚未配置'}。
      扫描、解析不会自动发送；相同内容与解析/分析版本复用缓存，更换模型需主动“重新分析”。</p>
    <div className="knowledge-actions knowledge-analysis-batch">
      <Button size="sm" variant="outline" disabled={busy || !analyzer.configured} onClick={() => void run(async () => {
        const result = await api.analyzeUnanalyzed({ limit: 20 }); return `本批加入 ${result.queued} 个文件，尚有 ${result.remaining} 个未分析资料。${result.errors.join('；')}`;
      })}>分析未分析资料（最多20）</Button>
      <label htmlFor={`${searchId}-analysis-folder`}>分析目录</label><select id={`${searchId}-analysis-folder`} value={analysisFolderId} onChange={event => setAnalysisFolderId(event.target.value)}>
        <option value="">请选择目录</option>{folders.filter(folder => folder.enabled).map(folder => <option key={folder.id} value={folder.id}>{folderLabel(folder, folders)}</option>)}
      </select>
      <Button size="sm" variant="outline" disabled={busy || !analyzer.configured || !analysisFolderId} onClick={() => void run(async () => {
        const result = await api.analyzeUnanalyzed({ folderId: analysisFolderId, limit: 20 }); return `当前目录本批加入 ${result.queued} 个文件，尚有 ${result.remaining} 个未分析资料。${result.errors.join('；')}`;
      })}>分析当前目录（最多20）</Button>
    </div>
    <p className="knowledge-help">批量仅处理已解析、当前版本尚无分析记录的资料，每次最多 20 个；失败资料请在文件中单独重试。</p>
    <p className="knowledge-ai-disclosure">AI 分类按需运行：点击“AI 分类”会将标题和最多 8 个非空页的文本片段（最多 14,400 字符）发送到
      {classifier.configured ? `当前 AI 接口 ${classifier.service}，模型 ${classifier.model}` : '你在 AI 设置中配置的接口（尚未配置）'}。
      同一内容和模型复用分类结果；更换模型后可重新分类。人工类别优先保留。</p>
    {(error || loadError) && <p className="knowledge-error" role="alert">{error || loadError}</p>}
    {notice && <output className="knowledge-notice">{notice}</output>}
    <div className="knowledge-folders">
      {!folders.length && !loading && <p>尚未添加资料目录。选择现有文件夹即可开始索引。</p>}
      {folders.map(folder => <article key={folder.id}>
        <div><h3>{folderName(folder.path)}</h3><p className="knowledge-path">{folder.path}</p>
          <p>已索引：{folder.fileCount} 个文件 · {folder.locationCount} 个位置{!folder.enabled && ' · 已暂停'}</p>
          <small>上次成功扫描：{folder.lastScanTime ? new Date(folder.lastScanTime).toLocaleString('zh-CN') : '尚未扫描成功'}</small></div>
        <div className="knowledge-actions">
          <Button size="sm" variant="outline" disabled={busy || !folder.enabled} onClick={() => void run(() => scan(folder.id))}>重新扫描</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
            await api.setFolderEnabled(folder.id, !folder.enabled); return folder.enabled ? '已暂停该目录索引。' : '已恢复，请重新扫描以更新资料。';
          })}>{folder.enabled ? '暂停' : '恢复'}</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
            await api.removeFolder(folder.id); return '已移除目录索引，原文件保留。';
          })}>移除索引</Button>
        </div>
      </article>)}
    </div>
    <KnowledgeSearch api={api} folders={folders} revision={revision} />
    <div className="knowledge-search"><label htmlFor={searchId}>搜索已索引文件</label><input id={searchId} value={query} maxLength={500}
      placeholder="按文件名或路径搜索" onChange={event => { setQuery(event.target.value); setOffset(0); }} />
      <Button size="sm" variant="outline" disabled={busy || loading} onClick={() => setRevision(value => value + 1)}>刷新列表</Button></div>
    <p className="knowledge-help">{loading ? '正在读取索引…' : `共 ${page.total} 个不同文件${query.trim() ? '匹配搜索' : ''}（按内容去重）`}</p>
    <ul className="knowledge-files">{page.files.map(file => <li key={file.id}>
      <strong>{file.filename}</strong><span>{file.extension.toUpperCase()} · {(file.size / 1024).toFixed(1)} KB</span>
      <div className="knowledge-parse-row"><span className={`knowledge-parse-status ${file.document?.status || 'unparsed'}`}>
        {parseLabel(file.document)}{file.document?.status === 'completed' && ` · ${pageLabel(file.document)}`}</span>
        {file.document?.status === 'completed' && file.document.parserVersion !== CURRENT_PARSER_VERSION && <span className="knowledge-parse-error">解析版本已更新，请重新解析。</span>}
        {(file.document?.status !== 'completed' || file.document.parserVersion !== CURRENT_PARSER_VERSION) && <Button size="sm" variant="outline"
          disabled={busy || file.document?.status === 'pending' || file.document?.status === 'processing'}
          onClick={() => void run(async () => { await api.parseFile(file.hash); return '文档已加入解析队列。'; })}>
          {file.document?.status === 'failed' ? '重试解析' : '解析文本'}</Button>}
      </div>
      {file.document?.status === 'failed' && <p className="knowledge-parse-error">{file.document.errorMessage || '解析失败，请重试'}。文件索引保留。</p>}
      <KnowledgeDocumentProfile file={file} api={api} courses={courses} busy={busy} configured={analyzer.configured} run={run} />
      <KnowledgeAssignmentSections file={file} api={api} busy={busy} run={run} taskActions={taskActions} />
      <details className="knowledge-legacy-classification" open={!file.profile?.analysis}><summary>早期分类记录与修正</summary>
        <KnowledgeClassification file={file} api={api} busy={busy} configured={classifier.configured} run={run} />
      </details>
      <p className="knowledge-path">{file.path}</p>
      {file.locations.length > 1 && <details><summary>{file.locations.length} 个已索引位置</summary>
        <ul>{file.locations.map(item => <li className="knowledge-path" key={`${item.sourceFolderId}:${item.path}`}>{item.path}</li>)}</ul>
      </details>}
    </li>)}</ul>
    {!loading && !page.total && <p>没有匹配的已索引文件。</p>}
    <div className="knowledge-actions"><Button size="sm" variant="outline" disabled={loading || offset === 0} onClick={() => setOffset(value => Math.max(0, value - pageSize))}>上一页</Button>
      <span>第 {Math.floor(offset / pageSize) + 1} 页</span>
      <Button size="sm" variant="outline" disabled={loading || offset + pageSize >= page.total} onClick={() => setOffset(value => value + pageSize)}>下一页</Button></div>
  </section>;
}

export function KnowledgeSettings({ api, taskActions }: { api?: KnowledgeDesktopApi;taskActions?:AssignmentTaskActions }) {
  const [advanced, setAdvanced] = useState(false);
  return <div className="knowledge-library"><KnowledgeExplorer api={api} taskActions={taskActions} />
    <details className="knowledge-advanced" onToggle={event => setAdvanced(event.currentTarget.open)}><summary>高级资料工具 · AI 分析与旧分类设置</summary>
      {advanced && <KnowledgeAdvancedSettings api={api} taskActions={taskActions} />}
    </details></div>;
}
