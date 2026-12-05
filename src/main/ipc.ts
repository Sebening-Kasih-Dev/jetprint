import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AppStatus, InvokeChannel, InvokeMap } from '../shared/ipc-contract';
import type { Settings } from '../shared/settings';
import type { Logger } from './logging/logger';
import { HttpError, UnknownPrinterError } from './print/errors';
import type { PrintDriver } from './print/print-driver';
import type { PrintQueue } from './print/print-queue';
import type { SettingsStore } from './settings-store';
import type { Updater } from './updater';

export const RELEASES_URL = 'https://github.com/Sebening-Kasih-Dev/jetprint/releases';

export interface IpcDeps {
  store: SettingsStore;
  driver: Pick<PrintDriver, 'listPrinters'>;
  queue: Pick<PrintQueue, 'enqueue'>;
  log: Logger;
  tempDir: string;
  updater: Pick<Updater, 'getStatus' | 'install'>;
  appVersion: string;
  getStatus(): AppStatus;
  /** `shell.openExternal`, diinjeksi agar modul ini bisa diuji tanpa Electron. */
  openExternal(url: string): Promise<void>;
  onSettingsChanged(prev: Settings, next: Settings): void;
}

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);

function testPageHtml(printer: string, location: string, version: string): string {
  const time = new Date().toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'medium' });
  const rows = [
    ['Printer', printer],
    ...(location === '' ? [] : [['Lokasi', location]]),
    ['Waktu', time],
    ['Versi', version],
  ]
    .map(([k = '', v = '']) => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`)
    .join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>JetPrint test</title>
<style>body{font-family:sans-serif;font-size:12px;margin:4mm}h1{font-size:16px;margin:0 0 2mm}td{padding:1px 6px 1px 0;vertical-align:top}</style>
</head><body><h1>JETPRINT TEST</h1><table>${rows}</table><p>Jika halaman ini tercetak, printer siap dipakai.</p></body></html>`;
}

/** Baris Aktivitas untuk perubahan pengaturan. Nilai token tidak pernah ditulis. */
function describeChanges(prev: Settings, next: Settings): string[] {
  const lines: string[] = [];
  if (prev.activePrinter !== next.activePrinter) lines.push(`Printer cadangan diubah ke "${next.activePrinter}"`);
  if (prev.secretToken !== next.secretToken) lines.push(next.secretToken === '' ? 'Token keamanan dihapus' : 'Token keamanan diperbarui');
  if (prev.locationName !== next.locationName) lines.push(`Nama lokasi diubah ke "${next.locationName}"`);
  if (prev.minimizeToTray !== next.minimizeToTray) lines.push(`Sembunyikan ke tray: ${next.minimizeToTray ? 'aktif' : 'nonaktif'}`);
  if (prev.startOnBoot !== next.startOnBoot) lines.push(`Jalankan saat Windows menyala: ${next.startOnBoot ? 'aktif' : 'nonaktif'}`);
  return lines;
}

export function registerIpc(ipc: { handle(channel: string, handler: IpcHandler): void }, d: IpcDeps): void {
  function handle<C extends InvokeChannel>(channel: C, handler: (...args: unknown[]) => InvokeMap[C]): void {
    ipc.handle(channel, (_event, ...args) => handler(...args));
  }

  handle('app:info', () =>
    Promise.resolve({ version: d.appVersion, tokenConfigured: d.store.get().secretToken !== '' }),
  );
  handle('printers:list', () => d.driver.listPrinters({ fresh: true }));
  handle('settings:get', () => Promise.resolve(d.store.get()));
  handle('settings:update', async (patch) => {
    const prev = d.store.get();
    const next = await d.store.update(patch);
    for (const line of describeChanges(prev, next)) d.log.info(line);
    d.onSettingsChanged(prev, next);
    return next;
  });
  handle('log:history', () => d.log.readHistory());
  handle('status:get', () => Promise.resolve(d.getStatus()));
  handle('update:status', () => Promise.resolve(d.updater.getStatus()));
  handle('update:install', () => d.updater.install());
  handle('update:open-release', () => {
    const s = d.updater.getStatus();
    return d.openExternal(s.state === 'ready' ? `${RELEASES_URL}/tag/v${s.version}` : `${RELEASES_URL}/latest`);
  });

  handle('print:test', async (printer) => {
    if (typeof printer !== 'string' || printer.trim() === '') throw new HttpError(400, 'Nama printer tidak valid');
    const printers = await d.driver.listPrinters();
    if (!printers.some((p) => p.name === printer)) throw new UnknownPrinterError(printer);

    await mkdir(d.tempDir, { recursive: true });
    const path = join(d.tempDir, `${randomUUID()}.html`);
    try {
      await writeFile(path, testPageHtml(printer, d.store.get().locationName, d.appVersion), 'utf8');
      await d.queue.enqueue({ fileUrl: pathToFileURL(path).href, printer });
      d.log.print(`Test print dikirim ke "${printer}"`);
    } catch (err) {
      d.log.error(`Test print ke "${printer}" gagal`, err);
      throw err;
    } finally {
      await rm(path, { force: true });
    }
  });
}
