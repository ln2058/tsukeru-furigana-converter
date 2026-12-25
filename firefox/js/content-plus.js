/*
Module: content-plus
Purpose: Tsukeru Plus on pages: the key that lets a started page finish, the counts of AI-checked readings, marking them in the text, the daily page-limit card, and the one place that decides which plan an offer names.

Inputs:
- The background's plan answer (`getPlusPlan`): figures, today's page characters, and the connection.
- `ai` counts on processed text, and `page_limit` refusals with their allowance.
- The popup's `getPageAi` and `setAiMarks` messages.

Outputs:
- `pageTextKey()` for page text, `notePageAi()`, `showPageLimit()`, and `planOffer(placement)` (`{ href, label }`) for every upgrade link on pages.
- `getPageAi` answers `{ counts, words, marked }`: the words whose reading the AI model changed, from the page itself.

Side Effects:
- Adds one card to the page when the day's characters are used: the full one once a day, then a short note that closes by itself.
- Sets `data-tsukeru-ai-marks` on the page while the reader shows AI-checked words in the text.

Failure Modes:
- Without an answer from the background (extension reloaded), offers name Supporter and link to the pricing page, as before 5.0.

Security Notes:
- Buttons act only on trusted clicks; links are fixed EZFurigana addresses.
- Card and word text is set as text. The page key is random, stays in this document, and says nothing about the address.
*/

const PAGE_LIMIT_NOTE_MS = 7000;
const MAX_AI_WORDS = 60;

let plusPlan = null;
let plusPlanAsked = false;
let pageKeyState = { path: '', key: '' };
let pageAiCounts = { active: false, checked: 0, eligible: 0, improved: 0, limitReached: false };
let pageLimitCard = null;
let pageLimitShownFor = '';

/** Read the plan once, and again when the connection or the figures change. */
async function refreshPlusPlan() {
  try {
    const answer = await chrome.runtime.sendMessage({ action: 'getPlusPlan' });
    if (answer?.success) plusPlan = { perks: answer.perks || null, status: answer.status || null };
  } catch (_) { /* Keep the last answer. */ }
}

function watchPlusPlan() {
  if (plusPlanAsked) return;
  plusPlanAsked = true;
  void refreshPlusPlan();
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && (changes.tsukeruSupporter || changes.plusPerks)) void refreshPlusPlan();
  });
}

/** Whether this browser's account has Tsukeru Plus (its trial too) or Supporter. */
function hasPaidPlan() {
  return plusPlan?.status?.state === 'supporter';
}

function plusOffered() {
  return plusPlan?.perks?.offered === true;
}

/** The plan an upgrade link names: Tsukeru Plus once it is on sale, else Supporter. */
function planOffer(placement) {
  if (plusOffered()) {
    return {
      href: TsukeruI18n.websiteUrl(`/tsukeru-plus?from=tsukeru&placement=${placement}`),
      label: t('plus_see', undefined, 'See Tsukeru Plus'),
    };
  }
  return {
    href: TsukeruI18n.websiteUrl(`/pricing?from=tsukeru&placement=${placement}`),
    label: t('supporter_become', undefined, 'Become a Supporter'),
  };
}

// ── The page's key ───────────────────────────────────────────────────────────

/** One key per page: a site that changes pages without loading gets a new one with each path. */
function pageTextKey() {
  const path = location.pathname;
  if (!pageKeyState.key || pageKeyState.path !== path) {
    pageKeyState = { path, key: crypto.randomUUID().replace(/-/g, '') };
    pageAiCounts = { active: false, checked: 0, eligible: 0, improved: 0, limitReached: false };
  }
  return pageKeyState.key;
}

// ── AI-checked readings ──────────────────────────────────────────────────────

function notePageAi(ai) {
  if (!ai || typeof ai !== 'object') return;
  pageAiCounts = {
    active: pageAiCounts.active || ai.active === true,
    checked: pageAiCounts.checked + (Number(ai.checked) || 0),
    eligible: pageAiCounts.eligible + (Number(ai.eligible) || 0),
    improved: pageAiCounts.improved + (Number(ai.improved) || 0),
    // A later part of the page with nothing to check does not undo it.
    limitReached: pageAiCounts.limitReached || ai.limitReached === true,
  };
}

/** The words the AI model gave another reading, once each: the word, the reading before, and the one shown. */
function improvedWords() {
  const words = new Map();
  for (const element of document.querySelectorAll('[data-tsukeru-wrapper="1"] [data-ml-prior]')) {
    const before = element.getAttribute('data-ml-prior') || '';
    const now = Array.from(element.querySelectorAll('rt')).map((rt) => rt.textContent || '').join('');
    const word = getPlainTextWithoutReadings(element).trim();
    if (!word || !before) continue;
    words.set(`${word}\u0000${before}`, { word: word.slice(0, 40), before: before.slice(0, 40), now: now.slice(0, 40) });
    if (words.size >= MAX_AI_WORDS) break;
  }
  return [...words.values()];
}

function pageAiAnswer() {
  const words = improvedWords();
  return {
    // Words from this device's cache were checked before, so the page itself decides whether any are.
    counts: { ...pageAiCounts, active: pageAiCounts.active || words.length > 0, improved: Math.max(pageAiCounts.improved, words.length) },
    words,
    marked: document.documentElement.getAttribute('data-tsukeru-ai-marks') === 'on',
  };
}

function setAiMarks(on) {
  if (on) document.documentElement.setAttribute('data-tsukeru-ai-marks', 'on');
  else document.documentElement.removeAttribute('data-tsukeru-ai-marks');
  if (on) document.querySelector('[data-tsukeru-wrapper="1"] [data-ml-prior]')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

// ── The daily page limit ─────────────────────────────────────────────────────

function removePageLimitCard() {
  pageLimitCard?.remove();
  pageLimitCard = null;
}

function planCardText(tag, className, value) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = value;
  return node;
}

/** What the card says: guests sign in and start the trial, free accounts see the trial or Plus. */
function pageLimitCopy(allowance) {
  const count = (value) => Number(value || 0).toLocaleString(TsukeruI18n.language());
  const title = t('page_limit_title', [count(allowance?.limit)], `You've used today's ${count(allowance?.limit)} free characters.`);
  if (allowance?.plan === 'guest') {
    return {
      title,
      text: t('page_limit_guest_text', [count(allowance.freeLimit)], `Sign in free for ${count(allowance.freeLimit)} a day, or start a 7-day free trial of Tsukeru Plus with no daily limit. No card needed.`),
    };
  }
  return {
    title,
    text: plusPlan?.status?.trialAvailable
      ? t('page_limit_trial_text', undefined, 'Tsukeru Plus has no daily limit on pages or video captions. Try it free for 7 days, no card needed.')
      : t('page_limit_free_text', undefined, 'Tsukeru Plus has no daily limit on pages or video captions, and AI-checked readings.'),
  };
}

/** A page was not started because the day's characters are used. One card per page. */
function showPageLimit(allowance) {
  if (window.top !== window) return;
  const key = pageTextKey();
  if (pageLimitShownFor === key) return;
  pageLimitShownFor = key;
  if (allowance?.prompt !== 'full') {
    showToast(t('page_limit_note', undefined, "Today's free characters are used. Furigana starts again tomorrow."), { type: 'info', duration: PAGE_LIMIT_NOTE_MS });
    return;
  }
  removePageLimitCard();
  const guest = allowance.plan === 'guest';
  // Guests and free accounts are counted apart, the view and the click under the same name.
  const placement = guest ? 'extension_page_limit_guest' : 'extension_page_limit';
  const trial = guest || plusPlan?.status?.trialAvailable === true;
  const card = document.createElement('div');
  card.className = 'tsukeru-plan-card';
  card.setAttribute('data-tsukeru-extension-ui', 'true');
  card.setAttribute('data-no-furigana', 'true');
  card.setAttribute('role', 'dialog');
  applyTsukeruUiTheme(card);
  const copy = pageLimitCopy(allowance);
  card.setAttribute('aria-label', copy.title);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'tsukeru-plan-card-close';
  close.textContent = '×';
  close.setAttribute('aria-label', t('content_close', undefined, 'Close'));
  const actions = document.createElement('div');
  actions.className = 'tsukeru-plan-card-actions';
  const primary = document.createElement('a');
  primary.className = 'tsukeru-plan-card-primary';
  primary.href = planOffer(placement).href;
  primary.target = '_blank';
  primary.rel = 'noopener noreferrer';
  primary.textContent = trial ? t('plus_start_trial', undefined, 'Start free trial') : planOffer(placement).label;
  const later = document.createElement('button');
  later.type = 'button';
  later.className = 'tsukeru-plan-card-later';
  later.textContent = t('caption_limit_later', undefined, 'Not now');
  actions.append(primary);
  if (guest) {
    const signIn = document.createElement('a');
    signIn.className = 'tsukeru-plan-card-later';
    signIn.href = TsukeruI18n.signInUrl('tsukeru_connect');
    signIn.target = '_blank';
    signIn.rel = 'noopener noreferrer';
    signIn.textContent = t('caption_limit_sign_in', undefined, 'Sign in free');
    actions.append(signIn);
  }
  actions.append(later);
  card.append(close, planCardText('p', 'tsukeru-plan-card-title', copy.title), planCardText('p', 'tsukeru-plan-card-text', copy.text), actions);
  for (const button of [close, later]) button.addEventListener('click', (event) => { if (event.isTrusted) removePageLimitCard(); });
  pageLimitCard = card;
  document.body.appendChild(card);
  noteTsukeruPrompt(placement);
}
