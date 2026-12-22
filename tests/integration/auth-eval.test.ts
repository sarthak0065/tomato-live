import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { SignJWT } from 'jose';
import { buildApp } from '../../src/app/app.js';
import { createPool } from '../../src/db/pool.js';
import { migrate } from '../../src/db/migrate.js';
import { OrderService } from '../../src/orders/service.js';
import { JwtService } from '../../src/auth/jwt.js';
import { createAuthenticationResolver, issueForActor } from '../../src/auth/actors.js';
import { EvalActorService } from '../../src/eval/service.js';

interface TokenActor { id: string; token: string }
interface RiderActor extends TokenActor { capacity: number }
interface Actors { riders: RiderActor[]; restaurants: TokenActor[]; customers: TokenActor[] }

const secret = randomBytes(32).toString('hex');
let pool: Pool;
let jwt: JwtService;
let apps: FastifyInstance[];
let actorIds: string[];
let ips: string[];

function newIp(): string {
  let ip: string;
  do {
    const [a = 1, b = 1] = randomBytes(2);
    ip = `198.18.${a}.${b}`;
  } while (ips.includes(ip));
  ips.push(ip);
  return ip;
}

function app(enabled = true): FastifyInstance {
  const instance = buildApp({
    readiness: async () => true,
    logLevel: 'silent',
    orders: { service: new OrderService(pool), authenticate: createAuthenticationResolver(pool, jwt) },
    evalActors: { service: new EvalActorService(pool, jwt), enabled },
  });
  apps.push(instance);
  return instance;
}

const near = { lat: 28.6139, lng: 77.209 };
const seedRequest = { riders: 2, restaurants: 2, customers: 2, near, rider_capacity: 2 };
const auth = (actor: TokenActor) => ({ authorization: 'Bearer ' + actor.token });

function retain(body: Actors) {
  actorIds.push(...[...body.riders, ...body.restaurants, ...body.customers].map((actor) => actor.id));
}

async function seed(instance: FastifyInstance, payload = seedRequest): Promise<Actors> {
  const result = await instance.inject({ method: 'POST', url: '/api/eval/actors', remoteAddress: newIp(), payload });
  expect(result.statusCode).toBe(200);
  const actors = result.json<Actors>();
  retain(actors);
  return actors;
}

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('A dedicated TEST_DATABASE_URL ending in _test is required');
  pool = createPool(url, 10);
  await migrate(pool);
  jwt = new JwtService({ secret, ttlSeconds: 3600 });
});
beforeEach(() => { apps = []; actorIds = []; ips = []; });
afterEach(async () => {
  await Promise.all(apps.map((instance) => instance.close()));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const orders = (await client.query<{ id: string }>('SELECT id FROM orders WHERE customer_id=ANY($1::uuid[]) OR restaurant_id=ANY($1::uuid[])', [actorIds])).rows.map((row) => row.id);
    await client.query('DELETE FROM tracking_events WHERE order_id=ANY($1::uuid[])', [orders]);
    await client.query('DELETE FROM dispatch_jobs WHERE order_id=ANY($1::uuid[])', [orders]);
    await client.query('DELETE FROM assignments WHERE order_id=ANY($1::uuid[])', [orders]);
    await client.query('DELETE FROM offers WHERE order_id=ANY($1::uuid[])', [orders]);
    await client.query('DELETE FROM order_idempotency WHERE actor_id=ANY($1::uuid[]) OR order_id=ANY($2::uuid[])', [actorIds, orders]);
    await client.query("UPDATE orders SET status='CANCELLED',payment_state='UNPAID',paid_event_id=NULL WHERE id=ANY($1::uuid[])", [orders]);
    await client.query('DELETE FROM payment_events WHERE order_id=ANY($1::uuid[])', [orders]);
    await client.query('DELETE FROM orders WHERE id=ANY($1::uuid[])', [orders]);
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

describe('evaluator actor hook', () => {
  it('is absent and disabled by default when flag is false', async () => {
    const instance = app(false);
    const response = await instance.inject({ method: 'POST', url: '/api/eval/actors', remoteAddress: newIp(), payload: seedRequest });
    expect(response.statusCode).toBe(404);
    const docs = (await instance.inject({ method: 'GET', url: '/docs' })).json();
    expect(docs.paths['/api/eval/actors']).toBeUndefined();
  });

  it('uses the exact unauthenticated contract and persists valid roles, capacity and fresh nearby rider geography', async () => {
    const instance = app();
    const actors = await seed(instance);
    expect(Object.keys(actors).sort()).toEqual(['customers', 'restaurants', 'riders']);
    expect(actors.riders).toHaveLength(2);
    expect(actors.restaurants).toHaveLength(2);
    expect(actors.customers).toHaveLength(2);
    for (const [role, entries] of [['rider', actors.riders], ['restaurant', actors.restaurants], ['customer', actors.customers]] as const) {
      for (const actor of entries) {
        expect(Object.keys(actor).sort()).toEqual(role === 'rider' ? ['capacity', 'id', 'token'] : ['id', 'token']);
        expect(await jwt.verifyAuthorization(auth(actor).authorization)).toEqual({ id: actor.id, role });
      }
    }
    const persisted = await pool.query('SELECT id,role FROM actors WHERE id=ANY($1::uuid[])', [actorIds]);
    expect(persisted.rows.map((actor) => actor.role).sort()).toEqual(['customer', 'customer', 'restaurant', 'restaurant', 'rider', 'rider']);
    const riders = await pool.query(`SELECT r.actor_id, r.capacity,
      ST_DWithin(p.position, ST_SetSRID(ST_MakePoint($2,$3),4326)::geography,100) AS nearby,
      p.last_seen <= clock_timestamp() AND p.last_seen > clock_timestamp()-interval '60 seconds' AS fresh
      FROM riders r JOIN rider_positions p ON p.rider_id=r.actor_id WHERE r.actor_id=ANY($1::uuid[])`,
      [actors.riders.map((actor) => actor.id), near.lng, near.lat]);
    expect(riders.rows).toHaveLength(2);
    for (const row of riders.rows) expect(row).toMatchObject({ capacity: 2, nearby: true, fresh: true });
    expect(actors.riders.every((actor) => actor.capacity === 2)).toBe(true);
    const docs = (await instance.inject({ method: 'GET', url: '/docs' })).json();
    expect(docs.components.securitySchemes.bearerAuth).toMatchObject({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' });
    expect(docs.paths['/api/orders'].post.security).toEqual([{ bearerAuth: [] }]);
    expect(docs.paths['/api/orders/{id}'].get.security).toEqual([{ bearerAuth: [] }]);
    expect(docs.paths['/api/orders/{id}/status'].post.security).toEqual([{ bearerAuth: [] }]);
    expect(docs.paths['/api/eval/actors'].post.security).toEqual([]);
  });

  it('strictly rejects invalid actor counts, capacity, coordinates and any admin or role override', async () => {
    const instance = app();
    const invalid = [
      { ...seedRequest, riders: -1 }, { ...seedRequest, riders: 501 }, { ...seedRequest, riders: 1.5 },
      { ...seedRequest, riders: '2' }, { ...seedRequest, riders: 500, restaurants: 500, customers: 1 },
      { ...seedRequest, riders: 0, restaurants: 0, customers: 0 },
      { ...seedRequest, rider_capacity: 0 }, { ...seedRequest, rider_capacity: 101 },
      { ...seedRequest, near: { lat: 91, lng: 0 } }, { ...seedRequest, near: { lat: 0, lng: 181 } },
      { ...seedRequest, near: { ...near, admin: true } }, { ...seedRequest, admin: 1 },
      { ...seedRequest, admins: 1 }, { ...seedRequest, role: 'admin' },
    ];
    for (const payload of invalid) {
      const res = await instance.inject({ method: 'POST', url: '/api/eval/actors', remoteAddress: newIp(), payload });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: { code: 'VALIDATION_ERROR', message: 'Invalid request' } });
    }
  });

  it('accepts evaluator-sized batches and persists requested rider capacities', async () => {
    const actors = await seed(app(), { riders: 100, customers: 300, restaurants: 1, near, rider_capacity: 3 });
    expect(actors.riders).toHaveLength(100);
    expect(actors.customers).toHaveLength(300);
    expect(actors.restaurants).toHaveLength(1);
    const result = await pool.query('SELECT count(*)::int AS count FROM riders WHERE actor_id=ANY($1::uuid[]) AND capacity=3', [actors.riders.map((rider) => rider.id)]);
    expect(result.rows[0]?.count).toBe(100);
  });

  it('rolls back all actor and rider records if token issuance fails', async () => {
    const issued: string[] = [];
    const signer = new JwtService({ secret, ttlSeconds: 3600 });
    const issue = signer.issue.bind(signer);
    // Controlled signer failure tests an actual database rollback without a production bypass.
    signer.issue = async (principal) => {
      issued.push(principal.id);
      actorIds.push(principal.id);
      if (principal.role === 'restaurant') throw new Error('Fixture signing failure');
      return issue(principal);
    };
    await expect(new EvalActorService(pool, signer).seed(seedRequest)).rejects.toThrow('Fixture signing failure');
    expect(issued.length).toBe(seedRequest.riders + seedRequest.restaurants + seedRequest.customers);
    expect((await pool.query('SELECT id FROM actors WHERE id=ANY($1::uuid[])', [issued])).rowCount).toBe(0);
    expect((await pool.query('SELECT actor_id FROM riders WHERE actor_id=ANY($1::uuid[])', [issued])).rowCount).toBe(0);
    expect((await pool.query('SELECT rider_id FROM rider_positions WHERE rider_id=ANY($1::uuid[])', [issued])).rowCount).toBe(0);
  });

  it('shares the 60/min source limit across instances, ignores spoofed forwarded IPs and expires old records', async () => {
    const first = app();
    const second = app();
    const ip = newIp();
    const old = newIp();
    const time = await pool.query<{ second: number }>("SELECT extract(second FROM clock_timestamp())::int AS second");
    // Avoid crossing the real database minute boundary between the seeded limit and requests.
    if ((time.rows[0]?.second ?? 0) >= 55) await new Promise((resolve) => setTimeout(resolve, 6500));
    await pool.query("INSERT INTO eval_rate_limits(source_ip,window_start,request_count) VALUES ($1,date_trunc('minute',clock_timestamp()),59)", [ip]);
    await pool.query("INSERT INTO eval_rate_limits(source_ip,window_start,request_count) VALUES ($1,date_trunc('minute',clock_timestamp())-interval '11 minutes',1)", [old]);
    const payload = { ...seedRequest, riders: 0, restaurants: 0, customers: 1 };
    const results = await Promise.all([
      first.inject({ method: 'POST', url: '/api/eval/actors', remoteAddress: ip, headers: { 'x-forwarded-for': '203.0.113.1' }, payload }),
      second.inject({ method: 'POST', url: '/api/eval/actors', remoteAddress: ip, headers: { 'x-forwarded-for': '203.0.113.2' }, payload }),
    ]);
    expect(results.map((result) => result.statusCode).sort()).toEqual([200, 429]);
    const success = results.find((result) => result.statusCode === 200);
    if (success) retain(success.json<Actors>());
    expect(results.find((result) => result.statusCode === 429)?.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect((await pool.query('SELECT request_count FROM eval_rate_limits WHERE source_ip=$1', [ip])).rows).toEqual([{ request_count: 60 }]);
    expect((await pool.query('SELECT source_ip FROM eval_rate_limits WHERE source_ip=$1', [old])).rowCount).toBe(0);
  });
});

describe('JWT authenticated order endpoints', () => {
  it('rejects unauthenticated, expired, invalid, unknown and mismatched-role JWTs', async () => {
    const instance = app();
    const actors = await seed(instance);
    const customer = actors.customers[0]!;
    const url = '/api/orders/' + randomUUID();
    const now = Math.floor(Date.now() / 1000);
    const expired = await new SignJWT({ role: 'customer' }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(customer.id).setIssuer('tomato-live').setAudience('tomato-live-api')
      .setIssuedAt(now - 3600).setExpirationTime(now - 1).sign(new TextEncoder().encode(secret));
    const wrongRole = await jwt.issue({ id: customer.id, role: 'admin' });
    const unknown = await jwt.issue({ id: randomUUID(), role: 'customer' });
    const token = customer.token;
    const parts = token.split('.');
    const signature = parts[2]!;
    const tampered = `${parts[0]}.${parts[1]}.${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
    for (const headers of [{}, { authorization: 'Bearer bogus' }, { authorization: 'Bearer ' + expired },
      { authorization: 'Bearer ' + wrongRole }, { authorization: 'Bearer ' + unknown }, { authorization: 'Bearer ' + tampered }]) {
      const result = await instance.inject({ method: 'GET', url, headers });
      expect(result.statusCode).toBe(401);
      expect(result.json()).toEqual({ error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } });
      expect(result.headers['www-authenticate']).toBe('Bearer');
    }
  });

  it('enforces customer, restaurant and rider ownership through all existing order routes', async () => {
    const instance = app();
    const actors = await seed(instance);
    const [customer, foreignCustomer] = actors.customers as [TokenActor, TokenActor];
    const [restaurant, foreignRestaurant] = actors.restaurants as [TokenActor, TokenActor];
    const [rider, foreignRider] = actors.riders as [RiderActor, RiderActor];
    for (const actor of [restaurant, rider]) {
      const forbidden = await instance.inject({ method: 'POST', url: '/api/orders', headers: { ...auth(actor), 'Idempotency-Key': 'forbidden' }, payload: { restaurant_id: restaurant.id, total: 10 } });
      expect(forbidden.statusCode).toBe(403);
    }
    const creation = await instance.inject({ method: 'POST', url: '/api/orders', headers: { ...auth(customer), 'Idempotency-Key': 'order-key' }, payload: { restaurant_id: restaurant.id, total: 10 } });
    expect(creation.statusCode).toBe(201);
    const body = creation.json<{ id: string; status: string; total: number }>();
    const orderUrl = '/api/orders/' + body.id;
    const statusUrl = orderUrl + '/status';
    expect((await instance.inject({ method: 'GET', url: orderUrl, headers: auth(customer) })).json()).toEqual(body);
    for (const actor of [foreignCustomer, foreignRestaurant, rider, foreignRider]) {
      expect((await instance.inject({ method: 'GET', url: orderUrl, headers: auth(actor) })).statusCode).toBe(404);
    }
    const status = (actor: TokenActor, target: string) => instance.inject({ method: 'POST', url: statusUrl, headers: auth(actor), payload: { status: target } });
    expect((await status(foreignCustomer, 'CANCELLED')).statusCode).toBe(404);
    expect((await status(foreignRestaurant, 'ACCEPTED')).statusCode).toBe(404);
    expect((await status(customer, 'ACCEPTED')).statusCode).toBe(403);
    expect((await status(restaurant, 'ACCEPTED')).json()).toMatchObject({ error: { code: 'PAYMENT_REQUIRED' } });
    // Payment and assignment are isolated persisted fixtures, not production bypasses.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const event = randomUUID();
      await client.query('INSERT INTO payment_events(provider_event_id,order_id,verified_at,amount) VALUES ($1,$2,clock_timestamp(),10)', [event, body.id]);
      await client.query("UPDATE orders SET payment_state='PAID',paid_event_id=$1 WHERE id=$2", [event, body.id]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
    expect((await status(restaurant, 'ACCEPTED')).statusCode).toBe(200);
    expect((await status(foreignRestaurant, 'READY')).statusCode).toBe(404);
    expect((await status(restaurant, 'READY')).statusCode).toBe(200);
    await pool.query('INSERT INTO assignments(order_id,rider_id) VALUES ($1,$2)', [body.id, rider.id]);
    expect((await instance.inject({ method: 'GET', url: orderUrl, headers: auth(rider) })).statusCode).toBe(200);
    expect((await status(foreignRider, 'PICKED_UP')).statusCode).toBe(404);
    expect((await status(rider, 'PICKED_UP')).statusCode).toBe(200);
    expect((await status(rider, 'DELIVERED')).statusCode).toBe(200);
  });

  it('issues admin tokens only through trusted existing-actor provisioning and applies admin permissions', async () => {
    const instance = app();
    const actors = await seed(instance);
    const customer = actors.customers[0]!;
    const restaurant = actors.restaurants[0]!;
    const adminId = randomUUID();
    await pool.query("INSERT INTO actors(id,role) VALUES ($1,'admin')", [adminId]);
    actorIds.push(adminId);
    const admin = { id: adminId, token: await issueForActor(pool, jwt, adminId) };
    expect(await jwt.verifyAuthorization(auth(admin).authorization)).toEqual({ id: adminId, role: 'admin' });
    await expect(issueForActor(pool, jwt, randomUUID())).rejects.toMatchObject({ statusCode: 404 });
    const payload = { restaurant_id: restaurant.id, total: 1 };
    const forbidden = await instance.inject({ method: 'POST', url: '/api/orders', headers: { ...auth(admin), 'Idempotency-Key': 'admin-key' }, payload });
    expect(forbidden.statusCode).toBe(403);
    const created = await instance.inject({ method: 'POST', url: '/api/orders', headers: { ...auth(customer), 'Idempotency-Key': 'customer-key' }, payload });
    const id = created.json<{ id: string }>().id;
    expect((await instance.inject({ method: 'GET', url: '/api/orders/' + id, headers: auth(admin) })).statusCode).toBe(200);
    expect((await instance.inject({ method: 'POST', url: '/api/orders/' + id + '/status', headers: auth(admin), payload: { status: 'CANCELLED' } })).statusCode).toBe(200);
  });
});
