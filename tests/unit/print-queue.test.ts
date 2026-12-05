import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { PrintTimeoutError, QueueFullError, QueuePausedError } from '../../src/main/print/errors';
import type { PrintDriver } from '../../src/main/print/print-driver';
import { type QueueEvent, createPrintQueue } from '../../src/main/print/print-queue';

interface Deferred {
  resolve: () => void;
  reject: (e: Error) => void;
  signal: AbortSignal;
  printer: string;
}

/** Driver palsu: setiap job menunggu sampai test memutuskan hasilnya. */
function controllableDriver() {
  const calls: Deferred[] = [];
  const log: string[] = [];
  const driver: PrintDriver = {
    listPrinters: () => Promise.resolve([]),
    print: (job, signal) =>
      new Promise<void>((resolve, reject) => {
        log.push(`start:${job.printer}`);
        calls.push({
          resolve: () => {
            log.push(`end:${job.printer}`);
            resolve();
          },
          reject,
          signal,
          printer: job.printer,
        });
      }),
  };
  return { driver, calls, log };
}

const job = (printer: string) => ({ fileUrl: `file:///tmp/${printer}.html`, printer });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createPrintQueue', () => {
  test('runs jobs one at a time in FIFO order', async () => {
    const { driver, calls, log } = controllableDriver();
    const q = createPrintQueue({ driver, timeoutMs: 60_000, maxLength: 50 });
    const p = [q.enqueue(job('A')), q.enqueue(job('B')), q.enqueue(job('C'))];
    expect(q.size).toBe(3);
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toHaveLength(i + 1);
      calls[i]?.resolve();
    }
    await Promise.all(p);
    expect(log).toEqual(['start:A', 'end:A', 'start:B', 'end:B', 'start:C', 'end:C']);
    expect(q.size).toBe(0);
  });

  test('continues with next job after driver failure', async () => {
    const { driver, calls } = controllableDriver();
    const q = createPrintQueue({ driver, timeoutMs: 60_000, maxLength: 50 });
    const first = q.enqueue(job('A'));
    const second = q.enqueue(job('B'));
    await vi.advanceTimersByTimeAsync(0);
    calls[0]?.reject(new Error('offline'));
    await expect(first).rejects.toThrow('offline');
    await vi.advanceTimersByTimeAsync(0);
    calls[1]?.resolve();
    await expect(second).resolves.toBeUndefined();
  });

  test('times out a hung job, aborts its signal, and continues', async () => {
    const { driver, calls } = controllableDriver();
    const q = createPrintQueue({ driver, timeoutMs: 60_000, maxLength: 50 });
    const first = q.enqueue(job('A'));
    const firstResult = expect(first).rejects.toBeInstanceOf(PrintTimeoutError);
    const second = q.enqueue(job('B'));
    await vi.advanceTimersByTimeAsync(59_999);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await firstResult;
    expect(calls[0]?.signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(2);
    calls[1]?.resolve();
    await expect(second).resolves.toBeUndefined();
  });

  test('a driver that rejects after its timeout causes no unhandled rejection', async () => {
    const { driver, calls } = controllableDriver();
    const q = createPrintQueue({ driver, timeoutMs: 1000, maxLength: 50 });
    const first = q.enqueue(job('A'));
    const firstResult = expect(first).rejects.toBeInstanceOf(PrintTimeoutError);
    await vi.advanceTimersByTimeAsync(1000);
    await firstResult;
    calls[0]?.reject(new Error('terlambat')); // akan jadi unhandled rejection jika tidak ditangani
    await vi.advanceTimersByTimeAsync(0);
  });

  test('rejects with QueueFullError beyond maxLength', async () => {
    const { driver } = controllableDriver();
    const q = createPrintQueue({ driver, timeoutMs: 60_000, maxLength: 2 });
    void q.enqueue(job('A')).catch(() => undefined);
    void q.enqueue(job('B')).catch(() => undefined);
    await expect(q.enqueue(job('C'))).rejects.toBeInstanceOf(QueueFullError);
    await expect(q.enqueue(job('C'))).rejects.toMatchObject({ statusCode: 503 });
  });

  test('pause rejects new jobs but finishes queued ones', async () => {
    const { driver, calls } = controllableDriver();
    const q = createPrintQueue({ driver, timeoutMs: 60_000, maxLength: 50 });
    const queued = q.enqueue(job('A'));
    q.pause();
    await expect(q.enqueue(job('B'))).rejects.toBeInstanceOf(QueuePausedError);
    await vi.advanceTimersByTimeAsync(0);
    calls[0]?.resolve();
    await expect(queued).resolves.toBeUndefined();
  });

  test('resume accepts jobs again after pause', async () => {
    const { driver, calls } = controllableDriver();
    const q = createPrintQueue({ driver, timeoutMs: 60_000, maxLength: 50 });
    q.pause();
    q.resume();
    const p = q.enqueue(job('A'));
    await vi.advanceTimersByTimeAsync(0);
    calls[0]?.resolve();
    await expect(p).resolves.toBeUndefined();
  });

  test('drain resolves true when empty and false on timeout', async () => {
    const { driver, calls } = controllableDriver();
    const q = createPrintQueue({ driver, timeoutMs: 60_000, maxLength: 50 });
    await expect(q.drain(1000)).resolves.toBe(true);

    void q.enqueue(job('A')).catch(() => undefined);
    const timedOut = q.drain(1000);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(timedOut).resolves.toBe(false);

    const finished = q.drain(5000);
    await vi.advanceTimersByTimeAsync(0);
    calls[0]?.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await expect(finished).resolves.toBe(true);
  });

  test('emits start/done/failed events with remaining queue count', async () => {
    const { driver, calls } = controllableDriver();
    const q = createPrintQueue({ driver, timeoutMs: 60_000, maxLength: 50 });
    const events: QueueEvent[] = [];
    q.onEvent((e) => events.push(e));
    const a = q.enqueue(job('LBL')).catch(() => undefined);
    const b = q.enqueue(job('KW'));
    await vi.advanceTimersByTimeAsync(0);
    calls[0]?.reject(new Error('offline'));
    await a;
    await vi.advanceTimersByTimeAsync(0);
    calls[1]?.resolve();
    await b;
    expect(events).toEqual([
      { type: 'start', printer: 'LBL', queued: 0 },
      { type: 'queued', queued: 1 },
      { type: 'failed', printer: 'LBL', queued: 1, error: 'offline' },
      { type: 'start', printer: 'KW', queued: 0 },
      { type: 'done', printer: 'KW', queued: 0 },
    ]);
  });

  test('onEvent unsubscribe stops delivery', async () => {
    const { driver, calls } = controllableDriver();
    const q = createPrintQueue({ driver, timeoutMs: 60_000, maxLength: 50 });
    const events: QueueEvent[] = [];
    const off = q.onEvent((e) => events.push(e));
    off();
    const p = q.enqueue(job('A'));
    await vi.advanceTimersByTimeAsync(0);
    calls[0]?.resolve();
    await p;
    expect(events).toEqual([]);
  });
});
