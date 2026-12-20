// Independent of the protected release test. No network or credentials.
// Run with node scripts/check-performance.mjs [firefox|chromium].
import {firefox,chromium} from 'playwright-core';
import {existsSync} from 'node:fs';
import {resolve,sep} from 'node:path';
import {legacyCaches,checkOptimizations} from '../tests/performance.browser.mjs';
import assert from 'node:assert/strict';

const origin='http://127.0.0.1:3171';
const root=resolve('dist')+sep;
const names=process.argv.length>2 ? process.argv.slice(2) : ['chromium','firefox'];
for (const name of names) {
  assert(['chromium','firefox'].includes(name));
  const engine=name==='firefox' ? firefox : chromium;
  let executablePath;
  if (name==='chromium' && process.platform==='linux') {
    const {default:binary}=await import('@sparticuz/chromium');
    executablePath=await binary.executablePath();
  }
  const browser=await engine.launch({executablePath});
  try {
    const page=await browser.newPage({viewport:{width:390,height:820}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.setDefaultTimeout(25000);
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if (url.origin!==origin || url.pathname==='/regions.json') return route.abort();
      const path=resolve(root,'.'+(url.pathname==='/' ? '/index.html' : url.pathname));
      return path.startsWith(root) && existsSync(path) ? route.fulfill({path}) : route.fulfill({status:404});
    });
    await legacyCaches(page,origin);
    await page.goto(origin);
    await page.click('#apiToggle');
    await page.click('[aria-controls="apiPerformance"]');
    await page.waitForFunction(()=>!document.getElementById('sunMode').disabled);
    const scores=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('luode-sun-speed-v1')).results);
    console.log(name,browser.version(),scores);
    assert(Number.isFinite(scores.js.ms) && Number.isFinite(scores.wasm.ms));
    assert(!Object.values(scores).some(result=>result.error==='Mismatch'));
    await checkOptimizations(page,origin);
    await page.click('#runSpeed');
    await page.waitForFunction(()=>!document.getElementById('runSpeed').disabled);
    assert.match(await page.locator('#speedStatus').textContent(),/verified/);
    await page.click('#apiClose');
    await page.evaluate(()=>{
      enableLayer('exposure');
      fullExposureDay=true;
      opacity.exposure=.7;
      offset=3;
    });
    if (await page.locator('#moreTools').isVisible()) await page.click('#moreTools');
    await page.click('#shareMap');
    const url=new URL(await page.inputValue('#mapLink'));
    assert.equal(url.search,'');
    assert.equal(url.origin,origin);
    assert(url.hash.startsWith('#map='));
    // Full navigation as if the link had been opened from another page.
    await page.goto('about:blank');
    await page.goto(url.href);
    await page.waitForFunction(()=>document.getElementById('speedStatus').textContent.includes('this tab'));
    assert.deepEqual(await page.evaluate(()=>[[...active],layer,fullExposureDay,opacity.exposure,offset]),
      [['wind','exposure'],'exposure',true,.7,3]);
    // Restricted configurations can block Workers and WASM independently.
    await page.addInitScript(()=>{
      Object.defineProperty(globalThis,'Worker',{value:undefined});
      Object.defineProperty(globalThis,'WebAssembly',{value:undefined});
    });
    await page.evaluate(()=>sessionStorage.removeItem('luode-sun-speed-v1'));
    await page.reload();
    await page.waitForFunction(()=>document.getElementById('speedStatus').textContent.includes('worker unavailable'));
    const pixel=await page.evaluate(async()=>{
      const dem={size:50,rows:50,heights:new Float32Array(2500),units:50,left:0,top:0,metres:10,range:100};
      const data=await analysisQueue('shade',{dem,stamp:Date.UTC(2026,2,20,12)/1000,ll:[45,0],
        bounds:[.45,.45,.55,.55],cols:3,rows:3});
      const tile=await terrainPixels(new Float32Array(65536),{x:1,y:1,z:5},'slope',new AbortController().signal);
      return [data.painted,data.rgba[3],analysisQueue.metrics.shade.worker,tile[3],analysisQueue.metrics.tile.worker];
    });
    assert.deepEqual(pixel,[9,0,false,0,false]);
    assert.deepEqual(errors,[]);
    console.log(name,'passed automatic selection, retest, shared map, reload and local fallback');
  } finally { await browser.close(); }
}
