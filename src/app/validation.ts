import type { FastifySchemaCompiler } from 'fastify';
import type { z, ZodType } from 'zod';
import { ApiError } from './errors.js';

export function parseInput<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid request');
  return result.data;
}

// Validate original HTTP values without JSON Schema coercion or property stripping.
export function zodCompiler(schemas: Partial<Record<string, ZodType>>): FastifySchemaCompiler<unknown> {
  return ({ httpPart }) => {
    const schema = httpPart ? schemas[httpPart] : undefined;
    if (!schema) throw new Error('Route is missing its input validator');
    return (value) => {
      const result = schema.safeParse(value);
      return result.success ? { value } : { error: new ApiError(400, 'VALIDATION_ERROR', 'Invalid request') };
    };
  };
}
