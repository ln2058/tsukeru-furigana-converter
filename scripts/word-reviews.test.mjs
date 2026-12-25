// Purpose: The popup's reviews keep EZFurigana's schedule and card rules, count each answer once, and reach EZFurigana whatever its version.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const { readFileSync } = process.getBuiltinModule('fs');
const read = (browserName, file) => readFileSync(new URL(`../${browserName}/js/${file}`, import.meta.url), 'utf8');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const T0 = new Date(2026, 9, 7, 9).getTime();
// The middle of the spread: exact intervals.
const random = () => 0.5;
const plain = (value) => JSON.parse(JSON.stringify(value));

for (const browserName of ['chrome', 'firefox']) {
  const sandbox = {};
  vm.runInNewContext(read(browserName, 'word-rules.js'), sandbox);
  const Words = sandbox.TsukeruWords;
  globalThis.TsukeruWords = Words;
  const cards = await import(`data:text/javascript;base64,${Buffer.from(read(browserName, 'review-cards.js')).toString('base64')}`);

  const add = (store, word, reading, extra = {}) => {
    const record = Words.setWordState(store, { word, reading }, 'learning', T0 - 30 * DAY);
    Object.assign(record, extra);
    return record.id;
  };
  const reviewed = { lastReviewedAt: T0 - 5 * DAY, introducedAt: T0 - 9 * DAY, step: 1 };

  test(`${browserName} grades with EZFurigana's intervals: Known after four right answers, five after a miss`, () => {
    const store = Words.createStore();
    const id = add(store, '宿題', 'しゅくだい');
    let at = T0;
    for (const days of [1, 3, 7]) {
      const record = Words.gradeWord(store, id, true, at, { random });
      assert.equal(record.dueAt - at, days * DAY);
      assert.equal(record.state, 'learning');
      at = record.dueAt;
    }
    assert.equal(store.records[id].introducedAt, T0);
    const known = Words.gradeWord(store, id, true, at, { random });
    assert.equal(known.state, 'known');
    // EZFurigana reads a state chosen at the moment of the review as learned by it.
    assert.equal(known.changedAt, known.lastReviewedAt);

    const missedId = add(store, '緊張', 'きんちょう', { step: 3 });
    const missed = Words.gradeWord(store, missedId, false, T0, { random });
    assert.deepEqual([missed.step, missed.lapses, missed.dueAt - T0], [1, 1, 10 * MINUTE]);
    // Right again in the same session: the lowered step stays.
    const again = Words.gradeWord(store, missedId, true, T0 + MINUTE, { relearn: true, random });
    assert.deepEqual([again.step, again.dueAt - T0 - MINUTE], [1, DAY]);
    for (const step of [2, 3, 4]) assert.equal(Words.gradeWord(store, missedId, true, T0 + step * DAY, { random }).step, step);
    assert.equal(store.records[missedId].dueAt - T0 - 4 * DAY, 16 * DAY);
    assert.equal(Words.gradeWord(store, missedId, true, T0 + 30 * DAY, { random }).state, 'known');
    // Longer intervals spread by at most 10%.
    const spreadId = add(store, '性格', 'せいかく', { step: 1 });
    assert.equal(Words.gradeWord(store, spreadId, true, T0, { random: () => 0 }).dueAt - T0, Math.round(2.7 * DAY));
  });

  test(`${browserName} a session leads with Review first, takes 3 new words among reviews, and respects the daily goal`, () => {
    const store = Words.createStore();
    for (let index = 0; index < 9; index += 1) add(store, `校${'一二三四五六七八九'[index]}`, 'こう', { ...reviewed, dueAt: T0 - (index + 1) * MINUTE });
    for (let index = 0; index < 12; index += 1) add(store, `新${'一二三四五六七八九十百千'[index]}`, 'しん', { dueAt: T0 - DAY });
    const first = add(store, '優先', 'ゆうせん', { ...reviewed, dueAt: T0 - MINUTE, priorityAt: T0 - DAY });
    // No reading to ask: EZFurigana reviews these.
    add(store, 'すごい', 'すごい', { dueAt: T0 - 9 * DAY });
    const ids = Words.sessionWords(store, T0);
    assert.equal(ids.length, 7);
    assert.equal(ids[0], first);
    assert.equal(ids.filter((id) => id.startsWith('新')).length, 3);
    assert.ok(!ids.includes('すごい\u0000すごい'));

    const fresh = Words.createStore();
    for (let index = 0; index < 12; index += 1) add(fresh, `新${'一二三四五六七八九十百千'[index]}`, 'しん', { dueAt: T0 - DAY });
    assert.equal(Words.sessionWords(fresh, T0).length, 7);
    fresh.meta.dailyGoal = 5;
    assert.equal(Words.sessionWords(fresh, T0).length, 5);
    Words.sessionWords(fresh, T0).forEach((id) => { fresh.records[id].introducedAt = T0; });
    assert.equal(Words.sessionWords(fresh, T0).length, 0);
    assert.equal(Words.sessionWords(fresh, T0 + DAY).length, 5);
  });

  test(`${browserName} a session resumes, asks a missed word again, counts each answer once and ends the day's badge`, () => {
    const store = Words.createStore();
    const [a, b, c] = [['天気', 'てんき'], ['映画', 'えいが'], ['文化', 'ぶんか']]
      .map(([word, reading], index) => add(store, word, reading, { ...reviewed, dueAt: T0 - (9 - index) * MINUTE }));
    assert.deepEqual(plain(Words.startReview(store, T0).queue.map((entry) => entry.id)), [a, b, c]);
    // Words that fall due before the first answer join.
    const d = add(store, '記録', 'きろく', { ...reviewed, dueAt: T0 });
    assert.equal(Words.startReview(store, T0 + 1).total, 4);

    const first = Words.answerReview(store, a, false, T0 + 2, { random });
    assert.equal(first.record.lapses, 1);
    assert.deepEqual([first.session.done, first.session.right, first.session.queue.at(-1).id], [1, 0, a]);
    // A repeated message, or a second popup, changes nothing.
    assert.equal(Words.answerReview(store, a, true, T0 + 3, { random }).record, null);
    assert.equal(store.records[a].lapses, 1);

    // The popup was closed; EZFurigana reviewed one of the words meanwhile.
    Object.assign(store.records[c], { lastReviewedAt: T0 + 4, dueAt: T0 + DAY });
    const resumed = Words.startReview(store, T0 + 5);
    assert.deepEqual(plain(resumed.queue.map((entry) => entry.id)), [b, d, a]);
    assert.deepEqual([resumed.done, resumed.total], [1, 3]);
    assert.equal(Words.badgeCount(store, T0 + 5), 2);

    Words.answerReview(store, b, true, T0 + 6, { random });
    Words.answerReview(store, d, true, T0 + 7, { random });
    assert.equal(store.meta.reviewedDay, undefined);
    const last = Words.answerReview(store, a, true, T0 + 8, { random });
    assert.deepEqual([last.session.queue.length, last.session.right, last.session.total], [0, 2, 3]);
    assert.equal(last.record.step, 0);
    assert.deepEqual(plain(store.meta.reviewLog), { [Words.dayKey(T0)]: { answers: 4, sessions: 1, firstAt: T0 + 2 } });
    assert.deepEqual(plain(Words.reviewedDays(store.meta)), [Words.dayKey(T0)]);

    // Done for today: another session only when asked for, and no badge.
    add(store, '都市', 'とし', { ...reviewed, dueAt: T0 });
    assert.equal(Words.startReview(store, T0 + 9), null);
    assert.equal(Words.badgeCount(store, T0 + 9), 0);
    assert.equal(Words.startReview(store, T0 + 9, { more: true }).total, 1);
    // Tomorrow starts by itself, with the word EZFurigana made due then.
    assert.equal(Words.startReview(store, T0 + DAY).total, 2);
  });

  test(`${browserName} a word missed every time does not keep a session going forever`, () => {
    const store = Words.createStore();
    const id = add(store, '天気', 'てんき', { dueAt: T0 });
    Words.startReview(store, T0);
    let answers = 0;
    while (Words.answerReview(store, id, false, T0 + answers, { random }).record) answers += 1;
    assert.equal(answers, 3);
  });

  test(`${browserName} reviews reach a page that takes them, and an older page never undoes one`, () => {
    const store = Words.createStore({}, {}, { storeId: 'site', pushedThrough: T0 - 20 * DAY });
    const id = add(store, '天気', 'てんき', { ...reviewed, dueAt: T0 });
    const row = () => { const { source, updatedAt, reviewPending, ...rest } = plain(store.records[id]); return rest; };
    const before = row();
    Words.startReview(store, T0);
    const { record } = Words.answerReview(store, id, false, T0, { random });
    const mine = row();

    const [sent] = Words.buildOutbox(store, 'site', T0 + 10).changes;
    assert.deepEqual(plain(sent.review), {
      step: 0, dueAt: record.dueAt, lastReviewedAt: T0, introducedAt: reviewed.introducedAt, lapses: 1, lapsedAt: T0,
    });
    // An older page ignores the review and answers with its own schedule, without misses.
    const { lapses, introducedAt, ...old } = before;
    Words.mergeSnapshot(store, [old], { startedAt: T0 + 10, storeId: 'site', at: T0 + 11, reviewedDay: Words.dayKey(T0 - DAY) });
    assert.deepEqual([store.records[id].step, store.records[id].dueAt, store.records[id].lapses], [0, record.dueAt, 1]);
    // Its last finished day counts, but never takes back a later one of the popup's.
    assert.equal(store.meta.reviewedDay, Words.dayKey(T0 - DAY));
    store.meta.reviewedDay = Words.dayKey(T0);
    Words.mergeSnapshot(store, [old], { startedAt: T0 + 11, storeId: 'site', at: T0 + 12, reviewedDay: Words.dayKey(T0 - DAY) });
    assert.equal(store.meta.reviewedDay, Words.dayKey(T0));
    // The same old snapshot again writes nothing, so the exchange does not repeat itself.
    store.dirtyRecords.clear();
    Words.mergeSnapshot(store, [old], { startedAt: T0 + 12, storeId: 'site', at: T0 + 13 });
    assert.equal(store.dirtyRecords.size, 0);
    assert.equal(Words.buildOutbox(store, 'site', T0 + 14).changes.length, 0);

    // Once the page takes reviews it is sent again, with the day's totals, and then no more.
    const outbox = Words.buildOutbox(store, 'site', T0 + 15, { reviews: true });
    assert.equal(outbox.changes[0].review.lastReviewedAt, T0);
    assert.deepEqual(plain(outbox.reviewDays), [{ day: Words.dayKey(T0), answers: 1, sessions: 0, firstAt: T0 }]
      .map((day) => ({ ...day, ...plain(store.meta.reviewLog)[day.day] })));
    Words.mergeSnapshot(store, [mine], { startedAt: T0 + 15, storeId: 'site', at: T0 + 16, reviews: true, dailyGoal: 20 });
    assert.equal(store.records[id].reviewPending, undefined);
    assert.equal(store.records[id].step, 0);
    assert.equal(store.meta.dailyGoal, 20);
    assert.equal(Words.buildOutbox(store, 'site', T0 + 17, { reviews: true }).changes.length, 0);

    // A later review on EZFurigana wins.
    const later = { ...mine, step: 3, lastReviewedAt: T0 + DAY, dueAt: T0 + 8 * DAY };
    Words.mergeSnapshot(store, [later], { startedAt: T0 + 2 * DAY, storeId: 'site', at: T0 + 2 * DAY, reviews: true });
    assert.equal(store.records[id].step, 3);
  });

  test(`${browserName} a word is typed at its last step, so it never becomes Known by a guess`, () => {
    const card = (step, lapses = 0, word = '優秀', reading = 'ゆうしゅう') => cards.cardFor({ word, reading, step, lapses });
    for (const [step, lapses, kind] of [[0, 0, 'choice'], [2, 0, 'choice'], [3, 0, 'typed'], [2, 1, 'choice'], [3, 1, 'typed'], [4, 1, 'typed']]) {
      assert.equal(card(step, lapses).kind, kind, `step ${step}, ${lapses} misses`);
    }
    for (let round = 0; round < 40; round += 1) {
      const { choices, answer } = card(0);
      assert.equal(new Set(choices).size, 4);
      assert.equal(choices[answer], 'ゆうしゅう');
      // Every choice keeps the kana the word shows.
      const verb = card(0, 0, '話しかける', 'はなしかける');
      assert.ok(verb.choices.every((text) => /しかける$/.test(text)), verb.choices.join());
    }
    assert.equal(cards.cardFor({ word: 'すごい', reading: 'すごい', step: 0 }), null);
  });

  test(`${browserName} a short word's choices fill up with the reader's other words, else it is typed`, () => {
    const color = { word: '色', reading: 'いろ', step: 0 };
    assert.equal(cards.cardFor(color).kind, 'typed');
    const pool = [['色', 'しょく'], ['花', 'はな'], ['山', 'やま'], ['文化祭', 'ぶんかさい'], ['川', 'かわ'], ['話す', 'はなす']]
      .map(([word, reading]) => ({ word, reading }));
    const { kind, choices } = cards.cardFor(color, { pool });
    assert.equal(kind, 'choice');
    // Never another reading of the word itself, nor one far too long to be it.
    assert.ok(!choices.includes('しょく') && !choices.includes('ぶんかさい'));
    // 貸す shows its す, so はな is never offered for it, but はなす can be.
    const lend = cards.cardFor({ word: '貸す', reading: 'かす', step: 0 }, { pool });
    assert.ok(lend.choices.includes('はなす') && lend.choices.every((text) => text.endsWith('す')));
  });

  test(`${browserName} typed readings are accepted in kana and every common romaji spelling`, () => {
    const right = [
      ['ゆうしゅう', ['ゆうしゅう', 'ユウシュウ', 'yuushuu', 'yuusyuu', ' YUUSHUU ']], ['とうきょう', ['toukyou', 'tookyoo']],
      ['しんいち', ["shin'ichi", 'shinnichi', 'shinichi']], ['こんにちは', ['konnichiha', 'konnnichiha']], ['ちぢむ', ['chidimu', 'chijimu']],
      ['まっちゃ', ['maccha', 'matcha']], ['ざっし', ['zasshi', 'zassi']],
    ];
    right.forEach(([reading, forms]) => forms.forEach((form) => assert.ok(cards.readingMatches(form, reading), `${form}: ${reading}`)));
    [['ゆうしゅう', 'yushu'], ['ゆうしゅう', ''], ['ざっし', 'zashi'], ['いろ', 'iro no']].forEach(([reading, form]) => {
      assert.equal(cards.readingMatches(form, reading), false, `${form}: ${reading}`);
    });
  });
}
