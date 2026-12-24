import type { Pool, PoolClient } from 'pg';
import { ApiError } from '../app/errors.js';
import { parseInput } from '../app/validation.js';
import { idSchema, type Principal } from '../auth/principal.js';
import { appendTrackingEvent, type TrackingOrder } from '../orders/tracking-events.js';
import type { Coordinates } from '../riders/contracts.js';

interface Job { id: string; order_id: string; offer_id: string | null; kind: 'DISPATCH' | 'EXPIRE_OFFER'; lease_token: string; attempts: number; dispatch_round: number }
interface Offer { id: string; order_id: string; rider_id: string; state: string; dispatch_round: number; expires_at: Date }
interface DispatchOrder extends TrackingOrder { payment_state: string }
const retryDelay = (attempts: number) => Math.min(30, 2 ** Math.min(5, Math.max(0, attempts - 1)));

async function transaction<T>(pool: Pool, operation: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try { await client.query('BEGIN ISOLATION LEVEL READ COMMITTED'); const result = await operation(client); await client.query('COMMIT'); return result; }
  catch (error) { try { await client.query('ROLLBACK'); } catch { discard = true; } throw error; }
  finally { client.release(discard); }
}

async function lockOrder(client: PoolClient, id: string) {
  return (await client.query<DispatchOrder>('SELECT id,status,payment_state,tracking_sequence FROM orders WHERE id=$1 FOR UPDATE', [id])).rows[0];
}
// Nearby route pairing and surge use current persisted commitments. Distance remains
// decisive outside the 250 m preference envelope. Exclude riders tried this round.
async function dispatchCandidates(pool: Pool, job: Job, radius: number) {
  return (await pool.query<{ rider_id: string; free_slot: boolean }>(`WITH target AS (
    SELECT o.restaurant_id,o.delivery_position,a.pickup_position AS origin,clock_timestamp() AS checked_at
    FROM orders o JOIN actors a ON a.id=o.restaurant_id WHERE o.id=$1 AND a.pickup_position IS NOT NULL
  ), candidates AS (
    SELECT r.actor_id AS rider_id,r.capacity,ST_Distance(p.position,t.origin) AS distance_m,
      w.active_count,w.pending_count,w.compatible_count
    FROM target t JOIN rider_positions p ON ST_DWithin(p.position,t.origin,$2)
    JOIN riders r ON r.actor_id=p.rider_id
    CROSS JOIN LATERAL (
      SELECT count(*) FILTER (WHERE c.active) AS active_count,count(*) FILTER (WHERE NOT c.active) AS pending_count,
        count(*) FILTER (WHERE o.status='READY' AND o.restaurant_id=t.restaurant_id
          AND ST_DWithin(o.delivery_position,t.delivery_position,300)) AS compatible_count
      FROM (
        SELECT order_id,true AS active FROM assignments WHERE rider_id=r.actor_id AND active
        UNION ALL SELECT order_id,false FROM offers WHERE rider_id=r.actor_id AND state='PENDING' AND expires_at>t.checked_at
      ) c JOIN orders o ON o.id=c.order_id
    ) w
    WHERE p.last_seen>t.checked_at-interval '60 seconds' AND w.active_count<r.capacity
  ), pressure AS (
    SELECT (SELECT count(*) FROM orders o JOIN actors a ON a.id=o.restaurant_id CROSS JOIN target t
      WHERE o.status='READY' AND o.payment_state='PAID' AND ST_DWithin(a.pickup_position,t.origin,$2)
        AND NOT EXISTS(SELECT 1 FROM assignments s WHERE s.order_id=o.id AND s.active)
        AND NOT EXISTS(SELECT 1 FROM offers f WHERE f.order_id=o.id AND f.state='PENDING' AND f.expires_at>t.checked_at))
      > COALESCE((SELECT sum(GREATEST(0,capacity-active_count-pending_count)) FROM candidates),0) AS surge
  ), untried AS (
    SELECT c.*,capacity-active_count-pending_count AS free_slots FROM candidates c
    WHERE NOT EXISTS(SELECT 1 FROM offers f WHERE f.order_id=$1 AND f.dispatch_round=$3 AND f.rider_id=c.rider_id)
  ), ranked AS (
    SELECT *,COALESCE(min(distance_m) FILTER (WHERE free_slots>0) OVER (),min(distance_m) OVER ()) AS nearest,
      count(*) OVER () AS candidates_count FROM untried
  ) SELECT rider_id,free_slots>0 AS free_slot FROM ranked CROSS JOIN pressure
    WHERE free_slots>0 OR candidates_count=1 ORDER BY
    CASE WHEN distance_m<=nearest+250 AND free_slots>0
      AND active_count+pending_count=1 AND compatible_count=1 THEN 0 ELSE 1 END,
    CASE WHEN surge AND distance_m<=nearest+250 THEN -free_slots ELSE 0 END,
    distance_m,rider_id`, [job.order_id,radius,job.dispatch_round])).rows;
}

async function riderStillEligible(client: PoolClient, orderId: string, riderId: string, radius: number, freeSlot: boolean) {
  const result = await client.query(`SELECT 1 FROM orders o JOIN actors a ON a.id=o.restaurant_id
    JOIN riders r ON r.actor_id=$2 JOIN rider_positions p ON p.rider_id=r.actor_id
    WHERE o.id=$1 AND p.last_seen>clock_timestamp()-interval '60 seconds'
      AND ST_DWithin(p.position,a.pickup_position,$3)
      AND (SELECT count(*) FROM assignments s WHERE s.rider_id=r.actor_id AND s.active)
        + CASE WHEN $4::boolean THEN (SELECT count(*) FROM offers f WHERE f.rider_id=r.actor_id
          AND f.state='PENDING' AND f.expires_at>clock_timestamp()) ELSE 0 END < r.capacity`, [orderId,riderId,radius,freeSlot]);
  return result.rowCount === 1;
}
async function eligibleOrder(client: PoolClient, order: DispatchOrder | undefined) {
  if (order?.status !== 'READY' || order.payment_state !== 'PAID') return false;
  const result = await client.query(`SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM assignments WHERE order_id=$1 AND active)
    AND NOT EXISTS(SELECT 1 FROM offers WHERE order_id=$1 AND state='PENDING')`, [order.id]);
  return result.rowCount === 1;
}
async function lockFence(client: PoolClient, job: Job) {
  await client.query('SELECT id FROM dispatch_jobs WHERE id=$1 FOR UPDATE', [job.id]);
  return (await client.query("SELECT 1 FROM dispatch_jobs WHERE id=$1 AND state='RUNNING' AND lease_token=$2 AND lease_expires_at>clock_timestamp()", [job.id, job.lease_token])).rowCount === 1;
}
async function complete(client: PoolClient, job: Job) {
  await client.query("UPDATE dispatch_jobs SET state='COMPLETED',lease_token=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE id=$1", [job.id]);
}
async function enqueueNext(client: PoolClient, offer: Offer) {
  await client.query(`INSERT INTO dispatch_jobs(logical_key,kind,order_id,due_at,dispatch_round)
    VALUES ($1,'DISPATCH',$2,clock_timestamp(),$3) ON CONFLICT(logical_key) DO NOTHING`, [`dispatch:${offer.order_id}:after:${offer.id}`, offer.order_id, offer.dispatch_round]);
}
async function closeOffer(client: PoolClient, offer: Offer, state: 'EXPIRED' | 'CANCELLED') {
  await client.query('UPDATE offers SET state=$2 WHERE id=$1', [offer.id, state]);
  await enqueueNext(client, offer);
}
async function expireRelatedJob(client: PoolClient, id: string) {
  await client.query("UPDATE dispatch_jobs SET state='COMPLETED',lease_token=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE offer_id=$1 AND state IN ('QUEUED','RUNNING')", [id]);
}

export class DispatchService {
  constructor(private readonly pool: Pool, private readonly radiusMeters: number, private readonly onFailure: (job: Job) => void = () => {}) {}

  async claim(): Promise<Job | undefined> {
    const result = await this.pool.query<Job>(`WITH next AS (
      SELECT id FROM dispatch_jobs WHERE (state='QUEUED' AND due_at<=clock_timestamp()) OR (state='RUNNING' AND lease_expires_at<=clock_timestamp())
      ORDER BY due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
    ) UPDATE dispatch_jobs j SET state='RUNNING',lease_token=gen_random_uuid(),lease_expires_at=clock_timestamp()+interval '30 seconds',attempts=attempts+1,updated_at=clock_timestamp()
      FROM next WHERE j.id=next.id RETURNING j.id,j.order_id,j.offer_id,j.kind,j.lease_token,j.attempts,j.dispatch_round`);
    return result.rows[0];
  }

  async runOnce(): Promise<boolean> {
    const job = await this.claim();
    if (!job) return false;
    await this.process(job);
    return true;
  }

  async process(job: Job): Promise<void> {
    try {
      if (job.kind === 'EXPIRE_OFFER') await this.expire(job);
      else await this.dispatch(job);
    } catch {
      this.onFailure(job);
      await this.pool.query(`UPDATE dispatch_jobs SET state='QUEUED',lease_token=NULL,lease_expires_at=NULL,
        due_at=clock_timestamp()+$3*interval '1 second',updated_at=clock_timestamp()
        WHERE id=$1 AND state='RUNNING' AND lease_token=$2 AND lease_expires_at>clock_timestamp()`, [job.id, job.lease_token, retryDelay(job.attempts)]);
    }
  }

  private async dispatch(job: Job) {
    const candidates = await dispatchCandidates(this.pool, job, this.radiusMeters);
    for (const candidate of candidates) {
      const done = await transaction(this.pool, async (client) => {
        const rider = await client.query('SELECT actor_id FROM riders WHERE actor_id=$1 FOR UPDATE', [candidate.rider_id]);
        if (!rider.rowCount) return false;
        const order = await lockOrder(client, job.order_id);
        const available = await eligibleOrder(client, order);
        if (!await lockFence(client, job)) return true;
        if (!available) { await complete(client, job); return true; }
        const eligible = await riderStillEligible(client, job.order_id, candidate.rider_id, this.radiusMeters, candidate.free_slot);
        if (!eligible) return false;
        const offer = (await client.query<Offer>(`WITH ts AS (SELECT clock_timestamp() AS now)
          INSERT INTO offers(order_id,rider_id,created_at,expires_at,dispatch_round)
          SELECT $1,$2,ts.now,ts.now+interval '30 seconds',$3 FROM ts RETURNING *`, [job.order_id, candidate.rider_id, job.dispatch_round])).rows[0]!;
        await client.query(`INSERT INTO dispatch_jobs(logical_key,kind,order_id,offer_id,due_at,dispatch_round)
          SELECT $1,'EXPIRE_OFFER',order_id,id,expires_at,dispatch_round FROM offers WHERE id=$2`, [`expiry:${offer.id}`, offer.id]);
        await complete(client, job);
        return true;
      });
      if (done) return;
    }
    await transaction(this.pool, async (client) => {
      const order = await lockOrder(client, job.order_id);
      const available = await eligibleOrder(client, order);
      if (!await lockFence(client, job)) return;
      if (!available) { await complete(client, job); return; }
      await client.query(`UPDATE dispatch_jobs SET state='QUEUED',lease_token=NULL,lease_expires_at=NULL,dispatch_round=dispatch_round+1,
        due_at=clock_timestamp()+$2*interval '1 second',updated_at=clock_timestamp() WHERE id=$1`, [job.id, retryDelay(job.attempts)]);
    });
  }

  private async expire(job: Job) {
    await transaction(this.pool, async (client) => {
      const order = await lockOrder(client, job.order_id);
      const offer = (await client.query<Offer>('SELECT * FROM offers WHERE id=$1 FOR UPDATE', [job.offer_id])).rows[0];
      if (!await lockFence(client, job)) return;
      if (!offer || offer.state !== 'PENDING' || order?.status !== 'READY') { await complete(client, job); return; }
      const expired = (await client.query('SELECT 1 FROM offers WHERE id=$1 AND expires_at<=clock_timestamp()', [offer.id])).rowCount === 1;
      if (!expired) {
        await client.query(`UPDATE dispatch_jobs SET state='QUEUED',lease_token=NULL,lease_expires_at=NULL,due_at=(SELECT expires_at FROM offers WHERE id=$2),updated_at=clock_timestamp() WHERE id=$1`, [job.id, offer.id]);
        return;
      }
      await closeOffer(client, offer, 'EXPIRED');
      await complete(client, job);
    });
  }

  private rider(actor: Principal, input: unknown): string {
    if (actor.role !== 'rider') throw new ApiError(403, 'FORBIDDEN', 'Only riders can access offers');
    const id = parseInput(idSchema, input);
    if (actor.id !== id) throw new ApiError(404, 'NOT_FOUND', 'Rider or offer not found');
    return id;
  }

  async list(actor: Principal, input: unknown) {
    const rider = this.rider(actor, input);
    if (!(await this.pool.query('SELECT 1 FROM riders WHERE actor_id=$1', [rider])).rowCount) throw new ApiError(404, 'NOT_FOUND', 'Rider not found');
    const result = await this.pool.query<{ offer_id: string; order_id: string }>(`SELECT id AS offer_id,order_id FROM offers WHERE rider_id=$1 AND state='PENDING' AND expires_at>clock_timestamp() ORDER BY created_at,id`, [rider]);
    return { offers: result.rows };
  }

  async accept(actor: Principal, input: unknown, offerInput: unknown) {
    const rider = this.rider(actor, input);
    const offerId = parseInput(idSchema, offerInput);
    const result = await transaction(this.pool, async (client) => {
      const held = await client.query('SELECT actor_id FROM riders WHERE actor_id=$1 FOR UPDATE', [rider]);
      if (!held.rowCount) throw new ApiError(404, 'NOT_FOUND', 'Rider not found');
      const discovered = (await client.query<Offer>('SELECT * FROM offers WHERE id=$1 AND rider_id=$2', [offerId, rider])).rows[0];
      if (!discovered) throw new ApiError(404, 'NOT_FOUND', 'Offer not found');
      const order = await lockOrder(client, discovered.order_id);
      const offer = (await client.query<Offer>('SELECT * FROM offers WHERE id=$1 FOR UPDATE', [offerId])).rows[0]!;
      if (offer.state === 'ACCEPTED') return true;
      if (offer.state !== 'PENDING' || order?.status !== 'READY' || order.payment_state !== 'PAID') return false;
      const available = (await client.query<Coordinates>(`SELECT ST_Y(p.position::geometry) AS lat,ST_X(p.position::geometry) AS lng
        FROM riders r JOIN rider_positions p ON p.rider_id=r.actor_id WHERE r.actor_id=$1 AND p.last_seen>clock_timestamp()-interval '60 seconds'
          AND (SELECT count(*) FROM assignments a WHERE a.rider_id=r.actor_id AND a.active)<r.capacity
          AND NOT EXISTS(SELECT 1 FROM assignments WHERE order_id=$2 AND active)`, [rider, order.id])).rows[0];
      const expired = (await client.query('SELECT 1 FROM offers WHERE id=$1 AND expires_at<=clock_timestamp()', [offerId])).rowCount === 1;
      if (expired || !available) {
        await closeOffer(client, offer, expired ? 'EXPIRED' : 'CANCELLED');
        await expireRelatedJob(client, offer.id);
        return false;
      }
      await client.query('INSERT INTO assignments(order_id,rider_id) VALUES ($1,$2)', [order.id, rider]);
      await client.query("UPDATE offers SET state='ACCEPTED' WHERE id=$1", [offer.id]);
      const updated = (await client.query<TrackingOrder>('UPDATE orders SET tracking_sequence=tracking_sequence+1 WHERE id=$1 RETURNING id,status,tracking_sequence', [order.id])).rows[0]!;
      await appendTrackingEvent(client, updated, 'assignment', rider, available);
      await client.query("UPDATE dispatch_jobs SET state='COMPLETED',lease_token=NULL,lease_expires_at=NULL,updated_at=clock_timestamp() WHERE order_id=$1 AND state IN ('QUEUED','RUNNING')", [order.id]);
      return true;
    });
    if (!result) throw new ApiError(409, 'OFFER_UNAVAILABLE', 'Offer expired or rider unavailable');
    return { status: 'ok' };
  }
}
