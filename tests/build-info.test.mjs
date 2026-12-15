import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stageBuild } from '../scripts/build-info.mjs';

const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
const sw = readFileSync(new URL('../dist/sw.js', import.meta.url), 'utf8');
const time = new Date('2026-04-02T18:24:11.123Z');

test('The page identifies its own build even after a new version goes live', () => {
  for (const revision of ['a'.repeat(64), 'b'.repeat(40)]) {
    const build = stageBuild(html, sw, revision, time);
    assert.deepEqual(build.info, { revision, builtAt: time.toISOString() });
    assert.ok(build.html.includes(`data-revision="${revision}" data-built="${build.info.builtAt}"`));
    const retry = stageBuild(html, sw, revision, new Date(+time + 1000));
    assert.notEqual(retry.html, build.html);
    assert.notEqual(retry.sw, build.sw);
    assert.match(build.sw, /'luode-shell-\d+-\d+'/);
    assert.ok(!build.sw.includes('build.json'));
  }
});

test('Staging never inserts arbitrary revision text or silently drops the build stamp', () => {
  const build = stageBuild(html, sw, '"><script>invalid</script>', time);
  assert.equal(build.info.revision, '');
  assert.ok(!build.html.includes('invalid</script>'));
  assert.throws(() => stageBuild('<html>', sw, '', time), /stamp/);
  assert.throws(() => stageBuild(html, '', '', time), /stamp/);
});
