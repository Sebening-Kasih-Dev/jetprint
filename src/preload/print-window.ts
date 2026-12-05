import { contextBridge } from 'electron';

// Preload window cetak tersembunyi. Banyak template web memanggil window.print() saat dimuat;
// di Electron itu membuka dialog cetak (atau menggantung di window tersembunyi). JetPrint sendiri
// yang mencetak, jadi print/close dari dokumen dinetralkan sebelum skrip halaman berjalan.
contextBridge.executeInMainWorld({
  func: () => {
    const w = globalThis as unknown as { print: () => void; close: () => void };
    w.print = () => undefined;
    w.close = () => undefined;
  },
});
