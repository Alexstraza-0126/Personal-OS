export { readResponseDetail, type ResponseDetail } from '../preferences/index';
import type { ResponseDetail } from '../preferences/index';

export function responseDetailInstruction(detail: ResponseDetail): string {
  return {
    concise: '用户偏好简短回复：通常一两句话，保留必要问题、不确定性和确认边界。',
    standard: '用户偏好适中回复：先回答，再简要说明相关原因；不要重复安慰或追问。',
    detailed: '用户偏好详细回复：按问题需要解释依据、取舍和不确定性，可分段；不为凑字数重复。',
  }[detail];
}

export function localConversationReply(intent: string): string {
  if (intent === 'support') return '事情挤在一起确实容易累。现在最让你觉得吃力的是哪一件？我们可以先聊，不急着安排。';
  if (intent === 'advice') return '可以一起比较。你更在意尽快做完，还是给自己留些休息时间？';
  return '我在。你可以继续说，也可以告诉我具体想了解什么。';
}
