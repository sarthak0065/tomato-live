import { z } from 'zod';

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
  DISPATCH_RADIUS_METERS: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive()).default(5000),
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
    dispatchRadiusMeters: value.DISPATCH_RADIUS_METERS,
  };
}

export type Config = ReturnType<typeof readConfig>;
