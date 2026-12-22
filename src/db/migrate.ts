import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { Pool } from 'pg';

const migrationsDirectory = new URL('../../migrations/', import.meta.url);
const migrationLock = [20261222, 1] as const;

export async function readMigrations() {
  const names = (await readdir(migrationsDirectory)).filter((name) => /^\d{3}_.+\.sql$/.test(name)).sort();
  if (names.length === 0) throw new Error('No database migrations found');
  if (new Set(names.map((name) => name.slice(0, 3))).size !== names.length) {
    throw new Error('Duplicate migration version');
  }
  return Promise.all(names.map(async (name) => {
    const sql = (await readFile(new URL(name, migrationsDirectory), 'utf8')).replace(/\r\n/g, '\n');
    return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
  }));
}

export async function migrate(pool: Pool): Promise<string[]> {
  const migrations = await readMigrations();
  const client = await pool.connect();
  const applied: string[] = [];
  let lockHeld = false;
  let connectionError: Error | undefined;
  try {
    await client.query('SELECT pg_advisory_lock($1, $2)', [...migrationLock]);
    lockHeld = true;
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
      )
    `);
    const existing = await client.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migrations ORDER BY name');
    const known = new Map(migrations.map((migration) => [migration.name, migration.checksum]));
    for (const row of existing.rows) {
      if (known.get(row.name) !== row.checksum) throw new Error(`Migration history mismatch: ${row.name}`);
    }
    if (existing.rows.some((row, index) => row.name !== migrations[index]?.name)) {
      throw new Error('Migration history is out of order');
    }
    const alreadyApplied = new Set(existing.rows.map((row) => row.name));
    for (const migration of migrations) {
      if (alreadyApplied.has(migration.name)) continue;
      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query('INSERT INTO schema_migrations(name, checksum) VALUES ($1, $2)', [migration.name, migration.checksum]);
        await client.query('COMMIT');
        applied.push(migration.name);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    return applied;
  } finally {
    try {
      if (lockHeld) await client.query('SELECT pg_advisory_unlock($1, $2)', [...migrationLock]);
    } catch {
      connectionError = new Error('Migration connection cleanup failed');
    } finally {
      client.release(connectionError);
    }
  }
}
