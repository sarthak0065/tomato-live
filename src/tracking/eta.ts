import type { PoolClient } from 'pg';
import type { OrderStatus } from '../orders/state.js';

const metersPerSecond = 25 / 3.6;

export function estimateEta(status: OrderStatus, pickupDistanceMeters: number | null): number | null {
  if (status === 'DELIVERED') return 0;
  if (status !== 'READY' || pickupDistanceMeters === null || !Number.isFinite(pickupDistanceMeters) || pickupDistanceMeters < 0) return null;
  return Math.ceil(pickupDistanceMeters / metersPerSecond);
}

export async function eventEta(client: PoolClient, orderId: string, status: OrderStatus, riderId: string | null): Promise<number | null> {
  if (status !== 'READY' || !riderId) return estimateEta(status, null);
  const result = await client.query<{ distance: number | null }>(`SELECT ST_Distance(p.position,restaurant.pickup_position) AS distance
    FROM orders o JOIN actors restaurant ON restaurant.id=o.restaurant_id JOIN rider_positions p ON p.rider_id=$2
    WHERE o.id=$1 AND p.last_seen>clock_timestamp()-interval '60 seconds'`, [orderId, riderId]);
  return estimateEta(status, result.rows[0]?.distance ?? null);
}
