import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

// Load a local backend/.env without adding a dependency. Process environment wins.
try {
  const env = await readFile(new URL('./.env', import.meta.url), 'utf8');
  for (const line of env.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && !Object.hasOwn(process.env, match[1])) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
} catch {}

const port = Number(process.env.PORT || 8787);
const limitPerMinute = boundedInt(process.env.FREE_REQUESTS_PER_MINUTE, 20, 1, 600);
const maxTokens = boundedInt(process.env.MAX_REQUEST_TOKENS, 4096, 1, 32768);
const maxConcurrent = boundedInt(process.env.MAX_CONCURRENT_REQUESTS, 8, 1, 200);
const maxBody = boundedInt(process.env.MAX_REQUEST_BYTES, 1_000_000, 1024, 10_000_000);
const upstreamTimeout = boundedInt(process.env.UPSTREAM_TIMEOUT_MS, 120_000, 1000, 300_000);
const maxFallbackAttempts = 5;
const buckets = new Map();
let active = 0;
let modelCache = { expiresAt: 0, ids: [] };

function boundedInt(value, fallback, min, max) {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
}
function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
}
function clientAddress(req) {
  // Trust forwarded IP only when explicitly behind a proxy, with trusted-hop setup.
  const addr = process.env.TRUST_PROXY === '1' ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : req.socket.remoteAddress || 'unknown';
  return createHash('sha256').update(addr).digest('hex');
}
function rateLimited(key) {
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket || now - bucket.start >= 60_000) bucket = { start: now, count: 0 };
  bucket.count++;
  buckets.set(key, bucket);
  if (buckets.size > 20_000) for (const [k, v] of buckets) if (now - v.start >= 60_000) buckets.delete(k);
  return bucket.count > limitPerMinute;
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
function upstreamConfig() {
  const key = process.env.FREELLM_API_KEY;
  const base = process.env.FREELLM_BASE_URL;
  if (!key || !base) throw new Error('not_configured');
  let url;
  try { url = new URL(base); } catch { throw new Error('not_configured'); }
  if (url.protocol !== 'https:' && !(process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(url.hostname))) throw new Error('not_configured');
  if (url.username || url.password || url.search || url.hash) throw new Error('not_configured');
  return { key, url: url.toString().replace(/\/$/, '') };
}
function safeModelList(data) {
  const key = process.env.FREELLM_API_KEY || '';
  const items = (Array.isArray(data?.data) ? data.data : []).filter(x => typeof x?.id === 'string' && (!key || !x.id.includes(key)));
  modelCache = { expiresAt: Date.now() + 60_000, ids: items.map(x => x.id) };
  return { object: 'list', data: items.map(x => ({ id: x.id, object: 'model', owned_by: 'FreeLLM' })) };
}
async function availableModels(upstream) {
  if (Date.now() < modelCache.expiresAt) return modelCache.ids;
  const response = await fetch(`${upstream.url}/models`, { headers: { authorization: `Bearer ${upstream.key}` }, signal: AbortSignal.timeout(upstreamTimeout) });
  if (!response.ok) throw new Error('models_unavailable');
  const result = await response.json();
  safeModelList(result);
  return modelCache.ids;
}
function retryableStatus(status, payload) {
  const code = String(payload?.error?.code || payload?.error?.type || '').toLowerCase();
  const message = String(payload?.error?.message || '').toLowerCase();
  if (status === 408 || status === 409 || status === 429 || status >= 500) return true;
  if (status === 404 && /model|deployment/.test(`${code} ${message}`)) return true;
  return /quota|rate.?limit|temporar|overload|unavailable|timeout/.test(`${code} ${message}`);
}
const server = createServer(async (req, res) => {
  const route = new URL(req.url || '/', 'http://localhost');
  // Spark Code calls this service from Electron's main process. Browser origins
  // are intentionally not allowed; no cross-origin renderer access is needed.
  if (req.headers.origin) { send(res, 403, { error: { message: 'Browser-origin requests are not allowed.' } }); return; }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'cache-control': 'no-store' }); res.end(); return;
  }
  if (req.method === 'GET' && route.pathname === '/health') { send(res, 200, { ok: true }); return; }
  if (req.method === 'GET' && route.pathname === '/v1/models') {
    let upstream;
    try { upstream = upstreamConfig(); } catch { send(res, 503, { error: { message: 'AI service is not configured.' } }); return; }
    if (rateLimited(clientAddress(req))) { send(res, 429, { error: { message: 'Too many requests. Try again shortly.' } }); return; }
    try {
      const response = await fetch(`${upstream.url}/models`, { headers: { authorization: `Bearer ${upstream.key}` }, signal: AbortSignal.timeout(upstreamTimeout) });
      if (!response.ok) { send(res, response.status === 429 ? 429 : 502, { error: { message: 'AI service is temporarily unavailable.' } }); return; }
      send(res, 200, safeModelList(await response.json()));
    } catch { send(res, 502, { error: { message: 'AI service is temporarily unavailable.' } }); }
    return;
  }
  if (req.method !== 'POST' || route.pathname !== '/v1/chat/completions') { send(res, 404, { error: { message: 'Not found.' } }); return; }
  let body;
  try { body = await readJson(req); } catch (error) { send(res, error.status || 400, { error: { message: error.message === 'too_large' ? 'Request is too large.' : 'Invalid request.' } }); return; }
  if (!body || !Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > 100 || body.messages.some(m => !['system', 'user', 'assistant', 'tool'].includes(m?.role) || typeof m.content !== 'string' && !Array.isArray(m.content) && !(m.role === 'assistant' && m.content == null && Array.isArray(m.tool_calls)))) { send(res, 400, { error: { message: 'Invalid request.' } }); return; }
  let upstream;
  try { upstream = upstreamConfig(); } catch { send(res, 503, { error: { message: 'AI service is not configured.' } }); return; }
  const ip = clientAddress(req);
  const sessionHeader = typeof req.headers['x-spark-session'] === 'string' ? req.headers['x-spark-session'].slice(0, 160) : 'anonymous';
  if (rateLimited(ip) || rateLimited(`${ip}:${createHash('sha256').update(sessionHeader).digest('hex')}`)) { send(res, 429, { error: { message: 'Too many requests. Try again shortly.' } }); return; }
  if (active >= maxConcurrent) { send(res, 429, { error: { message: 'AI service is busy. Try again shortly.' } }); return; }
  let models;
  try { models = await availableModels(upstream); } catch { send(res, 502, { error: { message: 'AI service is temporarily unavailable.' } }); return; }
  const primary = typeof body.model === 'string' ? body.model : '';
  const configuredFallbacks = Array.isArray(body.fallback_models) ? body.fallback_models.filter(id => typeof id === 'string' && id !== primary && models.includes(id)) : [];
  const chain = [...new Set([primary, ...configuredFallbacks].filter(id => id && models.includes(id)))].slice(0, maxFallbackAttempts + 1);
  if (!chain.length) { send(res, 400, { error: { message: 'Choose a model available from the AI service.' } }); return; }
  const payload = { messages: body.messages, stream: false, max_tokens: maxTokens };
  if (Array.isArray(body.tools)) { payload.tools = body.tools; payload.tool_choice = body.tool_choice || 'auto'; }
  if (Number.isFinite(body.max_tokens)) payload.max_tokens = Math.min(Math.max(1, body.max_tokens), maxTokens);
  active++;
  try {
    for (let index = 0; index < chain.length; index++) {
      try {
        const response = await fetch(`${upstream.url}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${upstream.key}` }, body: JSON.stringify({ ...payload, model: chain[index] }), signal: AbortSignal.timeout(upstreamTimeout) });
        if (!response.ok) {
          const errorBody = await response.json().catch(() => null);
          if (index < chain.length - 1 && retryableStatus(response.status, errorBody)) continue;
          const code = response.status === 401 || response.status === 403 ? 'authentication_failed' : response.status === 400 && !/quota|rate.?limit/.test(String(errorBody?.error?.code || errorBody?.error?.type || '')) ? 'invalid_request' : response.status === 404 ? 'model_unavailable' : response.status === 429 || /quota|rate.?limit/.test(String(errorBody?.error?.code || errorBody?.error?.type || '')) ? 'quota_exhausted' : 'upstream_unavailable';
          const status = code === 'authentication_failed' ? response.status : code === 'invalid_request' ? 400 : code === 'model_unavailable' ? 404 : code === 'quota_exhausted' ? 429 : 502;
          send(res, status, { error: { code, message: 'AI service request could not be completed.' } }); return;
        }
        const result = await response.json();
        if (!result || !Array.isArray(result.choices)) { send(res, 502, { error: { message: 'AI service returned an invalid response.' } }); return; }
        res.setHeader('x-spark-model', chain[index]);
        if (index) res.setHeader('x-spark-fallback', 'true');
        const safeResult = upstream.key ? JSON.parse(JSON.stringify(result).split(upstream.key).join('[redacted]')) : result;
        send(res, 200, safeResult); return;
      } catch (error) {
        if (index === chain.length - 1) throw error;
      }
    }
    send(res, 502, { error: { message: 'AI service is temporarily unavailable.' } });
  } catch { send(res, 502, { error: { message: 'AI service is temporarily unavailable.' } }); }
  finally { active--; }
});

server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
server.keepAliveTimeout = 5_000;
server.listen(port, '0.0.0.0', () => { console.log(`Spark Code API listening on port ${port}`); });
