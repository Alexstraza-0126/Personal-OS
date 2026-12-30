export type AiConfig = { endpoint: string; apiKey: string; model: string };
type FunctionCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
type ChatRequest = AiConfig & {
  requestId?: string;
  /** IPC only. Never include this value in the provider payload. */
  knowledgeRevision?: string;
  messages: Array<{ role: string; content: string; tool_calls?: FunctionCall[]; tool_call_id?: string }>;
  tools?: Array<{ type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }>;
  responseFormat?: 'json';
  responseTokens?: number;
};
export class KnowledgeContextChangedError extends Error {
  constructor() { super('资料库已变化，请重新提问。'); }
}
type Completion<Content> = {
  knowledgeRefreshRequired?: boolean;
  choices?: { finish_reason?: string; message?: { content?: Content; tool_calls?: unknown } }[];
};

// Existing text-only callers never have to handle a tool-only response.
export type AiChat = {
  (request: ChatRequest & { tools?: never }): Promise<Completion<string>>;
  (request: ChatRequest): Promise<Completion<string | null>>;
};

const AI_REQUEST_TIMEOUT_MS = 180_000;
const AI_TIMEOUT_MESSAGE =
  'AI 生成超时（已等待 180 秒）。基础连接可能正常，但完整排程耗时较长或服务繁忙；请重试，或减少本次安排的事项。原日程未被修改。';

function hostnameOf(endpoint: string): string {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return '';
  }
}

/** One request per ID. A single turn may reuse the same signal across requests. */
export async function requestChatCompletion(input: ChatRequest, signal?: AbortSignal): Promise<Completion<string | null>> {
  signal?.throwIfAborted();
  const bridge = window.qishiDesktop;
  if (bridge) {
    const requestId = crypto.randomUUID();
    const cancel = () => { void bridge.cancelAiChat?.(requestId).catch(() => {}); };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      const data = await bridge.aiChat({ ...input, requestId });
      signal?.throwIfAborted();
      if (input.knowledgeRevision !== undefined && data.knowledgeRefreshRequired === true && !data.choices) {
        throw new KnowledgeContextChangedError();
      }
      return data;
    } catch (error) {
      // The desktop bridge reports both user cancellation and timeouts as an abort.
      signal?.throwIfAborted();
      throw error;
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }

  if (input.knowledgeRevision !== undefined) throw new Error('无法核对资料库状态，请使用桌面端。');
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort(signal?.reason);
  const onTimeout = () => {
    timedOut = true;
    controller.abort();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  const timeout = setTimeout(onTimeout, AI_REQUEST_TIMEOUT_MS);
  try {
    const base = input.endpoint.replace(/\/+$/, '');
    const response = await fetch(base.endsWith('/chat/completions') ? base : `${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(input.apiKey ? { Authorization: `Bearer ${input.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: input.model,
        messages: input.messages,
        max_tokens: input.responseFormat === 'json' ? (input.responseTokens === 4096 ? 4096 : 1024) : 4096,
        ...(input.responseFormat === 'json' ? { response_format: { type: 'json_object' } } : {}),
        ...(input.tools?.length ? { tools: input.tools } : {}),
        ...(hostnameOf(base) === 'api.deepseek.com' ? { thinking: { type: 'disabled' } } : {}),
      }),
      signal: controller.signal,
    });
    signal?.throwIfAborted();
    if (timedOut) throw new Error(AI_TIMEOUT_MESSAGE);
    if (!response.ok) throw new Error(`AI 接口 ${response.status}`);
    const body = await response.text();
    signal?.throwIfAborted();
    if (timedOut) throw new Error(AI_TIMEOUT_MESSAGE);
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      throw new Error('AI 接口返回了非 JSON 响应，请检查接口地址或代理配置');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('AI 接口返回了非 JSON 响应，请检查接口地址或代理配置');
    }
    controller.signal.throwIfAborted();
    return data as Completion<string | null>;
  } catch (error) {
    signal?.throwIfAborted();
    if (timedOut) throw new Error(AI_TIMEOUT_MESSAGE);
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    clearTimeout(timeout);
  }
}
