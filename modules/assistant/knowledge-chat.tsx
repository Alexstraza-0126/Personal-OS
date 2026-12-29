'use client';

import { useState, useEffect, type KeyboardEvent } from 'react';
import { BookOpen, Pencil, X } from 'lucide-react';
import type { KnowledgeDesktopApi } from '../knowledge';
import type { KnowledgeAnswerCitation } from './agent/knowledge-agent';
import './knowledge-chat.css';

export type KnowledgeSession = {
  mode: 'native' | 'json';
  id: string;
};

// The module instance belongs to this renderer. Never retain credentials or session IDs.
const protocolChoices = new Map<string, KnowledgeSession['mode']>();

type ControlsProps = {
  endpoint: string;
  model: string;
  provider: string;
  busy: boolean;
  value: KnowledgeSession | null;
  onChange: (value: KnowledgeSession | null) => void;
};

export function KnowledgeControls({ provider, endpoint, model, busy, value, onChange }: ControlsProps) {
  const connection = JSON.stringify([endpoint, model]);
  if (!value) {
    return <button className="knowledge-trigger" type="button" disabled={busy}
      onClick={() => onChange({ mode: protocolChoices.get(connection) ?? 'native', id: crypto.randomUUID() })}>
      <BookOpen size={15} aria-hidden="true" />问资料
    </button>;
  }

  return <div className="knowledge-mode">
    <div className="knowledge-controls">
      <BookOpen size={15} aria-hidden="true" />
      <strong>资料问答</strong>
      <select aria-label="工具调用方式" value={value.mode} disabled={busy}
        onChange={event => {
          const mode = event.target.value === 'json' ? 'json' : 'native';
          protocolChoices.set(connection, mode);
          onChange({ ...value, mode });
        }}>
        <option value="native">原生函数调用</option>
        <option value="json">JSON 兼容</option>
      </select>
      <button type="button" aria-label="退出资料问答" disabled={busy} onClick={() => onChange(null)}><X size={15} /></button>
    </div>
    <small>仅问答，不改日程。发送时，{provider} 会收到资料库概览，按需获取标题和原文片段。</small>
  </div>;
}

type KnowledgeQuestionProps = {
  text: string;
  busy: boolean;
  onResend: (text: string) => void;
};

function focusQuestionEditor(editor: HTMLTextAreaElement | null) {
  editor?.focus();
}

export function KnowledgeQuestion({ text, busy, onResend }: KnowledgeQuestionProps) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft === null) return <>
    <p>{text}</p>
    <button type="button" className="knowledge-edit" disabled={busy} onClick={() => setDraft(text)}>
      <Pencil size={12} aria-hidden="true" />编辑
    </button>
  </>;

  const question = draft.trim();
  const tooLong = question.length > 6000;
  const canSend = !busy && !!question && !tooLong;

  function cancelOnEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    if (!busy) setDraft(null);
  }

  return <div className="knowledge-editor">
    <textarea ref={focusQuestionEditor} aria-label="编辑提问" aria-invalid={tooLong} rows={3}
      value={draft} readOnly={busy} onKeyDown={cancelOnEscape} onChange={event => setDraft(event.target.value)} />
    {tooLong && <small role="alert">请将问题缩短到 6000 个字符以内。</small>}
    <div className="knowledge-editor-actions">
      <button type="button" disabled={busy} onKeyDown={cancelOnEscape} onClick={() => setDraft(null)}>取消编辑</button>
      <button type="button" onKeyDown={cancelOnEscape} disabled={!canSend} onClick={() => {
        if (!canSend) return;
        // The replacement gets a new turn key on success. Keep this editor for retries.
        onResend(question);
      }}>重新发送</button>
    </div>
  </div>;
}

type CitationProps = {
  api: Pick<KnowledgeDesktopApi, 'getCitation' | 'resolveCitation' | 'openCitation'>;
  sources?: KnowledgeAnswerCitation[];
};

function CitationPanel({ api, item, pinned, togglePin }: {
  api: CitationProps['api']; item: KnowledgeAnswerCitation; pinned: boolean; togglePin: () => void;
}) {
  const [excerpt, setExcerpt] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(true);
  const failure = '原文已变化或暂时无法访问，请检查来源并重新检索。';

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const citation = await api.getCitation(item.citationId);
        if (!citation) throw Error();
        const result = await api.resolveCitation(citation);
        if (!result.valid || !result.fragment) throw Error();
        if (active) setExcerpt(result.fragment.text);
      } catch {
        if (active) { setNotice(failure); setExcerpt(''); }
      } finally { if (active) setBusy(false); }
    })();
    return () => { active = false; };
  }, [api, item.citationId]);

  async function open() {
    setBusy(true);
    setNotice('');
    try {
      const citation = await api.getCitation(item.citationId);
      if (!citation) throw Error();
      const result = await api.resolveCitation(citation);
      if (!result.valid || !result.fragment || !(await api.openCitation(citation)).opened) throw Error();
      setExcerpt(result.fragment.text);
      setNotice('已用系统默认应用打开原文件。');
    } catch {
      setExcerpt('');
      setNotice(failure);
    } finally { setBusy(false); }
  }

  return <section>
    <strong>[{item.id}] {item.title} · 第 {item.page} 页</strong>
    {excerpt && <blockquote>{excerpt}
      <button type="button" disabled={busy} onClick={() => void open()}>打开原文件</button>
    </blockquote>}
    {(pinned || excerpt) && <button type="button" onClick={togglePin}>{pinned ? '取消固定' : '固定此引用'}</button>}
    {(busy || notice) && <output>{busy ? '正在核对原文…' : notice}</output>}
  </section>;
}

export function AnswerSources({ api, sources }: CitationProps) {
  const [selected, setSelected] = useState('');
  const [pinned, setPinned] = useState('');
  const [checks, setChecks] = useState<Record<string, number>>({});
  if (!sources?.length) return null;
  const visible = [pinned, selected].filter((id, index, all) => id && all.indexOf(id) === index);

  return <div className="answer-sources">
    {sources.map(item => <button type="button" key={item.id}
      aria-pressed={visible.includes(item.citationId)} onClick={() => {
        const id = item.citationId;
        if (id !== pinned) setSelected(id);
        setChecks(previous => ({ ...previous, [id]: (previous[id] ?? 0) + 1 }));
      }}>
      [{item.id}] {item.title} · 第 {item.page} 页
    </button>)}
    {!!visible.length && <div className="citation-comparison">{visible.map(id => {
      const item = sources.find(source => source.citationId === id);
      return item && <CitationPanel key={id + ':' + checks[id]} api={api} item={item} pinned={pinned === id}
        togglePin={() => setPinned(pinned === id ? '' : id)} />;
    })}</div>}
  </div>;
}
