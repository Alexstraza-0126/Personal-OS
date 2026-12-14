import { useState, type CSSProperties } from 'react';
import type { RestartReason, RestartState } from '@/desktop/dev-restart/types';
import { DeveloperDiagnosticsPanel } from '@/components/developer/DeveloperDiagnosticsPanel';

const reasonText: Record<RestartReason, string> = {
  ai_request: 'AI 请求进行中，请等待回复完成。',
  proposal_pending: '还有待确认方案，请先确认或取消。',
  chat_draft: '聊天输入尚未发送；可选择保留草稿后重启。',
  editor_open: '请先保存或关闭当前编辑窗口。',
  unsaved_input: '还有编辑草稿，请先保存或清空；关闭编辑窗口可能仍保留草稿。',
  operation_busy: '还有操作或保存进行中，请稍后再次检查。',
  save_failed: '保存未成功，请先处理保存错误。',
  renderer_unavailable: '页面未完成安全检查，请稍后重试。',
  supervisor_unavailable: '开发启动器未就绪，请检查启动终端。',
  storage_error: '数据库检查或关闭失败，未授权重启。',
};
const buttonStyle: CSSProperties = { padding: '6px 10px', borderRadius: 7, border: '1px solid var(--color-border)',
  background: 'var(--color-surface)', color: 'var(--color-text)', cursor: 'pointer', fontSize: 12 };

export function DevRestartControl({ enabled, state, locked, request, cancel, agentAvailable = false }: {
  enabled: boolean; state: RestartState; locked: boolean;
  agentAvailable?: boolean;
  request: (preserveChatDraft?: boolean) => Promise<void>; cancel: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false), [preserve, setPreserve] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  if (!enabled) return null;
  return <aside data-dev-restart-control className="developer-dock" aria-label="开发安全重启">
    <span className="developer-dock-label">开发工具</span>
    <button style={buttonStyle} onClick={() => { setOpen(value => !value); setDiagnosticsOpen(false); }} aria-expanded={open}>开发 · 安全重启</button>
    {window.qishiDesktop?.devDiagnostics && <button style={buttonStyle} onClick={() => { setDiagnosticsOpen(value => !value); setOpen(false); }} aria-expanded={diagnosticsOpen}>开发诊断</button>}
    {diagnosticsOpen && <DeveloperDiagnosticsPanel paused={locked} restart={state} agentAvailable={agentAvailable} close={() => setDiagnosticsOpen(false)} />}
    {open && <div className="dev-restart-panel">
      <p style={{ margin: '6px 0' }}>主进程、preload 或运行包修改后，手动重启。</p>
      <label style={{ display: 'flex', gap: 6, margin: '8px 0' }}><input type="checkbox" disabled={locked}
        checked={preserve} onChange={event => setPreserve(event.target.checked)} />保留聊天草稿并重启</label>
      <output aria-live="polite" data-restart-phase={state.phase} style={{ display: 'block' }}>
        {state.phase === 'checking' && '正在检查输入、请求和保存队列…'}
        {state.phase === 'ready' && '检查通过，正在等待保存完成…'}
        {state.phase === 'closing' && '正在安全关闭数据库…'}
        {state.phase === 'restarting' && '正在重启 Electron…'}
        {state.phase === 'waiting' && <><strong>暂不能重启</strong>{state.reasons.map(reason => <p key={reason} style={{ margin: '5px 0' }}>{reasonText[reason]}</p>)}</>}
      </output>
      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
        <button style={buttonStyle} disabled={locked} onClick={() => void request(preserve)}>{state.phase === 'waiting' ? '再次检查并重启' : '检查并重启'}</button>
        {['checking', 'ready', 'waiting'].includes(state.phase) && <button style={buttonStyle} onClick={() => void cancel()}>取消重启</button>}
      </div>
    </div>}
  </aside>;
}
