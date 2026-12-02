import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { issueGuestToken, validInstallationId, verifyGuestToken } from './guest-auth.mjs';

const secret = '0123456789abcdef0123456789abcdef';

test('validInstallationId accepts UUIDv4 and rejects invalid values', () => {
  assert.equal(validInstallationId(randomUUID()), true);
  assert.equal(validInstallationId('not-a-uuid'), false);
  assert.equal(validInstallationId(''), false);
  assert.equal(validInstallationId(null), false);
});

test('issueGuestToken and verifyGuestToken round-trip and enforce expiry and signature', () => {
  const installationId = randomUUID();
  const now = 1_700_000_000_000;
  const { token, expiresAt } = issueGuestToken(installationId, secret, now, 60_000);
  assert.equal(expiresAt, new Date(now + 60_000).toISOString());

  const verified = verifyGuestToken(token, secret, now + 10_000);
  assert.deepEqual(verified, { installationId: installationId.toLowerCase(), expiresAt: now + 60_000 });

  assert.equal(verifyGuestToken(token, secret, now + 60_000), null);
  assert.equal(verifyGuestToken(`${token}tampered`, secret, now + 10_000), null);
  assert.equal(verifyGuestToken(`${token}.extra`, secret, now + 10_000), null);
  assert.equal(verifyGuestToken(token, 'short-secret', now + 10_000), null);
});
