'use client';

import { useEffect, useRef, useState } from 'react';
import { verifiedExcerpt } from './verified-excerpt';
import { Button } from '@/components/ui/button';
import type { KnowledgeDesktopApi } from '../contracts/knowledge-types';
import type { SearchLocation } from '../contracts/search/search-types';
import type { CitationOpenResult, KnowledgeCitation, KnowledgeCitationSource } from '../contracts/citation/citation-types';

export function KnowledgeCitationSourceButton({ api, source, location }: { api: KnowledgeDesktopApi; source: KnowledgeCitationSource; location?: SearchLocation }) {
  return <CitationActions key={JSON.stringify([source, location])} api={api} source={source} location={location} />;
}

function CitationActions({ api, source, location }: { api: KnowledgeDesktopApi; source: KnowledgeCitationSource; location?: SearchLocation }) {
  const [preview, setPreview] = useState('');
  const [copied, setCopied] = useState(false);
  const [citation, setCitation] = useState<KnowledgeCitation | null>(null);
  const [result, setResult] = useState<CitationOpenResult | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);
  async function inspect(copy: boolean) {
    const current = generation.current;
    setBusy(true); setCopied(false); setError('');
    try {
      const saved = citation ?? await api.createCitation(source, location);
      if (current !== generation.current) return;
      setCitation(saved);
      const text = verifiedExcerpt(await api.resolveCitation(saved, location));
      if (current !== generation.current) return;
      if (!text || (copy && text !== preview)) throw Error();
      if (!copy) { setPreview(text); return; }
      try {
        await navigator.clipboard.writeText(text);
        if (current === generation.current) setCopied(true);
      } catch {
        if (current === generation.current) setError('无法写入剪贴板，请检查应用权限后重试。');
      }
    } catch {
      if (current === generation.current) {
        setPreview('');
        setError('无法核验或原文已变化，请重新检索后预览。');
      }
    } finally { if (current === generation.current) setBusy(false); }
  }
  return <div className="knowledge-citation-source">
    <Button size="sm" variant="outline" disabled={busy || source.locator.endOffset <= source.locator.startOffset}
      onClick={() => void inspect(false)}>预览摘录</Button>
    {preview && <section aria-label="摘录预览">
      <blockquote style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{preview}</blockquote>
      <Button size="sm" disabled={busy} onClick={() => void inspect(true)}>核验并复制摘录</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPreview('')}>关闭预览</Button>
      {copied && <output>已复制已核验的摘录。</output>}
    </section>}
    <Button size="sm" variant="outline" disabled={busy || source.locator.endOffset <= source.locator.startOffset} onClick={() => {
      const current = generation.current; setBusy(true); setError(''); setResult(null);
      void (async () => {
        const saved = citation ?? await api.createCitation(source, location);
        if (current !== generation.current) return;
        setCitation(saved);
        const opened = await api.openCitation(saved, location);
        if (current === generation.current) setResult(opened);
      })().catch(cause => { if (current === generation.current) setError(cause instanceof Error ? cause.message : '来源核验失败，请重试'); })
        .finally(() => { if (current === generation.current) setBusy(false); });
    }}>{busy ? '正在核验来源…' : '查看来源'}</Button>
    <span className="knowledge-help">核验文件内容与片段后，用默认应用打开原文件。</span>
    {citation && <details><summary>引用信息</summary>
      <p className="knowledge-path">引用：{citation.citationId}</p>
      <p className="knowledge-help">解析版本：{citation.parserVersion} · 片段位置：{citation.locator.startOffset}–{citation.locator.endOffset}（Unicode 字符）</p>
      <p className="knowledge-path">内容指纹：{citation.contentFingerprint}</p>
    </details>}
    {result && <output className={result.opened ? 'knowledge-source-available' : 'knowledge-parse-error'}>
      {result.opened ? '已打开原文件；请在默认应用中按所示页码或文本位置定位。' : result.reason ?? '引用暂时无法解析，请重新扫描。'}
    </output>}
    {result?.path && <p className="knowledge-path">已核验来源：{result.path}</p>}
    {error && <p className="knowledge-error" role="alert">{error}</p>}
  </div>;
}
