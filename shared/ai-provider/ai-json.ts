import { readConversationResponse } from './conversation-response';
// A narrow adapter over the app's existing desktop AI bridge, not another AI SDK.
export async function requestAiJson(
  config: { endpoint: string; apiKey: string; model: string },
  prompt: string,
  system?: string,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: prompt }];
  if (window.qishiDesktop) {
    const bridge = window.qishiDesktop;
    const requestId = crypto.randomUUID();
    const cancel = () => { void bridge.cancelAiChat?.(requestId).catch(() => {}); };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      const data = await bridge.aiChat({ ...config, messages, requestId, responseFormat: 'json', responseTokens: 4096 });
      signal?.throwIfAborted();
      return readConversationResponse(data);
    } finally { signal?.removeEventListener('abort', cancel); }
  }
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  const timeout = setTimeout(() => controller.abort(), 180000);
  try {
    const base = config.endpoint.replace(/\/+$/, '');
    const response = await fetch(
      base.endsWith('/chat/completions') ? base : `${base}/chat/completions`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(config.apiKey
            ? { Authorization: `Bearer ${config.apiKey}` }
            : {}),
        },
        body: JSON.stringify({
          model: config.model,
          messages,
          response_format: { type: 'json_object' },
          max_tokens: 4096,
        }),
        signal: controller.signal,
      },
    );
    if (!response.ok) throw new Error(`AI 接口 ${response.status}`);
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return readConversationResponse(data);
  } finally {
    signal?.removeEventListener('abort', cancel);
    clearTimeout(timeout);
  }
}
