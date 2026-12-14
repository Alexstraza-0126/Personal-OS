'use client';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import type { SuggestionPolicy, SuggestionPolicyUpdate } from './types';

export function ProactiveSettings({ policy, busy, onChange }: { policy: SuggestionPolicy; busy: boolean; onChange: (patch: SuggestionPolicyUpdate) => void }) {
  const [pending, setPending] = useState<SuggestionPolicyUpdate | null>(null);
  const options = [
    { name: '主动辅助总开关', enabled: policy.enabled, patch: (enabled: boolean) => ({ enabled }), description: '允许你点击检查最新建议，或处理已保存建议。关闭后隐藏待处理建议，保留已有记录。' },
    { name: '任务截止提醒', enabled: policy.scenarios.task_risk, patch: (enabled: boolean) => ({ scenarios: { task_risk: enabled } }), description: '检查时核对未完成任务的名称、状态、截止、版本和日程关联；不读取聊天或偏好。' },
    { name: '每日规划邀请', enabled: policy.scenarios.daily_planning, patch: (enabled: boolean) => ({ scenarios: { daily_planning: enabled } }), description: '检查时核对未完成任务及今天的日程、课程与出席信息；不计算空闲时间。' },
  ];
  return <section className="proactive-settings" aria-label="AI 主动辅助设置">
    <h2>AI 主动辅助</h2><p>由你决定哪些建议可以使用。安排仍需你发送规划请求，并确认方案后保存。</p>
    <p className="proactive-muted">开关默认关闭。开启不会自动检查、生成建议或发出通知；已保存记录保留在本机。</p>
    {options.map(option => <div className="proactive-setting-row" key={option.name}><span><strong>{option.name}</strong><small>{option.description}</small></span>
      <Switch aria-label={option.name} checked={option.enabled} disabled={busy || Boolean(pending)} onCheckedChange={enabled => {
        const patch = option.patch(enabled); if (enabled) setPending(patch); else onChange(patch);
      }} /></div>)}
    {pending && <fieldset className="proactive-confirm" aria-label="主动辅助授权确认"><legend>确认开启此授权？</legend><p>仅在你检查最新建议、开始处理或重新载入稍后建议时核对上述任务／日程事实。不读取聊天、健康资料或 Memory，不自动创建任务、日程或方案。</p>
      <div className="proactive-actions"><Button variant="outline" disabled={busy} onClick={() => setPending(null)}>取消开启</Button><Button disabled={busy} onClick={() => { onChange(pending); setPending(null); }}>确认开启</Button></div></fieldset>}
    <small className="proactive-muted">稍后处理仍受原冷却与到期规则限制。关闭不会撤销已经确认保存的安排，也不会清除去重记录。</small>
  </section>;
}
