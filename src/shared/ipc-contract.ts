import type { LogEntry } from './log';
import type { Settings, SettingsPatch } from './settings';

// Hanya tipe: di-`import type` oleh preload (sandbox) dan renderer.

export interface PrinterInfo {
  name: string;
  isDefault: boolean;
}

export type UpdateStatus =
  | { state: 'idle' | 'checking' | 'disabled' }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'ready'; version: string }
  | { state: 'error'; message: string };

export interface AppInfo {
  version: string;
  tokenConfigured: boolean;
}

export interface AppStatus {
  server: { state: 'listening' } | { state: 'error'; message: string };
  printing: { printer: string; queued: number } | null;
  lastJob: { ok: true; printer: string; at: string } | { ok: false; printer: string; at: string; error: string } | null;
}

export interface RendererApi {
  getAppInfo(): Promise<AppInfo>;
  getPrinters(): Promise<PrinterInfo[]>;
  getSettings(): Promise<Settings>;
  updateSettings(patch: SettingsPatch): Promise<Settings>;
  getLogHistory(): Promise<LogEntry[]>;
  sendTestPrint(printer: string): Promise<void>;
  getUpdateStatus(): Promise<UpdateStatus>;
  installUpdate(): Promise<void>;
  openReleasePage(): Promise<void>;
  getStatus(): Promise<AppStatus>;
  onLog(cb: (e: LogEntry) => void): () => void;
  onUpdateStatus(cb: (s: UpdateStatus) => void): () => void;
  onStatus(cb: (s: AppStatus) => void): () => void;
}

/** Channel `invoke` beserta promise hasilnya. */
export interface InvokeMap {
  'app:info': Promise<AppInfo>;
  'printers:list': Promise<PrinterInfo[]>;
  'settings:get': Promise<Settings>;
  'settings:update': Promise<Settings>;
  'log:history': Promise<LogEntry[]>;
  'print:test': Promise<void>;
  'update:status': Promise<UpdateStatus>;
  'update:install': Promise<void>;
  'update:open-release': Promise<void>;
  'status:get': Promise<AppStatus>;
}
export type InvokeChannel = keyof InvokeMap;

/** Channel event main → renderer beserta payload-nya. */
export interface EventMap {
  'log:entry': LogEntry;
  'update:status-changed': UpdateStatus;
  'status:changed': AppStatus;
}
export type EventChannel = keyof EventMap;
