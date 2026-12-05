import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, postHtml, test, windowCount } from '../e2e/fixtures';

const MiB = 1024 * 1024;
const TOTAL = 500;
const CONCURRENCY = 10;
const WARMUP = 20;

/** Satu dokumen mirip label/kwitansi: CSS inline dan gambar data URI. */
const doc = (i: number) => `<!DOCTYPE html><html><head><style>body{font:12px sans-serif}td{padding:2px}</style></head>
<body><h1>Kwitansi #${String(i)}</h1><img src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==">
<table>${'<tr><td>Item</td><td>Rp 10.000</td></tr>'.repeat(20)}</table></body></html>`;

async function sendMany(from: number, count: number): Promise<number[]> {
  const statuses: number[] = [];
  let next = from;
  const end = from + count;
  async function worker(): Promise<void> {
    while (next < end) {
      const i = next++;
      const res = await postHtml(doc(i));
      await res.arrayBuffer();
      statuses.push(res.status);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return statuses;
}

async function dirSize(dir: string): Promise<number> {
  let total = 0;
  for (const f of await readdir(dir)) total += (await stat(join(dir, f))).size;
  return total;
}

test('500 prints from tray keep windows, temp files, heap, memory, event loop and disk bounded', async ({ launchApp }) => {
  const { app, userData } = await launchApp({
    electronArgs: ['--js-flags=--expose-gc'],
    config: { activePrinter: 'PRINTER_LABEL' },
  });

  const heapAfterGc = () =>
    app.evaluate(() => {
      const g = globalThis as { gc?: () => void };
      if (!g.gc) throw new Error('gc tidak tersedia (--expose-gc)');
      g.gc();
      g.gc();
      return process.memoryUsage().heapUsed;
    });
  const tempDir = await app.evaluate(() => (globalThis as unknown as { __jetprintTest: { tempDir: string } }).__jetprintTest.tempDir);

  const trayWorkingSet = () =>
    app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().reduce((sum, m) => sum + m.memory.workingSetSize, 0) * 1024);
  const idle = () => new Promise((r) => setTimeout(r, 10_000));

  // Pemakaian nyata di booth: dashboard ditutup ke tray, cetak berjalan di latar belakang.
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close();
  });
  await expect.poll(() => windowCount(app)).toBe(0);

  // Pemanasan: session cetak, cache modul, dsb. dibuat sekali dan bukan kebocoran.
  expect(await sendMany(0, WARMUP)).toEqual(Array<number>(WARMUP).fill(200));
  await idle();
  const trayBaseline = await trayWorkingSet();
  const baselineHeap = await heapAfterGc();
  await app.evaluate(() => {
    (globalThis as unknown as { __jetprintTest: { eventLoopDelay: { reset(): void } } }).__jetprintTest.eventLoopDelay.reset();
  });

  const started = Date.now();
  const statuses = await sendMany(WARMUP, TOTAL);
  const seconds = (Date.now() - started) / 1000;

  const p99Ms = await app.evaluate(
    () =>
      (globalThis as unknown as { __jetprintTest: { eventLoopDelay: { percentile(p: number): number } } }).__jetprintTest.eventLoopDelay.percentile(
        99,
      ) / 1e6,
  );
  const heapGrowth = (await heapAfterGc()) - baselineHeap;

  expect(statuses.filter((s) => s !== 200)).toEqual([]);
  expect(statuses).toHaveLength(TOTAL);
  await expect.poll(() => windowCount(app)).toBe(0); // setiap window cetak dihancurkan
  expect(await readdir(tempDir)).toEqual([]);
  expect(heapGrowth).toBeLessThan(10 * MiB);
  expect(p99Ms).toBeLessThan(50);

  await idle();
  const trayAfter = await trayWorkingSet();
  // Pertumbuhan memori proses (semua platform). Angka absolut hanya bermakna untuk working set
  // Windows; resident size macOS ikut menghitung halaman framework bersama (~290 MiB tanpa cetak).
  expect(trayAfter - trayBaseline).toBeLessThan(64 * MiB);
  if (process.platform === 'win32') expect(trayAfter).toBeLessThan(200 * MiB);

  const logBytes = await dirSize(join(userData, 'logs'));
  expect(logBytes).toBeLessThanOrEqual(20 * MiB);

  console.log(
    `[soak] ${String(TOTAL)} cetak dalam ${seconds.toFixed(1)} s · heap +${(heapGrowth / MiB).toFixed(2)} MiB · ` +
      `p99 event loop ${p99Ms.toFixed(1)} ms · tray ${(trayBaseline / MiB).toFixed(0)} → ${(trayAfter / MiB).toFixed(0)} MiB · log ${(logBytes / 1024).toFixed(0)} KiB`,
  );
});
