import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool, PoolClient } from 'pg';
import { createPool, isDatabaseReady } from '../../src/db/pool.js';
import { migrate } from '../../src/db/migrate.js';
import { buildApp } from '../../src/app/app.js';

let pool: Pool;
let client: PoolClient;
const connectionString = process.env.TEST_DATABASE_URL;

async function actor(role: string) {
  const id = randomUUID();
  await client.query('INSERT INTO actors(id, role) VALUES ($1, $2)', [id, role]);
  return id;
}
async function rider(capacity = 2) {
  const id = await actor('rider');
  await client.query('INSERT INTO riders(actor_id, capacity) VALUES ($1, $2)', [id, capacity]);
  return id;
}
async function order() {
  const id = randomUUID();
  const customer = await actor('customer');
  const restaurant = await actor('restaurant');
  await client.query('INSERT INTO orders(id, customer_id, restaurant_id, total) VALUES ($1,$2,$3,12.50)', [id, customer, restaurant]);
  return { id, customer, restaurant };
}
async function rejected(sql: string, params: unknown[], code: string) {
  await client.query('SAVEPOINT expected_failure');
  try {
    await expect(client.query(sql, params)).rejects.toMatchObject({ code });
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT expected_failure');
    await client.query('RELEASE SAVEPOINT expected_failure');
  }
}

beforeAll(async () => {
  if (!connectionString) throw new Error('TEST_DATABASE_URL is required for real database integration tests');
  const database = new URL(connectionString).pathname;
  if (!database.endsWith('_test')) throw new Error('Use a dedicated database whose name ends in _test');
  pool = createPool(connectionString, 5);
  await Promise.all([migrate(pool), migrate(pool)]);
});
afterAll(async () => { await pool?.end(); });
beforeEach(async () => {
  client = await pool.connect();
  await client.query('BEGIN');
});
afterEach(async () => {
  if (client) {
    await client.query('ROLLBACK');
    client.release();
  }
});

describe('PostgreSQL/PostGIS foundation', () => {
  it('applies migrations once, detects PostGIS and reports real readiness', async () => {
    await expect(migrate(pool)).resolves.toEqual([]);
    const result = await client.query<{ version: string }>('SELECT PostGIS_Version() AS version');
    expect(result.rows[0]?.version).toMatch(/^\d+\.\d+/);
    expect(await isDatabaseReady(pool)).toBe(true);
    const app = buildApp({ readiness: () => isDatabaseReady(pool), logLevel: 'silent' });
    try {
      expect((await app.inject({ method: 'GET', url: '/ready' })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });
  it('requires a positive capacity and a rider actor', async () => {
    const id = await actor('rider');
    await rejected('INSERT INTO riders(actor_id,capacity) VALUES ($1,0)', [id], '23514');
    const customer = await actor('customer');
    await rejected('INSERT INTO riders(actor_id,capacity) VALUES ($1,2)', [customer], '23503');
  });
  it('stores a current geography point and computes real spatial distance', async () => {
    const id = await rider();
    await client.query('INSERT INTO rider_positions(rider_id,position) VALUES ($1,ST_SetSRID(ST_MakePoint(77.2,28.6),4326)::geography)', [id]);
    const result = await client.query<{ distance: number }>('SELECT ST_Distance(position,ST_SetSRID(ST_MakePoint(77.2,28.6),4326)::geography) AS distance FROM rider_positions WHERE rider_id=$1', [id]);
    expect(result.rows[0]?.distance).toBe(0);
    await rejected('INSERT INTO rider_positions(rider_id,position) VALUES ($1,ST_SetSRID(ST_MakePoint(77.3,28.6),4326)::geography)', [id], '23505');
  });
  it('validates status, exact amounts and the unpaid acceptance gate', async () => {
    const { id } = await order();
    await rejected("UPDATE orders SET status='INVALID' WHERE id=$1", [id], '23514');
    await rejected('UPDATE orders SET total=12.501 WHERE id=$1', [id], '23514');
    await rejected("UPDATE orders SET status='ACCEPTED' WHERE id=$1", [id], '23514');
  });
  it('enforces actor-scoped idempotency keys', async () => {
    const { id, customer } = await order();
    const insert = 'INSERT INTO order_idempotency(actor_id,idempotency_key,request_digest,order_id) VALUES ($1,$2,$3,$4)';
    await client.query(insert, [customer, 'key', 'digest', id]);
    await rejected(insert, [customer, 'key', 'another', id], '23505');
  });
  it('enforces unique payment event IDs and one successful payment per order', async () => {
    const first = await order();
    const second = await order();
    const insert = 'INSERT INTO payment_events(provider_event_id,order_id,verified_at,amount) VALUES ($1,$2,clock_timestamp(),12.50)';
    await client.query(insert, ['evt-' + first.id, first.id]);
    await rejected(insert, ['evt-' + first.id, second.id], '23505');
    await rejected(insert, ['new-' + first.id, first.id], '23505');
    await rejected("UPDATE orders SET payment_state='PAID',paid_event_id=$1 WHERE id=$2", ['evt-' + first.id, second.id], '23503');
    await client.query("UPDATE orders SET payment_state='PAID',paid_event_id=$1,status='ACCEPTED' WHERE id=$2", ['evt-' + first.id, first.id]);
  });
  it('permits only one pending offer per order', async () => {
    const { id } = await order();
    const first = await rider();
    const second = await rider();
    const insert = 'INSERT INTO offers(order_id,rider_id,expires_at) VALUES ($1,$2,clock_timestamp()+interval \'30 seconds\')';
    await client.query(insert, [id, first]);
    await rejected(insert, [id, second], '23505');
    await client.query("UPDATE offers SET state='EXPIRED' WHERE order_id=$1", [id]);
    await client.query(insert, [id, second]);
  });
  it('permits only one active assignment for each order', async () => {
    const { id } = await order();
    const first = await rider();
    const second = await rider();
    const insert = 'INSERT INTO assignments(order_id,rider_id) VALUES ($1,$2)';
    await client.query(insert, [id, first]);
    await rejected(insert, [id, second], '23505');
    await client.query('UPDATE assignments SET active=false,released_at=clock_timestamp() WHERE order_id=$1', [id]);
    await client.query(insert, [id, second]);
  });
  it('requires unique logical jobs, expiry offer references and coherent leases', async () => {
    const { id } = await order();
    const key = 'dispatch-' + id;
    const insert = "INSERT INTO dispatch_jobs(logical_key,kind,order_id,due_at) VALUES ($1,'DISPATCH',$2,clock_timestamp())";
    await client.query(insert, [key, id]);
    await rejected(insert, [key, id], '23505');
    await rejected("INSERT INTO dispatch_jobs(logical_key,kind,order_id,due_at) VALUES ($1,'EXPIRE_OFFER',$2,clock_timestamp())", ['expiry-' + id, id], '23514');
    await rejected("UPDATE dispatch_jobs SET state='RUNNING' WHERE logical_key=$1", [key], '23514');
  });
  it('enforces a unique per-order tracking sequence and includes essential indexes', async () => {
    const { id } = await order();
    const insert = "INSERT INTO tracking_events(order_id,sequence,event_type,payload) VALUES ($1,1,'status','{}')";
    await client.query(insert, [id]);
    await rejected(insert, [id], '23505');
    const indexes = await client.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE schemaname='public'");
    expect(indexes.rows.map((row) => row.indexname)).toEqual(expect.arrayContaining([
      'rider_positions_geography_idx', 'offers_one_pending_per_order_idx',
      'assignments_one_active_per_order_idx', 'assignments_active_rider_idx',
      'dispatch_jobs_due_idx', 'dispatch_jobs_lease_idx',
    ]));
  });
});
