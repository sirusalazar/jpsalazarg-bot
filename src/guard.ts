import { sendDailyLimitAlert } from './alert';
import { createGeminiClient, type GeminiClient } from './gemini';
import type { Env } from './index';
import { pacificDay } from './pacific-day';
import { unavailableResponse } from './unavailable';
import type { ConsumeResult } from './usage-counter';

const BLOCKED_COUNTRIES: ReadonlySet<string> = new Set([
  ...['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE'],
  ...['IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'],
  ...['IS', 'LI', 'NO', 'CH', 'GB'],
  ...['AX', 'GF', 'GP', 'MQ', 'RE', 'YT', 'MF', 'GI', 'JE', 'GG', 'IM'],
]);

export function isChatEnabled(env: Env): boolean {
  return env.CHAT_ENABLED === 'true';
}

export function countryOf(request: Request): string | undefined {
  const country = request.cf?.country;
  return typeof country === 'string' ? country : undefined;
}

export function isBlockedCountry(code: string | undefined): boolean {
  if (!code || !/^[A-Z]{2}$/.test(code) || code === 'XX') return true;
  return BLOCKED_COUNTRIES.has(code);
}

export async function withGemini(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  use: (gemini: GeminiClient) => Promise<Response>,
): Promise<Response> {
  if (!isChatEnabled(env)) return unavailableResponse('disabled');
  if (isBlockedCountry(countryOf(request))) return unavailableResponse('region');

  const apiKey = env.GEMINI_API_KEY;
  const ip = request.headers.get('CF-Connecting-IP');
  if (!apiKey || !ip) return unavailableResponse('error');

  const now = Date.now();
  let usage: ConsumeResult;
  try {
    usage = await env.USAGE.get(env.USAGE.idFromName('global')).consume(ip, now);
  } catch (error) {
    console.error('Usage counter unavailable', (error as Error | undefined)?.name);
    return unavailableResponse('error');
  }
  if (!usage.allowed) return unavailableResponse(usage.reason);

  if (usage.alert) ctx.waitUntil(sendDailyLimitAlert(env, pacificDay(now)));
  return use(createGeminiClient(apiKey));
}
