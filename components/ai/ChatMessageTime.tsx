import { chatMessageTime } from '@/lib/chat-message';

export function ChatMessageTime({ createdAt }: { createdAt?: string }) {
  const time = chatMessageTime(createdAt);
  return time ? <time className="chat-message-time" dateTime={time.iso} title="北京时间">{time.label}</time>
    : <small className="chat-message-time">时间未记录</small>;
}
