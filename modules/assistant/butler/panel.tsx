'use client';

import { useId, useState, type MouseEvent } from 'react';
import { ChevronDown, Reply, Workflow, X } from 'lucide-react';
import type { KnowledgeDesktopApi } from '../../knowledge';
import { AnswerSources } from '../knowledge-chat';
import type { Control, RunView, Specialist, Status } from './contracts';
import './panel.css';

type Props = {
  enabled: boolean;
  disabled: boolean;
  busy: boolean;
  runs: RunView[];
  targetId?: string;
  onToggle: () => void;
  onTarget: (runId?: string) => void;
  onControl: (runId: string, action: Control) => void;
  onProposal: (runId: string) => void;
  onClearInvalid: (runId: string) => Promise<number>;
  knowledgeApi?: Pick<KnowledgeDesktopApi, 'getCitation' | 'resolveCitation' | 'openCitation'>;
};

const roles: Record<Specialist, string> = {
  knowledge: '资料检索', tasks: '任务', planning: '排程', review: '复盘', health: '健康',
};
const statuses: Record<Status, string> = {
  pending: '排队中', running: '进行中', waiting: '待回复', paused: '已暂停',
  succeeded: '已完成', failed: '失败', cancelled: '已取消',
};

function active(status: Status) {
  return status === 'pending' || status === 'running' || status === 'waiting' || status === 'paused';
}

function focusComposer(event: MouseEvent<HTMLButtonElement>) {
  event.currentTarget.closest('.ai-conversation-pane, .ai-dialog')
    ?.querySelector<HTMLTextAreaElement>('.chat-compose textarea')?.focus();
}

type RowProps = Pick<Props, 'disabled' | 'targetId' | 'onTarget' | 'onControl' | 'onProposal' | 'onClearInvalid' | 'knowledgeApi'> & { run: RunView };

function RunRow({ run, disabled, targetId, onTarget, onControl, onProposal, onClearInvalid, knowledgeApi }: RowProps) {
  const [expanded, setExpanded] = useState(false);
  const [cleanup, setCleanup] = useState<{ revision: number; busy?: boolean; message: string }>();
  const detailsId = useId();
  const { status, runId, goal, revision } = run;
  const feedback = cleanup?.revision === revision ? cleanup : undefined;
  async function clearInvalid() {
    setCleanup({ revision, busy: true, message: '正在核对草案授权…' });
    try {
      const count = await onClearInvalid(runId);
      setCleanup({
        revision: count ? revision + 1 : revision,
        message: count ? '已清理 ' + count + ' 份失效草案。' : '没有可清理的失效草案。',
      });
    } catch {
      setCleanup({ revision, message: '暂时无法核对授权，已保留草案，请稍后重试。' });
    }
  }
  const reply = status === 'succeeded' ? '追问' : '回复';
  const resume = status === 'failed' ? '重试' : '继续';
  return <li className="butler-run" data-target={targetId === runId}>
    <div className="butler-row">
      <button type="button" className="butler-summary" aria-expanded={expanded} aria-controls={detailsId}
        onClick={() => setExpanded(!expanded)}>
        <ChevronDown size={14} aria-hidden="true" />
        <span className="butler-status" data-status={status}>{statuses[status]}</span>
        <strong title={goal}>{goal}</strong>
      </button>
      <div className="butler-actions">
        {(active(status) || status === 'succeeded') &&
          <button type="button" disabled={disabled} aria-label={reply + '任务 ' + goal} aria-pressed={targetId === runId}
            onClick={event => { onTarget(targetId === runId ? undefined : runId); focusComposer(event); }}>{reply}</button>}
        {(status === 'running' || status === 'pending' || status === 'waiting') &&
          <button type="button" disabled={disabled} aria-label={'暂停任务 ' + goal} onClick={() => onControl(runId, 'PAUSE')}>暂停</button>}
        {(status === 'paused' || status === 'failed' || status === 'cancelled') &&
          <button type="button" disabled={disabled} aria-label={resume + '任务 ' + goal} onClick={() => onControl(runId, 'RESUME')}>{resume}</button>}
        {active(status) &&
          <button type="button" disabled={disabled} aria-label={'取消任务 ' + goal} onClick={() => onControl(runId, 'CANCEL')}>取消</button>}
        {run.hasProposal && <>
          <button type="button" disabled={disabled || feedback?.busy} aria-label={'查看排程草案 ' + goal} onClick={() => onProposal(runId)}>查看排程草案</button>
          <button type="button" disabled={disabled || feedback?.busy} aria-label={'清理失效草案 ' + goal} onClick={clearInvalid}>清理失效草案</button>
        </>}
      </div>
    </div>
    {feedback && <output className="butler-note">{feedback.message}</output>}
    {run.questions.map(question => <p className="butler-question" key={question.questionId}>{question.text}</p>)}
    {status === 'failed' && run.detail && <p className="butler-error">{run.detail}</p>}
    <div id={detailsId} hidden={!expanded} className="butler-detail">
      {expanded && <>
        <div className="butler-jobs">
          {run.jobs.map(job => <span key={job.id}>{roles[job.role]} · {statuses[job.status]}</span>)}
        </div>
        {status !== 'failed' && run.detail && <p>{run.detail}</p>}
        {knowledgeApi && <AnswerSources key={run.revision} api={knowledgeApi} sources={run.citations} />}
      </>}
    </div>
  </li>;
}

export function ButlerPanel({ enabled, disabled, busy, runs, onToggle, ...actions }: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const listId = useId();
  const unfinished = runs.filter(run => active(run.status)).length;
  if (!enabled) return <button type="button" className="knowledge-trigger" disabled={disabled}
    onClick={() => { setCollapsed(false); onToggle(); }}>
    <Workflow size={15} aria-hidden="true" />管家{unfinished > 0 && ' · ' + unfinished + ' 项未完成'}
  </button>;

  const waiting = runs.filter(run => run.questions.length > 0).length;
  const target = runs.find(run => actions.targetId === run.runId);
  return <section className="butler-panel" aria-label="管家任务">
    <div className="butler-row">
      <button type="button" className="butler-summary" aria-expanded={!collapsed} aria-controls={listId}
        onClick={() => setCollapsed(!collapsed)}>
        <Workflow size={15} aria-hidden="true" />管家
        <output>
          {busy ? '正在分派…' : runs.length > 0 && (unfinished ? '未完成 ' + unfinished : '已结束 ' + runs.length)}
          {waiting > 0 && ' · 待回复 ' + waiting}
        </output>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      <button type="button" className="butler-close" aria-label="退出管家模式" title="退出管家模式"
        disabled={disabled} onClick={onToggle}><X size={15} aria-hidden="true" /></button>
    </div>
    <div id={listId} hidden={collapsed} className="butler-body">
      <p className="butler-note">AI 按需读取资料片段、任务、日程、复盘和已授权的健康数据。写入前仍需确认。</p>
      {runs.length ? <ul>{runs.map(run => <RunRow key={run.runId} run={run} disabled={disabled} {...actions} />)}</ul>
        : <p className="butler-note">可以一次交代多件事。补充时可点“回复”指定任务，也可以让管家判断。</p>}
    </div>
    {target && <div className="butler-target">
      <Reply size={14} aria-hidden="true" />回复
      <strong title={target.goal}>{target.goal}</strong>
      <button type="button" disabled={disabled} onClick={event => { actions.onTarget(); focusComposer(event); }}>取消指定</button>
    </div>}
  </section>;
}
