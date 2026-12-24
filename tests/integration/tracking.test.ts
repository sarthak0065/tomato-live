import { randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { SignJWT } from 'jose';
import { buildApp } from '../../src/app/app.js';
import { createAuthenticationResolver } from '../../src/auth/actors.js';
import { JwtService } from '../../src/auth/jwt.js';
import { createPool } from '../../src/db/pool.js';
import { migrate } from '../../src/db/migrate.js';
import { EvalActorService } from '../../src/eval/service.js';
import { OrderService } from '../../src/orders/service.js';
import { DispatchService } from '../../src/dispatch/service.js';
import { updateRiderLocation } from '../../src/riders/service.js';

const origin = { lat: 0, lng: 0 };
const secret = randomBytes(32).toString('hex');
let pool: Pool;
let adminPool: Pool;
let schema: string;
let scopedUrl: string;
let jwt: JwtService;
let service: OrderService;
let apps: FastifyInstance[];
let streams: Stream[];

interface Frame { id?: string; event?: string; data?: { order_id: string; status: string; rider_id: string | null; location: { lat: number; lng: number } | null; eta_seconds: number | null }; comment?: string }
class Stream {
  private buffer = '';
  private readonly decoder = new TextDecoder();
  constructor(readonly controller: AbortController, readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}
  async next(timeout = 5000): Promise<Frame | null> {
    const deadline = Date.now() + timeout;
    for (;;) {
      const end = this.buffer.indexOf('\n\n');
      if (end >= 0) {
        const text = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 2);
        const frame: Frame = {};
        for (const line of text.split('\n')) {
          if (line.startsWith('id:')) frame.id = line.slice(3).trim();
          else if (line.startsWith('event:')) frame.event = line.slice(6).trim();
          else if (line.startsWith('data:')) frame.data = JSON.parse(line.slice(5));
          else if (line.startsWith(':')) frame.comment = line.slice(1).trim();
        }
        return frame;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([this.reader.read(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Timed out waiting for SSE frame')), Math.max(1, deadline-Date.now())); })]).finally(() => clearTimeout(timer));
      if (result.done) return null;
      this.buffer += this.decoder.decode(result.value, { stream: true });
    }
  }
  close() { this.controller.abort(); void this.reader.cancel().catch(() => {}); }
}

beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !new URL(url).pathname.endsWith('_test')) throw new Error('Dedicated test database required');
  adminPool = createPool(url, 4); await migrate(adminPool);
  schema = `tracking_test_${randomUUID().replaceAll('-', '')}`;
  await adminPool.query(`CREATE SCHEMA ${schema}`);
  const scoped = new URL(url); scoped.searchParams.set('options', `-c search_path=${schema},public`); scopedUrl = scoped.toString();
  pool = createPool(scopedUrl, 16); await migrate(pool);
  jwt = new JwtService({ secret, ttlSeconds: 3600 }); service = new OrderService(pool);
});
beforeEach(async () => { apps=[]; streams=[]; await pool.query('TRUNCATE actors CASCADE'); });
afterEach(async () => { streams.forEach(s=>s.close()); await Promise.all(apps.map(app=>app.close())); });
afterAll(async () => { await pool?.end(); if(schema) await adminPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await adminPool?.end(); });

async function seed() {
  const a=await new EvalActorService(pool,jwt).seed({riders:1,restaurants:1,customers:2,near:origin,rider_capacity:2});
  const rider=a.riders[0]!, restaurant=a.restaurants[0]!, customer=a.customers[0]!, other=a.customers[1]!;
  const id=(await service.create({id:customer.id,role:'customer'},randomUUID(),{restaurant_id:restaurant.id,total:'10'})).body.id;
  return {id,rider,restaurant,customer,other};
}
type Fixture=Awaited<ReturnType<typeof seed>>;
async function ready(f:Fixture) {
  const event=randomUUID(); await pool.query('INSERT INTO payment_events(provider_event_id,order_id,verified_at,amount) VALUES($1,$2,clock_timestamp(),10)',[event,f.id]);
  await pool.query("UPDATE orders SET payment_state='PAID',paid_event_id=$2 WHERE id=$1",[f.id,event]);
  await service.changeStatus({id:f.restaurant.id,role:'restaurant'},f.id,{status:'ACCEPTED'});
  await service.changeStatus({id:f.restaurant.id,role:'restaurant'},f.id,{status:'READY'});
}
async function assigned(f:Fixture) {
  await updateRiderLocation(pool,{id:f.rider.id,role:'rider'},f.rider.id,{lat:0,lng:0.001});
  const worker=new DispatchService(pool,5000);await worker.runOnce();
  const offer=(await pool.query<{id:string}>("SELECT id FROM offers WHERE order_id=$1 AND state='PENDING'",[f.id])).rows[0]!;
  await worker.accept({id:f.rider.id,role:'rider'},f.rider.id,offer.id);
}
async function start(pollMs=50,heartbeatMs=15000) {
  const options={readiness:async()=>true,logLevel:'silent',tracking:{pool,authenticate:createAuthenticationResolver(pool,jwt),pollMs,heartbeatMs}};
  const app=buildApp(options);apps.push(app);const url=await app.listen({host:'127.0.0.1',port:0});return {app,url};
}
async function open(url:string,id:string,token:string,cursor?:string) {
  const controller=new AbortController();
  const response=await fetch(`${url}/api/orders/${id}/track`,{headers:{authorization:`Bearer ${token}`,...(cursor!==undefined?{'Last-Event-ID':cursor}:{})},signal:controller.signal});
  if(response.status!==200){await response.body?.cancel();controller.abort();throw new Error(`Expected SSE 200, received ${response.status}`);}
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  expect(response.headers.get('cache-control')).toContain('no-cache');
  expect(response.headers.get('x-accel-buffering')).toBe('no');
  const stream=new Stream(controller,response.body!.getReader());streams.push(stream);return stream;
}
async function location(f:Fixture,lng:number) { await updateRiderLocation(pool,{id:f.rider.id,role:'rider'},f.rider.id,{lat:0,lng}); }

describe('SSE tracking gateway (API6, M5, D5)',()=>{
  it('authorizes before opening a stream and publishes OpenAPI contract',async()=>{
    const f=await seed();const {url}=await start();
    for(const [token,id,status] of [[undefined,f.id,401],['invalid',f.id,401],[f.other.token,f.id,404],[f.customer.token,randomUUID(),404]] as const){
      const r=await fetch(`${url}/api/orders/${id}/track`,{headers:token?{authorization:`Bearer ${token}`}:{}});expect(r.status).toBe(status);await r.arrayBuffer();
    }
    const stream=await open(url,f.id,f.customer.token);expect(await stream.next()).toEqual({id:'1',event:'snapshot',data:{order_id:f.id,status:'PLACED',rider_id:null,location:null,eta_seconds:null}});
    const docs=await (await fetch(`${url}/docs`)).json();expect(docs.paths['/api/orders/{id}/track'].get.security).toEqual([{bearerAuth:[]}]);
  });
  it('delivers status, assignment, location and terminal events in commit order with grounded ETA',async()=>{
    const f=await seed();const {url}=await start();const stream=await open(url,f.id,f.customer.token);await stream.next();
    await ready(f);await assigned(f);await location(f,0.002);
    const frames: (Frame|null)[]=[];
    for(let i=0;i<4;i++) frames.push(await stream.next());
    expect(frames.map(x=>[x?.id,x?.event,x?.data?.status,x?.data?.eta_seconds])).toEqual([['2','status','ACCEPTED',null],['3','status','READY',null],['4','assignment','READY',17],['5','location','READY',33]]);
    await service.changeStatus({id:f.rider.id,role:'rider'},f.id,{status:'PICKED_UP'});expect((await stream.next())?.data?.eta_seconds).toBeNull();
    await service.changeStatus({id:f.rider.id,role:'rider'},f.id,{status:'DELIVERED'});expect(await stream.next()).toMatchObject({id:'7',event:'status',data:{status:'DELIVERED',rider_id:null,location:null,eta_seconds:0}});
  });
  it('replays after Last-Event-ID across replay-to-live commits with no sequence loss',async()=>{
    const f=await seed();await ready(f);await assigned(f);const {url}=await start();const stream=await open(url,f.id,f.customer.token,'2');
    expect(await stream.next()).toMatchObject({id:'3',event:'status'});await location(f,0.002);
    expect(await stream.next()).toMatchObject({id:'4',event:'assignment'});expect(await stream.next()).toMatchObject({id:'5',event:'location'});stream.close();
    await location(f,0.003);const reconnect=await open(url,f.id,f.customer.token,'5');expect(await reconnect.next()).toMatchObject({id:'6',event:'location'});
    await location(f,0.004);expect(await reconnect.next()).toMatchObject({id:'7',event:'location'});
  });
  it('uses a new snapshot for invalid, future and expired cursors and suppresses stale ETA',async()=>{
    const f=await seed();await ready(f);await assigned(f);await pool.query("DELETE FROM tracking_events WHERE order_id=$1 AND sequence<3",[f.id]);
    await pool.query("UPDATE rider_positions SET last_seen=clock_timestamp()-interval '61 seconds' WHERE rider_id=$1",[f.rider.id]);
    const {url}=await start();for(const cursor of ['-1','1','999','9223372036854775808','1.5']){const s=await open(url,f.id,f.customer.token,cursor);expect(await s.next()).toMatchObject({id:'4',event:'snapshot',data:{rider_id:f.rider.id,location:{lat:0,lng:0.001},eta_seconds:null}});s.close();}
  });
  it('delivers commits made by a separate OS process to multiple API instances',async()=>{
    const f=await seed();await ready(f);await assigned(f);const a=await start(), b=await start();const first=await open(a.url,f.id,f.customer.token), second=await open(b.url,f.id,f.customer.token);await first.next();await second.next();
    await promisify(execFile)(process.execPath,['--import','tsx','--input-type=module','-e',`import {createPool} from './src/db/pool.ts'; import {updateRiderLocation} from './src/riders/service.ts'; const p=createPool(process.env.TRACKING_TEST_URL,2); const id=process.env.TRACKING_TEST_RIDER; try {await updateRiderLocation(p,{id,role:'rider'},id,{lat:0,lng:0.003});}finally{await p.end();}`],{env:{...process.env,TRACKING_TEST_URL:scopedUrl,TRACKING_TEST_RIDER:f.rider.id}});
    for(const stream of [first,second])expect(await stream.next()).toMatchObject({id:'5',event:'location',data:{location:{lat:0,lng:0.003},eta_seconds:49}});
  });
  it('does not expose an uncommitted update, and delivers the boundary commit exactly once',async()=>{
    const f=await seed(); const {url}=await start(); const writer=await pool.connect();
    try {
      await writer.query('BEGIN');
      await writer.query("UPDATE orders SET tracking_sequence=2,status='CANCELLED' WHERE id=$1",[f.id]);
      await writer.query("INSERT INTO tracking_events(order_id,sequence,event_type,payload) VALUES($1,2,'status',$2)",[f.id,{order_id:f.id,status:'CANCELLED',rider_id:null,location:null,eta_seconds:null}]);
      const stream=await open(url,f.id,f.customer.token);expect(await stream.next()).toMatchObject({id:'1',event:'snapshot',data:{status:'PLACED'}});
      await writer.query('ROLLBACK');
      // A separate committed transition reserves the same next sequence, proving rollback emitted no frame.
      await service.changeStatus({id:f.customer.id,role:'customer'},f.id,{status:'CANCELLED'});
      expect(await stream.next()).toMatchObject({id:'2',event:'status',data:{status:'CANCELLED'}});
      expect((await pool.query('SELECT count(*)::int AS n FROM tracking_events WHERE order_id=$1',[f.id])).rows[0]?.n).toBe(2);
    } finally { await writer.query('ROLLBACK'); writer.release(); }
  });
  it('pages replay across 100-event boundaries and then follows fresh live events',async()=>{
    const f=await seed();await ready(f);await assigned(f);
    for(let i=0;i<105;i++)await location(f,0.001+i*0.000001);
    const {url}=await start();const stream=await open(url,f.id,f.customer.token,'4');
    for(let seq=5;seq<=109;seq++)expect(await stream.next()).toMatchObject({id:String(seq),event:'location'});
    await location(f,0.002);expect(await stream.next()).toMatchObject({id:'110',event:'location'});
  });
  it('uses null location and ETA when an assigned rider position is unavailable',async()=>{
    const f=await seed();await ready(f);await assigned(f);
    await pool.query('DELETE FROM rider_positions WHERE rider_id=$1',[f.rider.id]);
    const {url}=await start();const stream=await open(url,f.id,f.customer.token);
    expect(await stream.next()).toMatchObject({id:'4',event:'snapshot',data:{rider_id:f.rider.id,location:null,eta_seconds:null}});
    await location(f,0.001);expect(await stream.next()).toMatchObject({id:'5',event:'location',data:{eta_seconds:17}});
  });
  it('heartbeats idle connections and closes on revoked rider access, token expiry and shutdown',async()=>{
    const f=await seed();await ready(f);await assigned(f);const {app,url}=await start(50,100);
    const customer=await open(url,f.id,f.customer.token);await customer.next();expect(await customer.next()).toMatchObject({comment:'heartbeat'});
    const rider=await open(url,f.id,f.rider.token);await rider.next();
    const now=Math.floor(Date.now()/1000);const token=await new SignJWT({role:'customer'}).setProtectedHeader({alg:'HS256',typ:'JWT'}).setSubject(f.customer.id).setIssuer('tomato-live').setAudience('tomato-live-api').setIssuedAt(now).setExpirationTime(now+2).sign(new TextEncoder().encode(secret));
    const expiring=await open(url,f.id,token);await expiring.next();
    await service.changeStatus({id:f.rider.id,role:'rider'},f.id,{status:'PICKED_UP'});await service.changeStatus({id:f.rider.id,role:'rider'},f.id,{status:'DELIVERED'});
    let frame:Frame|null;
    try { do{frame=await rider.next();}while(frame!==null);expect(frame).toBeNull(); }
    catch(error) { throw new Error('revoked rider termination', {cause:error}); }
    try { do{frame=await expiring.next();}while(frame!==null);expect(frame).toBeNull(); }
    catch(error) { throw new Error('expired token termination', {cause:error}); }
    await app.close();
    try { do{frame=await customer.next();}while(frame!==null);expect(frame).toBeNull(); }
    catch(error) { throw new Error('server shutdown termination', {cause:error}); }
  });
});

describe('local SSE load verification',()=>{
  it('delivers 1000 ordered location events to 100 concurrent HTTP streams and releases database resources',async()=>{
    const f=await seed();await ready(f);await assigned(f);const {app,url}=await start(500,15000);
    const maximum={total:0,checkedOut:0,waiting:0};
    const sampler=setInterval(()=>{maximum.total=Math.max(maximum.total,pool.totalCount);maximum.checkedOut=Math.max(maximum.checkedOut,pool.totalCount-pool.idleCount);maximum.waiting=Math.max(maximum.waiting,pool.waitingCount);},20);
    const started=performance.now();const latencies:number[]=[];
    try {
      const subscribers=await Promise.all(Array.from({length:100},()=>open(url,f.id,f.customer.token)));
      const snapshots=await Promise.all(subscribers.map(s=>s.next(10000)));expect(snapshots.every(x=>x?.id==='4')).toBe(true);
      for(let event=0;event<10;event++){
        const sent=performance.now();await location(f,0.001+event*0.0001);
        await Promise.all(subscribers.map(async(s)=>{const frame=await s.next(10000);expect(frame).toMatchObject({id:String(5+event),event:'location'});latencies.push(performance.now()-sent);}));
      }
      expect(latencies).toHaveLength(1000);
      subscribers.forEach(s=>s.close());await app.close();
      const deadline=Date.now()+5000;while((pool.waitingCount||pool.totalCount!==pool.idleCount)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));
      expect(pool.waitingCount).toBe(0);expect(pool.totalCount).toBe(pool.idleCount);
      const sorted=latencies.slice().sort((a,b)=>a-b);
      console.info(`M5 load: 100 concurrent HTTP streams, 1000/1000 ordered deliveries, p95=${sorted[949]?.toFixed(1)} ms, max=${sorted.at(-1)?.toFixed(1)} ms (write-start to read), elapsed=${((performance.now()-started)/1000).toFixed(1)} s; peak pool total=${maximum.total}, checked-out=${maximum.checkedOut}, waiting=${maximum.waiting}; cleanup checked-out=${pool.totalCount-pool.idleCount}, waiting=${pool.waitingCount}; zero observed loss or duplication`);
    }finally{clearInterval(sampler);}
  },45000);
});

describe('Delivery-leg ETA (M5)', () => {
  it('switches from pickup ETA to delivery ETA and preserves freshness rules', async () => {
    const actors = await new EvalActorService(pool, jwt).seed({
      riders: 1, restaurants: 1, customers: 2,
      near: origin, rider_capacity: 2,
    });
    const rider = actors.riders[0]!;
    const restaurant = actors.restaurants[0]!;
    const customer = actors.customers[0]!;
    const other = actors.customers[1]!;
    const id = (await service.create(
      { id: customer.id, role: 'customer' },
      randomUUID(),
      {
        restaurant_id: restaurant.id,
        total: '10',
        delivery_location: { lat: 0, lng: 0.005 },
      },
    )).body.id;
    const f = { id, rider, restaurant, customer, other };

    await ready(f);
    await assigned(f);

    const { url } = await start();
    const stream = await open(url, id, customer.token);

    expect(await stream.next()).toMatchObject({
      id: '4', event: 'snapshot',
      data: { status: 'READY', eta_seconds: 17 },
    });

    await service.changeStatus(
      { id: rider.id, role: 'rider' },
      id, { status: 'PICKED_UP' },
    );

    expect(await stream.next()).toMatchObject({
      id: '5', event: 'status',
      data: { status: 'PICKED_UP', eta_seconds: 65 },
    });

    await location(f, 0.004);

    expect(await stream.next()).toMatchObject({
      id: '6', event: 'location',
      data: { status: 'PICKED_UP', eta_seconds: 17 },
    });

    const snapshot = await open(url, id, customer.token);
    expect(await snapshot.next()).toMatchObject({
      id: '6', event: 'snapshot',
      data: { status: 'PICKED_UP', eta_seconds: 17 },
    });
    snapshot.close();

    await pool.query(
      "UPDATE rider_positions SET last_seen=clock_timestamp()-interval '61 seconds' WHERE rider_id=$1",
      [rider.id],
    );

    const stale = await open(url, id, customer.token);
    expect(await stale.next()).toMatchObject({
      data: { status: 'PICKED_UP', eta_seconds: null },
    });
    stale.close();

    await location(f, 0.005);

    expect(await stream.next()).toMatchObject({
      id: '7', event: 'location',
      data: { status: 'PICKED_UP', eta_seconds: 0 },
    });

    await service.changeStatus(
      { id: rider.id, role: 'rider' },
      id, { status: 'DELIVERED' },
    );

    expect(await stream.next()).toMatchObject({
      id: '8', event: 'status',
      data: {
        status: 'DELIVERED',
        rider_id: null,
        location: null,
        eta_seconds: 0,
      },
    });
  });
});
