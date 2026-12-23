import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { ApiError } from '../app/errors.js';
import { parseInput } from '../app/validation.js';
import { idSchema, principalSchema, type Principal } from '../auth/principal.js';
import { appendTrackingEvent, type TrackingOrder } from '../orders/tracking-events.js';
import { coordinatesSchema, locationSchema, type Coordinates } from './contracts.js';

function riderNotFound(): ApiError {
  return new ApiError(404, 'RIDER_NOT_FOUND', 'Rider not found');
}

export const nearestAvailableRidersSql = `WITH reference AS (
  SELECT ST_SetSRID(ST_MakePoint($1,$2),4326)::geography AS point,clock_timestamp() AS checked_at
)
SELECT r.actor_id AS rider_id,ST_Distance(p.position,reference.point) AS distance_m
FROM reference CROSS JOIN rider_positions p JOIN riders r ON r.actor_id=p.rider_id
WHERE p.last_seen>reference.checked_at-interval '60 seconds'
  AND ST_DWithin(p.position,reference.point,$3)
  AND (SELECT count(*) FROM assignments a WHERE a.rider_id=r.actor_id AND a.active)<r.capacity
ORDER BY distance_m,r.actor_id`;

interface RiderCandidate { rider_id: string; distance_m: number }

// Candidate lookup is advisory. Task 5 must lock and recheck availability before assigning.
export async function findNearestAvailableRiders(pool: Pool | PoolClient, near: Coordinates, radiusMeters: number): Promise<RiderCandidate[]> {
  const { lat, lng } = parseInput(coordinatesSchema, near);
  const radius = parseInput(z.number().nonnegative(), radiusMeters);
  return (await pool.query<RiderCandidate>(nearestAvailableRidersSql, [lng, lat, radius])).rows;
}

export async function updateRiderLocation(pool: Pool, actor: Principal, idInput: unknown, input: unknown): Promise<boolean> {
  const principal = principalSchema.safeParse(actor);
  if (!principal.success) throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
  if (principal.data.role !== 'rider') throw new ApiError(403, 'FORBIDDEN', 'Only riders can update their location');
  const id = parseInput(idSchema, idInput);
  if (principal.data.id !== id) throw riderNotFound();
  const { lat, lng, sequence, timestamp } = parseInput(locationSchema, input);

  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const rider = await client.query('SELECT actor_id FROM riders WHERE actor_id=$1 FOR UPDATE', [id]);
    if (rider.rowCount !== 1) throw riderNotFound();

    // The shared rider lock serializes assignment mutations as well as position writes.
    const activeOrders = await client.query<{ id: string }>(`SELECT o.id FROM orders o
      JOIN assignments a ON a.order_id=o.id WHERE a.rider_id=$1 AND a.active
      ORDER BY o.id FOR UPDATE OF o`, [id]);

    const result = await client.query<Coordinates>(`INSERT INTO rider_positions(rider_id,position,last_seen,client_sequence,client_timestamp)
      VALUES ($1,ST_SetSRID(ST_MakePoint($2,$3),4326)::geography,clock_timestamp(),$4,$5)
      ON CONFLICT (rider_id) DO UPDATE SET position=EXCLUDED.position,last_seen=clock_timestamp(),
        client_sequence=COALESCE(EXCLUDED.client_sequence,rider_positions.client_sequence),
        client_timestamp=COALESCE(EXCLUDED.client_timestamp,rider_positions.client_timestamp)
      WHERE (EXCLUDED.client_sequence IS NULL OR rider_positions.client_sequence IS NULL OR EXCLUDED.client_sequence>rider_positions.client_sequence)
        AND (EXCLUDED.client_timestamp IS NULL OR rider_positions.client_timestamp IS NULL OR EXCLUDED.client_timestamp>rider_positions.client_timestamp)
      RETURNING ST_Y(position::geometry) AS lat,ST_X(position::geometry) AS lng`,
    [id, lng, lat, sequence ?? null, timestamp ?? null]);

    const location = result.rows[0];
    if (location) {
      for (const order of activeOrders.rows) {
        const updated = await client.query<TrackingOrder>(`UPDATE orders SET tracking_sequence=tracking_sequence+1
          WHERE id=$1 RETURNING id,status,tracking_sequence`, [order.id]);
        const row = updated.rows[0];
        if (!row) throw new Error('Assigned order update returned no row');
        await appendTrackingEvent(client, row, 'location', id, location);
      }
    }
    await client.query('COMMIT');
    return location !== undefined;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally { client.release(discard); }
}
