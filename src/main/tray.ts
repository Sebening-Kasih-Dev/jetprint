import { Menu, Tray, nativeImage } from 'electron';

// Titik hijau 16×16; diganti ikon aplikasi saat aset ikon tersedia.
const ICON =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAABGdBTUEAALGPC/xhBQAAACBjSFJNAAB6JgAAgIQAAPoAAACA6AAAdTAAAOpgAAA6mAAAF3CculE8AAAAnElEQVQ4T2NgwAH+g5glD0gB8SGmAE2ABBDvA2I5IAZpACRAfBiIDwAxSAMgAeJnQDwZiEEaAAlQfiUQPwFiwgbAY341ED8D4iNQDcDwP1B9AxD/B2IQDRL//x+oPhGIWcEaZED1fUDMDNYADWj4HKh+GBCzhjRAAxp+Bap/DMRsoAaA4X+g+sdAzAZqAAj8B6r/CMRsoAYAhDozg0P7494AAAAASUVORK5CYII=';

export function createTray(o: { onShow(): void; onQuit(): void }): Tray {
  const show = () => {
    o.onShow();
  };
  const tray = new Tray(nativeImage.createFromDataURL(ICON));
  tray.setToolTip('JetPrint');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Tampilkan JetPrint', click: show },
      { type: 'separator' },
      {
        label: 'Keluar',
        click: () => {
          o.onQuit();
        },
      },
    ]),
  );
  tray.on('click', show);
  tray.on('double-click', show);
  return tray;
}
