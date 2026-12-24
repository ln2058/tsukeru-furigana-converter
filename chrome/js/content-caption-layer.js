/*
Module: content-caption-layer
Purpose: Show Japanese subtitles with furigana in Tsukeru's own caption layer over a video, where the site's captions cannot hold furigana: videos whose subtitle track the browser draws itself (`<track>`, hls.js and similar players), players that draw captions as page text (known ones by their caption box, others by finding a box over the video whose Japanese text changes like captions do), and Netflix. Also finds the subtitle file (WebVTT, SRT or TTML) a player drew its own captions from, so they can be processed ahead.

Inputs:
- The page's `<video>` elements and their text tracks (only a track the reader turned on and that is Japanese).
- Netflix subtitle cues from content-caption-cues (parsed TTML), and Netflix's own caption box (`.player-timedtext`), whose line tells which cues to show (Netflix restarts its video's clock after an ad, so the clock offset is set from it).
- Resource timing entries for subtitle files (`.vtt`, `.webvtt`, `.srt`, `.ttml`, `.dfxp`) the page already loaded.
- For a player Tsukeru does not know, the text in the video's player box, sampled once a second while a watched video plays (from content-captions), `CAPTION_OVERLAY_MAX_SCANS` times a video and then once every `CAPTION_OVERLAY_SLOW_EVERY` seconds, `CAPTION_OVERLAY_MAX_NODES` text nodes a time, open shadow roots in the player included.
- Processed lines from content-caption-cues and the caption allowance from content-captions.

Outputs:
- One caption layer element per video (inside the player box, above its overlays, or in its fullscreen element) with the active cue's lines. In an unknown player it goes last in the whole player box; when a new line's words are still covered (a hit test at the line), it moves up to the box that holds both the video and what covers it, a few times at most and never beyond about the player's size: furigana where processed, plain text otherwise, and the author's own furigana kept as written.
- For players that draw captions as page text (JW Player, Video.js, Plyr, ...), the same layer shows the text of the player's caption box, which is hidden meanwhile (`data-tsukeru-player-captions` on the page); the player's own box is never changed, since such players redraw it at will. A box found over an unknown player's video is marked `data-tsukeru-caption-box` so content.css can hide it the same way, and content-captions is told (`captionFoundVia`).
- Cue lists handed to content-caption-cues for processing ahead.

Side Effects:
- Sets a Japanese text track the reader turned on to `hidden` while the layer shows it (the browser stops drawing it but keeps its cues), and back to `showing` when furigana is cleared or the video itself goes fullscreen.
- On Netflix, marks the page (`data-tsukeru-netflix-captions`) so content.css hides Netflix's own caption box, only while the layer shows the same line; sets content-caption-cues' clock offset.
- Gives a static player box `position: relative` so the layer can sit over the video.
- Adds one style element to a shadow root whose caption box is hidden, removed when furigana is cleared.
- Fetches at most a few subtitle files the page already loaded (normally from the browser's cache).

Failure Modes:
- A video that goes fullscreen by itself cannot show a layer; its track is shown again by the browser, without furigana, until fullscreen ends.
- A Netflix line that is not in the cue list (or not matched to it) shows in Netflix's own captions, without furigana.
- Subtitles drawn as pictures (burned in, or styled ASS subtitles on a canvas) have no text: nothing is shown, and a styled-subtitle player gets a one-time hint.
- An unknown player's caption box that never shows two different lines in the same place is not found; one replaced for each line needs three, each steady for two looks. Captions there show without furigana, as before.
- A video inside a web component gets the layer beside the component, only when the box around it is about the video's size; while the component is fullscreen its own captions show, without furigana.

Security Notes:
- Cue text is set as text; processed HTML goes through the shared sanitizer (sanitizeHtmlFragment) before insertion.
- Subtitle file fetches go only to https addresses the page itself loaded, are bounded in size and count, carry no credentials or extension data, and are parsed as text only.
- Searching for an unknown player's caption box reads text only inside the video's player box, never the whole page, and skips Tsukeru's own elements and controls.
*/

const CAPTION_LAYER_CLASS = 'tsukeru-caption-layer';
const CAPTION_LAYER_TICK_MS = 250;
const CAPTION_VTT_MAX = 6;
// Times a layer may move up to get above what covers its words, per video.
const CAPTION_LAYER_MAX_LIFTS = 4;
const CAPTION_VTT_MAX_CHARS = 2 * 1024 * 1024;
// Subtitle files a player may load: WebVTT, SRT and TTML (also DFXP); the body decides how it is read.
const CAPTION_SUBTITLE_FILE_RE = /^https:\/\/[^/]+\/[^?#]*\.(?:vtt|webvtt|srt|ttml2?|dfxp)(?:[?#]|$)/i;
const CAPTION_SRT_RE = /^\uFEFF?\s*\d+\s*\n\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->/;
// An unknown player's caption box: looked for once a second this often a video, then only now and then
// (captions may start late), in this many text nodes a time.
const CAPTION_OVERLAY_MAX_SCANS = 120;
const CAPTION_OVERLAY_SLOW_EVERY = 10;
const CAPTION_OVERLAY_MAX_TICKS = 7200;
const CAPTION_OVERLAY_MAX_NODES = 400;
const CAPTION_OVERLAY_MAX_VISITED = 5000;
const CAPTION_OVERLAY_MAX_SPOTS = 20;
const CAPTION_OVERLAY_MAX_CHARS = 160;
// The same box shows this many different Japanese lines, in about the same place, before it counts as captions.
const CAPTION_OVERLAY_CONFIRM_LINES = 2;
// A player that makes a new box for each line needs more lines, each seen twice without moving (a comment moves).
const CAPTION_OVERLAY_CONFIRM_REPLACED = 3;
const CAPTION_OVERLAY_NEAR = 0.15;
const CAPTION_OVERLAY_STEADY = 0.02;
const CAPTION_OVERLAY_COMMENT_RE = /danmaku|danmu|comment|chat/i;
// A found box that went away between lines is waited for this long before it is let go.
const CAPTION_OVERLAY_LOST_MS = 20000;
const CAPTION_BOX_ATTR = 'data-tsukeru-caption-box';
const CAPTION_BOX_STYLE_ATTR = 'data-tsukeru-caption-style';
// A box among more Japanese siblings than this is a comment stream (danmaku), not captions.
const CAPTION_OVERLAY_MAX_SIBLINGS = 4;
// Comments flowing over a video (PLAYER_COMMENT_SELECTOR in content-dom) are never caption lines, also when pinned at the bottom.
const CAPTION_OVERLAY_SKIP = '.bili-danmaku-x-dm, .tsukeru-caption-layer, .tsukeru-caption-tools, [class*="tsukeru-"], button, a, input, select, textarea, [role="button"], [role="slider"], [role="menu"], [contenteditable="true"], rt, rp, script, style';
// Caption boxes that players draw as page text; content-dom adds furigana to them in place.
const CAPTION_PLAYER_CONTAINERS = [
  '.jw-captions', '.vjs-text-track-display', '.plyr__captions', '.art-subtitle', '.dplayer-subtitle',
  '.shaka-text-container', '.mejs__captions-layer', '.fp-captions', '.jw-subs',
];
const CAPTION_JAPANESE_LANG_RE = /^ja\b|^jpn?$/i;
const CAPTION_JAPANESE_LABEL_RE = /japanese|日本語|にほんご|일본어|日语|日語/i;
const CAPTION_STYLED_RENDERER_RE = /jassub|libass|octopus|subtitles?-?canvas|ass-?render/i;

const captionLayers = new Map(); // video -> { root, track, kind }
let captionLayerTimer = 0;
let captionVttLookedUp = false;
let captionStyledHintShown = false;
let captionOverlayScans = 0;
// Places over the video where Japanese text showed: the box, its lines, and where (at most CAPTION_OVERLAY_MAX_SPOTS).
let captionOverlaySpots = [];
// The watched video these belong to (its source): another one, such as the next episode, starts over.
let captionLayerVideoKey = '';
// Subtitle files already used for an earlier video on this page.
const captionVttUsed = new Set();
// Shadow roots given the rule that hides a found caption box.
const captionStyledRoots = new Set();
let netflixCaptionObserver = null;

// Player boxes: the layer goes in the player itself, above its own overlays, so its words can be clicked.
const CAPTION_LAYER_PLAYER_BOXES = '.jwplayer, .video-js, .plyr, .art-video-player, .dplayer, .shaka-video-container, .mejs__container, .flowplayer';

/** The video, or, for a video inside web components, the outermost component's element in the page itself. */
function captionLightAnchor(video) {
  let node = video;
  for (let root = node.getRootNode?.(); root?.host; root = node.getRootNode()) node = root.host;
  return node;
}

/** Whether a box is about the video's size, so a layer in it lies over the video. */
function captionBoxFits(rect, videoRect) {
  return rect.width <= videoRect.width * 1.3 + 40 && rect.height <= videoRect.height * 1.3 + 40;
}

function captionLayerVideoHost(video, entry = null) {
  const fullscreen = document.fullscreenElement;
  const anchor = captionLightAnchor(video);
  if (fullscreen && fullscreen !== anchor && fullscreen.contains(anchor)) return fullscreen;
  if (anchor !== video) {
    // content.css does not reach into a component: the layer goes beside it, in a box of the video's size.
    if (fullscreen) return null;
    const videoRect = video.getBoundingClientRect();
    const box = videoPlayerBox(anchor, videoRect);
    return box && captionBoxFits(box.getBoundingClientRect(), videoRect) ? box : null;
  }
  // Netflix's click and controls overlays are later siblings of the video's own box and cover it:
  // the layer goes after them in the whole player (also its fullscreen element).
  if (isNetflixPage()) return video.closest('.watch-video') || video.parentElement;
  // A box the layer moved up to, so that its words can be clicked (liftCaptionLayer).
  if (entry?.host?.isConnected && entry.host.contains(video)) return entry.host;
  // Players draw their own overlays (clicks, controls, comments) over the video's own box:
  // the layer goes last in the whole player box.
  return video.closest(CAPTION_LAYER_PLAYER_BOXES) || videoPlayerBox(video) || video.parentElement;
}

function mountCaptionLayer(entry, video) {
  if (document.fullscreenElement === video) {
    // A layer cannot show over a video that is fullscreen by itself: let the browser draw the track.
    if (entry.track) entry.track.mode = 'showing';
    entry.root.remove();
    return false;
  }
  if (entry.track && entry.track.mode !== 'hidden') entry.track.mode = 'hidden';
  const host = captionLayerVideoHost(video, entry);
  if (!host) return false;
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  if (entry.root.parentNode !== host) host.appendChild(entry.root);
  return true;
}

function createCaptionLayer(kind) {
  const root = document.createElement('div');
  root.className = CAPTION_LAYER_CLASS;
  root.dataset.kind = kind;
  // Tsukeru's own text: never processed as page text, but its words open the dictionary.
  root.setAttribute('data-no-furigana', 'true');
  root.setAttribute('lang', 'ja');
  root.setAttribute('aria-live', 'off');
  return root;
}

function appendCaptionPart(line, part, gateOpen) {
  const wrap = (node) => {
    if (!part.slanted && !part.emphasis) return node;
    const span = document.createElement('span');
    if (part.slanted) span.classList.add('tsukeru-caption-slanted');
    if (part.emphasis) span.classList.add('tsukeru-caption-emphasis');
    span.append(node);
    return span;
  };
  if (typeof part.base === 'string') {
    // The author's own furigana, shown as written.
    const ruby = document.createElement('ruby');
    const rt = document.createElement('rt');
    ruby.append(document.createTextNode(part.base));
    rt.textContent = part.ruby || '';
    ruby.append(rt);
    line.append(wrap(ruby));
    return null;
  }
  const html = gateOpen ? captionPieceHtml(part.text) : null;
  if (html !== null) {
    const span = document.createElement('span');
    span.setAttribute('data-tsukeru-wrapper', '1');
    span.append(sanitizeHtmlFragment(html));
    line.append(wrap(span));
    return null;
  }
  line.append(wrap(document.createTextNode(part.text)));
  return gateOpen && captionHasJapanese(part.text) ? part.text : null;
}

/** Draw the given cues in a layer; returns lines still waiting for processing. */
function renderCaptionCues(root, cues) {
  const signature = cues.map((cue) => `${cue.start}|${cue.text}`).join('\n');
  const gateOpen = captionGateOpen();
  const waiting = [];
  if (root.dataset.signature === signature && root.dataset.ready === 'true' && root.dataset.gate === String(gateOpen)) return waiting;
  root.dataset.signature = signature;
  root.dataset.gate = String(gateOpen);
  const boxes = [];
  for (const cue of cues) {
    const box = document.createElement('p');
    box.className = 'tsukeru-caption-cue';
    if (cue.vertical) box.dataset.vertical = 'true';
    if (cue.top) box.dataset.top = 'true';
    if (cue.align === 'start' || cue.align === 'left') box.dataset.align = 'start';
    for (const parts of cue.lines) {
      const line = document.createElement('span');
      line.className = 'tsukeru-caption-line';
      for (const part of parts) {
        const missing = appendCaptionPart(line, part, gateOpen);
        if (missing) waiting.push(missing);
      }
      box.append(line);
    }
    boxes.push(box);
  }
  root.replaceChildren(...boxes);
  root.dataset.ready = waiting.length ? 'false' : 'true';
  if (cues.length) noteCaptionText();
  return waiting;
}

function activeCuesAt(cues, time) {
  const active = [];
  for (const cue of cues) {
    if (cue.start > time) break;
    if (cue.end > time) active.push(cue);
  }
  return active;
}

// ── Videos whose browser-drawn track gets the layer ──────────────────────────

function isJapaneseTrack(track) {
  if (!track || !['subtitles', 'captions'].includes(track.kind)) return false;
  if (CAPTION_JAPANESE_LANG_RE.test(track.language || '') || CAPTION_JAPANESE_LABEL_RE.test(track.label || '')) return true;
  // Unlabelled tracks: mostly Japanese text in the first cues.
  const sample = Array.from(track.cues || []).slice(0, 20).map((cue) => cue.text || '').join('');
  return sample.length > 0 && (sample.match(JAPANESE_CHAR_GLOBAL_RE) || []).length / sample.length > 0.3;
}

function playerCaptionContainer(video) {
  for (const selector of CAPTION_PLAYER_CONTAINERS) {
    let node = video;
    // The player box is a few levels up; look no further than that.
    for (let depth = 0; node && depth < 5; depth += 1, node = node.parentElement) {
      const found = node.querySelector?.(selector);
      if (found) return found;
    }
  }
  return null;
}

/** Find a Japanese track the reader turned on, and decide how its captions get furigana. */
function bindVideoTextTracks(video) {
  if (!isFuriganaActive || currentSite === 'youtube' || isNetflixPage()) return;
  const tracks = Array.from(video.textTracks || []);
  const known = captionLayers.get(video);
  // The reader's own file stays until they leave the video.
  if (known?.kind === 'reader') return;
  const container = playerCaptionContainer(video);
  const track = known?.track && tracks.includes(known.track)
    ? known.track
    : tracks.find((item) => item.mode === 'showing' && isJapaneseTrack(item))
      || tracks.find((item) => item.mode === 'hidden' && isJapaneseTrack(item) && container);
  if (track) {
    const cues = cuesFromTextTrack(track);
    // The key stays the same while a stream adds cues, so lines already processed are kept.
    if (cues.length) setCaptionCueTrack(`track:${track.language}:${track.label}`, 'track', cues);
  }
  // A player that draws captions as page text redraws them whenever it likes: show its text in the layer instead.
  if (container) {
    mirrorPlayerCaptions(video, container);
    return;
  }
  if (!track) return;
  if (!known) {
    const entry = { root: createCaptionLayer('track'), track, kind: 'track' };
    captionLayers.set(video, entry);
    track.addEventListener('cuechange', () => renderVideoLayer(video));
  }
  startCaptionLayerTimer();
  renderVideoLayer(video);
}

function renderVideoLayer(video) {
  const entry = captionLayers.get(video);
  if (!entry || !isFuriganaActive || !video.isConnected) return;
  const mounted = mountCaptionLayer(entry, video);
  if (entry.overlay) {
    if (!entry.container.isConnected && !followOverlayBox(video, entry)) return;
    // Without a layer over the video the player's own captions must show.
    entry.container.toggleAttribute(CAPTION_BOX_ATTR, mounted);
  }
  if (!mounted) {
    entry.root.remove();
    return;
  }
  let cues;
  if (entry.kind === 'mirror') {
    if (!entry.overlay && !entry.container.isConnected) entry.container = playerCaptionContainer(video) || entry.container;
    // The player's caption box is hidden, so its lines are read from its elements (innerText skips hidden text).
    const cue = entry.container.isConnected || !entry.overlay ? plainCue(0, 1, captionBoxText(entry.container)) : null;
    cues = cue ? [cue] : [];
    if (cue && !captionCueTrack) findPlayerSubtitleFile(cue.text);
    if (cue && ['vtt', 'site'].includes(captionCueTrack?.source)) alignCaptionClock(cue.text, video);
  } else if (entry.kind === 'reader') {
    cues = captionCueTrack?.source === 'reader' ? activeCuesAt(captionCueTrack.cues, captionCueTime(video)) : [];
  } else if (entry.kind === 'netflix') {
    // Netflix's own box is hidden only while the layer shows the same line; otherwise it shows as usual.
    cues = netflixCuesShowing(video);
    document.documentElement.toggleAttribute('data-tsukeru-netflix-captions', Boolean(cues));
    cues = cues || [];
  } else {
    const active = Array.from(entry.track?.activeCues || []);
    cues = active.map((cue) => plainCue(cue.startTime, cue.endTime, stripVttTags(cue.text || ''))).filter(Boolean);
  }
  const waiting = renderCaptionCues(entry.root, cues);
  if (waiting.length) requestCaptionPieces(waiting);
  if (cues.length && entry.liftChecked !== entry.root.dataset.signature) {
    entry.liftChecked = entry.root.dataset.signature;
    liftCaptionLayer(entry, video);
  }
}

/**
 * A new line's words are covered by something of the player's (a click or
 * controls overlay): move the layer last into the box that holds both the
 * video and what covers it, so the words can be clicked. Never beyond about
 * the player's size, and only a few times a video.
 */
function liftCaptionLayer(entry, video) {
  if ((entry.lifts || 0) >= CAPTION_LAYER_MAX_LIFTS || document.fullscreenElement) return;
  const cue = entry.root.querySelector('.tsukeru-caption-cue');
  const rect = cue?.getBoundingClientRect();
  if (!rect?.width || !rect.height) return;
  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
  // Off screen, on the layer, or under Tsukeru's own popups: nothing to do.
  if (!hit || entry.root.contains(hit) || hit.closest('[class*="tsukeru-"]')) return;
  entry.lifts = (entry.lifts || 0) + 1;
  const videoRect = video.getBoundingClientRect();
  let host = entry.root.parentElement;
  for (let depth = 0; host && depth < 6 && !host.contains(hit); depth += 1) host = host.parentElement;
  if (!host || host === document.body || host === document.documentElement || !host.contains(video)) return;
  const box = host.getBoundingClientRect();
  // Something over the whole page (a dialog, a banner) is not the player's: leave the layer where it is.
  if (box.width > videoRect.width * 1.6 + 80 || box.height > videoRect.height * 1.6 + 80) return;
  entry.host = host;
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  // Last in the box, after what covers it (also when the box is the same and the overlay came later).
  host.appendChild(entry.root);
}

/** A caption box's text with its line breaks: <br>, and each line or cue element on its own line. */
function captionBoxText(box) {
  let text = '';
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        text += child.nodeValue;
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        // Readings added to the box as page text are not part of the line.
        if (child.tagName === 'RT' || child.tagName === 'RP') continue;
        if (child.tagName === 'BR') {
          text += '\n';
          continue;
        }
        const line = /^(DIV|P|LI)$/.test(child.tagName) || /(cue|line)/i.test(String(child.className || ''));
        if (line) text += '\n';
        walk(child);
        if (line) text += '\n';
      }
    }
  };
  walk(box);
  return text;
}

/**
 * A player that draws captions as page text (JW Player, Video.js, ...): hide
 * its caption box and show the same lines in the layer, which the player
 * never redraws and whose words can be clicked.
 */
function mirrorPlayerCaptions(video, container, { overlay = false } = {}) {
  const known = captionLayers.get(video);
  if (known?.kind === 'mirror' && known.container === container) return;
  known?.observer?.disconnect();
  known?.root.remove();
  if (known?.overlay) known.container.removeAttribute(CAPTION_BOX_ATTR);
  const entry = { root: createCaptionLayer('mirror'), track: null, kind: 'mirror', container, overlay };
  entry.observer = new MutationObserver(() => renderVideoLayer(video));
  if (overlay) {
    // Where it is over the video, to know the box that replaces it for the next line.
    entry.place = captionOverlayPlace(container.getBoundingClientRect(), video.getBoundingClientRect());
    bindOverlayBox(entry, container);
  } else {
    entry.observer.observe(container, { childList: true, subtree: true, characterData: true });
  }
  captionLayers.set(video, entry);
  document.documentElement.setAttribute('data-tsukeru-player-captions', 'true');
  renderVideoLayer(video);
}

/** A box found by its look has no known class: mark it so it is hidden while the layer shows its lines, and watch it. */
function bindOverlayBox(entry, box) {
  entry.container = box;
  entry.parent = box.parentNode;
  entry.lostAt = 0;
  box.setAttribute(CAPTION_BOX_ATTR, '');
  const scope = box.getRootNode?.();
  // content.css does not reach into a web component: the same rule goes in there once.
  if (scope?.host && !scope.querySelector(`style[${CAPTION_BOX_STYLE_ATTR}]`)) {
    const style = document.createElement('style');
    style.setAttribute(CAPTION_BOX_STYLE_ATTR, '');
    style.textContent = `[${CAPTION_BOX_ATTR}] { visibility: hidden !important; }`;
    scope.appendChild(style);
    captionStyledRoots.add(scope);
  }
  entry.observer.disconnect();
  entry.observer.observe(box, { childList: true, subtree: true, characterData: true });
  if (entry.parent) entry.observer.observe(entry.parent, { childList: true });
}

/**
 * The found box is gone: take the one the player put in the same place for the
 * next line. False once it is let go (its surroundings went too, or no line came for a while).
 */
function followOverlayBox(video, entry) {
  const now = Date.now();
  if (!entry.lostAt) entry.lostAt = now;
  if (!entry.parent?.isConnected || now - entry.lostAt > CAPTION_OVERLAY_LOST_MS) {
    dropOverlayMirror(video, entry);
    return false;
  }
  const videoRect = video.getBoundingClientRect();
  for (const child of Array.from(entry.parent.children).slice(-40)) {
    if (child.matches(CAPTION_OVERLAY_SKIP) || child.querySelector('video, canvas, iframe, button, input')) continue;
    const text = (child.textContent || '').trim();
    if (!text || text.length > CAPTION_OVERLAY_MAX_CHARS || !captionHasJapanese(text)) continue;
    const rect = child.getBoundingClientRect();
    if (!rect.width || !captionPlacesNear(captionOverlayPlace(rect, videoRect), entry.place, CAPTION_OVERLAY_NEAR)) continue;
    bindOverlayBox(entry, child);
    break;
  }
  return true;
}

function dropOverlayMirror(video, entry) {
  entry.observer?.disconnect();
  entry.root.remove();
  entry.container.removeAttribute?.(CAPTION_BOX_ATTR);
  captionLayers.delete(video);
  if (![...captionLayers.values()].some((item) => item.kind === 'mirror')) {
    document.documentElement.removeAttribute('data-tsukeru-player-captions');
  }
  // Look again while the video plays (content-captions' watch drives the search).
  if (typeof startCaptionWatch === 'function') startCaptionWatch();
}

// ── Players Tsukeru does not know: their caption box, found by its look ─────

/** Whether to look for an unknown player's caption box over this video. */
function captionOverlayWanted(video) {
  if (!isFuriganaActive) return false;
  if (currentSite === 'youtube' || isNetflixPage() || captionLayers.has(video)) return false;
  if (videoCaptionContainer?.isConnected || playerCaptionContainer(video)) return false;
  // A track the browser draws is handled by the track layer (bindVideoTextTracks).
  return !Array.from(video.textTracks || []).some((track) => track.mode === 'showing' && isJapaneseTrack(track));
}

/** The player box (content-dom's videoPlayerBox): where an unknown player's caption box is looked for. */
function captionOverlayRoot(video, videoRect) {
  const anchor = captionLightAnchor(video);
  return anchor === video ? videoPlayerBox(video, videoRect) : anchor;
}

/** The player box's text nodes and the tree each is in, open shadow roots included, up to a bound. */
function captionOverlayTexts(root) {
  const texts = [];
  const scopes = [root];
  const shadowOf = typeof openShadowRootOf === 'function' ? openShadowRootOf : () => null;
  const own = shadowOf(root);
  if (own) scopes.push(own);
  let visited = 0;
  while (scopes.length) {
    const scope = scopes.shift();
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      visited += 1;
      if (visited > CAPTION_OVERLAY_MAX_VISITED) return texts;
      if (node.nodeType === Node.ELEMENT_NODE) {
        const inner = shadowOf(node);
        if (inner) scopes.push(inner);
        continue;
      }
      texts.push({ node, scope });
      if (texts.length >= CAPTION_OVERLAY_MAX_NODES) return texts;
    }
  }
  return texts;
}

/** A box's place over the video, as shares of the video's size (so a resize does not move it). */
function captionOverlayPlace(rect, videoRect) {
  return {
    x: (rect.left + rect.width / 2 - videoRect.left) / (videoRect.width || 1),
    y: (rect.top + rect.height / 2 - videoRect.top) / (videoRect.height || 1),
  };
}

function captionPlacesNear(a, b, share) {
  return Math.abs(a.x - b.x) <= share && Math.abs(a.y - b.y) <= share;
}

/** A comment stream's line, by the names on the box or the two around it. */
function captionOverlayComment(box) {
  let node = box;
  for (let depth = 0; node && depth < 3; depth += 1, node = node.parentElement) {
    if (CAPTION_OVERLAY_COMMENT_RE.test(`${node.className} ${node.id}`)) return true;
  }
  return false;
}

/**
 * Note a line seen in a box; true once the place showed enough different lines.
 * A player may keep one box and change its text, or make a new box for each
 * line: then the place counts, once its earlier box is gone, and each line only
 * when a second look finds it unmoved.
 */
function noteCaptionOverlayLine(box, place, text) {
  let spot = captionOverlaySpots.find((item) => item.box === box);
  if (!spot && !captionOverlayComment(box)) {
    spot = captionOverlaySpots.find((item) => !item.box.isConnected && captionPlacesNear(item.place, place, CAPTION_OVERLAY_NEAR));
    if (spot) Object.assign(spot, { box, replaced: true, last: null });
  }
  if (!spot) {
    spot = { box, place, lines: new Set(), replaced: false, last: null };
    captionOverlaySpots = [...captionOverlaySpots, spot].slice(-CAPTION_OVERLAY_MAX_SPOTS);
  }
  // A box that moved across the video (a scrolling comment) starts over.
  if (Math.abs(spot.place.x - place.x) > CAPTION_OVERLAY_NEAR) Object.assign(spot, { place, lines: new Set(), replaced: false, last: null });
  // Lines that differ only in numbers are a countdown or a clock, not captions.
  const line = text.replace(/[0-9０-９:：.．,，]/g, '');
  const steady = spot.last?.line === line && captionPlacesNear(spot.last.place, place, CAPTION_OVERLAY_STEADY);
  spot.last = { line, place };
  const isNew = !spot.lines.has(line);
  if (isNew && (!spot.replaced || steady) && spot.lines.size < CAPTION_OVERLAY_CONFIRM_REPLACED) spot.lines.add(line);
  // Something new over the video while looking only now and then: look closely again for a while.
  if (isNew && captionOverlayScans > CAPTION_OVERLAY_MAX_SCANS) captionOverlayScans = CAPTION_OVERLAY_MAX_SCANS - 20;
  return spot.lines.size >= (spot.replaced ? CAPTION_OVERLAY_CONFIRM_REPLACED : CAPTION_OVERLAY_CONFIRM_LINES);
}

/** Another video on the same page (the next episode): look for its captions and its subtitle file afresh. */
function captionLayerWatchVideo(video) {
  const key = video.currentSrc || video.src || location.href;
  if (key === captionLayerVideoKey) return;
  const first = !captionLayerVideoKey;
  captionLayerVideoKey = key;
  if (first) return;
  captionOverlayScans = 0;
  captionOverlaySpots = [];
  captionVttLookedUp = false;
  siteSubtitles = { group: '', cues: new Map() };
  if (['vtt', 'site', 'reader'].includes(captionCueTrack?.source)) clearCaptionCueTrack();
  for (const [layerVideo, entry] of captionLayers) {
    if (entry.kind !== 'reader') continue;
    entry.root.remove();
    captionLayers.delete(layerVideo);
  }
}

/** The box holding a line: its parents while they hold only Japanese text and no controls. */
function captionOverlayBox(element, root) {
  let box = element;
  while (box.parentElement && box.parentElement !== root && root.contains(box.parentElement)) {
    const parent = box.parentElement;
    if (parent.querySelector('video, canvas, iframe, img, svg, button, input, [role="button"], [role="slider"]')) break;
    const text = (parent.textContent || '').trim();
    if (text.length > CAPTION_OVERLAY_MAX_CHARS) break;
    const extra = text.replace((box.textContent || '').trim(), '').trim();
    if (extra && !captionHasJapanese(extra)) break;
    box = parent;
  }
  return box;
}

/** Whether a box sits over the video's lower part, around its middle, as captions do. */
function captionOverlayPlaced(rect, videoRect) {
  if (!rect.width || !rect.height) return false;
  const center = rect.left + rect.width / 2;
  return rect.top >= videoRect.top + videoRect.height * 0.4
    && rect.top < videoRect.bottom
    && Math.abs(center - (videoRect.left + videoRect.width / 2)) <= videoRect.width * 0.25;
}

/** Too many Japanese siblings: a comment stream (danmaku), not captions. */
function captionOverlayCrowded(box) {
  const siblings = box.parentElement ? Array.from(box.parentElement.children) : [];
  let japanese = 0;
  for (const sibling of siblings.slice(0, 40)) {
    if (captionHasJapanese(sibling.textContent || '')) japanese += 1;
  }
  return japanese > CAPTION_OVERLAY_MAX_SIBLINGS;
}

/**
 * One look over a watched video (content-captions calls this once a second):
 * a box over its lower part whose Japanese text changes in the same place, as
 * captions do, is shown in the caption layer like a known player's box.
 * Returns whether it is still looking.
 */
function scanCaptionOverlay(video) {
  captionLayerWatchVideo(video);
  if (!captionOverlayWanted(video)) return false;
  captionOverlayScans += 1;
  if (captionOverlayScans > CAPTION_OVERLAY_MAX_TICKS) return false;
  if (captionOverlayScans > CAPTION_OVERLAY_MAX_SCANS && captionOverlayScans % CAPTION_OVERLAY_SLOW_EVERY) return true;
  const videoRect = video.getBoundingClientRect();
  const root = captionOverlayRoot(video, videoRect);
  if (!root || !captionLayerVideoHost(video)) return true;
  const boxes = new Set();
  for (const { node, scope } of captionOverlayTexts(root)) {
    if (!captionHasJapanese(node.nodeValue)) continue;
    const parent = node.parentElement;
    if (!parent || parent.closest(CAPTION_OVERLAY_SKIP)) continue;
    boxes.add(captionOverlayBox(parent, scope));
  }
  for (const box of boxes) {
    const text = captionPieceKey(captionBoxText(box));
    if (!text || text.length > CAPTION_OVERLAY_MAX_CHARS || !captionHasJapanese(text)) continue;
    const rect = box.getBoundingClientRect();
    if (!captionOverlayPlaced(rect, videoRect) || captionOverlayCrowded(box)) continue;
    if (!noteCaptionOverlayLine(box, captionOverlayPlace(rect, videoRect), text)) continue;
    captionFoundVia = 'overlay';
    captionOverlaySpots = [];
    mirrorPlayerCaptions(video, box, { overlay: true });
    startCaptionLayerTimer();
    return false;
  }
  return true;
}

/** Lines processed meanwhile: redraw layers waiting for them. */
// ── The reader's own subtitle file ──────────────────────────────────────────

/** Show the reader's file (content-caption-study) in Tsukeru's layer over this video. */
function showReaderSubtitles(video) {
  const known = captionLayers.get(video);
  known?.observer?.disconnect();
  known?.root.remove();
  if (known?.overlay) known.container.removeAttribute?.(CAPTION_BOX_ATTR);
  captionLayers.set(video, { root: createCaptionLayer('track'), track: null, kind: 'reader' });
  startCaptionLayerTimer();
  renderVideoLayer(video);
}

function onCaptionPiecesStored() {
  if (typeof refreshTranscriptLines === 'function') refreshTranscriptLines();
  // YouTube's own caption box: the line on screen may have been waiting for this.
  captionResumeProcessing();
  for (const video of captionLayers.keys()) renderVideoLayer(video);
}

function startCaptionLayerTimer() {
  if (captionLayerTimer) return;
  captionLayerTimer = setInterval(() => {
    let playing = false;
    for (const [video, entry] of captionLayers) {
      if (!video.isConnected) {
        entry.root.remove();
        captionLayers.delete(video);
        // Netflix's own captions show again until a layer for its new video shows the line.
        if (entry.kind === 'netflix') document.documentElement.removeAttribute('data-tsukeru-netflix-captions');
        continue;
      }
      if (!video.paused) playing = true;
      renderVideoLayer(video);
    }
    if (!captionLayers.size || !playing) stopCaptionLayerTimer();
  }, CAPTION_LAYER_TICK_MS);
}

function stopCaptionLayerTimer() {
  if (captionLayerTimer) clearInterval(captionLayerTimer);
  captionLayerTimer = 0;
}

/** Furigana is on: look at this page's videos now (and again when one plays). */
function startCaptionLayers() {
  for (const video of captionPageVideos()) bindVideoTextTracks(video);
}

/** Furigana was cleared: give the browser its tracks back and remove the layers. */
function stopCaptionLayers() {
  stopCaptionLayerTimer();
  for (const entry of captionLayers.values()) {
    if (entry.track && entry.track.mode === 'hidden' && entry.kind === 'track') entry.track.mode = 'showing';
    entry.observer?.disconnect();
    entry.root.remove();
    if (entry.overlay) entry.container.removeAttribute?.(CAPTION_BOX_ATTR);
  }
  for (const root of captionStyledRoots) root.querySelector(`style[${CAPTION_BOX_STYLE_ATTR}]`)?.remove();
  captionStyledRoots.clear();
  captionLayers.clear();
  captionOverlayScans = 0;
  captionOverlaySpots = [];
  captionLayerVideoKey = '';
  document.documentElement.removeAttribute('data-tsukeru-player-captions');
  netflixCaptionObserver?.disconnect();
  netflixCaptionObserver = null;
  document.documentElement.removeAttribute('data-tsukeru-netflix-captions');
}

function onCaptionLayerMedia(event) {
  const video = event.target;
  if (!(video instanceof HTMLVideoElement) || !isFuriganaActive) return;
  if (event.type === 'playing') {
    if (isNetflixPage()) attachNetflixLayer();
    else maybeHintStyledSubtitles(video);
    bindVideoTextTracks(video);
    if (captionLayers.has(video)) startCaptionLayerTimer();
  }
  if (captionLayers.has(video)) renderVideoLayer(video);
}

function onCaptionLayerFullscreen() {
  for (const video of captionLayers.keys()) renderVideoLayer(video);
}

/** A video inside a web component: its media events stop at the component, so content-shadow passes them on. */
function onCaptionShadowMedia(event) {
  onCaptionLayerMedia(event);
  onCaptionMediaEvent(event);
}

let captionLayerListenersBound = false;
function bindCaptionLayerListeners() {
  if (captionLayerListenersBound) return;
  captionLayerListenersBound = true;
  for (const type of ['playing', 'seeked', 'pause', 'loadeddata']) document.addEventListener(type, onCaptionLayerMedia, true);
  document.addEventListener('fullscreenchange', onCaptionLayerFullscreen);
}

// ── Players that draw captions as page text: their subtitle file ────────────

function pageFetchForCaptions() {
  // Firefox: content.fetch runs as the page (its origin and cache), like Chrome's content-script fetch.
  return typeof content !== 'undefined' && typeof content?.fetch === 'function' ? content.fetch.bind(content) : fetch;
}

// Subtitle files a streaming site's own player loaded (page-captions), joined by track: many
// players load them a few seconds at a time.
let siteSubtitles = { group: '', cues: new Map() };
const CAPTION_MAX_SEGMENTS = 400;
const CAPTION_PLAYLIST_MAX_CHARS = 1024 * 1024;

const CAPTION_SITE_HOSTS = {
  prime_video: /(?:^|\.)(?:primevideo\.com|amazon\.co\.jp|amazon\.com)$/,
  disney_plus: /(?:^|\.)disneyplus\.com$/,
  abema: /(?:^|\.)abema\.tv$/,
  tver: /(?:^|\.)tver\.jp$/,
  hulu: /(?:^|\.)hulu\.jp$/,
  u_next: /(?:^|\.)unext\.jp$/,
};

/** The streaming site this page belongs to, or 'other'. */
function captionSiteName() {
  return Object.keys(CAPTION_SITE_HOSTS).find((name) => CAPTION_SITE_HOSTS[name].test(location.hostname)) || 'other';
}

/** Whether EZFurigana switched off reading this site's subtitle files (its own captions still get furigana). */
function captionSiteOff() {
  return plusPlan?.perks?.sitesOff?.includes(captionSiteName()) === true;
}

/** A subtitle file, or one part of it, from the page's player (untrusted page data). */
function noteSiteSubtitles(track, body) {
  // page-captions runs only on these sites: anywhere else the message is the page's own.
  if (captionSiteName() === 'other' || captionSiteOff()) return;
  const group = typeof track?.group === 'string' ? track.group.slice(0, 300) : '';
  const cues = parseSubtitleFile(body);
  if (!cues.length || captionCueTrack?.source === 'reader') return;
  if (siteSubtitles.group !== group) siteSubtitles = { group, cues: new Map() };
  for (const cue of cues) siteSubtitles.cues.set(`${cue.start}|${cue.text}`, cue);
  setCaptionCueTrack(`site:${group}`, 'site', finishCues([...siteSubtitles.cues.values()]));
}

/**
 * The line on screen tells how far the file's times are from the video's (an
 * advert, or a stream that does not start at zero). One clear match sets it.
 */
function alignCaptionClock(onScreenText, video) {
  const target = captionPieceKey(onScreenText);
  if (!target || captionLayers.get(video)?.alignedFor === target) return;
  const entry = captionLayers.get(video);
  if (entry) entry.alignedFor = target;
  const now = captionCueTime(video);
  const same = captionCueTrack.cues.filter((cue) => captionPieceKey(cue.text) === target);
  // Already right, or a line said more than once: leave the clock alone.
  if (same.length !== 1 || (now >= same[0].start - 1 && now <= same[0].end + 1)) return;
  captionClockOffset += same[0].start - now;
}

function hlsAttributes(line) {
  return Object.fromEntries(Array.from(line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g), ([, name, value]) => [name, value.replace(/^"|"$/g, '')]));
}

/** The Japanese subtitle playlist an HLS master playlist names, or ''. */
function hlsJapaneseSubtitles(text, base) {
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.startsWith('#EXT-X-MEDIA:')) continue;
    const media = hlsAttributes(line);
    if (media.TYPE !== 'SUBTITLES' || !media.URI) continue;
    if (!CAPTION_JAPANESE_LANG_RE.test(media.LANGUAGE || '') && !CAPTION_JAPANESE_LABEL_RE.test(media.NAME || '')) continue;
    return new URL(media.URI, base).href;
  }
  return '';
}

/** The files a media playlist lists, in order. */
function hlsSegments(text, base) {
  return String(text).split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .slice(0, CAPTION_MAX_SEGMENTS)
    .map((line) => new URL(line, base).href)
    .filter((url) => url.startsWith('https://'));
}

async function fetchCaptionText(url, max) {
  const response = await pageFetchForCaptions()(url, { credentials: 'omit', cache: 'force-cache', redirect: 'error' });
  if (!response.ok) return '';
  const text = await response.text();
  return text.length > max ? '' : text;
}

/** Subtitles named in a stream playlist the page loaded: read the Japanese one's parts. */
async function findPlaylistSubtitles() {
  const playlists = [...new Set(performance.getEntriesByType('resource').map((entry) => entry.name)
    .filter((name) => /^https:\/\/[^?#]+\.m3u8(?:[?#]|$)/i.test(name)))].slice(-CAPTION_VTT_MAX);
  for (const url of playlists) {
    try {
      const list = hlsJapaneseSubtitles(await fetchCaptionText(url, CAPTION_PLAYLIST_MAX_CHARS), url);
      if (!list || !list.startsWith('https://')) continue;
      const cues = new Map();
      for (const part of hlsSegments(await fetchCaptionText(list, CAPTION_PLAYLIST_MAX_CHARS), list)) {
        for (const cue of parseSubtitleFile(await fetchCaptionText(part, CAPTION_VTT_MAX_CHARS))) cues.set(`${cue.start}|${cue.text}`, cue);
      }
      if (cues.size) return { url: list, cues: finishCues([...cues.values()]) };
    } catch (_) { /* The next playlist, or live processing. */ }
  }
  return null;
}

/** A subtitle file's cues, read by its content: WebVTT, SRT (the same cue blocks) or TTML. */
function parseSubtitleFile(text) {
  if (/^\uFEFF?WEBVTT/.test(text) || CAPTION_SRT_RE.test(text.replace(/\r\n?/g, '\n'))) {
    // One piece per line, as the layer shows them.
    return parseWebVtt(text, { joined: false });
  }
  if (/^\uFEFF?\s*(<\?xml[^>]*>\s*)?<tt[\s>]/.test(text.slice(0, 4000))) return parseTtml(text);
  return [];
}

/**
 * The player shows Japanese captions as page text but no cue list is known:
 * find the subtitle file the page loaded and process its lines ahead.
 */
async function findPlayerSubtitleFile(onScreenText) {
  if (captionVttLookedUp || captionCueTrack || captionSiteOff()) return;
  captionVttLookedUp = true;
  const urls = [...new Set(performance.getEntriesByType('resource')
    .map((entry) => entry.name)
    .filter((name) => CAPTION_SUBTITLE_FILE_RE.test(name)))].slice(-CAPTION_VTT_MAX);
  const target = captionPieceKey(onScreenText);
  let best = null;
  for (const url of urls) {
    try {
      const response = await pageFetchForCaptions()(url, { credentials: 'omit', cache: 'force-cache', redirect: 'error' });
      if (!response.ok) continue;
      const text = await response.text();
      if (text.length > CAPTION_VTT_MAX_CHARS) continue;
      const cues = parseSubtitleFile(text);
      if (!cues.length) continue;
      const matches = target && cues.some((cue) => captionPieceKey(cue.text).includes(target) || target.includes(captionPieceKey(cue.text)));
      if (matches) {
        best = { url, cues };
        break;
      }
      // Without a match on screen, never an earlier video's file.
      if (!captionVttUsed.has(url) && (!best || cues.length > best.cues.length)) best = { url, cues };
    } catch (_) { /* The next file, or live processing. */ }
  }
  if (!best) best = await findPlaylistSubtitles();
  if (!best || captionCueTrack) return;
  captionVttUsed.add(best.url);
  setCaptionCueTrack(`file:${best.url}`, 'vtt', best.cues);
}

/** The player draws styled (ASS) subtitles on a canvas, which has no text. */
function captionStyledCanvas(video) {
  if (playerCaptionContainer(video)) return false;
  const box = video.parentElement?.parentElement || video.parentElement;
  const canvas = box?.querySelector?.('canvas');
  const marker = canvas ? `${canvas.className} ${canvas.id} ${canvas.parentElement?.className || ''}` : '';
  return CAPTION_STYLED_RENDERER_RE.test(marker);
}

/** A player that draws styled (ASS) subtitles on a canvas has no text: say how to get furigana, once. */
function maybeHintStyledSubtitles(video) {
  if (captionStyledHintShown || !isFuriganaActive || !captionStyledCanvas(video)) return;
  captionStyledHintShown = true;
  showToast(t('caption_styled_hint', undefined, 'This player draws styled subtitles as pictures. Turn off styled (ASS) subtitles in the player to get furigana.'), { type: 'info', duration: 9000 });
}

// ── Netflix ──────────────────────────────────────────────────────────────────

function isNetflixPage() {
  return /(^|\.)netflix\.com$/.test(location.hostname);
}

/** Netflix's own caption box shows Japanese now (it stays in the page, hidden, while the layer shows). */
function netflixJapaneseShowing() {
  const box = document.querySelector('.player-timedtext');
  return Boolean(box && captionHasJapanese(box.textContent || ''));
}

/** A cue's text is in Netflix's box (which may also hold the author's readings between its characters). */
function netflixBoxHasCue(boxKey, cue) {
  const key = captionPieceKey(cue.text);
  // A short line (はい) is not taken for part of a longer one; up to about three cues show at once.
  if (!key || key.length * 3 < boxKey.length) return false;
  if (boxKey.includes(key)) return true;
  let at = 0;
  for (const char of boxKey) {
    if (char === key[at]) at += 1;
    if (at === key.length) return true;
  }
  return false;
}

/**
 * The cues to show for the line Netflix shows now, or null when Netflix shows
 * no Japanese line that is in the cue list. Netflix restarts its video's clock
 * after an ad, so the clock offset is set again from the line it shows.
 */
function netflixCuesShowing(video) {
  if (captionCueTrack?.source !== 'netflix') return null;
  const box = document.querySelector('.player-timedtext');
  const boxKey = captionPieceKey(box?.textContent || '');
  if (!captionHasJapanese(boxKey)) return null;
  const cues = captionCueTrack.cues;
  const active = activeCuesAt(cues, captionCueTime(video));
  if (active.length && active.every((cue) => netflixBoxHasCue(boxKey, cue))) return active;
  // The nearest cue with this text (short lines such as はい repeat).
  const time = captionCueTime(video);
  let best = null;
  for (const cue of cues) {
    if (netflixBoxHasCue(boxKey, cue) && (!best || Math.abs(cue.start - time) < Math.abs(best.start - time))) best = cue;
  }
  if (!best) return null;
  // The box changes when a line starts, so this is close; the next line makes it exact.
  captionClockOffset = best.start + 0.05 - (Number(video.currentTime) || 0);
  const synced = activeCuesAt(cues, captionCueTime(video));
  return synced.length ? synced : null;
}

/** Netflix's Japanese subtitle file arrived: show it in the layer while furigana is on. */
function startNetflixCaptions(key, cues) {
  if (!cues.length) return;
  setCaptionCueTrack(key, 'netflix', cues);
  if (isFuriganaActive) attachNetflixLayer();
}

function attachNetflixLayer() {
  if (!isNetflixPage() || captionCueTrack?.source !== 'netflix') return;
  const video = document.querySelector('video');
  if (!video) return;
  if (!captionLayers.has(video)) captionLayers.set(video, { root: createCaptionLayer('netflix'), track: null, kind: 'netflix' });
  // Netflix can rebuild its caption box (after an ad): watch the current one.
  const box = document.querySelector('.player-timedtext');
  if (box && netflixCaptionObserver?.box !== box) {
    netflixCaptionObserver?.disconnect();
    netflixCaptionObserver = new MutationObserver(() => {
      const current = document.querySelector('video');
      if (current) renderVideoLayer(current);
    });
    netflixCaptionObserver.box = box;
    netflixCaptionObserver.observe(box, { childList: true, subtree: true, characterData: true });
  }
  startCaptionLayerTimer();
  renderVideoLayer(video);
}
