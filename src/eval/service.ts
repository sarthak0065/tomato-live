import type { Pool, PoolClient } from 'pg';
import type { JwtService } from '../auth/jwt.js';
import { parseInput } from '../app/validation.js';
import { evalActorsSchema } from './contracts.js';

type EvalRole = 'rider' | 'restaurant' | 'customer';
interface TokenActor { id: string; token: string }
interface RiderActor extends TokenActor { capacity: number }
export interface EvalActorsResponse { riders: RiderActor[]; restaurants: TokenActor[]; customers: TokenActor[] }

const requestLimit = 60;

async function insertActors(client: PoolClient, role: EvalRole, count: number): Promise<string[]> {
  const result = await client.query<{ id: string }>(
    'INSERT INTO actors(role) SELECT $1 FROM generate_series(1,$2::int) RETURNING id', [role, count],
  );
  return result.rows.map((row) => row.id);
}

export class EvalActorService {
  constructor(private readonly pool: Pool, private readonly jwt: JwtService) {}

  async allowRequest(sourceIp: string): Promise<boolean> {
    // Commit attempts independently of seeding, including invalid requests. The conditional
    // upsert locks the unique per-IP, per-minute bucket across API processes.
    await this.pool.query("DELETE FROM eval_rate_limits WHERE window_start < date_trunc('minute',clock_timestamp())-interval '10 minutes'");
    const result = await this.pool.query(`
      INSERT INTO eval_rate_limits(source_ip,window_start,request_count)
      VALUES ($1::inet,date_trunc('minute',clock_timestamp()),1)
      ON CONFLICT (source_ip,window_start) DO UPDATE
      SET request_count=eval_rate_limits.request_count+1
      WHERE eval_rate_limits.request_count < $2
      RETURNING request_count
    `, [sourceIp, requestLimit]);
    return result.rowCount === 1;
  }

  async seed(input: unknown): Promise<EvalActorsResponse> {
    const data = parseInput(evalActorsSchema, input);
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      // Role names are fixed by the server. The public payload cannot request any other role.
      const riderIds = await insertActors(client, 'rider', data.riders);
      const restaurantIds = await insertActors(client, 'restaurant', data.restaurants);
      const customerIds = await insertActors(client, 'customer', data.customers);
      await client.query('UPDATE actors SET pickup_position=ST_SetSRID(ST_MakePoint($2,$3),4326)::geography WHERE id=ANY($1::uuid[])', [restaurantIds, data.near.lng, data.near.lat]);
      await client.query('INSERT INTO riders(actor_id,capacity) SELECT unnest($1::uuid[]),$2', [riderIds, data.rider_capacity]);
      await client.query(`
        INSERT INTO rider_positions(rider_id,position,last_seen)
        SELECT unnest($1::uuid[]),ST_SetSRID(ST_MakePoint($2,$3),4326)::geography,clock_timestamp()
      `, [riderIds, data.near.lng, data.near.lat]);

      const tokens = (ids: string[], role: EvalRole) => Promise.all(ids.map(async (id) => ({
        id, token: await this.jwt.issue({ id, role }),
      })));
      const [riders, restaurants, customers] = await Promise.all([
        tokens(riderIds, 'rider'), tokens(restaurantIds, 'restaurant'), tokens(customerIds, 'customer'),
      ]);
      const result = { riders: riders.map((rider) => ({ ...rider, capacity: data.rider_capacity })), restaurants, customers };
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try { await client.query('ROLLBACK'); } catch { discard = true; }
      throw error;
    } finally { client.release(discard); }
  }
}
