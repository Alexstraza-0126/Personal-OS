'use client';

import { useEffect, useMemo, useRef, useState, type SubmitEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { createMemoryClient, type MemoryDesktopApi } from './memory-client';
import { validateCreateMemory } from './memory-validation';
import type { CreateMemoryInput, MemoryCategory, MemoryRecord, MemorySnapshot, MemoryVersion } from './types';

import { usageLabel } from './usage-label';

const categories: Record<MemoryCategory, string> = {
  schedule_preference: '日程偏好', task_preference: '任务偏好', interaction_preference: '交互偏好',
};
const details = { concise: '简洁', standard: '标准', detailed: '详细' };
type Editor = {
  splitWeekend: boolean; weekendStart: string; weekendEnd: string;
  record: MemoryRecord | null; category: MemoryCategory; version: MemoryVersion;
  startTime: string; endTime: string; minutes: string; detail: 'concise' | 'standard' | 'detailed'; enabled: boolean;
};
type Confirmation = { kind: 'delete' | 'disable' | 'enable'; record: MemoryRecord; version: MemoryVersion }
  | { kind: 'global'; enabled: boolean; version: MemoryVersion };

function version(snapshot: MemorySnapshot): MemoryVersion {
  return { generation: snapshot.generation, revision: snapshot.revision };
}
function displayValue(record: MemoryRecord): string {
  switch (record.category) {
    case 'schedule_preference': return record.value.weekend
      ? `周一至周五 ${record.value.startTime}–${record.value.endTime} · 周末 ${record.value.weekend.startTime}–${record.value.weekend.endTime} · 北京时间`
      : `${record.value.startTime}–${record.value.endTime} · 北京时间`;
    case 'task_preference': return `${record.value} 分钟`;
    case 'interaction_preference': return details[record.value];
  }
}
function draft(snapshot: MemorySnapshot, record: MemoryRecord | null = null): Editor {
  const weekend = record?.category === 'schedule_preference' ? record.value.weekend : undefined;
  return { splitWeekend: !!weekend, weekendStart: weekend?.startTime ?? '09:00', weekendEnd: weekend?.endTime ?? '11:00',
    record, category: record?.category ?? 'schedule_preference', version: version(snapshot),
    startTime: record?.category === 'schedule_preference' ? record.value.startTime : '19:00',
    endTime: record?.category === 'schedule_preference' ? record.value.endTime : '21:00',
    minutes: record?.category === 'task_preference' ? String(record.value) : '45',
    detail: record?.category === 'interaction_preference' ? record.value : 'standard', enabled: record?.enabled ?? true };
}
function input(editor: Editor): CreateMemoryInput {
  const common = { source: 'user_confirmed' as const, enabled: editor.enabled };
  switch (editor.category) {
    case 'schedule_preference': return validateCreateMemory({ ...common, category: editor.category, key: 'preferred_planning_window',
      value: { startTime: editor.startTime, endTime: editor.endTime, timeZone: 'Asia/Shanghai',
        ...(editor.splitWeekend && { weekend: { startTime: editor.weekendStart, endTime: editor.weekendEnd } }) } });
    case 'task_preference': return validateCreateMemory({ ...common, category: editor.category, key: 'preferred_focus_minutes', value: Number(editor.minutes) });
    case 'interaction_preference': return validateCreateMemory({ ...common, category: editor.category, key: 'response_detail', value: editor.detail });
  }
}
function message(error: unknown): string {
  return error instanceof Error ? error.message : '偏好操作失败，请重试。';
}

export function MemorySettings({ api }: { api?: MemoryDesktopApi }) {
  const client = useMemo(() => api ? createMemoryClient(api) : null, [api]);
  const [snapshot, setSnapshot] = useState<MemorySnapshot | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const initialEditor = useRef<Editor | null>(null);
  function beginEditing(value: Editor) {
    initialEditor.current = value;
    setEditor(value);
  }
  function reload() {
    if (!client || lock.current) return;
    if (editor && JSON.stringify(editor) !== JSON.stringify(initialEditor.current)
        && !window.confirm('放弃尚未保存的偏好修改并重新载入？取消可继续编辑。')) return;
    void run(() => client.getSnapshot(), '偏好列表已重新载入。');
  }
  const lock = useRef(false);
  const editorRef = useRef<HTMLFormElement>(null);
  const confirmationRef = useRef<HTMLFieldSetElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const editing = Boolean(editor || confirmation);

  useEffect(() => {
    const panel = confirmationRef.current ?? editorRef.current;
    panel?.scrollIntoView({ block: 'nearest' });
    panel?.focus({ preventScroll: true });
  }, [editing]);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);

  useEffect(() => {
    if (!client) return;
    let active = true;
    void client.getSnapshot().then(data => {
      if (active) { setSnapshot(data); setError(''); }
    }).catch(cause => { if (active) setError(message(cause)); });
    return () => { active = false; };
  }, [client]);

  async function run(operation: () => Promise<MemorySnapshot>, success: string) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const data = await operation();
      setSnapshot(data); setEditor(null); setConfirmation(null); setNotice(success);
    } catch (cause) { setError(message(cause)); }
    finally { lock.current = false; setBusy(false); }
  }

  function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!client || !editor || lock.current) return;
    let data: CreateMemoryInput;
    try { data = input(editor); }
    catch (cause) { setError(message(cause)); return; }
    const options = { userConfirmed: true as const, expectedVersion: editor.version };
    const record = editor.record;
    const operation = record
      ? () => client.updateMemory(record.id, { source: 'user_confirmed', value: data.value, enabled: data.enabled }, options)
      : () => client.createMemory(data, options);
    void run(operation, snapshot?.enabled ? '偏好已保存。' : '偏好已保存，Memory 总开关仍关闭。');
  }

  function confirm() {
    if (!client || !confirmation || lock.current) return;
    const options = { userConfirmed: true as const, expectedVersion: confirmation.version };
    switch (confirmation.kind) {
      case 'global': void run(() => client.setMemoryEnabled(confirmation.enabled, options), confirmation.enabled ? 'Memory 已开启。' : 'Memory 已关闭，记录已保留。'); break;
      case 'delete': void run(() => client.deleteMemory(confirmation.record.id, options), '偏好已删除。'); break;
      case 'disable': void run(() => client.disableMemory(confirmation.record.id, options), '此偏好已禁用，记录仍可查看。'); break;
      case 'enable': void run(() => client.updateMemory(confirmation.record.id, { source: 'user_confirmed', enabled: true }, options), '此偏好已启用。'); break;
    }
  }

  return <section className="memory-settings" aria-label="偏好记忆管理" aria-busy={busy}>
    <header><div><h2>偏好记忆 · Memory</h2><p>只保存你确认的偏好，可随时修改、删除或关闭。常用时段用于排期，回复详略影响聊天和排期说明的展示。专注时长不会自动改写任务工作量。</p><p>你的当前要求和日程、任务信息优先，安排仍需你确认保存。</p></div>
      <Button type="button" size="sm" variant="outline" disabled={!client || busy} onClick={reload}>重新载入</Button></header>
    {!client && <p className="memory-empty">请在支持偏好管理的桌面应用中使用。浏览器预览不保存偏好。</p>}
    {client && !snapshot && !error && <p className="memory-empty">正在读取本地偏好…</p>}
    {snapshot && <>
      <div className="memory-global"><span><strong>Memory 总开关</strong><small>{snapshot.enabled ? '已开启 · 仅使用已启用的偏好' : '已关闭 · 不使用偏好，已保存的记录保留'}</small></span>
        <Switch aria-label="Memory 总开关" checked={snapshot.enabled} disabled={busy || editing} onCheckedChange={enabled => {
          setNotice(''); setError(''); setConfirmation({ kind: 'global', enabled, version: version(snapshot) });
        }} /></div>
      <div className="memory-list-heading"><h3>已确认的偏好 <span>{snapshot.memories.length}</span></h3>
        <Button type="button" size="sm" variant="outline" disabled={busy || editing || snapshot.memories.length === 3} onClick={() => {
          const next = draft(snapshot);
          const available = (Object.keys(categories) as MemoryCategory[]).find(category => !snapshot.memories.some(record => record.category === category));
          if (available) next.category = available;
          setError(''); setNotice(''); beginEditing(next);
        }}>添加偏好</Button></div>
      {!snapshot.memories.length && <p className="memory-empty">还没有已保存的偏好。你可以手动添加，并在核对后确认保存。</p>}
      <div className="memory-list">{snapshot.memories.map(record => <article className="memory-item" aria-label={categories[record.category]} key={record.id}>
        <div className="memory-item-heading"><h4>{categories[record.category]}</h4><span className={record.enabled ? 'memory-state' : 'memory-state disabled'}>{record.enabled ? '已启用' : '已禁用'}</span></div>
        <code>{record.key}</code><p className="memory-value">{displayValue(record)}</p>
        <small className="memory-usage">{usageLabel(record, snapshot.enabled)}</small>
        <dl><div><dt>来源</dt><dd>用户确认 · {record.source}</dd></div><div><dt>更新时间</dt><dd><time dateTime={record.updatedAt}>{new Date(record.updatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}</time></dd></div></dl>
        {record.category === 'task_preference' && <small>排期缺少时长时，启用后可在对话中回复“采用专注时长”。</small>}
        <div className="memory-item-actions"><Button type="button" size="sm" variant="outline" disabled={busy || editing} onClick={() => { setError(''); setNotice(''); beginEditing(draft(snapshot, record)); }}>编辑</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy || editing} onClick={() => { setError(''); setNotice(''); setConfirmation({ kind: record.enabled ? 'disable' : 'enable', record, version: version(snapshot) }); }}>{record.enabled ? '禁用' : '启用'}</Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy || editing} onClick={() => { setError(''); setNotice(''); setConfirmation({ kind: 'delete', record, version: version(snapshot) }); }}>删除</Button></div>
      </article>)}</div>
      {editor && <form className="memory-editor" aria-label="偏好编辑" ref={editorRef} tabIndex={-1} noValidate onSubmit={save}>
        <h3>{editor.record ? '编辑偏好' : '添加偏好'}</h3>
        {editor.record ? <p>{categories[editor.category]} · <code>{editor.record.key}</code></p>
          : <div className="memory-form-control"><label htmlFor="memory-category">分类</label><select id="memory-category" value={editor.category} disabled={busy} onChange={event => setEditor({ ...editor, category: event.target.value as MemoryCategory })}>
            {(Object.keys(categories) as MemoryCategory[]).filter(category => !snapshot.memories.some(record => record.category === category)).map(category => <option key={category} value={category}>{categories[category]}</option>)}</select></div>}
        {editor.category === 'schedule_preference' && <><div className="memory-fields"><label htmlFor="memory-start">开始时间<Input id="memory-start" inputMode="numeric" maxLength={5} placeholder="19:00" disabled={busy} value={editor.startTime} onChange={event => setEditor({ ...editor, startTime: event.target.value })} /></label>
          <label htmlFor="memory-end">结束时间<Input id="memory-end" inputMode="numeric" maxLength={5} placeholder="21:00" disabled={busy} value={editor.endTime} onChange={event => setEditor({ ...editor, endTime: event.target.value })} /></label></div><small>北京时间，格式 HH:mm；结束时间可填 24:00。偏好不代表这段时间一定空闲。</small></>}
        {editor.category === 'task_preference' && <><label htmlFor="memory-minutes">单次专注时长（分钟）<Input id="memory-minutes" type="number" min={1} max={1440} step={1} disabled={busy} value={editor.minutes} onChange={event => setEditor({ ...editor, minutes: event.target.value })} /></label><small>排期缺少时长时可以选择这项偏好。仅在你明确选择后采用，不改动任务工作量。</small></>}
        {editor.category === 'interaction_preference' && <div className="memory-form-control"><label htmlFor="memory-detail">回复详略</label><select id="memory-detail" disabled={busy} value={editor.detail} onChange={event => setEditor({ ...editor, detail: event.target.value as Editor['detail'] })}>{Object.entries(details).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></div>}
        {editor.category === 'schedule_preference' && <>
          <label className="memory-editor-enabled"><input type="checkbox" checked={editor.splitWeekend} disabled={busy}
            onChange={event => setEditor({ ...editor, splitWeekend: event.target.checked })} /> 单独设置周末</label>
          {editor.splitWeekend && <>
            <small>上方时段适用于周一至周五。恢复旧版前需取消周末设置并确认保存。</small>
            <div className="memory-fields">
              <label htmlFor="memory-weekend-start">周末开始时间<Input id="memory-weekend-start" value={editor.weekendStart} disabled={busy} maxLength={5}
                onChange={event => setEditor({ ...editor, weekendStart: event.target.value })} /></label>
              <label htmlFor="memory-weekend-end">周末结束时间<Input id="memory-weekend-end" value={editor.weekendEnd} disabled={busy} maxLength={5}
                onChange={event => setEditor({ ...editor, weekendEnd: event.target.value })} /></label>
            </div>
          </>}</>}
        <label className="memory-editor-enabled"><input type="checkbox" checked={editor.enabled} disabled={busy} onChange={event => setEditor({ ...editor, enabled: event.target.checked })} />启用此条偏好</label>
        <p className="memory-save-note">{editor.record ? `原值：${displayValue(editor.record)}。核对后确认保存，才会替换。` : '表单中的示例值尚未保存。核对并确认后，才会保存这条偏好。'}{!snapshot.enabled && ' 总开关将保持关闭。'}</p>
        <div className="memory-editor-actions"><Button type="button" variant="outline" disabled={busy} onClick={() => { setEditor(null); setError(''); }}>取消编辑</Button><Button type="submit" disabled={busy}>{busy ? '正在保存…' : '确认保存偏好'}</Button></div>
      </form>}
      {confirmation && <fieldset className="memory-confirm" aria-label="偏好操作确认" ref={confirmationRef} tabIndex={-1}>
        <legend>{confirmation.kind === 'global' ? (confirmation.enabled ? '确认开启 Memory？' : '确认关闭 Memory？') : confirmation.kind === 'delete' ? '确认删除这条偏好？' : confirmation.kind === 'disable' ? '确认禁用这条偏好？' : '确认启用这条偏好？'}</legend>
        <p>{confirmation.kind === 'global' ? (confirmation.enabled ? '开启后，已启用的偏好按各自说明生效。你的当前要求优先，安排仍需确认。' : '停止使用偏好，已有记录保留，可继续查看和修改。依赖偏好的未确认草案需要重新规划。') : `${categories[confirmation.record.category]}：${displayValue(confirmation.record)}。${confirmation.kind === 'delete' ? '删除后不能撤销，不会删除聊天或已执行的安排。' : '只改变此条偏好的启用状态，保留记录。'}`}</p>
        <div className="memory-editor-actions"><Button type="button" variant="outline" disabled={busy} onClick={() => { setConfirmation(null); setError(''); }}>取消操作</Button><Button type="button" disabled={busy} onClick={confirm}>{busy ? '正在保存…' : confirmation.kind === 'delete' ? '确认删除' : confirmation.kind === 'disable' ? '确认禁用' : confirmation.kind === 'enable' ? '确认启用' : confirmation.kind === 'global' && confirmation.enabled ? '确认开启' : '确认关闭'}</Button></div>
      </fieldset>}
    </>}
    {error && <p className="memory-error" role="alert" ref={errorRef}>{error}</p>}
    {notice && <output className="memory-notice" aria-live="polite">{notice}</output>}
    {editing && <small className="memory-footnote">重新载入前可选择保留修改。读取失败时当前编辑内容会保留。</small>}
    <small className="memory-footnote">保存在本机；整库备份也包含偏好。兼容日程 JSON 不包含 Memory。</small>
  </section>;
}
