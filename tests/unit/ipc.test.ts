import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { type IpcDeps, registerIpc } from '../../src/main/ipc';
import type { Logger } from '../../src/main/logging/logger';
import type { PrintJob, PrinterInfo } from '../../src/main/print/print-driver';
import { SettingsValidationError, createSettingsStore } from '../../src/main/settings-store';
import type { Updater } from '../../src/main/updater';
import type { AppStatus, InvokeChannel, UpdateStatus } from '../../src/shared/ipc-contract';
import type { Settings } from '../../src/shared/settings';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

function fakeLogger() {
  return {
    info: vi.fn(),
    success: vi.fn(),
    print: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    onEntry: vi.fn(() => () => undefined),
    readHistory: vi.fn(() => Promise.resolve([{ time: 't', level: 'info' as const, message: 'm' }])),
    close: vi.fn(() => Promise.resolve()),
  } satisfies Logger;
}

let dir: string;
let tempDir: string;
let handlers: Map<string, Handler>;
let printed: { job: PrintJob; content: string }[];
let enqueueImpl: () => Promise<void>;
let updateStatus: UpdateStatus;
let deps: IpcDeps;
let ipcLog: ReturnType<typeof fakeLogger>;
let listPrinters: ReturnType<typeof vi.fn<(o?: { fresh?: boolean }) => Promise<PrinterInfo[]>>>;
let openExternal: ReturnType<typeof vi.fn<(url: string) => Promise<void>>>;
let onSettingsChanged: ReturnType<typeof vi.fn<(prev: Settings, next: Settings) => void>>;

function invoke(channel: InvokeChannel, ...args: unknown[]): Promise<unknown> {
  const h = handlers.get(channel);
  if (!h) throw new Error(`no handler for ${channel}`);
  return Promise.resolve(h({}, ...args));
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jetprint-ipc-'));
  tempDir = join(dir, 'temp_prints');
  handlers = new Map();
  printed = [];
  enqueueImpl = () => Promise.resolve();
  updateStatus = { state: 'idle' };
  onSettingsChanged = vi.fn();
  ipcLog = fakeLogger();
  openExternal = vi.fn(() => Promise.resolve());
  listPrinters = vi.fn(() =>
    Promise.resolve([
      { name: 'PRINTER_LABEL', isDefault: false },
      { name: 'A<b>&"', isDefault: true },
    ]),
  );
  const status: AppStatus = { server: { state: 'listening' }, printing: null, lastJob: null };
  const updater: Updater = {
    start: vi.fn(),
    getStatus: () => updateStatus,
    onStatus: vi.fn(() => () => undefined),
    install: vi.fn(() => Promise.resolve()),
    dispose: vi.fn(),
  };
  deps = {
    store: await createSettingsStore(join(dir, 'config.json'), fakeLogger()),
    driver: {
      listPrinters,
    },
    queue: {
      enqueue: async (job) => {
        printed.push({ job, content: await readFile(fileURLToPath(job.fileUrl), 'utf8') });
        await enqueueImpl();
      },
    },
    log: ipcLog,
    tempDir,
    updater,
    appVersion: '2026.12.0',
    getStatus: () => status,
    openExternal,
    onSettingsChanged,
  };
  registerIpc(
    {
      handle: (channel: string, h: Handler) => {
        handlers.set(channel, h);
      },
    },
    deps,
  );
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('registerIpc', () => {
  test('registers every invoke channel', () => {
    const channels: InvokeChannel[] = [
      'app:info',
      'printers:list',
      'settings:get',
      'settings:update',
      'log:history',
      'print:test',
      'update:status',
      'update:install',
      'update:open-release',
      'status:get',
    ];
    expect([...handlers.keys()].sort()).toEqual([...channels].sort());
  });

  test('settings:update validates and calls onSettingsChanged', async () => {
    await expect(invoke('settings:update', { unknownKey: 'x' })).rejects.toBeInstanceOf(SettingsValidationError);
    await expect(invoke('settings:update', { minimizeToTray: 'ya' })).rejects.toBeInstanceOf(SettingsValidationError);
    expect(onSettingsChanged).not.toHaveBeenCalled();

    const next = (await invoke('settings:update', { activePrinter: 'PRINTER_LABEL' })) as Settings;
    expect(next.activePrinter).toBe('PRINTER_LABEL');
    expect(onSettingsChanged).toHaveBeenCalledTimes(1);
    const [prev, after] = onSettingsChanged.mock.calls[0] ?? [];
    expect(prev?.activePrinter).toBe('');
    expect(after?.activePrinter).toBe('PRINTER_LABEL');
    expect(await invoke('settings:get')).toEqual(next);
  });

  test('settings:update logs what changed without ever logging the token', async () => {
    await invoke('settings:update', { activePrinter: 'PRINTER_LABEL', secretToken: 'example-token-1234', locationName: 'Loket 1' });
    await invoke('settings:update', { activePrinter: 'PRINTER_LABEL' }); // tidak berubah → tidak dicatat
    const lines = ipcLog.info.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(lines).toEqual(['Printer cadangan diubah ke "PRINTER_LABEL"', 'Token keamanan diperbarui', 'Nama lokasi diubah ke "Loket 1"']);
    expect(JSON.stringify(ipcLog.info.mock.calls)).not.toContain('example-token-1234');
  });

  test('print:test writes temp html, enqueues, and removes file', async () => {
    await invoke('print:test', 'PRINTER_LABEL');
    expect(printed).toHaveLength(1);
    const job = printed[0]?.job;
    expect(job?.printer).toBe('PRINTER_LABEL');
    expect(job?.fileUrl.startsWith('file://')).toBe(true);
    expect(dirname(fileURLToPath(job?.fileUrl ?? ''))).toBe(tempDir);
    expect(printed[0]?.content).toContain('JETPRINT TEST');
    expect(printed[0]?.content).toContain('PRINTER_LABEL');
    expect(await readdir(tempDir)).toEqual([]);
  });

  test('print:test escapes the printer name in the html', async () => {
    await invoke('print:test', 'A<b>&"');
    expect(printed[0]?.content).toContain('A&lt;b&gt;&amp;&quot;');
    expect(printed[0]?.content).not.toContain('A<b>');
  });

  test('print:test rejects an unknown or invalid printer without enqueueing', async () => {
    await expect(invoke('print:test', 'TIDAK_ADA')).rejects.toMatchObject({ statusCode: 422 });
    await expect(invoke('print:test', 42)).rejects.toThrow();
    expect(printed).toEqual([]);
  });

  test('print:test removes file when enqueue rejects', async () => {
    enqueueImpl = () => Promise.reject(new Error('printer offline'));
    await expect(invoke('print:test', 'PRINTER_LABEL')).rejects.toThrow('printer offline');
    expect(printed).toHaveLength(1);
    expect(await readdir(tempDir)).toEqual([]);
  });

  test('app:info reports tokenConfigured false for empty token', async () => {
    expect(await invoke('app:info')).toEqual({ version: '2026.12.0', tokenConfigured: false });
    await invoke('settings:update', { secretToken: 'example-token-1234' });
    expect(await invoke('app:info')).toEqual({ version: '2026.12.0', tokenConfigured: true });
  });

  test('printers:list, log:history, status:get and update:status delegate', async () => {
    expect(await invoke('printers:list')).toHaveLength(2);
    // Dashboard selalu meminta daftar segar (tombol "Muat ulang" setelah memasang driver).
    expect(listPrinters.mock.calls.at(-1)).toEqual([{ fresh: true }]);
    expect(await invoke('log:history')).toEqual([{ time: 't', level: 'info', message: 'm' }]);
    expect(await invoke('status:get')).toEqual({ server: { state: 'listening' }, printing: null, lastJob: null });
    expect(await invoke('update:status')).toEqual({ state: 'idle' });
  });

  test('update:install delegates to updater', async () => {
    await invoke('update:install');
    expect(deps.updater.install).toHaveBeenCalledTimes(1);
  });

  test('update:open-release opens the tag page when ready, latest otherwise', async () => {
    await invoke('update:open-release');
    updateStatus = { state: 'ready', version: '2026.12.1' };
    await invoke('update:open-release');
    expect(openExternal.mock.calls.map((c) => c[0])).toEqual([
      'https://github.com/Sebening-Kasih-Dev/jetprint/releases/latest',
      'https://github.com/Sebening-Kasih-Dev/jetprint/releases/tag/v2026.12.1',
    ]);
  });
});
