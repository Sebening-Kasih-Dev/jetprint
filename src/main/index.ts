import { mkdirSync, rmSync } from 'node:fs';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { BrowserWindow, Notification, Tray, app, dialog, ipcMain, shell } from 'electron';
import { autoUpdater } from 'electron-updater';
import type { EventChannel, EventMap } from '../shared/ipc-contract';
import type { Settings } from '../shared/settings';
import { createHttpApp, startHttpServer } from './http/server';
import { registerIpc } from './ipc';
import { type Logger, createLogger } from './logging/logger';
import { resolvePaths } from './paths';
import { createElectronDriver } from './print/electron-driver';
import { createPrintQueue } from './print/print-queue';
import { createSettingsStore } from './settings-store';
import { createStatusTracker } from './status';
import { createTray } from './tray';
import { type Updater, createUpdater } from './updater';
import { createMainWindow } from './window';

const PORT = 8686;
const APP_ID = 'com.sebeningkasihdev.jetprint';
const SHUTDOWN_TIMEOUT_MS = 3000;

/** Hook uji hanya berlaku di mode dev; build rilis mengabaikan semua env ini. */
function devEnv(name: string): string | undefined {
  if (app.isPackaged) return undefined;
  const value = process.env[name];
  return value === undefined || value === '' ? undefined : value;
}

function positiveInt(value: string | undefined): number | undefined {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

let isQuitting = false;

interface Services {
  log: Logger;
  updater: Updater;
  server?: { close(): Promise<void> };
}
let services: Services | undefined;
let mainWindow: BrowserWindow | undefined;
/** Dibaca saat dashboard ditutup; diisi `start()` setelah settings dimuat. */
let keepRunningInTray = () => true;
// Referensi modul supaya tray tidak dibersihkan garbage collector.
let tray: Tray | undefined;

const userDataOverride = devEnv('JETPRINT_USER_DATA');
// Lock single-instance disimpan di userData, jadi path harus diatur sebelum lock diminta.
if (userDataOverride !== undefined) app.setPath('userData', userDataOverride);
app.disableHardwareAcceleration();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showWindow();
  });
  app.on('before-quit', () => {
    isQuitting = true;
  });
  app.on('will-quit', onWillQuit);
  // Dimatikan dari luar (task manager, dev server): tutup rapi supaya log terakhir tidak hilang.
  process.once('SIGTERM', () => {
    app.quit();
  });
  app
    .whenReady()
    .then(start)
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[JetPrint] Gagal dijalankan:', err);
      dialog.showErrorBox('JetPrint gagal dijalankan', message);
      app.exit(1);
    });
}

function send<C extends EventChannel>(channel: C, payload: EventMap[C]): void {
  // Event hanya dikirim bila dashboard terbuka; saat di tray window sudah dihancurkan.
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function showWindow(): void {
  if (!app.isReady()) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  mainWindow = createMainWindow({
    preload: join(__dirname, '..', 'preload', 'index.js'),
    html: join(__dirname, '..', 'renderer', 'index.html'),
  });
  mainWindow.on('closed', () => {
    mainWindow = undefined;
    if (!isQuitting && !keepRunningInTray()) app.quit();
  });
}

function notify(title: string, body: string): void {
  if (Notification.isSupported()) new Notification({ title, body }).show();
}

function applyStartOnBoot(enabled: boolean, log: Logger): void {
  if (!app.isPackaged) return; // jangan menulis registry dari mode dev
  try {
    app.setLoginItemSettings({ openAtLogin: enabled, args: ['--hidden'] });
  } catch (err) {
    log.error('Gagal mengatur mulai otomatis', err);
  }
}

async function start(): Promise<void> {
  app.setAppUserModelId(APP_ID);
  const userData = app.getPath('userData');
  const paths = resolvePaths({ isPackaged: app.isPackaged, userData, cwd: process.cwd() });
  const log = createLogger({ file: paths.logFile, console: !app.isPackaged });

  // Startup: sisa file cetak dari sesi sebelumnya dibuang (sync boleh, server belum listen).
  rmSync(paths.tempDir, { recursive: true, force: true });
  mkdirSync(paths.tempDir, { recursive: true });

  const store = await createSettingsStore(paths.configFile, log);

  const testPrintedFile = join(userData, 'test-printed.jsonl');
  const printPreload = join(__dirname, '..', 'preload', 'print-window.js');
  const driver = createElectronDriver(
    devEnv('JETPRINT_TEST_DRIVER') === '1'
      ? {
          printPreload,
          testMode: {
            printers: [
              { name: 'PRINTER_LABEL', isDefault: true },
              { name: 'PRINTER_KWITANSI', isDefault: false },
            ],
            onPrinted: (job) => appendFile(testPrintedFile, `${JSON.stringify({ fileUrl: job.fileUrl, printer: job.printer })}\n`),
          },
        }
      : { printPreload },
  );
  const queue = createPrintQueue({
    driver,
    timeoutMs: positiveInt(devEnv('JETPRINT_PRINT_TIMEOUT_MS')) ?? 60_000,
    maxLength: 50,
  });
  const status = createStatusTracker(queue);

  const fakeVersion = devEnv('JETPRINT_FAKE_UPDATE');
  const updater = createUpdater({
    autoUpdater,
    enabled: app.isPackaged || fakeVersion !== undefined,
    queue,
    log,
    notify,
    ...(fakeVersion === undefined ? {} : { fakeVersion }),
  });
  services = { log, updater };

  try {
    services.server = await startHttpServer(
      createHttpApp({ getSettings: () => store.get(), tempDir: paths.tempDir, log, queue, listPrinters: () => driver.listPrinters() }),
      PORT,
      log,
    );
    status.setServer({ state: 'listening' });
    log.success(`Server cetak aktif di http://localhost:${PORT}`);
  } catch (err) {
    const message =
      (err as NodeJS.ErrnoException).code === 'EADDRINUSE'
        ? `Port ${PORT} sudah dipakai aplikasi lain. Tutup aplikasi tersebut lalu jalankan ulang JetPrint.`
        : `Server cetak gagal berjalan: ${err instanceof Error ? err.message : String(err)}`;
    log.error(message);
    status.setServer({ state: 'error', message });
  }

  registerIpc(ipcMain, {
    store,
    driver,
    queue,
    log,
    tempDir: paths.tempDir,
    updater,
    appVersion: app.getVersion(),
    getStatus: () => status.get(),
    openExternal: (url) => shell.openExternal(url),
    onSettingsChanged: (prev: Settings, next: Settings) => {
      if (prev.startOnBoot !== next.startOnBoot) applyStartOnBoot(next.startOnBoot, log);
    },
  });

  log.onEntry((e) => {
    send('log:entry', e);
  });
  status.onChange((s) => {
    send('status:changed', s);
  });
  updater.onStatus((s) => {
    send('update:status-changed', s);
  });

  if (devEnv('JETPRINT_TEST_HOOKS') === '1') {
    const eventLoopDelay = monitorEventLoopDelay({ resolution: 10 });
    eventLoopDelay.enable();
    (globalThis as { __jetprintTest?: unknown }).__jetprintTest = { eventLoopDelay, tempDir: paths.tempDir };
  }

  // Jangan quit di sini: window cetak tersembunyi juga memicu event ini saat dihancurkan.
  // Keputusan keluar hanya diambil saat dashboard ditutup (lihat showWindow).
  keepRunningInTray = () => store.get().minimizeToTray;
  app.on('window-all-closed', () => {
    // tetap berjalan di tray
  });

  tray = createTray({
    onShow: showWindow,
    onQuit: () => {
      app.quit();
    },
  });
  applyStartOnBoot(store.get().startOnBoot, log);
  updater.start();
  log.info(`JetPrint ${app.getVersion()} berjalan`);

  if (!process.argv.includes('--hidden')) showWindow();
}

let shutdownDone = false;
function onWillQuit(event: Electron.Event): void {
  if (shutdownDone || services === undefined) return;
  event.preventDefault();
  const { log, updater, server } = services;
  services = undefined;
  const shutdown = (async () => {
    updater.dispose();
    await server?.close();
    tray?.destroy();
    log.info('JetPrint ditutup');
    await log.close();
  })();
  void Promise.race([shutdown, sleep(SHUTDOWN_TIMEOUT_MS)])
    .catch((err: unknown) => {
      console.error('[JetPrint] Gagal menutup dengan rapi:', err);
    })
    .finally(() => {
      shutdownDone = true;
      app.quit();
    });
}
