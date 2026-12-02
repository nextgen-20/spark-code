import { randomUUID } from 'node:crypto';

const DEFAULT_NVIDIA_BASE = 'https://integrate.api.nvidia.com/v1';
const DEFAULT_GROQ_BASE = 'https://api.groq.com/openai/v1';
const GOOGLE_BASE = 'https://generativelanguage.googleapis.com/v1beta';

export const providerOrder = ['gemini', 'nvidia', 'groq'];

export function providerConfigFromEnv(env = process.env) {
  return {
    gemini: { key: env.GEMINI_API_KEY || '', baseUrl: GOOGLE_BASE },
    nvidia: { key: env.NVIDIA_NIM_API_KEY || '', baseUrl: cleanBase(env.NVIDIA_NIM_BASE_URL || DEFAULT_NVIDIA_BASE) },
    groq: { key: env.GROQ_API_KEY || '', baseUrl: DEFAULT_GROQ_BASE },
  };
}

function cleanBase(raw) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('Invalid provider endpoint configuration.');
  return url.toString().replace(/\/$/, '');
}

function truthyCapability(...values) { return values.some(value => value === true); }

function modelCapabilities(provider, model) {
  const declared = model?.capabilities || model?.supportedCapabilities || {};
  const modalities = model?.input_modalities || model?.inputModalities || model?.architecture?.input_modalities || [];
  const methods = model?.supportedGenerationMethods || [];
  return {
    text: provider === 'gemini' ? methods.includes('generateContent') : model?.type === 'chat' || model?.object === 'model',
    vision: modalities.some?.(item => /image|vision/i.test(String(item))) || truthyCapability(declared.vision, declared.image, model?.supports_vision),
    tools: truthyCapability(declared.tools, declared.tool_calling, declared.function_calling, model?.supports_tools),
    streaming: truthyCapability(declared.streaming, model?.supports_streaming) || (provider === 'gemini' && methods.includes('streamGenerateContent')),
    contextLength: Number(model?.inputTokenLimit || model?.context_window || model?.context_length || model?.max_model_len) || null,
    maxOutputTokens: Number(model?.outputTokenLimit || model?.max_completion_tokens || model?.max_output_tokens) || null,
  };
}

function publicModel(provider, model) {
  const id = provider === 'gemini' ? String(model?.name || '').replace(/^models\//, '') : String(model?.id || '');
  if (!id || id.length > 300) return null;
  const capabilities = modelCapabilities(provider, model);
  const metadata = {};
  for (const key of ['displayName', 'name', 'description', 'owned_by', 'ownedBy', 'context_window', 'context_length', 'inputTokenLimit', 'outputTokenLimit', 'max_completion_tokens', 'active']) {
    if (model[key] !== undefined && ['string', 'number', 'boolean'].includes(typeof model[key])) metadata[key] = model[key];
  }
  return { id: `${provider}:${id}`, provider, model: id, metadata, capabilities };
}

export async function discoverModels(provider, config, timeoutMs = 15_000) {
  if (!config?.key) return [];
  const headers = provider === 'gemini' ? { 'x-goog-api-key': config.key } : { authorization: `Bearer ${config.key}` };
  const endpoint = provider === 'gemini' ? `${config.baseUrl}/models?pageSize=100` : `${config.baseUrl}/models`;
  const response = await fetch(endpoint, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw providerError(provider, response.status);
  const body = await response.json();
  const rows = provider === 'gemini' ? body.models : body.data;
  if (!Array.isArray(rows)) throw new Error('Provider returned an invalid model list.');
  return rows.map(row => publicModel(provider, row)).filter(Boolean);
}

export function classifyRequirements(messages, tools) {
  const flattened = Array.isArray(messages) ? messages : [];
  const hasImages = flattened.some(message => Array.isArray(message?.content) && message.content.some(part => part?.type === 'image_url' || part?.inline_data || part?.inlineData));
  const text = flattened.filter(m => m?.role === 'user').map(m => typeof m.content === 'string' ? m.content : '').join('\n').toLowerCase();
  const mutatingIntent = /\b(create|build|edit|fix|modify|change|write|delete|remove|run|test|inspect|read|search|debug|implement|refactor|open)\b/.test(text);
  return { vision: hasImages, tools: Array.isArray(tools) && tools.length > 0 && mutatingIntent, text: true };
}

export function supportsRequirements(model, required) {
  return (!required.vision || model.capabilities.vision === true)
    && (!required.tools || model.capabilities.tools === true)
    && (!required.text || model.capabilities.text === true);
}

export function providerError(provider, status) {
  const error = new Error(status === 401 || status === 403 ? `${provider} authentication failed.` : status === 404 ? `${provider} endpoint or model was not found.` : status === 400 || status === 422 ? `${provider} rejected the request format.` : `${provider} is temporarily unavailable.`);
  error.provider = provider;
  error.status = status;
  error.retryable = status === 408 || status === 409 || status === 429 || status >= 500;
  return error;
}

function geminiContents(messages) {
  const system = [];
  const contents = [];
  for (const message of messages) {
    if (message.role === 'system') { system.push({ text: String(message.content || '') }); continue; }
    if (message.role === 'tool') {
      let result = message.content;
      try { result = JSON.parse(String(result)); } catch {}
      contents.push({ role: 'user', parts: [{ functionResponse: { name: message.name || 'tool', response: { result } } }] });
      continue;
    }
    const role = message.role === 'assistant' ? 'model' : 'user';
    const parts = [];
    if (typeof message.content === 'string' && message.content) parts.push({ text: message.content });
    if (Array.isArray(message.content)) for (const part of message.content) {
      if (part?.type === 'text' && typeof part.text === 'string') parts.push({ text: part.text });
      const url = part?.image_url?.url;
      const image = typeof url === 'string' && url.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
      if (image) parts.push({ inlineData: { mimeType: image[1], data: image[2] } });
    }
    for (const call of message.tool_calls || []) {
      let args = {};
      try { args = JSON.parse(call.function?.arguments || '{}'); } catch {}
      parts.push({ functionCall: { name: call.function?.name, args } });
    }
    if (parts.length) contents.push({ role, parts });
  }
  return { contents, ...(system.length ? { systemInstruction: { parts: system } } : {}) };
}

function geminiToolConfig(tools) {
  return { functionDeclarations: tools.map(item => item.function).filter(Boolean) };
}

async function* sseEvents(response) {
  if (!response.body) throw new Error('Provider returned an empty streaming response.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      let boundary;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const event = buffer.slice(0, boundary).replace(/\r/g, ''); buffer = buffer.slice(boundary + 2);
        const data = event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
        if (data && data !== '[DONE]') { try { yield JSON.parse(data); } catch {} }
      }
      if (done) break;
    }
  } finally { reader.releaseLock(); }
}

async function openAIStream(response, provider, model, onToken) {
  let content = ''; let finishReason = 'stop'; const calls = new Map(); let usage = {};
  for await (const chunk of sseEvents(response)) {
    if (chunk.usage) usage = chunk.usage;
    const choice = chunk.choices?.[0]; if (!choice) continue;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta || {};
    if (typeof delta.content === 'string') { content += delta.content; onToken(delta.content); }
    for (const part of delta.tool_calls || []) {
      const index = Number(part.index || 0); const previous = calls.get(index) || { id:'', type:'function', function:{name:'',arguments:''} };
      if (part.id) previous.id += part.id;
      if (part.function?.name) previous.function.name += part.function.name;
      if (part.function?.arguments) previous.function.arguments += part.function.arguments;
      calls.set(index, previous);
    }
  }
  return { id:`${provider}_${randomUUID()}`, object:'chat.completion', model, choices:[{index:0,message:{role:'assistant',content:content||null,...(calls.size?{tool_calls:[...calls.values()]}:{})},finish_reason:finishReason}], usage };
}

async function geminiStream(response, model, onToken) {
  let content = ''; let finishReason = 'STOP'; let usage = {}; const calls = new Map();
  for await (const chunk of sseEvents(response)) {
    const candidate = chunk.candidates?.[0]; if (!candidate) continue;
    if (candidate.finishReason) finishReason = candidate.finishReason;
    if (chunk.usageMetadata) usage = chunk.usageMetadata;
    for (const part of candidate.content?.parts || []) {
      if (typeof part.text === 'string') { content += part.text; onToken(part.text); }
      if (part.functionCall?.name) calls.set(part.functionCall.name, { name:part.functionCall.name, args:part.functionCall.args || {} });
    }
  }
  const toolCalls = [...calls.values()].map(item=>({id:`call_${randomUUID().replaceAll('-','')}`,type:'function',function:{name:item.name,arguments:JSON.stringify(item.args)}}));
  return { id:`gemini_${randomUUID()}`,object:'chat.completion',model,choices:[{index:0,message:{role:'assistant',content:content||null,...(toolCalls.length?{tool_calls:toolCalls}:{})},finish_reason:finishReason}],usage:{prompt_tokens:usage.promptTokenCount||0,completion_tokens:usage.candidatesTokenCount||0,total_tokens:usage.totalTokenCount||0} };
}

export async function chatCompletion(provider, config, request, timeoutMs = 120_000, onToken = () => {}) {
  const model = String(request.model || '');
  const messages = Array.isArray(request.messages) ? request.messages : [];
  let url; let headers; let body;
  if (provider === 'gemini') {
    url = request.stream && request.supportsStreaming ? `${config.baseUrl}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse` : `${config.baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
    headers = { 'content-type': 'application/json', 'x-goog-api-key': config.key };
    body = { ...geminiContents(messages), generationConfig: { maxOutputTokens: request.max_tokens } };
    if (Array.isArray(request.tools) && request.tools.length) body.tools = [geminiToolConfig(request.tools)];
  } else {
    url = `${config.baseUrl}/chat/completions`;
    headers = { 'content-type': 'application/json', authorization: `Bearer ${config.key}` };
    body = { model, messages, stream:!!(request.stream && request.supportsStreaming), ...(request.tools?.length ? { tools: request.tools, tool_choice: 'auto' } : {}) };
    if (Number.isFinite(request.max_tokens)) body.max_tokens = request.max_tokens;
  }
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw providerError(provider, response.status);
  if (request.stream && request.supportsStreaming && response.headers.get('content-type')?.includes('text/event-stream')) return provider === 'gemini' ? geminiStream(response, model, onToken) : openAIStream(response, provider, model, onToken);
  const result = await response.json();
  return provider === 'gemini' ? normalizeGemini(result, model) : normalizeOpenAI(result, provider, model);
}

function normalizeGemini(result, model) {
  const candidate = result?.candidates?.[0];
  if (!candidate) throw new Error('Gemini returned no candidate.');
  const content = [];
  const toolCalls = [];
  for (const part of candidate.content?.parts || []) {
    if (typeof part.text === 'string') content.push(part.text);
    if (part.functionCall?.name) toolCalls.push({ id: `call_${randomUUID().replaceAll('-', '')}`, type: 'function', function: { name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args || {}) } });
  }
  return { id: `gemini_${randomUUID()}`, object: 'chat.completion', model, choices: [{ index: 0, message: { role: 'assistant', content: content.join('') || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) }, finish_reason: candidate.finishReason || 'stop' }], usage: { prompt_tokens: result.usageMetadata?.promptTokenCount || 0, completion_tokens: result.usageMetadata?.candidatesTokenCount || 0, total_tokens: result.usageMetadata?.totalTokenCount || 0 } };
}

function normalizeOpenAI(result, provider, model) {
  if (!result || !Array.isArray(result.choices)) throw new Error(`${provider} returned an invalid completion.`);
  return { ...result, model: result.model || model, usage: result.usage || {} };
}
