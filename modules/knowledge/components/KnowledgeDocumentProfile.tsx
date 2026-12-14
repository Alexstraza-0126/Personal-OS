'use client';

import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { KnowledgeDesktopApi, KnowledgeFile } from '../contracts/knowledge-types';
import { DOCUMENT_CATEGORIES, DOCUMENT_CATEGORY_LABELS, type DocumentCategory, type KnowledgeCourse } from '../contracts/analysis/analysis-types';
import { CURRENT_PARSER_VERSION } from '../contracts/parser/document-types';

export function KnowledgeDocumentProfile({ file, api, courses, busy, configured, run, showAnalysisActions = true }: {
  file: KnowledgeFile; api: KnowledgeDesktopApi; courses: KnowledgeCourse[]; busy: boolean; configured: boolean;
  run: (operation: () => Promise<string>) => Promise<void>;
  showAnalysisActions?: boolean;
}) {
  const id = useId(), [category, setCategory] = useState<DocumentCategory | ''>(''), [course, setCourse] = useState<string | null>(null);
  const view = file.profile, analysis = view?.analysis, profile = analysis?.profile;
  const waiting = analysis?.status === 'pending' || analysis?.status === 'processing';
  if (file.document?.status !== 'completed' || file.document.parserVersion !== CURRENT_PARSER_VERSION) return null;
  const confidence = profile ? profile.confidence >= 0.8 ? '高' : profile.confidence >= 0.55 ? '中' : '低' : null;
  return <section className="knowledge-document-profile" aria-label="资料理解">
    <div className="knowledge-actions"><strong>类别：{view?.category ? DOCUMENT_CATEGORY_LABELS[view.category] : '未判断'}</strong>
      <span>{view?.classificationSource === 'user' ? '人工修正' : view?.classificationSource === 'ai' ? 'AI 判断' : ''}</span>
      <span className="knowledge-analysis-status">{analysis ? { pending: '等待分析', processing: '分析中', completed: '已分析', failed: '分析失败' }[analysis.status] : '未分析'}</span>
      {confidence && <span>置信度：{confidence}</span>}
      {showAnalysisActions && <Button size="sm" variant="outline" disabled={busy || waiting || !configured} onClick={() => void run(async () => {
        const next = await api.analyzeFile(file.hash); return next.status === 'completed' ? '已复用当前文件与版本的分析结果。' : '资料已加入分析队列。';
      })}>{analysis?.status === 'failed' ? '重试分析' : '分析此文件'}</Button>}
      {showAnalysisActions && analysis?.status === 'completed' && <Button size="sm" variant="outline" disabled={busy || waiting || !configured} onClick={() => void run(async () => {
        await api.analyzeFile(file.hash, true); return '已请求重新分析，人工修正继续保留。';
      })}>重新分析</Button>}
    </div>
    <p className="knowledge-profile-course">课程：{view?.course.courseName || '未关联'}{view?.course.source === 'user' ? ' · 人工关联' : view?.course.source === 'existing' ? ' · 已匹配现有课程' : ''}
      {view?.course.match === 'title_stem' && '（目录名称相近，请核对）'}</p>
    {analysis?.status === 'failed' && <p className="knowledge-parse-error">{analysis.errorMessage}。索引、检索与引用继续可用。</p>}
    {profile && <>
      <p className="knowledge-help">样本线索：作业 {profile.hasAssignment ? '有' : '未发现'} · 习题 {profile.hasExercises ? '有' : '未发现'} · 答案 {profile.hasSolution ? '有' : '未发现'}。
        {!!profile.assignmentCandidatePages.length && `候选页：${profile.assignmentCandidatePages.join('、')}。`}仅记录线索，不提取或生成作业。</p>
      <details><summary>分析依据与范围</summary><p>{profile.subject || '学科未确定'} · {profile.language || '语言未确定'}</p>
        <ul>{profile.evidence.map((item, index) => <li key={index}>解析页 {item.pageNumber}：<q>{item.quote}</q></li>)}</ul>
        <p className="knowledge-help">使用 {analysis.sampledPages.length} / {file.document.pageCount} 页、{analysis.sampledCharacters} 字符，{analysis.passes} 次分析。
          {analysis.partial ? '只使用部分内容；未发现不代表全文没有。' : '已使用非空页文字。'}置信度为模型自评。</p>
        <p className="knowledge-help">{analysis.service} · {analysis.model}</p>
      </details>
    </>}
    <div className="knowledge-category-review"><label htmlFor={`${id}-category`}>修正资料类别</label>
      <select id={`${id}-category`} value={category} onChange={event => setCategory(event.target.value as DocumentCategory | '')}>
        <option value="">保留当前类别</option>{DOCUMENT_CATEGORIES.map(item => <option key={item} value={item}>{DOCUMENT_CATEGORY_LABELS[item]}</option>)}
      </select>
      <label htmlFor={`${id}-course`}>修正关联课程</label><input id={`${id}-course`} list={`${id}-courses`} maxLength={160} placeholder={view?.course.courseName || '选择或输入课程；留空表示未关联'}
        value={course ?? view?.course.courseName ?? ''} onChange={event => setCourse(event.target.value)} />
      <datalist id={`${id}-courses`}>{[...new Set([...courses.map(item => item.name), ...(view?.course.courseName ? [view.course.courseName] : [])])].map(name => <option value={name} key={name}>{name}</option>)}</datalist>
      <Button size="sm" variant="outline" disabled={busy || (!category && course === null)} onClick={() => void run(async () => {
        await api.setProfileOverride(file.hash, { category: category || view?.override?.category || null, courseName: course ?? view?.override?.courseName ?? null });
        setCategory(''); setCourse(null); return '已保存资料修正，扫描和 AI 分析不会覆盖。';
      })}>保存资料修正</Button>
      {view?.override && <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => { await api.clearProfileOverride(file.hash); return '已清除本阶段的人工修正。'; })}>清除资料修正</Button>}
    </div>
  </section>;
}
