import assert from 'node:assert/strict';

// Use the real layer button but force wrapping regardless of the installed
// fonts. The Snow list must fit its content even with larger text.
export async function checkWrappedLayer(page) {
  const label = page.locator('#layerRows').getByRole('button', {name:'Wind transport potential', exact:true});
  const layout = await label.evaluate(button => {
    const row = button.closest('.layer-row');
    const list = row.parentElement;
    const original = button.style.cssText;
    try {
      button.style.fontSize = '18px';
      button.style.maxWidth = '8.5em';
      const text = document.createRange();
      text.selectNodeContents(button.lastChild);
      const bounds = text.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      return {
        lines: text.getClientRects().length,
        fits: bounds.top >= box.top && bounds.bottom <= box.bottom,
        overflow: list.scrollHeight - list.clientHeight,
        scrollMode: getComputedStyle(list).overflowY,
      };
    } finally {
      button.style.cssText = original;
    }
  });
  assert(layout.lines >= 2, 'The fixture must exercise a wrapped layer label');
  assert(layout.fits, 'The full layer label must fit within its own row');
  assert.equal(layout.overflow, 0, 'Wrapped labels must not overflow the layer list');
  assert.equal(layout.scrollMode, 'visible', 'Only the outer Layers pane should scroll');
}
