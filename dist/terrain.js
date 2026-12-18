'use strict';
// Mapzen Terrarium rasters encode orthometric elevation in metres.
function terrainHeights(rgba) {
  const heights = new Float32Array(rgba.length / 4);
  for (let i = 0; i < heights.length; i++) {
    const k = i * 4;
    heights[i] = rgba[k + 3] ? rgba[k] * 256 + rgba[k + 1] + rgba[k + 2] / 256 - 32768 : NaN;
  }
  return heights;
}

function pixelWidth(coords, row) {
  const scale = 2 ** coords.z;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (coords.y + (row + 0.5) / 256)) / scale)));
  return (40075016.69 * Math.cos(lat)) / (256 * scale);
}

// Use the very same height samples for the colour overlay and the cursor.
function terrainAt(z, x, y, metres, width = 256, height = width) {
  const left = Math.max(0, x - 1),
    right = Math.min(width - 1, x + 1);
  const top = Math.max(0, y - 1),
    bottom = Math.min(height - 1, y + 1);
  const dx = (z[y * width + right] - z[y * width + left]) / ((right - left) * metres);
  const dy = (z[bottom * width + x] - z[top * width + x]) / ((bottom - top) * metres);
  const angle = (Math.atan(Math.hypot(dx, dy)) * 180) / Math.PI;
  const aspect = angle >= 5 ? ((Math.atan2(-dx, dy) * 180) / Math.PI + 360) % 360 : null;
  return { angle, aspect, elevation: z[y * width + x] };
}

// Intervals in vertical metres. Use the tile zoom even when the map
// magnifies a saved area beyond the resolution of its height grid.
function contourStep(z) {
  return z < 10 ? 500 : z < 12 ? 200 : z < 14 ? 100 : z < 16 ? 50 : z < 18 ? 20 : 10;
}

// Shade faces away from a fixed NW light. Convert height difference to
// screen pixels so steep slopes don't produce thinner lines. Fade crowded
// lines before they alias, keeping every fifth contour visible for longer.
function contourInk(height, east, south, metres, step) {
  const gradient2 = east * east + south * south;
  if (!Number.isFinite(height + gradient2) || !gradient2) return 0;
  const light = (1 + 0.75 * (east + south)) / Math.sqrt(1 + gradient2);
  const shade = Math.min(0.52, Math.max(0, 0.36 * (1 - light)));
  const rise = Math.sqrt(gradient2) * metres;
  const band = Math.round(height / step);
  const major = band % 5 === 0;
  const distance = Math.abs(height - band * step) / rise;
  const coverage = Math.min(1, Math.max(0, (major ? 1.28 : 0.93) - distance));
  const spacing = step * (major ? 5 : 1) / rise;
  const line = coverage * Math.min(1, Math.max(0, (spacing - 2) / 4)) * (major ? 0.88 : 0.54);
  return shade + (1 - shade) * line;
}

const TerrainSurface = L.GridLayer.extend({
  initialize(options) {
    L.GridLayer.prototype.initialize.call(this, options);
    this.loadedHeights = new Map();
    const key = ({ x, y, z }) => [x, y, z].join('/');
    this.on('tileload', (e) => this.loadedHeights.set(key(e.coords), e.tile.heights));
    this.on('tileunload', (e) => {
      e.tile.controller?.abort();
      this.loadedHeights.delete(key(e.coords));
    });
  },
  readingAt(map, latlng) {
    const zoom = Math.max(
      this.options.minNativeZoom || 0,
      Math.min(map.getZoom(), this.options.maxNativeZoom),
    );
    const pixel = map.project(latlng, zoom).floor();
    const x = Math.floor(pixel.x / 256),
      y = Math.floor(pixel.y / 256);
    const heights = this.loadedHeights.get([x, y, zoom].join('/'));
    if (!heights) return null;
    const row = pixel.y - y * 256;
    return terrainAt(heights, pixel.x - x * 256, row, pixelWidth({ y, z: zoom }, row));
  },
  createTile(coords, done, signal) {
    const tile = document.createElement('canvas'),
      size = 256;
    tile.width = tile.height = size;
    if (!signal) {
      tile.controller = new AbortController();
      signal = tile.controller.signal;
    }
    // Leaflet has already removed an unloaded tile. Calling done for it
    // would report a failed download during normal zooming. MapLibre
    // supplies its own signal and still needs its protocol promise settled.
    const failed = error => {
      if (!tile.controller?.signal.aborted) done(error, tile);
    };
    terrainData.get(coords, signal, offlinePack).then(({ heights: z }) => {
      if (signal.aborted) return failed(signal.reason);
      try {
        const ctx = tile.getContext('2d', { willReadFrequently: true });
        const img = ctx.createImageData(size, size), rgba = img.data;
        const step = contourStep(coords.z);
        tile.heights = z;
        for (let y = 0; y < size; y++) {
          const metres = pixelWidth(coords, y);
          for (let x = 0; x < size; x++) {
            const i = y * size + x;
            if (!Number.isFinite(z[i])) continue;
            if (this.options.kind === 'contours') {
              const east = (z[x < 255 ? i+1 : i] - z[x ? i-1 : i]) / ((x && x < 255 ? 2 : 1) * metres);
              const south = (z[y < 255 ? i+256 : i] - z[y ? i-256 : i]) / ((y && y < 255 ? 2 : 1) * metres);
              rgba[4 * i] = 24;
              rgba[4 * i + 1] = 48;
              rgba[4 * i + 2] = 68;
              rgba[4 * i + 3] = 255 * contourInk(z[i], east, south, metres, step);
              continue;
            }
            if (this.options.kind === 'relief' || this.options.kind === 'hillshade') {
              // Sun from the north-west. Contours follow the stored elevation grid.
              const west = z[i - (x > 0 ? 1 : 0)],
                north = z[i - (y > 0 ? 256 : 0)];
              const dx = (z[i + (x < 255 ? 1 : 0)] - west) / (2 * metres);
              const dy = (z[i + (y < 255 ? 256 : 0)] - north) / (2 * metres);
              if (!Number.isFinite(dx + dy)) {
                rgba[4 * i + 3] = 0;
                continue;
              }
              const shade = (0.68 + 0.52 * dx + 0.52 * dy) / Math.sqrt(1 + dx * dx + dy * dy);
              const band = Math.floor(z[i] / 100);
              const contour = this.options.kind === 'relief' &&
                (band !== Math.floor(west / 100) || band !== Math.floor(north / 100));
              const level = 132 + 85 * shade - (contour ? (band % 5 === 0 ? 54 : 29) : 0);
              rgba[4 * i] = level - 7;
              rgba[4 * i + 1] = level + 2;
              rgba[4 * i + 2] = level + 4;
              rgba[4 * i + 3] = 255;
              continue;
            }
            const { angle, aspect } = terrainAt(z, x, y, metres);
            let color;
            if (this.options.kind === 'slope') {
              color =
                angle >= 45
                  ? [199, 69, 125]
                  : angle >= 40
                    ? [230, 85, 77]
                    : angle >= 35
                      ? [249, 143, 54]
                      : angle >= 30
                        ? [246, 214, 78]
                        : null;
            } else if (aspect !== null) {
              color = [
                [88, 132, 214],
                [96, 191, 174],
                [224, 182, 91],
                [164, 120, 199],
              ][Math.floor(((aspect + 45) % 360) / 90)];
            }
            if (color) {
              rgba[4 * i] = color[0];
              rgba[4 * i + 1] = color[1];
              rgba[4 * i + 2] = color[2];
              rgba[4 * i + 3] = 155;
            } else rgba[4 * i + 3] = 0;
          }
        }
        ctx.putImageData(img, 0, 0);
        done(null, tile);
      } catch (e) {
        tile.getContext('2d').clearRect(0, 0, size, size);
        done(e, tile);
      }
    }, failed);
    return tile;
  },
});
