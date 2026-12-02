import { createHmac, timingSafeEqual } from 'node:crypto';

const installationPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function validInstallationId(value) {
  return typeof value === 'string' && installationPattern.test(value);
}

export function issueGuestToken(installationId, secret, now = Date.now(), lifetimeMs = 24 * 60 * 60 * 1000) {
  if (!validInstallationId(installationId)) throw new Error('Invalid installation identifier.');
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) throw new Error('Guest token signing is not configured.');
  const payload = Buffer.from(JSON.stringify({ v: 1, installationId: installationId.toLowerCase(), exp: now + lifetimeMs })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return { token: `${payload}.${signature}`, expiresAt: new Date(now + lifetimeMs).toISOString() };
}

export function verifyGuestToken(token, secret, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 1024 || typeof secret !== 'string' || Buffer.byteLength(secret) < 32) return null;
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra !== undefined) return null;
  const expected = createHmac('sha256', secret).update(payload).digest();
  let supplied;
  try { supplied = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (claims.v !== 1 || !validInstallationId(claims.installationId) || !Number.isSafeInteger(claims.exp) || claims.exp <= now) return null;
    return { installationId: claims.installationId.toLowerCase(), expiresAt: claims.exp };
  } catch { return null; }
}
