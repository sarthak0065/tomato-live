import Fastify, { type FastifyInstance } from 'fastify';
import swagger from '@fastify/swagger';
import fastifyStatic from '@fastify/static';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import type { Writable } from 'node:stream';
import { ApiError, installErrorHandling } from './errors.js';
import { loggerOptions } from './logger.js';
import { registerOrderRoutes, type OrderRouteOptions } from '../orders/routes.js';
import { registerEvalRoutes, type EvalRouteOptions } from '../eval/routes.js';
import { registerPaymentRoutes, type PaymentRouteOptions } from '../payments/routes.js';
import { registerRiderLocationRoutes, type RiderLocationRouteOptions } from '../riders/routes.js';
import { registerDispatchRoutes, type DispatchRouteOptions } from '../dispatch/routes.js';
import { registerTrackingRoutes, type TrackingRouteOptions } from '../tracking/routes.js';
import { registerSupportRoutes, type SupportRouteOptions } from '../support/routes.js';

interface AppOptions {
  readiness: () => Promise<boolean>;
  frontendRoot?: string;
  logLevel: string;
  logStream?: Writable;
  orders?: OrderRouteOptions;
  evalActors?: EvalRouteOptions;
  payments?: PaymentRouteOptions;
  riderLocations?: RiderLocationRouteOptions;
  dispatch?: DispatchRouteOptions;
  tracking?: TrackingRouteOptions;
  support?: SupportRouteOptions;
}

const statusResponse = (status: string) => ({
  type: 'object',
  required: ['status'],
  properties: { status: { type: 'string', const: status } },
});

export function buildApp(options: AppOptions): FastifyInstance {
  const app = Fastify({ logger: loggerOptions(options.logLevel, options.logStream), bodyLimit: 1024 * 1024, trustProxy: false });
  installErrorHandling(app);
  app.register(swagger, {
    openapi: { openapi: '3.0.3', info: { title: 'Tomato Live API', version: '0.1.0' }, components: { securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } } } },
  });
  app.register(async (routes) => {
    routes.get('/health', {
      schema: { response: { 200: statusResponse('ok') } },
    }, async () => ({ status: 'ok' }));
    routes.get('/ready', {
      schema: { response: { 200: statusResponse('ready') } },
    }, async () => {
      let ready = false;
      try {
        ready = await options.readiness();
      } catch {
        // Dependency errors are intentionally mapped to a safe public message.
      }
      if (!ready) throw new ApiError(503, 'NOT_READY', 'Service is not ready');
      return { status: 'ready' };
    });
    if (options.orders) registerOrderRoutes(routes, options.orders);
    if (options.evalActors) registerEvalRoutes(routes, options.evalActors);
    if (options.payments) routes.register(registerPaymentRoutes, options.payments);
    if (options.riderLocations) registerRiderLocationRoutes(routes, options.riderLocations);
    if (options.dispatch) registerDispatchRoutes(routes, options.dispatch);
    if (options.tracking) registerTrackingRoutes(routes, options.tracking);
    if (options.support) registerSupportRoutes(routes, options.support);
    routes.get('/docs', { schema: { hide: true } }, async () => routes.swagger());
  });
  if (options.frontendRoot) {
    const frontendRoot = options.frontendRoot;

    app.register(async (frontend) => {
      const index = await readFile(
        join(frontendRoot, 'index.html'),
        'utf8',
      );

      frontend.register(fastifyStatic, {
        root: join(frontendRoot, 'assets'),
        prefix: '/assets/',
        index: false,
        redirect: false,
        dotfiles: 'deny',
        schemaHide: true,
        immutable: true,
        maxAge: '1y',
      });

      frontend.get('/', {
        schema: { hide: true },
      }, async (_request, reply) => {
        return reply
          .header('Cache-Control', 'no-cache')
          .type('text/html; charset=utf-8')
          .send(index);
      });
    });
  }

  return app;
}
