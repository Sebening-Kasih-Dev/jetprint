import { beforeEach, describe, expect, test } from 'vitest';
import { MAX_LOG_LINES, appendLog, formatErrorReport, heroStateOf } from '../../src/renderer/log-view';
import type { AppStatus } from '../../src/shared/ipc-contract';
import type { LogEntry } from '../../src/shared/log';

const entry = (i: number, level: LogEntry['level'] = 'info'): LogEntry => ({
  time: new Date(2026, 11, 5, 8, i % 60).toISOString(),
  level,
  message: `pesan ${i}`,
});

const listening: AppStatus['server'] = { state: 'listening' };

let list: HTMLUListElement;
beforeEach(() => {
  document.body.innerHTML = '<ul id="activity"></ul>';
  list = document.getElementById('activity') as HTMLUListElement;
});

describe('appendLog', () => {
  test('appendLog caps at 500 lines, newest first, dropping oldest', () => {
    expect(MAX_LOG_LINES).toBe(500);
    for (let i = 1; i <= 510; i++) appendLog(list, entry(i));
    expect(list.childElementCount).toBe(500);
    expect(list.firstElementChild?.textContent).toContain('pesan 510');
    expect(list.lastElementChild?.textContent).toContain('pesan 11');
  });

  test('appendLog never interprets HTML', () => {
    appendLog(list, { time: '', level: 'error', message: '<img src=x onerror=1>' });
    expect(list.querySelector('img')).toBeNull();
    expect(list.textContent).toContain('<img src=x onerror=1>');
  });

  test('shows local HH:MM time and tolerates a missing time', () => {
    appendLog(list, { time: new Date(2026, 11, 5, 8, 42).toISOString(), level: 'success', message: 'ok' });
    appendLog(list, { time: '', level: 'info', message: 'tanpa waktu' });
    expect(list.lastElementChild?.textContent).toContain('08:42');
    expect(list.firstElementChild?.textContent).toContain('tanpa waktu');
  });
});

describe('heroStateOf', () => {
  test('heroStateOf precedence', () => {
    const failed: AppStatus['lastJob'] = { ok: false, printer: 'A', at: '', error: 'x' };
    const busy: AppStatus['printing'] = { printer: 'A', queued: 0 };
    expect(heroStateOf({ server: { state: 'error', message: 'port' }, printing: busy, lastJob: failed })).toBe('offline');
    expect(heroStateOf({ server: listening, printing: busy, lastJob: failed })).toBe('busy');
    expect(heroStateOf({ server: listening, printing: null, lastJob: failed })).toBe('error');
    expect(heroStateOf({ server: listening, printing: null, lastJob: { ok: true, printer: 'A', at: '' } })).toBe('ready');
    expect(heroStateOf({ server: listening, printing: null, lastJob: null })).toBe('ready');
  });
});

describe('formatErrorReport', () => {
  test('formatErrorReport includes version, location, time and message; handles no error', () => {
    const now = new Date('2026-12-05T09:00:00.000Z');
    const withError = formatErrorReport({
      entry: { time: '2026-12-05T08:25:00.000Z', level: 'error', message: 'Gagal mencetak: printer offline' },
      version: '2026.12.0',
      locationName: 'Loket Pendaftaran 1',
      now,
    });
    expect(withError).toContain('2026.12.0');
    expect(withError).toContain('Loket Pendaftaran 1');
    expect(withError).toContain('2026-12-05T08:25:00.000Z');
    expect(withError).toContain('2026-12-05T09:00:00.000Z');
    expect(withError).toContain('Gagal mencetak: printer offline');

    const none = formatErrorReport({ entry: undefined, version: '2026.12.0', locationName: '', now });
    expect(none).toContain('2026.12.0');
    expect(none).toContain('Tidak ada error tercatat');
    expect(none).toContain('Lokasi: -');
  });
});
