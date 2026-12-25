/*
Module: content-dock
Purpose: Show the page dock on a page with furigana: a small ふ tab at the screen edge that turns furigana on and off, with Study mode and a menu beside it while it is pointed at, and a pill beside selected Japanese text with Explain, Listen (only while EZFurigana offers sentence audio) and Copy with furigana. Its menu has the furigana level. Settings > Page behavior turns it off.

Inputs:
- Furigana state from content-main (`isFuriganaActive`, Tsukeru's ruby on the page) and Study mode, via `syncPageDock()`.
- The page selection, read once it settles: its text without readings (rt, rp, rtc), at most 120 characters with whitespace collapsed, as the server counts.
- `pageDock`, `pageDockSelection` (both default on) and `pageDockHiddenSites` in sync storage, `pageDockPlace` in local storage, and their changes.
- Whether this site gets furigana automatically and the toggle's keyboard shortcut, from the background (`pageDockSite`).
- The shared i18n catalog, saved UI theme, and the tooltip's account audio, Explain, notice and refusal helpers.

Outputs:
- One dock element on the top-level page: the edge tab and its menu, the selection pill, and a panel beside the selection for first-use notices and explanations.
- `toggleFurigana` (the same path as the keyboard shortcut), `pageDockSite`, `playSentence` and `explainSentence` messages to the background.

Side Effects:
- Adds and removes the dock element and its page listeners (selection, pointer, scroll, resize, Escape) while it is shown.
- Writes `pageDockPlace` and the shared first-use notice keys to local storage, and `studyMode`, the furigana level, `pageDock`, `pageDockSelection` and `pageDockHiddenSites` to sync storage, when the reader uses those controls.
- Puts the selected text on the clipboard when Copy is pressed: as word(reading), the website's Copy format, or plain while furigana is hidden.
- Keeps explanations shown on this page in the tooltip's bounded map; the background keeps them on this device.
- Shows the explained text with the furigana the page already has for it; no request is made for readings.

Failure Modes:
- Selections longer than 10,000 characters (readings included) are refused without being read.
- Text that is empty or has no Japanese shows no pill. A little over 120 characters, the pill shows the count and only Copy works; far over, it has only Copy.
- A refused or failed request shows the tooltip's refusal toast; a reloaded extension leaves the buttons inert.

Security Notes:
- Buttons act only on trusted (user) clicks; the page cannot press them.
- Selected text is sent only when the reader presses Listen or Explain, after the first-use notice; nothing is logged.
- Explanations render as text through the tooltip's DOM helpers, never as HTML.
- The site of `pageDockSite` is the background's own reading of the tab's address, never sent from here.
*/

const PAGE_DOCK_MAX_CHARS = 120;
const PAGE_DOCK_COUNT_FROM = 100;
const PAGE_DOCK_COPY_ONLY_FROM = 240;
const PAGE_DOCK_RAW_SCAN_LIMIT = 10000;
const PAGE_DOCK_SETTING_KEY = 'pageDock';
const PAGE_DOCK_SELECTION_KEY = 'pageDockSelection';
const PAGE_DOCK_HIDDEN_SITES_KEY = 'pageDockHiddenSites';
const PAGE_DOCK_PLACE_KEY = 'pageDockPlace';
const PAGE_DOCK_MAX_HIDDEN_SITES = 100;
const PAGE_DOCK_DEFAULT_PLACE = { side: 'right', y: 0.88 };
const PAGE_DOCK_MARGIN = 8;
const PAGE_DOCK_DRAG_THRESHOLD = 5;
const PAGE_DOCK_SETTLE_MS = 250;
const PAGE_DOCK_SCROLL_STEP = 24;
const PAGE_DOCK_JAPANESE_RE = /[぀-ヿ㐀-䶿一-鿿豈-﫿ｦ-ﾟ]/;
// eslint-disable-next-line no-control-regex
const PAGE_DOCK_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;
// Pixel icons on the popup's and website's grid, 2 px a cell.
const PAGE_DOCK_ICONS = {
  // The extension icon's ふ.
  furigana: '<svg class="tsukeru-dock-icon-fu" viewBox="0 0 11 10" shape-rendering="crispEdges" aria-hidden="true"><path d="M4 0h2v1H4zM6 1h1v1H6zM5 2h1v1H5zM4 3h1v1H4zM4 4h1v1H4zM1 5h1v1H1zM5 5h2v1H5zM9 5h1v1H9zM1 6h1v1H1zM7 6h1v1H7zM10 6h1v1H10zM0 7h1v1H0zM7 7h1v1H7zM10 7h1v1H10zM3 8h1v1H3zM7 8h1v1H7zM4 9h3v1H4z"/></svg>',
  // A graduation cap.
  study: '<svg class="tsukeru-dock-icon-study" viewBox="0 0 11 8" shape-rendering="crispEdges" aria-hidden="true"><path d="M4 0h3v1H4zM2 1h7v1H2zM0 2h11v1H0zM2 3h7v1H2zM10 3h1v1H10zM4 4h3v1H4zM10 4h1v1H10zM2 5h1v1H2zM8 5h1v1H8zM10 5h1v1H10zM2 6h7v1H2zM10 6h1v1H10zM3 7h5v1H3z"/></svg>',
  more: '<svg class="tsukeru-dock-icon-more" viewBox="0 0 8 2" shape-rendering="crispEdges" aria-hidden="true"><path d="M0 0h2v1H0zM3 0h2v1H3zM6 0h2v1H6zM0 1h2v1H0zM3 1h2v1H3zM6 1h2v1H6z"/></svg>',
  // A speech bubble with lines of text.
  explain: '<svg class="tsukeru-dock-icon-explain" viewBox="0 0 9 9" shape-rendering="crispEdges" aria-hidden="true"><path d="M1 0h7v1H1zM0 1h1v1H0zM8 1h1v1H8zM0 2h1v1H0zM2 2h5v1H2zM8 2h1v1H8zM0 3h1v1H0zM8 3h1v1H8zM0 4h1v1H0zM2 4h3v1H2zM8 4h1v1H8zM0 5h1v1H0zM8 5h1v1H8zM1 6h1v1H1zM3 6h5v1H3zM1 7h2v1H1zM1 8h1v1H1z"/></svg>',
  listen: '<svg class="tsukeru-dock-icon-listen" viewBox="0 0 9 7" shape-rendering="crispEdges" aria-hidden="true"><path d="M3 0h1v1H3zM7 0h1v1H7zM2 1h2v1H2zM8 1h1v1H8zM0 2h4v1H0zM6 2h1v1H6zM8 2h1v1H8zM0 3h4v1H0zM6 3h1v1H6zM8 3h1v1H8zM0 4h4v1H0zM6 4h1v1H6zM8 4h1v1H8zM2 5h2v1H2zM8 5h1v1H8zM3 6h1v1H3zM7 6h1v1H7z"/></svg>',
  copy: '<svg class="tsukeru-dock-icon-copy" viewBox="0 0 9 9" shape-rendering="crispEdges" aria-hidden="true"><path d="M0 0h6v1H0zM0 1h1v1H0zM5 1h1v1H5zM0 2h1v1H0zM3 2h6v1H3zM0 3h1v1H0zM3 3h1v1H3zM8 3h1v1H8zM0 4h1v1H0zM3 4h1v1H3zM5 4h2v1H5zM8 4h1v1H8zM0 5h4v1H0zM8 5h1v1H8zM3 6h1v1H3zM5 6h2v1H5zM8 6h1v1H8zM3 7h1v1H3zM8 7h1v1H8zM3 8h6v1H3z"/></svg>',
  check: '<svg class="tsukeru-dock-icon-check" viewBox="0 0 8 6" shape-rendering="crispEdges" aria-hidden="true"><path d="M7 0h1v1H7zM6 1h2v1H6zM0 2h1v1H0zM5 2h2v1H5zM0 3h2v1H0zM4 3h2v1H4zM1 4h4v1H1zM2 5h2v1H2z"/></svg>',
  minus: '<svg class="tsukeru-dock-icon-step" viewBox="0 0 5 5" shape-rendering="crispEdges" aria-hidden="true"><path d="M0 2h5v1H0z"/></svg>',
  plus: '<svg class="tsukeru-dock-icon-step" viewBox="0 0 5 5" shape-rendering="crispEdges" aria-hidden="true"><path d="M2 0h1v5H2zM0 2h5v1H0z"/></svg>',
};

// The furigana levels in the menu, from the most furigana to the least, as Settings has them.
const PAGE_DOCK_ALL_LEVEL = { levelSystem: 'jlpt', jlptLevel: 5 };
const PAGE_DOCK_LEVELS = {
  jlpt: [PAGE_DOCK_ALL_LEVEL, ...[4, 3, 2, 1, 6].map((jlptLevel) => ({ levelSystem: 'jlpt', jlptLevel }))],
  grade: [PAGE_DOCK_ALL_LEVEL, ...[2, 3, 4, 5, 6, 7, 8].map((gradeLevel) => ({ levelSystem: 'grade', gradeLevel }))],
};

let pageDock = null;
let pageDockEnabled = null;
let pageDockPillEnabled = true;
let pageDockHiddenHere = false;
let pageDockPlace = { ...PAGE_DOCK_DEFAULT_PLACE };
let pageDockStorageBound = false;

/**
 * The selected text as it is sent and counted: NFC, whitespace collapsed to
 * single spaces. `status` is ok, empty, not_japanese or too_long.
 */
function pageDockTextStatus(raw, max = PAGE_DOCK_MAX_CHARS) {
  const text = String(raw || '').normalize('NFC').split(/\s+/).filter(Boolean).join(' ');
  const count = Array.from(text).length;
  if (!text) return { text: '', status: 'empty', count: 0 };
  if (!PAGE_DOCK_JAPANESE_RE.test(text) || PAGE_DOCK_CONTROL_RE.test(text)) return { text, status: 'not_japanese', count };
  if (count > max) return { text, status: 'too_long', count };
  return { text, status: 'ok', count };
}

/** Whether the pill shows for a selection: Japanese of two characters or more that was short enough to read. */
function pageDockPillFits({ status, count }) {
  return (status === 'ok' && count > 1) || (status === 'too_long' && count > 0);
}

/** A stored tab position: the side, and the height as a share of the window, kept clear of its corners. */
function pageDockCleanPlace(value) {
  const y = Number(value?.y);
  return {
    side: value?.side === 'left' ? 'left' : 'right',
    y: value && Number.isFinite(y) ? Math.min(0.95, Math.max(0.05, y)) : PAGE_DOCK_DEFAULT_PLACE.y,
  };
}

/** This page's site as auto-sites.js keys it: the hostname without `www.`, or '' for a page without one. */
function pageDockSiteKey(address = window.location) {
  if (address.protocol !== 'https:' && address.protocol !== 'http:') return '';
  return String(address.hostname || '').toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
}

function pageDockHiddenSites(value) {
  return (Array.isArray(value) ? value : []).filter((site) => typeof site === 'string' && site);
}

/**
 * The page selection without readings or Tsukeru's own UI, as `pageDockTextStatus` reports it.
 * `withReadings` adds `readings`: the page's readings of the whole words in it, as spans into `text`.
 */
function pageDockReadSelection({ withReadings = false } = {}) {
  const selection = window.getSelection?.();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return pageDockTextStatus('');
  const range = selection.getRangeAt(0);
  const container = range.commonAncestorContainer;
  const element = container?.nodeType === 1 ? container : container?.parentElement;
  if (element?.isContentEditable) return pageDockTextStatus('');
  if (element?.closest?.('.tsukeru-page-dock, .tsukeru-word-tooltip, input, textarea')) return pageDockTextStatus('');
  // Large selections are refused before cloning them; readings count here too.
  const raw = selection.toString();
  if (raw.length > PAGE_DOCK_RAW_SCAN_LIMIT) return { text: '', status: 'too_long', count: 0 };
  const box = document.createElement('div');
  box.append(range.cloneContents());
  box.querySelectorAll('rtc, script, style, noscript, template, .tsukeru-page-dock, .tsukeru-word-tooltip')
    .forEach((node) => node.remove());
  const status = pageDockTextStatus(getPlainTextWithoutReadings(box));
  if (withReadings && status.status === 'ok') status.readings = wordRules()?.shownReadings(status.text, wholeWordsIn(box)) || [];
  return status;
}

/** The menu's levels for stored settings, and where the stored one is among them. School grades come first for Japanese readers. */
function pageDockLevels(stored = {}, japanese = false) {
  const jlpt = Number(stored.jlptLevel);
  const grade = Number(stored.gradeLevel);
  if (stored.levelSystem === 'grade') {
    const at = PAGE_DOCK_LEVELS.grade.findIndex((level) => level.gradeLevel === grade);
    // 4 is the level's default (content-dom's setLevelFilter).
    return { system: 'grade', at: at < 0 ? 3 : at };
  }
  const at = Math.max(0, PAGE_DOCK_LEVELS.jlpt.findIndex((level) => level.jlptLevel === jlpt));
  return { system: at === 0 && japanese ? 'grade' : 'jlpt', at };
}

function pageDockLevelName({ levelSystem, jlptLevel, gradeLevel }) {
  if (levelSystem === 'grade') {
    if (gradeLevel === 7) return t('settings_level_junior_high', undefined, 'Junior high');
    if (gradeLevel === 8) return t('settings_level_non_joyo', undefined, 'Non-jōyō only');
    return t('settings_level_grade_n', [String(gradeLevel)], `Gr. ${gradeLevel}`);
  }
  if (jlptLevel === 5) return t('settings_level_all', undefined, 'All kanji');
  if (jlptLevel === 6) return t('settings_level_beyond_n1', undefined, 'Beyond N1');
  return `N${jlptLevel}`;
}

/**
 * The text of a range as the website's Copy writes it: word(reading) for each
 * reading on screen, a line per block. Readings hidden by the level or as known
 * words stay out; Study mode only covers them, so they are copied. A word the
 * range holds only a part of is copied without its reading.
 */
function pageDockTextWithReadings(range) {
  let text = '';
  const slice = (node) => {
    const value = node.nodeValue || '';
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : value.length;
    return value.slice(from, to);
  };
  const visit = (node) => {
    if (!range.intersectsNode(node)) return;
    if (node.nodeType === 3) {
      text += slice(node).replace(/\s+/g, ' ');
      return;
    }
    if (node.nodeType !== 1 || SENTENCE_SKIP_TAGS.has(node.tagName) || node.tagName === 'RTC') return;
    if (node.getAttribute('data-tsukeru-reading-only') === 'true' || node.matches('.alt-indicator, [data-tsukeru-extension-ui]')) return;
    if (node.tagName === 'BR' || node.tagName === 'HR') {
      text += '\n';
      return;
    }
    const block = SENTENCE_BLOCK_TAGS.has(node.tagName);
    if (block) text += '\n';
    const from = text.length;
    node.childNodes.forEach(visit);
    if (node.tagName === 'RUBY') {
      const plain = (value) => value.replace(/\s+/g, '');
      const whole = plain(text.slice(from)) === plain(getPlainTextWithoutReadings(node));
      const reading = Array.from(node.querySelectorAll('rt'))
        .filter((rt) => window.getComputedStyle(rt).display !== 'none')
        .map((rt) => rt.textContent.trim()).join('');
      if (whole && reading && text.length > from) text += `(${reading})`;
    }
    if (block) text += '\n';
  };
  // A selection inside one word still starts from its ruby.
  const container = range.commonAncestorContainer;
  const element = container.nodeType === 1 ? container : container.parentElement;
  visit(element?.closest('ruby') || element);
  return text.replace(/ *\n */g, '\n').replace(/ {2,}/g, ' ').replace(/\n{2,}/g, '\n').trim().normalize('NFC');
}

// ── Building ─────────────────────────────────────────────────────────────────

function pageDockElement(tag, className) {
  const element = document.createElement(tag);
  element.className = className;
  return element;
}

function pageDockButton(className, icon) {
  const button = pageDockElement('button', `tsukeru-dock-button ${className}`);
  button.type = 'button';
  button.innerHTML = PAGE_DOCK_ICONS[icon];
  return button;
}

/** The accessible name, also shown beside the button (content.css) while it is pointed at. */
function pageDockLabel(button, label, extra = '') {
  button.setAttribute('aria-label', label);
  button.dataset.label = extra ? `${label} · ${extra}` : label;
}

function pageDockMenuItem(role = 'menuitem') {
  const item = pageDockElement('button', 'tsukeru-dock-menu-item');
  item.type = 'button';
  item.tabIndex = -1;
  item.setAttribute('role', role);
  const mark = pageDockElement('span', 'tsukeru-dock-menu-mark');
  if (role === 'menuitemcheckbox') mark.innerHTML = PAGE_DOCK_ICONS.check;
  const text = pageDockElement('span', 'tsukeru-dock-menu-text');
  item.append(mark, text);
  return item;
}

function createPageDock() {
  const root = pageDockElement('div', 'tsukeru-page-dock');
  root.setAttribute('data-tsukeru-extension-ui', 'true');

  const rail = pageDockElement('div', 'tsukeru-dock-rail');
  rail.setAttribute('role', 'toolbar');
  rail.setAttribute('aria-label', 'Tsukeru');
  rail.setAttribute('aria-orientation', 'vertical');
  const furigana = pageDockButton('tsukeru-dock-furigana', 'furigana');
  const study = pageDockButton('tsukeru-dock-extra tsukeru-dock-study', 'study');
  const more = pageDockButton('tsukeru-dock-extra tsukeru-dock-more', 'more');
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', 'false');

  const menu = pageDockElement('div', 'tsukeru-dock-menu tsukeru-hidden');
  menu.setAttribute('role', 'menu');
  const level = pageDockElement('div', 'tsukeru-dock-menu-level');
  level.setAttribute('role', 'group');
  const levelText = pageDockElement('span', 'tsukeru-dock-menu-text');
  const levelLess = pageDockButton('tsukeru-dock-level-step', 'minus');
  const levelMore = pageDockButton('tsukeru-dock-level-step', 'plus');
  const levelValue = pageDockElement('span', 'tsukeru-dock-level-value');
  levelValue.setAttribute('aria-live', 'polite');
  [levelLess, levelMore].forEach((button) => {
    button.setAttribute('role', 'menuitem');
    button.tabIndex = -1;
  });
  level.append(levelText, levelLess, levelValue, levelMore);
  const autoSite = pageDockMenuItem('menuitemcheckbox');
  const pillSwitch = pageDockMenuItem('menuitemcheckbox');
  const moveSide = pageDockMenuItem();
  const hideSite = pageDockMenuItem();
  const turnOff = pageDockMenuItem();
  autoSite.classList.add('tsukeru-dock-menu-apart');
  hideSite.classList.add('tsukeru-dock-menu-apart');
  menu.append(level, autoSite, pillSwitch, moveSide, hideSite, turnOff);
  rail.append(furigana, study, more, menu);

  const pill = pageDockElement('div', 'tsukeru-dock-pill tsukeru-hidden');
  pill.setAttribute('role', 'toolbar');
  pill.setAttribute('aria-label', 'Tsukeru');
  const explain = pageDockButton('tsukeru-dock-explain', 'explain');
  const explainText = pageDockElement('span', 'tsukeru-dock-button-text');
  explain.append(explainText);
  const listen = pageDockButton('tsukeru-dock-listen', 'listen');
  const copy = pageDockButton('tsukeru-dock-copy', 'copy');
  const count = pageDockElement('span', 'tsukeru-dock-count tsukeru-hidden');
  pill.append(explain, listen, copy, count);

  const panel = pageDockElement('div', 'tsukeru-dock-panel tsukeru-hidden');
  const close = pageDockElement('button', 'tsukeru-dock-panel-close');
  close.type = 'button';
  close.textContent = '×';
  const quote = pageDockElement('p', 'tsukeru-dock-quote tsukeru-hidden');
  quote.setAttribute('lang', 'ja');
  const hint = pageDockElement('p', 'tsukeru-dock-hint tsukeru-hidden');
  hint.setAttribute('role', 'status');
  const notice = pageDockElement('div', 'tsukeru-explain-notice tsukeru-hidden');
  notice.setAttribute('role', 'status');
  const result = pageDockElement('div', 'tsukeru-explain-result tsukeru-hidden');
  result.setAttribute('aria-live', 'polite');
  panel.append(close, quote, hint, notice, result);

  root.append(rail, pill, panel);
  // Pressing a dock button must not clear the reader's selection.
  root.addEventListener('mousedown', (event) => {
    if (event.target?.closest?.('button')) event.preventDefault();
  });
  // The page's own click handlers never see dock clicks.
  root.addEventListener('click', (event) => event.stopPropagation());

  const dock = {
    root, rail, furigana, study, more,
    menu, level, levelText, levelLess, levelValue, levelMore, autoSite, pillSwitch, moveSide, hideSite, turnOff,
    pill, explain, explainText, listen, copy, count,
    panel, close, quote, hint, notice, result,
    listeners: new AbortController(),
    // This site's automatic furigana and the toggle's shortcut, once the background answers.
    site: { available: false, listed: false, shortcut: '' },
    // The menu's levels and the current one, read when it opens.
    levels: { system: 'jlpt', at: 0 },
    // The explanation being shown or waited for; null once the reader closes the panel.
    run: null,
    pending: new Map(),
    anchor: null,
    dismissed: '',
    pointerDown: false,
    dragged: false,
    settleTimer: 0,
    copyTimer: 0,
    scrollFrame: 0,
    scroller: null,
    scrollTop: 0,
  };
  const press = (button, action) => button.addEventListener('click', (event) => { if (event.isTrusted) action(event); });
  press(furigana, () => togglePageDockFurigana(dock));
  press(study, () => togglePageDockStudy(dock));
  press(more, (event) => (menu.classList.contains('tsukeru-hidden')
    ? openPageDockMenu(dock, { focus: event.detail === 0 })
    : closePageDockMenu(dock)));
  press(levelLess, () => stepPageDockLevel(dock, 1));
  press(levelMore, () => stepPageDockLevel(dock, -1));
  press(autoSite, () => togglePageDockAutoSite(dock));
  press(pillSwitch, () => savePageDockSync({ [PAGE_DOCK_SELECTION_KEY]: !pageDockPillEnabled }));
  press(moveSide, () => {
    closePageDockMenu(dock);
    savePageDockPlace({ ...pageDockPlace, side: pageDockPlace.side === 'left' ? 'right' : 'left' });
  });
  press(hideSite, () => hidePageDockOnSite());
  press(turnOff, () => turnOffPageDock());
  press(explain, () => pageDockExplain(dock));
  press(listen, () => pageDockListen(dock));
  press(copy, () => pageDockCopy(dock));
  press(close, () => closePageDockPanel(dock));
  rail.addEventListener('contextmenu', (event) => {
    if (!event.isTrusted || menu.contains(event.target)) return;
    event.preventDefault();
    openPageDockMenu(dock);
  });
  menu.addEventListener('keydown', (event) => movePageDockMenuFocus(dock, event));
  bindPageDockDrag(dock);
  return dock;
}

// ── The edge tab ─────────────────────────────────────────────────────────────

function renderPageDockLabels(dock) {
  const on = Boolean(isFuriganaActive);
  dock.furigana.setAttribute('aria-pressed', on ? 'true' : 'false');
  pageDockLabel(dock.furigana, on
    ? t('content_dock_furigana_hide', undefined, 'Hide furigana')
    : t('content_dock_furigana_show', undefined, 'Show furigana'), dock.site.shortcut);
  dock.study.setAttribute('aria-pressed', isStudyModeOn() ? 'true' : 'false');
  pageDockLabel(dock.study, t('study_mode_label', undefined, 'Study mode'));
  pageDockLabel(dock.more, t('caption_study_more', undefined, 'More'));
  dock.menu.setAttribute('aria-label', t('caption_study_more', undefined, 'More'));

  const item = (button, text) => { button.querySelector('.tsukeru-dock-menu-text').textContent = text; };
  item(dock.autoSite, t('settings_auto_site', undefined, 'Always add furigana on this site'));
  item(dock.pillSwitch, t('content_dock_selection', undefined, 'Buttons beside selected text'));
  item(dock.moveSide, pageDockPlace.side === 'left'
    ? t('content_dock_move_right', undefined, 'Move to the right edge')
    : t('content_dock_move_left', undefined, 'Move to the left edge'));
  item(dock.hideSite, t('content_dock_hide_site', undefined, 'Hide on this site'));
  item(dock.turnOff, t('content_dock_turn_off', undefined, 'Turn off page buttons'));
  renderPageDockLevel(dock);
  dock.autoSite.classList.toggle('tsukeru-hidden', !dock.site.available);
  dock.autoSite.setAttribute('aria-checked', dock.site.listed ? 'true' : 'false');
  dock.pillSwitch.setAttribute('aria-checked', pageDockPillEnabled ? 'true' : 'false');
  dock.hideSite.classList.toggle('tsukeru-hidden', !pageDockSiteKey());

  dock.explainText.textContent = t('content_explain', undefined, 'Explain');
  pageDockLabel(dock.listen, t('content_dock_listen', undefined, 'Listen to the selected text'));
  if (!dock.copyTimer) pageDockLabel(dock.copy, on
    ? t('content_dock_copy_furigana', undefined, 'Copy with furigana')
    : t('content_dock_copy', undefined, 'Copy without furigana'));
  dock.listen.classList.toggle('tsukeru-hidden', !sentenceAudioOn);
  dock.close.setAttribute('aria-label', t('content_close', undefined, 'Close'));
}

/** Sentence audio was switched on or off. */
function renderPageDockAudio() {
  if (pageDock) renderPageDockLabels(pageDock);
}

/** Put the tab at its saved height; its other buttons open toward the middle of the window. */
function renderPageDockPlace(dock, place = pageDockPlace) {
  dock.root.dataset.side = place.side;
  dock.root.dataset.grow = place.y > 0.5 ? 'up' : 'down';
  dock.rail.style.setProperty('--tsukeru-dock-y', String(place.y));
}

async function togglePageDockFurigana(dock) {
  if (dock.dragged || dock.furigana.getAttribute('aria-busy') === 'true') return;
  closePageDockMenu(dock);
  closePageDockPanel(dock);
  hidePageDockPill(dock);
  dock.furigana.setAttribute('aria-busy', 'true');
  await askBackground({ action: 'toggleFurigana' });
  dock.furigana.removeAttribute('aria-busy');
}

/** Study mode on or off; while furigana is hidden, this shows it in Study mode. */
async function togglePageDockStudy(dock) {
  const shown = Boolean(isFuriganaActive);
  const studyMode = !shown || !isStudyModeOn();
  try {
    const { hideKnownFurigana } = await chrome.storage.sync.get({ hideKnownFurigana: true });
    await chrome.storage.sync.set({ studyMode });
    if (isFuriganaActive) applyWordDisplaySettings({ studyMode, hideKnownFurigana });
  } catch (_) {
    // Extension reloaded under the page.
  }
  renderPageDockLabels(dock);
  // The background applies furigana with the stored settings, Study mode included.
  if (!shown) await togglePageDockFurigana(dock);
}

/** Drag the tab along the edge, or across to the other one. */
function bindPageDockDrag(dock) {
  let drag = null;
  const button = dock.furigana;
  button.addEventListener('pointerdown', (event) => {
    if (!event.isTrusted || event.button !== 0) return;
    dock.dragged = false;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, place: null };
    try {
      button.setPointerCapture(event.pointerId);
    } catch (_) {
      // The pointer is already gone; no drag starts.
    }
  });
  button.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    if (!drag.place && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < PAGE_DOCK_DRAG_THRESHOLD) return;
    if (!drag.place) {
      closePageDockMenu(dock);
      dock.root.dataset.dragging = 'true';
    }
    drag.place = pageDockCleanPlace({
      side: event.clientX < window.innerWidth / 2 ? 'left' : 'right',
      y: event.clientY / Math.max(1, window.innerHeight),
    });
    renderPageDockPlace(dock, drag.place);
  });
  const end = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const { place } = drag;
    drag = null;
    delete dock.root.dataset.dragging;
    if (!place) return;
    // The click that ends a drag does not toggle furigana.
    dock.dragged = true;
    setTimeout(() => { dock.dragged = false; }, 0);
    savePageDockPlace(place);
  };
  button.addEventListener('pointerup', end);
  button.addEventListener('pointercancel', end);
}

function savePageDockPlace(place) {
  pageDockPlace = pageDockCleanPlace(place);
  if (pageDock) {
    renderPageDockPlace(pageDock);
    renderPageDockLabels(pageDock);
  }
  try {
    chrome.storage.local.set({ [PAGE_DOCK_PLACE_KEY]: pageDockPlace })?.catch?.(() => {});
  } catch (_) {
    // Extension reloaded under the page.
  }
}

// ── The menu ─────────────────────────────────────────────────────────────────

function pageDockMenuItems(dock) {
  return [...dock.menu.querySelectorAll('button:not(.tsukeru-hidden, :disabled)')];
}

function openPageDockMenu(dock, { focus = false } = {}) {
  hidePageDockPill(dock);
  dock.menu.classList.remove('tsukeru-hidden');
  dock.root.dataset.menu = 'open';
  dock.more.setAttribute('aria-expanded', 'true');
  if (focus) pageDockMenuItems(dock)[0]?.focus();
  // The popup may have changed this site or the level since.
  void refreshPageDockSite(dock);
  void loadPageDockLevel(dock);
}

function renderPageDockLevel(dock) {
  const { system, at } = dock.levels;
  const label = t('settings_label_level', undefined, 'Furigana level');
  dock.level.setAttribute('aria-label', label);
  dock.levelText.textContent = label;
  dock.levelValue.textContent = pageDockLevelName(PAGE_DOCK_LEVELS[system][at]);
  dock.levelLess.setAttribute('aria-label', t('content_dock_level_less', undefined, 'Less furigana'));
  dock.levelMore.setAttribute('aria-label', t('content_dock_level_more', undefined, 'More furigana'));
  dock.levelLess.disabled = at >= PAGE_DOCK_LEVELS[system].length - 1;
  dock.levelMore.disabled = at <= 0;
}

async function loadPageDockLevel(dock) {
  try {
    const stored = await chrome.storage.sync.get({ levelSystem: 'jlpt', jlptLevel: 5, gradeLevel: 4 });
    dock.levels = pageDockLevels(stored, TsukeruI18n.language().toLowerCase().startsWith('ja'));
  } catch (_) {
    // Extension reloaded under the page.
  }
  renderPageDockLevel(dock);
}

/** One level toward less (1) or more (-1) furigana: on this page at once, and stored as Settings stores it. */
function stepPageDockLevel(dock, step) {
  const { system, at } = dock.levels;
  const level = PAGE_DOCK_LEVELS[system][at + step];
  if (!level) return;
  dock.levels = { system, at: at + step };
  renderPageDockLevel(dock);
  setLevelFilter(level);
  void savePageDockSync(level);
}

function closePageDockMenu(dock, { focus = false } = {}) {
  dock.menu.classList.add('tsukeru-hidden');
  delete dock.root.dataset.menu;
  dock.more.setAttribute('aria-expanded', 'false');
  if (focus) dock.more.focus();
}

function movePageDockMenuFocus(dock, event) {
  const items = pageDockMenuItems(dock);
  const at = items.indexOf(document.activeElement);
  const next = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[event.key];
  if (event.key === 'Tab') closePageDockMenu(dock);
  if (next === undefined || !items.length) return;
  event.preventDefault();
  event.stopPropagation();
  items.at(next % items.length)?.focus();
}

/** This site's automatic furigana and the shortcut; with `listed`, switch the site on or off first. */
async function refreshPageDockSite(dock, listed) {
  const answer = await askBackground({ action: 'pageDockSite', ...(typeof listed === 'boolean' ? { listed } : {}) });
  if (answer?.success) {
    dock.site = {
      available: answer.available === true,
      listed: answer.listed === true,
      shortcut: typeof answer.shortcut === 'string' ? answer.shortcut : '',
    };
  }
  renderPageDockLabels(dock);
  return answer?.success === true;
}

async function togglePageDockAutoSite(dock) {
  if (await refreshPageDockSite(dock, !dock.site.listed)) return;
  showToast(t('settings_auto_site_failed', undefined, 'Could not save this site. Try again.'), { type: 'error' });
}

/** Save dock settings; the storage listener then updates every page. */
async function savePageDockSync(values) {
  try {
    await chrome.storage.sync.set(values);
    return true;
  } catch (_) {
    return false;
  }
}

function showPageDockGoneNotice() {
  showToast(t('content_dock_gone', undefined, 'You can bring the page buttons back in Tsukeru’s settings.'), { type: 'info', duration: 7000 });
}

async function hidePageDockOnSite() {
  const site = pageDockSiteKey();
  if (!site) return;
  let sites = [];
  try {
    sites = pageDockHiddenSites((await chrome.storage.sync.get({ [PAGE_DOCK_HIDDEN_SITES_KEY]: [] }))[PAGE_DOCK_HIDDEN_SITES_KEY]);
  } catch (_) {
    return;
  }
  const next = [site, ...sites.filter((value) => value !== site)].slice(0, PAGE_DOCK_MAX_HIDDEN_SITES);
  if (await savePageDockSync({ [PAGE_DOCK_HIDDEN_SITES_KEY]: next })) showPageDockGoneNotice();
}

async function turnOffPageDock() {
  if (await savePageDockSync({ [PAGE_DOCK_SETTING_KEY]: false })) showPageDockGoneNotice();
}

// ── Beside the selection ─────────────────────────────────────────────────────

/** Where a range is on screen: its top, and the end of its last line. Null when it has no visible box. */
function pageDockRangeBox(range) {
  const rects = Array.from(range?.getClientRects?.() || []).filter((rect) => rect.width > 0 && rect.height > 0);
  if (!rects.length) return null;
  const top = Math.min(...rects.map((rect) => rect.top));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));
  // Readings sit above their line, so the lowest boxes are the last line's text.
  const right = Math.max(...rects.filter((rect) => rect.bottom > bottom - 4).map((rect) => rect.right));
  return { top, bottom, right };
}

function pageDockBoxOnScreen(box) {
  return box.bottom > 0 && box.top < window.innerHeight;
}

/** Below the end of the range, or above its start when there is no room; always inside the window. */
function placePageDockSurface(element, box) {
  const height = element.offsetHeight;
  const below = box.bottom + PAGE_DOCK_MARGIN;
  const above = box.top - PAGE_DOCK_MARGIN - height;
  const lowest = window.innerHeight - PAGE_DOCK_MARGIN - height;
  const top = below <= lowest ? below : above >= PAGE_DOCK_MARGIN ? above : lowest;
  const left = Math.min(box.right - element.offsetWidth, document.documentElement.clientWidth - PAGE_DOCK_MARGIN - element.offsetWidth);
  element.style.setProperty('top', `${Math.round(Math.max(PAGE_DOCK_MARGIN, top))}px`, 'important');
  element.style.setProperty('left', `${Math.round(Math.max(PAGE_DOCK_MARGIN, left))}px`, 'important');
}

function hidePageDockPill(dock) {
  dock.pill.classList.add('tsukeru-hidden');
}

function schedulePageDockPill(dock, delay = PAGE_DOCK_SETTLE_MS) {
  clearTimeout(dock.settleTimer);
  dock.settleTimer = setTimeout(() => {
    if (pageDock === dock) renderPageDockPill(dock);
  }, delay);
}

/** Show the pill for a settled selection it can use, and hide it otherwise. */
function renderPageDockPill(dock) {
  const busy = dock.pointerDown || !pageDockPillEnabled
    || !dock.panel.classList.contains('tsukeru-hidden')
    || !dock.menu.classList.contains('tsukeru-hidden')
    || dictionaryTooltip?.classList?.contains('show');
  const selection = busy ? null : pageDockReadSelection();
  if (!selection || !pageDockPillFits(selection) || selection.text === dock.dismissed) {
    hidePageDockPill(dock);
    return;
  }
  dock.dismissed = '';
  const box = pageDockRangeBox(window.getSelection().getRangeAt(0));
  if (!box || !pageDockBoxOnScreen(box)) {
    hidePageDockPill(dock);
    return;
  }
  const over = selection.status === 'too_long';
  const max = String(PAGE_DOCK_MAX_CHARS);
  dock.explain.disabled = over;
  dock.listen.disabled = over;
  // A long passage is there to be copied, not explained or read out.
  const copyOnly = selection.count > PAGE_DOCK_COPY_ONLY_FROM;
  dock.explain.classList.toggle('tsukeru-hidden', copyOnly);
  dock.listen.classList.toggle('tsukeru-hidden', copyOnly || !sentenceAudioOn);
  dock.count.classList.toggle('tsukeru-hidden', copyOnly || selection.count < PAGE_DOCK_COUNT_FROM);
  dock.count.dataset.over = over ? 'true' : 'false';
  dock.count.textContent = `${selection.count}/${max}`;
  dock.count.title = over ? t('content_dock_too_long', [max], `That selection is too long. Select up to ${max} characters.`) : '';
  dock.pill.classList.remove('tsukeru-hidden');
  placePageDockSurface(dock.pill, box);
}

/** Copy the selection as it is shown: with its readings in parentheses, or plain while furigana is hidden. */
function pageDockCopy(dock) {
  if (!pageDockReadSelection().text) return;
  const text = pageDockTextWithReadings(window.getSelection().getRangeAt(0));
  if (!text) return;
  const write = (event) => {
    event.clipboardData?.setData('text/plain', text);
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  // Works on http pages too, where the async clipboard is not available.
  window.addEventListener('copy', write, { capture: true });
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch (_) {
    copied = false;
  }
  window.removeEventListener('copy', write, { capture: true });
  if (!copied) return;
  dock.copy.innerHTML = PAGE_DOCK_ICONS.check;
  dock.copy.dataset.done = 'true';
  pageDockLabel(dock.copy, t('content_dock_copied', undefined, 'Copied'));
  clearTimeout(dock.copyTimer);
  dock.copyTimer = setTimeout(() => {
    dock.copyTimer = 0;
    dock.copy.innerHTML = PAGE_DOCK_ICONS.copy;
    delete dock.copy.dataset.done;
    renderPageDockLabels(dock);
  }, 1400);
}

// ── The panel: first-use notices and explanations ────────────────────────────

function hidePageDockPanel(dock) {
  dock.panel.classList.add('tsukeru-hidden');
  dock.notice.classList.add('tsukeru-hidden');
}

/** The reader closed the panel: an explanation still on its way does not open it again. */
function closePageDockPanel(dock) {
  dock.run = null;
  dock.anchor = null;
  hidePageDockPanel(dock);
}

/** Whether the panel is waiting for an answer, from EZFurigana or to its notice. */
function pageDockPanelWaiting(dock) {
  return !dock.panel.classList.contains('tsukeru-hidden') && dock.result.classList.contains('tsukeru-hidden');
}

function placePageDockPanel(dock) {
  const box = pageDockRangeBox(dock.anchor);
  if (box) placePageDockSurface(dock.panel, box);
}

/** Open the panel with the quoted text (and its `readings`), and a `hint` or its explanation. */
function showPageDockPanel(dock, { hint = '', quote = '', readings = [], explanation = null, language = '', left = null } = {}) {
  hidePageDockPill(dock);
  dock.hint.textContent = hint;
  dock.hint.classList.toggle('tsukeru-hidden', !hint);
  renderSentenceWithReadings(dock.quote, quote, readings);
  dock.quote.classList.toggle('tsukeru-hidden', !quote);
  if (explanation) {
    renderTooltipExplanation(dock.result, explanation, language, { sentence: quote, readings, left });
  } else {
    dock.result.replaceChildren();
    dock.result.classList.add('tsukeru-hidden');
  }
  dock.panel.classList.remove('tsukeru-hidden');
  dock.panel.scrollTop = 0;
  placePageDockPanel(dock);
}

/** The first-use notice in the panel, under the `quoted` text it is about, unless no account is connected (then nothing is sent). */
async function pageDockNotice(dock, key, message, quoted) {
  if (await noticeSeen(key)) return;
  const token = await askBackground({ action: 'hasSupporterToken' });
  if (token?.success && token.account !== true) return;
  showPageDockPanel(dock, quoted);
  const confirmed = confirmNotice(dock.notice, key, message);
  placePageDockPanel(dock);
  await confirmed;
  hidePageDockPanel(dock);
}

/** The selection as Listen and Explain use it, keeping its place for the panel; null when it cannot be sent. */
function takePageDockSelection(dock) {
  const selection = pageDockReadSelection({ withReadings: true });
  if (selection.status !== 'ok') {
    schedulePageDockPill(dock, 0);
    return null;
  }
  dock.anchor = window.getSelection().getRangeAt(0).cloneRange();
  return selection;
}

async function pageDockListen(dock) {
  if (dock.listen.classList.contains('speaking')) return;
  const selection = takePageDockSelection(dock);
  if (!selection) return;
  await pageDockNotice(dock, SENTENCE_AUDIO_NOTICE_KEY, t(
    'content_sentence_audio_notice',
    undefined,
    'This sentence will be sent to ElevenLabs to make the audio.'
  ), { quote: selection.text, readings: selection.readings });
  playSupporterAudio(dock.listen, { action: 'playSentence', text: selection.text });
  schedulePageDockPill(dock, 0);
}

async function pageDockExplain(dock) {
  const selection = takePageDockSelection(dock);
  if (!selection) return;
  const language = TsukeruI18n.language();
  const key = `${language}\n${selection.text}`;
  const quoted = { quote: selection.text, readings: selection.readings };
  const run = {};
  dock.run = run;
  const current = () => pageDock === dock && dock.run === run;
  if (shownExplanations.has(key)) {
    showPageDockPanel(dock, { ...quoted, explanation: shownExplanations.get(key), language });
    return;
  }
  const refuse = (code) => showRefusal(TsukeruUiMessages.explainMessage(code, t), code, 'extension_explain');
  // Without an account token nothing is sent, so the notice is not shown either.
  const token = await askBackground({ action: 'hasSupporterToken' });
  if (!current()) return;
  if (token?.success && token.account !== true) {
    refuse('account_required');
    return;
  }
  await pageDockNotice(dock, EXPLAIN_NOTICE_KEY, t(
    'content_explain_notice',
    undefined,
    'This sentence will be sent to OpenAI to write the explanation, and OpenAI may use it to improve its models.'
  ), quoted);
  if (!current()) return;
  showPageDockPanel(dock, { ...quoted, hint: t('content_explain_working', undefined, 'Explaining…') });
  // Asking again while the same text is on its way waits for that answer.
  if (!dock.pending.has(key)) {
    dock.pending.set(key, askBackground({ action: 'explainSentence', text: selection.text, language }));
  }
  const response = await dock.pending.get(key);
  dock.pending.delete(key);
  if (!response?.success || !response.explanation) {
    if (!current()) return;
    closePageDockPanel(dock);
    refuse(response?.error);
    return;
  }
  // Kept even when the panel was closed meanwhile, so the same text does not use another one.
  shownExplanations.delete(key);
  shownExplanations.set(key, response.explanation);
  while (shownExplanations.size > MAX_SHOWN_EXPLANATIONS) shownExplanations.delete(shownExplanations.keys().next().value);
  if (current()) showPageDockPanel(dock, { ...quoted, explanation: response.explanation, language, left: response.left });
}

// ── Following the page ───────────────────────────────────────────────────────

/** Scrolling down tucks the tab into the edge; scrolling up, or reaching the top, brings it back. */
function followPageDockScroll(dock, target) {
  const scroller = target?.nodeType === 1 ? target : document.scrollingElement;
  if (!scroller) return;
  const top = scroller.scrollTop;
  if (dock.scroller !== scroller) {
    dock.scroller = scroller;
    dock.scrollTop = top;
    return;
  }
  if (top <= 0) delete dock.root.dataset.away;
  if (Math.abs(top - dock.scrollTop) < PAGE_DOCK_SCROLL_STEP) return;
  if (top > dock.scrollTop) dock.root.dataset.away = 'true';
  else delete dock.root.dataset.away;
  dock.scrollTop = top;
}

function bindPageDockPage(dock) {
  const on = (target, type, handler) => target.addEventListener(type, handler, { capture: true, passive: true, signal: dock.listeners.signal });
  // Where the page is now, so its first scroll already counts.
  dock.scroller = document.scrollingElement;
  dock.scrollTop = dock.scroller?.scrollTop || 0;
  const release = () => {
    dock.pointerDown = false;
    schedulePageDockPill(dock, 30);
  };
  on(document, 'selectionchange', () => {
    if (window.getSelection()?.isCollapsed !== false) hidePageDockPill(dock);
    schedulePageDockPill(dock);
  });
  on(window, 'pointerdown', (event) => {
    if (!event.isTrusted || dock.root.contains(event.target)) return;
    dock.pointerDown = true;
    dock.dismissed = '';
    hidePageDockPill(dock);
    closePageDockMenu(dock);
    if (!pageDockPanelWaiting(dock)) closePageDockPanel(dock);
  });
  // Also when a selection dragged on the page ends over the dock.
  on(window, 'pointerup', () => { if (dock.pointerDown) release(); });
  on(window, 'pointercancel', release);
  on(window, 'keydown', (event) => {
    if (event.key !== 'Escape' || !event.isTrusted) return;
    if (!dock.menu.classList.contains('tsukeru-hidden')) {
      closePageDockMenu(dock, { focus: dock.menu.contains(document.activeElement) });
    } else if (!dock.panel.classList.contains('tsukeru-hidden')) {
      dock.dismissed = pageDockReadSelection().text;
      closePageDockPanel(dock);
    } else if (!dock.pill.classList.contains('tsukeru-hidden')) {
      dock.dismissed = pageDockReadSelection().text;
      hidePageDockPill(dock);
    }
  });
  const follow = (target) => {
    if (dock.scrollFrame) return;
    dock.scrollFrame = requestAnimationFrame(() => {
      dock.scrollFrame = 0;
      if (pageDock !== dock) return;
      if (target) followPageDockScroll(dock, target);
      // The pill comes back once scrolling stops; the panel moves with its text and closes once that leaves the screen.
      if (!dock.pill.classList.contains('tsukeru-hidden')) {
        hidePageDockPill(dock);
        schedulePageDockPill(dock);
      }
      if (dock.panel.classList.contains('tsukeru-hidden')) return;
      const box = pageDockRangeBox(dock.anchor);
      if (box && !pageDockBoxOnScreen(box) && !pageDockPanelWaiting(dock)) closePageDockPanel(dock);
      else placePageDockPanel(dock);
    });
  };
  on(window, 'scroll', (event) => { if (!dock.root.contains(event.target)) follow(event.target); });
  on(window, 'resize', () => follow(null));
}

// ── Settings and lifecycle ───────────────────────────────────────────────────

function bindPageDockStorage() {
  if (pageDockStorageBound) return;
  pageDockStorageBound = true;
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'sync' && changes[PAGE_DOCK_SELECTION_KEY]) {
      pageDockPillEnabled = changes[PAGE_DOCK_SELECTION_KEY].newValue !== false;
      if (pageDock) {
        renderPageDockLabels(pageDock);
        if (!pageDockPillEnabled) hidePageDockPill(pageDock);
      }
    }
    if (area === 'sync' && (changes[PAGE_DOCK_SETTING_KEY] || changes[PAGE_DOCK_HIDDEN_SITES_KEY])) {
      if (changes[PAGE_DOCK_SETTING_KEY]) pageDockEnabled = changes[PAGE_DOCK_SETTING_KEY].newValue !== false;
      if (changes[PAGE_DOCK_HIDDEN_SITES_KEY]) {
        pageDockHiddenHere = pageDockHiddenSites(changes[PAGE_DOCK_HIDDEN_SITES_KEY].newValue).includes(pageDockSiteKey());
      }
      syncPageDock().catch(() => {});
    }
    if (area === 'local' && changes[PAGE_DOCK_PLACE_KEY]) {
      pageDockPlace = pageDockCleanPlace(changes[PAGE_DOCK_PLACE_KEY].newValue);
      if (pageDock) {
        renderPageDockPlace(pageDock);
        renderPageDockLabels(pageDock);
      }
    }
  });
}

async function loadPageDockPreferences() {
  try {
    const [synced, local] = await Promise.all([
      chrome.storage.sync.get({ [PAGE_DOCK_SETTING_KEY]: true, [PAGE_DOCK_SELECTION_KEY]: true, [PAGE_DOCK_HIDDEN_SITES_KEY]: [] }),
      chrome.storage.local.get({ [PAGE_DOCK_PLACE_KEY]: null }),
    ]);
    pageDockEnabled = synced[PAGE_DOCK_SETTING_KEY] !== false;
    pageDockPillEnabled = synced[PAGE_DOCK_SELECTION_KEY] !== false;
    pageDockHiddenHere = pageDockHiddenSites(synced[PAGE_DOCK_HIDDEN_SITES_KEY]).includes(pageDockSiteKey());
    pageDockPlace = pageDockCleanPlace(local[PAGE_DOCK_PLACE_KEY]);
  } catch (_) {
    pageDockEnabled = false;
  }
}

function removePageDock() {
  if (!pageDock) return;
  const dock = pageDock;
  pageDock = null;
  dock.listeners.abort();
  clearTimeout(dock.settleTimer);
  clearTimeout(dock.copyTimer);
  if (dock.scrollFrame) cancelAnimationFrame(dock.scrollFrame);
  dock.root.remove();
}

/**
 * Show the dock once this top-level page has Tsukeru's furigana (shown, or
 * hidden with the toggle), and remove it when Settings turns it off.
 */
async function syncPageDock() {
  if (window.top !== window) return;
  bindPageDockStorage();
  if (pageDockEnabled === null) await loadPageDockPreferences();
  // Once shown it stays: furigana turned off before any arrived, or being replaced, leaves none on the page for a while.
  const hasFurigana = Boolean(pageDock) || Boolean(isFuriganaActive)
    || Boolean(document.querySelector('[data-tsukeru-wrapper="1"]'));
  if (!pageDockEnabled || pageDockHiddenHere || !hasFurigana || !document.body) {
    removePageDock();
    return;
  }
  if (!pageDock) {
    pageDock = createPageDock();
    applyTsukeruUiTheme(pageDock.root);
    renderPageDockPlace(pageDock);
    document.body.appendChild(pageDock.root);
    bindPageDockPage(pageDock);
    void refreshPageDockSite(pageDock);
  }
  renderPageDockLabels(pageDock);
}
