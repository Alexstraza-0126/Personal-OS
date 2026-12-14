import { excludeHomeworkCountdownSources } from '../../modules/tasks';
import type { CountdownEvent, ImportantDatesReader, ImportantDatesSnapshot } from '../../modules/personal-tools';

type LegacyTask = Parameters<typeof excludeHomeworkCountdownSources>[0][number] & { courseName?: string };

// Home remains the owner of its snapshots and save queue. Only map the fields the card reads.
export function readLegacyImportantDates(
  tasks: readonly LegacyTask[], events: readonly CountdownEvent[], milestones: ImportantDatesSnapshot['milestones'],
): ImportantDatesReader {
  const sources = excludeHomeworkCountdownSources(tasks, events);
  const snapshot: ImportantDatesSnapshot = {
    tasks: sources.tasks.map(({ id, title, status, dueAt, priority, courseName, project, scheduledEventId, knowledgeSource }) => ({
      id, title, status, dueAt, priority, courseName, project, scheduledEventId,
      knowledgeSource: knowledgeSource && { courseName: knowledgeSource.courseName },
    })),
    events: sources.events.map(({ id, title, date, startTime, week, day, completed, taskId, important }) => ({
      id, title, date, startTime, week, day, completed, taskId, important,
    })),
    milestones: milestones.map(({ id, title, date, annual }) => ({ id, title, date, annual })),
  };
  return { getSnapshot: () => snapshot };
}
