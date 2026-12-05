import type { AppStatus } from '../shared/ipc-contract';
import type { PrintQueue } from './print/print-queue';

export interface StatusTracker {
  get(): AppStatus;
  onChange(cb: (s: AppStatus) => void): () => void;
  setServer(s: AppStatus['server']): void;
}

/** Ringkasan keadaan aplikasi untuk kartu status di dashboard. */
export function createStatusTracker(queue: Pick<PrintQueue, 'onEvent'>, now: () => Date = () => new Date()): StatusTracker {
  let status: AppStatus = {
    server: { state: 'error', message: 'Server cetak belum berjalan' },
    printing: null,
    lastJob: null,
  };
  const listeners = new Set<(s: AppStatus) => void>();

  function set(patch: Partial<AppStatus>): void {
    status = { ...status, ...patch };
    for (const cb of listeners) cb(status);
  }

  queue.onEvent((e) => {
    switch (e.type) {
      case 'start':
        set({ printing: { printer: e.printer, queued: e.queued } });
        break;
      case 'queued':
        if (status.printing) set({ printing: { ...status.printing, queued: e.queued } });
        break;
      case 'done':
        set({ printing: null, lastJob: { ok: true, printer: e.printer, at: now().toISOString() } });
        break;
      case 'failed':
        set({ printing: null, lastJob: { ok: false, printer: e.printer, at: now().toISOString(), error: e.error } });
        break;
    }
  });

  return {
    get: () => status,
    onChange(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    setServer(server) {
      set({ server });
    },
  };
}
