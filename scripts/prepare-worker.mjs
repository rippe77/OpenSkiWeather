// Both the GitHub check and Wrangler run this exact release check.
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stageBuild } from './build-info.mjs';
import { fingerprint } from './fingerprint.mjs';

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
cpSync('dist', out, { recursive: true, filter: path => !path.endsWith('alps-snapshot.json') });
copyFileSync('LICENSE', out + '/LICENSE.txt');
copyFileSync('DATA_SOURCES.md', out + '/DATA_SOURCES.txt');

function revision() {
  const sha = process.env.WORKERS_CI_COMMIT_SHA || process.env.GITHUB_SHA;
  if (sha) return sha;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return ''; // Source archive without Git metadata.
  }
}
const assets = fingerprint(readFileSync(out + '/index.html', 'utf8'), readFileSync(out + '/sw.js', 'utf8'),
  file => readFileSync(out + '/' + file));
for (const [file, bytes] of assets.files) writeFileSync(out + '/' + file, bytes);
const build = stageBuild(assets.html, assets.sw, revision());
writeFileSync(out + '/index.html', build.html);
writeFileSync(out + '/sw.js', build.sw);
writeFileSync(out + '/build.json', JSON.stringify(build.info));
console.log('OpenSkiWeather build', build.info.revision.slice(0, 12), build.info.builtAt);

// Workers Builds and GitHub Actions both run the real local Worker in CI.
if (process.env.CI === 'true' || process.env.CHROME_BIN)
  node('scripts/check-browser.mjs');
