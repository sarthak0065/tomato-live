import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../app/errors.js';
import { idSchema } from '../auth/principal.js';
import { totalSchema } from '../orders/contracts.js';

export const paymentEventSchema = z.strictObject({
  id: z.string().min(1).refine((value) => value.trim().length > 0 && !value.includes('\0')),
  type: z.literal('payment.succeeded'),
  data: z.strictObject({ order_id: idSchema, amount: totalSchema }),
});

export type PaymentEvent = z.output<typeof paymentEventSchema>;

const signaturePattern = /^t=(\d{1,16}),v1=([a-fA-F0-9]{64})$/;
const freshnessSeconds = 300;

export function verifyAndDecodePayment(raw: unknown, signature: unknown, secret: string): unknown {
  if (!Buffer.isBuffer(raw)) throw new ApiError(400, 'INVALID_REQUEST', 'Expected a JSON request body');
  const match = typeof signature === 'string' ? signaturePattern.exec(signature) : null;
  const timestampText = match?.[1];
  const digest = match?.[2];
  if (!timestampText || !digest) throw new ApiError(400, 'INVALID_SIGNATURE', 'Invalid payment signature');

  const expected = createHmac('sha256', secret).update(timestampText).update('.').update(raw).digest();
  if (!timingSafeEqual(expected, Buffer.from(digest, 'hex'))) {
    throw new ApiError(400, 'INVALID_SIGNATURE', 'Invalid payment signature');
  }
  const timestamp = Number(timestampText);
  if (!Number.isSafeInteger(timestamp) || Math.abs(Math.floor(Date.now() / 1000) - timestamp) > freshnessSeconds) {
    throw new ApiError(400, 'STALE_SIGNATURE', 'Payment signature timestamp outside allowed window');
  }

  try {
    // Node 22 exposes each primitive's original JSON token to the reviver. Preserve
    // the amount's decimal digits before IEEE-754 rounding can alter their meaning.
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw),
      (key: string, value: unknown, context?: { source?: string }) => {
        if (key !== 'amount' || typeof value !== 'number') return value;
        if (context?.source === undefined) throw new Error('Missing numeric token');
        return context.source;
      });
  } catch {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid payment request');
  }
}
