import { z } from 'zod';
import { ConfigError } from '../app/config.js';

const authSchema = z.object({
  JWT_SECRET: z.string().min(32).refine((value) => value.trim().length >= 32),
  JWT_TTL_SECONDS: z.string().regex(/^\d+$/).transform(Number)
    .pipe(z.number().int().min(60).max(86400)).default(3600),
});

export interface AuthConfig { secret: string; ttlSeconds: number }

export function readAuthConfig(env: Record<string, string | undefined> = process.env): AuthConfig {
  const result = authSchema.safeParse(env);
  if (!result.success) {
    throw new ConfigError([...new Set(result.error.issues.map((issue) => String(issue.path[0])))].sort());
  }
  return { secret: result.data.JWT_SECRET, ttlSeconds: result.data.JWT_TTL_SECONDS };
}
