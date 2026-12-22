import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app/app.js';
import { ApiError } from '../../src/app/errors.js';

let app: FastifyInstance | undefined;
afterEach(async () => { await app?.close(); app = undefined; });

describe('foundation HTTP contracts', () => {
  it('serves liveness independently of database availability', async () => {
    app = buildApp({ readiness: async () => { throw new Error('database unavailable'); }, logLevel: 'silent' });
    const response = await app.inject({ method: 'GET', url: '/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });
  it('reports readiness only on a successful dependency check', async () => {
    app = buildApp({ readiness: async () => true, logLevel: 'silent' });
    const response = await app.inject({ method: 'GET', url: '/ready' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ready' });
  });
  it('returns a consistent 503 without leaking dependency details', async () => {
    app = buildApp({ readiness: async () => { throw new Error('private database details'); }, logLevel: 'silent' });
    const response = await app.inject({ method: 'GET', url: '/ready' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: { code: 'NOT_READY', message: 'Service is not ready' } });
    expect(response.body).not.toContain('private database');
  });
  it('normalizes unknown routes and application errors', async () => {
    app = buildApp({ readiness: async () => true, logLevel: 'silent' });
    app.get('/conflict', async () => { throw new ApiError(409, 'CONFLICT', 'Resource conflict'); });
    const missing = await app.inject({ method: 'GET', url: '/missing' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
    const conflict = await app.inject({ method: 'GET', url: '/conflict' });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toEqual({ error: { code: 'CONFLICT', message: 'Resource conflict' } });
  });
  it('normalizes validation failures and hides internal errors', async () => {
    app = buildApp({ readiness: async () => true, logLevel: 'silent' });
    app.post('/validation', { schema: { body: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } } } }, async () => ({}));
    app.get('/failure', async () => { throw new Error('private internal details'); });
    const invalid = await app.inject({ method: 'POST', url: '/validation', payload: {} });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toEqual({ error: { code: 'VALIDATION_ERROR', message: 'Invalid request' } });
    const failure = await app.inject({ method: 'GET', url: '/failure' });
    expect(failure.statusCode).toBe(500);
    expect(failure.json()).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
  });
  it('redacts sensitive log fields and omits URL query data', async () => {
    const chunks: string[] = [];
    const stream = new Writable({ write(chunk, _encoding, done) { chunks.push(String(chunk)); done(); } });
    app = buildApp({ readiness: async () => true, logLevel: 'info', logStream: stream });
    app.log.info({ authorization: 'secret-one', token: 'secret-two', headers: { 'x-signature': 'secret-three' }, body: { password: 'secret-six' }, rawBody: 'secret-seven', refresh_token: 'secret-eight' }, 'test log');
    await app.inject({ method: 'GET', url: '/health?token=secret-four', headers: { authorization: 'secret-five' } });
    const output = chunks.join('');
    const records = output.trim().split('\n').map((line) => JSON.parse(line) as unknown);
    expect(records.length).toBeGreaterThan(0);
    expect(output).toContain('test log');
    expect(output).not.toMatch(/secret-(one|two|three|four|five|six|seven|eight)/);
  });
  it('publishes the OpenAPI schema at /docs', async () => {
    app = buildApp({ readiness: async () => true, logLevel: 'silent' });
    const response = await app.inject({ method: 'GET', url: '/docs' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ openapi: '3.0.3', paths: { '/health': {}, '/ready': {} } });
  });
});
