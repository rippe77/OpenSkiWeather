'use strict';
// The same samples drive the map and its controls. An empty response (offline,
// pending or failed request) says nothing about a model's capabilities.
const layerSupport = (() => {
  const sources = {
    ...snowInputs,
    fresh: ['snowfall'], future: ['snowfall'],
    rainSnow: ['snow_depth', 'rain', 'showers'],
    cloudBase: ['temperature_2m', 'dew_point_2m'],
  };
  const windows = { fresh: [6, 12, 24, 48, 72], future: [24, 48, 72] };
  const models = Object.keys(defs).filter((k) => defs[k][2]);
  const known = new WeakMap();
  function hasField(row, name) {
    if (!known.has(row)) known.set(row, new Map());
    const flags = known.get(row);
    if (!flags.has(name)) flags.set(name, !!row.hourly[name]?.some(Number.isFinite));
    return flags.get(name);
  }
  function evaluate(rows, t, name) {
    const blocked = {}, spans = {};
    if (!rows.length) return { blocked, spans };
    for (const id of models) {
      const field = defs[id][2];
      const required = sources[id] || [field];
      // An unrequested field is still selectable. Only evaluate rows where
      // the provider has answered for every component of this metric.
      const knownRows = rows.filter(r => required.every(f => Object.hasOwn(r.hourly, f)));
      if (!knownRows.length) continue;
      const samples = knownRows.map(r => [r.hourly, sampleAt(r, t)]).filter(([, i]) => i >= 0);
      if (!knownRows.some((r) => required.every((f) => hasField(r, f)))) {
        blocked[id] = name + ' has no ' + defs[id][0].toLowerCase() + ' data here.';
      } else if (samples.length && windows[id]) {
        spans[id] = windows[id].filter((n) => samples.some(([h, i]) =>
          Number.isFinite(total(h.snowfall, id === 'fresh' ? i - n + 1 : i + 1, n))));
        if (!spans[id].length) blocked[id] = 'No complete snowfall period at this hour. Try another time.';
      } else if (samples.length && !samples.some(([h, i]) => Number.isFinite(readValue(h, i, field)))) {
        blocked[id] = 'Unavailable at this hour. Try another time or model.';
      }
    }
    return { blocked, spans };
  }
  let blocked = {}, spans = {}, signature;
  const reason = (id) => blocked[id] || '';
  const allowed = (id, hours) => !reason(id) && (!spans[id] || spans[id].includes(hours));
  // Discard incompatible selections as a single transaction, preserving
  // compatible overlays, independent observations and terrain.
  function reconcile(enabled, main, gaps) {
    const keep = enabled.filter((id) => !gaps[id]);
    if (enabled.length && !keep.length) {
      const backup = ['wind', 'temp', 'precip'].find((id) => !gaps[id]);
      if (backup) keep.push(backup);
    }
    return { keep, main: keep.includes(main) ? main : keep.at(-1) || main };
  }
  function sync() {
    if (movingMap) return;
    const g = mapSurface();
    // A single early batch cannot decide availability for the whole view.
    if (g?.preview) return;
    const t = stampTime();
    const localGrid = g && (!g.model || g.model === currentModel.id) && (offlineMode || covers(g, box())) ? g : null;
    // Best Match may switch providers across a border. Only use the selected
    // point as a substitute for local samples while it is in view.
    let localPoint = point;
    if (point && !localGrid && !pastMap && currentModel.id === 'best_match') {
      const [x, y] = world({ lat: place[2], lng: place[3] });
      const [w, n, e, s] = box();
      const wrapped = x + Math.round((w + e) / 2 - x);
      if (wrapped < w || wrapped > e || y < n || y > s) localPoint = null;
    }
    const next = [localGrid, currentModel, localPoint, t, pastMap, pastMap?.index, pastMap?.length, pastMap?.all, pastMap?.hourly, pastMap?.stamp, group];
    if (signature && next.every((v, i) => v === signature[i])) return;
    signature = next;
    const rows = localGrid?.nodes.filter(Boolean) || [];
    const old = JSON.stringify([blocked, spans]);
    if (pastMap) {
      blocked = {};
      spans = {};
      if (pastMap.forecast) {
        // An unrequested column can still be fetched. Preserve the selected
        // quantity across missing hours instead of substituting another map.
        for (const [id, field] of Object.entries(periodFields)) {
          const known = rows.filter(row => row.hourly?.[field]);
          if (known.length && !known.some(row => Number.isFinite(pastValue(row, id))))
            blocked[id] = 'No complete values for this period. Try a different day or model.';
        }
        if (old !== JSON.stringify([blocked, spans])) renderPastLayers();
        return;
      }
      if (!rows.length && pastMap.originalKey) rows.push(pastMap.days);
      if (rows.length) {
        for (const id of Object.keys(pastMetrics))
          if (rows.some(r => r.some(d => d && Object.hasOwn(d, id))) &&
              !rows.some((r) => Number.isFinite(pastValue(r, id))))
            blocked[id] = currentModel.name + ' has no complete values for this period.';
      }
      const fallback = ['temp', 'precip', 'snow', 'gust'].find(id =>
        !blocked[id] && rows.some(r => Number.isFinite(pastValue(r, id))));
      const changed = blocked[pastMap.metric] && fallback;
      if (changed) {
        pastMap.metric = fallback;
        modelChooser.say('Incomplete history · Showing ' + pastMetrics[fallback][0].toLowerCase());
      }
      if (changed || old !== JSON.stringify([blocked, spans])) renderPastLayers();
      return;
    }
    if (!rows.length && localPoint && (!localPoint.model || localPoint.model === currentModel.id)) rows.push(localPoint);
    ({ blocked, spans } = evaluate(rows, t, currentModel.name));
    let changed = false;
    for (const [id, lengths] of Object.entries(spans)) {
      if (!lengths.length || lengths.includes(periods[id])) continue;
      const shorter = lengths.filter((n) => n < periods[id]);
      periods[id] = shorter.at(-1) || lengths[0];
      changed = true;
      if (active.has(id)) modelChooser.say('Complete snowfall period · ' + periods[id] + ' hours');
    }
    const removed = [...active].filter((k) => blocked[k]);
    if (removed.length) {
      const result = reconcile([...active], layer, blocked);
      active.clear();
      result.keep.forEach((id) => active.add(id));
      layer = result.main;
      if (localGrid && !gridIncludes(localGrid, gridFields(null))) queueMicrotask(() => loadGrid());
      modelChooser.say(removed.map((id) => defs[id][0]).join(', ') +
        ' unavailable · Showing ' + defs[layer][0].toLowerCase());
      changed = true;
    }
    if (changed || old !== JSON.stringify([blocked, spans])) renderLayers();
  }
  return { evaluate, windows, allowed, reason, reconcile, sync };
})();
