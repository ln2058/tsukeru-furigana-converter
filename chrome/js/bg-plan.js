/*
Module: bg-plan
Purpose: Own what Tsukeru 5.0's plans give on pages: the daily page characters for readers without Tsukeru Plus, and which prompt a refused page shows.

Inputs:
- The connection state from `bg-api` (local storage only) and the plan figures (`getPlusPerks`).
- The tab-independent page key a content script sends with its text, and the characters sent to the backend.
- Install and update events, which start the first days without a limit.

Outputs:
- `admitPage()`: whether a page's text may be processed, with the figures its card shows and `prompt` (`full` once a local day, then `note`).
- `pageAllowance()` for the popup: `{ state, plan, used, limit, freeLimit }`, where `state` is `unlimited`, `open`, `done` or `unchecked`.

Side Effects:
- Reads and writes `pageUsage` in `chrome.storage.local`: the local day, characters counted that day, the day a full prompt was shown, and when the first days without a limit end.
- Keeps the pages already started in `chrome.storage.session` (`pageGrants`), so a page is never stopped partway.

Failure Modes:
- No limit applies while the figures are unknown, Plus is not offered, or storage fails: a reader is never stopped by our own error.
- Text already cached on this device is not counted.

Security Notes:
- The count is kept on this device; no account token is sent with page text. It holds no addresses or text.
- A page key is random and kept only for the browser session.
*/
import { getPlusPerks, getSupporterStatus } from './bg-api.js';
import { localDay } from './review-prompt.js';

export const PAGE_USAGE_KEY = 'pageUsage';
const PAGE_GRANTS_KEY = 'pageGrants';
export const PAGE_GRACE_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_PAGE_GRANTS = 200;
const PERKS_WAIT_MS = 1500;
export const PAGE_KEY_RE = /^[0-9a-z]{8,40}$/;

const count = (value) => (Number.isFinite(value) && value > 0 ? Math.min(value, 1e9) : 0);

/** The stored record for `day`: another day's characters are dropped. */
export function cleanPageUsage(raw, day) {
  const record = raw && typeof raw === 'object' ? raw : {};
  return {
    day,
    chars: record.day === day ? count(record.chars) : 0,
    promptDay: typeof record.promptDay === 'string' ? record.promptDay : '',
    // A time in milliseconds, or 0.
    freeUntil: Number.isFinite(record.freeUntil) && record.freeUntil > 0 ? record.freeUntil : 0,
  };
}

/** Whose limit applies: none for Plus (its trial too) and Supporters. */
export function pagePlanFor(status) {
  if (status?.state === 'supporter') return 'paid';
  return status?.state === 'free' || status?.state === 'expired' ? 'free' : 'guest';
}

/** What is left today, from a cleaned record, the plan and the figures (null: no limit). */
export function pageAllowanceFor(record, plan, limits, now) {
  if (plan === 'paid' || !limits || record.freeUntil > now) {
    return { state: 'unlimited', plan, used: record.chars, limit: null, freeLimit: limits?.free ?? null };
  }
  const limit = plan === 'free' ? limits.free : limits.guest;
  return { state: record.chars < limit ? 'open' : 'done', plan, used: record.chars, limit, freeLimit: limits.free };
}

let writes = Promise.resolve();

function update(change) {
  const work = writes.then(async () => {
    const now = Date.now();
    const stored = (await chrome.storage.local.get(PAGE_USAGE_KEY))[PAGE_USAGE_KEY];
    const next = change(cleanPageUsage(stored, localDay(now)), now);
    if (next) await chrome.storage.local.set({ [PAGE_USAGE_KEY]: next });
  });
  writes = work.catch(() => {});
  return work;
}

async function pageLimits() {
  // The figures are cached; a slow first request means no limit yet.
  const perks = await Promise.race([
    getPlusPerks().catch(() => null),
    new Promise((resolve) => setTimeout(() => resolve(null), PERKS_WAIT_MS)),
  ]);
  return perks?.pageChars || null;
}

/** Today's page characters for this browser's plan. */
export async function pageAllowance(now = Date.now()) {
  try {
    const [stored, status, limits] = await Promise.all([
      chrome.storage.local.get(PAGE_USAGE_KEY), getSupporterStatus(now), pageLimits(),
    ]);
    return pageAllowanceFor(cleanPageUsage(stored[PAGE_USAGE_KEY], localDay(now)), pagePlanFor(status), limits, now);
  } catch (_) {
    return { state: 'unchecked', plan: null, used: 0, limit: null, freeLimit: null };
  }
}

async function readGrants() {
  try {
    const stored = (await chrome.storage.session.get(PAGE_GRANTS_KEY))[PAGE_GRANTS_KEY];
    return Array.isArray(stored) ? stored : [];
  } catch (_) {
    return [];
  }
}

/**
 * Whether this page's text may be processed. A page that started while some of
 * the day was left keeps going to its end, however long it is.
 */
export async function admitPage(pageKey, now = Date.now()) {
  const key = typeof pageKey === 'string' && PAGE_KEY_RE.test(pageKey) ? pageKey : '';
  const allowance = await pageAllowance(now);
  if (allowance.state !== 'done') {
    if (key && allowance.state === 'open') {
      const grants = await readGrants();
      if (!grants.includes(key)) {
        await chrome.storage.session.set({ [PAGE_GRANTS_KEY]: [...grants, key].slice(-MAX_PAGE_GRANTS) }).catch(() => {});
      }
    }
    return { open: true, allowance };
  }
  if (key && (await readGrants()).includes(key)) return { open: true, allowance };
  let prompt = 'note';
  await update((record) => {
    if (record.promptDay === record.day) return null;
    prompt = 'full';
    return { ...record, promptDay: record.day };
  }).catch(() => {});
  return { open: false, allowance: { ...allowance, prompt } };
}

/** Count characters that went to the backend. */
export function notePageChars(chars) {
  if (!(chars > 0)) return Promise.resolve();
  return update((record) => ({ ...record, chars: record.chars + count(chars) })).catch(() => {});
}

/** On install, and once on the update to 5.0: some days without a page limit. */
export function startPageGrace() {
  return update((record, now) => (record.freeUntil ? null : { ...record, freeUntil: now + PAGE_GRACE_MS })).catch(() => {});
}
