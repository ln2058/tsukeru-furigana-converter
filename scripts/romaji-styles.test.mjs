// Romaji styles (4.8.7): the four the website has, read safely from storage, chosen from the menu
// under "ro", and sent to the backend and cached as their own reading types.
import { loadI18n } from './i18n-harness.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const read = (browserName, file) => readFileSync(new URL(`../${browserName}/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const STYLES = ['romaji-hepburn', 'romaji-plain', 'romaji', 'romaji-kunrei'];
const plain = (value) => JSON.parse(JSON.stringify(value));

function button(dataset, page) {
  const listeners = {};
  const attributes = {};
  const node = {
    dataset, attributes,
    addEventListener: (type, listener) => { listeners[type] = listener; },
    setAttribute: (name, value) => { attributes[name] = String(value); },
    getAttribute: (name) => attributes[name] ?? null,
    contains: (other) => other === node,
    focus: () => { page.activeElement = node; },
    click: () => listeners.click(),
  };
  return node;
}

function load(browserName) {
  const listeners = {};
  const document = { activeElement: null, addEventListener: (type, listener) => { listeners[type] = listener; } };
  const sandbox = { console, document, chrome: { i18n: { getMessage: () => '' } } };
  loadI18n(sandbox, browserName);
  vm.runInNewContext(read(browserName, 'js/popup-settings.js')
    .replace(/import\s*\{[\s\S]*?\}\s*from\s*'[^']+';/g, '').replaceAll('export ', ''), sandbox);
  return { sandbox, document, listeners };
}

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} stored reading types and the last romaji style are read safely`, () => {
    const { sandbox } = load(browserName);
    const type = (stored) => plain(sandbox.readFuriganaType(stored));
    assert.deepEqual(type({}), { furiganaType: 'hiragana', romajiStyle: 'romaji' });
    assert.deepEqual(type({ furiganaType: 'romaji' }), { furiganaType: 'romaji', romajiStyle: 'romaji' }, 'as before');
    for (const style of STYLES) assert.deepEqual(type({ furiganaType: style }), { furiganaType: style, romajiStyle: style });
    assert.deepEqual(type({ furiganaType: 'katakana', romajiStyle: 'romaji-kunrei' }), { furiganaType: 'katakana', romajiStyle: 'romaji-kunrei' });
    assert.deepEqual(type({ furiganaType: 'romaji-other', romajiStyle: 'toString' }), { furiganaType: 'hiragana', romajiStyle: 'romaji' });
  });

  test(`${browserName} the first press turns romaji on, the next opens the styles, and the last style is kept`, () => {
    const { sandbox, document, listeners } = load(browserName);
    const kana = button({ value: 'hiragana' }, document);
    const trigger = button({ value: 'romaji' }, document);
    const options = STYLES.map((style) => button({ romajiStyle: style }, document));
    const menuListeners = {};
    const menu = {
      hidden: true, querySelectorAll: () => options, contains: (node) => options.includes(node),
      addEventListener: (type, listener) => { menuListeners[type] = listener; },
    };
    let type = 'hiragana';
    let style = 'romaji';
    const chosen = [];
    sandbox.bindFuriganaType({
      group: { querySelectorAll: () => [kana, trigger] }, trigger, menu, getType: () => type, getStyle: () => style,
      choose: (value) => {
        chosen.push(value);
        type = value;
        if (value.startsWith('romaji')) style = value;
        options.forEach((option) => option.setAttribute('aria-checked', option.dataset.romajiStyle === value));
      },
    });
    trigger.click();
    assert.deepEqual(chosen, ['romaji']);
    assert.equal(menu.hidden, true);
    trigger.click();
    assert.equal(menu.hidden, false);
    assert.equal(trigger.attributes['aria-expanded'], 'true');
    assert.equal(document.activeElement, options[2], 'on the style in use');
    menuListeners.keydown({ key: 'Home', preventDefault() {} });
    menuListeners.keydown({ key: 'ArrowUp', preventDefault() {} });
    assert.equal(document.activeElement, options[3], 'arrows wrap around');
    options[0].click();
    assert.equal(menu.hidden, true);
    assert.equal(document.activeElement, trigger);
    kana.click();
    trigger.click();
    assert.deepEqual(chosen, ['romaji', 'romaji-hepburn', 'hiragana', 'romaji-hepburn']);
    trigger.click();
    let stopped = false;
    listeners.keydown({ key: 'Escape', preventDefault() {}, stopImmediatePropagation: () => { stopped = true; } });
    assert.ok(menu.hidden && stopped, 'Escape closes the menu, not the popup');
    trigger.click();
    listeners.pointerdown({ target: kana });
    assert.equal(menu.hidden, true, 'a press elsewhere closes it');
  });

  test(`${browserName} the menu lists the website's four styles, and each is requested and cached on its own`, () => {
    const html = read(browserName, 'popup.html');
    assert.deepEqual([...html.matchAll(/data-romaji-style="([^"]+)"/g)].map((match) => match[1]), STYLES);
    assert.deepEqual([...html.matchAll(/class="romaji-example" lang="ja-Latn">([^<]+)</g)].map((match) => match[1]), ['Tōkyō', 'Tokyo', 'Toukyou', 'Tôkyô']);
    const api = read(browserName, 'js/bg-api.js');
    assert.match(api, /const settingsSuffix = `\|\$\{settings\.furiganaType \|\| 'hiragana'\}\|0\$\{aiPass \? '\|ai' : ''\}`;/);
    assert.match(api, /fd\.append\('furigana_type', settings\.furiganaType \|\| DEFAULT_SETTINGS\.furiganaType\);/);
    assert.match(read(browserName, 'js/popup-settings.js'), /furiganaType,\n\s+romajiStyle,/, 'both are saved');
  });
}
