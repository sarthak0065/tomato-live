import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { buildApp } from '../../src/app/app.js';
import { createAuthenticationResolver } from '../../src/auth/actors.js';
import { JwtService } from '../../src/auth/jwt.js';
import type { Principal } from '../../src/auth/principal.js';
import { createPool } from '../../src/db/pool.js';
import { migrate } from '../../src/db/migrate.js';
import { EvalActorService } from '../../src/eval/service.js';
import { OrderService } from '../../src/orders/service.js';
import * as locationService from '../../src/riders/service.js';

interface Actor extends Principal { token: string }
interface Position {
  lat: number; lng: number; srid: number; last_seen: string;
  client_sequence: string | null; client_timestamp: string | null;
}
const origin = { lat: 28.6139, lng: 77.209 };
let pool: Pool;
let jwt: JwtService;
let orders: OrderService;
let apps: FastifyInstance[];
let actorIds: string[];
let orderIds: string[];
let ips: string[];

function app() {
  const authenticate = createAuthenticationResolver(pool, jwt);
  const options = {
    readiness: async () => true,
    logLevel: 'silent',
    orders: { service: orders, authenticate },
    evalActors: { service: new EvalActorService(pool, jwt), enabled: true },
    riderLocations: { pool, authenticate },
  };
  const instance = buildApp(options);
  apps.push(instance);
  return instance;
}

async function actor(role: Principal['role'] = 'rider', withRider = true, capacity = 2): Promise<Actor> {
  const principal = { id: randomUUID(), role };
  await pool.query('INSERT INTO actors(id,role) VALUES ($1,$2)', [principal.id, role]);
  actorIds.push(principal.id);
  if (role === 'rider' && withRider) await pool.query('INSERT INTO riders(actor_id,capacity) VALUES ($1,$2)', [principal.id, capacity]);
  return { ...principal, token: await jwt.issue(principal) };
}

function ping(instance: FastifyInstance, id: string, token: string | undefined, payload: unknown) {
  return instance.inject({ method: 'POST', url: `/api/riders/${id}/location`,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(payload !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(payload !== undefined ? { payload: JSON.stringify(payload) } : {}),
  });
}

async function position(id: string): Promise<Position | undefined> {
  return (await pool.query<Position>(`SELECT ST_Y(position::geometry) AS lat,ST_X(position::geometry) AS lng,
    ST_SRID(position::geometry) AS srid,last_seen::text,client_sequence::text,client_timestamp::text
    FROM rider_positions WHERE rider_id=$1`, [id])).rows[0];
}

async function seed(instance: FastifyInstance, count: number) {
  const [a = 1, b = 1] = randomBytes(2);
  const ip = `198.19.${a}.${b}`;
  ips.push(ip);
  const response = await instance.inject({ method: 'POST', url: '/api/eval/actors', remoteAddress: ip,
    payload: { riders: count, restaurants: 0, customers: 0, near: origin, rider_capacity: 2 } });
  expect(response.statusCode).toBe(200);
  const { riders } = response.json<{ riders: { id: string; token: string; capacity: number }[] }>();
  actorIds.push(...riders.map((rider) => rider.id));
  return riders;
}

async function assignedOrder(rider: Actor, active = true) {
  const customer = await actor('customer');
  const restaurant = await actor('restaurant');
  const id = (await orders.create(customer, randomUUID(), { restaurant_id: restaurant.id, total: '12.50' })).body.id;
  orderIds.push(id);
  const event = randomUUID();
  // Controlled fixture for future dispatch assignment; use real existing order transitions.
  await pool.query('INSERT INTO payment_events(provider_event_id,order_id,verified_at,amount) SELECT $1,id,clock_timestamp(),total FROM orders WHERE id=$2', [event, id]);
  await pool.query("UPDATE orders SET payment_state='PAID',paid_event_id=$2 WHERE id=$1", [id, event]);
  await orders.changeStatus(restaurant, id, { status: 'ACCEPTED' });
  await orders.changeStatus(restaurant, id, { status: 'READY' });
  await pool.query(`INSERT INTO assignments(order_id,rider_id,active,assigned_at,released_at)
    VALUES ($1,$2,$3,clock_timestamp()-interval '1 second',CASE WHEN $3 THEN NULL ELSE clock_timestamp() END)`, [id, rider.id, active]);
  return id;
}

async function locationEvents(id: string) {
  return (await pool.query("SELECT sequence::int,payload FROM tracking_events WHERE order_id=$1 AND event_type='location' ORDER BY sequence", [id])).rows;
}

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('A dedicated TEST_DATABASE_URL ending in _test is required');
  pool = createPool(url, 20);
  await migrate(pool);
  jwt = new JwtService({ secret: randomBytes(32).toString('hex'), ttlSeconds: 3600 });
  orders = new OrderService(pool);
});
beforeEach(() => { apps = []; actorIds = []; orderIds = []; ips = []; });
afterEach(async () => {
  await Promise.all(apps.map((instance) => instance.close()));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM tracking_events WHERE order_id=ANY($1::uuid[])', [orderIds]);
    await client.query('DELETE FROM dispatch_jobs WHERE order_id=ANY($1::uuid[])', [orderIds]);
    await client.query('DELETE FROM assignments WHERE order_id=ANY($1::uuid[])', [orderIds]);
    await client.query('DELETE FROM offers WHERE order_id=ANY($1::uuid[])', [orderIds]);
    await client.query('DELETE FROM order_idempotency WHERE order_id=ANY($1::uuid[])', [orderIds]);
    await client.query("UPDATE orders SET status='CANCELLED',payment_state='UNPAID',paid_event_id=NULL WHERE id=ANY($1::uuid[])", [orderIds]);
    await client.query('DELETE FROM payment_events WHERE order_id=ANY($1::uuid[])', [orderIds]);
    await client.query('DELETE FROM orders WHERE id=ANY($1::uuid[])', [orderIds]);
    await client.query('DELETE FROM rider_positions WHERE rider_id=ANY($1::uuid[])', [actorIds]);
    await client.query('DELETE FROM riders WHERE actor_id=ANY($1::uuid[])', [actorIds]);
    await client.query('DELETE FROM actors WHERE id=ANY($1::uuid[])', [actorIds]);
    await client.query('DELETE FROM eval_rate_limits WHERE source_ip=ANY($1::inet[])', [ips]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
});
afterAll(async () => { await pool?.end(); });

describe('rider location endpoint (API3, M3, D2)', () => {
  it('creates a current WGS84 geography point and exposes the exact authenticated path', async () => {
    const rider = await actor();
    const instance = app();
    const response = await ping(instance, rider.id, rider.token, origin);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    expect(await position(rider.id)).toMatchObject({ ...origin, srid: 4326, client_sequence: null, client_timestamp: null });
    const fresh = await pool.query('SELECT last_seen>clock_timestamp()-interval \'5 seconds\' AS fresh FROM rider_positions WHERE rider_id=$1', [rider.id]);
    expect(fresh.rows[0]?.fresh).toBe(true);
    const docs = (await instance.inject({ method: 'GET', url: '/docs' })).json();
    expect(docs.paths['/api/riders/{id}/location'].post.security).toEqual([{ bearerAuth: [] }]);
  });

  it.each([{ lat: 90, lng: 180 }, { lat: -90, lng: -180 }, { lat: 0, lng: 0 }])('accepts inclusive coordinate boundaries %j', async (coordinates) => {
    const rider = await actor();
    expect((await ping(app(), rider.id, rider.token, coordinates)).statusCode).toBe(200);
    expect(await position(rider.id)).toMatchObject({ ...coordinates, srid: 4326 });
  });

  it.each([
    { lat: 90.00001, lng: 0 }, { lat: -90.00001, lng: 0 }, { lat: 0, lng: 180.00001 }, { lat: 0, lng: -180.00001 },
    { lat: '28.6', lng: 77.2 }, { lat: 1 }, { lng: 1 }, { lat: null, lng: 1 }, { lat: 1, lng: null },
    { ...origin, sequence: -1 }, { ...origin, sequence: 0.5 }, { ...origin, sequence: Number.MAX_SAFE_INTEGER + 1 },
    { ...origin, timestamp: '2026-02-30T12:00:00Z' }, { ...origin, timestamp: '2026-12-22T12:00:00' },
    { ...origin, timestamp: 'not-a-timestamp' }, { ...origin, timestamp: '2026-12-22T12:00:00+23:59' },
    { ...origin, timestamp: '2026-12-22T12:00:00.1234567Z' }, { ...origin, rider_id: randomUUID() },
  ])('rejects invalid coordinates or fields %j', async (body) => {
    const rider = await actor();
    expect((await ping(app(), rider.id, rider.token, body)).statusCode).toBe(400);
    expect(await position(rider.id)).toBeUndefined();
  });

  it('rejects absent authentication, invalid tokens, malformed UUID and non-rider roles', async () => {
    const rider = await actor();
    const instance = app();
    for (const token of [undefined, 'not-a-jwt']) {
      const response = await ping(instance, rider.id, token, origin);
      expect(response.statusCode).toBe(401);
      expect(response.headers['www-authenticate']).toBe('Bearer');
    }
    expect((await ping(instance, 'not-a-uuid', rider.token, origin)).statusCode).toBe(400);
    for (const role of ['customer', 'restaurant', 'admin'] as const) {
      const other = await actor(role);
      expect((await ping(instance, rider.id, other.token, origin)).statusCode).toBe(403);
    }
    expect(await position(rider.id)).toBeUndefined();
  });

  it('rejects malformed JSON and a missing request body', async () => {
    const rider = await actor();
    const instance = app();
    expect((await ping(instance, rider.id, rider.token, undefined)).statusCode).toBe(400);
    const response = await instance.inject({ method: 'POST', url: `/api/riders/${rider.id}/location`, headers: { authorization: `Bearer ${rider.token}`, 'content-type': 'application/json' }, payload: '{invalid' });
    expect(response.statusCode).toBe(400);
    expect(await position(rider.id)).toBeUndefined();
  });

  it('rejects cross-rider updates and a rider actor without a persisted rider record', async () => {
    const rider = await actor();
    const other = await actor();
    const missing = await actor('rider', false);
    const instance = app();
    expect((await ping(instance, rider.id, rider.token, origin)).statusCode).toBe(200);
    const original = await position(rider.id);
    expect((await ping(instance, rider.id, other.token, { lat: 1, lng: 2 })).statusCode).toBe(404);
    expect((await ping(instance, missing.id, missing.token, origin)).statusCode).toBe(404);
    const unknownId = randomUUID();
    const unknownToken = await jwt.issue({ id: unknownId, role: 'rider' });
    expect((await ping(instance, unknownId, unknownToken, origin)).statusCode).toBe(401);
    expect(await position(rider.id)).toEqual(original);
    expect(await position(missing.id)).toBeUndefined();
  });

  it('upserts repeated receipt-ordered pings and restores freshness without creating history rows', async () => {
    const rider = await actor();
    const instance = app();
    expect((await ping(instance, rider.id, rider.token, origin)).statusCode).toBe(200);
    await pool.query("UPDATE rider_positions SET last_seen=clock_timestamp()-interval '61 seconds' WHERE rider_id=$1", [rider.id]);
    expect((await ping(instance, rider.id, rider.token, { lat: 1, lng: 2 })).statusCode).toBe(200);
    expect(await position(rider.id)).toMatchObject({ lat: 1, lng: 2 });
    expect((await pool.query("SELECT count(*)::int AS count FROM rider_positions WHERE rider_id=$1 AND last_seen>clock_timestamp()-interval '5 seconds'", [rider.id])).rows[0]?.count).toBe(1);
  });

  it('ignores stale/equal sequences and timestamps without refreshing freshness or emitting events', async () => {
    const rider = await actor();
    const instance = app();
    const id = await assignedOrder(rider);
    const initial = { ...origin, sequence: 8, timestamp: '2026-12-22T12:00:00.123456Z' };
    expect((await ping(instance, rider.id, rider.token, initial)).statusCode).toBe(200);
    await pool.query("UPDATE rider_positions SET last_seen=clock_timestamp()-interval '61 seconds' WHERE rider_id=$1", [rider.id]);
    const before = await position(rider.id);
    for (const metadata of [{ sequence: 7 }, { sequence: 8 }, { timestamp: '2026-12-22T12:00:00.123455Z' }, { timestamp: '2026-12-22T13:00:00.123456+01:00' }, { sequence: 9, timestamp: '2026-12-22T12:00:00Z' }]) {
      const response = await ping(instance, rider.id, rider.token, { lat: 0, lng: 0, ...metadata });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'ignored' });
    }
    expect(await position(rider.id)).toEqual(before);
    expect(await locationEvents(id)).toHaveLength(1);
    expect((await ping(instance, rider.id, rider.token, { lat: 3, lng: 4, sequence: 9, timestamp: '2026-12-22T12:00:00.123457Z' })).statusCode).toBe(200);
    expect(await position(rider.id)).toMatchObject({ lat: 3, lng: 4, client_sequence: '9' });
  });

  it('allows metadata-free pings while keeping prior ordering baselines and accepts independently advancing metadata', async () => {
    const rider = await actor();
    const instance = app();
    expect((await ping(instance, rider.id, rider.token, { ...origin, sequence: 2, timestamp: '2026-12-22T12:00:00Z' })).statusCode).toBe(200);
    const stored = await position(rider.id);
    expect((await ping(instance, rider.id, rider.token, { lat: 5, lng: 6 })).statusCode).toBe(200);
    expect(await position(rider.id)).toMatchObject({ lat: 5, lng: 6, client_sequence: '2', client_timestamp: stored?.client_timestamp });
    expect((await ping(instance, rider.id, rider.token, { ...origin, sequence: 1 })).json()).toEqual({ status: 'ignored' });
    expect((await ping(instance, rider.id, rider.token, { ...origin, sequence: 3 })).json()).toEqual({ status: 'ok' });
    expect(await position(rider.id)).toMatchObject({ client_sequence: '3', client_timestamp: stored?.client_timestamp });
    expect((await ping(instance, rider.id, rider.token, { lat: 7, lng: 8, timestamp: '2026-12-22T12:00:01Z' })).json()).toEqual({ status: 'ok' });
    expect(await position(rider.id)).toMatchObject({ lat: 7, lng: 8, client_sequence: '3' });
  });

  it('serializes competing pings across API instances and retains the greatest sequence', async () => {
    const rider = await actor();
    const instances = [app(), app()];
    await Promise.all(instances.map((instance) => instance.ready()));
    const lock = await pool.connect();
    let responses: ReturnType<typeof ping>[] = [];
    try {
      await lock.query('BEGIN');
      await lock.query('SELECT actor_id FROM riders WHERE actor_id=$1 FOR UPDATE', [rider.id]);
      const pid = (await lock.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
      responses = [ping(instances[0]!, rider.id, rider.token, { lat: 1, lng: 1, sequence: 10 }), ping(instances[1]!, rider.id, rider.token, { lat: 2, lng: 2, sequence: 11 })];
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
    } finally { await lock.query('ROLLBACK'); lock.release(); await Promise.all(responses); }
    expect((await Promise.all(responses)).map((response) => response.statusCode)).toEqual([200, 200]);
    expect(await position(rider.id)).toMatchObject({ lat: 2, lng: 2, client_sequence: '11' });
  });

  it('writes location events for each active order atomically and excludes released assignments', async () => {
    const rider = await actor();
    const first = await assignedOrder(rider);
    const second = await assignedOrder(rider);
    const released = await assignedOrder(rider, false);
    const instance = app();
    expect((await ping(instance, rider.id, rider.token, origin)).statusCode).toBe(200);
    for (const id of [first, second]) {
      expect(await locationEvents(id)).toEqual([{ sequence: 4, payload: { order_id: id, status: 'READY', rider_id: rider.id, location: origin, eta_seconds: null } }]);
      expect((await pool.query('SELECT tracking_sequence::int FROM orders WHERE id=$1', [id])).rows[0]?.tracking_sequence).toBe(4);
    }
    expect(await locationEvents(released)).toEqual([]);
    // Force the event insert to fail after the position write and sequence increment.
    const constraint = `test_location_${randomUUID().replaceAll('-', '')}`;
    await pool.query(`ALTER TABLE tracking_events ADD CONSTRAINT ${constraint} CHECK (order_id <> '${second}' OR event_type <> 'location') NOT VALID`);
    const before = await position(rider.id);
    try { expect((await ping(instance, rider.id, rider.token, { lat: 4, lng: 5 })).statusCode).toBe(500); }
    finally { await pool.query(`ALTER TABLE tracking_events DROP CONSTRAINT ${constraint}`); }
    expect(await position(rider.id)).toEqual(before);
    for (const id of [first, second]) {
      expect(await locationEvents(id)).toHaveLength(1);
      expect((await pool.query('SELECT tracking_sequence::int FROM orders WHERE id=$1', [id])).rows[0]?.tracking_sequence).toBe(4);
    }
  });

  it('accepts evaluator-seeded riders and keeps their requested capacity', async () => {
    const instance = app();
    const riders = await seed(instance, 1);
    const rider = riders[0]!;
    expect(await position(rider.id)).toMatchObject({ ...origin, client_sequence: null, client_timestamp: null });
    expect((await ping(instance, rider.id, rider.token, { lat: 1, lng: 2 })).statusCode).toBe(200);
    expect(await position(rider.id)).toMatchObject({ lat: 1, lng: 2 });
    expect((await pool.query('SELECT capacity FROM riders WHERE actor_id=$1', [rider.id])).rows[0]?.capacity).toBe(rider.capacity);
  });
});

describe('M3 nearest-rider eligibility', () => {
  it('uses spatial radius, database freshness, active capacity and deterministic distance ordering', async () => {
    const near = { lat: -36.85, lng: 174.76 };
    const instance = app();
    const first = await actor();
    const tie = await actor();
    const farther = await actor();
    const silent = await actor();
    const full = await actor('rider', true, 1);
    const outside = await actor();
    const noPosition = await actor();
    for (const rider of [first, tie, silent, full]) expect((await ping(instance, rider.id, rider.token, near)).statusCode).toBe(200);
    expect((await ping(instance, farther.id, farther.token, { lat: near.lat + 0.001, lng: near.lng })).statusCode).toBe(200);
    expect((await ping(instance, outside.id, outside.token, { lat: near.lat + 0.1, lng: near.lng })).statusCode).toBe(200);
    await assignedOrder(full);
    await pool.query("UPDATE rider_positions SET last_seen=clock_timestamp()-interval '60 seconds' WHERE rider_id=$1", [silent.id]);
    await pool.query("UPDATE rider_positions SET last_seen=clock_timestamp()-interval '59 seconds',client_timestamp='2000-01-01T00:00:00Z' WHERE rider_id=$1", [farther.id]);
    const fixtures = new Set([first.id, tie.id, farther.id, silent.id, full.id, outside.id, noPosition.id]);
    const candidates = (await locationService.findNearestAvailableRiders(pool, near, 500)).filter((candidate) => fixtures.has(candidate.rider_id));
    expect(candidates.map((candidate) => candidate.rider_id)).toEqual([[first.id, tie.id].sort(), farther.id].flat());
    expect(candidates[0]?.distance_m).toBe(0);
    expect(candidates[2]?.distance_m).toBeGreaterThan(100);
    expect(candidates[2]?.distance_m).toBeLessThan(120);
    // A fresh ping reactivates a silent rider without a separate online-state write.
    expect((await ping(instance, silent.id, silent.token, near)).statusCode).toBe(200);
    expect((await locationService.findNearestAvailableRiders(pool, near, 500)).map((candidate) => candidate.rider_id)).toContain(silent.id);
  });
});

describe('M3 load verification', () => {
  it('accepts 100 authenticated riders pinging every five seconds for 120 seconds', async () => {
    const instance = app();
    const riders = await seed(instance, 100);
    const latencies: number[] = [];
    const start = performance.now();
    for (let batch = 0; batch < 24; batch++) {
      const wait = start + batch * 5000 - performance.now();
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      const outcomes = await Promise.all(riders.map(async (rider) => {
        const sent = performance.now();
        const response = await ping(instance, rider.id, rider.token, { lat: origin.lat + batch * 0.00001, lng: origin.lng, sequence: batch });
        latencies.push(performance.now() - sent);
        return { statusCode: response.statusCode, status: response.json().status };
      }));
      expect(outcomes.every((outcome) => outcome.statusCode === 200 && outcome.status === 'ok')).toBe(true);
    }
    const remaining = start + 120_000 - performance.now();
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
    expect(latencies).toHaveLength(2400);
    const rows = await pool.query("SELECT count(*)::int AS count FROM rider_positions WHERE rider_id=ANY($1::uuid[]) AND client_sequence=23 AND last_seen>clock_timestamp()-interval '60 seconds'", [riders.map((rider) => rider.id)]);
    expect(rows.rows[0]?.count).toBe(100);
    const sorted = latencies.slice().sort((a, b) => a - b);
    console.info(`M3 load: ${latencies.length} accepted pings; p95=${sorted[Math.ceil(sorted.length * 0.95) - 1]?.toFixed(1)} ms; max=${sorted.at(-1)?.toFixed(1)} ms; elapsed=${((performance.now() - start) / 1000).toFixed(1)} s`);
    const plan = await pool.query<{ 'QUERY PLAN': string }>('EXPLAIN (ANALYZE, BUFFERS) ' + locationService.nearestAvailableRidersSql, [origin.lng, origin.lat, 100]);
    console.info('M3 nearest-rider query plan:\n' + plan.rows.map((row) => row['QUERY PLAN']).join('\n'));
  }, 150_000);
});
