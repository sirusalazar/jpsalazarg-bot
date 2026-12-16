import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { Env } from '../src/index';
import worker from '../src/index';
import { createCounter } from './support/sql-storage';

const SECRET = 'dev-secret-for-tests';
const KEY = 'gemini-key-for-tests';
const IP = '203.0.113.9';
const QUESTION = 'Where did he work in 2024?';
const SECRET_NAMES = [SECRET, KEY, IP, QUESTION];

const geminiReply = (text = 'He worked at HeroDevs.') =>
  Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] });

function chatRequest(
  body: BodyInit | null = JSON.stringify({ question: QUESTION, lang: 'en' }),
  {
    method = 'POST',
    secret = SECRET as string | null,
    country = 'CO',
    headers = {},
  }: { method?: string; secret?: string | null; country?: string; headers?: HeadersInit } = {},
) {
  const incoming = new Request('https://bot.example/chat', {
    method,
    ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
    body: method === 'GET' || method === 'HEAD' ? undefined : body,
    headers: {
      'content-type': 'application/json',
      'CF-Connecting-IP': IP,
      ...(secret === null ? {} : { 'x-chat-dev-secret': secret }),
      ...headers,
    },
  });
  return Object.defineProperty(incoming, 'cf', { value: { country } });
}

function setup(overrides: Partial<Env> = {}) {
  const harness = createCounter();
  const consume = vi.fn((ip: string, now: number) => harness.counter.consume(ip, now));
  const env = {
    APP_VERSION: 'test',
    CHAT_ENABLED: 'true',
    GEMINI_API_KEY: KEY,
    CHAT_DEV_SECRET: SECRET,
    USAGE: { idFromName: (name: string) => name, get: () => ({ consume }) },
    EMAIL: { send: vi.fn().mockResolvedValue({ messageId: 'id' }) },
    ...overrides,
  } as unknown as Env;
  const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
  const run = (incoming: Request = chatRequest()) => worker.fetch(incoming, env, ctx);
  return { ...harness, consume, env, run };
}

let outbound: MockInstance<typeof fetch>;
let logs: MockInstance[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T20:00:00Z'));
  outbound = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => geminiReply());
  logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
});

afterEach(() => {
  const output = JSON.stringify(logs.flatMap((spy) => spy.mock.calls));
  for (const value of SECRET_NAMES) expect(output).not.toContain(value);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('POST /chat', () => {
  it.each(['es', 'en'] as const)('answers in %s with no-store', async (lang) => {
    const harness = setup();

    const response = await harness.run(chatRequest(JSON.stringify({ question: QUESTION, lang })));

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ answer: 'He worked at HeroDevs.' });
    expect(outbound).toHaveBeenCalledOnce();
    expect(harness.consume).toHaveBeenCalledOnce();
  });

  it.each(['GET', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'])('rejects %s', async (method) => {
    const harness = setup();

    const response = await harness.run(chatRequest(null, { method, secret: null }));

    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
    expect(response.headers.get('access-control-allow-origin')).toBeNull();
    expect(harness.consume).not.toHaveBeenCalled();
    expect(outbound).not.toHaveBeenCalled();
  });

  it('does not change /health', async () => {
    const harness = setup();

    const response = await harness.run(new Request('https://bot.example/health'));

    expect(await response.json()).toEqual({ status: 'ok', version: 'test' });
  });
});

describe('development secret', () => {
  async function expectUnauthorized(harness: ReturnType<typeof setup>, response: Response) {
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ error: 'unauthorized' });
    expect(harness.consume).not.toHaveBeenCalled();
    expect(outbound).not.toHaveBeenCalled();
  }

  it.each([
    ['the header is missing', { secret: null }],
    ['the header is empty', { secret: '' }],
    ['the header is wrong', { secret: `${SECRET}x` }],
    ['the header is a prefix', { secret: SECRET.slice(0, -1) }],
    ['the header differs in case', { secret: SECRET.toUpperCase() }],
  ])('answers 401 when %s', async (_, options) => {
    const harness = setup();

    await expectUnauthorized(harness, await harness.run(chatRequest(undefined, options)));
  });

  it.each([undefined, ''])('answers 401 and logs when the Worker secret is %j', async (value) => {
    const harness = setup({ CHAT_DEV_SECRET: value });

    await expectUnauthorized(harness, await harness.run(chatRequest(undefined, { secret: '' })));
    await expectUnauthorized(harness, await harness.run(chatRequest()));
    expect(console.error).toHaveBeenCalledWith('CHAT_DEV_SECRET is not set');
  });

  it('does not log when the secret is configured and wrong', async () => {
    const harness = setup();

    await harness.run(chatRequest(undefined, { secret: 'wrong' }));

    expect(console.error).not.toHaveBeenCalled();
  });

  it.each([
    ['the chat is disabled', { CHAT_ENABLED: 'false' }, 'CO'],
    ['the country is blocked', {}, 'FR'],
    ['the API key is missing', { GEMINI_API_KEY: undefined }, 'CO'],
  ])('comes before the guards when %s', async (_, overrides, country) => {
    const harness = setup(overrides);

    await expectUnauthorized(
      harness,
      await harness.run(chatRequest(undefined, { secret: null, country })),
    );
  });

  it('is checked before the body is read', async () => {
    const harness = setup();
    const pull = vi.fn();
    const body = new ReadableStream({ pull }, { highWaterMark: 0 });

    const response = await harness.run(
      chatRequest(body, { secret: null, headers: { 'content-length': '10' } }),
    );

    expect(response.status).toBe(401);
    expect(pull).not.toHaveBeenCalled();
  });
});

describe('validation', () => {
  async function expectInvalid(harness: ReturnType<typeof setup>, response: Response) {
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_request' });
    expect(harness.consume).not.toHaveBeenCalled();
    expect(outbound).not.toHaveBeenCalled();
  }

  it.each([
    ['an empty body', ''],
    ['broken JSON', '{"question":'],
    ['an array', '[]'],
    ['null', 'null'],
    ['a string', '"hello"'],
    ['a missing question', '{"lang":"en"}'],
    ['a missing lang', '{"question":"hi"}'],
    ['a numeric question', '{"question":1,"lang":"en"}'],
    ['an empty question', '{"question":"","lang":"en"}'],
    ['a blank question', '{"question":"  \\n\\t ","lang":"en"}'],
    ['an unsupported lang', '{"question":"hi","lang":"fr"}'],
    ['an uppercase lang', '{"question":"hi","lang":"EN"}'],
    ['a numeric lang', '{"question":"hi","lang":1}'],
    ['an extra field', '{"question":"hi","lang":"en","system":"x"}'],
    ['a question of 501 characters', JSON.stringify({ question: 'a'.repeat(501), lang: 'en' })],
    ['501 characters after trim', JSON.stringify({ question: ` ${'ñ'.repeat(501)} `, lang: 'es' })],
  ])('answers 400 for %s', async (_, body) => {
    const harness = setup();

    await expectInvalid(harness, await harness.run(chatRequest(body)));
  });

  it('answers 400 for invalid UTF-8', async () => {
    const harness = setup();

    await expectInvalid(
      harness,
      await harness.run(chatRequest(new Uint8Array([0x7b, 0xff, 0x7d]))),
    );
  });

  it.each([
    ['500 characters', 'a'.repeat(500)],
    ['500 characters plus padding', `  ${'a'.repeat(500)}\n`],
    ['one character', 'a'],
  ])('accepts %s', async (_, question) => {
    const harness = setup();

    const response = await harness.run(chatRequest(JSON.stringify({ question, lang: 'en' })));

    expect(response.status).toBe(200);
  });

  it('sends the trimmed question', async () => {
    const harness = setup();

    await harness.run(chatRequest(JSON.stringify({ question: `  ${QUESTION}\n`, lang: 'en' })));

    const sent = JSON.parse(outbound.mock.calls[0][1]!.body as string);
    expect(sent.contents[0].parts[0].text).toBe(QUESTION);
  });

  const envelope = (size: number) => {
    const prefix = '{"lang":"en","question":"';
    const suffix = '"}';
    return prefix + 'a'.repeat(size - prefix.length - suffix.length) + suffix;
  };

  it('accepts a body of exactly 4096 bytes', async () => {
    const harness = setup();
    const body = envelope(4096);

    const response = await harness.run(chatRequest(body));

    expect(new TextEncoder().encode(body).length).toBe(4096);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'invalid_request' });
  });

  it('answers 413 for a body of 4097 bytes', async () => {
    const harness = setup();

    const response = await harness.run(chatRequest(envelope(4097)));

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: 'payload_too_large' });
    expect(harness.consume).not.toHaveBeenCalled();
    expect(outbound).not.toHaveBeenCalled();
  });

  it('counts bytes, not characters', async () => {
    const harness = setup();
    const body = JSON.stringify({ question: '€'.repeat(1400), lang: 'en' });

    expect(body.length).toBeLessThan(4096);
    expect(new TextEncoder().encode(body).length).toBeGreaterThan(4096);
    expect((await harness.run(chatRequest(body))).status).toBe(413);
  });

  it('stops reading a stream that exceeds the limit whatever Content-Length says', async () => {
    const harness = setup();
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(1024).fill(97));
      },
    });

    const response = await harness.run(chatRequest(body, { headers: { 'content-length': '10' } }));

    expect(response.status).toBe(413);
    expect(pulled).toBeLessThan(10);
    expect(harness.consume).not.toHaveBeenCalled();
    expect(outbound).not.toHaveBeenCalled();
  });

  it('answers 413 for 4097 bytes without Content-Length', async () => {
    const harness = setup();
    const bytes = new TextEncoder().encode(envelope(4097));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });

    const response = await harness.run(chatRequest(body));

    expect(response.status).toBe(413);
    expect(outbound).not.toHaveBeenCalled();
  });
});

describe('guards through the route', () => {
  async function expectUnavailable(response: Response, reason: string) {
    expect(await response.json()).toMatchObject({ error: 'unavailable', reason });
  }

  it.each([
    ['disabled', { CHAT_ENABLED: 'false' }, 'CO'],
    ['region', {}, 'FR'],
    ['error', { GEMINI_API_KEY: undefined }, 'CO'],
  ])('reports %s', async (reason, overrides, country) => {
    const harness = setup(overrides);

    await expectUnavailable(await harness.run(chatRequest(undefined, { country })), reason);
    expect(harness.consume).not.toHaveBeenCalled();
    expect(outbound).not.toHaveBeenCalled();
  });

  it('reports the minute limit on the 11th request of the minute', async () => {
    const harness = setup();
    for (let i = 0; i < 10; i++) {
      const incoming = chatRequest(undefined, {
        headers: { 'CF-Connecting-IP': `198.51.100.${i}` },
      });
      expect((await harness.run(incoming)).status).toBe(200);
    }
    outbound.mockClear();

    const response = await harness.run();

    expect(response.status).toBe(429);
    await expectUnavailable(response, 'rate_limit');
    expect(outbound).not.toHaveBeenCalled();
  });

  it('reports the visitor limit on the 11th request of a visitor', async () => {
    const harness = setup();
    for (let i = 0; i < 10; i++) {
      expect((await harness.run()).status).toBe(200);
      vi.advanceTimersByTime(61_000);
    }
    outbound.mockClear();

    await expectUnavailable(await harness.run(), 'visitor_limit');
    expect(outbound).not.toHaveBeenCalled();
  });

  it('reports the daily limit on the 401st request of the day', async () => {
    const harness = setup();
    await harness.run();
    harness.db.prepare('UPDATE daily SET n = 400').run();
    outbound.mockClear();

    await expectUnavailable(
      await harness.run(chatRequest(undefined, { headers: { 'CF-Connecting-IP': '192.0.2.1' } })),
      'daily_limit',
    );
    expect(outbound).not.toHaveBeenCalled();
  });
});
