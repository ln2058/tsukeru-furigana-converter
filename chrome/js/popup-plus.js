/*
Module: popup-plus
Purpose: Tsukeru Plus in the popup: which plan its links name, the Plus view (Free beside Plus), the free trial, today's page characters, AI-checked readings on This page, the first-run and "What's new" notes, and the reader's own AI switch.

Inputs:
- The background's `getPlusPlan` answer (figures, page characters, connection) and `startPlusTrial`.
- The active page's `getPageAi` answer (untrusted page text), and `setAiMarks`.
- `whatsNew`, `firstRun` and the usage record (days with furigana) in local storage and `aiReadings` in synced settings.

Outputs:
- `plusPlan()`, `planLink(placement)`, `renderPlusView()`, the plan table and notes the Supporter view shares (`planTable()`, `planRowNote()`, `orderPlusRows()`, `videoWordsRow()`), `pageAllowanceText()` and `refreshPageAi()` for the popup's other modules.

Side Effects:
- Starts the trial when the reader presses its button; clears the one-time notes once closed, and the first-run note once furigana has worked.
- Notes shown offers for the anonymous usage counters (`promptViewed`).

Failure Modes:
- Without figures, or while Plus is not on sale, everything names Supporter as before 5.0.
- A page that does not answer leaves the AI card hidden.

Security Notes:
- Page words are set as text, bounded in number and length. Links go only to fixed EZFurigana pages.
*/
import { getActiveTab, pageCardShown, showNotice, t } from './popup-settings.js';
import { REVIEW_USAGE_KEY } from './review-prompt.js';

let plan = { perks: null, page: null, status: null };
let planRequest = null;

/** Ask the background for the plan; `fresh` after something changed. */
export function loadPlusPlan({ fresh = false } = {}) {
  if (!planRequest || fresh) {
    planRequest = Promise.resolve()
      .then(() => chrome.runtime.sendMessage({ action: 'getPlusPlan' }))
      .then((answer) => {
        if (answer?.success) plan = { perks: answer.perks || null, page: answer.page || null, status: answer.status || null };
        return plan;
      })
      .catch(() => plan);
  }
  return planRequest;
}

export function plusPlan() {
  return plan;
}

export function plusOffered() {
  return plan.perks?.offered === true;
}

/** Where an upgrade link goes and what it says. */
export function planLink(placement) {
  return plusOffered()
    ? { href: TsukeruI18n.websiteUrl(`/tsukeru-plus?from=tsukeru&placement=${placement}`), label: t('plus_see', undefined, 'See Tsukeru Plus') }
    : { href: TsukeruI18n.websiteUrl(`/pricing?from=tsukeru&placement=${placement}`), label: t('supporter_become', undefined, 'Become a Supporter') };
}

function noteShown(placement) {
  try {
    Promise.resolve(chrome.runtime.sendMessage({ action: 'promptViewed', placement })).catch(() => {});
  } catch (_) { /* The popup is closing. */ }
}

const count = (value) => Number(value).toLocaleString(TsukeruI18n.language());

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}

/** Today's page characters, for the account card; '' while there is no limit to speak of. */
export function pageAllowanceText() {
  const page = plan.page;
  if (!page?.limit) return '';
  return page.state === 'done'
    ? t('page_popup_done', [count(page.limit)], `Pages: today's ${count(page.limit)} characters are used`)
    : t('page_popup_left', [count(Math.max(0, page.limit - page.used)), count(page.limit)], `Pages: ${count(Math.max(0, page.limit - page.used))} of ${count(page.limit)} characters left today`);
}

/** The trial's last day as the reader writes dates. */
export function trialEndText(trialUntil) {
  const days = Math.max(1, Math.ceil((trialUntil * 1000 - Date.now()) / 86400000));
  return t('plus_trial_left', [String(days)], `Free trial: ${days} days left`);
}

// ── The Plus view ────────────────────────────────────────────────────────────

/** A video's new words: the same row for Plus and for Supporter, which both have all of them. */
export function videoWordsRow() {
  return {
    id: 'words',
    title: t('plus_row_words', undefined, 'New words from a video'),
    text: t('plus_row_words_text', undefined, 'Add them all to My Words or Anki at once, each with the subtitle it came from.'),
    free: t('plus_cell_first_words', ['5'], 'First 5 words'),
    plus: t('plus_cell_all_words', undefined, 'All of them'),
  };
}

/** The rows of the view; each has a free and a Plus cell, or null while its feature is off. */
export function plusRows(perks) {
  if (!perks) return [];
  const none = '—';
  return [
    perks.aiWords && {
      id: 'ai',
      title: t('plus_row_ai', undefined, 'AI-checked readings'),
      text: t('plus_row_ai_text', undefined, 'Our own AI model reads the sentence to choose between readings, like 人気 (にんき or ひとけ).'),
      free: none,
      plus: t('plus_cell_ai', undefined, 'Every page and video'),
    },
    perks.pageChars && {
      id: 'pages',
      title: t('plus_row_pages', undefined, 'Furigana on pages'),
      free: t('plus_cell_chars', [count(perks.pageChars.free)], `${count(perks.pageChars.free)} characters a day`),
      plus: t('supporter_view_captions_supporter', undefined, 'No daily limit'),
    },
    {
      id: 'video',
      title: t('supporter_view_captions', undefined, 'Video captions'),
      free: t('supporter_view_captions_free', [count(perks.captions.free)], `${count(perks.captions.free)} min a day`),
      plus: t('supporter_view_captions_supporter', undefined, 'No daily limit'),
    },
    videoWordsRow(),
    perks.anki && {
      id: 'anki',
      title: t('plus_row_anki', undefined, 'Anki cards'),
      free: t('plus_cell_month', [count(perks.anki.free)], `${count(perks.anki.free)} a month`),
      plus: t('plus_cell_month', [count(perks.anki.plus)], `${count(perks.anki.plus)} a month`),
    },
    perks.explain && {
      id: 'explain',
      title: t('supporter_view_explain', undefined, 'Explain a sentence'),
      free: t('supporter_view_explain_free', [count(perks.explain.free)], `${count(perks.explain.free)} a week`),
      plus: t('plus_cell_up_to_day', [count(perks.explain.plus)], `Up to ${count(perks.explain.plus)} a day`),
    },
    perks.dictionary && TsukeruI18n.language() !== 'en' && {
      id: 'dictionary',
      title: t('supporter_view_dictionary', undefined, 'Dictionary in your language'),
      free: t('supporter_view_dictionary_free', [count(perks.dictionary.free)], `${count(perks.dictionary.free)} new words a week`),
      plus: t('plus_cell_up_to_words', [count(perks.dictionary.plus)], `Up to ${count(perks.dictionary.plus)} new words a day`),
    },
  ].filter(Boolean);
}

/** Japanese readers mostly read pages; learners of other languages use video and Anki far more. */
export function orderPlusRows(rows, language) {
  const first = language === 'ja' ? ['ai', 'pages', 'video'] : ['video', 'words', 'ai', 'anki', 'explain'];
  const rank = (row) => (first.includes(row.id) ? first.indexOf(row.id) : first.length);
  return [...rows].sort((a, b) => rank(a) - rank(b));
}

/** The plans side by side, a feature a row (`free` and `plus` cells), the paid plan named `paidName`; with `paidOnly`, only what it has. */
export function planTable(rows, { paidName, paidOnly = false }) {
  const table = node('table', 'plus-table');
  const line = (tag, title, free, plus) => {
    const row = node('tr');
    const cell = (className, value, scope) => {
      const element = node(scope ? 'th' : 'td', className, value);
      if (scope) element.setAttribute('scope', scope);
      return element;
    };
    const head = tag === 'thead';
    row.append(head ? node('td') : cell('plus-table-title', title, 'row'));
    if (!paidOnly) row.append(cell('plus-table-free', free, head && 'col'));
    row.append(cell('plus-table-plus', plus, head && 'col'));
    return row;
  };
  const head = node('thead');
  head.append(line('thead', '', t('plus_col_free', undefined, 'Free'), paidName));
  const body = node('tbody');
  body.append(...rows.map((row) => line('tbody', row.title, row.free, row.plus)));
  table.append(head, body);
  return table;
}

/** Under the table: what a row's short title leaves out. */
export function planRowNote(row) {
  const note = node('p', 'supporter-view-note');
  note.append(node('strong', '', row.title), node('br'), row.text);
  return note;
}

async function startTrial(button) {
  button.disabled = true;
  let answer = null;
  try {
    answer = await chrome.runtime.sendMessage({ action: 'startPlusTrial' });
  } catch (_) { /* Reported below. */ }
  button.disabled = false;
  if (answer?.success) {
    await loadPlusPlan({ fresh: true });
    showNotice(t('plus_trial_started', undefined, 'Your free trial has started. Pages and video captions have no daily limit for 7 days.'), 'info');
    renderPlusView();
    return;
  }
  showNotice(answer?.error === 'plus_trial_unavailable'
    ? t('plus_trial_used', undefined, 'This account has already had its free trial.')
    : answer?.error === 'plus_trial_used_elsewhere'
      ? t('plus_trial_used_elsewhere', undefined, 'The free trial has already been used with another account.')
      : t('plus_trial_failed', undefined, "The trial didn't start. Please try again in a moment."), 'error');
}

/** Fill the popup's plan view for Plus. The caller shows the old Supporter view while Plus is not on sale. */
export function renderPlusView(entry = 'header') {
  const { perks, status } = plan;
  const paid = status?.state === 'supporter';
  const supporter = paid && status.tier !== 'plus';
  document.getElementById('supporterViewTitleText').textContent = t('plus_name', undefined, 'Tsukeru Plus');
  document.getElementById('supporterViewLede').textContent = supporter
    ? t('plus_lede_supporter', undefined, 'Everything here is included with Supporter. Thank you!')
    : status?.trialUntil
      ? trialEndText(status.trialUntil)
      : paid
        ? t('plus_lede_active', undefined, 'Tsukeru Plus is on. Thank you!')
        : t('plus_lede', undefined, 'More accurate furigana, and no daily limit on pages and videos.');
  const signIn = document.getElementById('supporterViewSignIn');
  signIn.hidden = true;
  const host = document.getElementById('supporterViewPlans');
  host.dataset.figures = 'shown';
  host.dataset.plan = supporter ? 'supporter' : 'free';
  const rows = orderPlusRows(plusRows(perks), TsukeruI18n.language());
  host.replaceChildren(
    planTable(rows, { paidName: t('plus_col', undefined, 'Plus'), paidOnly: supporter }),
    ...rows.filter((row) => row.text).map(planRowNote),
  );
  document.getElementById('supporterViewSolo').hidden = true;

  const action = document.getElementById('supporterViewAction');
  // The Supporter view may have moved it to the top.
  action.parentElement.append(action);
  const trial = document.getElementById('plusViewTrial');
  const note = document.getElementById('plusViewTrialNote');
  const connected = status?.state === 'free';
  const guest = !paid && !connected;
  const canTry = guest || (connected && status.trialAvailable);
  trial.hidden = paid || !canTry;
  note.hidden = trial.hidden;
  note.textContent = t('plus_trial_note', undefined, 'No card needed. The trial includes some AI-checked readings each day, and Plus includes many more.');
  trial.textContent = t('plus_start_trial', undefined, 'Start free trial');
  trial.onclick = () => {
    // The trial belongs to an account: a guest signs in on the Plus page and starts it there.
    if (guest) window.open(planLink(`extension_${entry}`).href, '_blank', 'noopener,noreferrer');
    else startTrial(trial);
  };
  action.textContent = paid && !status.trialUntil ? t('supporter_manage', undefined, 'Manage account') : planLink(`extension_${entry}`).label;
  action.href = paid && !status.trialUntil ? TsukeruI18n.websiteUrl('/account') : planLink(`extension_${entry}`).href;
  action.classList.toggle('is-secondary', !trial.hidden);
}

// ── AI-checked readings on This page ─────────────────────────────────────────

function aiWordItem(word) {
  const item = node('li');
  item.lang = 'ja';
  item.append(node('b', '', String(word.word || '').slice(0, 40)), ' ', node('s', '', String(word.before || '').slice(0, 40)));
  if (word.now) item.append(' → ', node('span', 'page-ai-now', String(word.now).slice(0, 40)));
  return item;
}

let aiOfferNoted = false;

/** Open or close the AI pill's details; an offer inside counts as shown once it is opened. */
function openPageAi(open) {
  document.getElementById('pageAi').setAttribute('aria-expanded', String(open));
  document.getElementById('pageAiPanel').hidden = !open;
  if (open && !document.getElementById('pageAiLink').hidden && !aiOfferNoted) {
    aiOfferNoted = true;
    noteShown('extension_ai');
  }
}

/** Fill the AI pill and its details from the active page: what was checked, or how many words could be. */
export async function refreshPageAi() {
  const pill = document.getElementById('pageAi');
  if (!pill) return;
  await loadPlusPlan();
  const tab = await getActiveTab().catch(() => null);
  let answer = null;
  if (tab?.id && plan.perks?.aiWords) {
    try {
      answer = await chrome.tabs.sendMessage(tab.id, { action: 'getPageAi' }, { frameId: 0 });
    } catch (_) { /* No Tsukeru on this page. */ }
  }
  const counts = answer?.counts;
  const active = counts?.active === true;
  // The day's AI words ran out before this page: say so instead of "AI checked".
  const usedUp = active && counts.limitReached === true && !counts.checked && !answer.words?.length;
  // Nothing was sent, no word had two readings, or there is no plan to name: say nothing.
  if (!counts || (!active && !(counts.eligible > 0 && plusOffered())) || (active && !usedUp && !counts.checked && !answer.words?.length)) {
    pill.hidden = true;
    openPageAi(false);
    return;
  }
  const text = document.getElementById('pageAiText');
  const list = document.getElementById('pageAiWords');
  const show = document.getElementById('pageAiShow');
  const link = document.getElementById('pageAiLink');
  const words = active && Array.isArray(answer.words) ? answer.words.slice(0, 60) : [];
  document.getElementById('pageAiLabel').textContent = !active || usedUp
    ? t('ai_readings', undefined, 'AI-checked readings')
    : words.length
      ? (words.length === 1
        ? t('ai_improved_one', undefined, '1 reading corrected by AI')
        : t('ai_improved_count', [count(words.length)], `${count(words.length)} readings corrected by AI`))
      : t('ai_checked', undefined, 'AI checked');
  text.textContent = !active
    ? t('ai_could_check', [count(counts.eligible)], `${count(counts.eligible)} words here can be read more than one way. With Tsukeru Plus, our own AI model chooses the reading from the sentence.`)
    : words.length
      ? t('ai_improved_text', undefined, 'Our own AI model read each sentence and corrected these readings.')
      : t('ai_all_fine', undefined, 'Our own AI model checked the words here that can be read more than one way. No changes were needed.');
  // A trial has only a small daily taste, so its note says what Plus adds.
  const trialOver = active && counts.limitReached === true && Boolean(plan.status?.trialUntil);
  if (active && counts.limitReached) {
    const limit = trialOver
      ? t('ai_limit_trial', undefined, "You've used today's AI checks from your free trial, so the rest has normal readings. Plus includes many more each day.")
      : t('ai_limit_reached', undefined, "Today's AI checks are used, so the rest has normal readings.");
    text.textContent = usedUp ? limit : `${text.textContent} ${limit}`;
  }
  list.replaceChildren(...words.map(aiWordItem));
  list.hidden = !words.length;
  show.hidden = list.hidden;
  show.textContent = t('ai_show_in_text', undefined, 'Show in text');
  show.setAttribute('aria-pressed', String(answer.marked === true));
  show.onclick = async () => {
    const on = show.getAttribute('aria-pressed') !== 'true';
    show.setAttribute('aria-pressed', String(on));
    await chrome.tabs.sendMessage(tab.id, { action: 'setAiMarks', on }, { frameId: 0 }).catch(() => {});
  };
  link.hidden = active && !(trialOver && plusOffered());
  const offer = planLink('extension_ai');
  link.href = offer.href;
  link.textContent = offer.label;
  pill.hidden = false;
  pill.onclick = () => openPageAi(pill.getAttribute('aria-expanded') !== 'true');
}

// ── One-time notes, and the AI switch ────────────────────────────────────────

/** The first-run or "What's new" note, unless another card already shows; it then waits for a later opening. */
export async function showOneTimeNote() {
  const slip = document.getElementById('plusNote');
  if (!slip) return;
  const stored = await chrome.storage.local.get(['whatsNew', 'firstRun', REVIEW_USAGE_KEY]).catch(() => ({}));
  let first = stored.firstRun === true;
  // Someone who has read a page with furigana needs no first steps.
  if (first && stored[REVIEW_USAGE_KEY]?.activeDays?.length > 0) {
    first = false;
    chrome.storage.local.remove('firstRun').catch(() => {});
  }
  if ((!first && stored.whatsNew !== '5.0') || pageCardShown()) return;
  const link = document.getElementById('plusNoteLink');
  document.getElementById('plusNoteTitle').textContent = first
    ? t('first_run_title', undefined, 'Welcome to Tsukeru')
    : t('whats_new_title', undefined, "What's new in Tsukeru 5.0");
  document.getElementById('plusNoteText').textContent = first
    ? t('first_run_text', undefined, 'Open a Japanese page and press Apply Furigana. Click any word for its meaning. Your language is in Settings.')
    : t('whats_new_text', undefined, 'A Lines panel for videos, your own subtitle files, and one-press Anki cards. Free accounts now have a daily limit on page text.');
  link.textContent = first ? t('first_run_link', undefined, 'Try it on a page') : t('whats_new_link', undefined, 'See Tsukeru Plus');
  link.href = first
    ? TsukeruI18n.websiteUrl(['ja', 'es', 'pt-BR', 'fr', 'vi'].includes(TsukeruI18n.language()) ? '' : '/japanese-reading-practice')
    : planLink('extension_header').href;
  link.hidden = !first && !plusOffered();
  const close = () => {
    slip.hidden = true;
    chrome.storage.local.remove(['whatsNew', 'firstRun']).catch(() => {});
  };
  link.addEventListener('click', close);
  document.getElementById('plusNoteClose').addEventListener('click', close);
  slip.hidden = false;
}

async function initAiSwitch() {
  const row = document.getElementById('aiReadingsRow');
  const toggle = document.getElementById('aiReadings');
  if (!row || !toggle) return;
  const paid = plan.status?.state === 'supporter' && Boolean(plan.perks?.aiWords);
  row.hidden = !paid;
  const stored = await chrome.storage.sync.get({ aiReadings: true }).catch(() => ({ aiReadings: true }));
  toggle.checked = stored.aiReadings !== false;
  toggle.addEventListener('change', () => { chrome.storage.sync.set({ aiReadings: toggle.checked }).catch(() => {}); });
}

/** Start the popup's Plus parts; `onPlan` runs once the figures are here. */
export async function initPlus({ onPlan = () => {} } = {}) {
  await loadPlusPlan();
  onPlan();
  void initAiSwitch();
  void refreshPageAi();
}
