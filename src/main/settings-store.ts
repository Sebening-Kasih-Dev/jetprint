import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { type Settings, SettingsPatchSchema, parseSettings } from '../shared/settings';

/** Bagian logger yang dibutuhkan store (kompatibel dengan `Logger`). */
export interface LogSink {
  warn(message: string): void;
  error(message: string, err?: unknown): void;
}

export class SettingsValidationError extends Error {
  readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'SettingsValidationError';
  }
}

export interface SettingsStore {
  get(): Settings;
  update(patch: unknown): Promise<Settings>;
}

async function load(filePath: string, log: LogSink): Promise<Settings> {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      log.error(`Gagal membaca pengaturan, memakai default: ${filePath}`, err);
    }
    return parseSettings({});
  }
  try {
    return parseSettings(JSON.parse(text));
  } catch {
    log.warn(`File pengaturan rusak, memakai default: ${filePath}`);
    return parseSettings({});
  }
}

async function writeAtomic(filePath: string, data: Settings): Promise<void> {
  const tmp = `${filePath}.tmp`;
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  try {
    await rename(tmp, filePath);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

export async function createSettingsStore(filePath: string, log: LogSink): Promise<SettingsStore> {
  let current = await load(filePath, log);
  let queue: Promise<unknown> = Promise.resolve();

  return {
    get: () => current,
    update(patch: unknown): Promise<Settings> {
      const parsed = SettingsPatchSchema.safeParse(patch);
      if (!parsed.success) {
        return Promise.reject(new SettingsValidationError('Pengaturan tidak valid'));
      }
      const run = queue.then(async () => {
        const next: Settings = { ...current, ...parsed.data };
        await writeAtomic(filePath, next);
        current = next;
        return next;
      });
      // Kegagalan satu update tidak boleh menghentikan update berikutnya.
      queue = run.catch(() => undefined);
      return run;
    },
  };
}
