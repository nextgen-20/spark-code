// UNIT tests for the connection manager's routing rules.
// No network and no model is involved: the provider implementations are
// recording stubs. These tests prove ROUTING, not model behaviour.
const test = require('node:test');
const assert = require('node:assert/strict');
const cm = require('../dist-electron/core/connection-manager.js');

function registry() {
  const calls = [];
  const reg = cm.createProviderRegistry({
    local: async (route, req) => { calls.push(['local', route.model]); return { via: 'local', model: req.model }; },
    shared: async (route, req) => { calls.push(['shared', route.model, route.provider]); return { via: 'shared' }; },
    personal: async (route) => { calls.push(['personal', route.provider, route.model]); return { via: 'personal' }; },
  });
  return { reg, calls };
}
const req = (model) => ({ messages: [], tools: [], model });

test('[unit] normalizeMode migrates legacy personal+freellm to local', () => {
  assert.equal(cm.normalizeMode({ mode: 'personal', personalProvider: 'freellm' }), 'local');
  assert.equal(cm.normalizeMode({ mode: 'personal', personalProvider: 'gemini' }), 'personal');
  assert.equal(cm.normalizeMode({ mode: 'local' }), 'local');
  assert.equal(cm.normalizeMode({ mode: 'shared' }), 'shared');
  assert.equal(cm.normalizeMode({}), 'shared');
  assert.equal(cm.normalizeMode(undefined), 'shared');
});

test('[unit] local mode routes only to the local provider and strips freellm: prefix', async () => {
  const { reg, calls } = registry();
  const r = await cm.dispatchChat(reg, { mode: 'local' }, req('freellm:llama-3'));
  assert.equal(r.via, 'local');
  assert.deepEqual(calls, [['local', 'llama-3']]);
});

test('[unit] shared mode routes only to the shared provider with the right backend provider', async () => {
  const { reg, calls } = registry();
  await cm.dispatchChat(reg, { mode: 'shared' }, req('groq:llama-3.3'));
  await cm.dispatchChat(reg, { mode: 'shared' }, req('auto'));
  assert.deepEqual(calls.map(c => c[0]), ['shared', 'shared']);
  assert.equal(calls[0][2], 'groq');
  assert.equal(calls[1][2], 'auto');
});

test('[unit] shared mode refuses own-key and local models instead of rerouting', async () => {
  const { reg, calls } = registry();
  for (const m of ['openai:gpt-4o', 'openrouter:x/y', 'freellm:foo', 'custom:bar']) {
    await assert.rejects(cm.dispatchChat(reg, { mode: 'shared' }, req(m)), (e) => e.code === 'wrong_mode');
  }
  assert.deepEqual(calls, [], 'nothing may have been sent anywhere');
});

test('[unit] own-key mode refuses shared-only and freellm models', async () => {
  const { reg, calls } = registry();
  await assert.rejects(cm.dispatchChat(reg, { mode: 'personal', personalProvider: 'gemini' }, req('nvidia:x')), (e) => e.code === 'wrong_mode');
  await assert.rejects(cm.dispatchChat(reg, { mode: 'personal', personalProvider: 'gemini' }, req('freellm:x')), (e) => e.code === 'wrong_mode');
  await cm.dispatchChat(reg, { mode: 'personal', personalProvider: 'groq' }, req('gemini:flash'));
  assert.deepEqual(calls, [['personal', 'gemini', 'gemini:flash']]);
});

test('[unit] SPARQ is reserved: never routable, provider reports unavailable', async () => {
  const { reg, calls } = registry();
  assert.equal(reg.sparq.available, false);
  for (const mode of ['local', 'shared', 'personal']) {
    await assert.rejects(cm.dispatchChat(reg, { mode }, req('sparq:anything')), (e) => e.code === 'provider_unavailable');
  }
  await assert.rejects(reg.sparq.chat(req('x'), {}), /not available/);
  assert.deepEqual(calls, []);
});

test('[unit] invalid model identifiers are rejected before any call', async () => {
  const { reg, calls } = registry();
  for (const bad of ['', '   ', null, undefined, 42, 'a b', '../etc/passwd', 'x'.repeat(300), 'm\nodel', '-lead']) {
    await assert.rejects(cm.dispatchChat(reg, { mode: 'local' }, req(bad)), (e) => e.code === 'invalid_model', String(bad));
  }
  assert.deepEqual(calls, []);
});

test('[unit] a failing route is NOT retried on another route', async () => {
  const calls = [];
  const reg = cm.createProviderRegistry({
    local: async () => { calls.push('local'); throw new Error('offline'); },
    shared: async () => { calls.push('shared'); return {}; },
    personal: async () => { calls.push('personal'); return {}; },
  });
  await assert.rejects(cm.dispatchChat(reg, { mode: 'local' }, req('auto')), /offline/);
  assert.deepEqual(calls, ['local']);
});

test('[unit] sameRouteFallbacks drops every candidate on a different route', () => {
  const fb = ['gemini:a', 'groq:b', 'openai:c', 'freellm:d', 'nvidia:e', 'gemini:a'];
  assert.deepEqual(cm.sameRouteFallbacks('shared', 'gemini:x', fb), ['gemini:a'], 'groq/nvidia are other providers: no silent hop');
  assert.deepEqual(cm.sameRouteFallbacks('personal', 'openai:x', fb, { personalProvider: 'openai' }), ['openai:c']);
  assert.deepEqual(cm.sameRouteFallbacks('shared', 'openai:x', fb), [], 'invalid primary yields none');
  assert.deepEqual(cm.sameRouteFallbacks('local', 'auto', ['llama', 'mistral']), ['llama', 'mistral']);
  assert.deepEqual(cm.sameRouteFallbacks('shared', 'auto', 'nope'), []);
});

test('[unit] modelBelongsToMode filters lists per mode', () => {
  assert.equal(cm.modelBelongsToMode('shared', 'gemini:x'), true);
  assert.equal(cm.modelBelongsToMode('shared', 'openai:x'), false);
  assert.equal(cm.modelBelongsToMode('personal', 'openai:x'), true);
  assert.equal(cm.modelBelongsToMode('personal', 'nvidia:x'), false);
  assert.equal(cm.modelBelongsToMode('shared', 'auto:fast'), false);
  assert.equal(cm.modelBelongsToMode('local', 'auto:fast'), true);
});

test('[unit] mode switch routes subsequent requests to the new mode', async () => {
  const { reg, calls } = registry();
  await cm.dispatchChat(reg, { mode: 'local' }, req('auto'));
  await cm.dispatchChat(reg, { mode: 'shared' }, req('auto'));
  await cm.dispatchChat(reg, { mode: 'local' }, req('auto'));
  assert.deepEqual(calls.map(c => c[0]), ['local', 'shared', 'local']);
});
