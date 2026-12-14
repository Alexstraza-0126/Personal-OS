import { readTimestamp, requireContext } from '../context-validation';
import type { AgentContextReader, DesktopContextBridge } from './types';

/** Fetches saved facts anew. Never uses page state or uploads the returned Context. */
export function createDesktopContextReader(bridge: DesktopContextBridge, now: () => string): AgentContextReader {
  return async (query) => {
    const calendarNeeded = query.requiredContext.includes('calendar');
    const tasksNeeded = query.requiredContext.includes('tasks');
    requireContext(query.requiredContext.length > 0
      && query.requiredContext.every((kind) => kind === 'calendar' || kind === 'tasks'), '读取范围无效');
    // Task-only organization does not load Calendar, health or conversation data.
    if (!calendarNeeded) {
      const models = await bridge.getPersonalModels();
      const capturedAt = new Date(readTimestamp(now())).toISOString();
      return { tasks: { source: 'desktop', capturedAt, calendarRevision: models.revision, complete: true,
        format: 'records', tasks: models.tasks, calendarBlocks: models.calendarBlocks } };
    }
    const before = await bridge.loadState();
    const models = tasksNeeded ? await bridge.getPersonalModels() : null;
    const after = await bridge.loadState();
    requireContext(Number.isSafeInteger(before.calendarRevision) && before.calendarRevision === after.calendarRevision
      && (!models || models.revision === after.calendarRevision), '数据在读取期间变化，请重新规划');
    requireContext(Array.isArray(after.courses) && Array.isArray(after.events) && Array.isArray(after.annotations), '缺少完整的已保存日程数据');
    const metadata = { source: 'desktop' as const, capturedAt: new Date(readTimestamp(now())).toISOString(),
      calendarRevision: after.calendarRevision!, complete: true as const };
    return {
      calendar: { ...metadata, courses: after.courses, events: after.events, annotations: after.annotations },
      ...(models ? { tasks: { ...metadata, format: 'records' as const, tasks: models.tasks, calendarBlocks: models.calendarBlocks } } : {}),
    };
  };
}
