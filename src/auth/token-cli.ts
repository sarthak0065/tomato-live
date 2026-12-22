import { ConfigError, readConfig } from '../app/config.js';
import { ApiError } from '../app/errors.js';
import { createPool } from '../db/pool.js';
import { readAuthConfig } from './config.js';
import { JwtService } from './jwt.js';
import { issueForActor } from './actors.js';

async function main() {
  if (process.argv.length !== 3) throw new ApiError(400, 'VALIDATION_ERROR', 'Usage: npm run auth:token -- <actor-id>');
  const config = readConfig();
  const jwt = new JwtService(readAuthConfig());
  const pool = createPool(config.databaseUrl, config.dbPoolMax);
  try {
    // Standard output is intentional for the authorized operator; never log the token in the API.
    process.stdout.write(await issueForActor(pool, jwt, process.argv[2]) + '\n');
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError || error instanceof ApiError ? error.message : 'Token issuance failed.');
  process.exitCode = 1;
});
