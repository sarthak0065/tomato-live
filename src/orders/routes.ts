import type { FastifyInstance, FastifyRequest, FastifySchemaCompiler } from 'fastify';
import type { ZodType } from 'zod';
import { ApiError } from '../app/errors.js';
import { createOrderSchema, headersSchema, paramsSchema, statusSchema } from './contracts.js';
import { type OrderService, type Principal } from './service.js';
import { orderStatuses } from './state.js';

export interface OrderRouteOptions {
  service: OrderService;
  // Supplied only by the eventual verified authentication adapter.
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

const errors = { 400: errorResponse, 401: errorResponse, 403: errorResponse, 404: errorResponse, 409: errorResponse, 500: errorResponse };
const params = { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } };

// Validate the original HTTP input with the same domain schemas rather than allowing
// JSON Schema coercion (e.g. a boolean becoming a numeric total).
function zodCompiler(schemas: Partial<Record<string, ZodType>>): FastifySchemaCompiler<unknown> {
  return ({ httpPart }) => {
    const schema = httpPart ? schemas[httpPart] : undefined;
    if (!schema) throw new Error('Order route is missing its input validator');
    return (value) => {
      const result = schema.safeParse(value);
      return result.success ? { value } : { error: new ApiError(400, 'VALIDATION_ERROR', 'Invalid request') };
    };
  };
}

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
      description: 'Create an order for the authenticated customer. An equivalent retry returns the original creation result.',
      headers: { type: 'object', required: ['idempotency-key'], properties: { 'idempotency-key': { type: 'string', minLength: 1, maxLength: 128 } } },
      body: { type: 'object', additionalProperties: false, required: ['restaurant_id', 'total'], properties: { restaurant_id: { type: 'string', format: 'uuid' }, total: { anyOf: [{ type: 'number' }, { type: 'string' }] } } },
      response: { 201: orderResponse, ...errors },
    },
  }, async (request, reply) => {
    const result = await options.service.create(principal(request), request.headers['idempotency-key'], request.body);
    return reply.code(result.statusCode).send(result.body);
  });

  app.get<{ Params: { id: string } }>('/api/orders/:id', {
    onRequest: authenticate,
    validatorCompiler: zodCompiler({ params: paramsSchema }),
    schema: { description: 'Read an order within the authenticated actor scope.', params, response: { 200: orderResponse, ...errors } },
  }, async (request) => options.service.get(principal(request), request.params.id));

  app.post<{ Params: { id: string } }>('/api/orders/:id/status', {
    onRequest: authenticate,
    validatorCompiler: zodCompiler({ params: paramsSchema, body: statusSchema }),
    schema: {
      description: 'Advance an order through a legal, authorized transition.',
      params,
      body: { type: 'object', additionalProperties: false, required: ['status'], properties: { status: { type: 'string', enum: orderStatuses } } },
      response: { 200: orderResponse, ...errors },
    },
  }, async (request) => options.service.changeStatus(principal(request), request.params.id, request.body));
}
