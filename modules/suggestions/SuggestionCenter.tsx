'use client';
import { canDeferInvitation } from './snooze-window';
import { useEffect, useMemo, useRef, useState } from 'react';
import { snoozeIssue } from './snooze-validation';
import { Button } from '@/components/ui/button';
import { ProactiveSettings } from './ProactiveSettings';
import { createProactiveClient } from './experience/experience-client';
import { displaySuggestionStatus, selectSuggestions, suggestionStatusLabels, suggestionTypeLabels, proactiveTime } from './experience/experience-presentation';
import type { LinkedScheduleWarning, ProactiveDesktopApi, ProactivePlanningDraft } from './experience/experience-types';
import type { Suggestion, SuggestionSnapshot, SuggestionUserWriteOptions } from './types';

const options = (snapshot: SuggestionSnapshot): SuggestionUserWriteOptions => ({ userConfirmed: true, expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } });
export function SuggestionCenter({ api, settingsOnly = false, canStart = true, beforePrepare, onPrepare, onSuggestionFound }: {
  api?: ProactiveDesktopApi; settingsOnly?: boolean; canStart?: boolean; beforePrepare?: () => Promise<void>; onPrepare?: (draft: ProactivePlanningDraft) => void;
  onSuggestionFound?: () => void;
}) {
  const [warnings, setWarnings] = useState<readonly LinkedScheduleWarning[]>([]);
  const client = useMemo(() => api ? createProactiveClient(api) : null, [api]);
  const [snapshot, setSnapshot] = useState<SuggestionSnapshot | null>(null), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [history, setHistory] = useState(false), [paused, setPaused] = useState(false);
  const [detail, setDetail] = useState<string | null>(null), [snooze, setSnooze] = useState<{ item: Suggestion; until: string } | null>(null);
  const lock = useRef(false), errorRef = useRef<HTMLParagraphElement>(null);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (error) errorRef.current?.scrollIntoView({ block: 'nearest' }); }, [error]);
  useEffect(() => {
    if (!client) return; let active = true;
    void client.getSnapshot().then(result => { if (active) setSnapshot(result.snapshot); }).catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [client]);
  async function run(operation: () => ReturnType<NonNullable<typeof client>['getSnapshot']>, success: string) {
    if (lock.current) return; lock.current = true; setBusy(true); setError(''); setNotice('');
    setWarnings([]);
    try { const result = await operation();
      if (result.check?.linkedWarnings) setWarnings(result.check.linkedWarnings);
      setSnapshot(result.snapshot); setSnooze(null);
      if (result.check?.createdCount) {
        setHistory(false);
        if (mounted.current && result.check.status !== 'error') onSuggestionFound?.();
      }
      if (result.check?.status === 'error') setError(result.check.message); else setNotice(result.check?.explanation ? result.check.message + '。' + result.check.explanation : result.check?.message ?? success);
      if (result.draft && onPrepare) onPrepare(result.draft); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '操作失败，请重新载入。'); }
    finally { lock.current = false; setBusy(false); }
  }
  const invalidSnooze = snooze && snoozeIssue(snooze.until, snooze.item.expiresAt, Date.now());
  const now = new Date().toISOString(), items = snapshot ? selectSuggestions(snapshot, history, now, paused) : [];
  return <section className="suggestion-center" aria-label={settingsOnly ? '主动辅助管理' : '主动建议中心'} aria-busy={busy}>
    <header><div><h2>{settingsOnly ? '主动辅助授权' : '主动建议'}</h2><p>{settingsOnly ? '所有开关由你控制。' : '查看值得关注的事项，由你决定是否开始规划。'}</p></div>
      <div className="proactive-actions">{!settingsOnly && <Button variant="outline" size="sm" disabled={!client || busy || !snapshot} onClick={() => client && void run(async () => {
        const fresh = await client.getSnapshot(); return client.checkSuggestions(options(fresh.snapshot));
      }, '检查已完成。')}>{busy ? '正在处理…' : '检查最新建议'}</Button>}
      <Button variant="outline" size="sm" disabled={!client || busy} onClick={() => client && void run(async () => {
        const fresh = await client.getSnapshot();
        if (settingsOnly) return fresh;
        setSnapshot(fresh.snapshot); return client.refresh(options(fresh.snapshot));
      }, '建议与授权已重新载入。')}>重新载入</Button></div></header>
    {!client && <p className="proactive-empty">请在支持主动辅助管理的桌面应用中使用；浏览器预览不保存建议或授权。</p>}
    {client && !snapshot && !error && <p className="proactive-empty">正在读取本地建议…</p>}
    {snapshot && (settingsOnly ? <ProactiveSettings policy={snapshot.policy} busy={busy} onChange={patch => {
      const disabling = patch.enabled === false; if (disabling) setPaused(true);
      if (client) void run(() => client.updatePolicy(patch, options(snapshot)), disabling ? '主动辅助已关闭，记录已保留。' : '授权设置已保存。');
    }} /> : <>
      {client?.checkLate && snapshot.policy.enabled && snapshot.policy.scenarios.task_risk &&
        <details><summary>核对已排期任务</summary>
          <p>全部未完成任务合计上限为 100 条（含无截止时间的任务）。仅本次读取未来 48 小时截止任务的关联时段，提醒不写入历史，不挪动日程。</p>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void run(
            () => client.checkLate!(options(snapshot)), '排期核对已完成。')}>检查排期是否晚于截止</Button>
          {warnings.map(item => <article key={item.taskId} className="suggestion-item">
            <h3>{item.reason === 'late' ? '全部排期晚于截止' : '区间信息不完整，待核对'} · {item.title}</h3>
            <p>截止于 {proactiveTime(item.deadline)}（北京时间）</p>
          </article>)}
        </details>}
      {!snapshot.policy.enabled && <p className="proactive-empty">主动辅助已关闭。可在设置中分别开启总开关与所需场景，已有记录仍可查看。</p>}
      {!canStart && <p className="proactive-muted">请先处理输入框中的草稿或已有方案；数据保存完成后，才能开始处理建议。</p>}
      <div className="proactive-tabs" aria-label="建议筛选"><button type="button" aria-pressed={!history} onClick={() => { setHistory(false); setDetail(null); }}>待处理</button><button type="button" aria-pressed={history} onClick={() => { setHistory(true); setDetail(null); }}>已处理与保留记录</button></div>
      {!items.length && <p className="proactive-empty">{history ? '暂无已处理或保留记录。' : '暂无待处理建议。这里不会自动生成或推送建议。'}</p>}
      <div className="proactive-list">{items.map(item => { const status = displaySuggestionStatus(item, now); return <article className="suggestion-item" aria-label={item.title} key={item.id}>
        <div className="suggestion-heading"><span className="suggestion-type">{suggestionTypeLabels[item.type]}</span><span className="suggestion-status">{suggestionStatusLabels[status]}</span></div><h3>{item.title}</h3><p>{item.description}</p>
        {history && <p>最后操作 · {item.lastAction ? suggestionStatusLabels[item.lastAction]
          : ['accepted', 'dismissed', 'snoozed'].includes(item.status) ? suggestionStatusLabels[item.status] : '未知'}
          {' · '}有效至 {proactiveTime(item.expiresAt)}（北京时间）</p>}
        <small>创建于 <time dateTime={item.createdAt}>{proactiveTime(item.createdAt)}</time></small>
        <div className="proactive-actions"><Button variant="ghost" size="sm" disabled={busy} onClick={() => setDetail(detail === item.id ? null : item.id)}>{detail === item.id ? '收起' : '查看'}</Button>
          {(status === 'new' || status === 'snoozed') && <Button variant="outline" size="sm" disabled={busy || !client} onClick={() => client && void run(() => client.ignore(item.id, options(snapshot)), '已忽略，本周期不会重新生成。')}>忽略</Button>}
          {status === 'new' && !history && <>
            {!canDeferInvitation(item, snapshot.policy, now) && <small>邀请到期前没有可用恢复时间，请直接处理或忽略。</small>}
            <Button variant="outline" size="sm" disabled={busy || !client || !canDeferInvitation(item, snapshot.policy, now)} onClick={() => setSnooze({ item, until: new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 16) })}>稍后提醒</Button>
            <Button variant="outline" size="sm" disabled={busy || !client || !canStart || !onPrepare || item.type === 'goal_review'} onClick={() => client && void run(async () => {
              await beforePrepare?.(); return client.preparePlanning(item.id, options(snapshot));
            }, '已核对事实并准备规划输入；请自行确认发送。')}>开始处理</Button></>}
        </div>
        {detail === item.id && <div className="suggestion-detail"><p>有效至 {proactiveTime(item.expiresAt)}（北京时间）</p>{item.snoozedUntil && <p>稍后时间：{proactiveTime(item.snoozedUntil)}</p>}<p>开始处理会重新核对任务与日程，填入现有 AI 输入框；不会自动发送或保存安排。</p>{status === 'accepted' && <p>此状态表示已准备处理，不代表方案已生成或业务已执行。你可在 AI 页面继续编辑请求。</p>}</div>}
      </article>; })}</div>
      {snooze && <form className="proactive-confirm" aria-label="稍后处理设置" onSubmit={event => {
        event.preventDefault();
        const issue = snoozeIssue(snooze.until, snooze.item.expiresAt, Date.now());
        if (issue) { setSnooze({ ...snooze }); return; }
        if (client) void run(() => client.snooze(snooze.item.id, new Date(`${snooze.until}:00+08:00`).toISOString(), options(snapshot)), '稍后意愿已保存；不会发送系统通知。');
      }}>
        <h3 style={{ overflowWrap: 'anywhere' }}>稍后处理 · {snooze.item.title}</h3>
        <p>有效至 <time dateTime={snooze.item.expiresAt}>{proactiveTime(snooze.item.expiresAt)}</time>（北京时间）</p>
        {invalidSnooze && <p role="alert">{invalidSnooze}</p>}
        <label htmlFor="suggestion-snooze">稍后时间（北京时间）</label><input id="suggestion-snooze" type="datetime-local" required value={snooze.until} disabled={busy} onChange={event => setSnooze({ ...snooze, until: event.target.value })} />
        <p>到时手动重新载入；仍需冷却结束且建议未失效。此时间不承诺通知，也可能因到期无法恢复。</p><div className="proactive-actions"><Button type="button" variant="outline" disabled={busy} onClick={() => setSnooze(null)}>取消稍后</Button><Button type="submit" disabled={busy || !!invalidSnooze}>保存稍后时间</Button></div></form>}
    </>)}
    {error && <p className="proactive-error" role="alert" ref={errorRef}>{error}{paused && ' 本次已停止显示建议；关闭设置尚未确认保存，请重试。'}</p>}
    {notice && <output className="proactive-notice" aria-live="polite">{notice}</output>}
  </section>;
}
