'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createProactiveClient } from './experience/experience-client';
import { suggestionTypeLabels } from './experience/experience-presentation';
import { selectHomeSuggestions } from './experience/home-preview';
import type { ProactiveDesktopApi, ProactivePlanningDraft } from './experience/experience-types';
import type { SuggestionSnapshot } from './types';

export function SuggestionPreview({ api, refreshKey, canStart, beforePrepare, onPrepare, onOpenCenter }: {
  api?: ProactiveDesktopApi; refreshKey: string | null; canStart: boolean;
  beforePrepare: () => Promise<void>; onPrepare: (draft: ProactivePlanningDraft) => void; onOpenCenter: () => void;
}) {
  const client = useMemo(() => api ? createProactiveClient(api) : null, [api]);
  const [snapshot, setSnapshot] = useState<SuggestionSnapshot | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const lock = useRef(false), epoch = useRef(0), mounted = useRef(false), allowed = useRef(canStart);
  const reader = useRef<() => Promise<void>>(async () => {});
  useEffect(() => { allowed.current = canStart; }, [canStart]);
  useEffect(() => {
    if (!client) return;
    let active = true;
    mounted.current = true;
    const read = async () => {
      if (lock.current) return;
      const ticket = ++epoch.current;
      try {
        const result = await client.getSnapshot();
        if (active && ticket === epoch.current) { setSnapshot(result.snapshot); setError(''); }
      } catch {
        if (active && ticket === epoch.current) { setSnapshot(null); setError('建议暂不可用，请重新载入或查看建议中心。'); }
      }
    };
    reader.current = read;
    const focus = () => { void read(); };
    window.addEventListener('focus', focus);
    void read();
    return () => {
      active = false; mounted.current = false; reader.current = async () => {};
      window.removeEventListener('focus', focus);
    };
  }, [client, refreshKey]);

  async function prepare(id: string) {
    if (!client || !snapshot || lock.current || !allowed.current) return;
    lock.current = true; epoch.current++; setBusy(true); setError('');
    try {
      await beforePrepare();
      if (!mounted.current || !allowed.current) return;
      const result = await client.preparePlanning(id, { userConfirmed: true,
        expectedVersion: { generation: snapshot.generation, revision: snapshot.revision } });
      if (!mounted.current) return;
      setSnapshot(result.snapshot);
      if (result.draft) onPrepare(result.draft);
    } catch (cause) {
      if (!mounted.current) return;
      setError(cause instanceof Error ? cause.message : '建议暂不可处理，请重新载入。');
      // Reflect changed permission / expired metadata without retrying the user's command.
      try { const latest = await client.getSnapshot(); if (mounted.current) setSnapshot(latest.snapshot); }
      catch { if (mounted.current) setSnapshot(null); }
    } finally { lock.current = false; if (mounted.current) setBusy(false); }
  }

  const preview = snapshot ? selectHomeSuggestions(snapshot, new Date().toISOString()) : { items: [], total: 0 };
  if (!client || (snapshot && (!snapshot.policy.enabled || (!snapshot.policy.scenarios.task_risk && !snapshot.policy.scenarios.daily_planning)))
    || (!preview.items.length && !error)) return null;
  return <section className="ai-suggestion-preview" aria-labelledby="ai-suggestion-title" aria-busy={busy}>
    <header><h3 id="ai-suggestion-title">待处理建议</h3><button type="button" disabled={busy} onClick={onOpenCenter}>查看建议中心<span aria-hidden="true"> →</span></button></header>
    {preview.items.length > 0 && <p className="ai-suggestion-hint">点击填入规划请求，核对后自行发送。</p>}
    <ul>{preview.items.map(item => <li key={item.id}>
      <div className="ai-suggestion-summary"><span className="ai-suggestion-type">{suggestionTypeLabels[item.type]}</span><h4>{item.title}</h4><p>{item.description}</p></div>
      <button className="ai-suggestion-start" type="button" disabled={busy || !canStart} onClick={() => void prepare(item.id)}>填入规划请求<span aria-hidden="true"> →</span></button>
    </li>)}</ul>
    {preview.total > preview.items.length && <p className="ai-suggestion-hint">另有 {preview.total - preview.items.length} 条，可在建议中心查看。</p>}
    {!canStart && preview.items.length > 0 && <p className="ai-suggestion-hint">请先处理输入草稿或已有方案，并等待保存完成。</p>}
    {error && <div className="ai-suggestion-error"><p role="alert">{error}</p><button type="button" disabled={busy} onClick={() => void reader.current()}>重新载入建议</button></div>}
  </section>;
}
