import type { AppInfo, AppStatus, PrinterInfo, RendererApi, UpdateStatus } from '../shared/ipc-contract.js';
import type { LogEntry } from '../shared/log.js';
import type { Settings } from '../shared/settings.js';
import { type HeroState, appendLog, clockTime, formatErrorReport, heroStateOf } from './log-view.js';

declare global {
  interface Window {
    api: RendererApi;
  }
}

const api = window.api;

function byId(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Elemen #${id} tidak ada`);
  return el;
}
function inputById(id: string): HTMLInputElement {
  const el = byId(id);
  if (!(el instanceof HTMLInputElement)) throw new Error(`#${id} bukan input`);
  return el;
}
function buttonById(id: string): HTMLButtonElement {
  const el = byId(id);
  if (!(el instanceof HTMLButtonElement)) throw new Error(`#${id} bukan tombol`);
  return el;
}
function onClick(id: string, handler: () => void | Promise<void>): void {
  byId(id).addEventListener('click', () => {
    void Promise.resolve(handler()).catch(showError);
  });
}

let info: AppInfo = { version: '', tokenConfigured: false };
let settings: Settings | undefined;
let printers: PrinterInfo[] = [];
let lastError: LogEntry | undefined;

// ---------- Toast ----------
let toastTimer: number | undefined;
function toast(text: string, kind: 'ok' | 'error' = 'ok'): void {
  const el = byId('toast');
  byId('toastIcon').className = `${kind === 'ok' ? 'icon-[tabler--check]' : 'icon-[tabler--alert-circle] text-[#ff99a4]'} size-4`;
  byId('toastText').textContent = text;
  el.classList.replace('hidden', 'flex');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(
    () => {
      el.classList.replace('flex', 'hidden');
    },
    kind === 'ok' ? 2000 : 5000,
  );
}

/** Pesan error IPC diawali "Error invoking remote method '…': Error: "; yang ditampilkan hanya pesannya. */
function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');
}
function showError(err: unknown): void {
  toast(errorText(err), 'error');
}

// ---------- Kartu cetak ----------
const HERO: Record<HeroState, { bg: string; dot: string; glyph: string; title: string; tint: string }> = {
  ready: { bg: 'bg-[#0f7b0f]', dot: 'bg-[#6ccb5f]', glyph: 'icon-[tabler--printer]', title: 'Siap mencetak', tint: 'from-[#e8f5e7]' },
  busy: {
    bg: 'bg-[#005fb8]',
    dot: 'bg-[#60cdff] animate-pulse',
    glyph: 'icon-[tabler--loader-2] animate-spin',
    title: 'Sedang mencetak…',
    tint: 'from-[#e6f0fa]',
  },
  error: { bg: 'bg-[#c42b1c]', dot: 'bg-[#ff99a4]', glyph: 'icon-[tabler--printer-off]', title: 'Cetakan terakhir gagal', tint: 'from-[#fbe9e7]' },
  offline: {
    bg: 'bg-[#5f5f5f]',
    dot: 'bg-[#c42b1c]',
    glyph: 'icon-[tabler--plug-connected-x]',
    title: 'Tidak menerima perintah',
    tint: 'from-[#f0f0f0]',
  },
};

function heroSubtitle(state: HeroState, s: AppStatus): string {
  if (state === 'offline' && s.server.state === 'error') return s.server.message;
  if (state === 'busy' && s.printing) {
    return `Mencetak ke ${s.printing.printer}${s.printing.queued > 0 ? ` · ${String(s.printing.queued)} dalam antrean` : ''}`;
  }
  if (state === 'error' && s.lastJob && !s.lastJob.ok) {
    return `${s.lastJob.printer}: ${s.lastJob.error}. Periksa printer, lalu coba lagi.`;
  }
  return 'Menunggu perintah dari WebApp';
}

function renderStatus(s: AppStatus): void {
  const state = heroStateOf(s);
  const h = HERO[state];
  byId('hero').className = `relative px-7 pt-7 pb-6 flex items-center gap-5 bg-gradient-to-b ${h.tint} to-white`;
  byId('heroIcon').className = `relative size-16 rounded-2xl grid place-items-center shrink-0 text-white shadow-[0_4px_14px_rgb(0_0_0/0.15)] ${h.bg}`;
  byId('heroGlyph').className = `${h.glyph} size-8`;
  byId('heroDot').className = `absolute -bottom-1 -right-1 size-4 rounded-full ring-[3px] ring-white ${h.dot}`;
  byId('heroTitle').textContent = h.title;
  byId('heroSub').textContent = heroSubtitle(state, s);

  const job = s.lastJob;
  byId('lastPrint').textContent = job
    ? `${job.ok ? 'Terakhir dicetak' : 'Gagal'} ${clockTime(job.at)} · ${job.printer}`
    : 'Belum ada cetakan';

  const listening = s.server.state === 'listening';
  byId('serverDot').className = `size-1.5 rounded-full ${listening ? 'bg-[#0f7b0f]' : 'bg-[#c42b1c]'}`;
  byId('serverText').textContent = listening ? 'Server aktif' : 'Server mati';
}

function printerTile(p: PrinterInfo, selected: boolean, note: string, missing: boolean): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.setAttribute('role', 'radio');
  b.setAttribute('aria-checked', String(selected));
  b.className = `relative flex items-center gap-3 h-[60px] px-3.5 rounded-md border text-start transition-colors ${
    selected ? 'border-[#005fb8] bg-[#f0f6fc] ring-1 ring-[#005fb8]' : 'border-black/10 bg-white hover:bg-[#f9f9f9]'
  }`;

  const iconBox = document.createElement('span');
  iconBox.className = `size-9 rounded-md grid place-items-center shrink-0 ${selected ? 'bg-[#005fb8] text-white' : 'bg-black/[0.05] text-[#5f5f5f]'}`;
  const icon = document.createElement('span');
  icon.className = 'icon-[tabler--printer] size-[18px]';
  iconBox.append(icon);

  const text = document.createElement('span');
  text.className = 'min-w-0';
  const name = document.createElement('span');
  name.className = 'block truncate font-medium';
  name.textContent = p.name;
  name.title = p.name;
  text.append(name);
  if (note !== '') {
    const sub = document.createElement('span');
    sub.className = `block text-[12px] ${missing ? 'text-[#c42b1c]' : 'text-win-muted'}`;
    sub.textContent = note;
    text.append(sub);
  }
  b.append(iconBox, text);

  if (selected) {
    const check = document.createElement('span');
    check.className = 'icon-[tabler--circle-check-filled] size-4 text-[#005fb8] absolute top-2 right-2';
    b.append(check);
  }
  b.addEventListener('click', () => {
    if (!selected) void choosePrinter(p.name).catch(showError);
  });
  return b;
}

function renderPrinters(): void {
  const box = byId('printers');
  const active = settings?.activePrinter ?? '';
  const tiles: HTMLElement[] = [];
  // Printer cadangan yang sudah dicabut tetap terlihat, supaya pengguna tahu harus memilih ulang.
  if (active !== '' && !printers.some((p) => p.name === active)) {
    tiles.push(printerTile({ name: active, isDefault: false }, true, 'Tidak ditemukan', true));
  }
  for (const p of printers) {
    tiles.push(printerTile(p, p.name === active, p.isDefault ? 'Default Windows' : '', false));
  }
  if (tiles.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'col-span-3 text-win-muted text-[12.5px] py-3';
    empty.textContent = 'Tidak ada printer terpasang. Pasang driver printer, lalu tekan Muat ulang.';
    tiles.push(empty);
  }
  box.replaceChildren(...tiles);
  buttonById('btnTestPrint').disabled = active === '' || !printers.some((p) => p.name === active);
}

async function loadPrinters(): Promise<void> {
  try {
    printers = await api.getPrinters();
  } catch (err) {
    printers = [];
    showError(err);
  }
  renderPrinters();
}

async function choosePrinter(name: string): Promise<void> {
  settings = await api.updateSettings({ activePrinter: name });
  renderPrinters();
  toast(`Printer cadangan: ${name}`);
}

// ---------- Info bar & status bar ----------
function renderSettingsInfo(): void {
  const token = settings?.secretToken ?? '';
  const location = settings?.locationName ?? '';
  byId('tokenBar').classList.toggle('hidden', token !== '');
  // Token dipakai bersama semua booth: tidak ada bagiannya yang ditampilkan di layar.
  byId('tokenStatus').textContent = token === '' ? 'Token: belum diatur' : 'Token: diatur';
  const loc = byId('locationText');
  loc.textContent = location;
  loc.classList.toggle('hidden', location === '');
  byId('versionText').textContent = info.version === '' ? '' : `v${info.version}`;
}

function renderUpdate(s: UpdateStatus): void {
  byId('updateBar').classList.toggle('hidden', s.state !== 'ready');
  if (s.state === 'ready') byId('updateText').textContent = `Versi ${s.version} siap dipasang.`;
}

// ---------- Dialog ----------
function fillSettingsForm(): void {
  if (!settings) return;
  const token = inputById('cfgToken');
  token.value = settings.secretToken;
  token.type = 'password';
  byId('toggleTokenIcon').className = 'icon-[tabler--eye] size-4 text-win-muted';
  inputById('cfgLocation').value = settings.locationName;
  inputById('cfgTray').checked = settings.minimizeToTray;
  inputById('cfgBoot').checked = settings.startOnBoot;
}

async function saveSettings(): Promise<void> {
  settings = await api.updateSettings({
    secretToken: inputById('cfgToken').value.trim(),
    locationName: inputById('cfgLocation').value.trim(),
    minimizeToTray: inputById('cfgTray').checked,
    startOnBoot: inputById('cfgBoot').checked,
  });
  renderSettingsInfo();
  toast('Pengaturan disimpan');
}

function wireUi(): void {
  onClick('btnSettings', fillSettingsForm);
  onClick('btnSetToken', fillSettingsForm);
  onClick('btnSaveSettings', saveSettings);
  onClick('btnToggleToken', () => {
    const input = inputById('cfgToken');
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    byId('toggleTokenIcon').className = `${show ? 'icon-[tabler--eye-off]' : 'icon-[tabler--eye]'} size-4 text-win-muted`;
    byId('btnToggleToken').title = show ? 'Sembunyikan' : 'Tampilkan';
  });

  onClick('btnReload', async () => {
    await loadPrinters();
    toast('Daftar printer diperbarui');
  });
  onClick('btnTestPrint', () => {
    byId('testPrinterName').textContent = settings?.activePrinter ?? '';
  });
  onClick('btnConfirmTest', async () => {
    const printer = settings?.activePrinter ?? '';
    if (printer === '') return;
    await api.sendTestPrint(printer);
    toast(`Halaman uji dikirim ke ${printer}`);
  });

  onClick('btnCopyError', async () => {
    if (!lastError) {
      toast('Belum ada error');
      return;
    }
    const report = formatErrorReport({
      entry: lastError,
      version: info.version,
      locationName: settings?.locationName ?? '',
      now: new Date(),
    });
    await navigator.clipboard.writeText(report);
    toast('Log error disalin. Tempel di tiket bantuan.');
  });

  onClick('btnReleaseNotes', () => api.openReleasePage());
  onClick('btnInstall', async () => {
    buttonById('btnInstall').disabled = true;
    toast('Menyelesaikan antrean, lalu memperbarui…');
    try {
      await api.installUpdate();
    } finally {
      buttonById('btnInstall').disabled = false;
    }
  });
}

function addLog(e: LogEntry): void {
  appendLog(byId('activity'), e);
  if (e.level === 'error') lastError = e;
}

async function init(): Promise<void> {
  wireUi();

  info = await api.getAppInfo();

  // Riwayat dulu, baru langganan entri baru.
  for (const e of await api.getLogHistory()) addLog(e);
  api.onLog(addLog);

  [settings, printers] = await Promise.all([api.getSettings(), api.getPrinters().catch((err: unknown) => {
    showError(err);
    return [];
  })]);
  renderPrinters();
  renderSettingsInfo();

  renderUpdate(await api.getUpdateStatus());
  api.onUpdateStatus(renderUpdate);

  renderStatus(await api.getStatus());
  api.onStatus(renderStatus);
}

init().catch(showError);
