/*
Module: content-captions
Purpose: Keep video caption furigana within the daily allowance: remember what the background allows, count playback while Japanese captions are being processed, and show the player's limit card and the "minutes left" note. Also starts every caption path when furigana is turned on, runs an embedded frame (a video player on another site) in captions-only mode, notes what a watched video's captions looked like for the usage counters, answers the popup's caption tip (Japanese captions available but turned off), and offers to turn them on in YouTube's player.

Inputs:
- The background's allowance answers (`captionAllowance`, `captionTick`, and `caption_limit` refusals of caption text).
- Media events from the page's videos (playing, pause, ended), the page's visibility, picture-in-picture and fullscreen state.
- The caption container the caption code is watching (`videoCaptionContainer`) or Tsukeru's caption layer, and whether furigana is on (`isFuriganaActive`).
- In an embedded frame, the tab's Apply, Clear, `captionConnected`, `updateAppearance` and `updateLevel` messages (never answered), and the background's requests for the video's words and caption tip (answered).
- The watched video's player box, text tracks, YouTube's caption track list (content-caption-cues) and a styled-subtitle canvas (content-caption-layer).
- `captionAllowance`, `tsukeruSupporter` and `captionNotices` changes in local storage, and the background's `captionConnected` message.

Outputs:
- `captionGateOpen()` for the caption code, `noteCaptionText()` and `noteCaptionRefused()` from it.
- One limit card, one short note and, on YouTube, one card offering to turn on Japanese captions inside the video player (or its fullscreen element).
- `youtube-japanese-on` to page-captions when the reader presses that card's button.
- `captionTick` and `captionSignIn` messages to the background (Supporters' playback ticks too: the background counts them only for the anonymous daily caption counter).
- `captionStat` messages for the anonymous usage counters, once per page each: `played` when a watched video (playing with sound, at least 200×120 and visible) has played 5 seconds with furigana on, `found` when Japanese captions were found; and `noteTsukeruPrompt` when the limit card is shown.
- `captionVideo` messages for the usage counters, per video: the player (a fixed name) and what its captions looked like after 30 seconds of watching (`track_off`, `no_japanese`, `styled`, `none`), and `found` or `found_overlay` once Japanese captions are found.
- `captionHintSoon()`: `track_off` when a started video has a Japanese track that is turned off, for the popup's tip.

Side Effects:
- Moves the keyboard focus to the player after a mouse click on a caption card, panel or tool.
- Adds capture listeners for media play/pause/ended on the document, one five-second timer only while a video plays with Japanese captions, and one one-second watch timer while a video plays with furigana on, until its captions' outcome is known (it also drives content-caption-layer's bounded search for an unknown player's caption box).
- Writes `captionNotices` (the local day the limit card was closed and the note shown, whether the turn-on card was closed for good, and how often it was left alone today) to local storage.

Failure Modes:
- Without an answer from the background (extension reloaded), captions keep the last known allowance; the background still refuses caption text past the limit.
- A player without a positioned container shows the card at the bottom of the window instead.

Security Notes:
- Buttons act only on trusted (user) clicks; the page cannot press them.
- Card text comes from the extension's catalog and is set as text; the only links are fixed EZFurigana addresses.
- Ticks carry only a number of milliseconds, `captionStat` only a fixed result and `captionVideo` only a fixed player name and outcome; no caption text or address leaves the page through this module (the background takes the site from the frame address the browser reports).
- YouTube's track list comes from the page (untrusted); it only chooses between the tip and counter values above.
*/

const CAPTION_TICK_MS = 5000;
// Captions count while a Japanese line was on screen this recently (lines pause between sentences).
const CAPTION_RECENT_MS = 10000;
const CAPTION_WARN_FREE_MS = 5 * 60 * 1000;
const CAPTION_WARN_GUEST_MS = 60 * 1000;
const CAPTION_NOTE_MS = 6000;
const CAPTION_NOTICES_KEY = 'captionNotices';
// The card offering Japanese captions on YouTube: after this much playback, for this long, and not again
// today once it was left alone this often.
const CAPTION_OFFER_PLAYED_MS = 3000;
const CAPTION_OFFER_SHOW_MS = 12000;
const CAPTION_OFFER_MAX_IGNORED = 3;
const CAPTION_PLAYER_SELECTORS = [
  '#movie_player', '.html5-video-player', '.jwplayer', '.video-js', '.plyr', '.art-video-player', '.dplayer',
  '.shaka-video-container', '.mejs__container', '.flowplayer', '.watch-video',
];

let captionAllowanceKnown = null;
let captionAllowanceRequest = null;
let captionLastTextAt = 0;
let captionTickTimer = 0;
let captionLastTickAt = 0;
let captionCard = null;
let captionNote = null;
let captionNoteTimer = 0;
let captionNotices = null;
let captionOffer = null;
let captionOfferTimer = 0;
let captionOfferVideo = '';
let captionBindingsReady = false;
const captionStatsNoted = new Set();

// A watched video: played long enough with sound, large enough to be read, and visible.
const CAPTION_WATCH_TICK_MS = 1000;
const CAPTION_WATCH_PLAYED_MS = 5000;
const CAPTION_WATCH_OUTCOME_MS = 30000;
const CAPTION_WATCH_MIN_WIDTH = 200;
const CAPTION_WATCH_MIN_HEIGHT = 120;
// A video started this far in counts as started, for the popup's tip.
const CAPTION_HINT_MIN_TIME_S = 3;
// The player a video plays in, for the usage counters (fixed names; see bg-stats CAPTION_PLAYERS).
const CAPTION_PLAYER_KINDS = [
  ['youtube', '#movie_player, .html5-video-player'],
  ['netflix', '.watch-video'],
  ['bilibili', '.bpx-player-container, .bilibili-player, #bilibili-player'],
  ['jwplayer', '.jwplayer'],
  ['videojs', '.video-js'],
  ['plyr', '.plyr'],
  ['artplayer', '.art-video-player'],
  ['dplayer', '.dplayer'],
  ['shaka', '.shaka-video-container'],
  ['mediaelement', '.mejs__container'],
  ['flowplayer', '.flowplayer'],
];

// The watched video's state: its key (source), playing time, and which outcomes were sent for it.
let captionWatchTimer = 0;
let captionWatchLastAt = 0;
let captionWatchKey = '';
let captionWatchMs = 0;
let captionOutcomeSent = false;
let captionFoundSent = false;
// 'overlay' once content-caption-layer found the caption box of a player Tsukeru does not know.
let captionFoundVia = '';

function captionToday() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function captionAllowanceOpen(allowance = captionAllowanceKnown) {
  return !['free_done', 'guest_done'].includes(allowance?.state);
}

/** Whether caption text may be sent now (the background decides again for each request). */
function captionGateOpen() {
  return captionAllowanceOpen();
}

function askCaptionBackground(message) {
  try {
    return Promise.resolve(chrome.runtime.sendMessage(message)).catch(() => null);
  } catch (_) {
    return Promise.resolve(null); // Extension reloaded under the page.
  }
}

function setCaptionAllowance(allowance) {
  if (!allowance || typeof allowance !== 'object' || typeof allowance.state !== 'string') return;
  const wasOpen = captionAllowanceOpen();
  captionAllowanceKnown = allowance;
  const open = captionAllowanceOpen(allowance);
  if (open && !wasOpen) {
    removeCaptionCard();
    captionResumeProcessing();
  } else if (!open) {
    const studying = stopCaptionStudyAtLimit();
    if (studying || captionRecentlyShown()) showCaptionLimitCard();
  }
  if (open) maybeShowCaptionTimeNote(allowance);
}

/** Ask the background for the allowance (one request at a time). */
function refreshCaptionAllowance() {
  if (!captionAllowanceRequest) {
    captionAllowanceRequest = askCaptionBackground({ action: 'captionAllowance' })
      .then((response) => { if (response?.success) setCaptionAllowance(response.allowance); })
      .finally(() => { captionAllowanceRequest = null; });
  }
  return captionAllowanceRequest;
}

function captionRecentlyShown() {
  return Date.now() - captionLastTextAt < CAPTION_RECENT_MS;
}

/** For the usage counters: a video played with furigana on, or Japanese captions were found (once per page each). */
function noteCaptionStat(result) {
  if (captionStatsNoted.has(result)) return;
  captionStatsNoted.add(result);
  askCaptionBackground({ action: 'captionStat', result });
}

/** The caption code found Japanese caption text on screen. */
function noteCaptionText() {
  captionLastTextAt = Date.now();
  // Japanese captions on screen: the video is being watched, whatever its sound.
  noteCaptionStat('played');
  noteCaptionStat('found');
  noteCaptionFound();
  bindCaptionAllowance();
  if (captionAllowanceKnown === null) refreshCaptionAllowance();
  if (!captionAllowanceOpen()) showCaptionLimitCard();
  else if (captionPlayingVideo()) startCaptionTicks();
}

/** The background refused caption text: the allowance ran out meanwhile. */
function noteCaptionRefused(allowance) {
  if (allowance?.state) setCaptionAllowance(allowance);
  else refreshCaptionAllowance();
  showCaptionLimitCard();
}

function captionResumeProcessing() {
  if (typeof queueVideoCaptionProcessing === 'function' && videoCaptionObserver && videoCaptionSettings) {
    queueVideoCaptionProcessing(videoCaptionSettings, lifecycleGeneration, 0);
  }
}

// ── Counting playback ────────────────────────────────────────────────────────

/** The page's videos, those inside open web components included. */
function captionPageVideos() {
  const inComponents = typeof shadowVideos === 'function' ? shadowVideos() : [];
  return [...document.querySelectorAll('video'), ...inComponents];
}

function captionPlayingVideo() {
  for (const video of captionPageVideos()) {
    if (!video.paused && !video.ended && video.readyState > 2) return video;
  }
  return null;
}

function captionContainerHasJapanese() {
  // A caption box drawn as page text, or Tsukeru's caption layer (long lines stay on screen a while).
  const box = videoCaptionContainer?.isConnected ? videoCaptionContainer : document.querySelector('.tsukeru-caption-layer');
  const text = box ? box.textContent || '' : '';
  return Boolean(text) && JAPANESE_CHAR_RE.test(text);
}

/** Playback counts while furigana is on, a video plays where it can be seen, and Japanese captions show. */
function captionShouldCount() {
  // Supporters' time is ticked too; the background counts it only for the anonymous daily caption counter.
  if (!isFuriganaActive || !captionAllowanceOpen()) return false;
  if (!captionPlayingVideo()) return false;
  if (document.visibilityState !== 'visible' && !document.pictureInPictureElement) return false;
  return captionContainerHasJapanese() || captionRecentlyShown();
}

function startCaptionTicks() {
  if (captionTickTimer) return;
  captionLastTickAt = Date.now();
  captionTickTimer = setInterval(captionTick, CAPTION_TICK_MS);
}

function stopCaptionTicks() {
  if (captionTickTimer) clearInterval(captionTickTimer);
  captionTickTimer = 0;
}

function captionTick() {
  const now = Date.now();
  const elapsed = Math.min(now - captionLastTickAt, 6000);
  captionLastTickAt = now;
  if (!captionPlayingVideo() || !isFuriganaActive) {
    stopCaptionTicks();
    return;
  }
  if (!captionShouldCount() || elapsed <= 0) return;
  askCaptionBackground({ action: 'captionTick', ms: elapsed })
    .then((response) => { if (response?.success) setCaptionAllowance(response.allowance); });
}

function onCaptionMediaEvent(event) {
  if (!(event.target instanceof HTMLVideoElement)) return;
  if (event.type === 'playing') {
    if (isFuriganaActive) startCaptionWatch();
    if (isFuriganaActive && captionRecentlyShown()) startCaptionTicks();
  } else if (!captionPlayingVideo()) {
    stopCaptionTicks();
  }
}

// ── A watched video: the usage counters and the popup's caption tip ─────────

/**
 * A video playing with sound, large enough to read captions on, in a visible page (or picture-in-picture).
 * With `sound: false`, a muted one too (for finding an unknown player's caption box).
 */
function captionWatchedVideo({ sound = true } = {}) {
  if (document.visibilityState !== 'visible' && !document.pictureInPictureElement) return null;
  for (const video of captionPageVideos()) {
    if (video.paused || video.ended || video.readyState <= 2) continue;
    if (sound && (video.muted || video.volume === 0)) continue;
    const rect = video.getBoundingClientRect();
    if (rect.width >= CAPTION_WATCH_MIN_WIDTH && rect.height >= CAPTION_WATCH_MIN_HEIGHT) return video;
  }
  return null;
}

/** The fixed name of the player a video plays in. */
function captionPlayerKind(video) {
  for (const [kind, selector] of CAPTION_PLAYER_KINDS) {
    if (video?.closest?.(selector)) return kind;
  }
  if (currentSite === 'youtube') return 'youtube';
  if (isNetflixPage()) return 'netflix';
  return 'html5';
}

/** Whether a video has caption tracks, and a Japanese one; null while unknown (YouTube's list not seen yet). */
function captionVideoTracks(video) {
  if (currentSite === 'youtube') return youtubeCaptionTracks();
  const tracks = Array.from(video?.textTracks || []).filter((track) => ['subtitles', 'captions'].includes(track.kind));
  return { any: tracks.length > 0, japanese: tracks.some((track) => isJapaneseTrack(track)) };
}

/**
 * Japanese captions are chosen though no line may show yet (a quiet start): the caption layer
 * shows a Japanese track for this video, or this video's Japanese subtitle file arrived.
 */
function captionJapaneseChosen(video) {
  if (captionLayers.has(video)) return true;
  if (!captionCueTrack?.cues?.length) return false;
  if (captionCueTrack.source === 'youtube') return captionCueTrack.key.startsWith(`youtube:${currentYoutubeVideoId()}:`);
  return true;
}

/** What a video's captions look like now. */
function captionVideoOutcome(video) {
  if (captionRecentlyShown() || captionContainerHasJapanese() || captionJapaneseChosen(video)) {
    return captionFoundVia === 'overlay' ? 'found_overlay' : 'found';
  }
  if (captionStyledCanvas(video)) return 'styled';
  const tracks = captionVideoTracks(video);
  if (tracks?.japanese) return 'track_off';
  if (tracks?.any) return 'no_japanese';
  return 'none';
}

function sendCaptionVideo(video, outcome) {
  askCaptionBackground({ action: 'captionVideo', player: captionPlayerKind(video), outcome });
}

/** A different video (its source changed, as YouTube's does between videos) starts its counts over. */
function captionWatchFor(video) {
  const key = video?.currentSrc || video?.src || location.href;
  if (key === captionWatchKey) return;
  captionWatchKey = key;
  captionWatchMs = 0;
  captionOutcomeSent = false;
  captionFoundSent = false;
  captionFoundVia = '';
  removeCaptionOffer();
}

/** Japanese captions were found: note it once per video, with the player. */
function noteCaptionFound() {
  const video = captionPlayingVideo() || document.querySelector('video');
  if (!video) return;
  captionWatchFor(video);
  // A video first noticed by its captions (a muted one) was found the same way.
  if (captionLayers.get(video)?.overlay) captionFoundVia = 'overlay';
  if (captionFoundSent) return;
  captionFoundSent = true;
  captionOutcomeSent = true;
  sendCaptionVideo(video, captionFoundVia === 'overlay' ? 'found_overlay' : 'found');
}

/** A video plays with furigana on: watch it until its captions' outcome is known. */
function startCaptionWatch() {
  if (captionWatchTimer || !isFuriganaActive) return;
  requestYoutubeCaptionTracks();
  captionWatchLastAt = Date.now();
  captionWatchTimer = setInterval(captionWatchTick, CAPTION_WATCH_TICK_MS);
}

function stopCaptionWatch() {
  if (captionWatchTimer) clearInterval(captionWatchTimer);
  captionWatchTimer = 0;
}

function captionWatchTick() {
  const now = Date.now();
  const elapsed = Math.min(now - captionWatchLastAt, 2 * CAPTION_WATCH_TICK_MS);
  captionWatchLastAt = now;
  if (!isFuriganaActive || !captionPlayingVideo()) {
    stopCaptionWatch();
    return;
  }
  // A player Tsukeru does not know: look for its caption box over the video (bounded in content-caption-layer),
  // also while the video is muted (sites often start it muted); the counters need a watched video.
  const visible = captionWatchedVideo({ sound: false });
  const looking = Boolean(visible) && typeof scanCaptionOverlay === 'function' && scanCaptionOverlay(visible);
  const video = captionWatchedVideo();
  if (!video) return;
  captionWatchFor(video);
  captionWatchMs += elapsed;
  if (captionWatchMs >= CAPTION_WATCH_PLAYED_MS) noteCaptionStat('played');
  if (captionWatchMs >= CAPTION_OFFER_PLAYED_MS) void maybeOfferJapaneseCaptions(video);
  if (!captionOutcomeSent && captionWatchMs >= CAPTION_WATCH_OUTCOME_MS) {
    captionOutcomeSent = true;
    const outcome = captionVideoOutcome(video);
    if (outcome === 'found' || outcome === 'found_overlay') captionFoundSent = true;
    sendCaptionVideo(video, outcome);
  }
  if (captionOutcomeSent && !looking) stopCaptionWatch();
}

/** For the popup's tip: `track_off` when a started video has a Japanese track that is not showing. */
function captionHint() {
  if (!isFuriganaActive || captionRecentlyShown() || captionContainerHasJapanese()) return '';
  for (const video of document.querySelectorAll('video')) {
    if (video.ended || !(Number(video.currentTime) >= CAPTION_HINT_MIN_TIME_S)) continue;
    const rect = video.getBoundingClientRect();
    if (rect.width < CAPTION_WATCH_MIN_WIDTH || rect.height < CAPTION_WATCH_MIN_HEIGHT) continue;
    return captionVideoOutcome(video) === 'track_off' ? 'track_off' : '';
  }
  return '';
}

/** The tip, after asking YouTube's page for its track list if it is not known yet. */
async function captionHintSoon() {
  if (currentSite === 'youtube' && !youtubeCaptionTracks()) {
    requestYoutubeCaptionTracks();
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return captionHint();
}

// ── Player surfaces: the limit card and the minutes-left note ────────────────

function captionPlayerHost() {
  const video = captionPlayingVideo() || document.querySelector('video');
  const fullscreen = document.fullscreenElement;
  if (fullscreen && (!video || fullscreen.contains(video))) return fullscreen;
  // Where the caption layer shows its words (moved above the player's overlays if needed): the tools go with it.
  const layerHost = document.querySelector(`.${CAPTION_LAYER_CLASS}`)?.parentElement;
  if (layerHost && layerHost !== document.body && (!video || layerHost.contains(video))) return layerHost;
  for (const selector of CAPTION_PLAYER_SELECTORS) {
    const player = video?.closest?.(selector) || document.querySelector(selector);
    if (player) return player;
  }
  return null;
}

function mountCaptionSurface(surface) {
  const host = captionPlayerHost();
  const positioned = host && getComputedStyle(host).position !== 'static';
  surface.dataset.placement = positioned ? 'player' : 'window';
  const parent = positioned ? host : document.body;
  if (parent && surface.parentNode !== parent) parent.appendChild(surface);
}

/** Give the keyboard back to the player, so its shortcuts (space, K, arrows) work after a click on Tsukeru's controls. */
function returnFocusToPlayer(surface) {
  if (surface.contains(document.activeElement)) document.activeElement.blur();
  const player = captionPlayingVideo()?.closest(CAPTION_PLAYER_SELECTORS.join(', ')) || document.querySelector(CAPTION_PLAYER_SELECTORS.join(', '));
  if (player?.hasAttribute('tabindex')) player.focus({ preventScroll: true });
}

function captionSurface(className) {
  const root = document.createElement('div');
  root.className = className;
  root.setAttribute('data-tsukeru-extension-ui', 'true');
  root.setAttribute('data-no-furigana', 'true');
  // The player's own shortcuts and click-to-pause never see presses on the card.
  for (const type of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'keydown', 'keyup', 'wheel']) {
    root.addEventListener(type, (event) => event.stopPropagation());
  }
  // Mouse only: a reader who moves through the controls with the keyboard keeps their place. A menu needs the keyboard until it is used.
  root.addEventListener('mouseup', (event) => {
    if (event.isTrusted && !event.target.closest?.('select, input, textarea, a')) returnFocusToPlayer(root);
  });
  applyTsukeruUiTheme(root);
  return root;
}

function captionText(tag, className, value) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = value;
  return node;
}

function captionLimitMinutes(allowance, fallback) {
  const minutes = Math.round(Number(allowance?.limitMs) / 60000);
  return Number.isFinite(minutes) && minutes > 0 ? minutes : fallback;
}

function buildCaptionCard(allowance) {
  const guest = allowance?.state === 'guest_done';
  const freeMinutes = captionLimitMinutes({ limitMs: allowance?.freeLimitMs }, 30);
  const root = captionSurface('tsukeru-caption-card');
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-live', 'polite');
  root.dataset.state = guest ? 'guest_done' : 'free_done';

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'tsukeru-caption-card-close';
  close.textContent = '×';
  close.setAttribute('aria-label', t('content_close', undefined, 'Close'));
  close.title = t('content_close', undefined, 'Close');

  const title = captionText('p', 'tsukeru-caption-card-title', guest
    ? t('caption_limit_guest_title', undefined, 'Your free preview of caption furigana is used.')
    : t('caption_limit_free_title', [String(captionLimitMinutes(allowance, 30))], `Today's ${captionLimitMinutes(allowance, 30)} free minutes are used.`));
  root.setAttribute('aria-label', title.textContent);
  const body = captionText('p', 'tsukeru-caption-card-text', guest
    ? t('caption_limit_guest_text', [String(freeMinutes)], `Sign in free for ${freeMinutes} minutes of caption furigana a day. Your video keeps playing while you sign in.`)
    : plusOffered()
      ? t('caption_limit_plus_text', undefined, 'Furigana and word lookup in captions are paused until tomorrow. Tsukeru Plus has no daily limit.')
      : t('caption_limit_free_text', undefined, 'Furigana and word lookup in captions are paused until tomorrow. Supporters have no daily limit.'));

  const actions = document.createElement('div');
  actions.className = 'tsukeru-caption-card-actions';
  let primary;
  if (guest) {
    primary = document.createElement('button');
    primary.type = 'button';
    primary.textContent = t('caption_limit_sign_in', undefined, 'Sign in free');
    primary.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      askCaptionBackground({ action: 'captionSignIn' });
    });
  } else {
    primary = document.createElement('a');
    const offer = planOffer('extension_captions');
    primary.href = offer.href;
    primary.target = '_blank';
    primary.rel = 'noopener noreferrer';
    primary.textContent = offer.label;
  }
  primary.className = 'tsukeru-caption-card-primary';
  const later = document.createElement('button');
  later.type = 'button';
  later.className = 'tsukeru-caption-card-later';
  later.textContent = t('caption_limit_later', undefined, 'Not now');
  actions.append(primary, later);

  root.append(close, title, body, actions);
  if (guest) {
    root.append(captionText('p', 'tsukeru-caption-card-note', t('caption_sign_in_provider', undefined, 'Secure sign-in by WorkOS')));
  }
  const dismiss = (event) => {
    if (!event.isTrusted) return;
    dismissCaptionCard(root.dataset.state);
  };
  close.addEventListener('click', dismiss);
  later.addEventListener('click', dismiss);
  return root;
}

async function loadCaptionNotices() {
  if (captionNotices) return captionNotices;
  try {
    const stored = (await chrome.storage.local.get(CAPTION_NOTICES_KEY))[CAPTION_NOTICES_KEY];
    captionNotices = stored && typeof stored === 'object' ? stored : {};
  } catch (_) {
    captionNotices = {};
  }
  return captionNotices;
}

function saveCaptionNotices(update) {
  captionNotices = { ...(captionNotices || {}), ...update };
  try {
    chrome.storage.local.set({ [CAPTION_NOTICES_KEY]: captionNotices })?.catch?.(() => {});
  } catch (_) { /* Extension reloaded under the page. */ }
}

/** The limit card, unless it was closed today; `asked` when the reader pressed something the limit stops. */
async function showCaptionLimitCard({ asked = false } = {}) {
  const allowance = captionAllowanceKnown;
  if (captionAllowanceOpen(allowance) || !isFuriganaActive) return;
  const notices = await loadCaptionNotices();
  if (!asked && notices.dismissed === `${allowance.state}|${captionToday()}`) return;
  if (captionCard?.isConnected && captionCard.dataset.state === allowance.state) {
    mountCaptionSurface(captionCard);
    return;
  }
  removeCaptionCard();
  removeCaptionNote();
  removeCaptionOffer();
  captionCard = buildCaptionCard(allowance);
  mountCaptionSurface(captionCard);
  noteTsukeruPrompt(allowance.state === 'guest_done' ? 'captions_sign_in' : 'extension_captions');
}

function dismissCaptionCard(state) {
  saveCaptionNotices({ dismissed: `${state}|${captionToday()}` });
  removeCaptionCard();
}

function removeCaptionCard() {
  captionCard?.remove();
  captionCard = null;
}

/** A short note when the allowance is nearly used: once a day for free accounts, once for the preview. */
async function maybeShowCaptionTimeNote(allowance) {
  const guest = allowance?.state === 'guest';
  if (!guest && allowance?.state !== 'free') return;
  const remaining = Number(allowance.remainingMs);
  if (!Number.isFinite(remaining) || remaining > (guest ? CAPTION_WARN_GUEST_MS : CAPTION_WARN_FREE_MS)) return;
  const notices = await loadCaptionNotices();
  const key = guest ? 'guest' : captionToday();
  if (notices.warned === key || !captionRecentlyShown()) return;
  saveCaptionNotices({ warned: key });
  const minutes = String(Math.max(1, Math.ceil(remaining / 60000)));
  showCaptionNote(guest
    ? t('caption_preview_left', [minutes], `${minutes} min left in your free preview of caption furigana`)
    : t('caption_time_left', [minutes], `${minutes} min of caption furigana left today`));
}

function showCaptionNote(message) {
  removeCaptionNote();
  captionNote = captionSurface('tsukeru-caption-note');
  captionNote.setAttribute('role', 'status');
  captionNote.textContent = message;
  mountCaptionSurface(captionNote);
  captionNoteTimer = setTimeout(removeCaptionNote, CAPTION_NOTE_MS);
}

function removeCaptionNote() {
  if (captionNoteTimer) clearTimeout(captionNoteTimer);
  captionNoteTimer = 0;
  captionNote?.remove();
  captionNote = null;
}

// ── YouTube: Japanese captions exist but are off ─────────────────────────────

/** Offer to turn on this YouTube video's Japanese captions, once a video, and never again once closed. */
async function maybeOfferJapaneseCaptions(video) {
  if (currentSite !== 'youtube') return;
  const id = currentYoutubeVideoId();
  if (!id || captionOfferVideo === id) return;
  // An ad plays first: wait for the video itself.
  if (document.querySelector('#movie_player.ad-showing')) return;
  captionOfferVideo = id;
  const notices = await loadCaptionNotices();
  if (notices.offerClosed || (notices.offerIgnored?.day === captionToday() && notices.offerIgnored.count >= CAPTION_OFFER_MAX_IGNORED)) return;
  // Not when the captions could not get furigana now.
  if (captionAllowanceKnown === null) await refreshCaptionAllowance();
  if (!captionAllowanceOpen()) return;
  const tracks = await freshYoutubeCaptionTracks();
  if (!tracks?.japanese || tracks.showing || !isFuriganaActive || currentYoutubeVideoId() !== id) return;
  if (captionVideoOutcome(video) !== 'track_off') return;
  showCaptionOffer(id);
}

function showCaptionOffer(id) {
  removeCaptionOffer();
  const root = captionSurface('tsukeru-caption-card');
  root.dataset.kind = 'offer';
  root.setAttribute('role', 'status');
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'tsukeru-caption-card-close';
  close.textContent = '×';
  close.title = t('content_close', undefined, 'Close');
  close.setAttribute('aria-label', close.title);
  const actions = document.createElement('div');
  actions.className = 'tsukeru-caption-card-actions';
  const turnOn = document.createElement('button');
  turnOn.type = 'button';
  turnOn.className = 'tsukeru-caption-card-primary';
  turnOn.textContent = t('caption_turn_on_button', undefined, 'Turn on Japanese captions');
  actions.append(turnOn);
  root.append(close, captionText('p', 'tsukeru-caption-card-text', t('caption_turn_on_text', undefined, 'This video has Japanese captions.')), actions);
  close.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    saveCaptionNotices({ offerClosed: true });
    removeCaptionOffer();
  });
  turnOn.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    removeCaptionOffer();
    void turnOnJapaneseCaptions(id);
  });
  captionOffer = root;
  mountCaptionSurface(root);
  const leave = () => {
    // Never taken away from under the pointer or the keyboard.
    if (root.matches(':hover, :focus-within')) {
      captionOfferTimer = setTimeout(leave, 2000);
      return;
    }
    const today = captionToday();
    const before = captionNotices?.offerIgnored?.day === today ? captionNotices.offerIgnored.count : 0;
    saveCaptionNotices({ offerIgnored: { day: today, count: before + 1 } });
    removeCaptionOffer();
  };
  captionOfferTimer = setTimeout(leave, CAPTION_OFFER_SHOW_MS);
}

function removeCaptionOffer() {
  if (captionOfferTimer) clearTimeout(captionOfferTimer);
  captionOfferTimer = 0;
  captionOffer?.remove();
  captionOffer = null;
}

/** Ask YouTube's player (through page-captions) for the Japanese track, and say so if it did not change. */
async function turnOnJapaneseCaptions(id) {
  window.postMessage({ source: 'tsukeru-content-captions', kind: 'youtube-japanese-on', video: id }, location.origin);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (currentYoutubeVideoId() !== id) return;
    if ((await freshYoutubeCaptionTracks())?.showing) return;
  }
  showCaptionNote(t('caption_turn_on_failed', undefined, "Couldn't turn them on. Choose Japanese in the player's caption menu."));
}

/** Keep the card and note inside the player when it enters or leaves fullscreen. */
function onCaptionFullscreenChange() {
  if (captionCard) mountCaptionSurface(captionCard);
  if (captionNote) mountCaptionSurface(captionNote);
  if (captionOffer) mountCaptionSurface(captionOffer);
  if (captionTools?.root?.isConnected) mountCaptionSurface(captionTools.root);
  refreshCaptionPanelPlace();
}

/** The sign-in tab opened from the card connected Tsukeru and closed. */
function handleCaptionConnected() {
  removeCaptionCard();
  refreshCaptionAllowance().then(() => {
    if (!captionAllowanceOpen()) return;
    showToast(t('caption_connected_toast', undefined, 'Connected. Caption furigana is back on.'), { type: 'info', duration: 5000 });
    captionResumeProcessing();
  });
}

/**
 * Furigana is on: start every caption path this page can have. YouTube and
 * players that draw captions as page text get furigana in place (content-dom),
 * browser-drawn tracks and Netflix get the caption layer.
 */
function startVideoCaptions(settings) {
  // The top page tells the background to start captions in its embedded players' frames.
  if (window.top === window) askCaptionBackground({ action: 'frameCaptionsStart' });
  bindCaptionAllowance();
  bindCaptionTools();
  bindCaptionStudy();
  bindCaptionLayerListeners();
  startVideoCaptionsObserver(settings);
  // Turning furigana off forgot the lines.
  requestYoutubeLines();
  startCaptionLayers();
  attachNetflixLayer();
  if (captionPlayingVideo()) startCaptionWatch();
}

/**
 * A page without Japanese text of its own but with a video (here, or in an
 * embedded player's frame): turn furigana on for the video's captions only.
 */
async function pageHasVideo() {
  if (document.querySelector('video')) return true;
  if (!document.querySelector('iframe')) return false;
  const answer = await askCaptionBackground({ action: 'tabHasVideoFrames' });
  return Boolean(answer?.success && answer.has);
}

function startCaptionsOnly(settings) {
  isFuriganaActive = true;
  lastAppliedSettings = { ...settings };
  enableDictionaryPopups();
  refreshWordStates();
  startVideoCaptions(settings);
}

// ── Embedded frames ──────────────────────────────────────────────────────────
// In a frame (an embedded player), only captions get furigana: the frame
// follows the top page's Apply and Clear, and never answers messages, so the
// top page's answer is the one the popup and background get.

function startFrameCaptions(settings) {
  if (!settings || typeof settings !== 'object') return;
  const root = document.documentElement;
  (document.body || root).classList.remove('tsukeru-furigana-disabled');
  root.style.setProperty('--tsukeru-ruby-size', `${Number(settings.rubySize) || 0.65}em`);
  setRubyColor(settings.rubyColor);
  root.style.setProperty('--tsukeru-ruby-weight', settings.rubyWeight === 'bold' ? 'bold' : 'normal');
  root.setAttribute('data-tsukeru-custom-style', settings.removeCustomStyling ? 'off' : 'on');
  setLevelFilter(settings);
  isFuriganaActive = true;
  lastAppliedSettings = { ...settings };
  enableDictionaryPopups();
  refreshWordStates();
  startVideoCaptions(settings);
}

/**
 * In a frame: tell the background when it has a video (once loaded, when one
 * plays, and on each Apply), so the top page can start its captions.
 */
let frameVideoReported = false;
function reportFrameVideo() {
  if (frameVideoReported || !document.querySelector('video')) return;
  frameVideoReported = true;
  askCaptionBackground({ action: 'frameCaptionsReady' }).then((answer) => {
    if (!answer) frameVideoReported = false;
  });
}

function watchFrameVideo() {
  document.addEventListener('playing', (event) => {
    if (event.target instanceof HTMLVideoElement && !isFuriganaActive) reportFrameVideo();
  }, true);
  if (document.readyState === 'complete') reportFrameVideo();
  else window.addEventListener('load', reportFrameVideo, { once: true });
}

/** A message to a frame: Apply, Clear, and the caption sign-in's return. Never answered. */
function handleFrameCaptionMessage(request, sendResponse) {
  if (request?.action === 'applyFurigana') {
    // The tab's Apply reaches every frame; this frame starts once the top page asks for it.
    if (request.frameCaptions === true) startFrameCaptions(request.settings);
    else {
      frameVideoReported = false;
      reportFrameVideo();
    }
  }
  else if (request?.action === 'clearFurigana') clearFurigana();
  else if (request?.action === 'captionConnected') handleCaptionConnected();
  // The popup's live setting changes reach every frame; follow them while this frame shows captions.
  else if (request?.action === 'updateAppearance' && isFuriganaActive) applyAppearanceUpdate(request);
  else if (request?.action === 'updateLevel' && isFuriganaActive) setLevelFilter(request.settings || {});
  // Only the background's request for the top page is answered (the popup's own request reaches every frame).
  else if (request?.action === 'getVideoWords' && request.frameVideoWords === true && typeof sendResponse === 'function') {
    getVideoWords().then(sendResponse).catch(() => sendResponse({ available: false }));
    return true;
  }
  else if (request?.action === 'getCaptionHint' && request.frameCaptionHint === true && typeof sendResponse === 'function') {
    captionHintSoon().then((hint) => sendResponse({ hint })).catch(() => sendResponse({ hint: '' }));
    return true;
  }
  return false;
}

/** Furigana was cleared: stop counting and take the card and note away. */
function stopCaptionAllowance() {
  stopCaptionStudy();
  removeCaptionTools();
  stopCaptionTicks();
  stopCaptionWatch();
  removeCaptionCard();
  removeCaptionNote();
  removeCaptionOffer();
}

function bindCaptionAllowance() {
  if (captionBindingsReady) return;
  captionBindingsReady = true;
  for (const type of ['playing', 'pause', 'ended', 'emptied']) {
    document.addEventListener(type, onCaptionMediaEvent, true);
  }
  // A player that draws captions as page text may build its caption box only once a video plays.
  document.addEventListener('playing', (event) => {
    if (!isFuriganaActive || !(event.target instanceof HTMLVideoElement)) return;
    if (!videoCaptionObserver || videoCaptionContainer?.isConnected === false) {
      stopVideoCaptionsObserver();
      startVideoCaptionsObserver(lastAppliedSettings);
    }
  }, true);
  document.addEventListener('fullscreenchange', onCaptionFullscreenChange);
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.captionAllowance || changes.tsukeruSupporter) refreshCaptionAllowance();
    if (changes[CAPTION_NOTICES_KEY]) captionNotices = changes[CAPTION_NOTICES_KEY].newValue || {};
  });
}
