import type { AgentCall, AgentMessage, AgentModel } from '../../../shared/ai-provider/agent-model';
import { overlap, shiftDate } from '../../calendar/domain.mjs';
import { workoutHistory, type WorkoutSession } from '../../fitness/index';
import { estimateFromFoodReference, type MealRecord } from '../../nutrition/index';
import { normalizeTaskDraft, type StudyTask } from '../../tasks/index';
import type { KnowledgeAgentOptions } from '../agent/knowledge-agent';
import { calculateAvailability } from '../planning/availability-calculator';
import { readCalendarContext } from '../planning/calendar-read-adapter';
import { readRange } from '../planning/context-validation';
import { restrictPlanningMemoryContext } from '../planning/memory/index';
import { runPlanningAgent } from '../planning/service/planning-service';
import { resolveTaskReference, taskDuplicates } from '../planning/service/task-capture';
import type { AgentContextReader, PlanningServiceOptions } from '../planning/service/types';
import { readTaskContext } from '../planning/task-read-adapter';
import type { JobInput, JobResult } from './contracts';
import { prepareBatch, type ToolRequest } from './tools';

type DailySummary = {
  scheduledBlocks: number; completedBlocks: number; focusSeconds: number;
  missingExecutionData: number; planSource: string;
};

export type SpecialistPorts = {
  model: AgentModel;
  knowledge?: KnowledgeAgentOptions['knowledge'];
  now?: () => string;
  readContext?: AgentContextReader;
  selectedTaskIds?: readonly string[];
  readMemoryContext?: PlanningServiceOptions['readMemoryContext'];
  readReview?: (date: string) => Promise<DailySummary>;
  health?: () => { shareHealth: boolean; workouts: WorkoutSession[]; meals: MealRecord[] };
};

function required<T>(port: T | undefined): T {
  if (!port) throw new Error('该功能不可用');
  return port;
}

function page<T>(rows: readonly T[]) {
  return { items: rows.slice(0, 20), total: rows.length, truncated: rows.length > 20 };
}

const cleanTitle = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');

function matchStructuredTask(name: ToolRequest['name'], title: string, records: readonly StudyTask[]) {
  const unique = [...new Map(records.map(task => [task.id, task])).values()];
  const raw = title.normalize('NFKC').trim().toLowerCase();
  const exact = unique.filter(task => task.title.normalize('NFKC').trim().toLowerCase() === raw);
  const normalized = cleanTitle(title);
  const cleaned = !exact.length && normalized ? unique.filter(task => cleanTitle(task.title) === normalized) : [];
  const base = exact.length ? exact : cleaned.length ? cleaned : resolveTaskReference(title, unique, null, true).candidates;
  const active = name === 'tasks_complete_proposal' && base.length > 1
    ? base.filter(task => !['done', 'cancelled'].includes(task.status))
    : [];
  const candidates = active.length ? active : base;
  return {
    target: candidates.length === 1 ? candidates[0] : null,
    candidates,
    reason: candidates.length === 1 ? 'matched' : candidates.length ? 'ambiguous' : 'missing',
  } as const;
}

async function tasks({ name, args }: ToolRequest, input: JobInput, ports: SpecialistPorts) {
  const taskIds = input.role === 'planning' ? ports.selectedTaskIds ?? [] : undefined;
  if (taskIds?.length === 0) return page([]);
  const facts = await required(ports.readContext)({ requiredContext: ['tasks'], selectedTaskIds: taskIds ?? [] });
  const snapshot = required(facts.tasks);
  const context = readTaskContext(snapshot, { taskIds, includeCompleted: args.includeCompleted === true, limit: 20 });
  if (name === 'tasks_list') return {
    items: context.tasks.map(({ title, status, dueAt, remainingMinutes, estimatedMinutes }) =>
      ({ title, status, dueAt, remainingMinutes, estimatedMinutes })),
    total: context.totalMatching, truncated: context.truncated,
  };
  if (snapshot.format !== 'records') throw new Error('需要完整任务记录');
  const records = snapshot.tasks.map(item => ({ ...item, note: '', createdAt: '' }));
  const summary = ({ title, status, dueAt }: StudyTask) => ({ title, status, dueAt });
  if (name === 'tasks_deadlines') return page(records
    .filter(item => item.dueAt && !['done', 'cancelled'].includes(item.status))
    .sort((a, b) => Date.parse(a.dueAt!) - Date.parse(b.dueAt!)).map(summary));
  const draft = normalizeTaskDraft(args);
  if (name === 'tasks_duplicates' || name === 'tasks_create_proposal') {
    const { similar, existing } = taskDuplicates(draft, records);
    return {
      similar: page(similar.map(summary)), duplicate: !!existing,
      ...(name === 'tasks_create_proposal' && !existing ? { proposed: draft, saved: false } : {}),
    };
  }
  const { target, reason, candidates } = matchStructuredTask(name, draft.title, records);
  if (name === 'tasks_match' || !target) return { reason, candidates: page(candidates.map(summary)) };
  const changes = name === 'tasks_complete_proposal' ? { status: 'done' }
    : { ...(args.dueAt && { dueAt: draft.dueAt }), ...(args.estimatedMinutes && { estimatedMinutes: draft.estimatedMinutes }) };
  return { current: summary(target), proposed: changes, saved: false };
}

function dates(args: ToolRequest['args']) {
  return readRange({ startDate: String(args.date), endDate: String(args.endDate ?? args.date) }).range;
}

async function calendar({ name, args }: ToolRequest, ports: SpecialistPorts) {
  const range = dates(args);
  const facts = await required(ports.readContext)({ requiredContext: ['calendar'], selectedTaskIds: [] });
  const context = readCalendarContext(required(facts.calendar), range);
  const window = { startTime: String(args.startTime ?? '00:00'), endTime: String(args.endTime ?? '00:00') };
  if (name === 'calendar_free_slots') {
    const result = calculateAvailability(context, {
      dailyWindow: window, now: ports.now?.() ?? new Date().toISOString(), minDurationMinutes: Number(args.minDurationMinutes ?? 1),
    });
    return page(result.freeSlots.map(({ date, endDate, startTime, endTime, durationMinutes }) =>
      ({ date, endDate, startTime, endTime, durationMinutes })));
  }
  const candidate = { date: range.startDate, endDate: window.endTime === '00:00' ? shiftDate(range.startDate, 1) : range.startDate, ...window };
  const events = context.events.filter(event => name === 'calendar_courses' ? event.kind === 'course'
    : name !== 'calendar_conflicts' || event.blocksTime && overlap(candidate, { date: event.date, endDate: event.endDate, startTime: event.startTime, endTime: event.endTime }));
  return page(events.map(({ title, kind, date, endDate, startTime, endTime, completed }) =>
    ({ title, kind, date, endDate, startTime, endTime, completed })));
}

// The legacy planner interprets an empty selection as "all tasks". Constrain its input before matching titles.
function scopedReader(input: JobInput, ports: SpecialistPorts): AgentContextReader {
  const read = required(ports.readContext);
  const selected = new Set(ports.selectedTaskIds);
  return async query => {
    input.signal.throwIfAborted();
    if (query.selectedTaskIds.some(id => !selected.has(id))) throw new Error('未选中此任务');
    const requiredContext = query.requiredContext.filter(kind => kind !== 'tasks' || selected.size);
    if (!requiredContext.length) throw new Error('没有选中任务');
    const { calendar, tasks } = await read({ requiredContext, selectedTaskIds: [...selected] });
    input.signal.throwIfAborted();
    if (!query.requiredContext.includes('tasks')) return { calendar };
    if (!selected.size) {
      const { source, capturedAt, calendarRevision, complete } = required(calendar);
      return { calendar, tasks: { source, capturedAt, calendarRevision, complete, format: 'records', tasks: [], calendarBlocks: [] } };
    }
    if (tasks?.format !== 'records') throw new Error('无法取得已选任务');
    return { calendar, tasks: {
      ...tasks, tasks: tasks.tasks.filter(task => selected.has(task.id)),
      calendarBlocks: tasks.calendarBlocks.filter(block => block.taskId !== null && selected.has(block.taskId)),
    } };
  };
}

async function plan(input: JobInput, ports: SpecialistPorts): Promise<JobResult> {
  // Replay only this job's goal and supplements. A model cannot smuggle a new action or task ID through a proposal.
  const options: PlanningServiceOptions = {
    now: ports.now ?? (() => new Date().toISOString()), selectedTaskIds: ports.selectedTaskIds,
    readContext: scopedReader(input, ports), readMemoryContext: ports.readMemoryContext,
    dialogue: null, askForMissingDuration: true,
  };
  let result = await runPlanningAgent(input.goal, options);
  let dialogue = result.dialogue ?? null;
  for (const update of input.updates) {
    input.signal.throwIfAborted();
    const next = await runPlanningAgent(update, { ...options, dialogue });
    if (next.handled) {
      result = next;
      if ('dialogue' in next) dialogue = next.dialogue ?? null;
    }
  }
  if (!result.handled) return { type: 'question', text: '要安排什么任务，在哪一天、需要多长时间？' };
  if (result.status === 'proposal') {
    if (result.input.newTask) return { type: 'question', text: '排期前请先在任务板确认并选择要安排的新任务。' };
    return { type: 'result', text: result.reply, proposal: result };
  }
  if (result.status === 'clarification') return { type: 'question', text: result.reply };
  if (result.status === 'query' || result.status === 'task_summary') return { type: 'question', text: '请说明要安排的任务和时间。' };
  return { type: result.status === 'error' ? 'error' : 'result', text: result.reply };
}

async function review({ name, args }: ToolRequest, input: JobInput, ports: SpecialistPorts) {
  const { startDate, endDate } = dates(args);
  const days = [];
  for (let date = startDate; date <= endDate; date = shiftDate(date, 1)) {
    input.signal.throwIfAborted();
    const { scheduledBlocks, completedBlocks, focusSeconds, missingExecutionData, planSource } = await required(ports.readReview)(date);
    if (![scheduledBlocks, completedBlocks, focusSeconds, missingExecutionData].every(n => Number.isFinite(n) && n >= 0)
      || !['snapshot', 'reconstructed'].includes(planSource)) throw new Error('复盘数据无效');
    days.push({ date, scheduledBlocks, completedBlocks, focusSeconds, missingExecutionData, planSource });
  }
  const missing = days.reduce((sum, item) => sum + item.missingExecutionData, 0);
  if (name === 'focus_statistics') return { focusSeconds: days.reduce((sum, item) => sum + item.focusSeconds, 0), missing };
  if (name === 'plan_completion_stats') return {
    planned: days.reduce((sum, item) => sum + item.scheduledBlocks, 0),
    completed: days.reduce((sum, item) => sum + item.completedBlocks, 0),
    reconstructed: days.some(item => item.planSource === 'reconstructed'), missing,
  };
  if (name === 'review_draft') {
    const day = days[0];
    return { draft: `${day.date} 计划 ${day.scheduledBlocks} 项，完成 ${day.completedBlocks} 项，记录专注 ${day.focusSeconds} 秒。`, missing, planSource: day.planSource, saved: false };
  }
  return days;
}

function health({ name, args }: ToolRequest, ports: SpecialistPorts) {
  const data = required(ports.health)();
  if (!data.shareHealth) throw new Error('健康共享未开启');
  if (name === 'food_estimate') return { estimate: estimateFromFoodReference(String(args.foods)) };
  if (name === 'training_plan_draft' || name === 'nutrition_plan_draft') return { draft: args, saved: false };
  if (name === 'nutrition_day') {
    const daily = new Map(data.meals.filter(meal => meal.date === args.date).map(meal => [meal.id, meal]));
    const sum = (key: 'calories' | 'protein' | 'fat' | 'carbs') => [...daily.values()].reduce((n, meal) => n + meal[key], 0);
    return { date: args.date, records: daily.size, calories: sum('calories'), protein: sum('protein'), fat: sum('fat'), carbs: sum('carbs') };
  }
  const date = String(args.date), since = shiftDate(date, -6);
  const { records, count, minutes } = workoutHistory(data.workouts, date);
  if (name === 'training_summary') return { since, date, count, minutes };
  return page(records.filter(item => item.date >= since && item.date <= date)
    .map(item => ({ date: item.date, minutes: item.actualDuration ?? item.duration })));
}

export async function runBatch(input: JobInput, ports: SpecialistPorts, calls: AgentCall[], messages: AgentMessage[]) {
  if (input.role === 'knowledge') throw new Error('资料工具需在资料会话中执行');
  const requests = prepareBatch(input.role, calls);
  for (const [index, request] of requests.entries()) {
    input.signal.throwIfAborted();
    const { name } = request;
    let data: unknown;
    if (name === 'calendar_propose' || name === 'calendar_plan') {
      const result = await plan(input, ports);
      if (name === 'calendar_propose' || result.type !== 'result') return result;
      data = {
        preview: result.proposal?.input.actions.map(({ title, date, endDate, startTime, endTime }) =>
          ({ title, date, endDate, startTime, endTime })) ?? result.text,
        saved: false,
      };
    } else if (name === 'planning_preferences') {
      const context = restrictPlanningMemoryContext(await required(ports.readMemoryContext)());
      data = { status: context.status, windows: context.preferences.map(item => item.value) };
    } else if (name.startsWith('tasks_')) data = await tasks(request, input, ports);
    else if (name.startsWith('calendar_')) data = await calendar(request, ports);
    else if (input.role === 'review') data = await review(request, input, ports);
    else if (input.role === 'health') data = health(request, ports);
    else throw new Error('工具不可用');
    input.signal.throwIfAborted();
    const content = JSON.stringify(data);
    if (content.length > 8000) throw new Error('请缩小工具查询范围');
    messages.push({ role: 'tool', content, tool_call_id: calls[index].id });
  }
}
