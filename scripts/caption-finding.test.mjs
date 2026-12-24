// Finding captions (4.8.7): a player that makes a new box for each line, a search that slows down
// instead of stopping and starts over for the next video, the button that turns on YouTube's
// Japanese captions, and sentence audio's buttons following EZFurigana's switch.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const read = (browserName, file) => readFileSync(new URL(`../${browserName}/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const pick = (source, name) => {
  const start = source.search(new RegExp(`^(export )?(async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n}\n', start) + 3);
};

function loadFinder(browserName) {
  const layer = read(browserName, 'js/content-caption-layer.js');
  const constants = layer.slice(layer.indexOf('const CAPTION_OVERLAY_MAX_SCANS'), layer.indexOf("const CAPTION_BOX_ATTR"));
  const sandbox = { cleared: 0, location: { href: 'https://video.test/1' } };
  const names = ['captionPlacesNear', 'captionOverlayComment', 'noteCaptionOverlayLine', 'captionLayerWatchVideo', 'scanCaptionOverlay'];
  vm.runInNewContext(`${constants.replace(/^const /gm, 'var ')}
var captionOverlaySpots = [], captionOverlayScans = 0, captionLayerVideoKey = '', captionVttLookedUp = false, captionCueTrack = null, looks = 0, siteSubtitles = null, captionLayers = new Map();
function clearCaptionCueTrack() { cleared += 1; captionCueTrack = null; }
function captionOverlayWanted() { return true; }
function captionOverlayRoot() { looks += 1; return null; }
function captionLayerVideoHost() { return {}; }
${names.map((name) => pick(layer, name)).join('')}`, sandbox);
  return sandbox;
}
const box = (className = '') => ({ isConnected: true, className, id: '', parentElement: null });
const place = (x = 0.5, y = 0.9) => ({ x, y });

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} a caption box that stays needs two different lines`, () => {
    const finder = loadFinder(browserName);
    const kept = box();
    assert.equal(finder.noteCaptionOverlayLine(kept, place(), '今日はいい天気'), false);
    assert.equal(finder.noteCaptionOverlayLine(kept, place(), '今日はいい天気'), false, 'the same line');
    assert.equal(finder.noteCaptionOverlayLine(kept, place(), '一緒に行こう'), true);
  });

  test(`${browserName} a new box for each line counts in one place, each line seen twice unmoved`, () => {
    const finder = loadFinder(browserName);
    let current = null;
    const show = (text, looks = 2, at = place()) => {
      if (current) current.isConnected = false;
      current = box();
      let found = false;
      for (let look = 0; look < looks; look += 1) found = finder.noteCaptionOverlayLine(current, at, text);
      return found;
    };
    assert.equal(show('今日はいい天気'), false);
    assert.equal(show('一緒に行こう', 1), false, 'seen once: not counted');
    assert.equal(show('本当ですか'), false);
    assert.equal(show('もう帰るよ'), true);
  });

  test(`${browserName} titles shown together, moving comments and comment boxes are not captions`, () => {
    const finder = loadFinder(browserName);
    const title = box();
    const episode = box();
    for (let look = 0; look < 6; look += 1) {
      assert.equal(finder.noteCaptionOverlayLine(title, place(0.5, 0.8), '作品の名前'), false);
      assert.equal(finder.noteCaptionOverlayLine(episode, place(0.5, 0.88), '第一話'), false);
    }
    for (const [index, text] of ['すごい', 'かわいい', 'なるほど', 'わらった', 'まじか'].entries()) {
      const moving = box();
      assert.equal(finder.noteCaptionOverlayLine(moving, place(0.6), text), false);
      assert.equal(finder.noteCaptionOverlayLine(moving, place(0.5), text), false, `comment ${index}`);
      moving.isConnected = false;
    }
    for (const text of ['すごい', 'かわいい', 'なるほど', 'わらった']) {
      const comment = box('danmaku-item');
      for (let look = 0; look < 2; look += 1) assert.equal(finder.noteCaptionOverlayLine(comment, place(0.4, 0.6), text), false);
      comment.isConnected = false;
    }
    assert.ok(finder.captionOverlaySpots.length <= 20);
  });

  test(`${browserName} the search slows down instead of stopping, and the next video starts over`, () => {
    const finder = loadFinder(browserName);
    const video = { currentSrc: 'blob:1', getBoundingClientRect: () => ({}) };
    for (let second = 0; second < 120; second += 1) assert.equal(finder.scanCaptionOverlay(video), true);
    assert.equal(finder.looks, 120);
    for (let second = 0; second < 600; second += 1) assert.equal(finder.scanCaptionOverlay(video), true, 'still looking');
    assert.equal(finder.looks, 180, 'once every ten seconds');
    finder.captionOverlayScans = 7200;
    assert.equal(finder.scanCaptionOverlay(video), false, 'bounded');
    finder.captionVttLookedUp = true;
    finder.captionCueTrack = { source: 'vtt' };
    video.currentSrc = 'blob:2';
    assert.equal(finder.scanCaptionOverlay(video), true);
    assert.equal(finder.captionOverlayScans, 1);
    assert.equal(finder.captionVttLookedUp, false, "the next episode's subtitle file is looked up");
    assert.equal(finder.cleared, 1, "the last episode's lines are dropped");
  });

  test(`${browserName} the page script turns on Japanese for the video on screen, written captions first`, () => {
    const run = (tracks, asked = 'abc') => {
      const listeners = {};
      const calls = [];
      const posted = [];
      const player = {
        getPlayerResponse: () => ({ videoDetails: { videoId: 'abc' }, captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } } }),
        getOption: () => ({ languageCode: 'en' }), loadModule: (name) => calls.push(name), setOption: (...args) => calls.push(args),
      };
      function XMLHttpRequest() {}
      XMLHttpRequest.prototype = { open() {}, send() {} };
      const window = { addEventListener: (type, listener) => { listeners[type] = listener; }, postMessage: (data) => posted.push(data) };
      vm.runInNewContext(read(browserName, 'js/page-captions.js'), {
        window, XMLHttpRequest, URL, WeakMap, setTimeout, location: { hostname: 'www.youtube.com', href: 'https://www.youtube.com/watch?v=abc', origin: 'https://www.youtube.com' },
        document: { addEventListener() {}, getElementById: () => player },
      });
      const send = (data, source = window) => listeners.message({ source, data: { source: 'tsukeru-content-captions', ...data } });
      send({ kind: 'youtube-japanese-on', video: asked });
      send({ kind: 'youtube-japanese-on', video: asked }, {});
      send({ kind: 'youtube-tracks-request' });
      return { calls: JSON.parse(JSON.stringify(calls)), posted };
    };
    const auto = { languageCode: 'ja', kind: 'asr' };
    const both = run([{ languageCode: 'en' }, auto, { languageCode: 'ja' }]);
    assert.deepEqual(both.calls, ['captions', ['captions', 'track', { languageCode: 'ja' }]], 'once: another window is ignored');
    assert.equal(both.posted.at(-1).track.lang, 'en', 'what shows now');
    assert.deepEqual(run([auto]).calls[1], ['captions', 'track', { languageCode: 'ja', kind: 'asr' }]);
    assert.deepEqual(run([{ languageCode: 'en' }]).calls, [], 'no Japanese track');
    assert.deepEqual(run([auto], 'other').calls, [], 'another video');
  });

  test(`${browserName} the offer shows once a video, only when Japanese is off, and not after it was closed`, async () => {
    const source = read(browserName, 'js/content-captions.js');
    const offers = async (changes = {}, times = 1) => {
      const shown = [];
      const sandbox = {
        currentSite: 'youtube', isFuriganaActive: true, captionAllowanceKnown: {}, captionOfferVideo: '', CAPTION_OFFER_MAX_IGNORED: 3,
        document: { querySelector: () => null }, currentYoutubeVideoId: () => 'abc', loadCaptionNotices: async () => changes.notices || {},
        captionToday: () => 'today', refreshCaptionAllowance: async () => {}, captionAllowanceOpen: () => changes.open !== false,
        freshYoutubeCaptionTracks: async () => ({ japanese: true, showing: false, ...changes.tracks }),
        captionVideoOutcome: () => 'track_off', showCaptionOffer: (id) => shown.push(id), ...changes.sandbox,
      };
      vm.runInNewContext(`${pick(source, 'maybeOfferJapaneseCaptions')}globalThis.offer = maybeOfferJapaneseCaptions;`, sandbox);
      for (let time = 0; time < times; time += 1) await sandbox.offer({});
      return shown.length;
    };
    assert.equal(await offers({}, 3), 1);
    assert.equal(await offers({ tracks: { showing: true } }), 0, 'already on');
    assert.equal(await offers({ tracks: { japanese: false } }), 0);
    assert.equal(await offers({ open: false }), 0, 'no caption time left');
    assert.equal(await offers({ notices: { offerClosed: true } }), 0);
    assert.equal(await offers({ notices: { offerIgnored: { day: 'today', count: 3 } } }), 0);
    assert.equal(await offers({ notices: { offerIgnored: { day: 'yesterday', count: 3 } } }), 1);
    assert.equal(await offers({ sandbox: { currentSite: 'default' } }), 0);
    assert.equal(await offers({ sandbox: { document: { querySelector: () => ({}) } } }), 0, 'during an ad');
    const card = pick(source, 'showCaptionOffer');
    assert.equal((card.match(/if \(!event\.isTrusted\) return;/g) || []).length, 2, 'only the reader presses its buttons');
  });

  test(`${browserName} sentence audio's buttons follow the server's switch everywhere`, () => {
    const api = read(browserName, 'js/bg-api.js');
    assert.match(pick(api, 'sentenceAudioAvailable'), /Boolean\(\(await getSupporterPerks\(\)\)\?\.sentenceAudio\)/);
    const background = read(browserName, 'background.js');
    const handler = background.match(/if \(message\?\.action === 'sentenceAudioAvailable'\) \{[\s\S]*?\n {2}\}/)[0];
    assert.match(handler, /sender\.id !== chrome\.runtime\.id/);
    assert.match(handler, /available: false/, 'hidden when unknown');
    assert.match(background, /code === 'tts_unavailable'\) void getSupporterPerks\(Date\.now\(\), \{ fresh: true \}\)/);
    assert.match(read(browserName, 'js/content-dock.js'), /dock\.listen\.classList\.toggle\('tsukeru-hidden', !sentenceAudioOn\)/);
    assert.match(read(browserName, 'content.css'), /\.tsukeru-page-dock \.tsukeru-dock-button\.tsukeru-hidden,/);
    assert.match(read(browserName, 'popup.css'), /:root:not\(\[data-sentence-audio="on"\]\) \.word-ledger-sentence-play \{ display: none; \}/);
    // Recorded example sentences need no sentence audio.
    assert.doesNotMatch(read(browserName, 'js/content-tooltip.js').match(/if \(example\.audioId\) \{[\s\S]*?\n {4}\}/)[0], /sentenceAudioOn/);
  });
}
