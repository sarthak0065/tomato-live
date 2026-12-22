import { z } from 'zod';

export const idSchema = z.uuid().transform((value) => value.toLowerCase());
export const principalSchema = z.object({
  id: idSchema,
  role: z.enum(['customer', 'restaurant', 'rider', 'admin']),
});
export type Principal = z.infer<typeof principalSchema>;
