/*
Module: popup-settings
Purpose: Manage popup settings, display language and UI theme, the live furigana preview, the sites with automatic furigana, content-script bootstrapping, and apply/clear actions.

Inputs:
- Settings controls (reading-type segments with the romaji style menu, popup-size segments, level chips, switches, ruby style toolbar) and theme-toggle events, system theme changes, active-tab info, stored sync settings (including UI language/theme and My Words display settings), and the popup theme cache.

Outputs:
- The popup's one-time caption tip (`showCaptionTip`): a notice when the tab's started video has Japanese captions turned off.
- Updated settings in storage, popup theme and accessible toggle labels, apply/clear command messages, and live Study mode / known-reading updates to content scripts.

Side Effects:
- Reads/writes `chrome.storage.sync` (including the automatic-furigana site list) and `captionTipDone` in `chrome.storage.local` (the caption tip was closed, or Japanese captions were found), and the popup's localStorage language/theme cache; listens for preference changes and reloads after a language save.
- Injects content scripts/CSS in dependency order, updates popup notices, Apply/Clear state, preview UI, and sends live level and appearance updates.
- On Firefox for Android, closes the full-screen popup after sending Apply or completing Clear, so the page can process and report its own errors.

Failure Modes:
- Unsupported tabs reject apply/clear actions.
- Injection/messaging failures return localized errors selected from structured metadata.
- Language save failures retain the previous selection and show a localized notice.
- Theme storage failures retain the current appearance; an unavailable cache falls back to system colours on opening.

Security Notes:
- Apply/clear actions require explicit user-triggered popup interactions.
- Stores settings only in extension-owned storage; accepts only light/dark theme choices.
*/
// Settings constants, shared utilities, report modal — imported by all popup modules.
import { hasSupportedLocalFileExtension } from './utils.js';
import { readAutoSites, setAutoSite, siteKey } from './auto-sites.js';

export const DEFAULT_SETTINGS = {
  // Level filter, as on EZFurigana (see normalizeLevel).
  levelSystem: 'jlpt',
  jlptLevel: 5,
  gradeLevel: 4,
  furiganaType: 'hiragana',
  // The last romaji style used, so leaving romaji and coming back keeps it.
  romajiStyle: 'romaji',
  highlightMode: 'off',
  watchDynamic: true,
  removeCustomStyling: false,
  rubySize: 0.65,
  rubyColor: '#475569',
  rubyWeight: 'normal',
  // Known words lose their readings, as on EZFurigana; Study mode hides all readings until clicked.
  hideKnownFurigana: true,
  studyMode: false,
  // Dictionary popup size on pages: small, medium, or large.
  popupSize: 'medium',
  // Pitch marks in the dictionary popup: always, or only once the word is played.
  showPitch: false,
  // The page dock (the ふ tab, and Explain, Listen and Copy beside selected text) on pages with furigana.
  pageDock: true,
};

export const DICTIONARY_MAX_SENSES = 3;
export const DEFINITION_CACHE_TTL = 5 * 60 * 1000;

// ── Shared DOM/tab utilities ──────────────────────────────────────────────────

export function t(key, substitutions, fallback = '') {
  return TsukeruI18n.t(key, substitutions, fallback);
}

export function userFacingError(error, operation) {
  return TsukeruUiMessages.errorMessage(error, operation, t);
}

export function applyI18nToPopupDom(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    const message = key ? t(key) : '';
    if (message) el.textContent = message;
  });

  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const key = el.getAttribute('data-i18n-title');
    const message = key ? t(key) : '';
    if (message) el.setAttribute('title', message);
  });

  root.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
    const key = el.getAttribute('data-i18n-aria-label');
    const message = key ? t(key) : '';
    if (message) el.setAttribute('aria-label', message);
  });

  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder');
    const message = key ? t(key) : '';
    if (message) el.setAttribute('placeholder', message);
  });
}

// The synchronous head script supplies the first paint; sync storage is authoritative.
export function initThemeToggle() {
  const button = document.getElementById('themeToggle');
  if (!button) return;
  const root = document.documentElement;
  const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
  const normalizeTheme = (value) => value === 'light' || value === 'dark' ? value : null;
  let preference = normalizeTheme(root.dataset.theme);
  let revision = 0;
  let pendingWrites = 0;
  let saveQueue = Promise.resolve();

  function render() {
    const dark = preference ? preference === 'dark' : systemTheme.matches;
    const label = dark
      ? t('theme_switch_to_light', undefined, 'Switch to light mode')
      : t('theme_switch_to_dark', undefined, 'Switch to dark mode');
    button.title = label;
    button.setAttribute('aria-label', label);
  }

  function applyPreference(value) {
    preference = normalizeTheme(value);
    if (preference) root.dataset.theme = preference;
    else root.removeAttribute('data-theme');
    try {
      if (preference) localStorage.setItem('tsukeru.uiTheme', preference);
      else localStorage.removeItem('tsukeru.uiTheme');
    } catch (_) {
      console.warn('Tsukeru: popup theme cache is unavailable');
    }
    render();
  }

  systemTheme.addEventListener('change', () => {
    if (!preference) render();
  });

  button.addEventListener('click', () => {
    const dark = preference ? preference === 'dark' : systemTheme.matches;
    const nextTheme = dark ? 'light' : 'dark';
    revision += 1;
    applyPreference(nextTheme);
    // Serialize rapid clicks and ignore intermediate storage echoes.
    pendingWrites += 1;
    saveQueue = saveQueue.then(() => chrome.storage.sync.set({ uiTheme: nextTheme }))
      .catch(() => console.warn('Tsukeru: could not save the UI theme'))
      .finally(() => { pendingWrites -= 1; });
  });

  function onThemeChanged(changes, area) {
    if (area !== 'sync' || !changes.uiTheme || pendingWrites) return;
    revision += 1;
    applyPreference(changes.uiTheme.newValue);
  }
  chrome.storage.onChanged.addListener(onThemeChanged);
  window.addEventListener('pagehide', () => {
    chrome.storage.onChanged.removeListener(onThemeChanged);
  }, { once: true });

  render();
  const loadRevision = revision;
  chrome.storage.sync.get('uiTheme').then((stored) => {
    // A click or a storage event during the read wins over its older snapshot.
    if (revision === loadRevision) applyPreference(stored.uiTheme);
  }).catch(() => console.warn('Tsukeru: could not load the UI theme'));
}

// Reload dynamic UI after a successful language save; keep the reader in Settings.
export function initLocaleSelect() {
  const select = document.getElementById('uiLocale');
  if (!select) return;
  let saved = TsukeruI18n.preference();
  let saving = false;
  const cache = value => {
    try { localStorage.setItem('tsukeru.uiLocale', value); }
    catch (_) { console.warn('Tsukeru: popup language cache is unavailable'); }
  };
  const reload = value => {
    cache(value);
    const url = new URL(location.href);
    url.hash = 'settings';
    history.replaceState(null, '', url.href);
    location.reload();
  };
  const syncSelectLang = () => {
    select.lang = select.selectedOptions[0]?.lang || document.documentElement.lang;
  };
  const autoName = TsukeruI18n.locales[TsukeruI18n.autoLocale()].name;
  document.getElementById('uiLocaleAuto').textContent =
    t('settings_option_language_auto', [autoName], 'Auto (' + autoName + ')');
  select.value = saved;
  cache(saved);
  syncSelectLang();
  select.addEventListener('change', async () => {
    syncSelectLang();
    const next = TsukeruI18n.normalize(select.value);
    if (next === saved || saving) return;
    saving = true;
    select.disabled = true;
    try {
      await chrome.storage.sync.set({ uiLocale: next });
      saved = next;
      reload(next);
    } catch (_) {
      select.value = saved;
      syncSelectLang();
      showNotice(t('settings_language_save_error', undefined, 'Could not save the display language. Please try again.'));
      saving = false;
      select.disabled = false;
    }
  });
  const unsubscribe = TsukeruI18n.subscribe(() => {
    const next = TsukeruI18n.preference();
    if (!saving && next !== saved) reload(next);
  });
  window.addEventListener('pagehide', unsubscribe, { once: true });
}

// Errors and limits appear just above Apply / Clear in EZFurigana's status-register style.
// Success is shown by the buttons themselves and only announced to screen readers.
let dismissedNoticeKind = '';

export function showNotice(message, kind = 'error', { refresh = false } = {}) {
  const notice = document.getElementById('status');
  if (!notice) return;
  const noticeKind = kind === 'limit' || kind === 'info' ? kind : 'error';
  // A closed countdown stays closed while it keeps ticking.
  if (refresh && dismissedNoticeKind === noticeKind) return;
  dismissedNoticeKind = '';
  const label = notice.querySelector('.popup-notice-label');
  const text = notice.querySelector('.popup-notice-message');
  if (label) {
    label.textContent = noticeKind === 'limit' ? t('notice_label_limit', undefined, 'Limit')
      : noticeKind === 'info' ? t('notice_label_tip', undefined, 'Tip')
        : t('notice_label_error', undefined, 'Error');
  }
  // Only a tip shown once (showCaptionTip) remembers being closed.
  delete notice.dataset.once;
  if (text) text.textContent = message;
  notice.dataset.status = noticeKind;
  notice.setAttribute('role', noticeKind === 'error' ? 'alert' : 'status');
  notice.hidden = false;
}

/** Whether This page already shows a notice or a card that asks for something, so the next one waits. */
export function pageCardShown() {
  return ['status', 'pageLevelAsk', 'plusNote', 'reviewPrompt'].some((id) => document.getElementById(id)?.hidden === false);
}

export function hideNotice({ dismissed = false, kind = '' } = {}) {
  const notice = document.getElementById('status');
  if (!notice || notice.hidden) return;
  if (kind && notice.dataset.status !== kind) return;
  if (dismissed) dismissedNoticeKind = notice.dataset.status || '';
  notice.hidden = true;
}

// The caption tip shows until it is closed once, or until Japanese captions were found anywhere (set by the background).
const CAPTION_TIP_DONE_KEY = 'captionTipDone';

/**
 * A quiet, one-time tip: the tab's started video has Japanese captions that are turned off.
 * Checked when the popup opens and again after Apply, since it needs furigana to be on.
 * Never replaces another notice, and is never shown again once closed.
 */
export async function showCaptionTip() {
  try {
    const stored = await chrome.storage.local.get(CAPTION_TIP_DONE_KEY);
    if (stored?.[CAPTION_TIP_DONE_KEY]) return;
    const tab = await getActiveTab();
    if (!tab?.id || !/^https?:\/\//i.test(tab.url || '')) return;
    const answer = await chrome.tabs.sendMessage(tab.id, { action: 'getCaptionHint' }, { frameId: 0 }).catch(() => null);
    if (answer?.hint !== 'track_off') return;
    const notice = document.getElementById('status');
    if (!notice?.hidden) return;
    showNotice(t('caption_tip_track_off', undefined, 'This video has Japanese captions. Turn on Japanese captions in the player (CC) to see furigana on them.'), 'info');
    notice.dataset.once = CAPTION_TIP_DONE_KEY;
  } catch (_) {
    // No tip.
  }
}

export function announce(message) {
  const region = document.getElementById('statusAnnounce');
  if (!region) return;
  region.textContent = '';
  // Re-set on the next frame so a repeated message is read again.
  requestAnimationFrame(() => { region.textContent = message; });
}

export async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs?.[0];
}

// Compatibility export for popup modules that still import the older helper name.
export function isHttpTab(url = '') {
  return isSupportedPageTab(url);
}

export function isSupportedPageTab(url = '') {
  if (!/^(https?|file):\/\//i.test(url)) {
    return false;
  }
  if (/^file:\/\//i.test(url)) {
    return hasSupportedLocalFileExtension(url);
  }
  return true;
}

export function getUnsupportedTabMessage(url = '') {
  if (/^file:\/\//i.test(url) && !hasSupportedLocalFileExtension(url)) {
    return t(
      'status_open_supported_page',
      undefined,
      'Open an http/https page or a local HTML/XHTML file and try again.'
    );
  }

  if (!/^(https?|file):\/\//i.test(url)) {
    return t(
      'status_open_supported_page',
      undefined,
      'Open an http/https page or a local HTML/XHTML file and try again.'
    );
  }

  return '';
}

export async function ensureContentScript(tabId) {
  if (!chrome.scripting) return;

  // Manifest auto-injects content scripts on supported pages.
  // Probe first so popup-driven apply does not double-inject and redeclare consts.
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
    console.warn('insertCSS failed (may be fine):', e);
  }
  // Inject the split content scripts in manifest dependency order.
  for (const file of [
    'js/i18n.js',
    'js/ui-messages.js',
    'js/content-ui.js',
    'js/content-rate-limit.js',
    'js/content-dom.js',
    'js/tooltip-async-state.js',
    'js/word-rules.js',
    'js/content-tooltip.js',
    'js/content-main.js',
  ]) {
    await chrome.scripting.executeScript({ target: { tabId }, files: [file] });
  }
}

// ── Report modal ──────────────────────────────────────────────────────────────

export function openReportModal(word, reading, context) {
  document.getElementById('extReportWord').value = word || '';
  document.getElementById('extReportReading').value = reading || '';
  document.getElementById('extReportContext').value = context || '';
  document.getElementById('extReportCorrect').value = '';
  document.getElementById('extReportError').classList.add('hidden');
  document.getElementById('extReportSuccess').classList.add('hidden');
  document.getElementById('extReportError').textContent = '';
  document.getElementById('extReportSuccess').textContent = '';
  const submitBtn = document.getElementById('extReportSubmit');
  submitBtn.disabled = false;
  submitBtn.textContent = t('report_submit_button', undefined, 'Submit Report');
  const modal = document.getElementById('extReportModal');
  modal.classList.remove('hidden');
  requestAnimationFrame(() => modal.classList.add('show'));
}

export function closeReportModal() {
  const modal = document.getElementById('extReportModal');
  modal.classList.remove('show');
  setTimeout(() => modal.classList.add('hidden'), 200);
}

// ── My Words display settings ─────────────────────────────────────────────────

/** Send Study mode and the known-reading setting to the page, so they apply without re-applying furigana. */
export async function sendWordDisplaySettings() {
  const { hideKnownFurigana, studyMode } = await chrome.storage.sync.get({
    hideKnownFurigana: DEFAULT_SETTINGS.hideKnownFurigana,
    studyMode: DEFAULT_SETTINGS.studyMode,
  });
  const tab = await getActiveTab();
  if (!tab?.id || !isSupportedPageTab(tab.url)) return;
  chrome.tabs.sendMessage(tab.id, {
    action: 'updateWordDisplay',
    settings: { hideKnownFurigana: hideKnownFurigana !== false, studyMode: studyMode === true },
  }).catch(() => {});
}

// ── Automatic furigana sites ──────────────────────────────────────────────────

function removeIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 5 5');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M0 0h1v1H0zM4 0h1v1H4zM1 1h1v1H1zM3 1h1v1H3zM2 2h1v1H2zM1 3h1v1H1zM3 3h1v1H3zM0 4h1v1H0zM4 4h1v1H4z');
  svg.appendChild(path);
  return svg;
}

/** "Always on <site>" with the site in its own span, whatever the language's word order. */
function autoSiteLabel(label, site) {
  const marker = '\u0001';
  const [before, after = ''] = t('popup_auto_site', [marker], `Always on ${marker}`).split(marker);
  const host = document.createElement('span');
  host.className = 'auto-site-label-host';
  host.textContent = site;
  label.replaceChildren(document.createTextNode(before), host, document.createTextNode(after));
}

/**
 * The "Always on <site>" switch under Apply for the open tab's site (hidden
 * where Tsukeru cannot run), and Settings > Page behavior's list of every
 * listed site, each with a remove button. `onListed` runs when the open tab's
 * site is switched on, so its page gets furigana right away.
 */
async function initAutoSites({ onListed = () => {} } = {}) {
  const row = document.getElementById('autoSiteRow');
  const toggle = document.getElementById('autoSite');
  const label = document.getElementById('autoSiteLabel');
  const list = document.getElementById('autoSiteList');
  const empty = document.getElementById('autoSiteEmpty');
  if (!row || !toggle || !label || !list) return;
  const tab = await getActiveTab().catch(() => null);
  const current = siteKey(tab?.url || '');
  let sites = await readAutoSites().catch(() => []);
  if (current) autoSiteLabel(label, current);

  const render = () => {
    row.hidden = !current;
    toggle.checked = Boolean(current) && sites.includes(current);
    list.replaceChildren(...sites.map((site) => {
      const item = document.createElement('li');
      item.className = 'auto-site';
      const name = document.createElement('span');
      name.className = 'auto-site-name';
      name.textContent = site;
      name.title = site;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'auto-site-remove';
      const label = t('settings_auto_site_remove', [site], `Remove ${site}`);
      remove.setAttribute('aria-label', label);
      remove.title = label;
      remove.appendChild(removeIcon());
      remove.addEventListener('click', async () => {
        const index = sites.indexOf(site);
        await save(site, false);
        // Keep keyboard focus in the list after its row goes away.
        const buttons = list.querySelectorAll('.auto-site-remove');
        buttons[Math.min(index, buttons.length - 1)]?.focus();
      });
      item.append(name, remove);
      return item;
    }));
    list.hidden = sites.length === 0;
    if (empty) empty.hidden = sites.length > 0;
  };

  async function save(site, listed) {
    try {
      sites = await setAutoSite(site, listed);
    } catch (_) {
      showNotice(t('settings_auto_site_failed', undefined, 'Could not save this site. Try again.'), 'error');
    }
    render();
  }

  toggle.addEventListener('change', async () => {
    await save(current, toggle.checked);
    if (sites.includes(current)) onListed();
  });
  render();
}

/** The page dock's hidden sites (its "Hide on this site"), and showing it on all of them again. */
async function initPageDockSites() {
  const button = document.getElementById('pageDockShowSites');
  if (!button) return;
  const render = (sites) => {
    const count = Array.isArray(sites) ? sites.length : 0;
    button.hidden = count === 0;
    button.textContent = t('settings_page_dock_hidden', [String(count)], `Show again on hidden sites (${count})`);
  };
  button.addEventListener('click', async () => {
    await chrome.storage.sync.remove('pageDockHiddenSites').catch(() => {});
    render((await chrome.storage.sync.get({ pageDockHiddenSites: [] })).pageDockHiddenSites);
  });
  render((await chrome.storage.sync.get({ pageDockHiddenSites: [] })).pageDockHiddenSites);
}

// ── Level filter and ruby size ────────────────────────────────────────────────

// As on EZFurigana: JLPT 5 is "All kanji", 6 is "Beyond N1"; school grades run 2-8,
// where 7 is junior high and 8 is non-jōyō only.
const ALL_KANJI_LEVEL = 5;
const BEYOND_N1_LEVEL = 6;
const JUNIOR_HIGH_GRADE = 7;
const NON_JOYO_GRADE = 8;
const RUBY_SIZE_MIN = 0.1;
const RUBY_SIZE_MAX = 1;
const RUBY_SIZE_STEP = 0.05;

/** Stored level settings with out-of-range values replaced; content-dom's setLevelFilter applies the same rule. */
export function normalizeLevel(stored = {}) {
  const jlpt = Number(stored.jlptLevel);
  const grade = Number(stored.gradeLevel);
  return {
    levelSystem: stored.levelSystem === 'grade' ? 'grade' : 'jlpt',
    jlptLevel: Number.isInteger(jlpt) && jlpt >= 1 && jlpt <= BEYOND_N1_LEVEL ? jlpt : ALL_KANJI_LEVEL,
    gradeLevel: Number.isInteger(grade) && grade >= 2 && grade <= NON_JOYO_GRADE ? grade : DEFAULT_SETTINGS.gradeLevel,
  };
}

function gradeLabel(grade) {
  if (grade === JUNIOR_HIGH_GRADE) return t('settings_level_junior_high', undefined, 'Junior high');
  if (grade === NON_JOYO_GRADE) return t('settings_level_non_joyo', undefined, 'Non-jōyō only');
  return t('settings_level_grade_n', [String(grade)], `Gr. ${grade}`);
}

/** The sentence under the level chips, worded as on EZFurigana. */
export function describeLevel(level) {
  if (level.levelSystem === 'grade') {
    if (level.gradeLevel >= NON_JOYO_GRADE) {
      return t(
        'settings_level_desc_non_joyo',
        undefined,
        'Furigana only on non-jōyō kanji, special readings, and words with more than one reading.'
      );
    }
    const grade = gradeLabel(level.gradeLevel);
    return t(
      'settings_level_desc_grade',
      [grade],
      `Furigana on kanji from ${grade} up, plus special readings and words with more than one reading.`
    );
  }
  if (level.jlptLevel === ALL_KANJI_LEVEL) {
    return t('settings_level_desc_all', undefined, 'Furigana on every word with kanji.');
  }
  if (level.jlptLevel === BEYOND_N1_LEVEL) {
    return t('settings_level_desc_beyond_n1', undefined, 'Furigana only on words outside the JLPT lists.');
  }
  const levels = [];
  for (let n = level.jlptLevel; n >= 1; n -= 1) levels.push(`N${n}`);
  const list = levels.join(', ');
  return t('settings_level_desc_jlpt', [list], `Furigana on words in ${list} and words outside the JLPT lists.`);
}

// The romaji furigana types, as on EZFurigana: 'romaji' is spelled out as the kana are
// (toukyou), the rest are its styles. Each one's preview reading of 東京.
const ROMAJI_PREVIEWS = {
  'romaji-hepburn': 'tōkyō',
  'romaji-plain': 'tokyo',
  romaji: 'toukyou',
  'romaji-kunrei': 'tôkyô',
};
const ROMAJI_TYPES = Object.keys(ROMAJI_PREVIEWS);

function isRomajiType(value) {
  return ROMAJI_TYPES.includes(value);
}

/** The stored reading type and last romaji style, or their defaults when not valid. */
export function readFuriganaType(stored) {
  const type = stored?.furiganaType;
  const furiganaType = ['hiragana', 'katakana'].includes(type) || isRomajiType(type) ? type : DEFAULT_SETTINGS.furiganaType;
  const last = isRomajiType(stored?.romajiStyle) ? stored.romajiStyle : DEFAULT_SETTINGS.romajiStyle;
  return { furiganaType, romajiStyle: isRomajiType(furiganaType) ? furiganaType : last };
}

/**
 * The style menu under "ro", as on EZFurigana: the first press turns romaji on
 * in its last style, and pressing it again opens the menu.
 */
export function bindFuriganaType({ group, trigger, menu, getType, getStyle, choose }) {
  const options = () => Array.from(menu.querySelectorAll('[data-romaji-style]'));
  const setOpen = (open, { returnFocus = false } = {}) => {
    menu.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    if (open) (options().find((option) => option.getAttribute('aria-checked') === 'true') || options()[0])?.focus();
    else if (returnFocus) trigger.focus();
  };
  group.querySelectorAll('button[data-value]').forEach((button) => {
    button.addEventListener('click', () => {
      if (button !== trigger) {
        setOpen(false);
        choose(button.dataset.value);
      } else if (isRomajiType(getType())) {
        setOpen(menu.hidden);
      } else {
        choose(getStyle());
      }
    });
  });
  options().forEach((option) => {
    option.addEventListener('click', () => {
      choose(option.dataset.romajiStyle);
      setOpen(false, { returnFocus: true });
    });
  });
  menu.addEventListener('keydown', (event) => {
    const list = options();
    const index = list.indexOf(document.activeElement);
    const next = {
      ArrowDown: (index + 1) % list.length,
      ArrowUp: (index - 1 + list.length) % list.length,
      Home: 0,
      End: list.length - 1,
    }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      list[next].focus();
    } else if (event.key === 'Tab') {
      setOpen(false);
    }
  });
  // Capture: Escape closes only the menu, not the popup around it.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || menu.hidden) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    setOpen(false, { returnFocus: true });
  }, true);
  document.addEventListener('pointerdown', (event) => {
    if (!menu.hidden && !menu.contains(event.target) && !trigger.contains(event.target)) setOpen(false);
  });
}

function clampRubySize(value) {
  if (!Number.isFinite(value)) return DEFAULT_SETTINGS.rubySize;
  const stepped = Number((Math.round(value / RUBY_SIZE_STEP) * RUBY_SIZE_STEP).toFixed(2));
  return Math.min(RUBY_SIZE_MAX, Math.max(RUBY_SIZE_MIN, stepped));
}

// ── Settings form ─────────────────────────────────────────────────────────────

export async function initSettingsForm() {
  const applyBtn = document.getElementById('applyBtn');
  const clearBtn = document.getElementById('clearBtn');
  const againBtn = document.getElementById('againBtn');
  const furiganaTypeGroup = document.getElementById('furiganaType');
  const romajiMenu = document.getElementById('romajiMenu');
  const levelRows = document.getElementById('levelRows');
  const levelDescription = document.getElementById('levelDescription');
  const watchDynamicCheckbox = document.getElementById('watchDynamic');
  const pageDockCheckbox = document.getElementById('pageDock');
  const showPitchCheckbox = document.getElementById('showPitch');
  const customStylingCheckbox = document.getElementById('customRubyStyling');
  const appearanceControls = document.getElementById('appearanceControls');
  const hideKnownCheckbox = document.getElementById('hideKnownFurigana');
  const popupSizeGroup = document.getElementById('popupSize');
  const highlightGroup = document.getElementById('highlightMode');
  const highlightKeys = {
    jlpt: document.getElementById('highlightKeyJlpt'),
    pos: document.getElementById('highlightKeyPos'),
  };
  const rubySizeDown = document.getElementById('rubySizeDown');
  const rubySizeUp = document.getElementById('rubySizeUp');
  const rubySizeValue = document.getElementById('rubySizeValue');
  const rubyBoldButton = document.getElementById('rubyBold');
  const rubyStyleReset = document.getElementById('rubyStyleReset');
  const rubyColorSwatch = document.getElementById('rubyColorSwatch');
  const rubyColorButton = document.getElementById('rubyColorButton');
  const rubyColorPalette = document.getElementById('rubyColorPalette');
  const preview = document.getElementById('rubyPreview');
  const previewWord = document.getElementById('rubyPreviewWord');
  const previewReading = document.getElementById('rubyPreviewReading');
  let rateLimitInterval = null;
  let pageApplied = false;
  // A setting changed that only processing the page again can show.
  let pageStale = false;
  let level = normalizeLevel(DEFAULT_SETTINGS);
  let furiganaType = DEFAULT_SETTINGS.furiganaType;
  let romajiStyle = DEFAULT_SETTINGS.romajiStyle;
  let highlightMode = DEFAULT_SETTINGS.highlightMode;
  let rubySize = DEFAULT_SETTINGS.rubySize;
  let rubyColor = DEFAULT_SETTINGS.rubyColor;
  let rubyWeight = DEFAULT_SETTINGS.rubyWeight;
  let popupSize = DEFAULT_SETTINGS.popupSize;

  /**
   * One button for the page: Add furigana, or Hide furigana once it shows, with a small
   * Apply again beside it. After a change that needs the page processed again, Update furigana leads.
   */
  function showPageState(applied) {
    pageApplied = applied;
    if (!applied) pageStale = false;
    const busy = applyBtn.hasAttribute('aria-busy');
    const buttons = [applyBtn, clearBtn, againBtn];
    const pressed = buttons.find((button) => button === document.activeElement);
    applyBtn.hidden = !busy && applied && !pageStale;
    clearBtn.hidden = busy || !applied;
    againBtn.hidden = busy || !applied || pageStale;
    applyBtn.textContent = busy
      ? t('actions_applying', undefined, 'Adding...')
      : pageStale ? t('actions_update', undefined, 'Update furigana') : t('actions_apply', undefined, 'Add furigana');
    // The button just pressed may be gone: keep the keyboard on the one that took its place.
    if (pressed?.hidden) buttons.find((button) => !button.hidden)?.focus();
  }

  function markPageStale() {
    if (!pageApplied) return;
    pageStale = true;
    showPageState(true);
  }

  // Firefox for Android shows the popup full screen over the page (see popup-theme-init.js).
  function closesAfterPageAction() {
    return document.documentElement.dataset.platform === 'android';
  }

  function setApplyBusy(busy) {
    if (busy) applyBtn.setAttribute('aria-busy', 'true');
    else applyBtn.removeAttribute('aria-busy');
    showPageState(pageApplied);
  }

  async function refreshPageState() {
    let applied = false;
    try {
      const tab = await getActiveTab();
      if (tab?.id && isSupportedPageTab(tab.url || '')) {
        const response = await chrome.tabs.sendMessage(tab.id, { action: 'getFuriganaState' });
        applied = response?.active === true;
      }
    } catch (_) {
      // No content script on this page yet: it has no furigana.
    }
    if (!applyBtn.hasAttribute('aria-busy')) showPageState(applied);
  }

  function formatCooldown(ms) {
    return TsukeruUiMessages.formatDuration(ms, t);
  }

  async function refreshRateLimitState() {
    try {
      const response = await chrome.runtime.sendMessage({ action: 'getRateLimitState' });
      const record = response?.state?.furigana;
      const expiresAt = Number(record?.expiresAt);
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        applyBtn.disabled = false;
        hideNotice({ kind: 'limit' });
        if (rateLimitInterval) clearInterval(rateLimitInterval);
        rateLimitInterval = null;
        return false;
      }
      const render = (refresh) => {
        const remaining = expiresAt - Date.now();
        if (remaining <= 0) {
          applyBtn.disabled = false;
          hideNotice({ kind: 'limit' });
          announce(t('rate_limit_ready', undefined, 'Ready to retry.'));
          if (rateLimitInterval) clearInterval(rateLimitInterval);
          rateLimitInterval = null;
          return;
        }
        applyBtn.disabled = true;
        showNotice(
          t('rate_limit_wait', [formatCooldown(remaining)], `Furigana paused. Try again in ${formatCooldown(remaining)}.`),
          'limit',
          { refresh },
        );
      };
      render(false);
      if (rateLimitInterval) clearInterval(rateLimitInterval);
      rateLimitInterval = setInterval(() => render(true), 1000);
      return true;
    } catch (_) {
      applyBtn.disabled = false;
      return false;
    }
  }

  function setPressed(group, value) {
    group.querySelectorAll('button[data-value]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.value === value));
    });
  }

  function onSegment(group, handler) {
    group.querySelectorAll('button[data-value]').forEach((button) => {
      button.addEventListener('click', () => {
        setPressed(group, button.dataset.value);
        handler(button.dataset.value);
      });
    });
  }

  function isLevelChipActive(chip) {
    const system = chip.dataset.levelSystem;
    if (system === 'all') return level.levelSystem === 'jlpt' && level.jlptLevel === ALL_KANJI_LEVEL;
    const value = Number(chip.dataset.level);
    return system === level.levelSystem && value === (system === 'grade' ? level.gradeLevel : level.jlptLevel);
  }

  function renderLevel() {
    levelRows.querySelectorAll('.level-chip').forEach((chip) => {
      chip.setAttribute('aria-pressed', String(isLevelChipActive(chip)));
    });
    levelDescription.textContent = describeLevel(level);
  }

  // Size, colour, weight and highlights only apply with Tsukeru's ruby styling, so they dim without it.
  function renderAppearance() {
    const custom = customStylingCheckbox.checked;
    appearanceControls.disabled = !custom;
    rubySizeValue.textContent = `${Math.round(rubySize * 100)}%`;
    rubySizeDown.disabled = rubySize <= RUBY_SIZE_MIN;
    rubySizeUp.disabled = rubySize >= RUBY_SIZE_MAX;
    rubyBoldButton.setAttribute('aria-pressed', String(rubyWeight === 'bold'));
    rubyColorSwatch.style.background = rubyColor;
    rubyColorPalette.querySelectorAll('.color-swatch').forEach((swatch) => {
      const selected = swatch.dataset.color === rubyColor;
      swatch.classList.toggle('selected', selected);
      swatch.setAttribute('aria-pressed', String(selected));
    });
    setPressed(highlightGroup, highlightMode);
    Object.entries(highlightKeys).forEach(([mode, key]) => {
      key.hidden = mode !== highlightMode;
    });
    preview.style.setProperty('--preview-ruby-size', `${rubySize}em`);
    preview.style.setProperty('--preview-ruby-color', rubyColor);
    preview.style.setProperty('--preview-ruby-weight', rubyWeight);
    preview.dataset.customStyle = custom ? 'on' : 'off';
    preview.dataset.highlight = highlightMode;
    // 漢字 is the same in every romaji style; 東京 shows how they differ.
    previewWord.textContent = isRomajiType(furiganaType) ? '東京' : '漢字';
    previewReading.textContent = ROMAJI_PREVIEWS[furiganaType] || (furiganaType === 'katakana' ? 'カンジ' : 'かんじ');
  }

  function renderFuriganaType() {
    setPressed(furiganaTypeGroup, isRomajiType(furiganaType) ? 'romaji' : furiganaType);
    romajiMenu.querySelectorAll('[data-romaji-style]').forEach((option) => {
      option.setAttribute('aria-checked', String(option.dataset.romajiStyle === furiganaType));
    });
  }

  function collectSettings() {
    return {
      ...level,
      furiganaType,
      romajiStyle,
      highlightMode,
      watchDynamic: watchDynamicCheckbox.checked,
      pageDock: pageDockCheckbox.checked,
      showPitch: showPitchCheckbox.checked,
      removeCustomStyling: !customStylingCheckbox.checked,
      hideKnownFurigana: hideKnownCheckbox.checked,
      popupSize,
      rubySize,
      rubyColor,
      rubyWeight,
    };
  }

  // Load stored settings
  const stored = await chrome.storage.sync.get(DEFAULT_SETTINGS);
  level = normalizeLevel(stored);
  ({ furiganaType, romajiStyle } = readFuriganaType(stored));
  highlightMode = ['off', 'jlpt', 'pos'].includes(stored.highlightMode)
    ? stored.highlightMode
    : DEFAULT_SETTINGS.highlightMode;
  rubySize = clampRubySize(Number(stored.rubySize));
  rubyColor = /^#[0-9a-f]{6}$/i.test(stored.rubyColor || '') ? stored.rubyColor : DEFAULT_SETTINGS.rubyColor;
  rubyWeight = stored.rubyWeight === 'bold' ? 'bold' : 'normal';
  watchDynamicCheckbox.checked = stored.watchDynamic === true;
  pageDockCheckbox.checked = stored.pageDock !== false;
  showPitchCheckbox.checked = stored.showPitch === true;
  customStylingCheckbox.checked = stored.removeCustomStyling !== true;
  hideKnownCheckbox.checked = stored.hideKnownFurigana !== false;
  popupSize = ['small', 'medium', 'large'].includes(stored.popupSize) ? stored.popupSize : DEFAULT_SETTINGS.popupSize;
  renderFuriganaType();
  setPressed(popupSizeGroup, popupSize);
  levelRows.querySelectorAll('.level-chip[data-level-system="grade"]').forEach((chip) => {
    const grade = Number(chip.dataset.level);
    if (grade < JUNIOR_HIGH_GRADE) chip.textContent = gradeLabel(grade);
  });
  // Japanese readers think in school grades first, as on EZFurigana.
  if (TsukeruI18n.language().toLowerCase().startsWith('ja')) {
    levelRows.insertBefore(
      levelRows.querySelector('[data-level-row="grade"]'),
      levelRows.querySelector('[data-level-row="jlpt"]')
    );
  }
  renderLevel();
  // Choosing a Japanese level for the first time (popup-level) also sets the furigana level.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || (!changes.levelSystem && !changes.jlptLevel)) return;
    level = normalizeLevel({
      ...level,
      ...(changes.levelSystem ? { levelSystem: changes.levelSystem.newValue } : {}),
      ...(changes.jlptLevel ? { jlptLevel: changes.jlptLevel.newValue } : {}),
    });
    renderLevel();
  });
  renderAppearance();
  await refreshRateLimitState();
  refreshPageState();

  // Auto-save on any change
  const saveSettings = async () => {
    const settings = collectSettings();
    await chrome.storage.sync.set(settings);
    const tab = await getActiveTab();
    if (tab?.id) {
      chrome.tabs.sendMessage(tab.id, {
        action: 'updateAppearance',
        color: settings.rubyColor,
        size: `${settings.rubySize.toFixed(2)}em`,
        weight: settings.rubyWeight,
        highlightMode: settings.highlightMode,
        removeCustomStyling: settings.removeCustomStyling,
      }).catch(() => {});
    }
  };

  bindFuriganaType({
    group: furiganaTypeGroup,
    trigger: document.getElementById('romajiTrigger'),
    menu: romajiMenu,
    getType: () => furiganaType,
    getStyle: () => romajiStyle,
    choose: (value) => {
      furiganaType = value;
      if (isRomajiType(value)) romajiStyle = value;
      renderFuriganaType();
      renderAppearance();
      saveSettings();
      markPageStale();
    },
  });
  // Open tooltips pick the new size up through chrome.storage.onChanged.
  onSegment(popupSizeGroup, (value) => {
    popupSize = value;
    saveSettings();
  });
  levelRows.querySelectorAll('.level-chip').forEach((chip) => {
    chip.addEventListener('click', async () => {
      const system = chip.dataset.levelSystem;
      const value = Number(chip.dataset.level);
      if (system === 'grade') level = { ...level, levelSystem: 'grade', gradeLevel: value };
      else level = { ...level, levelSystem: 'jlpt', jlptLevel: system === 'all' ? ALL_KANJI_LEVEL : value };
      renderLevel();
      await saveSettings();
      const tab = await getActiveTab();
      if (tab?.id) {
        chrome.tabs.sendMessage(tab.id, { action: 'updateLevel', settings: level }).catch(() => {});
      }
    });
  });
  watchDynamicCheckbox.addEventListener('change', saveSettings);
  // Pages show or remove the dock through chrome.storage.onChanged.
  pageDockCheckbox.addEventListener('change', saveSettings);
  initPageDockSites().catch(() => {});
  showPitchCheckbox.addEventListener('change', saveSettings);
  // Switching on the open tab's site also adds furigana to it now.
  initAutoSites({ onListed: () => { if (!pageApplied) applyFuriganaToPage(); } });
  customStylingCheckbox.addEventListener('change', () => {
    renderAppearance();
    saveSettings();
  });
  hideKnownCheckbox.addEventListener('change', async () => {
    await saveSettings();
    await sendWordDisplaySettings();
  });
  onSegment(highlightGroup, (value) => {
    highlightMode = value;
    renderAppearance();
    saveSettings();
  });
  const stepRubySize = (direction) => {
    rubySize = clampRubySize(rubySize + direction * RUBY_SIZE_STEP);
    renderAppearance();
    saveSettings();
  };
  rubySizeDown.addEventListener('click', () => stepRubySize(-1));
  rubySizeUp.addEventListener('click', () => stepRubySize(1));
  rubyBoldButton.addEventListener('click', () => {
    rubyWeight = rubyWeight === 'bold' ? 'normal' : 'bold';
    renderAppearance();
    saveSettings();
  });
  rubyStyleReset.addEventListener('click', () => {
    rubySize = DEFAULT_SETTINGS.rubySize;
    rubyColor = DEFAULT_SETTINGS.rubyColor;
    rubyWeight = DEFAULT_SETTINGS.rubyWeight;
    renderAppearance();
    saveSettings();
  });
  const setPaletteOpen = (open) => {
    rubyColorPalette.hidden = !open;
    rubyColorButton.setAttribute('aria-expanded', String(open));
  };
  rubyColorButton.addEventListener('click', () => setPaletteOpen(rubyColorPalette.hidden));
  rubyColorPalette.querySelectorAll('.color-swatch').forEach((swatch) => {
    swatch.addEventListener('click', () => {
      rubyColor = swatch.dataset.color;
      setPaletteOpen(false);
      rubyColorButton.focus();
      renderAppearance();
      saveSettings();
    });
  });

  applyBtn.addEventListener('click', async () => {
    await applyFuriganaToPage();
  });
  againBtn.addEventListener('click', async () => {
    await applyFuriganaToPage();
  });
  // AI-checked readings (popup-plus.js) are chosen while the page is processed.
  document.getElementById('aiReadings')?.addEventListener('change', markPageStale);
  clearBtn.addEventListener('click', async () => {
    await clearFuriganaFromPage();
  });
  document.getElementById('statusClose')?.addEventListener('click', () => {
    const once = document.getElementById('status')?.dataset.once;
    if (once === CAPTION_TIP_DONE_KEY) chrome.storage.local.set({ [CAPTION_TIP_DONE_KEY]: true }).catch(() => {});
    hideNotice({ dismissed: true });
    [applyBtn, clearBtn].find((button) => !button.hidden && !button.disabled)?.focus();
  });

  async function applyFuriganaToPage() {
    hideNotice();
    await refreshRateLimitState();
    if (applyBtn.disabled) return;
    const settings = collectSettings();
    await chrome.storage.sync.set(settings);
    // Study mode is switched on the This page tab; carry its stored value.
    const { studyMode } = await chrome.storage.sync.get({ studyMode: DEFAULT_SETTINGS.studyMode });
    settings.studyMode = Boolean(studyMode);
    const tab = await getActiveTab();
    const unsupportedMessage = getUnsupportedTabMessage(tab?.url || '');
    if (!tab?.id || unsupportedMessage) {
      showNotice(
        unsupportedMessage || t('status_open_supported_page', undefined, 'Open an http/https page or local HTML file and try again.'),
        'error'
      );
      return;
    }
    try {
      setApplyBusy(true);
      try {
        await ensureContentScript(tab.id);
      } catch (_) {
        throw Object.assign(new Error('Page connection failed'), { errorCode: 'page_connection' });
      }
      if (closesAfterPageAction()) {
        // Android pauses the page behind the full-screen popup, so processing would wait
        // until the reader returns. Return now; the page shows its own failure toasts.
        chrome.tabs.sendMessage(tab.id, { action: 'applyFurigana', settings }).catch(() => {});
        window.close();
        return;
      }
      let response;
      try {
        response = await chrome.tabs.sendMessage(tab.id, { action: 'applyFurigana', settings });
      } catch (_) {
        throw Object.assign(new Error('Page connection failed'), { errorCode: 'page_connection' });
      }
      if (response?.ok) {
        pageApplied = true;
        pageStale = false;
        announce(response.captionsOnly
          ? t('status_captions_only', undefined, "This page has no Japanese text of its own. Furigana will show in the video's Japanese captions.")
          : response.pending
            ? t('status_waiting_for_content', undefined, 'Waiting for page content...')
            : t('status_furigana_applied', undefined, 'Furigana applied'));
        // Furigana is on now: the tab's video may have Japanese captions turned off.
        void showCaptionTip();
      } else {
        const structuredFailure = response?.rateLimitType
          || response?.errorCode === 'service_unavailable'
          || response?.status === 429
          || response?.status === 503;
        if (structuredFailure) {
          const hasSharedCooldown = await refreshRateLimitState();
          if (hasSharedCooldown) return;

          const retryAt = Number(response?.retryAt);
          if (Number.isFinite(retryAt) && retryAt > Date.now()) {
            applyBtn.disabled = true;
            showNotice(
              t('rate_limit_wait', [formatCooldown(retryAt - Date.now())], `Furigana paused. Try again in ${formatCooldown(retryAt - Date.now())}.`),
              'limit',
            );
            return;
          }
          if (response?.errorCode === 'service_unavailable') {
            showNotice(
              t('rate_limit_service_unavailable', undefined, 'The service is temporarily unavailable. Please try again later.'),
              'error',
            );
            return;
          }
        }
        throw response || {}; // Preserve structured metadata; never render raw error text.
      }
    } catch (err) {
      console.warn('Tsukeru: apply failed', err?.errorCode || 'unknown');
      showNotice(userFacingError(err, 'apply'), 'error');
    } finally {
      setApplyBusy(false);
    }
  }

  async function clearFuriganaFromPage() {
    hideNotice();
    const tab = await getActiveTab();
    const unsupportedMessage = getUnsupportedTabMessage(tab?.url || '');
    if (!tab?.id || unsupportedMessage) {
      showNotice(
        unsupportedMessage || t('status_open_supported_page', undefined, 'Open an http/https page or local HTML file and try again.'),
        'error'
      );
      return;
    }
    try {
      await chrome.tabs.sendMessage(tab.id, { action: 'clearFurigana' });
      showPageState(false);
      announce(t('status_furigana_cleared', undefined, 'Furigana cleared'));
      if (closesAfterPageAction()) window.close();
    } catch (err) {
      console.error(err);
      showNotice(t('status_reload_and_retry', undefined, 'Could not connect to this page. Reload it and try again.'), 'error');
    }
  }
}
