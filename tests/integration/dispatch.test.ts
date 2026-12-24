import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { buildApp } from '../../src/app/app.js';
import { createAuthenticationResolver } from '../../src/auth/actors.js';
import { JwtService } from '../../src/auth/jwt.js';
import { createPool } from '../../src/db/pool.js';
import { migrate } from '../../src/db/migrate.js';
import { EvalActorService } from '../../src/eval/service.js';
import { OrderService } from '../../src/orders/service.js';
import { DispatchService } from '../../src/dispatch/service.js';
import { startDispatchWorker } from '../../src/dispatch/worker.js';
import { updateRiderLocation } from '../../src/riders/service.js';

let pool: Pool;
let adminPool: Pool;
let schema: string;
let jwt: JwtService;
const near = { lat: 28.6, lng: 77.2 };

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('Dedicated test database required');
  adminPool = createPool(url, 10);
  schema = `dispatch_test_${randomUUID().replaceAll('-', '')}`;
  await migrate(adminPool);
  await adminPool.query(`CREATE SCHEMA ${schema}`);
  const scoped = new URL(url);
  scoped.searchParams.set('options', `-c search_path=${schema},public`);
  pool = createPool(scoped.toString(), 24);
  await migrate(pool);
  jwt = new JwtService({ secret: randomBytes(32).toString('hex'), ttlSeconds: 3600 });
});
beforeEach(async () => { await pool.query('TRUNCATE actors CASCADE'); });
afterAll(async () => {
  await pool?.end();
  if (schema) await adminPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await adminPool?.end();
});

async function seed(riders = 2, capacity = 1) {
  const data = await new EvalActorService(pool, jwt).seed({ riders, restaurants: 1, customers: 1, near, rider_capacity: capacity });
  return { riders: data.riders, restaurant: data.restaurants[0]!, customer: data.customers[0]! };
}

async function ready(actors: Awaited<ReturnType<typeof seed>>, delivery?: {lat:number;lng:number}) {
  const service = new OrderService(pool);
  const id = (await service.create({ id: actors.customer.id, role: 'customer' }, randomUUID(), { restaurant_id: actors.restaurant.id, total: '10', ...(delivery ? { delivery_location: delivery } : {}) })).body.id;
  const eventId = randomUUID();
  await pool.query('INSERT INTO payment_events(provider_event_id,order_id,verified_at,amount) VALUES ($1,$2,clock_timestamp(),10)', [eventId, id]);
  await pool.query("UPDATE orders SET payment_state='PAID',paid_event_id=$2 WHERE id=$1", [id, eventId]);
  await service.changeStatus({ id: actors.restaurant.id, role: 'restaurant' }, id, { status: 'ACCEPTED' });
  await service.changeStatus({ id: actors.restaurant.id, role: 'restaurant' }, id, { status: 'READY' });
  return id;
}

function app() {
  const authenticate = createAuthenticationResolver(pool, jwt);
  const options = { readiness: async () => true, logLevel: 'silent', dispatch: { pool, authenticate, radiusMeters: 5000 } };
  return buildApp(options);
}

describe('dispatch HTTP contracts', () => {
  it('exposes scoped pending offer list with the exact HOOK2 response', async () => {
    const actors = await seed();
    const orderId = await ready(actors);
    const rider = actors.riders[0]!;
    const offer = (await pool.query<{ id: string }>("INSERT INTO offers(order_id,rider_id,expires_at) VALUES ($1,$2,clock_timestamp()+interval '30 seconds') RETURNING id", [orderId, rider.id])).rows[0]!;
    const instance = app();
    try {
      const response = await instance.inject({ method: 'GET', url: `/api/riders/${rider.id}/offers`, headers: { authorization: `Bearer ${rider.token}` } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ offers: [{ offer_id: offer.id, order_id: orderId }] });
    } finally { await instance.close(); }
  });
});

const dispatcher = () => new DispatchService(pool, 5000);
const principal = (id: string) => ({ id, role: 'rider' as const });
async function pending(id: string) {
  return (await pool.query<{ id: string; rider_id: string; order_id: string }>("SELECT id,rider_id,order_id FROM offers WHERE order_id=$1 AND state='PENDING'", [id])).rows[0];
}
async function due(id: string) {
  await pool.query("UPDATE dispatch_jobs SET due_at=clock_timestamp()-interval '1 second' WHERE order_id=$1 AND state='QUEUED'", [id]);
}
async function checkSafe() {
  const result = await pool.query(`SELECT 1 FROM assignments WHERE active GROUP BY order_id HAVING count(*)>1
    UNION ALL SELECT 1 FROM assignments a JOIN riders r ON r.actor_id=a.rider_id WHERE a.active GROUP BY a.rider_id,r.capacity HAVING count(*)>r.capacity`);
  expect(result.rowCount).toBe(0);
}
async function blockedBy(pid: number, count: number) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const r = await pool.query<{ count: number }>(`WITH RECURSIVE blocked(pid) AS (
      SELECT pid FROM pg_stat_activity WHERE $1::int=ANY(pg_blocking_pids(pid))
      UNION SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid=ANY(pg_blocking_pids(a.pid))
    ) SELECT count(*)::int AS count FROM blocked`, [pid]);
    if ((r.rows[0]?.count ?? 0) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('Expected database lock contention did not occur');
}

describe('durable dispatch and acceptance', () => {
  it('batches two compatible pickup and nearby delivery orders on one rider', async () => {
    const actors = await seed(2,2); const service = dispatcher();
    const first = await ready(actors,{lat:near.lat+0.01,lng:near.lng});
    await service.runOnce(); const offer = (await pending(first))!;
    await service.accept(principal(offer.rider_id),offer.rider_id,offer.id);
    const other = actors.riders.find(r=>r.id!==offer.rider_id)!;
    await updateRiderLocation(pool,principal(offer.rider_id),offer.rider_id,{lat:near.lat+0.0005,lng:near.lng});
    await updateRiderLocation(pool,principal(other.id),other.id,near);
    const second = await ready(actors,{lat:near.lat+0.011,lng:near.lng});
    await service.runOnce(); const paired = (await pending(second))!;
    expect(paired.rider_id).toBe(offer.rider_id);
    await service.accept(principal(paired.rider_id),paired.rider_id,paired.id);
    expect((await pool.query('SELECT order_id FROM assignments WHERE rider_id=$1 AND active',[offer.rider_id])).rows.map(r=>r.order_id).sort()).toEqual([first,second].sort());
    const incompatible = await ready(actors,{lat:near.lat+0.04,lng:near.lng});
    await service.runOnce(); expect((await pending(incompatible))?.rider_id).toBe(other.id); await checkSafe();
  });

  it('spreads offers toward spare nearby capacity when local queued demand exceeds free slots', async () => {
    const actors = await seed(2,1); const service = dispatcher();
    const [closest,other] = actors.riders;
    await updateRiderLocation(pool,principal(other!.id),other!.id,{lat:near.lat+0.0005,lng:near.lng});
    const first=await ready(actors), second=await ready(actors); await ready(actors);
    await service.runOnce(); await service.runOnce();
    expect((await pending(first))?.rider_id).toBe(closest!.id);
    expect((await pending(second))?.rider_id).toBe(other!.id);
    await checkSafe();
  });

  it('avoids concentrating pending offers on one rider even before surge', async () => {
    const actors = await seed(3,1); const service = dispatcher();
    const [closest,other,farther] = actors.riders;
    await updateRiderLocation(pool,principal(other!.id),other!.id,{lat:near.lat+0.0005,lng:near.lng});
    await updateRiderLocation(pool,principal(farther!.id),farther!.id,{lat:near.lat+0.001,lng:near.lng});
    const first=await ready(actors),second=await ready(actors);
    await service.runOnce(); await service.runOnce();
    expect((await pending(first))?.rider_id).toBe(closest!.id);
    expect((await pending(second))?.rider_id).toBe(other!.id);
  });

  it('prefers more remaining nearby slots specifically under surge', async () => {
    const actors = await seed(2,1); const service = dispatcher();
    const [closest,other] = actors.riders;
    await pool.query('UPDATE riders SET capacity=2 WHERE actor_id=$1',[other!.id]);
    await updateRiderLocation(pool,principal(other!.id),other!.id,{lat:near.lat+0.0005,lng:near.lng});
    const first=await ready(actors); await ready(actors); await ready(actors); await ready(actors);
    await service.runOnce();
    expect((await pending(first))?.rider_id).toBe(other!.id);
    expect(closest!.id).not.toBe(other!.id);
  });
  it('offers nearest eligible rider, accepts once, records assignment event and fences its jobs', async () => {
    const actors = await seed(4);
    const [nearRider, farther, silent, distant] = actors.riders;
    await updateRiderLocation(pool, principal(farther!.id), farther!.id, { lat: near.lat + 0.01, lng: near.lng });
    await updateRiderLocation(pool, principal(distant!.id), distant!.id, { lat: 0, lng: 0 });
    await pool.query("UPDATE rider_positions SET last_seen=clock_timestamp()-interval '60 seconds' WHERE rider_id=$1", [silent!.id]);
    const id = await ready(actors);
    const service = dispatcher();
    expect(await service.runOnce()).toBe(true);
    const offer = (await pending(id))!;
    expect(offer.rider_id).toBe(nearRider!.id);
    const appInstance = app();
    try {
      const url = `/api/riders/${offer.rider_id}/offers/${offer.id}/accept`;
      expect((await appInstance.inject({method:'POST',url})).statusCode).toBe(401);
      expect((await appInstance.inject({method:'POST',url,headers:{authorization:`Bearer ${farther!.token}`}})).statusCode).toBe(404);
      for (let i=0;i<2;i++) expect((await appInstance.inject({method:'POST',url,headers:{authorization:`Bearer ${nearRider!.token}`}})).statusCode).toBe(200);
    } finally { await appInstance.close(); }
    expect((await pool.query('SELECT rider_id FROM assignments WHERE order_id=$1 AND active',[id])).rows).toEqual([{rider_id:nearRider!.id}]);
    expect((await pool.query("SELECT payload,sequence::int FROM tracking_events WHERE order_id=$1 AND event_type='assignment'",[id])).rows).toEqual([{sequence:4,payload:{order_id:id,status:'READY',rider_id:nearRider!.id,location:near,eta_seconds:0}}]);
    expect((await pool.query("SELECT 1 FROM dispatch_jobs WHERE order_id=$1 AND state IN ('QUEUED','RUNNING')",[id])).rowCount).toBe(0);
    await checkSafe();
  });

  it('reschedules when no rider is eligible, recovers when one becomes available', async () => {
    const actors = await seed(1);
    const rider = actors.riders[0]!;
    await pool.query("UPDATE rider_positions SET last_seen=clock_timestamp()-interval '61 seconds' WHERE rider_id=$1", [rider.id]);
    const id=await ready(actors); const service=dispatcher();
    await service.runOnce(); expect(await pending(id)).toBeUndefined();
    expect((await pool.query('SELECT state,attempts,dispatch_round FROM dispatch_jobs WHERE order_id=$1',[id])).rows).toEqual([{state:'QUEUED',attempts:1,dispatch_round:1}]);
    await updateRiderLocation(pool,principal(rider.id),rider.id,near); await due(id); await service.runOnce();
    expect((await pending(id))?.rider_id).toBe(rider.id);
  });

  it('claims with SKIP LOCKED and reclaims expired leases with a different fence', async () => {
    const actors=await seed(); const id=await ready(actors); const service=dispatcher(); const lock=await pool.connect();
    try { await lock.query('BEGIN'); await lock.query('SELECT id FROM dispatch_jobs WHERE order_id=$1 FOR UPDATE',[id]); expect(await service.claim()).toBeUndefined(); }
    finally { await lock.query('ROLLBACK'); lock.release(); }
    const old=(await service.claim())!; expect(await dispatcher().claim()).toBeUndefined();
    await pool.query("UPDATE dispatch_jobs SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[old.id]);
    const recovered=(await dispatcher().claim())!; expect(recovered.lease_token).not.toBe(old.lease_token);
    await service.process(old); expect(await pending(id)).toBeUndefined();
    await dispatcher().process(recovered); expect(await pending(id)).toBeDefined();
    await dispatcher().process(recovered); expect((await pool.query('SELECT count(*)::int FROM offers WHERE order_id=$1',[id])).rows[0]?.count).toBe(1);
  });

  it('expires a pending offer and moves to the next rider; late acceptance is rejected after lock wait', async () => {
    const actors=await seed(); const id=await ready(actors); const service=dispatcher(); await service.runOnce();
    const offer=(await pending(id))!; const lock=await pool.connect(); let accept: Promise<unknown>|undefined;
    try {
      await lock.query('BEGIN'); await lock.query('SELECT actor_id FROM riders WHERE actor_id=$1 FOR UPDATE',[offer.rider_id]);
      const pid=(await lock.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      accept=service.accept(principal(offer.rider_id),offer.rider_id,offer.id); void accept.catch(()=>{}); await blockedBy(pid,1);
      await lock.query("UPDATE offers SET created_at=clock_timestamp()-interval '31 seconds',expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[offer.id]);
    } finally { await lock.query('COMMIT'); lock.release(); }
    await expect(accept).rejects.toMatchObject({statusCode:409}); await service.runOnce();
    expect((await pending(id))?.rider_id).not.toBe(offer.rider_id); expect(await pending(id)).toBeDefined();
    await checkSafe();
  });

  it('serializes two acceptances on the same rider capacity slot under observed lock contention', async () => {
    const actors=await seed(1,1); const rider=actors.riders[0]!; const first=await ready(actors); const second=await ready(actors); const service=dispatcher();
    await service.runOnce(); await service.runOnce(); const offers=[(await pending(first))!,(await pending(second))!];
    const lock=await pool.connect(); let attempts: Promise<unknown>[]=[];
    try { await lock.query('BEGIN'); await lock.query('SELECT actor_id FROM riders WHERE actor_id=$1 FOR UPDATE',[rider.id]);
      const pid=(await lock.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      attempts=offers.map(o=>dispatcher().accept(principal(rider.id),rider.id,o.id)); attempts.forEach(p=>void p.catch(()=>{})); await blockedBy(pid,2);
    } finally { await lock.query('ROLLBACK'); lock.release(); }
    const outcomes=await Promise.allSettled(attempts); expect(outcomes.filter(x=>x.status==='fulfilled')).toHaveLength(1);
    expect((await pool.query('SELECT count(*)::int FROM assignments WHERE active')).rows[0]?.count).toBe(1); await checkSafe();
    const third=await ready(actors); await service.runOnce(); expect(await pending(third)).toBeUndefined();
  });

  it('revalidates moved rider after lock acquisition and skips cancelled orders', async () => {
    const actors=await seed(1);const rider=actors.riders[0]!;const id=await ready(actors);const service=dispatcher();const job=(await service.claim())!;
    const lock=await pool.connect(); let processing: Promise<void>|undefined;
    try { await lock.query('BEGIN');await lock.query('SELECT actor_id FROM riders WHERE actor_id=$1 FOR UPDATE',[rider.id]);
      const pid=(await lock.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      processing=service.process(job);await blockedBy(pid,1);
      await lock.query('UPDATE rider_positions SET position=ST_SetSRID(ST_MakePoint(0,0),4326)::geography WHERE rider_id=$1',[rider.id]);
    } finally { await lock.query('COMMIT');lock.release(); }
    await processing;expect(await pending(id)).toBeUndefined();
    await new OrderService(pool).changeStatus({id:actors.restaurant.id,role:'restaurant'},id,{status:'CANCELLED'});
    await service.runOnce();expect(await pending(id)).toBeUndefined();
  });

  it('rechecks location freshness after waiting for the final job lock', async () => {
    const actors=await seed(1); const rider=actors.riders[0]!; const id=await ready(actors); const service=dispatcher(); const job=(await service.claim())!;
    await pool.query("UPDATE rider_positions SET last_seen=clock_timestamp()-interval '58 seconds' WHERE rider_id=$1", [rider.id]);
    const lock=await pool.connect(); let processing: Promise<void>|undefined;
    try { await lock.query('BEGIN'); await lock.query('SELECT id FROM dispatch_jobs WHERE id=$1 FOR UPDATE',[job.id]);
      const pid=(await lock.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      processing=service.process(job); await blockedBy(pid,1); await new Promise(r=>setTimeout(r,2200));
    } finally { await lock.query('ROLLBACK'); lock.release(); }
    await processing; expect(await pending(id)).toBeUndefined();
  });

  it('rolls back partial assignment on event failure and permits retry', async () => {
    const actors=await seed(1); const id=await ready(actors); const service=dispatcher(); await service.runOnce(); const offer=(await pending(id))!;
    await pool.query("ALTER TABLE tracking_events ADD CONSTRAINT test_no_assignment CHECK(event_type<>'assignment') NOT VALID");
    try { await expect(service.accept(principal(offer.rider_id),offer.rider_id,offer.id)).rejects.toBeDefined(); }
    finally { await pool.query('ALTER TABLE tracking_events DROP CONSTRAINT test_no_assignment'); }
    expect((await pool.query('SELECT * FROM assignments WHERE order_id=$1',[id])).rowCount).toBe(0); expect(await pending(id)).toBeDefined();
    await service.accept(principal(offer.rider_id),offer.rider_id,offer.id); await checkSafe();
  });

  it('retries failed job atomically, and restart processes persisted job', async () => {
    const actors=await seed(1); const id=await ready(actors); const service=dispatcher();
    await pool.query("ALTER TABLE dispatch_jobs ADD CONSTRAINT test_no_expiry CHECK(kind<>'EXPIRE_OFFER') NOT VALID");
    try { await service.runOnce(); expect(await pending(id)).toBeUndefined(); }
    finally { await pool.query('ALTER TABLE dispatch_jobs DROP CONSTRAINT test_no_expiry'); }
    expect((await pool.query('SELECT state,attempts FROM dispatch_jobs WHERE order_id=$1',[id])).rows).toEqual([{state:'QUEUED',attempts:1}]);
    await due(id); const worker=startDispatchWorker(dispatcher(),()=>{ throw new Error('worker failure'); });
    try { const deadline=Date.now()+5000;while (!await pending(id)&&Date.now()<deadline) await new Promise(r=>setTimeout(r,20)); expect(await pending(id)).toBeDefined(); }
    finally { await worker.stop(); }
  });

  it('expiry worker creates the next offer once, and accepted offers survive stale expiry work', async () => {
    const actors=await seed(2); const id=await ready(actors); const service=dispatcher(); await service.runOnce();
    const original=(await pending(id))!;
    await pool.query("UPDATE offers SET created_at=clock_timestamp()-interval '31 seconds',expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[original.id]);
    await due(id); await service.runOnce(); await service.runOnce();
    const next=(await pending(id))!; expect(next.rider_id).not.toBe(original.rider_id);
    await due(id); const staleExpiry=(await service.claim())!;
    await service.accept(principal(next.rider_id),next.rider_id,next.id);
    await service.process(staleExpiry); expect(await pending(id)).toBeUndefined();
    expect((await pool.query('SELECT count(*)::int FROM assignments WHERE order_id=$1 AND active',[id])).rows[0]?.count).toBe(1);
  });
});

describe('evaluator-shaped dispatch load', () => {
  it('assigns 300 orders to 100 moving riders over 120 seconds with no observed invariant violations', async () => {
    const actors=await seed(100,2); const service=dispatcher(); const orderService=new OrderService(pool);
    const workers=Array.from({length:4},()=>startDispatchWorker(dispatcher(),()=>{}));
    const accepted=new Set<string>(); const start=performance.now();
    try {
      for(let batch=0;batch<24;batch++) {
        const wait=start+batch*5000-performance.now(); if(wait>0) await new Promise(r=>setTimeout(r,wait));
        await Promise.all(actors.riders.map((rider,index)=>updateRiderLocation(pool,principal(rider.id),rider.id,{lat:near.lat+index*0.00001+batch*0.000001,lng:near.lng,sequence:batch})));
        const ids=await Promise.all(Array.from({length:batch<12?13:12},()=>ready(actors)));
        const remaining=new Set(ids); const deadline=Date.now()+12000;
        while(remaining.size&&Date.now()<deadline) {
          const offers=(await pool.query<{id:string;rider_id:string;order_id:string}>("SELECT id,rider_id,order_id FROM offers WHERE order_id=ANY($1::uuid[]) AND state='PENDING' AND expires_at>clock_timestamp()",[[...remaining]])).rows;
          const results=await Promise.allSettled(offers.map(o=>service.accept(principal(o.rider_id),o.rider_id,o.id)));
          await checkSafe();
          for(let i=0;i<offers.length;i++) {
            const offer=offers[i]!;const result=results[i]!;
            if(result.status==='rejected'){expect(result.reason).toMatchObject({statusCode:409});continue;}
            accepted.add(offer.order_id);remaining.delete(offer.order_id);
            await orderService.changeStatus(principal(offer.rider_id),offer.order_id,{status:'PICKED_UP'});
            await orderService.changeStatus(principal(offer.rider_id),offer.order_id,{status:'DELIVERED'});
          }
          if(remaining.size) await new Promise(r=>setTimeout(r,30));
        }
        expect(remaining.size).toBe(0);
      }
      const wait=start+120000-performance.now();if(wait>0)await new Promise(r=>setTimeout(r,wait));
      expect(accepted.size).toBe(300);await checkSafe();
      const result=await pool.query<{count:number;p95:number;max:number}>(`SELECT count(*)::int AS count,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM (a.assigned_at-e.recorded_at))*1000)::float8 AS p95,
        max(extract(epoch FROM (a.assigned_at-e.recorded_at))*1000)::float8 AS max
        FROM assignments a JOIN tracking_events e ON e.order_id=a.order_id AND e.event_type='status' AND e.payload->>'status'='READY'`);
      expect(result.rows[0]?.count).toBe(300);
      console.info(`M4 load: 300/300 assignments, p95=${result.rows[0]?.p95.toFixed(1)} ms, max=${result.rows[0]?.max.toFixed(1)} ms, elapsed=${((performance.now()-start)/1000).toFixed(1)} s, zero observed double assignments/capacity violations`);
    } finally { await Promise.all(workers.map(w=>w.stop())); }
  },180000);
});
