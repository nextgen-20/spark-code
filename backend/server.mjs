import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

try {
  const env = await readFile(new URL('./.env', import.meta.url), 'utf8');
  for (const line of env.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (match && !Object.hasOwn(process.env, match[1])) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
  }
} catch {}

const port = Number(process.env.PORT || 8787);
const limitPerMinute = boundedInt(process.env.FREE_REQUESTS_PER_MINUTE, 20, 1, 600);
const maxTokens = boundedInt(process.env.MAX_REQUEST_TOKENS, 8192, 1, 32768);
const maxConcurrent = boundedInt(process.env.MAX_CONCURRENT_REQUESTS, 8, 1, 200);
const maxBody = boundedInt(process.env.MAX_REQUEST_BYTES, 1_000_000, 1024, 10_000_000);
const upstreamTimeout = boundedInt(process.env.UPSTREAM_TIMEOUT_MS, 120_000, 1000, 300_000);
const maxFallbackAttempts = 5;
const buckets = new Map();
let active = 0;
let modelCache = { expiresAt: 0, models: [] };

function boundedInt(value, fallback, min, max) {
  const number = Number(value);
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
}
function send(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  res.end(JSON.stringify(body));
}
function clientAddress(req) {
  const addr = process.env.TRUST_PROXY === '1'
    ? String(req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'] || '').split(',')[0].trim()
    : req.socket.remoteAddress || 'unknown';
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
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBody) throw Object.assign(new Error('too_large'), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Object.assign(new Error('invalid_json'), { status: 400 }); }
}
function providerConfigs() {
  return {
    gemini: {
      key: process.env.GEMINI_API_KEY,
      base: 'https://generativelanguage.googleapis.com/v1beta/openai',
      label: 'Gemini'
    },
    nvidia: {
      key: process.env.NVIDIA_NIM_API_KEY,
      base: 'https://integrate.api.nvidia.com/v1',
      label: 'NVIDIA NIM'
    },
    groq: {
      key: process.env.GROQ_API_KEY,
      base: 'https://api.groq.com/openai/v1',
      label: 'Groq'
    }
  };
}
function providerFromModel(model) {
  const match = /^([a-z]+):(.+)$/.exec(String(model || ''));
  if (match && Object.hasOwn(providerConfigs(), match[1])) return { provider: match[1], model: match[2] };
  return { provider: 'gemini', model: String(model || '') };
}
function providerConfig(provider) {
  const cfg = providerConfigs()[provider];
  if (!cfg?.key) throw Object.assign(new Error('provider_not_configured'), { code: 'provider_not_configured' });
  return cfg;
}
function retryableStatus(status, payload) {
  const code = String(payload?.error?.code || payload?.error?.type || '').toLowerCase();
  const message = String(payload?.error?.message || '').toLowerCase();
  if (status === 408 || status === 409 || status === 429 || status >= 500) return true;
  if (status === 404 && /model|deployment/.test(`${code} ${message}`)) return true;
  return /quota|rate.?limit|temporar|overload|unavailable|timeout/.test(`${code} ${message}`);
}
async function providerModels(provider, cfg) {
  const response = await fetch(`${cfg.base}/models`, {
    headers: { authorization: `Bearer ${cfg.key}` },
    signal: AbortSignal.timeout(20_000)
  });
  if (!response.ok) throw new Error('models_unavailable');
  const result = await response.json();
  const rows = Array.isArray(result?.data) ? result.data : [];
  return rows
    .map(x => typeof x?.id === 'string' ? `${provider}:${x.id}` : '')
    .filter(Boolean);
}
async function availableModels() {
  if (Date.now() < modelCache.expiresAt) return modelCache.models;
  const all = [];
  for (const [provider, cfg] of Object.entries(providerConfigs())) {
    if (!cfg.key) continue;
    try { all.push(...await providerModels(provider, cfg)); } catch {}
  }
  modelCache = { expiresAt: Date.now() + 60_000, models: all };
  return all;
}
function safeResult(result, keys) {
  let json = JSON.stringify(result);
  for (const key of keys) if (key) json = json.split(key).join('[redacted]');
  return JSON.parse(json);
}

const server = createServer(async (req, res) => {
  const route = new URL(req.url || '/', 'http://localhost');
  if (req.headers.origin) {
    send(res, 403, { error: { message: 'Browser-origin requests are not allowed.' } });
    return;
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'cache-control': 'no-store' });
    res.end();
    return;
  }
  if (req.method === 'GET' && route.pathname === '/health') {
    send(res, 200, {
      ok: true,
      providers: Object.fromEntries(Object.entries(providerConfigs()).map(([name, cfg]) => [name, Boolean(cfg.key)]))
    });
    return;
  }
  if (req.method === 'GET' && route.pathname === '/v1/models') {
    if (rateLimited(clientAddress(req))) {
      send(res, 429, { error: { message: 'Too many requests. Try again shortly.' } });
      return;
    }
    const models = await availableModels();
    if (!models.length) {
      send(res, 503, { error: { message: 'No AI providers are configured or available.' } });
      return;
    }
    send(res, 200, {
      object: 'list',
      data: models.map(id => ({
        id,
        object: 'model',
        owned_by: id.split(':')[0]
      }))
    });
    return;
  }
  if (req.method !== 'POST' || route.pathname !== '/v1/chat/completions') {
    send(res, 404, { error: { message: 'Not found.' } });
    return;
  }

  let body;
  try {
    body = await readJson(req);
  } catch (error) {
    send(res, error.status || 400, { error: { message: error.message === 'too_large' ? 'Request is too large.' : 'Invalid request.' } });
    return;
  }
  if (!body || !Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > 100) {
    send(res, 400, { error: { message: 'Invalid request.' } });
    return;
  }

  const ip = clientAddress(req);
  const sessionHeader = typeof req.headers['x-spark-session'] === 'string'
    ? req.headers['x-spark-session'].slice(0, 160)
    : 'anonymous';
  if (rateLimited(ip) || rateLimited(`${ip}:${createHash('sha256').update(sessionHeader).digest('hex')}`)) {
    send(res, 429, { error: { message: 'Too many requests. Try again shortly.' } });
    return;
  }
  if (active >= maxConcurrent) {
    send(res, 429, { error: { message: 'AI service is busy. Try again shortly.' } });
    return;
  }

  const models = await availableModels();
  const primary = typeof body.model === 'string' ? body.model : '';
  const configuredFallbacks = Array.isArray(body.fallback_models)
    ? body.fallback_models.filter(id => typeof id === 'string' && id !== primary && models.includes(id))
    : [];
  const chain = [...new Set([primary, ...configuredFallbacks].filter(id => id && models.includes(id)))]
    .slice(0, maxFallbackAttempts + 1);
  if (!chain.length) {
    send(res, 400, { error: { message: 'Choose a model available from the Spark Code AI service.' } });
    return;
  }

  const payload = {
    messages: body.messages,
    stream: false,
    max_tokens: Number.isFinite(body.max_tokens)
      ? Math.min(Math.max(1, body.max_tokens), maxTokens)
      : maxTokens
  };
  if (Array.isArray(body.tools)) {
    payload.tools = body.tools;
    payload.tool_choice = body.tool_choice || 'auto';
  }

  active++;
  try {
    for (let index = 0; index < chain.length; index++) {
      const parsed = providerFromModel(chain[index]);
      let cfg;
      try { cfg = providerConfig(parsed.provider); }
      catch {
        if (index < chain.length - 1) continue;
        send(res, 503, { error: { code: 'provider_not_configured', message: 'Selected AI provider is not configured.' } });
        return;
      }

      try {
        const response = await fetch(`${cfg.base}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${cfg.key}`
          },
          body: JSON.stringify({ ...payload, model: parsed.model }),
          signal: AbortSignal.timeout(upstreamTimeout)
        });

        if (!response.ok) {
          const errorBody = await response.json().catch(() => null);
          if (index < chain.length - 1 && retryableStatus(response.status, errorBody)) continue;
          const code = response.status === 401 || response.status === 403
            ? 'authentication_failed'
            : response.status === 400 && !/quota|rate.?limit/.test(String(errorBody?.error?.code || errorBody?.error?.type || ''))
              ? 'invalid_request'
              : response.status === 404
                ? 'model_unavailable'
                : response.status === 429 || /quota|rate.?limit/.test(String(errorBody?.error?.code || errorBody?.error?.type || ''))
                  ? 'quota_exhausted'
                  : 'upstream_unavailable';
          const status = code === 'authentication_failed' ? response.status
            : code === 'invalid_request' ? 400
            : code === 'model_unavailable' ? 404
            : code === 'quota_exhausted' ? 429
            : 502;
          send(res, status, { error: { code, message: `${cfg.label} request could not be completed.` } });
          return;
        }

        const result = await response.json();
        if (!result || !Array.isArray(result.choices)) {
          send(res, 502, { error: { message: `${cfg.label} returned an invalid response.` } });
          return;
        }
        res.setHeader('x-spark-provider', parsed.provider);
        res.setHeader('x-spark-model', chain[index]);
        if (index) res.setHeader('x-spark-fallback', 'true');
        send(res, 200, safeResult(result, Object.values(providerConfigs()).map(x => x.key)));
        return;
      } catch (error) {
        if (index === chain.length - 1) {
          send(res, 502, { error: { message: `${cfg.label} is temporarily unavailable.` } });
          return;
        }
      }
    }
    send(res, 502, { error: { message: 'AI service is temporarily unavailable.' } });
  } finally {
    active--;
  }
});

server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
server.keepAliveTimeout = 5_000;
server.listen(port, '0.0.0.0', () => console.log(`Spark Code API listening on port ${port}`));
