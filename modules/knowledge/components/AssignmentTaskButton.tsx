'use client';
import { useRef, useState } from 'react';
import { recheckAssignment } from './recheck-assignment';
import { Button } from '@/components/ui/button';
import type {
  AssignmentTaskActions,
  AssignmentTaskPreparation,
} from '../contracts/tasks/assignment-task-types';

/** Explicit, editable confirmation. Merely mounting or scanning never creates a task. */
export function AssignmentTaskButton({
  sectionId,
  actions,
  disabled,
}: {
  sectionId: string;
  actions: AssignmentTaskActions;
  disabled: boolean;
}) {
  const [draft, setDraft] = useState<AssignmentTaskPreparation | null>(null);
  const [title, setTitle] = useState(''),
    [note, setNote] = useState(''),
    [due, setDue] = useState('');
  const [duplicate, setDuplicate] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [result, setResult] = useState<{ id: string; created: boolean } | null>(
    null,
  );
  const [needsCheck, setNeedsCheck] = useState(false);
  const lock = useRef(false);
  const command = useRef<{ commandId: string; issuedAt: number } | null>(null);
  async function run(operation: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (error) {
      setError(
        error instanceof Error ? error.message : '作业任务操作失败，请重试',
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="assignment-task-action">
      <Button
        size="sm"
        variant="outline"
        disabled={disabled || busy || Boolean(draft)}
        onClick={() =>
          void run(async () => {
            const prepared = await actions.api.prepare(sectionId);
            command.current = null;
            setDraft(prepared);
            setTitle(prepared.draft.title);
            setNote(prepared.draft.note ?? '');
            setDue('');
            setDuplicate(false);
            setResult(null);
          })
        }
      >
        添加到任务板
      </Button>
      {draft && (
        <form
          className="assignment-task-form"
          aria-label="确认作业任务"
          onSubmit={(event) => {
            event.preventDefault();
            if (needsCheck || disabled || (draft.existingTasks.length > 0 && !duplicate)) return;
            void run(async () => {
              command.current ??= { commandId: crypto.randomUUID(), issuedAt: Date.now() };
              const saved = await actions.onCreate({
                source: draft.source,
                draft: {
                  title,
                  note,
                  dueAt: due ? `${due}T23:59:59+08:00` : null,
                  priority: 'normal',
                },
                allowDuplicate: duplicate,
                ...command.current,
                profileGeneration: draft.profileGeneration,
              }).catch(error => {
                setNeedsCheck(true);
                setDuplicate(false);
                throw error;
              });
              setResult({ id: saved.task.id, created: saved.created });
              setDraft(null);
            });
          }}
        >
          <strong>确认添加作业任务</strong>
          <p>
            来源：{draft.source.filename} · 第 {draft.source.pageStart}
            {draft.source.pageStart !== draft.source.pageEnd &&
              `–${draft.source.pageEnd}`}{' '}
            页
          </p>
          <p>
            课程：{draft.source.courseName ?? '待确认，可在任务板编辑'}
            。只创建任务；执行时间稍后另行安排。
          </p>
          <label>
            作业任务标题
            <input
              aria-label="作业任务标题"
              required
              maxLength={500}
              value={title}
              disabled={busy}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label>
            作业任务描述
            <textarea
              aria-label="作业任务描述"
              maxLength={10000}
              value={note}
              disabled={busy}
              onChange={(event) => setNote(event.target.value)}
            />
          </label>
          <label>
            作业截止日期（可选）
            <input
              aria-label="作业截止日期"
              type="date"
              value={due}
              disabled={busy}
              onChange={(event) => setDue(event.target.value)}
            />
          </label>
          {needsCheck && (
            <div role="status">
              <p>保存结果尚未确认。已保留草稿，请先核对任务板，避免重复创建。</p>
              <Button type="button" disabled={busy || disabled} onClick={() => void run(async () => {
                const current = await recheckAssignment(actions.api, sectionId, draft);
                setDraft(current);
                setDuplicate(false);
                command.current = null;
                setNeedsCheck(false);
              })}>重新核对来源与已有任务</Button>
            </div>
          )}
          {!needsCheck && draft.existingTasks.length > 0 && (
            <div className="assignment-task-duplicates">
              <p>此作业区域已有关联任务：</p>
              {draft.existingTasks.map((task) => (
                <Button
                  key={task.id}
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => actions.onViewTask(task.id)}
                >
                  查看已有任务：{task.title}
                </Button>
              ))}
              <label>
                <input
                  type="checkbox"
                  checked={duplicate}
                  disabled={busy}
                  onChange={(event) => setDuplicate(event.target.checked)}
                />
                仍要另建一项独立任务
              </label>
            </div>
          )}
          <div className="knowledge-actions">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setNeedsCheck(false);
                setError('');
              }}
            >
              取消添加
            </Button>
            <Button
              type="submit"
              disabled={
                disabled ||
                busy ||
                needsCheck ||
                (draft.existingTasks.length > 0 && !duplicate)
              }
            >
              {busy ? '正在保存…' : '确认添加任务'}
            </Button>
          </div>
        </form>
      )}
      {result && (
        <div className="assignment-task-result">
          <output>
            {result.created
              ? '已添加到任务板，尚未创建日程。'
              : '此区域已有关联任务，本次没有重复创建。'}
          </output>
          <Button
            size="sm"
            variant="outline"
            onClick={() => actions.onViewTask(result.id)}
          >
            查看任务
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="knowledge-error">
          {error}
        </p>
      )}
    </div>
  );
}
