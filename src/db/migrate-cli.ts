import { ConfigError, readConfig } from '../app/config.js';
import { createPool } from './pool.js';
import { migrate } from './migrate.js';

async function main() {
  const config = readConfig();
  const pool = createPool(config.databaseUrl, config.dbPoolMax);
  try {
    const applied = await migrate(pool);
    console.log(applied.length ? `Applied migrations: ${applied.join(', ')}` : 'Database migrations are current');
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }
  const code = typeof error === 'object' && error !== null && 'code' in error &&
    typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code) ? error.code : 'MIGRATION_ERROR';
  console.error(`Migration failed (${code}). Check database connectivity, privileges and migration history.`);
  process.exitCode = 1;
});
