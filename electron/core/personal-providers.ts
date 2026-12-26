import { parseChatOrStreamResponse } from '../ai-service';
import { classifyNetworkError, classifyProviderError, ProviderRequestError } from './provider-routing';

export type PersonalProviderId = 'gemini' | 'groq' | 'openai' | 'freellm' | 'openrouter' | 'custom';

export type ProviderDescriptor = {
  id: PersonalProviderId;
  label: string;
  keySlot: string;
  defaultBaseUrl: string;
  requiresBaseUrl: boolean;
  optionalBaseUrl: boolean;
  keyPlaceholder: string;
  modelPrefix: string;
};

export const PERSONAL_PROVIDERS: Record<PersonalProviderId, ProviderDescriptor> = {
  gemini: {
    id: 'gemini',
    label: 'Google AI Studio (Gemini API)',
    keySlot: 'gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    requiresBaseUrl: false,
    optionalBaseUrl: true,
    keyPlaceholder: 'AIza...',
    modelPrefix: 'gemini:',
  },
  groq: {
    id: 'groq',
    label: 'Groq',
    keySlot: 'groq',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    requiresBaseUrl: false,
    optionalBaseUrl: false,
    keyPlaceholder: 'gsk_...',
    modelPrefix: 'groq:',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI',
    keySlot: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    requiresBaseUrl: false,
    optionalBaseUrl: true,
    keyPlaceholder: 'sk-...',
    modelPrefix: 'openai:',
  },
  freellm: {
    id: 'freellm',
    label: 'FreeLLM',
    keySlot: 'freellmapi',
    defaultBaseUrl: 'http://127.0.0.1:31415/v1',
    requiresBaseUrl: false,
    optionalBaseUrl: true,
    keyPlaceholder: 'Optional for local FreeLLM server',
    modelPrefix: 'freellm:',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    keySlot: 'openrouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    requiresBaseUrl: false,
    optionalBaseUrl: false,
    keyPlaceholder: 'sk-or-v1-...',
    modelPrefix: 'openrouter:',
  },
  custom: {
    id: 'custom',
    label: 'Custom OpenAI-compatible provider',
    keySlot: 'custom',
    defaultBaseUrl: '',
    requiresBaseUrl: true,
    optionalBaseUrl: true,
    keyPlaceholder: 'Enter provider API key',
    modelPrefix: 'custom:',
  },
};

export function validateProviderBaseUrl(raw: string, allowLoopback: boolean, label: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) throw new Error(`Enter a valid Base URL for ${label}.`);
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Enter a valid Base URL for ${label}.`);
  }
  const loopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname);
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(`The ${label} Base URL is invalid.`);
  }
  if (parsed.protocol !== 'https:' && !(allowLoopback && loopback && parsed.protocol === 'http:')) {
    throw new Error(allowLoopback ? `${label} must use HTTPS or a localhost URL.` : `${label} must use HTTPS.`);
  }
  return parsed.toString().replace(/\/$/, '');
}

export function resolveProviderBaseUrl(id: PersonalProviderId, customUrl?: string): string {
  const desc = PERSONAL_PROVIDERS[id];
  const raw = String(customUrl || desc.defaultBaseUrl || '').trim();
  const allowLoopback = id === 'freellm' || id === 'custom' || id === 'gemini' || id === 'openai' || id === 'openrouter';
  return validateProviderBaseUrl(raw, allowLoopback, desc.label);
}

function toGeminiContents(messages: any[]) {
  const systemParts: { text: string }[] = [];
  const contents: { role: 'user' | 'model'; parts: { text: string }[] }[] = [];
  for (const m of messages || []) {
    const text = typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content || '');
    if (m?.role === 'system') {
      if (text.trim()) systemParts.push({ text });
    } else if (m?.role === 'assistant') {
      contents.push({ role: 'model', parts: [{ text: text || '' }] });
    } else {
      contents.push({ role: 'user', parts: [{ text: text || '' }] });
    }
  }
  return {
    ...(systemParts.length ? { systemInstruction: { parts: systemParts } } : {}),
    contents: contents.length ? contents : [{ role: 'user', parts: [{ text: 'Hello' }] }],
  };
}

export async function discoverPersonalModels(
  id: PersonalProviderId,
  key: string,
  customUrl?: string,
): Promise<{ ok: boolean; models: string[]; discoverySupported: boolean; message: string }> {
  const desc = PERSONAL_PROVIDERS[id];
  if (!key && id !== 'freellm') {
    return { ok: false, models: [], discoverySupported: true, message: `Save a ${desc.label} API key first.` };
  }
  let base: string;
  try {
    base = resolveProviderBaseUrl(id, customUrl);
  } catch (e: any) {
    return { ok: false, models: [], discoverySupported: true, message: e.message };
  }

  if (id === 'gemini') {
    const endpoint = `${base}/models`;
    const headers: Record<string, string> = { 'x-goog-api-key': key };
    try {
      const resp = await fetch(endpoint, { headers, signal: AbortSignal.timeout(15000) });
      if (!resp.ok) {
        const body = await resp.json().catch(() => null);
        throw classifyProviderError(resp.status, body, desc.label);
      }
      const data = await resp.json().catch(() => null);
      const rawModels = Array.isArray(data?.models)
        ? data.models
            .filter((m: any) => !Array.isArray(m?.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent'))
            .map((m: any) => `${desc.modelPrefix}${String(m?.name || '').replace(/^models\//, '')}`)
        : Array.isArray(data?.data)
          ? data.data.map((m: any) => `${desc.modelPrefix}${String(m?.id || '').replace(/^models\//, '')}`)
          : [];
      const models = rawModels.filter((idStr: string) => idStr !== desc.modelPrefix);
      return {
        ok: true,
        models,
        discoverySupported: true,
        message: models.length ? `${desc.label} connected (${models.length} models).` : 'Connected, but no chat models returned. Enter a model ID manually.',
      };
    } catch (e: any) {
      const err = e instanceof ProviderRequestError ? e : classifyNetworkError(e, desc.label, false, base);
      return { ok: false, models: [], discoverySupported: true, message: err.message };
    }
  }

  const endpoint = `${base}/models`;
  const headers: Record<string, string> = key ? { authorization: `Bearer ${key}` } : {};
  try {
    const resp = await fetch(endpoint, { headers, signal: AbortSignal.timeout(15000) });
    if (!resp.ok) {
      if (resp.status === 404) {
        return {
          ok: true,
          models: [],
          discoverySupported: false,
          message: `${desc.label} does not expose /models discovery. Enter a model ID manually.`,
        };
      }
      const body = await resp.json().catch(() => null);
      throw classifyProviderError(resp.status, body, desc.label);
    }
    const data = await resp.json().catch(() => null);
    const models = Array.isArray(data?.data)
      ? data.data.map((m: any) => `${desc.modelPrefix}${String(m?.id || '')}`).filter((s: string) => s !== desc.modelPrefix)
      : [];
    return {
      ok: true,
      models,
      discoverySupported: true,
      message: models.length ? `${desc.label} connected (${models.length} models).` : 'Connected, but no models returned. Enter a model ID manually.',
    };
  } catch (e: any) {
    const err = e instanceof ProviderRequestError ? e : classifyNetworkError(e, desc.label, false, base);
    return { ok: false, models: [], discoverySupported: true, message: err.message };
  }
}

export async function callPersonalProviderChat(opts: {
  id: PersonalProviderId;
  key: string;
  customUrl?: string;
  model: string;
  messages: any[];
  tools: any[];
  abortSignal?: AbortSignal;
  onDelta?: (text: string) => void;
}) {
  const { id, key, customUrl, model, messages, tools, abortSignal, onDelta } = opts;
  const desc = PERSONAL_PROVIDERS[id];
  if (!key && id !== 'freellm') {
    throw new ProviderRequestError(`Add a ${desc.label} API key in Settings.`, 'auth', true, 401);
  }
  let base = resolveProviderBaseUrl(id, customUrl);
  // Gemini's tool-calling (agent) path uses its OpenAI-compatible endpoint at <base>/openai.
  // Calling <base>/chat/completions directly does not exist and returned a misleading 404.
  if (id === 'gemini' && tools.length && !base.endsWith('/openai')) base = `${base}/openai`;
  const actualModel = model.startsWith(desc.modelPrefix) ? model.slice(desc.modelPrefix.length) : model;
  const signal = abortSignal ? AbortSignal.any([abortSignal, AbortSignal.timeout(125000)]) : AbortSignal.timeout(125000);

  if (id === 'gemini' && !tools.length && !base.endsWith('/openai')) {
    const endpoint = `${base}/models/${encodeURIComponent(actualModel)}:generateContent`;
    let resp: Response;
    try {
      resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(toGeminiContents(messages)),
        signal,
      });
    } catch (e: any) {
      throw classifyNetworkError(e, desc.label, !!abortSignal?.aborted, base);
    }
    if (!resp.ok) {
      const body = await resp.json().catch(() => null);
      throw classifyProviderError(resp.status, body, desc.label, actualModel);
    }
    const json = await resp.json();
    const parts = json?.candidates?.[0]?.content?.parts || [];
    const text = parts.map((p: any) => p?.text || '').join('');
    if (text && onDelta) onDelta(text);
    const usageMeta = json?.usageMetadata;
    return {
      object: 'chat.completion',
      model: `${desc.modelPrefix}${actualModel}`,
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      ...(usageMeta
        ? {
            usage: {
              prompt_tokens: usageMeta.promptTokenCount,
              completion_tokens: usageMeta.candidatesTokenCount,
              total_tokens: usageMeta.totalTokenCount,
            },
          }
        : {}),
    };
  }

  const stream = !!onDelta && !tools.length;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (key) headers.authorization = `Bearer ${key}`;
  const endpoint = `${base}/chat/completions`;
  let resp: Response;
  try {
    resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: actualModel,
        messages,
        stream,
        ...(tools.length ? { tools, tool_choice: 'auto' } : {}),
      }),
      signal,
    });
  } catch (e: any) {
    throw classifyNetworkError(e, desc.label, !!abortSignal?.aborted, base);
  }
  if (!resp.ok) {
    const body = await resp.json().catch(() => null);
    throw classifyProviderError(resp.status, body, desc.label, actualModel);
  }
  return parseChatOrStreamResponse(resp, model, onDelta);
}

export type ExecutionRoute = 'direct_fast' | 'single_agent' | 'multi_director';

export function assessComplexityAndRoute(prompt: string, hasWorkspace: boolean): {
  route: ExecutionRoute;
  reason: string;
} {
  const text = String(prompt || '').trim();
  const isGreeting = /^(?:hi|hello|hey|yo|sup|good\s+(?:morning|afternoon|evening)|thanks|thank\s+you|ok|okay)[!.\s]*$/i.test(text);
  if (isGreeting) {
    return { route: 'direct_fast', reason: 'Greeting' };
  }
  if (!hasWorkspace) {
    return { route: 'direct_fast', reason: 'Workspace-free conversation' };
  }
  const multiDomain =
    /\b(?:full[- ]?stack|frontend\s+and\s+backend|multi[- ]?(?:agent|file|module)|architect(?:ure)?\s+and\s+implement|refactor\s+the\s+entire)\b/i.test(text) ||
    text.length > 400;
  if (multiDomain) {
    return { route: 'multi_director', reason: 'Complex multi-part engineering request' };
  }
  return { route: 'single_agent', reason: 'Focused workspace task' };
}
