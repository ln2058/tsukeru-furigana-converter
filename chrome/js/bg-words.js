/*
Module: bg-words
Purpose: Own the My Words store in the background: load and persist word records, move the retired saved-word list into Learning, answer word requests from content scripts and the popup, run the popup's reviews, run the EZFurigana sync exchange, and keep the toolbar badge showing how many words are due for review.

Inputs:
- Word messages from content scripts and the popup (capture, with the word's frequency band, JLPT level and whether it has a dictionary entry, so that a word the reader probably knows or one on no word list waits for a lookup on a later day and one without an entry is not added; state, including hiding a word; Review first; definition, a sentence explanation, removal, listing; the popup's review session and its answers).
- Sync messages from the content script on EZFurigana pages (outbox request and the page's record snapshot, each with the vocabulary estimate part that bg-vocab owns, the Discover reading days and the website's streak that bg-discover owns).
- `chrome.storage.local` word records, removals, sync metadata, and the retired `vocabulary` list.

Outputs:
- Message responses with word states, records, summaries, and sync payloads (the outbox carries bg-vocab's level and evidence).
- Toolbar badge text: the learning words due now, at most one review session (7), and nothing once today's session is finished in the popup or on EZFurigana.

Side Effects:
- Writes one `chrome.storage.local` key per word (`w:`), per pending removal (`wr:`), and `wordsMeta`; removes or trims the retired `vocabulary` key after migrating it.
- Sets the toolbar badge text and colour.

Failure Modes:
- Storage failures reject the request and reload the store from storage on the next request.
- Invalid words, states, and snapshot rows are ignored; sync messages outside the HTTPS www.ezfurigana.com origin are refused.

Security Notes:
- This module is the only writer, so concurrent tabs cannot overwrite each other's changes.
- Sync is accepted only from this extension's content script on https://www.ezfurigana.com (default port), in the page itself and not a frame.
- The whole list, removing from it, and reviews are answered only to the popup and the background, never to a web page's tab.
- Records hold no page URLs; nothing here sends words over the network.
*/
import './word-rules.js';
import { applySyncPart, chosenLevel, currentEstimate, syncPart } from './bg-vocab.js';
import { discoverReadDays, noteSiteStreak, streakWith } from './bg-discover.js';

const Words = globalThis.TsukeruWords;
// Loaded by bg-vocab.js.
const Vocab = globalThis.TsukeruVocab;

const RECORD_PREFIX = 'w:';
const REMOVED_PREFIX = 'wr:';
const META_KEY = 'wordsMeta';
const LEGACY_VOCABULARY_KEY = 'vocabulary';
const MAX_TEXT_LENGTH = 400;
const BADGE_COLOR = '#1a7ffc';
const MAX_ADDED_WORDS = 500;

let storePromise = null;
let queue = Promise.resolve();
let lastAt = 0;

// Strictly increasing times, so a change made in the same millisecond as a
// sync exchange is still recognised as newer than it.
function nextTime() {
  lastAt = Math.max(Date.now(), lastAt + 1);
  return lastAt;
}

function recordKey(id) {
  return RECORD_PREFIX + encodeURIComponent(id);
}

function removedKey(id) {
  return REMOVED_PREFIX + encodeURIComponent(id);
}

async function flush(store) {
  const set = {};
  const remove = [];
  store.dirtyRecords.forEach((id) => {
    if (store.records[id]) set[recordKey(id)] = store.records[id];
    else remove.push(recordKey(id));
  });
  store.dirtyRemoved.forEach((id) => {
    if (store.removed[id]) set[removedKey(id)] = store.removed[id];
    else remove.push(removedKey(id));
  });
  if (store.metaDirty) set[META_KEY] = store.meta;
  store.dirtyRecords.clear();
  store.dirtyRemoved.clear();
  store.metaDirty = false;
  if (remove.length) await chrome.storage.local.remove(remove);
  if (Object.keys(set).length) await chrome.storage.local.set(set);
}

async function readStore() {
  const all = await chrome.storage.local.get(null);
  const records = {};
  const removed = {};
  Object.entries(all).forEach(([key, value]) => {
    if (!value || typeof value !== 'object') return;
    if (key.startsWith(RECORD_PREFIX) && typeof value.id === 'string') records[value.id] = value;
    else if (key.startsWith(REMOVED_PREFIX)) removed[decodeURIComponent(key.slice(REMOVED_PREFIX.length))] = value;
  });
  const store = Words.createStore(records, removed, all[META_KEY] || {});
  const legacy = all[LEGACY_VOCABULARY_KEY];
  if (Array.isArray(legacy)) {
    // Saved words are retired: they become Learning words. Kana-only words
    // cannot be tracked, so they stay where they were.
    const kept = Words.importVocabulary(store, legacy, nextTime());
    await flush(store);
    if (!kept.length) await chrome.storage.local.remove(LEGACY_VOCABULARY_KEY);
    else if (kept.length < legacy.length) await chrome.storage.local.set({ [LEGACY_VOCABULARY_KEY]: kept });
  }
  return store;
}

function loadStore() {
  if (!storePromise) {
    storePromise = readStore().catch((error) => {
      storePromise = null;
      throw error;
    });
  }
  return storePromise;
}

async function refreshBadge(store) {
  const due = Words.badgeCount(store, Date.now());
  const text = due > 0 ? String(due) : '';
  try {
    await chrome.action.setBadgeText({ text });
    if (text) await chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR });
  } catch (error) {
    console.warn('Tsukeru: could not update the badge', error?.message);
  }
}

/** Apply one change to the store, one at a time, and persist what it touched. */
function update(change) {
  const run = queue.then(async () => {
    const store = await loadStore();
    const result = change(store, nextTime());
    // A synced review day changes only metadata, and clears the badge too.
    const recordsChanged = store.dirtyRecords.size > 0 || store.metaDirty;
    try {
      await flush(store);
    } catch (error) {
      // Memory and storage may now differ; read storage again next time.
      storePromise = null;
      throw error;
    }
    if (recordsChanged) refreshBadge(store);
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

export async function refreshWordBadge() {
  try {
    await refreshBadge(await loadStore());
  } catch (error) {
    console.warn('Tsukeru: could not read words', error?.message);
  }
}

function text(value, max = MAX_TEXT_LENGTH) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

function wordInput(message) {
  return {
    word: text(message.word, 200),
    reading: text(message.reading, 200),
    sentence: text(message.sentence),
    // [start, length, reading, word id] spans; word-rules keeps only valid ones.
    readings: Array.isArray(message.readings) ? message.readings.slice(0, 40) : [],
    level: message.level,
    pos: text(message.pos, 80),
    definition: text(message.definition),
  };
}

function brief(record) {
  return record
    ? {
      id: record.id,
      word: record.word,
      reading: record.reading,
      state: record.state,
      priorityAt: record.priorityAt || 0,
      // Why a clicked word was not added (TsukeruWords.lookupHold), for the popup's note.
      held: record.held || '',
    }
    : null;
}

/** Whether the reader's chosen level counts a word ({ band, level }) as known. */
async function easyForReader(message) {
  try {
    return Vocab.assumedKnown({ band: text(message.band, 4), jlpt: message.level }, await chosenLevel());
  } catch (_) {
    return false;
  }
}

/** Why a clicked word waits instead of joining Learning (TsukeruWords.lookupHold), or ''. */
async function holdForReader(message) {
  try {
    return Words.lookupHold(
      { jlpt: message.level, band: text(message.band, 4), entry: message.entry !== false },
      await currentEstimate(),
    );
  } catch (_) {
    return '';
  }
}

/** Whether a message comes from this extension's script on an EZFurigana page itself, not a frame in it. */
export function isEzfuriganaSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id || (sender.frameId ?? 0) !== 0) return false;
  try {
    const url = new URL(sender.url || sender.tab?.url || '');
    return url.origin === 'https://www.ezfurigana.com';
  } catch (_) {
    return false;
  }
}

const WORD_ACTIONS = new Set([
  'wordsGetStates', 'wordsList', 'wordsCapture', 'wordsSetState', 'wordsSetReviewFirst', 'wordsSetDefinition', 'wordsSetExplanation',
  'wordsRemove', 'wordsClear', 'wordsAddMany', 'wordsReviewStart', 'wordsReviewAnswer', 'wordsSyncStart', 'wordsSyncFinish',
]);

// The whole list, removing from it, and reviews are for the popup and the background only.
const POPUP_WORD_ACTIONS = new Set(['wordsList', 'wordsRemove', 'wordsClear', 'wordsReviewStart', 'wordsReviewAnswer']);

/** Whether a message comes from a web page's tab. The popup can itself be open in a tab, so its address decides. */
function fromWebPage(sender) {
  return Boolean(sender?.tab) && !String(sender.url || '').startsWith(chrome.runtime.getURL(''));
}

/**
 * What the popup shows of a review session: the word to ask now (with whether
 * it was missed earlier in the session), how far along it is, and how many
 * more words another session today would ask.
 */
function reviewView(store, session) {
  const at = Date.now();
  const entry = session?.queue[0];
  return {
    record: entry ? store.records[entry.id] || null : null,
    again: Boolean(entry?.missedAt),
    done: session?.done || 0,
    total: session?.total || 0,
    right: session?.right || 0,
    finishedToday: store.meta.reviewedDay === Words.dayKey(at),
    more: entry ? 0 : Words.sessionWords(store, at).length,
  };
}

export function isWordsAction(action) {
  return WORD_ACTIONS.has(action);
}

/** Answer one word message; rejects on storage failure. */
export async function handleWordsMessage(message, sender) {
  if (POPUP_WORD_ACTIONS.has(message.action) && fromWebPage(sender)) return { success: false, error: 'Not allowed' };
  switch (message.action) {
    case 'wordsGetStates': {
      const store = await loadStore();
      return { success: true, states: Words.statesOf(store) };
    }
    case 'wordsList': {
      const store = await loadStore();
      return { success: true, records: Words.listRecords(store), summary: Words.summarize(store, Date.now()) };
    }
    case 'wordsCapture': {
      const hold = await holdForReader(message);
      const record = await update((store, at) => Words.captureWord(store, wordInput(message), at, {
        countCheck: message.countCheck === true,
        source: message.source === 'study' ? 'study' : 'lookup',
        hold,
      }));
      return { success: true, record: brief(record) };
    }
    case 'wordsSetState': {
      const record = await update((store, at) => Words.setWordState(store, wordInput(message), message.state, at));
      return { success: Boolean(record), record: brief(record) };
    }
    case 'wordsSetReviewFirst': {
      const result = await update((store, at) => Words.setReviewFirst(store, wordInput(message), message.on === true, at));
      return { success: Boolean(result.record), record: brief(result.record), full: result.full };
    }
    case 'wordsSetDefinition': {
      await update((store, at) => Words.setDefinition(store, wordInput(message), message.definition, at));
      return { success: true };
    }
    case 'wordsSetExplanation': {
      // word-rules keeps only a bounded, valid explanation for a tracked word.
      const explanation = message.explanation && typeof message.explanation === 'object' ? {
        sentence: text(message.sentence, 200),
        locale: text(message.locale, 10),
        translation: text(message.explanation.translation, 600),
        points: Array.isArray(message.explanation.points) ? message.explanation.points.slice(0, 8) : [],
        note: text(message.explanation.note, 400),
      } : null;
      const record = await update((store, at) => Words.setExplanation(store, wordInput(message), explanation, at));
      return { success: Boolean(record) };
    }
    case 'wordsAddMany': {
      // A video's new words: they join Learning with their line; words the reader already sorted stay as they are.
      // Words below the reader's chosen level are left out, as on lookup.
      const words = [];
      for (const word of (Array.isArray(message.words) ? message.words : []).slice(0, MAX_ADDED_WORDS)) {
        if (word && typeof word === 'object' && !(await easyForReader(word))) words.push(word);
      }
      const ids = await update((store, at) => {
        const added = [];
        for (const word of words) {
          const input = wordInput({ ...word, readings: [] });
          const identity = Words.identityForPair(input.word, input.reading);
          if (!identity || store.records[identity.id]) continue;
          const record = Words.setWordState(store, input, 'learning', at);
          if (record) added.push(record.id);
        }
        return added;
      });
      return { success: true, added: ids.length, ids };
    }
    case 'wordsRemove': {
      const removed = await update((store, at) => Words.removeWord(store, text(message.id), at));
      return { success: removed };
    }
    case 'wordsClear': {
      if (message.state !== 'learning' && message.state !== 'known') return { success: false };
      const count = await update((store, at) => Words.removeState(store, message.state, at));
      return { success: true, count };
    }
    case 'wordsReviewStart': {
      const review = await update((store, at) => reviewView(store, Words.startReview(store, at, { more: message.more === true })));
      return { success: true, review };
    }
    case 'wordsReviewAnswer': {
      const { graded, comesBack, meta, review } = await update((store, at) => {
        const result = Words.answerReview(store, text(message.id), message.remembered === true, at);
        const comesBack = Boolean(result.record && result.session.queue.some((entry) => entry.id === result.record.id));
        return { graded: result.record, comesBack, meta: store.meta, review: reviewView(store, result.session) };
      });
      // Null when this word was not the one being asked: nothing was recorded.
      if (!graded) return { success: false, review };
      const streak = review.record ? null : await streakWith(Words.reviewedDays(meta)).catch(() => null);
      return { success: true, state: graded.state, comesBack, review, streak };
    }
    case 'wordsSyncStart': {
      if (!isEzfuriganaSender(sender)) return { success: false };
      const storeId = text(message.storeId, 100) || null;
      const outbox = await update((store, at) => Words.buildOutbox(store, storeId, at, { reviews: message.reviews === true }));
      return { success: true, ...outbox, estimate: await syncPart(), readDays: await discoverReadDays().catch(() => []) };
    }
    case 'wordsSyncFinish': {
      if (!isEzfuriganaSender(sender)) return { success: false };
      const startedAt = Number(message.startedAt);
      if (!Number.isFinite(startedAt) || startedAt <= 0 || !Array.isArray(message.records)) return { success: false };
      const storeId = text(message.storeId, 100) || null;
      const reviewedDay = typeof message.reviewedDay === 'string' ? message.reviewedDay : null;
      const changed = await update((store, at) => Words.mergeSnapshot(store, message.records, {
        startedAt, storeId, at, reviewedDay, reviews: message.reviews === true, dailyGoal: message.dailyGoal,
      }));
      // Older EZFurigana pages send no estimate.
      await applySyncPart(message.estimate);
      // The website's streak, which the popup joins with Discover reading days.
      await noteSiteStreak(message.streak).catch(() => {});
      return { success: true, changed };
    }
    default:
      return { success: false };
  }
}
