const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(__dirname + '/../dist/device-store.js', 'utf8');
const MiB = 1048576;
const categories = ['terrain', 'live', 'weather', 'ski','satellite','basemap'];

function fixture() {
  let estimate;
  const navigator = {storage:{estimate: async () => estimate}};
  const policy = vm.runInNewContext(source + '\ndiskSpace', {navigator});
  return {
    policy,
    total: () => categories.reduce((sum,key) => sum + policy.limit(key),0),
    async report(quota, usage) {
      estimate = {quota:quota*MiB,usage:usage*MiB};
      await policy.check(true);
    },
  };
}

test('Storage adapts to quota and remaining headroom without reserving space or reading preferences', async () => {
  const f = fixture();
  await f.policy.check();
  assert.ok(Math.abs(f.total() - 96*MiB) < 4);
  await f.report(500,1);
  assert.ok(Math.abs(f.total() - 133*MiB) < 4);
  await f.report(500,0);
  assert.ok(f.total() <= 150*MiB);
  await f.report(4000,0);
  assert.ok(Math.abs(f.total() - 1200*MiB) < 4);
  await f.report(500,397);
  assert.ok(Math.abs(f.total() - MiB) < 4);
  await f.report(500,405);
  assert.equal(f.total(),0);
  await f.report(100000,4000);
  assert.ok(Math.abs(f.total() - 5120*MiB) < 4);
  assert.equal(f.policy.limit('satellite')+f.policy.limit('basemap'),3584*MiB);
  await f.report(100000,99744);
  assert.equal(f.total(),0);
});

test('A rejected write reduces the target even when the storage estimate is optimistic', async () => {
  const f = fixture();
  await f.report(5000,10);
  const bytes = f.total();
  f.policy.full();
  await f.report(5000,10);
  assert.ok(Math.abs(f.total() - bytes/2) < 4);
  for (let i=0; i<12; i++) f.policy.full();
  assert.equal(f.total(),0);
});
