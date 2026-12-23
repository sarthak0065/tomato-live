import { Pool } from 'pg';
import { readMigrations } from './migrate.js';

export function createPool(connectionString: string, max: number, onIdleError?: () => void): Pool {
  const pool = new Pool({
    connectionString, max,
    connectionTimeoutMillis: 3000,
    idleTimeoutMillis: 30_000,
    statement_timeout: 10_000,
    query_timeout: 12_000,
  });
  pool.on('error', () => onIdleError?.());
  return pool;
}

export const abuseAccountingConcurrency = 2;

export function createAbusePool(connectionString: string, onIdleError?: () => void): Pool {
  const pool = new Pool({
    connectionString, max: abuseAccountingConcurrency,
    connectionTimeoutMillis: 500, idleTimeoutMillis: 30_000,
    lock_timeout: 250, statement_timeout: 500, query_timeout: 800,
  });
  pool.on('error', () => onIdleError?.());
  return pool;
}

export async function isDatabaseReady(pool: Pool): Promise<boolean> {
  try {
    const expected = await readMigrations();
    const result = await pool.query<{ name: string; checksum: string }>(
      'SELECT name, checksum FROM schema_migrations ORDER BY name',
    );
    if (result.rows.length !== expected.length) return false;
    if (!expected.every((migration, index) => {
      const applied = result.rows[index];
      return applied?.name === migration.name && applied.checksum === migration.checksum;
    })) return false;
    await pool.query('SELECT PostGIS_Version()');
    return true;
  } catch {
    return false;
  }
}
