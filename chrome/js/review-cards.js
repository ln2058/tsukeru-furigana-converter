/*
Module: review-cards
Purpose: Build the popup's review questions, as on EZFurigana (static/js/review-quiz.js there): a word's reading among near-miss readings (voicing, long vowels, small っ and small ゃゅょ) while it is being learned, and its reading typed in kana or romaji once it is nearly known. A near-miss never changes kana the written word shows (下がる never offers さがるう), so it cannot be ruled out without knowing the reading. A short word with too few near-misses (色) fills up with readings of the reader's other words.

Inputs:
- A word record (word, reading, step, misses) from the background store, the reader's other records, and a random source.
- What the reader typed.

Outputs:
- A card ({ kind: 'choice', choices, answer } or { kind: 'typed' }, with its hiragana `reading`), whether a typed answer is right, and typed romaji as kana.

Side Effects:
- None.

Failure Modes:
- A word without enough wrong choices is typed instead; one with no reading to ask gives null.

Security Notes:
- Pure string work; callers write the results with textContent, never as markup.
*/
const CHOICES = 4;
// From this step a word types its reading: always its last step (word-rules finalStep), so a word becomes Known only by typing it.
const TYPED_FROM = 3;

function toHiragana(text) {
  return String(text || '').replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60));
}

// ── Near-miss readings ────────────────────────────────────────────────────────

const VOICED = {
  か: 'が', き: 'ぎ', く: 'ぐ', け: 'げ', こ: 'ご',
  さ: 'ざ', し: 'じ', す: 'ず', せ: 'ぜ', そ: 'ぞ',
  た: 'だ', て: 'で', と: 'ど',
  は: 'ば', ひ: 'び', ふ: 'ぶ', へ: 'べ', ほ: 'ぼ',
};
const SEMI_VOICED = { は: 'ぱ', ひ: 'ぴ', ふ: 'ぷ', へ: 'ぺ', ほ: 'ぽ' };
// Each kana's voicing family: か ↔ が, は ↔ ば ↔ ぱ. ぢ and づ are rare spellings, so ち and つ have none.
const VOICING = new Map();
Object.entries(VOICED).forEach(([plain, voiced]) => {
  const family = [plain, voiced, SEMI_VOICED[plain]].filter(Boolean);
  family.forEach((kana) => VOICING.set(kana, family.filter((other) => other !== kana)));
});

const VOWEL = new Map();
Object.entries({
  a: 'あかがさざただなはばぱまやらわ',
  i: 'いきぎしじちぢにひびぴみり',
  u: 'うくぐすずつづぬふぶぷむゆる',
  e: 'えけげせぜてでねへべぺめれ',
  o: 'おこごそぞとどのほぼぽもよろを',
}).forEach(([vowel, kana]) => Array.from(kana).forEach((char) => VOWEL.set(char, vowel)));
const SMALL_Y = { ゃ: 'や', ゅ: 'ゆ', ょ: 'よ' };
const BIG_Y = { や: 'ゃ', ゆ: 'ゅ', よ: 'ょ' };
// Kana that a small っ can double.
const GEMINABLE = new Set(Array.from('かきくけこさしすせそたちつてとぱぴぷぺぽ'));
const SMALL = new Set(Array.from('ゃゅょぁぃぅぇぉっ'));

/** The vowel a mora ends in: きょ ends in o. */
function moraVowel(chars, index) {
  const next = chars[index + 1];
  if (next && SMALL_Y[next]) return { ゃ: 'a', ゅ: 'u', ょ: 'o' }[next];
  return VOWEL.get(chars[index]) || '';
}

function plausible(chars) {
  if (!chars.length || SMALL.has(chars[0]) || chars[0] === 'ん') return false;
  return chars.every((char, index) => !(char === 'っ' && (chars[index + 1] === 'っ' || index === chars.length - 1)));
}

/** Readings one slip away from `reading`, grouped by the kind of slip a learner makes. */
export function readingSlips(reading) {
  const chars = Array.from(reading);
  const groups = { voicing: new Set(), length: new Set(), sokuon: new Set(), yoon: new Set() };
  const add = (group, next) => {
    const text = next.join('');
    if (text !== reading && plausible(next)) groups[group].add(text);
  };
  const replaced = (index, value) => [...chars.slice(0, index), ...value, ...chars.slice(index + 1)];
  chars.forEach((char, index) => {
    // A kana after っ keeps its voicing: いっぱい never slips to いっはい.
    if (chars[index - 1] !== 'っ') {
      (VOICING.get(char) || []).forEach((other) => add('voicing', replaced(index, [other])));
    }
    if (SMALL_Y[char]) {
      add('yoon', replaced(index, [SMALL_Y[char]]));
      // ゃう is not a modern spelling, so きょう never becomes きゃう.
      Object.keys(SMALL_Y)
        .filter((other) => other !== char && !(other === 'ゃ' && chars[index + 1] === 'う'))
        .forEach((other) => add('yoon', replaced(index, [other])));
    }
    if (BIG_Y[char] && index > 0 && VOWEL.get(chars[index - 1]) === 'i' && !SMALL.has(chars[index - 1])) {
      add('yoon', replaced(index, [BIG_Y[char]]));
    }
    if (char === 'っ') add('sokuon', replaced(index, []));
    if (index > 0 && GEMINABLE.has(char) && !['っ', 'ん'].includes(chars[index - 1]) && !SMALL.has(chars[index - 1])) {
      add('sokuon', [...chars.slice(0, index), 'っ', ...chars.slice(index)]);
    }
    // Long vowels: こう ↔ こ, しゅう ↔ しゅ, せい ↔ せ.
    const vowel = moraVowel(chars, index);
    const end = SMALL_Y[chars[index + 1]] ? index + 1 : index;
    if (SMALL.has(char) || 'あいうえおん'.includes(char)) return;
    const lengthener = vowel === 'o' || vowel === 'u' ? 'う' : vowel === 'e' ? 'い' : '';
    if (!lengthener) return;
    if (chars[end + 1] === lengthener) add('length', replaced(end + 1, []));
    else if (!['ん', 'っ'].includes(chars[end + 1])) {
      add('length', [...chars.slice(0, end + 1), lengthener, ...chars.slice(end + 1)]);
    }
  });
  return Object.fromEntries(Object.entries(groups).map(([name, set]) => [name, [...set]]));
}

function shuffle(list, random) {
  const copy = [...list];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

/** Whether a reading keeps the kana the written word shows: 下がる must read ?がる, ご存じ ご?じ. */
export function keepsVisibleKana(word, reading) {
  const parts = [];
  Array.from(toHiragana(word)).forEach((char) => {
    if (/[ぁ-ゖー]/.test(char)) parts.push(char);
    else if (parts[parts.length - 1] !== '.+') parts.push('.+');
  });
  return new RegExp(`^${parts.join('')}$`, 'u').test(reading);
}

/** Up to `count` near-miss readings, taking from different kinds of slip first. */
export function readingDistractors(word, reading, random = Math.random, count = CHOICES - 1) {
  const groups = Object.values(readingSlips(reading))
    .map((list) => shuffle(list.filter((text) => keepsVisibleKana(word, text)), random))
    .filter((list) => list.length);
  const chosen = [];
  while (chosen.length < count && groups.some((list) => list.length)) {
    shuffle(groups, random).forEach((list) => {
      const text = list.pop();
      // Two kinds of slip can spell the same reading.
      if (text && chosen.length < count && !chosen.includes(text)) chosen.push(text);
    });
  }
  return chosen;
}

/** Readings of the reader's other words that could be this word's: about as long, and with the kana it shows. */
function otherReadings(record, reading, pool, random) {
  const length = Array.from(reading).length;
  const readings = pool
    .filter((other) => other.word !== record.word)
    .map((other) => globalThis.TsukeruWords.askableReading(other))
    .filter((text) => text && text !== reading && Math.abs(Array.from(text).length - length) <= 1 && keepsVisibleKana(record.word, text));
  return shuffle([...new Set(readings)], random);
}

/** The question for a word now, or null when it has no reading to ask (TsukeruWords.askableReading). */
export function cardFor(record, { pool = [], random = Math.random } = {}) {
  const reading = globalThis.TsukeruWords.askableReading(record);
  if (!reading) return null;
  if ((record.step || 0) < Math.min(TYPED_FROM, globalThis.TsukeruWords.finalStep(record))) {
    const near = readingDistractors(record.word, reading, random);
    const others = near.length < CHOICES - 1
      ? [...near, ...otherReadings(record, reading, pool, random).filter((text) => !near.includes(text))].slice(0, CHOICES - 1)
      : near;
    if (others.length === CHOICES - 1) {
      const choices = shuffle([reading, ...others], random);
      return { kind: 'choice', reading, choices, answer: choices.indexOf(reading) };
    }
  }
  return { kind: 'typed', reading };
}

// ── Typed readings ────────────────────────────────────────────────────────────

const ROWS = {
  '': 'あいうえお', k: 'かきくけこ', s: 'さしすせそ', t: 'たちつてと', n: 'なにぬねの', h: 'はひふへほ', m: 'まみむめも',
  y: 'や ゆ よ', r: 'らりるれろ', g: 'がぎぐげご', z: 'ざじずぜぞ', d: 'だぢづでど', b: 'ばびぶべぼ', p: 'ぱぴぷぺぽ',
};
const YOON_ROOTS = {
  ky: 'き', gy: 'ぎ', sh: 'し', sy: 'し', j: 'じ', jy: 'じ', zy: 'じ', ch: 'ち', ty: 'ち', cy: 'ち', dy: 'ぢ',
  ny: 'に', hy: 'ひ', by: 'び', py: 'ぴ', my: 'み', ry: 'り',
};

// Typed romaji (Hepburn, Kunrei and IME spellings) to kana.
const ROMAJI_TO_KANA = (() => {
  const table = {
    shi: 'し', chi: 'ち', tsu: 'つ', fu: 'ふ', ji: 'じ', wa: 'わ', wo: 'を', she: 'しぇ', che: 'ちぇ', je: 'じぇ',
    fa: 'ふぁ', fi: 'ふぃ', fe: 'ふぇ', fo: 'ふぉ', we: 'うぇ', wi: 'うぃ', vu: 'ゔ',
    xya: 'ゃ', xyu: 'ゅ', xyo: 'ょ', lya: 'ゃ', lyu: 'ゅ', lyo: 'ょ', xtsu: 'っ', xtu: 'っ', ltsu: 'っ', ltu: 'っ',
  };
  Object.entries(ROWS).forEach(([consonant, kana]) => Array.from(kana).forEach((char, index) => {
    if (char !== ' ') table[consonant + 'aiueo'[index]] = char;
  }));
  Object.entries(YOON_ROOTS).forEach(([root, kana]) => {
    table[`${root}a`] = `${kana}ゃ`;
    table[`${root}u`] = `${kana}ゅ`;
    table[`${root}o`] = `${kana}ょ`;
  });
  return table;
})();

/**
 * Typed romaji as hiragana, the way an IME converts it: doubled consonants
 * become っ, "n" before a consonant (or "nn", "n'") becomes ん.
 */
export function romajiToHiragana(text) {
  const source = toHiragana(text).toLowerCase();
  let out = '';
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    const next = source[index + 1];
    if (!/[a-z'-]/.test(char)) {
      out += char;
      index += 1;
    } else if (char === '-') {
      out += 'ー';
      index += 1;
    } else if (char === "'") {
      index += 1;
    } else if (char === 'n' && (next === "'" || (next === 'n' && !/[aiueoy]/.test(source[index + 2] || '')))) {
      out += 'ん';
      index += 2;
    } else if (char === 'n' && next && !/[aiueoy]/.test(next)) {
      out += 'ん';
      index += 1;
    } else if ((char !== 'n' && next === char && /[bcdfghjklmpqrstvwxz]/.test(char)) || (char === 't' && source.startsWith('ch', index + 1))) {
      out += 'っ';
      index += 1;
    } else {
      const piece = [4, 3, 2, 1].map((size) => source.slice(index, index + size)).find((part) => ROMAJI_TO_KANA[part]);
      if (piece) {
        out += ROMAJI_TO_KANA[piece];
        index += piece.length;
      } else {
        out += char === 'n' && !next ? 'ん' : char;
        index += 1;
      }
    }
  }
  return out;
}

const HEPBURN = { し: 'shi', ち: 'chi', つ: 'tsu', ふ: 'fu', じ: 'ji', ぢ: 'ji', づ: 'zu', わ: 'wa', を: 'o', ゔ: 'vu' };
const HEPBURN_YOON = {
  き: 'ky', ぎ: 'gy', し: 'sh', じ: 'j', ち: 'ch', ぢ: 'j', に: 'ny', ひ: 'hy', び: 'by', ぴ: 'py', み: 'my', り: 'ry',
};
Object.entries(ROWS).forEach(([consonant, kana]) => Array.from(kana).forEach((char, index) => {
  if (char !== ' ' && !HEPBURN[char]) HEPBURN[char] = consonant + 'aiueo'[index];
}));

/** A reading in plain Hepburn without apostrophes, long o as "oo" (tookyoo). */
function hepburn(reading) {
  const chars = Array.from(reading);
  let out = '';
  let double = false;
  let afterKana = false;
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index];
    if (char === 'っ') {
      double = true;
      afterKana = false;
    } else if (char === 'ん') {
      out += 'n';
      afterKana = false;
    } else if (char === 'ー') {
      out += out.slice(-1);
      afterKana = false;
    } else if (afterKana && !double && char === 'う' && out.endsWith('o')) {
      out += 'o';
    } else {
      const small = { ゃ: 'a', ゅ: 'u', ょ: 'o' }[chars[index + 1]];
      let roman = HEPBURN[char] || char;
      if (small && HEPBURN_YOON[char]) {
        roman = HEPBURN_YOON[char] + small;
        index += 1;
      }
      if (double) out += roman.startsWith('ch') ? 't' : roman[0];
      double = false;
      out += roman;
      afterKana = true;
    }
  }
  return out;
}

/**
 * Whether a typed answer (kana or romaji) is the reading. "nn" is read both
 * ways IMEs do (こんにちは, こんや), and the reading's own Hepburn spelling
 * counts even where it is ambiguous (shinichi for しんいち).
 */
export function readingMatches(typed, reading) {
  const text = String(typed || '').normalize('NFKC').replace(/\s+/g, '');
  if (!text) return false;
  if (text.toLowerCase().replace(/'/g, '') === hepburn(reading)) return true;
  return [text, text.replace(/nn/gi, "n'")].some((form) => romajiToHiragana(form) === reading);
}
