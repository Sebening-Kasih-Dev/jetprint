import { contextBridge, ipcRenderer } from 'electron';
import type { EventChannel, EventMap, InvokeChannel, InvokeMap, RendererApi } from '../shared/ipc-contract';

// Preload berjalan di sandbox: hanya `electron` yang boleh di-require, jadi modul lain diimpor sebagai tipe saja.

function invoke<C extends InvokeChannel>(channel: C, ...args: unknown[]): InvokeMap[C] {
  return ipcRenderer.invoke(channel, ...args) as InvokeMap[C];
}

function subscribe<C extends EventChannel>(channel: C, cb: (payload: EventMap[C]) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: EventMap[C]) => {
    cb(payload);
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api = {
  getAppInfo: () => invoke('app:info'),
  getPrinters: () => invoke('printers:list'),
  getSettings: () => invoke('settings:get'),
  updateSettings: (patch) => invoke('settings:update', patch),
  getLogHistory: () => invoke('log:history'),
  sendTestPrint: (printer) => invoke('print:test', printer),
  getUpdateStatus: () => invoke('update:status'),
  installUpdate: () => invoke('update:install'),
  openReleasePage: () => invoke('update:open-release'),
  getStatus: () => invoke('status:get'),
  onLog: (cb) => subscribe('log:entry', cb),
  onUpdateStatus: (cb) => subscribe('update:status-changed', cb),
  onStatus: (cb) => subscribe('status:changed', cb),
} satisfies RendererApi;

contextBridge.exposeInMainWorld('api', api);
