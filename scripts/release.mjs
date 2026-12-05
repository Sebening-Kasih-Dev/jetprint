// Rilis: hitung CalVer berikutnya, perbarui CHANGELOG.md, commit, tag, lalu push.
// GitHub Actions (release.yml) membangun installer dari tag tersebut.
import { execFileSync } from 'node:child_process';
import { nextCalVer } from './calver.mjs';

/** @param {string} cmd @param {string[]} args */
const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], shell: process.platform === 'win32' }).trim();

/** @param {string} message */
function fail(message) {
  console.error(`release: ${message}`);
  process.exit(1);
}

if (run('git', ['rev-parse', '--abbrev-ref', 'HEAD']) !== 'main') fail('jalankan dari branch main');
if (run('git', ['status', '--porcelain']) !== '') fail('working tree belum bersih');
run('git', ['fetch', 'origin', 'main', '--tags']);
if (run('git', ['rev-parse', 'HEAD']) !== run('git', ['rev-parse', 'origin/main'])) fail('main belum sinkron dengan origin/main');

const version = nextCalVer(new Date(), run('git', ['tag', '--list', 'v*']).split('\n'));
const tag = `v${version}`;
console.log(`release: menyiapkan ${tag}`);

run('npm', ['version', version, '--no-git-tag-version']);
run('npx', ['git-cliff', '--tag', tag, '-o', 'CHANGELOG.md']);
run('git', ['add', 'package.json', 'package-lock.json', 'CHANGELOG.md']);
run('git', ['commit', '-m', `chore(release): ${tag}`]);
run('git', ['tag', '-a', tag, '-m', tag]);
run('git', ['push', 'origin', 'main', tag]);

console.log(`release: ${tag} terkirim. Installer dibangun oleh GitHub Actions.`);
