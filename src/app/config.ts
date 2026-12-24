import { z } from 'zod';
import { defaultApiRateLimits } from './rate-limit.js';

const positiveRequestLimit = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(1_000_000));

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().trim().min(1).regex(/^\S+$/).default('127.0.0.1'),
  PORT: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(65535)).default(3000),
  DATABASE_URL: z.string().url().refine((value) => {
    const url = URL.parse(value);
    return url !== null && ['postgres:', 'postgresql:'].includes(url.protocol) && Boolean(url.hostname && url.pathname.length > 1);
  }),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  ENABLE_EVAL_ACTORS: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  DB_POOL_MAX: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(100)).default(10),
  DISPATCH_WORKER_CONCURRENCY: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(8)).default(1),
  DISPATCH_RADIUS_METERS: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive()).default(5000),
  API_RATE_LIMIT_ACTOR_PER_MINUTE: positiveRequestLimit.default(defaultApiRateLimits.actor),
  API_RATE_LIMIT_AUTH_FAILURE_PER_MINUTE: positiveRequestLimit.default(defaultApiRateLimits.authFailure),
  API_RATE_LIMIT_WEBHOOK_PER_MINUTE: positiveRequestLimit.default(defaultApiRateLimits.webhook),
  API_RATE_LIMIT_WEBHOOK_INVALID_PER_MINUTE: positiveRequestLimit.default(defaultApiRateLimits.webhookInvalid),
});

export class ConfigError extends Error {
  constructor(fields: string[]) {
    super(`Invalid environment configuration: ${fields.join(', ')}`);
    this.name = 'ConfigError';
  }
}

export function readConfig(env: Record<string, string | undefined> = process.env) {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))].sort();
    throw new ConfigError(fields);
  }
  const value = result.data;
  return {
    nodeEnv: value.NODE_ENV,
    host: value.HOST,
    port: value.PORT,
    databaseUrl: value.DATABASE_URL,
    logLevel: value.LOG_LEVEL,
    enableEvalActors: value.ENABLE_EVAL_ACTORS,
    dbPoolMax: value.DB_POOL_MAX,
    dispatchWorkerConcurrency: value.DISPATCH_WORKER_CONCURRENCY,
    dispatchRadiusMeters: value.DISPATCH_RADIUS_METERS,
    rateLimits: { actor: value.API_RATE_LIMIT_ACTOR_PER_MINUTE, authFailure: value.API_RATE_LIMIT_AUTH_FAILURE_PER_MINUTE,
      webhook: value.API_RATE_LIMIT_WEBHOOK_PER_MINUTE, webhookInvalid: value.API_RATE_LIMIT_WEBHOOK_INVALID_PER_MINUTE },
  };
}

export type Config = ReturnType<typeof readConfig>;
