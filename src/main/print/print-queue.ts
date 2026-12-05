import { PrintTimeoutError, QueueFullError, QueuePausedError } from './errors';
import type { PrintDriver, PrintJob } from './print-driver';

export type QueueEvent =
  | { type: 'start'; printer: string; queued: number }
  /** Job baru masuk saat printer sedang bekerja; `queued` = jumlah yang menunggu. */
  | { type: 'queued'; queued: number }
  | { type: 'done'; printer: string; queued: number }
  | { type: 'failed'; printer: string; queued: number; error: string };

export interface PrintQueue {
  enqueue(job: PrintJob): Promise<void>;
  /** Tolak job baru (dipakai sebelum update). Job yang sudah antre tetap dicetak. */
  pause(): void;
  /** Terima job lagi, misalnya bila pemasangan update gagal. */
  resume(): void;
  /** `true` jika antrean kosong sebelum `timeoutMs`. */
  drain(timeoutMs: number): Promise<boolean>;
  /** Jumlah job yang menunggu ditambah yang sedang berjalan. */
  readonly size: number;
  onEvent(cb: (e: QueueEvent) => void): () => void;
}

interface Pending {
  job: PrintJob;
  resolve: () => void;
  reject: (err: unknown) => void;
}

export function createPrintQueue(o: { driver: PrintDriver; timeoutMs: number; maxLength: number }): PrintQueue {
  const waiting: Pending[] = [];
  const listeners = new Set<(e: QueueEvent) => void>();
  const idleWaiters = new Set<() => void>();
  let running = false;
  let paused = false;

  function emit(e: QueueEvent): void {
    for (const listener of listeners) {
      try {
        listener(e);
      } catch (err) {
        console.error('[JetPrint] Listener antrean gagal:', err);
      }
    }
  }

  async function runWithTimeout(job: PrintJob): Promise<void> {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new PrintTimeoutError());
      }, o.timeoutMs);
    });
    const printing = o.driver.print(job, controller.signal);
    // Driver yang baru menyerah setelah timeout tidak boleh jadi unhandled rejection.
    printing.catch(() => undefined);
    try {
      await Promise.race([printing, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function processNext(): Promise<void> {
    if (running) return;
    const next = waiting.shift();
    if (!next) {
      for (const notify of idleWaiters) notify();
      return;
    }
    running = true;
    const { job } = next;
    emit({ type: 'start', printer: job.printer, queued: waiting.length });
    try {
      await runWithTimeout(job);
      emit({ type: 'done', printer: job.printer, queued: waiting.length });
      next.resolve();
    } catch (err) {
      emit({ type: 'failed', printer: job.printer, queued: waiting.length, error: err instanceof Error ? err.message : String(err) });
      next.reject(err);
    } finally {
      running = false;
    }
    await processNext();
  }

  function kick(): void {
    processNext().catch((err: unknown) => {
      console.error('[JetPrint] Antrean cetak berhenti tak terduga:', err);
    });
  }

  return {
    enqueue(job) {
      if (paused) return Promise.reject(new QueuePausedError());
      if (waiting.length + (running ? 1 : 0) >= o.maxLength) return Promise.reject(new QueueFullError());
      return new Promise<void>((resolve, reject) => {
        waiting.push({ job, resolve, reject });
        if (running) emit({ type: 'queued', queued: waiting.length });
        kick();
      });
    },
    pause() {
      paused = true;
    },
    resume() {
      paused = false;
    },
    get size() {
      return waiting.length + (running ? 1 : 0);
    },
    drain(timeoutMs) {
      if (waiting.length === 0 && !running) return Promise.resolve(true);
      return new Promise<boolean>((resolve) => {
        const done = (result: boolean) => {
          clearTimeout(timer);
          idleWaiters.delete(onIdle);
          resolve(result);
        };
        const onIdle = () => {
          done(true);
        };
        const timer = setTimeout(() => {
          done(false);
        }, timeoutMs);
        idleWaiters.add(onIdle);
      });
    },
    onEvent(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}
