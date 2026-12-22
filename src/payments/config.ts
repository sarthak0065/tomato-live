import { z } from 'zod';
import { ConfigError } from '../app/config.js';

const secretSchema = z.string().refine((value) => value.trim().length > 0);

export function readPaymentSecret(env: Record<string, string | undefined> = process.env): string {
  const result = secretSchema.safeParse(env.PAYMENT_WEBHOOK_SECRET);
  if (!result.success) throw new ConfigError(['PAYMENT_WEBHOOK_SECRET']);
  return result.data;
}
