'use client';

import { folderLabel } from './folder-label';
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { KnowledgeCitationSourceButton } from './KnowledgeCitationSource';
import type { KnowledgeDesktopApi, KnowledgeFolder } from '../contracts/knowledge-types';
import { CATEGORY_LABELS } from '../contracts/classification/classification-types';
import { DOCUMENT_CATEGORIES, DOCUMENT_CATEGORY_LABELS } from '../contracts/analysis/analysis-types';
import type { KnowledgeSearchHit, KnowledgeSearchIndexInfo, KnowledgeSearchQuery, KnowledgeSearchResult,
  KnowledgeSourceInfo, SearchCategory } from '../contracts/search/search-types';

const sourceLabels = { available: '原文件可用（已核对大小和修改时间）', changed: '原文件已变化，请重新扫描并解析',
  missing: '原文件缺失或已移动，请重新扫描', unavailable: '暂时无法访问原文件', redirected: '原路径已重定向，请重新添加目录', not_indexed: '资料已移出索引，请刷新结果' };
function message(error: unknown) { return error instanceof Error ? error.message : '正文检索失败，请重试'; }
const categoryLabels = { ...CATEGORY_LABELS, ...DOCUMENT_CATEGORY_LABELS };
function PageSnippet({ hit }: { hit: Pick<KnowledgeSearchHit, 'snippet' | 'highlights' | 'before' | 'after'> }) {
  const content = hit.highlights.map((range, index) => {
    const text = hit.snippet.slice(index ? hit.highlights[index - 1].end : 0, range.start);
    return <Fragment key={index}>{text}<mark>{hit.snippet.slice(range.start, range.end)}</mark></Fragment>;
  });
  return <p className="knowledge-search-snippet">{hit.before && '…'}{content}{hit.snippet.slice(hit.highlights.at(-1)?.end ?? 0)}{hit.after && '…'}</p>;
}
function SearchHit({ hit, api, folderId }: { hit: KnowledgeSearchHit; api: KnowledgeDesktopApi; folderId?: string }) {
  const [source, setSource] = useState<KnowledgeSourceInfo | null>(null);
  const [checking, setChecking] = useState(false), [error, setError] = useState('');
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);
  return <li>
    <div className="knowledge-actions"><strong>{hit.filename}</strong>
      <span>{hit.parserType === 'pdf' ? `第 ${hit.pageNumber} 页` : hit.parserType === 'pptx' ? `第 ${hit.pageNumber} 张幻灯片` : `文本页 ${hit.pageNumber}`}</span>
      <span>{hit.category ? categoryLabels[hit.category] : '未分类'}{hit.categorySource === 'manual' ? ' · 人工确认' : hit.categorySource === 'ai' ? ' · AI 建议' : ''}</span>
    </div>
    {hit.title !== hit.filename && <p className="knowledge-help">{hit.title}</p>}
    <PageSnippet hit={hit} />
    {hit.additional?.map(part => <details key={part.fragment.fragmentId}>
      <summary>展开本页另一处命中 · {part.term}</summary>
      <PageSnippet hit={part} />
      <KnowledgeCitationSourceButton api={api} location={hit.location} source={part.source} />
    </details>)}
    <p className="knowledge-path">上次索引位置：{source?.path ?? hit.path}</p>
    <div className="knowledge-actions"><span>{hit.locationCount} 个已索引位置</span>
      <Button size="sm" variant="outline" disabled={checking} onClick={() => {
        const current = generation.current; setChecking(true); setError('');
        void api.checkDocumentSource(hit.fileHash, folderId, hit.location).then(info => { if (current === generation.current) setSource(info); })
          .catch(cause => { if (current === generation.current) setError(message(cause)); })
          .finally(() => { if (current === generation.current) setChecking(false); });
      }}>{checking ? '正在检查…' : '检查来源'}</Button>
      {source && <span className={source.status === 'available' ? 'knowledge-source-available' : 'knowledge-parse-error'}>{sourceLabels[source.status]}</span>}
    </div>
    <KnowledgeCitationSourceButton key={hit.fragment.fragmentId} api={api} location={hit.location} source={hit.source} />
    {error && <p className="knowledge-error" role="alert">{error}</p>}
  </li>;
}
export function KnowledgeSearch({ api, folders, revision, courses }: { courses: readonly { name: string }[]; api: KnowledgeDesktopApi; folders: KnowledgeFolder[]; revision: number }) {
  const id = useId();
  const [query, setQuery] = useState(''), [category, setCategory] = useState<SearchCategory>('all'), [folderId, setFolderId] = useState('');
  const [scope, setScope] = useState('');
  const [registered, setRegistered] = useState<string[]>([]);
  const [request, setRequest] = useState<KnowledgeSearchQuery | null>(null);
  const [answer, setAnswer] = useState<{ request: KnowledgeSearchQuery; result?: KnowledgeSearchResult; error?: string } | null>(null);
  const [info, setInfo] = useState<KnowledgeSearchIndexInfo | null>(null);
  const [infoError, setInfoError] = useState('');
  const [infoBusy, setInfoBusy] = useState(false);
  const [infoRefresh, setInfoRefresh] = useState(0);
  const [loading, setLoading] = useState(false), [rebuilding, setRebuilding] = useState(false);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [refresh, setRefresh] = useState(0);
  const result = answer?.request === request ? answer?.result : undefined;
  const queryError = answer?.request === request ? answer?.error : undefined;

  useEffect(() => {
    let active = true;
    void api.browseExplorer({ folderId: '', limit: 1 }).then(page => {
      if (active) setRegistered(page.groups.map(group => group.course).filter(name => name && name !== '待确认'));
    }).catch(() => { if (active) setRegistered([]); });
    return () => { active = false; };
  }, [api, revision, refresh, courses]);
  const courseOptions = [...new Set([...courses.map(item => item.name), ...registered])];
  useEffect(() => {
    if (rebuilding) return;
    let active = true;
    setInfoBusy(true);
    setInfoError('');
    void api.getSearchIndexInfo().then(next => {
      if (active) setInfo(next);
    }).catch(cause => {
      if (active) setInfoError(message(cause));
    }).finally(() => { if (active) setInfoBusy(false); });
    return () => { active = false; };
  }, [api, revision, infoRefresh, rebuilding]);

  useEffect(() => {
    if (!request) return;
    let active = true;
    setLoading(true);
    const timer = setTimeout(() => {
      void api.searchDocuments(request).then(next => {
        if (!active) return;
        if (request.offset && request.offset >= next.totalPages) {
          setRequest({ ...request, offset: 0 });
        } else setAnswer({ request, result: next });
      }).catch(cause => {
        if (active) setAnswer({ request, error: message(cause) });
      }).finally(() => { if (active) setLoading(false); });
    }, 150);
    return () => { active = false; clearTimeout(timer); };
  }, [api, request, revision, refresh]);
  return <section className="knowledge-document-search" aria-label="本地正文检索" aria-busy={loading || rebuilding}>
    <h3>本地正文检索</h3>
    <p className="knowledge-help">搜索已解析文字，不调用 AI。空格分隔多个关键词，同一页需全部包含；每词至少 2 个字符，英文不区分大小写。也可只选择类别或目录。</p>
    <p className="knowledge-help">结果来自上次解析快照。原文件变化后请重新扫描、解析；“检查来源”仅核对路径、大小和修改时间。</p>
    <form onSubmit={event => { event.preventDefault(); setNotice(''); setRequest({ query, category, folderId, courseName: scope === '-' ? null : scope.slice(1) || undefined, limit: 20, offset: 0 }); }}>
      <label htmlFor={`${id}-query`}>正文关键词</label><input id={`${id}-query`} value={query} maxLength={120} placeholder="例如：半导体 能带"
        onChange={event => setQuery(event.target.value)} />
      <label htmlFor={`${id}-course`}>所属课程</label>
      <select id={`${id}-course`} value={scope} onChange={event => setScope(event.target.value)}>
        <option value="">全部课程</option><option value="-">未关联资料</option>
        {scope.startsWith('+') && !courseOptions.includes(scope.slice(1)) && <option value={scope}>{scope.slice(1)}（当前无归属）</option>}
        {courseOptions.map(name => <option key={name} value={'+' + name}>{name}</option>)}
      </select>
      <label htmlFor={`${id}-category`}>资料类别</label><select id={`${id}-category`} value={category} onChange={event => setCategory(event.target.value as SearchCategory)}>
        <option value="all">全部类别</option>{DOCUMENT_CATEGORIES.map(value => <option key={value} value={value}>{DOCUMENT_CATEGORY_LABELS[value]}</option>)}
        <option value="unclassified">未分类</option>
      </select>
      <label htmlFor={`${id}-folder`}>来源目录</label><select id={`${id}-folder`} value={folderId} onChange={event => setFolderId(event.target.value)}>
        <option value="">全部目录</option>{folders.map(folder => <option key={folder.id} value={folder.id}>{folderLabel(folder, folders)}{!folder.enabled && '（已暂停）'}</option>)}
      </select>
      <Button type="submit" size="sm" disabled={rebuilding || (!query.trim() && category === 'all' && !folderId && !scope)}>搜索正文</Button>
    </form>
    <div className="knowledge-actions"><span>{infoBusy ? '正在读取检索索引…' : infoError ? '暂无最新统计' : info ? `可检索：${info.parsedFiles} 个文件 · ${info.indexedPages} 页` : '正在读取检索索引…'}</span>
      <Button size="sm" variant="outline" disabled={rebuilding} onClick={() => {
        setInfoRefresh(value => value + 1); setRefresh(value => value + 1);
      }}>刷新检索</Button>
      <Button size="sm" variant="outline" disabled={loading || rebuilding} onClick={() => {
        setRebuilding(true); setError(''); setNotice('');
        void api.rebuildSearchIndex().then(next => { setInfo(next); setNotice('检索索引已重建，原文件与解析结果保留。'); setRefresh(value => value + 1); })
          .catch(cause => setError(message(cause))).finally(() => setRebuilding(false));
      }}>{rebuilding ? '正在重建…' : '重建检索索引'}</Button>
    </div>
    {infoError && <p className="knowledge-error" role="alert">索引概览读取失败：{infoError}
      <Button size="sm" onClick={() => setInfoRefresh(value => value + 1)}>重试概览</Button></p>}
    {queryError && !loading && <p className="knowledge-error" role="alert">正文查询失败：{queryError}
      <Button size="sm" onClick={() => setRefresh(value => value + 1)}>重试查询</Button></p>}
    {loading && !result && <output>正在检索…</output>}
    {notice && <output className="knowledge-notice">{notice}</output>}
    {error && <p className="knowledge-error" role="alert">{error}</p>}
    {result && <><p className="knowledge-search-count">{loading ? '正在检索…' : `找到 ${result.totalPages} 个命中页，来自 ${result.totalFiles} 个文件`}
      {result.query && ` · 关键词：${result.query}`}</p>
      <ul className="knowledge-search-results">{result.hits.map(hit => <SearchHit key={`${hit.fileHash}:${hit.pageNumber}:${hit.path}:${request?.folderId}:${refresh}:${revision}`}
        hit={hit} api={api} folderId={request?.folderId} />)}</ul>
      {!result.totalPages && !loading && <p className="knowledge-help">没有匹配的已解析文字。可调整关键词或类别，或先在文件列表中解析资料。</p>}
      {!!result.totalPages && <div className="knowledge-actions"><Button size="sm" variant="outline" disabled={loading || result.offset === 0}
        onClick={() => setRequest(previous => previous && ({ ...previous, offset: Math.max(0, result.offset - result.limit) }))}>上一组结果</Button>
        <span>第 {Math.floor(result.offset / result.limit) + 1} 页结果</span>
        <Button size="sm" variant="outline" disabled={loading || result.offset + result.limit >= result.totalPages}
          onClick={() => setRequest(previous => previous && ({ ...previous, offset: result.offset + result.limit }))}>下一组结果</Button></div>}
    </>}
  </section>;
}
