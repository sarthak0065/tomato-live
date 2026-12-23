import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { ApiError } from '../app/errors.js';
import { zodCompiler } from '../app/validation.js';
import { idSchema, type Principal } from '../auth/principal.js';
import { DispatchService } from './service.js';

export interface DispatchRouteOptions { pool: Pool; authenticate: (request: FastifyRequest) => Principal | Promise<Principal>; radiusMeters: number }
const id = { type: 'string', format: 'uuid' };
const error = { type: 'object', properties: { error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string' }, message: { type: 'string' } } } } };
const errors = { 400: error, 401: error, 403: error, 404: error, 409: error, 429: error, 500: error };

export function registerDispatchRoutes(app: FastifyInstance, options: DispatchRouteOptions): void {
  const service = new DispatchService(options.pool, options.radiusMeters);
  const actors = new WeakMap<FastifyRequest, Principal>();
  const onRequest = async (request: FastifyRequest) => { actors.set(request, await options.authenticate(request)); };
  const principal = (request: FastifyRequest) => {
    const actor = actors.get(request);
    if (!actor) throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    return actor;
  };
  app.get<{ Params: { id: string } }>('/api/riders/:id/offers', {
    onRequest, validatorCompiler: zodCompiler({ params: z.object({ id: idSchema }) }),
    schema: { security: [{ bearerAuth: [] }], params: { type: 'object', required: ['id'], properties: { id } },
      response: { 200: { type: 'object', required: ['offers'], properties: { offers: { type: 'array', items: { type: 'object', required: ['offer_id', 'order_id'], properties: { offer_id: id, order_id: id } } } } }, ...errors } },
  }, async (request) => service.list(principal(request), request.params.id));
  app.post<{ Params: { id: string; offerId: string } }>('/api/riders/:id/offers/:offerId/accept', {
    onRequest, validatorCompiler: zodCompiler({ params: z.object({ id: idSchema, offerId: idSchema }) }),
    schema: { security: [{ bearerAuth: [] }], params: { type: 'object', required: ['id', 'offerId'], properties: { id, offerId: id } },
      response: { 200: { type: 'object', required: ['status'], properties: { status: { type: 'string', const: 'ok' } } }, ...errors } },
  }, async (request) => service.accept(principal(request), request.params.id, request.params.offerId));
}
