// What a web page cannot do through Tsukeru: press or rewrite the dictionary popup's
// controls, pass for another site, send its own "subtitle files", reach the popup's
// word actions, or leave a deck being built for ever.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (browser, path) => readFileSync(new URL(`../${browser}/js/${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** A top-level function's source, by name. */
const pick = (source, name) => {
  const found = source.match(new RegExp(`(?:^|\\n)(?:export )?((?:async )?function ${name}\\([\\s\\S]*?\\n\\})`));
  assert.ok(found, name);
  return `${found[1]}\n`;
};
const press = (isTrusted) => ({ isTrusted, stopPropagation() {}, preventDefault() {} });

for (const browser of ['chrome', 'firefox']) {
  const tooltip = read(browser, 'content-tooltip.js');

  test(`${browser} the popup's play buttons need a real click and keep what they were drawn with`, () => {
    const speaker = { dataset: { word: '本', reading: 'ほん' } };
    const line = { dataset: { sentence: '本を読む。' } };
    const asked = [];
    const box = {
      querySelector: (selector) => (selector.startsWith('.tsukeru-tooltip-speaker') ? speaker : selector === '.tsukeru-sentence-play' ? line : null),
      querySelectorAll: () => [],
    };
    new Function('ensureDictionaryTooltip', 'speakWord', 'speakSentence', `${pick(tooltip, 'addTooltipInteractionHandlers')}addTooltipInteractionHandlers();`)(
      () => box, (word, reading) => asked.push([word, reading]), (_button, sentence) => asked.push(sentence),
    );
    speaker.onclick(press(false));
    line.onclick(press(false));
    assert.deepEqual(asked, [], 'a page cannot press them');
    Object.assign(speaker.dataset, { word: '偽', reading: 'にせ' });
    line.dataset.sentence = 'ページの文。';
    speaker.onclick(press(true));
    line.onclick(press(true));
    assert.deepEqual(asked, [['本', 'ほん'], '本を読む。'], 'what the page wrote on them is never sent');
  });

  test(`${browser} the Kanji tab opens on a real click, for the word looked up`, () => {
    const tabs = ['meaning', 'kanji'].map((name) => ({ dataset: { tab: name }, setAttribute() {}, focus() {} }));
    const loaded = [];
    const box = {
      dataset: { word: '偽' }, _activeWordInfo: { word: '本' },
      querySelectorAll: (selector) => (selector === '.tsukeru-tab' ? tabs : []),
      querySelector: () => ({ dataset: { state: 'idle' } }),
    };
    new Function('box', 'loadKanjiBreakdown', 'requestAnimationFrame', `${pick(tooltip, 'selectTooltipTab')}${pick(tooltip, 'bindTooltipTabs')}bindTooltipTabs(box);`)(
      box, (word) => loaded.push(word), () => {},
    );
    tabs[1].onclick(press(false));
    tabs[0].onkeydown({ ...press(false), key: 'ArrowRight' });
    assert.deepEqual(loaded, []);
    tabs[1].onclick(press(true));
    assert.deepEqual(loaded, ['本']);
  });

  test(`${browser} Learning, Known and Review first need a real click`, () => {
    const progress = pick(tooltip, 'renderTooltipProgress');
    for (const call of ['setCheckedWordState(', 'setCheckedWordReviewFirst(', 'addWordToAnki(']) {
      const handler = progress.slice(progress.lastIndexOf("addEventListener('click'", progress.indexOf(call)), progress.indexOf(call));
      assert.match(handler, /if \(!event\.isTrusted\) return;/, call);
    }
    assert.doesNotMatch(progress, /: option\.dataset\.state;/);
  });

  test(`${browser} text taken from a page is never parsed where it could run`, () => {
    const dom = read(browser, 'content-dom.js');
    for (const name of ['getPlainTextFromHtml', 'buildCenteredSnippet']) {
      assert.match(pick(dom, name), /createElement\('template'\)/, name);
      assert.doesNotMatch(pick(dom, name), /createElement\('div'\)/, name);
    }
    const alone = { closest: () => null, parentElement: null };
    const context = new Function('escapeHtml', 'getPlainTextWithoutReadings', `${pick(tooltip, 'extractSentenceContext')}return extractSentenceContext;`)(
      (text) => text.replaceAll('<', '&lt;'), () => '<img src=x onerror=alert(1)>',
    );
    assert.equal(context(alone), '&lt;img src=x onerror=alert(1)>');
  });

  test(`${browser} a site is known by its whole domain`, () => {
    const siteOf = (hostname) => new Function('window', `${pick(read(browser, 'content-dom.js'), 'detectSite')}return detectSite();`)({ location: { hostname } });
    for (const host of ['x.com', 'www.x.com', 'mobile.twitter.com']) assert.equal(siteOf(host), 'twitter', host);
    for (const host of ['youtube.com', 'm.youtube.com']) assert.equal(siteOf(host), 'youtube', host);
    assert.equal(siteOf('old.reddit.com'), 'reddit');
    for (const host of ['www.netflix.com', 'www.dropbox.com', 'youtube.com.attacker.test', 'notyoutube.com', 'reddit.com.example']) {
      assert.equal(siteOf(host), 'default', host);
    }
  });

  test(`${browser} subtitle files are taken only on the streaming sites page-captions runs on`, () => {
    const layer = read(browser, 'content-caption-layer.js');
    const hosts = layer.match(/const CAPTION_SITE_HOSTS = \{[\s\S]*?\n\};/)[0];
    const parsedOn = (hostname, sitesOff = []) => {
      let parsed = 0;
      new Function('location', 'plusPlan', 'parseSubtitleFile', `const captionCueTrack = null; let siteSubtitles = { group: '', cues: new Map() };
        ${hosts}${pick(layer, 'captionSiteName')}${pick(layer, 'captionSiteOff')}${pick(layer, 'noteSiteSubtitles')}noteSiteSubtitles({ group: 'g' }, 'body');`)(
        { hostname }, { perks: { sitesOff } }, () => { parsed += 1; return []; },
      );
      return parsed;
    };
    for (const host of ['tver.jp', 'abema.tv', 'www.primevideo.com', 'www.amazon.co.jp', 'www.disneyplus.com', 'video.unext.jp', 'www.hulu.jp']) {
      assert.equal(parsedOn(host), 1, host);
    }
    for (const host of ['blog.example', 'tver.jp.example', 'www.youtube.com', 'www.netflix.com']) assert.equal(parsedOn(host), 0, host);
    assert.equal(parsedOn('tver.jp', ['tver']), 0, 'switched off by EZFurigana');
    // Every site page-captions runs on is one of them, or has its own reader.
    const manifest = JSON.parse(readFileSync(new URL(`../${browser}/manifest.json`, import.meta.url), 'utf8'));
    const { matches } = manifest.content_scripts.find((entry) => entry.js.includes('js/page-captions.js'));
    for (const match of matches.filter((entry) => !/youtube|netflix/.test(entry))) {
      assert.equal(parsedOn(match.split('/')[2].replace('*.', 'www.')), 1, match);
    }
  });

  test(`${browser} a page's script cannot list or remove My Words, and only EZFurigana's own page syncs`, async () => {
    const words = read(browser, 'bg-words.js');
    const actions = words.match(/const POPUP_WORD_ACTIONS = [^\n]*\n/)[0];
    const chrome = { runtime: { id: 'self', getURL: (path) => `chrome-extension://self/${path}` } };
    const { handle, own } = new Function('chrome', `${actions}${pick(words, 'fromWebPage')}${pick(words, 'isEzfuriganaSender')}
      const loadStore = async () => ({}); const Words = { listRecords: () => [], summarize: () => ({}) };
      ${pick(words, 'handleWordsMessage')}return { handle: handleWordsMessage, own: isEzfuriganaSender };`)(chrome);
    const page = { id: 'self', tab: { id: 1 }, url: 'https://blog.example/' };
    for (const action of ['wordsList', 'wordsRemove', 'wordsClear']) {
      assert.deepEqual(await handle({ action }, page), { success: false, error: 'Not allowed' }, action);
    }
    for (const sender of [null, { id: 'self' }, { id: 'self', tab: { id: 2 }, url: 'chrome-extension://self/popup.html' }]) {
      assert.equal((await handle({ action: 'wordsList' }, sender)).success, true, 'the background, the popup, and the popup open in a tab');
    }
    const site = { id: 'self', url: 'https://www.ezfurigana.com/' };
    assert.equal(own({ ...site, frameId: 0 }), true);
    assert.equal(own({ ...site, frameId: 7 }), false, 'a frame');
    assert.equal(own({ ...site, url: 'https://ezfurigana.com.example/' }), false);
  });

  test(`${browser} every request keeps cookies out and refuses redirects`, () => {
    const api = read(browser, 'bg-api.js');
    const calls = [...api.matchAll(/\bfetch\((?!\))[\s\S]*?\);/g)].map((match) => match[0]);
    assert.ok(calls.length >= 12);
    for (const call of calls) {
      assert.match(call, /redirect: 'error'/, call.slice(0, 80));
      // fetchWithCooldown passes its caller's options on; those are checked below.
      if (!call.startsWith('fetch(url,')) assert.match(call, /credentials: 'omit'/, call.slice(0, 80));
    }
    for (const [call] of api.matchAll(/await fetchWithCooldown\([\s\S]*?\}(?:, '[a-z]+')?\);/g)) assert.match(call, /credentials: 'omit'/);
  });

  test(`${browser} a deck that stalls or answers nonsense fails instead of waiting for ever`, async () => {
    const api = read(browser, 'bg-api.js');
    const id = 'a'.repeat(22);
    const build = async (parts, { stall = false } = {}) => {
      let cancelled = false;
      const queue = parts.map((text) => ({ value: new TextEncoder().encode(text), done: false }));
      const reader = {
        read: () => (queue.length ? Promise.resolve(queue.shift()) : stall ? new Promise(() => {}) : Promise.resolve({ done: true })),
        cancel: async () => { cancelled = true; },
      };
      const run = new Function('ankiFetch', `const ANKI_EXPORT_ID_RE = /^[A-Za-z0-9_-]{22}$/, MAX_ANKI_MESSAGE_CHARS = 65536, ANKI_STREAM_IDLE_MS = 20;
        ${pick(api, 'readWithin')}${pick(api, 'buildAnkiDeck')}return buildAnkiDeck;`)(async () => ({ body: { getReader: () => reader } }));
      try {
        return { deck: await run({}), cancelled };
      } catch (error) {
        return { code: error.code, cancelled };
      }
    };
    const done = `data: ${JSON.stringify({ type: 'done', id, cards: 2 })}\n\n`;
    assert.deepEqual(await build(['data: {"type":"progress","done":1,"total":2}\n\n', done.slice(0, 9), done.slice(9)]), { deck: { id, cards: 2 }, cancelled: false });
    for (const [parts, options] of [[['data: {"type":'], { stall: true }], [['data: nonsense\n\n', done]], [['x'.repeat(70000), done]]]) {
      assert.deepEqual(await build(parts, options), { code: 'export_failed', cancelled: true });
    }
  });
}
