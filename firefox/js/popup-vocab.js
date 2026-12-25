/*
Module: popup-vocab
Purpose: Power the popup's My Words tab (review strip, which popup-word-review replaces with a question while words are due; one card with the Learning / Known tabs and, for lists over 30 words, a search icon as its header, the words to review first leading Learning; under it the sync line with Hidden (n), Clear list and Export, as on EZFurigana's My Words) and This page tab (Study mode switch, JLPT profile meter, how much of the page the reader knows with its difficulty, the words they probably know, and Words in this text with Learning / Known switches), styled after EZFurigana's My Words and result panel.

Inputs:
- The resolved UI language and website routes from the shared i18n helper.
- Word records and summaries from the background store, the vocabulary estimate (`vocabGet`) and the shared model (`TsukeruVocab`), page words from the active tab, the stored Study mode setting, popup UI events, background dictionary and audio responses, and `pageWordsChanged` notices from the active tab's content script.

Outputs:
- Words in this video (counts by level and of new words; for Supporters the video's words join Words in this text), asked again while the subtitles are still being read.
- My Words search: the open list filtered by word or reading (katakana and hiragana alike), cleared on switching lists, closed by Escape when empty, with a no-match line.
- Rendered My Words and page word lists (each saved word with a pronunciation button; numbers that share a counter form one 〜年 row with their most frequent uses), Learning/Known/hide requests (a saved word's × hides it), Study mode updates, and CSV export downloads.
- A saved word opens in the pages' dictionary popup, as a sheet over the list (popup-dictionary.js); its sentence has a "Play sentence" button, shown only while EZFurigana offers sentence audio (account audio).
- A word under Words in this text opens the dictionary popup on the page (or scrolls to it when the page cannot open one) and closes the extension popup.

Side Effects:
- Sends word requests to the background store and page messages to the active tab.
- Coalesces page refreshes, pauses them during word saves, and skips unchanged page-list renders.
- Sends one `playAudio` request per speaker click (none before a click) and plays the clip, or the browser's Japanese voice when it fails.
- Sends one `playSentence` request per sentence click (account audio) and shows a notice when it is refused (sign in for free, or the free tries are spent). A browser's first sentence click shows, under the row, that the sentence goes to ElevenLabs and waits for Continue (remembered as `sentenceAudioNoticeSeen` in local storage, shared with the dictionary tooltip); without an account token nothing is sent, so the notice is skipped.
- Opening a saved word looks it up as the pages' popup does; it does not count as meeting the word. The list is read again when the sheet closes.
- Writes the Study mode setting to `chrome.storage.sync` and triggers browser downloads.
- Export fills a bounded number of missing definitions through background lookups and stores them with the words.
- Tells the background (`promptViewed`, once per popup opening) when the This page tab shows the video words' Become a Supporter link, for the anonymous usage counters.

Failure Modes:
- Storage/message failures render empty lists; failed definition lookups leave the definition blank.
- The hidden-reading note respects the saved setting.

Security Notes:
- Words, readings, and sentences are written with textContent only.
- CSV cells are neutralized against spreadsheet formulas; exports contain vocabulary fields only, no page URLs.
*/
// My Words tab, This page tab, dictionary helpers for exports.
import {
  DEFAULT_SETTINGS,
  DEFINITION_CACHE_TTL,
  getActiveTab,
  isSupportedPageTab,
  sendWordDisplaySettings,
  showNotice,
  t,
} from './popup-settings.js';
import { planLink, plusOffered } from './popup-plus.js';
import { openSavedWord } from './popup-dictionary.js';

// ── Shared utilities ──────────────────────────────────────────────────────────

const SVG_NS = 'http://www.w3.org/2000/svg';
// Easiest first, like the website's meter; 0 is beyond N1.
const PAGE_LEVEL_ORDER = [5, 4, 3, 2, 1, 0];
const PAGE_INITIAL_ROWS = 60;
// Not counted toward how much of a page the reader knows (as on EZFurigana).
const NOT_COVERAGE_WORDS = new Set(['Particle', 'Grammar', 'Aux verb', 'Symbol', 'Punctuation']);
const KANJI_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u3005]|[\uD840-\uD87F][\uDC00-\uDFFF]/;
// The hint above the page's words shows until the reader has this many in My Words.
const HINT_UNTIL_WORDS = 5;
const PAGE_GROUPS = ['new', 'learning', 'known'];
// The probably-known message needs at least this many words.
const PROBABLE_MIN = 3;
// Missing definitions an export looks up, so a large list cannot flood the dictionary.
const EXPORT_DEFINITION_LOOKUPS = 60;

function wordRules() {
  return globalThis.TsukeruWords;
}

export function neutralizeCsvFormulaCell(value) {
  const text = String(value ?? '');
  return /^[\s\u0000-\u001f\u007f]*[=+\-@]/.test(text) ? `'${text}` : text;
}

function uiLanguage() {
  return TsukeruI18n.language();
}

/** EZFurigana in the reader's language; `#review` opens a review of the due words. */
export function ezfuriganaUrl(hash = '') {
  const base = TsukeruI18n.websiteUrl();
  return `${base}${hash}`;
}

export function relativeTime(time) {
  const ms = time - Date.now();
  try {
    const format = new Intl.RelativeTimeFormat(uiLanguage(), { numeric: 'auto' });
    const minutes = Math.round(ms / 60000);
    if (Math.abs(minutes) < 60) return format.format(minutes, 'minute');
    const hours = Math.round(ms / 3600000);
    if (Math.abs(hours) < 24) return format.format(hours, 'hour');
    return format.format(Math.round(ms / 86400000), 'day');
  } catch (_) {
    return new Date(time).toLocaleDateString();
  }
}

function textSpan(className, text, lang) {
  const span = document.createElement('span');
  span.className = className;
  if (lang) span.lang = lang;
  span.textContent = text;
  return span;
}

function levelTag(level) {
  // 0 is no JLPT level: mostly words missing from the lists, so not labelled beyond N1.
  const tag = textSpan('saved-entry-tag', level ? `N${level}` : t('level_no_jlpt', undefined, 'No JLPT level'));
  tag.dataset.jlpt = String(level);
  return tag;
}

/** A sentence with the word marked, written as text nodes. */
export function renderSentence(target, sentence, word) {
  target.replaceChildren();
  const parts = word ? sentence.split(word) : [sentence];
  parts.forEach((part, index) => {
    if (index > 0) {
      const mark = document.createElement('mark');
      mark.className = 'context-highlight';
      mark.textContent = word;
      target.appendChild(mark);
    }
    if (part) target.appendChild(document.createTextNode(part));
  });
}

export function cardSentence(record) {
  // Sentences saved before word-only ones were left out are not shown.
  const sentences = (Array.isArray(record.sentences) ? record.sentences : [])
    .filter((sentence) => !globalThis.TsukeruWords?.isWordOnlySentence(sentence, record.word));
  return sentences.find((sentence) => sentence.includes(record.word)) || sentences[0] || '';
}

async function sendWords(message) {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (error) {
    console.warn('Tsukeru: word request failed', error?.message);
    return null;
  }
}

export function getVocabularyPage(entries, renderedCount = 0, pageSize = VOCABULARY_PAGE_SIZE) {
  const list = Array.isArray(entries) ? entries : [];
  const start = Math.max(0, Number.isFinite(renderedCount) ? renderedCount : 0);
  const size = Math.max(1, Number.isFinite(pageSize) ? pageSize : VOCABULARY_PAGE_SIZE);
  return list.slice(start, start + size);
}

// ── Dictionary helpers (definitions for exports) ──────────────────────────────

const RICH_SOURCES = new Set(['je_dict', 'je_localized_cache', 'je_localized_generated']);

export function normalizeDefinitionData(data) {
  const richEntry = RICH_SOURCES.has(data?.source) && data.entry && typeof data.entry === 'object'
    ? data.entry
    : null;
  if (richEntry) {
    const senses = [];
    const seen = new Set();
    const addSense = (gloss, explanation = '') => {
      const cleaned = String(gloss || '').trim();
      if (!cleaned || seen.has(cleaned.toLocaleLowerCase())) return;
      seen.add(cleaned.toLocaleLowerCase());
      senses.push({ glosses: [cleaned], pos: [], explanation: String(explanation || '').trim() });
    };
    getTextValuesForVocabulary(richEntry.gloss).forEach(gloss => addSense(gloss));
    if (Array.isArray(richEntry.definitions)) {
      richEntry.definitions.forEach(definition => {
        if (!definition || typeof definition !== 'object') return;
        const explanation = getTextValuesForVocabulary(definition.explanation)[0] || '';
        getTextValuesForVocabulary(definition.gloss).forEach(gloss => addSense(gloss, explanation));
      });
    }
    const trimmed = senses.slice(0, 6);
    if (trimmed.length > 0) {
      return {
        senses: trimmed,
        reading: String(richEntry.reading || '').trim()
      };
    }
  }
  if (!data || !Array.isArray(data.entries) || data.entries.length === 0) return null;
  const entry = data.entries[0];
  const senses = Array.isArray(entry.senses) ? entry.senses : [];
  const trimmed = [];
  for (const sense of senses) {
    const glosses = Array.isArray(sense.glosses) ? sense.glosses.filter(Boolean) : [];
    if (!glosses.length) continue;
    trimmed.push({
      glosses: glosses.slice(0, 3),
      pos: Array.isArray(sense.pos) ? sense.pos.slice(0, 3) : []
    });
    if (trimmed.length >= 6) break;
  }
  return {
    senses: trimmed,
    reading: Array.isArray(entry.kana) && entry.kana.length ? entry.kana.join('、') : ''
  };
}

function getTextValuesForVocabulary(value) {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value)) return value.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim());
  return [];
}

const definitionCache = new Map();

async function lookupDefinition(word, reading = '') {
  const term = String(word || '').trim();
  if (!term) return null;
  const key = JSON.stringify([term, String(reading || '').trim()]);
  const cached = definitionCache.get(key);
  if (cached && Date.now() - cached.timestamp < DEFINITION_CACHE_TTL) return cached.data;
  const message = { action: 'lookupDefinition', word: term };
  if (reading) message.reading = reading;
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.success) {
    const error = new Error(response?.error || 'Definition lookup failed');
    error.rateLimitType = response?.rateLimitType;
    throw error;
  }
  definitionCache.set(key, { data: response.data, timestamp: Date.now() });
  return response.data;
}

function definitionFromData(data) {
  const normalized = normalizeDefinitionData(data);
  const text = (normalized?.senses || [])
    .slice(0, 2)
    .map((sense) => (sense.glosses || []).join('; '))
    .filter(Boolean)
    .join('; ');
  return wordRules()?.withoutReadings(text) ?? text;
}

/** A saved word's first meaning, looked up and kept when it has none yet; '' when there is none to show. */
export async function savedMeaning(record) {
  let definition = record.definition || '';
  if (!definition) {
    try {
      definition = definitionFromData(await lookupDefinition(record.word, record.reading));
    } catch (_) {
      // Offline or over a limit: the answer shows without a meaning.
      return '';
    }
    if (definition) sendWords({ action: 'wordsSetDefinition', word: record.word, reading: record.reading, definition });
  }
  return definition.split(' | ')[0].trim();
}

// ── My Words tab ──────────────────────────────────────────────────────────────

// popup-word-review's { load, render }, and the word it is asking, whose reading the lists leave out.
let reviewHook = null;
let askedWord = '';

export function setReviewHook(hook) {
  reviewHook = hook;
}

export function setAskedWord(id) {
  askedWord = id;
  document.querySelectorAll('.word-ledger-row').forEach((row) => {
    row.dataset.asked = String(Boolean(id) && row.dataset.id === id);
  });
}

export const VOCABULARY_PAGE_SIZE = 40;
const LISTS = ['learning', 'known'];
const ICONS = {
  known: ['M5 12.5l4.5 4.5L19 7.5'],
  again: ['M4 12a8 8 0 1 0 2.4-5.7', 'M4 4v4.5h4.5'],
  remove: ['M6 6l12 12', 'M18 6L6 18'],
  listen: ['M11 5L6 9H3v6h3l5 4V5z', 'M15.5 8.5a5 5 0 0 1 0 7'],
  play: ['M8 5v14l11-7z'],
};

let wordRecords = [];
let wordSummary = null;
let selectedList = 'learning';
let vocabularyRenderedCount = 0;

function icon(paths) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  paths.forEach((d) => {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  });
  return svg;
}

/** An icon button in a word's row: `label` names it with its word, `tip` is what shows beside it when pointed at. */
function iconButton(className, label, tip, paths) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `word-ledger-action ${className}`;
  button.setAttribute('aria-label', label);
  button.dataset.tip = tip;
  button.appendChild(icon(paths));
  return button;
}

// ── Pronunciation ─────────────────────────────────────────────────────────────

// One clip at a time, requested only when a speaker is clicked. Plays the same
// backend-proxied JapanesePod101 clip as the tooltip, falling back to the
// browser's Japanese voice reading the kana.
let audioPlayback = null;

function finishPlayback(playback) {
  playback.button.classList.remove('is-playing');
  if (audioPlayback === playback) audioPlayback = null;
}

function stopPlayback() {
  if (!audioPlayback) return;
  const playback = audioPlayback;
  playback.stopped = true;
  if (playback.audio) playback.audio.pause();
  if (playback.speaking) globalThis.speechSynthesis.cancel();
  finishPlayback(playback);
}

function speakReading(playback, kana) {
  if (playback.stopped || playback.failed) return;
  playback.failed = true;
  if (!globalThis.speechSynthesis || typeof globalThis.SpeechSynthesisUtterance !== 'function') {
    finishPlayback(playback);
    return;
  }
  globalThis.speechSynthesis.cancel();
  const utterance = new globalThis.SpeechSynthesisUtterance(kana);
  utterance.lang = 'ja-JP';
  utterance.rate = 0.9;
  utterance.onend = () => finishPlayback(playback);
  utterance.onerror = () => finishPlayback(playback);
  playback.speaking = true;
  globalThis.speechSynthesis.speak(utterance);
}

export function playWordAudio(word, reading, button) {
  const kana = reading || word;
  if (!kana || !button) return;
  // A second click while it plays sends no second request.
  if (audioPlayback && audioPlayback.button === button) return;
  stopPlayback();

  const playback = { button, audio: null, speaking: false, stopped: false, failed: false };
  audioPlayback = playback;
  button.classList.add('is-playing');

  chrome.runtime.sendMessage({ action: 'playAudio', word: word || kana, reading: kana }, (response) => {
    if (playback.stopped) return;
    // Only audio data URLs are played, as in the tooltip.
    if (chrome.runtime.lastError || !response?.success || !String(response.dataUrl || '').startsWith('data:audio/')) {
      speakReading(playback, kana);
      return;
    }
    const audio = new globalThis.Audio(response.dataUrl);
    playback.audio = audio;
    audio.addEventListener('ended', () => finishPlayback(playback));
    audio.addEventListener('error', () => speakReading(playback, kana));
    audio.play().catch(() => speakReading(playback, kana));
  });
}

// Sits beside the reading, away from the buttons that change the word.
export function listenButton(record) {
  const label = t('content_play_pronunciation', undefined, 'Play pronunciation');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'word-ledger-listen';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.appendChild(icon(ICONS.listen));
  button.addEventListener('click', () => playWordAudio(record.word, record.reading, button));
  return button;
}

/** A saved word's dictionary entry; a word marked there moves to its list when it closes. */
async function openInDictionary(record, event) {
  try {
    await openSavedWord(record, cardSentence(record), {
      trusted: event.isTrusted,
      onClose: () => { void loadMyWords({ keepRows: true }); },
    });
  } catch (error) {
    console.warn('Tsukeru: could not open the dictionary', error?.message);
    showNotice(t('content_error_loading_definition', undefined, 'Error loading definition'), 'error');
  }
}

/** Read a saved sentence with account audio; a refusal shows a notice. */
export function playSentence(sentence, button) {
  if (!sentence || !button) return;
  if (audioPlayback && audioPlayback.button === button) return;
  stopPlayback();
  const playback = { button, audio: null, speaking: false, stopped: false, failed: false };
  audioPlayback = playback;
  button.classList.add('is-playing');
  chrome.runtime.sendMessage({ action: 'playSentence', text: sentence }, (response) => {
    if (playback.stopped) return;
    // Only audio data URLs are played, as in the tooltip.
    if (chrome.runtime.lastError || !response?.success || !String(response.dataUrl || '').startsWith('data:audio/')) {
      finishPlayback(playback);
      const code = chrome.runtime.lastError ? '' : response?.error;
      // A sign-in or Supporter offer is a limit, not an error; the account card above has the button.
      showNotice(TsukeruUiMessages.sentenceAudioMessage(code, t), TsukeruUiMessages.refusalOffer(code) ? 'limit' : 'error');
      return;
    }
    const audio = new globalThis.Audio(response.dataUrl);
    playback.audio = audio;
    audio.addEventListener('ended', () => finishPlayback(playback));
    audio.addEventListener('error', () => finishPlayback(playback));
    audio.play().catch(() => finishPlayback(playback));
  });
}

// Shared with the dictionary tooltip, which shows the same notice.
const SENTENCE_AUDIO_NOTICE_KEY = 'sentenceAudioNoticeSeen';

async function sentenceNoticeSeen() {
  try {
    const stored = await chrome.storage.local.get({ [SENTENCE_AUDIO_NOTICE_KEY]: false });
    return stored[SENTENCE_AUDIO_NOTICE_KEY] === true;
  } catch (_) {
    return false;
  }
}

function hasSupporterToken() {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ action: 'hasSupporterToken' }, (response) => resolve(chrome.runtime.lastError ? null : response));
    } catch (_) {
      resolve(null);
    }
  });
}

/** Before this browser's first sentence play, show under the row that the sentence goes to ElevenLabs; resolves on Continue. */
async function confirmSentenceNotice(button) {
  if (await sentenceNoticeSeen()) return;
  // Without an account token nothing is sent, so the notice is not shown either.
  const token = await hasSupporterToken();
  if (token?.success && token.account !== true) return;
  const row = button.closest('.word-ledger-row');
  row.querySelector('.word-ledger-audio-notice')?.remove();
  await new Promise((resolve) => {
    const notice = document.createElement('div');
    notice.className = 'word-ledger-audio-notice';
    notice.setAttribute('role', 'status');
    const message = document.createElement('p');
    message.textContent = t('content_sentence_audio_notice', undefined, 'This sentence will be sent to ElevenLabs to make the audio.');
    const proceed = document.createElement('button');
    proceed.type = 'button';
    proceed.className = 'word-ledger-audio-continue';
    proceed.textContent = t('content_explain_continue', undefined, 'Continue');
    proceed.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      chrome.storage.local.set({ [SENTENCE_AUDIO_NOTICE_KEY]: true }).catch(() => {});
      notice.remove();
      resolve();
    });
    notice.append(message, proceed);
    row.appendChild(notice);
  });
}

function sentenceButton(sentence, word) {
  const label = t('content_play_sentence', undefined, 'Play sentence');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'word-ledger-listen word-ledger-sentence-play';
  button.setAttribute('aria-label', label);
  button.title = label;
  button.appendChild(icon(ICONS.play));
  const spoken = wordRules()?.fitSentence ? wordRules().fitSentence(sentence, word) : sentence;
  button.addEventListener('click', async () => {
    await confirmSentenceNotice(button);
    playSentence(spoken, button);
  });
  return button;
}

async function changeWord(request) {
  const response = await sendWords(request);
  if (response?.success) await loadMyWords({ keepRows: true });
}

function buildLedgerRow(record) {
  const row = document.createElement('li');
  row.className = 'word-ledger-row';
  row.dataset.state = record.state;
  row.dataset.id = record.id;
  row.dataset.asked = String(Boolean(askedWord) && record.id === askedWord);

  const term = document.createElement('div');
  term.className = 'word-ledger-term';
  // The word opens its dictionary entry over the list.
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'word-ledger-open';
  open.setAttribute('aria-haspopup', 'dialog');
  open.title = t('content_show_meaning', undefined, 'Show meaning');
  open.append(
    textSpan('word-ledger-word', record.word, 'ja'),
    textSpan('word-ledger-reading', record.reading === record.word ? '' : record.reading, 'ja')
  );
  open.addEventListener('click', (event) => { void openInDictionary(record, event); });
  term.append(open, listenButton(record));
  if (record.level) term.appendChild(levelTag(record.level));
  if (record.state === 'learning' && record.priorityAt) {
    term.appendChild(textSpan('word-ledger-first', t('content_review_first', undefined, 'Review first')));
  }
  row.appendChild(term);

  const sentence = cardSentence(record);
  if (sentence) {
    const holder = document.createElement('div');
    holder.className = 'word-ledger-sentence-row';
    const line = textSpan('word-ledger-sentence', '', 'ja');
    renderSentence(line, sentence, record.word);
    holder.append(sentenceButton(sentence, record.word), line);
    row.appendChild(holder);
  }

  const actions = document.createElement('div');
  actions.className = 'word-ledger-actions';
  const pair = { word: record.word, reading: record.reading };
  if (record.state !== 'learning') {
    const again = iconButton('word-ledger-again', t('learn_again_word', [record.word], `Learn ${record.word} again`), t('row_again', undefined, 'Learn again'), ICONS.again);
    again.addEventListener('click', () => changeWord({ action: 'wordsSetState', ...pair, state: 'learning' }));
    actions.appendChild(again);
  }
  if (record.state !== 'known') {
    const known = iconButton('word-ledger-known', t('mark_known_word', [record.word], `I know ${record.word}`), t('row_known', undefined, 'I know this'), ICONS.known);
    known.addEventListener('click', () => changeWord({ action: 'wordsSetState', ...pair, state: 'known' }));
    actions.appendChild(known);
  }
  // Hiding keeps the word out of reviews and out of the list when it is looked up again.
  if (record.state !== 'ignored') {
    const remove = iconButton('word-ledger-remove', t('remove_listed_word', [record.word], `Remove ${record.word} from this list`), t('row_remove', undefined, 'Remove'), ICONS.remove);
    remove.addEventListener('click', () => changeWord({ action: 'wordsSetState', ...pair, state: 'ignored' }));
    actions.appendChild(remove);
  }
  row.appendChild(actions);
  return row;
}

/** A list's words; in Learning, the words to review first come first. */
function listRecords(state) {
  const records = wordRecords.filter((record) => record.state === state);
  if (state !== 'learning') return records;
  return [...records.filter((record) => record.priorityAt), ...records.filter((record) => !record.priorityAt)];
}

let hiddenOpen = false;
let hiddenRenderedCount = 0;

/**
 * The hidden words behind "Hidden (n)" under the lists, as on EZFurigana:
 * words taken out of My Words, which stay out when looked up again. The
 * toggle shows only while there are some.
 */
function renderHidden({ append = false, keepRows = false } = {}) {
  const toggle = document.getElementById('hiddenWordsToggle');
  const panel = document.getElementById('hiddenWordsPanel');
  const list = document.getElementById('hiddenWordsList');
  const more = document.getElementById('hiddenWordsMore');
  if (!toggle || !panel || !list) return;
  const records = listRecords('ignored');
  toggle.hidden = records.length === 0;
  toggle.textContent = t('hidden_words_count', [String(records.length)], `Hidden (${records.length})`);
  if (!records.length) hiddenOpen = false;
  toggle.setAttribute('aria-expanded', hiddenOpen ? 'true' : 'false');
  panel.hidden = !hiddenOpen;
  const rows = append ? VOCABULARY_PAGE_SIZE : (keepRows ? Math.max(hiddenRenderedCount, VOCABULARY_PAGE_SIZE) : VOCABULARY_PAGE_SIZE);
  if (!append) {
    list.replaceChildren();
    hiddenRenderedCount = 0;
  }
  if (!hiddenOpen) return;
  const page = getVocabularyPage(records, hiddenRenderedCount, rows);
  page.forEach((record) => list.appendChild(buildLedgerRow(record)));
  hiddenRenderedCount += page.length;
  if (more) more.hidden = hiddenRenderedCount >= records.length;
}

// A list longer than this can be searched, as on EZFurigana.
const SEARCH_FROM = 30;
let searchOpen = false;

/** Search text as compared: NFKC, katakana as hiragana, lower case (EZFurigana's my-words.js). */
export function searchKey(value) {
  return String(value || '').normalize('NFKC')
    .replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60))
    .toLowerCase();
}

/** The records whose word or reading contains `query` (already a searchKey). */
export function matchingRecords(records, query) {
  if (!query) return records;
  return records.filter((record) => searchKey(record.word).includes(query) || searchKey(record.reading).includes(query));
}

/**
 * Draw a list: only the words matching the search, a page at a time with
 * "Show more". The search icon shows for lists over SEARCH_FROM words; the
 * field stays open while it has text.
 */
function renderList(state, { rows = VOCABULARY_PAGE_SIZE, append = false } = {}) {
  const list = document.getElementById(`${state}WordsList`);
  const empty = document.getElementById(`${state}WordsEmpty`);
  const more = document.getElementById(`${state}WordsMore`);
  const clear = document.getElementById(`clear${state === 'learning' ? 'Learning' : 'Known'}Btn`);
  if (!list) return;
  const records = listRecords(state);
  const search = document.getElementById('wordSearch');
  const toggle = document.getElementById('wordSearchToggle');
  const searchable = records.length > SEARCH_FROM;
  if (!searchable) searchOpen = false;
  if (toggle) {
    toggle.hidden = !searchable;
    toggle.setAttribute('aria-expanded', searchOpen ? 'true' : 'false');
  }
  if (search) search.hidden = !searchOpen;
  const query = search && searchOpen ? searchKey(search.value.trim()) : '';
  const matching = matchingRecords(records, query);
  if (!append) {
    list.replaceChildren();
    vocabularyRenderedCount = 0;
  }
  const page = getVocabularyPage(matching, vocabularyRenderedCount, append ? VOCABULARY_PAGE_SIZE : rows);
  page.forEach((record) => list.appendChild(buildLedgerRow(record)));
  vocabularyRenderedCount += page.length;
  list.hidden = matching.length === 0;
  if (empty) empty.hidden = records.length > 0;
  if (more) more.hidden = vocabularyRenderedCount >= matching.length;
  const noMatch = document.getElementById('wordSearchEmpty');
  if (noMatch) noMatch.hidden = !(query && records.length && !matching.length);
  if (clear) clear.disabled = records.length === 0;
}

function selectList(name, options) {
  const next = LISTS.includes(name) ? name : 'learning';
  if (next !== selectedList) {
    // A search belongs to the list it was typed in.
    const search = document.getElementById('wordSearch');
    if (search) search.value = '';
    searchOpen = false;
  }
  selectedList = next;
  LISTS.forEach((key) => {
    const tab = document.getElementById(`${key}ListTab`);
    const panel = document.getElementById(`${key}WordsPanel`);
    const clear = document.getElementById(`clear${key === 'learning' ? 'Learning' : 'Known'}Btn`);
    const isSelected = key === selectedList;
    if (tab) {
      tab.setAttribute('aria-selected', isSelected ? 'true' : 'false');
      tab.setAttribute('tabindex', isSelected ? '0' : '-1');
    }
    if (panel) panel.hidden = !isSelected;
    // The footer's Clear list is the open list's.
    if (clear) clear.hidden = !isSelected;
  });
  const knownNote = document.getElementById('knownWordsNote');
  if (knownNote) knownNote.hidden = selectedList !== 'known';
  renderList(selectedList, options);
}

function renderStrip(summary) {
  const title = document.getElementById('wordReviewStripTitle');
  const meta = document.getElementById('wordReviewStripMeta');
  const link = document.getElementById('startReviewLink');
  const strip = document.getElementById('wordReviewStrip');
  const sync = document.getElementById('wordSyncNote');
  const due = summary?.due || 0;
  const learning = summary?.learning || 0;
  const known = summary?.known || 0;
  // The words one EZFurigana session asks about, not the whole backlog (as the toolbar badge).
  const session = Math.min(due, wordRules()?.SESSION_WORDS || 7);
  if (title) {
    if (due > 0) {
      title.textContent = session === 1
        ? t('review_due_one', undefined, '1 word to review')
        : t('review_due_many', [String(session)], `${session} words to review`);
    } else if (learning > 0) {
      title.textContent = t('review_caught_up', undefined, 'All caught up');
    } else {
      title.textContent = t('review_nothing_yet', undefined, 'Nothing to review yet');
    }
  }
  if (meta) {
    // The Learning and Known tabs already show the counts.
    const parts = [];
    if (!due && summary?.nextDueAt) {
      const when = relativeTime(summary.nextDueAt);
      parts.push(t('review_next_due', [when], `Next review ${when}`));
    }
    meta.textContent = parts.join(' · ');
  }
  if (link) {
    link.hidden = due === 0;
    link.href = ezfuriganaUrl('#review');
  }
  if (strip) strip.dataset.due = due > 0 ? 'true' : 'false';
  if (sync) {
    sync.dataset.state = summary?.lastSyncAt ? 'synced' : 'never';
    sync.textContent = summary?.lastSyncAt
      ? t('sync_last', [relativeTime(summary.lastSyncAt)], `Synced ${relativeTime(summary.lastSyncAt)}`)
      : t('sync_never', undefined, 'Open EZFurigana once to sync your words.');
  }
  LISTS.forEach((state) => {
    const count = document.getElementById(`${state}ListCount`);
    const value = state === 'learning' ? learning : known;
    if (count) count.textContent = value > 0 ? String(value) : '';
  });
}

/** Known and learning words against each JLPT level's kanji vocabulary, as on the website. */
export async function loadMyWords({ keepRows = false } = {}) {
  const [response] = await Promise.all([sendWords({ action: 'wordsList' }), reviewHook?.load()]);
  wordRecords = response?.success && Array.isArray(response.records) ? response.records : [];
  wordSummary = response?.success ? response.summary : null;
  renderStrip(wordSummary);
  selectList(selectedList, { rows: keepRows ? Math.max(vocabularyRenderedCount, VOCABULARY_PAGE_SIZE) : VOCABULARY_PAGE_SIZE });
  renderHidden({ keepRows });
  reviewHook?.render({ records: wordRecords });
}

async function fillMissingDefinitions(records) {
  let lookups = 0;
  for (const record of records) {
    if (record.definition || lookups >= EXPORT_DEFINITION_LOOKUPS) continue;
    lookups += 1;
    try {
      const definition = definitionFromData(await lookupDefinition(record.word, record.reading));
      if (!definition) continue;
      record.definition = definition;
      sendWords({ action: 'wordsSetDefinition', word: record.word, reading: record.reading, definition });
    } catch (error) {
      // A rate limit stops the lookups; the rest export without a definition.
      if (error.rateLimitType) break;
    }
  }
}

function exportRecords() {
  return listRecords(selectedList);
}

export async function exportVocabulary() {
  const records = exportRecords();
  if (records.length === 0) {
    alert(t('vocab_no_items_to_export', undefined, 'No vocabulary to export'));
    return;
  }
  const button = document.getElementById('exportVocabBtn');
  if (button) button.disabled = true;
  try {
    await fillMissingDefinitions(records);
  } finally {
    if (button) button.disabled = false;
  }
  const rows = [[
    t('csv_header_word', undefined, 'Word'),
    t('csv_header_reading', undefined, 'Reading'),
    t('csv_header_definition', undefined, 'Definition'),
    t('csv_header_sentence_plain_text', undefined, 'Sentence (plain text)'),
    t('csv_header_jlpt', undefined, 'JLPT'),
    t('csv_header_pos', undefined, 'Part of Speech'),
    t('csv_header_date', undefined, 'Date'),
  ]];
  records.forEach((record) => {
    rows.push([
      record.word || '',
      record.reading || '',
      record.definition || '',
      cardSentence(record),
      record.level ? `N${record.level}` : '',
      record.pos || '',
      record.firstSeenAt ? new Date(record.firstSeenAt).toLocaleDateString() : '',
    ]);
  });
  const csv = rows.map(row =>
    row.map(cell => {
      const safeCell = neutralizeCsvFormulaCell(cell);
      const escaped = safeCell.replace(/"/g, '""');
      return /[",\n]/.test(safeCell) ? `"${escaped}"` : escaped;
    }).join(',')
  ).join('\n');

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `tsukeru-${selectedList}-${Date.now()}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

export function initMyWordsTab() {
  const tabs = LISTS.map((name) => document.getElementById(`${name}ListTab`));
  tabs.forEach((tab, index) => {
    tab?.addEventListener('click', () => selectList(LISTS[index]));
    tab?.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      event.preventDefault();
      const next = (index + (event.key === 'ArrowRight' ? 1 : -1) + LISTS.length) % LISTS.length;
      selectList(LISTS[next]);
      tabs[next]?.focus();
    });
  });
  const search = document.getElementById('wordSearch');
  const searchToggle = document.getElementById('wordSearchToggle');
  search?.addEventListener('input', () => renderList(selectedList));
  // Escape in an empty field closes it again.
  search?.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || search.value) return;
    event.preventDefault();
    searchOpen = false;
    renderList(selectedList);
    searchToggle?.focus();
  });
  searchToggle?.addEventListener('click', () => {
    searchOpen = !searchOpen || Boolean(search?.value);
    if (!searchOpen && search) search.value = '';
    renderList(selectedList);
    if (searchOpen) search?.focus();
  });
  LISTS.forEach((state) => {
    document.getElementById(`${state}WordsMore`)?.addEventListener('click', () => renderList(state, { append: true }));
  });
  document.getElementById('hiddenWordsToggle')?.addEventListener('click', () => {
    hiddenOpen = !hiddenOpen;
    renderHidden();
  });
  document.getElementById('hiddenWordsMore')?.addEventListener('click', () => renderHidden({ append: true }));
  [['clearLearningBtn', 'learning'], ['clearKnownBtn', 'known']].forEach(([id, state]) => {
    document.getElementById(id)?.addEventListener('click', async () => {
      const message = state === 'learning'
        ? t('clear_learning_confirm', undefined, 'Remove every learning word? They are removed on EZFurigana too.')
        : t('clear_known_confirm', undefined, 'Remove every known word? Furigana can appear again, here and on EZFurigana, depending on your settings.');
      if (!confirm(message)) return;
      await changeWord({ action: 'wordsClear', state });
    });
  });
  // EZFurigana's own export can also take known words and cards already sent; popup-anki makes the new cards here.
  const ankiLink = document.getElementById('ankiExportLink');
  if (ankiLink) ankiLink.href = ezfuriganaUrl('#anki-export');
  document.getElementById('exportVocabBtn')?.addEventListener('click', exportVocabulary);
}

// ── This page tab ─────────────────────────────────────────────────────────────

let pageWords = [];
let pageStates = {};
// Every counted word on the page, kana words too, for the share the reader knows.
let pageCoverageWords = [];
let pageEstimate = null;
// Sorting: the probably-known words as chips to tap; nothing changes until
// the tapped ones are marked Known together (untapped ones stay unmarked).
let pageSorting = false;
let pageSortList = [];
let pagePicked = new Set();
let pageChips = [];
// How many the last sort marked Known, said until the next sort.
let pageSortedCount = 0;
// Show the note only after the stored display setting has been read.
let hideKnownFurigana = false;
let pageShowAll = false;
// A word save invalidates older reads; notices share one refresh and one pending slot.
let pageLoadSequence = 0;
let pageRefreshRunning = false;
let pageRefreshPending = false;
let pendingSaves = 0;
let pageRenderSignature = null;
let pageRenderedNonEmpty = false;
/** Count uses of a counter (2024年 にせんにじゅうよねん) in its group. */
function addCounterExample(word, raw, occurrences) {
  if (!word.examples) word.examples = new Map();
  const surface = String(raw.surface || '');
  if (!surface) return;
  const example = word.examples.get(surface);
  if (example) example.count += occurrences;
  else word.examples.set(surface, { surface, reading: String(raw.surfaceReading || raw.reading || ''), count: occurrences });
}

/** The most frequent uses of a counter, first-seen breaking ties. */
export function counterExamples(word, limit = 3) {
  if (!word?.examples) return [];
  return Array.from(word.examples.values()).sort((a, b) => b.count - a.count).slice(0, limit);
}

/**
 * Unique kanji words on the page, without particles, in first-seen order (like the website).
 * Numbers with the same counter (2024年, 1998年) are one 〜年 word.
 */
export function collectPageWords(rawWords) {
  const rules = wordRules();
  const byId = new Map();
  if (!rules) return [];
  (Array.isArray(rawWords) ? rawWords : []).forEach((raw) => {
    if (String(raw?.pos || '').split(',')[0].trim() === 'Particle') return;
    const isCounter = Boolean(raw.counter && raw.counterReading);
    const identity = rules.identityForWordInfo({
      surface: raw.surface,
      dictForm: raw.word,
      lookupReading: raw.lookupReading,
      reading: raw.reading,
      pos: raw.pos,
      counter: raw.counter,
      counterReading: raw.counterReading,
    });
    if (!identity) return;
    const occurrences = Math.max(1, Number(raw.frequency) || 1);
    let word = byId.get(identity.id);
    if (word) {
      word.occurrences += occurrences;
      // A counter row takes its easiest level, the counter's own.
      if (isCounter) word.level = Math.max(word.level, rules.levelOf(raw.jlpt));
    } else {
      word = {
        ...identity,
        level: rules.levelOf(raw.jlpt),
        jlpt: String(raw.jlpt || ''),
        band: String(raw.band ?? ''),
        pos: String(raw.pos || '').split(',')[0].trim(),
        surface: raw.surface || identity.word,
        snippet: String(raw.snippet || ''),
        occurrences,
        examples: null,
      };
      byId.set(identity.id, word);
    }
    if (isCounter) addCounterExample(word, raw, occurrences);
  });
  return Array.from(byId.values());
}

/** Every word that counts toward how much of the page the reader knows, kana words too, with its uses. */
export function coverageWordsOf(rawWords) {
  const rules = wordRules();
  const byId = new Map();
  if (!rules) return [];
  (Array.isArray(rawWords) ? rawWords : []).forEach((raw) => {
    if (NOT_COVERAGE_WORDS.has(String(raw?.pos || '').split(',')[0].trim())) return;
    const surface = String(raw.surface || raw.word || '');
    if (!surface) return;
    const kana = !KANJI_RE.test(surface);
    const identity = kana ? null : rules.identityForWordInfo({
      surface: raw.surface,
      dictForm: raw.word,
      lookupReading: raw.lookupReading,
      reading: raw.reading,
      counter: raw.counter,
      counterReading: raw.counterReading,
    });
    if (!kana && !identity) return;
    const id = kana ? `kana\u0000${surface}` : identity.id;
    const occurrences = Math.max(1, Number(raw.frequency) || 1);
    const word = byId.get(id);
    if (word) word.occurrences += occurrences;
    else byId.set(id, { id, kana, jlpt: String(raw.jlpt || ''), band: String(raw.band ?? ''), occurrences });
  });
  return Array.from(byId.values());
}

function vocabModel() {
  return globalThis.TsukeruVocab || null;
}

/** How much of the page the reader knows (Known words, and the estimate for unmarked ones), or null. */
export function pageKnownShare(words, states, estimate) {
  const Vocab = vocabModel();
  if (!Vocab || !estimate?.ready || !Number.isFinite(estimate.ability)) return null;
  const pct = Vocab.textCoverage(
    words.map((word) => ({ ...word, state: word.kana ? null : states[word.id] || null })),
    estimate.ability,
    estimate.level || null
  );
  return pct === null ? null : { pct, label: Vocab.difficultyLabel(pct) };
}

/**
 * The state a page word shows: the reader's own mark, else known when their
 * chosen level vouches for it (all N5 words for an N3 reader).
 */
export function shownPageState(word, states, estimate) {
  const marked = states[word.id];
  if (marked) return marked;
  const Vocab = vocabModel();
  if (!Vocab || !estimate?.level) return null;
  return Vocab.assumedKnown({ band: word.examples ? null : word.band, jlpt: word.level }, estimate.level) ? 'known' : null;
}

/** 'known', 'learning', 'new' or '' (word-rules' wordStanding) for a listed word. */
function standingOf(word, states, estimate) {
  return wordRules().wordStanding(
    { surface: word.word, jlpt: String(word.level || ''), band: word.examples ? '' : word.band },
    states?.[word.id] || null,
    estimate
  );
}

/** Unmarked words on the page the reader very probably knows, most likely first; not those their level vouches for. */
export function probablyKnownWords(words, states, estimate) {
  const Vocab = vocabModel();
  if (!Vocab || !estimate?.ready || !Number.isFinite(estimate.ability)) return [];
  return words
    .filter((word) => !states[word.id] && !Vocab.assumedKnown(word, estimate.level || null))
    .map((word) => ({ word, chance: Vocab.wordChance(word, estimate.ability) }))
    .filter((item) => item.chance !== null && item.chance >= Vocab.PROBABLY_KNOWN)
    .sort((a, b) => b.chance - a.chance)
    .map((item) => item.word);
}

/**
 * Level counts, shown states (shownPageState), how much of the text
 * (counting repeats) the reader knows, and the Known words they marked.
 */
export function summarizePageWords(words, states, estimate = null) {
  const byLevel = new Map(PAGE_LEVEL_ORDER.map((level) => [level, 0]));
  let learning = 0;
  let known = 0;
  let markedKnown = 0;
  let occurrences = 0;
  let knownOccurrences = 0;
  words.forEach((word) => {
    byLevel.set(word.level, (byLevel.get(word.level) || 0) + 1);
    const state = shownPageState(word, states, estimate);
    occurrences += word.occurrences;
    if (state === 'learning') learning += 1;
    // Known by their mark, their level, or the estimate behind "You know N%".
    else if (state === 'known' || standingOf(word, states, estimate) === 'known') {
      known += 1;
      knownOccurrences += word.occurrences;
      if (states[word.id] === 'known') markedKnown += 1;
    }
  });
  const coverage = occurrences ? Math.floor((knownOccurrences / occurrences) * 100) : 0;
  return { byLevel, learning, known, markedKnown, fresh: words.length - learning - known, coverage };
}

// Each listed word's group, kept while the popup is open: marking a word must not move it from under the pointer.
const pageGroupOf = new Map();

/** 'new', 'learning' or 'known', counted as summarizePageWords counts them. */
function pageGroup(word) {
  if (!pageGroupOf.has(word.id)) {
    const state = shownPageState(word, pageStates, pageEstimate);
    pageGroupOf.set(word.id, state === 'learning' ? 'learning'
      : state === 'known' || standingOf(word, pageStates, pageEstimate) === 'known' ? 'known' : 'new');
  }
  return pageGroupOf.get(word.id);
}

function pageGroupLabel(group) {
  if (group === 'learning') return t('state_learning', undefined, 'Learning');
  if (group === 'known') return t('state_known', undefined, 'Known');
  return t('page_group_new', undefined, 'New to you');
}

function levelLabel(level) {
  return level ? `N${level}` : t('level_no_jlpt', undefined, 'No JLPT level');
}

/** The JLPT colour bar: one segment per level, as wide as its share of the words. */
function renderPageMeter(byLevel, meter = document.getElementById('pageProfileMeter'), total = pageWords.length) {
  if (!meter) return;
  const levels = PAGE_LEVEL_ORDER.filter((level) => byLevel.get(level) > 0);
  meter.replaceChildren(...levels.map((level) => {
    const segment = document.createElement('span');
    segment.className = 'result-profile-segment';
    segment.dataset.jlpt = String(level);
    segment.style.flexGrow = String(byLevel.get(level));
    segment.title = `${levelLabel(level)} · ${byLevel.get(level)}`;
    return segment;
  }));
  meter.setAttribute('aria-label', levels
    .map((level) => `${levelLabel(level)} ${Math.round((byLevel.get(level) / Math.max(1, total)) * 100)}%`)
    .join(', '));
}

function renderPageSummary(summary) {
  const target = document.getElementById('pageProfileSummary');
  if (target) {
    const parts = [pageWords.length === 1
      ? t('profile_words_one', undefined, '1 word')
      : t('profile_words_many', [String(pageWords.length)], `${pageWords.length} words`)];
    if (summary.fresh) parts.push(t('profile_new', [String(summary.fresh)], `${summary.fresh} new`));
    if (summary.learning) parts.push(t('profile_learning', [String(summary.learning)], `${summary.learning} learning`));
    if (summary.known) parts.push(t('profile_known', [String(summary.known)], `${summary.known} known`));
    target.textContent = parts.join(' · ');
  }
  const coverage = document.getElementById('pageProfileCoverage');
  if (coverage) {
    const share = pageKnownShare(pageCoverageWords, pageStates, pageEstimate);
    coverage.hidden = !share;
    coverage.replaceChildren();
    if (share) {
      coverage.dataset.difficulty = share.label;
      coverage.title = t('profile_coverage_estimate_title', undefined, 'Of the words on this page, counting repeats: your Known words, and an estimate for the words you have not marked');
      const label = {
        comfortable: t('difficulty_comfortable', undefined, 'Comfortable'),
        stretch: t('page_fit_stretch', undefined, 'A good challenge'),
        hard: t('difficulty_hard', undefined, 'Hard'),
      }[share.label];
      coverage.append(
        textSpan('result-profile-share', t('profile_coverage', [String(share.pct)], `You know ${share.pct}% of this page`)),
        textSpan('result-profile-difficulty', label)
      );
    }
  }
  renderProbable();
  const hint = document.getElementById('pageWordsHint');
  if (hint) hint.hidden = Object.keys(pageStates).length >= HINT_UNTIL_WORDS;
  const note = document.getElementById('pageWordsKnownNote');
  if (note) {
    // Only words the reader marked Known have their furigana hidden on the page.
    const hidden = hideKnownFurigana && summary.markedKnown > 0;
    note.hidden = !hidden;
    note.textContent = hidden
      ? t('known_readings_hidden', [String(summary.markedKnown)], `Furigana hidden for ${summary.markedKnown} known words`)
      : '';
  }
}

async function setPageWordState(word, state) {
  pendingSaves += 1;
  pageLoadSequence += 1;
  // An invalidated refresh may have found new words: read again after all saves finish.
  pageRefreshPending = true;
  try {
    const rules = wordRules();
    const response = await sendWords({
      action: 'wordsSetState',
      word: word.word,
      reading: word.reading,
      state,
      sentence: rules ? rules.fitSentence(word.snippet, word.surface) : '',
      level: word.level,
      pos: word.pos,
    });
    if (!response?.success || !response.record) return;
    pageStates[word.id] = response.record.state;
    renderPage();
  } finally {
    pendingSaves -= 1;
    if (!pendingSaves && pageRefreshPending) requestPageWordsRefresh();
  }
}

function pageStateButton(row, state, label) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'result-word-state';
  button.dataset.state = state;
  button.textContent = label;
  const word = pageWords.find((item) => item.id === row.dataset.wordId);
  button.setAttribute('aria-pressed', word && shownPageState(word, pageStates, pageEstimate) === state ? 'true' : 'false');
  button.addEventListener('click', () => {
    if (button.getAttribute('aria-pressed') === 'true') return;
    const word = pageWords.find((item) => item.id === row.dataset.wordId);
    if (word) setPageWordState(word, state);
  });
  return button;
}

/** Open the dictionary popup on the word in the page, then get out of its way. */
async function openWordOnPage(word) {
  try {
    const tab = await getActiveTab();
    if (!tab?.id || !isSupportedPageTab(tab.url)) return;
    const pair = { word: word.word, reading: word.reading };
    const opened = await chrome.tabs.sendMessage(tab.id, { action: 'openWordTooltip', ...pair });
    if (opened?.found) {
      globalThis.close();
      return;
    }
    await chrome.tabs.sendMessage(tab.id, { action: 'scrollToWord', ...pair });
  } catch (err) {
    console.warn('Tsukeru: could not open the word', err?.message);
  }
}

function buildPageRow(word) {
  const row = document.createElement('li');
  row.className = 'result-word-row';
  row.dataset.wordId = word.id;
  row.dataset.state = shownPageState(word, pageStates, pageEstimate) || 'new';
  const term = document.createElement('button');
  term.type = 'button';
  term.className = 'result-word-jump';
  term.title = t('content_show_meaning', undefined, 'Show meaning');
  // 〜年 is the usual way to write a counter in dictionaries and textbooks.
  const label = word.examples ? `〜${word.word}` : word.word;
  // A kana-only word's reading is the word itself.
  const reading = textSpan('result-word-reading', word.reading === word.word ? '' : word.reading, 'ja');
  const examples = counterExamples(word)
    .map((example) => (example.reading ? `${example.surface} ${example.reading}` : example.surface))
    .join(' · ');
  if (examples) reading.append(textSpan('result-word-examples', examples, 'ja'));
  term.append(textSpan('result-word-term', label, 'ja'), reading);
  term.addEventListener('click', () => {
    const currentWord = pageWords.find((item) => item.id === row.dataset.wordId);
    if (currentWord) openWordOnPage(currentWord);
  });
  const controls = document.createElement('span');
  controls.className = 'result-word-states';
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', t('word_state_for', [label], `Status of ${label}`));
  controls.append(
    pageStateButton(row, 'learning', t('state_learning', undefined, 'Learning')),
    pageStateButton(row, 'known', t('state_known', undefined, 'Known'))
  );
  row.append(term, ...(word.level ? [levelTag(word.level)] : []), controls);
  return row;
}

function renderProbable() {
  const target = document.getElementById('pageWordsProbable');
  if (!target) return;
  const words = probablyKnownWords(pageWords, pageStates, pageEstimate);
  const offer = words.length >= PROBABLE_MIN;
  target.hidden = pageSorting || (!offer && !pageSortedCount);
  const sort = document.getElementById('pageWordsSort');
  if (sort) sort.hidden = !offer;
  const text = document.getElementById('pageWordsProbableText');
  if (text) {
    const parts = [];
    if (pageSortedCount) parts.push(t('sorted_known', [String(pageSortedCount)], `${pageSortedCount} marked as known`));
    if (offer) parts.push(t('probable_many', [String(words.length)], `You probably know ${words.length} of these words.`));
    text.textContent = parts.join(' · ');
  }
}

function updateSorterActions() {
  const done = document.getElementById('pageWordsSortDone');
  if (done) {
    done.disabled = pagePicked.size === 0;
    done.textContent = pagePicked.size
      ? t('sort_done', [String(pagePicked.size)], `Mark ${pagePicked.size} as known`)
      : t('sort_done_none', undefined, 'Mark as known');
  }
  const all = document.getElementById('pageWordsSelectAll');
  if (all) all.hidden = pagePicked.size === pageSortList.length;
}

function sortChip(word) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'page-sort-word';
  button.setAttribute('aria-pressed', pagePicked.has(word.id) ? 'true' : 'false');
  const term = textSpan('page-sort-word-term', word.word);
  term.lang = 'ja';
  const reading = textSpan('page-sort-word-reading', word.reading === word.word ? '' : word.reading);
  reading.lang = 'ja';
  button.append(term, reading);
  button.addEventListener('click', () => {
    const on = !pagePicked.has(word.id);
    if (on) pagePicked.add(word.id);
    else pagePicked.delete(word.id);
    button.setAttribute('aria-pressed', on ? 'true' : 'false');
    updateSorterActions();
  });
  return button;
}

function renderSorter() {
  const slip = document.getElementById('pageWordsSlip');
  if (slip) {
    if (pageSorting) slip.dataset.sorting = 'true';
    else delete slip.dataset.sorting;
  }
  const sorter = document.getElementById('pageWordsSorter');
  if (!sorter) return;
  sorter.hidden = !pageSorting;
  if (!pageSorting) return;
  const title = document.getElementById('pageWordsSorterTitle');
  if (title) title.textContent = t('sort_title', [String(pageSortList.length)], `You probably know these ${pageSortList.length} words`);
  pageChips = pageSortList.map(sortChip);
  document.getElementById('pageWordsSorterWords')?.replaceChildren(...pageChips);
  updateSorterActions();
}

function openSorter() {
  pageSorting = true;
  pageSortedCount = 0;
  pageSortList = probablyKnownWords(pageWords, pageStates, pageEstimate);
  pagePicked = new Set();
  pageRenderSignature = null;
  renderPage();
  pageChips[0]?.focus();
}

function closeSorter() {
  pageSorting = false;
  pageSortList = [];
  pagePicked = new Set();
  pageChips = [];
  pageRenderSignature = null;
  renderPage();
}

function selectAllSorted() {
  pagePicked = new Set(pageSortList.map((word) => word.id));
  pageChips.forEach((chip) => chip.setAttribute('aria-pressed', 'true'));
  updateSorterActions();
  document.getElementById('pageWordsSortDone')?.focus();
}

/** Mark the tapped words Known, one save at a time; untapped ones stay unmarked. */
async function finishSort() {
  const words = pageSortList.filter((word) => pagePicked.has(word.id));
  if (!words.length) return;
  pageSortedCount = words.length;
  words.forEach((word) => pageGroupOf.set(word.id, 'known'));
  closeSorter();
  for (const word of words) {
    // eslint-disable-next-line no-await-in-loop
    await setPageWordState(word, 'known');
  }
  pageRenderSignature = null;
  renderPage();
}

function renderPageGroups() {
  const container = document.getElementById('pageWordsGroups');
  if (!container) return;
  let remaining = pageShowAll ? Infinity : PAGE_INITIAL_ROWS;
  const groups = [];
  renderSorter();
  // What is new comes first, the easiest words leading each group.
  const ordered = PAGE_LEVEL_ORDER.flatMap((level) => pageWords.filter((word) => word.level === level));
  PAGE_GROUPS.forEach((name) => {
    if (remaining <= 0 || pageSorting) return;
    const members = ordered.filter((word) => pageGroup(word) === name);
    if (!members.length) return;
    const group = document.createElement('section');
    group.className = 'result-words-group';
    const head = document.createElement('h3');
    head.className = 'result-words-group-head';
    head.append(textSpan('result-words-group-name', pageGroupLabel(name)), textSpan('result-words-group-count', String(members.length)));
    const list = document.createElement('ul');
    list.className = 'result-words-list';
    members.slice(0, remaining).forEach((word) => list.appendChild(buildPageRow(word)));
    remaining -= members.length;
    group.append(head, list);
    groups.push(group);
  });
  container.replaceChildren(...groups);
  const more = document.getElementById('pageWordsMore');
  if (more) {
    more.hidden = pageShowAll || pageWords.length <= PAGE_INITIAL_ROWS;
    more.textContent = t('show_all_words', [String(pageWords.length)], `Show all ${pageWords.length} words`);
  }
}

function renderPage() {
  // Compare the full ordered list: even undisplayed words affect counts and coverage.
  // Snippets and POS remain fresh in pageWords without replacing unchanged rows.
  const signature = JSON.stringify([pageShowAll, hideKnownFurigana, pageSorting, pageEstimate, pageCoverageWords.length, pageWords.map((word) => [
    word.id, word.word, word.reading, word.level, word.occurrences, pageStates[word.id] || 'new',
    counterExamples(word).map((example) => [example.surface, example.reading]),
  ])]);
  if (signature === pageRenderSignature) return;
  pageRenderSignature = signature;
  const has = pageWords.length > 0;
  const wasNonEmpty = pageRenderedNonEmpty;
  pageRenderedNonEmpty = has;
  const profile = document.getElementById('pageProfile');
  const slip = document.getElementById('pageWordsSlip');
  const empty = document.getElementById('pageWordsEmpty');
  if (profile) profile.hidden = !has;
  if (slip) slip.hidden = !has;
  if (empty) empty.hidden = has;
  if (!has) {
    pageGroupOf.clear();
    document.getElementById('pageWordsGroups')?.replaceChildren();
    return;
  }
  const summary = summarizePageWords(pageWords, pageStates, pageEstimate);
  renderPageMeter(summary.byLevel);
  renderPageSummary(summary);
  renderPageGroups();
  if (!wasNonEmpty) revealPageRows();
}

/** One refresh at a time, with one follow-up for notices received while loading or saving. */
export async function requestPageWordsRefresh() {
  pageRefreshPending = true;
  if (pageRefreshRunning || pendingSaves) return;
  pageRefreshPending = false;
  pageRefreshRunning = true;
  try {
    await loadPageWords();
  } catch (error) {
    console.warn('Tsukeru: could not refresh page words', error?.message);
  } finally {
    pageRefreshRunning = false;
    if (pageRefreshPending && !pendingSaves) requestPageWordsRefresh();
  }
}

// Words in this video: counts for everyone; a Supporter's list joins the page's words.
const VIDEO_WORDS_POLLS = 12;
const VIDEO_WORDS_POLL_MS = 2500;
let videoWordsPolls = 0;
let videoWordsTimer = 0;
let videoWordsPromptNoted = false;

function renderVideoWords(video, words, states) {
  const slip = document.getElementById('videoWordsSlip');
  if (!slip) return;
  slip.hidden = !video?.available;
  if (slip.hidden) return;
  const fresh = words.filter((word) => standingOf(word, states, pageEstimate) === 'new');
  const coverage = Math.max(0, Math.min(1, Number(video.coverage) || 0));
  const summary = t('video_words_counts', [String(words.length), String(fresh.length)], `${words.length} words, ${fresh.length} new to you`);
  document.getElementById('videoWordsSummary').textContent = coverage < 1
    ? `${summary} ${t('video_words_partial', [String(Math.round(coverage * 100))], `(${Math.round(coverage * 100)}% of the video so far)`)}`
    : summary;
  const byLevel = new Map();
  for (const word of words) byLevel.set(word.level, (byLevel.get(word.level) || 0) + 1);
  // The same JLPT colour bar as the page's.
  const meter = document.getElementById('videoWordsMeter');
  if (meter) {
    meter.hidden = !words.length;
    renderPageMeter(byLevel, meter, words.length);
  }
  const supporter = video.supporter === true;
  document.getElementById('videoWordsNote').textContent = supporter
    ? t('video_words_in_list', undefined, 'They are in Words in this text below, with the page\'s words.')
    : plusOffered()
      ? t('video_words_plus', undefined, 'Tsukeru Plus adds every new word from the video to My Words or Anki in one press.')
      : t('video_words_supporter', undefined, 'Supporters see every new word from the video and can sort them into My Words.');
  const upgrade = document.getElementById('videoWordsUpgrade');
  upgrade.hidden = supporter;
  const offer = planLink('extension_video_words');
  upgrade.href = offer.href;
  upgrade.textContent = offer.label;
  if (!supporter && !videoWordsPromptNoted) {
    videoWordsPromptNoted = true;
    Promise.resolve(chrome.runtime.sendMessage({ action: 'promptViewed', placement: 'extension_video_words' })).catch(() => {});
  }
}

/** While the video's subtitles are still being read, ask again a few times. */
function pollVideoWords(video) {
  if (videoWordsTimer) clearTimeout(videoWordsTimer);
  if (!video?.available || Number(video.coverage) >= 1 || videoWordsPolls >= VIDEO_WORDS_POLLS) return;
  videoWordsPolls += 1;
  videoWordsTimer = setTimeout(() => {
    if (document.getElementById('page-tab')?.classList.contains('active')) loadPageWords();
  }, VIDEO_WORDS_POLL_MS);
}

async function loadPageWords() {
  const sequence = ++pageLoadSequence;
  const display = await chrome.storage.sync.get({ hideKnownFurigana: DEFAULT_SETTINGS.hideKnownFurigana });
  if (sequence !== pageLoadSequence) return;
  let rawWords = [];
  let video = null;
  const tab = await getActiveTab();
  if (sequence !== pageLoadSequence) return;
  if (tab?.id && isSupportedPageTab(tab.url)) {
    try {
      const response = await chrome.tabs.sendMessage(tab.id, { action: 'getPageWords' });
      rawWords = Array.isArray(response?.words) ? response.words : [];
      video = await chrome.tabs.sendMessage(tab.id, { action: 'getVideoWords' }).catch(() => null);
    } catch (_) {
      // No content script on this page yet: nothing to list.
    }
  }
  if (sequence !== pageLoadSequence) return;
  const videoRaw = video?.available && Array.isArray(video.words) ? video.words : [];
  const videoWords = collectPageWords(videoRaw);
  // A Supporter's video words are listed with the page's, so they can be sorted into My Words.
  const words = collectPageWords(video?.supporter === true ? rawWords.concat(videoRaw) : rawWords);
  const states = words.length || videoWords.length ? await sendWords({ action: 'wordsGetStates' }) : null;
  const estimate = words.length || videoWords.length ? await sendWords({ action: 'vocabGet' }) : null;
  if (sequence !== pageLoadSequence) return;
  hideKnownFurigana = display.hideKnownFurigana !== false;
  const levelBefore = `${pageEstimate?.ready}${pageEstimate?.level}`;
  pageEstimate = estimate?.success
    ? { ready: estimate.ready === true, ability: Number(estimate.ability), level: typeof estimate.level === 'string' ? estimate.level : null }
    : null;
  // A level just chosen changes which words are new.
  if (levelBefore !== `${pageEstimate?.ready}${pageEstimate?.level}`) pageGroupOf.clear();
  pageCoverageWords = coverageWordsOf(rawWords);
  pageStates = states?.success && states.states ? states.states : {};
  // Kana-only words are listed once the reader has them in My Words, as on EZFurigana.
  pageWords = words.filter((word) => !wordRules().kanaOnlyWord(word.word) || pageStates[word.id]);
  renderVideoWords(video, videoWords.filter((word) => !wordRules().kanaOnlyWord(word.word) || pageStates[word.id]), pageStates);
  pollVideoWords(video);
  renderPage();
}

/** Animate only empty-to-nonempty listings, including the first listing after Clear. */
function revealPageRows() {
  const rows = document.getElementById('pageWordsGroups')?.querySelectorAll('.result-word-row') || [];
  Array.from(rows).slice(0, 10).forEach((row, index) => {
    row.style.animationDelay = `${index * 20}ms`;
    row.classList.add('is-entering');
  });
}

/** Re-list the page when its content script reports applied or cleared furigana. */
function followPageChanges() {
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (message?.action !== 'pageWordsChanged' || !sender?.tab?.id) return;
    if (!document.getElementById('page-tab')?.classList.contains('active')) return;
    getActiveTab().then((tab) => {
      if (tab?.id === sender.tab.id) requestPageWordsRefresh();
    }).catch(() => {});
  });
}

export async function initPageTab() {
  const toggle = document.getElementById('studyModeToggle');
  if (toggle) {
    const { studyMode } = await chrome.storage.sync.get({ studyMode: DEFAULT_SETTINGS.studyMode });
    toggle.checked = studyMode === true;
    toggle.addEventListener('change', async () => {
      await chrome.storage.sync.set({ studyMode: toggle.checked });
      await sendWordDisplaySettings();
    });
  }
  document.getElementById('pageWordsMore')?.addEventListener('click', () => {
    pageShowAll = true;
    renderPage();
  });
  document.getElementById('pageWordsSort')?.addEventListener('click', openSorter);
  document.getElementById('pageWordsSelectAll')?.addEventListener('click', selectAllSorted);
  document.getElementById('pageWordsSortDone')?.addEventListener('click', () => {
    finishSort().catch((error) => console.warn('Tsukeru: could not mark the words', error?.message));
  });
  document.getElementById('pageWordsSortCancel')?.addEventListener('click', () => {
    closeSorter();
    const sort = document.getElementById('pageWordsSort');
    if (sort && !sort.hidden) sort.focus();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || !changes.hideKnownFurigana) return;
    hideKnownFurigana = changes.hideKnownFurigana.newValue !== false;
    renderPageSummary(summarizePageWords(pageWords, pageStates, pageEstimate));
  });
  followPageChanges();
}
