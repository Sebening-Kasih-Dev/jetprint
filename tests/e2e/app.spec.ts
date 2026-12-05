import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { type Server, createServer } from 'node:net';
import { join } from 'node:path';
import electronPath from 'electron';
import { BASE_URL, REPO, expect, launchEnv, need, postHtml, test, waitForServer, windowCount } from './fixtures';

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      resolve(typeof addr === 'object' && addr ? addr.port : port);
    });
  });
}
const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });

const tile = (name: string) => `#printers button:has-text("${name}")`;

test('dashboard lists test printers', async ({ launchApp }) => {
  const window = need((await launchApp()).window);
  await expect(window.locator(tile('PRINTER_LABEL'))).toBeVisible();
  await expect(window.locator(tile('PRINTER_KWITANSI'))).toBeVisible();
  await expect(window.locator('#heroTitle')).toHaveText('Siap mencetak');
});

test('active printer persists across restart', async ({ launchApp }) => {
  const first = await launchApp();
  await need(first.window).click(tile('PRINTER_KWITANSI'));
  await expect(need(first.window).locator(tile('PRINTER_KWITANSI'))).toHaveAttribute('aria-checked', 'true');
  await first.app.close();

  const second = await launchApp({ userData: first.userData });
  await expect(need(second.window).locator(tile('PRINTER_KWITANSI'))).toHaveAttribute('aria-checked', 'true');
  await expect(need(second.window).locator(tile('PRINTER_LABEL'))).toHaveAttribute('aria-checked', 'false');
});

test('settings save persists and token warning toggles', async ({ launchApp }) => {
  const { window: w, userData } = await launchApp();
  const window = need(w);
  await expect(window.locator('#tokenBar')).toBeVisible();
  await window.click('#btnSettings');
  await window.fill('#cfgToken', 'e2e-token-123456');
  await window.fill('#cfgLocation', 'Loket Uji');
  await window.click('#btnSaveSettings');
  await expect(window.locator('#tokenBar')).toBeHidden();
  await expect(window.locator('#tokenStatus')).toHaveText('Token: diatur');
  await expect(window.locator('#locationText')).toHaveText('Loket Uji');
  const saved = JSON.parse(await readFile(join(userData, 'config.json'), 'utf8')) as Record<string, unknown>;
  expect(saved).toMatchObject({ secretToken: 'e2e-token-123456', locationName: 'Loket Uji' });
});

test('test print asks confirmation naming the printer, then reaches driver', async ({ launchApp }) => {
  const { window: w, printed } = await launchApp({ config: { activePrinter: 'PRINTER_LABEL' } });
  const window = need(w);
  await window.click('#btnTestPrint');
  // Tunggu animasi buka selesai; overlay mengabaikan tombol tutup selama animasi.
  await expect(window.locator('#test-modal')).toHaveClass(/\bopened\b/);
  await expect(window.locator('#testPrinterName')).toHaveText('PRINTER_LABEL');
  await window.click('#test-modal button:has-text("Batal")');
  await expect(window.locator('#test-modal')).toBeHidden();
  expect(await printed()).toEqual([]);

  await window.click('#btnTestPrint');
  await expect(window.locator('#test-modal')).toHaveClass(/\bopened\b/);
  await window.click('#btnConfirmTest');
  await expect(window.locator('#activity')).toContainText('Test print dikirim ke "PRINTER_LABEL"');
  const jobs = await printed();
  expect(jobs).toHaveLength(1);
  expect(jobs[0]?.printer).toBe('PRINTER_LABEL');
});

test('closing to tray destroys dashboard but server keeps printing', async ({ launchApp }) => {
  const { app, printed } = await launchApp({ config: { activePrinter: 'PRINTER_LABEL' } });
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close();
  });
  await expect.poll(() => windowCount(app)).toBe(0);

  const res = await postHtml('<p>dari tray</p>', { 'X-Filename': 'nota_PRINTER_KWITANSI.html' });
  expect(res.status).toBe(200);
  expect((await printed()).map((j) => j.printer)).toEqual(['PRINTER_KWITANSI']);

  // Sama dengan klik "Tampilkan JetPrint" di tray: window baru dibuat.
  const reopened = app.waitForEvent('window');
  await app.evaluate(({ app: electronApp }) => {
    electronApp.emit('second-instance');
  });
  const window = await reopened;
  await expect(window.locator('#activity')).toContainText('Dicetak ke "PRINTER_KWITANSI"');
  await expect(window.locator('#lastPrint')).toContainText('PRINTER_KWITANSI');
});

test('POST /print with token reaches driver; wrong token 401', async ({ launchApp }) => {
  const { printed } = await launchApp({ config: { activePrinter: 'PRINTER_LABEL', secretToken: 'e2e-token-123456' } });
  const denied = await postHtml('<p>x</p>', { Authorization: 'Bearer salah' });
  expect(denied.status).toBe(401);
  expect(await denied.json()).toMatchObject({ success: false });
  expect(await printed()).toEqual([]);

  const ok = await postHtml('<p>x</p>', { Authorization: 'Bearer e2e-token-123456' });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ success: true, message: 'Dicetak ke PRINTER_LABEL' });
  expect(await printed()).toHaveLength(1);
});

test('unreachable image times out with 504 and leaves no window', async ({ launchApp }) => {
  // Server yang menerima koneksi tapi tidak pernah membalas: gambar tidak pernah selesai dimuat.
  const sockets = new Set<import('node:net').Socket>();
  const blackhole = createServer((s) => sockets.add(s));
  const port = await listen(blackhole, 0);
  try {
    const { app, window, printed } = await launchApp({
      env: { JETPRINT_PRINT_TIMEOUT_MS: '3000' },
      config: { activePrinter: 'PRINTER_LABEL' },
    });
    const started = Date.now();
    const res = await postHtml(`<img src="http://127.0.0.1:${String(port)}/x.png">`);
    expect(res.status).toBe(504);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(await printed()).toEqual([]);
    expect(await windowCount(app)).toBe(1); // hanya dashboard; window cetak sudah dihancurkan
    await expect(need(window).locator('#heroTitle')).toHaveText('Cetakan terakhir gagal');

    // Antrean tetap jalan setelah timeout.
    expect((await postHtml('<p>berikutnya</p>')).status).toBe(200);
  } finally {
    for (const s of sockets) s.destroy();
    await close(blackhole);
  }
});

test('update banner shows fake version', async ({ launchApp }) => {
  const window = need((await launchApp({ env: { JETPRINT_FAKE_UPDATE: '2099.1.0' } })).window);
  await expect(window.locator('#updateBar')).toBeVisible();
  await expect(window.locator('#updateBar')).toContainText('Versi 2099.1.0');
});

test('second instance does not start a second process', async ({ launchApp }) => {
  const first = await launchApp();
  const second = spawn(electronPath as unknown as string, [REPO], { cwd: first.userData, env: launchEnv(first.userData), stdio: 'ignore' });
  const code = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      second.kill();
      reject(new Error('instance kedua tidak keluar'));
    }, 20_000);
    second.once('exit', (c) => {
      clearTimeout(timer);
      resolve(c);
    });
  });
  expect(code).toBe(0);
  expect((await fetch(`${BASE_URL}/status`)).status).toBe(200);
  expect(await windowCount(first.app)).toBe(1);
});

test('starts hidden with --hidden but server is up', async ({ launchApp }) => {
  const { app } = await launchApp({ args: ['--hidden'], waitForWindow: false });
  await waitForServer();
  expect(await windowCount(app)).toBe(0);
});

test('port 8686 occupied: app starts and logs port error', async ({ launchApp }) => {
  const blocker = createServer();
  await listen(blocker, 8686);
  try {
    const { app, window, userData } = await launchApp();
    await expect(need(window).locator('#heroTitle')).toHaveText('Tidak menerima perintah');
    await expect(need(window).locator('#heroSub')).toContainText('Port 8686');
    await expect(need(window).locator('#serverText')).toHaveText('Server mati');
    await app.close(); // log ditulis lewat buffer; tutup supaya ter-flush
    expect(await readFile(join(userData, 'logs', 'app.log'), 'utf8')).toContain('Port 8686');
  } finally {
    await close(blocker);
  }
});

test('minimizeToTray off: hidden start keeps serving after print windows close', async ({ launchApp }) => {
  const { app, printed } = await launchApp({
    args: ['--hidden'],
    waitForWindow: false,
    config: { activePrinter: 'PRINTER_LABEL', minimizeToTray: false },
  });
  await waitForServer();
  expect((await postHtml('<p>satu</p>')).status).toBe(200);
  expect((await postHtml('<p>dua</p>')).status).toBe(200);
  expect(await printed()).toHaveLength(2);
  expect(await windowCount(app)).toBe(0);
  expect((await fetch(`${BASE_URL}/status`)).status).toBe(200);
});

test('minimizeToTray off: closing the dashboard quits the app', async ({ launchApp }) => {
  const { app } = await launchApp({ config: { minimizeToTray: false } });
  const exited = new Promise<void>((resolve) => {
    app.process().once('exit', () => {
      resolve();
    });
  });
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.close();
  });
  await exited;
});

test('documents calling window.open or window.print still print and leave no windows', async ({ launchApp }) => {
  const { app, printed } = await launchApp({
    env: { JETPRINT_PRINT_TIMEOUT_MS: '5000' },
    config: { activePrinter: 'PRINTER_LABEL' },
  });
  const popup = await postHtml(`<p>x</p><script>window.open('data:text/html,<p>popup</p>', '_blank', 'width=300')</script>`);
  expect(popup.status).toBe(200);
  // Template web sering memanggil window.print() saat dimuat; itu tidak boleh membuka dialog atau menggantung.
  const selfPrint = await postHtml('<p>kwitansi</p><script>window.print(); window.close();</script>');
  expect(selfPrint.status).toBe(200);
  expect(await printed()).toHaveLength(2);
  await expect.poll(() => windowCount(app)).toBe(1);
});
