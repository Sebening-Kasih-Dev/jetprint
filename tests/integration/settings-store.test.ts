import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { SettingsValidationError, createSettingsStore } from '../../src/main/settings-store';

let dir: string;
let file: string;
const log = { warn: vi.fn(), error: vi.fn() };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jetprint-settings-'));
  file = join(dir, 'config.json');
  log.warn.mockClear();
  log.error.mockClear();
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('createSettingsStore', () => {
  test('missing file loads defaults and does not create file until update', async () => {
    const store = await createSettingsStore(file, log);
    expect(store.get()).toEqual(DEFAULT_SETTINGS);
    expect(await readdir(dir)).toEqual([]);
  });

  test('truncated JSON loads defaults without throwing', async () => {
    await writeFile(file, '{"activePrinter":"A');
    const store = await createSettingsStore(file, log);
    expect(store.get()).toEqual(DEFAULT_SETTINGS);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  test('loads valid fields from an existing file', async () => {
    await writeFile(file, JSON.stringify({ activePrinter: 'LBL', telegramBotToken: 'x' }));
    const store = await createSettingsStore(file, log);
    expect(store.get()).toEqual({ ...DEFAULT_SETTINGS, activePrinter: 'LBL' });
  });

  test('update persists merged settings atomically', async () => {
    const store = await createSettingsStore(file, log);
    const next = await store.update({ activePrinter: 'X' });
    expect(next).toEqual({ ...DEFAULT_SETTINGS, activePrinter: 'X' });
    expect(store.get()).toEqual(next);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(next);
    expect((await readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  test('update rejects unknown keys with SettingsValidationError', async () => {
    const store = await createSettingsStore(file, log);
    await expect(store.update({ telegramBotToken: 'x' })).rejects.toBeInstanceOf(SettingsValidationError);
    await expect(store.update({ startOnBoot: 'yes' })).rejects.toMatchObject({ statusCode: 400 });
    expect(store.get()).toEqual(DEFAULT_SETTINGS);
  });

  test('concurrent updates are serialized and both applied', async () => {
    const store = await createSettingsStore(file, log);
    await Promise.all([store.update({ activePrinter: 'A' }), store.update({ locationName: 'L' })]);
    const expected = { ...DEFAULT_SETTINGS, activePrinter: 'A', locationName: 'L' };
    expect(store.get()).toEqual(expected);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(expected);
  });

  test('failed write keeps previous settings and does not block later updates', async () => {
    const store = await createSettingsStore(file, log);
    await mkdir(file); // config.json sebagai folder → rename gagal
    await expect(store.update({ activePrinter: 'A' })).rejects.toThrow();
    expect(store.get()).toEqual(DEFAULT_SETTINGS);
    await rm(file, { recursive: true });
    await expect(store.update({ activePrinter: 'B' })).resolves.toMatchObject({ activePrinter: 'B' });
  });
});
