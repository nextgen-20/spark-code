import type { RoutingTier } from './agent-brain';
import { classifyNetworkError, classifyProviderError } from './core/provider-routing';
import { clearModelFailure, planModelCandidates, recordModelFailure, type ModelMetadataEntry } from './model-router';

type Config = { mode?:string; baseUrl?:string; localBaseUrl?:string; remoteBaseUrl?:string };
type CredentialReader = (provider:string) => Promise<string>;
type InstallationIdReader = () => Promise<string>;
const providers = ['gemini','nvidia','groq'];
const guestTokens = new Map<string, { token:string; expiresAt:number; legacyNoAuth?:boolean }>();
const legacyModelsCache = new Map<string, { models:string[]; metadata:Record<string,ModelMetadataEntry>; expiresAt:number }>();

function url(raw:string, allowLoopback:boolean, shared = false) {
  let parsed:URL;
  try { parsed = new URL(raw); } catch { throw new Error('Enter a valid API URL.'); }
  const loopback = ['127.0.0.1','localhost','::1','[::1]'].includes(parsed.hostname);
  if (parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.protocol !== 'https:' && !(allowLoopback && loopback && parsed.protocol === 'http:'))) throw new Error(shared ? 'The shared AI service must use HTTPS (plain HTTP is only allowed for localhost).' : 'FreeLLMAPI must use a loopback URL on this computer.');
  return parsed;
}

function localBase(cfg:Config) {
  const parsed = url(String(cfg.localBaseUrl || cfg.baseUrl || 'http://127.0.0.1:31415/v1').trim(), true);
  const path = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = path.endsWith('/v1') ? path : `${path}/v1`;
  return parsed.toString().replace(/\/$/, '');
}

function sharedRoot(cfg:Config) {
  const raw = String(process.env.SPARK_CODE_API_URL || cfg.remoteBaseUrl || cfg.baseUrl || 'https://spark-code-atiu.onrender.com').trim();
  const parsed = url(raw, true, true);
  return parsed.toString().replace(/\/$/, '').replace(/\/v1$/i, '');
}

function errorMessage(status:number, local:boolean, hasKey:boolean) {
  if (status === 401 || status === 403) return local ? (hasKey ? 'FreeLLMAPI rejected the saved API key.' : 'FreeLLMAPI requires an API key. Add it in Settings.') : 'Spark Code sign-in expired. Sign in again in Settings.';
  if (status === 404) return 'The configured API URL or model was not found. Check the address and selected model.';
  if (status === 400 || status === 422) return 'The provider rejected this request or model capability.';
  if (status === 429) return 'The provider is rate limited. Try again shortly.';
  if (status >= 500) return local ? 'The local AI server encountered an error.' : 'Shared Spark Code AI is temporarily unavailable on the server. Try again later, or choose Own key or Local in Settings.';
  return 'The provider request failed.';
}

async function parseModels(response:Response, local:boolean, hasKey:boolean) {
  if (!response.ok) throw new Error(errorMessage(response.status, local, hasKey));
  const result = await response.json();
  if (!Array.isArray(result.data)) throw new Error('The provider returned an invalid model list.');
  return {
    models: result.data.map((item:any) => String(item.id || '')).filter(Boolean),
    metadata: Object.fromEntries(result.data.filter((item:any) => item?.id).map((item:any) => [item.id, {
      provider: item.provider,
      capabilities: item.capabilities,
      metadata: item.metadata,
      contextLength: item.capabilities?.contextLength || item.metadata?.context_window || item.metadata?.inputTokenLimit || null,
    }])),
    providers: result.providers && typeof result.providers === 'object' ? result.providers : {},
  };
}

async function fetchGuestToken(cfg:Config, installationIdReader?:InstallationIdReader, forceRefresh = false) {
  const root = sharedRoot(cfg);
  const cached = guestTokens.get(root);
  if (!forceRefresh && cached && cached.expiresAt - 60_000 > Date.now()) return cached;
  if (!installationIdReader) throw new Error('Guest session ID is unavailable.');
  const installationId = await installationIdReader();
  let response:Response;
  try {
    response = await fetch(`${root}/auth/guest`, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({ installationId }), signal:AbortSignal.timeout(15000) });
  } catch (error:any) {
    throw new Error(error?.name === 'TimeoutError' ? 'Spark Code AI timed out while starting a guest session.' : 'Spark Code AI could not be reached. Check your connection and retry.');
  }
  if (response.status === 404) {
    const legacy = { token:'', expiresAt:Date.now() + 5 * 60 * 1000, legacyNoAuth:true };
    guestTokens.set(root, legacy);
    return legacy;
  }
  if (!response.ok) {
    const body = await response.json().catch(()=>null);
    const message = String(body?.error?.message || '');
    if (response.status === 503) {
      const code = String(body?.error?.code || '');
      if (code === 'auth_unavailable') {
        throw new Error('The Shared AI service is unavailable right now. Spark Code did not switch automatically. To use your own Gemini/OpenAI/Groq key, open Settings and choose Own key; to use a model on this computer, choose Local.');
      }
      throw new Error(message || 'Guest access is not enabled on this Spark Code server. Sign in, or choose Own key or Local in Settings.');
    }
    if (response.status === 429) throw new Error(message || 'Too many guest session requests. Try again shortly.');
    throw new Error(message || 'Could not start a guest session.');
  }
  const result = await response.json();
  if (typeof result?.token !== 'string' || !result.token) throw new Error('Spark Code returned an invalid guest session.');
  const expiresAt = Date.parse(String(result.expiresAt || '')) || (Date.now() + 23 * 60 * 60 * 1000);
  const entry = { token:result.token, expiresAt, legacyNoAuth:false };
  guestTokens.set(root, entry);
  return entry;
}

async function sharedAuth(cfg:Config, credential:CredentialReader, installationIdReader?:InstallationIdReader, forceRefreshGuest = false) {
  const session = await credential('spark-session');
  if (session) return { token:session, isGuest:false, legacyNoAuth:false };
  const guest = await fetchGuestToken(cfg, installationIdReader, forceRefreshGuest);
  return { token:guest.token, isGuest:true, legacyNoAuth:!!guest.legacyNoAuth };
}

export async function listModels(cfg:Config, credential:CredentialReader, installationIdReader?:InstallationIdReader) {
  const local = cfg.mode === 'local';
  const key = local ? await credential('freellmapi') : '';
  const auth = local ? null : await sharedAuth(cfg, credential, installationIdReader);
  const headers:Record<string,string> = {};
  if (local && key) headers.authorization = `Bearer ${key}`;
  if (!local && auth?.token) headers.authorization = `Bearer ${auth.token}`;
  if (!local && auth?.legacyNoAuth && installationIdReader) headers['x-spark-session'] = await installationIdReader();
  const endpoint = local ? `${localBase(cfg)}/models` : `${sharedRoot(cfg)}/v1/models`;
  try {
    let response = await fetch(endpoint, { headers, signal:AbortSignal.timeout(125000) });
    if (!local && auth?.isGuest && !auth.legacyNoAuth && response.status === 401) {
      const refreshed = await sharedAuth(cfg, credential, installationIdReader, true);
      const retryHeaders:Record<string,string> = refreshed.token ? { authorization:`Bearer ${refreshed.token}` } : {};
      response = await fetch(endpoint, { headers:retryHeaders, signal:AbortSignal.timeout(125000) });
    }
    const parsed = await parseModels(response, local, !!key);
    if (!local) legacyModelsCache.set(sharedRoot(cfg), { models:parsed.models, metadata:parsed.metadata || {}, expiresAt:Date.now() + 60_000 });
    return parsed;
  } catch (error:any) {
    if (error instanceof Error && error.message && !['TimeoutError','TypeError','AbortError'].includes(error.name)) throw error;
    throw new Error(error?.name === 'TimeoutError' ? 'The provider timed out while connecting.' : local ? 'FreeLLMAPI is offline. Start it and retry.' : 'Spark Code AI could not be reached. Check your connection and retry.');
  }
}

export async function testConnection(cfg:Config, credential:CredentialReader, installationIdReader?:InstallationIdReader) {
  try { const result = await listModels(cfg, credential, installationIdReader); return { ok:true, ...result, message:'Connected. Models are ready.' }; }
  catch (error:any) { return { ok:false, models:[], metadata:{}, providers:[], message:error.message || 'Could not connect to the provider.' }; }
}

export async function sharedLogin(cfg:Config, email:string, password:string) {
  const response = await fetch(`${sharedRoot(cfg)}/auth/login`, { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({email,password}), signal:AbortSignal.timeout(15000) }).catch((error:any) => { throw new Error(error?.name === 'TimeoutError' ? 'Spark Code sign-in timed out.' : 'Could not reach Spark Code AI. Check the API URL and retry.'); });
  if (!response.ok) {
    if (response.status === 401) throw new Error('Email or password is incorrect.');
    if (response.status === 429) throw new Error('Too many sign-in attempts. Wait a minute and retry.');
    throw new Error(response.status >= 500 ? 'Spark Code account service is unavailable.' : 'Sign-in could not be completed.');
  }
  const result = await response.json();
  if (typeof result.token !== 'string' || !result.user) throw new Error('Spark Code returned an invalid sign-in response.');
  return { token:result.token, user:result.user };
}

export async function sharedStatus(cfg:Config, credential:CredentialReader) {
  const token = await credential('spark-session');
  if (!token) return { signedIn:false, mode:'guest', user:null };
  try {
    const response = await fetch(`${sharedRoot(cfg)}/auth/me`, { headers:{authorization:`Bearer ${token}`}, signal:AbortSignal.timeout(10000) });
    if (!response.ok) return { signedIn:false, mode:'guest', user:null };
    const result = await response.json();
    return { signedIn:!!result.user, mode:result.user ? 'user' : 'guest', user:result.user || null };
  } catch { return { signedIn:false, mode:'guest', user:null }; }
}

export async function sharedLogout(cfg:Config, credential:CredentialReader) {
  const token = await credential('spark-session');
  if (!token) return;
  await fetch(`${sharedRoot(cfg)}/auth/logout`, { method:'POST', headers:{authorization:`Bearer ${token}`}, signal:AbortSignal.timeout(10000) }).catch(()=>{});
}

export async function localChat(cfg:Config, messages:any[], tools:any[], model:string, credential:CredentialReader, abortSignal?:AbortSignal, onDelta?:(text:string)=>void) {
  const key = await credential('freellmapi');
  const headers:Record<string,string> = { 'content-type':'application/json' };
  if (key) headers.authorization = `Bearer ${key}`;
  const signal = abortSignal ? AbortSignal.any([abortSignal, AbortSignal.timeout(125000)]) : AbortSignal.timeout(125000);
  const base = localBase(cfg);
  const stream = !!onDelta && !tools.length;
  let response:Response;
  try {
    response = await fetch(`${base}/chat/completions`, { method:'POST', headers, body:JSON.stringify({ model:model || 'auto', messages, stream, ...(tools.length ? {tools,tool_choice:'auto'} : {}) }), signal });
  } catch (error:any) {
    throw classifyNetworkError(error, 'FreeLLMAPI', !!abortSignal?.aborted, base);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw classifyProviderError(response.status, body, 'FreeLLMAPI', model);
  }
  try { return await parseChatOrStreamResponse(response, model, onDelta); } catch { throw new Error('FreeLLMAPI returned an invalid chat response.'); }
}

async function legacyCandidates(cfg:Config, model:string, tier:RoutingTier, credential:CredentialReader, installationIdReader?:InstallationIdReader) {
  const root = sharedRoot(cfg);
  let cached = legacyModelsCache.get(root);
  if (!cached || cached.expiresAt <= Date.now()) {
    const listed = await listModels(cfg, credential, installationIdReader);
    cached = { models:listed.models, metadata:listed.metadata || {}, expiresAt:Date.now() + 60_000 };
    legacyModelsCache.set(root, cached);
  }
  return planModelCandidates(cached.models, tier, model, cached.metadata);
}

export async function parseChatOrStreamResponse(response:Response, model:string, onDelta?:(text:string)=>void) {
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream') || !response.body) {
    const json = await response.json();
    const content = json?.choices?.[0]?.message?.content;
    if (typeof content === 'string' && content && onDelta) onDelta(content);
    return json;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let finishReason = 'stop';
  const calls = new Map<number, { id:string; type:'function'; function:{ name:string; arguments:string } }>();
  try {
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      let boundary:number;
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, boundary).replace(/\r/g, '');
        buffer = buffer.slice(boundary + 2);
        const data = block.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n');
        if (!data || data === '[DONE]') continue;
        try {
          const chunk = JSON.parse(data);
          const choice = chunk?.choices?.[0];
          if (!choice) continue;
          if (choice.finish_reason) finishReason = choice.finish_reason;
          const delta = choice.delta || {};
          if (typeof delta.content === 'string' && delta.content) {
            content += delta.content;
            onDelta?.(delta.content);
          }
          for (const part of delta.tool_calls || []) {
            const idx = Number(part.index || 0);
            const prev = calls.get(idx) || { id:'', type:'function' as const, function:{ name:'', arguments:'' } };
            if (part.id) prev.id += part.id;
            if (part.function?.name) prev.function.name += part.function.name;
            if (part.function?.arguments) prev.function.arguments += part.function.arguments;
            calls.set(idx, prev);
          }
        } catch {}
      }
      if (done) break;
    }
  } finally {
    reader.releaseLock();
  }
  return {
    object: 'chat.completion',
    model,
    choices: [{ index:0, message:{ role:'assistant', content:content || null, ...(calls.size ? { tool_calls:[...calls.values()] } : {}) }, finish_reason:finishReason }],
  };
}

export async function sharedChat(cfg:Config, messages:any[], tools:any[], model:string, selectedProvider:string, credential:CredentialReader, installationIdReader?:InstallationIdReader, tier:RoutingTier = 'coding', abortSignal?:AbortSignal, onDelta?:(text:string)=>void) {
  const auth = await sharedAuth(cfg, credential, installationIdReader);
  const reqSignal = () => abortSignal ? AbortSignal.any([abortSignal, AbortSignal.timeout(125000)]) : AbortSignal.timeout(125000);
  if (auth.legacyNoAuth) {
    const candidates = await legacyCandidates(cfg, model, tier, credential, installationIdReader);
    if (!candidates.length) throw new Error('No shared AI models are currently available.');
    const sessionId = installationIdReader ? await installationIdReader() : '';
    let lastMessage = 'Spark Code AI is temporarily unavailable.';
    for (let i = 0; i < candidates.length; i++) {
      if (abortSignal?.aborted) throw new Error('Task stopped by user.');
      const candidate = candidates[i];
      let response:Response;
      try {
        response = await fetch(`${sharedRoot(cfg)}/v1/chat/completions`, {
          method:'POST',
          headers:{ 'content-type':'application/json', ...(sessionId ? { 'x-spark-session':sessionId } : {}) },
          body:JSON.stringify({ model:candidate, messages, ...(onDelta && !tools.length ? { stream:true } : {}), ...(tools.length ? { tools, tool_choice:'auto' } : {}) }),
          signal:reqSignal(),
        });
      } catch (error:any) {
        if (abortSignal?.aborted) throw new Error('Task stopped by user.');
        recordModelFailure(candidate);
        lastMessage = error?.name === 'TimeoutError' ? 'Spark Code AI timed out. Retry in a moment.' : 'Could not reach Spark Code AI. Check your connection and retry.';
        continue;
      }
      if (response.ok) {
        try {
          const parsed = await parseChatOrStreamResponse(response, candidate, onDelta);
          clearModelFailure(candidate);
          return parsed;
        } catch {
          recordModelFailure(candidate);
          throw new Error('Spark Code AI returned an invalid chat response.');
        }
      }
      recordModelFailure(candidate);
      const body = await response.json().catch(()=>null);
      lastMessage = String(body?.error?.message || lastMessage);
      const retryable = ((!model || model === 'auto') && response.status === 400) || response.status === 404 || response.status === 408 || response.status === 429 || response.status >= 500;
      if (!retryable || (model && model !== 'auto') || i === candidates.length - 1) throw new Error(lastMessage);
    }
    throw new Error(lastMessage);
  }
  const auto = !model || model === 'auto' || selectedProvider === 'auto';
  const provider = auto ? 'auto' : providers.includes(selectedProvider) ? selectedProvider : 'auto';
  const modelId = auto ? 'auto' : model.startsWith(`${provider}:`) ? model.slice(provider.length + 1) : model;
  const payload = JSON.stringify({ mode:auto?'auto':'manual', provider, model:modelId, messages, ...(onDelta && !tools.length ? { stream:true } : {}), ...(tools.length ? {tools,tool_choice:'auto'} : {}) });
  let response:Response;
  try {
    response = await fetch(`${sharedRoot(cfg)}/v1/chat/completions`, { method:'POST', headers:{'content-type':'application/json',authorization:`Bearer ${auth.token}`}, body:payload, signal:reqSignal() });
    if (auth.isGuest && response.status === 401) {
      const refreshed = await sharedAuth(cfg, credential, installationIdReader, true);
      response = await fetch(`${sharedRoot(cfg)}/v1/chat/completions`, { method:'POST', headers:{'content-type':'application/json',authorization:`Bearer ${refreshed.token}`}, body:payload, signal:reqSignal() });
    }
  } catch (error:any) { if (abortSignal?.aborted) throw new Error('Task stopped by user.'); throw new Error(error?.name === 'TimeoutError' ? 'Spark Code AI timed out. Retry in a moment.' : 'Could not reach Spark Code AI. Check your connection and retry.'); }
  if (!response.ok) {
    const body = await response.json().catch(()=>null);
    const code = String(body?.error?.code || '');
    const message = String(body?.error?.message || '');
    if (code === 'unauthorized') throw new Error(auth.isGuest ? 'Guest session expired. Retry your request.' : 'Sign in to Spark Code AI in Settings.');
    if (code === 'no_capable_model') throw new Error('No enabled provider model is configured for the capabilities this request needs.');
    if (code === 'daily_limit' || code === 'monthly_limit') throw new Error(message);
    if (response.status === 400) throw new Error(message || 'The selected provider rejected this request.');
    if (response.status === 401 || response.status === 403) throw new Error('A shared provider credential was rejected. Contact the Spark Code administrator.');
    if (response.status === 429) throw new Error(message || 'Spark Code AI is busy or rate limited. Try again shortly.');
    throw new Error(message || 'Spark Code AI is temporarily unavailable.');
  }
  try { return await parseChatOrStreamResponse(response, model, onDelta); } catch { throw new Error('Spark Code AI returned an invalid chat response.'); }
}
