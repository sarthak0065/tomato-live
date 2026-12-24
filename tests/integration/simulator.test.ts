import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { buildApp } from '../../src/app/app.js';
import { ApiRateLimiter } from '../../src/app/rate-limit.js';
import { createAuthenticationResolver } from '../../src/auth/actors.js';
import { JwtService } from '../../src/auth/jwt.js';
import { createAbusePool, createPool, isDatabaseReady } from '../../src/db/pool.js';
import { migrate } from '../../src/db/migrate.js';
import { DispatchService } from '../../src/dispatch/service.js';
import { startDispatchWorker } from '../../src/dispatch/worker.js';
import { EvalActorService } from '../../src/eval/service.js';
import { OrderService } from '../../src/orders/service.js';
import { parseSimulatorOptions, runSimulator } from '../../scripts/simulator.js';

let adminPool: Pool;
let pool: Pool;
let abusePool: Pool;
let schema: string;
const secret = randomBytes(32).toString('hex');
const jwt = new JwtService({ secret, ttlSeconds: 3600 });

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('Dedicated test database required');
  adminPool = createPool(url, 2);
  await migrate(adminPool);
  schema = `simulator_${randomUUID().replaceAll('-', '')}`;
  await adminPool.query(`CREATE SCHEMA ${schema}`);
  const scoped = new URL(url);
  scoped.searchParams.set('options', `-c search_path=${schema},public`);
  pool = createPool(scoped.toString(), 10);
  abusePool = createAbusePool(scoped.toString());
  await migrate(pool);
});

afterAll(async () => {
  await Promise.all([pool?.end(), abusePool?.end()]);
  if (schema) await adminPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await adminPool?.end();
});

async function start() {
  const rateLimiter = new ApiRateLimiter(pool, abusePool);
  const authenticate = createAuthenticationResolver(pool, jwt, rateLimiter);
  const app = buildApp({ readiness: () => isDatabaseReady(pool), logLevel: 'silent',
    orders: { service: new OrderService(pool), authenticate },
    evalActors: { service: new EvalActorService(pool, jwt), enabled: true }, payments: { pool, secret, rateLimiter },
    riderLocations: { pool, authenticate }, dispatch: { pool, authenticate, radiusMeters: 5000 }, tracking: { pool, authenticate },
    support: { pool, authenticate, provider: undefined },
  });
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  const errors: string[] = [];
  const worker = startDispatchWorker(new DispatchService(pool, 5000), () => errors.push('worker error'));
  return { url, errors, close: async () => { await app.close(); await worker.stop(); } };
}

it('runs the simulator over HTTP with the durable worker and reopens the persisted database', async () => {
  const server = await start();
  let persistedOrderId: string | undefined;
  let customerToken: string | undefined;
  try {
    const options = parseSimulatorOptions({ PAYMENT_WEBHOOK_SECRET: secret, SIMULATOR_URL: server.url,
      SIMULATOR_RIDERS: '4', SIMULATOR_ORDERS: '6', SIMULATOR_DURATION_MS: '3000', SIMULATOR_PING_MS: '500', SIMULATOR_TIMEOUT_MS: '30000' });
    const result = await runSimulator(options);
    expect(result).toMatchObject({ ordersCreated: 6, delivered: 6, riders: 4, assignments: 6,
      duplicateAssignments: 0, capacityViolations: 0, trackingVerified: true, ai: 'skipped' });
    expect(result.pings).toBeGreaterThan(4);
    expect(result.assignmentsWithin120s).toBe(6);
    expect(result.submissionMs).toBeGreaterThan(0);
    expect(result.assignmentWindowMs).toBeGreaterThan(0);
    expect(result.deliveryWindowMs).toBeGreaterThanOrEqual(result.assignmentWindowMs);
    expect(server.errors).toEqual([]);
    const actors = await fetch(`${server.url}/api/eval/actors`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ riders: 0, restaurants: 1, customers: 1, near: { lat: 19.076, lng: 72.8777 }, rider_capacity: 2 }),
    });
    expect(actors.status).toBe(200);
    const seeded = await actors.json() as { restaurants: { id: string }[]; customers: { token: string }[] };
    customerToken = seeded.customers[0]!.token;
    const created = await fetch(`${server.url}/api/orders`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}`, 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ restaurant_id: seeded.restaurants[0]!.id, total: 123 }),
    });
    expect(created.status).toBe(201);
    persistedOrderId = (await created.json() as { id: string }).id;
  } finally { await server.close(); }
  const reopened = await start();
  try {
    expect((await fetch(`${reopened.url}/ready`)).status).toBe(200);
    const persisted = await fetch(`${reopened.url}/api/orders/${persistedOrderId}`, { headers: { Authorization: `Bearer ${customerToken}` } });
    expect(persisted.status).toBe(200);
    expect(await persisted.json()).toEqual({ id: persistedOrderId, status: 'PLACED', total: 123 });
    const facts = await pool.query<{ orders: number; payments: number; assignments: number; active: number }>(`SELECT
      (SELECT count(*)::int FROM orders WHERE status='DELIVERED') orders,
      (SELECT count(*)::int FROM payment_events) payments,
      (SELECT count(*)::int FROM assignments) assignments,
      (SELECT count(*)::int FROM assignments WHERE active) active`);
    expect(facts.rows[0]).toEqual({ orders: 6, payments: 6, assignments: 6, active: 0 });
  } finally { await reopened.close(); }
}, 45_000);
