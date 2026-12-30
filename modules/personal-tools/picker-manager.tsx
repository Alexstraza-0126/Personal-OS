import { startPickerAnimation } from './picker-animation';
import { useLayoutEffect, useEffect, useEffectEvent, useRef, useState } from 'react';
import { Dices, LoaderCircle, Plus, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { errorCode } from './client';
import type { ToolsCommand, ToolsModel, ToolsSnapshot } from './contracts';
import type { usePickerSession } from './picker-session';
import { previewOptions } from './bulk-options';
import { finishChoice, reconcileRounds, remainingChoices, type Rounds } from './picker-round';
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
  const [bulk, setBulk] = useState<{ id: string; text: string } | null>(null);
  const preview = active && bulk?.id === active.id ? previewOptions(active.options, bulk.text) : null;
  const [pendingTitle, setPendingTitle] = useState<PendingTitle | null>(null);
  const [rolling, setRolling] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unique, setUnique] = useState(false);
  const [rounds, setRounds] = useState<Rounds>({});
  const choices = active && unique ? remainingChoices(active, rounds) : active?.options ?? [];
  const [error, setError] = useState('');
  const attempted = useRef<PendingTitle | null>(null);
  const locked = useRef(false);
  const timer = useRef<(() => void) | undefined>(undefined);

  const activePendingTitle = reconcilePendingTitle(pendingTitle, lists);
  if (pendingTitle && !activePendingTitle) {
    setPendingTitle(null);
  }

  useLayoutEffect(() => {
    if (model.ready) setRounds(last => reconcileRounds(lists, last));
  }, [lists, model.ready]);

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
    onDirty?.(Boolean(title || option || activePendingTitle || busy || bulk?.text));
    return () => onDirty?.(false);
  }, [bulk, busy, onDirty, option, activePendingTitle, title]);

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
    if (!active || !choices.length || active.options.length < 2 || timer.current !== undefined) return;
    setRolling(true);
    session.setResult('');
    let result = '';
    timer.current = startPickerAnimation(window,
      () => {
        result = pickRandomItem(choices);
        session.setResult(result);
      },
      () => {
        if (unique) setRounds(last => finishChoice(active, last, result));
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
      <div className="picker-scroll">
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
        {!bulk && <>
        <div className="picker-list-tabs">
          {lists.map(list => <button key={list.id} className={active?.id === list.id ? 'active' : ''} disabled={disabled || !!bulk}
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
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><input type="checkbox"  disabled={rolling} checked={unique} onChange={event => {
              setUnique(event.target.checked);
              session.setResult('');
            }} /> 本轮不重复</label>
            {unique && <>
              <span role="status">{choices.length ? `还剩 ${choices.length} 项` : '本轮已抽完'}</span>
              <Button variant="ghost" disabled={rolling} onClick={() => {
                setRounds(last => ({ ...last, [active.id]: undefined }));
                session.setResult('');
              }}>重新开始本轮</Button>
            </>}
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
          {!bulk && <Button variant="outline" disabled={disabled} onClick={() => setBulk({ id: active.id, text: '' })}>
            批量添加
          </Button>}
        </> : <div className="mini-empty picker-empty"><Dices /><p>还没有随机项目</p><small>在下方输入名称，创建第一个项目。</small></div>}
        </>}
        {bulk && <fieldset disabled={busy} style={{ display: 'grid', gap: 10, minInlineSize: 0, gridTemplateColumns: 'minmax(0, 1fr)' }}>
          <label>候选名单（每行一项，合并后 2–50 项）
            <Textarea style={{ marginTop: 6, width: '100%', maxHeight: 180 }} rows={5} value={bulk.text} onChange={event => setBulk({ ...bulk, text: event.target.value })} />
          </label>
          {preview && active ? <>
            <p>将向「{active.title}」净新增 {preview.additions.length} 项，合计 {preview.options.length} 项</p>
            <ol style={{ maxHeight: 'min(150px, 17dvh)', overflow: 'auto', overflowWrap: 'anywhere' }}>
              {preview.rows.map(row => <li key={row.line}>{row.line} · {row.status} · {row.name}</li>)}
            </ol>
            <Button disabled={disabled || !preview.additions.length || preview.options.length < 2} onClick={() =>
              void commit({ type: 'setDrawOptions', id: bulk.id, options: preview.options }, () => setBulk(null), model.snapshot ?? undefined)}>
              确认添加有效项
            </Button>
          </> : <p role="alert">目标项目已变化，请保留原文后重新选择项目。</p>}
          <Button variant="ghost" onClick={() => setBulk(null)}>取消批量添加</Button>
        </fieldset>}
        {!bulk && <div className="picker-new-list">
          <Input value={title} maxLength={500} onChange={event => setTitle(event.target.value)} placeholder="新项目，例如：周末去哪玩" />
          <Button variant="outline" disabled={disabled} onClick={() => {
            if (!title.trim()) return;
            void commit({ type: 'createPicker', title }, next => {
              session.select(next.values.picker.at(-1)?.id ?? '');
              setTitle('');
            });
          }}><Plus />新建项目</Button>
        </div>}
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={disabled} onClick={() =>
          confirmPickerReset(lists.length, message => window.confirm(message), () => {
            void commit({ type: 'resetPickers' }, () => { setRounds({}); session.select('lunch'); }, model.snapshot ?? undefined);
          })}>恢复示例</Button>
        <Button onClick={draw} disabled={disabled || rolling || !choices.length || !active || active.options.length < 2}>
          {rolling ? <LoaderCircle className="spin" /> : <Dices />}{rolling ? '抽取中' : active ? `抽取“${active.title}”` : '开始抽取'}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
