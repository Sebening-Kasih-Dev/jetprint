import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { type Server, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createHttpApp, startHttpServer } from '../../src/main/http/server';
import type { Logger } from '../../src/main/logging/logger';
import { PrintTimeoutError, QueueFullError } from '../../src/main/print/errors';
import type { PrintJob, PrinterInfo } from '../../src/main/print/print-driver';
import { DEFAULT_SETTINGS, type Settings } from '../../src/shared/settings';

const MiB = 1024 * 1024;

function fakeLogger() {
  return {
    info: vi.fn(),
    success: vi.fn(),
    print: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    onEntry: vi.fn(() => () => undefined),
    readHistory: vi.fn(() => Promise.resolve([])),
    close: vi.fn(() => Promise.resolve()),
  } satisfies Logger;
}

interface Recorded {
  job: PrintJob;
  content: string;
}

let tempDir: string;
let settings: Settings;
let printers: PrinterInfo[];
let log: ReturnType<typeof fakeLogger>;
let recorded: Recorded[];
let enqueueImpl: (job: PrintJob) => Promise<void>;

function app(maxBodyBytes?: number) {
  return createHttpApp({
    getSettings: () => settings,
    tempDir,
    log,
    queue: {
      enqueue: async (job) => {
        recorded.push({ job, content: await readFile(fileURLToPath(job.fileUrl), 'utf8') });
        await enqueueImpl(job);
      },
    },
    listPrinters: () => Promise.resolve(printers),
    ...(maxBodyBytes === undefined ? {} : { maxBodyBytes }),
  });
}

function postHtml(body: string, headers: Record<string, string> = {}, path = '/print') {
  const req = request(app()).post(path).set('Content-Type', 'text/html');
  for (const [k, v] of Object.entries(headers)) req.set(k, v);
  return req.send(body);
}

const allLogText = () =>
  Object.values(log)
    .flatMap((fn) => fn.mock.calls)
    .map((args) => JSON.stringify(args, (_k, v: unknown) => (v instanceof Error ? v.message : v)))
    .join('\n');

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'jetprint-http-'));
  settings = { ...DEFAULT_SETTINGS, activePrinter: 'A' };
  printers = [
    { name: 'A', isDefault: true },
    { name: 'FILE', isDefault: false },
    { name: 'P', isDefault: false },
  ];
  log = fakeLogger();
  recorded = [];
  enqueueImpl = () => Promise.resolve();
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(tempDir, { recursive: true, force: true });
});

describe('createHttpApp', () => {
  test('GET /status returns online', async () => {
    const res = await request(app()).get('/status');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'online', service: 'JetPrint' });
  });

  test('OPTIONS preflight returns CORS + PNA headers incl X-Printer', async () => {
    const res = await request(app())
      .options('/print')
      .set('Origin', 'https://webapp.example')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Private-Network', 'true');
    expect([200, 204]).toContain(res.status);
    expect(res.headers['access-control-allow-origin']).toBe('*');
    const allowed = String(res.headers['access-control-allow-headers']).toLowerCase();
    expect(allowed).toContain('x-printer');
    expect(allowed).toContain('x-filename');
    expect(allowed).toContain('authorization');
    expect(res.headers['access-control-allow-private-network']).toBe('true');
  });

  test('no token configured: prints without Authorization', async () => {
    const res = await postHtml('<h1>hai</h1>');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true });
    expect(recorded).toHaveLength(1);
  });

  test('token configured: 401 without/with wrong token and writes no file', async () => {
    settings.secretToken = 'example-token-1234';
    const cases = [
      postHtml('<h1>x</h1>'),
      postHtml('<h1>x</h1>', { Authorization: 'Bearer salah' }),
      request(app()).post('/print').attach('file', Buffer.from('<h1>x</h1>'), 'a_P.html'),
      request(app()).post('/print').set('Authorization', 'Bearer salah').attach('file', Buffer.from('<h1>x</h1>'), 'a_P.html'),
    ];
    for (const res of await Promise.all(cases)) {
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({ success: false });
      expect(typeof (res.body as { error?: unknown }).error).toBe('string');
    }
    expect(recorded).toEqual([]);
    expect(await readdir(tempDir)).toEqual([]);

    const ok = await postHtml('<h1>x</h1>', { Authorization: 'Bearer example-token-1234' });
    expect(ok.status).toBe(200);
  });

  test('text/html body prints and temp file is removed afterwards', async () => {
    const res = await postHtml('<h1>teks</h1>');
    expect(res.status).toBe(200);
    expect(recorded[0]?.content).toBe('<h1>teks</h1>');
    expect(recorded[0]?.job.printer).toBe('A');
    expect(await readdir(tempDir)).toEqual([]);
  });

  test('multipart upload prints and temp file is removed afterwards', async () => {
    const res = await request(app()).post('/print').attach('file', Buffer.from('<h1>berkas</h1>'), 'nota_P.html');
    expect(res.status).toBe(200);
    expect(recorded[0]?.content).toBe('<h1>berkas</h1>');
    expect(recorded[0]?.job.printer).toBe('P');
    expect(await readdir(tempDir)).toEqual([]);
  });

  test('printer from filename beats query and header', async () => {
    const res = await postHtml('<p>x</p>', { 'X-Filename': 'a_FILE.html', 'X-Printer': 'H' }, '/print?printer=Q');
    expect(res.status).toBe(200);
    expect(recorded[0]?.job.printer).toBe('FILE');
  });

  test('printer from query beats header, header beats active printer', async () => {
    printers.push({ name: 'Q', isDefault: false }, { name: 'H', isDefault: false });
    await postHtml('<p>x</p>', { 'X-Printer': 'H' }, '/print?printer=Q');
    await postHtml('<p>x</p>', { 'X-Printer': 'H' });
    expect(recorded.map((r) => r.job.printer)).toEqual(['Q', 'H']);
  });

  test('filename from Content-Disposition is used for raw bodies', async () => {
    const res = await postHtml('<p>x</p>', { 'Content-Disposition': 'attachment; filename="k_P.html"' });
    expect(res.status).toBe(200);
    expect(recorded[0]?.job.printer).toBe('P');
  });

  test('temp file name is a uuid, not the client filename', async () => {
    const res = await postHtml('<p>x</p>', { 'X-Filename': '../../evil_P.html' });
    expect(res.status).toBe(200);
    const path = fileURLToPath(recorded[0]?.job.fileUrl ?? '');
    expect(basename(path)).toMatch(/^[0-9a-f-]{36}\.html$/);
    expect(dirname(path)).toBe(tempDir);
    expect(recorded[0]?.job.printer).toBe('P');

    await request(app()).post('/print').attach('file', Buffer.from('<p>y</p>'), '../../evil_P.html');
    const uploaded = fileURLToPath(recorded[1]?.job.fileUrl ?? '');
    expect(basename(uploaded)).toMatch(/^[0-9a-f-]{36}\.html$/);
    expect(dirname(uploaded)).toBe(tempDir);
  });

  test('concurrent requests with same filename both print own content', async () => {
    enqueueImpl = () => sleep(30);
    const [a, b] = await Promise.all([
      postHtml('satu', { 'X-Filename': 'a_P.html' }),
      request(app()).post('/print').attach('file', Buffer.from('dua'), 'a_P.html'),
    ]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(recorded.map((r) => r.content).sort()).toEqual(['dua', 'satu']);
    expect(new Set(recorded.map((r) => r.job.fileUrl)).size).toBe(2);
    expect(await readdir(tempDir)).toEqual([]);
  });

  test('empty body returns 400', async () => {
    for (const res of [
      await postHtml(''),
      await postHtml('   \n'),
      await request(app()).post('/print'),
      await request(app()).post('/print').attach('file', Buffer.alloc(0), 'a_P.html'),
    ]) {
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ success: false });
    }
    expect(recorded).toEqual([]);
    expect(await readdir(tempDir)).toEqual([]);
  });

  test('body over 10 MiB returns 413 (text and multipart)', async () => {
    const big = 'x'.repeat(10 * MiB + 1);
    const text = await postHtml(big);
    expect(text.status).toBe(413);
    expect(text.body).toMatchObject({ success: false });

    const multi = await request(app()).post('/print').attach('file', Buffer.from(big), 'a_P.html');
    expect(multi.status).toBe(413);
    expect(multi.body).toMatchObject({ success: false });
    expect(recorded).toEqual([]);
    expect(await readdir(tempDir)).toEqual([]);
  });

  test('body exactly at the limit is accepted', async () => {
    const res = await request(app(1024)).post('/print').set('Content-Type', 'text/html').send('x'.repeat(1024));
    expect(res.status).toBe(200);
  });

  test('unknown printer returns 422', async () => {
    printers = [{ name: 'A', isDefault: true }];
    const res = await postHtml('<p>x</p>', { 'X-Printer': 'B' });
    expect(res.status).toBe(422);
    expect((res.body as { error: string }).error).toContain('"B"');
    expect(recorded).toEqual([]);
    expect(await readdir(tempDir)).toEqual([]);
  });

  test('no printer resolvable returns 422', async () => {
    settings.activePrinter = '';
    const res = await postHtml('<p>x</p>');
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ success: false });
    expect(recorded).toEqual([]);
  });

  test('maps queue errors to status codes', async () => {
    enqueueImpl = () => Promise.reject(new QueueFullError());
    const full = await postHtml('<p>x</p>');
    expect(full.status).toBe(503);
    expect(full.headers['retry-after']).toBe('5');
    expect(full.body).toEqual({ success: false, error: new QueueFullError().message });

    enqueueImpl = () => Promise.reject(new PrintTimeoutError());
    expect((await postHtml('<p>x</p>')).status).toBe(504);

    enqueueImpl = () => Promise.reject(new Error('x'));
    const other = await postHtml('<p>x</p>');
    expect(other.status).toBe(500);
    expect(other.body).toEqual({ success: false, error: 'x' });
  });

  test('temp file removed even when enqueue rejects', async () => {
    enqueueImpl = () => Promise.reject(new Error('printer offline'));
    await postHtml('<p>x</p>');
    await request(app()).post('/print').attach('file', Buffer.from('<p>y</p>'), 'a_P.html');
    expect(recorded).toHaveLength(2);
    expect(await readdir(tempDir)).toEqual([]);
  });

  test('successful and failed prints are logged', async () => {
    await postHtml('<p>x</p>');
    expect(log.print).toHaveBeenCalledTimes(1);
    expect(log.print.mock.calls[0]?.[0]).toContain('A');
    enqueueImpl = () => Promise.reject(new Error('printer offline'));
    await postHtml('<p>x</p>');
    expect(log.error).toHaveBeenCalledTimes(1);
  });

  test('GET /status is not logged', async () => {
    await request(app()).get('/status');
    await request(app()).options('/print');
    expect(log.info).not.toHaveBeenCalled();
    expect(log.print).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  test('repeated 401 logs at most once per 60s with suppressed count', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    settings.secretToken = 'example-token-1234';
    const server = app();
    const unauthorized = () => request(server).post('/print').set('Content-Type', 'text/html').send('<p>x</p>');
    for (let i = 0; i < 5; i++) expect((await unauthorized()).status).toBe(401);
    expect(log.warn).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 60_001);
    await unauthorized();
    expect(log.warn).toHaveBeenCalledTimes(2);
    expect(log.warn.mock.calls[1]?.[0]).toContain('4 permintaan lain');
  });

  test('HTML content never appears in logs', async () => {
    await postHtml('<p>RAHASIA-123</p>');
    await request(app()).post('/print').attach('file', Buffer.from('<p>RAHASIA-123</p>'), 'a_P.html');
    enqueueImpl = () => Promise.reject(new Error('gagal'));
    await postHtml('<p>RAHASIA-123</p>');
    settings.secretToken = 'example-token-1234';
    await postHtml('<p>RAHASIA-123</p>');
    expect(allLogText()).not.toContain('RAHASIA-123');
  });

  test('unknown route returns JSON 404', async () => {
    const res = await request(app()).get('/tidak-ada');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ success: false });
  });
});

describe('startHttpServer', () => {
  function listenNet(port: number): Promise<Server> {
    return new Promise((resolve, reject) => {
      const s = createServer();
      s.once('error', reject);
      s.listen(port, '127.0.0.1', () => {
        resolve(s);
      });
    });
  }
  const closeNet = (s: Server) =>
    new Promise<void>((resolve) => {
      s.close(() => {
        resolve();
      });
    });
  const portOf = (s: Server) => {
    const addr = s.address();
    if (addr === null || typeof addr === 'string') throw new Error('no port');
    return addr.port;
  };

  test('serves /status on 127.0.0.1 and closes cleanly', async () => {
    const probe = await listenNet(0);
    const port = portOf(probe);
    await closeNet(probe);

    const handle = await startHttpServer(app(), port, log);
    const res = await fetch(`http://127.0.0.1:${port}/status`);
    expect(await res.json()).toEqual({ status: 'online', service: 'JetPrint' });
    await handle.close();
    await expect(fetch(`http://127.0.0.1:${port}/status`)).rejects.toThrow();
  });

  test('startHttpServer rejects with EADDRINUSE on occupied port', async () => {
    const occupied = await listenNet(0);
    try {
      await expect(startHttpServer(app(), portOf(occupied), log)).rejects.toMatchObject({ code: 'EADDRINUSE' });
    } finally {
      await closeNet(occupied);
    }
  });
});
