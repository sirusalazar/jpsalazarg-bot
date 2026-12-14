import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import worker, { type Env } from '../src/index';

const env: Env = { APP_VERSION: 'abc123' };

function call(path: string, init?: RequestInit, bindings: Env = env): Response {
  return worker.fetch(new Request(`https://bot.example${path}`, init), bindings);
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
    const response = call('/health');

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ status: 'ok', version: 'abc123' });
  });

  it.each([
    ['missing', {} as Env],
    ['empty', { APP_VERSION: '' }],
  ])('reports dev when APP_VERSION is %s', async (_, bindings) => {
    const response = call('/health', undefined, bindings);

    expect(await response.json()).toEqual({ status: 'ok', version: 'dev' });
  });

  it.each(['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS'])('rejects %s on /health', (method) => {
    const response = call('/health', { method });

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
  });

  it.each(['/', '/nope', '/health/', '/healthz'])('returns 404 for %s', (path) => {
    expect(call(path).status).toBe(404);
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
      vars: { APP_VERSION: 'dev' },
    });
  });

  it('declares no routes or bindings', () => {
    expect(Object.keys(config).sort()).toEqual([
      '$schema',
      'compatibility_date',
      'main',
      'name',
      'preview_urls',
      'vars',
      'workers_dev',
    ]);
    expect(Object.keys(config.vars)).toEqual(['APP_VERSION']);
  });
});
