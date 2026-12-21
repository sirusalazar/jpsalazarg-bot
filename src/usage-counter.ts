import { DurableObject } from 'cloudflare:workers';
import type { Env } from './index';
import { pacificDay } from './pacific-day';
import type { UnavailableReason } from './unavailable';

export const DAILY_LIMIT = 400;
export const MINUTE_LIMIT = 10;
export const VISITOR_LIMIT = 10;
const WINDOW_MS = 60_000;

export function dailyLimit(env: Pick<Env, 'DAILY_LIMIT_OVERRIDE'>): number {
  const raw = env.DAILY_LIMIT_OVERRIDE;
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) return DAILY_LIMIT;
  const value = Number(raw);
  return value < DAILY_LIMIT ? value : DAILY_LIMIT;
}

export type ConsumeResult =
  | { allowed: true; alert: boolean }
  | {
      allowed: false;
      reason: Extract<UnavailableReason, 'daily_limit' | 'rate_limit' | 'visitor_limit'>;
    };

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS daily (day TEXT PRIMARY KEY, n INTEGER) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS hits (ts INTEGER)',
  'CREATE TABLE IF NOT EXISTS visitors (day TEXT, hash TEXT, n INTEGER, PRIMARY KEY (day, hash)) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS salts (day TEXT PRIMARY KEY, salt TEXT) WITHOUT ROWID',
  'CREATE TABLE IF NOT EXISTS alerts (day TEXT PRIMARY KEY) WITHOUT ROWID',
];

export function normalizeIp(ip: string): string {
  if (!ip.includes(':')) return ip;

  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];

  const [head, tail] = ip.replace(/\d+\.\d+\.\d+\.\d+$/, '0:0').split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const zeros = tail === undefined ? [] : Array<string>(8 - left.length - right.length).fill('0');

  return [...left, ...zeros, ...right]
    .slice(0, 4)
    .map((group) => parseInt(group, 16).toString(16))
    .join(':');
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function hashVisitor(salt: string, ip: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ip));
  return toHex(new Uint8Array(digest));
}

// A request stamped before midnight can run after one from the next day has been counted.
function isStale(sql: SqlStorage, day: string): boolean {
  return sql.exec('SELECT 1 FROM salts WHERE day > ?', day).toArray().length > 0;
}

function saltFor(sql: SqlStorage, day: string): string {
  const [row] = sql.exec<{ salt: string }>('SELECT salt FROM salts WHERE day = ?', day).toArray();
  if (row) return row.salt;

  const salt = toHex(crypto.getRandomValues(new Uint8Array(32)));
  sql.exec('INSERT INTO salts (day, salt) VALUES (?, ?)', day, salt);
  return salt;
}

function consumeWith(
  sql: SqlStorage,
  day: string,
  hash: string,
  nowMs: number,
  limit: number,
): ConsumeResult {
  const count = (query: string, ...bindings: string[]): number =>
    sql.exec<{ n: number }>(query, ...bindings).toArray()[0]?.n ?? 0;

  for (const table of ['daily', 'visitors', 'salts', 'alerts']) {
    sql.exec(`DELETE FROM ${table} WHERE day < ?`, day);
  }
  sql.exec('DELETE FROM hits WHERE ts < ?', nowMs - WINDOW_MS);

  const today = count('SELECT n FROM daily WHERE day = ?', day);
  if (today >= limit) return { allowed: false, reason: 'daily_limit' };
  if (count('SELECT COUNT(*) AS n FROM hits') >= MINUTE_LIMIT) {
    return { allowed: false, reason: 'rate_limit' };
  }
  if (count('SELECT n FROM visitors WHERE day = ? AND hash = ?', day, hash) >= VISITOR_LIMIT) {
    return { allowed: false, reason: 'visitor_limit' };
  }

  sql.exec(
    'INSERT INTO daily (day, n) VALUES (?, 1) ON CONFLICT (day) DO UPDATE SET n = n + 1',
    day,
  );
  sql.exec('INSERT INTO hits (ts) VALUES (?)', nowMs);
  sql.exec(
    'INSERT INTO visitors (day, hash, n) VALUES (?, ?, 1) ON CONFLICT (day, hash) DO UPDATE SET n = n + 1',
    day,
    hash,
  );

  const alert =
    today + 1 >= limit && count('SELECT COUNT(*) AS n FROM alerts WHERE day = ?', day) === 0;
  if (alert) sql.exec('INSERT INTO alerts (day) VALUES (?)', day);

  return { allowed: true, alert };
}

export class UsageCounter extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    for (const statement of SCHEMA) ctx.storage.sql.exec(statement);
  }

  async consume(ip: string, nowMs: number): Promise<ConsumeResult> {
    const { storage } = this.ctx;
    const day = pacificDay(nowMs);
    const stale: ConsumeResult = { allowed: false, reason: 'daily_limit' };
    const salt = storage.transactionSync(() =>
      isStale(storage.sql, day) ? undefined : saltFor(storage.sql, day),
    );
    if (salt === undefined) return stale;

    const hash = await hashVisitor(salt, normalizeIp(ip));
    return storage.transactionSync(() =>
      isStale(storage.sql, day)
        ? stale
        : consumeWith(storage.sql, day, hash, nowMs, dailyLimit(this.env)),
    );
  }
}
