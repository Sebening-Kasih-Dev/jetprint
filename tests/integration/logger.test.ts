import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { type Logger, createLogger } from '../../src/main/logging/logger';
import type { LogEntry } from '../../src/shared/log';

let dir: string;
let file: string;
let logger: Logger | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'jetprint-log-'));
  file = join(dir, 'logs', 'app.log');
});
afterEach(async () => {
  await logger?.close();
  logger = undefined;
  await rm(dir, { recursive: true, force: true });
});

describe('createLogger', () => {
  test('readHistory returns entries in chronological order with levels', async () => {
    logger = createLogger({ file });
    logger.info('satu');
    logger.success('dua');
    logger.print('tiga');
    logger.warn('empat');
    logger.error('lima');
    const history = await logger.readHistory();
    expect(history.map((e) => [e.level, e.message])).toEqual([
      ['info', 'satu'],
      ['success', 'dua'],
      ['print', 'tiga'],
      ['warn', 'empat'],
      ['error', 'lima'],
    ]);
    expect(Number.isNaN(Date.parse(history[0]?.time ?? ''))).toBe(false);
  });

  test('readHistory reads only the tail within maxBytes', async () => {
    logger = createLogger({ file });
    for (let i = 0; i < 1000; i++) logger.info(`pesan ${i}`);
    const history = await logger.readHistory(100, 4096);
    expect(history.length).toBeGreaterThan(0);
    expect(history.length).toBeLessThanOrEqual(100);
    expect(history.at(-1)?.message).toBe('pesan 999');
  });

  test('readHistory skips a partial first line', async () => {
    logger = createLogger({ file });
    for (let i = 0; i < 50; i++) logger.info(`baris-${i}-${'x'.repeat(i % 7)}`);
    for (const maxBytes of [101, 333, 777, 1234]) {
      const history = await logger.readHistory(100, maxBytes);
      for (const e of history) expect(e.message).toMatch(/^baris-\d+-x*$/);
    }
  });

  test('readHistory reads old log files written by the previous version', async () => {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(dir, 'logs'), { recursive: true });
    await writeFile(
      file,
      `${JSON.stringify({ level: 30, time: '2026-01-01T00:00:00.000Z', category: 'success', msg: 'lama' })}\nbukan json\n`,
    );
    logger = createLogger({ file });
    const history = await logger.readHistory();
    expect(history.slice(0, 2)).toEqual([
      { level: 'success', time: '2026-01-01T00:00:00.000Z', message: 'lama' },
      { level: 'info', time: '', message: 'bukan json' },
    ]);
  });

  test('readHistory returns empty list when file does not exist yet', async () => {
    logger = createLogger({ file });
    await expect(logger.readHistory()).resolves.toEqual([]);
  });

  test('rotates when file exceeds maxFileBytes and keeps maxBackups', async () => {
    const maxFileBytes = 1024;
    logger = createLogger({ file, maxFileBytes, maxBackups: 3, rotateCheckMs: 10, bufferBytes: 0 });
    const logsDir = join(dir, 'logs');
    let batchBytes = 0;
    for (let batch = 0; batch < 40; batch++) {
      for (let i = 0; i < 3; i++) logger.info(`batch ${batch} baris ${i} ${'y'.repeat(20)}`);
      batchBytes = 3 * 120;
      await sleep(25);
      expect(await readdir(logsDir)).not.toContain('app.log.4');
    }
    const files = await readdir(logsDir);
    expect(files).toContain('app.log.1');
    expect(files.filter((f) => f.startsWith('app.log')).length).toBeLessThanOrEqual(4);
    let total = 0;
    for (const f of files) total += (await stat(join(logsDir, f))).size;
    expect(total).toBeLessThanOrEqual(4 * (maxFileBytes + batchBytes));
    const history = await logger.readHistory();
    expect(history.at(-1)?.message).toMatch(/^batch 39 baris 2/);
  });

  test('onEntry delivers entries and unsubscribe stops delivery', () => {
    logger = createLogger({ file });
    const seen: LogEntry[] = [];
    const off = logger.onEntry((e) => seen.push(e));
    logger.success('masuk');
    off();
    logger.info('tidak masuk');
    expect(seen.map((e) => [e.level, e.message])).toEqual([['success', 'masuk']]);
  });

  test('error(msg, err) records err.message', async () => {
    logger = createLogger({ file });
    logger.error('Gagal mencetak', new Error('printer offline'));
    const [entry] = await logger.readHistory();
    expect(entry).toMatchObject({ level: 'error' });
    expect(entry?.message).toContain('Gagal mencetak');
    expect(entry?.message).toContain('printer offline');
  });

  test('a throwing onEntry listener does not break logging', async () => {
    logger = createLogger({ file });
    logger.onEntry(() => {
      throw new Error('listener rusak');
    });
    expect(() => logger?.info('tetap jalan')).not.toThrow();
    expect((await logger.readHistory()).at(-1)?.message).toBe('tetap jalan');
  });
});
