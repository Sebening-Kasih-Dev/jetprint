import type { PrinterInfo } from '../../shared/ipc-contract';

export type { PrinterInfo };

export interface PrintJob {
  fileUrl: string;
  printer: string;
}

export interface PrintDriver {
  /** `fresh` melewati cache, misalnya saat pengguna menekan "Muat ulang". */
  listPrinters(o?: { fresh?: boolean }): Promise<PrinterInfo[]>;
  /** Harus berhenti dan membersihkan resource saat `signal` di-abort. */
  print(job: PrintJob, signal: AbortSignal): Promise<void>;
}
