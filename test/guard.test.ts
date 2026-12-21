import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { GeminiClient } from '../src/gemini';
import * as guard from '../src/guard';
import type { Env } from '../src/index';
import type { UnavailableReason } from '../src/unavailable';
import { createCounter } from './support/sql-storage';

const IP = '203.0.113.9';

const BLOCKED = (
  'AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE ' +
  'IS LI NO CH GB AX GF GP MQ RE YT MF GI JE GG IM'
).split(' ');

function request({
  country = 'CO',
  ip = IP,
  cf = { country },
}: { country?: string; ip?: string | null; cf?: object | null } = {}) {
  const incoming = new Request('https://bot.example/chat', {
    method: 'POST',
    headers: ip === null ? {} : { 'CF-Connecting-IP': ip },
  });
  return Object.defineProperty(incoming, 'cf', { value: cf ?? undefined });
}

function setup(overrides: Partial<Env> = {}) {
  const harness = createCounter(overrides);
  const consume = vi.fn((ip: string, now: number) => harness.counter.consume(ip, now));
  const send = vi.fn().mockResolvedValue({ messageId: 'id' });
  const env = {
    CHAT_ENABLED: 'true',
    GEMINI_API_KEY: 'test-key',
    ALERT_EMAIL_TO: 'owner@example.com',
    USAGE: { idFromName: (name: string) => name, get: () => ({ consume }) },
    EMAIL: { send },
    ...overrides,
  } as unknown as Env;
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
  } as unknown as ExecutionContext;
  const use = vi.fn(async (gemini: GeminiClient) => {
    void gemini;
    return new Response('answer');
  });
  const run = (incoming: Request = request()) => guard.withGemini(incoming, env, ctx, use);
  return { ...harness, consume, send, env, use, run, pending };
}

async function expectDenied(
  harness: ReturnType<typeof setup>,
  response: Response,
  reason: UnavailableReason,
) {
  expect(await response.json()).toMatchObject({ error: 'unavailable', reason });
  expect(harness.use).not.toHaveBeenCalled();
}

let outbound: MockInstance<typeof fetch>;
let logs: MockInstance[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-14T20:00:00Z'));
  outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected fetch'));
  logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(() => {}),
  );
});

afterEach(() => {
  expect(outbound).not.toHaveBeenCalled();
  expect(JSON.stringify(logs.flatMap((spy) => spy.mock.calls))).not.toContain(IP);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('withGemini', () => {
  it('hands a client to the callback and returns its response untouched', async () => {
    const harness = setup();

    const response = await harness.run();

    expect(await response.text()).toBe('answer');
    expect(harness.use).toHaveBeenCalledOnce();
    expect(harness.use.mock.calls[0][0].generateContent).toBeTypeOf('function');
    expect(harness.consume).toHaveBeenCalledExactlyOnceWith(IP, Date.now());
  });

  it.each([undefined, '', 'TRUE', 'false', ' true'])(
    'is disabled when CHAT_ENABLED is %j',
    async (value) => {
      const harness = setup({ CHAT_ENABLED: value });

      await expectDenied(harness, await harness.run(), 'disabled');
      expect(harness.consume).not.toHaveBeenCalled();
    },
  );

  it.each([...BLOCKED, 'XX', 'T1', '', 'co'])('blocks country %j', async (country) => {
    const harness = setup();

    await expectDenied(harness, await harness.run(request({ country })), 'region');
    expect(harness.consume).not.toHaveBeenCalled();
  });

  it.each([
    ['cf', null],
    ['country', {}],
  ])('blocks a request without %s', async (_, cf) => {
    const harness = setup();

    await expectDenied(harness, await harness.run(request({ cf })), 'region');
  });

  it.each(['US', 'CO'])('serves country %s', async (country) => {
    const harness = setup();

    await harness.run(request({ country }));

    expect(harness.use).toHaveBeenCalledOnce();
  });

  it.each([
    ['the API key is missing', { GEMINI_API_KEY: undefined }, request()],
    ['the API key is empty', { GEMINI_API_KEY: '' }, request()],
    ['the client address is missing', {}, request({ ip: null })],
  ])('fails closed when %s without using the counter', async (_, overrides, incoming) => {
    const harness = setup(overrides);

    await expectDenied(harness, await harness.run(incoming), 'error');
    expect(harness.consume).not.toHaveBeenCalled();
  });

  it('checks the guards in order', async () => {
    const disabled = setup({ CHAT_ENABLED: 'false', GEMINI_API_KEY: undefined });
    await expectDenied(disabled, await disabled.run(request({ country: 'FR' })), 'disabled');

    const blocked = setup({ GEMINI_API_KEY: undefined });
    await expectDenied(blocked, await blocked.run(request({ country: 'FR' })), 'region');
  });

  it('reports the visitor limit', async () => {
    const harness = setup();
    for (let i = 0; i < 10; i++) await harness.run();
    harness.use.mockClear();
    vi.advanceTimersByTime(61_000);

    await expectDenied(harness, await harness.run(), 'visitor_limit');
  });

  it('reports the minute limit', async () => {
    const harness = setup();
    for (let i = 0; i < 10; i++) await harness.run(request({ ip: `198.51.100.${i}` }));
    harness.use.mockClear();

    await expectDenied(harness, await harness.run(), 'rate_limit');
  });

  it('fails closed when the counter stub throws', async () => {
    const harness = setup({
      USAGE: {
        idFromName: () => 'id',
        get: () => {
          throw new Error(`no stub for ${IP}`);
        },
      } as unknown as Env['USAGE'],
    });

    await expectDenied(harness, await harness.run(), 'error');
  });

  it('fails closed when the counter call rejects', async () => {
    const harness = setup();
    harness.consume.mockRejectedValue(new Error('overloaded'));

    await expectDenied(harness, await harness.run(), 'error');
  });

  it('fails closed when SQL fails inside the counter', async () => {
    const harness = setup();
    harness.faults.failOn = /INSERT INTO daily/;

    await expectDenied(harness, await harness.run(), 'error');
  });

  it('exposes no other way to build a client', () => {
    expect(Object.keys(guard).sort()).toEqual([
      'countryOf',
      'isBlockedCountry',
      'isChatEnabled',
      'withGemini',
    ]);
  });
});

describe('daily limit alert', () => {
  async function reachLimit(harness: ReturnType<typeof setup>) {
    await harness.run();
    harness.db.prepare('UPDATE daily SET n = 399').run();
    harness.db.prepare('DELETE FROM alerts').run();
    harness.use.mockClear();
    const response = await harness.run();
    await Promise.all(harness.pending);
    return response;
  }

  it('is sent once when the limit is reached and again the next day', async () => {
    const harness = setup();

    await reachLimit(harness);
    harness.use.mockClear();
    for (let i = 0; i < 5; i++) await expectDenied(harness, await harness.run(), 'daily_limit');
    await Promise.all(harness.pending);

    expect(harness.send).toHaveBeenCalledExactlyOnceWith({
      from: 'alertas@jpsalazarg.com',
      to: 'owner@example.com',
      subject: 'jpsalazarg-bot: daily limit reached (2026-12-14)',
      text: expect.stringContaining('400 requests for 2026-12-14'),
    });
    expect(JSON.stringify(harness.send.mock.calls)).not.toContain(IP);
    expect(console.log).toHaveBeenCalledExactlyOnceWith('Daily limit alert sent', 'id');

    vi.setSystemTime(new Date('2026-12-15T20:00:00Z'));
    await reachLimit(harness);

    expect(harness.send).toHaveBeenCalledTimes(2);
  });

  it('reports the lowered limit and is sent once', async () => {
    const harness = setup({ DAILY_LIMIT_OVERRIDE: '2' });

    const first = await harness.run();
    const second = await harness.run();
    harness.use.mockClear();
    await expectDenied(harness, await harness.run(), 'daily_limit');
    await Promise.all(harness.pending);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(harness.send).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ text: expect.stringContaining('2 requests for 2026-12-14') }),
    );
  });

  it('does not change the response when sending fails', async () => {
    const harness = setup();
    harness.send.mockRejectedValue(
      Object.assign(new Error('owner@example.com is not verified'), { code: 'E_NOT_VERIFIED' }),
    );

    const response = await reachLimit(harness);

    expect(await response.text()).toBe('answer');
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      'Daily limit alert failed',
      'E_NOT_VERIFIED',
    );
  });

  it.each([undefined, ''])('sends nothing when ALERT_EMAIL_TO is %j', async (address) => {
    const harness = setup({ ALERT_EMAIL_TO: address });

    const response = await reachLimit(harness);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('answer');
    expect(harness.send).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledOnce();
  });
});
