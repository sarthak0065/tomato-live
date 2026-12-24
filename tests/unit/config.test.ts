import { describe, expect, it } from 'vitest';
import { readConfig } from '../../src/app/config.js';

const valid = { DATABASE_URL: 'postgresql://test@localhost/test' };

describe('environment configuration', () => {
  it('defaults to a local server and disables evaluation seeding', () => {
    expect(readConfig(valid)).toMatchObject({
      host: '127.0.0.1', port: 3000, enableEvalActors: false,
    });
  });
  it('parses explicit port and false/true flags', () => {
    expect(readConfig({ ...valid, PORT: '8080', ENABLE_EVAL_ACTORS: 'true' }))
      .toMatchObject({ port: 8080, enableEvalActors: true });
    expect(readConfig({ ...valid, ENABLE_EVAL_ACTORS: 'false' }).enableEvalActors).toBe(false);
  });

  it('defaults API request quotas and accepts explicit positive overrides', () => {
    expect(readConfig(valid).rateLimits).toEqual({ actor: 1200, authFailure: 120, webhook: 1200, webhookInvalid: 120 });
    expect(readConfig({ ...valid, API_RATE_LIMIT_ACTOR_PER_MINUTE: '300', API_RATE_LIMIT_AUTH_FAILURE_PER_MINUTE: '20', API_RATE_LIMIT_WEBHOOK_PER_MINUTE: '600', API_RATE_LIMIT_WEBHOOK_INVALID_PER_MINUTE: '40' }).rateLimits)
      .toEqual({ actor: 300, authFailure: 20, webhook: 600, webhookInvalid: 40 });
    expect(() => readConfig({ ...valid, API_RATE_LIMIT_ACTOR_PER_MINUTE: '0' })).toThrow(/API_RATE_LIMIT_ACTOR_PER_MINUTE/);
    expect(() => readConfig({ ...valid, API_RATE_LIMIT_WEBHOOK_PER_MINUTE: '1.1' })).toThrow(/API_RATE_LIMIT_WEBHOOK_PER_MINUTE/);
  });
  it.each(['0', '65536', 'abc', '1.5'])('rejects invalid port %s', (port) => {
    expect(() => readConfig({ ...valid, PORT: port })).toThrow(/PORT/);
  });
  it('requires a PostgreSQL URL and rejects other URL schemes', () => {
    expect(() => readConfig({})).toThrow(/DATABASE_URL/);
    expect(() => readConfig({ DATABASE_URL: 'https://example.com' })).toThrow(/DATABASE_URL/);
  });
  it('rejects malformed booleans and avoids exposing credentials in validation errors', () => {
    expect(() => readConfig({ ...valid, ENABLE_EVAL_ACTORS: 'yes' })).toThrow(/ENABLE_EVAL_ACTORS/);
    expect(() => readConfig({ DATABASE_URL: 'private-value' })).toThrow(/DATABASE_URL/);
    try {
      readConfig({ DATABASE_URL: 'private-value' });
    } catch (error) {
      expect(String(error)).not.toContain('private-value');
    }
  });
});

describe('dispatch worker concurrency', () => {
  it('defaults to one worker', () => {
    expect(readConfig(valid)).toMatchObject({
      dispatchWorkerConcurrency: 1,
    });
  });

  it.each(['1', '4', '8'])('accepts concurrency %s', (value) => {
    expect(readConfig({
      ...valid,
      DISPATCH_WORKER_CONCURRENCY: value,
    })).toMatchObject({
      dispatchWorkerConcurrency: Number(value),
    });
  });

  it.each(['0', '9', '-1', '1.5', 'abc', ''])(
    'rejects invalid concurrency %s',
    (value) => {
      expect(() => readConfig({
        ...valid,
        DISPATCH_WORKER_CONCURRENCY: value,
      })).toThrow(/DISPATCH_WORKER_CONCURRENCY/);
    },
  );
});
