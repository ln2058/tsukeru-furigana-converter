import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const { readFileSync } = process.getBuiltinModule('fs');

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 9, 7, 9);

function loadRules(browserName) {
  const sandbox = {};
  const fileUrl = new URL(`../${browserName}/js/word-rules.js`, import.meta.url);
  vm.runInNewContext(readFileSync(fileUrl, 'utf8'), sandbox, { filename: fileUrl.pathname });
  return sandbox.TsukeruWords;
}

const plain = (value) => JSON.parse(JSON.stringify(value));

for (const browserName of ['chrome', 'firefox']) {
  const Words = loadRules(browserName);

  test(`${browserName} does not keep a sentence that is only the word`, () => {
    for (const sentence of ['映画', '映画。', '「映画」', ' 映画！ ']) {
      assert.equal(Words.isWordOnlySentence(sentence, '映画'), true, sentence);
    }
    assert.equal(Words.isWordOnlySentence('「行った」', '行った', '行く'), true);
    assert.equal(Words.isWordOnlySentence('映画を見た。', '映画'), false);
    assert.equal(Words.isWordOnlySentence('', '映画'), false);

    const store = Words.createStore();
    const alone = Words.captureWord(store, { word: '映画', reading: 'えいが', sentence: '映画。' }, T0);
    assert.deepEqual(plain(alone.sentences), []);
    const met = Words.captureWord(store, { word: '映画', reading: 'えいが', sentence: '映画を見た。' }, T0 + 10);
    assert.deepEqual(plain(met.sentences), ['映画を見た。']);
  });

  test(`${browserName} identifies words like EZFurigana: dictionary form and lookup reading, kana content words too`, () => {
    // The same id format and rules as the website's word-progress identityForPair.
    assert.equal(Words.identityForPair(' 食べる ', 'たべる').id, '食べる\u0000たべる');
    // A kana-only word of two or more kana; its reading is the word itself.
    assert.equal(Words.identityForPair('すごい', 'すごい').id, 'すごい\u0000すごい');
    assert.equal(Words.identityForPair('テレビ', 'てれび').reading, 'テレビ');
    assert.equal(Words.identityForPair('ね', 'ね'), null);
    assert.equal(Words.identityForWordInfo({ surface: 'ありがとう', reading: 'アリガトウ', pos: 'Interjection' }).id,
      'ありがとう\u0000ありがとう');
    assert.equal(Words.identityForWordInfo({ surface: 'から', reading: 'カラ', pos: 'Particle' }), null);
    assert.equal(Words.identityForWordInfo({ surface: 'ます', reading: 'マス', pos: 'Aux verb' }), null);
    assert.equal(Words.identityForWordInfo({ surface: 'ありがとう', reading: 'アリガトウ' }), null);
    assert.equal(Words.identityForPair('漢字', ''), null);
    assert.equal(Words.identityForPair('々', 'どう').word, '々');
    assert.equal(Words.identityForWordInfo({
      surface: '食べました', dictForm: '食べる', lookupReading: 'たべる', reading: 'たべました',
    }).id, '食べる\u0000たべる');
    // A kana surface needs a content-word part of speech; then it is its dictionary form.
    assert.equal(Words.identityForWordInfo({ surface: 'たべる', dictForm: '食べる', reading: 'たべる' }), null);
    assert.equal(Words.identityForWordInfo({ surface: 'たべる', dictForm: '食べる', reading: 'たべる', pos: 'Verb' }).id,
      '食べる\u0000たべる');
    // A number + counter unit is its counter, like the website.
    assert.equal(Words.identityForWordInfo({
      surface: '2024年', reading: 'にせんにじゅうよねん', counter: '年', counterReading: 'ねん',
    }).id, '年\u0000ねん');
  });

  test(`${browserName} checking a word adds it to Learning, and a Known word stays Known`, () => {
    const store = Words.createStore();
    const first = Words.captureWord(store, { word: '宿題', reading: 'しゅくだい', sentence: '宿題を出す。', level: '5' }, T0, { countCheck: true });
    assert.equal(first.state, 'learning');
    assert.equal(first.changedAt, 0);
    assert.equal(first.dueAt, T0);
    assert.deepEqual(plain(first.sentences), ['宿題を出す。']);

    Words.setWordState(store, { word: '宿題', reading: 'しゅくだい' }, 'known', T0 + 1000);
    const again = Words.captureWord(store, { word: '宿題', reading: 'しゅくだい', sentence: '宿題が多い。' }, T0 + 2000, { countCheck: true });
    assert.equal(again.state, 'known');
    assert.equal(again.changedAt, T0 + 1000);
    assert.equal(again.count, 2);
    assert.deepEqual(plain(again.sentences), ['宿題が多い。', '宿題を出す。']);
    assert.ok(store.dirtyRecords.has(again.id));
  });

  test(`${browserName} learning again restarts the schedule; removal leaves a pending removal`, () => {
    const store = Words.createStore();
    Words.setWordState(store, { word: '天気', reading: 'てんき' }, 'known', T0);
    const record = Words.setWordState(store, { word: '天気', reading: 'てんき' }, 'learning', T0 + DAY);
    assert.equal(record.step, 0);
    assert.equal(record.dueAt, T0 + DAY);

    assert.equal(Words.removeWord(store, record.id, T0 + 2 * DAY), true);
    assert.equal(store.records[record.id], undefined);
    assert.deepEqual(plain(store.removed[record.id]), { word: '天気', reading: 'てんき', removedAt: T0 + 2 * DAY });
    // Checking it again brings it back and drops the pending removal.
    Words.captureWord(store, { word: '天気', reading: 'てんき' }, T0 + 3 * DAY);
    assert.equal(store.removed[record.id], undefined);
  });

  test(`${browserName} retired saved words move into Learning; a single kana stays in the old list`, () => {
    const store = Words.createStore();
    Words.setWordState(store, { word: '先生', reading: 'せんせい' }, 'known', T0);
    const entries = [
      { word: '先生', reading: 'せんせい', timestamp: T0 - DAY },
      { word: 'すごい', reading: 'すごい' },
      { word: 'ね', reading: 'ね' },
      { word: '漢字', reading: 'かんじ', jlpt: 3, pos: 'Noun', timestamp: T0 - DAY,
        sentence: '<ruby data-surface="漢字">漢字<rt>かんじ</rt></ruby>を&amp;書く', definitions: [{ glosses: ['kanji'] }] },
    ];
    for (let index = 0; index < 21; index += 1) entries.push({ word: `語${index}`, reading: `ご${index}` });

    const kept = Words.importVocabulary(store, entries, T0);
    assert.deepEqual(plain(kept), [{ word: 'ね', reading: 'ね' }]);
    assert.equal(store.records['すごい\u0000すごい'].state, 'learning');
    assert.equal(store.records['先生\u0000せんせい'].state, 'known');
    const kanji = store.records['漢字\u0000かんじ'];
    assert.equal(kanji.state, 'learning');
    assert.equal(kanji.source, 'saved');
    assert.equal(kanji.level, 3);
    assert.equal(kanji.definition, 'kanji');
    assert.deepEqual(plain(kanji.sentences), ['漢字を&書く']);
    assert.equal(kanji.firstSeenAt, T0 - DAY);
    // New imports fall due 20 a day.
    assert.equal(Words.summarize(store, T0).due, 20);
    // 21 words, 漢字 and すごい.
    assert.equal(Words.summarize(store, T0 + DAY).due, 23);
  });

  test(`${browserName} the badge shows one session of due words and clears once today's review is done`, () => {
    const store = Words.createStore();
    const rows = Array.from({ length: 12 }, (_, index) => ({
      word: `漢字${index}`, reading: `かんじ${index}`, state: 'learning', dueAt: T0 - DAY,
    }));
    Words.mergeSnapshot(store, rows, { startedAt: T0, storeId: 'store-a', at: T0 });
    assert.equal(Words.summarize(store, T0).due, 12);
    // Twelve due, but a review session on EZFurigana covers seven.
    assert.equal(Words.badgeCount(store, T0), Words.SESSION_WORDS);
    // The page reports today's finished session: nothing more today.
    Words.mergeSnapshot(store, rows, { startedAt: T0 + 1, storeId: 'store-a', at: T0 + 1, reviewedDay: Words.dayKey(T0) });
    assert.equal(Words.badgeCount(store, T0 + 2), 0);
    // An older page sends no day and keeps it; a malformed one is ignored.
    Words.mergeSnapshot(store, rows, { startedAt: T0 + 3, storeId: 'store-a', at: T0 + 3 });
    Words.mergeSnapshot(store, rows, { startedAt: T0 + 4, storeId: 'store-a', at: T0 + 4, reviewedDay: 'today' });
    assert.equal(store.meta.reviewedDay, Words.dayKey(T0));
    // Tomorrow the words still due show again.
    assert.equal(Words.badgeCount(store, T0 + DAY), Words.SESSION_WORDS);
  });

  test(`${browserName} sentences are plain and at most 120 characters, centred on the word`, () => {
    const long = `${'あ'.repeat(100)}勉強${'い'.repeat(100)}`;
    const fitted = Words.fitSentence(long, '勉強');
    assert.ok(Array.from(fitted).length <= 120);
    assert.ok(fitted.includes('勉強'));
    assert.ok(fitted.startsWith('…') && fitted.endsWith('…'));
    assert.equal(Words.fitSentence('  短い   文。 '), '短い 文。');
  });

  test(`${browserName} the summary counts due, learning and known words`, () => {
    const store = Words.createStore();
    Words.captureWord(store, { word: '天気', reading: 'てんき', level: 5 }, T0);
    Words.captureWord(store, { word: '性格', reading: 'せいかく', level: 3 }, T0 + 10);
    Words.setWordState(store, { word: '本当', reading: 'ほんとう', level: 5 }, 'known', T0 + 20);
    const summary = Words.summarize(store, T0 + 100);
    assert.equal(summary.due, 2);
    assert.equal(summary.learning, 2);
    assert.equal(summary.known, 1);
  });

  test(`${browserName} the outbox sends changes since the last exchange, or everything to a new website store`, () => {
    const store = Words.createStore();
    Words.captureWord(store, { word: '天気', reading: 'てんき' }, T0);
    Words.captureWord(store, { word: '映画', reading: 'えいが' }, T0 + 10);
    const first = Words.buildOutbox(store, 'store-a', T0 + 20);
    assert.equal(first.full, true);
    assert.equal(first.changes.length, 2);
    assert.deepEqual(Object.keys(first.changes[0]).sort(), [
      'changedAt', 'count', 'firstSeenAt', 'lastSeenAt', 'level', 'reading', 'sentences', 'state', 'word',
    ]);
    Words.mergeSnapshot(store, first.changes.map((change) => ({ ...change, dueAt: T0 })), { startedAt: T0 + 20, storeId: 'store-a', at: T0 + 30 });

    Words.setWordState(store, { word: '天気', reading: 'てんき' }, 'known', T0 + 40);
    Words.removeWord(store, '映画\u0000えいが', T0 + 50);
    const next = Words.buildOutbox(store, 'store-a', T0 + 60);
    assert.equal(next.full, false);
    assert.deepEqual(plain(next.changes.map((change) => [change.word, change.state, change.changedAt])), [['天気', 'known', T0 + 40]]);
    assert.deepEqual(plain(next.removed.map((gone) => gone.word)), ['映画']);

    // The website's data was cleared: its new store id gets every word again.
    assert.equal(Words.buildOutbox(store, 'store-b', T0 + 70).full, true);
    assert.equal(Words.buildOutbox(store, 'store-b', T0 + 70).changes.length, 1);
  });

  test(`${browserName} the website snapshot wins, except for words changed while the exchange ran`, () => {
    const store = Words.createStore();
    Words.captureWord(store, { word: '天気', reading: 'てんき', definition: 'weather' }, T0);
    Words.captureWord(store, { word: '映画', reading: 'えいが' }, T0 + 1);
    Words.captureWord(store, { word: '宿題', reading: 'しゅくだい' }, T0 + 2);
    const startedAt = T0 + 10;
    // Marked known in this browser while the page was merging.
    Words.setWordState(store, { word: '宿題', reading: 'しゅくだい' }, 'known', T0 + 11);
    store.dirtyRecords.clear();

    const changed = Words.mergeSnapshot(store, [
      // Reviewed on the website: schedule and state come from there.
      { word: '天気', reading: 'てんき', state: 'learning', step: 2, dueAt: T0 + 3 * DAY, changedAt: 0, level: 5, sentences: ['天気がいい。'] },
      { word: '宿題', reading: 'しゅくだい', state: 'learning', dueAt: T0 },
      // Learning only on the website.
      { word: '先生', reading: 'せんせい', state: 'known', changedAt: T0 - DAY, knownAt: T0 - DAY },
      // A kana-only word is kept; a single kana is not trackable and is ignored.
      { word: 'すごい', reading: 'すごい', state: 'learning' },
      { word: 'ね', reading: 'ね', state: 'learning' },
    ], { startedAt, storeId: 'store-a', at: T0 + 20 });

    assert.equal(changed, true);
    const weather = store.records['天気\u0000てんき'];
    assert.equal(weather.step, 2);
    assert.equal(weather.dueAt, T0 + 3 * DAY);
    assert.equal(weather.definition, 'weather');
    assert.ok(weather.updatedAt <= startedAt);
    // Removed on the website (absent from its snapshot).
    assert.equal(store.records['映画\u0000えいが'], undefined);
    assert.equal(store.records['宿題\u0000しゅくだい'].state, 'known');
    assert.equal(store.records['先生\u0000せんせい'].state, 'known');
    assert.equal(store.records['すごい\u0000すごい'].state, 'learning');
    assert.equal(store.records['ね\u0000ね'], undefined);
    assert.deepEqual(plain(store.meta), { pushedThrough: startedAt, storeId: 'store-a', lastSyncAt: T0 + 20 });
    // Only the word changed during the exchange goes out next time.
    assert.deepEqual(plain(Words.buildOutbox(store, 'store-a', T0 + 30).changes.map((change) => change.word)), ['宿題']);
  });

  test(`${browserName} a Supporter's explanation is kept with the word and the later one wins in sync`, () => {
    const store = Words.createStore();
    const explanation = {
      sentence: '今日は天気がいい。', locale: 'zh-Hant', translation: '今天天氣很好。',
      points: [{ japanese: '天気', explanation: '天氣' }, { japanese: '', explanation: 'dropped' }], note: '',
    };
    assert.equal(Words.setExplanation(store, { word: '天気', reading: 'てんき' }, explanation, T0), null, 'only tracked words');
    Words.captureWord(store, { word: '天気', reading: 'てんき' }, T0);
    const record = Words.setExplanation(store, { word: '天気', reading: 'てんき' }, explanation, T0 + 5);
    assert.deepEqual(plain(record.explanation), {
      at: T0 + 5, sentence: '今日は天気がいい。', locale: 'zh-Hant', translation: '今天天氣很好。',
      points: [{ japanese: '天気', explanation: '天氣' }], note: '',
    });
    assert.deepEqual(plain(record.sentences), ['今日は天気がいい。']);
    assert.equal(Words.setExplanation(store, { word: '天気', reading: 'てんき' }, { ...explanation, locale: 'de' }, T0 + 6), null);
    const [sent] = Words.buildOutbox(store, 'store-a', T0 + 10).changes;
    assert.equal(sent.explanation.translation, '今天天氣很好。');

    // An older copy from the page keeps this browser's; a newer removal there wins.
    const row = { word: '天気', reading: 'てんき', state: 'learning', sentences: ['今日は天気がいい。'] };
    Words.mergeSnapshot(store, [{ ...row, explanation: { ...explanation, at: T0 + 1, translation: '舊的' } }],
      { startedAt: T0 + 10, storeId: 'store-a', at: T0 + 20 });
    assert.equal(store.records['天気\u0000てんき'].explanation.translation, '今天天氣很好。');
    Words.mergeSnapshot(store, [{ ...row, explanation: { at: T0 + 30 } }], { startedAt: T0 + 40, storeId: 'store-a', at: T0 + 50 });
    assert.deepEqual(plain(store.records['天気\u0000てんき'].explanation), {
      at: T0 + 30, sentence: '', locale: '', translation: '', points: [], note: '',
    });
  });

  test(`${browserName} sentence readings travel with the word both ways and survive a page without them`, () => {
    const store = Words.createStore();
    const sentence = '今日は天気がいい。';
    const spans = [[0, 2, 'きょう', ''], [3, 2, 'てんき', '天気\u0000てんき']];
    Words.captureWord(store, { word: '天気', reading: 'てんき', sentence, readings: spans }, T0);
    const [sent] = Words.buildOutbox(store, 'store-a', T0 + 10).changes;
    assert.deepEqual(plain(sent.sentenceReadings), { [sentence]: spans });

    // A page that keeps no readings yet does not erase this browser's.
    Words.mergeSnapshot(store, [{ word: '天気', reading: 'てんき', state: 'learning', sentences: [sentence, '雨の天気。'] }],
      { startedAt: T0 + 10, storeId: 'store-a', at: T0 + 20 });
    assert.deepEqual(plain(store.records['天気\u0000てんき'].sentenceReadings), { [sentence]: spans });

    // The page's own readings come in, checked; invalid spans are dropped.
    Words.mergeSnapshot(store, [{
      word: '天気', reading: 'てんき', state: 'learning', sentences: [sentence, '雨の天気。'],
      sentenceReadings: { '雨の天気。': [[0, 1, 'あめ', ''], [2, 9, 'てんき', '']] },
    }], { startedAt: T0 + 30, storeId: 'store-a', at: T0 + 40 });
    assert.deepEqual(plain(store.records['天気\u0000てんき'].sentenceReadings), {
      [sentence]: spans,
      '雨の天気。': [[0, 1, 'あめ', '']],
    });
  });

  test(`${browserName} a website list longer than 5,000 words keeps every word in this browser`, () => {
    // Regression: the snapshot was cut at 5,000 rows and local words past the cut were dropped.
    const store = Words.createStore();
    Words.captureWord(store, { word: '天気', reading: 'てんき' }, T0 - 10);
    const rows = Array.from({ length: 8000 }, (_, index) => ({ word: `字${index}`, reading: 'じ', state: 'known', changedAt: T0 - 1 }));
    rows.push({ word: '天気', reading: 'てんき', state: 'learning' });
    Words.mergeSnapshot(store, rows, { startedAt: T0, storeId: 'store-a', at: T0 + 1 });
    assert.equal(Object.keys(store.records).length, 8001);
    assert.equal(store.records['天気\u0000てんき'].state, 'learning');
  });

  test(`${browserName} keeps 5,000 learning words, dropping never-reviewed ones first, apart from known words`, () => {
    const store = Words.createStore();
    const reviewed = Words.captureWord(store, { word: '復習', reading: 'ふくしゅう' }, T0);
    reviewed.lastReviewedAt = T0 + 1;
    Words.captureWord(store, { word: '既知', reading: 'きち' }, T0);
    Words.setWordState(store, { word: '既知', reading: 'きち' }, 'known', T0);
    for (let index = 0; index < 5000; index += 1) {
      Words.captureWord(store, { word: `字${index}`, reading: 'じ' }, T0 + 10 + index);
    }
    const learning = Object.values(store.records).filter((record) => record.state === 'learning');
    assert.equal(learning.length, 5000);
    assert.ok(store.records['復習\u0000ふくしゅう'], 'a reviewed word outlasts newer unreviewed ones');
    assert.equal(store.records['字0\u0000じ'], undefined);
    assert.equal(store.records['既知\u0000きち'].state, 'known');
  });

  test(`${browserName} a hidden word stays hidden when it is checked again`, () => {
    const store = Words.createStore();
    Words.captureWord(store, { word: '田中', reading: 'たなか' }, T0);
    Words.setWordState(store, { word: '田中', reading: 'たなか' }, 'ignored', T0 + 1);
    const again = Words.captureWord(store, { word: '田中', reading: 'たなか' }, T0 + 2, { countCheck: true });
    assert.equal(again.state, 'ignored');
    assert.equal(Words.summarize(store, T0 + 3).learning, 0);
  });

  test(`${browserName} an easy word is added only when checked again on a later day`, () => {
    const store = Words.createStore();
    const input = { word: '学校', reading: 'がっこう' };
    assert.equal(Words.captureWord(store, input, T0, { hold: 'easy' }).state, null);
    assert.equal(Words.captureWord(store, input, T0 + 60 * 1000, { hold: 'easy' }).state, null);
    assert.equal(store.records['学校\u0000がっこう'], undefined);
    assert.equal(store.metaDirty, true);
    assert.equal(Words.captureWord(store, input, T0 + DAY, { hold: 'easy' }).state, 'learning');
    // A word that is not easy is added on its first check.
    assert.equal(Words.captureWord(store, { word: '経済', reading: 'けいざい' }, T0, { hold: '' }).state, 'learning');
  });

  test(`${browserName} review first moves a word into Learning, holds 20 words, and syncs with the choice`, () => {
    const store = Words.createStore();
    Words.setWordState(store, { word: '性格', reading: 'せいかく' }, 'known', T0);
    const { record } = Words.setReviewFirst(store, { word: '性格', reading: 'せいかく' }, true, T0 + 1);
    assert.equal(record.state, 'learning');
    assert.equal(record.priorityAt, T0 + 1);
    for (let index = 0; index < 19; index += 1) {
      Words.setReviewFirst(store, { word: `語${index}`, reading: `ご${index}` }, true, T0 + 2);
    }
    assert.equal(Words.setReviewFirst(store, { word: '天気', reading: 'てんき' }, true, T0 + 3).full, true);
    assert.equal(store.records['天気\u0000てんき'], undefined);

    const outbox = Words.buildOutbox(store, null, T0 + 4);
    assert.equal(outbox.changes.find((change) => change.word === '性格').priorityAt, T0 + 1);

    // Becoming Known ends it, and the website's snapshot brings it or leaves it out.
    assert.equal(Words.setWordState(store, { word: '性格', reading: 'せいかく' }, 'known', T0 + 5).priorityAt, undefined);
    Words.mergeSnapshot(store, [
      { word: '映画', reading: 'えいが', state: 'learning', priorityAt: T0 + 6, changedAt: T0 + 6 },
      { word: '天気', reading: 'てんき', state: 'known', priorityAt: T0 + 6, changedAt: T0 + 6 },
    ], { startedAt: T0 + 7, storeId: 'store-a', at: T0 + 8 });
    assert.equal(store.records['映画\u0000えいが'].priorityAt, T0 + 6);
    assert.equal(store.records['天気\u0000てんき'].priorityAt, undefined);
  });
}

for (const browser of ['chrome', 'firefox']) {
  test(`${browser} which words are new follows the reader's marks, then their level and estimate`, () => {
    const sandbox = {};
    for (const file of ['vocab-model.js', 'word-rules.js']) {
      vm.runInNewContext(readFileSync(new URL(`../${browser}/js/${file}`, import.meta.url), 'utf8'), sandbox);
    }
    const { TsukeruWords: Words, TsukeruVocab: Vocab } = sandbox;
    const n2 = { ready: true, ability: Vocab.levelAbility('n2'), level: 'n2' };
    const standing = (surface, jlpt, band, state = null, estimate = n2) => Words.wordStanding({ surface, jlpt, band }, state, estimate);
    assert.equal(standing('思う', '5', '0'), 'known');
    assert.equal(standing('数える', '4', '9'), 'known', 'two levels below N2');
    assert.equal(standing('はい', '5', '0'), 'known');
    for (const kana of ['よー', 'へえ', 'ちゃ']) assert.equal(standing(kana, '', ''), 'known', `${kana} is no word to learn`);
    assert.equal(standing('なつ美', '', ''), '', 'a name says nothing about vocabulary');
    assert.equal(standing('形而上学', '', '20'), 'new');
    // Their own marks win, and an ignored word is never offered.
    assert.deepEqual(['known', 'learning', 'ignored'].map((state) => standing('形而上学', '', '20', state)), ['known', 'learning', '']);
    assert.equal(standing('思う', '5', '0', 'learning'), 'learning');
    // Without a level or enough evidence only their marks count, as before.
    assert.equal(standing('思う', '5', '0', null, { ready: false, ability: 8, level: null }), 'new');
  });
}

for (const browser of ['chrome', 'firefox']) {
  test(`${browser} a clicked word waits only when it is clearly easy, on no word list, or without an entry`, () => {
    const sandbox = {};
    for (const file of ['vocab-model.js', 'word-rules.js']) {
      vm.runInNewContext(readFileSync(new URL(`../${browser}/js/${file}`, import.meta.url), 'utf8'), sandbox);
    }
    const { TsukeruWords: Words, TsukeruVocab: Vocab } = sandbox;
    const n3 = { ready: true, ability: Vocab.levelAbility('n3'), level: 'n3' };
    const hold = (jlpt, band, estimate = n3, entry = true) => Words.lookupHold({ jlpt, band, entry }, estimate);
    assert.equal(hold('5', '0'), 'easy', 'two levels below N3');
    assert.equal(hold('4', '1'), 'easy', 'a common word one level below: needs its band');
    assert.equal(hold('2', '10'), '');
    assert.equal(hold('', '20'), '', 'an unusual word with a frequency (忖度) is worth learning');
    assert.equal(hold('', ''), 'unlisted', 'mostly names');
    assert.equal(hold('5', '0', n3, false), 'noEntry');
    // The estimate alone counts too, once it rests on something.
    assert.equal(hold('4', '1', { ready: true, ability: 20, level: null }), 'easy');
    assert.equal(hold('4', '1', { ready: false, ability: 20, level: null }), '');

    const store = Words.createStore();
    const name = { word: '田中', reading: 'たなか' };
    const first = Words.captureWord(store, name, T0, { hold: 'unlisted' });
    assert.deepEqual([first.state, first.held], [null, 'unlisted']);
    assert.equal(Words.captureWord(store, name, T0 + DAY, { hold: 'unlisted' }).state, 'learning');
    // Nothing to learn from, however often it is looked up; the reader can still add it.
    const other = { word: '海原雄山', reading: 'かいばらゆうざん' };
    for (const day of [0, 1, 2]) assert.equal(Words.captureWord(store, other, T0 + day * DAY, { hold: 'noEntry' }).held, 'noEntry');
    assert.equal(Words.setWordState(store, other, 'learning', T0 + 3 * DAY).state, 'learning');
    assert.equal(Words.captureWord(store, other, T0 + 4 * DAY, { hold: 'noEntry' }).state, 'learning');
  });
}

for (const browser of ['chrome', 'firefox']) {
  test(`${browser} a saved meaning keeps the words of a dictionary text, not their readings`, () => {
    const Words = loadRules(browser);
    assert.equal(Words.withoutReadings('compared to {暇|ひま} or {珈琲|コーヒー}; {1, 2, 3, ...}'), 'compared to 暇 or 珈琲; {1, 2, 3, ...}');
    const store = Words.createStore();
    const word = { word: '余暇', reading: 'よか' };
    Words.captureWord(store, word, T0);
    Words.setDefinition(store, word, 'leisure; {暇|ひま}', T0 + 1);
    assert.equal(store.records['余暇\u0000よか'].definition, 'leisure; 暇');
  });
}
