'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { KnowledgeDesktopApi, KnowledgeFile } from '../contracts/knowledge-types';
import { CATEGORY_LABELS, KNOWLEDGE_CATEGORIES, type KnowledgeCategory } from '../contracts/classification/classification-types';

export function KnowledgeClassification({ file, api, busy, configured, run }: {
  file: KnowledgeFile; api: KnowledgeDesktopApi; busy: boolean; configured: boolean;
  run: (operation: () => Promise<string>) => Promise<void>;
}) {
  const selectId = useId();
  const [category, setCategory] = useState<KnowledgeCategory | ''>('');
  const { suggestion, review } = file.classification ?? { suggestion: null, review: null };
  const waiting = suggestion?.status === 'pending' || suggestion?.status === 'processing';
  if (file.document?.status !== 'completed') return null;
  const result = suggestion?.result;
  return <div className="knowledge-classification">
    <div className="knowledge-actions">
      <span className="knowledge-category">{review ? `已确认：${CATEGORY_LABELS[review.category]}`
        : result ? `AI 建议：${CATEGORY_LABELS[result.category]} · 待确认` : '尚未分类'}</span>
      <span className="knowledge-classification-status">{suggestion && {
        pending: '等待分类', processing: '分类中', completed: '分类完成', failed: '分类失败',
      }[suggestion.status]}</span>
      <Button size="sm" variant="outline" disabled={busy || waiting || !configured}
        onClick={() => void run(async () => {
          const next = await api.classifyFile(file.hash);
          return next.status === 'completed' ? '已复用相同内容与模型的分类结果。' : '文档已加入 AI 分类队列。';
        })}>{suggestion?.status === 'failed' ? '重试分类' : 'AI 分类'}</Button>
    </div>
    {suggestion?.status === 'failed' && <p className="knowledge-parse-error">{suggestion.errorMessage}。索引与解析结果保留。</p>}
    {result && <details className="knowledge-classification-evidence"><summary>
      模型自评 {Math.round(result.confidence * 100)}% · 查看分类依据{result.confidence < 0.6 && ' · 低置信度，请核对'}
    </summary>
      {review && <p>AI 建议：{CATEGORY_LABELS[result.category]}。当前采用你确认的类别。</p>}
      <p>{result.rationale}</p>
      <ul>{result.evidence.map((item, index) => <li key={`${item.pageNumber}:${index}`}>
        {file.document?.parserType === 'pptx' ? '幻灯片' : file.document?.parserType === 'pdf' ? '第' : '文本页'} {item.pageNumber}
        {file.document?.parserType === 'pdf' && ' 页'}：<q>{item.quote}</q>
      </li>)}</ul>
      <p>模型：{suggestion.modelVersion}{suggestion.returnedModel && suggestion.returnedModel !== suggestion.modelVersion && `（返回 ${suggestion.returnedModel}）`}
        {' · '}{suggestion.service}</p>
      <p>使用 {suggestion.sampledPages.length}/{suggestion.totalPages} 页的文字，共 {suggestion.sampledCharacters} 字符。
        {suggestion.partial ? '仅使用部分片段，分类可能遗漏其他内容。' : '已使用全部非空页文字。'}模型自评不代表准确率。</p>
    </details>}
    <div className="knowledge-category-review">
      {result && !review && <Button size="sm" variant="outline" disabled={busy}
        onClick={() => void run(async () => { await api.setFileCategory(file.hash, result.category, suggestion.id); return '已确认资料类别。'; })}>确认建议</Button>}
      <label htmlFor={selectId}>手动类别</label>
      <select id={selectId} value={category} onChange={event => setCategory(event.target.value as KnowledgeCategory | '')}>
        <option value="">选择类别</option>
        {KNOWLEDGE_CATEGORIES.map(value => <option key={value} value={value}>{CATEGORY_LABELS[value]}</option>)}
      </select>
      <Button size="sm" variant="outline" disabled={busy || !category} onClick={() => void run(async () => {
        if (!category) return '';
        await api.setFileCategory(file.hash, category); setCategory(''); return '已保存人工类别，后续 AI 建议不会覆盖。';
      })}>保存类别</Button>
      {review && <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
        await api.clearFileCategory(file.hash); return '已清除人工类别，保留 AI 建议。';
      })}>清除人工类别</Button>}
    </div>
  </div>;
}
