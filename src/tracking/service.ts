import type { Pool } from 'pg';
import { ApiError } from '../app/errors.js';
import type { Principal } from '../auth/principal.js';
import { orderReadScopeSql } from '../orders/read-scope.js';
import type { OrderStatus } from '../orders/state.js';
import type { Coordinates } from '../riders/contracts.js';
import { estimateEta } from './eta.js';

export interface TrackingPayload { order_id: string; status: OrderStatus; rider_id: string | null; location: Coordinates | null; eta_seconds: number | null }
export interface TrackingEvent { sequence: string; event_type: 'snapshot' | 'status' | 'assignment' | 'location'; payload: TrackingPayload }
interface SnapshotRow { id: string; status: OrderStatus; sequence: string; earliest: string | null; rider_id: string | null; lat: number | null; lng: number | null; distance: number | null }
const persistedReader = `AND EXISTS(SELECT 1 FROM actors viewer WHERE viewer.id=$3 AND viewer.role=$2)`;
export const pageSize = 100;

export function parseCursor(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^\d{1,19}$/.test(value)) return null;
  const n = BigInt(value);
  return n <= 9223372036854775807n ? n : null;
}

export async function initialTracking(pool: Pool, orderId: string, actor: Principal, cursorHeader: unknown): Promise<{ cursor: bigint; snapshot: TrackingEvent | null }> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const result = await client.query<SnapshotRow>(`SELECT orders.id,orders.status,orders.tracking_sequence::text AS sequence,
      (SELECT min(sequence)::text FROM tracking_events WHERE order_id=orders.id) AS earliest,
      assignments.rider_id,ST_Y(p.position::geometry) AS lat,ST_X(p.position::geometry) AS lng,
      CASE WHEN p.last_seen>clock_timestamp()-interval '60 seconds' THEN ST_Distance(p.position,CASE WHEN orders.status='PICKED_UP' THEN orders.delivery_position ELSE restaurant.pickup_position END) END AS distance
      FROM orders LEFT JOIN assignments ON assignments.order_id=orders.id AND assignments.active
      LEFT JOIN rider_positions p ON p.rider_id=assignments.rider_id JOIN actors restaurant ON restaurant.id=orders.restaurant_id
      WHERE orders.id=$1 AND ${orderReadScopeSql} ${persistedReader}`, [orderId,actor.role,actor.id]);
    const row = result.rows[0];
    if (!row) throw new ApiError(404,'ORDER_NOT_FOUND','Order not found');
    const high = BigInt(row.sequence);
    const cursor = parseCursor(cursorHeader);
    const minimum = row.earliest === null ? high : BigInt(row.earliest)-1n;
    const snapshot: TrackingEvent = { sequence: row.sequence, event_type: 'snapshot', payload: { order_id: row.id, status: row.status, rider_id: row.rider_id,
      location: row.lat !== null && row.lng !== null ? { lat: row.lat, lng: row.lng } : null, eta_seconds: estimateEta(row.status,row.distance) } };
    await client.query('COMMIT');
    return cursor !== null && cursor >= minimum && cursor <= high ? { cursor,snapshot:null } : { cursor:high,snapshot };
  } catch(error) { try { await client.query('ROLLBACK'); } catch { discard=true; } throw error; }
  finally { client.release(discard); }
}

export async function trackingPage(pool: Pool, orderId: string, actor: Principal, cursor: bigint): Promise<TrackingEvent[] | null> {
  // Authorization and ordered page share one MVCC statement.
  const result = await pool.query<{sequence:string|null;event_type:TrackingEvent['event_type']|null;payload:TrackingPayload|null}>(`SELECT e.sequence::text,e.event_type,e.payload
    FROM orders LEFT JOIN assignments ON assignments.order_id=orders.id AND assignments.active
    LEFT JOIN LATERAL (SELECT sequence,event_type,payload FROM tracking_events WHERE order_id=orders.id AND sequence>$4::bigint ORDER BY sequence LIMIT $5) e ON true
    WHERE orders.id=$1 AND ${orderReadScopeSql} ${persistedReader} ORDER BY e.sequence`, [orderId,actor.role,actor.id,cursor.toString(),pageSize]);
  if (!result.rowCount) return null;
  return result.rows.flatMap(row => row.sequence!==null && row.event_type!==null && row.payload!==null ? [{sequence:row.sequence,event_type:row.event_type,payload:row.payload}] : []);
}
