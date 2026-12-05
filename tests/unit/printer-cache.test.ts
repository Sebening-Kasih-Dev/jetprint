import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createPrinterCache } from '../../src/main/print/printer-cache';
import type { PrinterInfo } from '../../src/main/print/print-driver';

const A: PrinterInfo[] = [{ name: 'A', isDefault: true }];
const B: PrinterInfo[] = [{ name: 'B', isDefault: false }];

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createPrinterCache', () => {
  test('serves from cache within ttl, refetches after ttl or when fresh', async () => {
    const fetch = vi.fn<(signal: AbortSignal) => Promise<PrinterInfo[]>>(() => Promise.resolve(A));
    const cache = createPrinterCache({ fetch, ttlMs: 30_000, timeoutMs: 10_000 });
    await cache.get();
    await cache.get();
    expect(fetch).toHaveBeenCalledTimes(1);
    await cache.get({ fresh: true });
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(30_001);
    await cache.get();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  test('concurrent calls share one fetch', async () => {
    const fetch = vi.fn<(signal: AbortSignal) => Promise<PrinterInfo[]>>(() => Promise.resolve(A));
    const cache = createPrinterCache({ fetch, ttlMs: 30_000, timeoutMs: 10_000 });
    await Promise.all([cache.get(), cache.get(), cache.get()]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test('a hung fetch times out with 503, aborts its signal, and the next call retries', async () => {
    let seen: AbortSignal | undefined;
    const fetch = vi.fn((signal: AbortSignal) => {
      seen = signal;
      return new Promise<PrinterInfo[]>(() => undefined);
    });
    const cache = createPrinterCache({ fetch, ttlMs: 30_000, timeoutMs: 10_000 });
    const result = expect(cache.get()).rejects.toMatchObject({ statusCode: 503 });
    await vi.advanceTimersByTimeAsync(10_000);
    await result;
    expect(seen?.aborted).toBe(true);
    fetch.mockImplementation(() => Promise.resolve(B));
    await expect(cache.get()).resolves.toEqual(B);
  });

  test('a hung or failing refresh falls back to the last known list', async () => {
    const fetch = vi.fn<(signal: AbortSignal) => Promise<PrinterInfo[]>>(() => Promise.resolve(A));
    const cache = createPrinterCache({ fetch, ttlMs: 30_000, timeoutMs: 10_000 });
    await cache.get();
    fetch.mockImplementation(() => new Promise<PrinterInfo[]>(() => undefined));
    const stale = cache.get({ fresh: true });
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(stale).resolves.toEqual(A);
    fetch.mockImplementation(() => Promise.reject(new Error('spooler mati')));
    await expect(cache.get({ fresh: true })).resolves.toEqual(A);
  });

  test('a failing first fetch rejects', async () => {
    const cache = createPrinterCache({ fetch: () => Promise.reject(new Error('spooler mati')), ttlMs: 30_000, timeoutMs: 10_000 });
    await expect(cache.get()).rejects.toThrow('spooler mati');
  });
});
