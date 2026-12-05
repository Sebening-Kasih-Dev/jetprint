// Menyalin aset statis dashboard ke dist/renderer/ (JS dari tsc, CSS dari Tailwind).
import { cp, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src', 'renderer');
const out = join(root, 'dist', 'renderer');

await mkdir(out, { recursive: true });
await cp(join(src, 'index.html'), join(out, 'index.html'));
await cp(join(src, 'fonts'), join(out, 'fonts'), { recursive: true });
// Hanya plugin overlay (dialog) yang dipakai; bundle FlyonUI lengkap tidak perlu dimuat.
await cp(join(root, 'node_modules', 'flyonui', 'dist', 'overlay.js'), join(out, 'overlay.js'));
