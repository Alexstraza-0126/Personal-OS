'use client';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import type { StudyTask } from '../domain.mjs';
import type {
  AssignmentTaskApi,
  TaskSourceResolution,
} from '@/modules/knowledge';

export function TaskKnowledgeSource({
  task,
  api,
}: {
  task: StudyTask;
  api?: AssignmentTaskApi;
}) {
  const [result, setResult] = useState<TaskSourceResolution | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  if (!task.knowledgeSource) return null;
  async function check(open = false) {
    if (!api || busy) return;
    const current = ++generation.current;
    setBusy(true);
    setResult(null);
    setError('');
    setMessage('');
    try {
      const checked = await (open ? api.open(task.id) : api.resolve(task.id));
      if (current !== generation.current) return;
      setResult(checked);
      if ('opened' in checked)
        setMessage(
          checked.opened
            ? '已打开原文件，请在默认程序中按核验后的页码定位。'
            : (checked.reason ?? '未能打开来源'),
        );
    } catch (error) {
      if (current === generation.current)
        setError(error instanceof Error ? error.message : '来源核验失败');
    } finally {
      if (current === generation.current) setBusy(false);
    }
  }
  return (
    <details
      className="task-knowledge-source"
      onToggle={(event) => {
        if (event.currentTarget.open) void check();
      }}
    >
      <summary>作业来源 · {task.knowledgeSource.filename}</summary>
      <p>
        引用：{task.knowledgeSource.citationId}
        <br />
        区域：{task.knowledgeSource.sectionId}
      </p>
      {!api && <p>请在桌面版核验来源，当前无法确认原文件。</p>}
      {busy && <p>正在核验原文件与作业区域…</p>}
      {result?.valid && result.file && (
        <div className="task-source-current">
          <p>原文件：{result.file.filename}</p>
          <p>当前有效路径：{result.file.path}</p>
          <p>
            作业页码：第 {result.pageStart}
            {result.pageStart !== result.pageEnd && `–${result.pageEnd}`} 页
          </p>
        </div>
      )}
      {result && !result.valid && (
        <p role="alert" className="quest-error">
          来源不可用：{result.reason}
          。请重新扫描、解析或确认来源；任务描述中的旧页码不能继续作为有效定位。
        </p>
      )}
      <div className="quest-actions">
        <Button
          size="sm"
          variant="outline"
          disabled={!api || busy}
          onClick={() => void check()}
        >
          重新核验来源
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!api || busy || !result?.valid}
          onClick={() => void check(true)}
        >
          打开作业来源
        </Button>
      </div>
      {message && <output>{message}</output>}
      {error && (
        <p role="alert" className="quest-error">
          {error}
        </p>
      )}
    </details>
  );
}
