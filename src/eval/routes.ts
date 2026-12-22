import type { FastifyInstance } from 'fastify';
import { ApiError } from '../app/errors.js';
import { zodCompiler } from '../app/validation.js';
import { evalActorsSchema } from './contracts.js';
import type { EvalActorService } from './service.js';

export interface EvalRouteOptions { service: EvalActorService; enabled: boolean }
const count = { type: 'integer', minimum: 0, maximum: 500 };
const tokenActor = {
  type: 'object', additionalProperties: false, required: ['id', 'token'],
  properties: { id: { type: 'string', format: 'uuid' }, token: { type: 'string' } },
};
const riderActor = {
  ...tokenActor, required: ['id', 'token', 'capacity'],
  properties: { ...tokenActor.properties, capacity: { type: 'integer' } },
};
const errorResponse = {
  type: 'object', required: ['error'],
  properties: { error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string' }, message: { type: 'string' } } } },
};

export function registerEvalRoutes(app: FastifyInstance, options: EvalRouteOptions): void {
  if (!options.enabled) return;
  app.post('/api/eval/actors', {
    onRequest: async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      // Fastify's default trustProxy=false derives ip from the connection, not client headers.
      if (!await options.service.allowRequest(request.ip)) {
        reply.header('Retry-After', '60');
        throw new ApiError(429, 'RATE_LIMITED', 'Evaluation actor request limit exceeded');
      }
    },
    validatorCompiler: zodCompiler({ body: evalActorsSchema }),
    schema: {
      description: 'Evaluator-only actor creation, enabled by deployment flag; at most 1000 actors in a request.',
      security: [],
      body: {
        type: 'object', additionalProperties: false,
        required: ['riders', 'restaurants', 'customers', 'near', 'rider_capacity'],
        properties: {
          riders: count, restaurants: count, customers: count,
          near: { type: 'object', additionalProperties: false, required: ['lat', 'lng'], properties: { lat: { type: 'number', minimum: -90, maximum: 90 }, lng: { type: 'number', minimum: -180, maximum: 180 } } },
          rider_capacity: { type: 'integer', minimum: 1, maximum: 100 },
        },
      },
      response: {
        200: {
          type: 'object', additionalProperties: false, required: ['riders', 'restaurants', 'customers'],
          properties: {
            riders: { type: 'array', items: riderActor },
            restaurants: { type: 'array', items: tokenActor },
            customers: { type: 'array', items: tokenActor },
          },
        },
        400: errorResponse, 429: errorResponse, 500: errorResponse,
      },
    },
  }, async (request) => options.service.seed(request.body));
}
