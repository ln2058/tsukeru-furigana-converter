/*
Module: bg-anki
Purpose: Send My Words to Anki: work out which cards are new, have EZFurigana build the deck, and either hand it to Anki on this computer through the AnkiConnect add-on or give the popup the file to save.

Inputs:
- My Words records (`bg-words`), the account's allowance and already-sent words, and `buildAnkiDeck` from `bg-api`.
- "Add to Anki" from the dictionary popup and the caption tools (a word, its sentence, and at most one video picture), and the popup's Send, Save as file and Anki desktop switch.
- AnkiConnect's answers from http://127.0.0.1:8765.

Outputs:
- `ankiStatus()`: `{ connected, direct, newCards, used, limit, waiting, building }` (`waiting`: finished cards not saved yet); `sendToAnki()` and `ankiFile()`: `{ cards }` and `{ id, cards, base64, name }`. The popup answers a saved file with `ankiSaved`.
- `ankiBusy()`: whether a deck is being built or sent.
- `ankiProgress` messages to the popup while a deck is built.

Side Effects:
- Uses the account's monthly Anki cards for each deck built.
- With Anki desktop on: imports the deck into Anki, stores its video pictures in Anki's media, and removes the temporary deck file.
- Keeps `ankiDirect` (whether to send to Anki desktop) in local storage.
- Counts a day on which Anki took cards, for the anonymous usage counters (`bg-stats`).

Failure Modes:
- Errors carry a `code`: account_required, card_limit (with `allowance`), nothing_new, anki_closed, anki_denied, anki_failed, rate_limited, export_failed, anki_unavailable.
- A finished deck is counted, so it is kept on this device (IndexedDB, at most a week) until Anki took it or the popup saved it. Closing the popup, or the browser, does not lose it, and sending or saving it later uses no more cards.
- Without IndexedDB (some private windows) decks are kept in memory only.
- One deck is built at a time.

Security Notes:
- The only address besides EZFurigana is AnkiConnect on this computer, used only after the reader turns Anki desktop on and grants the optional permission.
- Pictures go to Anki on this computer only; EZFurigana gets just their file names.
- Words, sentences and pictures are never logged.
*/
import { buildAnkiDeck, fetchAnkiAllowance, fetchAnkiDeck } from './bg-api.js';
import { noteFeatureUsed } from './bg-stats.js';
import { handleWordsMessage } from './bg-words.js';
import './i18n.js';

export const ANKI_ORIGIN = 'http://127.0.0.1/*';
const ANKI_CONNECT_URL = 'http://127.0.0.1:8765';
const ANKI_DIRECT_KEY = 'ankiDirect';
const DECK_FILE = '_ezfurigana_tsukeru.apkg';
const ANKI_TIMEOUT_MS = 4000;
const ANKI_IMPORT_TIMEOUT_MS = 120000;
const KEPT_DECK_MS = 7 * 24 * 60 * 60 * 1000;
const KEEP_AWAKE_MS = 20 * 1000;
export const MAX_PICTURE_CHARS = 600000;
const PICTURE_RE = /^[A-Za-z0-9+/]+={0,2}$/;
// The website's language tags, which name the cards' meanings.
const CARD_LOCALES = { 'zh-CN': 'zh', 'zh-TW': 'zh-Hant' };

let building = null;

const fail = (code, extra) => Object.assign(new Error('Anki export failed'), { code, ...extra });

export function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** The file name a word's picture gets in Anki; the backend accepts only this shape. */
export async function pictureName(id, picture) {
  const data = new TextEncoder().encode(`${id}\u0000${picture}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return `ezf_i_${Array.from(digest.slice(0, 10), (byte) => byte.toString(16).padStart(2, '0')).join('')}.jpg`;
}

/** Learning words not sent yet, oldest first. */
export function newRecords(records, sent) {
  const known = new Set(sent);
  const time = (record) => new Date(record.firstSeenAt || 0).getTime() || 0;
  return records
    .filter((record) => record.state === 'learning' && !known.has(record.id))
    .sort((a, b) => time(a) - time(b));
}

/** One My Words record as the backend's export request takes it. */
export function exportWord(record, image = '') {
  const kept = record.explanation;
  return {
    word: record.word,
    reading: record.reading,
    state: record.state === 'known' ? 'known' : 'learning',
    level: Number.isInteger(record.level) ? record.level : 0,
    sentences: (Array.isArray(record.sentences) ? record.sentences : []).slice(0, 3),
    ...(kept?.sentence && kept?.translation && {
      explanation: { sentence: kept.sentence, translation: kept.translation, points: Array.isArray(kept.points) ? kept.points : [], note: kept.note || '' },
    }),
    ...(image && { image }),
  };
}

// ── AnkiConnect ──────────────────────────────────────────────────────────────

async function anki(action, params = {}, timeout = ANKI_TIMEOUT_MS) {
  let response;
  try {
    response = await fetch(ANKI_CONNECT_URL, {
      method: 'POST',
      body: JSON.stringify({ action, version: 6, params }),
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(timeout),
    });
  } catch (_) {
    throw fail('anki_closed');
  }
  const body = await response.json().catch(() => null);
  if (!response.ok || !body || typeof body !== 'object') throw fail('anki_failed');
  if (body.error) throw fail('anki_failed');
  return body.result;
}

async function hasAnkiPermission() {
  try {
    return await chrome.permissions.contains({ origins: [ANKI_ORIGIN] });
  } catch (_) {
    return false;
  }
}

async function directOn() {
  const stored = await chrome.storage.local.get(ANKI_DIRECT_KEY).catch(() => ({}));
  return stored[ANKI_DIRECT_KEY] === true && await hasAnkiPermission();
}

/** Turn sending to Anki desktop on (Anki asks its owner to allow Tsukeru once) or off. */
export async function setAnkiDirect(on) {
  if (on) {
    if (!(await hasAnkiPermission())) throw fail('anki_denied');
    // Anki shows its own question here, so give the reader time to answer it.
    const answer = await anki('requestPermission', {}, ANKI_IMPORT_TIMEOUT_MS);
    if (answer?.permission !== 'granted') throw fail('anki_denied');
  }
  await chrome.storage.local.set({ [ANKI_DIRECT_KEY]: Boolean(on) });
  return { direct: Boolean(on) };
}

async function importDeck(deck) {
  for (const { name, data } of deck.pictures) await anki('storeMediaFile', { filename: name, data }, ANKI_IMPORT_TIMEOUT_MS);
  await anki('storeMediaFile', { filename: DECK_FILE, data: bytesToBase64(deck.bytes) }, ANKI_IMPORT_TIMEOUT_MS);
  try {
    // AnkiConnect reads the path from Anki's media folder.
    if (await anki('importPackage', { path: DECK_FILE }, ANKI_IMPORT_TIMEOUT_MS) !== true) throw fail('anki_failed');
  } finally {
    await anki('deleteMediaFile', { filename: DECK_FILE }).catch(() => {});
  }
}

// ── Finished decks not delivered yet ─────────────────────────────────────────

const DECK_STORE = 'decks';
const memoryDecks = new Map();
let deckDatabase = null;

function openDecks() {
  deckDatabase ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('tsukeru-anki', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(DECK_STORE, { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch((error) => { deckDatabase = null; throw error; });
  return deckDatabase;
}

/** One request on the deck store; the memory map stands in when IndexedDB is not available. */
async function deckStore(mode, run, fallback) {
  try {
    const database = await openDecks();
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(DECK_STORE, mode);
      const request = run(transaction.objectStore(DECK_STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
  } catch (_) {
    return fallback();
  }
}

/** Keep a deck until it is delivered: `{ id, cards, left, at, pictures, bytes }`; `bytes` is null until its file is here. */
function keepDeck(deck) {
  return deckStore('readwrite', (store) => store.put(deck), () => { memoryDecks.set(deck.id, deck); });
}

async function dropDeck(id) {
  memoryDecks.delete(id);
  await deckStore('readwrite', (store) => store.delete(id), () => {});
}

/** The decks still to deliver, oldest first. */
async function keptDecks() {
  const stored = await deckStore('readonly', (store) => store.getAll(), () => []);
  const decks = [...(Array.isArray(stored) ? stored : []), ...memoryDecks.values()].sort((a, b) => a.at - b.at);
  const old = decks.filter((deck) => Date.now() - deck.at >= KEPT_DECK_MS);
  await Promise.all(old.map((deck) => dropDeck(deck.id)));
  return decks.filter((deck) => !old.includes(deck));
}

/** The deck with its file, fetched when it is not here yet; null when EZFurigana no longer has it. */
async function withFile(deck) {
  if (deck.bytes) return deck;
  try {
    const ready = { ...deck, bytes: await fetchAnkiDeck(deck.id) };
    await keepDeck(ready);
    return ready;
  } catch (error) {
    if (error?.code !== 'not_found') throw error;
    await dropDeck(deck.id);
    return null;
  }
}

/** The oldest deck still to deliver, with its file, or null. */
async function takeKeptDeck() {
  for (const deck of await keptDecks()) {
    const ready = await withFile(deck);
    if (ready) return ready;
  }
  return null;
}

// ── Decks ────────────────────────────────────────────────────────────────────

async function wordRecords() {
  const answer = await handleWordsMessage({ action: 'wordsList' }, null);
  return Array.isArray(answer?.records) ? answer.records : [];
}

function tellProgress(done, total) {
  try {
    Promise.resolve(chrome.runtime.sendMessage({ action: 'ankiProgress', done, total })).catch(() => {});
  } catch (_) { /* The popup is closed. */ }
}

async function makeDeck({ ids = null, pictures = new Map(), progress = false }) {
  const [records, allowance] = await Promise.all([wordRecords(), fetchAnkiAllowance()]);
  const wanted = ids
    ? records.filter((record) => ids.includes(record.id))
    : newRecords(records, allowance.sent);
  if (!wanted.length) throw fail('nothing_new');
  const left = Math.max(0, allowance.limit - allowance.used);
  if (!left) throw fail('card_limit', { allowance: { used: allowance.used, limit: allowance.limit } });
  const chosen = wanted.slice(0, Math.min(left, allowance.maxWords));
  const files = [];
  for (const record of chosen) {
    const data = pictures.get(record.id);
    if (data) files.push({ id: record.id, name: await pictureName(record.id, data), data });
  }
  await TsukeruI18n.ready();
  const language = TsukeruI18n.language();
  const built = await buildAnkiDeck({
    words: chosen.map((record) => exportWord(record, files.find((file) => file.id === record.id)?.name)),
    word_audio: true,
    sentence_audio: false,
    locale: CARD_LOCALES[language] || language,
  }, progress ? tellProgress : undefined);
  // The cards are counted from here on, so the deck is kept before anything else can go wrong.
  const deck = { id: built.id, cards: built.cards, pictures: files, left: wanted.length - chosen.length, at: Date.now(), bytes: null };
  await keepDeck(deck);
  const ready = await withFile(deck);
  if (!ready) throw fail('export_failed');
  return ready;
}

function oneAtATime(work) {
  if (building) throw fail('rate_limited');
  // With the popup closed nothing else keeps the background awake; any browser call does.
  const awake = setInterval(() => { Promise.resolve(chrome.runtime.getPlatformInfo?.()).catch(() => {}); }, KEEP_AWAKE_MS);
  building = work().finally(() => {
    clearInterval(awake);
    building = null;
  });
  return building;
}

/** Whether a deck is being built or sent: an update must wait. */
export function ankiBusy() {
  return Boolean(building);
}

/** Hand a deck to Anki, then forget it. */
async function deliver(deck) {
  await importDeck(deck);
  void noteFeatureUsed('anki_desktop');
  await dropDeck(deck.id);
}

/** For My Words: whether an account is connected, how many cards are new, and what is left this month. */
export async function ankiStatus() {
  const direct = await directOn();
  const waiting = (await keptDecks()).reduce((sum, deck) => sum + deck.cards, 0);
  const here = { direct, waiting, building: ankiBusy() };
  try {
    const [records, allowance] = await Promise.all([wordRecords(), fetchAnkiAllowance()]);
    return {
      connected: true, ...here,
      newCards: newRecords(records, allowance.sent).length,
      used: allowance.used, limit: allowance.limit,
    };
  } catch (error) {
    return { connected: error?.code !== 'account_required', ...here, newCards: null, used: null, limit: null };
  }
}

/** Send the decks still waiting to Anki on this computer, or else the new cards. */
export function sendToAnki() {
  return oneAtATime(async () => {
    // Check Anki before any card is counted.
    await anki('version');
    let cards = 0;
    for (let deck = await takeKeptDeck(); deck; deck = await takeKeptDeck()) {
      await deliver(deck);
      cards += deck.cards;
    }
    if (cards) return { cards, left: 0 };
    const deck = await makeDeck({ progress: true });
    await deliver(deck);
    return { cards: deck.cards, left: deck.left };
  });
}

/** A deck still waiting, or else the new cards, as an .apkg file for the popup to save; kept until it answers `ankiSaved`. */
export function ankiFile() {
  return oneAtATime(async () => {
    const deck = await takeKeptDeck() || await makeDeck({ progress: true });
    return {
      id: deck.id,
      cards: deck.cards, left: deck.left, base64: bytesToBase64(deck.bytes),
      name: `tsukeru-${new Date().toISOString().slice(0, 10)}.apkg`,
    };
  });
}

/**
 * "Add to Anki" on a word: it joins Learning with its sentence. With Anki
 * desktop on, its card is sent now; otherwise it waits with the new cards.
 */
export async function addToAnki(message) {
  const saved = await handleWordsMessage({ ...message, action: 'wordsSetState', state: 'learning' }, null);
  if (!saved?.success || !saved.record?.id) throw fail('anki_failed');
  if (!(await directOn())) {
    const status = await ankiStatus();
    return { sent: false, connected: status.connected, newCards: status.newCards };
  }
  const picture = typeof message.picture === 'string' && message.picture.length <= MAX_PICTURE_CHARS && PICTURE_RE.test(message.picture)
    ? message.picture : '';
  return oneAtATime(async () => {
    await anki('version');
    const deck = await makeDeck({ ids: [saved.record.id], pictures: picture ? new Map([[saved.record.id, picture]]) : new Map() });
    await deliver(deck);
    return { sent: true, connected: true, newCards: null };
  });
}

/**
 * A video's new words, already in My Words by `ids`: with Anki desktop on they
 * are sent now, else they wait with the new cards.
 */
export async function sendAddedWords(ids) {
  if (!ids.length || !(await directOn())) return 0;
  return oneAtATime(async () => {
    await anki('version');
    const deck = await makeDeck({ ids });
    await deliver(deck);
    return deck.cards;
  });
}

const ANKI_ACTIONS = new Set(['ankiStatus', 'ankiSend', 'ankiFile', 'ankiSaved', 'ankiDirect', 'ankiAdd']);

export function isAnkiAction(action) {
  return ANKI_ACTIONS.has(action);
}

/** Answer an Anki message; only `ankiAdd` may come from a page's content script. */
export async function handleAnkiMessage(message, sender) {
  if (sender?.id !== chrome.runtime.id || (sender.tab && message.action !== 'ankiAdd')) return { success: false, error: 'not_allowed' };
  try {
    switch (message.action) {
      case 'ankiStatus': return { success: true, ...await ankiStatus() };
      case 'ankiSend': return { success: true, ...await sendToAnki() };
      case 'ankiFile': return { success: true, ...await ankiFile() };
      case 'ankiSaved':
        await dropDeck(String(message.id || ''));
        return { success: true };
      case 'ankiDirect': return { success: true, ...await setAnkiDirect(message.on === true) };
      case 'ankiAdd': return { success: true, ...await addToAnki(message) };
      default: return { success: false, error: 'not_allowed' };
    }
  } catch (error) {
    return { success: false, error: error?.code || 'anki_unavailable', ...(error?.allowance && { allowance: error.allowance }) };
  }
}
