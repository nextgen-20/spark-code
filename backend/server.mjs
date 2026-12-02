import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { Store } from './store.mjs';
import { issueGuestToken, validInstallationId, verifyGuestToken } from './guest-auth.mjs';
import { chatCompletion, classifyRequirements, discoverModels, providerConfigFromEnv, providerError, providerOrder, supportsRequirements } from './providers.mjs';

try {
  const env = await readFile(new URL('./.env', import.meta.url), 'utf8');
  for (const line of env.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && !Object.hasOwn(process.env, match[1])) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
} catch {}

const port = Number(process.env.PORT || 8787);
const limitPerMinute = boundedInt(process.env.FREE_REQUESTS_PER_MINUTE, 30, 1, 600);
const guestRateLimit = boundedInt(process.env.GUEST_REQUESTS_PER_MINUTE, limitPerMinute, 1, 600);
const guestTokenSecret = String(process.env.GUEST_TOKEN_SECRET || '');
const maxBody = boundedInt(process.env.MAX_REQUEST_BYTES, 1_000_000, 1024, 10_000_000);
const upstreamTimeout = boundedInt(process.env.UPSTREAM_TIMEOUT_MS, 120_000, 1000, 300_000);
const store = process.env.DATABASE_URL ? new Store() : null;
const buckets = new Map();
const cooldowns = new Map();
let active = 0;
let modelCache = { expiresAt: 0, models: {}, states: {} };

function boundedInt(value, fallback, min, max) {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
}
function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
}
function clientAddress(req) {
  const forwarded = String(req.headers['cf-connecting-ip'] || '').trim();
  const address = process.env.TRUST_PROXY === '1' && isIP(forwarded) ? forwarded : req.socket.remoteAddress || 'unknown';
  return createHash('sha256').update(address).digest('hex');
}
function rateLimited(key, limit = limitPerMinute) {
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket || now - bucket.start >= 60_000) bucket = { start: now, count: 0 };
  bucket.count++;
  buckets.set(key, bucket);
  if (buckets.size > 20_000) for (const [k, v] of buckets) if (now - v.start >= 60_000) buckets.delete(k);
  return bucket.count > limit;
}
async function readJson(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBody) throw Object.assign(new Error('too_large'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('invalid_json'), { status: 400 }); }
}
function bearer(req) {
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Bearer ([A-Za-z0-9_.-]{32,1024})$/);
  return match?.[1] || '';
}
async function authActor(req, res, { allowGuest = false, admin = false } = {}) {
  if (!store) { send(res, 503, { error: { code: 'auth_unavailable', message: 'Spark Code account service is not configured.' } }); return null; }
  const token = bearer(req);
  if (token) {
    const user = await store.userForToken(token);
    if (user) {
      if (!(await store.consumeUserRate(user))) { send(res, 429, { error: { code: 'rate_limited', message: 'Too many requests. Try again shortly.' } }); return null; }
      if (admin && user.role !== 'admin') { send(res, 403, { error: { code: 'forbidden', message: 'Administrator access is required.' } }); return null; }
      return { kind: 'user', user, sessionToken: token };
    }
    if (allowGuest && !admin) {
      const guest = verifyGuestToken(token, guestTokenSecret);
      if (guest) {
        const installationHash = createHash('sha256').update(guest.installationId).digest('hex');
        if (!(await store.consumeGuestRate(installationHash, guestRateLimit))) { send(res, 429, { error: { code: 'rate_limited', message: 'Too many requests. Try again shortly.' } }); return null; }
        return { kind: 'guest', installationId: guest.installationId, installationHash, expiresAt: guest.expiresAt };
      }
    }
  }
  send(res, 401, { error: { code: 'unauthorized', message: allowGuest && !admin ? 'Sign in or start a guest session to use Spark Code AI.' : 'Sign in to use Spark Code AI.' } });
  return null;
}
async function auth(req, res, admin = false) {
  const actor = await authActor(req, res, { allowGuest: false, admin });
  return actor ? { ...actor.user, sessionToken: actor.sessionToken } : null;
}
async function discoverAll(settings) {
  const now = Date.now();
  if (now < modelCache.expiresAt) return modelCache;
  const configs = providerConfigFromEnv();
  const rows = await Promise.all(providerOrder.map(async provider => {
    const enabled = !!settings.providers.find(item => item.provider === provider)?.enabled;
    if (!enabled) return [provider, { models: [], state: 'disabled', configured: !!configs[provider].key }];
    if (!configs[provider].key) return [provider, { models: [], state: 'not_configured', configured: false }];
    try { return [provider, { models: await discoverModels(provider, configs[provider], Math.min(30_000, upstreamTimeout)), state: 'connected', configured: true }]; }
    catch (error) { return [provider, { models: [], state: error.status === 401 || error.status === 403 ? 'authentication_failed' : 'unavailable', configured: true }]; }
  }));
  const overrides = await store.modelCapabilities();
  const capabilitiesByModel = new Map(overrides.map(row => [`${row.provider}:${row.model}`, row.capabilities]));
  const models = Object.fromEntries(rows.map(([provider, entry]) => [provider, entry.models.map(model => ({ ...model, capabilities: { ...model.capabilities, ...(capabilitiesByModel.get(`${provider}:${model.model}`) || {}) } }))]));
  const states = Object.fromEntries(rows.map(([provider, entry]) => [provider, { enabled: !!settings.providers.find(item => item.provider === provider)?.enabled, configured: entry.configured, state: entry.state }]));
  modelCache = { expiresAt: now + 60_000, models, states };
  return modelCache;
}
function parseProviderModel(raw, models) {
  if (typeof raw?.provider === 'string' && providerOrder.includes(raw.provider) && typeof raw.model === 'string') return { provider: raw.provider, model: raw.model.startsWith(`${raw.provider}:`) ? raw.model.slice(raw.provider.length + 1) : raw.model };
  const id = String(raw?.model || '');
  const entry = Object.values(models).flat().find(item => item.id === id);
  return entry ? { provider: entry.provider, model: entry.model } : null;
}
function estimateTokens(messages) { return Math.max(1, Math.ceil(Buffer.byteLength(JSON.stringify(messages), 'utf8') / 4)); }
function usageOf(result, provider, inputEstimate) {
  const usage = provider === 'gemini' ? result?.usage : result?.usage;
  return { input: Number(usage?.prompt_tokens ?? usage?.promptTokenCount ?? inputEstimate) || inputEstimate, output: Number(usage?.completion_tokens ?? usage?.candidatesTokenCount ?? 0) || 0 };
}
function cooldown(provider, responseOrError) {
  const header = responseOrError?.headers?.get?.('retry-after');
  const seconds = Number(header);
  const count = (cooldowns.get(provider)?.count || 0) + 1;
  const delay = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 10 * 60_000) : Math.min(15_000 * 2 ** Math.min(count - 1, 5), 10 * 60_000);
  cooldowns.set(provider, { until: Date.now() + delay, count });
}
function clearCooldown(provider) { cooldowns.delete(provider); }

const server = createServer(async (req, res) => {
  const route = new URL(req.url || '/', 'http://localhost');
  if (req.method === 'GET' && route.pathname === '/health') {
    if (!store) { send(res, 503, { ok: false, database: false }); return; }
    try { await store.pool.query('SELECT 1'); send(res, 200, { ok: true }); } catch { send(res, 503, { ok: false, database: false }); }
    return;
  }
  if (req.headers.origin) { send(res, 403, { error: { code: 'origin_not_allowed', message: 'Browser-origin requests are not allowed.' } }); return; }
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'cache-control': 'no-store' }); res.end(); return; }
  const address = clientAddress(req);
  if (rateLimited(address)) { send(res, 429, { error: { code: 'rate_limited', message: 'Too many requests. Try again shortly.' } }); return; }

  try {
    if (req.method === 'POST' && route.pathname === '/auth/guest') {
      if (!store) { send(res, 503, { error: { code: 'auth_unavailable', message: 'Spark Code service is not configured.' } }); return; }
      if (Buffer.byteLength(guestTokenSecret) < 32) { send(res, 503, { error: { code: 'guest_unavailable', message: 'Guest access is not configured on this server.' } }); return; }
      if (rateLimited(`guest-auth:${address}`, 20)) { send(res, 429, { error: { code: 'rate_limited', message: 'Too many guest session requests. Try again shortly.' } }); return; }
      const body = await readJson(req);
      const installationId = String(body?.installationId || '').trim();
      if (!validInstallationId(installationId)) { send(res, 400, { error: { code: 'invalid_installation_id', message: 'A valid installation ID is required.' } }); return; }
      const issued = issueGuestToken(installationId, guestTokenSecret);
      send(res, 200, { ...issued, mode: 'guest' }); return;
    }
    if (req.method === 'POST' && route.pathname === '/auth/login') {
      if (!store) { send(res, 503, { error: { message: 'Spark Code account service is not configured.' } }); return; }
      if (rateLimited(`login:${address}`, 8)) { send(res, 429, { error: { message: 'Too many sign-in attempts. Try again shortly.' } }); return; }
      const body = await readJson(req);
      const result = await store.authenticate(body.email, body.password);
      if (!result) { send(res, 401, { error: { code: 'invalid_credentials', message: 'Email or password is incorrect.' } }); return; }
      send(res, 200, result); return;
    }
    if (req.method === 'POST' && route.pathname === '/auth/logout') {
      const user = await auth(req, res); if (!user) return;
      await store.revoke(user.sessionToken); send(res, 200, { ok: true }); return;
    }
    if (req.method === 'GET' && route.pathname === '/auth/me') {
      const user = await auth(req, res); if (!user) return;
      const { sessionToken, ...safeUser } = user; send(res, 200, { user: safeUser }); return;
    }
    if (route.pathname.startsWith('/admin/')) {
      const user = await auth(req, res, true); if (!user) return;
      if (req.method === 'GET' && route.pathname === '/admin/settings') { send(res, 200, await store.settings()); return; }
      if (req.method === 'PUT' && route.pathname === '/admin/settings') { send(res, 200, await store.updateSettings(await readJson(req))); modelCache.expiresAt = 0; return; }
      if (req.method === 'GET' && route.pathname === '/admin/models') { const discovered = await discoverAll(await store.settings()); send(res, 200, { providers: discovered.states, models: providerOrder.flatMap(provider => discovered.models[provider] || []) }); return; }
      if (req.method === 'PUT' && route.pathname === '/admin/models/capabilities') {
        const body = await readJson(req); const discovered = await discoverAll(await store.settings());
        if (!discovered.models[body.provider]?.some(item => item.model === body.model)) { send(res, 400, { error: { message: 'Choose a model currently returned by that provider.' } }); return; }
        send(res, 200, await store.setModelCapabilities(user, body.provider, body.model, body.capabilities)); modelCache.expiresAt = 0; return;
      }
      if (req.method === 'GET' && route.pathname === '/admin/users') { send(res, 200, { users: await store.users() }); return; }
      if (req.method === 'POST' && route.pathname === '/admin/users') { send(res, 201, { user: await store.createUser(await readJson(req)) }); return; }
      const limitMatch = route.pathname.match(/^\/admin\/users\/([0-9a-f-]{36})\/limits$/i);
      if (req.method === 'PUT' && limitMatch) { send(res, 200, { user: await store.setUserLimits(limitMatch[1], await readJson(req)) }); return; }
      if (req.method === 'GET' && route.pathname === '/admin/stats') { send(res, 200, { usage: await store.usageStats(), providers: Object.fromEntries([...cooldowns].map(([id, value]) => [id, { cooldownUntil: new Date(value.until).toISOString() }])) }); return; }
      send(res, 404, { error: { message: 'Not found.' } }); return;
    }
    if (req.method === 'GET' && route.pathname === '/v1/config') {
      const actor = await authActor(req, res, { allowGuest: true }); if (!actor) return;
      const envProviders = providerConfigFromEnv(); const settings = await store.settings();
      const user = actor.kind === 'user' ? { email: actor.user.email, role: actor.user.role, dailyTokenLimit: actor.user.dailyTokenLimit, monthlyTokenLimit: actor.user.monthlyTokenLimit } : null;
      send(res, 200, { mode: actor.kind, user, providers: settings.providers.map(item => ({ ...item, configured: !!envProviders[item.provider].key })) }); return;
    }
    if (req.method === 'GET' && route.pathname === '/v1/models') {
      const actor = await authActor(req, res, { allowGuest: true }); if (!actor) return;
      const settings = await store.settings();
      const discovered = await discoverAll(settings);
      send(res, 200, { object: 'list', providers: discovered.states, data: providerOrder.flatMap(provider => discovered.models[provider] || []).map(item => ({ ...item, object: 'model' })) }); return;
    }
    if (req.method === 'POST' && route.pathname === '/v1/chat/completions') {
      const actor = await authActor(req, res, { allowGuest: true }); if (!actor) return;
      const body = await readJson(req);
      if (!body || !Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > 100 || body.messages.some(message => !['system','user','assistant','tool'].includes(message?.role) || typeof message.content !== 'string' && !Array.isArray(message.content) && !(message.role === 'assistant' && message.content == null && Array.isArray(message.tool_calls)))) { send(res, 400, { error: { code: 'invalid_request', message: 'Invalid chat request.' } }); return; }
      if (active >= boundedInt(process.env.MAX_CONCURRENT_REQUESTS, 8, 1, 200)) { send(res, 429, { error: { code: 'busy', message: 'AI service is busy. Try again shortly.' } }); return; }
      const settings = await store.settings();
      const discovered = await discoverAll(settings);
      const models = discovered.models;
      const requestedMode = body.mode === 'manual' || body.provider && body.provider !== 'auto' ? 'manual' : 'auto';
      const required = classifyRequirements(body.messages, body.tools);
      let candidates = [];
      if (requestedMode === 'manual') {
        const chosen = parseProviderModel(body, models);
        if (!chosen) { send(res, 400, { error: { code: 'model_unavailable', message: 'Choose an available provider and model.' } }); return; }
        const model = models[chosen.provider]?.find(item => item.model === chosen.model);
        if (!model || !settings.providers.find(item => item.provider === chosen.provider)?.enabled) { send(res, 400, { error: { code: 'model_unavailable', message: 'The selected provider model is unavailable.' } }); return; }
        candidates = [{ provider: chosen.provider, model: model.model }];
      } else {
        candidates = settings.providers.filter(item => item.enabled).sort((a,b) => a.priority-b.priority).flatMap(config => {
          if ((cooldowns.get(config.provider)?.until || 0) > Date.now()) return [];
          const eligible = (models[config.provider] || []).filter(model => supportsRequirements(model, required));
          return eligible.length ? [{ provider: config.provider, model: eligible[0].model }] : [];
        });
      }
      if (!candidates.length) {
        const configuredProviders = requestedMode === 'manual' ? [String(body.provider || '')] : settings.providers.filter(item => item.enabled).sort((a,b) => a.priority-b.priority).map(item => item.provider);
        if (configuredProviders.some(provider => discovered.states[provider]?.state === 'authentication_failed')) { send(res, 401, { error: { code: 'provider_authentication_failed', message: 'A configured provider rejected its server credential. Contact the Spark Code administrator.' } }); return; }
        send(res, 400, { error: { code: 'no_capable_model', message: 'No enabled provider model currently advertises the capabilities this request needs.' } }); return;
      }
      const limits = settings.providers;
      const maxTokens = Number(settings.max_request_tokens) || 8192;
      const tokenReserve = Math.min(Number(body.max_tokens) || maxTokens, maxTokens);
      const inputEstimate = estimateTokens(body.messages);
      let reservation;
      try {
        reservation = actor.kind === 'user'
          ? await store.reserveUsage(actor.user, 'auto', String(body.model || candidates[0].model), inputEstimate, tokenReserve)
          : await store.reserveGuestUsage(actor.installationHash, address, 'auto', String(body.model || candidates[0].model), inputEstimate, tokenReserve);
      }
      catch (error) { send(res, error.status || 429, { error: { code: error.code || 'quota_limit', message: error.message || 'Usage limit reached.' } }); return; }
      const finishUsage = data => actor.kind === 'user' ? store.finishUsage(reservation.id, data) : store.finishGuestUsage(reservation.id, data);
      const started = Date.now(); active++;
      try {
        let lastError;
        for (const candidate of candidates.slice(0, 3)) {
          const envConfig = providerConfigFromEnv()[candidate.provider];
          if (!envConfig.key) continue;
          if (requestedMode === 'auto' && (cooldowns.get(candidate.provider)?.until || 0) > Date.now()) continue;
          try {
            const result = await chatCompletion(candidate.provider, envConfig, { ...body, model: candidate.model, max_tokens: tokenReserve }, upstreamTimeout);
            clearCooldown(candidate.provider);
            const usage = usageOf(result, candidate.provider, inputEstimate);
            await finishUsage({ status: 'succeeded', inputTokens: usage.input, outputTokens: usage.output, durationMs: Date.now() - started, provider: candidate.provider, model: candidate.model });
            send(res, 200, { ...result, model: `${candidate.provider}:${candidate.model}`, provider: candidate.provider }); return;
          } catch (error) {
            lastError = error;
            const retryable = error.retryable === true || error.name === 'TimeoutError' || error.name === 'TypeError' || error.name === 'AbortError';
            if (error.status === 401 || error.status === 403 || !retryable || requestedMode === 'manual') break;
            cooldown(candidate.provider, error);
          }
        }
        const failedProvider = lastError?.provider || candidates[0].provider;
        const code = lastError?.status === 401 || lastError?.status === 403 ? 'provider_authentication_failed' : lastError?.status === 400 || lastError?.status === 422 ? 'provider_invalid_request' : lastError?.status === 429 ? 'provider_rate_limited' : 'providers_unavailable';
        await finishUsage({ status: 'failed', inputTokens: inputEstimate, outputTokens: 0, errorCode: code, durationMs: Date.now() - started, provider: failedProvider, model: candidates[0].model });
        const status = lastError?.status === 401 || lastError?.status === 403 ? lastError.status : lastError?.status === 400 || lastError?.status === 422 ? 400 : 502;
        send(res, status, { error: { code, message: lastError?.message || 'No configured provider could complete this request.' } });
      } finally { active--; }
      return;
    }
    send(res, 404, { error: { message: 'Not found.' } });
  } catch (error) {
    const status = Number(error?.status) || 500;
    const message = status < 500 ? String(error.message || 'Request failed.') : 'Request could not be completed.';
    send(res, status, { error: { code: status < 500 ? 'request_failed' : 'internal_error', message } });
  }
});

server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
server.keepAliveTimeout = 5_000;
server.listen(port, '0.0.0.0', async () => {
  if (store) {
    try { await store.init(); } catch { server.close(); process.exitCode = 1; return; }
  }
  console.log(`Spark Code API listening on port ${port}`);
});
server.on('close', () => { void store?.close(); });
