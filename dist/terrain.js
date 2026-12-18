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

const TerrainSurface = L.GridLayer.extend({
  initialize(options) {
    L.GridLayer.prototype.initialize.call(this, options);
    this.loadedHeights = new Map();
    const key = ({ x, y, z }) => [x, y, z].join('/');
    this.on('tileload', (e) => this.loadedHeights.set(key(e.coords), e.tile.heights));
    this.on('tileunload', (e) => this.loadedHeights.delete(key(e.coords)));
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
  createTile(coords, done) {
    const tile = document.createElement('canvas'),
      size = 256;
    tile.width = tile.height = size;
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      try {
        const ctx = tile.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(image, 0, 0);
        const img = ctx.getImageData(0, 0, size, size),
          rgba = img.data,
          z = terrainHeights(rgba);
        tile.heights = z;
        for (let y = 0; y < size; y++) {
          const metres = pixelWidth(coords, y);
          for (let x = 0; x < size; x++) {
            const i = y * size + x;
            if (!Number.isFinite(z[i])) continue;
            if (this.options.kind === 'relief') {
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
              const contour = band !== Math.floor(west / 100) || band !== Math.floor(north / 100);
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
    };
    image.onerror = () => done(new Error('Elevation tile unavailable'), tile);
    if (offlineMode) {
      const url = offlineURLs.get(coords.x + '/' + coords.y);
      if (url) image.src = url;
      else queueMicrotask(() => done(Error('Outside saved area'), tile));
      return tile;
    }
    image.src =
      'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/' +
      coords.z +
      '/' +
      coords.x +
      '/' +
      coords.y +
      '.png';
    return tile;
  },
});
