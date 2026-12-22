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
