import { describe, expect, it } from 'vitest';
import { pacificDay } from '../src/pacific-day';

describe('pacificDay', () => {
  it.each([
    ['2026-11-01T06:59:59Z', '2026-10-31'],
    ['2026-11-01T07:00:00Z', '2026-11-01'],
    ['2026-11-02T07:59:59Z', '2026-11-01'],
    ['2026-11-02T08:00:00Z', '2026-11-02'],
    ['2027-03-14T07:59:59Z', '2027-03-13'],
    ['2027-03-14T08:00:00Z', '2027-03-14'],
    ['2027-03-15T06:59:59Z', '2027-03-14'],
    ['2027-03-15T07:00:00Z', '2027-03-15'],
  ])('places %s on %s', (instant, day) => {
    expect(pacificDay(Date.parse(instant))).toBe(day);
  });
});
