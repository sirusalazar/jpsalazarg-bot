import { describe, expect, it } from 'vitest';
import { dailyLimit, normalizeIp } from '../src/usage-counter';
import { createCounter } from './support/sql-storage';

const NOON = Date.parse('2026-12-14T20:00:00Z');
const NEXT_NOON = Date.parse('2026-12-15T20:00:00Z');
const SPACING = 7_000;

type Harness = ReturnType<typeof createCounter>;

async function grant(harness: Harness, times: number, start = NOON, ipOf = distinctIp) {
  const results = [];
  for (let i = 0; i < times; i++) {
    results.push(await harness.counter.consume(ipOf(i), start + i * SPACING));
  }
  return results;
}

function distinctIp(i: number): string {
  return `198.51.${Math.floor(i / 250)}.${i % 250}`;
}

function snapshot(harness: Harness) {
  return ['daily', 'visitors', 'hits'].map((table) => harness.rows(table));
}

describe('daily limit', () => {
  it('grants 400 requests in a day and denies the next without counting it', async () => {
    const harness = createCounter();
    const results = await grant(harness, 400);
    const now = NOON + 400 * SPACING;
    harness.db.prepare('DELETE FROM hits').run();
    const before = snapshot(harness);

    expect(results.every((result) => result.allowed)).toBe(true);
    expect(await harness.counter.consume('203.0.113.9', now)).toEqual({
      allowed: false,
      reason: 'daily_limit',
    });
    expect(snapshot(harness)).toEqual(before);
    expect(harness.rows('daily')).toEqual([{ day: '2026-12-14', n: 400 }]);
  });

  it('grants again on the next Pacific day', async () => {
    const harness = createCounter();
    await grant(harness, 400);

    expect(await harness.counter.consume('203.0.113.9', NEXT_NOON)).toEqual({
      allowed: true,
      alert: false,
    });
  });

  it('flags the alert only on the request that reaches the limit, once per day', async () => {
    const harness = createCounter();

    const first = await grant(harness, 400);
    const after = await grant(harness, 5, NOON + 400 * SPACING);
    const next = await grant(harness, 400, NEXT_NOON);

    const alerts = (results: typeof first) =>
      results.flatMap((result, i) => (result.allowed && result.alert ? [i] : []));
    expect(alerts(first)).toEqual([399]);
    expect(alerts(after)).toEqual([]);
    expect(alerts(next)).toEqual([399]);
  });
});

describe('minute limit', () => {
  it('uses a sliding window of 60 seconds', async () => {
    const harness = createCounter();
    for (let i = 0; i < 10; i++) {
      expect(await harness.counter.consume(distinctIp(i), NOON + i)).toMatchObject({
        allowed: true,
      });
    }
    const before = snapshot(harness);
    const denied = { allowed: false, reason: 'rate_limit' };

    expect(await harness.counter.consume('203.0.113.9', NOON + 30_000)).toEqual(denied);
    expect(await harness.counter.consume('203.0.113.9', NOON + 60_000)).toEqual(denied);
    expect(snapshot(harness)).toEqual(before);
    expect(await harness.counter.consume('203.0.113.9', NOON + 60_001)).toMatchObject({
      allowed: true,
    });
  });
});

describe('visitor limit', () => {
  const visitorDenied = { allowed: false, reason: 'visitor_limit' };

  it('denies the 11th request of a visitor while another one is still served', async () => {
    const harness = createCounter();
    await grant(harness, 10, NOON, () => '203.0.113.9');
    harness.db.prepare('DELETE FROM hits').run();
    const before = snapshot(harness);
    const later = NOON + 10 * SPACING;

    expect(await harness.counter.consume('203.0.113.9', later)).toEqual(visitorDenied);
    expect(snapshot(harness)).toEqual(before);
    expect(await harness.counter.consume('203.0.113.10', later)).toMatchObject({ allowed: true });
  });

  it('shares the limit inside an IPv6 /64 only', async () => {
    const harness = createCounter();
    await grant(harness, 10, NOON, () => '2001:db8:1:2::1');
    const later = NOON + 10 * SPACING;

    expect(await harness.counter.consume('2001:db8:1:2:ffff::9', later)).toEqual(visitorDenied);
    expect(await harness.counter.consume('2001:db8:1:3::1', later)).toMatchObject({
      allowed: true,
    });
  });
});

describe('reason precedence', () => {
  it('reports daily_limit over rate_limit over visitor_limit', async () => {
    const harness = createCounter();
    const ip = '203.0.113.9';
    for (let i = 0; i < 10; i++) await harness.counter.consume(ip, NOON + i);

    expect(await harness.counter.consume(ip, NOON + 20)).toMatchObject({ reason: 'rate_limit' });
    harness.db.prepare('UPDATE daily SET n = 400').run();
    expect(await harness.counter.consume(ip, NOON + 30)).toMatchObject({ reason: 'daily_limit' });
  });
});

describe('retention', () => {
  it('leaves only rows of the current day after its first request', async () => {
    const harness = createCounter();
    await grant(harness, 400);
    const [oldSalt] = harness.rows('salts');

    await harness.counter.consume('203.0.113.9', NEXT_NOON);

    for (const table of ['daily', 'visitors', 'salts', 'alerts']) {
      expect(harness.rows(table).every((row) => row.day === '2026-12-15')).toBe(true);
    }
    expect(harness.rows('hits')).toEqual([{ ts: NEXT_NOON }]);
    expect(harness.rows('salts')).toHaveLength(1);
    expect(harness.rows('salts')[0].salt).not.toBe(oldSalt.salt);
  });
});

describe('late request from a previous day', () => {
  const late = NOON + 400 * SPACING;
  const denied = { allowed: false, reason: 'daily_limit' };
  const everything = (harness: Harness) =>
    ['daily', 'visitors', 'hits', 'salts', 'alerts'].map((table) => harness.rows(table));

  it('is denied after the next day started, without recreating old rows', async () => {
    const harness = createCounter();
    await grant(harness, 400);
    await harness.counter.consume('203.0.113.9', NEXT_NOON);
    const before = everything(harness);

    expect(await harness.counter.consume('203.0.113.10', late)).toEqual(denied);
    expect(everything(harness)).toEqual(before);
  });

  it('is denied even when the next day has no granted request yet', async () => {
    const harness = createCounter();
    const midnight = Date.parse('2026-12-15T08:00:00Z');
    for (let i = 0; i < 10; i++) await harness.counter.consume(distinctIp(i), midnight - 1_000 + i);
    expect(await harness.counter.consume('203.0.113.9', midnight)).toMatchObject({
      reason: 'rate_limit',
    });

    expect(await harness.counter.consume('203.0.113.10', midnight - 1)).toEqual(denied);
    for (const table of ['daily', 'visitors', 'salts']) {
      expect(harness.rows(table).filter((row) => row.day === '2026-12-14')).toEqual([]);
    }
  });

  it('is denied when the next day starts while it is being hashed', async () => {
    const harness = createCounter();

    const [older, newer] = await Promise.all([
      harness.counter.consume('203.0.113.10', NOON),
      harness.counter.consume('203.0.113.9', NEXT_NOON),
    ]);

    expect(older).toEqual(denied);
    expect(newer).toMatchObject({ allowed: true });
    expect(harness.rows('daily')).toEqual([{ day: '2026-12-15', n: 1 }]);
    expect(harness.rows('salts')).toHaveLength(1);
  });
});

describe('dailyLimit', () => {
  it.each([
    ['2', 2],
    ['399', 399],
    [undefined, 400],
    ['', 400],
    ['0', 400],
    ['400', 400],
    ['1000', 400],
    ['-1', 400],
    ['2.5', 400],
    [' 2', 400],
    ['abc', 400],
  ])('maps %j to %i', (value, expected) => {
    expect(dailyLimit({ DAILY_LIMIT_OVERRIDE: value })).toBe(expected);
  });
});

describe('lowered daily limit', () => {
  it('grants 2 requests, alerts on the second and denies the third without counting it', async () => {
    const harness = createCounter({ DAILY_LIMIT_OVERRIDE: '2' });
    const [first, second] = await grant(harness, 2);

    expect(first).toEqual({ allowed: true, alert: false });
    expect(second).toEqual({ allowed: true, alert: true });
    expect(await harness.counter.consume('203.0.113.9', NOON + 2 * SPACING)).toEqual({
      allowed: false,
      reason: 'daily_limit',
    });
    expect(harness.rows('daily')).toEqual([{ day: '2026-12-14', n: 2 }]);
  });
});

describe('privacy', () => {
  it('stores salted hashes and never the address', async () => {
    const harness = createCounter();
    const addresses = ['203.0.113.9', '2001:db8:1:2::1'];
    await grant(harness, 4, NOON, (i) => addresses[i % 2]);

    const stored = ['daily', 'hits', 'visitors', 'salts', 'alerts']
      .flatMap((table) => harness.rows(table))
      .flatMap((row) => Object.values(row).map(String));

    for (const address of [...addresses, normalizeIp(addresses[1])]) {
      expect(stored.some((value) => value.includes(address))).toBe(false);
    }
    expect(harness.rows('visitors').map((row) => row.hash)).toEqual([
      expect.stringMatching(/^[0-9a-f]{64}$/),
      expect.stringMatching(/^[0-9a-f]{64}$/),
    ]);
    expect(harness.rows('salts')[0].salt).toMatch(/^[0-9a-f]{64}$/);
  });

  it('hashes the same address differently on another day', async () => {
    const harness = createCounter();
    await harness.counter.consume('203.0.113.9', NOON);
    const [first] = harness.rows('visitors');

    await harness.counter.consume('203.0.113.9', NEXT_NOON);

    expect(harness.rows('visitors')[0].hash).not.toBe(first.hash);
  });
});

describe('normalizeIp', () => {
  it.each([
    '2001:db8:1:2::1',
    '2001:0db8:0001:0002:0000:0000:0000:0001',
    '2001:DB8:1:2:ffff::9',
    '2001:db8:1:2:a:b:c:d',
  ])('reduces %s to its /64', (ip) => {
    expect(normalizeIp(ip)).toBe('2001:db8:1:2');
  });

  it.each([
    ['2001:db8::1', '2001:db8:0:0'],
    ['::1', '0:0:0:0'],
    ['fe80::', 'fe80:0:0:0'],
    ['64:ff9b::192.0.2.1', '64:ff9b:0:0'],
    ['::ffff:192.0.2.1', '192.0.2.1'],
    ['192.0.2.1', '192.0.2.1'],
  ])('normalizes %s to %s', (ip, expected) => {
    expect(normalizeIp(ip)).toBe(expected);
  });
});

describe('SQL failure', () => {
  it.each([/INSERT INTO hits/, /INSERT INTO visitors/])(
    'rolls back every counter when %s fails',
    async (statement) => {
      const harness = createCounter();
      await harness.counter.consume('203.0.113.9', NOON);
      const before = snapshot(harness);
      harness.faults.failOn = statement;

      await expect(harness.counter.consume('203.0.113.9', NOON + 1)).rejects.toThrow('SQL failure');
      expect(snapshot(harness)).toEqual(before);
    },
  );
});
