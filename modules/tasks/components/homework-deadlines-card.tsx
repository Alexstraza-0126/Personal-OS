import { useId, useRef, useState } from 'react';
import { BookOpenCheck, CalendarPlus, Check, ChevronRight } from 'lucide-react';
import type { StudyTask } from '../domain.mjs';
import type { HomeworkDeadlineGroup, HomeworkDeadlineSummary } from '../homework';
import './homework-deadlines-card.css';

const groups: readonly { key: HomeworkDeadlineGroup; label: string; hint: string }[] = [
  { key: 'overdue', label: '已逾期', hint: '仍未完成' },
  { key: 'urgent', label: '即将到期', hint: '未来 72 小时' },
  { key: 'recent', label: '近期作业', hint: '3～7 天内' },
];
const visiblePerGroup = 3;

export function HomeworkDeadlinesCard({ summary, onOpen, onComplete, onSchedule, onManage, busy = false }: {
  summary: HomeworkDeadlineSummary;
  onOpen: (task: StudyTask) => void;
  onComplete: (task: StudyTask) => Promise<void>;
  onSchedule: (task: StudyTask) => void;
  onManage: () => void;
  busy?: boolean;
}) {
  const headingId = useId();
  const pending = useRef(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  const [expanded, setExpanded] = useState<HomeworkDeadlineGroup[]>([]);
  const complete = async (task: StudyTask) => {
    if (pending.current || busy) return;
    pending.current = true; setPendingId(task.id); setError(null);
    try { await onComplete(task); }
    catch (cause) { setError({ id: task.id, text: cause instanceof Error ? cause.message : '未能保存完成状态，请重试。' }); }
    finally { pending.current = false; setPendingId(null); }
  };
  const disabled = busy || pendingId !== null;
  return <section className="homework-deadlines-card" aria-label="作业与截止提醒">
    <header className="homework-card-heading">
      <h2><BookOpenCheck size={17} />作业与截止提醒{summary.total > 0 && <span>{summary.total}</span>}</h2>
      <button onClick={onManage} disabled={disabled}>查看任务<ChevronRight size={14} /></button>
    </header>
    {summary.total === 0 ? <p className="homework-empty">暂无逾期或未来 7 天内到期的作业，按自己的节奏继续。</p>
      : <div className="homework-groups">{groups.map(group => {
        const items = summary[group.key], showAll = expanded.includes(group.key);
        if (!items.length) return null;
        return <section key={group.key} className={`homework-group homework-${group.key}`} aria-labelledby={`${headingId}-${group.key}`}>
          <div className="homework-group-heading"><h3 id={`${headingId}-${group.key}`}>{group.label}<span>{items.length}</span></h3><small>{group.hint}</small></div>
          <ul>{(showAll ? items : items.slice(0, visiblePerGroup)).map(item => <li key={item.id} data-homework-task-id={item.id}>
            <div className="homework-row">
              <button className="homework-open" aria-label={`打开任务：${item.title}`} onClick={() => onOpen(item.task)} disabled={disabled}>
                <strong>{item.title}</strong><span>{item.course} · {item.deadlineLabel}</span>
              </button>
              <span className="homework-remaining">{item.remainingLabel}</span>
              <div className="homework-actions">
                <button aria-label={`标记完成：${item.title}`} onClick={() => void complete(item.task)} disabled={disabled}><Check size={14} />{pendingId === item.id ? '保存中…' : '完成'}</button>
                <button aria-label={`安排时间：${item.title}`} onClick={() => onSchedule(item.task)} disabled={disabled}><CalendarPlus size={14} />安排</button>
              </div>
            </div>
            {error?.id === item.id && <p className="homework-save-error" role="alert">{error.text}</p>}
          </li>)}</ul>
          {items.length > visiblePerGroup && <button className="homework-expand" aria-expanded={showAll} onClick={() => setExpanded(previous => showAll ? previous.filter(key => key !== group.key) : [...previous, group.key])}>{showAll ? '收起' : `展开其余 ${items.length - visiblePerGroup} 项`}</button>}
        </section>;
      })}</div>}
  </section>;
}
