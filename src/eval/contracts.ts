import { z } from 'zod';
import { coordinatesSchema } from '../riders/contracts.js';

const count = z.number().int().min(0).max(500);
export const evalActorsSchema = z.strictObject({
  riders: count,
  restaurants: count,
  customers: count,
  near: coordinatesSchema,
  rider_capacity: z.number().int().min(1).max(100),
}).refine((data) => {
  const total = data.riders + data.restaurants + data.customers;
  return total >= 1 && total <= 1000;
});
