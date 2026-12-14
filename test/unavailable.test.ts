import { describe, expect, it } from 'vitest';
import { unavailableResponse, type UnavailableReason } from '../src/unavailable';

const STATUSES: Record<UnavailableReason, number> = {
  disabled: 503,
  region: 451,
  daily_limit: 429,
  visitor_limit: 429,
  rate_limit: 429,
  error: 503,
};

describe('unavailableResponse', () => {
  it.each(Object.entries(STATUSES))('describes %s with status %i', async (reason, status) => {
    const response = unavailableResponse(reason as UnavailableReason);

    expect(response.status).toBe(status);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      error: 'unavailable',
      reason,
      message: { es: expect.stringMatching(/\S/), en: expect.stringMatching(/\S/) },
      contact: 'mailto:contact@jpsalazarg.com',
    });
  });
});
