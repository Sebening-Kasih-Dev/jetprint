import { BrowserWindow, shell } from 'electron';

const ALLOWED_EXTERNAL = /^https:\/\/github\.com\/Sebening-Kasih-Dev\/jetprint(\/|$)/;

/**
 * Membuat window dashboard. Siklus hidupnya diatur `index.ts`: saat ditutup, window
 * dihancurkan (bukan disembunyikan) dan aplikasi tetap berjalan di tray.
 */
export function createMainWindow(o: { preload: string; html: string }): BrowserWindow {
  const win = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 760,
    minHeight: 560,
    title: 'JetPrint',
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#f3f3f3',
    webPreferences: {
      preload: o.preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  win.removeMenu();
  win.once('ready-to-show', () => {
    win.show();
  });

  // Dashboard tidak pernah berpindah halaman atau membuka window baru.
  win.webContents.on('will-navigate', (e) => {
    e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (ALLOWED_EXTERNAL.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  void win.loadFile(o.html).catch((err: unknown) => {
    console.error('[JetPrint] Gagal memuat dashboard:', err);
  });
  return win;
}
