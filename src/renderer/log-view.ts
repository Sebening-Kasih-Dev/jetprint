import type { AppStatus } from '../shared/ipc-contract.js';
import type { LogEntry, LogLevel } from '../shared/log.js';

/** Batas baris di panel Aktivitas; baris terlama dibuang supaya DOM tidak tumbuh tanpa batas. */
export const MAX_LOG_LINES = 500;

const LEVEL_ICON: Record<LogLevel, string> = {
  success: 'icon-[tabler--circle-check-filled] text-[#0f7b0f]',
  print: 'icon-[tabler--circle-check-filled] text-[#0f7b0f]',
  error: 'icon-[tabler--circle-x-filled] text-[#c42b1c]',
  warn: 'icon-[tabler--alert-triangle-filled] text-[#9d5d00]',
  info: 'icon-[tabler--point-filled] text-[#a0a0a0]',
};

const pad = (n: number) => String(n).padStart(2, '0');

/** `HH:MM` waktu lokal, atau '' bila waktu tidak diketahui. */
export function clockTime(iso: string): string {
  const d = new Date(iso);
  return iso === '' || Number.isNaN(d.getTime()) ? '' : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function span(className: string, text = ''): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

/** Tambah baris di paling atas (terbaru di atas). Hanya `textContent`: isi log tidak pernah ditafsirkan sebagai HTML. */
export function appendLog(container: HTMLElement, e: LogEntry): void {
  const li = document.createElement('li');
  li.className = 'flex items-center gap-2.5 h-8 px-1 text-[12.5px] text-[#3b3b3b]';
  const message = span('truncate', e.message);
  message.title = e.message;
  li.append(
    span(`${LEVEL_ICON[e.level]} size-3.5 shrink-0`),
    message,
    span('ms-auto shrink-0 text-[12px] text-win-muted tabular-nums', clockTime(e.time)),
  );
  container.prepend(li);
  while (container.childElementCount > MAX_LOG_LINES) container.lastElementChild?.remove();
}

export type HeroState = 'ready' | 'busy' | 'error' | 'offline';

/** Urutan prioritas: server mati > sedang mencetak > cetakan terakhir gagal > siap. */
export function heroStateOf(s: AppStatus): HeroState {
  if (s.server.state === 'error') return 'offline';
  if (s.printing) return 'busy';
  if (s.lastJob && !s.lastJob.ok) return 'error';
  return 'ready';
}

/** Teks untuk ditempel di tiket bantuan. */
export function formatErrorReport(i: { entry: LogEntry | undefined; version: string; locationName: string; now: Date }): string {
  return [
    'Laporan error JetPrint',
    `Versi: ${i.version}`,
    `Lokasi: ${i.locationName.trim() === '' ? '-' : i.locationName}`,
    `Disalin: ${i.now.toISOString()}`,
    i.entry ? `Error terakhir (${i.entry.time || 'waktu tidak diketahui'}): ${i.entry.message}` : 'Tidak ada error tercatat',
  ].join('\n');
}
