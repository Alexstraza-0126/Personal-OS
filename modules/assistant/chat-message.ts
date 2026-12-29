import type { KnowledgeAnswerCitation } from './agent/knowledge-agent';

export type ChatMessage = {
  role: 'assistant' | 'user';
  text: string;
  createdAt?: string;
  butler?: boolean;
  // Link the question and its final reply without persisting tool transcripts.
  knowledgeSession?: string;
  knowledgeTurnId?: string;
  knowledgeStopped?: boolean;
  knowledgeRevision?: string;
  citations?: KnowledgeAnswerCitation[];
};

// The 7b807e2 planner and ordinary chat skip any scoped message. Real
// knowledge sessions use randomUUID(), so this reserved scope cannot join one.
// Keep the record and its citations intact when updating pre-fix histories.
const butlerScope = 'local:butler:v1';
export function scopeButlerMessage(message: ChatMessage): ChatMessage {
  if (!message?.butler || message.knowledgeSession === butlerScope) return message;
  return { ...message, knowledgeSession: butlerScope };
}

/** Legacy records remain undated. Only newly produced messages receive a timestamp. */
export function timestampChatMessage(message: ChatMessage, now = new Date()): ChatMessage {
  return { ...message, createdAt: message.createdAt ?? now.toISOString() };
}

export function chatMessageTime(createdAt?: string): { iso: string; label: string } | null {
  if (typeof createdAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(createdAt)) return null;
  const at = Date.parse(createdAt);
  if (!Number.isFinite(at)) return null;
  const local = new Date(at + 8 * 3600000).toISOString();
  return { iso: new Date(at).toISOString(), label: `${local.slice(0, 10)} ${local.slice(11, 16)}` };
}

export function chatMessageContext(message: ChatMessage, text: string): string {
  const time = chatMessageTime(message.createdAt);
  return `[${time ? `消息时间：${time.label}，北京时间` : '历史消息，时间未记录；其中的相对日期不能作为本轮日期依据'}]\n${text}`;
}
