import test from 'node:test';
import assert from 'node:assert/strict';

const {
  classifyProviderError,
  classifyNetworkError,
  executeWithProviderFallback,
} = await import('../dist-electron/core/provider-routing.js');

test('classifyProviderError distinguishes auth, quota, model_unavailable, rate_limit, server, and bad_request', () => {
  const auth = classifyProviderError(401, null, 'FreeLLMAPI', 'claude-opus-4-5');
  assert.equal(auth.kind, 'auth');
  assert.equal(auth.retryable, true);
  assert.match(auth.message, /authentication failed/i);

  const quota = classifyProviderError(402, { error: { code: 'insufficient_quota' } }, 'OpenRouter');
  assert.equal(quota.kind, 'quota');
  assert.equal(quota.retryable, true);

  const missing = classifyProviderError(404, null, 'FreeLLMAPI', 'claude-opus-4-5');
  assert.equal(missing.kind, 'model_unavailable');
  assert.equal(missing.retryable, true);
  assert.match(missing.message, /claude-opus-4-5/);

  const rate = classifyProviderError(429, null, 'FreeLLMAPI');
  assert.equal(rate.kind, 'rate_limit');
  assert.equal(rate.retryable, true);

  const bad = classifyProviderError(400, { error: { message: 'Invalid messages array' } }, 'FreeLLMAPI');
  assert.equal(bad.kind, 'bad_request');
  assert.equal(bad.retryable, false);

  const timeout = classifyNetworkError({ name: 'TimeoutError' }, 'FreeLLMAPI', false, 'http://127.0.0.1:31415/v1');
  assert.equal(timeout.kind, 'timeout');
  assert.equal(timeout.retryable, true);
  assert.match(timeout.message, /127\.0\.0\.1:31415/);

  const dnsErr = classifyNetworkError({ cause: { code: 'ENOTFOUND' } }, 'External provider', false, 'https://api.openai.com');
  assert.equal(dnsErr.kind, 'network');
  assert.match(dnsErr.message, /DNS lookup failed.*ENOTFOUND/);

  const refused = classifyNetworkError({ cause: { code: 'ECONNREFUSED' } }, 'FreeLLMAPI', false, 'http://127.0.0.1:31415/v1');
  assert.match(refused.message, /Connection refused.*ECONNREFUSED/);

  const tlsErr = classifyNetworkError({ cause: { code: 'CERT_HAS_EXPIRED' } }, 'External provider', false, 'https://api.openai.com');
  assert.match(tlsErr.message, /TLS\/SSL error/);
});

test('executeWithProviderFallback falls back from FreeLLM auth failure to OpenRouter and notifies user', async () => {
  const fallbackEvents = [];
  const attempts = [];

  const result = await executeWithProviderFallback({
    candidates: [
      { id: 'openai:claude-opus-4-5', label: 'External (claude-opus-4-5)' },
      { id: 'openai:claude-opus-4-5', label: 'Duplicate' }, // deduplicated
      { id: 'openrouter:anthropic/claude-opus-4-5', label: 'OpenRouter (anthropic/claude-opus-4-5)' },
    ],
    onFallback: (from, to, reason) => fallbackEvents.push({ from: from.id, to: to.id, reason }),
    runCandidate: async (c) => {
      attempts.push(c.id);
      if (c.id === 'openai:claude-opus-4-5') {
        throw classifyProviderError(401, null, 'External provider', 'claude-opus-4-5');
      }
      return { ok: true, provider: c.id };
    },
  });

  assert.deepEqual(attempts, ['openai:claude-opus-4-5', 'openrouter:anthropic/claude-opus-4-5']);
  assert.equal(fallbackEvents.length, 1);
  assert.equal(fallbackEvents[0].to, 'openrouter:anthropic/claude-opus-4-5');
  assert.equal(result.ok, true);
});

test('executeWithProviderFallback reports consolidated error when all providers fail', async () => {
  await assert.rejects(
    () =>
      executeWithProviderFallback({
        candidates: [
          { id: 'freellm', label: 'FreeLLM' },
          { id: 'openrouter:anthropic/claude-opus-4-5', label: 'OpenRouter' },
        ],
        runCandidate: async (c) => {
          throw classifyProviderError(c.id === 'freellm' ? 401 : 429, null, c.label);
        },
      }),
    (err) => {
      assert.match(err.message, /All configured providers failed/);
      assert.match(err.message, /FreeLLM/);
      assert.match(err.message, /OpenRouter/);
      return true;
    },
  );
});
