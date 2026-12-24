// Tsukeru's anonymous usage counters (bg-stats): fixed site names instead of
// addresses, counters queued once a day, caption days summed and closed into
// one counter, Supporter view and prompt notes, and batched sending.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const plain = (value) => JSON.parse(JSON.stringify(value));

function load(browserName, { plan = 'free', postOk = true } = {}) {
  const source = readFileSync(new URL(`../${browserName}/js/bg-stats.js`, import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?;\s*$/gm, '')
    .replace(/^export\s+/gm, '');
  const local = new Map();
  const posts = [];
  const sandbox = {
    setTimeout, clearTimeout, Promise, Number, Math, Object, Array, Set, URL,
    state: { plan, postOk },
    extensionPlan: async () => sandbox.state.plan,
    postExtensionStats: async (stats) => { posts.push(structuredClone(stats)); return sandbox.state.postOk; },
    localDay: (now) => new Date(now).toISOString().slice(0, 10),
    chrome: {
      storage: {
        local: {
          async get(key) { return local.has(key) ? { [key]: structuredClone(local.get(key)) } : {}; },
          async set(items) { for (const [key, value] of Object.entries(items)) local.set(key, structuredClone(value)); },
        },
      },
    },
  };
  vm.runInNewContext(`${source}
globalThis.api = { captionSiteFor, minutesBand, cleanStats, enqueueStat, closeCaptionDay, addCaptionTime, markCaptionLimit, noteCaptionTime, noteCaptionLimit, noteCaptionSite, noteCaptionVideo, notePromptViewed, noteFeatureUsed, flushStats, STATS_KEY, PROMPT_PLACEMENTS };`, sandbox);
  return { api: sandbox.api, local, posts, sandbox };
}

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} a page address becomes one fixed site name, never the address`, () => {
    const { api } = load(browserName);
    assert.equal(api.captionSiteFor('https://www.youtube.com/watch?v=abc'), 'youtube');
    assert.equal(api.captionSiteFor('https://www.youtube-nocookie.com/embed/abc'), 'youtube');
    assert.equal(api.captionSiteFor('https://static.crunchyroll.com/vilos-v2/web/vilos/player.html'), 'crunchyroll');
    assert.equal(api.captionSiteFor('https://www.amazon.co.jp/gp/video/detail/x'), 'prime_video');
    assert.equal(api.captionSiteFor('https://abema.tv/video/episode/x'), 'abema');
    assert.equal(api.captionSiteFor('https://www.nicovideo.jp/watch/sm9'), 'niconico');
    assert.equal(api.captionSiteFor('https://video.unext.jp/play/x'), 'u_next');
    // Look-alike hosts and anything unknown are `other`.
    assert.equal(api.captionSiteFor('https://notyoutube.com/watch'), 'other');
    assert.equal(api.captionSiteFor('https://youtube.com.evil.example/watch'), 'other');
    assert.equal(api.captionSiteFor('https://blog.example.jp/post'), 'other');
    assert.equal(api.captionSiteFor('not a url'), 'other');
    assert.equal(api.captionSiteFor('file:///C:/video.html'), 'other');
  });

  test(`${browserName} minutes fall into fixed bands`, () => {
    const { api } = load(browserName);
    assert.deepEqual([0, 59_999, MINUTE, 5 * MINUTE, 29 * MINUTE, 30 * MINUTE, 61 * MINUTE].map(api.minutesBand),
      ['lt1', 'lt1', '1-5', '5-15', '15-30', '30-60', '60+']);
  });

  test(`${browserName} caption sites and prompts are queued once a day each, with the plan`, async () => {
    // Sending fails here, so everything queued stays in the queue to look at.
    const { api, local } = load(browserName, { plan: 'guest', postOk: false });
    const now = Date.UTC(2026, 10, 27, 10);
    await api.noteCaptionSite('https://www.crunchyroll.com/watch/x', 'played', now);
    await api.noteCaptionSite('https://static.crunchyroll.com/player', 'played', now + 1000);
    await api.noteCaptionSite('https://www.crunchyroll.com/watch/x', 'found', now + 2000);
    await api.notePromptViewed('captions_sign_in', now + 3000);
    await api.notePromptViewed('captions_sign_in', now + 4000);
    assert.equal(await api.notePromptViewed('https://evil.example', now), false);
    assert.equal(await api.noteCaptionSite('https://www.youtube.com/', 'clicked', now), false);
    let stored = local.get(api.STATS_KEY);
    assert.deepEqual(plain(stored.queue.map((item) => item.dims)), [
      { site: 'crunchyroll', result: 'played', plan: 'guest' },
      { site: 'crunchyroll', result: 'found', plan: 'guest' },
      { placement: 'captions_sign_in', plan: 'guest' },
    ]);
    assert.equal(JSON.stringify(stored).includes('crunchyroll.com'), false);
    // The next day counts again.
    await api.noteCaptionSite('https://www.crunchyroll.com/watch/x', 'played', now + DAY);
    stored = local.get(api.STATS_KEY);
    assert.equal(stored.queue.length, 4);
  });

  test(`${browserName} a caption day sums ticks once across tabs and becomes one counter the next day`, async () => {
    const { api, local } = load(browserName, { plan: 'free', postOk: false });
    const start = Date.UTC(2026, 10, 27, 10);
    for (let index = 0; index < 120; index += 1) await api.noteCaptionTime(5000, start + index * 5000);
    // A second tab ticking in the same interval adds only the 10 ms since the last tick.
    await api.noteCaptionTime(5000, start + 119 * 5000 + 10);
    await api.noteCaptionLimit(start + 600_000);
    let stored = local.get(api.STATS_KEY);
    assert.equal(stored.caption.ms, 600_010);
    assert.equal(stored.caption.limit, true);
    assert.equal(stored.queue.length, 0);
    await api.noteCaptionTime(5000, start + DAY);
    stored = local.get(api.STATS_KEY);
    assert.deepEqual(plain(stored.queue), [{ name: 'caption_day', dims: { plan: 'free', minutes: '5-15', limit: 'yes' } }]);
    assert.equal(stored.caption.day, '2026-11-28');
  });

  test(`${browserName} counters are sent in batches at most once a minute and kept when sending fails`, async () => {
    const { api, local, posts, sandbox } = load(browserName, { plan: 'supporter', postOk: false });
    const now = Date.UTC(2026, 10, 27, 10);
    await api.notePromptViewed('extension_header', now);
    assert.equal(await api.flushStats(now + 61_000), false);
    assert.equal(local.get(api.STATS_KEY).queue.length, 1);
    sandbox.state.postOk = true;
    assert.equal(await api.flushStats(now + 62_000), false); // within a minute of the last try
    assert.equal(await api.flushStats(now + 130_000), true);
    assert.equal(local.get(api.STATS_KEY).queue.length, 0);
    assert.deepEqual(plain(posts.at(-1)), [{ name: 'prompt_viewed', dims: { placement: 'extension_header', plan: 'supporter' } }]);
    assert.equal(await api.flushStats(now + 300_000), false);
  });
}

// What a watched video's captions looked like (4.8.6): fixed player and outcome names, once a day each.
for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} a watched video's player and caption outcome are fixed names, counted once a day`, async () => {
    const { api, local } = load(browserName, { plan: 'guest', postOk: false });
    const now = Date.UTC(2026, 11, 4, 3);
    await api.noteCaptionVideo('https://blog.example.jp/post', 'jwplayer', 'track_off', now);
    await api.noteCaptionVideo('https://another.example/page', 'jwplayer', 'track_off', now + 1000);
    await api.noteCaptionVideo('https://blog.example.jp/post', 'jwplayer', 'found_overlay', now + 2000);
    assert.equal(await api.noteCaptionVideo('https://www.youtube.com/', 'my-player', 'found', now), false);
    assert.equal(await api.noteCaptionVideo('https://www.youtube.com/', 'youtube', 'https://evil.example', now), false);
    const stored = local.get(api.STATS_KEY);
    assert.deepEqual(plain(stored.queue.map((item) => [item.name, item.dims])), [
      ['caption_video', { site: 'other', player: 'jwplayer', outcome: 'track_off', plan: 'guest' }],
      ['caption_video', { site: 'other', player: 'jwplayer', outcome: 'found_overlay', plan: 'guest' }],
    ]);
    assert.equal(JSON.stringify(stored).includes('example'), false, 'never the address');
  });

  test(`${browserName} a feature is counted once a day by a fixed name, with a trial apart from paid Plus`, async () => {
    const { api, local } = load(browserName, { plan: 'trial', postOk: false });
    const now = Date.UTC(2026, 11, 25, 3);
    for (const feature of ['lines', 'lines', 'add_all', 'anki_desktop']) await api.noteFeatureUsed(feature, now);
    assert.equal(await api.noteFeatureUsed('https://evil.example', now), false);
    assert.deepEqual(plain(local.get(api.STATS_KEY).queue), ['lines', 'add_all', 'anki_desktop']
      .map((feature) => ({ name: 'feature_used', dims: { feature, plan: 'trial' } })));
    await api.noteFeatureUsed('lines', now + DAY);
    assert.equal(local.get(api.STATS_KEY).queue.length, 4, 'the next day counts again');
  });

  test(`${browserName} features are counted where they happen, and only fixed names are accepted`, () => {
    const read = (name) => readFileSync(new URL(`../${browserName}/${name}`, import.meta.url), 'utf8');
    const background = read('background.js');
    assert.match(background.match(/if \(message\?\.action === 'featureUsed'\) \{[\s\S]*?\n  \}/)[0], /sender\.id !== chrome\.runtime\.id \|\| !FEATURES\.has\(message\.feature\)/);
    assert.match(background, /message\.action === 'wordsAddMany' && answer\.success\) void noteFeatureUsed\('add_all'\)/);
    const panel = read('js/content-caption-study.js').match(/function showCaptionTranscript\(\) \{[\s\S]*?\n\}/)[0];
    assert.ok(panel.indexOf("noteTsukeruFeature('lines')") > panel.indexOf('if (!cues.length)'), 'an empty panel is not counted');
  });

  test(`${browserName} the page-limit card counts its view and its link under one name, guests apart`, () => {
    const source = readFileSync(new URL(`../${browserName}/js/content-plus.js`, import.meta.url), 'utf8');
    const card = source.match(/function showPageLimit\(allowance\) \{[\s\S]*?\n\}/)[0];
    assert.match(card, /guest \? 'extension_page_limit_guest' : 'extension_page_limit'/);
    assert.match(card, /primary\.href = planOffer\(placement\)\.href/);
    assert.match(card, /noteTsukeruPrompt\(placement\)/);
    const { api } = load(browserName);
    for (const name of ['extension_page_limit_guest', 'extension_page_limit']) assert.ok(api.PROMPT_PLACEMENTS.has(name));
  });

  test(`${browserName} the background accepts only fixed caption video values, and the backend knows them all`, () => {
    const stats = readFileSync(new URL(`../${browserName}/js/bg-stats.js`, import.meta.url), 'utf8');
    const background = readFileSync(new URL(`../${browserName}/background.js`, import.meta.url), 'utf8');
    const handler = background.match(/if \(message\?\.action === 'captionVideo'\) \{[\s\S]*?\n  \}/)[0];
    assert.match(handler, /!CAPTION_PLAYERS\.has\(message\.player\) \|\| !CAPTION_OUTCOMES\.has\(message\.outcome\)/);
    assert.match(handler, /sender\.url \|\| sender\.tab\.url/, 'the site comes from the browser, not the message');
    const players = stats.match(/CAPTION_PLAYERS = new Set\(\[([\s\S]*?)\]\)/)[1];
    const outcomes = stats.match(/CAPTION_OUTCOMES = new Set\(\[([\s\S]*?)\]\)/)[1];
    assert.deepEqual([...players.matchAll(/'([a-z_0-9]+)'/g)].map((m) => m[1]), [
      'youtube', 'netflix', 'bilibili', 'jwplayer', 'videojs', 'plyr', 'artplayer', 'dplayer', 'shaka', 'mediaelement', 'flowplayer', 'html5',
    ]);
    assert.deepEqual([...outcomes.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]), ['found', 'found_overlay', 'track_off', 'no_japanese', 'styled', 'none']);
    // Every player name the content script can send is one the background accepts.
    const captions = readFileSync(new URL(`../${browserName}/js/content-captions.js`, import.meta.url), 'utf8');
    const kinds = captions.slice(captions.indexOf('const CAPTION_PLAYER_KINDS'), captions.indexOf('];', captions.indexOf('const CAPTION_PLAYER_KINDS')));
    for (const [, kind] of kinds.matchAll(/\['([a-z_]+)', '/g)) assert.ok(players.includes(`'${kind}'`), kind);
  });
}
