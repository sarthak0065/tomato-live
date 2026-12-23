import type { Pool, PoolClient } from 'pg';
import type { Principal } from '../auth/principal.js';
import { abuseAccountingConcurrency } from '../db/pool.js';
import { ApiError } from './errors.js';

export interface ApiRateLimitPolicy {
  actor: number;
  authFailure: number;
  webhook: number;
  webhookInvalid: number;
}

export const defaultApiRateLimits: ApiRateLimitPolicy = { actor: 1200, authFailure: 120, webhook: 1200, webhookInvalid: 120 };

type AbuseScope = 'auth_failure' | 'webhook_invalid';

// Never reset a bucket backwards if a statement waited on the row lock.
const admitBucket = `ON CONFLICT (scope,subject) DO UPDATE
  SET window_start=GREATEST(api_rate_limits.window_start,EXCLUDED.window_start),
      request_count=CASE WHEN api_rate_limits.window_start<EXCLUDED.window_start
        THEN 1 ELSE api_rate_limits.request_count+1 END
  WHERE api_rate_limits.window_start<EXCLUDED.window_start OR api_rate_limits.request_count<$3
  RETURNING request_count`;

export class ApiRateLimiter {
  private abuseInFlight = 0;

  constructor(private readonly pool: Pool, private readonly abusePool: Pool,
    private readonly policy: ApiRateLimitPolicy = defaultApiRateLimits) {}

  // Maintenance runs independently of admissions. Concurrent sweepers skip locked
  // rows, and select/delete in one statement so a refreshed bucket cannot be removed.
  async cleanupExpired(): Promise<number> {
    const result = await this.pool.query(`
      WITH expired AS (
        SELECT scope,subject FROM api_rate_limits
        WHERE window_start < statement_timestamp()-interval '10 minutes'
        ORDER BY window_start,scope,subject LIMIT 1000 FOR UPDATE SKIP LOCKED
      )
      DELETE FROM api_rate_limits b USING expired e
      WHERE b.scope=e.scope AND b.subject=e.subject
        AND b.window_start < statement_timestamp()-interval '10 minutes'
    `);
    return result.rowCount ?? 0;
  }

  async admitActor(claims: Principal): Promise<boolean> {
    // Match the verified JWT to the persisted role and admit its bucket in one database
    // round trip. Invalid subjects never create actor buckets.
    const result = await this.pool.query<{ admitted: boolean }>(`
      WITH verified AS (SELECT id FROM actors WHERE id=$1::uuid AND role=$2),
      admitted AS (
        INSERT INTO api_rate_limits(scope,subject,window_start,request_count)
        SELECT 'actor',id::text,date_trunc('minute',clock_timestamp()),1 FROM verified WHERE true
        ${admitBucket}
      )
      SELECT EXISTS(SELECT 1 FROM admitted) AS admitted FROM verified
    `, [claims.id, claims.role, this.policy.actor]);
    const row = result.rows[0];
    if (!row) return false;
    if (!row.admitted) throw new ApiError(429, 'RATE_LIMITED', 'API request limit exceeded', 60);
    return true;
  }

  async enforce(scope: AbuseScope, subject: string): Promise<void> {
    // Only failed verification reaches this pool; never queue abuse work behind it.
    if (this.abuseInFlight >= abuseAccountingConcurrency) throw new ApiError(429, 'RATE_LIMITED', 'API request limit exceeded', 60);
    this.abuseInFlight++;
    try {
      await this.admitSource(this.abusePool, scope, subject, scope === 'auth_failure' ? this.policy.authFailure : this.policy.webhookInvalid);
    } catch {
      // Saturation, lock deadlines and accounting outages fail closed for invalid attempts.
      throw new ApiError(429, 'RATE_LIMITED', 'API request limit exceeded', 60);
    } finally {
      this.abuseInFlight--;
    }
  }

  async admitPayment(client: PoolClient, subject: string): Promise<void> {
    await this.admitSource(client, 'webhook', subject, this.policy.webhook);
  }

  private async admitSource(db: Pool | PoolClient, scope: AbuseScope | 'webhook', subject: string, limit: number): Promise<void> {
    const result = await db.query(`
      INSERT INTO api_rate_limits(scope,subject,window_start,request_count)
      VALUES ($1,$2,date_trunc('minute',clock_timestamp()),1)
      ${admitBucket}
    `, [scope, subject, limit]);
    if (result.rowCount !== 1) throw new ApiError(429, 'RATE_LIMITED', 'API request limit exceeded', 60);
  }
}
