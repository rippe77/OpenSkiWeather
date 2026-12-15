// Both the GitHub check and Wrangler run this exact release check.
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const node = (...args) => execFileSync(process.execPath, args, { stdio: 'inherit' });
for (const dir of ['scripts', 'worker', 'dist']) {
  for (const name of readdirSync(dir).filter(n => /\.m?js$/.test(n)))
    node('--check', dir + '/' + name);
}
node('--test');

// Keep editable dist/ intact. Only the staged copy includes the notices.
const out = '.worker-assets';
rmSync(out, { recursive: true, force: true });
cpSync('dist', out, { recursive: true });
copyFileSync('LICENSE', out + '/LICENSE.txt');
copyFileSync('DATA_SOURCES.md', out + '/DATA_SOURCES.txt');

// Workers Builds and GitHub Actions both run the real local Worker in CI.
if (process.env.CI === 'true' || process.env.CHROME_BIN)
  node('scripts/check-browser.mjs');
