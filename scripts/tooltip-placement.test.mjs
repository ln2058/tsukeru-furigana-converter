// Purpose: Check that both browser copies place the dictionary tooltip by the cases shared with EZFurigana, and keep a dragged one on screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const { readFileSync } = process.getBuiltinModule('fs');

const cases = JSON.parse(readFileSync(new URL('./fixtures/tooltip-placement-cases.json', import.meta.url), 'utf8'));

for (const browser of ['chrome', 'firefox']) {
  test(`${browser} tooltip placement follows the shared cases`, () => {
    const url = new URL(`../${browser}/js/content-tooltip.js`, import.meta.url);
    const sandbox = { console, URL };
    vm.runInNewContext(readFileSync(url, 'utf8'), sandbox, { filename: url.pathname });

    for (const { name, input, expected } of cases) {
      const result = sandbox.computeTooltipPlacement(input);
      if (expected === null) {
        assert.equal(result, null, name);
        continue;
      }
      for (const [key, value] of Object.entries(expected)) {
        assert.equal(result[key], value, `${name}: ${key}`);
      }
      if (!input.vertical && result.anchorVisible) {
        const rect = input.anchorRects[result.anchorIndex];
        const bottom = result.top + Math.min(input.size.height, result.maxHeight);
        assert.ok(result.top >= rect.bottom || bottom <= rect.top, `${name}: never covers the word`);
      }
    }
  });
}

for (const browser of ['chrome', 'firefox']) {
  test(`${browser} a dragged tooltip stays inside the viewport, as on EZFurigana`, () => {
    const url = new URL(`../${browser}/js/content-tooltip.js`, import.meta.url);
    const sandbox = { console, URL };
    vm.runInNewContext(readFileSync(url, 'utf8'), sandbox, { filename: url.pathname });
    const size = { width: 320, height: 240 };
    const viewport = { width: 1000, height: 700 };
    assert.deepEqual({ ...sandbox.clampTooltipPosition({ left: 300.4, top: 200.6, size, viewport }) }, { left: 300, top: 201 });
    assert.deepEqual({ ...sandbox.clampTooltipPosition({ left: -50, top: 900, size, viewport }) }, { left: 12, top: 448 });
    // Taller than the viewport: the top stays reachable.
    assert.equal(sandbox.clampTooltipPosition({ left: 0, top: 50, size: { width: 320, height: 900 }, viewport }).top, 12);
  });

  test(`${browser} a dragged tooltip gets shorter against the top and bottom edges, and grows back`, () => {
    const url = new URL(`../${browser}/js/content-tooltip.js`, import.meta.url);
    const sandbox = { console, URL };
    vm.runInNewContext(readFileSync(url, 'utf8'), sandbox, { filename: url.pathname });
    // The same cases as EZFurigana's tests/js/test_dictionary_popup.mjs.
    const fit = (left, top, height = 676) => ({ ...sandbox.fitDraggedTooltip({
      left, top, size: { width: 320, height }, viewport: { width: 1000, height: 700 }, minHeight: 200,
    }) });
    // As tall as the window: it can still be moved down, keeping its bottom on screen.
    assert.deepEqual(fit(100, 12), { left: 100, top: 12, height: 676 });
    assert.deepEqual(fit(100, 212), { left: 100, top: 212, height: 476 });
    assert.deepEqual(fit(100, 900), { left: 100, top: 488, height: 200 });
    // Pushed up, it loses what went over the edge.
    assert.deepEqual(fit(100, -88), { left: 100, top: 12, height: 576 });
    assert.deepEqual(fit(-50, 212), { left: 12, top: 212, height: 476 });
    // One with room is only moved, and a short one is never made taller.
    assert.deepEqual(fit(100, 300, 240), { left: 100, top: 300, height: 240 });
    assert.deepEqual(fit(100, 900, 150), { left: 100, top: 538, height: 150 });
  });
}
