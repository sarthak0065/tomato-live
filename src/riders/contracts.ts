import { z } from 'zod';

export const coordinatesSchema = z.strictObject({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

// Keep the timestamp text intact so PostgreSQL compares fractional seconds exactly.
const timestampSchema = z.iso.datetime({ offset: true }).refine((value) =>
  !value.startsWith('0000-') && !/\.\d{7,}/.test(value) && /(?:Z|[+-](?:0\d|1[0-5]):[0-5]\d)$/.test(value),
);

export const locationSchema = coordinatesSchema.extend({
  sequence: z.number().int().min(0).optional(),
  timestamp: timestampSchema.optional(),
});

export type Coordinates = z.output<typeof coordinatesSchema>;
