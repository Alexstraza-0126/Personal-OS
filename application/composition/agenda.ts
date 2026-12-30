import type { CalendarEvent, CourseReview } from '../../modules/calendar';
import type { StudyTask } from '../../modules/tasks';
import type { HealthData, WorkoutSession } from '../../modules/fitness';

type AgendaPatch = {
  events?: CalendarEvent[];
  tasks?: StudyTask[];
  reviews?: CourseReview[];
};
export type AgendaCommit = Readonly<{
  id: string;
  issuedAt: number;
  generation: string;
  expectedCalendarRevision: number;
  baseChat?: string;
  baseWellness?: Record<string, string>;
  baseTasks?: readonly StudyTask[];
  baseReviews?: readonly CourseReview[];
}> & AgendaOperation;
export type AgendaOperation =
  { scope: 'assistant'; patch: { chatHistory: { role: 'assistant' | 'user'; text: string; createdAt?: string }[] } }
  | { scope: 'tasks'; patch: { tasks: StudyTask[] } }
  | { scope: 'calendar'; patch: Pick<AgendaPatch, 'tasks'> & { events: CalendarEvent[] } }
  | { scope: 'review'; patch: Pick<AgendaPatch, 'tasks'> & { reviews: CourseReview[] } }
  | { scope: 'fitness'; patch: { workouts?: WorkoutSession[]; health?: HealthData } }
  | { scope: 'nutrition'; patch: Partial<import('../../modules/nutrition').NutritionData> }
  | { scope: 'training'; patch: { events: CalendarEvent[]; workouts: WorkoutSession[]; health: HealthData } };
export type AgendaPort = {
  subscribe?: (listener: () => void) => () => void;
  commit: (command: AgendaCommit) => Promise<
  { ok: true; calendarRevision: number; baseChat?: string; workouts?: WorkoutSession[]; wellness?: Record<string, string> } | { ok: false; message: string }> };

export class AgendaOutcomeUnknown extends Error {
  constructor() {
    super('保存结果待核对，请重新打开应用检查实际记录，避免重复操作');
  }
}

/** One IPC for the complete same-database write set. No automatic replay after a connection failure. */
export async function commitAgenda(port: AgendaPort, operation: AgendaOperation, basis: {
  baseWellness?: Record<string, string>;
  reconcileWorkouts?: (workouts: WorkoutSession[]) => void;
  acknowledgeWellness?: (changes: Record<string, string>) => void;
  generation: string | undefined;
  revision: number;
  tasks: readonly StudyTask[];
  reviews: readonly CourseReview[];
}) {
  if (!basis.generation) throw new Error('档案未就绪，请稍后再保存');
  const result = await port.commit({
    ...operation, baseWellness: basis.baseWellness, id: crypto.randomUUID(), issuedAt: Date.now(),
    generation: basis.generation, expectedCalendarRevision: basis.revision,
    ...('tasks' in operation.patch ? { baseTasks: basis.tasks } : {}),
    ...('reviews' in operation.patch ? { baseReviews: basis.reviews } : {}),
  }).catch(() => { throw new AgendaOutcomeUnknown(); });
  if (!result.ok) throw new Error(result.message);
  if (result.workouts) basis.reconcileWorkouts?.(result.workouts);
  if (result.wellness) basis.acknowledgeWellness?.(result.wellness);
  return result.calendarRevision;
}
