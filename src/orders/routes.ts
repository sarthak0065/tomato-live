import type { FastifyInstance, FastifyRequest } from 'fastify';
import { zodCompiler } from '../app/validation.js';
import { ApiError } from '../app/errors.js';
import { createOrderSchema, headersSchema, paramsSchema, statusSchema } from './contracts.js';
import { type OrderService, type Principal } from './service.js';
import { orderStatuses } from './state.js';

export interface OrderRouteOptions {
  service: OrderService;
  // Supplied by the verified authentication adapter; omitted only in fail-closed tests.
  authenticate?: (request: FastifyRequest) => Principal | null | Promise<Principal | null>;
}

const orderResponse = {
  type: 'object',
  required: ['id', 'status', 'total'],
  properties: {
    id: { type: 'string', format: 'uuid' },
    status: { type: 'string', enum: orderStatuses },
    total: { type: 'number' },
  },
};

const errorResponse = {
  type: 'object', required: ['error'],
  properties: {
    error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string' }, message: { type: 'string' } } },
  },
};

const errors = { 400: errorResponse, 401: errorResponse, 403: errorResponse, 404: errorResponse, 409: errorResponse, 429: errorResponse, 500: errorResponse };
const params = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } };

export function registerOrderRoutes(app: FastifyInstance, options: OrderRouteOptions): void {
  const authenticated = new WeakMap<FastifyRequest, Principal>();
  const authenticate = async (request: FastifyRequest) => {
    const principal = await options.authenticate?.(request);
    if (!principal) throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    authenticated.set(request, principal);
  };
  const principal = (request: FastifyRequest) => {
    const actor = authenticated.get(request);
    if (!actor) throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    return actor;
  };

  app.post('/api/orders', {
    onRequest: authenticate,
    validatorCompiler: zodCompiler({ headers: headersSchema, body: createOrderSchema }),
    schema: {
      description: 'Create an order for the authenticated customer. An equivalent retry returns the original creation result.', security: [{ bearerAuth: [] }],
      headers: { type: 'object', required: ['idempotency-key'], properties: { 'idempotency-key': { type: 'string', minLength: 1, maxLength: 128 } } },
      body: { type: 'object', additionalProperties: false, required: ['restaurant_id', 'total'], properties: { restaurant_id: { type: 'string', format: 'uuid' }, total: { anyOf: [{ type: 'number' }, { type: 'string' }] },
        delivery_location: {
          type: 'object',
          description: 'Optional delivery destination for post-pickup ETA.',
          additionalProperties: false,
          required: ['lat', 'lng'],
          properties: {
            lat: { type: 'number', minimum: -90, maximum: 90 },
            lng: { type: 'number', minimum: -180, maximum: 180 },
          },
        } } },
      response: { 201: orderResponse, ...errors },
    },
  }, async (request, reply) => {
    const result = await options.service.create(principal(request), request.headers['idempotency-key'], request.body);
    return reply.code(result.statusCode).send(result.body);
  });

  app.get<{ Params: { id: string } }>('/api/orders/:id', {
    onRequest: authenticate,
    validatorCompiler: zodCompiler({ params: paramsSchema }),
    schema: { description: 'Read an order within the authenticated actor scope.', security: [{ bearerAuth: [] }], params, response: { 200: orderResponse, ...errors } },
  }, async (request) => options.service.get(principal(request), request.params.id));

  app.post<{ Params: { id: string } }>('/api/orders/:id/status', {
    onRequest: authenticate,
    validatorCompiler: zodCompiler({ params: paramsSchema, body: statusSchema }),
    schema: {
      description: 'Advance an order through a legal, authorized transition.', security: [{ bearerAuth: [] }],
      params,
      body: { type: 'object', additionalProperties: false, required: ['status'], properties: { status: { type: 'string', enum: orderStatuses } } },
      response: { 200: orderResponse, ...errors },
    },
  }, async (request) => options.service.changeStatus(principal(request), request.params.id, request.body));
}
