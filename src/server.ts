import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ConfigError, readConfig } from './app/config.js';
import { buildApp } from './app/app.js';
import { createAbusePool, createPool, isDatabaseReady } from './db/pool.js';
import { OrderService } from './orders/service.js';
import { readAuthConfig } from './auth/config.js';
import { JwtService } from './auth/jwt.js';
import { createAuthenticationResolver } from './auth/actors.js';
import { EvalActorService } from './eval/service.js';
import { readPaymentSecret } from './payments/config.js';
import { DispatchService } from './dispatch/service.js';
import { startDispatchWorker } from './dispatch/worker.js';
import { readSupportConfig } from './support/config.js';
import { ChatCompletionProvider } from './support/provider.js';
import { ApiRateLimiter } from './app/rate-limit.js';

async function main() {
  const config = readConfig();
  const jwt = new JwtService(readAuthConfig());
  const paymentSecret = readPaymentSecret();
  const supportConfig = readSupportConfig();
  const pool = createPool(config.databaseUrl, config.dbPoolMax, () => {
    app.log.error({ code: 'DATABASE_CONNECTION_ERROR' }, 'Idle database connection failed');
  });
  const abusePool = createAbusePool(config.databaseUrl, () => {
    app.log.error({ code: 'ABUSE_DATABASE_CONNECTION_ERROR' }, 'Idle abuse accounting connection failed');
  });
  const rateLimiter = new ApiRateLimiter(pool, abusePool, config.rateLimits);
  const authenticate = createAuthenticationResolver(pool, jwt, rateLimiter);
  const frontendRoot = fileURLToPath(
    new URL('./frontend/', import.meta.url),
  );

  const app = buildApp({
    ...(existsSync(new URL('./frontend/index.html', import.meta.url))
      ? { frontendRoot }
      : {}),
    readiness: () => isDatabaseReady(pool), logLevel: config.logLevel,
    orders: { service: new OrderService(pool), authenticate },
    evalActors: { service: new EvalActorService(pool, jwt), enabled: config.enableEvalActors },
    payments: { pool, secret: paymentSecret, rateLimiter },
    riderLocations: { pool, authenticate },
    dispatch: { pool, authenticate, radiusMeters: config.dispatchRadiusMeters },
    tracking: { pool, authenticate },
    support: { pool, authenticate, provider: supportConfig ? new ChatCompletionProvider(supportConfig) : undefined,
      timeoutMs: supportConfig?.timeoutMs ?? 10000, maxConcurrent: supportConfig?.maxConcurrent ?? 4 },
  });
  const worker = startDispatchWorker(new DispatchService(pool, config.dispatchRadiusMeters, (job) => {
    app.log.warn({ code: 'DISPATCH_RETRY', job_id: job.id, attempts: job.attempts }, 'Dispatch job failed; retry scheduled');
  }), () => app.log.error({ code: 'DISPATCH_WORKER_ERROR' }, 'Dispatch worker operation failed'), {
    run: () => rateLimiter.cleanupExpired(),
    onError: () => app.log.error({ code: 'RATE_LIMIT_CLEANUP_ERROR' }, 'Rate-limit maintenance failed'),
  }, config.dispatchWorkerConcurrency);
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await app.close();
    } finally {
      await worker.stop();
      await Promise.all([pool.end(), abusePool.end()]);
    }
  };

  process.once('SIGTERM', () => { void shutdown().catch(() => { process.exitCode = 1; }); });
  process.once('SIGINT', () => { void shutdown().catch(() => { process.exitCode = 1; }); });
  try {
    await app.listen({ host: config.host, port: config.port });
  } catch {
    app.log.error({ code: 'SERVER_START_FAILED' }, 'Server failed to start');
    await shutdown();
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? error.message : 'Server startup failed.');
  process.exitCode = 1;
});
