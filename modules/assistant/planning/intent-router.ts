import { freezeContext } from './context-validation';
import { PlanningRequestError } from './request-types';
import type { IntentRoute } from './request-types';
import { isPlanningFollowup, resolveDialogueChoice, type PlanningDialogue } from './service/planning-dialogue';
import { taskOperations } from './task-intent';

export type ConversationIntent = 'task_capture' | 'task_complete' | 'chat' | 'support' | 'advice' | 'query' | 'plan' | 'revise' | 'cancel' | 'unknown';

/** Turn intent is separate from Planner permissions. A pending question is local context, not a command. */
export function routeConversationIntent(input: string, dialogue: PlanningDialogue | null = null): ConversationIntent {
  const text = readAgentInput(input).normalize('NFKC');
  if (/只是想聊|只想聊|先聊聊|先别排.*聊/.test(text)) return 'chat';
  const operations = taskOperations(text);
  if (operations.capture) return operations.plan ? 'plan' : 'task_capture';
  if (operations.complete) return 'task_complete';
  if (operations.query) return 'query';
  if (operations.reviseDeadline) return 'revise';
  if (/^(?:取消(?:这次|当前|这个)?(?:安排|排期|规划|请求|讨论|方案)?(?:讨论)?|先不安排|不用安排了|停止排期|算了(?:不排了)?|(?:我)?(?:先别|不要|不想|不用)(?:再)?(?:安排|排期|排程)(?:了|日程)?)[。！!\s]*$/.test(text)) return 'cancel';
  if (/(?:怎么|如何|是否|要不要|该不该|你觉得|建议|还是).*(?:安排|选择|做|开始|先|好)|(?:安排|选择).*(?:好吗|合适吗)/.test(text) && !/帮我安排|请.*安排|就.*安排/.test(text)) return 'advice';
  if (/(?:看看|查看|查询|检查|找|哪天|什么时候|有没有|分析).*(?:空闲|有空|哪天空|日程|课程|时间|负荷)|(?:哪天|什么时候).*(?:空|有时间)/.test(text)
      && !/(?:安排|排期|排程|生成.*草案)/.test(text)) return 'query';
  if (/(?:累|压力|焦虑|烦|挫败|不知所措|事情太多|做不完|犹豫|有点忙|最近很忙)/.test(text)
      && !/(?:帮我|请|给我|就|开始).*(?:安排|排期|排程)|(?:安排|排期|排程).*(?:吧|一下)/.test(text)) return 'support';
  if (dialogue?.offeredFocusMinutes && text === '采用专注时长') return 'revise';
  if (dialogue && resolveDialogueChoice(text, dialogue)) return 'revise';
  if (dialogue?.pendingQuestion?.options?.some(option => text === option.label || text.replace(/[。！!\s]/g, '') === option.label)
      || dialogue?.pendingQuestion?.options?.length && /^(?:第)?[一二三四五六七八九十\d]+(?:个|项|门)?[。！!\s]*$/.test(text)) return 'revise';
  if (isPlanningFollowup(text)) return dialogue ? 'revise' : /安排|排期|排程|现在|立即|马上|重试|重新生成|小时|分钟/.test(text) ? 'plan' : 'unknown';
  const intent = routeAgentIntent(text).intent;
  if (intent === 'schedule_planning' || intent === 'task_organization') return 'plan';
  if (dialogue?.pendingQuestion?.kind === 'target' && intent === 'unknown'
      && text.length <= 100 && !/[?？]|聊|累|谢谢|为什么/.test(text)) return 'revise';
  return intent === 'general_chat' ? 'chat' : 'unknown';
}

export function readAgentInput(input: string): string {
  if (typeof input !== 'string' || input.length > 2000) throw new PlanningRequestError('INVALID_INPUT', '用户输入必须为最多 2000 字的文本');
  return input.trim();
}

/** Small deterministic Chinese keyword router, not a semantic classifier or permission grant. */
export function routeAgentIntent(input: string): IntentRoute {
  const goal = readAgentInput(input);
  const result = (intent: IntentRoute['intent'], reason: IntentRoute['reason']) => freezeContext({ intent, reason });
  if (!goal) return result('unknown', 'empty');
  const text = goal.normalize('NFKC').toLowerCase();
  if (/只是想聊|只想聊/.test(text)) return result('general_chat', 'conversation_keyword');
  if (/(?:看看|查看|查询|检查|找|有没有).*(?:空闲|有空|哪天空|日程|课程|时间)/.test(text)
      && !/安排|排期|排程/.test(text)) return result('unknown', 'unsupported');
  // Discussion about a command is not itself a command.
  if (/^(什么是|解释|介绍|讲解|聊聊)/.test(text)) return result('general_chat', 'conversation_keyword');
  if (/(删除|清空|完成|取消).{0,8}(任务|待办|课程|日程)|(?:制定|生成|安排).{0,8}(饮食|健身|训练|营养).{0,8}(计划|方案|菜单|动作)/.test(text)) {
    return result('unknown', 'unsupported');
  }
  // Negated clauses do not request their named action. Mixed positive intents stay unknown.
  const clauses = text.split(/[，,。；;！？!?\n]/).filter((part) => !/(不要|不想|无需|别).{0,8}(安排|排期|排程|规划|整理|梳理|排序|组织|归类|列出|查看|查询)/.test(part));
  const schedule = clauses.some((part) => /安排|排期|排程|规划.{0,4}(日程|时间)|找.{0,4}空闲|(?:查看|查询|检查).{0,4}(日程|空闲)|有没有.{0,4}(空闲|时间)/.test(part));
  const task = clauses.some((part) => /(?:整理|梳理|排序|组织|归类|列出).{0,12}(任务|待办)|(?:任务|待办).{0,8}(整理|排序|归类)/.test(part));
  if (schedule && task) return result('unknown', 'ambiguous');
  if (schedule) return result('schedule_planning', 'schedule_keyword');
  if (task) return result('task_organization', 'task_keyword');
  if (/^(你好|您好|谢谢|早上好|晚上好|在吗)/.test(text)) return result('general_chat', 'conversation_keyword');
  return result('unknown', 'unmatched');
}
