import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import express, { type ErrorRequestHandler, type Express, type Request, type RequestHandler } from 'express';
import multer, { MulterError } from 'multer';
import type { Settings } from '../../shared/settings';
import type { Logger } from '../logging/logger';
import { HttpError, UnknownPrinterError } from '../print/errors';
import { resolvePrinter } from '../print/filename';
import type { PrintQueue } from '../print/print-queue';
import type { PrinterInfo } from '../print/print-driver';

export interface HttpDeps {
  getSettings(): Settings;
  tempDir: string;
  log: Logger;
  queue: Pick<PrintQueue, 'enqueue'>;
  listPrinters(): Promise<PrinterInfo[]>;
  /** Default 10 MiB. */
  maxBodyBytes?: number;
}

const UNAUTHORIZED_LOG_INTERVAL_MS = 60_000;
const RETRY_AFTER_SECONDS = '5';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Printer, X-Filename',
  'Access-Control-Allow-Private-Network': 'true',
  'Access-Control-Expose-Headers': 'Retry-After',
  'Access-Control-Max-Age': '600',
};

const digest = (s: string) => createHash('sha256').update(s).digest();

/** Perbandingan waktu-konstan; hash menyamakan panjang kedua sisi. */
function tokenMatches(header: string | undefined, token: string): boolean {
  const match = /^Bearer\s+(.+)$/i.exec(header ?? '');
  return match?.[1] !== undefined && timingSafeEqual(digest(match[1].trim()), digest(token));
}

function single(value: unknown): string | undefined {
  if (Array.isArray(value)) return single(value[0]);
  return typeof value === 'string' ? value : undefined;
}

function filenameFromDisposition(header: string | undefined): string | undefined {
  const match = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(header ?? '');
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function toHttpError(err: unknown, maxBodyBytes: number): HttpError {
  if (err instanceof HttpError) return err;
  const tooLarge = `Konten terlalu besar (maksimal ${String(Math.floor(maxBodyBytes / 1024 / 1024))} MB)`;
  if (err instanceof MulterError) {
    return err.code === 'LIMIT_FILE_SIZE' ? new HttpError(413, tooLarge) : new HttpError(400, 'Unggahan tidak valid');
  }
  const e = err as { type?: unknown; status?: unknown; expose?: unknown };
  if (e.type === 'entity.too.large') return new HttpError(413, tooLarge);
  // Error parser body (charset salah, request terputus, dsb.) adalah kesalahan klien.
  if (e.expose === true && typeof e.status === 'number' && e.status >= 400 && e.status < 500) {
    return new HttpError(e.status, 'Permintaan tidak valid');
  }
  return new HttpError(500, errorMessage(err) || 'Terjadi kesalahan');
}

export function createHttpApp(d: HttpDeps): Express {
  const maxBodyBytes = d.maxBodyBytes ?? 10 * 1024 * 1024;
  const ensureTempDir = () => mkdir(d.tempDir, { recursive: true });

  // 401 berulang (mis. token salah di satu booth) dicatat paling sering sekali per menit.
  let lastUnauthorizedLog = Number.NEGATIVE_INFINITY;
  let suppressedUnauthorized = 0;
  function logUnauthorized(): void {
    const now = Date.now();
    if (now - lastUnauthorizedLog < UNAUTHORIZED_LOG_INTERVAL_MS) {
      suppressedUnauthorized++;
      return;
    }
    const extra = suppressedUnauthorized > 0 ? ` (${String(suppressedUnauthorized)} permintaan lain ditolak sejak peringatan terakhir)` : '';
    d.log.warn(`Permintaan cetak ditolak: token tidak valid${extra}`);
    lastUnauthorizedLog = now;
    suppressedUnauthorized = 0;
  }

  const cors: RequestHandler = (req, res, next) => {
    res.set(CORS_HEADERS);
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  };

  // Dijalankan sebelum multer: permintaan tanpa token tidak pernah menyentuh disk.
  const auth: RequestHandler = (req, _res, next) => {
    const token = d.getSettings().secretToken;
    if (token === '' || tokenMatches(req.get('authorization'), token)) {
      next();
      return;
    }
    logUnauthorized();
    next(new HttpError(401, 'Token tidak valid'));
  };

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => {
        ensureTempDir().then(
          () => {
            cb(null, d.tempDir);
          },
          (err: unknown) => {
            cb(err as Error, d.tempDir);
          },
        );
      },
      // Nama file dari klien tidak pernah dipakai sebagai path.
      filename: (_req, _file, cb) => {
        cb(null, `${randomUUID()}.html`);
      },
    }),
    limits: { fileSize: maxBodyBytes, files: 1 },
  }).any();

  async function print(req: Request): Promise<string> {
    const uploaded = Array.isArray(req.files) ? req.files[0] : undefined;
    let tempPath = uploaded?.path;
    try {
      const html = uploaded ? undefined : typeof req.body === 'string' ? req.body : '';
      if (uploaded ? uploaded.size === 0 : html?.trim() === '') {
        throw new HttpError(400, 'Konten cetak kosong');
      }

      const filename =
        uploaded?.originalname ??
        single(req.query.filename) ??
        req.get('x-filename') ??
        filenameFromDisposition(req.get('content-disposition'));
      const printer = resolvePrinter({
        filename,
        query: single(req.query.printer),
        header: req.get('x-printer'),
        active: d.getSettings().activePrinter,
      });
      if (printer === undefined) {
        throw new HttpError(422, 'Printer belum dipilih. Pilih printer cadangan di dashboard JetPrint');
      }
      const available = await d.listPrinters();
      if (!available.some((p) => p.name === printer)) throw new UnknownPrinterError(printer);

      if (html !== undefined) {
        await ensureTempDir();
        tempPath = join(d.tempDir, `${randomUUID()}.html`);
        await writeFile(tempPath, html, 'utf8');
      }
      if (tempPath === undefined) throw new Error('Berkas sementara tidak tersedia');
      await d.queue.enqueue({ fileUrl: pathToFileURL(tempPath).href, printer });
      return printer;
    } finally {
      if (tempPath !== undefined) await rm(tempPath, { force: true });
    }
  }

  // Express mengenali error handler dari jumlah parameternya (4).
  const onError: ErrorRequestHandler = (err: unknown, req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const httpError = toHttpError(err, maxBodyBytes);
    const status = httpError.statusCode;
    if (req.path === '/print' && status !== 401) {
      if (status >= 500) d.log.error('Gagal mencetak', httpError);
      else d.log.warn(`Permintaan cetak ditolak: ${httpError.message}`);
    }
    if (status === 503) res.set('Retry-After', RETRY_AFTER_SECONDS);
    res.status(status).json({ success: false, error: httpError.message });
  };

  const app = express();
  app.disable('x-powered-by');
  app.use(cors);
  app.get('/status', (_req, res) => {
    res.json({ status: 'online', service: 'JetPrint' });
  });
  app.post('/print', auth, express.text({ type: 'text/html', limit: maxBodyBytes }), upload, async (req, res) => {
    const printer = await print(req);
    d.log.print(`Dicetak ke "${printer}"`);
    res.json({ success: true, message: `Dicetak ke ${printer}` });
  });
  app.use((_req, res) => {
    res.status(404).json({ success: false, error: 'Tidak ditemukan' });
  });
  app.use(onError);
  return app;
}

function listen(app: Express, port: number, host: string): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer(app);
    server.requestTimeout = 30_000;
    server.headersTimeout = 10_000;
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    // Koneksi yang macet tidak boleh menahan aplikasi saat keluar.
    const force = setTimeout(() => {
      server.closeAllConnections();
    }, 2000);
    force.unref();
    server.close(() => {
      clearTimeout(force);
      resolve();
    });
    server.closeIdleConnections();
  });
}

/**
 * Listen di 127.0.0.1 (wajib) dan ::1 (opsional), supaya `localhost` jalan ke mana pun ia di-resolve.
 * Tidak pernah listen di antarmuka jaringan lain.
 */
export async function startHttpServer(
  app: Express,
  port: number,
  log: Pick<Logger, 'warn' | 'error'>,
): Promise<{ close(): Promise<void> }> {
  const servers = [await listen(app, port, '127.0.0.1')];
  try {
    servers.push(await listen(app, port, '::1'));
  } catch (err) {
    log.warn(`Tidak bisa listen di [::1]:${String(port)} (${errorMessage(err)}); hanya 127.0.0.1 yang aktif`);
  }
  for (const s of servers) {
    s.on('error', (err) => {
      log.error('Server HTTP error', err);
    });
  }
  return {
    async close() {
      await Promise.all(servers.map(closeServer));
    },
  };
}
