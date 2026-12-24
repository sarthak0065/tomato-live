import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { migrate } from '../../src/db/migrate.js';
import { createPool } from '../../src/db/pool.js';
import { buildApp } from '../../src/app/app.js';
import { OrderService, type Principal } from '../../src/orders/service.js';

let pool: Pool;
let service: OrderService;
let actors: Principal[];
let customer: Principal;
let otherCustomer: Principal;
let restaurant: Principal;
let otherRestaurant: Principal;
let rider: Principal;
let otherRider: Principal;
let admin: Principal;

async function makeActor(role: Principal['role']): Promise<Principal> {
  const actor = { id: randomUUID(), role };
  await pool.query('INSERT INTO actors(id, role) VALUES ($1,$2)', [actor.id, role]);
  actors.push(actor);
  if (role === 'rider') {
    await pool.query('INSERT INTO riders(actor_id,capacity) VALUES ($1,2)', [actor.id]);
  }
  return actor;
}

function payload(total: number | string = 12.5) {
  return { restaurant_id: restaurant.id, total };
}

async function createOrder(key = 'order-key') {
  return (await service.create(customer, key, payload())).body;
}

async function counts() {
  const result = await pool.query<{ orders: number; keys: number }>(
    'SELECT (SELECT count(*)::int FROM orders WHERE customer_id=$1) AS orders, (SELECT count(*)::int FROM order_idempotency WHERE actor_id=$1) AS keys',
    [customer.id],
  );
  return result.rows[0];
}

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is required');
  if (!new URL(url).pathname.endsWith('_test')) throw new Error('Use a dedicated _test database');
  pool = createPool(url, 10);
  await migrate(pool);
  service = new OrderService(pool);
});

beforeEach(async () => {
  actors = [];
  customer = await makeActor('customer');
  otherCustomer = await makeActor('customer');
  restaurant = await makeActor('restaurant');
  otherRestaurant = await makeActor('restaurant');
  rider = await makeActor('rider');
  otherRider = await makeActor('rider');
  admin = await makeActor('admin');
});

afterEach(async () => {
  // Only delete rows owned by the randomly created fixture identities. Committed fixtures
  // are needed because the service uses independent connections and commits transactions.
  if (!actors?.length) return;
  const ids = actors.map((actor) => actor.id);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await client.query<{ id: string }>('SELECT id FROM orders WHERE customer_id = ANY($1::uuid[]) OR restaurant_id = ANY($1::uuid[])', [ids]);
    const orders = result.rows.map((row) => row.id);
    await client.query('DELETE FROM tracking_events WHERE order_id = ANY($1::uuid[])', [orders]);
    await client.query('DELETE FROM dispatch_jobs WHERE order_id = ANY($1::uuid[])', [orders]);
    await client.query('DELETE FROM assignments WHERE order_id = ANY($1::uuid[])', [orders]);
    await client.query('DELETE FROM offers WHERE order_id = ANY($1::uuid[])', [orders]);
    await client.query('DELETE FROM order_idempotency WHERE actor_id = ANY($1::uuid[]) OR order_id = ANY($2::uuid[])', [ids, orders]);
    await client.query("UPDATE orders SET status='CANCELLED', payment_state='UNPAID', paid_event_id=NULL WHERE id = ANY($1::uuid[])", [orders]);
    await client.query('DELETE FROM payment_events WHERE order_id = ANY($1::uuid[])', [orders]);
    await client.query('DELETE FROM orders WHERE id = ANY($1::uuid[])', [orders]);
    await client.query('DELETE FROM rider_positions WHERE rider_id = ANY($1::uuid[])', [ids]);
    await client.query('DELETE FROM riders WHERE actor_id = ANY($1::uuid[])', [ids]);
    await client.query('DELETE FROM actors WHERE id = ANY($1::uuid[])', [ids]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});
afterAll(async () => { await pool?.end(); });

describe('database-backed order creation and authorization', () => {
  it('creates a PLACED order, immutable response and initial tracking event atomically', async () => {
    const result = await service.create(customer, 'order-key', payload());
    expect(result).toEqual({ statusCode: 201, body: { id: expect.any(String), status: 'PLACED', total: 12.5 } });
    expect(await counts()).toEqual({ orders: 1, keys: 1 });
    const row = await pool.query('SELECT customer_id,restaurant_id,payment_state,tracking_sequence::int FROM orders WHERE id=$1', [result.body.id]);
    expect(row.rows[0]).toEqual({ customer_id: customer.id, restaurant_id: restaurant.id, payment_state: 'UNPAID', tracking_sequence: 1 });
    const event = await pool.query('SELECT sequence::int,event_type,payload FROM tracking_events WHERE order_id=$1', [result.body.id]);
    expect(event.rows).toEqual([{ sequence: 1, event_type: 'status', payload: { order_id: result.body.id, status: 'PLACED', rider_id: null, location: null, eta_seconds: null } }]);
  });

  it('returns the original creation response after a state change for an equivalent payload', async () => {
    const original = await service.create(customer, 'same', payload(12.5));
    await pool.query("UPDATE orders SET status='CANCELLED' WHERE id=$1", [original.body.id]);
    const repeated = await service.create(customer, 'same', { total: '12.50', restaurant_id: restaurant.id.toUpperCase() });
    expect(repeated).toEqual(original);
    expect((await service.get(customer, original.body.id)).status).toBe('CANCELLED');
    expect(await counts()).toEqual({ orders: 1, keys: 1 });
  });

  it('rejects a same-key changed payload and retains original state', async () => {
    const original = await service.create(customer, 'same', payload(12.5));
    await expect(service.create(customer, 'same', payload(13))).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_CONFLICT' });
    await expect(service.create(customer, 'same', { ...payload(), restaurant_id: otherRestaurant.id })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(await service.get(customer, original.body.id)).toEqual(original.body);
    expect(await counts()).toEqual({ orders: 1, keys: 1 });
  });

  it('scopes identical keys to authenticated customer identities', async () => {
    const first = await service.create(customer, 'same', payload());
    const second = await service.create(otherCustomer, 'same', payload());
    expect(first.body.id).not.toBe(second.body.id);
    expect(await counts()).toEqual({ orders: 1, keys: 1 });
  });

  it('serializes concurrent requests using separate pooled connections', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => service.create(customer, 'race', payload())));
    expect(new Set(results.map((result) => result.body.id)).size).toBe(1);
    expect(results.every((result) => result.statusCode === 201)).toBe(true);
    expect(await counts()).toEqual({ orders: 1, keys: 1 });
    const events = await pool.query('SELECT count(*)::int AS count FROM tracking_events WHERE order_id=$1', [results[0]?.body.id]);
    expect(events.rows[0]?.count).toBe(1);
  });

  it('commits one of two concurrent conflicting payloads and rejects the other', async () => {
    const results = await Promise.allSettled([
      service.create(customer, 'conflict-race', payload(10)),
      service.create(customer, 'conflict-race', payload(20)),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.reason).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(await counts()).toEqual({ orders: 1, keys: 1 });
  });

  it('rejects missing keys, invalid totals, unknown fields and non-restaurant references', async () => {
    for (const key of [undefined, '', ' ', 'x'.repeat(129), 'key\u0000', 'key\r\n']) {
      await expect(service.create(customer, key, payload())).rejects.toMatchObject({ statusCode: 400 });
    }
    for (const invalid of [payload(-1), payload(1.001), payload('1000000000000.00'), payload('NaN'), { ...payload(), customer_id: otherCustomer.id }, { ...payload(), total: true }]) {
      await expect(service.create(customer, 'invalid', invalid)).rejects.toMatchObject({ statusCode: 400 });
    }
    await expect(service.create(customer, 'invalid', { ...payload(), restaurant_id: rider.id })).rejects.toMatchObject({ statusCode: 404 });
    expect(await counts()).toEqual({ orders: 0, keys: 0 });
  });

  it('rejects noncustomers, unknown principals and role spoofing at the service boundary', async () => {
    for (const actor of [restaurant, rider, admin]) {
      await expect(service.create(actor, 'key', payload())).rejects.toMatchObject({ statusCode: 403 });
    }
    await expect(service.create({ id: randomUUID(), role: 'customer' }, 'key', payload())).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.create({ id: restaurant.id, role: 'customer' }, 'key', payload())).rejects.toMatchObject({ statusCode: 401 });
    expect(await counts()).toEqual({ orders: 0, keys: 0 });
  });

  it('exposes order data only to owners, associated restaurant, assigned rider or admin', async () => {
    const order = await createOrder();
    expect(await service.get(customer, order.id)).toEqual(order);
    expect(await service.get(restaurant, order.id)).toEqual(order);
    expect(await service.get(admin, order.id)).toEqual(order);
    for (const actor of [otherCustomer, otherRestaurant, rider, otherRider]) {
      await expect(service.get(actor, order.id)).rejects.toMatchObject({ statusCode: 404 });
    }
    await expect(service.get(admin, randomUUID())).rejects.toMatchObject({ statusCode: 404 });
  });
});

async function markPaid(id: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM orders WHERE id=$1 FOR UPDATE', [id]);
    const event = 'fixture-' + randomUUID();
    await client.query('INSERT INTO payment_events(provider_event_id,order_id,verified_at,amount) SELECT $1,id,clock_timestamp(),total FROM orders WHERE id=$2', [event, id]);
    await client.query("UPDATE orders SET payment_state='PAID',paid_event_id=$1 WHERE id=$2", [event, id]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
async function accepted() {
  const order = await createOrder();
  await markPaid(order.id);
  await service.changeStatus(restaurant, order.id, { status: 'ACCEPTED' });
  return order.id;
}
async function ready() {
  const id = await accepted();
  await service.changeStatus(restaurant, id, { status: 'READY' });
  return id;
}
async function orderState(id: string) {
  const result = await pool.query('SELECT status,tracking_sequence::int FROM orders WHERE id=$1', [id]);
  return result.rows[0];
}
async function events(id: string) {
  const result = await pool.query("SELECT sequence::int, payload->>'status' AS status FROM tracking_events WHERE order_id=$1 ORDER BY sequence", [id]);
  return result.rows;
}
async function jobs(id: string) {
  const result = await pool.query('SELECT logical_key,kind,state,lease_token,lease_expires_at FROM dispatch_jobs WHERE order_id=$1 ORDER BY logical_key', [id]);
  return result.rows;
}
async function assign(id: string) {
  await pool.query('INSERT INTO assignments(order_id,rider_id) VALUES ($1,$2)', [id, rider.id]);
}

describe('transactional order status changes', () => {
  it('rejects unpaid acceptance and illegal jumps without mutating order, events or jobs', async () => {
    const order = await createOrder();
    await expect(service.changeStatus(restaurant, order.id, { status: 'ACCEPTED' })).rejects.toMatchObject({ code: 'PAYMENT_REQUIRED' });
    await expect(service.changeStatus(restaurant, order.id, { status: 'READY' })).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' });
    expect(await orderState(order.id)).toEqual({ status: 'PLACED', tracking_sequence: 1 });
    expect(await events(order.id)).toEqual([{ sequence: 1, status: 'PLACED' }]);
    expect(await jobs(order.id)).toEqual([]);
  });

  it('verifies owner and role before changing statuses', async () => {
    const order = await createOrder();
    await markPaid(order.id);
    for (const actor of [otherRestaurant, otherCustomer, rider]) {
      await expect(service.changeStatus(actor, order.id, { status: 'ACCEPTED' })).rejects.toMatchObject({ statusCode: 404 });
    }
    for (const actor of [customer, admin]) {
      await expect(service.changeStatus(actor, order.id, { status: 'ACCEPTED' })).rejects.toMatchObject({ statusCode: 403 });
    }
    await expect(service.changeStatus(restaurant, order.id, { status: 'UNKNOWN' })).rejects.toMatchObject({ statusCode: 400 });
    expect(await orderState(order.id)).toEqual({ status: 'PLACED', tracking_sequence: 1 });
  });

  it('advances the legal path, enqueues READY exactly once and releases delivered assignment', async () => {
    const id = await ready();
    expect(await jobs(id)).toEqual([{ logical_key: `dispatch:${id}:0`, kind: 'DISPATCH', state: 'QUEUED', lease_token: null, lease_expires_at: null }]);
    await expect(service.changeStatus(restaurant, id, { status: 'READY' })).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' });
    await expect(service.changeStatus(rider, id, { status: 'PICKED_UP' })).rejects.toMatchObject({ statusCode: 404 });
    await assign(id);
    await pool.query('INSERT INTO rider_positions(rider_id,position) VALUES ($1,ST_SetSRID(ST_MakePoint(77.2,28.6),4326)::geography)', [rider.id]);
    expect((await service.get(rider, id)).status).toBe('READY');
    await expect(service.changeStatus(otherRider, id, { status: 'PICKED_UP' })).rejects.toMatchObject({ statusCode: 404 });
    await expect(service.changeStatus(restaurant, id, { status: 'PICKED_UP' })).rejects.toMatchObject({ statusCode: 403 });
    expect((await service.changeStatus(rider, id, { status: 'PICKED_UP' })).status).toBe('PICKED_UP');
    const location = await pool.query('SELECT payload FROM tracking_events WHERE order_id=$1 AND sequence=4', [id]);
    expect(location.rows[0]?.payload).toMatchObject({ rider_id: rider.id, location: { lat: 28.6, lng: 77.2 }, eta_seconds: null });
    expect((await service.changeStatus(rider, id, { status: 'DELIVERED' })).status).toBe('DELIVERED');
    const assignment = await pool.query('SELECT active,released_at IS NOT NULL AS released FROM assignments WHERE order_id=$1', [id]);
    expect(assignment.rows).toEqual([{ active: false, released: true }]);
    expect(await events(id)).toEqual([
      { sequence: 1, status: 'PLACED' }, { sequence: 2, status: 'ACCEPTED' },
      { sequence: 3, status: 'READY' }, { sequence: 4, status: 'PICKED_UP' },
      { sequence: 5, status: 'DELIVERED' },
    ]);
    expect(await jobs(id)).toHaveLength(1);
    expect((await jobs(id))[0]?.state).toBe('COMPLETED');
  });

  it('serializes parallel READY requests, creating one job and one READY event', async () => {
    const id = await accepted();
    const outcomes = await Promise.allSettled([
      service.changeStatus(restaurant, id, { status: 'READY' }),
      service.changeStatus(restaurant, id, { status: 'READY' }),
    ]);
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.find((result) => result.status === 'rejected')?.reason).toMatchObject({ code: 'ILLEGAL_TRANSITION' });
    expect(await orderState(id)).toEqual({ status: 'READY', tracking_sequence: 3 });
    expect(await jobs(id)).toHaveLength(1);
    expect((await events(id)).filter((event) => event.status === 'READY')).toHaveLength(1);
  });

  it('allows owned customer cancellation before READY and admin cancellation before pickup', async () => {
    const placed = await createOrder();
    await expect(service.changeStatus(otherCustomer, placed.id, { status: 'CANCELLED' })).rejects.toMatchObject({ statusCode: 404 });
    expect((await service.changeStatus(customer, placed.id, { status: 'CANCELLED' })).status).toBe('CANCELLED');
    const paid = (await service.create(customer, 'another', payload())).body;
    await markPaid(paid.id);
    await service.changeStatus(restaurant, paid.id, { status: 'ACCEPTED' });
    expect((await service.changeStatus(customer, paid.id, { status: 'CANCELLED' })).status).toBe('CANCELLED');
    expect((await pool.query('SELECT payment_state FROM orders WHERE id=$1', [paid.id])).rows[0]?.payment_state).toBe('PAID');
    const adminOrder = (await service.create(customer, 'admin', payload())).body;
    expect((await service.changeStatus(admin, adminOrder.id, { status: 'CANCELLED' })).status).toBe('CANCELLED');
  });

  it('cancels READY only via authorized restaurant/admin and invalidates pending offers and leased jobs', async () => {
    const id = await ready();
    await expect(service.changeStatus(customer, id, { status: 'CANCELLED' })).rejects.toMatchObject({ statusCode: 403 });
    const offer = await pool.query<{ id: string }>("INSERT INTO offers(order_id,rider_id,expires_at) VALUES ($1,$2,clock_timestamp()+interval '30 seconds') RETURNING id", [id, rider.id]);
    await pool.query("INSERT INTO dispatch_jobs(logical_key,kind,order_id,offer_id,due_at,state,lease_token,lease_expires_at) VALUES ($1,'EXPIRE_OFFER',$2,$3,clock_timestamp(),'RUNNING',$4,clock_timestamp()+interval '30 seconds')", ['expiry-' + id, id, offer.rows[0]?.id, randomUUID()]);
    expect((await service.changeStatus(restaurant, id, { status: 'CANCELLED' })).status).toBe('CANCELLED');
    expect((await pool.query('SELECT state FROM offers WHERE order_id=$1', [id])).rows).toEqual([{ state: 'CANCELLED' }]);
    expect((await jobs(id)).every((job) => job.state === 'COMPLETED' && job.lease_token === null && job.lease_expires_at === null)).toBe(true);
    expect(await orderState(id)).toEqual({ status: 'CANCELLED', tracking_sequence: 4 });
  });

  it('releases active assignment on cancellation and rejects repeat cancellation', async () => {
    const id = await ready();
    await assign(id);
    expect((await service.changeStatus(admin, id, { status: 'CANCELLED' })).status).toBe('CANCELLED');
    expect((await pool.query('SELECT active,released_at IS NOT NULL AS released FROM assignments WHERE order_id=$1', [id])).rows).toEqual([{ active: false, released: true }]);
    await expect(service.changeStatus(admin, id, { status: 'CANCELLED' })).rejects.toMatchObject({ code: 'ILLEGAL_TRANSITION' });
    await expect(service.get(rider, id)).rejects.toMatchObject({ statusCode: 404 });
    expect((await events(id)).filter((event) => event.status === 'CANCELLED')).toHaveLength(1);
  });

  it('serializes competing pickup and cancellation, with consistent active assignment state', async () => {
    const id = await ready();
    await assign(id);
    const outcomes = await Promise.allSettled([
      service.changeStatus(restaurant, id, { status: 'CANCELLED' }),
      service.changeStatus(rider, id, { status: 'PICKED_UP' }),
    ]);
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const status = (await orderState(id)).status;
    expect(['CANCELLED', 'PICKED_UP']).toContain(status);
    const assignment = await pool.query('SELECT active FROM assignments WHERE order_id=$1', [id]);
    expect(assignment.rows[0]?.active).toBe(status === 'PICKED_UP');
    expect((await events(id))).toHaveLength(4);
  });

  it('rolls back READY and dispatch work when a tracking event insert fails', async () => {
    const id = await accepted();
    await pool.query("INSERT INTO tracking_events(order_id,sequence,event_type,payload) VALUES ($1,3,'status','{}')", [id]);
    await expect(service.changeStatus(restaurant, id, { status: 'READY' })).rejects.toMatchObject({ code: '23505' });
    expect(await orderState(id)).toEqual({ status: 'ACCEPTED', tracking_sequence: 2 });
    expect(await jobs(id)).toEqual([]);
    expect((await events(id)).filter((event) => event.status === 'READY')).toHaveLength(0);
  });

  it('rolls back status and new tracking event if dispatch job insertion fails', async () => {
    const id = await accepted();
    await pool.query("INSERT INTO dispatch_jobs(logical_key,kind,order_id,due_at) VALUES ($1,'DISPATCH',$2,clock_timestamp())", [`dispatch:${id}:0`, id]);
    await expect(service.changeStatus(restaurant, id, { status: 'READY' })).rejects.toMatchObject({ code: '23505' });
    expect(await orderState(id)).toEqual({ status: 'ACCEPTED', tracking_sequence: 2 });
    expect(await events(id)).toEqual([{ sequence: 1, status: 'PLACED' }, { sequence: 2, status: 'ACCEPTED' }]);
    expect(await jobs(id)).toHaveLength(1);
  });
});

describe('Task 2 HTTP contract with explicit test authentication', () => {
  it('fails closed when no trusted authentication resolver is configured', async () => {
    const app = buildApp({ readiness: async () => true, logLevel: 'silent', orders: { service } });
    try {
      const fakeHeaders = { 'idempotency-key': 'unauthenticated', authorization: 'Bearer invalid-fixture', 'x-actor-id': customer.id, 'x-role': 'customer' };
      const created = await app.inject({ method: 'POST', url: '/api/orders', headers: fakeHeaders, payload: payload() });
      const read = await app.inject({ method: 'GET', url: '/api/orders/' + randomUUID(), headers: fakeHeaders });
      const status = await app.inject({ method: 'POST', url: '/api/orders/' + randomUUID() + '/status', headers: fakeHeaders, payload: { status: 'READY' } });
      for (const result of [created, read, status]) {
        expect(result.statusCode).toBe(401);
        expect(result.json()).toEqual({ error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } });
      }
      expect(await counts()).toEqual({ orders: 0, keys: 0 });
    } finally { await app.close(); }
  });

  it('preserves the endpoint paths, original 201 result and response fields', async () => {
    const app = buildApp({ readiness: async () => true, logLevel: 'silent', orders: { service, authenticate: () => customer } });
    try {
      const headers = { 'Idempotency-Key': 'http-key' };
      const created = await app.inject({ method: 'POST', url: '/api/orders', headers, payload: payload() });
      expect(created.statusCode).toBe(201);
      const body = created.json() as { id: string; status: string; total: number };
      expect(body).toEqual({ id: expect.any(String), status: 'PLACED', total: 12.5 });
      const repeated = await app.inject({ method: 'POST', url: '/api/orders', headers, payload: payload('12.50') });
      expect(repeated.statusCode).toBe(201);
      expect(repeated.json()).toEqual(body);
      const conflict = await app.inject({ method: 'POST', url: '/api/orders', headers, payload: payload(99) });
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json()).toMatchObject({ error: { code: 'IDEMPOTENCY_CONFLICT' } });
      expect((await app.inject({ method: 'GET', url: '/api/orders/' + body.id })).json()).toEqual(body);
      const forbidden = await app.inject({ method: 'POST', url: '/api/orders/' + body.id + '/status', payload: { status: 'ACCEPTED' } });
      expect(forbidden.statusCode).toBe(403);
      const cancelled = await app.inject({ method: 'POST', url: '/api/orders/' + body.id + '/status', payload: { status: 'CANCELLED' } });
      expect(cancelled.statusCode).toBe(200);
      expect(cancelled.json()).toEqual({ ...body, status: 'CANCELLED' });
      const docs = (await app.inject({ method: 'GET', url: '/docs' })).json();
      expect(docs.paths).toMatchObject({ '/api/orders': { post: {} }, '/api/orders/{id}': { get: {} }, '/api/orders/{id}/status': { post: {} } });
    } finally { await app.close(); }
  });

  it('rejects missing headers, unknown fields and boolean totals without coercion', async () => {
    const app = buildApp({ readiness: async () => true, logLevel: 'silent', orders: { service, authenticate: () => customer } });
    try {
      const noKey = await app.inject({ method: 'POST', url: '/api/orders', payload: payload() });
      const invalid = await app.inject({ method: 'POST', url: '/api/orders', headers: { 'Idempotency-Key': 'invalid' }, payload: { ...payload(), total: true } });
      const extra = await app.inject({ method: 'POST', url: '/api/orders', headers: { 'Idempotency-Key': 'invalid' }, payload: { ...payload(), customer_id: otherCustomer.id } });
      for (const result of [noKey, invalid, extra]) {
        expect(result.statusCode).toBe(400);
        expect(result.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
      }
      expect(await counts()).toEqual({ orders: 0, keys: 0 });
    } finally { await app.close(); }
  });

  it('uses real persisted payment state and only the restaurant owner can accept', async () => {
    const order = await createOrder();
    const owner = buildApp({ readiness: async () => true, logLevel: 'silent', orders: { service, authenticate: () => restaurant } });
    const foreign = buildApp({ readiness: async () => true, logLevel: 'silent', orders: { service, authenticate: () => otherRestaurant } });
    try {
      const url = '/api/orders/' + order.id + '/status';
      const unpublished = await owner.inject({ method: 'POST', url, payload: { status: 'ACCEPTED' } });
      expect(unpublished.statusCode).toBe(409);
      expect(unpublished.json()).toMatchObject({ error: { code: 'PAYMENT_REQUIRED' } });
      await markPaid(order.id);
      const denied = await foreign.inject({ method: 'POST', url, payload: { status: 'ACCEPTED' } });
      expect(denied.statusCode).toBe(404);
      const acceptedResponse = await owner.inject({ method: 'POST', url, payload: { status: 'ACCEPTED' } });
      expect(acceptedResponse.statusCode).toBe(200);
      expect(acceptedResponse.json()).toEqual({ ...order, status: 'ACCEPTED' });
    } finally { await owner.close(); await foreign.close(); }
  });
});

describe('Delivery destination contract (M5)', () => {
  it('persists coordinates and preserves the original response contract', async () => {
    const input = { ...payload(), delivery_location: { lat: 28.6, lng: 77.2 } };
    const result = await service.create(customer, 'destination', input);
    expect(result).toEqual({ statusCode: 201, body: { id: expect.any(String), status: 'PLACED', total: 12.5 } });
    const row = await pool.query('SELECT ST_Y(delivery_position::geometry) AS lat, ST_X(delivery_position::geometry) AS lng FROM orders WHERE id=$1', [result.body.id]);
    expect(row.rows[0]).toEqual({ lat: 28.6, lng: 77.2 });
    expect(await service.create(customer, 'destination', { ...input, total: '12.50' })).toEqual(result);
    for (const changed of [
      payload(),
      { ...input, delivery_location: { lat: 28.7, lng: 77.2 } },
      { ...input, delivery_location: { lat: 28.6, lng: 77.3 } },
    ]) {
      await expect(service.create(customer, 'destination', changed)).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_CONFLICT' });
    }
    expect(await counts()).toEqual({ orders: 1, keys: 1 });
  });

  it('rejects malformed destinations without creating orders', async () => {
    for (const delivery_location of [
      null, {}, { lat: 91, lng: 0 }, { lat: -91, lng: 0 },
      { lat: 0, lng: 181 }, { lat: 0, lng: -181 },
      { lat: '28.6', lng: 77.2 }, { lat: 0 },
      { lat: 0, lng: 0, extra: true },
    ]) {
      await expect(service.create(customer, 'invalid-destination', { ...payload(), delivery_location })).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(await counts()).toEqual({ orders: 0, keys: 0 });
  });

  it('accepts optional destinations over HTTP and documents their schema', async () => {
    const app = buildApp({ readiness: async () => true, logLevel: 'silent', orders: { service, authenticate: () => customer } });
    try {
      const created = await app.inject({
        method: 'POST', url: '/api/orders',
        headers: { 'Idempotency-Key': 'destination-http' },
        payload: { ...payload(), delivery_location: { lat: 28.6, lng: 77.2 } },
      });
      expect(created.statusCode).toBe(201);
      expect(created.json()).toEqual({ id: expect.any(String), status: 'PLACED', total: 12.5 });
      const invalid = await app.inject({
        method: 'POST', url: '/api/orders',
        headers: { 'Idempotency-Key': 'invalid-http' },
        payload: { ...payload(), delivery_location: { lat: '28.6', lng: 77.2 } },
      });
      expect(invalid.statusCode).toBe(400);
      const docs = (await app.inject({ method: 'GET', url: '/docs' })).json();
      const schema = docs.paths['/api/orders'].post.requestBody.content['application/json'].schema;
      expect(schema.required).toEqual(['restaurant_id', 'total']);
      expect(schema.properties.delivery_location).toMatchObject({
        type: 'object', additionalProperties: false,
        required: ['lat', 'lng'],
        properties: {
          lat: { type: 'number', minimum: -90, maximum: 90 },
          lng: { type: 'number', minimum: -180, maximum: 180 },
        },
      });
      expect(await counts()).toEqual({ orders: 1, keys: 1 });
    } finally { await app.close(); }
  });
});
