import type { ImportantDate } from './contracts';
import { occurrence } from './important-dates';

export type MilestoneStatus = 'all' | 'upcoming' | 'past';
export function filterMilestones(items: ImportantDate[], today: string, keyword: string, status: MilestoneStatus) {
  const term = keyword.trim().toLowerCase();
  return items.filter(item => {
    if (term && ![item.title, item.note].some(value => value?.toLowerCase().includes(term))) return false;
    if (status === 'all') return true;
    const date = occurrence(item, today);
    return Boolean(date) && (status === 'upcoming' ? date >= today : date < today);
  });
}
