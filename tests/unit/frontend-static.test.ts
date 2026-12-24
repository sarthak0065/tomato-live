import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app/app.js';

let app: FastifyInstance | undefined;
let root: string;
let frontendRoot: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tomato-frontend-'));
  frontendRoot = join(root, 'frontend');

  await mkdir(join(frontendRoot, 'assets'), { recursive: true });

  await writeFile(
    join(frontendRoot, 'index.html'),
    '<!doctype html><html><body>Tomato Live</body></html>',
  );

  await writeFile(
    join(frontendRoot, 'assets', 'index-test.js'),
    'console.log("Tomato Live");',
  );

  await writeFile(
    join(frontendRoot, 'assets', 'index-test.css'),
    'body { margin: 0; }',
  );

  await writeFile(join(root, '.env'), 'PRIVATE_TEST_MARKER');
  await writeFile(join(root, 'package.json'), 'PRIVATE_TEST_MARKER');
  await writeFile(
    join(frontendRoot, 'private.txt'),
    'PRIVATE_TEST_MARKER',
  );
});

afterEach(async () => {
  try {
    await app?.close();
  } finally {
    app = undefined;
    if (root) await rm(root, { recursive: true, force: true });
  }
});

function createApp() {
  app = buildApp({
    readiness: async () => true,
    logLevel: 'silent',
    frontendRoot,
  });
  return app;
}

describe('production frontend integration', () => {
  it('serves the homepage with HTML and revalidation headers', async () => {
    const server = createApp();
    const response = await server.inject('/');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.headers['cache-control']).toBe('no-cache');
    expect(response.body).toContain('Tomato Live');
  });

  it('serves JavaScript and CSS with appropriate content types', async () => {
    const server = createApp();
    const js = await server.inject('/assets/index-test.js');
    const css = await server.inject('/assets/index-test.css');

    expect(js.statusCode).toBe(200);
    expect(js.headers['content-type']).toContain('javascript');
    expect(js.headers['cache-control']).toContain('immutable');

    expect(css.statusCode).toBe(200);
    expect(css.headers['content-type']).toContain('text/css');
  });

  it('preserves health, readiness and OpenAPI routes', async () => {
    const server = createApp();

    expect((await server.inject('/health')).json())
      .toEqual({ status: 'ok' });

    expect((await server.inject('/ready')).json())
      .toEqual({ status: 'ready' });

    const docs = await server.inject('/docs');
    expect(docs.statusCode).toBe(200);
    expect(docs.json()).toMatchObject({
      openapi: '3.0.3',
      paths: { '/health': {}, '/ready': {} },
    });

    expect(docs.json().paths).not.toHaveProperty('/');
  });

  it('does not intercept unknown API routes with HTML', async () => {
    const server = createApp();
    const response = await server.inject('/api/nonexistent');

    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({
      error: { code: 'NOT_FOUND', message: 'Route not found' },
    });
  });

  it('rejects missing assets and files outside the asset directory', async () => {
    const server = createApp();

    for (const path of [
      '/.env',
      '/package.json',
      '/private.txt',
      '/assets/private.txt',
      '/assets/nonexistent.js',
      '/assets/..%2f..%2fpackage.json',
      '/assets/..%2fprivate.txt',
    ]) {
      const response = await server.inject(path);
      expect([400, 403, 404]).toContain(response.statusCode);
      expect(response.body).not.toContain('PRIVATE_TEST_MARKER');
    }
  });

  it('keeps frontend serving optional for backend-only instances', async () => {
    app = buildApp({
      readiness: async () => true,
      logLevel: 'silent',
    });

    expect((await app.inject('/')).statusCode).toBe(404);
    expect((await app.inject('/assets/index-test.js')).statusCode)
      .toBe(404);
  });
});