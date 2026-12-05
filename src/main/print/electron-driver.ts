import { BrowserWindow, type Session, session } from 'electron';
import type { PrintDriver, PrintJob, PrinterInfo } from './print-driver';
import { createPrinterCache } from './printer-cache';

export interface ElectronDriverOptions {
  /** Preload window cetak (`dist/preload/print-window.js`): menetralkan window.print/close dokumen. */
  printPreload?: string;
  /** Lama daftar printer di-cache. Default 30 detik. */
  printerCacheMs?: number;
  /** Batas waktu membaca daftar printer dari spooler. Default 10 detik. */
  printerListTimeoutMs?: number;
  /** Mode uji: dokumen tetap dirender sungguhan, tetapi tidak dikirim ke spooler. */
  testMode?: { printers: PrinterInfo[]; onPrinted: (job: PrintJob) => void | Promise<void> };
}

const ABORTED = 'Pencetakan dibatalkan';

export function createElectronDriver(o: ElectronDriverOptions = {}): PrintDriver {
  let printSession: Session | undefined;

  // Session non-persisten tanpa cache: resource dokumen tidak menumpuk di disk.
  function getSession(): Session {
    printSession ??= session.fromPartition('jetprint-print', { cache: false });
    return printSession;
  }

  function hiddenWindow(): BrowserWindow {
    const win = new BrowserWindow({
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        offscreen: true,
        session: getSession(),
        ...(o.printPreload === undefined ? {} : { preload: o.printPreload }),
      },
    });
    // Dokumen tidak boleh membuka window lain (bocor, tidak pernah dihancurkan) atau berpindah halaman.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => {
      e.preventDefault();
    });
    return win;
  }

  function destroy(win: BrowserWindow): void {
    if (!win.isDestroyed()) win.destroy();
  }

  async function fetchPrinters(signal: AbortSignal): Promise<PrinterInfo[]> {
    const win = hiddenWindow();
    // Spooler macet: window dibuang saat batas waktu habis, tidak menunggu getPrintersAsync.
    const onAbort = () => {
      destroy(win);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const printers = await win.webContents.getPrintersAsync();
      // Electron tidak lagi menyediakan `isDefault`; opsi ini hanya ada di sebagian platform.
      return printers.map((p) => ({
        name: p.name,
        isDefault: (p.options as Record<string, string | undefined>)['printer-is-default'] === 'true',
      }));
    } finally {
      signal.removeEventListener('abort', onAbort);
      destroy(win);
    }
  }

  const printerCache = createPrinterCache({
    fetch: fetchPrinters,
    ttlMs: o.printerCacheMs ?? 30_000,
    timeoutMs: o.printerListTimeoutMs ?? 10_000,
  });

  async function render(win: BrowserWindow, fileUrl: string, signal: AbortSignal): Promise<void> {
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => {
        reject(new Error(ABORTED));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      await Promise.race([win.loadURL(fileUrl), aborted]);
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  function sendToSpooler(win: BrowserWindow, printer: string, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        reject(new Error(ABORTED));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      win.webContents.print({ silent: true, deviceName: printer, printBackground: true }, (success, failureReason) => {
        signal.removeEventListener('abort', onAbort);
        if (success) resolve();
        else reject(new Error(failureReason || 'Proses cetak dibatalkan oleh spooler'));
      });
    });
  }

  return {
    listPrinters(opts) {
      if (o.testMode) return Promise.resolve(o.testMode.printers);
      return printerCache.get(opts);
    },

    async print(job, signal) {
      if (signal.aborted) throw new Error(ABORTED);
      const win = hiddenWindow();
      try {
        await render(win, job.fileUrl, signal);
        if (o.testMode) {
          await o.testMode.onPrinted(job);
          return;
        }
        await sendToSpooler(win, job.printer, signal);
      } finally {
        destroy(win);
      }
    },
  };
}
