import { describe, expect, test } from 'vitest';
import { nextCalVer } from '../../scripts/calver.mjs';

describe('nextCalVer', () => {
  test('first release of month is PATCH 0', () => {
    expect(nextCalVer(new Date('2026-12-05'), [])).toBe('2026.12.0');
  });
  test('increments patch within month', () => {
    expect(nextCalVer(new Date('2026-12-20'), ['v2026.12.0', 'v2026.12.1'])).toBe('2026.12.2');
  });
  test('resets on new month without leading zero', () => {
    expect(nextCalVer(new Date('2027-01-02'), ['v2026.12.3'])).toBe('2027.1.0');
  });
  test('ignores non-calver tags', () => {
    expect(nextCalVer(new Date('2026-12-05'), ['v1.0.0', 'foo', 'v2026.12.x', 'v2026.12.1-beta'])).toBe('2026.12.0');
  });
  test('uses the highest patch even when tags are unordered or have gaps', () => {
    expect(nextCalVer(new Date('2026-12-20'), ['v2026.12.4', 'v2026.12.0', 'v2026.11.9'])).toBe('2026.12.5');
  });
  test('month follows Asia/Jakarta, not UTC', () => {
    // 31 Des 2026 18:00 UTC = 1 Jan 2027 01:00 WIB
    expect(nextCalVer(new Date('2026-12-31T18:00:00Z'), ['v2026.12.2'])).toBe('2027.1.0');
  });
});
