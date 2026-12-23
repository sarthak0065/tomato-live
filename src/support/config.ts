import { z } from 'zod';

const configSchema = z.object({
  LLM_BASE_URL: z.string().url().refine(value => {
    const url = URL.parse(value);
    return url !== null && !url.username && !url.password && !url.search && !url.hash &&
      (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)));
  }),
  LLM_MODEL: z.string().trim().min(1).max(200),
  LLM_API_KEY: z.string().refine(value => value.trim().length > 0),
  LLM_TIMEOUT_MS: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1000).max(30000)).default(10000),
  LLM_MAX_CONCURRENT: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(1).max(32)).default(4),
});

export function readSupportConfig(env: Record<string,string|undefined> = process.env) {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) return undefined;
  const config = parsed.data;
  return { baseUrl: config.LLM_BASE_URL, model: config.LLM_MODEL, apiKey: config.LLM_API_KEY, timeoutMs: config.LLM_TIMEOUT_MS, maxConcurrent: config.LLM_MAX_CONCURRENT };
}
