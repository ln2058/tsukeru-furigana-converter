/*
Module: bg-api
Purpose: Execute backend workflows for furigana processing, dictionary data, audio proxying, account sentence audio and explanations, reading-error reports, the Discover feed, and Discover's anonymous counts.

Inputs:
- Text chunk payloads, settings, and action parameters.
- Network responses from EZFurigana API endpoints.

Outputs:
- Processed furigana HTML, reading-aware dictionary/enrichment payloads, base64 data URLs, report completion, and structured error metadata (including network and timeout codes).

Side Effects:
- Performs network fetches, tracks shared cooldown deadlines, and coalesces nonce acquisition/recovery across API requests.
- Persists only validated cooldown metadata, the current UTC day's and ISO week's random IDs, and the website's account token answer (a free account's or a Supporter's) through extension-local storage; backend quotas remain authoritative. A token refused before its expiry marks this browser disconnected, and the website does not reconnect it until the popup's Connect.
- Shares logical dictionary lookups and bounds completed in-memory dictionary results.
- Reads/writes furigana fragments, successful localized dictionary entries, and sentence explanations (by language and text hash) through `bg-cache`.
- Keeps Tsukeru Plus's plan figures (`plusPerks`) in local storage for an hour, and with the account token the plan's `tier`, its trial and the AI-reading pass.
- Keeps the popup Supporter view's plan figures in local storage (`supporterPerks`) for 12 hours, including the video caption minutes `bg-captions` counts against.
- Keeps the last Discover feed and its version tag in `chrome.storage.session`: used for an hour, then sent back with the tag, and kept another hour when the backend says it has not changed.
- Posts Discover's anonymous counts (`{ id, kind }` lists) and success counters (`{ name, dims }` lists from `bg-discover`) to /api/extension/discover/events, and the usage counters from `bg-stats` to /api/extension/events.

Failure Modes:
- Network/API failures, malformed responses, nonce retry exhaustion, and rate-limit rejections.
- A rejected shared dictionary lookup propagates to all joined callers and can be retried later.
- Missing required payload fields produce thrown errors.

Security Notes:
- Treat all backend responses as untrusted until sanitized by content scripts.
- Never sends page URLs: furigana requests carry only the text and settings.
- Sends only the per-worker session ID and the manifest version as identifying headers, plus, on furigana requests, a random day ID replaced each UTC day, a random week ID replaced each ISO week (UTC), the browser UI language's primary subtag, the connection as one of a few plan buckets (`x-extension-plan`: guest, free, trial, plus, supporter or lapsed), and `x-extension-surface: captions` for video caption text; no stable install ID and no account token.
- The usage counters carry only fixed metric names and fixed dimension values, without cookies, account token, session ID or any identifier.
- Sends the account token only to account endpoints (the plan check, sentence audio, sentence explanations, and localized dictionary lookups that may create a new entry, which count against the account's allowance; a free account's cache-only lookups too, so its weekly count shows), never with furigana or English dictionary requests.
- For a Tsukeru Plus (or its free trial) or Supporter account, furigana requests carry the AI-reading pass (`x-tsukeru-pass`): the backend issued it, it names no account and changes every day. The account token itself never goes with page text.
- Anki decks send the chosen words with their saved sentences, only when the reader sends cards; responses are bounded.
- Sentence audio sends one plain sentence of at most 120 characters, only after the reader clicks Play sentence; responses are bounded audio/mpeg.
- Sentence explanations send one plain sentence of at most 120 characters and the display language, only after the reader clicks Explain; responses are bounded JSON, reduced to bounded plain-text fields.
- Keep endpoint configuration centralized to avoid host sprawl.
- Audio proxy fetches accept only HTTPS www.ezfurigana.com on the default port and refuse redirects.
- The Discover request carries no level, words or account token: the feed is the same for everyone, and `discover` checks it before use. Articles open only from the stored feed, never from an address a sender supplies.
*/
// External network requests, furigana pipeline, and audio for the service worker.
import { sha256Hash, cacheGet, cacheSet, definitionCache, DEFINITION_CACHE_TTL, localizedCacheGet, localizedCacheSet } from './bg-cache.js';
import { kata2hira } from './utils.js';
import { normalizeDiscoverFeed } from './discover.js';

export const API_BASE_URL = 'https://www.ezfurigana.com';

export const DEFAULT_SETTINGS = {
  levelSystem: 'jlpt',
  jlptLevel: 5,
  gradeLevel: 4,
  furiganaType: 'hiragana',
  highlightMode: 'off',
  watchDynamic: true,
  removeCustomStyling: false,
  // The popup's ruby style, so the keyboard shortcut, context menu and
  // automatic sites apply it as the popup's Apply button does.
  rubySize: 0.65,
  rubyColor: '#475569',
  rubyWeight: 'normal',
  hideKnownFurigana: true,
  studyMode: false,
};

const BACKGROUND_DEFINITION_CACHE_MAX_ENTRIES = 200;
const definitionInFlightCache = new Map();

const COOLDOWN_OPERATIONS = new Set(['furigana', 'dictionary', 'examples', 'nonce']);
const COOLDOWN_TYPES = new Set([
  'request_count', 'char_rate', 'hourly_chars', 'daily_chars', 'lookup', 'examples', 'nonce',
]);
const LEGACY_RATE_LIMIT_FALLBACK_SECONDS = 60;
const MAX_RETRY_AFTER_SECONDS = 86400;
const MAX_AUDIO_RESPONSE_BYTES = 2 * 1024 * 1024;
const MIN_AUDIO_RESPONSE_BYTES = 100;
// JapanesePod101 answers a word it has no recording for with a spoken
// "audio not available" clip (HTTP 200), recognized by its size and digest.
const JP101_MISSING_AUDIO_BYTES = 52288;
const JP101_MISSING_AUDIO_SHA256 = new Set([
  'ae6398b5a27bc8c0a771df6c907ade794be15518174773c58c7c7ddd17098906',
]);
const AUDIO_RESPONSE_MIME_TYPES = new Set(['audio/mpeg']);
let cooldownState = {};
let cooldownHydrationPromise = null;

function getStorageLocal() {
  return globalThis.chrome?.storage?.local || globalThis.browser?.storage?.local || null;
}

async function readCooldownStorage() {
  const storage = getStorageLocal();
  if (!storage?.get) return {};
  try {
    const result = await storage.get('tsukeruRateLimitCooldowns');
    return result?.tsukeruRateLimitCooldowns && typeof result.tsukeruRateLimitCooldowns === 'object'
      ? result.tsukeruRateLimitCooldowns
      : {};
  } catch (_) {
    return {};
  }
}

async function writeCooldownStorage() {
  const storage = getStorageLocal();
  if (!storage?.set) return;
  try {
    await storage.set({ tsukeruRateLimitCooldowns: cooldownState });
  } catch (_) {
    // The in-memory copy remains authoritative for this worker when storage is unavailable.
  }
}

async function hydrateCooldownState() {
  if (!cooldownHydrationPromise) {
    cooldownHydrationPromise = readCooldownStorage().then((stored) => {
      const now = Date.now();
      cooldownState = Object.fromEntries(
        Object.entries(stored).filter(([, value]) => (
          value && typeof value === 'object'
          && COOLDOWN_OPERATIONS.has(value.operation)
          && Number.isFinite(value.expiresAt)
          && value.expiresAt > now
        ))
      );
      return cooldownState;
    });
  }
  return cooldownHydrationPromise;
}

function normalizeOperation(operation, fallback = 'furigana') {
  return COOLDOWN_OPERATIONS.has(operation) ? operation : fallback;
}

function normalizeRateLimitType(value) {
  return COOLDOWN_TYPES.has(value) ? value : null;
}

function getActiveCooldown(operation) {
  const normalizedOperation = normalizeOperation(operation);
  const record = cooldownState[normalizedOperation];
  if (!record || !Number.isFinite(record.expiresAt) || record.expiresAt <= Date.now()) {
    if (record) {
      delete cooldownState[normalizedOperation];
      void writeCooldownStorage();
    }
    return null;
  }
  return { ...record };
}

function createLocalCooldownError(record) {
  const error = new Error('Rate limit is active. Please wait before retrying.');
  error.status = record.status || 429;
  error.httpStatus = error.status;
  error.errorCode = record.status === 503 ? 'service_unavailable' : 'rate_limited';
  error.operation = record.operation;
  if (record.rateLimitType) error.rateLimitType = record.rateLimitType;
  error.retryAt = record.expiresAt;
  error.expiresAt = record.expiresAt;
  error.retryAfter = Math.max(1, Math.ceil((record.expiresAt - Date.now()) / 1000));
  return error;
}

async function enforceCooldown(operation) {
  await hydrateCooldownState();
  const active = getActiveCooldown(operation);
  if (active) throw createLocalCooldownError(active);
}

async function recordCooldown(error, expectedOperation) {
  await hydrateCooldownState();
  const delay = Number(error?.retryAfter);
  if (!Number.isFinite(delay) || delay <= 0 || (error?.status !== 429 && error?.status !== 503)) return;
  const operation = normalizeOperation(error.operation, expectedOperation);
  const expiresAt = Date.now() + Math.min(Math.floor(delay), MAX_RETRY_AFTER_SECONDS) * 1000;
  const current = cooldownState[operation];
  if (!current || !Number.isFinite(current.expiresAt) || expiresAt > current.expiresAt) {
    cooldownState[operation] = {
      status: error.status,
      operation,
      expiresAt,
      ...(normalizeRateLimitType(error.rateLimitType) && { rateLimitType: normalizeRateLimitType(error.rateLimitType) }),
    };
    await writeCooldownStorage();
  }
  error.retryAt = cooldownState[operation]?.expiresAt || expiresAt;
  error.expiresAt = error.retryAt;
}

export async function getRateLimitState() {
  await hydrateCooldownState();
  const now = Date.now();
  for (const [operation, record] of Object.entries(cooldownState)) {
    if (!record?.expiresAt || record.expiresAt <= now) delete cooldownState[operation];
  }
  void writeCooldownStorage();
  return { ...cooldownState };
}

function pruneDefinitionCache(now = Date.now()) {
  for (const [key, entry] of definitionCache.entries()) {
    if (now - entry.timestamp >= DEFINITION_CACHE_TTL) definitionCache.delete(key);
  }
  while (definitionCache.size > BACKGROUND_DEFINITION_CACHE_MAX_ENTRIES) {
    const oldestKey = definitionCache.keys().next().value;
    if (oldestKey === undefined) break;
    definitionCache.delete(oldestKey);
  }
}


// Split a marker-embedded string into [{marker, text}] pairs.
// Mirrors the split() strategy used by content.js's applyBatchResult — no lookahead needed.
export function dismantlePayload(text) {
  const chunks = [];
  const prefix = '__TSUKERU_SPLIT_';
  let searchIndex = 0;

  while (searchIndex < text.length) {
    const markerStart = text.indexOf(prefix, searchIndex);
    if (markerStart === -1) break;

    const markerEnd = text.indexOf('__', markerStart + prefix.length) + 2;
    if (markerEnd < 2) break; // malformed marker

    const markerStr = text.substring(markerStart, markerEnd);
    const nextMarkerStart = text.indexOf(prefix, markerEnd);
    const textContent = nextMarkerStart === -1
      ? text.substring(markerEnd)
      : text.substring(markerEnd, nextMarkerStart);

    chunks.push({ marker: markerStr, text: textContent });
    searchIndex = nextMarkerStart === -1 ? text.length : nextMarkerStart;
  }

  return chunks;
}

/** Process page text; `caption` marks video caption text for the backend's usage counts. */
export async function handleFuriganaRequest(payload, { caption = false } = {}) {
  const { textContent = '', settings = {} } = payload;

  // Settings suffix shared by all chunks (levels excluded — filtered client-side via CSS).
  // The trailing |0 is the retired first-occurrence flag, kept so existing cache entries still match.
  // AI-checked readings can differ, so they have their own entries.
  const aiPass = await aiReadingsWanted() ? await aiReadingPass().catch(() => '') : '';
  const settingsSuffix = `|${settings.furiganaType || 'hiragana'}|0${aiPass ? '|ai' : ''}`;
  let nonceRateLimit = null;
  let ai = null;
  let sentChars = 0;

  // ── Step 1: Dismantle the payload into per-node chunks ────────────────────
  const chunks = dismantlePayload(textContent);

  // No markers: unusual edge case — rate-check the whole payload and fetch raw.
  if (!chunks.length) {
    return { ...await fetchFromAPI(textContent, settings, { caption, aiPass }), sentChars: textContent.length };
  }

  // ── Step 2: Check cache per chunk (trim for key; re-inject whitespace on hit) ─
  const missingChunks = [];
  for (const chunk of chunks) {
    const trimmed = chunk.text.trim();

    // Blank/whitespace-only segments: pass through as-is, nothing to annotate.
    if (!trimmed) {
      chunk.processedHtml = chunk.text;
      continue;
    }

    const secureHash = await sha256Hash(trimmed);
    const key = secureHash + settingsSuffix;
    const hit = await cacheGet(key);
    if (hit !== null) {
      chunk.processedHtml = chunk.text.replace(trimmed, () => hit);
    } else {
      missingChunks.push(chunk);
    }
  }

  // ── Step 3: Fetch only missing chunks from the backend ───────────────────
  if (missingChunks.length > 0) {
    const missingChars = missingChunks.reduce((sum, c) => sum + c.text.length, 0);

    const missingPayload = missingChunks.map(c => c.marker + c.text).join('');
    const result = await fetchFromAPI(missingPayload, settings, { caption, aiPass });
    if (result.nonceRateLimit) nonceRateLimit = result.nonceRateLimit;
    ai = result.ai || null;
    sentChars = missingChars;
    // Past the day's AI words the readings are normal ones: do not keep them as checked.
    const keep = !(aiPass && ai && (ai.limitReached || !ai.active));

    const parsedChunks = dismantlePayload(result.processedHTML);
    const parsedMap = new Map(parsedChunks.map(c => [c.marker, c.text]));

    for (const chunk of missingChunks) {
      const rawHtml = parsedMap.get(chunk.marker) ?? chunk.text;
      chunk.processedHtml = rawHtml;
      const trimmed = chunk.text.trim();
      if (trimmed && keep) {
        await cacheSet(await sha256Hash(trimmed) + settingsSuffix, rawHtml.trim());
      }
    }
  }

  // ── Step 4: Reassemble with the exact current markers ────────────────────
  const finalHTML = chunks.map(c => c.marker + (c.processedHtml ?? c.text)).join('');
  return { processedHTML: finalHTML, sentChars, ...(ai && { ai }), ...(nonceRateLimit && { nonceRateLimit }) };
}

// ── Extension nonce ───────────────────────────────────────────────────────────
// A short-lived HMAC token issued by the backend that proves the caller went
// through the proper nonce-fetch flow. Included in every furigana request so
// the backend can distinguish genuine extension traffic from raw curl scrapers.
//
// Fail-open: if the nonce endpoint is unreachable, _extNonce stays null and
// requests proceed without a nonce until EXT_REQUIRE_NONCE=true is deployed.

let _extNonce = null;
let _extNonceExpiry = 0;
let _getExtNoncePromise = null; // coalesces concurrent callers to a single in-flight fetch
let _nonceRateLimitState = null;
let _nonceLastError = null;
const _EXT_NONCE_REFRESH_BEFORE_MS = 30_000; // refresh 30s before expiry
const _EXT_SESSION_ID = (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
  ? crypto.randomUUID()
  : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
// Additive header: the backend buckets usage and rate-limit analytics by release.
const _EXT_VERSION = (() => {
  try {
    const version = chrome?.runtime?.getManifest?.()?.version;
    return typeof version === 'string' && /^\d+(\.\d+){0,3}$/.test(version) ? version : '';
  } catch {
    return '';
  }
})();

// Random IDs for counting daily and weekly users. A new one replaces each at
// the next UTC day or ISO week, so neither can serve as an install ID; the
// backend also salts them by date or week.
const _EXT_PERIOD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function _utcDay(now) {
  return new Date(now).toISOString().slice(0, 10);
}

// ISO 8601 week in UTC, such as 2026-W46. Weeks start on Monday and belong to
// the year of their Thursday.
function _isoWeek(now) {
  const date = new Date(now);
  const weekday = (date.getUTCDay() + 6) % 7;
  const thursday = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - weekday + 3);
  const year = new Date(thursday).getUTCFullYear();
  const week = 1 + Math.floor((thursday - Date.UTC(year, 0, 1)) / 604_800_000);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

function _periodIdSource(storageKey, periodField, periodOf) {
  let current = null;
  let pending = null;
  const isCurrent = (record, period) =>
    record?.[periodField] === period && typeof record.id === 'string' && _EXT_PERIOD_ID_RE.test(record.id);

  async function load(period) {
    const storage = getStorageLocal();
    try {
      const stored = (await storage?.get?.(storageKey))?.[storageKey];
      if (isCurrent(stored, period)) return stored;
    } catch (_) {
      // Fall through to a fresh ID; counting must never block furigana.
    }
    const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : '';
    if (!_EXT_PERIOD_ID_RE.test(id)) return null;
    const record = { [periodField]: period, id };
    try {
      await storage?.set?.({ [storageKey]: record });
    } catch (_) {
      // The in-memory ID still counts this worker's requests for the period.
    }
    return record;
  }

  return async function periodId(now = Date.now()) {
    const period = periodOf(now);
    if (isCurrent(current, period)) return current.id;
    if (!pending) {
      pending = load(period).finally(() => { pending = null; });
    }
    const record = await pending;
    if (isCurrent(record, period)) current = record;
    return isCurrent(record, period) ? record.id : '';
  };
}

const _getExtensionDayId = _periodIdSource('tsukeruDayId', 'day', _utcDay);
const _getExtensionWeekId = _periodIdSource('tsukeruWeekId', 'week', _isoWeek);

// The browser's UI language as a bare primary subtag ("en", "ja"), so the
// backend can count which languages extension users read in.
const _EXT_UI_LANGUAGE = (() => {
  try {
    const tag = chrome?.i18n?.getUILanguage?.();
    const primary = typeof tag === 'string' ? tag.split(/[-_]/, 1)[0].toLowerCase() : '';
    return /^[a-z]{2,3}$/.test(primary) ? primary : '';
  } catch {
    return '';
  }
})();

function _extensionHeaders() {
  return _EXT_VERSION
    ? { 'x-extension-session-id': _EXT_SESSION_ID, 'x-extension-version': _EXT_VERSION }
    : { 'x-extension-session-id': _EXT_SESSION_ID };
}

// Account token from the website (see content-sync), for free accounts and
// Supporters alike. It names the account; the backend looks up the current
// plan on every use, so `plan` here only drives what the UI shows.
const _SUPPORTER_KEY = 'tsukeruSupporter';
const _SUPPORTER_TOKEN_RE = /^v2\.[0-9a-f]{32}\.[0-9]{1,9}\.[0-9]{1,12}\.[0-9a-f]{64}$/;
const _SUPPORTER_RECHECK_MS = 24 * 60 * 60 * 1000;
// A Free answer is asked again on the next visit, so an upgrade or a switch
// to a Supporter account shows up at once.
const _FREE_RECHECK_MS = 60 * 1000;
const _SUPPORTER_PLAN_TTL_MS = 60 * 60 * 1000;
// A token refused this long before its expiry was revoked, not expired.
const _REVOKED_MARGIN_MS = 10 * 60 * 1000;
let _supporterPlanCache = null;

async function _readSupporter() {
  try {
    const record = (await getStorageLocal()?.get?.(_SUPPORTER_KEY))?.[_SUPPORTER_KEY];
    return record && typeof record === 'object' ? record : null;
  } catch (_) {
    return null;
  }
}

function _hasLiveToken(record, now) {
  return typeof record?.token === 'string' && _SUPPORTER_TOKEN_RE.test(record.token)
    && Number.isFinite(record.expiresAt) && record.expiresAt * 1000 > now;
}

// An AI-reading pass (backend: extension_ai_readings).
const _AI_PASS_RE = /^p1\.(?:trial|plus|supporter)\.[0-9a-f]{32}\.[0-9]{1,12}\.[0-9a-f]{64}$/;
const _AI_PASS_MARGIN_MS = 5 * 60 * 1000;
const _AI_PASS_RETRY_MS = 10 * 60 * 1000;

/**
 * What the backend adds to `plan`, which stays 'supporter' for Tsukeru Plus so
 * older versions keep working: the tier, the Plus trial, and the AI pass.
 */
function _planDetails(body, plan) {
  const seconds = (value) => (Number.isInteger(value) && value > 0 ? value : null);
  const pass = body?.ai_pass;
  return {
    tier: plan === 'supporter' && body?.tier === 'plus' ? 'plus' : plan,
    trialUntil: plan === 'supporter' ? seconds(body?.trial_until) : null,
    trialAvailable: plan === 'free' && body?.trial_available === true,
    ...(plan === 'supporter' && typeof pass?.token === 'string' && _AI_PASS_RE.test(pass.token) && seconds(pass.expires_at)
      && { aiPass: { token: pass.token, expiresAt: pass.expires_at } }),
  };
}

let _aiPassAskedAt = 0;

/** The reader's own switch for AI-checked readings (Settings), on by default. */
async function aiReadingsWanted() {
  try {
    return (await chrome.storage.sync.get({ aiReadings: true })).aiReadings !== false;
  } catch (_) {
    return true;
  }
}

/** The pass that lets page text use the AI model, renewed when it runs out; '' without one. */
export async function aiReadingPass(now = Date.now()) {
  // A trial has a few AI-checked words a day, until it ends.
  const trialOver = (record) => Boolean(record?.trialUntil) && record.trialUntil * 1000 <= now;
  const live = (record) => (!trialOver(record) && record?.aiPass?.expiresAt * 1000 > now + _AI_PASS_MARGIN_MS ? record.aiPass.token : '');
  const record = await _readSupporter();
  if (record?.plan !== 'supporter' || trialOver(record) || !_hasLiveToken(record, now)) return '';
  if (live(record)) return live(record);
  // Ask at most every ten minutes, so a server without the model is not asked for each batch.
  if (now - _aiPassAskedAt < _AI_PASS_RETRY_MS) return '';
  _aiPassAskedAt = now;
  await getSupporterPlan(now, { fresh: true });
  return live(await _readSupporter());
}

/**
 * The connection as a plan bucket for usage counts: `guest` (never connected),
 * `free`, `plus`, `supporter`, or `lapsed` (the token expired or the account disconnected
 * this browser). From local storage only.
 */
export async function extensionPlan(now = Date.now()) {
  const { state, tier, trialUntil } = await getSupporterStatus(now);
  // A free trial is counted apart from paid Plus.
  if (state === 'supporter' && trialUntil) return 'trial';
  if (state === 'supporter' && tier === 'plus') return 'plus';
  if (state === 'free' || state === 'supporter') return state;
  if (state === 'expired' || state === 'disconnected') return 'lapsed';
  return 'guest';
}

/** Whether the website page should ask for a fresh token (Supporters daily, Free each visit). */
export async function supporterRefreshDue(now = Date.now(), { forced = false } = {}) {
  const record = await _readSupporter();
  // Only the popup's Connect reconnects a disconnected browser, even for a forced recheck.
  if (record?.plan === 'disconnected') return false;
  if (forced) return true;
  if (!Number.isFinite(record?.checkedAt)) return true;
  if (!_hasLiveToken(record, now)) return true;
  const wait = record.plan === 'supporter' ? _SUPPORTER_RECHECK_MS : _FREE_RECHECK_MS;
  if (now - record.checkedAt < wait) return false;
  // Before renewing, make sure the account has not disconnected this browser.
  await getSupporterPlan(now, { fresh: true });
  return (await _readSupporter())?.plan !== 'disconnected';
}

/** Store the website's answer: the account's plan and its token (older websites sent Free without one). */
export async function storeSupporterHandoff(answer, now = Date.now(), { connect = false } = {}) {
  const storage = getStorageLocal();
  _supporterPlanCache = null;
  // `changed` tells the website page to confirm a new connection once.
  const before = (await getSupporterStatus(now)).state;
  // A disconnected browser stays so until the user's own Connect (never an automatic recheck).
  if (before === 'disconnected' && !connect) return { plan: 'disconnected', changed: false };
  if (answer?.plan === 'supporter' && _hasLiveToken(answer, now)) {
    await storage.set({ [_SUPPORTER_KEY]: {
      plan: 'supporter', token: answer.token, expiresAt: answer.expiresAt, checkedAt: now, ..._planDetails(answer.details, 'supporter'),
    } });
    return { plan: 'supporter', changed: before !== 'supporter' };
  }
  if (answer?.plan === 'free') {
    const token = _hasLiveToken(answer, now) ? { token: answer.token, expiresAt: answer.expiresAt } : {};
    await storage.set({ [_SUPPORTER_KEY]: { plan: 'free', ...token, checkedAt: now, ..._planDetails(answer.details, 'free') } });
    return { plan: 'free', changed: before !== 'free' };
  }
  throw new Error('Invalid Supporter handoff');
}

/**
 * What this browser holds, from local storage only (no request): `account`
 * when a live account token is stored, `supporter` when it was a Supporter's.
 */
export async function getAccountToken(now = Date.now()) {
  const record = await _readSupporter();
  const account = _hasLiveToken(record, now);
  return { account, supporter: account && record.plan === 'supporter' };
}

/** Whether a live Supporter token is stored (no request). */
export async function hasSupporterToken(now = Date.now()) {
  return (await getAccountToken(now)).supporter;
}

/**
 * Drop a token the backend refused. One refused well before its expiry was
 * revoked (Disconnect on the website), so this browser stays disconnected
 * until the popup's Connect; one refused near its expiry has just expired.
 */
async function _markRefused(token, now) {
  _supporterPlanCache = null;
  try {
    const record = await _readSupporter();
    if (record?.token !== token) return; // A newer token arrived meanwhile.
    const plan = _hasLiveToken(record, now + _REVOKED_MARGIN_MS) ? 'disconnected' : 'expired';
    await getStorageLocal().set({ [_SUPPORTER_KEY]: { plan, checkedAt: now } });
  } catch (_) { /* retried next time */ }
}

/** Header for account endpoints; empty without a live token. */
export async function supporterHeaders(now = Date.now()) {
  const record = await _readSupporter();
  return _hasLiveToken(record, now) ? { 'x-tsukeru-supporter': record.token } : {};
}

/**
 * How this browser is connected to EZFurigana, for the popup: 'none' (never
 * connected), 'free', 'supporter', 'expired' (was a Supporter, token gone), or
 * 'disconnected' (the account disconnected it; only Connect reconnects).
 */
export async function getSupporterStatus(now = Date.now()) {
  const record = await _readSupporter();
  if (!record) return { state: 'none' };
  if (record.plan === 'supporter' && record.trialUntil && record.trialUntil * 1000 <= now) {
    // The trial ended since the last check.
    return { state: 'free', checkedAt: record.checkedAt, trialAvailable: false, trialEnded: true };
  }
  if (record.plan === 'supporter') {
    return _hasLiveToken(record, now)
      ? {
          state: 'supporter', checkedAt: record.checkedAt, expiresAt: record.expiresAt,
          tier: record.tier === 'plus' ? 'plus' : 'supporter', trialUntil: record.trialUntil || null,
        }
      : { state: 'expired' };
  }
  // A free account's token is renewed on the next website visit, so it stays connected meanwhile.
  if (record.plan === 'free') return { state: 'free', checkedAt: record.checkedAt, trialAvailable: record.trialAvailable === true };
  if (record.plan === 'expired') return { state: 'expired' };
  if (record.plan === 'disconnected') return { state: 'disconnected' };
  return { state: 'none' };
}

/**
 * The current plan ('supporter' or 'free'), confirmed with the backend at most
 * hourly, or now with `fresh` (the popup's account card and the daily renewal).
 */
export async function getSupporterPlan(now = Date.now(), { fresh = false } = {}) {
  const headers = await supporterHeaders(now);
  if (!headers['x-tsukeru-supporter']) return 'free';
  if (!fresh && _supporterPlanCache && now < _supporterPlanCache.until) return _supporterPlanCache.plan;
  // Offline or failing: keep the last answer the website gave.
  const lastPlan = async () => ((await _readSupporter())?.plan === 'supporter' ? 'supporter' : 'free');
  let response;
  try {
    response = await fetch(`${API_BASE_URL}/api/extension/plan`, {
      method: 'GET',
      headers: { ..._extensionHeaders(), ...headers },
      credentials: 'omit',
      mode: 'cors',
      cache: 'no-store',
      redirect: 'error',
    });
  } catch (_) {
    return lastPlan();
  }
  if (response.status === 401) {
    await _markRefused(headers['x-tsukeru-supporter'], now);
    return 'free';
  }
  if (!response.ok) return lastPlan();
  const body = await response.json().catch(() => null);
  const plan = body?.plan === 'supporter' ? 'supporter' : 'free';
  // An upgrade or a lapse: the same token keeps working at the new plan.
  try {
    const record = await _readSupporter();
    if (record?.token === headers['x-tsukeru-supporter']) {
      const { token, expiresAt, checkedAt } = record;
      const next = { plan, token, expiresAt, checkedAt, ..._planDetails(body, plan) };
      if (JSON.stringify(next) !== JSON.stringify(record)) await getStorageLocal().set({ [_SUPPORTER_KEY]: next });
    }
  } catch (_) { /* retried next time */ }
  _supporterPlanCache = { plan, until: now + _SUPPORTER_PLAN_TTL_MS };
  return plan;
}

/**
 * Start the connected account's 7-day Tsukeru Plus trial.
 * Throws with `code` account_required, plus_trial_unavailable, plus_trial_used_elsewhere (another account had it), rate_limited or trial_unavailable.
 */
export async function startPlusTrial(now = Date.now()) {
  const headers = await supporterHeaders(now);
  const fail = (code) => Object.assign(new Error('Plus trial failed'), { code });
  if (!headers['x-tsukeru-supporter']) throw fail('account_required');
  const response = await fetch(`${API_BASE_URL}/api/extension/trial`, {
    method: 'POST',
    headers: { ..._extensionHeaders(), ...headers },
    credentials: 'omit',
    mode: 'cors',
    cache: 'no-store',
    redirect: 'error',
  });
  const body = await response.json().catch(() => null);
  if (response.status === 401) {
    await _markRefused(headers['x-tsukeru-supporter'], now);
    throw fail('account_required');
  }
  if (!response.ok || body?.ok !== true) {
    throw fail(['plus_trial_unavailable', 'plus_trial_used_elsewhere', 'rate_limited'].includes(body?.error) ? body.error : 'trial_unavailable');
  }
  // Read the new plan the usual way, so every page and the popup follow it.
  _supporterPlanCache = null;
  await getSupporterPlan(now, { fresh: true });
  return getSupporterStatus(now);
}

// ── Discover feed ────────────────────────────────────────────────────────────

const DISCOVER_CACHE_KEY = 'discoverFeedCache';
const DISCOVER_CACHE_MS = 60 * 60 * 1000;
const MAX_DISCOVER_RESPONSE_CHARS = 4 * 1024 * 1024;

async function readDiscoverCacheEntry() {
  try {
    const cached = (await chrome.storage.session.get(DISCOVER_CACHE_KEY))[DISCOVER_CACHE_KEY];
    return cached && typeof cached === 'object' ? cached : null;
  } catch (_) {
    return null;
  }
}

async function readDiscoverCache(now) {
  const cached = await readDiscoverCacheEntry();
  if (!cached || !(cached.at <= now) || now - cached.at >= DISCOVER_CACHE_MS) return null;
  return normalizeDiscoverFeed(cached.feed);
}

// The feed's version tag: a short quoted digest, as the backend sends it.
const DISCOVER_TAG_RE = /^(W\/)?"[0-9a-f]{8,64}"$/;

async function readDiscoverResponse(response) {
  if (!response.ok) return null;
  const text = await response.text();
  if (text.length > MAX_DISCOVER_RESPONSE_CHARS) return null;
  try {
    return normalizeDiscoverFeed(JSON.parse(text));
  } catch (_) {
    return null;
  }
}

/**
 * The Discover feed: the stored copy for an hour, else the backend's.
 * After the hour the stored copy's tag goes with the request; when the backend answers that it has not
 * changed (304), the stored copy is kept for another hour without downloading it again.
 */
export async function fetchDiscoverFeed(now = Date.now()) {
  const cached = await readDiscoverCache(now);
  if (cached) return cached;
  const stale = await readDiscoverCacheEntry();
  const staleFeed = stale && DISCOVER_TAG_RE.test(String(stale.tag)) ? normalizeDiscoverFeed(stale.feed) : null;
  let feed = null;
  let tag = '';
  try {
    const response = await fetch(`${API_BASE_URL}/api/extension/discover`, {
      method: 'GET',
      headers: staleFeed ? { ..._extensionHeaders(), 'If-None-Match': stale.tag } : _extensionHeaders(),
      credentials: 'omit',
      mode: 'cors',
      cache: 'no-store',
      redirect: 'error',
    });
    if (response.status === 304 && staleFeed) {
      feed = staleFeed;
      tag = stale.tag;
    } else {
      feed = await readDiscoverResponse(response);
      const sent = response.headers?.get?.('etag') || '';
      tag = feed && DISCOVER_TAG_RE.test(sent) ? sent : '';
    }
  } catch (_) {
    feed = null;
  }
  if (!feed) throw Object.assign(new Error('Discover feed unavailable'), { code: 'discover_unavailable' });
  try {
    await chrome.storage.session.set({ [DISCOVER_CACHE_KEY]: { at: now, feed, tag } });
  } catch (_) { /* Fetched again next time. */ }
  return feed;
}

/** The article with this ID in the stored feed, or null when it is not in it. */
export async function discoverArticle(id, now = Date.now()) {
  const feed = (await readDiscoverCache(now)) || (await fetchDiscoverFeed(now).catch(() => null));
  return feed?.articles.find((article) => article.id === id) || null;
}

/** The address of an article in the stored feed, or '' when the ID is not in it. */
export async function discoverArticleUrl(id, now = Date.now()) {
  return (await discoverArticle(id, now))?.url || '';
}

const DISCOVER_EVENTS_TIMEOUT_MS = 10000;

/**
 * Post anonymous Discover counts ([{ id, kind }]) and success counters ([{ name, dims }]). No cookies,
 * account token or session ID go with them. True when the server took them (or refused them for good),
 * false to try again later.
 */
export async function postDiscoverEvents(events, stats = []) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DISCOVER_EVENTS_TIMEOUT_MS);
  try {
    const response = await fetch(`${API_BASE_URL}/api/extension/discover/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(stats.length ? { events, stats } : { events }),
      credentials: 'omit',
      mode: 'cors',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    });
    // 400 will not get better on a retry; 404 means the server has no Discover yet.
    return response.ok || response.status === 400 || response.status === 404;
  } catch (_) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

const EXTENSION_EVENTS_TIMEOUT_MS = 10000;

/**
 * Post anonymous usage counters ([{ name, dims }] from `bg-stats`). No cookies, account
 * token or session ID go with them. True when the server took them (or refused them for
 * good, or does not have the route yet), false to try again later.
 */
export async function postExtensionStats(stats) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EXTENSION_EVENTS_TIMEOUT_MS);
  try {
    const response = await fetch(`${API_BASE_URL}/api/extension/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ stats }),
      credentials: 'omit',
      mode: 'cors',
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    });
    return response.ok || response.status === 400 || response.status === 404;
  } catch (_) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

function _nonceLog(event, detail = {}) {
  console.info('[tsukeru][nonce]', event, detail);
}

function _resetExtNonce(reason) {
  _extNonce = null;
  _extNonceExpiry = 0;
  _nonceLog('nonce-reset', { reason, extSessionId: _EXT_SESSION_ID });
}

_resetExtNonce('service-worker-start');

async function _getExtNonce() {
  const now = Date.now();
  if (_extNonce && now < _extNonceExpiry - _EXT_NONCE_REFRESH_BEFORE_MS) {
    return _extNonce;
  }
  // Coalesce concurrent callers: if a fetch is already in-flight, await it.
  if (_getExtNoncePromise) return _getExtNoncePromise;

  _getExtNoncePromise = (async () => {
    _resetExtNonce('nonce-refresh-start');
    _nonceLastError = null;
    _nonceLog('nonce-fetch-start', { extSessionId: _EXT_SESSION_ID });
    try {
      const res = await fetchWithCooldown(`${API_BASE_URL}/api/extension/nonce`, {
        method: 'GET',
        headers: _extensionHeaders(),
        credentials: 'omit',
        mode: 'cors',
        cache: 'no-store',
      }, 'nonce');
      const data = await res.json();
      if (!data?.nonce) {
        _nonceLastError = new Error('Extension nonce response was missing a nonce');
        _nonceLog('nonce-fetch-failed', { extSessionId: _EXT_SESSION_ID, reason: 'missing_nonce_field' });
        return null;
      }
      _extNonce = data.nonce;
      _nonceLastError = null;
      _nonceRateLimitState = null;
      const expiresIn = Number(data.expires_in);
      _extNonceExpiry = Number.isFinite(expiresIn) && expiresIn > 0
        ? now + (expiresIn * 1000)
        : now + 60_000;
      _nonceLog('nonce-fetch-success', {
        extSessionId: _EXT_SESSION_ID,
        expiresInMs: Math.max(_extNonceExpiry - now, 0),
      });
      return _extNonce;
    } catch (err) {
      _nonceLastError = err instanceof Error ? err : new Error('Extension nonce request failed');
      if (_nonceLastError.status === 429 || _nonceLastError.status === 503) {
        _nonceRateLimitState = {
          rateLimitType: _nonceLastError.rateLimitType || 'nonce',
          retryAfter: _nonceLastError.retryAfter,
          retryAt: _nonceLastError.retryAt,
        };
      }
      _nonceLog('nonce-fetch-failed', {
        extSessionId: _EXT_SESSION_ID,
        reason: 'network_exception',
        errorType: err?.name || 'error',
      });
      return null;
    } finally {
      _getExtNoncePromise = null;
    }
  })();

  return _getExtNoncePromise;
}

async function _getExtNonceForFurigana() {
  _nonceRateLimitState = null;
  const nonce = await _getExtNonce();
  const rateLimit = _nonceRateLimitState;
  _nonceRateLimitState = null;
  return { nonce, rateLimit };
}

// Low-level API fetch — sends raw textContent and returns { processedHTML }.
/** The AI model's counts for one request, or null (an older server, or no model). */
export function cleanAiCounts(value) {
  if (!value || typeof value !== 'object') return null;
  const words = (number) => (Number.isInteger(number) && number >= 0 ? Math.min(number, 100000) : 0);
  return {
    active: value.active === true,
    checked: words(value.checked),
    eligible: words(value.eligible),
    improved: words(value.improved),
    limitReached: value.limit_reached === true,
  };
}

export async function fetchFromAPI(textContent, settings, { caption = false, aiPass = '' } = {}) {
  const apiUrl = API_BASE_URL;
  const endpoints = [`${apiUrl}/api/extension/furigana`, `${apiUrl}/furigana/html`];
  let lastError = null;

  let nonceResult = await _getExtNonceForFurigana();
  let nonce = nonceResult.nonce;
  const dayId = await _getExtensionDayId();
  const weekId = await _getExtensionWeekId();
  const plan = await extensionPlan().catch(() => '');
  // Additive headers: the backend counts users per plan and caption requests.
  const furiganaHeaders = () => ({
    ..._extensionHeaders(),
    ...(dayId && { 'x-extension-day-id': dayId }),
    ...(weekId && { 'x-extension-week-id': weekId }),
    ...(_EXT_UI_LANGUAGE && { 'x-extension-ui-language': _EXT_UI_LANGUAGE }),
    ...(plan && { 'x-extension-plan': plan }),
    ...(caption && { 'x-extension-surface': 'captions' }),
    // The backend counts the words the AI model could check; only a pass lets it check them.
    'x-tsukeru-ai': '1',
    ...(aiPass && { 'x-tsukeru-pass': aiPass }),
  });
  let nonceRateLimit = nonceResult.rateLimit;
  let nonceRetryUsed = false;

  for (const endpoint of endpoints) {
    try {
      // Build FormData as a closure so the retry below can re-invoke it after
      // nonce is cleared, without duplicating the field list.
      const buildFormData = () => {
        const fd = new FormData();
        fd.append('input_mode', 'text');
        fd.append('engine', 'sudachi');
        // Always request jlpt_level=5 (max-render: backend annotates all words); JLPT filtering is CSS-driven client-side
        fd.append('jlpt_level', '5');
        fd.append('furigana_type', settings.furiganaType || DEFAULT_SETTINGS.furiganaType);
        fd.append('raw_text', textContent);
        fd.append('csrf_token', '');
        // Include nonce when available; backend verifies if present, ignores if absent
        // until EXT_REQUIRE_NONCE=true is deployed server-side.
        if (nonce) fd.append('ext_nonce', nonce);
        return fd;
      };

      let response;
      try {
        response = await fetchWithCooldown(endpoint, {
        method: 'POST',
        body: buildFormData(),
        headers: furiganaHeaders(),
        credentials: 'omit',
        mode: 'cors',
        }, 'furigana');
      } catch (error) {
        if (
          error?.status === 403
          && endpoint.includes('/api/extension/')
          && !nonceRetryUsed
          && isRecognizedNonceFailure(error.body)
        ) {
          nonceRetryUsed = true;
          // Refused for an old nonce, or because the first nonce request failed and none was sent.
          const hadNonce = Boolean(nonce);
          nonce = _extNonce && _extNonce !== nonce ? _extNonce : null;
          if (!nonce) {
            _resetExtNonce('furigana-403');
            nonceResult = await _getExtNonceForFurigana();
            nonce = nonceResult.nonce;
            if (nonceResult.rateLimit) nonceRateLimit = nonceResult.rateLimit;
          }
          // Asking again without one would only be refused again.
          if (!nonce && !hadNonce) throw error;
          response = await fetchWithCooldown(endpoint, {
            method: 'POST',
            body: buildFormData(),
            headers: furiganaHeaders(),
            credentials: 'omit',
            mode: 'cors',
          }, 'furigana');
        } else {
          throw error;
        }
      }

      const contentType = response.headers.get('content-type') || '';
      let processedHTML = null;
      let ai = null;
      if (contentType.includes('application/json')) {
        const data = await response.json();
        if (data?.html) {
          processedHTML = data.html;
          ai = cleanAiCounts(data.ai);
        } else {
          const malformed = new Error('JSON response missing html field');
          malformed.status = 502;
          throw malformed;
        }
      } else {
        const responseText = await response.text();
        processedHTML = extractProcessedHtml(responseText);
      }

      if (!processedHTML) {
        const malformed = new Error('Could not read processed HTML from backend response.');
        malformed.status = 502;
        throw malformed;
      }

      return { processedHTML, ...(ai && { ai }), ...(nonceRateLimit && { nonceRateLimit }) };
    } catch (err) {
      lastError = err;
      console.error('Tsukeru fetch exception', endpoint, err);
      if (err?.status === 404 || err?.status === 405) continue;
      throw err;
    }
  }

  throw lastError || new Error('API request failed');
}

function extractElementInnerHtmlById(htmlText, id) {
  const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    `<([a-zA-Z0-9:-]+)\\b[^>]*\\bid=["']${escapedId}["'][^>]*>([\\s\\S]*?)<\\/\\1>`,
    'i'
  );
  const match = htmlText.match(pattern);
  return match?.[2]?.trim() || '';
}

// Parse HTML fallback responses when backend does not return JSON.
// Service-worker environments can lack DOMParser, so include a regex fallback.
function extractProcessedHtml(htmlText) {
  if (typeof htmlText !== 'string' || !htmlText.trim()) return null;

  if (typeof DOMParser !== 'undefined') {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(htmlText, 'text/html');
      const preview = doc.querySelector('#normalPreview');
      if (preview && preview.innerHTML.trim()) return preview.innerHTML;
      const resultSection = doc.querySelector('#result');
      if (resultSection && resultSection.innerHTML.trim()) return resultSection.innerHTML;
      const bodyContent = doc.body?.innerHTML?.trim();
      if (bodyContent) return bodyContent;
    } catch (err) {
      console.error('Failed to parse backend response via DOMParser:', err);
    }
  }

  const preview = extractElementInnerHtmlById(htmlText, 'normalPreview');
  if (preview) return preview;

  const resultSection = extractElementInnerHtmlById(htmlText, 'result');
  if (resultSection) return resultSection;

  const bodyMatch = htmlText.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const bodyContent = bodyMatch?.[1]?.trim();
  if (bodyContent) return bodyContent;

  const trimmed = htmlText.trim();
  return trimmed || null;
}

const MAX_API_ERROR_TEXT_LENGTH = 300;
const SUPPORTED_LOOKUP_READING_TYPES = new Set(['hiragana', 'katakana', 'romaji']);

function safeErrorText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_API_ERROR_TEXT_LENGTH);
}

export function normalizeResponseMimeType(value) {
  return String(value || '').split(';', 1)[0].trim().toLowerCase();
}

function getResponseContentLength(response) {
  const value = String(response?.headers?.get?.('Content-Length') || '').trim();
  if (!/^\d+$/.test(value)) return null;
  const length = Number(value);
  return Number.isSafeInteger(length) ? length : null;
}

function responseTooLargeError() {
  const error = new Error('Downloaded response exceeds the permitted size');
  error.code = 'response_too_large';
  return error;
}

export async function readBoundedResponseBlob(response, { maxBytes, allowedMimeTypes }) {
  const mimeType = normalizeResponseMimeType(response?.headers?.get?.('Content-Type'));
  const allowed = new Set(Array.from(allowedMimeTypes || [], normalizeResponseMimeType));
  if (!allowed.has(mimeType)) {
    throw new Error('Unexpected response content type');
  }

  const contentLength = getResponseContentLength(response);
  if (contentLength != null && contentLength > maxBytes) {
    throw responseTooLargeError();
  }

  if (response?.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) {
          try {
            await reader.cancel();
          } catch (_) {
            // The size rejection remains the useful failure even if cancellation fails.
          }
          throw responseTooLargeError();
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock?.();
    }
    return new Blob(chunks, { type: mimeType });
  }

  const blob = await response.blob();
  if (blob.size > maxBytes) throw responseTooLargeError();
  return new Blob([blob], { type: mimeType });
}

function getErrorBodyText(body) {
  if (!body || typeof body !== 'object') return '';
  for (const key of ['error', 'detail', 'message']) {
    const value = safeErrorText(body[key]);
    if (value) return value;
  }
  return '';
}

async function parseErrorBody(response) {
  try {
    const body = await response.json();
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch (_) {
    return {};
  }
}

function getRetryAfter(response, body) {
  const headerText = String(response?.headers?.get?.('Retry-After') || '').trim();
  const headerValue = /^\d+$/.test(headerText) ? Number(headerText) : NaN;
  const bodyValue = Number(body?.retry_after ?? body?.retryAfter);
  if (Number.isFinite(headerValue) && headerValue > 0) {
    return Math.min(Math.floor(headerValue), MAX_RETRY_AFTER_SECONDS);
  }
  if (Number.isFinite(bodyValue) && bodyValue > 0) {
    return Math.min(Math.floor(bodyValue), MAX_RETRY_AFTER_SECONDS);
  }
  const retryAtSeconds = Number(body?.retry_at ?? body?.retryAt);
  if (Number.isFinite(retryAtSeconds) && retryAtSeconds > Math.floor(Date.now() / 1000)) {
    return Math.min(
      MAX_RETRY_AFTER_SECONDS,
      Math.max(1, Math.ceil(retryAtSeconds - (Date.now() / 1000))),
    );
  }
  return null;
}

function createApiError(response, body = {}, fallbackMessage = 'API request failed', expectedOperation = 'furigana') {
  const status = Number(response?.status) || 0;
  const backendText = getErrorBodyText(body);
  const statusText = safeErrorText(response?.statusText);
  const message = backendText || (status ? `${fallbackMessage}: ${status}${statusText ? ` ${statusText}` : ''}` : fallbackMessage);
  const error = new Error(message);
  error.status = status;
  error.httpStatus = status;
  if (backendText) error.backendError = backendText;
  const rawOperation = safeErrorText(body?.operation);
  const operation = normalizeOperation(rawOperation, expectedOperation);
  const rawRateLimitType = safeErrorText(body?.rate_limit_type || body?.rateLimitType);
  const fallbackRateLimitType = operation === 'furigana'
    ? 'char_rate'
    : operation === 'nonce'
      ? 'nonce'
      : operation === 'examples'
        ? 'examples'
        : 'lookup';
  const rateLimitType = normalizeRateLimitType(rawRateLimitType)
    || (status === 429 ? fallbackRateLimitType : null);
  const retryAfter = getRetryAfter(response, body);
  error.operation = operation;
  error.errorCode = safeErrorText(body?.error_code || body?.errorCode)
    || (status === 503 ? 'service_unavailable' : status === 429 ? 'rate_limited' : 'api_error');
  if (rateLimitType) error.rateLimitType = rateLimitType;
  if (retryAfter != null) {
    error.retryAfter = retryAfter;
    error.retryAt = Date.now() + retryAfter * 1000;
    error.expiresAt = error.retryAt;
  } else if (status === 429) {
    error.retryAfter = LEGACY_RATE_LIMIT_FALLBACK_SECONDS;
    error.retryAt = Date.now() + LEGACY_RATE_LIMIT_FALLBACK_SECONDS * 1000;
    error.expiresAt = error.retryAt;
  }
  error.body = body;
  return error;
}

export async function fetchWithCooldown(url, options = {}, operation = 'furigana') {
  await enforceCooldown(operation);
  const Controller = globalThis.AbortController;
  const controller = typeof Controller === 'function'
    ? new Controller()
    : { signal: options.signal, abort() {} };
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 20_000;
  const timeoutId = typeof globalThis.setTimeout === 'function'
    ? globalThis.setTimeout(() => controller.abort(), timeoutMs)
    : null;
  const callerSignal = options.signal;
  const abortFromCaller = () => controller.abort();
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', abortFromCaller, { once: true });
  }
  const { timeoutMs: _ignoredTimeout, signal: _ignoredSignal, ...requestOptions } = options;
  try {
    let response;
    try {
      // Page text and the account token never follow a redirect elsewhere.
      response = await fetch(url, { ...requestOptions, redirect: 'error', signal: controller.signal });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw Object.assign(new Error('API request failed'), { errorCode: 'network_error' });
    }
    if (response.ok) return response;
    const body = await parseErrorBody(response);
    const error = createApiError(response, body, 'API request failed', operation);
    await recordCooldown(error, operation);
    throw error;
  } catch (error) {
    if (error?.status) throw error;
    if (error?.name === 'AbortError') {
      const timeoutError = new Error('API request timed out');
      timeoutError.name = 'TimeoutError';
      timeoutError.errorCode = 'timeout';
      throw timeoutError;
    }
    throw error instanceof Error ? error : new Error('API request failed');
  } finally {
    if (timeoutId !== null && typeof globalThis.clearTimeout === 'function') {
      globalThis.clearTimeout(timeoutId);
    }
    callerSignal?.removeEventListener?.('abort', abortFromCaller);
  }
}

function isRecognizedNonceFailure(body) {
  const text = ['error', 'detail', 'message']
    .map((key) => safeErrorText(body?.[key]))
    .filter(Boolean)
    .join(' ');
  return text.includes('Invalid or expired nonce') || text.includes('Nonce required');
}

function normalizeLookupValue(value, label) {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`);
  const trimmed = value.trim();
  if (!trimmed) throw new Error(`${label} must not be empty`);
  if (Array.from(trimmed).length > 64) throw new Error(`${label} is too long`);
  return trimmed;
}

export function normalizeDefinitionLookupArgs(word, reading, readingType) {
  const term = normalizeLookupValue(word, 'Word');
  if (reading !== undefined && typeof reading !== 'string') throw new Error('Reading must be a string');
  if (readingType !== undefined && typeof readingType !== 'string') throw new Error('Reading type must be a string');
  const normalizedReading = (reading || '').trim();
  if (Array.from(normalizedReading).length > 64) throw new Error('Reading is too long');
  const normalizedReadingType = (readingType || '').trim().toLowerCase();
  if (normalizedReadingType && !SUPPORTED_LOOKUP_READING_TYPES.has(normalizedReadingType)) {
    throw new Error('Unsupported reading type');
  }
  return {
    word: term,
    reading: normalizedReading,
    readingType: normalizedReading ? normalizedReadingType : ''
  };
}

export function getDefinitionCacheKey(word, reading = '', readingType = '') {
  return JSON.stringify([
    String(word || '').trim(),
    String(reading || '').trim(),
    String(readingType || '').trim().toLowerCase()
  ]);
}

function buildDefinitionUrl(path, args) {
  const url = new URL(`${API_BASE_URL}${path}`);
  url.searchParams.set('word', args.word);
  if (args.reading) url.searchParams.set('reading', args.reading);
  if (args.reading && args.readingType) url.searchParams.set('reading_type', args.readingType);
  return url;
}

function buildLegacyDefinitionUrl(args) {
  const url = new URL(`${API_BASE_URL}/api/word-definition/${encodeURIComponent(args.word)}`);
  if (args.reading) url.searchParams.set('reading', args.reading);
  if (args.reading && args.readingType) url.searchParams.set('reading_type', args.readingType);
  return url;
}

async function getNonceForApiRequest() {
  // Nonces remain optional during the compatibility rollout. A nonce
  // cooldown suppresses acquisition but does not block nonce-free endpoints.
  return _getExtNonce();
}

async function refreshNonceForApiRequest(staleNonce) {
  // A concurrent caller may already have installed a newer nonce. Reuse it
  // instead of clearing valid state or starting another refresh.
  if (_extNonce && _extNonce !== staleNonce) return _extNonce;
  if (_extNonce === staleNonce) _resetExtNonce('api-nonce-403');
  const nonce = await _getExtNonce();
  if (!nonce) throw _nonceLastError || new Error('Extension nonce refresh failed');
  return nonce;
}

async function requestExtensionJsonWithNonce(url, nonce, retryState, operation = 'dictionary', extraHeaders = {}) {
  const requestUrl = new URL(url.toString());
  if (nonce) requestUrl.searchParams.set('ext_nonce', nonce);

  try {
    const response = await fetchWithCooldown(requestUrl.toString(), {
      method: 'GET',
      headers: { ..._extensionHeaders(), ...extraHeaders },
      credentials: 'omit',
      mode: 'cors',
    }, operation);
    try {
      return await response.json();
    } catch (_) {
      throw createApiError(response, {}, 'API response was not valid JSON', operation);
    }
  } catch (error) {
    // Also when no nonce was sent because fetching one had failed.
    if (error?.status === 403 && !retryState.nonceRetryUsed && isRecognizedNonceFailure(error.body)) {
      retryState.nonceRetryUsed = true;
      const refreshedNonce = await refreshNonceForApiRequest(nonce);
      return requestExtensionJsonWithNonce(url, refreshedNonce, retryState, operation, extraHeaders);
    }
    throw error instanceof Error ? error : new Error('API request failed');
  }
}

export async function requestExtensionJson(url, options = {}) {
  const retryState = options.retryState || { nonceRetryUsed: false };
  const nonce = await getNonceForApiRequest();
  return requestExtensionJsonWithNonce(
    new URL(url.toString()),
    nonce,
    retryState,
    normalizeOperation(options.operation, 'dictionary'),
    options.headers || {},
  );
}

function assertDefinitionPayload(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.entries)) {
    throw new Error('Definition response was malformed');
  }
  return data;
}

function assertJsonObject(data, label) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`${label} response was malformed`);
  }
  return data;
}

export async function lookupDefinition(word, reading, readingType) {
  const args = normalizeDefinitionLookupArgs(word, reading, readingType);
  const cacheKey = getDefinitionCacheKey(args.word, args.reading, args.readingType);
  pruneDefinitionCache();

  const cached = definitionCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < DEFINITION_CACHE_TTL) return cached.data;

  const sharedRequest = definitionInFlightCache.get(cacheKey);
  if (sharedRequest) return sharedRequest;

  const request = (async () => {
    const retryState = { nonceRetryUsed: false };
    let data;
    try {
      data = assertDefinitionPayload(await requestExtensionJson(buildDefinitionUrl('/api/extension/word-definition', args), { retryState, operation: 'dictionary' }));
    } catch (error) {
      if (error.status !== 404 && error.status !== 405) throw error;
      data = assertDefinitionPayload(await requestExtensionJson(buildLegacyDefinitionUrl(args), { retryState, operation: 'dictionary' }));
    }
    definitionCache.set(cacheKey, { data, timestamp: Date.now() });
    pruneDefinitionCache();
    return data;
  })();

  definitionInFlightCache.set(cacheKey, request);
  try {
    return await request;
  } finally {
    if (definitionInFlightCache.get(cacheKey) === request) definitionInFlightCache.delete(cacheKey);
  }
}

export async function fetchKanjiBreakdown(word) {
  const term = normalizeLookupValue(word, 'Word');
  const url = new URL(`${API_BASE_URL}/api/kanji-breakdown/${encodeURIComponent(term)}`);
  return assertJsonObject(await requestExtensionJson(url, { operation: 'dictionary' }), 'Kanji breakdown');
}

/** True for JP101's "not available" clip; only clips of its exact size are hashed. */
async function isMissingWordAudio(blob) {
  if (blob.size !== JP101_MISSING_AUDIO_BYTES) return false;
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return JP101_MISSING_AUDIO_SHA256.has(hex);
}

export async function handlePlayAudio(word, reading) {
  const normalizedReading = kata2hira(reading || word || '');
  const enc = encodeURIComponent;
  const base = `${API_BASE_URL}/api/proxy-audio`;

  const urlsToTry = [];
  // 1. Standard kanji + kana (only when they differ — avoids duplicate for pure-kana words)
  if (word && normalizedReading && word !== normalizedReading) {
    urlsToTry.push(`${base}?kana=${enc(normalizedReading)}&kanji=${enc(word)}`);
  }
  // 2. Kana-only (fixes pure-kana words where JP101 leaves the kanji field blank)
  if (normalizedReading) {
    urlsToTry.push(`${base}?kana=${enc(normalizedReading)}&kanji=`);
  }
  // 3. Kanji-only fallback
  if (word) {
    urlsToTry.push(`${base}?kana=&kanji=${enc(word)}`);
  }

  let waitedOnRateLimit = false;
  for (const audioUrl of urlsToTry) {
    const response = await fetch(audioUrl, { credentials: 'omit', redirect: 'error' });
    if (response.status === 429) {
      const body = await response.json().catch(() => ({}));
      const retryAfterHeader = Number.parseInt(response.headers.get('Retry-After') || '', 10);
      const retryAfter = Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
        ? Math.min(retryAfterHeader, 86400)
        : 1;
      const rateLimitType = body?.rate_limit_type || 'audio_cold_fetch';
      const err = new Error(body?.error || 'Audio rate limited');
      err.rateLimitType = rateLimitType;
      err.retryAfter = retryAfter;
      // Wait at most 1 second once for a cold-fetch slot; beyond that, fall back to TTS.
      if (!waitedOnRateLimit && retryAfter <= 1) {
        waitedOnRateLimit = true;
        await new Promise(r => setTimeout(r, retryAfter * 1000));
        continue;
      }
      throw err;
    }
    if (!response.ok) continue;
    const blob = await readBoundedResponseBlob(response, {
      maxBytes: MAX_AUDIO_RESPONSE_BYTES,
      allowedMimeTypes: AUDIO_RESPONSE_MIME_TYPES,
    });
    if (blob.size < MIN_AUDIO_RESPONSE_BYTES) continue; // empty or truncated
    if (await isMissingWordAudio(blob)) continue;
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('FileReader failed'));
      reader.readAsDataURL(blob);
    });
    return { dataUrl };
  }
  throw new Error('Audio not found');
}

export async function handlePlayAudioDirect(word, reading) {
  return handlePlayAudio(word, reading);
}

/** Account sentence audio for one plain Japanese sentence, as a data URL. */
export async function fetchSentenceAudio(text) {
  return fetchSupporterAudio('/api/extension/tts', { text: String(text || '').trim() });
}

const MAX_EXPLAIN_RESPONSE_BYTES = 32 * 1024;
const EXPLAIN_LANGUAGES = new Set(['en', 'ja', 'ko', 'zh-CN', 'zh-TW', 'es', 'pt-BR', 'fr', 'vi']);

function explainText(value, maxLength) {
  return typeof value === 'string' ? Array.from(value.trim()).slice(0, maxLength).join('') : '';
}

/** The explanation fields the tooltip shows, as bounded plain text, or null. */
function cleanExplanation(value) {
  const translation = explainText(value?.translation, 600);
  if (!translation) return null;
  const points = (Array.isArray(value.points) ? value.points : []).slice(0, 8)
    .map((point) => ({
      japanese: explainText(point?.japanese, 80),
      explanation: explainText(point?.explanation, 400),
    }))
    .filter((point) => point.japanese && point.explanation);
  return { translation, points, note: explainText(value.note, 400) };
}

/** Where an explanation is kept on this device: the language and a hash of the text as the server reads it. */
async function explanationCacheKey(text, locale) {
  const sentence = String(text || '').normalize('NFC').split(/\s+/).filter(Boolean).join(' ');
  return `explain:${locale}:${await sha256Hash(sentence)}`;
}

/**
 * Explain one sentence in the display language, for a connected account.
 * An explanation already received on this device is answered from the cache
 * without a request (and without using a try).
 * Throws with `code` account_required (no token, or the token was refused),
 * daily_limit (a Supporter's day), free_daily_limit (a free account's week),
 * not_available, rate_limited, or explain_unavailable.
 */
export async function fetchSentenceExplanation(text, language) {
  const locale = EXPLAIN_LANGUAGES.has(language) ? language : 'en';
  const cacheKey = await explanationCacheKey(text, locale);
  const cached = cleanExplanation(await localizedCacheGet(cacheKey));
  if (cached) return { explanation: cached, limit: null, left: null };
  const headers = await supporterHeaders();
  const fail = (code, status) => Object.assign(new Error('Sentence explanation failed'), { code, status });
  if (!headers['x-tsukeru-supporter']) throw fail('account_required');
  const response = await fetch(`${API_BASE_URL}/api/extension/explain`, {
    method: 'POST',
    headers: { ..._extensionHeaders(), ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: String(text || '').trim(),
      locale,
    }),
    credentials: 'omit',
    mode: 'cors',
    cache: 'no-store',
    redirect: 'error',
  });
  let body = {};
  try {
    const blob = await readBoundedResponseBlob(response, {
      maxBytes: MAX_EXPLAIN_RESPONSE_BYTES,
      allowedMimeTypes: ['application/json'],
    });
    body = JSON.parse(await blob.text());
  } catch (_) {
    if (response.ok) throw fail('explain_unavailable', response.status);
  }
  if (!response.ok || body?.ok !== true) {
    if (response.status === 401) {
      await _markRefused(headers['x-tsukeru-supporter'], Date.now());
      throw fail('account_required', 401);
    }
    const code = typeof body?.error === 'string' ? body.error : 'explain_unavailable';
    if (code === 'supporter_required' || code === 'free_daily_limit') _supporterPlanCache = null;
    throw fail(code, response.status);
  }
  const explanation = cleanExplanation(body.explanation);
  if (!explanation) throw fail('explain_unavailable', response.status);
  await localizedCacheSet(cacheKey, explanation);
  const limit = Number(body.allowance?.limit);
  const used = Number(body.allowance?.used);
  const known = Number.isInteger(limit) && limit > 0;
  return {
    explanation,
    limit: known ? limit : null,
    // Free accounts see how many they have left this week, as on the website.
    left: known && body.allowance.plan === 'free' && Number.isInteger(used) && used >= 0 ? Math.max(0, limit - used) : null,
  };
}

// ── Tsukeru Plus figures ─────────────────────────────────────────────────────

const PLUS_PERKS_KEY = 'plusPerks';
const PLUS_PERKS_TTL_MS = 60 * 60 * 1000;
const CAPTION_SITE_NAMES = new Set(['youtube', 'netflix', 'prime_video', 'disney_plus', 'abema', 'tver', 'hulu', 'u_next', 'other']);
let _plusPerksRequest = null;

/**
 * The figures from `/api/extension/plus-perks`, checked; null for anything
 * else. `pageChars` is null while there is no page limit, and `sitesOff` names
 * the video sites whose subtitle files must not be read.
 */
export function cleanPlusPerks(body) {
  if (!body || typeof body !== 'object' || body.ok !== true || body.version !== 1) return null;
  const group = (value, keys) => {
    const figures = Object.fromEntries(Object.entries(keys).map(([name, key]) => [name, perkCount(value?.[key])]));
    return Object.values(figures).every(Boolean) ? figures : null;
  };
  const tiers = { free: 'free_weekly', plus: 'plus_daily', supporter: 'supporter_daily' };
  const minutes = captionPerks(body.video_captions);
  return {
    offered: body.offered === true,
    trialDays: perkCount(body.trial_days) || 7,
    pageChars: group(body.page_chars_daily, { guest: 'guest', free: 'free' }),
    aiWords: group(body.ai_words_daily, { plus: 'plus', supporter: 'supporter' }),
    explain: group(body.sentence_explain, tiers),
    dictionary: group(body.translated_dictionary, tiers),
    captions: { free: minutes.free, guest: minutes.guest },
    anki: group(body.anki_cards, { free: 'free_monthly', plus: 'plus_monthly', supporter: 'supporter_monthly' }),
    sitesOff: (Array.isArray(body.caption_sites_off) ? body.caption_sites_off : []).filter((site) => CAPTION_SITE_NAMES.has(site)),
  };
}

/** Tsukeru Plus's figures, kept an hour; the last ones when the request fails, else null. */
export function getPlusPerks(now = Date.now()) {
  if (!_plusPerksRequest) {
    _plusPerksRequest = readPlusPerks(now).finally(() => { _plusPerksRequest = null; });
  }
  return _plusPerksRequest;
}

async function readPlusPerks(now) {
  let stored = null;
  try {
    stored = (await chrome.storage.local.get(PLUS_PERKS_KEY))[PLUS_PERKS_KEY];
  } catch (_) { /* Asked again below. */ }
  const at = Number(stored?.fetchedAt);
  const kept = cleanPlusPerks(stored?.body);
  if (Number.isFinite(at) && now >= at && now - at < PLUS_PERKS_TTL_MS) return kept;
  let body = stored?.body || null;
  try {
    const response = await fetch(`${API_BASE_URL}/api/extension/plus-perks`, {
      method: 'GET',
      headers: _extensionHeaders(),
      credentials: 'omit',
      mode: 'cors',
      cache: 'no-store',
      redirect: 'error',
    });
    if (response.ok) {
      const blob = await readBoundedResponseBlob(response, {
        maxBytes: MAX_SUPPORTER_PERKS_BYTES,
        allowedMimeTypes: ['application/json'],
      });
      const answer = JSON.parse(await blob.text());
      if (cleanPlusPerks(answer)) body = answer;
    }
  } catch (_) { /* Keep the last figures. */ }
  // A failed request waits its hour too, so pages do not ask for every batch.
  try {
    await chrome.storage.local.set({ [PLUS_PERKS_KEY]: { body, fetchedAt: now } });
  } catch (_) { /* Asked again next time. */ }
  return cleanPlusPerks(body);
}

// ── Anki decks ───────────────────────────────────────────────────────────────

const MAX_ANKI_DECK_BYTES = 60 * 1024 * 1024;
const MAX_ANKI_JSON_BYTES = 2 * 1024 * 1024;
// Progress arrives word by word: one unfinished message, and the wait for the next, are bounded.
const MAX_ANKI_MESSAGE_CHARS = 64 * 1024;
const ANKI_STREAM_IDLE_MS = 3 * 60 * 1000;
const ANKI_EXPORT_ID_RE = /^[A-Za-z0-9_-]{22}$/;

async function ankiFetch(path, options = {}) {
  const headers = await supporterHeaders();
  const fail = (code, extra) => Object.assign(new Error('Anki export failed'), { code, ...extra });
  if (!headers['x-tsukeru-supporter']) throw fail('account_required');
  const response = await fetch(`${API_BASE_URL}/api/extension/anki/${path}`, {
    ...options,
    headers: { ..._extensionHeaders(), ...headers, ...options.headers },
    credentials: 'omit',
    mode: 'cors',
    cache: 'no-store',
    redirect: 'error',
  });
  if (response.ok) return response;
  if (response.status === 401) {
    await _markRefused(headers['x-tsukeru-supporter'], Date.now());
    throw fail('account_required');
  }
  const body = await response.json().catch(() => ({}));
  throw fail(typeof body?.error === 'string' ? body.error : 'anki_unavailable', { allowance: body?.allowance });
}

/** Cards used and left this month, and the word IDs already sent from anywhere. */
export async function fetchAnkiAllowance() {
  const response = await ankiFetch('allowance');
  const blob = await readBoundedResponseBlob(response, { maxBytes: MAX_ANKI_JSON_BYTES, allowedMimeTypes: ['application/json'] });
  const body = JSON.parse(await blob.text());
  const used = Number(body?.allowance?.used);
  const limit = Number(body?.allowance?.limit);
  if (body?.ok !== true || !Number.isInteger(used) || !Number.isInteger(limit)) throw Object.assign(new Error('Anki allowance'), { code: 'anki_unavailable' });
  return {
    used,
    limit,
    maxWords: perkCount(body.max_words) || 500,
    sent: (Array.isArray(body.exported) ? body.exported : [])
      .filter((pair) => Array.isArray(pair) && pair.length === 2 && pair.every((part) => typeof part === 'string'))
      .map(([word, reading]) => `${word}\u0000${reading}`),
  };
}

/** A built deck's file, while EZFurigana keeps it (an hour); `code` not_found afterwards. */
export async function fetchAnkiDeck(id) {
  if (!ANKI_EXPORT_ID_RE.test(String(id))) throw Object.assign(new Error('Anki export failed'), { code: 'not_found' });
  const deck = await ankiFetch(`export/${id}`);
  const blob = await readBoundedResponseBlob(deck, { maxBytes: MAX_ANKI_DECK_BYTES, allowedMimeTypes: ['application/octet-stream'] });
  return new Uint8Array(await blob.arrayBuffer());
}

/** The stream's next part; rejects when none comes for `idleMs`. */
function readWithin(reader, idleMs) {
  let timer;
  const idle = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Anki export stalled')), idleMs); });
  return Promise.race([reader.read(), idle]).finally(() => clearTimeout(timer));
}

/** Build a deck on EZFurigana, which counts its cards: `{ id, cards }`, for fetchAnkiDeck. */
export async function buildAnkiDeck(body, onProgress = () => {}, { idleMs = ANKI_STREAM_IDLE_MS } = {}) {
  const response = await ankiFetch('export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const reader = response.body.getReader();
  const failed = () => {
    reader.cancel().catch(() => {});
    return Object.assign(new Error('Anki export failed'), { code: 'export_failed' });
  };
  const decoder = new TextDecoder();
  let buffer = '';
  let done = null;
  for (;;) {
    let part;
    try {
      part = await readWithin(reader, idleMs);
    } catch (_) {
      throw failed();
    }
    const { value, done: ended } = part;
    if (value) buffer += decoder.decode(value, { stream: !ended });
    let end = buffer.indexOf('\n\n');
    while (end >= 0) {
      const chunk = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (chunk.startsWith('data: ')) {
        let event;
        try {
          event = JSON.parse(chunk.slice(6)) || {};
        } catch (_) {
          throw failed();
        }
        if (event.type === 'progress') onProgress(Number(event.done) || 0, Number(event.total) || 0);
        else if (event.type === 'done') done = event;
      }
      end = buffer.indexOf('\n\n');
    }
    if (ended) break;
    if (buffer.length > MAX_ANKI_MESSAGE_CHARS) throw failed();
  }
  if (!done || !ANKI_EXPORT_ID_RE.test(String(done.id))) throw Object.assign(new Error('Anki export failed'), { code: 'export_failed' });
  return { id: String(done.id), cards: Number(done.cards) || 0 };
}

// ── Supporter view figures ───────────────────────────────────────────────────

const SUPPORTER_PERKS_KEY = 'supporterPerks';
const SUPPORTER_PERKS_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_SUPPORTER_PERKS_BYTES = 4 * 1024;

function perkCount(value) {
  return Number.isInteger(value) && value > 0 && value <= 1_000_000 ? value : null;
}

// Video caption minutes, used when the server sends none (an older server).
const DEFAULT_CAPTION_PERKS = Object.freeze({ free: 30, guest: 5, supporter: null });

/** Minutes of caption furigana: a free account's a day and the one-time preview (Supporters: no daily limit). */
function captionPerks(value) {
  const minutes = (count) => (Number.isInteger(count) && count > 0 && count <= 1440 ? count : null);
  const free = minutes(value?.free_daily_minutes);
  const guest = minutes(value?.guest_preview_minutes);
  return {
    free: free || DEFAULT_CAPTION_PERKS.free,
    guest: guest || DEFAULT_CAPTION_PERKS.guest,
    supporter: null,
  };
}

/**
 * The popup's Supporter view figures from `/api/extension/supporter-perks`:
 * `{ sentenceAudio, explain, dictionary }`, each `{ free, supporter }` or null
 * when the feature is off or its figures are not valid, and `captions`
 * (`{ free, guest, supporter: null }` in minutes, defaults when absent); null
 * for a body that is not version 1.
 */
export function cleanSupporterPerks(body) {
  if (!body || typeof body !== 'object' || body.ok !== true || body.version !== 1) return null;
  const pair = (value, freeKey, supporterKey) => {
    if (!value || typeof value !== 'object') return null;
    const free = perkCount(value[freeKey]);
    const supporter = perkCount(value[supporterKey]);
    return free && supporter ? { free, supporter } : null;
  };
  return {
    sentenceAudio: pair(body.sentence_audio, 'free_weekly_sentences', 'supporter_monthly_sentences'),
    explain: pair(body.sentence_explain, 'free_weekly', 'supporter_daily'),
    dictionary: pair(body.translated_dictionary, 'free_weekly_words', 'supporter_daily_words'),
    captions: captionPerks(body.video_captions),
  };
}

/**
 * The Supporter view figures, kept 12 hours on this device. They are the same
 * for everyone, so the request carries no account token or cookie. A failed
 * request answers the last figures received, or null (the view then shows no
 * numbers). `fresh` asks even within the 12 hours. The figures also say which
 * features are on: sentence audio's buttons show only while it has some.
 */
export function getSupporterPerks(now = Date.now(), { fresh = false } = {}) {
  // Several tabs and frames may ask at once: they share one request.
  if (!_supporterPerksRequest) {
    _supporterPerksRequest = readSupporterPerks(now, fresh).finally(() => { _supporterPerksRequest = null; });
  }
  return _supporterPerksRequest;
}

/** Whether EZFurigana offers sentence audio now; false until its answer says so. */
export async function sentenceAudioAvailable() {
  return Boolean((await getSupporterPerks())?.sentenceAudio);
}

let _supporterPerksRequest = null;

async function readSupporterPerks(now, fresh) {
  let stored = null;
  try {
    stored = (await chrome.storage.local.get(SUPPORTER_PERKS_KEY))[SUPPORTER_PERKS_KEY];
  } catch (_) { /* Asked again below. */ }
  const at = Number(stored?.fetchedAt);
  const kept = Number.isFinite(at) ? cleanSupporterPerks(stored?.body) : null;
  if (!fresh && kept && now >= at && now - at < SUPPORTER_PERKS_TTL_MS) return kept;
  try {
    const response = await fetch(`${API_BASE_URL}/api/extension/supporter-perks`, {
      method: 'GET',
      headers: _extensionHeaders(),
      credentials: 'omit',
      mode: 'cors',
      cache: 'no-store',
      redirect: 'error',
    });
    if (response.ok) {
      const blob = await readBoundedResponseBlob(response, {
        maxBytes: MAX_SUPPORTER_PERKS_BYTES,
        allowedMimeTypes: ['application/json'],
      });
      const body = JSON.parse(await blob.text());
      const perks = cleanSupporterPerks(body);
      if (perks) {
        try {
          await chrome.storage.local.set({ [SUPPORTER_PERKS_KEY]: { body, fetchedAt: now } });
        } catch (_) { /* Asked again next time. */ }
        return perks;
      }
    }
  } catch (_) { /* Fall back to the last figures. */ }
  return kept;
}

const EXAMPLE_ID_RE = /^[0-9]{5}_[A-Za-z0-9_-]{1,100}$/;

/** A TKGJE example's recorded reading, for a connected account (same failures as sentence audio). */
export async function fetchExampleAudio(exampleId) {
  if (typeof exampleId !== 'string' || !EXAMPLE_ID_RE.test(exampleId)) {
    const error = new Error('Invalid example');
    error.code = 'not_found';
    throw error;
  }
  return fetchSupporterAudio('/api/extension/tts/example', { example_id: exampleId });
}

async function fetchSupporterAudio(path, body) {
  const headers = await supporterHeaders();
  if (!headers['x-tsukeru-supporter']) {
    const error = new Error('Sentence audio needs an account token');
    error.code = 'account_required';
    throw error;
  }
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: { ..._extensionHeaders(), ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'omit',
    mode: 'cors',
    cache: 'no-store',
    redirect: 'error',
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const error = new Error('Sentence audio request failed');
    error.status = response.status;
    error.code = typeof body?.error === 'string' ? body.error : 'tts_unavailable';
    if (response.status === 401) {
      await _markRefused(headers['x-tsukeru-supporter'], Date.now());
      error.code = 'account_required';
    }
    if (error.code === 'supporter_required' || error.code === 'free_daily_limit') _supporterPlanCache = null;
    throw error;
  }
  const blob = await readBoundedResponseBlob(response, {
    maxBytes: MAX_AUDIO_RESPONSE_BYTES,
    allowedMimeTypes: AUDIO_RESPONSE_MIME_TYPES,
  });
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
  return { dataUrl };
}

export async function handleFetchProxyAudio(url) {
  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error('Invalid URL');
  }
  if (parsedUrl.protocol !== 'https:') throw new Error('Disallowed audio protocol');
  if (parsedUrl.hostname !== 'www.ezfurigana.com') {
    throw new Error('Disallowed audio host');
  }
  if (parsedUrl.port !== '' && parsedUrl.port !== '443') throw new Error('Disallowed audio port');

  const response = await fetch(parsedUrl.toString(), { credentials: 'omit', redirect: 'error' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const blob = await readBoundedResponseBlob(response, {
    maxBytes: MAX_AUDIO_RESPONSE_BYTES,
    allowedMimeTypes: AUDIO_RESPONSE_MIME_TYPES,
  });
  if (await isMissingWordAudio(blob)) throw new Error('Audio not found');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve({ dataUrl: reader.result });
    reader.onerror = () => reject(new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
}

/** Reading reports keep the existing request format and need no extension nonce. */
export async function handleReportReadingError(payload = {}, source) {
  if (!payload || typeof payload.word !== 'string' || typeof payload.reading !== 'string') {
    throw Object.assign(new Error('Invalid report'), { errorCode: 'invalid_report' });
  }
  const { word, reading, context_sentence, correct_reading, suggested_reading, consent_given } = payload;
  let response;
  try {
    response = await fetch(`${API_BASE_URL}/api/report-error`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Source': source },
      credentials: 'omit',
      redirect: 'error',
      body: JSON.stringify({
        word, reading, context_sentence,
        correct_reading: correct_reading || suggested_reading || null,
        consent_given,
      }),
    });
  } catch (_) {
    throw Object.assign(new Error('Report connection failed'), { errorCode: 'network_error' });
  }
  if (!response.ok) {
    const body = await parseErrorBody(response);
    const error = createApiError(response, body, 'Report failed');
    // Report quotas are separate from furigana processing and its shared cooldown.
    error.operation = 'report';
    if (response.status === 429) error.rateLimitType = 'report';
    throw error;
  }
}

// Locale is fixed here; callers cannot select an endpoint or upstream host.
const LOCALIZED_DICTIONARY_LOCALES = Object.freeze({ ja: 'ja', ko: 'ko', zh_CN: 'zh', 'zh-CN': 'zh', zh_TW: 'zh-Hant', 'zh-TW': 'zh-Hant', es: 'es', pt_BR: 'pt-BR', 'pt-BR': 'pt-BR', fr: 'fr', vi: 'vi' });
const localizedDefinitionInFlight = new Map();

export function getLocalizedDefinitionCacheKey(word, reading, locale) {
  return JSON.stringify(['localized-v1', locale, word, reading]);
}

function assertLocalizedDefinitionPayload(data, locale) {
  if (!data || typeof data !== 'object' || Array.isArray(data)
      || JSON.stringify(data).length > 128 * 1024) throw new Error('Localized definition was malformed');
  if (['je_localized_cache', 'je_localized_generated'].includes(data.source)) {
    if (data.locale !== locale || !data.entry || typeof data.entry !== 'object' || Array.isArray(data.entry)
        || ![data.entry.gloss, ...(Array.isArray(data.entry.definitions) ? data.entry.definitions.map(item => item?.gloss) : [])]
          .some(value => typeof value === 'string' ? value.trim() : Array.isArray(value) && value.some(text => typeof text === 'string' && text.trim()))) {
      throw new Error('Localized definition was malformed');
    }
  }
  return data;
}

export async function lookupLocalizedDefinition(word, reading, readingType, uiLocale, { cacheOnly = true } = {}) {
  if (uiLocale === 'en') return null;
  if (!Object.hasOwn(LOCALIZED_DICTIONARY_LOCALES, uiLocale)) throw new Error('Unsupported display language');
  if (typeof cacheOnly !== 'boolean') throw new Error('Invalid cache-only value');
  const args = normalizeDefinitionLookupArgs(word, reading, readingType);
  const locale = LOCALIZED_DICTIONARY_LOCALES[uiLocale];
  const key = getLocalizedDefinitionCacheKey(args.word, args.reading, locale);
  const cached = await localizedCacheGet(key);
  if (cached && ['je_localized_cache', 'je_localized_generated'].includes(cached.source)) {
    try { return assertLocalizedDefinitionPayload(cached, locale); } catch (_) { /* Refetch malformed cached data. */ }
  }
  // A cache-only lookup must never start or join a generation request.
  const pendingKey = `${key}:${cacheOnly ? 'cache' : 'generate'}`;
  if (localizedDefinitionInFlight.has(pendingKey)) return localizedDefinitionInFlight.get(pendingKey);
  const request = (async () => {
    const url = buildDefinitionUrl('/api/extension/ai-dictionary', args);
    url.searchParams.set('locale', locale);
    url.searchParams.set('cache_only', cacheOnly ? '1' : '0');
    // A new entry counts against the account's own allowance. Cache-only stays
    // anonymous, except for a free account, whose reply then shows its weekly count.
    const headers = !cacheOnly || !(await hasSupporterToken()) ? await supporterHeaders() : {};
    const data = assertLocalizedDefinitionPayload(await requestExtensionJson(url, { operation: 'dictionary', headers }), locale);
    if (['je_localized_cache', 'je_localized_generated'].includes(data.source)) await localizedCacheSet(key, data);
    return data;
  })();
  localizedDefinitionInFlight.set(pendingKey, request);
  try { return await request; }
  finally { if (localizedDefinitionInFlight.get(pendingKey) === request) localizedDefinitionInFlight.delete(pendingKey); }
}
