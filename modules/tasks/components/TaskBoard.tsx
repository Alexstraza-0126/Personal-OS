'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { StudyTask } from '../domain.mjs';
import { normalizeTaskDraft } from '../domain.mjs';
import { legacyCourseName } from '../legacy-course';
import { TaskKnowledgeSource } from './TaskKnowledgeSource';
import type { AssignmentTaskApi } from '@/modules/knowledge';
import { TASK_FILTERS, taskMatchesFilter } from './task-board-filter';
import type { TaskBoardFilter } from './task-board-filter';
export type { TaskBoardFilter } from './task-board-filter';

type LinkedEvent = {
  id: string;
  taskId?: string | null;
  title: string;
  date?: string;
  startTime?: string;
  endTime?: string;
  completed?: boolean;
};
type Props = {
  tasks: StudyTask[];
  events: LinkedEvent[];
  courses: { key: string; name: string }[];
  onSave: (task: StudyTask) => Promise<void>;
  onComplete: (id: string) => Promise<void>;
  onSchedule: (task: StudyTask) => void;
  onViewEvent: (id: string) => void;
  onLibrary: (task: StudyTask) => void;
  onDelete: (task: StudyTask) => Promise<void>;
  onDirty: (dirty: boolean) => void;
  sourceApi?: AssignmentTaskApi;
  focusedTaskId?: string | null;
  filter: TaskBoardFilter;
  onFilterChange: (filter: TaskBoardFilter) => void;
};
const labels: Record<StudyTask['status'], string> = {
  inbox: '待接取',
  ready: '待接取',
  scheduled: '待接取',
  in_progress: '进行中',
  blocked: '受阻',
  done: '已完成',
  cancelled: '已取消',
};
export function TaskBoard({
  tasks: committedTasks,
  events,
  courses,
  onSave,
  onComplete,
  onSchedule,
  onViewEvent,
  onLibrary,
  onDelete,
  onDirty,
  sourceApi,
  focusedTaskId,
  filter,
  onFilterChange,
}: Props) {
  // Keep an edited row mounted even when another window removes it or changes its filter.
  const [editBasis, setEditBasis] = useState<StudyTask[] | null>(null);
  const tasks = editBasis ?? committedTasks;
  const changedWhileEditing = editBasis !== null && editBasis !== committedTasks &&
    JSON.stringify(editBasis) !== JSON.stringify(committedTasks);
  useEffect(() => () => onDirty(false), [onDirty]);
  useEffect(() => {
    if (focusedTaskId)
      document
        .querySelector(`[data-task-id="${CSS.escape(focusedTaskId)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
  }, [focusedTaskId]);
  const [editing, setEditing] = useState<StudyTask | null>(null),
    [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState(''),
    [note, setNote] = useState(''),
    [courseKey, setCourseKey] = useState(''),
    [project, setProject] = useState(''),
    [homework, setHomework] = useState(false),
    [due, setDue] = useState(''),
    [estimate, setEstimate] = useState(''),
    [priority, setPriority] = useState<'low' | 'normal' | 'high'>('normal');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [feedback, setFeedback] = useState('');
  const [titleQuery, setTitleQuery] = useState('');
  const [projectQuery, setProjectQuery] = useState('');
  const [courseFilter, setCourseFilter] = useState('');
  const matches = tasks.filter(task =>
    taskMatchesFilter(task, filter) &&
    task.title.toLowerCase().includes(titleQuery.trim().toLowerCase()) &&
    (task.project ?? '').toLowerCase().includes(projectQuery.trim().toLowerCase()) &&
    (!courseFilter || (courseFilter === 'unlinked' ? !task.courseKey : courseFilter === `key:${task.courseKey}`)),
  );
  const scrollRef = useRef<HTMLDivElement>(null),
    editTrigger = useRef<HTMLButtonElement | null>(null),
    editAnchor = useRef<{ card: HTMLElement; offset: number } | null>(null);
  useLayoutEffect(() => {
    if (formOpen) return;
    editTrigger.current?.focus({ preventScroll: true });
    const anchor = editAnchor.current,
      scroller = scrollRef.current;
    if (anchor && scroller?.contains(anchor.card)) {
      // Folding a form must keep its card at the same place after scrolling within the editor.
      const delta =
        anchor.card.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top -
        anchor.offset;
      if (Math.abs(delta) > 0.5)
        scroller.scrollBy({ top: delta, behavior: 'instant' });
    }
    editAnchor.current = null;
  }, [formOpen]);
  const change = () => onDirty(true);
  function edit(trigger: HTMLButtonElement, task?: StudyTask) {
    setEditBasis(committedTasks);
    editTrigger.current = trigger;
    const card = trigger.closest<HTMLElement>('.quest-card'),
      scroller = scrollRef.current;
    editAnchor.current =
      card && scroller
        ? {
            card,
            offset:
              card.getBoundingClientRect().top -
              scroller.getBoundingClientRect().top,
          }
        : null;
    setEditing(task ?? null);
    setFormOpen(true);
    setTitle(task?.title ?? '');
    setNote(task?.note ?? '');
    setCourseKey(task?.courseKey ?? '');
    setProject(task?.project ?? '');
    setHomework(task?.source === '课程作业');
    setDue(
      task?.dueAt
        ? new Date(Date.parse(task.dueAt) + 8 * 3600000)
            .toISOString()
            .slice(0, 10)
        : '',
    );
    setEstimate(String(task?.estimatedMinutes ?? ''));
    setPriority(task?.priority ?? 'normal');
    setError('');
    setFeedback('');
    if (!task) scrollRef.current?.scrollTo({ top: 0 });
  }
  function closeForm() {
    setEditBasis(null);
    setFormOpen(false);
    setEditing(null);
    setError('');
    onDirty(false);
  }
  async function run(operation: () => Promise<void>, message: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    setFeedback('');
    try {
      await operation();
      setFeedback(message);
    } catch (error) {
      setError(error instanceof Error ? error.message : '任务保存失败，请重试');
    } finally {
      setBusy(false);
    }
  }
  const visible = tasks.filter((task) => taskMatchesFilter(task, filter));
  const originalClock = editing?.dueAt
    ? new Date(Date.parse(editing.dueAt) + 8 * 3600000).toISOString().slice(11, 23)
    : '23:59:59.000';
  const form = (
    <form
      className="quest-form"
      aria-label={editing ? '编辑任务' : '新建任务'}
      onSubmit={(event) => {
        event.preventDefault();
        if (changedWhileEditing) return;
        void run(
          async () => {
            const course = courses.find((item) => item.key === courseKey);
            const previousSource = editing && !editing.courseKey && editing.source !== '课程作业' &&
              editing.source !== editing.project ? editing.source : '';
            const draft = normalizeTaskDraft({
              title,
              note,
              courseKey,
              project,
              source: homework ? '课程作业' : course?.name || project.trim() || previousSource || '个人任务',
              dueAt: due ? `${due}T${originalClock}+08:00` : null,
              priority,
              estimatedMinutes: estimate === '' ? null : Number(estimate),
            });
            await onSave({
              ...editing,
              ...draft,
              id: editing?.id ?? `task_${crypto.randomUUID()}`,
              status: editing?.status ?? 'inbox',
              createdAt: editing?.createdAt ?? new Date().toISOString(),
            });
            closeForm();
          },
          editing ? '任务已更新。' : '任务已记录，等待接取。',
        );
      }}
    >
      <label>
        任务标题
        <input
          aria-label="任务标题"
          required
          maxLength={500}
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
            change();
          }}
        />
      </label>
      <label>
        任务描述
        <textarea
          aria-label="任务描述"
          maxLength={10000}
          value={note}
          onChange={(event) => {
            setNote(event.target.value);
            change();
          }}
        />
      </label>
      <div className="quest-form-fields">
        <label>
          所属课程
          <select
            aria-label="所属课程"
            value={courseKey}
            onChange={(event) => {
              setCourseKey(event.target.value);
              change();
            }}
          >
            <option value="">不关联课程</option>
            {courses.map((course) => (
              <option key={course.key} value={course.key}>
                {course.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          项目
          <input
            aria-label="项目"
            maxLength={160}
            value={project}
            onChange={(event) => {
              setProject(event.target.value);
              change();
            }}
          />
        </label>
        <label>
          截止日期
          <input
            aria-label="截止日期"
            type="date"
            value={due}
            onChange={(event) => {
              setDue(event.target.value);
              change();
            }}
          />
          {due && <small>北京时间 {originalClock.slice(0, 8)} 截止</small>}
        </label>
        <label>
          优先级
          <select
            aria-label="优先级"
            value={priority}
            onChange={(event) => {
              setPriority(event.target.value as typeof priority);
              change();
            }}
          >
            <option value="low">低</option>
            <option value="normal">普通</option>
            <option value="high">高</option>
          </select>
        </label>
      </div>
      <label>
        预计耗时（分钟）
        <input aria-label="预计耗时（分钟）" type="number" min={1} max={1440} step={1}
          placeholder="选填，1 至 1440" value={estimate}
          onChange={event => { setEstimate(event.target.value); change(); }} />
      </label>
      <label className="quest-homework-mark"><input type="checkbox" checked={homework} onChange={event => { setHomework(event.target.checked); change(); }} />将此任务标记为课程作业</label>
      <p>标题含“作业”或已确认的资料库作业也会进入主页截止提醒。截止日期是最后期限；执行时间另行安排。</p>
      {error && (
        <p className="quest-error" role="alert">
          {error}
        </p>
      )}
      <div className="quest-actions">
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={closeForm}
        >
          取消编辑
        </Button>
        {changedWhileEditing && <p role="alert">另一窗口已修改任务，当前草稿已保留。请复制需要的内容，取消编辑后核对最新记录。</p>}
        <Button type="submit" disabled={busy || changedWhileEditing}>
          {editing ? '保存任务' : '创建任务'}
        </Button>
      </div>
    </form>
  );
  return (
    <section className="quest-board" aria-label="任务板">
      <div className="quest-board-controls">
        <div className="quest-board-toolbar">
          <span>
            已完成 {tasks.filter((task) => task.status === 'done').length} /{' '}
            {tasks.length} 项目标
          </span>
          <Button
            disabled={busy || formOpen}
            onClick={(event) => edit(event.currentTarget)}
          >
            添加任务
          </Button>
        </div>
        <fieldset
          className="quest-filters"
          aria-label="任务状态筛选"
          disabled={busy || formOpen}
        >
          {TASK_FILTERS.map(([value, label]) => (
            <button
              key={value}
              aria-pressed={filter === value}
              onClick={() => onFilterChange(value)}
            >
              {label}
            </button>
          ))}
        </fieldset>
        <fieldset className="quest-filters quest-search" aria-label="组合检索任务" disabled={busy || formOpen}>
          <input type="search" aria-label="检索任务标题" placeholder="任务标题" value={titleQuery}
            onChange={event => setTitleQuery(event.target.value)} />
          <select aria-label="筛选课程" value={courseFilter} onChange={event => setCourseFilter(event.target.value)}>
            <option value="">所有课程</option>
            <option value="unlinked">无关联课程</option>
            {courses.map(course => <option value={`key:${course.key}`} key={course.key}>
              {course.name}{courses.some(item => item.key !== course.key && item.name === course.name) ? ` · ${course.key}` : ''}
            </option>)}
          </select>
          <input type="search" aria-label="检索项目" placeholder="所属项目" value={projectQuery}
            onChange={event => setProjectQuery(event.target.value)} />
          <button type="button" onClick={() => { setTitleQuery(''); setProjectQuery(''); setCourseFilter(''); }}>清空检索</button>
        </fieldset>
        <div className="quest-board-message" aria-live="polite">
          {feedback && <output className="quest-feedback">{feedback}</output>}
          {error && !formOpen && (
            <p className="quest-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
      <div className="quest-scroll" ref={scrollRef} aria-label="任务列表">
        <div className="quest-list">
          {formOpen && !editing && form}
          {!!visible.length && !matches.length && <p className="quest-empty">没有符合这些检索条件的任务，请清空检索或调整筛选。</p>}
          {matches.map((task) => {
            const linked = events.filter(
              (event) =>
                event.taskId === task.id ||
                (!event.taskId && event.id === task.scheduledEventId),
            );
            return (
              <article
                key={task.id}
                className={`quest-card ${task.status}`}
                data-task-id={task.id}
              >
                <header>
                  <button
                    className="task-check"
                    aria-label={`${task.status === 'done' ? '重新接取' : '完成'}任务：${task.title}`}
                    disabled={
                      busy ||
                      formOpen ||
                      !['in_progress', 'done'].includes(task.status)
                    }
                    onClick={() =>
                      void run(
                        () => onComplete(task.id),
                        task.status === 'done'
                          ? '已重新接取任务。'
                          : '✓ 任务完成！完成记录已保留。',
                      )
                    }
                  >
                    {task.status === 'done' ? '✓' : '○'}
                  </button>
                  <h3>{task.title}</h3>
                  <span className="quest-status">
                    {labels[task.status] ?? '待接取'}
                  </span>
                </header>
                <p className="quest-meta">
                  {courses.find(course => course.key === task.courseKey)?.name || task.knowledgeSource?.courseName ||
                    (!task.courseKey && task.project && task.project === task.source ? `项目：${task.project}` : task.source || '个人任务')}
                  {task.source === '课程作业' && task.courseKey && ' · 课程作业'}
                  {task.project &&
                    task.project !== task.source &&
                    ` · 项目：${task.project}`}{' '}
                  ·{' '}
                  {task.priority === 'high'
                    ? '高优先级'
                    : task.priority === 'low'
                      ? '低优先级'
                      : '普通优先级'}
                </p>
                {task.note && <p className="quest-description">{task.note}</p>}
                <p className="quest-meta">
                  截止：
                  {task.dueAt
                    ? new Date(task.dueAt).toLocaleString('zh-CN', {
                        timeZone: 'Asia/Shanghai',
                      })
                    : '未设置'}{' '}
                  ·{' '}
                  {linked.length
                    ? `已有 ${linked.length} 项日程`
                    : '尚未安排时间'}
                </p>
                {linked.map((event) => (
                  <button
                    key={event.id}
                    className="quest-linked-event"
                    onClick={() => onViewEvent(event.id)}
                  >
                    查看关联日程：{event.date} {event.startTime}–{event.endTime}
                    {event.completed ? '（日程已完成）' : ''}
                  </button>
                ))}
                {task.knowledgeSource && (
                  <TaskKnowledgeSource task={task} api={sourceApi} />
                )}
                <div className="quest-actions">
                  {['inbox', 'ready', 'scheduled', 'blocked'].includes(
                    task.status,
                  ) && (
                    <Button
                      size="sm"
                      disabled={busy || formOpen}
                      onClick={() =>
                        void run(
                          () => onSave({ ...task, status: 'in_progress' }),
                          '已接取任务，开始推进。',
                        )
                      }
                    >
                      接取任务
                    </Button>
                  )}
                  {task.status === 'in_progress' && (
                    <Button
                      size="sm"
                      disabled={busy || formOpen}
                      onClick={() =>
                        void run(
                          () => onComplete(task.id),
                          '✓ 任务完成！完成记录已保留。',
                        )
                      }
                    >
                      完成任务
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || formOpen}
                    onClick={(event) => edit(event.currentTarget, task)}
                  >
                    编辑任务
                  </Button>
                  {!['done', 'cancelled', 'blocked'].includes(task.status) && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || formOpen}
                      onClick={() => onSchedule(task)}
                    >
                      安排时间 / AI 排期
                    </Button>
                  )}
                  {(task.courseKey || legacyCourseName(task, courses)) && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => onLibrary(task)}
                    >
                      资料
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || formOpen}
                    onClick={() => {
                      const names = linked.slice(0, 5).map(item => item.title).join('、');
                      const details = names ? `（${names}${linked.length > 5 ? '等' : ''}）` : '';
                      if (!window.confirm(`删除任务“${task.title}”？将保留 ${linked.length} 项关联日程${details}，并解除任务关联。`)) return;
                      void run(() => onDelete(task), '任务已删除。关联日程保留。');
                    }}
                  >
                    删除任务
                  </Button>
                </div>
                {formOpen && editing?.id === task.id && form}
              </article>
            );
          })}
          {!visible.length && (
            <p className="quest-empty">
              {!tasks.length ? '这里还没有任务。可以先记录目标，稍后再安排时间。' : <>
                当前“{TASK_FILTERS.find(([key]) => key === filter)?.[1]}”筛选下没有匹配的任务。
                <Button variant="outline" size="sm" disabled={busy || formOpen}
                  onClick={() => onFilterChange('all')}>查看全部</Button>
              </>}
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
