/*
Module: word-rules
Purpose: Hold the My Words rules shared by the background store, content scripts, and popup: word identity (kana-only words of two or more kana count as content words, with the word as their reading), Learning/Known/hidden/removal changes, "Review first" picks (at most 20), easy words that are added only on a lookup on a later day, review counts, the popup's own reviews (which words a session asks, and the schedule after each answer, as on EZFurigana), migration of the retired saved-word list, and the merge rules for syncing with EZFurigana.

Inputs:
- Word, reading, sentence, JLPT level, and state values from page lookups and popup actions.
- An in-memory word store (at most 5,000 learning and 20,000 known or ignored words, as on EZFurigana), retired `vocabulary` entries, and record snapshots from the EZFurigana page with the local day of its last finished review session and its daily goal.
- Caller-supplied times in milliseconds, and a random source for spreading due dates.

Outputs:
- `globalThis.TsukeruWords`: identity helpers, store mutations, summaries, the toolbar badge count, and sync payloads.
- Dirty-key sets on the store that tell the caller which records, removals, and metadata to persist (metadata includes the held words looked up once, easy or unlisted: at most 300 word ids with the local day; the review session under way; and answers and finished sessions per day for two weeks).

Side Effects:
- None outside the store object passed in; storage and messaging belong to the callers.

Failure Modes:
- Invalid words (no kanji and not a kana-only word of two or more kana, empty, or too long), states, and snapshot rows are ignored rather than stored.

Security Notes:
- Records keep only a word, its reading, its state, schedule times, a short definition, at most three short plain-text sentences (never one that is only the word) with the readings their words were given (checked [start, length, kana reading, word id] spans), and at most one bounded plain-text sentence explanation a Supporter asked for; no URLs or page markup.
- The rules match EZFurigana's word records so both sides agree on identity and on which change wins.
*/
(function attachWordRules(root) {
  const KANJI_RE = /[㐀-䶿一-鿿豈-﫿々]/;
  // A word written only in kana, as on EZFurigana (static/js/word-progress.js).
  const KANA_WORD_RE = /^[ぁ-ゖゝゞァ-ヺーヽヾ]+$/;
  const MIN_KANA_WORD_LENGTH = 2;
  // Parts of speech (a page word's data-pos) a kana-only word is tracked for:
  // content words, never particles, auxiliary verbs, affixes, numbers or symbols.
  const KANA_WORD_POS = new Set([
    'Noun', 'Pronoun', 'Verb', 'Adjective', 'Na-adj', 'Adverb', 'Adnominal', 'Conjunction', 'Interjection',
    'Onomatopoeia', 'Keigo', 'Compound', 'Proverb',
  ]);
  const STATES = new Set(['learning', 'known', 'ignored']);
  const MAX_FIELD_LENGTH = 100;
  const MAX_SENTENCES = 3;
  const MAX_SENTENCE_LENGTH = 120;
  const MAX_DEFINITION_LENGTH = 160;
  // The website's limits (static/js/word-progress.js): learning words, and
  // known or ignored words, kept apart so a long Known list never pushes out
  // new lookups.
  const MAX_LEARNING_RECORDS = 5000;
  const MAX_KEPT_RECORDS = 20000;
  const MAX_RECORDS = MAX_LEARNING_RECORDS + MAX_KEPT_RECORDS;
  const DAY_MS = 24 * 60 * 60 * 1000;
  // Imported saved words fall due this many a day, like the website.
  const IMPORT_DUE_PER_DAY = 20;
  // Words in one EZFurigana review session (REVIEW_SESSION_WORDS in its word-progress.js).
  const SESSION_WORDS = 7;
  // The review schedule, as in EZFurigana's word-progress.js: days until the next
  // review after each right answer, a miss moves a word back LAPSE_STEPS and asks
  // again after RETRY_MS, and longer intervals are spread by up to FUZZ.
  const INTERVAL_DAYS = [0, 1, 3, 7, 16];
  const LAST_STEP = INTERVAL_DAYS.length - 1;
  const LAPSE_STEPS = 2;
  const RETRY_MS = 10 * 60 * 1000;
  const FUZZ_FROM_DAYS = 3;
  const FUZZ = 0.1;
  // New words: at most the daily goal start each day (EZFurigana sends the reader's),
  // and at most NEW_PER_SESSION join a session with enough due words to fill it.
  const DAILY_GOALS = [5, 10, 20];
  const DAILY_GOAL = 10;
  const NEW_PER_SESSION = 3;
  // At most this many "Review first" words go ahead of the others in a session.
  const REVIEW_FIRST_PER_SESSION = 3;
  // A missed word comes back in its session at most this many times.
  const MAX_RETRIES = 2;
  const REVIEW_LOG_DAYS = 14;
  // "Review first": at most this many Learning words at once, as on EZFurigana.
  const REVIEW_FIRST_MAX = 20;
  // Held words (easy or unlisted) looked up once: at most this many ids with that day, in the store's metadata.
  const MAX_EASY_LOOKUPS = 300;
  const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

  function normalize(value) {
    return String(value == null ? '' : value).trim().normalize('NFC');
  }

  function charLength(value) {
    return Array.from(value).length;
  }

  function recordId(word, reading) {
    return `${word}\u0000${reading}`;
  }

  /** Whether a word is written only in kana and long enough to track (not ね or よ). */
  function kanaOnlyWord(word) {
    const text = normalize(word);
    return KANA_WORD_RE.test(text) && charLength(text) >= MIN_KANA_WORD_LENGTH;
  }

  /** Whether a kana-only page word with this part of speech is a word to track. */
  function kanaWordPos(pos) {
    return KANA_WORD_POS.has(String(pos || '').split(',')[0].trim());
  }

  /**
   * The {id, word, reading} identity of a pair, or null when it cannot be
   * tracked. A kana-only word's reading is the word itself.
   */
  function identityForPair(word, reading) {
    const normalizedWord = normalize(word);
    const normalizedReading = kanaOnlyWord(normalizedWord) ? normalizedWord : normalize(reading);
    if (!normalizedWord || !normalizedReading) return null;
    if (!KANJI_RE.test(normalizedWord) && !kanaOnlyWord(normalizedWord)) return null;
    if (charLength(normalizedWord) > MAX_FIELD_LENGTH || charLength(normalizedReading) > MAX_FIELD_LENGTH) return null;
    return { id: recordId(normalizedWord, normalizedReading), word: normalizedWord, reading: normalizedReading };
  }

  /**
   * Identity of an analysed page word: its dictionary form and lookup
   * reading. A unit written in kana is tracked only as a content word
   * (`info.pos`), as on the website. A number +
   * counter unit (2024年, 3本) is its counter (年 ねん), so every number with
   * that counter is one word, as on the website.
   */
  function identityForWordInfo(info) {
    if (!info) return null;
    const surface = normalize(info.surface);
    if (surface && !KANJI_RE.test(surface) && !kanaWordPos(info.pos)) return null;
    if (info.counter && info.counterReading) return identityForPair(info.counter, info.counterReading);
    return identityForPair(info.dictForm || info.word || info.surface, info.lookupReading || info.reading);
  }

  /**
   * What an unsorted word is to this reader: their own mark first, then the
   * chosen level and the vocabulary estimate (`vocabGet`). 'known', 'learning'
   * or 'new'; '' when nothing says (an ignored word, or one without a level or
   * frequency, mostly names). Kana words outside the JLPT lists are
   * interjections and basic forms, so they are never new.
   */
  function wordStanding({ surface = '', jlpt = '', band = '' }, state = null, estimate = null) {
    if (state === 'known' || state === 'learning') return state;
    if (state === 'ignored') return '';
    const kana = !KANJI_RE.test(surface);
    if (kana && !levelOf(jlpt)) return 'known';
    const Vocab = root.TsukeruVocab;
    if (!Vocab || !estimate?.ready || !Number.isFinite(estimate.ability)) return 'new';
    const chance = Vocab.wordChance({ band, jlpt, kana }, estimate.ability, estimate.level || null);
    if (chance === null) return '';
    return chance >= Vocab.PROBABLY_KNOWN ? 'known' : 'new';
  }

  /**
   * Why a clicked word that is not in My Words is not added at once, or ''.
   * A click mostly means the reader did not know the word, so only clear cases
   * wait: 'noEntry' (`entry` false: nothing to learn from), 'unlisted' (no
   * JLPT level and no frequency: mostly names) and 'easy'
   * (the chosen level or the vocabulary estimate counts it as known). Unlike
   * wordStanding, a kana word is judged by its frequency like any other.
   */
  function lookupHold({ jlpt = '', band = '', entry = true }, estimate = null) {
    if (entry === false) return 'noEntry';
    const listed = levelOf(jlpt) > 0;
    if (!listed && !/^\d+$/.test(String(band ?? ''))) return 'unlisted';
    const Vocab = root.TsukeruVocab;
    if (!Vocab || !estimate?.ready || !Number.isFinite(estimate.ability)) return '';
    const chance = Vocab.wordChance({ band, jlpt }, estimate.ability, estimate.level || null);
    return chance !== null && chance >= Vocab.PROBABLY_KNOWN ? 'easy' : '';
  }

  function levelOf(value) {
    const level = Number.parseInt(value, 10);
    return level >= 1 && level <= 5 ? level : 0;
  }

  function timeOf(value) {
    const time = Number(value);
    return Number.isFinite(time) && time > 0 ? Math.floor(time) : 0;
  }

  /**
   * A plain sentence of at most MAX_SENTENCE_LENGTH characters, centred on
   * the word when it has to be shortened.
   */
  function fitSentence(text, word = '') {
    const sentence = String(text || '').replace(/\s+/g, ' ').trim();
    const chars = Array.from(sentence);
    if (chars.length <= MAX_SENTENCE_LENGTH) return sentence;
    const index = word ? sentence.indexOf(word) : -1;
    const center = index >= 0 ? charLength(sentence.slice(0, index)) + Math.floor(charLength(word) / 2) : 0;
    const room = MAX_SENTENCE_LENGTH - 2;
    const begin = Math.max(0, Math.min(center - Math.floor(room / 2), chars.length - room));
    const end = begin + room;
    return `${begin > 0 ? '…' : ''}${chars.slice(begin, end).join('').trim()}${end < chars.length ? '…' : ''}`;
  }

  const SENTENCE_ENDS = new Set(['。', '！', '？', '!', '?', '\n']);
  const SENTENCE_CLOSERS = new Set(['」', '』', '）', ')', '】', '〉', '》', '”', '’', '"']);

  /** Where the sentence holding text[start, end) begins and stops in `text`. */
  function sentenceRange(value, start, end) {
    const from = Math.max(0, Math.min(Number(start) || 0, value.length));
    const to = Math.max(from, Math.min(Number(end) || from, value.length));
    let begin = from;
    while (begin > 0 && !SENTENCE_ENDS.has(value[begin - 1])) begin -= 1;
    while (begin < from && (SENTENCE_CLOSERS.has(value[begin]) || /\s/.test(value[begin]))) begin += 1;
    let stop = to;
    while (stop < value.length && !SENTENCE_ENDS.has(value[stop])) stop += 1;
    if (stop < value.length && value[stop] !== '\n') {
      stop += 1;
      while (stop < value.length && SENTENCE_CLOSERS.has(value[stop])) stop += 1;
    }
    return { begin, stop };
  }

  /**
   * The sentence of `text` holding the characters from `start` to `end`.
   * Line breaks and 。！？!? end sentences; closing quotes stay with the
   * sentence they close. The result is fitted like any stored sentence.
   */
  function sentenceAt(text, start, end, word = '') {
    const value = String(text || '');
    const { begin, stop } = sentenceRange(value, start, end);
    return fitSentence(value.slice(begin, stop), word);
  }

  // Readings kept per sentence, as on EZFurigana: at most this many words, each this long.
  const MAX_SENTENCE_READINGS = 40;
  const MAX_READING_LENGTH = 24;
  const KANA_READING_RE = /^[ぁ-ゖァ-ヺー]+$/;

  function toHiragana(text) {
    return String(text || '').normalize('NFKC')
      .replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60));
  }

  /**
   * Where one word's reading goes in its sentence: over its kanji only
   * (食べる -> 食 た), as [start, length, reading, word id], or null when it
   * has no kanji or no kana reading. Same rule as EZFurigana's word-progress.js.
   */
  function readingSpan(surface, reading, at, id = '') {
    if (!KANJI_RE.test(surface) || !KANA_READING_RE.test(reading || '')) return null;
    const written = Array.from(surface);
    const spoken = Array.from(toHiragana(reading));
    // Kana the surface and reading share at either end are not under the reading.
    let head = 0;
    while (head < written.length && head < spoken.length && !KANJI_RE.test(written[head])
      && toHiragana(written[head]) === spoken[head]) head += 1;
    let tail = 0;
    while (tail < written.length - head && tail < spoken.length - head
      && !KANJI_RE.test(written[written.length - 1 - tail])
      && toHiragana(written[written.length - 1 - tail]) === spoken[spoken.length - 1 - tail]) tail += 1;
    const base = written.slice(head, written.length - tail).join('');
    const over = spoken.slice(head, spoken.length - tail).join('');
    if (!base || !over || !KANJI_RE.test(base) || charLength(over) > MAX_READING_LENGTH) return null;
    return [at + written.slice(0, head).join('').length, base.length, over, typeof id === 'string' ? id : ''];
  }

  /**
   * Where a word's reading goes in a sentence as the page shows it, as
   * [start, length, reading]: kana (hiragana or katakana) over the kanji only,
   * romaji over the whole word. Null without kanji or a reading.
   */
  function shownReadingSpan(surface, reading, at) {
    const shown = String(reading || '').replace(/[.*]/g, '').trim();
    if (!shown || !KANJI_RE.test(surface) || KANJI_RE.test(shown)) return null;
    if (!KANA_READING_RE.test(shown)) {
      return charLength(shown) <= 2 * MAX_READING_LENGTH ? [at, surface.length, shown] : null;
    }
    const span = readingSpan(surface, shown, at);
    if (!span) return null;
    // readingSpan answers in hiragana; keep the page's own kana.
    const head = charLength(surface.slice(0, span[0] - at));
    return [span[0], span[1], Array.from(shown).slice(head, head + charLength(span[2])).join('')];
  }

  /** Calls `add(word, start)` for each of `words` ({surface}, in order) found again in `sentence`. */
  function locateWords(sentence, words, add) {
    let cursor = 0;
    words.forEach((word) => {
      const at = word.surface ? sentence.indexOf(word.surface, cursor) : -1;
      if (at < 0) return;
      cursor = at + word.surface.length;
      add(word, at);
    });
  }

  /** The readings the page shows for `words` ({surface, shown}, in order) as spans into `sentence`. */
  function shownReadings(sentence, words) {
    const spans = [];
    locateWords(String(sentence || ''), Array.isArray(words) ? words : [], (word, at) => {
      const span = spans.length < MAX_SENTENCE_READINGS ? shownReadingSpan(word.surface, word.shown, at) : null;
      if (span) spans.push(span);
    });
    return spans;
  }

  /** Valid reading spans for `sentence` (the website's checks), or none. */
  function boundedReadings(sentence, readings) {
    if (!sentence || !Array.isArray(readings)) return [];
    return readings.filter((span) => Array.isArray(span) && span.length === 4
      && Number.isInteger(span[0]) && Number.isInteger(span[1]) && span[0] >= 0 && span[1] > 0
      && span[0] + span[1] <= sentence.length && typeof span[2] === 'string'
      && KANA_READING_RE.test(span[2]) && charLength(span[2]) <= MAX_READING_LENGTH
      && typeof span[3] === 'string' && span[3].length <= 2 * MAX_FIELD_LENGTH + 1)
      .slice(0, MAX_SENTENCE_READINGS)
      .map((span) => [span[0], span[1], span[2], span[3]]);
  }

  /**
   * The sentence holding text[start, end) and the readings of the page's
   * words inside it. `words` are {from, to, reading, id} ranges in `text`,
   * in order; each is found again in the fitted sentence, whose spaces were
   * collapsed and which may be cut. `readings` are kept with a word; `shown`
   * are the page's own (`shown` in a word), for showing the sentence.
   */
  function sentenceWithReadingsAt(text, start, end, word = '', words = []) {
    const value = String(text || '');
    const { begin, stop } = sentenceRange(value, start, end);
    const sentence = fitSentence(value.slice(begin, stop), word);
    const inside = (Array.isArray(words) ? words : [])
      .filter((unit) => unit.from >= begin && unit.to <= stop)
      .map((unit) => ({ ...unit, surface: value.slice(unit.from, unit.to).replace(/\s+/g, ' ').trim() }));
    const readings = [];
    locateWords(sentence, inside, (unit, at) => {
      const span = readings.length < MAX_SENTENCE_READINGS ? readingSpan(unit.surface, unit.reading, at, unit.id) : null;
      if (span) readings.push(span);
    });
    return { sentence, readings, shown: shownReadings(sentence, inside) };
  }

  /** The record's readings for each sentence it keeps: `readings` for `sentence`, earlier ones for the rest. */
  function keepSentenceReadings(record, sentence, readings) {
    const current = record.sentenceReadings && typeof record.sentenceReadings === 'object' ? record.sentenceReadings : {};
    const kept = {};
    (record.sentences || []).forEach((text) => {
      const spans = text === sentence ? boundedReadings(text, readings) : [];
      if (spans.length) kept[text] = spans;
      else if (Array.isArray(current[text]) && current[text].length) kept[text] = current[text];
    });
    if (Object.keys(kept).length) record.sentenceReadings = kept;
    else delete record.sentenceReadings;
  }

  /** Readings from a website row for the sentences kept from it unchanged. */
  function snapshotReadings(row, sentences) {
    const given = row?.sentenceReadings && typeof row.sentenceReadings === 'object' && !Array.isArray(row.sentenceReadings)
      ? row.sentenceReadings
      : {};
    const kept = {};
    sentences.forEach((text) => {
      const spans = Object.prototype.hasOwnProperty.call(given, text) ? boundedReadings(text, given[text]) : [];
      if (spans.length) kept[text] = spans;
    });
    return kept;
  }

  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

  /** Plain text of a stored ruby sentence, without its readings. Works without a DOM. */
  function plainSentenceFromHtml(html) {
    return String(html || '')
      .replace(/<rt\b[^>]*>[\s\S]*?<\/rt>/gi, '')
      .replace(/<rp\b[^>]*>[\s\S]*?<\/rp>/gi, '')
      .replace(/<span\b[^>]*data-tsukeru-reading-only="true"[^>]*>[\s\S]*?<\/span>/gi, '')
      .replace(/<[^>]*>/g, '')
      .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (match, name) => {
        if (name[0] === '#') {
          const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
          return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
        }
        return ENTITIES[name.toLowerCase()] ?? match;
      });
  }

  /** A dictionary text without the readings in it: {暇|ひま} is 暇. */
  function withoutReadings(value) {
    return String(value || '').replace(/\{([^{}|<>\r\n]+)\|[\u3041-\u3096\u30a1-\u30fa\u30fc]+\}/g, '$1');
  }

  function boundedDefinition(value) {
    const text = withoutReadings(value).replace(/\s+/g, ' ').trim();
    const chars = Array.from(text);
    return chars.length > MAX_DEFINITION_LENGTH ? `${chars.slice(0, MAX_DEFINITION_LENGTH - 1).join('')}…` : text;
  }

  // Spaces, punctuation and symbols: all a word-only "sentence" has besides its word.
  const NOT_SENTENCE_TEXT_RE = /[\s\p{P}\p{S}]/gu;

  /**
   * Whether `sentence` is only one of `words` (猫。, 「行った」): it adds nothing
   * to the word, so it is neither kept nor offered to Play sentence or Explain.
   * Same rule as EZFurigana's word-progress.js.
   */
  function isWordOnlySentence(sentence, ...words) {
    const text = String(sentence || '').replace(NOT_SENTENCE_TEXT_RE, '');
    return Boolean(text) && words.some((word) => word && text === String(word).replace(NOT_SENTENCE_TEXT_RE, ''));
  }

  function withSentence(sentences, sentence, word = '') {
    const list = Array.isArray(sentences) ? sentences.filter(Boolean) : [];
    if (!sentence || list.includes(sentence) || isWordOnlySentence(sentence, word)) return list.slice(0, MAX_SENTENCES);
    return [sentence, ...list].slice(0, MAX_SENTENCES);
  }

  /* ---------- sentence explanations ---------- */

  // The same shape and limits as EZFurigana's word-progress.js.
  const EXPLANATION_LOCALES = new Set(['en', 'ja', 'ko', 'zh', 'zh-Hant', 'id', 'es', 'fr', 'pt-BR', 'vi']);
  const MAX_EXPLANATION_POINTS = 4;
  const MAX_EXPLANATION_TRANSLATION = 400;
  const MAX_EXPLANATION_PIECE = 80;
  const MAX_EXPLANATION_TEXT = 300;
  const MAX_EXPLANATION_NOTE = 200;

  function boundedText(value, limit) {
    if (typeof value !== 'string') return '';
    const text = value.replace(/\s+/g, ' ').trim().normalize('NFC');
    return charLength(text) <= limit ? text : '';
  }

  /**
   * A record's explanation in its stored and synced shape, or null: `{ at,
   * sentence, locale, translation, points, note }`, `at` being when it was
   * kept (ms). A removed one stays as `{ at }` with empty text, so an older
   * copy elsewhere cannot bring it back.
   */
  function cleanExplanation(value) {
    if (!value || typeof value !== 'object') return null;
    const at = Number.isInteger(value.at) && value.at > 0 ? value.at : 0;
    if (!at) return null;
    if (!value.sentence && !value.translation) {
      return { at, sentence: '', locale: '', translation: '', points: [], note: '' };
    }
    const sentence = typeof value.sentence === 'string' ? value.sentence.replace(/\s+/g, ' ').trim() : '';
    const translation = boundedText(value.translation, MAX_EXPLANATION_TRANSLATION);
    if (!sentence || charLength(sentence) > MAX_SENTENCE_LENGTH || !translation || !EXPLANATION_LOCALES.has(value.locale)) {
      return null;
    }
    const points = [];
    (Array.isArray(value.points) ? value.points : []).forEach((point) => {
      const japanese = boundedText(point && point.japanese, MAX_EXPLANATION_PIECE);
      const explanation = boundedText(point && point.explanation, MAX_EXPLANATION_TEXT);
      if (japanese && explanation && points.length < MAX_EXPLANATION_POINTS) points.push({ japanese, explanation });
    });
    return { at, sentence, locale: value.locale, translation, points, note: boundedText(value.note, MAX_EXPLANATION_NOTE) };
  }

  /** The explanation kept (or removed) last of two copies, or null. */
  function laterExplanation(first, second) {
    const a = cleanExplanation(first);
    const b = cleanExplanation(second);
    if (!a) return b;
    if (!b) return a;
    return b.at > a.at ? b : a;
  }

  /* ---------- the store ---------- */

  function createStore(records = {}, removed = {}, meta = {}) {
    return {
      records,
      removed,
      meta,
      dirtyRecords: new Set(),
      dirtyRemoved: new Set(),
      metaDirty: false,
    };
  }

  function putRecord(store, record) {
    store.records[record.id] = record;
    store.dirtyRecords.add(record.id);
  }

  function dropRecord(store, id) {
    if (!store.records[id]) return;
    delete store.records[id];
    store.dirtyRecords.add(id);
  }

  function newRecord(identity, source, at) {
    return {
      ...identity,
      state: 'learning',
      source,
      count: 0,
      sentences: [],
      step: 0,
      dueAt: at,
      firstSeenAt: at,
      lastSeenAt: at,
      lastReviewedAt: 0,
      knownAt: 0,
      // When the reader last chose a state; 0 until they do.
      changedAt: 0,
      // When this browser last changed the record; drives what sync sends.
      updatedAt: at,
      level: 0,
    };
  }

  function addDetails(record, { sentence = '', readings = [], level = 0, pos = '', definition = '' }) {
    const fitted = fitSentence(sentence, record.word);
    record.sentences = withSentence(record.sentences, fitted, record.word);
    keepSentenceReadings(record, fitted, readings);
    if (!record.level) record.level = levelOf(level);
    if (!record.pos && pos) record.pos = String(pos).split(',')[0].trim().slice(0, 40);
    if (!record.definition && definition) record.definition = boundedDefinition(definition);
  }

  /**
   * Keep at most MAX_LEARNING_RECORDS learning words (never-reviewed ones go
   * first, then the least recently seen) and MAX_KEPT_RECORDS known or
   * ignored words (least recently seen first), like the website.
   */
  function trim(store) {
    const groups = [
      [(record) => record.state === 'learning', MAX_LEARNING_RECORDS, (record) => (record.lastReviewedAt ? 1 : 0)],
      [(record) => record.state !== 'learning', MAX_KEPT_RECORDS, () => 0],
    ];
    groups.forEach(([inGroup, limit, keepFirst]) => {
      const ids = Object.keys(store.records).filter((id) => inGroup(store.records[id]));
      if (ids.length <= limit) return;
      ids
        .sort((a, b) => keepFirst(store.records[a]) - keepFirst(store.records[b])
          || store.records[a].lastSeenAt - store.records[b].lastSeenAt)
        .slice(0, ids.length - limit)
        .forEach((id) => dropRecord(store, id));
    });
  }

  function clearRemoval(store, id) {
    if (!store.removed[id]) return;
    delete store.removed[id];
    store.dirtyRemoved.add(id);
  }

  /**
   * Whether this is the first lookup of a held word (lookupHold: easy or
   * unlisted) that is not tracked yet. Only its local day is kept, in the
   * store's metadata; a lookup on a later day returns false, so the word is
   * added. Same rule as EZFurigana's word-progress.js.
   */
  function firstHeldLookup(store, id, at) {
    const today = dayKey(at);
    const stored = store.meta.easyLookups;
    const days = stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...stored } : {};
    const seen = days[id];
    delete days[id];
    const first = !(typeof seen === 'string' && seen !== today);
    // Re-added last, so the oldest lookups are the ones forgotten.
    if (first) days[id] = today;
    const ids = Object.keys(days);
    ids.slice(0, Math.max(0, ids.length - MAX_EASY_LOOKUPS)).forEach((old) => delete days[old]);
    store.meta = { ...store.meta, easyLookups: days };
    store.metaDirty = true;
    return first;
  }

  /**
   * The reader checked a word while reading. A new word starts learning; a
   * known or ignored word keeps its state, because only the reader changes it.
   * A new word with a `hold` reason (lookupHold) is added only on a lookup on
   * a later day (firstHeldLookup), and one without a dictionary entry never;
   * until then the result is an untracked record with no state and the reason
   * in `held`.
   */
  function captureWord(store, input, at, { countCheck = false, source = 'lookup', hold = '' } = {}) {
    const identity = identityForPair(input?.word, input?.reading);
    if (!identity) return null;
    const existing = store.records[identity.id];
    if (!existing && hold && (hold === 'noEntry' || firstHeldLookup(store, identity.id, at))) {
      return { ...identity, state: null, held: hold };
    }
    const record = existing ? { ...existing } : newRecord(identity, source, at);
    if (countCheck) record.count = (record.count || 0) + 1;
    addDetails(record, input);
    record.lastSeenAt = at;
    record.updatedAt = at;
    putRecord(store, record);
    clearRemoval(store, identity.id);
    trim(store);
    return record;
  }

  /** Mark a word learning, known or ignored, creating its record if needed. */
  function setWordState(store, input, state, at) {
    const identity = identityForPair(input?.word, input?.reading);
    if (!identity || !STATES.has(state)) return null;
    const existing = store.records[identity.id];
    const record = existing ? { ...existing } : newRecord(identity, 'manual', at);
    addDetails(record, input);
    if (state === 'known' && record.state !== 'known') record.knownAt = at;
    if (state === 'learning' && existing && existing.state !== 'learning') {
      record.step = 0;
      record.dueAt = at;
    }
    record.state = state;
    // Only a Learning word can be reviewed first.
    if (state !== 'learning') delete record.priorityAt;
    record.changedAt = at;
    record.lastSeenAt = at;
    record.updatedAt = at;
    putRecord(store, record);
    clearRemoval(store, identity.id);
    trim(store);
    return record;
  }

  /**
   * Ask to review a word first on EZFurigana (`on`), or stop, as there: a
   * word not in Learning moves to Learning from its first step and a word not
   * due is due now. At most REVIEW_FIRST_MAX words at once; `full` says the
   * list is full and nothing changed. Returns `{ record, full }`.
   */
  function setReviewFirst(store, input, on, at) {
    const identity = identityForPair(input?.word, input?.reading);
    if (!identity) return { record: null, full: false };
    const existing = store.records[identity.id];
    if (!on && !existing) return { record: null, full: false };
    if (on && !(existing && existing.state === 'learning' && existing.priorityAt)) {
      const picked = Object.values(store.records).filter((record) => record.state === 'learning' && record.priorityAt).length;
      if (picked >= REVIEW_FIRST_MAX) return { record: existing || null, full: true };
    }
    const record = existing ? { ...existing } : newRecord(identity, 'manual', at);
    addDetails(record, input);
    if (on) {
      if (record.state !== 'learning') {
        record.state = 'learning';
        record.step = 0;
      }
      if (timeOf(record.dueAt) > at) record.dueAt = at;
      record.priorityAt = at;
    } else {
      delete record.priorityAt;
    }
    record.changedAt = at;
    record.lastSeenAt = at;
    record.updatedAt = at;
    putRecord(store, record);
    clearRemoval(store, identity.id);
    trim(store);
    return { record, full: false };
  }

  /**
   * Keep a sentence explanation with a tracked word (connected accounts): one per
   * word, replacing an older one; its sentence joins the word's sentences.
   */
  function setExplanation(store, input, explanation, at) {
    const identity = identityForPair(input?.word, input?.reading);
    const existing = identity ? store.records[identity.id] : null;
    const kept = cleanExplanation({ ...(explanation || {}), at });
    if (!existing || !kept || !kept.translation) return null;
    const record = { ...existing, explanation: kept, updatedAt: at };
    record.sentences = withSentence(record.sentences, kept.sentence);
    // Drops the readings of a sentence the new one pushed out.
    keepSentenceReadings(record, null, []);
    putRecord(store, record);
    return record;
  }

  /** Keep the first definition the reader saw, for the list and exports. */
  function setDefinition(store, input, definition, at) {
    const identity = identityForPair(input?.word, input?.reading);
    const existing = identity ? store.records[identity.id] : null;
    const text = boundedDefinition(definition);
    if (!existing || existing.definition || !text) return false;
    putRecord(store, { ...existing, definition: text, updatedAt: at });
    return true;
  }

  function removeWord(store, id, at) {
    const record = store.records[id];
    if (!record) return false;
    dropRecord(store, id);
    store.removed[id] = { word: record.word, reading: record.reading, removedAt: at };
    store.dirtyRemoved.add(id);
    return true;
  }

  function removeState(store, state, at) {
    return Object.values(store.records)
      .filter((record) => record.state === state)
      .reduce((count, record) => count + (removeWord(store, record.id, at) ? 1 : 0), 0);
  }

  function definitionOf(entry) {
    if (entry?.definition) return String(entry.definition);
    if (!Array.isArray(entry?.definitions)) return '';
    return entry.definitions
      .slice(0, 3)
      .map((sense) => (Array.isArray(sense?.glosses) ? sense.glosses.join('; ') : ''))
      .filter(Boolean)
      .join(' | ');
  }

  /**
   * Move retired saved words into learning, like the website did. Words
   * already tracked keep their state; new ones fall due IMPORT_DUE_PER_DAY a
   * day. Returns the entries that cannot be tracked (a single kana, or no Japanese).
   */
  function importVocabulary(store, entries, at) {
    const kept = [];
    let fresh = 0;
    (Array.isArray(entries) ? entries : []).forEach((entry) => {
      const identity = identityForPair(entry?.word, entry?.reading);
      if (!identity) {
        if (entry) kept.push(entry);
        return;
      }
      if (store.records[identity.id]) return;
      const savedAt = Math.min(timeOf(entry.timestamp) || at, at);
      const record = newRecord(identity, 'saved', savedAt);
      addDetails(record, {
        sentence: plainSentenceFromHtml(entry.sentence),
        level: entry.jlpt,
        pos: entry.pos,
        definition: definitionOf(entry),
      });
      record.dueAt = at + Math.floor(fresh / IMPORT_DUE_PER_DAY) * DAY_MS;
      record.updatedAt = at;
      fresh += 1;
      putRecord(store, record);
    });
    trim(store);
    return kept;
  }

  /* ---------- reading the store ---------- */

  function statesOf(store) {
    const states = {};
    Object.values(store.records).forEach((record) => {
      if (STATES.has(record.state)) states[record.id] = record.state;
    });
    return states;
  }

  function listRecords(store, state = '') {
    return Object.values(store.records)
      .filter((record) => !state || record.state === state)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  function isDue(record, at) {
    return record.state === 'learning' && timeOf(record.dueAt) <= at;
  }

  /** Counts for the My Words strip and the toolbar badge. */
  function summarize(store, at) {
    let due = 0;
    let learning = 0;
    let known = 0;
    let nextDueAt = 0;
    Object.values(store.records).forEach((record) => {
      if (record.state === 'learning') {
        learning += 1;
        if (isDue(record, at)) due += 1;
        else if (!nextDueAt || record.dueAt < nextDueAt) nextDueAt = record.dueAt;
      } else if (record.state === 'known') {
        known += 1;
      }
    });
    return { due, learning, known, nextDueAt, lastSyncAt: timeOf(store.meta.lastSyncAt) };
  }

  /** The local calendar day ('YYYY-MM-DD') of a time, as EZFurigana writes review days. */
  function dayKey(at) {
    const date = new Date(at);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  /**
   * The toolbar badge: the words due now, at most one review session's worth,
   * and none once today's session is finished, here or on EZFurigana (the rest
   * wait for tomorrow, as the streak does).
   */
  function badgeCount(store, at) {
    if (store.meta.reviewedDay === dayKey(at)) return 0;
    return Math.min(summarize(store, at).due, SESSION_WORDS);
  }

  /* ---------- reviews in the popup ---------- */

  /**
   * The step where remembering a word makes it Known: a word never missed at
   * its 7-day review, one missed at least once at its 16-day review.
   */
  function finalStep(record) {
    return (record?.lapses || 0) > 0 ? LAST_STEP : LAST_STEP - 1;
  }

  /** When a word at `step` is next due, spreading longer intervals a little. */
  function nextDue(at, step, random) {
    const days = Math.max(INTERVAL_DAYS[step], 1);
    const spread = days >= FUZZ_FROM_DAYS ? 1 + (random() * 2 - 1) * FUZZ : 1;
    return at + Math.round(days * spread * DAY_MS);
  }

  /**
   * Apply one review answer, with EZFurigana's rules (gradeWord there). A word
   * remembered again after a miss in the same session (`relearn`) keeps its
   * lowered step. `reviewPending` marks a schedule the website has not taken yet.
   */
  function gradeWord(store, id, remembered, at, { relearn = false, random = Math.random } = {}) {
    const existing = store.records[id];
    if (!existing || existing.state !== 'learning') return null;
    const record = { ...existing, lastReviewedAt: at, updatedAt: at, reviewPending: true };
    // Counts against today's new words; set only on a word's first review.
    if (!existing.lastReviewedAt) record.introducedAt = at;
    const step = Math.min(existing.step || 0, LAST_STEP);
    if (remembered && relearn) {
      record.dueAt = nextDue(at, step, random);
    } else if (remembered && step >= finalStep(existing)) {
      record.state = 'known';
      record.knownAt = at;
      record.changedAt = at;
      delete record.priorityAt;
    } else if (remembered) {
      record.step = step + 1;
      record.dueAt = nextDue(at, record.step, random);
    } else {
      record.step = Math.max(0, step - LAPSE_STEPS);
      record.lapses = (existing.lapses || 0) + 1;
      record.lapsedAt = at;
      record.dueAt = at + RETRY_MS;
    }
    putRecord(store, record);
    return record;
  }

  /**
   * The hiragana reading the popup can ask a word for, or ''. A kana-only word
   * has no reading to ask, so EZFurigana reviews those.
   */
  function askableReading(record) {
    const reading = toHiragana(record?.reading || '');
    return KANJI_RE.test(record?.word || '') && /^[ぁ-ゖー]+$/.test(reading) ? reading : '';
  }

  /**
   * The due words the popup's next session asks, as EZFurigana picks them
   * (sessionWords there): up to REVIEW_FIRST_PER_SESSION "Review first" words
   * lead, then the longest due, with up to NEW_PER_SESSION new words, or more
   * where reviews leave room, while today's new words last.
   */
  function sessionWords(store, at, limit = SESSION_WORDS) {
    const records = Object.values(store.records);
    const due = records.filter((record) => isDue(record, at) && askableReading(record))
      .sort((a, b) => timeOf(a.dueAt) - timeOf(b.dueAt));
    const first = due.filter((record) => record.priorityAt).slice(0, REVIEW_FIRST_PER_SESSION);
    const ordered = [...first, ...due.filter((record) => !first.includes(record))];
    const reviews = ordered.filter((record) => record.lastReviewedAt);
    const fresh = ordered.filter((record) => !record.lastReviewedAt);
    const today = dayKey(at);
    const started = records.filter((record) => record.introducedAt && dayKey(record.introducedAt) === today).length;
    const goal = DAILY_GOALS.includes(store.meta.dailyGoal) ? store.meta.dailyGoal : DAILY_GOAL;
    const newCount = Math.min(fresh.length, Math.max(0, goal - started), Math.max(NEW_PER_SESSION, limit - reviews.length));
    const reviewCount = Math.min(reviews.length, limit - Math.min(newCount, NEW_PER_SESSION));
    return [...reviews.slice(0, reviewCount), ...fresh.slice(0, Math.min(newCount, limit - reviewCount))].map((record) => record.id);
  }

  function setMeta(store, values) {
    store.meta = { ...store.meta, ...values };
    store.metaDirty = true;
  }

  /** The stored session of today, without words that no longer need asking (removed, marked, or reviewed on EZFurigana). */
  function storedSession(store, at) {
    const session = store.meta.review;
    if (!session || typeof session !== 'object' || session.day !== dayKey(at) || !Array.isArray(session.queue)) return null;
    const queue = session.queue.filter((entry) => {
      const record = store.records[entry?.id];
      if (!record || record.state !== 'learning') return false;
      // A missed word is asked again unless it was reviewed elsewhere since.
      return entry.missedAt ? record.lastReviewedAt === entry.missedAt : isDue(record, at);
    });
    const done = Math.max(0, Number(session.done) || 0);
    return { ...session, queue, done, right: Math.max(0, Number(session.right) || 0), total: done + queue.filter((entry) => !entry.missedAt).length };
  }

  /**
   * The popup's review session: the one under way today, else a new one while
   * words are due, else null. After today's session another starts only with
   * `more` (the reader asked), as the badge and streak count one a day.
   */
  function startReview(store, at, { more = false } = {}) {
    const stored = storedSession(store, at);
    if (stored && stored.done > 0 && stored.queue.length) return stored;
    if (!more && store.meta.reviewedDay === dayKey(at)) return null;
    const ids = sessionWords(store, at);
    if (!ids.length) return null;
    const session = { day: dayKey(at), queue: ids.map((id) => ({ id })), done: 0, right: 0, total: ids.length };
    if (JSON.stringify(store.meta.review) !== JSON.stringify(session)) setMeta(store, { review: session });
    return session;
  }

  /** Per-day { answers, sessions, firstAt } of the popup's reviews, the last REVIEW_LOG_DAYS days. */
  function reviewLog(store) {
    const log = store.meta.reviewLog;
    return log && typeof log === 'object' && !Array.isArray(log) ? log : {};
  }

  /** The days with a review session finished in the popup; each counts for the streak. */
  function reviewedDays(meta) {
    return Object.entries(reviewLog({ meta: meta || {} }))
      .filter(([day, entry]) => DAY_KEY_RE.test(day) && entry?.sessions > 0)
      .map(([day]) => day)
      .sort();
  }

  /**
   * Record the answer to the session's current word. An answer for any other
   * word (a second popup, a repeated message) is refused, so none counts twice.
   * A missed word joins the end of the queue. Returns { record, session }.
   */
  function answerReview(store, id, remembered, at, { random = Math.random } = {}) {
    const session = storedSession(store, at);
    const entry = session?.queue[0];
    if (!entry || entry.id !== id) return { record: null, session };
    const record = gradeWord(store, id, remembered, at, { relearn: Boolean(entry.missedAt), random });
    if (!record) return { record: null, session };
    const queue = session.queue.slice(1);
    const retries = entry.retries || 0;
    if (!remembered && retries < MAX_RETRIES) queue.push({ id, missedAt: at, retries: retries + 1 });
    const next = {
      day: session.day,
      queue,
      done: session.done + (entry.missedAt ? 0 : 1),
      right: session.right + (!entry.missedAt && remembered ? 1 : 0),
      total: session.total,
    };
    const today = dayKey(at);
    const log = { ...reviewLog(store) };
    const counted = log[today] || { answers: 0, sessions: 0, firstAt: at };
    log[today] = { ...counted, answers: counted.answers + 1, sessions: counted.sessions + (queue.length ? 0 : 1) };
    Object.keys(log).sort().slice(0, -REVIEW_LOG_DAYS).forEach((day) => delete log[day]);
    setMeta(store, { review: next, reviewLog: log, ...(queue.length ? {} : { reviewedDay: today }) });
    return { record, session: next };
  }

  /* ---------- sync with EZFurigana ---------- */

  /** The schedule the reader's last answer left, for a word reviewed in this browser. */
  function reviewOf(record) {
    return {
      step: record.step || 0,
      dueAt: timeOf(record.dueAt),
      lastReviewedAt: record.lastReviewedAt,
      introducedAt: record.introducedAt || 0,
      lapses: record.lapses || 0,
      lapsedAt: record.lapsedAt || 0,
    };
  }

  function pushable(record, { full = false } = {}) {
    return {
      word: record.word,
      reading: record.reading,
      state: record.state,
      changedAt: record.changedAt || 0,
      // Only while set: EZFurigana reads a newer choice without it as "not first".
      ...(record.priorityAt ? { priorityAt: record.priorityAt } : {}),
      firstSeenAt: record.firstSeenAt,
      lastSeenAt: record.lastSeenAt,
      level: record.level || 0,
      count: record.count || 0,
      sentences: (record.sentences || []).slice(0, MAX_SENTENCES),
      ...(record.sentenceReadings ? { sentenceReadings: record.sentenceReadings } : {}),
      ...(record.explanation ? { explanation: record.explanation } : {}),
      // The page keeps the later review, so sending one again changes nothing; older pages ignore it.
      ...(record.lastReviewedAt && (record.reviewPending || full) ? { review: reviewOf(record) } : {}),
    };
  }

  /**
   * What to send the page: words changed since the last exchange, or every
   * word when the page's store is new or was cleared (a different store id).
   * A page that takes reviews (`reviews`) also gets those an older page was
   * sent but could not take.
   */
  function buildOutbox(store, storeId, at, { reviews = false } = {}) {
    const full = !storeId || storeId !== store.meta.storeId;
    const since = full ? -1 : timeOf(store.meta.pushedThrough);
    return {
      startedAt: at,
      full,
      changes: Object.values(store.records)
        .filter((record) => record.updatedAt > since || (reviews && record.reviewPending))
        .map((record) => pushable(record, { full })),
      removed: Object.values(store.removed).filter((gone) => gone.removedAt > since),
      // Totals per day; the page adds only what is new.
      reviewDays: Object.entries(reviewLog(store)).map(([day, entry]) => ({ day, ...entry })),
    };
  }

  function snapshotRecord(row) {
    const identity = identityForPair(row?.word, row?.reading);
    if (!identity || !STATES.has(row.state)) return null;
    const firstSeenAt = timeOf(row.firstSeenAt);
    const lastSeenAt = timeOf(row.lastSeenAt) || firstSeenAt;
    const step = Number.parseInt(row.step, 10);
    const count = Number.parseInt(row.count, 10);
    const sentences = (Array.isArray(row.sentences) ? row.sentences : [])
      .filter((value) => typeof value === 'string')
      .map((value) => fitSentence(value, identity.word))
      .filter(Boolean)
      .slice(0, MAX_SENTENCES);
    const readings = snapshotReadings(row, sentences);
    const explanation = cleanExplanation(row.explanation);
    // Older EZFurigana pages send no review-first time.
    const priorityAt = row.state === 'learning' ? timeOf(row.priorityAt) : 0;
    const lapses = Number.parseInt(row.lapses, 10);
    const introducedAt = timeOf(row.introducedAt);
    return {
      ...(lapses > 0 ? { lapses: Math.min(lapses, 1000) } : {}),
      ...(introducedAt ? { introducedAt } : {}),
      ...(explanation ? { explanation } : {}),
      ...(priorityAt ? { priorityAt } : {}),
      ...identity,
      state: row.state,
      count: count > 0 ? Math.min(count, 100000) : 0,
      sentences,
      ...(Object.keys(readings).length ? { sentenceReadings: readings } : {}),
      step: step >= 0 && step <= 20 ? step : 0,
      dueAt: timeOf(row.dueAt),
      firstSeenAt,
      lastSeenAt,
      lastReviewedAt: timeOf(row.lastReviewedAt),
      knownAt: timeOf(row.knownAt),
      changedAt: timeOf(row.changedAt),
      level: levelOf(row.level),
    };
  }

  const SYNCED_FIELDS = ['state', 'count', 'sentences', 'sentenceReadings', 'explanation', 'step', 'dueAt', 'firstSeenAt',
    'lastSeenAt', 'lastReviewedAt', 'knownAt', 'changedAt', 'level', 'priorityAt', 'lapses', 'introducedAt', 'reviewPending'];

  /**
   * The page's record, with this browser's review kept when the page is too old
   * to have taken it (`reviews` false) and has no later review or choice of its
   * own; it is sent again until a page takes it. Older pages also leave out the
   * misses, which a word needs for its last step.
   */
  function withLocalReview(record, local, reviews) {
    if (reviews || !local) return record;
    const mine = local.lastReviewedAt || 0;
    const next = { ...record };
    if (local.lapses) next.lapses = local.lapses;
    if (local.introducedAt) next.introducedAt = local.introducedAt;
    if (!local.reviewPending || record.lastReviewedAt > mine || record.changedAt > mine) return next;
    return { ...next, step: local.step, dueAt: local.dueAt, lastReviewedAt: mine, reviewPending: true };
  }

  /** The page's record with this browser's readings for sentences the page sent none for. */
  function withLocalReadings(record, local) {
    const mine = local?.sentenceReadings || {};
    const theirs = record.sentenceReadings || {};
    const kept = {};
    record.sentences.forEach((text) => {
      const spans = theirs[text] || mine[text];
      if (spans) kept[text] = spans;
    });
    const next = { ...record };
    if (Object.keys(kept).length) next.sentenceReadings = kept;
    else delete next.sentenceReadings;
    // The explanation kept (or removed) last wins, as on the website.
    const explanation = laterExplanation(local?.explanation, record.explanation);
    if (explanation) next.explanation = explanation;
    else delete next.explanation;
    return next;
  }

  function sameSynced(a, b) {
    return SYNCED_FIELDS.every((field) => JSON.stringify(a[field]) === JSON.stringify(b[field]));
  }

  /**
   * Adopt the page's records after it merged our outbox: the page owns the
   * review schedule and, after the merge, every word's state. Records this
   * browser changed while the exchange ran are kept and sent next time.
   * Words the page no longer has were removed there. Returns whether any
   * record changed. `reviews` says the page has taken the reviews sent with
   * the outbox (withLocalReview), and `dailyGoal` is the reader's.
   */
  function mergeSnapshot(store, rows, { startedAt, storeId, at, reviewedDay = null, reviews = false, dailyGoal = 0 }) {
    const incoming = new Map();
    (Array.isArray(rows) ? rows : []).slice(0, MAX_RECORDS).forEach((row) => {
      const record = snapshotRecord(row);
      if (record) incoming.set(record.id, record);
    });
    let changed = false;
    incoming.forEach((page, id) => {
      const local = store.records[id];
      if (local && local.updatedAt > startedAt) return;
      const record = withLocalReview(withLocalReadings(page, local), local, reviews);
      if (local && sameSynced(local, record)) return;
      putRecord(store, {
        ...record,
        source: local?.source || 'website',
        ...(local?.pos ? { pos: local.pos } : {}),
        ...(local?.definition ? { definition: local.definition } : {}),
        updatedAt: Math.min(local?.updatedAt || startedAt, startedAt),
      });
      changed = true;
    });
    Object.values(store.records).forEach((local) => {
      if (incoming.has(local.id) || local.updatedAt > startedAt) return;
      dropRecord(store, local.id);
      changed = true;
    });
    Object.keys(store.removed).forEach((id) => {
      if (store.removed[id].removedAt <= startedAt) clearRemoval(store, id);
    });
    store.meta = { ...store.meta, pushedThrough: startedAt, storeId: storeId || null, lastSyncAt: at };
    // Older EZFurigana pages send no review day; keep the one we have, and a later one of the popup's own.
    if (typeof reviewedDay === 'string' && DAY_KEY_RE.test(reviewedDay) && reviewedDay > (store.meta.reviewedDay || '')) {
      store.meta.reviewedDay = reviewedDay;
    }
    if (DAILY_GOALS.includes(dailyGoal)) store.meta.dailyGoal = dailyGoal;
    store.metaDirty = true;
    return changed;
  }

  root.TsukeruWords = {
    DAY_MS,
    REVIEW_FIRST_MAX,
    SESSION_WORDS,
    INTERVAL_DAYS,
    answerReview,
    askableReading,
    badgeCount,
    dayKey,
    MAX_RECORDS,
    MAX_SENTENCE_LENGTH,
    buildOutbox,
    captureWord,
    createStore,
    fitSentence,
    isWordOnlySentence,
    finalStep,
    gradeWord,
    identityForPair,
    identityForWordInfo,
    kanaOnlyWord,
    importVocabulary,
    levelOf,
    listRecords,
    mergeSnapshot,
    plainSentenceFromHtml,
    sentenceAt,
    sentenceWithReadingsAt,
    shownReadings,
    removeState,
    removeWord,
    reviewedDays,
    sessionWords,
    startReview,
    cleanExplanation,
    setDefinition,
    setExplanation,
    setReviewFirst,
    setWordState,
    statesOf,
    summarize,
    wordStanding,
    withoutReadings,
    lookupHold,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
