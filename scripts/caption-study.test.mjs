// Studying with subtitles: the reader's own files, the second language, lines
// with one new word, and subtitles named in a stream's playlist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (browser, file) => readFileSync(new URL(`../${browser}/js/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const pick = (source, name) => source.slice(source.indexOf(`function ${name}(`), source.indexOf('\n}\n', source.indexOf(`function ${name}(`)) + 3);

for (const browser of ['chrome', 'firefox']) {
  const study = read(browser, 'content-caption-study.js');
  const layer = read(browser, 'content-caption-layer.js');

  test(`${browser} ASS subtitles: dialogue in any field order, without codes and drawings`, () => {
    const parse = new Function(`const CAPTION_MAX_CUES = 100;\n${pick(study, 'assTime')}${pick(study, 'parseAssSubtitles')}return parseAssSubtitles;`)();
    const file = ['[Script Info]', 'Title: x', '[Events]', 'Format: Layer, Start, End, Style, Text',
      'Dialogue: 0,0:00:01.50,0:00:03.00,Main,{\\an8\\i1}行こう、{\\i0}一緒に\\Nね', 'Comment: 0,0:00:01.00,0:00:02.00,Main,メモ',
      'Dialogue: 0,0:00:04.00,0:00:05.00,Main,{\\p1}m 0 0 l 1 1{\\p0}', 'Dialogue: 0,1:02:03.04,1:02:05.00,Main,はい, そう'].join('\r\n');
    assert.deepEqual(parse(file), [
      { start: 1.5, end: 3, text: '行こう、一緒に\nね' },
      { start: 3723.04, end: 3725, text: 'はい, そう' },
    ]);
  });

  test(`${browser} a file in Shift_JIS or EUC-JP reads as well as UTF-8`, () => {
    const decode = new Function('TextDecoder', `${pick(study, 'decodeSubtitleBytes')}return decodeSubtitleBytes;`)(TextDecoder);
    assert.equal(decode(new TextEncoder().encode('日本')), '日本');
    assert.equal(decode(new Uint8Array([0x93, 0xfa, 0x96, 0x7b])), '日本');
    assert.equal(decode(new Uint8Array([0xc6, 0xfc, 0xcb, 0xdc])), '日本');
  });

  test(`${browser} one new word counts only when the reader's other words are known, and a word being learned is not new`, () => {
    const single = new Function(`${pick(study, 'singleNewWord')}return singleNewWord;`)();
    const umbrella = { word: '傘', standing: 'new' };
    const book = { word: '本', standing: 'learning' };
    assert.equal(single([umbrella], true), umbrella);
    assert.equal(single([umbrella], false), null);
    assert.equal(single([umbrella, book], true), null);
    assert.equal(single([book], true), null);
    assert.equal(single(null, true), null, 'a line not processed yet');
  });

  test(`${browser} the second language shows only during its lines`, () => {
    const at = new Function(`${pick(study, 'secondLineAt')}return secondLineAt;`)();
    const cues = [{ start: 1, end: 3, text: 'Hello' }, { start: 2, end: 4, text: 'there' }];
    assert.deepEqual([at(cues, 0.5), at(cues, 1), at(cues, 2.5), at(cues, 4)], ['', 'Hello', 'Hello there', '']);
  });

  test(`${browser} a stream playlist names the Japanese subtitles, and only https parts are read`, () => {
    const languages = layer.match(/const CAPTION_JAPANESE_(?:LANG|LABEL)_RE[^\n]*\n/g).join('');
    const api = new Function(`${languages}const CAPTION_MAX_SEGMENTS = 400;\n${pick(layer, 'hlsAttributes')}${pick(layer, 'hlsJapaneseSubtitles')}${pick(layer, 'hlsSegments')}return { hlsJapaneseSubtitles, hlsSegments };`)();
    const master = ['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,LANGUAGE="ja",URI="audio.m3u8"',
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English, CC",LANGUAGE="en",URI="en.m3u8"',
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="日本語",LANGUAGE="ja",URI="sub/ja.m3u8?t=1"'].join('\n');
    assert.equal(api.hlsJapaneseSubtitles(master, 'https://v.test/a/master.m3u8'), 'https://v.test/a/sub/ja.m3u8?t=1');
    assert.equal(api.hlsJapaneseSubtitles('#EXTM3U', 'https://v.test/a.m3u8'), '');
    assert.deepEqual(api.hlsSegments('#EXTINF:6,\n1.vtt\n\n#EXTINF:6,\nhttp://other.test/2.vtt\n', 'https://v.test/s/ja.m3u8'), ['https://v.test/s/1.vtt']);
  });

  test(`${browser} the Lines panel stops at the caption limit, and asking for it again says why`, async () => {
    const captions = read(browser, 'content-captions.js');
    const setup = (panelKind, { dismissed = false } = {}) => new Function('panelKind', 'dismissed', `
      const log = [];
      const document = {}; const isFuriganaActive = true;
      let captionAllowanceKnown = { state: 'free' };
      let captionPanel = panelKind ? { dataset: { kind: panelKind } } : null;
      let captionCard = null; let answer = null; let captionTranscript = null;
      const captionRecentlyShown = () => false;
      const captionToday = () => 'today';
      const loadCaptionNotices = async () => ({ dismissed: dismissed ? 'free_done|today' : '' });
      const removeCaptionPanel = () => { log.push('panel closed'); captionPanel = null; };
      const stopCaptionStudy = () => log.push('study stopped');
      const removeCaptionCard = () => {}, removeCaptionNote = () => {}, removeCaptionOffer = () => {};
      const captionResumeProcessing = () => {}, maybeShowCaptionTimeNote = () => {}, noteTsukeruPrompt = () => {};
      const buildCaptionCard = () => ({}); const mountCaptionSurface = () => log.push('limit card');
      const openCaptionPanel = () => { log.push('panel opened'); throw new Error('opened'); };
      const captionCueTrack = { cues: [{}] }; const CAPTION_TRANSCRIPT_MAX = 10;
      const refreshCaptionAllowance = async () => { if (answer) setCaptionAllowance(answer); };
      ${pick(captions, 'captionAllowanceOpen')}${pick(captions, 'captionGateOpen')}${pick(captions, 'setCaptionAllowance')}
      async ${pick(captions, 'showCaptionLimitCard')}
      ${pick(study, 'closeTranscript')}${pick(study, 'stopCaptionStudyAtLimit')}async ${pick(study, 'openTranscriptPastLimit')}${pick(study, 'showCaptionTranscript')}
      return { log, setCaptionAllowance, showCaptionTranscript, openTranscriptPastLimit, answerWith: (value) => { answer = value; } };`)(panelKind, dismissed);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    const open = setup('lines');
    open.setCaptionAllowance({ state: 'free_done' });
    await settle();
    assert.deepEqual(open.log, ['panel closed', 'study stopped', 'limit card']);

    const other = setup('explain');
    other.setCaptionAllowance({ state: 'free_done' });
    await settle();
    assert.deepEqual(other.log, ['study stopped'], 'another panel stays open');

    const again = setup('', { dismissed: true });
    again.setCaptionAllowance({ state: 'free_done' });
    again.log.length = 0;
    again.showCaptionTranscript();
    await settle();
    assert.deepEqual(again.log, ['limit card'], 'pressing Lines answers even after the card was closed today');
    again.answerWith({ state: 'unlimited' });
    await assert.rejects(again.openTranscriptPastLimit(), /opened/);
    assert.equal(again.log.at(-1), 'panel opened', 'a new plan or day opens it');
  });

  test(`${browser} each new line sits at the bottom of the list, hiding the next, and counts as captions on screen`, () => {
    const make = (height) => new Function('height', `
      let index = 0; let noted = 0;
      const rows = Array.from({ length: 20 }, (_, i) => ({
        attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; },
        getBoundingClientRect: () => ({ top: 500 + i * height - list.scrollTop, height }),
      }));
      const list = { children: rows, dataset: {}, scrollTop: 0, clientHeight: 200, offsetTop: 110, getBoundingClientRect: () => ({ top: 500 }) };
      const captionTranscript = { body: { isConnected: true }, list, current: -1, touchedAt: 0, following: true };
      const cueIndexAt = () => index, studyVideoTime = () => 0, noteCaptionText = () => { noted += 1; }, requestAnimationFrame = (run) => run();
      ${pick(study, 'setTranscriptFollowing')}${pick(study, 'placeTranscriptLine')}${pick(study, 'followTranscript')}
      return { rows, list, captionTranscript, placeTranscriptLine, setTranscriptFollowing, go(i) { index = i; followTranscript(); return list.scrollTop; }, noted: () => noted };`)(height);
    const panel = make(40);
    assert.equal(panel.go(10), 240, 'line 10 (400-440) ends where the 200px list ends');
    assert.equal(panel.go(11), 280);
    assert.equal(panel.go(11), 280);
    assert.deepEqual(panel.list.dataset, { started: 'true', following: 'true' });
    assert.equal(make(40).go(-1), 0);
    assert.equal(panel.noted(), 2, 'once per line');
    assert.deepEqual([panel.rows[10].attrs['aria-current'], panel.rows[11].attrs['aria-current']], [undefined, 'true']);
    // The reader scrolls: neither the next line nor arriving furigana pulls the list back.
    panel.captionTranscript.touchedAt = Date.now();
    panel.setTranscriptFollowing(false);
    panel.list.scrollTop = 0;
    assert.equal(panel.go(12), 0);
    panel.placeTranscriptLine();
    assert.equal(panel.list.scrollTop, 0);
    assert.equal(make(300).go(3), 900, 'a line taller than the list starts at its top');
  });

  test(`${browser} an open Lines panel follows the video: new lines, none, or more of the same`, () => {
    const cuesSource = read(browser, 'content-caption-cues.js');
    const panel = new Function(`
      const log = []; const CAPTION_TRANSCRIPT_MAX = 10;
      let captionCueTrack = null, captionPieceStore, captionClockOffset, captionPrefetchPausedUntil;
      const captionPiecesInFlight = new Map(), bindCaptionCueListeners = () => {}, captionPrefetchCheck = () => {};
      let captionPanel = { dataset: { kind: 'lines' } }, captionTranscript = null, captionSecond = { wanted: false, key: '' };
      const stopSecondLanguage = () => { log.push('second off'); captionSecond = { wanted: false, key: '' }; };
      const transcriptRow = (cue, index) => index + cue.text;
      const refreshTranscriptLines = () => {}, followTranscript = () => {}, processWholeCaptionTrack = () => {};
      const showCaptionTranscript = () => {
        const cues = captionCueTrack?.cues || [];
        log.push('built:' + cues.map((cue) => cue.text).join(''));
        captionTranscript = cues.length ? { key: captionCueTrack.key, cues, list: { append: (...rows) => log.push('added:' + rows.join()) } } : null;
      };
      ${pick(study, 'refreshTranscriptTrack')}${pick(cuesSource, 'setCaptionCueTrack')}${pick(cuesSource, 'clearCaptionCueTrack')}
      return { log, setCaptionCueTrack, clearCaptionCueTrack, second: (key) => { captionSecond = { wanted: true, key }; }, close: () => { captionPanel = null; } };`)();
    const cues = (...texts) => texts.map((text, start) => ({ start, text }));
    const step = (run) => { panel.log.length = 0; run(); return [...panel.log]; };
    assert.deepEqual(step(() => panel.setCaptionCueTrack('a', 'track', cues('あ', 'い'))), ['built:あい']);
    assert.deepEqual(step(() => panel.setCaptionCueTrack('a', 'track', cues('あ', 'い'))), [], 'the same lines again change nothing');
    assert.deepEqual(step(() => panel.setCaptionCueTrack('a', 'track', cues('あ', 'い', 'う'))), ['added:2う']);
    assert.deepEqual(step(() => panel.setCaptionCueTrack('a', 'track', cues('え', 'お', 'か'))), ['built:えおか'], 'the next video under the same key');
    panel.second('a');
    assert.deepEqual(step(() => panel.clearCaptionCueTrack()), ['second off', 'built:'], 'the old video\'s lines leave at once');
    assert.deepEqual(step(() => panel.clearCaptionCueTrack()), []);
    assert.deepEqual(step(() => panel.setCaptionCueTrack('b', 'youtube', cues('き'))), ['built:き']);
    panel.close();
    assert.deepEqual(step(() => panel.setCaptionCueTrack('c', 'youtube', cues('く'))), [], 'a closed panel stays closed');
  });

  test(`${browser} the Lines panel stays inside the window and keeps a usable size`, () => {
    const constants = study.match(/const CAPTION_PANEL_(?:MIN|MARGIN)[^\n]*\n/g).join('');
    const { fit, resize, clean } = new Function(`${constants}${pick(study, 'cleanPanelPlace')}${pick(study, 'fitPanelPlace')}${pick(study, 'resizePanelPlace')}
      return { fit: fitPanelPlace, resize: resizePanelPlace, clean: cleanPanelPlace };`)();
    const view = { width: 1000, height: 700 };
    const place = { left: 600, top: 100, width: 300, height: 400 };
    assert.deepEqual(fit(place, view), place);
    assert.deepEqual(fit({ left: 2000, top: -50, width: 300, height: 400 }, view), { left: 692, top: 8, width: 300, height: 400 });
    assert.deepEqual(fit({ left: 0, top: 0, width: 5000, height: 10 }, view), { left: 8, top: 8, width: 984, height: 200 });
    assert.deepEqual(fit(place, { width: 200, height: 150 }), { left: 8, top: 8, width: 184, height: 134 }, 'a window smaller than the smallest panel');
    assert.deepEqual(resize(place, 'right', 50, 60, view), { left: 600, top: 100, width: 350, height: 460 });
    assert.deepEqual(resize(place, 'left', -100, 0, view), { left: 500, top: 100, width: 400, height: 400 }, 'the right edge stays');
    assert.deepEqual(resize(place, 'left', 900, -900, view), { left: 640, top: 100, width: 260, height: 200 });
    assert.deepEqual(resize(place, 'left', -900, 900, view), { left: 8, top: 100, width: 892, height: 592 });
    assert.deepEqual(clean({ ...place, extra: 1 }), place);
    for (const damaged of [null, 'x', { left: 1 }, { ...place, width: 0 }, { ...place, top: '5' }]) assert.equal(clean(damaged), null);
  });

  test(`${browser} YouTube lines the player loaded before Tsukeru listened are handed over when asked`, async () => {
    const page = read(browser, 'page-captions.js');
    const run = (resources) => {
      const posted = [];
      const fetched = [];
      const listeners = {};
      const window = {
        postMessage: (data) => posted.push(data),
        addEventListener: (type, listener) => { listeners[type] = listener; },
        fetch: async (url) => { fetched.push(url); return { ok: true, headers: { get: () => null }, clone: () => ({ text: async () => `lines of ${url}` }) }; },
      };
      class XMLHttpRequest { open() {} send() {} }
      new Function('window', 'document', 'location', 'performance', 'XMLHttpRequest', page)(window, { addEventListener() {}, getElementById: () => null },
        { hostname: 'www.youtube.com', href: 'https://www.youtube.com/watch?v=one', origin: 'https://www.youtube.com', pathname: '/watch' },
        { getEntriesByType: () => resources.map((name) => ({ name })) }, XMLHttpRequest);
      const ask = async (video) => {
        listeners.message({ source: window, data: { source: 'tsukeru-content-captions', kind: 'youtube-lines-request', video } });
        await new Promise((resolve) => setTimeout(resolve, 0));
        return posted.splice(0).map((data) => [data.kind, data.track.video, data.body]);
      };
      return { window, posted, fetched, ask };
    };
    const url = (video, extra = 'lang=ja') => `https://www.youtube.com/api/timedtext?v=${video}&${extra}&fmt=json3`;

    const seen = run([]);
    await seen.window.fetch(url('one'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(seen.posted.splice(0).length, 1);
    assert.deepEqual(await seen.ask('one'), [['youtube-json3', 'one', `lines of ${url('one')}`]]);
    assert.equal(seen.fetched.length, 1, 'kept, not loaded again');
    assert.deepEqual(await seen.ask('two'), [], 'never another video\'s lines');

    const late = run([url('one'), url('one', 'lang=en'), url('two'), url('one').replace('www.youtube.com', 'other.test')]);
    assert.deepEqual(await late.ask('one'), [['youtube-json3', 'one', `lines of ${url('one')}`]]);
    assert.deepEqual(late.fetched, [url('one')], 'only the address the player used, on YouTube itself');
  });

  test(`${browser} a caption waiting for its answer does not keep furigana from the next ones`, async () => {
    const dom = read(browser, 'content-dom.js');
    const make = () => new Function(`
      let lifecycleGeneration = 1, captionRetryAt = 0, screen = [], open = true;
      let videoCaptionContainer = { isConnected: true }, videoCaptionObserver = {}, videoCaptionPending = false, videoCaptionProcessingOperation = null;
      const ready = new Set(), drawn = [], sent = [];
      const collectCaptionTextNodes = () => screen.filter((node) => !drawn.includes(node.text)), noteCaptionText = () => {}, captionGateOpen = () => open;
      const applyPrefetchedCaptionNodes = (nodes) => nodes.filter((node) => !ready.has(node.text) || !drawn.push(node.text));
      const buildBatches = (nodes) => [{ nodes, payload: nodes.map((node) => node.text).join('') }];
      const sendFuriganaWithRateLimitRetry = (payload, retries, isValid, signal) => { sent.push({ text: payload.textContent, signal }); return new Promise(() => {}); };
      const applyBatchResult = () => {}, queueVideoCaptionProcessing = () => {}, noteCaptionRefused = () => {};
      async ${pick(dom, 'processVideoCaptions')}${pick(dom, 'isVideoCaptionWorkCurrent')}${pick(dom, 'isVideoCaptionOperationCurrent')}
      return { ready, drawn, sent, wait: (until) => { captionRetryAt = until; }, limit: () => { open = false; },
        show: (text) => { screen.forEach((node) => { node.isConnected = false; }); screen = [{ text, isConnected: true }]; processVideoCaptions({}, 1); }, again: () => processVideoCaptions({}, 1) };`)();
    const texts = (page) => page.sent.map((item) => item.text);

    const page = make();
    page.show('一');
    page.again();
    assert.deepEqual(texts(page), ['一'], 'a line on screen is asked for once');
    page.ready.add('二');
    page.show('二');
    assert.deepEqual(page.drawn, ['二'], 'a ready line shows although the first never answered');
    page.show('三');
    assert.deepEqual(texts(page), ['一', '三']);
    assert.equal(page.sent[0].signal.aborted, true);
    page.ready.add('三');
    page.again();
    assert.deepEqual(page.drawn, ['二', '三'], 'a line on screen takes a result that arrives another way');

    const limited = make();
    limited.show('一');
    limited.wait(Date.now() + 60000);
    limited.ready.add('三');
    limited.show('二');
    limited.show('三');
    assert.deepEqual([texts(limited), limited.drawn], [['一'], ['三']], 'no more requests while the server asks to wait');
    limited.limit();
    limited.ready.add('四');
    limited.show('四');
    assert.deepEqual(limited.drawn, ['三'], 'nothing past the daily allowance');
  });

  test(`${browser} a caption element YouTube writes a new line into gets furigana again`, () => {
    const collect = (nodes) => new Function('nodes', `
      const JAPANESE_CHAR_RE = /[\\u3040-\\u30ff\\u4e00-\\u9fff]/, NodeFilter = { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3 }, isNodeVisible = () => true;
      const document = { createTreeWalker: (root, what, filter) => { const left = nodes.filter((node) => filter.acceptNode(node) === 1); return { nextNode: () => left.shift() }; } };
      ${pick(read(browser, 'content-dom.js'), 'collectCaptionTextNodes')}return collectCaptionTextNodes({}).map((node) => node.textContent);`)(nodes);
    // Each text's elements from the inside out, as selectors they match.
    const text = (textContent, ...matches) => ({ textContent, parentNode: { closest: (selector) => (matches.includes(selector) ? {} : null) } });
    const done = '[data-tsukeru-caption-processed]';
    assert.deepEqual(collect([text('前の行', '[data-tsukeru-wrapper]', done), text('次の行', done), text('新しい行'), text('ぎょう', 'ruby', '[data-tsukeru-wrapper]', done), text('hello')]), ['次の行', '新しい行']);
  });

  test(`${browser} a mouse click on Tsukeru's caption controls gives the keyboard back to the player`, () => {
    const make = () => new Function(`
      const log = [], listeners = {}, CAPTION_PLAYER_SELECTORS = ['#movie_player'];
      const button = { blur: () => log.push('blur') };
      const player = { hasAttribute: () => true, focus: (options) => log.push('player ' + options.preventScroll) };
      const root = { setAttribute() {}, contains: (node) => node === button, addEventListener: (type, listener) => { (listeners[type] ??= []).push(listener); } };
      const document = { activeElement: button, createElement: () => root, querySelector: () => player };
      const captionPlayingVideo = () => null, applyTsukeruUiTheme = () => {};
      ${pick(read(browser, 'content-captions.js'), 'returnFocusToPlayer')}${pick(read(browser, 'content-captions.js'), 'captionSurface')}
      captionSurface('x');
      return { log, press: (type, inMenu, isTrusted = true) => listeners[type].forEach((listener) => listener({ type, isTrusted, stopPropagation() {}, target: { closest: () => (inMenu ? {} : null) } })) };`)();
    const mouse = make();
    mouse.press('mouseup', false);
    assert.deepEqual(mouse.log, ['blur', 'player true']);
    const others = make();
    others.press('mouseup', true);
    others.press('click', false);
    others.press('keydown', false);
    others.press('mouseup', false, false);
    assert.deepEqual(others.log, [], 'menus, the keyboard and the page itself do not move it');
  });

  test(`${browser} the second language loads without touching the captions on screen, and by the player only as a last resort`, async () => {
    const page = read(browser, 'page-captions.js');
    const run = async (lang, bodies, tracks = [{ languageCode: 'ja', baseUrl: '/api/timedtext?v=one&lang=ja&sig=1' }, { languageCode: 'en-GB', baseUrl: '/api/timedtext?v=one&lang=en-GB&sig=2' }]) => {
      const posted = [], fetched = [], options = [], listeners = {};
      const box = { style: { opacity: '' } };
      const player = { getPlayerResponse: () => ({ videoDetails: { videoId: 'one' }, captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } } }),
        getOption: () => ({ languageCode: 'ja' }), querySelector: () => box,
        setOption: (_, __, track) => { options.push([track.languageCode, track.translationLanguage?.languageCode, box.style.opacity]); if (options.length === 1) window.fetch(`/api/timedtext?v=one&lang=ja&fmt=json3&tlang=${track.translationLanguage?.languageCode}`); } };
      const window = { postMessage: (data) => posted.push(data), addEventListener: (type, listener) => { listeners[type] = listener; },
        fetch: async (url) => { const text = bodies.shift() ?? ''; fetched.push(String(url)); return { ok: true, headers: { get: () => null }, text: async () => text, clone: () => ({ text: async () => text }) }; } };
      class XMLHttpRequest { open() {} send() {} }
      new Function('window', 'document', 'location', 'performance', 'XMLHttpRequest', page)(window, { addEventListener() {}, getElementById: () => player },
        { hostname: 'www.youtube.com', href: 'https://www.youtube.com/watch?v=one', origin: 'https://www.youtube.com', pathname: '/watch' },
        { getEntriesByType: () => [{ name: 'https://www.youtube.com/api/timedtext?v=one&lang=ja&fmt=json3&pot=token&kind=asr' }] }, XMLHttpRequest);
      listeners.message({ source: window, data: { source: 'tsukeru-content-captions', kind: 'youtube-second-request', video: 'one', lang } });
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { posted: posted.map((data) => [data.kind, data.track.lang, data.body]), asked: fetched.map((url) => Object.fromEntries(new URL(url, 'https://www.youtube.com').searchParams)), options };
    };
    const own = await run('en', ['hello']);
    assert.deepEqual(own.posted, [['youtube-second', 'en', 'hello']]);
    assert.deepEqual(own.asked, [{ v: 'one', lang: 'en-GB', sig: '2', fmt: 'json3', pot: 'token' }]);
    assert.deepEqual(own.options, [], 'the captions on screen stay as they are');
    const translated = await run('zh-Hant', ['你好']);
    assert.deepEqual([translated.asked[0].lang, translated.asked[0].tlang], ['ja', 'zh-Hant']);
    const written = await run('fr', ['salut'], [{ languageCode: 'ja', kind: 'asr', baseUrl: '/api/timedtext?v=one&lang=ja&kind=asr' }, { languageCode: 'ja', baseUrl: '/api/timedtext?v=one&lang=ja&sig=3' }]);
    assert.equal(written.asked[0].sig, '3', 'translated from the written captions');
    const fallback = await run('fr', ['', 'bonjour']);
    assert.deepEqual(fallback.posted, [['youtube-second', 'fr', 'bonjour']]);
    assert.deepEqual(fallback.options, [['ja', 'fr', '0.01'], ['ja', undefined, '0.01']], 'hidden while the player changes tracks');
    const elsewhere = await run('en', [], [{ languageCode: 'en', baseUrl: 'https://other.test/api/timedtext?v=one&lang=en' }]);
    assert.equal(elsewhere.asked.some((query) => query.pot), false, 'never another host');
  });

  test(`${browser} the second language is the chosen one, else the reader's, among those the video can show`, () => {
    const choose = new Function('site', 'display', 'chosen', 'tracks', `
      const CAPTION_SECOND_LANGUAGES = ['en', 'es', 'pt-BR', 'zh-Hans', 'zh-Hant']; const currentSite = site; const captionSecondChoice = { language: chosen };
      const TsukeruI18n = { language: () => display }; const captionToolsVideo = () => ({ textTracks: tracks.map((language) => ({ kind: 'subtitles', language })) });
      ${['captionLanguageKey', 'secondTextTracks', 'secondLanguageChoices', 'secondLanguage', 'secondLanguageMatches', 'secondTextTrack', 'canOfferSecondLanguage'].map((name) => pick(study, name)).join('')}
      return [secondLanguage(), secondTextTrack()?.language ?? null, canOfferSecondLanguage()];`);
    assert.deepEqual(choose('youtube', 'ja', '', []), ['en', null, true]);
    assert.deepEqual(choose('youtube', 'zh-TW', '', []), ['zh-Hant', null, true]);
    assert.deepEqual(choose('youtube', 'en', 'pt-BR', []), ['pt-BR', null, true]);
    assert.deepEqual(choose('other', 'ko', 'es', ['ja', 'en-US', 'es-419']), ['es-419', 'es-419', true]);
    assert.deepEqual(choose('other', 'ko', '', ['ja', 'fr']), ['fr', 'fr', true], 'a language the player has');
    assert.deepEqual(choose('other', 'en', '', ['ja']), ['en', null, false]);
  });
}
