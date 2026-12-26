// REAL integration tests. Skipped unless the matching env var points at a real
// server, so a skip is never mistaken for a pass.
//   SPARK_REAL_BACKEND_URL  a running Spark Code backend (backend/server.mjs)
//   FREELLM_TEST_URL        a running FreeLLM server, e.g. http://127.0.0.1:31415/v1
//   FREELLM_TEST_KEY        optional key for that server
//   REAL_CHAT=1             also send one real chat request (needs a configured model)
const test = require('node:test');
const assert = require('node:assert/strict');
const ai = require('../dist-electron/ai-service.js');

const backend = process.env.SPARK_REAL_BACKEND_URL;
const freellm = process.env.FREELLM_TEST_URL;
const creds = (map) => async (slot) => map[slot] || '';
const install = async () => '8f0c2b1e-5d3a-4c7e-9a41-2b6d7e9f1a03';

test('[REAL backend] guest auth + /v1/models against the real backend', { skip: !backend && 'SPARK_REAL_BACKEND_URL not set' }, async () => {
  process.env.SPARK_CODE_API_URL = backend;
  const r = await ai.testConnection({ mode: 'shared' }, creds({}), install);
  assert.equal(r.ok, true, r.message);
  assert.ok(Array.isArray(r.models));
  console.log(`# real backend models: ${JSON.stringify(r.models)} providers: ${JSON.stringify(Object.fromEntries(Object.entries(r.providers || {}).map(([k, v]) => [k, v.state])))}`);
  if (r.models.length === 0) console.log('# NOTE: backend has no configured provider, so no real model response is possible');
});

test('[REAL backend] chat returns a genuine answer or the backend\'s honest error', { skip: !backend && 'SPARK_REAL_BACKEND_URL not set' }, async () => {
  process.env.SPARK_CODE_API_URL = backend;
  const list = await ai.testConnection({ mode: 'shared' }, creds({}), install);
  if (list.models.length === 0) {
    await assert.rejects(ai.sharedChat({ mode: 'shared' }, [{ role: 'user', content: 'Reply with the word pong.' }], [], 'auto', 'auto', creds({}), install), /No enabled provider|unavailable|not configured/i);
    return;
  }
  const out = await ai.sharedChat({ mode: 'shared' }, [{ role: 'user', content: 'Reply with the single word pong.' }], [], 'auto', 'auto', creds({}), install);
  assert.ok(String(out.choices[0].message.content).length > 0);
  console.log(`# REAL MODEL RESPONSE via shared backend: ${JSON.stringify(out.choices[0].message.content).slice(0, 120)}`);
});

test('[REAL FreeLLM] models + chat + streaming against a real local server', { skip: !freellm && 'FREELLM_TEST_URL not set' }, async () => {
  const cfg = { mode: 'local', localBaseUrl: freellm };
  const c = creds({ freellmapi: process.env.FREELLM_TEST_KEY || '' });
  const r = await ai.testConnection(cfg, c);
  assert.equal(r.ok, true, r.message);
  assert.ok(r.models.length > 0, 'FreeLLM reported no models');
  const msgs = [{ role: 'user', content: 'Reply with the single word pong.' }];
  const out = await ai.localChat(cfg, msgs, [], r.models[0], c);
  assert.ok(String(out.choices[0].message.content).length > 0);
  const deltas = [];
  await ai.localChat(cfg, msgs, [], r.models[0], c, undefined, d => deltas.push(d));
  assert.ok(deltas.length > 0);
  console.log(`# REAL MODEL RESPONSE via FreeLLM (${r.models[0]}): ${JSON.stringify(out.choices[0].message.content).slice(0, 120)}`);
});
