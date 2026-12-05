/**
 * Mengambil nama printer dari nama file berpola `{apa saja}_{NAMA_PRINTER}.html`.
 * Path (`/` atau `\`) dan ekstensi terakhir diabaikan.
 */
export function extractPrinterFromFilename(name: string | undefined): string | undefined {
  if (!name) return undefined;
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const underscore = stem.indexOf('_');
  if (underscore === -1) return undefined;
  const printer = stem.slice(underscore + 1).trim();
  return printer === '' ? undefined : printer;
}

function present(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** Urutan: nama file, lalu `?printer=`, lalu header `X-Printer`, lalu printer cadangan. */
export function resolvePrinter(i: { filename?: string; query?: string; header?: string; active: string }): string | undefined {
  return extractPrinterFromFilename(i.filename) ?? present(i.query) ?? present(i.header) ?? present(i.active);
}
