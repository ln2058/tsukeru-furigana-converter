/*
Module: background
Purpose: Route extension events and messages between popup/content scripts and background API helpers.

Inputs:
- Shared UI catalogs, uiLocale storage changes, runtime install, command, and context menu events.
- Browser update notices (`runtime.onUpdateAvailable`).
- Message actions and payloads from popup/content scripts, including video caption playback ticks and the caption limit card's sign-in, the usage counters' `captionStat`, `captionVideo`, `promptViewed` and `featureUsed` notes (via `bg-stats`), the top page's request for an embedded frame's caption tip (`frameCaptionHint`), content scripts' request for content.css text for shadow roots (`getContentStyles`), My Words, the vocabulary estimate, EZFurigana sync actions, the Discover feed, and Discover reading (visits, progress, votes, articles not found and the popup's notes, via `bg-discover`).
- Browser startup and tab activation, which refresh the review badge.

Outputs:
- Async message responses, structured API/report error metadata, and tab-level apply/clear toggles (the keyboard shortcut and the page dock's ふ tab).
- Toolbar badge with the number of words due for review (via `bg-words`).

Side Effects:
- Serves private UI catalogs to this extension and updates localized menu titles.
- Seeds and reads `chrome.storage.sync` defaults.
- Applies a downloaded update once no caption video is playing and no deck is being sent; pages open before it ask to be refreshed. Notes the version for the popup's one-time "What's new" (`whatsNew`).
- Records the review-prompt first-seen time and local days with successful furigana in `chrome.storage.local`.
- Sends any queued usage counters when the worker starts (`bg-stats`).
- Sets `captionTipDone` in local storage once Japanese captions were found, so the popup's caption tip is never shown again.
- Creates context menus and injects content scripts/CSS, including tooltip dependencies in order, when needed; starts video captions in an embedded frame with a video while the top page has furigana, and asks that frame for the video's words and caption tip for the top page.
- Routes optional lookup reading fields and API error metadata without persisting them.

Failure Modes:
- Message delivery fails when tabs/content scripts are unavailable.
- Script/CSS injection can fail on restricted pages or local files without user-enabled file access.

Security Notes:
- Delegates external network traffic to `bg-api` only; `getContentStyles` reads only the extension's own content.css.
- Audio proxy messages accept only HTTPS www.ezfurigana.com URLs on the default port.
- Account token handoff messages are accepted only from this extension's script on the website; the popup may only read the plan.
- Page text is refused (`page_limit`) for a new page once the day's characters are used without Tsukeru Plus (`bg-plan`).
- Anki messages come from the popup; a page's content script may only add one word (`bg-anki`).
- Caption text is refused (`caption_limit`) once the video caption allowance is used (`bg-captions`); caption requests add only the `x-extension-surface: captions` header.
- Usage counter notes are accepted only from this extension; the caption site is taken from the address the browser reports for the sending frame, reduced to a fixed site name by `bg-stats`; a placement, feature, player and caption outcome must each be one of a fixed list.
- Automatic furigana is decided from the tab address the browser reports for a top-level page, never from a URL the page sends, or once for a tab the popup opened from Discover.
- Discover opens only articles in the stored feed, chosen by ID; the popup never supplies the address.
- Discover reading progress is taken only from this extension's content script in the top frame of the tab opened from Discover; the article it belongs to comes from the stored visit, never from the page.
- The page dock toggles only the tab of the content script that asked, from its top frame.
- Avoid logging raw user page text in error paths.
*/
// Background service worker — Chrome message router and command handler.
// All API/cache logic lives in ./js/bg-api.js and ./js/bg-cache.js.
import {
  handleFuriganaRequest, lookupDefinition, lookupLocalizedDefinition, fetchKanjiBreakdown,
  handlePlayAudio, handleFetchProxyAudio, handleReportReadingError,
  DEFAULT_SETTINGS, getRateLimitState, getAccountToken, getSupporterPlan, getSupporterStatus, hasSupporterToken, storeSupporterHandoff, supporterRefreshDue,
  fetchSentenceAudio, fetchExampleAudio, fetchSentenceExplanation, fetchDiscoverFeed, discoverArticle,
  getSupporterPerks, sentenceAudioAvailable, getPlusPerks, startPlusTrial,
} from './js/bg-api.js';
import { admitPage, notePageChars, pageAllowance, startPageGrace } from './js/bg-plan.js';
import { ankiBusy, handleAnkiMessage, isAnkiAction, sendAddedWords } from './js/bg-anki.js';
import {
  MAX_TICK_MS, allowanceOpen, finishCaptionSignIn, getCaptionAllowance, noteCaptionPlayback, openCaptionSignIn,
} from './js/bg-captions.js';
import {
  CAPTION_OUTCOMES, CAPTION_PLAYERS, CAPTION_RESULTS, FEATURES, PROMPT_PLACEMENTS, flushStats, noteCaptionLimit, noteCaptionSite,
  noteCaptionVideo, noteFeatureUsed, notePageLimit, notePromptViewed,
} from './js/bg-stats.js';
import { discoverVisitFor, missingFromTab, noteDiscoverEvent, noteDiscoverProgress, startDiscoverVisit, voteFromTab } from './js/bg-discover.js';
import { handleWordsMessage, isEzfuriganaSender, isWordsAction, refreshWordBadge } from './js/bg-words.js';
import { handleVocabMessage, isVocabAction } from './js/bg-vocab.js';
import { isAutoSite, setAutoSite, siteKey } from './js/auto-sites.js';
import { hasSupportedLocalFileExtension } from './js/utils.js';
import { REVIEW_USAGE_KEY, localDay, markFirstSeen, recordUsageDay } from './js/review-prompt.js';
import './js/i18n.js';

function t(key, fallback) {
  return TsukeruI18n.t(key, undefined, fallback);
}

// The background is the only writer of review-prompt usage; queued writes cannot overwrite each other.
let reviewUsageWrites = Promise.resolve();
let reviewUsageDay = '';

function updateReviewUsage(update) {
  reviewUsageWrites = reviewUsageWrites.then(async () => {
    const stored = await chrome.storage.local.get(REVIEW_USAGE_KEY);
    const { usage, changed } = update(stored[REVIEW_USAGE_KEY], Date.now());
    if (changed) await chrome.storage.local.set({ [REVIEW_USAGE_KEY]: usage });
  }).catch(() => {
    reviewUsageDay = '';
    console.warn('Tsukeru: could not record review prompt usage');
  });
}

function recordSuccessfulFuriganaDay() {
  // Pages send many batches; touch storage at most once per local day per worker.
  const day = localDay(Date.now());
  if (day === reviewUsageDay) return;
  reviewUsageDay = day;
  updateReviewUsage(recordUsageDay);
}

function serializeApiError(error) {
  return {
    error: error?.message || 'Request failed',
    ...(error?.status && { status: error.status }),
    ...(error?.errorCode && { errorCode: error.errorCode }),
    ...(error?.operation && { operation: error.operation }),
    ...(error?.rateLimitType && { rateLimitType: error.rateLimitType }),
    ...(error?.retryAfter != null && { retryAfter: error.retryAfter }),
    ...(error?.retryAt != null && { retryAt: error.retryAt }),
  };
}

function isFileTabUrl(url = '') {
  return /^file:\/\//i.test(url);
}

function isSupportedTabUrl(url = '') {
  if (!/^(https?|file):\/\//i.test(url)) {
    return false;
  }
  if (isFileTabUrl(url)) {
    return hasSupportedLocalFileExtension(url);
  }
  return true;
}

async function hasFileSchemeAccess() {
  const isAllowed = chrome.extension?.isAllowedFileSchemeAccess;
  if (typeof isAllowed !== 'function') {
    return false;
  }

  return new Promise((resolve) => {
    try {
      isAllowed.call(chrome.extension, (allowed) => resolve(Boolean(allowed)));
    } catch (error) {
      console.warn('Tsukeru: file access check failed', error);
      resolve(false);
    }
  });
}

async function getTabAccessIssue(tab) {
  const url = tab?.url || '';
  if (!tab?.id || !isSupportedTabUrl(url)) {
    return 'unsupported';
  }

  if (isFileTabUrl(url) && !(await hasFileSchemeAccess())) {
    return 'file-access-disabled';
  }

  return null;
}


chrome.runtime.onInstalled.addListener((details) => {
  startPageGrace();
  // The popup shows what is new once, to readers who had an earlier version.
  if (details?.reason === 'update' && /^[0-4]\./.test(details.previousVersion || '')) {
    chrome.storage.local.set({ whatsNew: '5.0' }).catch(() => {});
  } else if (details?.reason === 'install') {
    chrome.storage.local.set({ firstRun: true }).catch(() => {});
  }
  // Seed defaults without overwriting existing user settings
  chrome.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
    chrome.storage.sync.set({
      jlptLevel: stored.jlptLevel ?? DEFAULT_SETTINGS.jlptLevel,
      furiganaType: stored.furiganaType || DEFAULT_SETTINGS.furiganaType,
      highlightMode: stored.highlightMode || DEFAULT_SETTINGS.highlightMode,
    });
  });
  // Existing users start the review-prompt clock at the update that adds it.
  updateReviewUsage(markFirstSeen);
  // "First occurrence only" was retired; drop the stored flag.
  chrome.storage.sync.remove('firstOccurrenceOnly');
  // The page dock no longer collapses; drop its stored state.
  chrome.storage.local.remove('pageDockCollapsed');
});

// Handle extension icon click
chrome.action.onClicked.addListener((tab) => {
  // Popup is set in manifest, so this won't trigger unless popup is removed
});

// Register listeners synchronously; catalog loading must not delay worker routing.
function updateUiMenuTitles() {
  if (!chrome.contextMenus) return;
  for (const [id, key, fallback] of [
    ['applyFurigana', 'contextMenuApplyFurigana', 'Apply Furigana to Page'],
    ['clearFurigana', 'contextMenuClearFurigana', 'Clear Furigana'],
  ]) {
    chrome.contextMenus.update(id, { title: t(key, fallback) }, () => {
      // Menus may not exist until the install event creates them.
      void chrome.runtime.lastError;
    });
  }
}
TsukeruI18n.subscribe(updateUiMenuTitles);
void TsukeruI18n.ready();

// Optional: Add context menu for quick actions
if (chrome.contextMenus) {
  chrome.runtime.onInstalled.addListener(() => {
    chrome.contextMenus.create({
      id: 'applyFurigana',
      title: t('contextMenuApplyFurigana', 'Apply Furigana to Page'),
      contexts: ['page'],
    });

    chrome.contextMenus.create({
      id: 'clearFurigana',
      title: t('contextMenuClearFurigana', 'Clear Furigana'),
      contexts: ['page'],
    });
    void TsukeruI18n.ready().then(updateUiMenuTitles);
  });

  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    const accessIssue = await getTabAccessIssue(tab);
    if (accessIssue) {
      if (accessIssue === 'file-access-disabled') {
        console.warn("Tsukeru: Enable 'Allow access to file URLs' to use Tsukeru on local files.");
      }
      return;
    }

    if (info.menuItemId === 'applyFurigana') {
      const settings = await chrome.storage.sync.get(DEFAULT_SETTINGS);
      await ensureContentScript(tab.id);
      chrome.tabs.sendMessage(tab.id, { action: 'applyFurigana', settings }).catch(err =>
        console.warn('Tsukeru: Target page cannot receive messages. Reload the page.', err)
      );
    } else if (info.menuItemId === 'clearFurigana') {
      await ensureContentScript(tab.id);
      chrome.tabs.sendMessage(tab.id, { action: 'clearFurigana' }).catch(err =>
        console.warn('Tsukeru: Target page cannot receive messages. Reload the page.', err)
      );
    }
  });
} else {
  console.warn('contextMenus API not available (missing permission?)');
}

// An update the browser has downloaded waits for the worker to stop, which an
// open video can delay for hours. Take it as soon as nothing is under way.
let updateWaiting = false;
let lastBusyAt = 0;
const UPDATE_IDLE_MS = 2 * 60 * 1000;

function noteBusy() {
  lastBusyAt = Date.now();
}

function applyUpdateWhenIdle() {
  if (!updateWaiting) return;
  if (!ankiBusy() && Date.now() - lastBusyAt >= UPDATE_IDLE_MS) chrome.runtime.reload();
  else setTimeout(applyUpdateWhenIdle, UPDATE_IDLE_MS);
}

chrome.runtime.onUpdateAvailable?.addListener(() => {
  updateWaiting = true;
  applyUpdateWhenIdle();
});

// The review badge counts words that fall due over time, so refresh it when
// the browser starts and whenever the reader switches tabs.
refreshWordBadge();
void flushStats().catch(() => {});
chrome.runtime.onStartup.addListener(() => {
  refreshWordBadge();
});
chrome.tabs.onActivated.addListener(() => {
  refreshWordBadge();
});

// A tab opened from Discover gets furigana once when its page first asks
// (getAutoApply), within a few minutes of opening. Session storage keeps the
// grant if the background restarts while the page loads.
const DISCOVER_TABS_KEY = 'discoverTabs';
const DISCOVER_TAB_GRANT_MS = 5 * 60 * 1000;

async function grantDiscoverTab(tabId, now = Date.now()) {
  const stored = (await chrome.storage.session.get(DISCOVER_TABS_KEY))[DISCOVER_TABS_KEY] || {};
  const live = Object.fromEntries(Object.entries(stored).filter(([, until]) => Number(until) > now).slice(-20));
  await chrome.storage.session.set({ [DISCOVER_TABS_KEY]: { ...live, [tabId]: now + DISCOVER_TAB_GRANT_MS } });
}

async function takeDiscoverTab(tabId, now = Date.now()) {
  try {
    const stored = (await chrome.storage.session.get(DISCOVER_TABS_KEY))[DISCOVER_TABS_KEY] || {};
    if (!(Number(stored[tabId]) > now)) return false;
    delete stored[tabId];
    await chrome.storage.session.set({ [DISCOVER_TABS_KEY]: stored });
    return true;
  } catch (_) {
    return false;
  }
}

// Process furigana requests coming from the content script so we can bypass site CORS
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.action === 'getUiCatalog') {
    if (sender.id !== chrome.runtime.id) return false;
    TsukeruI18n.getCatalog()
      .then(catalog => sendResponse({ success: true, catalog }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  if (isWordsAction(message?.action)) {
    handleWordsMessage(message, sender)
      .then(async (answer) => {
        if (message.action === 'wordsAddMany' && answer.success) void noteFeatureUsed('add_all');
        // "Add all to Anki" from a video: the words are saved first, whatever Anki answers.
        if (message.action !== 'wordsAddMany' || message.anki !== true || !answer.success) return sendResponse(answer);
        const { ids, ...added } = answer;
        try {
          return sendResponse({ ...added, sent: await sendAddedWords(ids) });
        } catch (error) {
          return sendResponse({ success: false, error: error?.code || 'anki_failed' });
        }
      })
      .catch((error) => {
        console.warn('Tsukeru: word storage failed', error?.message);
        sendResponse({ success: false, error: 'Word storage failed' });
      });
    return true;
  }

  if (isAnkiAction(message?.action)) {
    noteBusy();
    handleAnkiMessage(message, sender).then((answer) => { noteBusy(); sendResponse(answer); });
    return true;
  }

  // Tsukeru Plus: its figures, today's page characters, and starting the trial.
  if (message?.action === 'getPlusPlan') {
    if (sender.id !== chrome.runtime.id) return false;
    Promise.all([getPlusPerks().catch(() => null), pageAllowance(), getSupporterStatus()])
      .then(([perks, page, status]) => sendResponse({ success: true, perks, page, status }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  if (message?.action === 'startPlusTrial') {
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    startPlusTrial()
      .then((status) => sendResponse({ success: true, status }))
      .catch((error) => sendResponse({ success: false, error: error?.code || 'trial_unavailable' }));
    return true;
  }

  if (isVocabAction(message?.action)) {
    handleVocabMessage(message, sender)
      .then(sendResponse)
      .catch((error) => {
        console.warn('Tsukeru: estimate storage failed', error?.message);
        sendResponse({ success: false, error: 'Estimate storage failed' });
      });
    return true;
  }

  // Account token handoff: only this extension's script on the website may set it.
  if (message?.action === 'supporterRefreshDue' || message?.action === 'supporterHandoff') {
    if (!isEzfuriganaSender(sender)) {
      sendResponse({ success: false, error: 'Not allowed' });
      return true;
    }
    const work = message.action === 'supporterRefreshDue'
      ? supporterRefreshDue(Date.now(), { forced: message.forced === true }).then((due) => ({ success: true, due }))
      : storeSupporterHandoff({ plan: message.plan, token: message.token, expiresAt: message.expiresAt, details: message.details }, Date.now(), { connect: message.connect === true })
        .then(async ({ plan, changed }) => {
          // A sign-in tab opened from a caption limit card closes and returns to the video.
          finishCaptionSignIn(sender.tab?.id, plan).catch(() => {});
          return { success: true, plan, changed, tier: (await getSupporterStatus()).tier };
        });
    work.then(sendResponse).catch(() => sendResponse({ success: false, error: 'Supporter handoff failed' }));
    return true;
  }

  // A recorded TKGJE example in the dictionary popup (account audio).
  if (message?.action === 'playExample') {
    if (sender.id !== chrome.runtime.id) return false;
    if (typeof message.exampleId !== 'string' || !/^[0-9]{5}_[A-Za-z0-9_-]{1,100}$/.test(message.exampleId)) {
      sendResponse({ success: false, error: 'not_found' });
      return true;
    }
    fetchExampleAudio(message.exampleId)
      .then((result) => sendResponse({ success: true, ...result }))
      .catch((error) => sendResponse({ success: false, error: error?.code || 'tts_unavailable' }));
    return true;
  }

  // The page dock's ふ tab toggles its own tab, from the top frame only.
  if (message?.action === 'toggleFurigana') {
    if (sender.id !== chrome.runtime.id || !sender.tab?.id || sender.frameId !== 0) return false;
    toggleFuriganaInTab(sender.tab.id)
      .then(() => sendResponse({ success: true }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  // The page dock's menu: whether its own site gets furigana automatically (or switching that), and the toggle's shortcut.
  if (message?.action === 'pageDockSite') {
    if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) return false;
    pageDockSite(sender.tab.url || '', message.listed)
      .then((answer) => sendResponse({ success: true, ...answer }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  // The dictionary popup on a page and the popup's My Words both play sentences.
  if (message?.action === 'playSentence') {
    if (sender.id !== chrome.runtime.id) return false;
    if (typeof message.text !== 'string' || !message.text.trim() || Array.from(message.text).length > 120) {
      sendResponse({ success: false, error: 'invalid_text' });
      return true;
    }
    fetchSentenceAudio(message.text)
      .then((result) => sendResponse({ success: true, ...result }))
      .catch((error) => {
        const code = error?.code || 'tts_unavailable';
        // It may have been switched off since the plan figures were read: read them again, so its buttons go.
        if (code === 'tts_unavailable') void getSupporterPerks(Date.now(), { fresh: true }).catch(() => {});
        sendResponse({ success: false, error: code });
      });
    return true;
  }

  // Pages and the popup show sentence audio's buttons only while EZFurigana offers it.
  if (message?.action === 'sentenceAudioAvailable') {
    if (sender.id !== chrome.runtime.id) return false;
    sentenceAudioAvailable()
      .then((available) => sendResponse({ success: true, available }))
      .catch(() => sendResponse({ success: true, available: false }));
    return true;
  }

  // A page asks whether its site gets furigana automatically (Settings > Page
  // behavior). The site comes from the browser's tab address, and only the
  // top-level page is answered, with the stored settings to apply.
  if (message?.action === 'getAutoApply') {
    if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) return false;
    Promise.all([isAutoSite(sender.tab.url || ''), takeDiscoverTab(sender.tab.id)])
      .then(([listed, fromDiscover]) => (listed || fromDiscover ? chrome.storage.sync.get(DEFAULT_SETTINGS) : null))
      .then((settings) => sendResponse({ success: true, settings }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  // The popup's Discover tab: the feed, and opening one of its articles by ID.
  if (message?.action === 'discoverFeed') {
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    fetchDiscoverFeed()
      .then((feed) => sendResponse({ success: true, feed }))
      .catch(() => sendResponse({ success: false, error: 'discover_unavailable' }));
    return true;
  }

  if (message?.action === 'discoverOpen') {
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    if (typeof message.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(message.id)) {
      sendResponse({ success: false });
      return true;
    }
    discoverArticle(message.id)
      .then(async (article) => {
        const tab = article ? await chrome.tabs.create({ url: article.url, active: true }) : null;
        if (!tab?.id) return false;
        await grantDiscoverTab(tab.id);
        await startDiscoverVisit(tab.id, article, Date.now(), message.dims).catch(() => {});
        return true;
      })
      .then((opened) => sendResponse({ success: opened }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  // The popup showed, hid, unhid or voted on a Discover article, or noted a use of the tab (counted anonymously).
  if (message?.action === 'discoverNote') {
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    noteDiscoverEvent(message.id, message.kind, Date.now(), message.dims)
      .then((noted) => sendResponse({ success: noted }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  // The content script on a tab opened from Discover: what to measure, and how far the reader got.
  if (message?.action === 'discoverSession' || message?.action === 'discoverProgress') {
    if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) return false;
    const work = message.action === 'discoverSession'
      ? discoverVisitFor(sender.tab).then((visit) => ({ success: Boolean(visit), visit }))
      : noteDiscoverProgress(sender.tab, message).then((outcome) => ({ success: Boolean(outcome), outcome }));
    work.then(sendResponse).catch(() => sendResponse({ success: false }));
    return true;
  }

  // The content script on a tab opened from Discover: the reader's vote on the finished article, or that the article was not found on the page.
  if (message?.action === 'discoverVote' || message?.action === 'discoverMissing') {
    if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) return false;
    const work = message.action === 'discoverVote' ? voteFromTab(sender.tab, message.kind) : missingFromTab(sender.tab);
    work.then((done) => sendResponse({ success: Boolean(done) })).catch(() => sendResponse({ success: false }));
    return true;
  }

  // "Explain" in the dictionary popup (connected accounts): one sentence, in the display language.
  if (message?.action === 'explainSentence') {
    if (sender.id !== chrome.runtime.id) return false;
    if (typeof message.text !== 'string' || !message.text.trim() || Array.from(message.text).length > 120) {
      sendResponse({ success: false, error: 'invalid_text' });
      return true;
    }
    fetchSentenceExplanation(message.text, typeof message.language === 'string' ? message.language : 'en')
      .then((result) => sendResponse({ success: true, ...result }))
      .catch((error) => sendResponse({ success: false, error: error?.code || 'explain_unavailable' }));
    return true;
  }

  // Whether an account (`account`) or a Supporter (`supporter`) is connected,
  // for first-use notices and sign-in prompts; never sends the token.
  if (message?.action === 'hasSupporterToken') {
    if (sender.id !== chrome.runtime.id) return false;
    getAccountToken()
      .then(({ account, supporter }) => sendResponse({ success: true, account, supporter }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  // The popup's Supporter view: plan figures, the same for everyone.
  if (message?.action === 'getSupporterPerks') {
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    getSupporterPerks()
      .then((perks) => sendResponse({ success: true, perks }))
      .catch(() => sendResponse({ success: true, perks: null }));
    return true;
  }

  // The popup's account card asks the backend each time, so a disconnect shows at once.
  if (message?.action === 'getSupporterStatus') {
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    getSupporterPlan(Date.now(), { fresh: true })
      .catch(() => null)
      .then(() => getSupporterStatus())
      .then((status) => sendResponse({ success: true, ...status }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  if (message?.action === 'getSupporterPlan') {
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    getSupporterPlan()
      .then((plan) => sendResponse({ success: true, plan }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  if (message.action === 'getRateLimitState') {
    getRateLimitState()
      .then((state) => sendResponse({ success: true, state }))
      .catch((error) => sendResponse({ success: false, error: error?.message || 'Could not read rate-limit state' }));
    return true;
  }

  // Video captions: how much of the daily allowance is left, a playback tick, and the limit card's sign-in.
  if (message?.action === 'captionAllowance') {
    if (sender.id !== chrome.runtime.id) return false;
    getCaptionAllowance().then((allowance) => sendResponse({ success: true, allowance }));
    return true;
  }

  if (message?.action === 'captionTick') {
    if (sender.id !== chrome.runtime.id || !sender.tab?.id) return false;
    const ms = Number(message.ms);
    if (!Number.isFinite(ms) || ms <= 0 || ms > MAX_TICK_MS) {
      sendResponse({ success: false, error: 'invalid_tick' });
      return true;
    }
    noteBusy();
    noteCaptionPlayback(ms).then((allowance) => sendResponse({ success: true, allowance }));
    return true;
  }

  if (message?.action === 'frameCaptionsReady') {
    if (sender.id !== chrome.runtime.id || !sender.tab?.id || !(sender.frameId > 0)) return false;
    noteVideoFrame(sender.tab.id, sender.frameId)
      .then(() => startFrameCaptions(sender.tab.id, sender.frameId))
      .then((started) => sendResponse({ success: started }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  // The top page: whether an embedded frame has a video, and starting their captions once furigana is on.
  if (message?.action === 'tabHasVideoFrames' || message?.action === 'frameCaptionsStart') {
    if (sender.id !== chrome.runtime.id || !sender.tab?.id || sender.frameId !== 0) return false;
    const work = message.action === 'tabHasVideoFrames'
      ? readVideoFrames().then((frames) => ({ success: true, has: (frames[sender.tab.id] || []).length > 0 }))
      : startTabFrameCaptions(sender.tab.id).then((count) => ({ success: true, count }));
    work.then(sendResponse).catch(() => sendResponse({ success: false }));
    return true;
  }

  // The top page's video words when its video plays in an embedded frame (the popup asks only the top page).
  if (message?.action === 'frameVideoWords') {
    if (sender.id !== chrome.runtime.id || !sender.tab?.id || sender.frameId !== 0) return false;
    frameVideoWords(sender.tab.id)
      .then(sendResponse)
      .catch(() => sendResponse({ available: false }));
    return true;
  }

  // Usage counters: a video played or captions were found on this frame's site, or a prompt was shown.
  if (message?.action === 'captionStat') {
    if (sender.id !== chrome.runtime.id || !sender.tab?.id || !CAPTION_RESULTS.has(message.result)) return false;
    // A reader who has had Japanese captions found knows how to turn them on: the popup's tip is never needed.
    if (message.result === 'found') chrome.storage.local.set({ [CAPTION_TIP_DONE_KEY]: true }).catch(() => {});
    noteCaptionSite(sender.url || sender.tab.url || '', message.result).then((counted) => sendResponse({ success: counted }));
    return true;
  }

  // content.css for page components' shadow roots (content-shadow), which the page's CSS does not reach.
  if (message?.action === 'getContentStyles') {
    if (sender.id !== chrome.runtime.id || !sender.tab?.id) return false;
    readContentStyles()
      .then((css) => sendResponse({ css }))
      .catch(() => sendResponse({ css: '' }));
    return true;
  }

  if (message?.action === 'captionVideo') {
    if (sender.id !== chrome.runtime.id || !sender.tab?.id) return false;
    if (!CAPTION_PLAYERS.has(message.player) || !CAPTION_OUTCOMES.has(message.outcome)) return false;
    noteCaptionVideo(sender.url || sender.tab.url || '', message.player, message.outcome)
      .then((counted) => sendResponse({ success: counted }));
    return true;
  }

  // The popup's caption tip when the video plays in an embedded frame (the popup asks only the top page).
  if (message?.action === 'frameCaptionHint') {
    if (sender.id !== chrome.runtime.id || !sender.tab?.id || sender.frameId !== 0) return false;
    frameCaptionHint(sender.tab.id)
      .then(sendResponse)
      .catch(() => sendResponse({ hint: '' }));
    return true;
  }

  if (message?.action === 'promptViewed') {
    if (sender.id !== chrome.runtime.id || !PROMPT_PLACEMENTS.has(message.placement)) return false;
    notePromptViewed(message.placement).then((counted) => sendResponse({ success: counted }));
    return true;
  }

  if (message?.action === 'featureUsed') {
    if (sender.id !== chrome.runtime.id || !FEATURES.has(message.feature)) return false;
    noteFeatureUsed(message.feature).then((counted) => sendResponse({ success: counted }));
    return true;
  }

  if (message?.action === 'captionSignIn') {
    if (sender.id !== chrome.runtime.id || !sender.tab?.id) return false;
    openCaptionSignIn(sender.tab)
      .then((opened) => sendResponse({ success: opened }))
      .catch(() => sendResponse({ success: false }));
    return true;
  }

  if (message.action === 'processFurigana') {
    noteBusy();
    const { caption = false, pageKey = '', ...payload } = message.payload || {};
    // Caption text follows the caption allowance; page text the daily characters, for a page not started yet.
    const allowed = caption === true
      ? getCaptionAllowance().then((allowance) => ({ open: allowanceOpen(allowance), allowance }))
      : admitPage(pageKey);
    allowed.then(({ open, allowance }) => {
      if (!open && caption !== true) {
        void notePageLimit();
        sendResponse({ success: false, error: 'Daily page characters used', errorCode: 'page_limit', allowance });
        return;
      }
      if (!open) {
        void noteCaptionLimit();
        sendResponse({ success: false, error: 'Caption allowance used', errorCode: 'caption_limit', allowance });
        return;
      }
      handleFuriganaRequest(payload, { caption: caption === true })
        .then(({ sentChars = 0, ...result }) => {
          recordSuccessfulFuriganaDay();
          if (caption !== true) void notePageChars(sentChars);
          sendResponse({ success: true, ...result });
        })
        .catch((error) => {
          console.error('Furigana request failed', error);
          sendResponse({ success: false, ...serializeApiError(error) });
        });
    });
    return true; // Keep the message channel open for async response
  }

  if (message?.action === 'lookupLocalizedDefinition') {
    const validText = value => typeof value === 'string' && Array.from(value).length <= 64
      && !/[\u0000-\u001f\u007f]/.test(value) && !/https?:\/\//i.test(value);
    if (sender.id !== chrome.runtime.id || !validText(message.word) || !message.word.trim()
        || !validText(message.reading) || !['', 'hiragana', 'katakana', 'romaji'].includes(message.readingType)
        || !['en', 'ja', 'ko', 'zh-CN', 'zh_CN', 'zh_TW', 'zh-TW', 'es', 'pt-BR', 'pt_BR', 'fr', 'vi'].includes(message.uiLocale)
        || typeof message.cacheOnly !== 'boolean') {
      sendResponse({ success: false, error: 'Invalid localized lookup' });
      return false;
    }
    lookupLocalizedDefinition(message.word, message.reading, message.readingType,
      message.uiLocale, { cacheOnly: message.cacheOnly })
      // `supporter` (a local token check) lets a Supporter's tooltip translate without a click.
      .then(async data => sendResponse({ success: true, data, supporter: await hasSupporterToken().catch(() => false) }))
      .catch(() => sendResponse({ success: false, error: 'Localized lookup unavailable' }));
    return true;
  }

  if (message.action === 'lookupDefinition') {
    lookupDefinition(message.word, message.reading, message.readingType)
      .then((data) => sendResponse({ success: true, data }))
      .catch((error) => {
        console.error('Definition lookup failed', error);
        sendResponse({ success: false, ...serializeApiError(error) });
      });
    return true;
  }

  if (message.action === 'fetchKanjiBreakdown') {
    fetchKanjiBreakdown(message.word)
      .then((data) => sendResponse({ success: true, data }))
      .catch((error) => {
        console.error('Kanji breakdown fetch failed', error);
        sendResponse({ success: false, ...serializeApiError(error) });
      });
    return true;
  }

  if (message.action === 'playAudio') {
    handlePlayAudio(message.word, message.reading)
      .then((result) => sendResponse({ success: true, ...result }))
      .catch((error) => sendResponse({
        success: false,
        error: error.message,
        ...(error.rateLimitType && { rateLimitType: error.rateLimitType }),
        ...(error.retryAfter != null && { retryAfter: error.retryAfter }),
      }));
    return true;
  }

  if (message.action === 'fetchProxyAudio') {
    try {
      const parsed = new URL(message.url);
      if (parsed.protocol !== 'https:') {
        sendResponse({ success: false, error: 'Disallowed audio protocol' });
        return true;
      }
      if (parsed.hostname !== 'www.ezfurigana.com') {
        sendResponse({ success: false, error: 'Disallowed audio host' });
        return true;
      }
      // Port '' means the URL uses the scheme's default (443 for https).
      // Reject any explicit non-default port to prevent port-scanning SSRF.
      if (parsed.port !== '' && parsed.port !== '443') {
        sendResponse({ success: false, error: 'Disallowed audio port' });
        return true;
      }
    } catch {
      sendResponse({ success: false, error: 'Invalid URL' });
      return true;
    }
    handleFetchProxyAudio(message.url)
      .then((result) => sendResponse({ success: true, ...result }))
      .catch((error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (message.action === 'reportReadingError') {
    // Preserve the backend's browser-specific report source label.
    handleReportReadingError(message.payload, 'Chrome-Extension-TSUKERU')
      .then(() => sendResponse({ success: true }))
      .catch((error) => sendResponse({ success: false, ...serializeApiError(error) }));
    return true;
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-furigana') return;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const accessIssue = await getTabAccessIssue(tab);
    if (accessIssue) {
      if (accessIssue === 'file-access-disabled') {
        console.warn("Tsukeru: Enable 'Allow access to file URLs' to use Tsukeru on local files.");
      }
      return;
    }

    await ensureContentScript(tab.id);
    await toggleFuriganaInTab(tab.id);
  } catch (err) {
    console.error('Tsukeru: command handler failed', err);
  }
});

/** The keyboard shortcut's toggle, also used by the page dock's ふ tab. */
async function toggleFuriganaInTab(tabId) {
  const state = await chrome.tabs.sendMessage(tabId, { action: 'getFuriganaState' })
    .catch(() => null);

  if (state?.active) {
    await chrome.tabs.sendMessage(tabId, { action: 'clearFurigana' });
  } else {
    const settings = await chrome.storage.sync.get(DEFAULT_SETTINGS);
    await chrome.tabs.sendMessage(tabId, { action: 'applyFurigana', settings });
  }
}

/** Automatic furigana for the site of a tab's address, switched first when `listed` is a boolean, and the toggle's shortcut. */
async function pageDockSite(url, listed) {
  const site = siteKey(url);
  if (site && typeof listed === 'boolean') await setAutoSite(site, listed);
  const commands = await chrome.commands?.getAll?.().catch(() => []) || [];
  return {
    available: Boolean(site),
    listed: await isAutoSite(url),
    shortcut: commands.find((command) => command.name === 'toggle-furigana')?.shortcut || '',
  };
}

async function ensureContentScript(tabId) {
  if (!chrome.scripting) return;

  // If the content script is already present (manifest auto-injection path),
  // avoid reinjecting to prevent top-level const redeclaration errors.
  // ⚠️ This error-message check is fragile: browser wording can change across
  // versions/locales. The guard in content-main.js (window.__TSUKERU_LOADED__)
  // provides a second line of defense if this check misses.
  try {
    await chrome.tabs.sendMessage(tabId, { action: 'getFuriganaState' });
    return;
  } catch (error) {
    const message = String(error?.message || '').toLowerCase();
    const noReceiver =
      message.includes('receiving end does not exist') ||
      message.includes('could not establish connection');
    if (!noReceiver) {
      throw error;
    }
  }

  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['content.css'] });
  } catch (e) {
    // Ignore if already injected or not permitted.
  }
  // Inject the split content scripts in manifest dependency order.
  // The guard in content-main.js (window.__TSUKERU_LOADED__) prevents
  // double-initialization if the manifest already auto-injected them.
  await injectContentScripts({ tabId });
}

// The top page's content scripts, in manifest dependency order.
const CONTENT_SCRIPT_FILES = [
  'js/i18n.js',
  'js/ui-messages.js',
  'js/content-ui.js',
  'js/content-plus.js',
  'js/content-rate-limit.js',
  'js/content-dom.js',
  'js/content-shadow.js',
  'js/tooltip-async-state.js',
  'js/word-rules.js',
  'js/vocab-model.js',
  'js/content-vocab.js',
  'js/content-tooltip.js',
  'js/content-dock.js',
  'js/content-caption-cues.js',
  'js/content-caption-layer.js',
  'js/content-caption-tools.js',
  'js/content-caption-study.js',
  'js/content-captions.js',
  'js/content-main.js',
];

async function injectContentScripts(target) {
  for (const file of CONTENT_SCRIPT_FILES) {
    try {
      await chrome.scripting.executeScript({ target, files: [file] });
    } catch (e) {
      // Ignore if already injected or not permitted.
    }
  }
}

// Embedded frames that reported a video, per tab (session storage survives a
// background restart): the top page asks whether there is one, and starts them.
const VIDEO_FRAMES_KEY = 'videoFrames';
// Set once Japanese captions were found; the popup then never shows its caption tip (popup-main).
const CAPTION_TIP_DONE_KEY = 'captionTipDone';
const MAX_VIDEO_FRAMES = 8;

async function readVideoFrames() {
  try {
    const stored = (await chrome.storage.session.get(VIDEO_FRAMES_KEY))[VIDEO_FRAMES_KEY];
    return stored && typeof stored === 'object' ? stored : {};
  } catch (_) {
    return {};
  }
}

async function noteVideoFrame(tabId, frameId) {
  const frames = await readVideoFrames();
  const list = (Array.isArray(frames[tabId]) ? frames[tabId] : []).filter((id) => id !== frameId);
  frames[tabId] = [...list, frameId].slice(-MAX_VIDEO_FRAMES);
  // Keep a few tabs only; closed tabs are dropped below.
  const kept = Object.entries(frames).slice(-20);
  await chrome.storage.session.set({ [VIDEO_FRAMES_KEY]: Object.fromEntries(kept) }).catch(() => {});
}

chrome.tabs?.onRemoved?.addListener((tabId) => {
  readVideoFrames().then((frames) => {
    if (!frames[tabId]) return;
    delete frames[tabId];
    chrome.storage.session.set({ [VIDEO_FRAMES_KEY]: frames }).catch(() => {});
  });
});

/** The top page turned furigana on: start captions in its frames that have a video. */
async function startTabFrameCaptions(tabId) {
  const frames = (await readVideoFrames())[tabId] || [];
  await Promise.all(frames.map((frameId) => startFrameCaptions(tabId, frameId, { topActive: true })));
  return frames.length;
}

/**
 * The words of a video playing in an embedded frame, for the top page to
 * answer the popup with: the most recent video frame that has subtitle lines.
 */
async function frameVideoWords(tabId) {
  const frames = ((await readVideoFrames())[tabId] || []).slice().reverse();
  for (const frameId of frames) {
    const answer = await chrome.tabs.sendMessage(tabId, { action: 'getVideoWords', frameVideoWords: true }, { frameId }).catch(() => null);
    if (answer?.available !== true || !Array.isArray(answer.words) || !Array.isArray(answer.units)) continue;
    return {
      available: true,
      supporter: answer.supporter === true,
      coverage: Number.isFinite(answer.coverage) ? Math.min(1, Math.max(0, answer.coverage)) : 0,
      words: answer.words,
      units: answer.units,
    };
  }
  return { available: false };
}

let contentStylesText = null;

/** Tsukeru's own content.css text, read once from the extension package. */
async function readContentStyles() {
  if (contentStylesText === null) {
    const response = await fetch(chrome.runtime.getURL('content.css'));
    contentStylesText = response.ok ? await response.text() : '';
  }
  return contentStylesText;
}

/** The caption tip of an embedded video frame, for the top page to answer the popup with. */
async function frameCaptionHint(tabId) {
  const frames = ((await readVideoFrames())[tabId] || []).slice().reverse();
  for (const frameId of frames) {
    const answer = await chrome.tabs.sendMessage(tabId, { action: 'getCaptionHint', frameCaptionHint: true }, { frameId }).catch(() => null);
    if (answer?.hint === 'track_off') return { hint: 'track_off' };
  }
  return { hint: '' };
}

/**
 * An embedded frame with a video (its content scripts run in every frame, in
 * captions-only mode): when the top page has furigana, start that frame's
 * captions with the stored settings. Nothing is injected; frames already
 * have the scripts from the manifest.
 */
async function startFrameCaptions(tabId, frameId, { topActive = false } = {}) {
  if (!topActive) {
    const state = await chrome.tabs.sendMessage(tabId, { action: 'getFuriganaState' }, { frameId: 0 }).catch(() => null);
    if (!state?.active) return false;
  }
  const settings = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  await chrome.tabs.sendMessage(tabId, { action: 'applyFurigana', settings, frameCaptions: true }, { frameId }).catch(() => {});
  return true;
}
