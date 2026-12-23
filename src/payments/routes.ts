import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { parseInput, zodCompiler } from '../app/validation.js';
import { readPaymentSecret } from './config.js';
import { paymentEventSchema, verifyAndDecodePayment } from './contracts.js';
import { recordPayment } from './service.js';
import type { ApiRateLimiter } from '../app/rate-limit.js';
import { ApiError } from '../app/errors.js';

export interface PaymentRouteOptions { pool: Pool; secret: string; rateLimiter?: ApiRateLimiter }

const headersSchema = z.object({ 'x-signature': z.string() });
const errorResponse = {
  type: 'object', required: ['error'],
  properties: { error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string' }, message: { type: 'string' } } } },
};

export async function registerPaymentRoutes(app: FastifyInstance, options: PaymentRouteOptions): Promise<void> {
  const secret = readPaymentSecret({ PAYMENT_WEBHOOK_SECRET: options.secret });
  // This parser is scoped to the webhook plugin; other routes retain Fastify's JSON parser.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) => done(null, body));

  app.post('/api/payments/webhook', {
    preValidation: async (request) => {
      // A shared proxy connection cannot mix unverified attempts with verified payments.
      try {
        request.body = verifyAndDecodePayment(request.body, request.headers['x-signature'], secret);
      } catch (error) {
        if (error instanceof ApiError && error.statusCode === 400) await options.rateLimiter?.enforce('webhook_invalid', request.ip);
        throw error;
      }
    },
    validatorCompiler: zodCompiler({ body: paymentEventSchema, headers: headersSchema }),
    schema: {
      description: 'Verify the HMAC over the original body and record a successful payment. Valid replays return 409. Restaurant acceptance is separate.',
      security: [],
      headers: { type: 'object', required: ['x-signature'], properties: { 'x-signature': { type: 'string', description: 't=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + dot + raw body)>' } } },
      body: {
        type: 'object', additionalProperties: false, required: ['id', 'type', 'data'],
        properties: {
          id: { type: 'string', minLength: 1 }, type: { type: 'string', const: 'payment.succeeded' },
          data: { type: 'object', additionalProperties: false, required: ['order_id', 'amount'], properties: {
            order_id: { type: 'string', format: 'uuid' }, amount: { anyOf: [{ type: 'number' }, { type: 'string' }] },
          } },
        },
      },
      response: {
        200: { type: 'object', required: ['status'], properties: { status: { type: 'string', const: 'ok' } } },
        400: errorResponse, 404: errorResponse, 409: errorResponse, 429: errorResponse, 500: errorResponse,
      },
    },
  }, async (request) => {
    await recordPayment(options.pool, parseInput(paymentEventSchema, request.body),
      options.rateLimiter ? { limiter: options.rateLimiter, subject: request.ip } : undefined);
    return { status: 'ok' };
  });
}
