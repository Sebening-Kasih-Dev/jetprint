import { describe, expect, test } from 'vitest';
import type { QueueEvent } from '../../src/main/print/print-queue';
import { createStatusTracker } from '../../src/main/status';
import type { AppStatus } from '../../src/shared/ipc-contract';

function fakeQueue() {
  let listener: ((e: QueueEvent) => void) | undefined;
  return {
    onEvent(cb: (e: QueueEvent) => void) {
      listener = cb;
      return () => {
        listener = undefined;
      };
    },
    emit(e: QueueEvent) {
      listener?.(e);
    },
  };
}

const AT = new Date('2026-12-05T08:00:00.000Z');

describe('createStatusTracker', () => {
  test('starts without a running server, job or history', () => {
    const s = createStatusTracker(fakeQueue(), () => AT);
    expect(s.get()).toEqual({ server: { state: 'error', message: 'Server cetak belum berjalan' }, printing: null, lastJob: null });
  });

  test('start sets printing with queued count; done clears printing and sets lastJob ok', () => {
    const q = fakeQueue();
    const s = createStatusTracker(q, () => AT);
    q.emit({ type: 'start', printer: 'LBL', queued: 0 });
    expect(s.get().printing).toEqual({ printer: 'LBL', queued: 0 });
    q.emit({ type: 'queued', queued: 2 });
    expect(s.get().printing).toEqual({ printer: 'LBL', queued: 2 });
    q.emit({ type: 'done', printer: 'LBL', queued: 2 });
    expect(s.get().printing).toBeNull();
    expect(s.get().lastJob).toEqual({ ok: true, printer: 'LBL', at: AT.toISOString() });
  });

  test('failed sets lastJob with error message', () => {
    const q = fakeQueue();
    const s = createStatusTracker(q, () => AT);
    q.emit({ type: 'start', printer: 'KW', queued: 0 });
    q.emit({ type: 'failed', printer: 'KW', queued: 0, error: 'printer offline' });
    expect(s.get().printing).toBeNull();
    expect(s.get().lastJob).toEqual({ ok: false, printer: 'KW', at: AT.toISOString(), error: 'printer offline' });
  });

  test('queued while idle does not invent a printing job', () => {
    const q = fakeQueue();
    const s = createStatusTracker(q, () => AT);
    q.emit({ type: 'queued', queued: 1 });
    expect(s.get().printing).toBeNull();
  });

  test('setServer error is reflected and notifies listeners', () => {
    const q = fakeQueue();
    const s = createStatusTracker(q, () => AT);
    const seen: AppStatus[] = [];
    const off = s.onChange((st) => seen.push(st));
    s.setServer({ state: 'error', message: 'Port 8686 sudah dipakai' });
    q.emit({ type: 'start', printer: 'LBL', queued: 0 });
    off();
    q.emit({ type: 'done', printer: 'LBL', queued: 0 });
    expect(s.get().server).toEqual({ state: 'error', message: 'Port 8686 sudah dipakai' });
    expect(seen).toHaveLength(2);
    expect(seen[0]?.server).toEqual({ state: 'error', message: 'Port 8686 sudah dipakai' });
  });
});
