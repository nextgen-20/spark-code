// REGRESSION tests for the "Gemini key saved, chat says Shared AI unavailable" bug.
// MOCK servers stand in for Google and for the Spark Code backend. Credentials are
// fake strings. These prove ROUTING and request shape, not real model output.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const router = require('../dist-electron/core/chat-router.js');

function serve(handler) {
  return new Promise(resolve => {
    const hits = [];
    const server = http.createServer((req, res) => {
      let body = ''; req.on('data', c => (body += c));
      req.on('end', () => { hits.push({ method: req.method, url: req.url, headers: req.headers, body }); handler(req, res, body); });
    });
    server.listen(0, '127.0.0.1', () => resolve({ hits, port: server.address().port, close: () => new Promise(r => server.close(r)) }));
  });
}
const json = (res, status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
const FAKE_KEY = 'AIzaFAKE-TEST-KEY-000000000000';

// Fake Google: native generateContent + OpenAI-compatible endpoint + model list.
function google({ validKey = FAKE_KEY, models = ['gemini-2.5-flash'] } = {}) {
  return (req, res, body) => {
    const key = req.headers['x-goog-api-key'] || String(req.headers.authorization || '').replace(/^Bearer /, '');
    if (key !== validKey) return json(res, 400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } });
    if (req.url === '/v1beta/models') return json(res, 200, { models: models.map(m => ({ name: `models/${m}`, supportedGenerationMethods: ['generateContent'] })) });
    const m = req.url.match(/^\/v1beta\/models\/([^:]+):generateContent$/);
    if (m) return models.includes(m[1]) ? json(res, 200, { candidates: [{ content: { parts: [{ text: 'gemini native reply' }] } }] }) : json(res, 404, { error: { code: 404, message: `models/${m[1]} is not found for API version v1beta`, status: 'NOT_FOUND' } });
    if (req.url === '/v1beta/openai/chat/completions') {
      const p = JSON.parse(body);
      return models.includes(p.model) ? json(res, 200, { choices: [{ index: 0, message: { role: 'assistant', content: 'gemini tool-path reply' }, finish_reason: 'stop' }] }) : json(res, 404, { error: { message: `models/${p.model} is not found` } });
    }
    json(res, 404, { error: { message: 'no such route ' + req.url } });
  };
}

// Fake shared backend that records every contact.
const sharedSpy = () => serve((req, res) => json(res, 503, { error: { code: 'auth_unavailable', message: 'down' } }));

async function setup({ mode = 'personal', googleOpts, saved = { gemini: FAKE_KEY } } = {}) {
  const g = await serve(google(googleOpts));
  const sh = await sharedSpy();
  const prev = process.env.SPARK_CODE_API_URL;
  process.env.SPARK_CODE_API_URL = `http://127.0.0.1:${sh.port}`;
  const cfg = { mode, personalProvider: 'gemini', geminiBaseUrl: `http://127.0.0.1:${g.port}/v1beta`, selectedProvider: 'gemini', fallbackModels: [] };
  const reads = [];
  const env = { credential: async slot => { reads.push(slot); return saved[slot] || ''; }, installationId: async () => '8f0c2b1e-5d3a-4c7e-9a41-2b6d7e9f1a03' };
  const done = async () => { prev === undefined ? delete process.env.SPARK_CODE_API_URL : (process.env.SPARK_CODE_API_URL = prev); await g.close(); await sh.close(); };
  return { cfg, env, g, sh, reads, done };
}
const chat = (cfg, env, model, tools = []) => router.routeChat(cfg, { messages: [{ role: 'user', content: 'hi' }], tools, model }, env);
const TOOLS = [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: {} } } }];

test('[mock] 1. Gemini chat in Own-key mode NEVER contacts the shared backend (plain chat)', async () => {
  const t = await setup();
  try {
    const out = await chat(t.cfg, t.env, 'gemini:gemini-2.5-flash');
    assert.equal(out.choices[0].message.content, 'gemini native reply');
    assert.equal(t.sh.hits.length, 0, 'shared backend (fetchGuestToken) must not be called');
  } finally { await t.done(); }
});

test('[mock] 1b. Gemini AGENT chat (with tools) also never touches the shared backend, and uses the /openai endpoint', async () => {
  const t = await setup();
  try {
    const out = await chat(t.cfg, t.env, 'gemini:gemini-2.5-flash', TOOLS);
    assert.equal(out.choices[0].message.content, 'gemini tool-path reply');
    assert.equal(t.sh.hits.length, 0);
    assert.equal(t.g.hits.at(-1).url, '/v1beta/openai/chat/completions', 'regression: tools path used a non-existent URL');
  } finally { await t.done(); }
});

test('[mock] 2. the saved credential is read from the gemini slot and sent only to Google', async () => {
  const t = await setup();
  try {
    await chat(t.cfg, t.env, 'gemini:gemini-2.5-flash');
    assert.ok(t.reads.includes('gemini'));
    assert.equal(t.g.hits.at(-1).headers['x-goog-api-key'], FAKE_KEY);
    assert.ok(!JSON.stringify(t.sh.hits).includes(FAKE_KEY));
    assert.ok(!t.g.hits.at(-1).body.includes(FAKE_KEY), 'key must not be in the request body');
  } finally { await t.done(); }
});

test('[mock] 3. Shared mode still works when the backend is available', async () => {
  const sh = await serve((req, res) => {
    if (req.url === '/auth/guest') return json(res, 200, { token: 'G', expiresAt: new Date(Date.now() + 3.6e6).toISOString() });
    if (req.url === '/v1/chat/completions') return json(res, 200, { choices: [{ message: { role: 'assistant', content: 'shared reply' } }] });
    json(res, 404, {});
  });
  const prev = process.env.SPARK_CODE_API_URL; process.env.SPARK_CODE_API_URL = `http://127.0.0.1:${sh.port}`;
  try {
    const env = { credential: async () => '', installationId: async () => '8f0c2b1e-5d3a-4c7e-9a41-2b6d7e9f1a04' };
    const out = await chat({ mode: 'shared' }, env, 'gemini:flash');
    assert.equal(out.choices[0].message.content, 'shared reply');
  } finally { prev === undefined ? delete process.env.SPARK_CODE_API_URL : (process.env.SPARK_CODE_API_URL = prev); await sh.close(); }
});

test('[mock] 4. Shared outage does not affect Own-key Gemini; and Shared failure does not silently fall to Gemini', async () => {
  const t = await setup();
  try {
    await assert.rejects(chat({ ...t.cfg, mode: 'shared' }, t.env, 'gemini:gemini-2.5-flash'), /Shared AI service is unavailable/);
    assert.equal(t.g.hits.length, 0, 'Gemini must NOT be used as a silent fallback for Shared');
    const out = await chat(t.cfg, t.env, 'gemini:gemini-2.5-flash');
    assert.equal(out.choices[0].message.content, 'gemini native reply');
  } finally { await t.done(); }
});

test('[mock] 5. Test Connection and chat use the same saved configuration', async () => {
  const t = await setup();
  try {
    const res = await router.testActiveConnection(t.cfg, t.env);
    assert.equal(res.ok, true);
    assert.equal(res.mode, 'personal'); assert.equal(res.provider, 'gemini');
    assert.deepEqual(res.models, ['gemini:gemini-2.5-flash']);
    assert.equal(t.sh.hits.length, 0, 'testing Own key must not contact the shared backend');
    // a model taken from the test result chats successfully with the same cfg
    const out = await chat(t.cfg, t.env, res.models[0]);
    assert.ok(out.choices[0].message.content);
    // Saved mode = shared: the test now reports shared (and fails honestly), never "Gemini connected"
    const sharedRes = await router.testActiveConnection({ ...t.cfg, mode: 'shared' }, t.env);
    assert.equal(sharedRes.mode, 'shared'); assert.equal(sharedRes.ok, false);
  } finally { await t.done(); }
});

test('[mock] 6a. invalid key gives an accurate authentication error', async () => {
  const t = await setup({ saved: { gemini: 'AIzaWRONG-KEY-000000000000' } });
  try {
    await assert.rejects(chat(t.cfg, t.env, 'gemini:gemini-2.5-flash'), (e) => e.kind === 'auth' && /API key/i.test(e.message));
    const res = await router.testActiveConnection(t.cfg, t.env);
    assert.equal(res.ok, false); assert.match(res.message, /authentication failed/i);
  } finally { await t.done(); }
});

test('[mock] 6b. missing key says to add a key, and does not fall back to Shared', async () => {
  const t = await setup({ saved: {} });
  try {
    await assert.rejects(chat(t.cfg, t.env, 'gemini:gemini-2.5-flash'), /Add a .* API key in Settings/);
    assert.equal(t.sh.hits.length, 0);
  } finally { await t.done(); }
});

test('[mock] 6c. unsupported model gives a model-specific error, in both chat paths', async () => {
  const t = await setup();
  try {
    for (const tools of [[], TOOLS]) {
      await assert.rejects(chat(t.cfg, t.env, 'gemini:gemini-4-neon', tools), (e) => e.kind === 'model_unavailable' && /gemini-4-neon/.test(e.message));
    }
    assert.equal(t.sh.hits.length, 0);
  } finally { await t.done(); }
});

test('[mock] 7. a Gemini model is refused in Local mode instead of reaching Gemini or Shared', async () => {
  const t = await setup({ mode: 'local' });
  try {
    t.cfg.localBaseUrl = 'http://127.0.0.1:1/v1';
    await assert.rejects(chat(t.cfg, t.env, 'gemini:gemini-2.5-flash'));
    assert.equal(t.sh.hits.length, 0);
    assert.equal(t.g.hits.length, 0, 'local mode must not call Gemini with the own-key credential');
    assert.ok(!t.reads.includes('gemini'), 'gemini credential must not even be read in local mode');
  } finally { await t.done(); }
});
