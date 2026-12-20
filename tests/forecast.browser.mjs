import assert from 'node:assert/strict';

export async function forecastFixture(page) {
  await page.evaluate(() => {
    stop();
    cancelGrid();
    active.clear();
    active.add('wind');
    layer = 'wind';
    pointSeq++;
    pointRequest?.abort();
    hour = Date.UTC(2026, 2, 28, 11) / 1000;
    offset = 0;
    const time = Array.from({length: 260}, (_, i) => hour + (i - 72) * 3600);
    const hourly = {time};
    const series = {
      temperature_2m: i => Math.sin(i / 3.8) * 4 - 6 + i % 4,
      snowfall: i => i % 41 < 5 ? i % 5 : 0,
      precipitation: i => i % 29 < 6 ? (i % 7) / 2 : 0,
      wind_speed_10m: i => i % 18,
      wind_direction_10m: () => 180,
      wind_gusts_10m: i => i % 31,
      weather_code: i => i % 41 < 5 ? 71 : 2,
      freezing_level_height: i => 1000 + i,
    };
    for (const [field, at] of Object.entries(series)) hourly[field] = time.map((_, i) => at(i));
    point = {hourly, timezone:'Europe/Paris', elevation:2350};
    pointAt = gridAt = Date.now();
    pointNote = 'Updated';
    const plan = gridPlan(box());
    grid = surfaceFor(plan, plan.points.map(() => point), false, gridAt);
    grid.points = plan.points;
    pointChanged();
  });
}

export async function checkWeek(page) {
  await forecastFixture(page);
  await page.click('#weekToggle');
  const rows = page.locator('#weekRows tr');
  const cursor = page.locator('#weekCursor');
  const stamp = () => page.evaluate(() => stampTime());
  assert.equal(await rows.count(),7);
  const scope = () => page.getAttribute('#weekScope [aria-pressed=true]', 'data-scope');
  assert.equal(await scope(),'all');
  await page.selectOption('#weekLayer','snow');
  assert.match(await page.textContent('#weekValue'),/40 cm/);
  assert.equal(await cursor.getAttribute('max'),'6');
  assert.equal(await page.locator('#weekPlot svg').count(),1);
  assert(await page.isHidden('#hourly'));
  assert(await page.locator('#week').evaluate(p => p.scrollWidth <= p.clientWidth));
  // A click anywhere in the row selects local noon, including on the short day.
  await rows.nth(1).locator('.hist-range').click();
  assert.equal(await stamp(),Date.UTC(2026,2,29,10)/1000);
  assert.equal(await page.inputValue('#time'),'23');
  assert.equal(await scope(),'day');
  assert.match(await page.textContent('#weekValue'),/1 cm/);
  assert.equal(await page.textContent('#gridMax b'),'5');
  assert.equal(await page.locator('#hourly button').count(),23);
  assert.equal(await page.locator('#hourly [aria-pressed=true] b').innerText(),'12:00');
  assert.equal(await cursor.inputValue(),'11');
  assert.equal(await page.locator('#days button').nth(1).getAttribute('aria-pressed'),'true');
  await page.click('#weekRainKey');
  assert.match(await page.innerText('#weekReadout'),/mm/);
  await cursor.press('ArrowRight');
  assert.equal(await stamp(),Date.UTC(2026,2,29,11)/1000);
  await page.waitForFunction(() => $('time').value === '24');
  assert.equal(await page.textContent('#gridMax b'),'6');
  await page.locator('#hourly button').nth(14).click();
  assert.equal(await cursor.inputValue(),'14');
  assert.equal(await scope(),'hour');
  assert.equal(await page.inputValue('#weekLayer'),'precip');
  assert.match(await page.innerText('#weekReadout'),/15:00/);
  await page.click('#weekDaily');
  assert.equal(await cursor.inputValue(),'1');
  await cursor.press('ArrowRight');
  assert.equal(await stamp(),Date.UTC(2026,2,30,13)/1000);
  await page.waitForFunction(() => $('time').value === '50');
  assert.equal(await rows.nth(2).getAttribute('class'),'is-selected');
  assert.equal(await scope(),'day');
  await page.selectOption('#weekLayer','snow');
  await page.click('#weekMap');
  assert(await page.isHidden('#week'));
  assert.equal(await page.textContent('#layersTitle'),'Forecast layers');
  assert.equal(await page.textContent('#pastStamp'),'Mon 30 Mar');
  assert.equal(await page.textContent('#gridMax b'),'10');
  assert(await page.isHidden('#pastPeriod'));
  if (await page.isHidden('#pastAll')) await page.click('[aria-controls=pastPicker]');
  await page.click('#pastAll');
  assert.equal(await page.textContent('#gridMax b'),'40');
  assert.equal(await page.getAttribute('#pastAll','aria-pressed'),'true');
  await page.locator('#pastDates button').nth(1).click();
  assert.equal(await page.textContent('#gridMax b'),'1');
  await page.click('#forecastStep');
  assert.equal(await page.getAttribute('#pastScrub','max'),'166');
  assert.match(await page.textContent('#pastStamp'),/29 Mar · 15:00/);
  await page.locator('#pastScrub').press('ArrowRight');
  await page.waitForFunction(() => $('pastStamp').textContent.includes('16:00'));
  await page.click('#forecastStep');
  assert.equal(await page.getAttribute('#pastScrub','max'),'6');
  await page.locator('#pastDates button').nth(2).click();
  await page.click('#forecastStep');
  await page.locator('#pastScrub').press('ArrowLeft');
  await page.waitForFunction(() => $('pastStamp').textContent.includes('15:00'));
  await page.click('#pastExit');
  assert(await page.isHidden('#pastTimeline'));
  assert(await page.isVisible('#forecastTimeline'));
  assert.equal(await page.inputValue('#time'),'50');
  assert.match(await page.textContent('#stamp'),/15:00/);

  await page.click('#weekToggle');
  await page.click('#weekMap');
  assert.equal(await page.getAttribute('#pastAll','aria-pressed'),'true');
  assert.equal(await page.textContent('#gridMax b'),'40');
  for (const [label, expected] of [['Precipitation','48'], ['Mean temperature','-4.5'],
    ['Lowest temperature','-9.9'], ['Highest temperature','0.7'], ['Peak gust','30']]) {
    if (await page.isHidden('#layersPane')) await page.click('#layersToggle');
    await page.locator('#layerRows .layer-row > button:first-child').filter({hasText:label}).click();
    assert.equal(await page.textContent('#gridMax b'),expected);
  }
  await page.click('#pastExit');
  await page.click('#weekToggle');
  await page.click('#weekModel');
  assert(await page.isVisible('#modelsDialog'));
  assert.match(await page.textContent('#modelLocation'), /Forecast point/);
  await page.click('#closeModels');
  await page.evaluate(() => {
    const time = point.hourly.time;
    point.hourly.temperature_2m = time.map((t, i) => i < 90 ? 2 : null);
    pointChanged();
  });
  assert.equal(await rows.count(),2);
  assert.match(await rows.last().innerText(),/\*/);
  assert.match(await page.textContent('#weekDates'),/to 06:00/);
  await rows.last().locator('button').click();
  assert.equal(await cursor.inputValue(),await cursor.getAttribute('max'));
  assert.equal(await page.inputValue('#time'),'17');
  await page.click('#weekScope [data-scope=hour]');
  assert(await page.isDisabled('#weekMap'));
  await page.selectOption('#weekLayer','temp');
  await page.click('#weekMap');
  assert.equal(await page.evaluate(() => pastMap.hourly),true);
  assert.match(await page.textContent('#pastStamp'),/06:00/);
  assert.equal(await page.textContent('#gridMax b'),'2');
  await page.click('#pastExit');
  await page.click('#weekToggle');
  await page.evaluate(() => {
    point = null;
    pointNote = 'Point forecast unavailable';
    pointChanged();
  });
  assert(await page.isHidden('#weekData'));
  assert(await page.isDisabled('#weekMap'));
  assert.match(await page.innerText('#weekStatus'),/unavailable/);
  await page.click('#closeWeek');

  // Shared chart code must leave the forecast clock alone when exploring history.
  const before = await stamp();
  await page.evaluate(() => {
    const now = Date.now() / 1000;
    const time = Array.from({length: 200}, (_, i) => Math.floor(now / 3600) * 3600 + (i - 199) * 3600);
    const hourly = { time };
    for (const key of historyFields.split(',')) hourly[key] = time.map(() => 1);
    const data = historyDays({timezone:'UTC', hourly}, now);
    historyCache.set(pointKeyFor(place), {...data, at:Date.now(), model:currentModel});
  });
  await page.click('#historyToggle');
  await page.locator('#historyRows button').first().click();
  await page.click('#historySnowKey');
  await page.locator('#historyCursor').press('ArrowRight');
  assert.match(await page.innerText('#historyReadout'),/13:00.*1 cm/);
  assert.equal(await stamp(),before);
  await page.click('#historyDaily');
  assert.equal(await page.getAttribute('#historyCursor','max'),'6');
  await page.click('#historyMap');
  assert.equal(await page.textContent('#layersTitle'),'History layers');
  assert.equal(await page.locator('#pastDates button').count(),7);
  assert.equal(await page.evaluate(() => historyMode(pastMap)),true);
  await page.click('#pastExit');
}
