// Video players Tsukeru does not know (TVer, Bilibili): page processing leaves the player's own
// text alone (danmaku), the caption layer moves above the player's overlays so its words can be
// clicked, and the caption tools show when the pointer moves over any player.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const pick = (source, name) => source.slice(source.indexOf(name), source.indexOf('\n}\n', source.indexOf(name)) + 3);

// A tiny element tree: boxes with a rect, parent links and contains().
function box(name, rect, parent = null) {
  const node = {
    name, rect, parentElement: parent, children: [], style: { position: '' },
    getBoundingClientRect: () => rect,
    contains(other) { for (let n = other; n; n = n.parentElement) if (n === node) return true; return false; },
    closest: () => null,
    appendChild(child) { node.children.push(child); child.parentElement = node; },
  };
  if (parent) parent.children.push(node);
  return node;
}

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} the player box is about the video's size; a muted looping background video is no player`, () => {
    const dom = readFileSync(new URL(`../${browserName}/js/content-dom.js`, import.meta.url), 'utf8');
    const body = box('body', { width: 1280, height: 4000 });
    const page = box('page', { width: 1280, height: 1600 }, body);
    const area = box('player-area', { width: 820, height: 462 }, page);
    const wrap = box('video-wrap', { width: 800, height: 450 }, area);
    const video = { ...box('video', { width: 800, height: 450 }, wrap), loop: false, muted: false };
    const hero = { ...box('hero-video', { width: 1280, height: 600 }, page), loop: true, muted: true };
    const sandbox = { Date, document: { body, documentElement: {}, querySelectorAll: () => [video, hero] } };
    const constants = dom.slice(dom.indexOf('const VIDEO_PLAYER_BOXES_TTL_MS'), dom.indexOf('/** The player box of a video'));
    vm.runInNewContext(`${constants}${pick(dom, 'function videoPlayerBox')}${pick(dom, 'function currentVideoPlayerBoxes')}${pick(dom, 'function insideVideoPlayer')}
globalThis.api = { videoPlayerBox, insideVideoPlayer };`, sandbox);
    assert.equal(sandbox.api.videoPlayerBox(video), area, 'the player area holding the video and its comment layer');
    const danmaku = box('danmaku', { width: 120, height: 24 }, area);
    const title = box('title-below', { width: 800, height: 40 }, page);
    assert.equal(sandbox.api.insideVideoPlayer(danmaku), true);
    assert.equal(sandbox.api.insideVideoPlayer(title), false, 'the title under the player is page text');
    const heroText = box('hero-text', { width: 600, height: 80 }, page);
    assert.equal(sandbox.api.insideVideoPlayer(heroText), false);
    assert.match(pick(dom, 'function isProcessableTextNode'), /if \(insideVideoPlayer\(parent\) && !isJapanesePlayerComment\(parent, node\.textContent\)\) return false;/);
  });

  test(`${browserName} a caption layer whose words are covered moves above the player's overlay, never beyond the player`, () => {
    const layer = readFileSync(new URL(`../${browserName}/js/content-caption-layer.js`, import.meta.url), 'utf8');
    const body = box('body', { width: 1280, height: 4000 });
    const player = box('player', { width: 820, height: 470 }, body);
    const wrap = box('video-wrap', { width: 800, height: 450 }, player);
    const video = box('video', { width: 800, height: 450 }, wrap);
    const overlay = box('click-overlay', { width: 800, height: 450 }, player);
    const cue = { getBoundingClientRect: () => ({ left: 300, top: 380, width: 200, height: 40 }) };
    const root = box('layer', {}, wrap);
    root.querySelector = () => cue;
    root.contains = (node) => node === root || node === cue;
    let hit = overlay;
    overlay.closest = () => null;
    const sandbox = {
      document: { body, documentElement: {}, fullscreenElement: null, elementFromPoint: () => hit },
      getComputedStyle: () => ({ position: 'relative' }),
    };
    vm.runInNewContext(`${layer.match(/const CAPTION_LAYER_MAX_LIFTS[^\n]*\n/)[0]}${pick(layer, 'function liftCaptionLayer')}
globalThis.lift = liftCaptionLayer;`, sandbox);
    const entry = { root };
    sandbox.lift(entry, video);
    assert.equal(entry.host, player, 'the box holding both the video and the overlay');
    assert.equal(player.children.at(-1), root, 'last in it, after the overlay');

    // Covered by something over the whole page (a cookie banner): the layer stays.
    const banner = box('banner', { width: 1280, height: 4000 }, body);
    banner.closest = () => null;
    hit = banner;
    const entry2 = { root };
    sandbox.lift(entry2, video);
    assert.equal(entry2.host, undefined);
    // Under Tsukeru's own dictionary popup: not counted as covered.
    hit = { closest: () => ({}) };
    const entry3 = { root };
    sandbox.lift(entry3, video);
    assert.equal(entry3.lifts, undefined);
  });

  test(`${browserName} the caption tools show when the pointer moves over a player whose own state stays inactive`, () => {
    const tools = readFileSync(new URL(`../${browserName}/js/content-caption-tools.js`, import.meta.url), 'utf8');
    const update = pick(tools, 'function updateCaptionTools');
    assert.match(update, /const shown = busy \|\| pointerRecent \|\| Boolean\(player && !player\.matches\(CAPTION_CONTROLS_HIDDEN\)\);/);
    const captions = readFileSync(new URL(`../${browserName}/js/content-captions.js`, import.meta.url), 'utf8');
    assert.match(pick(captions, 'function captionPlayerHost'), /document\.querySelector\(`\.\$\{CAPTION_LAYER_CLASS\}`\)\?\.parentElement/, 'the tools go where the caption layer is');
  });
}

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} Japanese danmaku get furigana; Chinese ones and the player's own labels do not; danmaku are never caption lines`, () => {
    const dom = readFileSync(new URL(`../${browserName}/js/content-dom.js`, import.meta.url), 'utf8');
    const sandbox = {};
    vm.runInNewContext(`${dom.match(/const PLAYER_COMMENT_SELECTOR[^\n]*\n/)[0]}${dom.match(/const KANA_RE[^\n]*\n/)[0]}${pick(dom, 'function isJapanesePlayerComment')}
globalThis.isComment = isJapanesePlayerComment;`, sandbox);
    const danmaku = { closest: (selector) => (selector === '.bili-danmaku-x-dm' ? {} : null) };
    const label = { closest: () => null };
    assert.equal(sandbox.isComment(danmaku, 'この論文を先に読んでから動画を見に来ます'), true);
    assert.equal(sandbox.isComment(danmaku, '前方高能预警'), false, 'Chinese: no kana');
    assert.equal(sandbox.isComment(label, 'バッファリング中...'), false, "the player's own label");
    const layer = readFileSync(new URL(`../${browserName}/js/content-caption-layer.js`, import.meta.url), 'utf8');
    assert.match(layer.match(/const CAPTION_OVERLAY_SKIP[^\n]*\n/)[0], /\.bili-danmaku-x-dm/);
  });
}
