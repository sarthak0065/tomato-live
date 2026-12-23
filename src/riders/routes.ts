import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { ApiError } from '../app/errors.js';
import { zodCompiler } from '../app/validation.js';
import { idSchema, type Principal } from '../auth/principal.js';
import { locationSchema } from './contracts.js';
import { updateRiderLocation } from './service.js';

export interface RiderLocationRouteOptions {
  pool: Pool;
  authenticate: (request: FastifyRequest) => Principal | Promise<Principal>;
}

const paramsSchema = z.object({ id: idSchema });
const errorResponse = {
  type: 'object', required: ['error'],
  properties: { error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string' }, message: { type: 'string' } } } },
};

export function registerRiderLocationRoutes(app: FastifyInstance, options: RiderLocationRouteOptions): void {
  const authenticated = new WeakMap<FastifyRequest, Principal>();
  app.post<{ Params: { id: string } }>('/api/riders/:id/location', {
    onRequest: async (request) => { authenticated.set(request, await options.authenticate(request)); },
    validatorCompiler: zodCompiler({ params: paramsSchema, body: locationSchema }),
    schema: {
      description: 'Update the authenticated rider’s current position. Accepted pings use database time; stale ordering metadata is ignored without refreshing freshness.',
      security: [{ bearerAuth: [] }],
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      body: { type: 'object', additionalProperties: false, required: ['lat', 'lng'], properties: {
        lat: { type: 'number', minimum: -90, maximum: 90 }, lng: { type: 'number', minimum: -180, maximum: 180 },
        sequence: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER }, timestamp: { type: 'string', format: 'date-time' },
      } },
      response: {
        200: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: ['ok', 'ignored'] } } },
        400: errorResponse, 401: errorResponse, 403: errorResponse, 404: errorResponse, 429: errorResponse, 500: errorResponse,
      },
    },
  }, async (request) => {
    const principal = authenticated.get(request);
    if (!principal) throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    const accepted = await updateRiderLocation(options.pool, principal, request.params.id, request.body);
    return { status: accepted ? 'ok' : 'ignored' };
  });
}
