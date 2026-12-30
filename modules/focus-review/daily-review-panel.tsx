'use client';

import { useEffect, useState } from 'react';
import { requestAiJson } from '../../shared/ai-provider/ai-json';
import type { DailyReviewFacts, DailyReviewRecord } from '@/lib/personal-os-model';
import { WeeklyReview } from './weekly-review';
import { dailyReviewFacts } from './week';
import { Button } from '@/components/ui/button';

type Facts = DailyReviewFacts;
type Review = DailyReviewRecord;
type DesktopReview = Pick<NonNullable<Window['qishiDesktop']>, 'previewDailyReview' | 'generateDailyReview' | 'listDailyReviews'>;

export function DailyReviewPanel({ today, desktop, ai }: { today: string; desktop?: DesktopReview; ai?: { endpoint: string; apiKey: string; model: string } }) {
  const [date, setDate] = useState(today);
  const [facts, setFacts] = useState<Facts | null>(null);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!desktop) return;
    void desktop.listDailyReviews().then(setReviews).catch((error: unknown) => setMessage(error instanceof Error ? error.message : '读取复盘失败'));
  }, [desktop]);

  const generate = async () => {
    if (!desktop || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const snapshot = dailyReviewFacts(await desktop.previewDailyReview(date));
      setFacts(null);
      let narrative = `计划时间块 ${snapshot.scheduledBlocks} 项，已标记完成 ${snapshot.completedBlocks} 项；有记录的专注时长 ${Math.floor(snapshot.focusSeconds / 60)} 分钟。`;
      if (snapshot.missingExecutionData) narrative += ` ${snapshot.missingExecutionData} 项已标记完成的日程缺少执行记录，不能据此推断实际投入。`;
      if (snapshot.planSource === 'reconstructed') narrative += ' 这一天缺少原始计划快照，计划数根据当前日程重建。';
      if (ai?.endpoint) {
        try {
          const raw = await requestAiJson(ai, `你是个人日程复盘助理。只根据以下事实输出 JSON：{"narrative":"不超过180字的今日复盘"}。不要推断未记录的活动，不要虚构完成时间或原因。数据：${JSON.stringify(snapshot)}`);
          const parsed: unknown = JSON.parse(raw);
          const text = (parsed as { narrative?: unknown })?.narrative;
          if (typeof text === 'string' && text.trim() && text.length <= 300) narrative = text.trim();
        } catch { setMessage('AI 暂不可用，已使用本地事实摘要。'); }
      }
      const review = await desktop.generateDailyReview(date, narrative, snapshot);
      setFacts(review.facts);
      setReviews((current) => [review, ...current]);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '复盘生成失败');
    } finally {
      setBusy(false);
    }
  };

  return <section className="daily-review-panel" aria-label="每日复盘">
    <div className="daily-review-heading"><div><small>Personal OS · 执行事实</small><h2>每日复盘</h2><p>统计来自已保存的任务、日程和专注记录。缺少执行记录的安排会单独标明。</p></div><label>复盘日期 <input aria-label="复盘日期" type="date" value={date} max={today} disabled={busy} onChange={(event) => {
      setDate(event.target.value);
      setFacts(null);
      setMessage('');
    }} /></label></div>
    <Button onClick={() => void generate()} disabled={!desktop || busy || !date}>{busy ? '正在生成…' : !date ? '请选择复盘日期' : date === today ? '生成今日复盘' : `生成 ${date} 复盘`}</Button>
    {!desktop && <p>桌面版启用 SQLite 后可生成复盘。</p>}
    {desktop && <WeeklyReview key={date} date={date} read={desktop.previewDailyReview} />}
    {message && <output>{message}</output>}
    {facts?.date === date && <h3>{facts.date} 的统计</h3>}
    {facts?.date === date && <div className="daily-review-stats"><div><b>{facts.scheduledBlocks}</b><span>计划时间块</span></div><div><b>{facts.completedBlocks}</b><span>标记完成</span></div><div><b>{Math.floor(facts.focusSeconds / 60)}</b><span>已记录专注分钟</span></div><div><b>{facts.missingExecutionData}</b><span>缺少执行记录</span></div></div>}
    {facts?.date === date && <p>{facts.planSource === 'snapshot' ? '计划统计依据当天首次打开时保存的快照。' : '缺少当天计划快照，计划统计由当前记录重建。'}{facts.addedBlocks > 0 ? ` 快照后新增 ${facts.addedBlocks} 项。` : ''}</p>}
    <div className="daily-review-history">{reviews.map((review) => <article key={review.id}><small>{review.date} · 第 {review.version} 版</small><p>{review.narrative || '仅保存事实统计'}</p><span>专注 {Math.floor(review.facts.focusSeconds / 60)} 分钟 · 已标记完成 {review.facts.completedBlocks}/{review.facts.scheduledBlocks} 项</span></article>)}</div>
  </section>;
}
