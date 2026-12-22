import { z } from 'zod';

const count = z.number().int().min(0).max(500);
export const evalActorsSchema = z.strictObject({
  riders: count,
  restaurants: count,
  customers: count,
  near: z.strictObject({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
  rider_capacity: z.number().int().min(1).max(100),
}).refine((data) => {
  const total = data.riders + data.restaurants + data.customers;
  return total >= 1 && total <= 1000;
});
