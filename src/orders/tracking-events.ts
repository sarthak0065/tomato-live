import type { PoolClient } from 'pg';
import type { OrderStatus } from './state.js';
import type { Coordinates } from '../riders/contracts.js';

export interface TrackingOrder {
  id: string;
  status: OrderStatus;
  tracking_sequence: string;
}

// The caller holds the order lock and has reserved its next sequence in the same transaction.
export async function appendTrackingEvent(
  client: PoolClient, order: TrackingOrder, eventType: 'status' | 'location' | 'assignment',
  riderId: string | null = null, location: Coordinates | null = null,
): Promise<void> {
  const payload = { order_id: order.id, status: order.status, rider_id: riderId, location, eta_seconds: null };
  await client.query(
    'INSERT INTO tracking_events(order_id,sequence,event_type,payload) VALUES ($1,$2,$3,$4)',
    [order.id, order.tracking_sequence, eventType, payload],
  );
}
