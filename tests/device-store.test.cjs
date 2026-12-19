const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(__dirname + '/../dist/device-store.js', 'utf8');
const MiB = 1048576;
const categories = ['terrain', 'live', 'weather', 'ski','satellite','basemap'];

function codec(overrides) {
  return vm.runInNewContext(source+'\nmapFiles',{Blob,Response,CompressionStream,DecompressionStream,...overrides});
}

test('Lossless disk compression preserves JSON, TIFF ranges and file reuse',async()=>{
  const files=codec();
  for (const original of [
    new Blob([JSON.stringify({name:'Ylläs 雪',geometry:Array(300).fill([25.12,66.1,0])})],{type:'application/json'}),
    new Blob([new Uint8Array(32768).fill(42)],{type:'image/tiff'}),
    new Blob([new Uint8Array(256*256*4)],{type:'image/bmp'}),
  ]) {
    const stored=await files.pack(original);
    assert.equal(stored.type,'application/gzip');
    assert.ok(stored.size<original.size);
    assert.equal(await files.pack(original),stored);
    const read=await files.unpack(stored,original.type);
    assert.equal(read.type,original.type);
    assert.deepEqual(await read.arrayBuffer(),await original.arrayBuffer());
    assert.equal(await files.pack(read),stored);
  }
});

test('Skip encoded images, preserve plain files and retain originals on codec failure or growth',async()=>{
  const files=codec();
  for (const format of ['png','jpeg','webp','avif','gif']) {
    const image=new Blob([new Uint8Array(1000)],{type:'image/'+format});
    assert.equal(await files.pack(image),image);
  }
  const bytes=new Blob([require('node:crypto').randomBytes(1024)]);
  assert.equal(await files.pack(bytes),bytes);
  const plain=new Blob(['ski'.repeat(1000)]);
  assert.equal(await files.unpack(plain),plain);
  for (const overrides of [{CompressionStream:undefined},{DecompressionStream:undefined},
    {CompressionStream:class {constructor(){throw Error('disabled');}}}]) {
    assert.equal(await codec(overrides).pack(plain),plain);
  }
  await assert.rejects(files.unpack(new Blob(['bad gzip'],{type:'application/gzip'})));
});

function fixture() {
  let estimate;
  const navigator = {storage:{estimate: async () => estimate}};
  const policy = vm.runInNewContext(source + '\ndiskSpace', {navigator});
  return {
    policy,
    total: policy.capacity,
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
  assert.equal(f.total(),8192*MiB);
  for (const kind of categories) assert.equal(f.policy.limit(kind), f.total());
  await f.report(100000,99744);
  assert.equal(f.total(),0);
});

test('Busy databases share the ceiling and return unused bytes to any map type', async () => {
  const f = fixture();
  await f.report(4000,0);
  const {limit, report, used} = f.policy;
  report('maps',1100*MiB);
  report('live',80*MiB);
  report('weather',20*MiB);
  assert.equal(used(),f.total());
  for (const kind of ['terrain','satellite','ski','basemap']) assert.equal(limit(kind),1100*MiB);
  // A new animation can reclaim borrowed capacity while retaining maps.
  assert.equal(limit('live'),590*MiB);
  report('live',590*MiB);
  assert.equal(limit('terrain'),590*MiB);
  report('maps',limit('terrain'));
  assert.equal(used(),f.total());
  report('live',0);
  assert.equal(limit('terrain'),1180*MiB);
  await f.report(100,50);
  assert.equal(limit('maps'),Math.floor(f.total()/2));
  report('live',8*MiB);
  for (const kind of categories) assert.equal(limit(kind),Math.floor(f.total()/3));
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
