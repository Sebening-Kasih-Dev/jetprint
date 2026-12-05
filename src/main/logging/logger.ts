import { open, rename, rm, stat } from 'node:fs/promises';
import pino from 'pino';
import type { LogEntry, LogLevel } from '../../shared/log';

export interface Logger {
  info(msg: string): void;
  success(msg: string): void;
  print(msg: string): void;
  warn(msg: string): void;
  error(msg: string, err?: unknown): void;
  onEntry(listener: (e: LogEntry) => void): () => void;
  readHistory(limit?: number, maxBytes?: number): Promise<LogEntry[]>;
  close(): Promise<void>;
}

export interface LoggerOptions {
  file: string;
  /** Ukuran file aktif sebelum dirotasi. Default 5 MiB. */
  maxFileBytes?: number;
  /** Jumlah file cadangan (`app.log.1` … `app.log.N`). Default 3. */
  maxBackups?: number;
  /** Interval cek ukuran file. Default 60 detik. */
  rotateCheckMs?: number;
  /** Ukuran buffer tulis sebelum di-flush ke disk. Default 4096. */
  bufferBytes?: number;
  /** Tulis juga ke console (mode dev). */
  console?: boolean;
}

const PINO_LEVEL = { info: 'info', success: 'info', print: 'info', warn: 'warn', error: 'error' } as const;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function toEntry(line: string): LogEntry {
  try {
    const parsed = JSON.parse(line) as { level?: number; time?: unknown; category?: unknown; msg?: unknown };
    let level: LogLevel = 'info';
    if (parsed.level !== undefined && parsed.level >= 50) level = 'error';
    else if (parsed.level === 40) level = 'warn';
    else if (parsed.category === 'success' || parsed.category === 'print') level = parsed.category;
    const time = typeof parsed.time === 'string' ? parsed.time : typeof parsed.time === 'number' ? new Date(parsed.time).toISOString() : '';
    return { time, level, message: typeof parsed.msg === 'string' ? parsed.msg : '' };
  } catch {
    return { time: '', level: 'info', message: line };
  }
}

async function readTailLines(path: string, maxBytes: number): Promise<string[]> {
  let handle;
  try {
    handle = await open(path, 'r');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - maxBytes);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    let lines = buffer.toString('utf8').split('\n');
    if (start > 0) lines = lines.slice(1); // baris pertama terpotong
    return lines.filter((l) => l.trim() !== '');
  } finally {
    await handle.close();
  }
}

export function createLogger(opts: LoggerOptions): Logger {
  const { file, maxFileBytes = 5 * 1024 * 1024, maxBackups = 3, rotateCheckMs = 60_000, bufferBytes = 4096 } = opts;

  const dest = pino.destination({ dest: file, sync: false, mkdir: true, minLength: bufferBytes });
  let ready = false;
  const readyPromise = new Promise<void>((resolve) => {
    dest.once('ready', () => {
      ready = true;
      resolve();
    });
  });
  dest.on('error', (err: unknown) => {
    console.error('[JetPrint] Gagal menulis log:', err);
  });

  const pinoLogger = pino({ level: 'info', base: undefined, timestamp: pino.stdTimeFunctions.isoTime }, dest);
  const listeners = new Set<(e: LogEntry) => void>();

  function flush(): Promise<void> {
    if (!ready) return readyPromise.then(flush);
    return new Promise((resolve) => {
      dest.flush(() => {
        resolve();
      });
    });
  }

  function write(level: LogLevel, message: string, err?: unknown): void {
    const pinoLevel = PINO_LEVEL[level];
    const fields: Record<string, unknown> = {};
    if (level === 'success' || level === 'print') fields.category = level;
    if (err !== undefined) fields.err = err;
    pinoLogger[pinoLevel](fields, message);

    if (opts.console === true) {
      const out = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
      out(`[${level.toUpperCase()}] ${message}`);
    }

    const entry: LogEntry = { time: new Date().toISOString(), level, message };
    for (const listener of listeners) {
      try {
        listener(entry);
      } catch (listenerErr) {
        console.error('[JetPrint] Listener log gagal:', listenerErr);
      }
    }
  }

  let rotating = false;
  async function rotateIfNeeded(): Promise<void> {
    if (rotating || !ready) return;
    rotating = true;
    try {
      const size = (await stat(file).catch(() => undefined))?.size ?? 0;
      if (size < maxFileBytes) return;
      await flush();
      await rm(`${file}.${maxBackups}`, { force: true });
      for (let i = maxBackups - 1; i >= 1; i--) {
        await rename(`${file}.${i}`, `${file}.${i + 1}`).catch((e: unknown) => {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        });
      }
      await rename(file, `${file}.1`);
      dest.reopen();
    } finally {
      rotating = false;
    }
  }

  const timer = setInterval(() => {
    rotateIfNeeded().catch((err: unknown) => {
      console.error('[JetPrint] Rotasi log gagal:', err);
    });
  }, rotateCheckMs);
  timer.unref();

  return {
    info: (m) => {
      write('info', m);
    },
    success: (m) => {
      write('success', m);
    },
    print: (m) => {
      write('print', m);
    },
    warn: (m) => {
      write('warn', m);
    },
    error: (m, err) => {
      write('error', err === undefined ? m : `${m}: ${errorMessage(err)}`, err);
    },
    onEntry(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async readHistory(limit = 100, maxBytes = 256 * 1024) {
      await flush();
      const current = await readTailLines(file, maxBytes);
      // Tepat setelah rotasi file aktif bisa masih kosong: lengkapi dari cadangan terbaru.
      const lines = current.length >= limit ? current : [...(await readTailLines(`${file}.1`, maxBytes)), ...current];
      return lines.slice(-limit).map(toEntry);
    },
    async close() {
      clearInterval(timer);
      listeners.clear();
      await readyPromise;
      await new Promise<void>((resolve) => {
        dest.once('close', () => {
          resolve();
        });
        dest.end();
      });
    },
  };
}
