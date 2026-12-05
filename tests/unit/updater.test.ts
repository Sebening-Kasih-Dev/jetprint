import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Logger } from '../../src/main/logging/logger';
import { type UpdaterBackend, createUpdater } from '../../src/main/updater';
import type { UpdateStatus } from '../../src/shared/ipc-contract';

const HOUR = 60 * 60 * 1000;

function fakeLogger() {
  return {
    info: vi.fn(),
    success: vi.fn(),
    print: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    onEntry: vi.fn(() => () => undefined),
    readHistory: vi.fn(() => Promise.resolve([])),
    close: vi.fn(() => Promise.resolve()),
  } satisfies Logger;
}

class FakeBackend extends EventEmitter {
  autoDownload = false;
  autoInstallOnAppQuit = false;
  calls: string[] = [];
  checkForUpdates = vi.fn(() => {
    this.calls.push('check');
    return Promise.resolve(null);
  });
  quitAndInstall = vi.fn((silent?: boolean, forceRun?: boolean) => {
    this.calls.push(`quitAndInstall:${String(silent)}:${String(forceRun)}`);
  });
  asBackend(): UpdaterBackend {
    return this as unknown as UpdaterBackend;
  }
}

let backend: FakeBackend;
let log: ReturnType<typeof fakeLogger>;
let queue: { pause: ReturnType<typeof vi.fn<() => void>>; resume: ReturnType<typeof vi.fn<() => void>>; drain: ReturnType<typeof vi.fn<(ms: number) => Promise<boolean>>> };
let notify: ReturnType<typeof vi.fn<(title: string, body: string) => void>>;

function make(extra: { enabled?: boolean; fakeVersion?: string } = {}) {
  return createUpdater({
    autoUpdater: backend.asBackend(),
    enabled: extra.enabled ?? true,
    queue,
    log,
    notify,
    ...(extra.fakeVersion === undefined ? {} : { fakeVersion: extra.fakeVersion }),
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  backend = new FakeBackend();
  log = fakeLogger();
  queue = {
    pause: vi.fn(() => {
      backend.calls.push('pause');
    }),
    resume: vi.fn(() => {
      backend.calls.push('resume');
    }),
    drain: vi.fn((ms: number) => {
      backend.calls.push(`drain:${String(ms)}`);
      return Promise.resolve(true);
    }),
  };
  notify = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createUpdater', () => {
  test('disabled updater reports disabled and never checks', async () => {
    const u = make({ enabled: false });
    u.start();
    await vi.advanceTimersByTimeAsync(10 * HOUR);
    expect(u.getStatus()).toEqual({ state: 'disabled' });
    expect(backend.checkForUpdates).not.toHaveBeenCalled();
    await u.install();
    expect(backend.quitAndInstall).not.toHaveBeenCalled();
  });

  test('start sets autoDownload and autoInstallOnAppQuit true and checks immediately and every interval', async () => {
    const u = make();
    u.start();
    expect(backend.autoDownload).toBe(true);
    expect(backend.autoInstallOnAppQuit).toBe(true);
    expect(backend.checkForUpdates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4 * HOUR - 1);
    expect(backend.checkForUpdates).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(backend.checkForUpdates).toHaveBeenCalledTimes(2);
    u.dispose();
  });

  test('maps download-progress and update-downloaded to status and notifies once', () => {
    const u = make();
    const seen: UpdateStatus[] = [];
    u.onStatus((s) => seen.push(s));
    u.start();
    backend.emit('checking-for-update');
    backend.emit('update-available', { version: '2026.12.1' });
    backend.emit('download-progress', { percent: 42.6 });
    backend.emit('update-downloaded', { version: '2026.12.1' });
    backend.emit('update-downloaded', { version: '2026.12.1' });
    expect(seen).toEqual([
      { state: 'checking' },
      { state: 'downloading', version: '2026.12.1', percent: 0 },
      { state: 'downloading', version: '2026.12.1', percent: 43 },
      { state: 'ready', version: '2026.12.1' },
      { state: 'ready', version: '2026.12.1' },
    ]);
    expect(u.getStatus()).toEqual({ state: 'ready', version: '2026.12.1' });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]?.[1]).toContain('2026.12.1');
    u.dispose();
  });

  test('update-not-available returns to idle', () => {
    const u = make();
    u.start();
    backend.emit('checking-for-update');
    backend.emit('update-not-available', { version: '2026.12.0' });
    expect(u.getStatus()).toEqual({ state: 'idle' });
    u.dispose();
  });

  test('check error is logged as warn and sets error status without throwing', async () => {
    const err = new Error('jaringan putus');
    backend.checkForUpdates.mockImplementation(() => Promise.reject(err));
    const u = make();
    expect(() => {
      u.start();
    }).not.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    backend.emit('error', err); // electron-updater juga memancarkan event untuk error yang sama
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn.mock.calls[0]?.[0]).toContain('jaringan putus');
    expect(log.error).not.toHaveBeenCalled();
    expect(u.getStatus()).toEqual({ state: 'error', message: 'jaringan putus' });
    u.dispose();
  });

  test('synchronous throw from checkForUpdates is handled', () => {
    backend.checkForUpdates.mockImplementation(() => {
      throw new Error('config hilang');
    });
    const u = make();
    expect(() => {
      u.start();
    }).not.toThrow();
    expect(u.getStatus()).toEqual({ state: 'error', message: 'config hilang' });
    u.dispose();
  });

  test('periodic check is skipped once an update is ready', async () => {
    const u = make();
    u.start();
    backend.emit('update-downloaded', { version: '2026.12.1' });
    await vi.advanceTimersByTimeAsync(8 * HOUR);
    expect(backend.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(u.getStatus()).toEqual({ state: 'ready', version: '2026.12.1' });
    u.dispose();
  });

  test('install pauses queue, drains, then quitAndInstall(true, true)', async () => {
    const u = make();
    u.start();
    backend.emit('update-downloaded', { version: '2026.12.1' });
    backend.calls = [];
    await u.install();
    expect(backend.calls).toEqual(['pause', 'drain:30000', 'quitAndInstall:true:true']);
  });

  test('install proceeds after drain timeout', async () => {
    queue.drain.mockImplementation(() => Promise.resolve(false));
    const u = make();
    u.start();
    backend.emit('update-downloaded', { version: '2026.12.1' });
    await u.install();
    expect(backend.quitAndInstall).toHaveBeenCalledWith(true, true);
    expect(log.warn).toHaveBeenCalled();
  });

  test('install resumes the queue when quitAndInstall throws', async () => {
    backend.quitAndInstall.mockImplementation(() => {
      throw new Error('installer hilang');
    });
    const u = make();
    u.start();
    backend.emit('update-downloaded', { version: '2026.12.1' });
    await u.install();
    expect(queue.resume).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(u.getStatus()).toEqual({ state: 'ready', version: '2026.12.1' });
    u.dispose();
  });

  test('install resumes the queue if the app is still running 60s later', async () => {
    const u = make();
    u.start();
    backend.emit('update-downloaded', { version: '2026.12.1' });
    await u.install();
    await vi.advanceTimersByTimeAsync(59_999);
    expect(queue.resume).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(queue.resume).toHaveBeenCalledTimes(1);
    await u.install(); // boleh dicoba lagi
    expect(backend.quitAndInstall).toHaveBeenCalledTimes(2);
    u.dispose();
  });

  test('install does nothing when no update is ready', async () => {
    const u = make();
    u.start();
    await u.install();
    expect(queue.pause).not.toHaveBeenCalled();
    expect(backend.quitAndInstall).not.toHaveBeenCalled();
    u.dispose();
  });

  test('install runs at most once when clicked twice', async () => {
    const u = make();
    u.start();
    backend.emit('update-downloaded', { version: '2026.12.1' });
    await Promise.all([u.install(), u.install()]);
    expect(queue.pause).toHaveBeenCalledTimes(1);
    expect(backend.quitAndInstall).toHaveBeenCalledTimes(1);
  });

  test('fake version reports ready and install only logs', async () => {
    const u = make({ fakeVersion: '2099.1.0' });
    u.start();
    expect(u.getStatus()).toEqual({ state: 'ready', version: '2099.1.0' });
    expect(backend.checkForUpdates).not.toHaveBeenCalled();
    await u.install();
    expect(backend.quitAndInstall).not.toHaveBeenCalled();
    expect(queue.pause).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalled();
  });

  test('dispose clears interval and stops listening', async () => {
    const u = make();
    const seen: UpdateStatus[] = [];
    u.onStatus((s) => seen.push(s));
    u.start();
    u.dispose();
    await vi.advanceTimersByTimeAsync(12 * HOUR);
    expect(backend.checkForUpdates).toHaveBeenCalledTimes(1);
    backend.emit('checking-for-update');
    expect(seen).toEqual([]);
    expect(backend.listenerCount('update-downloaded')).toBe(0);
  });

  test('onStatus unsubscribe stops delivery', () => {
    const u = make();
    const seen: UpdateStatus[] = [];
    const off = u.onStatus((s) => seen.push(s));
    off();
    u.start();
    backend.emit('checking-for-update');
    expect(seen).toEqual([]);
    u.dispose();
  });
});
