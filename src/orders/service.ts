import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { ApiError } from '../app/errors.js';
import { createOrderSchema, idSchema, keySchema, parseInput, principalSchema, statusSchema, type Principal } from './contracts.js';
import { assertLegalTransition, type OrderStatus, type PaymentState } from './state.js';

export type { Principal } from './contracts.js';

export interface OrderResponse {
  id: string;
  status: OrderStatus;
  total: number;
}
export interface CreationResult {
  statusCode: number;
  body: OrderResponse;
}
interface OrderRow {
  id: string;
  customer_id: string;
  restaurant_id: string;
  status: OrderStatus;
  total: string;
  payment_state: PaymentState;
  tracking_sequence: string;
}

const orderColumns = 'id, customer_id, restaurant_id, status, total, payment_state, tracking_sequence';

function response(row: OrderRow): OrderResponse {
  return { id: row.id, status: row.status, total: Number(row.total) };
}

function notFound(): ApiError {
  return new ApiError(404, 'ORDER_NOT_FOUND', 'Order not found');
}

function canAccess(principal: Principal, row: OrderRow, riderId: string | null): boolean {
  return principal.role === 'admin' || (principal.role === 'customer' && principal.id === row.customer_id) ||
    (principal.role === 'restaurant' && principal.id === row.restaurant_id) ||
    (principal.role === 'rider' && principal.id === riderId);
}

function authorizeTransition(principal: Principal, current: OrderStatus, target: OrderStatus): void {
  const allowed =
    (principal.role === 'restaurant' && ['ACCEPTED', 'READY', 'CANCELLED'].includes(target)) ||
    (principal.role === 'rider' && ['PICKED_UP', 'DELIVERED'].includes(target)) ||
    (principal.role === 'admin' && target === 'CANCELLED') ||
    (principal.role === 'customer' && target === 'CANCELLED' && ['PLACED', 'ACCEPTED'].includes(current));
  if (!allowed) throw new ApiError(403, 'FORBIDDEN', 'Role cannot perform this order transition');
}

class AssignmentChanged extends Error {}

async function activeRider(client: PoolClient, orderId: string, lock = false): Promise<string | null> {
  const result = await client.query<{ rider_id: string }>(
    lock ? 'SELECT rider_id FROM assignments WHERE order_id=$1 AND active FOR UPDATE' :
      'SELECT rider_id FROM assignments WHERE order_id=$1 AND active',
    [orderId],
  );
  return result.rows[0]?.rider_id ?? null;
}

async function appendStatusEvent(client: PoolClient, row: OrderRow, riderId: string | null = null, location: { lat: number; lng: number } | null = null) {
  const payload = { order_id: row.id, status: row.status, rider_id: riderId, location, eta_seconds: null };
  await client.query(
    "INSERT INTO tracking_events(order_id,sequence,event_type,payload) VALUES ($1,$2,'status',$3)",
    [row.id, row.tracking_sequence, payload],
  );
}

export class OrderService {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { discard = true; }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  private async authenticate(queryable: Pool | PoolClient, actor: Principal, lockActor = false): Promise<Principal> {
    const principal = principalSchema.safeParse(actor);
    if (!principal.success) throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    const result = await queryable.query<{ role: Principal['role'] }>(
      lockActor ? 'SELECT role FROM actors WHERE id=$1 FOR UPDATE' : 'SELECT role FROM actors WHERE id=$1',
      [principal.data.id],
    );
    if (result.rows[0]?.role !== principal.data.role) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    return principal.data;
  }

  async create(actor: Principal, keyInput: unknown, input: unknown): Promise<CreationResult> {
    const key = parseInput(keySchema, keyInput);
    const data = parseInput(createOrderSchema, input);
    const digest = createHash('sha256').update(JSON.stringify([data.restaurant_id, data.total])).digest('hex');
    return this.transaction(async (client) => {
      // The persisted customer row serializes all creations for this actor, including absent keys.
      const principal = await this.authenticate(client, actor, true);
      if (principal.role !== 'customer') throw new ApiError(403, 'FORBIDDEN', 'Only customers can create orders');
      const existing = await client.query<{ request_digest: string; response_status: number | null; response_body: OrderResponse | null }>(
        'SELECT request_digest,response_status,response_body FROM order_idempotency WHERE actor_id=$1 AND idempotency_key=$2',
        [principal.id, key],
      );
      const saved = existing.rows[0];
      if (saved) {
        if (saved.request_digest !== digest) throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key was used with a different request');
        if (saved.response_status !== 201 || !saved.response_body) throw new Error('Incomplete idempotency record');
        return { statusCode: saved.response_status, body: saved.response_body };
      }

      const restaurant = await client.query("SELECT id FROM actors WHERE id=$1 AND role='restaurant'", [data.restaurant_id]);
      if (!restaurant.rowCount) throw new ApiError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');
      const inserted = await client.query<OrderRow>(
        `INSERT INTO orders(customer_id,restaurant_id,total,tracking_sequence) VALUES ($1,$2,$3,1) RETURNING ${orderColumns}`,
        [principal.id, data.restaurant_id, data.total],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error('Order insert returned no row');
      const body = response(row);
      await client.query(
        'INSERT INTO order_idempotency(actor_id,idempotency_key,request_digest,order_id,response_status,response_body) VALUES ($1,$2,$3,$4,201,$5)',
        [principal.id, key, digest, row.id, body],
      );
      await appendStatusEvent(client, row);
      return { statusCode: 201, body };
    });
  }

  async changeStatus(actor: Principal, idInput: unknown, input: unknown): Promise<OrderResponse> {
    const id = parseInput(idSchema, idInput);
    const { status } = parseInput(statusSchema, input);
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.transaction(async (client) => {
          const principal = await this.authenticate(client, actor);
          // Discover without locking, then enforce rider → order → related rows → jobs.
          const discoveredRider = await activeRider(client, id);
          if (discoveredRider) {
            await client.query('SELECT actor_id FROM riders WHERE actor_id=$1 FOR UPDATE', [discoveredRider]);
          }
          const locked = await client.query<OrderRow>(
            `SELECT ${orderColumns} FROM orders WHERE id=$1 FOR UPDATE`, [id],
          );
          const current = locked.rows[0];
          if (!current) throw notFound();
          const assignedRider = await activeRider(client, id, true);
          // A concurrent assignment or release may have changed the discovered rider.
          // Roll back and retry without ever acquiring a rider lock after the order lock.
          if (assignedRider !== discoveredRider) throw new AssignmentChanged();
          if (!canAccess(principal, current, assignedRider)) throw notFound();
          authorizeTransition(principal, current.status, status);
          assertLegalTransition(current.status, status, current.payment_state);

          const updated = await client.query<OrderRow>(
            `UPDATE orders SET status=$2, tracking_sequence=tracking_sequence+1, updated_at=clock_timestamp()
             WHERE id=$1 RETURNING ${orderColumns}`, [id, status],
          );
          const row = updated.rows[0];
          if (!row) throw new Error('Order update returned no row');

          if (status === 'READY') {
            await client.query(
              "INSERT INTO dispatch_jobs(logical_key,kind,order_id,due_at) VALUES ($1,'DISPATCH',$2,clock_timestamp())",
              [`dispatch:${id}:0`, id],
            );
          }

          const terminal = status === 'CANCELLED' || status === 'DELIVERED';
          if (terminal) {
            await client.query("UPDATE offers SET state='CANCELLED' WHERE order_id=$1 AND state='PENDING'", [id]);
            await client.query('UPDATE assignments SET active=false,released_at=clock_timestamp() WHERE order_id=$1 AND active', [id]);
            // Close queued or leased work and clear the lease token to fence stale workers.
            await client.query(`UPDATE dispatch_jobs SET state='COMPLETED',lease_token=NULL,lease_expires_at=NULL,updated_at=clock_timestamp()
              WHERE order_id=$1 AND state IN ('QUEUED','RUNNING')`, [id]);
          }

          const riderId = terminal ? null : assignedRider;
          const location = riderId ? (await client.query<{ lat: number; lng: number }>(
            'SELECT ST_Y(position::geometry) AS lat,ST_X(position::geometry) AS lng FROM rider_positions WHERE rider_id=$1',
            [riderId],
          )).rows[0] ?? null : null;
          await appendStatusEvent(client, row, riderId, location);
          return response(row);
        });
      } catch (error) {
        const retryable = error instanceof AssignmentChanged ||
          (typeof error === 'object' && error !== null && 'code' in error && ['40P01', '40001'].includes(String(error.code)));
        if (!retryable) throw error;
      }
    }
    throw new ApiError(409, 'ORDER_BUSY', 'Order changed concurrently; retry the request');
  }

  async get(actor: Principal, idInput: unknown): Promise<OrderResponse> {
    const id = parseInput(idSchema, idInput);
    const principal = await this.authenticate(this.pool, actor);
    const result = await this.pool.query<OrderRow>(`
      SELECT orders.id, customer_id, restaurant_id, status, total, payment_state, tracking_sequence
      FROM orders
      LEFT JOIN assignments ON assignments.order_id=orders.id AND assignments.active
      WHERE orders.id=$1 AND (
        $2='admin' OR ($2='customer' AND customer_id=$3) OR
        ($2='restaurant' AND restaurant_id=$3) OR ($2='rider' AND assignments.rider_id=$3)
      )`, [id, principal.role, principal.id]);
    const row = result.rows[0];
    if (!row) throw notFound();
    return response(row);
  }
}
