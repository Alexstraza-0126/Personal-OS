import { Button } from '@/components/ui/button';
import type { StudyTask } from '@/desktop/task-domain.mjs';
import { deadlineLabel } from '@/lib/agent/service/task-capture';

import type { PendingTaskAction } from '../../modules/tasks';
export type { PendingTaskAction } from '../../modules/tasks';

export function TaskActionChoice({ value, busy, error, onChoose, onCancel }: {
  value: PendingTaskAction; busy: boolean; error: string;
  onChoose: (task: StudyTask) => Promise<void>; onCancel: () => void;
}) {
  return <section className="task-capture-card" aria-label="选择作业任务">
    <h3>要{value.kind === 'complete' ? '完成' : '修改截止日期'}哪项任务？</h3>
    <p>{value.candidates.length === 1 ? '请核对任务并点击确认。' : '有多个可能的任务，请选择后继续。'}</p>
    <div className="task-action-choices">{value.candidates.map(task => <Button key={task.id} variant="outline" disabled={busy} onClick={() => void onChoose(task)}>
      <span>{task.title}<small>{task.source} · {deadlineLabel(task.dueAt)}</small></span>
    </Button>)}</div>
    {error && <p role="alert">{error}</p>}
    <Button variant="ghost" disabled={busy} onClick={onCancel}>取消本次操作</Button>
  </section>;
}
