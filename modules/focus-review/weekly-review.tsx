import './weekly-review.css';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { readReviewWeek } from './week';

export function WeeklyReview({ date, read }: {
  date: string;
  read: NonNullable<Window['qishiDesktop']>['previewDailyReview'];
}) {
  const [week, setWeek] = useState<Awaited<ReturnType<typeof readReviewWeek>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function load() {
    setBusy(true);
    setError('');
    setWeek(undefined);
    try { setWeek(await readReviewWeek(date, read)); }
    catch { setError('本周统计读取失败，请重试。'); }
    finally { setBusy(false); }
  }
  return <div className="weekly-review-container">
    <Button variant="outline" disabled={!date || busy} onClick={() => void load()}>
      {busy ? '正在读取本周…' : '查看本周汇总'}
    </Button>
    {error && <p role="alert">{error}</p>}
    {week && <section className="weekly-review" aria-label="周汇总">
      <h3>{week.days[0].date} 至 {week.days[6].date}</h3>
      <p>计划 {week.planned} 项，已完成 {week.completed} 项。已确认任务 {week.tasks} 项。
        {week.recordedDays ? `有记录的 ${week.recordedDays} 天合计专注 ${Math.floor(week.seconds / 60)} 分钟（${week.seconds} 秒）。` : '本周没有可确认的专注记录。'}
      </p>
      <section className="weekly-review-scroll" aria-label="每日统计">
        <table><thead><tr><th>日期</th><th>计划来源</th><th>完成 / 计划</th><th>任务完成</th><th>实测专注</th></tr></thead>
          <tbody>{week.days.map(day => <tr key={day.date}>
            <th scope="row">{day.date}</th>
            <td>{day.planSource === 'snapshot' ? '快照' : '重建'}</td>
            <td>{day.completedBlocks} / {day.scheduledBlocks}</td>
            <td>{day.confirmedTasks}</td>
            <td>{day.focusSeconds > 0 || day.hasFocusRecord ? `${day.focusSeconds} 秒` :
              day.hasFocusRecord === false ? '无记录' : '暂无可核实记录'}</td>
          </tr>)}</tbody>
        </table>
      </section>
    </section>}
  </div>;
}
