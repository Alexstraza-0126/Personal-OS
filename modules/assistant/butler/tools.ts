import type { AgentCall, AgentTool } from '../../../shared/ai-provider/agent-model';
import { shiftDate, validDate, validTime } from '../../calendar/domain.mjs';
import { knowledgeTools } from '../agent/knowledge-tools';
import { readRange, readTimestamp } from '../planning/context-validation';
import type { JobResult, Specialist } from './contracts';

type Field =
  | { type: 'string'; maxLength: number; minLength: number; description?: string }
  | { type: 'integer'; minimum: number; maximum: number }
  | { type: 'boolean' };
const text = (maxLength: number, description?: string): Field => ({ type: 'string', minLength: 1, maxLength, description });
const minutes: Field = { type: 'integer', minimum: 1, maximum: 1440 };
const date = text(10, '北京时间 YYYY-MM-DD');
const time = text(5, 'HH:mm');
const range = { date, endDate: date };
const title = { title: text(200) };
const changes = { dueAt: text(35, '含时区的 ISO 时间戳'), estimatedMinutes: minutes };
const draft = { summary: text(600, '待用户核对的建议，不会写入') };

function tool(roles: Specialist[], description: string, properties: Record<string, Field> = {}, required = Object.keys(properties)) {
  return { roles, description, properties, required };
}

// One private registry controls both advertisement and execution. Never derive identity from arguments.
const registry = {
  tasks_list: tool(['tasks', 'planning'], '列出任务摘要。规划助手只看已选任务。', { includeCompleted: { type: 'boolean' } }, []),
  tasks_deadlines: tool(['tasks'], '按截止时间列出未完成任务'),
  tasks_match: tool(['tasks'], '用名称核对具体任务，返回消歧候选', title),
  tasks_duplicates: tool(['tasks'], '核对同名、近似或重复任务', { ...title, dueAt: changes.dueAt }, ['title']),
  tasks_create_proposal: tool(['tasks'], '检查重复并拟定新增任务', { ...title, ...changes }, ['title']),
  tasks_update_proposal: tool(['tasks'], '为唯一匹配的任务拟定截止时间或时长变更', { ...title, ...changes }, ['title']),
  tasks_complete_proposal: tool(['tasks'], '拟定将唯一匹配的任务标为完成', title),
  calendar_query: tool(['planning'], '查询日程，date 起最多七天，默认一天', range, ['date']),
  calendar_courses: tool(['planning'], '只查课程，date 起最多七天，默认一天', range, ['date']),
  calendar_free_slots: tool(['planning', 'health'], '查未来空闲区间，date 起最多七天，默认一天、全天',
    { ...range, startTime: time, endTime: time, minDurationMinutes: minutes }, ['date']),
  calendar_conflicts: tool(['planning'], '检查指定当天时段的冲突', { date, startTime: time, endTime: time }),
  planning_preferences: tool(['planning'], '仅查询用户启用的偏好排期时段'),
  calendar_plan: tool(['planning'], '根据原需求和补充试算排期，不提交草案'),
  calendar_propose: tool(['planning'], '根据原需求和补充生成待确认的排期草案，自动交回管家'),
  review_day: tool(['review'], '查看一天的计划和执行汇总', { date }),
  review_range: tool(['review'], '逐日查看执行汇总，最多七天', range),
  focus_statistics: tool(['review'], '汇总专注时长与缺失记录，最多七天', range, ['date']),
  plan_completion_stats: tool(['review'], '统计计划和完成数量，最多七天', range, ['date']),
  review_draft: tool(['review'], '根据当日计划、执行与专注统计生成复盘初稿', { date }),
  training_history: tool(['health'], '查询截至指定日期的七天实际训练时长', { date }),
  training_summary: tool(['health'], '查询截至指定日期的七天训练汇总', { date }),
  nutrition_day: tool(['health'], '查询当日有记录的膳食营养汇总', { date }),
  food_estimate: tool(['health'], '按本地食物参考表估算营养', { foods: text(300) }),
  training_plan_draft: tool(['health'], '拟定训练建议，不能安排日程', { ...draft, date, durationMinutes: minutes }),
  nutrition_plan_draft: tool(['health'], '拟定饮食建议，不修改目标', { ...draft, date }),
};

type ToolName = keyof typeof registry;
export type ToolRequest = { name: ToolName; args: { [key: string]: string | number | boolean } };
const knowledgeNames = new Set(knowledgeTools.map(item => item.name));

// Helpers dispatched to fill a factual gap get a smaller, explicit read-only catalogue.
const lookups = new Set<ToolName>([
  'tasks_list', 'tasks_deadlines', 'tasks_match', 'tasks_duplicates', 'calendar_query', 'calendar_courses',
  'calendar_free_slots', 'calendar_conflicts', 'planning_preferences', 'review_day', 'review_range',
  'focus_statistics', 'plan_completion_stats', 'training_history', 'training_summary', 'nutrition_day', 'food_estimate',
]);
export function isLookup(name: string) {
  return lookups.has(name as ToolName) || knowledgeTools.some(item => item.name === name);
}

export function authorizedRoles(name: string): Specialist[] {
  if (knowledgeNames.has(name)) return ['knowledge'];
  return Object.hasOwn(registry, name) ? [...registry[name as ToolName].roles] : [];
}

export function toolsFor(role: Specialist): AgentTool[] {
  if (role === 'knowledge') return structuredClone(knowledgeTools);
  return Object.entries(registry)
    .filter(([, spec]) => spec.roles.includes(role))
    .map(([name, { description, properties, required }]) => ({
      name, description, parameters: structuredClone({ type: 'object', properties, required, additionalProperties: false }),
    }));
}

export class ToolDenied extends Error {
  constructor(readonly result: Extract<JobResult, { type: 'denied' }>) { super('禁止调用'); }
}

// Check every name before executing any part of the batch. Neither model text nor arguments cross the denial boundary.
export function authorizeBatch(role: Specialist, calls: AgentCall[]) {
  if (!Array.isArray(calls) || calls.length > 4) throw new Error('工具调用数量无效');
  const seen = new Set<string>();
  for (const call of calls) {
    if (typeof call?.name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(call.name)) throw new Error('工具名称无效');
    const eligible = authorizedRoles(call.name);
    if (!eligible.includes(role)) throw new ToolDenied({ type: 'denied', tool: call.name, eligible });
    if (typeof call.id !== 'string' || !call.id.trim() || call.id.length > 256 || seen.has(call.id)
      || typeof call.arguments !== 'string' || call.arguments.length > 2048) throw new Error('工具调用格式无效');
    seen.add(call.id);
  }
}

function validTimestamp(value: string) {
  try {
    return /^\d{4}-/.test(new Date(readTimestamp(value)).toISOString());
  } catch {
    return false;
  }
}

function validRange(startDate: string, endDate: string) {
  try {
    readRange({ startDate, endDate });
    return validDate(shiftDate(endDate, 1));
  } catch {
    return false;
  }
}

function validTimeWindow(args: Record<string, unknown>) {
  const startTime = typeof args.startTime === 'string' ? args.startTime : '00:00';
  const endTime = typeof args.endTime === 'string' ? args.endTime : '00:00';
  return endTime === '00:00' || startTime < endTime;
}

function valid(key: string, field: Field, value: unknown) {
  if (field.type === 'boolean') return typeof value === 'boolean';
  if (field.type === 'integer') return typeof value === 'number' && Number.isInteger(value) && value >= field.minimum && value <= field.maximum;
  if (typeof value !== 'string' || !value.trim() || value.length > field.maxLength || value.includes('\0')) return false;
  if (key === 'date' || key === 'endDate') return validDate(value);
  if (key === 'startTime' || key === 'endTime') return validTime(value);
  if (key === 'dueAt') return validTimestamp(value);
  return true;
}

export function prepareBatch(role: Exclude<Specialist, 'knowledge'>, calls: AgentCall[]): ToolRequest[] {
  authorizeBatch(role, calls);
  return calls.map(call => {
    const name = call.name as ToolName;
    const spec = registry[name];
    const args = JSON.parse(call.arguments);
    if (!args || typeof args !== 'object' || Array.isArray(args)
        || spec.required.some(key => !Object.hasOwn(args, key))
        || Object.entries(args).some(([key, value]) => !Object.hasOwn(spec.properties, key) || !valid(key, spec.properties[key], value))
        || name === 'tasks_update_proposal' && !args.dueAt && !args.estimatedMinutes
        || typeof args.date === 'string' && !validRange(args.date, typeof args.endDate === 'string' ? args.endDate : args.date)
        || (name === 'calendar_conflicts' || name === 'calendar_free_slots') && !validTimeWindow(args)) {
      throw new Error('工具参数无效');
    }
    return { name, args };
  });
}
