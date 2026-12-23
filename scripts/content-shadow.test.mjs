// Furigana inside open shadow roots (content-shadow): content.css's furigana rules rewritten for a
// shadow root, the page's state read from the root's host, text found only inside shadow roots,
// clicks on words there, and the module's place in both extensions.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const read = (browserName, file) => readFileSync(new URL(`../${browserName}/${file}`, import.meta.url), 'utf8');

function load(browserName, extra = {}) {
  const sandbox = { JAPANESE_CHAR_RE: /[぀-ヿ㐀-鿿]/, Node: { TEXT_NODE: 3 }, ...extra };
  vm.runInNewContext(`${read(browserName, 'js/content-shadow.js')}
globalThis.api = { shadowSelector, shadowSelectorList, splitSelectorList, scanShadowTarget, trackShadowRoot,
  get pendingText() { return shadowPendingText; }, get roots() { return shadowRootSet; } };`, sandbox);
  return sandbox.api;
}

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} page root and body conditions become conditions on the shadow root's host`, () => {
    const api = load(browserName);
    const attributes = new Set();
    const rewrite = (selector) => api.shadowSelector(selector, attributes);
    assert.equal(rewrite(':root[data-tsukeru-custom-style="on"] rt'), ':host([data-tsukeru-custom-style="on"]) rt');
    assert.equal(
      rewrite(':root[data-tsukeru-study="on"] body:not(.tsukeru-furigana-disabled) [data-tsukeru-wrapper="1"] rt'),
      ':host([data-tsukeru-study="on"]:not([data-tsukeru-furigana-disabled])) [data-tsukeru-wrapper="1"] rt',
    );
    assert.equal(
      rewrite(':root:not([data-tsukeru-study="on"]) body:not(.tsukeru-furigana-disabled) [data-tsukeru-wrapper="1"] .tsukeru-learning'),
      ':host(:not([data-tsukeru-study="on"]):not([data-tsukeru-furigana-disabled])) [data-tsukeru-wrapper="1"] .tsukeru-learning',
    );
    assert.equal(rewrite('body.tsukeru-furigana-disabled [data-tsukeru-wrapper="1"] ruby rt'), ':host([data-tsukeru-furigana-disabled]) [data-tsukeru-wrapper="1"] ruby rt');
    assert.equal(rewrite('ruby.tsukeru-hidden rt'), 'ruby.tsukeru-hidden rt', 'already works inside a root');
    assert.equal(rewrite(':root[data-tsukeru-custom-style="on"]'), null, "the page root's own variables are inherited");
    assert.equal(rewrite(':root.dark-theme ruby'), null, "the page's own classes cannot be copied");
    assert.equal(rewrite(':root[lang="ja"] ruby'), null, 'only Tsukeru attributes are copied');
    assert.deepEqual([...attributes].sort(), ['data-tsukeru-custom-style', 'data-tsukeru-study']);
  });

  test(`${browserName} only furigana rules from content.css go into shadow roots, and every one can be rewritten`, () => {
    const api = load(browserName);
    const css = read(browserName, 'content.css');
    const attributes = new Set();
    let kept = 0;
    // Each rule's selector list (CSSOM is not in Node: rules are read from the text, outside @-blocks' own headers).
    for (const match of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(^|[{}])\s*([^{}@]+?)\s*\{/g)) {
      const selectorText = match[2].trim();
      if (!selectorText || /^(from|to|\d+%)/.test(selectorText)) continue;
      const list = api.shadowSelectorList(selectorText, attributes);
      if (!list) continue;
      kept += 1;
      assert.doesNotMatch(list, /:root|(^|[\s,])body|tsukeru-word-tooltip|tsukeru-caption|#/, list);
    }
    assert.ok(kept > 30, `furigana rules kept: ${kept}`);
    for (const name of ['data-tsukeru-custom-style', 'data-tsukeru-study', 'data-tsukeru-hide-known', 'data-tsukeru-highlight']) {
      assert.ok(attributes.has(name), name);
    }
    assert.ok([...attributes].every((name) => name.startsWith('data-tsukeru-')));
    assert.deepEqual([...api.splitSelectorList('a:is(b, c), d[x=","], e')], ['a:is(b, c)', 'd[x=","]', 'e']);
  });

  test(`${browserName} text is taken only inside shadow roots; nested roots are watched; light DOM text is the page's`, () => {
    const media = { addEventListener() {}, querySelectorAll: () => [] };
    const root = { nodeType: 11, host: {}, ...media };
    const shadowText = { nodeType: 3, nodeValue: '日本語のコメント', parentElement: {}, getRootNode: () => root };
    const lightText = { nodeType: 3, nodeValue: '日本語の本文', parentElement: {}, getRootNode: () => ({}) };
    const nestedRoot = { nodeType: 11, mode: 'open', host: {}, ...media };
    const nestedHost = { nodeType: 1, localName: 'bili-rich-text', shadowRoot: nestedRoot, matches: () => true };
    const walkerNodes = [nestedHost, { nodeType: 3, nodeValue: 'こんにちは', parentElement: {} }, { nodeType: 3, nodeValue: 'hello', parentElement: {} }];
    const api = load(browserName, {
      setTimeout: () => 1,
      document: { createTreeWalker: () => { let i = 0; return { nextNode: () => walkerNodes[i++] || null }; } },
      NodeFilter: { SHOW_ELEMENT: 1, SHOW_TEXT: 4 },
    });
    api.scanShadowTarget(shadowText);
    api.scanShadowTarget(lightText);
    assert.equal(api.pendingText.has(shadowText), true);
    assert.equal(api.pendingText.has(lightText), false, 'page text is processed by content-dom');
    api.scanShadowTarget(root);
    assert.equal(api.roots.has(nestedRoot), true, 'a nested component is watched');
    assert.equal([...api.pendingText].some((node) => node.nodeValue === 'hello'), false);
    assert.equal([...api.pendingText].some((node) => node.nodeValue === 'こんにちは'), true);
  });

  test(`${browserName} a click on a word inside a shadow root opens the popup for that word`, () => {
    const tooltip = read(browserName, 'js/content-tooltip.js');
    const start = tooltip.indexOf('function composedEventTarget');
    const sandbox = {};
    vm.runInNewContext(`${tooltip.slice(start, tooltip.indexOf('\n}\n', start) + 3)}globalThis.pick = composedEventTarget;`, sandbox);
    const host = { nodeType: 1, name: 'bili-comments' };
    const word = { nodeType: 1, name: 'ruby' };
    const text = { nodeType: 3, parentElement: word };
    assert.equal(sandbox.pick({ target: host, composedPath: () => [word, host] }), word);
    assert.equal(sandbox.pick({ target: host, composedPath: () => [text, word, host] }), word);
    assert.equal(sandbox.pick({ target: word }), word, 'no composed path: the target');
    const handler = tooltip.slice(tooltip.indexOf('function handleDictionaryClick'), tooltip.indexOf('function isTooltipOpenInside'));
    assert.match(handler, /resolveAnalysisWordElement\(origin\)/);
    assert.doesNotMatch(handler.slice(0, handler.indexOf('function composedEventTarget')), /event\.target\.closest/);
  });

  test(`${browserName} the module loads after content-dom everywhere, and styles come only from the extension's own CSS`, () => {
    const manifest = JSON.parse(read(browserName, 'manifest.json'));
    const scripts = manifest.content_scripts[0].js;
    assert.equal(scripts.indexOf('js/content-shadow.js'), scripts.indexOf('js/content-dom.js') + 1);
    const background = read(browserName, 'background.js');
    const list = background.slice(background.indexOf('const CONTENT_SCRIPT_FILES'), background.indexOf('];', background.indexOf('const CONTENT_SCRIPT_FILES')));
    assert.match(list, /'js\/content-dom\.js',\s*'js\/content-shadow\.js',/);
    const handler = background.match(/if \(message\?\.action === 'getContentStyles'\) \{[\s\S]*?\n  \}/)[0];
    assert.match(handler, /sender\.id !== chrome\.runtime\.id \|\| !sender\.tab\?\.id/);
    assert.match(background, /fetch\(chrome\.runtime\.getURL\('content\.css'\)\)/);
    const main = read(browserName, 'js/content-main.js');
    assert.match(main.slice(main.indexOf('function clearFurigana')), /stopShadowRoots\(\)/);
    const hard = main.slice(main.indexOf('function hardClearFurigana'));
    assert.ok(hard.indexOf('clearShadowRoots()') < hard.indexOf('originalTextMap = new WeakMap()'), 'original texts are restored before they are forgotten');
  });
}
