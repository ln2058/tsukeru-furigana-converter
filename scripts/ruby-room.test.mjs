// Room for furigana in boxes that clip their text (content-dom): a title's line clamp or fixed
// height is found a few levels up from new furigana, on any site, and given back when cleared.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const pick = (source, name) => source.slice(source.indexOf(name), source.indexOf('\n}\n', source.indexOf(name)) + 3);

function element(name, { style = {}, text = 'タイトル', scrollHeight = 40, clientHeight = 40 } = {}) {
  const attributes = new Map();
  const props = new Map();
  return {
    name, nodeType: 1, isConnected: true, textContent: text, scrollHeight, clientHeight, parentElement: null,
    computed: { overflowY: 'visible', fontSize: '16px', lineHeight: 'normal', webkitLineClamp: 'none', getPropertyValue: () => '', ...style },
    hasAttribute: (key) => attributes.has(key),
    setAttribute: (key, value) => attributes.set(key, value),
    removeAttribute: (key) => attributes.delete(key),
    style: { setProperty: (key, value) => props.set(key, value), removeProperty: (key) => props.delete(key) },
    attributes, props,
  };
}

function load(browserName) {
  const source = readFileSync(new URL(`../${browserName}/js/content-dom.js`, import.meta.url), 'utf8');
  const frames = [];
  const sandbox = {
    Node: { ELEMENT_NODE: 1 },
    isFuriganaActive: true,
    insideVideoPlayer: (el) => el.inPlayer === true,
    requestAnimationFrame: (callback) => { frames.push(callback); return frames.length; },
    cancelAnimationFrame: () => {},
    getComputedStyle: (el) => el.computed,
    document: { body: { name: 'body' }, documentElement: { name: 'html' }, querySelectorAll: () => sandbox.marked() },
  };
  const constants = source.slice(source.indexOf('const RUBY_ROOM_MAX_DEPTH'), source.indexOf('function queueRubyRoom'));
  vm.runInNewContext(`${constants}${pick(source, 'function queueRubyRoom')}${pick(source, 'function rubyRoomClips')}${pick(source, 'function applyRubyRoom')}${pick(source, 'function clearRubyRoom')}
globalThis.room = { queueRubyRoom, clearRubyRoom };`, sandbox);
  return { sandbox, run: () => frames.splice(0).forEach((callback) => callback()) };
}

const chain = (...elements) => {
  for (let i = 0; i < elements.length - 1; i += 1) elements[i].parentElement = elements[i + 1];
  return elements[0];
};

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} a clamped or overflowing title gets room for its readings, a long or open box does not`, () => {
    const { sandbox, run } = load(browserName);
    // YouTube: the text's span inside a clamped title (max-height and -webkit-line-clamp).
    const ytTitle = element('yt-title', { style: { overflowY: 'hidden', webkitLineClamp: '2', lineHeight: '22px' } });
    const ytSpan = chain(element('span'), ytTitle, element('card', { text: 'x'.repeat(500) }), sandbox.document.body);
    // Bilibili: a fixed-height title whose text overflows once readings are added (no clamp reported).
    const biliTitle = element('bili-title', { style: { overflowY: 'hidden', fontSize: '15px' }, scrollHeight: 60, clientHeight: 44 });
    const biliText = chain(element('a'), biliTitle, sandbox.document.body);
    // A collapsed description: clipped, but long, so its "more" stays.
    const description = element('description', { style: { overflowY: 'hidden', webkitLineClamp: '3' }, text: 'あ'.repeat(800) });
    const descText = chain(element('span', { text: 'あ'.repeat(800) }), description, sandbox.document.body);
    // A box with hidden overflow that fits its text (rounded corners): left alone.
    const rounded = element('rounded', { style: { overflowY: 'hidden' } });
    const roundedText = chain(element('span'), rounded, sandbox.document.body);

    // A comment stream's lane inside the video player (Bilibili's danmaku) keeps its size.
    const lane = element('danmaku-lane', { style: { overflowY: 'hidden' }, scrollHeight: 60, clientHeight: 30 });
    lane.inPlayer = true;
    const laneText = chain(element('span'), lane, sandbox.document.body);

    for (const start of [ytSpan, biliText, descText, roundedText, laneText]) sandbox.room.queueRubyRoom(start);
    run();
    assert.equal(lane.attributes.has('data-tsukeru-ruby-room'), false);
    assert.equal(ytTitle.attributes.has('data-tsukeru-ruby-room'), true);
    assert.equal(ytTitle.props.get('--tsukeru-base-lh'), '22px');
    assert.equal(biliTitle.attributes.has('data-tsukeru-ruby-room'), true);
    assert.equal(biliTitle.props.get('--tsukeru-base-lh'), '18px', "'normal' line height is 1.2 × the font size");
    assert.equal(description.attributes.has('data-tsukeru-ruby-room'), false);
    assert.equal(rounded.attributes.has('data-tsukeru-ruby-room'), false);

    sandbox.marked = () => [ytTitle, biliTitle];
    sandbox.room.clearRubyRoom();
    assert.equal(ytTitle.attributes.has('data-tsukeru-ruby-room'), false);
    assert.equal(ytTitle.props.has('--tsukeru-base-lh'), false);
  });

  test(`${browserName} the room applies only while furigana is on, keeps the clamp, and is cleared with the page`, () => {
    const css = readFileSync(new URL(`../${browserName}/content.css`, import.meta.url), 'utf8');
    const rule = css.match(/:root\[data-tsukeru-custom-style\] \[data-tsukeru-ruby-room\]:has\(rt\) \{[^}]*\}/)[0];
    assert.match(rule, /max-height: none !important/);
    assert.match(rule, /height: auto !important/);
    assert.doesNotMatch(rule, /line-clamp|overflow/, 'the clamp and its ellipsis stay');
    const dom = readFileSync(new URL(`../${browserName}/js/content-dom.js`, import.meta.url), 'utf8');
    assert.match(pick(dom, 'function replaceTextNodeWithHtml'), /if \(!markCaption\) queueRubyRoom\(parent\);/, 'never for captions');
    const main = readFileSync(new URL(`../${browserName}/js/content-main.js`, import.meta.url), 'utf8');
    assert.match(main.slice(main.indexOf('function hardClearFurigana')), /clearRubyRoom\(\);/);
  });
}
