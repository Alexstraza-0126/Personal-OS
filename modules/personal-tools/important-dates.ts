import { shanghaiClock } from '../../shared/time/clock';
import { validDate, dateForPosition } from '../calendar/domain.mjs';
import type { CountdownItem, ImportantDatesSnapshot } from './contracts';

// UTC is only a coordinate for date-only components, never elapsed local hours.
export function calendarDays(date: string, today: string) {
  return Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
}
export function occurrence(item: ImportantDatesSnapshot['milestones'][number], today: string): string {
  if (!validDate(item.date)) return '';
  if (!item.annual) return item.date;
  // A Feb 29 anniversary occurs on Feb 28 in non-leap years.
  for (let year = Number(today.slice(0, 4)); year <= Number(today.slice(0, 4)) + 1; year++) {
    let candidate = `${year}${item.date.slice(4)}`;
    if (!validDate(candidate) && item.date.endsWith('-02-29')) candidate = `${year}-02-28`;
    if (validDate(candidate) && candidate >= today) return candidate;
  }
  return '';
}
export const countdownLabel = (days: number) => days < 0 ? `已过 ${-days} 天` : days === 0 ? '今天' : days === 1 ? '明天' : `还有 ${days} 天`;
const importantTitle = /考试|期末考|期中考|答辩|里程碑|项目验收|阶段验收|截止|\b(exam|deadline|milestone)\b/i;

export function importantDates(tasks: ImportantDatesSnapshot['tasks'], events: ImportantDatesSnapshot['events'], milestones: ImportantDatesSnapshot['milestones'], now = new Date()): CountdownItem[] {
  const today = shanghaiClock(now).date;
  const items: CountdownItem[] = [];
  const representedTasks = new Set<string>();
  for (const task of tasks) {
    if (['done', 'cancelled'].includes(task.status) || !task.dueAt) continue;
    if (task.priority !== 'high' && !importantTitle.test(task.title)) continue;
    const pureDate = validDate(task.dueAt);
    const instant = pureDate ? null : new Date(task.dueAt);
    if (instant && (!Number.isFinite(instant.getTime()) || instant < now)) continue;
    const date = pureDate ? task.dueAt : shanghaiClock(instant!).date;
    if (date < today) continue;
    representedTasks.add(task.id);
    items.push({ key: `task:${task.id}`, id: task.id, kind: 'task', title: task.title, date, time: instant ? shanghaiClock(instant).time : undefined, days: calendarDays(date, today), source: task.courseName || task.knowledgeSource?.courseName || task.project || '任务截止', high: task.priority === 'high' });
  }
  for (const event of events) {
    if (tasks.some(task => task.scheduledEventId === event.id && (representedTasks.has(task.id) || ['done', 'cancelled'].includes(task.status)))) continue;
    if (event.completed || (event.taskId && (representedTasks.has(event.taskId) || tasks.some(t => t.id === event.taskId && ['done', 'cancelled'].includes(t.status))))) continue;
    if (!event.important && !importantTitle.test(event.title)) continue;
    const date = event.date || (event.week && event.day ? dateForPosition(event.week, event.day) : '');
    if (!validDate(date) || date < today) continue;
    if (event.startTime && Date.parse(`${date}T${event.startTime}:00+08:00`) < now.getTime()) continue;
    items.push({ key: `event:${event.id}`, id: event.id, kind: 'event', title: event.title, date, time: event.startTime || undefined, days: calendarDays(date, today), source: event.important ? '日历 · 已标记重要' : '日历 · 考试 / 截止', high: false });
  }
  for (const milestone of milestones) {
    const date = occurrence(milestone, today);
    if (!date || date < today) continue;
    items.push({ key: `milestone:${milestone.id}`, id: milestone.id, kind: 'milestone', title: milestone.title, date, days: calendarDays(date, today), source: milestone.annual ? '重要日 · 每年' : '自定义重要日', high: false });
  }
  // Deduplicate source IDs; distinct unlinked items with identical titles remain distinct.
  return [...new Map(items.map(item => [item.key, item])).values()]
    .sort((a, b) => a.days - b.days || Number(b.high) - Number(a.high) ||
      (a.time ?? '24:00').localeCompare(b.time ?? '24:00') || a.key.localeCompare(b.key)).slice(0, 5);
}
