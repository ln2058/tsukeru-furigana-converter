/*
Module: popup-word-review
Purpose: Ask the due words at the top of My Words: "Do you remember this word?", its reading among four choices or typed (review-cards), then the next word in the same place, and a short line once the session is done. The card keeps its place and size when an answer shows, and the word lists step aside from the second word on, since they show readings.

Inputs:
- The review session, its answers and the streak from the background store (`wordsReviewStart`, `wordsReviewAnswer`), and the word records popup-vocab loads.
- Choices, typed readings and keys (1-4 to choose, any letter to start typing).

Outputs:
- The card, the review strip's finished and closed states, and one graded answer per word.

Side Effects:
- Each answer is stored at once, so a popup closed half way carries on with the same words.
- A word without a saved meaning is looked up in the dictionary once it is answered.

Failure Modes:
- Without a session (no due words with a reading to ask, or no answer from the background) the strip shows as before, with its link to EZFurigana.
- An answer that could not be stored says so, and the word is asked again.

Security Notes:
- Words, readings, sentences and meanings are written with textContent only.
*/
import { cardFor, readingMatches, romajiToHiragana } from './review-cards.js';
import { savedWordOpen } from './popup-dictionary.js';
import { showNotice, t } from './popup-settings.js';
import {
  cardSentence, ezfuriganaUrl, listenButton, loadMyWords, renderSentence, savedMeaning, setAskedWord, setReviewHook,
} from './popup-vocab.js';

// A second click or a held Enter right after an answer must not skip it, nor press
// what takes the button's place: the lists come back under the pointer.
const CONTINUE_AFTER_MS = 250;
const LISTS_AFTER_MS = 600;

const byId = (id) => document.getElementById(id);

// The session as the background last described it, and the card on screen ({ record, again, question, answered }).
let review = null;
let card = null;
// The session after the answer on screen, shown by Continue.
let upcoming = null;
// The finished session's score and streak, until the popup closes.
let finished = null;
// The reader closed the card, or asked for more words after today's session.
let closed = false;
let wantsMore = false;
let answeredAt = 0;

async function send(message) {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (error) {
    console.warn('Tsukeru: review request failed', error?.message);
    return null;
  }
}

/** Ask for the session, unless an answer is still on screen. */
async function load() {
  if (card?.answered) return;
  const response = await send({ action: 'wordsReviewStart', more: wantsMore });
  review = response?.success ? response.review : null;
}

function setReviewing(on) {
  const tab = byId('words-tab');
  if (on) {
    tab.dataset.reviewing = 'true';
  } else if (tab.dataset.reviewing) {
    tab.dataset.reviewing = 'ending';
    setTimeout(() => { if (tab.dataset.reviewing === 'ending') delete tab.dataset.reviewing; }, LISTS_AFTER_MS);
  }
}

function streakText(streak) {
  if (!streak?.count) return '';
  return streak.count === 1
    ? t('discover_streak_one', undefined, '1-day streak')
    : t('discover_streak_many', [String(streak.count)], `${streak.count}-day streak`);
}

/** The strip in the card's place: words waiting after a close, or today's session done. */
function renderStrip() {
  const strip = byId('wordReviewStrip');
  const start = byId('startReviewLink');
  const more = byId('reviewMoreBtn');
  const ways = byId('reviewWaysLink');
  const done = Boolean(review?.finishedToday && !review.record);
  strip.hidden = false;
  strip.dataset.done = String(done);
  // The popup asks the words itself; the link stays for words only EZFurigana can ask (kana-only ones).
  strip.dataset.here = String(Boolean(review?.record));
  more.hidden = !(done && review.more);
  ways.hidden = !done;
  if (!done) return;
  start.hidden = true;
  ways.href = ezfuriganaUrl('#review');
  byId('wordReviewStripTitle').textContent = t('review_done', undefined, 'Done for now');
  more.textContent = t('review_more', [String(review.more)], `Review ${review.more} more`);
  if (finished) {
    const score = t('review_score', [String(finished.right), String(finished.total)], `You remembered ${finished.right} of ${finished.total}`);
    byId('wordReviewStripMeta').textContent = [score, streakText(finished.streak)].filter(Boolean).join('\n');
  }
}

/** Draw what My Words opens with: the card while a word waits, else the strip. Called with the freshly loaded records. */
function render({ records }) {
  if (card?.answered) return;
  if (!review?.record || closed) {
    card = null;
    setAskedWord('');
    setReviewing(false);
    byId('wordReview').hidden = true;
    renderStrip();
    return;
  }
  byId('wordReviewStrip').hidden = true;
  // The same word again (the list was reloaded): keep the choices and what was typed.
  if (card && card.record.id === review.record.id && card.again === review.again) return;
  showCard(records);
}

function showCard(records) {
  const { record } = review;
  card = { record, again: review.again, question: cardFor(record, { pool: records }), answered: false };
  const { question } = card;
  const root = byId('wordReview');
  root.hidden = false;
  root.dataset.answered = 'false';
  delete root.dataset.result;
  setAskedWord(record.id);
  // A missed word asked again is not a new one: the count stays at the last.
  const place = Math.min(review.done + (review.again ? 0 : 1), review.total);
  byId('wordReviewProgress').textContent = `${place} / ${review.total}`;
  byId('wordReviewReading').textContent = '';
  byId('wordReviewWord').textContent = record.word;
  byId('wordReviewListen').replaceChildren();
  const sentence = cardSentence(record);
  byId('wordReviewSentence').hidden = !sentence;
  renderSentence(byId('wordReviewSentence'), sentence, record.word);
  const hint = byId('wordReviewHint');
  hint.textContent = question.kind === 'choice'
    ? t('review_choose_reading', undefined, 'Choose the reading')
    : t('review_type_reading', undefined, 'Type the reading');
  hint.removeAttribute('title');
  byId('wordReviewVerdict').textContent = '';
  byId('wordReviewNote').textContent = '';
  byId('wordReviewDontKnow').hidden = false;
  byId('wordReviewContinue').hidden = true;
  const choices = byId('wordReviewChoices');
  const typed = byId('wordReviewTyped');
  choices.hidden = question.kind !== 'choice';
  typed.hidden = question.kind !== 'typed';
  if (question.kind === 'choice') {
    choices.replaceChildren(...question.choices.map((text, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'word-review-choice';
      const key = document.createElement('kbd');
      key.setAttribute('aria-hidden', 'true');
      key.textContent = String(index + 1);
      const label = document.createElement('span');
      label.lang = 'ja';
      label.textContent = text;
      button.append(key, label);
      button.addEventListener('click', () => { void choose(index); });
      return button;
    }));
  } else {
    const input = byId('wordReviewInput');
    input.value = '';
    input.readOnly = false;
    delete input.dataset.result;
    byId('wordReviewCheck').disabled = true;
  }
}

/** Show the answer at once, store it, then let the reader go on. */
async function answer(correct) {
  const current = card;
  current.answered = true;
  answeredAt = Date.now();
  const { record, question } = current;
  const root = byId('wordReview');
  root.dataset.answered = 'true';
  root.dataset.result = correct ? 'correct' : 'wrong';
  byId('wordReviewReading').textContent = question.reading;
  byId('wordReviewListen').replaceChildren(listenButton(record));
  byId('wordReviewDontKnow').hidden = true;
  byId('wordReviewVerdict').textContent = correct
    ? t('review_correct', undefined, 'Correct')
    : t('review_answer', [question.reading], `Answer: ${question.reading}`);
  byId('wordReviewHint').textContent = '';
  setAskedWord('');
  const proceed = byId('wordReviewContinue');
  proceed.hidden = false;
  proceed.disabled = true;
  void showMeaning(current);
  const response = await send({ action: 'wordsReviewAnswer', id: record.id, remembered: correct });
  proceed.disabled = false;
  proceed.focus();
  // Another popup may have answered this word already: its session goes on from there.
  upcoming = response?.review || null;
  if (!response) {
    showNotice(t('review_not_saved', undefined, 'This answer could not be saved. The word will be asked again.'), 'error');
    return;
  }
  if (response.state === 'known') byId('wordReviewNote').textContent = t('review_now_known', undefined, 'You know this word now');
  else if (response.comesBack) byId('wordReviewNote').textContent = t('review_comes_back', undefined, 'This word comes back later in this review.');
  if (response.success && !upcoming.record) {
    finished = { right: upcoming.right, total: upcoming.total, streak: response.streak };
  }
}

async function showMeaning(current) {
  const meaning = await savedMeaning(current.record);
  if (card !== current || !meaning) return;
  const hint = byId('wordReviewHint');
  hint.textContent = meaning;
  hint.title = meaning;
}

async function choose(index) {
  if (!card || card.answered || card.question.kind !== 'choice') return;
  const { question } = card;
  Array.from(byId('wordReviewChoices').children).forEach((button, at) => {
    button.disabled = true;
    if (at === question.answer) button.dataset.result = 'correct';
    else if (at === index) button.dataset.result = 'wrong';
  });
  await answer(index === question.answer);
}

async function checkTyped() {
  if (!card || card.answered || card.question.kind !== 'typed') return;
  const input = byId('wordReviewInput');
  if (!input.value.trim()) return;
  const correct = readingMatches(input.value, card.question.reading);
  input.value = romajiToHiragana(input.value.trim());
  input.dataset.result = correct ? 'correct' : 'wrong';
  input.readOnly = true;
  byId('wordReviewCheck').disabled = true;
  await answer(correct);
}

function dontKnow() {
  if (!card || card.answered) return;
  if (card.question.kind === 'choice') void choose(-1);
  else {
    const input = byId('wordReviewInput');
    input.value = '';
    input.readOnly = true;
    byId('wordReviewCheck').disabled = true;
    void answer(false);
  }
}

async function proceed() {
  if (!card?.answered || Date.now() - answeredAt < CONTINUE_AFTER_MS) return;
  card = null;
  review = upcoming;
  upcoming = null;
  if (review?.record) {
    wantsMore = false;
    setReviewing(true);
  }
  // Reload the lists: the answer moved the word, and may have moved it to Known.
  await loadMyWords({ keepRows: true });
  const scroller = document.querySelector('.content');
  if (scroller) scroller.scrollTop = 0;
  // Someone answering keeps the keyboard; the finished strip takes it so it is read out.
  if (card?.question.kind === 'typed') byId('wordReviewInput').focus();
  else if (card) byId('wordReview').focus();
  else {
    wantsMore = false;
    byId('wordReviewStrip').focus();
  }
}

function close() {
  closed = true;
  if (card?.answered) {
    review = upcoming;
    upcoming = null;
  }
  card = null;
  void loadMyWords({ keepRows: true }).then(() => byId('wordReviewStrip').focus());
}

async function open({ more = false } = {}) {
  closed = false;
  wantsMore = more;
  if (more) finished = null;
  await loadMyWords({ keepRows: true });
  if (card?.question.kind === 'typed') byId('wordReviewInput').focus();
  else if (card) byId('wordReview').focus();
}

/** Keys while the card shows and nothing else has the keyboard (a field, the dictionary): 1-4 choose, a letter starts the typed answer. */
function onKey(event) {
  if (!card || card.answered || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  if (!byId('words-tab').classList.contains('active')) return;
  const { target } = event;
  // The tab that opened My Words keeps the focus after a click.
  if (target !== document.body && !byId('words-tab').contains(target) && !target.closest?.('.tab-btn')) return;
  if (savedWordOpen()) return;
  if (target.closest?.('input, textarea, select, [contenteditable]')) return;
  if (card.question.kind === 'choice') {
    const index = ['1', '2', '3', '4'].indexOf(event.key);
    if (index < 0) return;
    event.preventDefault();
    void choose(index);
  } else if (/^[a-z]$/i.test(event.key)) {
    // The letter itself lands in the field.
    byId('wordReviewInput').focus();
  }
}

export function initWordReview() {
  setReviewHook({ load, render });
  const input = byId('wordReviewInput');
  input.addEventListener('input', () => { byId('wordReviewCheck').disabled = !input.value.trim(); });
  byId('wordReviewTyped').addEventListener('submit', (event) => {
    event.preventDefault();
    void checkTyped();
  });
  byId('wordReviewDontKnow').addEventListener('click', dontKnow);
  byId('wordReviewContinue').addEventListener('click', () => { void proceed(); });
  byId('wordReviewClose').addEventListener('click', close);
  byId('reviewMoreBtn').addEventListener('click', () => { void open({ more: true }); });
  byId('startReviewLink').addEventListener('click', (event) => {
    if (!review?.record) return;
    event.preventDefault();
    void open({ more: wantsMore });
  });
  document.addEventListener('keydown', onKey);
}
