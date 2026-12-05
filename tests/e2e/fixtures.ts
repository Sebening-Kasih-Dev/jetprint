import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type ElectronApplication, type Page, test as base, _electron } from '@playwright/test';

export const REPO = resolve(__dirname, '..', '..');
export const BASE_URL = 'http://127.0.0.1:8686';

export interface LaunchOptions {
  env?: Record<string, string>;
  /** Argumen tambahan untuk aplikasi, mis. `--hidden`. */
  args?: string[];
  /** Flag Electron/V8 yang harus mendahului path aplikasi. */
  electronArgs?: string[];
  /** Pakai ulang userData dari launch sebelumnya. */
  userData?: string;
  /** Isi awal `config.json` (mode dev membaca config dari cwd = userData). */
  config?: Record<string, unknown>;
  waitForWindow?: boolean;
}

export interface Launched {
  app: ElectronApplication;
  window: Page | undefined;
  userData: string;
  printed: () => Promise<{ fileUrl: string; printer: string }[]>;
}

export function launchEnv(userData: string, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  return { ...env, JETPRINT_TEST_DRIVER: '1', JETPRINT_USER_DATA: userData, JETPRINT_TEST_HOOKS: '1', ...extra };
}

export const test = base.extend<{ launchApp: (o?: LaunchOptions) => Promise<Launched> }>({
  launchApp: async ({}, use) => {
    const apps: ElectronApplication[] = [];
    const dirs = new Set<string>();
    await use(async (o = {}) => {
      const userData = o.userData ?? (await mkdtemp(join(tmpdir(), 'jetprint-e2e-')));
      dirs.add(userData);
      if (o.config) await writeFile(join(userData, 'config.json'), JSON.stringify(o.config));
      const app = await _electron.launch({
        // Path repo (bukan dist/main/index.js) supaya app.getVersion() membaca package.json.
        args: [...(o.electronArgs ?? []), REPO, ...(o.args ?? [])],
        cwd: userData,
        env: launchEnv(userData, o.env),
      });
      apps.push(app);
      const window = o.waitForWindow === false ? undefined : await app.firstWindow();
      if (window) await window.waitForSelector('#heroTitle:not(:empty)');
      return {
        app,
        window,
        userData,
        printed: async () => {
          const text = await readFile(join(userData, 'test-printed.jsonl'), 'utf8').catch(() => '');
          return text
            .split('\n')
            .filter((l) => l !== '')
            .map((l) => JSON.parse(l) as { fileUrl: string; printer: string });
        },
      };
    });
    for (const app of apps) await app.close().catch(() => undefined);
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  },
});

export { expect } from '@playwright/test';

export function need<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('nilai yang dibutuhkan tidak ada');
  return value;
}

export function postHtml(html: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${BASE_URL}/print`, { method: 'POST', headers: { 'Content-Type': 'text/html', ...headers }, body: html });
}

export async function waitForServer(timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      if ((await fetch(`${BASE_URL}/status`)).ok) return;
    } catch {
      // belum listen
    }
    if (Date.now() > deadline) throw new Error('server tidak menyala');
    await new Promise((r) => setTimeout(r, 200));
  }
}

export const windowCount = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
