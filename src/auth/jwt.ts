import { SignJWT, jwtVerify } from 'jose';
import { ApiError } from '../app/errors.js';
import { principalSchema, type Principal } from './principal.js';
import { readAuthConfig, type AuthConfig } from './config.js';

const issuer = 'tomato-live';
const audience = 'tomato-live-api';
const algorithm = 'HS256';

export class JwtService {
  private readonly key: Uint8Array;
  private readonly ttlSeconds: number;

  constructor(config: AuthConfig) {
    const validated = readAuthConfig({ JWT_SECRET: config.secret, JWT_TTL_SECONDS: String(config.ttlSeconds) });
    this.key = new TextEncoder().encode(validated.secret);
    this.ttlSeconds = validated.ttlSeconds;
  }

  async issue(principal: Principal): Promise<string> {
    const actor = principalSchema.parse(principal);
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ role: actor.role })
      .setProtectedHeader({ alg: algorithm, typ: 'JWT' })
      .setSubject(actor.id).setIssuer(issuer).setAudience(audience)
      .setIssuedAt(now).setExpirationTime(now + this.ttlSeconds)
      .sign(this.key);
  }

  async verifyAuthorization(header: unknown): Promise<Principal> {
    const token = typeof header === 'string' && header.length <= 4096
      ? /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(header)?.[1]
      : undefined;
    if (!token) throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: [algorithm], typ: 'JWT', issuer, audience,
        requiredClaims: ['sub', 'role', 'iat', 'exp'],
        maxTokenAge: this.ttlSeconds,
      });
      const { iat, exp } = payload;
      if (typeof iat !== 'number' || typeof exp !== 'number' || !Number.isSafeInteger(iat) ||
          !Number.isSafeInteger(exp) || iat < 0 || exp <= iat || exp - iat > this.ttlSeconds) {
        throw new Error('Invalid token lifetime');
      }
      return principalSchema.parse({ id: payload.sub, role: payload.role });
    } catch {
      // Do not disclose verification internals or credentials in errors or logs.
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
  }
}
