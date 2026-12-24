import { z } from 'zod';
import { coordinatesSchema } from '../riders/contracts.js';
export { parseInput } from '../app/validation.js';
import { orderStatuses } from './state.js';
import { idSchema } from '../auth/principal.js';
export { idSchema, principalSchema, type Principal } from '../auth/principal.js';

export const keySchema = z.string().min(1).max(128).regex(/^[\x20-\x7e]+$/).refine((value) => value.trim().length > 0);

// Normalize decimal representations without floating-point rounding before hashing or writing.
export const totalSchema = z.union([z.number(), z.string()]).transform((value, context) => {
  const text = String(value);
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(text)) {
    context.addIssue({ code: 'custom', message: 'Total must be a nonnegative amount with at most two decimal places' });
    return z.NEVER;
  }
  const [whole = '', fraction = ''] = text.split('.');
  return `${whole.replace(/^0+(?=\d)/, '')}.${fraction.padEnd(2, '0')}`;
});

export const createOrderSchema = z.strictObject({
  restaurant_id: idSchema,
  total: totalSchema,
  delivery_location: coordinatesSchema.optional(),
});
export const statusSchema = z.strictObject({ status: z.enum(orderStatuses) });
export const paramsSchema = z.object({ id: idSchema });
export const headersSchema = z.object({ 'idempotency-key': keySchema });
