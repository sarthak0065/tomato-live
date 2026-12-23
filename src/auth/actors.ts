import type { FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { ApiError } from '../app/errors.js';
import type { ApiRateLimiter } from '../app/rate-limit.js';
import type { JwtService } from './jwt.js';
import { idSchema, principalSchema, type Principal } from './principal.js';

async function findActor(pool: Pool, id: string): Promise<Principal | null> {
  const result = await pool.query('SELECT id,role FROM actors WHERE id=$1', [id]);
  const actor = principalSchema.safeParse(result.rows[0]);
  return actor.success ? actor.data : null;
}

export function createAuthenticationResolver(pool: Pool, jwt: JwtService, rateLimiter?: ApiRateLimiter): (request: FastifyRequest) => Promise<Principal> {
  // SSE reuses the same HTTP request for periodic access revalidation.
  const charged = new WeakSet<FastifyRequest>();
  return async (request) => {
    try {
      const claims = await jwt.verifyAuthorization(request.headers.authorization);
      if (rateLimiter && !charged.has(request)) {
        if (!await rateLimiter.admitActor(claims)) throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
        charged.add(request);
        return claims;
      }
      const actor = await findActor(pool, claims.id);
      if (!actor || actor.role !== claims.role) throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
      return actor;
    } catch (error) {
      if (rateLimiter && !charged.has(request) && error instanceof ApiError && error.statusCode === 401) {
        await rateLimiter.enforce('auth_failure', request.ip);
      }
      throw error;
    }
  };
}

// Operator-only issuance: obtains the role from a persisted actor, never from external input.
export async function issueForActor(pool: Pool, jwt: JwtService, idInput: unknown): Promise<string> {
  const id = idSchema.safeParse(idInput);
  if (!id.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid actor ID');
  const actor = await findActor(pool, id.data);
  if (!actor) throw new ApiError(404, 'ACTOR_NOT_FOUND', 'Actor not found');
  return jwt.issue(actor);
}
