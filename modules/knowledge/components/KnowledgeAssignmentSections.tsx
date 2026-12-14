'use client';

import { Button } from '@/components/ui/button';
import type { KnowledgeDesktopApi, KnowledgeFile } from '../contracts/knowledge-types';
import { CURRENT_PARSER_VERSION } from '../contracts/parser/document-types';
import type { AssignmentSection } from '../contracts/assignment/assignment-types';
import { AssignmentTaskButton } from './AssignmentTaskButton';
import type { AssignmentTaskActions } from '../contracts/tasks/assignment-task-types';

const names = { assignment: '作业', exercise: '习题', solution: '答案', mixed: '习题与答案' };
const states = { candidate: '待确认', confirmed: '已确认', rejected: '已忽略', invalid: '已失效' };
function range(section: AssignmentSection, file: KnowledgeFile) {
  if (file.document?.parserType === 'docx') return '文档段落区域（逻辑文本页 1）';
  const first = section.locator.ranges[0]?.location, last = section.locator.ranges.at(-1)?.location;
  if (first?.kind === 'line_range' && last?.kind === 'line_range') return `第 ${first.startLine}–${last.endLine} 行`;
  return `第 ${section.pageStart}${section.pageStart === section.pageEnd ? '' : `–${section.pageEnd}`} ${file.document?.parserType === 'pptx' ? '张幻灯片' : '页'}`;
}
export function KnowledgeAssignmentSections({ file, api, busy, run, taskActions }: { file: KnowledgeFile; api: KnowledgeDesktopApi; busy: boolean; run: (operation: () => Promise<string>) => Promise<void>;taskActions?:AssignmentTaskActions }) {
  const sections = file.assignmentSections ?? [], visible = sections.filter(section => section.status !== 'rejected' && section.status !== 'invalid');
  const parsed = file.document?.status === 'completed' && file.document.parserVersion === CURRENT_PARSER_VERSION;
  const documentId = `document_${file.hash}`;
  const confirmed = visible.find(section => section.status === 'confirmed' && section.sectionType === 'assignment') ?? visible.find(section => section.status === 'confirmed');
  return <section className="knowledge-assignment-sections" aria-label={`${file.filename}的作业区域`}>
    <div className="knowledge-actions">
      <strong className="knowledge-assignment-badge">{confirmed ? `📝 包含${names[confirmed.sectionType]}`
        : visible.length ? (visible.every(section => section.sectionType === 'solution') ? '📝 发现可能的答案区域' : '📝 发现可能的作业 / 习题区域') : '作业 / 习题定位'}</strong>
      <Button size="sm" variant="outline" disabled={busy || !parsed} onClick={() => void run(async () => {
        const result = await api.detectAssignmentSections(documentId); return result.length ? `发现 ${result.length} 个本地区域，请核对后确认。` : '未找到明确的作业或习题标题，可在原文件中核对。';
      })}>定位作业区域</Button>
      {sections.length > 0 && <Button size="sm" variant="outline" disabled={busy || !parsed} onClick={() => void run(async () => {
        const result = await api.redetectAssignmentSections(documentId); return `已重新生成 ${result.length} 个候选区域；此文件的确认与忽略记录已重置。`;
      })}>重新检测</Button>}
    </div>
    <p className="knowledge-help">使用本机已解析文字和已有分析线索，无需 AI。只建立原文件的虚拟区域；重新检测会重置本文件的确认与忽略记录。</p>
    {sections.length > 0 && <ul>{sections.map(section => <li key={section.id} data-section-id={section.id}>
      <span className={`knowledge-assignment-state ${section.status}`}>{states[section.status]}</span>{' '}
      <strong>{section.confidence < 0.8 && section.status !== 'confirmed' ? `可能包含${names[section.sectionType]}` : names[section.sectionType]}：{range(section, file)}</strong>
      <div className="knowledge-actions">
        {section.status !== 'invalid' && section.status !== 'rejected' && <>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
            const opened = await api.openAssignmentSection(section.id);
            if (!opened.opened) throw new Error(opened.reason || '来源未通过校验，无法打开');
            return `已打开原文件；请在默认应用中定位到${range(section, file)}。`;
          })}>查看{section.sectionType === 'assignment' ? '作业' : names[section.sectionType]}</Button>
          {section.status === 'candidate' && <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
            await api.reviewAssignmentSection(section.id, 'confirmed'); return '已确认此区域，原文件保持不变。';
          })}>确认</Button>}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
            await api.reviewAssignmentSection(section.id, 'rejected'); return '已忽略此区域。';
          })}>忽略</Button>
        </>}
      </div>
      {taskActions&&section.sectionType!=='solution'&&section.status!=='invalid'&&section.status!=='rejected'&&<>
        {section.status==='confirmed'?<AssignmentTaskButton sectionId={section.id} actions={taskActions} disabled={busy}/>:<p className="knowledge-help">核对并确认区域后，可以添加到任务板。</p>}
      </>}
      {section.status === 'invalid' ? <p className="knowledge-parse-error">来源或解析结果已变化，请重新扫描、解析并检测。</p>
        : <details><summary>定位依据 · {section.detectionMethod === 'deterministic' ? '本地规则' : section.detectionMethod}</summary>
          {section.evidence.map((item, index) => <p key={index}>文本页 {item.pageNumber}：<q>{item.quote}</q></p>)}</details>}
    </li>)}</ul>}
  </section>;
}
