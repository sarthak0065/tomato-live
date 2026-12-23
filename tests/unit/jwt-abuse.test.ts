import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { jwtVerify, SignJWT } from 'jose';
import { JwtService } from '../../src/auth/jwt.js';

vi.mock('jose', async (importOriginal) => {
  const actual = await importOriginal<typeof import('jose')>();
  return { ...actual, jwtVerify: vi.fn(actual.jwtVerify) };
});

afterEach(() => { vi.clearAllMocks(); vi.useRealTimers(); });
const principal = { id: randomUUID(), role: 'customer' } as const;
const secret = randomBytes(32).toString('hex');
const unauthorized = { statusCode: 401, code: 'UNAUTHENTICATED' };

describe('bounded negative JWT verification cache', () => {
  it('avoids repeated cryptographic verification of the exact bad signature and admits a distinct valid credential', async () => {
    const verifier = new JwtService({ secret, ttlSeconds: 3600 });
    const invalid = await new JwtService({ secret: randomBytes(32).toString('hex'), ttlSeconds: 3600 }).issue(principal);
    for (let i = 0; i < 20; i++) await expect(verifier.verifyAuthorization(`Bearer ${invalid}`)).rejects.toMatchObject(unauthorized);
    expect(jwtVerify).toHaveBeenCalledTimes(1);
    const valid = await verifier.issue(principal);
    expect(await verifier.verifyAuthorization(`Bearer ${valid}`)).toEqual(principal);
    expect(jwtVerify).toHaveBeenCalledTimes(2);
  });

  it('does not permanently cache a temporary future-not-before claim', async () => {
    const verifier = new JwtService({ secret, ttlSeconds: 3600 });
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ role: principal.role }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(principal.id).setIssuer('tomato-live').setAudience('tomato-live-api').setIssuedAt(now)
      .setNotBefore(now + 2).setExpirationTime(now + 3600).sign(new TextEncoder().encode(secret));
    vi.useFakeTimers({ toFake: ['Date'] });
    await expect(verifier.verifyAuthorization(`Bearer ${token}`)).rejects.toMatchObject(unauthorized);
    vi.setSystemTime((now + 3) * 1000);
    expect(await verifier.verifyAuthorization(`Bearer ${token}`)).toEqual(principal);
    expect(jwtVerify).toHaveBeenCalledTimes(2);
  });

  it('skips repeated malformed compact JWT verification and expires negative entries', async () => {
    const verifier = new JwtService({ secret, ttlSeconds: 3600 });
    vi.useFakeTimers({ toFake: ['performance'] });
    for (let i = 0; i < 5; i++) await expect(verifier.verifyAuthorization('Bearer a.b.c')).rejects.toMatchObject(unauthorized);
    expect(jwtVerify).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_001);
    await expect(verifier.verifyAuthorization('Bearer a.b.c')).rejects.toMatchObject(unauthorized);
    expect(jwtVerify).toHaveBeenCalledTimes(2);
  });

  it('evicts the oldest exact reject when its 1024-entry bound is exceeded', async () => {
    const verifier = new JwtService({ secret, ttlSeconds: 3600 });
    for (let i = 0; i < 1025; i++) await expect(verifier.verifyAuthorization(`Bearer a.b.${i.toString(36)}`)).rejects.toMatchObject(unauthorized);
    await expect(verifier.verifyAuthorization(`Bearer a.b.${(1024).toString(36)}`)).rejects.toMatchObject(unauthorized);
    expect(jwtVerify).toHaveBeenCalledTimes(1025);
    const before = vi.mocked(jwtVerify).mock.calls.length;
    await expect(verifier.verifyAuthorization('Bearer a.b.0')).rejects.toMatchObject(unauthorized);
    expect(jwtVerify).toHaveBeenCalledTimes(before + 1);
    const remembered = vi.mocked(jwtVerify).mock.calls.length;
    await expect(verifier.verifyAuthorization('Bearer a.b.0')).rejects.toMatchObject(unauthorized);
    expect(jwtVerify).toHaveBeenCalledTimes(remembered);
  });
});
