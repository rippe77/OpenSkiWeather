const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/../dist/gps.js','utf8');
const gps=vm.runInNewContext(source.split('const gpsTracker')[0]+'gpsData');
const now=Date.UTC(2026,0,1);
const fix=(extra={},timestamp=now)=>gps.read({timestamp,coords:{latitude:45,longitude:10,...extra}},now);

test('GPS preserves a real stop, sea level and north, and leaves missing measurements unknown',()=>{
  const stationary=fix({altitude:0,speed:0,heading:123});
  assert.equal(stationary.height,0);
  assert.equal(stationary.speed,0);
  assert.equal(stationary.course,null);
  assert.equal(fix({speed:1,heading:0}).course,0);
  assert.equal(fix({altitude:-10}).height,-10);
  for (const key of ['accuracy','height','speed','vertical','course']) {
    assert.equal(fix({speed:-1,altitude:null,heading:NaN,accuracy:Infinity})[key],null);
  }
  assert(!fix({latitude:86}));
  assert(!fix({longitude:-181}));
  assert(!fix({latitude:null}));
  assert(!fix({},now-31000));
  assert(!fix({},now+61000));
});

test('GPX recordings preserve UTC and heights and start a new segment after signal loss',()=>{
  const xml=gps.gpx([fix({altitude:0},now-2200),fix({altitude:null}),{...fix(),at:now+40000}]);
  assert.equal(xml.match(/<trkseg>/g).length,2);
  assert.equal(xml.match(/<ele>/g).length,1);
  assert.match(xml,/<ele>0.0<\/ele>/);
  assert.match(xml,/<time>2026-01-01T00:00:00.000Z<\/time>/);
  assert.doesNotMatch(xml,/NaN|null|undefined/);
});

test('Route progress interpolates remaining ascent and distance, excluding disconnected sections',()=>{
  const samples=[
    {lat:0,lng:0,d:0,start:true,elevation:0},{lat:0,lng:.01,d:1100,elevation:100},
    {lat:0,lng:.08,d:1100,start:true,elevation:800},{lat:0,lng:.09,d:2200,elevation:810},
  ];
  const p=gps.progress(samples,{lat:.001,lng:.005});
  assert.equal(p.left,1650);
  assert.equal(p.climb,60);
  assert.equal(Math.round(p.gap),111);
  assert(gps.progress(samples,{lat:0,lng:.05}).gap>3000);
  samples.at(-1).elevation=undefined;
  assert.equal(gps.progress(samples,{lat:0,lng:.01}).climb,null);
  assert(gps.progress([{...samples[0],lng:179.9},{...samples[1],lng:180.1}],{lat:0,lng:-179.95}).gap<1);
});

const screenKeeper=vm.runInNewContext(source.split('const gpsTracker')[0]+'gpsScreen',{document:{hidden:false}});
function screenLock() {
  const lock=new EventTarget();
  lock.release=async()=>{
    lock.released=true;
    lock.dispatchEvent(new Event('release'));
  };
  return lock;
}

test('Keep screen on waits for opt-in, resumes on return, and honours power-saving revocation',async()=>{
  const locks=[];
  let state;
  const keep=screenKeeper({request:async type=>{
    assert.equal(type,'screen');
    const lock=screenLock();
    locks.push(lock);
    return lock;
  }},(...update)=>state=update);
  await keep(false,true);
  assert.equal(locks.length,0);
  await keep(true,true);
  assert.deepEqual(state,[true,'Active']);
  await keep(true,false);
  assert(locks[0].released);
  assert.deepEqual(state,[true,'Paused']);
  await keep(true,true);
  assert.equal(locks.length,2);
  await locks[1].release();
  assert.deepEqual(state,[false,'Released']);
  assert.equal(locks.length,2);
});

test('Stopping GPS releases a late lock and permission failure never shows Active',async()=>{
  let state,grant;
  const show=(...update)=>state=update;
  const keep=screenKeeper({request:()=>new Promise(resolve=>{grant=resolve;})},show);
  const started=keep(true,true);
  await keep(false,true);
  const late=screenLock();
  grant(late);
  await started;
  assert(late.released);
  assert.deepEqual(state,[false,'Off']);
  await screenKeeper({request:async()=>{throw Error('Battery low');}},show)(true,true);
  assert.deepEqual(state,[false,'Unavailable']);
  await screenKeeper(undefined,show)(true,true);
  assert.deepEqual(state,[false,'Unsupported']);
});
