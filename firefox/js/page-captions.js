/*
Module: page-captions
Purpose: Runs in the page itself (not the extension's isolated world) on YouTube (including its players embedded on other sites), Netflix, and the other streaming sites in the manifest (TVer, ABEMA, Prime Video, Disney+, U-NEXT, Hulu Japan), and passes the Japanese subtitle file the site's own player downloads to Tsukeru's content script, so upcoming lines can get furigana before they show. On YouTube it also passes the languages of the video's caption tracks, so Tsukeru can tell a reader that Japanese captions exist but are turned off, and turns them on in the player when the reader asks Tsukeru to.

Inputs:
- Responses to the player's own requests: YouTube's `/api/timedtext` (`fmt=json3`, Japanese tracks only) and Netflix's TTML subtitle files (an XML `<tt>` document in Japanese). On the other sites: any response named or typed as a subtitle file whose text has kana.
- The content script's request for the YouTube video's Japanese subtitle file (`youtube-lines-request`), which the player may have loaded before the content script listened.
- The content script's request for a second subtitle language on YouTube (`youtube-second-request`, asked for by the reader).
- On YouTube, the player's own caption track list (`getPlayerResponse()`), read when a video plays or when the content script asks (`youtube-tracks-request`), and the content script's request to turn Japanese captions on (`youtube-japanese-on`, for the video on screen).

Outputs:
- One `window.postMessage` per subtitle file to this window's own origin: `{ source: 'tsukeru-page-captions', kind, track, body }`, where `kind` is `youtube-json3`, `youtube-second` (the second language), `netflix-ttml` or `site-subtitles` (whose `track.group` is the file's folder, to join a track's parts), `track` names the video and language only, and `body` is the file's text; or `kind` `youtube-tracks`, whose `body` is a JSON list of the video's tracks as `{ lang, auto }` (at most 60) and whose `track.lang` is the language showing now, if any.

Side Effects:
- Wraps `XMLHttpRequest.prototype.open`/`send` and `window.fetch` to read matching responses after the player has them. The player's requests are never changed or delayed.
- Keeps the last Japanese YouTube subtitle file for `youtube-lines-request`; one it did not see is loaded again from the address the player used (at most once a video every ten seconds).
- On `youtube-second-request`, loads that language (or YouTube's own translation into it) from the video's track address, as the player would. Only when that gives nothing does the player load it itself for a moment, with its captions hidden, before the track that was on is put back.
- On `youtube-japanese-on`, selects the video's Japanese caption track (written captions before automatic ones) in YouTube's player.

Failure Modes:
- Responses that cannot be read (opaque, too large, another format) are ignored; the content script then adds furigana to each line as it shows.
- A site that changes how it loads subtitles stops this capture without breaking playback.

Security Notes:
- Never sends data anywhere: it only posts to the same window, where the page could read it anyway. Request addresses, tokens and cookies are not passed on.
- Any script on the page can send `youtube-japanese-on`; it can only choose a caption track, which the page can do anyway.
- The content script treats every posted message as untrusted page data and validates its shape and size.
*/
(() => {
  if (window.__tsukeruPageCaptions) return;
  window.__tsukeruPageCaptions = true;

  const SOURCE = 'tsukeru-page-captions';
  const MAX_BODY_CHARS = 4 * 1024 * 1024;
  const youtube = /(^|\.)youtube\.com$/.test(location.hostname);
  const netflix = /(^|\.)netflix\.com$/.test(location.hostname);
  // The other streaming sites in the manifest: subtitle files are known by their name or type.
  const SUBTITLE_NAME_RE = /\.(?:vtt|webvtt|srt|ttml2?|dfxp)$/i;
  const SUBTITLE_TYPE_RE = /^(?:text\/vtt|application\/(?:ttml\+xml|x-subrip))\b/i;
  const KANA_RE = /[\u3041-\u3096\u30a1-\u30fa]/;
  const site = !youtube && !netflix;

  function parseUrl(value) {
    try {
      return new URL(String(value), location.href);
    } catch (_) {
      return null;
    }
  }

  /** What a request is: a Japanese YouTube track, a possible Netflix subtitle file, or nothing. */
  function classify(value) {
    const url = parseUrl(value);
    if (!url) return null;
    if (youtube && url.pathname === '/api/timedtext' && url.searchParams.get('fmt') === 'json3') {
      const lang = url.searchParams.get('tlang') || url.searchParams.get('lang') || '';
      if (secondWanted && url.searchParams.get('v') === secondWanted.video && sameLanguage(lang, secondWanted.lang)) {
        return { kind: 'youtube-second', track: { video: secondWanted.video, lang } };
      }
      if (!/^ja\b/i.test(lang)) return null;
      return {
        kind: 'youtube-json3',
        track: {
          video: url.searchParams.get('v') || '',
          lang,
          auto: url.searchParams.get('kind') === 'asr',
        },
      };
    }
    // `named`: the address says subtitles; otherwise the response's type decides.
    if (site && url.protocol === 'https:') {
      return {
        kind: 'site-subtitles',
        named: SUBTITLE_NAME_RE.test(url.pathname),
        // A track's parts share a folder; its address goes no further than this page.
        track: { group: `${url.host}${url.pathname.slice(0, url.pathname.lastIndexOf('/') + 1)}`.slice(0, 300) },
      };
    }
    // Netflix serves subtitle files from its video hosts; the body decides.
    if (netflix && /(^|\.)nflxvideo\.net$/.test(url.hostname)) return { kind: 'netflix-ttml', track: { video: '', lang: 'ja' } };
    return null;
  }

  let secondWanted = null;

  /** A language as YouTube names it for translation: no region, and Chinese by its script. */
  function languageKey(tag) {
    const value = String(tag || '').toLowerCase();
    if (value.split('-')[0] === 'zh') return /hant|tw|hk|mo/.test(value) ? 'zh-Hant' : 'zh-Hans';
    return value.split('-')[0];
  }

  function sameLanguage(one, other) {
    return languageKey(one) === languageKey(other);
  }

  function looksLikeJapaneseTtml(text) {
    const head = text.slice(0, 4000);
    return /^\s*(<\?xml[^>]*>\s*)?<tt[\s>]/.test(head) && /xml:lang="ja/i.test(head);
  }

  function post(match, body) {
    if (typeof body !== 'string' || !body || body.length > MAX_BODY_CHARS) return;
    if (match.kind === 'netflix-ttml' && !looksLikeJapaneseTtml(body)) return;
    if (match.kind === 'site-subtitles' && !KANA_RE.test(body)) return;
    if (netflix) {
      const id = location.pathname.match(/^\/watch\/(\d+)/);
      match.track.video = id ? id[1] : '';
    }
    if (match.kind === 'youtube-json3') lastLines = { track: match.track, body };
    if (match.kind === 'youtube-second') secondWanted?.done?.();
    try {
      window.postMessage({ source: SOURCE, kind: match.kind, track: match.track, body }, location.origin);
    } catch (_) { /* Nothing to pass on. */ }
  }

  // YouTube: the player loads a subtitle file once, often before the content script listens.
  let lastLines = null;
  // The addresses it used, newest last; the browser's own list stops growing on a page with many images.
  const timedtext = [];
  function noteTimedtext(value) {
    const url = youtube ? parseUrl(value) : null;
    if (url?.pathname !== '/api/timedtext') return;
    timedtext.push(url.href);
    if (timedtext.length > 10) timedtext.shift();
  }

  /** The newest subtitle address the player used on this site that `wanted(url)` accepts, or undefined. */
  function loadedTimedtext(wanted) {
    return [...performance.getEntriesByType('resource').map((entry) => entry.name), ...timedtext].reverse().find((name) => {
      const url = parseUrl(name);
      return url?.origin === location.origin && url.pathname === '/api/timedtext' && url.searchParams.get('fmt') === 'json3' && wanted(url);
    });
  }

  let linesAskedAgain = { video: '', at: 0 };
  function postYoutubeLines(video) {
    if (!video) return;
    if (lastLines?.track.video === video) {
      post({ kind: 'youtube-json3', track: lastLines.track }, lastLines.body);
      return;
    }
    if (linesAskedAgain.video === video && Date.now() - linesAskedAgain.at < 10000) return;
    const loaded = loadedTimedtext((url) => {
      const match = classify(url.href);
      return match?.kind === 'youtube-json3' && match.track.video === video;
    });
    if (!loaded) return;
    linesAskedAgain = { video, at: Date.now() };
    // This page's own fetch, wrapped below, passes the answer on.
    window.fetch(loaded).catch(() => {});
  }

  // YouTube: the languages of the video's caption tracks, posted once per video and track list
  // (again when the content script asks, since it may start listening after a video plays).
  let tracksPosted = '';
  function postYoutubeTracks(force = false) {
    try {
      const player = document.getElementById('movie_player');
      const response = typeof player?.getPlayerResponse === 'function' ? player.getPlayerResponse() : null;
      const video = String(response?.videoDetails?.videoId || '').slice(0, 64);
      if (!video) return;
      const tracks = youtubeTrackList(response).map((track) => ({
        lang: String(track?.languageCode || '').slice(0, 16),
        auto: track?.kind === 'asr',
      }));
      const body = JSON.stringify(tracks);
      if (!force && tracksPosted === `${video}:${body}`) return;
      tracksPosted = `${video}:${body}`;
      const showing = typeof player.getOption === 'function' ? player.getOption('captions', 'track') : null;
      const lang = String(showing?.languageCode || '').slice(0, 16);
      window.postMessage({ source: SOURCE, kind: 'youtube-tracks', track: { video, lang }, body }, location.origin);
    } catch (_) { /* The tip and counters then do without the track list. */ }
  }

  function youtubeTrackList(response) {
    const list = response?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
    return (Array.isArray(list) ? list : []).slice(0, 60);
  }

  /** The reader pressed Tsukeru's button: choose the Japanese track of the video on screen. */
  function turnOnJapanese(video) {
    try {
      const player = document.getElementById('movie_player');
      const response = typeof player?.getPlayerResponse === 'function' ? player.getPlayerResponse() : null;
      if (!video || response?.videoDetails?.videoId !== video || typeof player.setOption !== 'function') return;
      const japanese = youtubeTrackList(response).filter((track) => /^ja\b/i.test(track?.languageCode || ''));
      const track = japanese.find((item) => item.kind !== 'asr') || japanese[0];
      if (!track) return;
      if (typeof player.loadModule === 'function') player.loadModule('captions');
      player.setOption('captions', 'track', { languageCode: track.languageCode, ...(track.kind === 'asr' && { kind: 'asr' }) });
    } catch (_) { /* The content script sees that nothing changed and says so. */ }
  }
  /**
   * The reader asked for a second language: load the video's own track in it, or YouTube's
   * translation of the Japanese one, without touching the captions on screen.
   */
  async function loadSecondLanguage(video, lang) {
    try {
      const player = document.getElementById('movie_player');
      const response = typeof player?.getPlayerResponse === 'function' ? player.getPlayerResponse() : null;
      if (!/^[a-zA-Z-]{2,10}$/.test(lang) || response?.videoDetails?.videoId !== video) return;
      // Written captions before automatic ones, also as the source of a translation.
      const list = youtubeTrackList(response).sort((one, other) => (one?.kind === 'asr') - (other?.kind === 'asr'));
      const own = list.find((track) => sameLanguage(track?.languageCode || '', lang));
      const source = own || list.find((track) => /^ja\b/i.test(track?.languageCode || '')) || list[0];
      const found = source && (await fetchSecondLanguage(video, lang, source, Boolean(own)) || await playSecondLanguage(player, video, lang, source, Boolean(own)));
      // An empty file: the content script says there are no subtitles in that language.
      if (!found) post({ kind: 'youtube-second', track: { video, lang } }, '{}');
    } catch (_) { /* The strip stays hidden. */ }
  }

  /** The track's own address, completed with what the player added to the one it loaded. */
  async function fetchSecondLanguage(video, lang, source, own) {
    try {
      const url = parseUrl(source.baseUrl || '');
      const loaded = loadedTimedtext((other) => other.searchParams.get('v') === video);
      if (!loaded || url?.origin !== location.origin || url.pathname !== '/api/timedtext' || url.searchParams.get('v') !== video) return false;
      for (const [name, value] of parseUrl(loaded).searchParams) {
        if (!url.searchParams.has(name) && !['lang', 'name', 'kind', 'tlang'].includes(name)) url.searchParams.set(name, value);
      }
      url.searchParams.set('fmt', 'json3');
      if (!own) url.searchParams.set('tlang', languageKey(lang));
      const response = await pageFetch.call(window, url.href);
      const body = response.ok ? await response.text() : '';
      if (!body) return false;
      post({ kind: 'youtube-second', track: { video, lang } }, body);
      return true;
    } catch (_) {
      return false;
    }
  }

  /** YouTube's player loads the track itself, its captions hidden meanwhile, then goes back to the one that was on. */
  function playSecondLanguage(player, video, lang, source, own) {
    const before = typeof player.setOption === 'function' ? player.getOption('captions', 'track') : null;
    if (!before?.languageCode) return false;
    return new Promise((resolve) => {
      const box = player.querySelector?.('.ytp-caption-window-container');
      const finish = (found) => {
        if (!secondWanted) return;
        clearTimeout(timer);
        secondWanted = null;
        try { player.setOption('captions', 'track', before); } catch (_) { /* The reader can choose it again. */ }
        setTimeout(() => { if (box) box.style.opacity = ''; }, 300);
        resolve(found);
      };
      const timer = setTimeout(() => finish(false), 1500);
      secondWanted = { video, lang, done: () => finish(true) };
      // Not quite invisible, so Tsukeru still reads the Japanese line that comes back.
      if (box) box.style.opacity = '0.01';
      player.setOption('captions', 'track', {
        languageCode: source.languageCode,
        ...(source.kind === 'asr' && { kind: 'asr' }),
        ...(!own && { translationLanguage: { languageCode: languageKey(lang) } }),
      });
    });
  }

  if (youtube) {
    document.addEventListener('playing', () => setTimeout(postYoutubeTracks, 0), true);
    window.addEventListener('message', (event) => {
      if (event.source !== window || event.data?.source !== 'tsukeru-content-captions') return;
      if (event.data.kind === 'youtube-tracks-request') postYoutubeTracks(true);
      else if (event.data.kind === 'youtube-lines-request') postYoutubeLines(String(event.data.video || ''));
      else if (event.data.kind === 'youtube-japanese-on') turnOnJapanese(event.data.video);
      else if (event.data.kind === 'youtube-second-request') loadSecondLanguage(String(event.data.video || ''), String(event.data.lang || ''));
    });
  }

  function decode(buffer) {
    // A subtitle file is small; skip anything that could not be one.
    if (!buffer || buffer.byteLength > MAX_BODY_CHARS) return '';
    try {
      return new TextDecoder('utf-8').decode(buffer);
    } catch (_) {
      return '';
    }
  }

  const requests = new WeakMap();
  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function tsukeruOpen(method, url, ...rest) {
    try {
      noteTimedtext(url);
      const match = classify(url);
      if (match) requests.set(this, match);
      else requests.delete(this);
    } catch (_) { /* Never get in the player's way. */ }
    return open.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function tsukeruSend(...args) {
    const match = requests.get(this);
    if (match) {
      this.addEventListener('load', () => {
        try {
          if (this.status < 200 || this.status >= 300) return;
          if (match.named === false && !SUBTITLE_TYPE_RE.test(this.getResponseHeader('content-type') || '')) return;
          const type = this.responseType;
          if (type === '' || type === 'text') post(match, this.responseText);
          else if (type === 'arraybuffer') post(match, decode(this.response));
          else if (type === 'json' && this.response) post(match, JSON.stringify(this.response));
        } catch (_) { /* Ignored; lines get furigana as they show. */ }
      }, { once: true });
    }
    return send.apply(this, args);
  };

  const pageFetch = window.fetch;
  if (typeof pageFetch === 'function') {
    window.fetch = function tsukeruFetch(input, init) {
      const result = pageFetch.apply(this, arguments);
      try {
        const address = input instanceof URL ? input.href : typeof input === 'string' ? input : input?.url;
        noteTimedtext(address);
        const match = classify(address);
        if (match) {
          result.then((response) => {
            if (!response?.ok) return;
            if (match.named === false && !SUBTITLE_TYPE_RE.test(response.headers?.get?.('content-type') || '')) return;
            const length = Number(response.headers?.get?.('content-length'));
            if (Number.isFinite(length) && length > MAX_BODY_CHARS) return;
            response.clone().text().then((body) => post(match, body)).catch(() => {});
          }).catch(() => {});
        }
      } catch (_) { /* Never get in the player's way. */ }
      return result;
    };
  }
})();
