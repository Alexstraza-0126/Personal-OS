export class ConversationResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConversationResponseError';
  }
}
const incomplete = () =>
  new ConversationResponseError(
    '这次回复没有完整返回，尚未生成新安排。原任务和排期要求已保留，可以直接补充时间或重试。',
  );

/** Unwrap transport content only. Never fills missing fields or invents actions. */
export function readConversationResponse(data: unknown): string {
  const choice = (
    data as {
      choices?: { finish_reason?: string; message?: { content?: unknown } }[];
    } | null
  )?.choices?.[0];
  if (
    !choice ||
    ['length', 'content_filter'].includes(choice.finish_reason ?? '') ||
    typeof choice.message?.content !== 'string' ||
    !choice.message.content.trim()
  )
    throw incomplete();
  return choice.message.content;
}

/** Bounded local recovery of wrappers around exactly one complete JSON object; no network retries. */
export function parseConversationJson(raw: string): unknown {
  if (typeof raw !== 'string' || raw.length > 64000 || !raw.trim())
    throw incomplete();
  const text = raw.trim().replace(/^\uFEFF/, '');
  try {
    return JSON.parse(text);
  } catch {
    /* Inspect one complete object, never repair a partial object. */
  }
  const start = text.indexOf('{');
  if (start < 0 || text.slice(0, start).length > 500) throw incomplete();
  let depth = 0,
    string = false,
    escaped = false,
    end = -1;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (string) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') string = false;
      continue;
    }
    if (char === '"') string = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) {
      end = i + 1;
      break;
    }
  }
  if (
    end < 0 ||
    /[{}[\]]/.test(text.slice(0, start) + text.slice(end)) ||
    text.slice(end).length > 500
  )
    throw incomplete();
  try {
    return JSON.parse(text.slice(start, end));
  } catch {
    throw incomplete();
  }
}
