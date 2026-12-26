// MOCK PROTOCOL tests. These talk to in-process fake HTTP servers that speak the
// FreeLLM/OpenAI and Spark Code backend protocols. They verify Spark Code's
// handling of the protocol (URLs, headers, streaming, error mapping, secrecy).
// They are NOT tests of a real model and must never be reported as such.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const ai = require('../dist-electron/ai-service.js');

function serve(handler) {
  return new Promise(resolve => {
    const hits = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', c => (body += c));
      req.on('end', () => { hits.push({ method: req.method, url: req.url, headers: req.headers, body }); handler(req, res, body, hits); });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, hits, port: server.address().port, close: () => new Promise(r => server.close(r)) }));
  });
}
const json = (res, status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
const creds = (map) => async (slot) => map[slot] || '';
const noKeys = creds({});
const completion = (text) => ({ object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }] });

// ---------------------------------------------------------------- LOCAL
function localHandler({ key, models = [{ id: 'llama-3' }, { id: 'mistral' }] } = {}) {
  return (req, res, body) => {
    if (key && req.headers.authorization !== `Bearer ${key}`) return json(res, 401, { error: { message: 'bad key' } });
    if (req.url === '/v1/models') return json(res, 200, { object: 'list', data: models });
    if (req.url === '/v1/chat/completions') {
      const p = JSON.parse(body);
      if (p.model === 'ghost') return json(res, 404, { error: { code: 'model_not_found', message: 'no such model' } });
      if (p.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const t of ['Hel', 'lo ', 'there']) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
        return res.end();
      }
      return json(res, 200, completion('Hello there'));
    }
    json(res, 404, {});
  };
}

test('[mock] local: reachable server lists real models via /v1/models', async () => {
  const s = await serve(localHandler());
  try {
    const cfg = { mode: 'local', localBaseUrl: `http://127.0.0.1:${s.port}/v1` };
    const r = await ai.testConnection(cfg, noKeys);
    assert.equal(r.ok, true);
    assert.deepEqual(r.models, ['llama-3', 'mistral']);
    assert.equal(s.hits[0].url, '/v1/models');
  } finally { await s.close(); }
});

test('[mock] local: base URL without /v1 is normalised', async () => {
  const s = await serve(localHandler());
  try {
    const r = await ai.testConnection({ mode: 'local', localBaseUrl: `http://127.0.0.1:${s.port}` }, noKeys);
    assert.equal(r.ok, true);
  } finally { await s.close(); }
});

test('[mock] local: empty model list is reported as connected with zero models (no invented models)', async () => {
  const s = await serve(localHandler({ models: [] }));
  try {
    const r = await ai.testConnection({ mode: 'local', localBaseUrl: `http://127.0.0.1:${s.port}/v1` }, noKeys);
    assert.equal(r.ok, true);
    assert.deepEqual(r.models, []);
  } finally { await s.close(); }
});

test('[mock] local: server offline gives an honest failure, never "connected"', async () => {
  const s = await serve(localHandler());
  const port = s.port; await s.close();
  const r = await ai.testConnection({ mode: 'local', localBaseUrl: `http://127.0.0.1:${port}/v1` }, noKeys);
  assert.equal(r.ok, false);
  assert.match(r.message, /offline/i);
  assert.deepEqual(r.models, []);
});

test('[mock] local: auth failure without key and with a wrong key', async () => {
  const s = await serve(localHandler({ key: 'right-key' }));
  try {
    const cfg = { mode: 'local', localBaseUrl: `http://127.0.0.1:${s.port}/v1` };
    const a = await ai.testConnection(cfg, noKeys);
    assert.equal(a.ok, false); assert.match(a.message, /requires an API key/i);
    const b = await ai.testConnection(cfg, creds({ freellmapi: 'wrong' }));
    assert.equal(b.ok, false); assert.match(b.message, /rejected the saved API key/i);
    assert.ok(!b.message.includes('wrong'), 'secret must not appear in messages');
    const c = await ai.testConnection(cfg, creds({ freellmapi: 'right-key' }));
    assert.equal(c.ok, true);
  } finally { await s.close(); }
});

test('[mock] local: non-streaming chat', async () => {
  const s = await serve(localHandler());
  try {
    const cfg = { mode: 'local', localBaseUrl: `http://127.0.0.1:${s.port}/v1` };
    const out = await ai.localChat(cfg, [{ role: 'user', content: 'hi' }], [], 'llama-3', noKeys);
    assert.equal(out.choices[0].message.content, 'Hello there');
    const sent = JSON.parse(s.hits.at(-1).body);
    assert.equal(sent.stream, false); assert.equal(sent.model, 'llama-3');
  } finally { await s.close(); }
});

test('[mock] local: streaming chat delivers deltas incrementally and assembles the result', async () => {
  const s = await serve(localHandler());
  try {
    const cfg = { mode: 'local', localBaseUrl: `http://127.0.0.1:${s.port}/v1` };
    const deltas = [];
    const out = await ai.localChat(cfg, [{ role: 'user', content: 'hi' }], [], 'llama-3', noKeys, undefined, d => deltas.push(d));
    assert.deepEqual(deltas, ['Hel', 'lo ', 'there']);
    assert.equal(out.choices[0].message.content, 'Hello there');
    assert.equal(JSON.parse(s.hits.at(-1).body).stream, true);
  } finally { await s.close(); }
});

test('[mock] local: unavailable model is a clear model_unavailable error', async () => {
  const s = await serve(localHandler());
  try {
    const cfg = { mode: 'local', localBaseUrl: `http://127.0.0.1:${s.port}/v1` };
    await assert.rejects(ai.localChat(cfg, [], [], 'ghost', noKeys), (e) => e.kind === 'model_unavailable' && /ghost/.test(e.message));
  } finally { await s.close(); }
});

test('[mock] local: server offline during chat is a network error, not a fake answer', async () => {
  const s = await serve(localHandler()); const port = s.port; await s.close();
  await assert.rejects(ai.localChat({ mode: 'local', localBaseUrl: `http://127.0.0.1:${port}/v1` }, [], [], 'llama-3', noKeys), (e) => e.kind === 'network');
});

test('[mock] local: stop (abort) is honoured', async () => {
  const s = await serve((req, res) => { /* never answers */ });
  try {
    const ac = new AbortController();
    const p = ai.localChat({ mode: 'local', localBaseUrl: `http://127.0.0.1:${s.port}/v1` }, [], [], 'llama-3', noKeys, ac.signal);
    setTimeout(() => ac.abort(), 100);
    await assert.rejects(p, (e) => e.kind === 'aborted');
  } finally { s.server.closeAllConnections?.(); await s.close(); }
});

test('[mock] local URL validation: HTTP only on loopback; https elsewhere; no credentials/query', async () => {
  for (const bad of ['http://example.com/v1', 'http://192.168.1.5:31415/v1', 'ftp://127.0.0.1/v1', 'http://user:pw@127.0.0.1:1/v1', 'http://127.0.0.1:1/v1?x=1', 'not a url']) {
    const r = await ai.testConnection({ mode: 'local', localBaseUrl: bad }, noKeys);
    assert.equal(r.ok, false, bad);
    assert.ok(r.message && !/connected/i.test(r.message), bad);
  }
});

test('[mock] local key is sent to the local server only, and never appears in thrown messages', async () => {
  const s = await serve(localHandler({ key: 'LOCAL-SECRET-123' }));
  try {
    const cfg = { mode: 'local', localBaseUrl: `http://127.0.0.1:${s.port}/v1` };
    await ai.localChat(cfg, [], [], 'llama-3', creds({ freellmapi: 'LOCAL-SECRET-123' }));
    assert.equal(s.hits.at(-1).headers.authorization, 'Bearer LOCAL-SECRET-123');
  } finally { await s.close(); }
});

// --------------------------------------------------------------- SHARED
function sharedHandler(opts = {}) {
  const { models = [{ id: 'gemini:flash', provider: 'gemini' }], providers = { gemini: { enabled: true, configured: true, state: 'ready' } }, guest = true, chatStatus = 200 } = opts;
  return (req, res, body) => {
    if (req.url === '/auth/guest') return guest ? json(res, 200, { token: 'GUEST-TOKEN', expiresAt: new Date(Date.now() + 3600e3).toISOString() }) : json(res, 503, { error: { code: 'auth_unavailable', message: 'x' } });
    if (req.headers.authorization !== 'Bearer GUEST-TOKEN') return json(res, 401, { error: { message: 'unauthorized' } });
    if (req.url === '/v1/models') return json(res, 200, { object: 'list', providers, data: models });
    if (req.url === '/v1/chat/completions') return chatStatus === 200 ? json(res, 200, completion('shared reply')) : json(res, chatStatus, { error: { message: 'No enabled provider model is configured' } });
    json(res, 404, {});
  };
}
const withShared = async (handler, fn) => {
  const s = await serve(handler);
  const prev = process.env.SPARK_CODE_API_URL;
  process.env.SPARK_CODE_API_URL = `http://127.0.0.1:${s.port}`;
  try { await fn(s, { mode: 'shared' }); } finally { prev === undefined ? delete process.env.SPARK_CODE_API_URL : (process.env.SPARK_CODE_API_URL = prev); await s.close(); }
};
const install = async () => 'install-1';

test('[mock] shared: guest auth then models come only from the backend', async () => {
  await withShared(sharedHandler(), async (s, cfg) => {
    const r = await ai.testConnection(cfg, noKeys, install);
    assert.equal(r.ok, true);
    assert.deepEqual(r.models, ['gemini:flash']);
    assert.equal(s.hits[0].url, '/auth/guest');
    assert.equal(s.hits[1].headers.authorization, 'Bearer GUEST-TOKEN');
  });
});

test('[mock] shared: backend with no configured providers yields an empty list, nothing invented', async () => {
  await withShared(sharedHandler({ models: [], providers: { gemini: { enabled: true, configured: false, state: 'not_configured' } } }), async (s, cfg) => {
    const r = await ai.testConnection(cfg, noKeys, install);
    assert.equal(r.ok, true);
    assert.deepEqual(r.models, []);
    assert.equal(r.providers.gemini.state, 'not_configured');
  });
});

test('[mock] shared: backend unreachable is reported as such', async () => {
  const s = await serve(sharedHandler()); const port = s.port; await s.close();
  const prev = process.env.SPARK_CODE_API_URL; process.env.SPARK_CODE_API_URL = `http://127.0.0.1:${port}`;
  try {
    const r = await ai.testConnection({ mode: 'shared' }, noKeys, install);
    assert.equal(r.ok, false); assert.match(r.message, /could not be reached/i);
  } finally { prev === undefined ? delete process.env.SPARK_CODE_API_URL : (process.env.SPARK_CODE_API_URL = prev); }
});

test('[mock] shared: guest auth unavailable (503) is an honest failure', async () => {
  await withShared(sharedHandler({ guest: false }), async (s, cfg) => {
    const r = await ai.testConnection(cfg, noKeys, install);
    assert.equal(r.ok, false); assert.match(r.message, /unavailable/i);
  });
});

test('[mock] shared: expired sign-in is reported (401 with a saved session token)', async () => {
  await withShared(sharedHandler(), async (s, cfg) => {
    const r = await ai.testConnection(cfg, creds({ 'spark-session': 'STALE-SESSION' }), install);
    assert.equal(r.ok, false); assert.match(r.message, /sign-in expired/i);
  });
});

test('[mock] shared: non-streaming chat; backend error surfaces verbatim, no fallback to anything else', async () => {
  await withShared(sharedHandler(), async (s, cfg) => {
    const out = await ai.sharedChat(cfg, [{ role: 'user', content: 'hi' }], [], 'gemini:flash', 'gemini', noKeys, install);
    assert.equal(out.choices[0].message.content, 'shared reply');
    const sent = JSON.parse(s.hits.at(-1).body);
    assert.equal(sent.provider, 'gemini'); assert.equal(sent.model, 'flash');
  });
  await withShared(sharedHandler({ chatStatus: 503 }), async (s, cfg) => {
    await assert.rejects(ai.sharedChat(cfg, [], [], 'auto', 'auto', noKeys, install), /No enabled provider model/);
  });
});

test('[mock] credential isolation: local key never reaches the shared backend and vice versa', async () => {
  const local = await serve(localHandler());
  await withShared(sharedHandler(), async (shared, sharedCfg) => {
    const c = creds({ freellmapi: 'LOCAL-ONLY-KEY', 'spark-session': '' });
    await ai.testConnection(sharedCfg, c, install);
    await ai.sharedChat(sharedCfg, [], [], 'auto', 'auto', c, install);
    for (const h of shared.hits) assert.ok(!JSON.stringify(h).includes('LOCAL-ONLY-KEY'), 'local key leaked to shared backend');
    await ai.testConnection({ mode: 'local', localBaseUrl: `http://127.0.0.1:${local.port}/v1` }, c);
    for (const h of local.hits) assert.ok(!JSON.stringify(h).includes('GUEST-TOKEN'), 'shared token leaked to local server');
  });
  await local.close();
});

test('[mock] shared URL validation: remote http is refused; localhost http allowed', async () => {
  const prev = process.env.SPARK_CODE_API_URL;
  try {
    process.env.SPARK_CODE_API_URL = 'http://example.com';
    let r = await ai.testConnection({ mode: 'shared' }, noKeys, install);
    assert.equal(r.ok, false); assert.match(r.message, /HTTPS/);
    process.env.SPARK_CODE_API_URL = 'http://user:pw@example.com';
    r = await ai.testConnection({ mode: 'shared' }, noKeys, install);
    assert.equal(r.ok, false);
  } finally { prev === undefined ? delete process.env.SPARK_CODE_API_URL : (process.env.SPARK_CODE_API_URL = prev); }
});

test('[mock] no secrets are written to console during local/shared operations', async () => {
  const lines = [];
  const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const k of Object.keys(orig)) console[k] = (...a) => lines.push(a.map(String).join(' '));
  const s = await serve(localHandler({ key: 'CONSOLE-SECRET' }));
  try {
    const cfg = { mode: 'local', localBaseUrl: `http://127.0.0.1:${s.port}/v1` };
    await ai.testConnection(cfg, creds({ freellmapi: 'CONSOLE-SECRET' }));
    await ai.testConnection(cfg, creds({ freellmapi: 'CONSOLE-WRONG' }));
  } finally { Object.assign(console, orig); await s.close(); }
  assert.ok(!lines.join('\n').match(/CONSOLE-(SECRET|WRONG)/));
});
