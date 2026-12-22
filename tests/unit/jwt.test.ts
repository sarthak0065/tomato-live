import { randomBytes, randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { readAuthConfig } from '../../src/auth/config.js';
import { JwtService } from '../../src/auth/jwt.js';
import type { Principal } from '../../src/orders/contracts.js';

const secret = randomBytes(32).toString('hex');
const config = { secret, ttlSeconds: 3600 };
const principal = { id: randomUUID(), role: 'customer' } as const;
const unauthorized = { statusCode: 401, code: 'UNAUTHENTICATED' };

async function signed(overrides: Record<string, unknown> = {}, algorithm = 'HS256', signingSecret = secret) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    sub: principal.id, role: principal.role, iss: 'tomato-live', aud: 'tomato-live-api',
    iat: now, exp: now + 3600, ...overrides,
  }).setProtectedHeader({ alg: algorithm, typ: 'JWT' })
    .sign(new TextEncoder().encode(signingSecret));
}

describe('JWT authentication', () => {
  it.each(['customer', 'restaurant', 'rider', 'admin'] as const)('verifies signed %s principal', async (role) => {
    const service = new JwtService(config);
    const actor: Principal = { id: randomUUID(), role };
    const token = await service.issue(actor);
    expect(await service.verifyAuthorization('Bearer ' + token)).toEqual(actor);
  });

  it('accepts only a configured HS256 signed token with matching issuer and audience', async () => {
    const service = new JwtService(config);
    expect(await service.verifyAuthorization('Bearer ' + await signed())).toEqual(principal);
    for (const token of [
      await signed({}, 'HS384'),
      await signed({}, 'HS256', randomBytes(32).toString('hex')),
      await signed({ iss: 'wrong-issuer' }),
      await signed({ aud: 'wrong-audience' }),
      await signed({ role: 'superadmin' }),
      await signed({ sub: 'not-a-uuid' }),
    ]) {
      await expect(service.verifyAuthorization('Bearer ' + token)).rejects.toMatchObject(unauthorized);
    }
  });

  it('rejects missing, malformed and unsigned credentials', async () => {
    const service = new JwtService(config);
    const unsigned = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url') + '.' +
      Buffer.from(JSON.stringify(principal)).toString('base64url') + '.';
    for (const header of [undefined, '', 'Basic abc', 'Bearer abc', 'Bearer ' + unsigned, ['Bearer token']]) {
      await expect(service.verifyAuthorization(header)).rejects.toMatchObject(unauthorized);
    }
  });

  it('rejects expired tokens, missing exp/iat, future issuance and excessive lifetime', async () => {
    const service = new JwtService(config);
    const now = Math.floor(Date.now() / 1000);
    for (const token of [
      await signed({ iat: now - 3600, exp: now - 1 }),
      await signed({ exp: undefined }),
      await signed({ iat: undefined }),
      await signed({ iat: now + 30, exp: now + 500 }),
      await signed({ iat: now, exp: now + 3601 }),
    ]) {
      await expect(service.verifyAuthorization('Bearer ' + token)).rejects.toMatchObject(unauthorized);
    }
  });

  it('rejects a tampered payload or signature', async () => {
    const service = new JwtService(config);
    const token = await service.issue(principal);
    const [header, payload, signature] = token.split('.');
    const changedPayload = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload!, 'base64url').toString()), role: 'admin' })).toString('base64url');
    const changedSignature = (signature![0] === 'A' ? 'B' : 'A') + signature!.slice(1);
    for (const changed of [`${header}.${changedPayload}.${signature}`, `${header}.${payload}.${changedSignature}`]) {
      await expect(service.verifyAuthorization('Bearer ' + changed)).rejects.toMatchObject(unauthorized);
    }
  });
});

describe('authentication configuration', () => {
  it('requires a secret and validates token lifetime without echoing credentials', () => {
    expect(readAuthConfig({ JWT_SECRET: secret })).toEqual(config);
    expect(() => readAuthConfig({})).toThrow(/JWT_SECRET/);
    expect(() => readAuthConfig({ JWT_SECRET: 'short-private-value' })).toThrow(/JWT_SECRET/);
    expect(() => readAuthConfig({ JWT_SECRET: secret, JWT_TTL_SECONDS: '0' })).toThrow(/JWT_TTL_SECONDS/);
    expect(() => readAuthConfig({ JWT_SECRET: secret, JWT_TTL_SECONDS: '86401' })).toThrow(/JWT_TTL_SECONDS/);
    try { readAuthConfig({ JWT_SECRET: 'short-private-value' }); }
    catch (error) { expect(String(error)).not.toContain('short-private-value'); }
  });
});
