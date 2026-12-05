import type { AppUpdater, ProgressInfo, UpdateDownloadedEvent, UpdateInfo } from 'electron-updater';
import type { UpdateStatus } from '../shared/ipc-contract';
import type { Logger } from './logging/logger';
import type { PrintQueue } from './print/print-queue';

/** Bagian `autoUpdater` dari electron-updater yang dipakai. */
export type UpdaterBackend = Pick<
  AppUpdater,
  'on' | 'off' | 'checkForUpdates' | 'quitAndInstall' | 'autoDownload' | 'autoInstallOnAppQuit'
>;

export interface Updater {
  start(): void;
  getStatus(): UpdateStatus;
  onStatus(cb: (s: UpdateStatus) => void): () => void;
  /** Hentikan antrean, tunggu job selesai, lalu pasang update dan jalankan ulang aplikasi. */
  install(): Promise<void>;
  dispose(): void;
}

export interface UpdaterOptions {
  autoUpdater: UpdaterBackend;
  enabled: boolean;
  queue: Pick<PrintQueue, 'pause' | 'resume' | 'drain'>;
  log: Logger;
  notify(title: string, body: string): void;
  /** Default 4 jam. */
  intervalMs?: number;
  /** Default 30 detik. */
  drainTimeoutMs?: number;
  /** Bila aplikasi belum keluar selama ini setelah `quitAndInstall`, antrean dibuka lagi. Default 60 detik. */
  installGraceMs?: number;
  /** Mode dev (`JETPRINT_FAKE_UPDATE`): langsung "siap", dan `install()` hanya mencatat log. */
  fakeVersion?: string;
}

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function createUpdater(o: UpdaterOptions): Updater {
  const intervalMs = o.intervalMs ?? 4 * 60 * 60 * 1000;
  const drainTimeoutMs = o.drainTimeoutMs ?? 30_000;
  const installGraceMs = o.installGraceMs ?? 60_000;
  const listeners = new Set<(s: UpdateStatus) => void>();
  let status: UpdateStatus = o.enabled ? { state: 'idle' } : { state: 'disabled' };
  let timer: NodeJS.Timeout | undefined;
  let downloadingVersion = '';
  let notifiedVersion: string | undefined;
  let lastLoggedError: unknown;
  let installing: Promise<void> | undefined;

  function setStatus(next: UpdateStatus): void {
    status = next;
    for (const cb of listeners) {
      try {
        cb(next);
      } catch (err) {
        o.log.error('Listener status pembaruan gagal', err);
      }
    }
  }

  // electron-updater melaporkan satu kegagalan lewat event `error` dan promise yang ditolak.
  function onError(err: unknown): void {
    if (err !== lastLoggedError) {
      lastLoggedError = err;
      o.log.warn(`Gagal memeriksa pembaruan: ${errorMessage(err)}`);
    }
    setStatus({ state: 'error', message: errorMessage(err) });
  }

  const handlers = {
    'checking-for-update': () => {
      setStatus({ state: 'checking' });
    },
    'update-not-available': () => {
      setStatus({ state: 'idle' });
    },
    'update-available': (info: UpdateInfo) => {
      downloadingVersion = info.version;
      setStatus({ state: 'downloading', version: info.version, percent: 0 });
    },
    'download-progress': (p: ProgressInfo) => {
      setStatus({ state: 'downloading', version: downloadingVersion, percent: Math.round(p.percent) });
    },
    'update-downloaded': (e: UpdateDownloadedEvent) => {
      setStatus({ state: 'ready', version: e.version });
      if (notifiedVersion !== e.version) {
        notifiedVersion = e.version;
        o.log.info(`Pembaruan JetPrint ${e.version} siap dipasang`);
        o.notify(
          'Pembaruan JetPrint siap',
          `Versi ${e.version} sudah diunduh. Klik "Perbarui sekarang" di dashboard, atau pembaruan terpasang otomatis saat JetPrint ditutup.`,
        );
      }
    },
    error: (err: Error) => {
      onError(err);
    },
  };

  function check(): void {
    if (status.state === 'ready' || status.state === 'downloading') return;
    try {
      o.autoUpdater.checkForUpdates().catch(onError);
    } catch (err) {
      onError(err);
    }
  }

  return {
    start() {
      if (!o.enabled || timer !== undefined) return;
      if (o.fakeVersion !== undefined) {
        setStatus({ state: 'ready', version: o.fakeVersion });
        return;
      }
      o.autoUpdater.autoDownload = true;
      o.autoUpdater.autoInstallOnAppQuit = true;
      for (const [event, handler] of Object.entries(handlers)) {
        o.autoUpdater.on(event as keyof typeof handlers, handler);
      }
      check();
      timer = setInterval(check, intervalMs);
      timer.unref();
    },

    getStatus: () => status,

    onStatus(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },

    install() {
      if (status.state !== 'ready') return Promise.resolve();
      const { version } = status;
      installing ??= (async () => {
        if (o.fakeVersion !== undefined) {
          o.log.info(`Mode uji: pembaruan ${version} tidak benar-benar dipasang`);
          installing = undefined;
          return;
        }
        o.log.info(`Memasang pembaruan ${version}…`);
        o.queue.pause();
        const drained = await o.queue.drain(drainTimeoutMs);
        if (!drained) o.log.warn('Antrean cetak belum kosong; pembaruan tetap dipasang');
        // Kalau pemasangan gagal, booth tidak boleh tertahan tanpa bisa mencetak.
        const recover = (err?: unknown) => {
          o.log.error('Pembaruan gagal dipasang; JetPrint tetap berjalan', err);
          o.queue.resume();
          installing = undefined;
        };
        try {
          o.autoUpdater.quitAndInstall(true, true);
        } catch (err) {
          recover(err);
          return;
        }
        setTimeout(() => {
          recover(new Error('aplikasi tidak tertutup untuk pemasangan'));
        }, installGraceMs).unref();
      })();
      return installing;
    },

    dispose() {
      if (timer !== undefined) clearInterval(timer);
      timer = undefined;
      for (const [event, handler] of Object.entries(handlers)) {
        o.autoUpdater.off(event as keyof typeof handlers, handler);
      }
      listeners.clear();
    },
  };
}
