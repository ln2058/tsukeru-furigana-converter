/*
Module: bg-stats
Purpose: Keep Tsukeru's anonymous usage counters in the background: how many minutes of video caption furigana a reader used each day and whether the allowance ran out, which video sites a reader tried captions on (and whether Japanese captions were found there), what a watched video's captions looked like in which player, which upgrade prompts were shown, and which of a few Plus-related features were used. Each counter is queued at most once per local day and sent to EZFurigana in batches.

Inputs:
- Caption playback ticks and allowance refusals from `bg-captions` and the background's caption handlers.
- `captionStat` (`played` or `found`), `captionVideo` (a player and an outcome) and `promptViewed` (a placement) messages, checked in background.js, with the sender frame's address for the site.
- `noteFeatureUsed` from the background and `bg-anki`, and the Lines panel's `featureUsed` message (checked in background.js).
- The connection state from `bg-api` (`extensionPlan`, local storage only).

Outputs:
- Batched `{ name, dims }` counters posted through `bg-api` (`postExtensionStats`): `caption_day` { plan, minutes, limit }, `caption_site` { site, result, plan }, `caption_video` { site, player, outcome, plan }, `prompt_viewed` { placement, plan }, `page_limit` { plan } and `feature_used` { feature, plan }.

Side Effects:
- `chrome.storage.local`: `tsukeruStats` (the local day, the counters already queued that day, the unsent queue, when it was last sent, and the current caption day's milliseconds, plan and whether the allowance ran out).

Failure Modes:
- Storage failures drop that counter; counting never affects captions, prompts or furigana. A failed post keeps the queue for the next try, bounded.

Security Notes:
- Only fixed metric names and values from the lists below leave the browser: a page address is reduced here to one name from `CAPTION_SITES` (or `other`) and never sent, stored or logged. Posts carry no cookies, account token or identifier.
- Only this extension's content scripts and popup reach the message handlers (checked in background.js).
*/
import { extensionPlan, postExtensionStats } from './bg-api.js';
import { localDay } from './review-prompt.js';

export const STATS_KEY = 'tsukeruStats';
const MAX_QUEUE = 200;
const MAX_POST = 40;
const FLUSH_GAP_MS = 60 * 1000;
// A caption tick reports at most this much playback (as in bg-captions).
const MAX_TICK_MS = 6000;
const MINUTE_MS = 60 * 1000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const PROMPT_PLACEMENTS = new Set([
  'extension_header', 'extension_account', 'extension_captions', 'extension_video_words',
  'extension_translation', 'extension_explain', 'extension_sentence_audio', 'captions_sign_in',
  'extension_page_limit', 'extension_page_limit_guest', 'extension_ai', 'extension_anki', 'trial_offer',
]);
// The Lines panel opened with lines, a video's new words added in one press, and cards Anki on this computer took.
// Kept in step with the backend's FEATURES (app/services/extension_stats.py).
export const FEATURES = new Set(['lines', 'add_all', 'anki_desktop']);
export const CAPTION_RESULTS = new Set(['played', 'found']);
// The player a watched video plays in (from what the page shows), and what its captions looked like.
// Kept in step with the backend's PLAYERS and OUTCOMES (app/services/extension_stats.py).
export const CAPTION_PLAYERS = new Set([
  'youtube', 'netflix', 'bilibili', 'jwplayer', 'videojs', 'plyr', 'artplayer', 'dplayer',
  'shaka', 'mediaelement', 'flowplayer', 'html5',
]);
export const CAPTION_OUTCOMES = new Set(['found', 'found_overlay', 'track_off', 'no_japanese', 'styled', 'none']);

// Video sites named in caption counters, by registrable domain. YouTube and
// Netflix have caption support; the others are counted to see where readers
// try captions without it. Any other site is `other`.
const CAPTION_SITES = [
  ['youtube', ['youtube.com', 'youtube-nocookie.com', 'youtu.be']],
  ['netflix', ['netflix.com']],
  ['crunchyroll', ['crunchyroll.com']],
  ['prime_video', ['primevideo.com', 'amazon.co.jp', 'amazon.com']],
  ['disney_plus', ['disneyplus.com']],
  ['abema', ['abema.tv']],
  ['tver', ['tver.jp']],
  ['niconico', ['nicovideo.jp', 'nico.ms']],
  ['hulu', ['hulu.jp', 'hulu.com']],
  ['u_next', ['unext.jp']],
  ['bilibili', ['bilibili.com', 'bilibili.tv']],
];

/** The fixed site name for a page or frame address; never the address itself. */
export function captionSiteFor(url) {
  let host = '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') host = parsed.hostname.toLowerCase();
  } catch (_) {
    return 'other';
  }
  for (const [site, domains] of CAPTION_SITES) {
    if (domains.some((domain) => host === domain || host.endsWith(`.${domain}`))) return site;
  }
  return 'other';
}

/** The minutes band of a day's caption time. */
export function minutesBand(ms) {
  const minutes = ms / MINUTE_MS;
  if (minutes < 1) return 'lt1';
  if (minutes < 5) return '1-5';
  if (minutes < 15) return '5-15';
  if (minutes < 30) return '15-30';
  if (minutes < 60) return '30-60';
  return '60+';
}

/** The stored record, with a caption day only when it is well formed. */
export function cleanStats(raw) {
  const record = raw && typeof raw === 'object' ? raw : {};
  const caption = record.caption && typeof record.caption === 'object' && DAY_RE.test(record.caption.day)
    ? {
        day: record.caption.day,
        ms: Number.isFinite(record.caption.ms) && record.caption.ms > 0 ? Math.min(record.caption.ms, 864e5) : 0,
        lastAt: Number.isFinite(record.caption.lastAt) ? record.caption.lastAt : 0,
        limit: record.caption.limit === true,
        plan: typeof record.caption.plan === 'string' ? record.caption.plan : 'guest',
      }
    : null;
  return {
    day: typeof record.day === 'string' ? record.day : '',
    counted: Array.isArray(record.counted) ? record.counted.filter((key) => typeof key === 'string') : [],
    queue: Array.isArray(record.queue) ? record.queue.filter((item) => typeof item?.name === 'string') : [],
    sentAt: Number(record.sentAt) || 0,
    caption,
  };
}

/** Queue `item` unless `onceKey` was already queued today. */
export function enqueueStat(record, item, day, onceKey) {
  const counted = record.day === day ? record.counted : [];
  if (onceKey && counted.includes(onceKey)) return { ...record, day, counted };
  return {
    ...record,
    day,
    counted: onceKey ? [...counted, onceKey].slice(-MAX_QUEUE) : counted,
    queue: [...record.queue, item].slice(-MAX_QUEUE),
  };
}

/** A finished caption day becomes one `caption_day` counter; the current day is left alone. */
export function closeCaptionDay(record, today) {
  const caption = record.caption;
  if (!caption || caption.day === today) return record;
  const next = { ...record, caption: null };
  if (caption.ms <= 0 && !caption.limit) return next;
  return {
    ...next,
    queue: [...next.queue, {
      name: 'caption_day',
      dims: { plan: caption.plan, minutes: minutesBand(caption.ms), limit: caption.limit ? 'yes' : 'no' },
    }].slice(-MAX_QUEUE),
  };
}

/**
 * Add one caption tick to today's caption time. Like the allowance, a tick adds at most
 * the wall time since the last one, so two tabs playing at once count once.
 */
export function addCaptionTime(record, claimedMs, plan, now) {
  const today = localDay(now);
  const closed = closeCaptionDay(record, today);
  const caption = closed.caption || { day: today, ms: 0, lastAt: 0, limit: false, plan };
  const since = caption.lastAt ? now - caption.lastAt : MAX_TICK_MS;
  const counted = Math.max(0, Math.min(Number(claimedMs) || 0, MAX_TICK_MS, since));
  return { ...closed, caption: { ...caption, ms: caption.ms + counted, lastAt: now, plan } };
}

/** Mark today's caption day as having run out of allowance. */
export function markCaptionLimit(record, plan, now) {
  const today = localDay(now);
  const closed = closeCaptionDay(record, today);
  const caption = closed.caption || { day: today, ms: 0, lastAt: 0, limit: false, plan };
  return { ...closed, caption: { ...caption, limit: true, plan } };
}

// Every write goes through this queue, so messages from several tabs never overwrite each other.
let writes = Promise.resolve();

function update(change) {
  const work = writes.then(async () => {
    const stored = (await chrome.storage.local.get(STATS_KEY))[STATS_KEY];
    const next = await change(cleanStats(stored));
    if (next) await chrome.storage.local.set({ [STATS_KEY]: next });
    return next;
  });
  writes = work.catch(() => {});
  return work;
}

async function planNow() {
  return extensionPlan().catch(() => 'guest');
}

function settle(work, now) {
  return work.then(() => { flushSoon(now); return true; }).catch(() => false);
}

/** A caption tick of `claimedMs` milliseconds. */
export function noteCaptionTime(claimedMs, now = Date.now()) {
  return settle(planNow().then((plan) => update((record) => addCaptionTime(record, claimedMs, plan, now))), now);
}

/** The caption allowance ran out today (a refused tick or caption text). */
export function noteCaptionLimit(now = Date.now()) {
  return settle(planNow().then((plan) => update((record) => markCaptionLimit(record, plan, now))), now);
}

/** A video played with furigana on (`played`), or Japanese captions were found (`found`), on the site of `url`. */
export function noteCaptionSite(url, result, now = Date.now()) {
  if (!CAPTION_RESULTS.has(result)) return Promise.resolve(false);
  const site = captionSiteFor(url);
  return settle(planNow().then((plan) => update((record) => enqueueStat(
    closeCaptionDay(record, localDay(now)),
    { name: 'caption_site', dims: { site, result, plan } },
    localDay(now),
    `site:${site}:${result}`,
  ))), now);
}

/** What a watched video's captions looked like (`outcome`) in `player`, on the site of `url`. */
export function noteCaptionVideo(url, player, outcome, now = Date.now()) {
  if (!CAPTION_PLAYERS.has(player) || !CAPTION_OUTCOMES.has(outcome)) return Promise.resolve(false);
  const site = captionSiteFor(url);
  return settle(planNow().then((plan) => update((record) => enqueueStat(
    closeCaptionDay(record, localDay(now)),
    { name: 'caption_video', dims: { site, player, outcome, plan } },
    localDay(now),
    `video:${site}:${player}:${outcome}`,
  ))), now);
}

/** An upgrade or sign-in prompt was shown at `placement`. */
export function notePromptViewed(placement, now = Date.now()) {
  if (!PROMPT_PLACEMENTS.has(placement)) return Promise.resolve(false);
  return settle(planNow().then((plan) => update((record) => enqueueStat(
    closeCaptionDay(record, localDay(now)),
    { name: 'prompt_viewed', dims: { placement, plan } },
    localDay(now),
    `prompt:${placement}`,
  ))), now);
}

/** One of `FEATURES` was used. */
export function noteFeatureUsed(feature, now = Date.now()) {
  if (!FEATURES.has(feature)) return Promise.resolve(false);
  return settle(planNow().then((plan) => update((record) => enqueueStat(
    closeCaptionDay(record, localDay(now)),
    { name: 'feature_used', dims: { feature, plan } },
    localDay(now),
    `feature:${feature}`,
  ))), now);
}

/** The daily page characters ran out. */
export function notePageLimit(now = Date.now()) {
  return settle(planNow().then((plan) => update((record) => enqueueStat(
    closeCaptionDay(record, localDay(now)),
    { name: 'page_limit', dims: { plan } },
    localDay(now),
    'page_limit',
  ))), now);
}

/** Post the queued counters, at most once a minute; unsent ones stay for the next try. */
export async function flushStats(now = Date.now()) {
  let batch = null;
  await update((record) => {
    const closed = closeCaptionDay(record, localDay(now));
    if (!closed.queue.length || now - closed.sentAt < FLUSH_GAP_MS) return closed === record ? null : closed;
    batch = closed.queue.slice(0, MAX_POST);
    return { ...closed, sentAt: now };
  });
  if (!batch) return false;
  if (!(await postExtensionStats(batch))) return false;
  const sent = batch.length;
  await update((record) => ({ ...record, queue: record.queue.slice(sent) }));
  return true;
}

function flushSoon(now) {
  void flushStats(now).catch(() => {});
}
