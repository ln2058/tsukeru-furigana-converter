/*
Module: popup-supporter
Purpose: Render the popup's Supporter view: what a free account and a Supporter get in Tsukeru (sentence audio, Explain, the dictionary in the reader's language, furigana in video captions, and a video's new words), what stays free, and a button on to the pricing page, or to the account for Supporters. It has the Plus view's layout: the first step at the top, then the plans in one table, and under it only what the table cannot say.

Inputs:
- The connection state the account card shows (`none`, `free`, `supporter`, `disconnected`, `expired`) and how the view was opened (`header` or `account`).
- Plan figures from the background (`getSupporterPerks`), the display language, and the shared i18n catalog.

Outputs:
- The view's plan table, notes, sign-in step and button inside `#supporter-tab`.

Side Effects:
- Asks the background for the plan figures once per popup opening (as it opens), and waits up to 600 ms for them before showing the rows without numbers.
- Tells the background (`promptViewed`, once per popup opening and entry) when the view is shown to a reader who is not a Supporter, for the anonymous usage counters.

Failure Modes:
- Without figures (offline, or an older server) the features are described without numbers; a feature the server has switched off is left out.

Security Notes:
- Builds every row with DOM APIs and text; figures are positive integers checked by the background.
- Links go only to fixed EZFurigana pages; the pricing link names where the view was opened (`placement=extension_header` or `extension_account`) and nothing else.
*/
import { t } from './popup-settings.js';
import { loadPlusPlan, orderPlusRows, planRowNote, planTable, plusOffered, renderPlusView, videoWordsRow } from './popup-plus.js';

// The dictionary row is for display languages with translated meanings.
const TRANSLATED_DICTIONARY_LANGUAGES = new Set(['ja', 'ko', 'zh-CN', 'zh-TW', 'es', 'fr', 'pt-BR', 'vi']);
const SUPPORTER_VIEW_ENTRIES = new Set(['header', 'account']);

// Each feature's row in the plan table; `free` and `plus` (the paid cell, as popup-plus names it) take the
// figure as a formatted number. `note` rows are described under the table, where their title does not say enough.
const SUPPORTER_VIEW_ROWS = [
  {
    id: 'video',
    perk: 'captions',
    title: () => t('supporter_view_captions', undefined, 'Video captions'),
    description: () => t('supporter_view_captions_desc', undefined, 'Furigana and word lookup in the captions of YouTube and other video players.'),
    free: (n) => t('supporter_view_captions_free', [n], `${n} min a day`),
    // Supporters have no daily limit, so their cell has no figure.
    plus: () => t('supporter_view_captions_supporter', undefined, 'No daily limit'),
  },
  {
    id: 'words',
    // The words come from the captions, so they are there while captions are.
    perk: 'captions',
    title: () => videoWordsRow().title,
    description: () => videoWordsRow().text,
    note: true,
    free: () => videoWordsRow().free,
    plus: () => videoWordsRow().plus,
  },
  {
    id: 'audio',
    perk: 'sentenceAudio',
    title: () => t('supporter_view_audio', undefined, 'Sentence audio'),
    description: () => t('supporter_view_audio_desc', undefined, 'Hear a sentence read aloud by a natural Japanese voice.'),
    free: (n) => t('supporter_view_explain_free', [n], `${n} a week`),
    plus: (n) => t('supporter_view_audio_month', [n], `About ${n} a month`),
  },
  {
    id: 'explain',
    perk: 'explain',
    title: () => t('supporter_view_explain', undefined, 'Explain a sentence'),
    description: () => t('supporter_view_explain_desc', undefined, 'A translation into your language, then what each part of the sentence means.'),
    free: (n) => t('supporter_view_explain_free', [n], `${n} a week`),
    plus: (n) => t('supporter_view_explain_supporter', [n], `${n} a day`),
  },
  {
    id: 'dictionary',
    perk: 'dictionary',
    title: () => t('supporter_view_dictionary', undefined, 'Dictionary in your language'),
    description: () => t('supporter_view_dictionary_desc', undefined, 'Word meanings in your language instead of English.'),
    free: (n) => t('supporter_view_dictionary_free', [n], `${n} new words a week`),
    plus: (n) => t('supporter_view_dictionary_supporter', [n], `${n} new words a day`),
    translatedOnly: true,
  },
];

// Figures arrive once per popup opening; until then, wait this long before
// showing the rows without numbers.
const PERKS_WAIT_MS = 600;
let perksRequest = null;
let knownPerks;
let shown = { state: 'none', entry: 'header' };

function formatCount(count) {
  return count.toLocaleString(TsukeruI18n.language());
}

function requestPerks() {
  if (!perksRequest) {
    perksRequest = Promise.resolve()
      .then(() => chrome.runtime.sendMessage({ action: 'getSupporterPerks' }))
      .then((response) => (response?.success ? response.perks || null : null))
      .catch(() => null)
      .then((perks) => {
        knownPerks = perks;
        // popup.css shows My Words' play-sentence buttons only while this is on.
        if (document.documentElement?.dataset) document.documentElement.dataset.sentenceAudio = perks?.sentenceAudio ? 'on' : 'off';
        return perks;
      });
  }
  return perksRequest;
}

/** Ask for the figures as the popup opens, so the view usually has them at once. */
export function prefetchSupporterPerks() {
  return requestPerks();
}

/** Whether EZFurigana offers sentence audio now; false until its answer arrives. */
export function sentenceAudioOffered() {
  return Boolean(knownPerks?.sentenceAudio);
}

/** The plan table, as in the Plus view, and notes under it; without figures, every feature described. */
function renderPlans(perks, state) {
  const host = document.getElementById('supporterViewPlans');
  if (!host) return;
  const supporter = state === 'supporter';
  const language = TsukeruI18n.language();
  const cell = (describe, figure) => describe(figure == null ? '' : formatCount(figure));
  const rows = SUPPORTER_VIEW_ROWS
    .filter((row) => (!row.translatedOnly || TRANSLATED_DICTIONARY_LANGUAGES.has(language)) && (!perks || perks[row.perk]))
    .map((row) => ({
      id: row.id,
      title: row.title(),
      text: !perks || row.note ? row.description() : '',
      // A plan's figure may be null where that plan has no limit (Supporter captions).
      ...(perks && { free: cell(row.free, perks[row.perk].free), plus: cell(row.plus, perks[row.perk].supporter) }),
    }));
  const ordered = orderPlusRows(rows, language);
  host.dataset.figures = perks ? 'shown' : 'none';
  host.dataset.plan = supporter ? 'supporter' : 'free';
  host.replaceChildren(
    ...(perks && ordered.length
      ? [planTable(ordered, { paidName: t('supporter_view_col_supporter', undefined, 'Supporter'), paidOnly: supporter })]
      : []),
    ...ordered.filter((row) => row.text).map(planRowNote),
  );
}

function renderSignIn(perks, state) {
  const box = document.getElementById('supporterViewSignIn');
  if (!box) return;
  const signedOut = state !== 'free' && state !== 'supporter';
  box.hidden = !signedOut;
  if (!signedOut) return;
  const audio = perks?.sentenceAudio?.free;
  const explain = perks?.explain?.free;
  const signInText = document.getElementById('supporterViewSignInText');
  if (!audio) {
    signInText.textContent = t('supporter_view_sign_in_explain', undefined, 'Sign in for free to start explaining sentences.');
  } else {
    signInText.textContent = audio === explain
      ? t('supporter_view_sign_in_count', [formatCount(audio)], `Sign in for free to start: ${formatCount(audio)} sentences a week to listen to and explain.`)
      : t('supporter_view_sign_in', undefined, 'Sign in for free to start listening to and explaining sentences.');
  }
  document.getElementById('supporterViewSignInLink').href = TsukeruI18n.signInUrl('tsukeru_connect');
}

function render(perks) {
  const { state, entry } = shown;
  const supporter = state === 'supporter';
  const signedOut = !supporter && state !== 'free';
  const lede = document.getElementById('supporterViewLede');
  if (lede) {
    lede.textContent = supporter
      ? t('supporter_view_lede_supporter', undefined, "You're a Supporter. Thank you!")
      : t('supporter_view_lede', undefined, 'Supporter keeps Tsukeru free for everyone and raises your limits for everyday study.');
  }
  renderSignIn(perks, state);
  renderPlans(perks, state);
  const solo = document.getElementById('supporterViewSolo');
  // Under the button at the top, as the Plus view's trial note; elsewhere the lede says it.
  if (solo) solo.hidden = state !== 'free';
  const action = document.getElementById('supporterViewAction');
  if (action) {
    // The view's first step is at the top: signing in, or the plans for a free account.
    // After signing in, the plans are the second step; a Supporter's account link stays at the end too.
    if (state === 'free') document.getElementById('supporterViewPlans').before(action, solo);
    else action.parentElement.append(action);
    action.classList.toggle('is-secondary', signedOut);
    action.textContent = supporter
      ? t('supporter_manage', undefined, 'Manage account')
      : t('supporter_view_plans', undefined, 'See plans and prices');
    // `placement` lets the pricing page count the click; the extension counts only that the view was shown.
    action.href = supporter
      ? TsukeruI18n.websiteUrl('/account')
      : TsukeruI18n.websiteUrl(`/pricing?from=tsukeru&placement=extension_${entry}`);
  }
}

const notedEntries = new Set();

/** For the usage counters: the plans were shown to a reader who is not a Supporter. */
function noteViewShown({ state, entry }) {
  if (state === 'supporter' || notedEntries.has(entry)) return;
  notedEntries.add(entry);
  try {
    Promise.resolve(chrome.runtime.sendMessage({ action: 'promptViewed', placement: `extension_${entry}` })).catch(() => {});
  } catch (_) { /* The popup is closing. */ }
}

/**
 * Show the view for a connection state, opened from the header button or the
 * account card. Renders at once, then again when the figures arrive.
 */
export function showSupporterView(state, entry) {
  // Once Tsukeru Plus is on sale, the extension's own plan takes this view.
  if (plusOffered()) {
    shown = { state, entry: SUPPORTER_VIEW_ENTRIES.has(entry) ? entry : 'header' };
    noteViewShown(shown);
    renderPlusView(shown.entry);
    // The connection may have changed since the popup opened.
    void loadPlusPlan({ fresh: true }).then(() => renderPlusView(shown.entry));
    return;
  }
  shown = {
    state: typeof state === 'string' ? state : 'none',
    entry: SUPPORTER_VIEW_ENTRIES.has(entry) ? entry : 'header',
  };
  noteViewShown(shown);
  const current = shown;
  if (knownPerks !== undefined) {
    render(knownPerks);
    return;
  }
  const fallback = setTimeout(() => {
    if (shown === current && knownPerks === undefined) render(null);
  }, PERKS_WAIT_MS);
  requestPerks().then((perks) => {
    clearTimeout(fallback);
    if (shown === current) render(perks);
  });
}
