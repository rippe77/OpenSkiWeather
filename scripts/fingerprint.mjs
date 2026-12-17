import { createHash } from 'node:crypto';

// Rewrite only quoted local asset references, including worker imports and
// the SVG sprite before its fragment. Keep the portable sources untouched.
const reference = /(["'])((?:vendor\/)?[\w-][\w.-]*\.(?:js|css|wasm|webmanifest|svg|png))(?:\?v=\d+)?(?=\1|#)/g;

export function fingerprint(html, sw, read) {
  const files = new Map(), names = new Map();
  // Only process the shell inventory and the lazy 3D library. Other strings
  // such as '0_0.png' are components of external weather tile URLs.
  const local = new Set(Array.from(sw.matchAll(reference), match => match[2]));
  local.add('vendor/maplibre-gl.js');
  function rewrite(text) {
    return text.replace(reference, (ref, quote, file) =>
      local.has(file) ? quote + asset(file) : ref);
  }
  function asset(file) {
    if (names.has(file)) {
      if (!names.get(file)) throw Error('Circular asset reference in ' + file);
      return names.get(file);
    }
    // Hash the final bytes, so a change in a dependency also updates
    // its importers. Third-party libraries are copied byte for byte.
    names.set(file, null);
    let bytes = read(file);
    if (!file.startsWith('vendor/') && /\.(?:js|webmanifest)$/.test(file))
      bytes = Buffer.from(rewrite(bytes.toString('utf8')));
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 20);
    const name = file.replace(/\.[^.]+$/, ext => '.' + hash + ext);
    names.set(file, name);
    files.set(name, bytes);
    return name;
  }
  return { html: rewrite(html), sw: rewrite(sw), files };
}
