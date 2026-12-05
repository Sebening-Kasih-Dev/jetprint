import { HttpError } from './errors';
import type { PrinterInfo } from './print-driver';

export interface PrinterCache {
  get(o?: { fresh?: boolean }): Promise<PrinterInfo[]>;
}

/**
 * Cache daftar printer dengan batas waktu. Spooler Windows yang macet tidak boleh membuat
 * setiap permintaan cetak menggantung: setelah `timeoutMs` dipakai daftar terakhir, atau 503.
 */
export function createPrinterCache(o: {
  fetch(signal: AbortSignal): Promise<PrinterInfo[]>;
  ttlMs: number;
  timeoutMs: number;
}): PrinterCache {
  let cache: { at: number; printers: PrinterInfo[] } | undefined;
  let inflight: Promise<PrinterInfo[]> | undefined;

  async function load(): Promise<PrinterInfo[]> {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new HttpError(503, 'Daftar printer tidak bisa dibaca (Print Spooler tidak merespons), coba lagi sebentar'));
      }, o.timeoutMs);
    });
    try {
      const printers = await Promise.race([o.fetch(controller.signal), timeout]);
      cache = { at: Date.now(), printers };
      return printers;
    } catch (err) {
      if (cache) return cache.printers;
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    get({ fresh = false } = {}) {
      if (!fresh && cache && Date.now() - cache.at < o.ttlMs) return Promise.resolve(cache.printers);
      inflight ??= load().finally(() => {
        inflight = undefined;
      });
      return inflight;
    },
  };
}
