import { startPickerAnimation } from './picker-animation';
import { useLayoutEffect, useEffect, useEffectEvent, useRef, useState } from 'react';
import { Dices, LoaderCircle, Plus, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { errorCode } from './client';
import type { ToolsCommand, ToolsModel, ToolsSnapshot } from './contracts';
import type { usePickerSession } from './picker-session';
import { confirmPickerReset } from './confirm-reset';
import { isPickerControlsDisabled, reconcilePendingTitle, resolveEditingTitle, type PendingTitle } from './picker-title-draft';
import { pickRandomItem } from './service';

type Props = {
  model: ToolsModel;
  session: ReturnType<typeof usePickerSession>;
  onNotice?: (message: string) => void;
  onDirty?: (dirty: boolean) => void;
};

export function PickerManager({ model, session, onNotice, onDirty }: Props) {
  const lists = model.values.picker;
  const active = lists.find(item => item.id === session.activeId);
  const [title, setTitle] = useState('');
  const [option, setOption] = useState('');
  const [pendingTitle, setPendingTitle] = useState<PendingTitle | null>(null);
  const [rolling, setRolling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const attempted = useRef<PendingTitle | null>(null);
  const locked = useRef(false);
  const timer = useRef<(() => void) | undefined>(undefined);

  const activePendingTitle = reconcilePendingTitle(pendingTitle, lists);
  if (pendingTitle && !activePendingTitle) {
    setPendingTitle(null);
  }

  const drawKey = JSON.stringify([active?.id, active?.options]);
  const previousDrawKey = useRef(drawKey);
  const clearResult = session.setResult;
  useLayoutEffect(() => {
    if (previousDrawKey.current !== drawKey) {
      previousDrawKey.current = drawKey;
      setRolling(false);
      clearResult('');
    }
    return () => {
      timer.current?.();
      timer.current = undefined;
    };
  }, [drawKey, clearResult]);
  useEffect(() => {
    onDirty?.(Boolean(title || option || activePendingTitle || busy));
    return () => onDirty?.(false);
  }, [activePendingTitle, busy, onDirty, option, title]);

  async function commit(
    command: ToolsCommand,
    after?: (value: ToolsSnapshot) => void,
    basis?: ToolsSnapshot,
    onError?: (cause: unknown) => void,
  ) {
    if (locked.current || !model.ready) return;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      const next = await model.send(command, basis);
      after?.(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败，请重试');
      onError?.(cause);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  function rename(draft: PendingTitle, retry = false) {
    if (locked.current) return;
    const valid = reconcilePendingTitle(draft, lists);
    if (!valid) {
      setPendingTitle(value => value === draft ? null : value);
      return;
    }
    attempted.current = valid;
    void commit(
      { type: 'renamePicker', id: valid.id, title: valid.value },
      () => setPendingTitle(value => value === valid ? null : value),
      (retry ? model.snapshot : valid.basis) ?? undefined,
      cause => {
        const code = errorCode(cause);
        setPendingTitle(value => value === valid ? reconcilePendingTitle(value, lists, code) : value);
      },
    );
  }

  function discardPendingTitle() {
    attempted.current = null;
    setPendingTitle(null);
    setError('');
  }

  const submitRename = useEffectEvent(rename);
  useEffect(() => {
    if (!activePendingTitle || busy || attempted.current === activePendingTitle) return;
    const delay = window.setTimeout(() => submitRename(activePendingTitle), 220);
    return () => window.clearTimeout(delay);
  }, [activePendingTitle, busy]);

  function draw() {
    if (!active || active.options.length < 2 || timer.current !== undefined) return;
    setRolling(true);
    session.setResult('');
    timer.current = startPickerAnimation(window,
      () => session.setResult(pickRandomItem(active.options)),
      () => {
        timer.current = undefined;
        setRolling(false);
      });
  }

  const editingTitle = resolveEditingTitle(activePendingTitle, active);
  const disabled = rolling || isPickerControlsDisabled(busy, model.ready, activePendingTitle, lists);
  const addOption = () => {
    if (active && option.trim() && !active.options.includes(option.trim())) {
      void commit({ type: 'addOption', id: active.id, option }, () => setOption(''));
    }
  };

  return (
    <DialogContent className="qishi-dialog picker-dialog">
      <DialogHeader>
        <div className="detail-icon picker"><Dices /></div>
        <DialogTitle>随机抽取</DialogTitle>
        <DialogDescription>为午饭、晚饭、奶茶或任何选择分别建立自己的候选项目。</DialogDescription>
      </DialogHeader>
      {error && <p role="alert">{error}</p>}
      {error && activePendingTitle && (
        <div className="picker-title-actions">
          <Button type="button" variant="outline" disabled={busy}
            onMouseDown={event => event.preventDefault()}
            onClick={() => rename(activePendingTitle, true)}>重试保存项目名称</Button>
          <Button type="button" variant="ghost" disabled={busy}
            onMouseDown={event => event.preventDefault()}
            onClick={discardPendingTitle}>放弃名称修改</Button>
        </div>
      )}
      <div className="picker-list-tabs">
        {lists.map(list => <button key={list.id} className={active?.id === list.id ? 'active' : ''} disabled={disabled}
          onClick={() => session.select(list.id)}>{list.title}</button>)}
      </div>
      {active ? <>
        <div className="picker-project-edit">
          <Input aria-label="项目名称" maxLength={500} value={editingTitle} disabled={busy || !model.ready}
            onChange={event => setPendingTitle({ id: active.id, value: event.target.value,
              basis: activePendingTitle?.id === active.id ? activePendingTitle.basis : model.snapshot })}
            onBlur={() => { if (activePendingTitle && attempted.current !== activePendingTitle) rename(activePendingTitle); }}
            onKeyDown={event => {
              if (event.key === 'Enter' && activePendingTitle && attempted.current !== activePendingTitle) rename(activePendingTitle);
            }} />
          <Button aria-label="删除当前项目" variant="destructive" disabled={disabled} onClick={() =>
            void commit({ type: 'deletePicker', id: active.id }, next => {
              session.select(next.values.picker[0]?.id ?? '');
              onNotice?.('随机项目已删除');
            })}><Trash2 />删除项目</Button>
        </div>
        <div className={`picker-result ${rolling ? 'rolling' : ''}`}>
          <span>{session.result || '准备好了吗？'}</span>
          <small>{rolling ? '正在打乱选项…' : session.result ? '今天就决定是它' : active.options.length >= 2 ? '点击下方按钮开始' : '至少添加两个候选项'}</small>
        </div>
        <div className="picker-options">
          {active.options.map((item, index) => <span key={`${item}:${index}`}>{item}
            <button aria-label={`删除${item}`} disabled={disabled}
              onClick={() => void commit({ type: 'removeOption', id: active.id, option: item })}><X /></button></span>)}
        </div>
        <div className="picker-add">
          <Input value={option} onChange={event => setOption(event.target.value)} onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); if (!disabled) addOption(); }
          }} placeholder="添加一个候选项" />
          <Button variant="outline" disabled={disabled} onClick={addOption}><Plus />添加</Button>
        </div>
      </> : <div className="mini-empty picker-empty"><Dices /><p>还没有随机项目</p><small>在下方输入名称，创建第一个项目。</small></div>}
      <div className="picker-new-list">
        <Input value={title} maxLength={500} onChange={event => setTitle(event.target.value)} placeholder="新项目，例如：周末去哪玩" />
        <Button variant="outline" disabled={disabled} onClick={() => {
          if (!title.trim()) return;
          void commit({ type: 'createPicker', title }, next => {
            session.select(next.values.picker.at(-1)?.id ?? '');
            setTitle('');
          });
        }}><Plus />新建项目</Button>
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={disabled} onClick={() =>
          confirmPickerReset(lists.length, message => window.confirm(message), () => {
            void commit({ type: 'resetPickers' }, () => session.select('lunch'), model.snapshot ?? undefined);
          })}>恢复示例</Button>
        <Button onClick={draw} disabled={disabled || rolling || !active || active.options.length < 2}>
          {rolling ? <LoaderCircle className="spin" /> : <Dices />}{rolling ? '抽取中' : active ? `抽取“${active.title}”` : '开始抽取'}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
