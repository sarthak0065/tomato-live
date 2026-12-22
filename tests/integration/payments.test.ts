import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { buildApp } from '../../src/app/app.js';
import { createAuthenticationResolver } from '../../src/auth/actors.js';
import { JwtService } from '../../src/auth/jwt.js';
import { createPool } from '../../src/db/pool.js';
import { migrate } from '../../src/db/migrate.js';
import { OrderService, type Principal } from '../../src/orders/service.js';

const secret = randomBytes(32).toString('hex');
let pool: Pool;
let service: OrderService;
let jwt: JwtService;
let customer: Principal;
let restaurant: Principal;
let apps: FastifyInstance[];
let orderIds: string[];

function app() {
  const options = {
    readiness: async () => true,
    logLevel: 'silent',
    orders: { service, authenticate: createAuthenticationResolver(pool, jwt) },
    payments: { pool, secret },
  };
  const instance = buildApp(options);
  apps.push(instance);
  return instance;
}

async function order(total: number | string = '12.50') {
  const result = await service.create(customer, randomUUID(), { restaurant_id: restaurant.id, total });
  const id = result.body.id;
  orderIds.push(id);
  return id;
}

function event(orderId: string, id = randomUUID(), amount: number | string = 12.5) {
  return { id, type: 'payment.succeeded', data: { order_id: orderId, amount } };
}

function sign(raw: string, timestamp = Math.floor(Date.now() / 1000), signingSecret = secret) {
  const mac = createHmac('sha256', signingSecret).update(`${timestamp}.`).update(raw).digest('hex');
  return `t=${timestamp},v1=${mac}`;
}

function send(instance: FastifyInstance, raw: string, signature = sign(raw)) {
  return instance.inject({ method: 'POST', url: '/api/payments/webhook', headers: {
    'content-type': 'application/json', 'x-signature': signature,
  }, payload: raw });
}

async function state(id: string) {
  return (await pool.query('SELECT status, payment_state, paid_event_id, tracking_sequence::int FROM orders WHERE id=$1', [id])).rows[0];
}

async function events(id: string) {
  return (await pool.query('SELECT provider_event_id, amount::text AS amount FROM payment_events WHERE order_id=$1', [id])).rows;
}

async function expectUnpaid(id: string, status = 'PLACED') {
  expect(await state(id)).toMatchObject({ status, payment_state: 'UNPAID', paid_event_id: null });
  expect(await events(id)).toEqual([]);
}

async function competeForOrder(id: string, first: string, second: string) {
  const firstApp = app();
  const secondApp = app();
  await Promise.all([firstApp.ready(), secondApp.ready()]);
  const lock = await pool.connect();
  let replies: ReturnType<typeof send>[] = [];
  try {
    await lock.query('BEGIN');
    await lock.query('SELECT id FROM orders WHERE id=$1 FOR UPDATE', [id]);
    const pid = (await lock.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
    replies = [send(firstApp, first), send(secondApp, second)];
    // Both independent requests must actually wait on the held order lock before release.
    let waiting = 0;
    const deadline = Date.now() + 3000;
    while (waiting < 2 && Date.now() < deadline) {
      const result = await pool.query<{ waiting: number }>(`WITH RECURSIVE blocked(pid) AS (
        SELECT pid FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))
        UNION SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid=ANY(pg_blocking_pids(a.pid))
      ) SELECT count(*)::int AS waiting FROM blocked`, [pid]);
      waiting = result.rows[0]?.waiting ?? 0;
      if (waiting < 2) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(waiting).toBeGreaterThanOrEqual(2);
  } finally {
    await lock.query('ROLLBACK');
    lock.release();
    await Promise.all(replies);
  }
  return Promise.all(replies);
}

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('A dedicated TEST_DATABASE_URL ending in _test is required');
  pool = createPool(url, 10);
  await migrate(pool);
  service = new OrderService(pool);
  jwt = new JwtService({ secret: randomBytes(32).toString('hex'), ttlSeconds: 3600 });
});

beforeEach(async () => {
  apps = [];
  orderIds = [];
  customer = { id: randomUUID(), role: 'customer' };
  restaurant = { id: randomUUID(), role: 'restaurant' };
  await pool.query("INSERT INTO actors(id,role) VALUES ($1,'customer'),($2,'restaurant')", [customer.id, restaurant.id]);
});

afterEach(async () => {
  await Promise.all(apps.map((instance) => instance.close()));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM tracking_events WHERE order_id=ANY($1::uuid[])', [orderIds]);
    await client.query('DELETE FROM order_idempotency WHERE order_id=ANY($1::uuid[])', [orderIds]);
    await client.query("UPDATE orders SET status='CANCELLED', payment_state='UNPAID', paid_event_id=NULL WHERE id=ANY($1::uuid[])", [orderIds]);
    await client.query('DELETE FROM payment_events WHERE order_id=ANY($1::uuid[])', [orderIds]);
    await client.query('DELETE FROM orders WHERE id=ANY($1::uuid[])', [orderIds]);
    await client.query('DELETE FROM actors WHERE id=ANY($1::uuid[])', [[customer.id, restaurant.id]]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
});
afterAll(async () => { await pool?.end(); });

describe('signed payment webhook (HOOK3, M6, D7)', () => {
  it('records a valid signature over the exact raw body and leaves the order PLACED', async () => {
    const id = await order();
    const payment = event(id);
    const instance = app();
    const response = await send(instance, JSON.stringify(payment, null, 2));
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    expect(await state(id)).toEqual({ status: 'PLACED', payment_state: 'PAID', paid_event_id: payment.id, tracking_sequence: 1 });
    expect(await events(id)).toEqual([{ provider_event_id: payment.id, amount: '12.50' }]);
    const docs = (await instance.inject({ method: 'GET', url: '/docs' })).json();
    expect(docs.paths['/api/payments/webhook'].post.security).toEqual([]);
  });

  it('rejects forged signatures without recording payment', async () => {
    const id = await order();
    const raw = JSON.stringify(event(id));
    expect((await send(app(), raw, sign(raw, undefined, randomBytes(32).toString('hex')))).statusCode).toBe(400);
    await expectUnpaid(id);
  });

  it('rejects altered raw bytes even when parsed JSON is equivalent', async () => {
    const id = await order();
    const raw = JSON.stringify(event(id));
    expect((await send(app(), ` ${raw}`, sign(raw))).statusCode).toBe(400);
    await expectUnpaid(id);
  });

  it.each([-301, 301])('rejects timestamps outside the freshness window (%i seconds)', async (offset) => {
    const id = await order();
    const raw = JSON.stringify(event(id));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    try { expect((await send(app(), raw, sign(raw, 1_800_000_000 + offset))).statusCode).toBe(400); }
    finally { clock.mockRestore(); }
    await expectUnpaid(id);
  });

  it.each([-300, 300])('accepts timestamps at the inclusive freshness boundary (%i seconds)', async (offset) => {
    const id = await order();
    const raw = JSON.stringify(event(id));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    try { expect((await send(app(), raw, sign(raw, 1_800_000_000 + offset))).statusCode).toBe(200); }
    finally { clock.mockRestore(); }
    expect(await state(id)).toMatchObject({ payment_state: 'PAID' });
  });

  it.each(['', 't=1,v1=00', 't=1,v1=' + 'z'.repeat(64), 't=1,t=2,v1=' + 'a'.repeat(64)])('rejects missing or malformed signature %s', async (signature) => {
    const id = await order();
    expect((await send(app(), JSON.stringify(event(id)), signature)).statusCode).toBe(400);
    await expectUnpaid(id);
  });

  it('rejects a request without the X-Signature header', async () => {
    const id = await order();
    const response = await app().inject({ method: 'POST', url: '/api/payments/webhook', payload: event(id) });
    expect(response.statusCode).toBe(400);
    await expectUnpaid(id);
  });

  it('rejects incorrect amounts and numbers whose raw precision would round to the expected total', async () => {
    const id = await order();
    const instance = app();
    expect((await send(instance, JSON.stringify(event(id, undefined, 12.51)))).statusCode).toBe(400);
    const precise = JSON.stringify(event(id)).replace('12.5', '12.50000000000000001');
    expect((await send(instance, precise)).statusCode).toBe(400);
    await expectUnpaid(id);
  });

  it.each(['0.00', '999999999999.99'])('accepts the exact database amount boundary %s', async (amount) => {
    const id = await order(amount);
    const payment = event(id, undefined, amount);
    expect((await send(app(), JSON.stringify(payment))).statusCode).toBe(200);
    expect(await events(id)).toEqual([{ provider_event_id: payment.id, amount }]);
  });

  it('rejects unknown orders and malformed or unauthorized event types', async () => {
    const instance = app();
    expect((await send(instance, JSON.stringify(event(randomUUID())))).statusCode).toBe(404);
    const id = await order();
    expect((await send(instance, JSON.stringify({ ...event(id), type: 'payment.failed' }))).statusCode).toBe(400);
    expect((await send(instance, '{invalid')).statusCode).toBe(400);
    await expectUnpaid(id);
  });

  it('serializes concurrent identical event IDs across API instances', async () => {
    const id = await order();
    const payment = event(id);
    const raw = JSON.stringify(payment);
    const replies = await competeForOrder(id, raw, raw);
    expect(replies.map((reply) => reply.statusCode).sort()).toEqual([200, 409]);
    expect(await events(id)).toEqual([{ provider_event_id: payment.id, amount: '12.50' }]);
    expect(await state(id)).toMatchObject({ payment_state: 'PAID', paid_event_id: payment.id });
    expect((await send(app(), raw)).statusCode).toBe(409);
    expect((await send(app(), raw, sign(raw, undefined, randomBytes(32).toString('hex')))).statusCode).toBe(400);
  });

  it('serializes concurrent distinct event IDs targeting the same order', async () => {
    const id = await order();
    const paymentA = event(id);
    const paymentB = event(id);
    const replies = await competeForOrder(id, JSON.stringify(paymentA), JSON.stringify(paymentB));
    expect(replies.map((reply) => reply.statusCode).sort()).toEqual([200, 409]);
    const winner = replies[0]?.statusCode === 200 ? paymentA.id : paymentB.id;
    expect(await events(id)).toEqual([{ provider_event_id: winner, amount: '12.50' }]);
    expect(await state(id)).toMatchObject({ payment_state: 'PAID', paid_event_id: winner });
  });

  it('rejects a provider event ID replay targeting another order', async () => {
    const first = await order();
    const second = await order();
    const payment = event(first);
    const instance = app();
    expect((await send(instance, JSON.stringify(payment))).statusCode).toBe(200);
    expect((await send(instance, JSON.stringify(event(second, payment.id)))).statusCode).toBe(409);
    await expectUnpaid(second);
    expect(await events(first)).toHaveLength(1);
  });

  it('allows only one order to receive a concurrently submitted provider event ID', async () => {
    const first = await order();
    const second = await order();
    const eventId = randomUUID();
    const replies = await Promise.all([send(app(), JSON.stringify(event(first, eventId))), send(app(), JSON.stringify(event(second, eventId)))]);
    expect(replies.map((reply) => reply.statusCode).sort()).toEqual([200, 409]);
    const winner = replies[0]?.statusCode === 200 ? first : second;
    const loser = winner === first ? second : first;
    expect(await events(winner)).toEqual([{ provider_event_id: eventId, amount: '12.50' }]);
    await expectUnpaid(loser);
  });

  it('rejects late payment after cancellation', async () => {
    const id = await order();
    await service.changeStatus(customer, id, { status: 'CANCELLED' });
    expect((await send(app(), JSON.stringify(event(id)))).statusCode).toBe(409);
    await expectUnpaid(id, 'CANCELLED');
  });

  it('requires successful payment before the owning restaurant can ACCEPT', async () => {
    const id = await order();
    const instance = app();
    const token = await jwt.issue(restaurant);
    const accept = () => instance.inject({ method: 'POST', url: `/api/orders/${id}/status`, headers: { authorization: `Bearer ${token}` }, payload: { status: 'ACCEPTED' } });
    const before = await accept();
    expect(before.statusCode).toBe(409);
    expect(before.json().error.code).toBe('PAYMENT_REQUIRED');
    await expectUnpaid(id);
    expect((await send(instance, JSON.stringify(event(id)))).statusCode).toBe(200);
    expect((await accept()).statusCode).toBe(200);
    expect(await state(id)).toMatchObject({ status: 'ACCEPTED', payment_state: 'PAID', tracking_sequence: 2 });
  });

  it('rolls back the inserted payment event when the order update fails, allowing retry', async () => {
    const id = await order();
    const payment = event(id);
    const raw = JSON.stringify(payment);
    const instance = app();
    const constraint = `test_payment_${randomUUID().replaceAll('-', '')}`;
    await pool.query(`ALTER TABLE orders ADD CONSTRAINT ${constraint} CHECK (id <> '${id}' OR payment_state = 'UNPAID') NOT VALID`);
    try {
      expect((await send(instance, raw)).statusCode).toBe(500);
      await expectUnpaid(id);
      expect(await state(id)).toMatchObject({ tracking_sequence: 1 });
    } finally { await pool.query(`ALTER TABLE orders DROP CONSTRAINT ${constraint}`); }
    expect((await send(instance, raw)).statusCode).toBe(200);
    expect(await events(id)).toEqual([{ provider_event_id: payment.id, amount: '12.50' }]);
  });
});
