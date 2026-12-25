/*
Module: popup-anki
Purpose: "Send to Anki", one line at the top of My Words: how many words are ready, sending them to Anki on this computer or saving them as a file, and turning Anki desktop on.

Inputs:
- The background's Anki answers (`ankiStatus`, `ankiSend`, `ankiFile`, `ankiSaved`, `ankiDirect`) and `ankiProgress` messages.
- Clicks on the card's buttons and on Export to Anki in the list's Export menu; `ankiSignInClosed`, `ankiEmptyClosed` and `ankiCardsClosed` in local storage.

Outputs:
- The card's text, progress and result; an .apkg file saved by the browser.

Side Effects:
- Asks the browser for the optional permission to reach AnkiConnect on this computer, only from the reader's click.
- Remembers that the card was closed, and in which state: the sign-in offer comes back once the reader is signed in, the card without new cards when there are some, the card past the month's limit when cards are left again. Closed with cards to send, it stays closed. Export to Anki always brings it back. Finished cards waiting to be saved cannot be closed, as they are already counted.

Failure Modes:
- Every refusal has its own sentence and leaves the cards new; a deck Anki did not take, or one finished after the popup closed, waits here and can be sent or saved without using more cards.

Security Notes:
- The permission covers only this computer (127.0.0.1). Text is set as text; the file is made from the background's bytes.
*/
import { t } from './popup-settings.js';
import { planLink } from './popup-plus.js';

const ANKI_ORIGIN = 'http://127.0.0.1/*';
const ANKI_CONNECT_PAGE = 'https://ankiweb.net/shared/info/2055492159';
const SIGN_IN_CLOSED_KEY = 'ankiSignInClosed';
const EMPTY_CLOSED_KEY = 'ankiEmptyClosed';
// 'cards' or 'limit': what the card with new cards was closed as.
const CARDS_CLOSED_KEY = 'ankiCardsClosed';
const CLOSED_KEYS = [SIGN_IN_CLOSED_KEY, EMPTY_CLOSED_KEY, CARDS_CLOSED_KEY];
let status = null;
let busy = false;
let signInClosed = false;
let emptyClosed = false;
let cardsClosed = '';
let buildingTimer = 0;
let moreOpen = false;
const BUILDING_POLL_MS = 1500;
const LOW_SHARE = 0.2;

const el = (id) => document.getElementById(id);

async function ask(message) {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (_) {
    return { success: false, error: 'anki_unavailable' };
  }
}

/** The card's main line for a status. */
export function ankiSummary(state) {
  if (!state?.connected) return t('anki_sign_in', undefined, 'Sign in free to send your words to Anki.');
  if (state.newCards == null && !state.waiting) return t('anki_unavailable', undefined, "Anki export isn't available right now.");
  if (state.waiting) return t('anki_waiting', [String(state.waiting)], `${state.waiting} cards are ready`);
  if (!state.newCards) return t('anki_none_new', undefined, 'No new cards. Words you look up become cards here.');
  if (state.newCards === 1) return t('anki_new_one', undefined, '1 word ready for Anki');
  return t('anki_new_cards', [String(state.newCards)], `${state.newCards} words ready for Anki`);
}

/** Why sending failed, and what to do. */
export function ankiProblem(error) {
  switch (error) {
    case 'anki_closed': return t('anki_problem_closed', undefined, 'Anki did not answer. Open Anki, and check that the AnkiConnect add-on is installed.');
    case 'anki_denied': return t('anki_problem_denied', undefined, 'Anki needs your permission once. Press the button again and allow it in Anki.');
    case 'card_limit': return t('anki_problem_limit', undefined, "You've used this month's Anki cards.");
    case 'account_required': return t('anki_sign_in', undefined, 'Sign in free to send your words to Anki.');
    case 'nothing_new': return t('anki_none_new', undefined, 'No new cards. Words you look up become cards here.');
    case 'rate_limited': return t('anki_problem_busy', undefined, 'Too many decks for now. Please try again later.');
    default: return t('anki_problem_failed', undefined, "That didn't finish. Your cards are still here; please try again.");
  }
}

/** This popup is waiting for a deck, or one it did not start is still being built. */
function working() {
  return busy || status?.building === true;
}

/** What the card is about now: 'signIn', 'waiting' (finished cards), 'cards', 'limit' (new cards, none left this month) or 'empty'. */
function cardState() {
  if (status?.connected !== true) return 'signIn';
  if (status.waiting > 0) return 'waiting';
  if (!(status.newCards > 0)) return 'empty';
  return status.limit && status.used >= status.limit ? 'limit' : 'cards';
}

/** Whether the reader closed the card as it is now. */
function closedNow() {
  switch (cardState()) {
    case 'signIn': return signInClosed;
    case 'empty': return emptyClosed;
    case 'cards': return cardsClosed === 'cards';
    case 'limit': return cardsClosed !== '';
    default: return false;
  }
}

/** Whether little of the month's allowance is left; until then its figures wait behind More. */
function runningLow(left, limit) {
  return left <= limit * LOW_SHARE;
}

function render(note = '') {
  const card = el('ankiCard');
  if (!card) return;
  const ready = status?.connected === true && (status.waiting > 0 || status.newCards > 0);
  el('ankiCardTitle').textContent = ankiSummary(status);
  const remaining = status?.limit ? Math.max(0, status.limit - status.used) : 0;
  const left = status?.limit ? t('anki_left', [String(remaining), String(status.limit)], `${remaining} of ${status.limit} left this month`) : '';
  const low = Boolean(status?.limit) && runningLow(remaining, status.limit);
  const about = status?.building
    ? t('anki_building', undefined, 'Building your cards…')
    : status?.waiting ? t('anki_waiting_note', undefined, 'They are already counted, so saving or sending them uses no more cards.') : low ? left : '';
  el('ankiCardText').textContent = note || (status?.connected ? about : '');
  const send = el('ankiCardSend');
  send.hidden = working() || (status?.connected === true && !ready);
  send.textContent = !status?.connected
    ? t('supporter_sign_in', undefined, 'Sign in')
    : status.direct ? t('anki_send', undefined, 'Send to Anki') : t('anki_save_file', undefined, 'Save file');
  el('ankiCardFile').hidden = working() || !ready || !status.direct;
  const direct = el('ankiCardDirect');
  direct.hidden = working() || !status?.connected;
  direct.textContent = status?.direct
    ? t('anki_direct_off', undefined, 'Stop sending to Anki desktop')
    : t('anki_direct_on', undefined, 'Send straight to Anki desktop');
  el('ankiCardQuota').textContent = low ? '' : left;
  // The month's figures and the desktop connection: for readers who use Anki, one press away.
  const more = el('ankiCardMore');
  more.hidden = working() || !status?.connected;
  more.setAttribute('aria-expanded', String(moreOpen && !more.hidden));
  el('ankiCardExtra').hidden = more.hidden || !moreOpen;
  el('ankiCardClose').hidden = working() || cardState() === 'waiting';
  card.setAttribute('aria-busy', String(working()));
  // The result of what the reader just did always shows.
  card.hidden = !note && !working() && closedNow();
}

function offerPlus() {
  const link = el('ankiCardOffer');
  const offer = planLink('extension_anki');
  link.href = offer.href;
  link.textContent = offer.label;
  link.hidden = false;
  Promise.resolve(chrome.runtime.sendMessage({ action: 'promptViewed', placement: 'extension_anki' })).catch(() => {});
}

function saveFile({ base64, name }) {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function run(action) {
  if (busy) return;
  busy = true;
  el('ankiCardOffer').hidden = true;
  render(t('anki_building', undefined, 'Building your cards…'));
  const answer = await ask({ action });
  busy = false;
  let note;
  if (answer?.success) {
    if (action === 'ankiFile') {
      saveFile(answer);
      // Until this answer the background keeps the deck, for a popup that closed too early.
      await ask({ action: 'ankiSaved', id: answer.id });
    }
    note = action === 'ankiFile'
      ? t('anki_file_done', [String(answer.cards)], `Saved ${answer.cards} cards. Open the file to add them to Anki.`)
      : t('anki_sent_count', [String(answer.cards)], `Sent ${answer.cards} cards to Anki.`);
  } else {
    note = ankiProblem(answer?.error);
    if (answer?.error === 'card_limit') offerPlus();
  }
  status = await ask({ action: 'ankiStatus' });
  render(note);
}

async function toggleDirect() {
  if (status?.direct) {
    await ask({ action: 'ankiDirect', on: false });
    status = await ask({ action: 'ankiStatus' });
    render();
    return;
  }
  // The browser asks only while this click is being handled, so nothing may come before it.
  const allowed = await chrome.permissions.request({ origins: [ANKI_ORIGIN] }).catch(() => false);
  if (!allowed) return;
  render(t('anki_allow_in_anki', undefined, 'Allow Tsukeru in the window Anki shows.'));
  const answer = await ask({ action: 'ankiDirect', on: true });
  status = await ask({ action: 'ankiStatus' });
  render(answer?.success ? t('anki_direct_ready', undefined, 'Connected to Anki on this computer.') : ankiProblem(answer?.error));
  el('ankiCardHelp').hidden = answer?.success === true;
}

export async function refreshAnkiCard() {
  if (busy) return;
  const stored = await chrome.storage.local.get(CLOSED_KEYS).catch(() => ({}));
  signInClosed = stored?.[SIGN_IN_CLOSED_KEY] === true;
  emptyClosed = stored?.[EMPTY_CLOSED_KEY] === true;
  cardsClosed = ['cards', 'limit'].includes(stored?.[CARDS_CLOSED_KEY]) ? stored[CARDS_CLOSED_KEY] : '';
  status = await ask({ action: 'ankiStatus' });
  render();
  // A deck started before the popup was closed: show it as soon as it is ready.
  clearTimeout(buildingTimer);
  if (status?.building) buildingTimer = setTimeout(refreshAnkiCard, BUILDING_POLL_MS);
}

/** Close the card as it is now; `closedNow` says when it comes back. */
function closeCard() {
  const state = cardState();
  if (state === 'waiting') return;
  let closed;
  if (state === 'signIn') {
    signInClosed = true;
    closed = { [SIGN_IN_CLOSED_KEY]: true };
  } else if (state === 'empty') {
    emptyClosed = true;
    closed = { [EMPTY_CLOSED_KEY]: true };
  } else {
    cardsClosed = state;
    closed = { [CARDS_CLOSED_KEY]: state };
  }
  el('ankiCard').hidden = true;
  chrome.storage.local.set(closed).catch(() => {});
}

/** Export to Anki in the Export menu: bring the card back, closed or not, and make the new cards there. */
async function exportToAnki() {
  el('ankiExportBtn').closest('details')?.removeAttribute('open');
  await chrome.storage.local.remove(CLOSED_KEYS).catch(() => {});
  await refreshAnkiCard();
  const card = el('ankiCard');
  card.scrollIntoView({ block: 'center' });
  card.focus({ preventScroll: true });
  // Signed out, or without new cards, the card itself says what to do.
  if (status?.connected && (status.waiting > 0 || status.newCards > 0) && !working()) {
    await run(status.direct ? 'ankiSend' : 'ankiFile');
  }
}

export function initAnkiCard() {
  if (!el('ankiCard')) return;
  el('ankiCardHelp').href = ANKI_CONNECT_PAGE;
  el('ankiCardSend').addEventListener('click', () => {
    if (!status?.connected) window.open(TsukeruI18n.signInUrl('tsukeru_connect'), '_blank', 'noopener,noreferrer');
    else run(status.direct ? 'ankiSend' : 'ankiFile');
  });
  el('ankiCardFile').addEventListener('click', () => run('ankiFile'));
  el('ankiCardMore').addEventListener('click', () => {
    moreOpen = !moreOpen;
    render(el('ankiCardText').textContent);
  });
  el('ankiCardClose').addEventListener('click', closeCard);
  el('ankiExportBtn')?.addEventListener('click', () => { void exportToAnki(); });
  el('ankiCardDirect').addEventListener('click', toggleDirect);
  document.querySelector('.tab-btn[data-tab="words"]')?.addEventListener('click', () => { void refreshAnkiCard(); });
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.id !== chrome.runtime.id || message?.action !== 'ankiProgress' || !working()) return;
    el('ankiCardText').textContent = t('anki_progress', [String(message.done), String(message.total)], `${message.done} of ${message.total} cards`);
  });
}
