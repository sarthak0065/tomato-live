import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { buildApp } from '../../src/app/app.js';
import { ApiRateLimiter } from '../../src/app/rate-limit.js';
import { createAuthenticationResolver } from '../../src/auth/actors.js';
import { JwtService } from '../../src/auth/jwt.js';
import { createAbusePool, createPool, isDatabaseReady } from '../../src/db/pool.js';
import { migrate } from '../../src/db/migrate.js';
import { EvalActorService } from '../../src/eval/service.js';
import { OrderService } from '../../src/orders/service.js';
import { DispatchService } from '../../src/dispatch/service.js';
import { startDispatchWorker } from '../../src/dispatch/worker.js';

let admin: Pool, pool: Pool, abusePool: Pool, schema: string, scopedUrl: string;
const secret = randomBytes(32).toString('hex');
const jwt = new JwtService({ secret, ttlSeconds: 3600 });
const policy = { actor: 2, authFailure: 2, webhook: 2, webhookInvalid: 2 };
let apps: FastifyInstance[];

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('Dedicated test database required');
  admin = createPool(url, 2); await migrate(admin);
  schema = `ratelimit_${randomUUID().replaceAll('-', '')}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const scoped = new URL(url); scoped.searchParams.set('options', `-c search_path=${schema},public`);
  scopedUrl = scoped.toString(); pool = createPool(scopedUrl, 10); abusePool = createAbusePool(scopedUrl); await migrate(pool);
});
beforeEach(async () => {
  apps = [];
  await pool.query('TRUNCATE api_rate_limits');
  // Keep the short quota scenarios within one fixed minute, including the SSE poll test.
  const remaining = await pool.query<{ ms: number }>("SELECT (60000-extract(epoch FROM statement_timestamp()-date_trunc('minute',statement_timestamp()))*1000)::int AS ms");
  if (remaining.rows[0]!.ms < 5000) await new Promise(resolve => setTimeout(resolve, remaining.rows[0]!.ms + 50));
});
afterEach(async () => { await Promise.all(apps.map(app => app.close())); });
afterAll(async () => { await Promise.all([pool?.end(), abusePool?.end()]); if (schema) await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await admin?.end(); });

function app(limits = policy) {
  const rateLimiter = new ApiRateLimiter(pool, abusePool, limits);
  const authenticate = createAuthenticationResolver(pool, jwt, rateLimiter);
  const instance = buildApp({ readiness: () => isDatabaseReady(pool), logLevel: 'silent',
    orders: { service: new OrderService(pool), authenticate },
    evalActors: { service: new EvalActorService(pool, jwt), enabled: true },
    payments: { pool, secret, rateLimiter }, tracking: { pool, authenticate },
  });
  apps.push(instance); return instance;
}

async function actors() {
  const result = await new EvalActorService(pool, jwt).seed({ riders: 0, restaurants: 1, customers: 2,
    near: { lat: 19, lng: 72 }, rider_capacity: 2 });
  return { customer: result.customers[0]!, second: result.customers[1]!, restaurant: result.restaurants[0]! };
}

const missingOrder = () => `/api/orders/${randomUUID()}`;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

describe('database-backed API rate limiting (B3)', () => {
  it('verifies persisted identity and admits an actor with one database round trip', async () => {
    const a = app(); const { customer } = await actors();
    const query = vi.spyOn(pool, 'query');
    try {
      expect((await a.inject({ url: missingOrder(), headers: bearer(customer.token) })).statusCode).toBe(404);
      const admissionQueries = query.mock.calls.filter(([sql]) => typeof sql === 'string' &&
        (/SELECT id,role FROM actors WHERE id=/.test(sql) || /INSERT INTO api_rate_limits/.test(sql)));
      expect(admissionQueries).toHaveLength(1);
    } finally { query.mockRestore(); }
    const forgedRole = await jwt.issue({ id: customer.id, role: 'admin' });
    expect((await a.inject({ url: missingOrder(), headers: bearer(forgedRole) })).statusCode).toBe(401);
    expect((await pool.query('SELECT request_count FROM api_rate_limits WHERE scope=$1 AND subject=$2', ['actor', customer.id])).rows[0].request_count).toBe(1);
  });

  it('enforces a verified actor quota atomically across API instances, IPs and routes', async () => {
    const a = app(), b = app(); const { customer, second, restaurant } = await actors();
    const requests = Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).inject({ method: 'POST', url: '/api/orders',
      headers: { ...bearer(customer.token), 'idempotency-key': randomUUID() }, remoteAddress: `198.18.0.${i + 1}`,
      payload: { restaurant_id: restaurant.id, total: 10 } }));
    const results = await Promise.all(requests);
    expect(results.filter(r => r.statusCode === 201)).toHaveLength(2);
    const limited = results.filter(r => r.statusCode === 429);
    expect(limited).toHaveLength(10);
    expect(limited[0]!.headers['retry-after']).toBe('60');
    expect(limited[0]!.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect((await pool.query('SELECT count(*)::int AS n FROM orders WHERE customer_id=$1', [customer.id])).rows[0].n).toBe(2);
    expect((await b.inject({ method: 'GET', url: missingOrder(), headers: bearer(customer.token) })).statusCode).toBe(429);
    expect((await a.inject({ method: 'GET', url: missingOrder(), headers: bearer(second.token) })).statusCode).toBe(404);
    expect((await a.inject('/health')).statusCode).toBe(200);
  });

  it('limits failed authentication by direct source without trusting forwarded IP or blocking valid actors', async () => {
    const a = app(), b = app(); const ip = '198.18.1.1';
    for (let i = 0; i < 2; i++) expect((await a.inject({ url: missingOrder(), remoteAddress: ip, headers: { authorization: 'Bearer a.b.c', 'x-forwarded-for': `203.0.113.${i + 1}` } })).statusCode).toBe(401);
    const limited = await b.inject({ url: missingOrder(), remoteAddress: ip, headers: { authorization: 'Bearer a.b.c', 'x-forwarded-for': '203.0.113.99' } });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBe('60');
    expect((await b.inject({ url: missingOrder(), remoteAddress: '198.18.1.2' })).statusCode).toBe(401);
    const { customer } = await actors();
    expect((await a.inject({ url: missingOrder(), remoteAddress: ip, headers: bearer(customer.token) })).statusCode).toBe(404);
  });

  it('keeps invalid webhook traffic separate from signed callbacks on the same direct source', async () => {
    const a = app(), b = app();
    const { customer, restaurant } = await actors();
    const orderId = (await new OrderService(pool).create({ id: customer.id, role: 'customer' }, randomUUID(), { restaurant_id: restaurant.id, total: 10 })).body.id;
    const send = (instance: FastifyInstance) => instance.inject({ method: 'POST', url: '/api/payments/webhook', remoteAddress: '198.18.2.1', headers: { 'x-forwarded-for': '203.0.113.10' }, payload: {} });
    expect((await send(a)).statusCode).toBe(400);
    expect((await send(b)).statusCode).toBe(400);
    const limited = await send(a);
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    const raw = JSON.stringify({ id: randomUUID(), type: 'payment.succeeded', data: { order_id: orderId, amount: 10 } });
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest('hex');
    const valid = (instance: FastifyInstance) => instance.inject({ method: 'POST', url: '/api/payments/webhook', remoteAddress: '198.18.2.1',
      headers: { 'content-type': 'application/json', 'x-signature': `t=${timestamp},v1=${signature}`, 'x-forwarded-for': '203.0.113.20' }, payload: raw });
    expect((await valid(b)).statusCode).toBe(200);
    expect((await valid(a)).statusCode).toBe(409);
    expect((await valid(b)).statusCode).toBe(409);
    expect((await pool.query('SELECT payment_state FROM orders WHERE id=$1', [orderId])).rows[0].payment_state).toBe('PAID');
    expect((await pool.query('SELECT count(*)::int n FROM payment_events WHERE order_id=$1', [orderId])).rows[0].n).toBe(1);
    expect((await a.inject({ method: 'POST', url: '/api/payments/webhook', remoteAddress: '198.18.2.1',
      headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ tooLarge: 'x'.repeat(1024 * 1024) }) })).statusCode).toBe(413);
    expect((await a.inject({ url: missingOrder(), remoteAddress: '198.18.2.1' })).statusCode).toBe(401);
  });

  it('preserves new payment admission during signed replays and rolls back a quota rejection', async () => {
    const a = app(), b = app(); const { customer, restaurant } = await actors();
    const service = new OrderService(pool);
    const ids = await Promise.all(Array.from({ length: 3 }, async () =>
      (await service.create({ id: customer.id, role: 'customer' }, randomUUID(), { restaurant_id: restaurant.id, total: 10 })).body.id));
    const eventId = randomUUID();
    const signed = (instance: FastifyInstance, orderId: string, id: string) => {
      const raw = JSON.stringify({ id, type: 'payment.succeeded', data: { order_id: orderId, amount: 10 } });
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = createHmac('sha256', secret).update(`${timestamp}.${raw}`).digest('hex');
      return instance.inject({ method: 'POST', url: '/api/payments/webhook', remoteAddress: '198.18.5.1',
        headers: { 'content-type': 'application/json', 'x-signature': `t=${timestamp},v1=${signature}` }, payload: raw });
    };
    const replayRace = await Promise.all(Array.from({ length: 8 }, (_, i) => signed(i % 2 ? a : b, ids[0]!, eventId)));
    expect(replayRace.map(r => r.statusCode).sort()).toEqual([200, 409, 409, 409, 409, 409, 409, 409]);
    expect((await signed(b, ids[1]!, eventId)).statusCode).toBe(409);
    expect((await signed(b, ids[1]!, randomUUID())).statusCode).toBe(200);
    const rejectedId = randomUUID();
    const rejected = await signed(a, ids[2]!, rejectedId);
    expect(rejected.statusCode).toBe(429);
    expect(rejected.headers['retry-after']).toBe('60');
    expect((await pool.query('SELECT payment_state FROM orders WHERE id=$1', [ids[2]])).rows[0].payment_state).toBe('UNPAID');
    expect((await pool.query('SELECT 1 FROM payment_events WHERE provider_event_id=$1', [rejectedId])).rowCount).toBe(0);
    expect((await pool.query("SELECT request_count FROM api_rate_limits WHERE scope='webhook' AND subject='198.18.5.1'")).rows[0].request_count).toBe(2);
    await pool.query("UPDATE api_rate_limits SET window_start=clock_timestamp()-interval '2 minutes' WHERE scope='webhook' AND subject='198.18.5.1'");
    expect((await signed(b, ids[2]!, rejectedId)).statusCode).toBe(200);
  });

  it('keeps authenticated order reads available while failed authentication accounting is contended', async () => {
    const a = app(); const { customer, restaurant } = await actors();
    const orderId = (await new OrderService(pool).create({ id: customer.id, role: 'customer' }, randomUUID(), { restaurant_id: restaurant.id, total: 10 })).body.id;
    const ip = '198.18.6.1';
    await pool.query("INSERT INTO api_rate_limits VALUES ('auth_failure',$1,date_trunc('minute',clock_timestamp()),2)", [ip]);
    const lock = await pool.connect();
    let requests: Promise<{ statusCode: number }>[] = [];
    try {
      await lock.query('BEGIN');
      await lock.query("SELECT * FROM api_rate_limits WHERE scope='auth_failure' AND subject=$1 FOR UPDATE", [ip]);
      const pid = (await lock.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      const start = performance.now();
      requests = Array.from({ length: 9 }, () => a.inject({ url: missingOrder(), remoteAddress: ip }));
      const deadline = Date.now() + 1500;
      let waiting = 0;
      while (waiting === 0 && Date.now() < deadline) {
        waiting = (await admin.query('SELECT count(*)::int n FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))', [pid])).rows[0].n;
        if (!waiting) await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(waiting).toBeGreaterThan(0);
      expect(abusePool.totalCount).toBeLessThanOrEqual(2);
      expect(abusePool.waitingCount).toBe(0);
      const valid = await a.inject({ url: `/api/orders/${orderId}`, remoteAddress: ip, headers: bearer(customer.token) });
      expect(valid.statusCode).toBe(200);
      expect((await Promise.all(requests)).map(r => r.statusCode)).toEqual(Array(9).fill(429));
      expect(performance.now() - start).toBeLessThan(1500);
    } finally { await lock.query('ROLLBACK'); lock.release(); await Promise.all(requests); }
  });

  it('resets expired minute buckets and removes old inactive buckets', async () => {
    const a = app(); const { customer } = await actors();
    await pool.query("INSERT INTO api_rate_limits(scope,subject,window_start,request_count) VALUES ('actor',$1,clock_timestamp()-interval '2 minutes',2),('auth_failure','198.18.3.1',clock_timestamp()-interval '30 minutes',2)", [customer.id]);
    expect((await a.inject({ url: missingOrder(), headers: bearer(customer.token) })).statusCode).toBe(404);
    expect((await pool.query('SELECT request_count FROM api_rate_limits WHERE scope=$1 AND subject=$2', ['actor', customer.id])).rows[0].request_count).toBe(1);
    expect((await pool.query('SELECT 1 FROM api_rate_limits WHERE subject=$1', ['198.18.3.1'])).rowCount).toBe(1);
    expect(await new ApiRateLimiter(pool, abusePool, policy).cleanupExpired()).toBe(1);
    expect((await pool.query('SELECT 1 FROM api_rate_limits WHERE subject=$1', ['198.18.3.1'])).rowCount).toBe(0);
    expect((await a.inject({ url: missingOrder(), headers: bearer(customer.token) })).statusCode).toBe(404);
    expect((await a.inject({ url: missingOrder(), headers: bearer(customer.token) })).statusCode).toBe(429);
  });

  it('admits unrelated requests and cleans unlocked stale rows while another expired row is locked', async () => {
    const a = app(); const { customer } = await actors(); const limiter = new ApiRateLimiter(pool, abusePool, policy);
    await pool.query("INSERT INTO api_rate_limits(scope,subject,window_start,request_count) VALUES ('webhook','198.18.4.1',clock_timestamp()-interval '30 minutes',2),('webhook','198.18.4.2',clock_timestamp()-interval '20 minutes',2),('webhook','198.18.4.3',date_trunc('minute',clock_timestamp()),1)");
    const lock = await pool.connect(); let pending: Promise<unknown> | undefined;
    try {
      await lock.query('BEGIN'); await lock.query("SELECT * FROM api_rate_limits WHERE subject='198.18.4.1' FOR UPDATE");
      const request = a.inject({ url: missingOrder(), headers: bearer(customer.token) });
      pending = request;
      const reply = await Promise.race([request, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Unrelated admission blocked on stale quota row')), 1500))]);
      expect(reply.statusCode).toBe(404);
      const cleanup = limiter.cleanupExpired(); pending = cleanup;
      expect(await Promise.race([cleanup, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Quota cleanup blocked on locked row')), 1500))])).toBe(1);
      expect((await pool.query("SELECT subject FROM api_rate_limits WHERE scope='webhook' ORDER BY subject")).rows.map(row => row.subject)).toEqual(['198.18.4.1','198.18.4.3']);
    } finally { await lock.query('ROLLBACK'); lock.release(); await pending?.catch(() => {}); }
    expect(await limiter.cleanupExpired()).toBe(1);
    expect((await pool.query("SELECT subject FROM api_rate_limits WHERE scope='webhook'")).rows.map(row => row.subject)).toEqual(['198.18.4.3']);
  });

  it('enforces one remaining actor slot across two separate OS processes under observed row contention', async () => {
    const { customer } = await actors(); const limiter = new ApiRateLimiter(pool, abusePool, policy);
    await limiter.admitActor({ id: customer.id, role: 'customer' });
    const lock = await pool.connect(); let contenders: Promise<{ stdout: string }>[] = []; let waiting = 0;
    try {
      await lock.query('BEGIN'); await lock.query('SELECT * FROM api_rate_limits WHERE scope=$1 AND subject=$2 FOR UPDATE', ['actor', customer.id]);
      const pid = (await lock.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      const code = `import {createPool,createAbusePool} from './src/db/pool.ts'; import {ApiRateLimiter} from './src/app/rate-limit.ts'; const p=createPool(process.env.B3_TEST_URL,2), abuse=createAbusePool(process.env.B3_TEST_URL); try {const l=new ApiRateLimiter(p,abuse,{actor:2,authFailure:2,webhook:2,webhookInvalid:2});try{console.log(JSON.stringify({admitted:await l.admitActor({id:process.env.B3_TEST_ID,role:'customer'})}));}catch(e){console.log(JSON.stringify({status:e.statusCode,code:e.code}));}}finally{await Promise.all([p.end(),abuse.end()]);}`;
      contenders = Array.from({ length: 2 }, () => promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code], { env: { ...process.env, B3_TEST_URL: scopedUrl, B3_TEST_ID: customer.id }, timeout: 8000 }));
      const deadline = Date.now() + 4000;
      while (waiting < 2 && Date.now() < deadline) {
        waiting = (await pool.query<{ n: number }>(`WITH RECURSIVE blocked(pid) AS (SELECT pid FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid)) UNION SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid=ANY(pg_blocking_pids(a.pid))) SELECT count(*)::int n FROM blocked`, [pid])).rows[0]!.n;
        if (waiting < 2) await new Promise(resolve => setTimeout(resolve, 25));
      }
    } finally { await lock.query('ROLLBACK'); lock.release(); }
    const results = (await Promise.all(contenders)).map(result => JSON.parse(result.stdout.trim()));
    expect(waiting).toBeGreaterThanOrEqual(2);
    expect(results).toEqual(expect.arrayContaining([{ admitted: true }, { status: 429, code: 'RATE_LIMITED' }]));
    expect((await pool.query('SELECT request_count FROM api_rate_limits WHERE scope=$1 AND subject=$2', ['actor', customer.id])).rows[0].request_count).toBe(2);
  });

  it('bounds cleanup batches across concurrent sweepers and retries remaining rows via worker maintenance', async () => {
    await pool.query("INSERT INTO api_rate_limits(scope,subject,window_start,request_count) SELECT 'auth_failure','stale-'||i,clock_timestamp()-interval '30 minutes',1 FROM generate_series(1,2001) i");
    await pool.query("INSERT INTO api_rate_limits VALUES ('auth_failure','active',date_trunc('minute',clock_timestamp()),1)");
    const first = new ApiRateLimiter(pool, abusePool, policy), second = new ApiRateLimiter(pool, abusePool, policy);
    expect(await Promise.all([first.cleanupExpired(), second.cleanupExpired()])).toEqual([1000,1000]);
    const errors: string[] = [];
    const worker = startDispatchWorker(new DispatchService(pool, 5000), () => errors.push('dispatch'), {
      run: () => first.cleanupExpired(), intervalMs: 25, onError: () => errors.push('cleanup'),
    });
    try {
      const deadline = Date.now()+2000;
      while ((await pool.query("SELECT 1 FROM api_rate_limits WHERE subject LIKE 'stale-%'")).rowCount && Date.now()<deadline) await new Promise(resolve => setTimeout(resolve, 25));
      expect((await pool.query("SELECT subject FROM api_rate_limits")).rows).toEqual([{ subject: 'active' }]);
      expect(errors).toEqual([]);
    } finally { await worker.stop(); }
  });

  it('charges an SSE connection once while continuing to revalidate authorization on later polls', async () => {
    const a = app({ ...policy, actor: 1 }); const { customer, restaurant } = await actors();
    const orderId = (await new OrderService(pool).create({ id: customer.id, role: 'customer' }, randomUUID(), { restaurant_id: restaurant.id, total: 10 })).body.id;
    const url = await a.listen({ host: '127.0.0.1', port: 0 });
    const controller = new AbortController();
    try {
      const response = await fetch(`${url}/api/orders/${orderId}/track`, { headers: bearer(customer.token), signal: controller.signal });
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('event: snapshot');
      await new Promise(resolve => setTimeout(resolve, 1200));
      expect((await pool.query('SELECT request_count FROM api_rate_limits WHERE scope=$1 AND subject=$2', ['actor', customer.id])).rows[0].request_count).toBe(1);
      const exhausted = await fetch(`${url}/api/orders/${orderId}/track`, { headers: bearer(customer.token) });
      expect(exhausted.status).toBe(429);
      await exhausted.body?.cancel();
      // Another legitimate committed change must still arrive on the existing connection.
      await new OrderService(pool).changeStatus({ id: customer.id, role: 'customer' }, orderId, { status: 'CANCELLED' });
      const received = await Promise.race([reader.read(), new Promise<never>((_, reject) => setTimeout(() => reject(new Error('SSE event not received')), 3000))]);
      expect(new TextDecoder().decode(received.value)).toContain('CANCELLED');
    } finally { controller.abort(); }
  });
});
