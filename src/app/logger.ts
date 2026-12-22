import type { FastifyServerOptions } from 'fastify';
import type { Writable } from 'node:stream';

export function loggerOptions(level: string, stream?: Writable): NonNullable<FastifyServerOptions['logger']> {
  return {
    level,
    ...(stream ? { stream } : {}),
    redact: {
      paths: [
        'authorization', 'cookie', 'token', 'password', 'secret', 'apiKey',
        'access_token', 'refresh_token', 'accessToken', 'refreshToken', 'jwtSecret', 'webhookSecret',
        'body', 'rawBody', 'req.body', 'req.rawBody',
        'databaseUrl', 'DATABASE_URL', 'JWT_SECRET', 'PAYMENT_WEBHOOK_SECRET', 'LLM_API_KEY',
        'headers.authorization', 'headers.cookie', 'headers["x-signature"]',
        'req.headers.authorization', 'req.headers.cookie', 'req.headers["x-signature"]',
        'res.headers["set-cookie"]', 'headers["set-cookie"]',
        '*.token', '*.password', '*.secret', '*.apiKey', '*.access_token', '*.refresh_token',
      ],
      censor: '[REDACTED]',
    },
    serializers: {
      req(request) {
        return { method: request.method, path: request.url?.split('?')[0] };
      },
      res(response) {
        return { statusCode: response.statusCode };
      },
    },
  };
}
