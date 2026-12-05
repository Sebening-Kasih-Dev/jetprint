// CalVer JetPrint: YYYY.M.PATCH (tanpa nol di depan), bulan menurut waktu Jakarta.

const TAG = /^v(\d{4})\.(\d{1,2})\.(\d+)$/;

/**
 * @param {Date} today
 * @param {string[]} tags tag git yang sudah ada, mis. `v2026.12.0`
 * @returns {string} versi berikutnya tanpa awalan `v`
 */
export function nextCalVer(today, tags) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jakarta', year: 'numeric', month: 'numeric' }).formatToParts(today);
  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);

  let next = 0;
  for (const tag of tags) {
    const m = TAG.exec(tag.trim());
    if (m && Number(m[1]) === year && Number(m[2]) === month) next = Math.max(next, Number(m[3]) + 1);
  }
  return `${String(year)}.${String(month)}.${String(next)}`;
}
