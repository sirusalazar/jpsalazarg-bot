import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import worker, { type Env } from '../src/index';

const env = { APP_VERSION: 'abc123' } as Env;

const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;

async function call(path: string, init?: RequestInit, bindings: Env = env): Promise<Response> {
  return worker.fetch(new Request(`https://bot.example${path}`, init), bindings, ctx);
}

describe('worker', () => {
  let outbound: MockInstance<typeof fetch>;

  beforeEach(() => {
    outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected fetch'));
  });

  afterEach(() => {
    expect(outbound).not.toHaveBeenCalled();
    outbound.mockRestore();
  });

  it('reports status and version on GET /health', async () => {
    const response = await call('/health');

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ status: 'ok', version: 'abc123' });
  });

  it.each([
    ['missing', {} as Env],
    ['empty', { APP_VERSION: '' } as Env],
  ])('reports dev when APP_VERSION is %s', async (_, bindings) => {
    const response = await call('/health', undefined, bindings);

    expect(await response.json()).toEqual({ status: 'ok', version: 'dev' });
  });

  it.each(['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS'])('rejects %s on /health', async (method) => {
    const response = await call('/health', { method });

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
  });

  it.each(['/', '/nope', '/health/', '/healthz'])('returns 404 for %s', async (path) => {
    expect((await call(path)).status).toBe(404);
  });
});

describe('wrangler.json', () => {
  const config = JSON.parse(readFileSync(join(import.meta.dirname, '../wrangler.json'), 'utf8'));

  it('publishes only on workers.dev', () => {
    expect(config).toMatchObject({
      name: 'jpsalazarg-bot',
      main: 'src/index.ts',
      workers_dev: true,
      preview_urls: false,
    });
  });

  it('keeps console logs but no invocation logs', () => {
    expect(config.observability).toEqual({ logs: { enabled: true, invocation_logs: false } });
  });

  it('declares exactly these keys and no routes', () => {
    expect(Object.keys(config).sort()).toEqual([
      '$schema',
      'compatibility_date',
      'durable_objects',
      'main',
      'migrations',
      'name',
      'observability',
      'preview_urls',
      'send_email',
      'vars',
      'workers_dev',
    ]);
  });

  it('enables the chat behind the development secret', () => {
    expect(config.vars).toEqual({
      APP_VERSION: 'dev',
      CHAT_ENABLED: 'true',
      DAILY_LIMIT_OVERRIDE: '4',
    });
  });

  it('binds the usage counter as a SQLite Durable Object', () => {
    expect(config.durable_objects).toEqual({
      bindings: [{ name: 'USAGE', class_name: 'UsageCounter' }],
    });
    expect(config.migrations).toEqual([{ tag: 'v1', new_sqlite_classes: ['UsageCounter'] }]);
  });

  it('declares an email binding without any address', () => {
    expect(config.send_email).toEqual([{ name: 'EMAIL' }]);
  });
});
