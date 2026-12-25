/*
Module: content-tooltip
Purpose: Manage the instrument-styled dictionary tooltip, lazy enrichment, word interactions, reporting, My Words capture with the Learning / Known switch (tapping the selected state again hides the word) and the "Review first" button, both in the popup footer, Study mode reveals, and learning/known word marks on pages.

Inputs:
- Pointer/selection events (a click's composed path, so words inside open shadow roots open the popup too), wrapper metadata, reading-aware background lookup/audio responses, and the shared lazy-state coordinator.
- Shown readings follow the furigana type (hiragana, katakana, romaji); word audio, the browser voice, and sentence readings use kana: the hiragana lookup reading, or the shown reading in hiragana.
- Word states from the background store, word storage changes, and My Words display settings (Study mode, hidden readings on known words).
- The shared i18n catalog and content-ui language and theme helper for extension-owned surfaces.
- The dictionary popup size preference (`popupSize`) and whether pitch marks always show (`showPitch`, both in sync storage) and the clicked point and line boxes of the word.
- Additive wrapper metadata from current backends: `data-inflection` codes, `data-freq` tier and `data-band`, and `data-accent` (`reading:downstep`); a dictionary answer without entries may say what kind of name the word is (`name_kind`); kanji-breakdown `grade`, frequency-ordered `examples`, and KanjiVG `strokes`.

Outputs:
- Tooltip rendering updates with Japanese language tags for words/readings/examples, checked-word and Learning/Known requests to the background store, and report payload messages.
- The card layout shared with the EZFurigana website: frequency badge, pitch-marked reading, form line with conjugation labels, Meaning / Kanji tabs, and a Kanji tab that loads on first open with stroke-order diagrams and KanjiVG attribution.
- While EZFurigana offers sentence audio (`sentenceAudioAvailable`), a "Play sentence" line showing the sentence around the clicked word; otherwise one "Explain" button holding the sentence (account audio: a free account's weekly tries or a Supporter's), with "Explain" to its right: the sentence explained in the display language (connected accounts), opened below the line under the sentence itself, with the furigana the page has for it.
- A play button, like the word's, at the end of each TKGJE example with a recorded reading (account audio, refused the same way as Play sentence).
- A source footer on the right, as on the website: "Full entry on TKGJE ↗" for a TKGJE entry with its own page, otherwise "Source: TKGJE" or "Source: JMdict".
- Refusals as toasts: a browser with no account connected is invited to sign in for free (Connect), and a free account past its tries is offered Supporter (pricing).
- In ja/ko/zh-CN/zh-TW, translation controls at the top of the Meaning tab: View translation with the new translations a guest or free account has left this week, an AI translation / English switch once translated, and a Supporter line when none are left. Supporters' translations start without a click.
- `tsukeru-learning`, `tsukeru-known`, and `tsukeru-revealed` classes and Study/known-reading attributes on the page.
- `openTooltipForWord` opens the tooltip on a word named by the extension popup's Words in this text (`openWordTooltip`).
- `openSavedWordTooltip` opens it for a My Words record inside the extension popup (popup-dictionary.js), without counting a lookup.
- A `pageWordsChanged` runtime notice once furigana insertions pause (at most every few seconds while they continue), so an open popup re-lists the page's words.

Side Effects:
- Creates/removes tooltip DOM on the root element (inside the fullscreen element while the page is fullscreen, so it shows over a fullscreen video), scroll/resize/Escape listeners that re-place or close it, and disclosure state.
- A click on a word opens its popup instead of the page's own click (not a click that ends a text selection, which is for the page dock); inside a link, a modifier click, Enter, or a second click while that link's word is open goes to the link instead.
- Places the tooltip with the placement rules shared with EZFurigana (a bottom sheet at 600 px wide or less) and marks the clicked word with `tsukeru-active-word` while it is open.
- Dragging the header (not the headword or its buttons) moves the tooltip on desktop; pushed against the top or bottom edge it gets shorter for that move; a moved tooltip stays where it was dropped, kept on screen, and no longer follows or closes with its word. The next word opens beside it again.
- Registers tooltip and report surfaces with content-ui to follow the saved UI theme.
- Opening the dictionary on a word, or revealing it in Study mode, adds it to Learning (a known word stays known), unless it has no dictionary entry, is on no word list or is one the reader probably knows; a note above Learning / Known says so.
- Play sentence sends the plain sentence around the open word (at most 120 characters) to the background for account audio and shows a toast when it is refused. The first play waits for a one-time notice that the sentence goes to ElevenLabs (remembered as `sentenceAudioNoticeSeen` in local storage, shared with the popup); a browser without an account token skips the notice, since nothing is sent.
- Explain sends the same sentence and the display language to the background for an explanation, after a one-time notice that the sentence goes to OpenAI (remembered as `explainNoticeSeen` in local storage); a browser without an account token gets the sign-in toast instead and sends nothing. The explanation is kept with the word in My Words (and synced with EZFurigana), as on the website.
- Excludes tooltip-owned metadata from word capture and word-state marks.
- Notes each Become a Supporter offer it shows (a refusal toast's link, the translation line's link) with `noteTsukeruPrompt`, for the anonymous usage counters.

Failure Modes:
- Lookup/audio/report/enrichment requests can fail with preserved runtime status/rate-limit metadata and trigger fallback/no-op paths; stale or dismissed responses are ignored.
- Missing metadata prevents capture/play actions for a target word; kana-only words are tracked only as content words of two or more kana (never particles or auxiliary verbs).
- Audio playback failures fall back to speech synthesis.
- Completed dictionary results are TTL-bound and size-bounded; shared in-flight requests are retained only until settlement.

Security Notes:
- The page can reach this popup's elements, so controls that ask the background for something act only on trusted clicks, on the word, sentence or recording kept here when they were drawn, never on what the element says when it is pressed.
- Escapes/sanitizes rendered content; AI ruby and sentence explanations use DOM text nodes. Only trusted clicks can generate translations: a reader's click on View translation, or, for a Supporter, the trusted click that opened the word.
- Toast links go only to fixed EZFurigana pages (account Connect or pricing), never to page input.
- Dictionary source links go only to a checked TKGJE entry page or fixed TKGJE/JMdict pages, always with noreferrer so the reader's page is not sent.
- Stroke diagrams are built with DOM APIs from paths re-checked against SVG path syntax; tier, accent, and inflection values are matched against fixed allowlists before rendering.
- Report opening/submission requires trusted clicks; word, reading, and context are held in isolated-script state rather than read back from page fields.
- Avoids direct third-party media fetches from page context.
- Checked words carry only the word, reading, JLPT level, part of speech, a short plain-text sentence, and the readings Tsukeru gave that sentence's words (positions and kana only); no page URL.
*/
// ============================================================================
// content-tooltip.js — Dictionary tooltip, My Words states, TTS, report modal
// Loaded as a plain content script after content-dom.js.
// References shared globals declared as var in content-main.js:
//   dictionaryTooltip, dictionaryEventsBound, definitionCache
// References functions from content-dom.js:
//   escapeHtml, sanitizeHtmlFragment, cleanHTML, buildCenteredSnippet,
//   generateEntryId, sleep, resolveAnalysisWordElement, getAnalysisWordData,
//   getAnalysisWordElements
// ============================================================================

// ── Kata-to-Hira conversion ───────────────────────────────────────────────────

function kata2hira(str) {
  return (str || '').replace(/[\u30a1-\u30f6]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}
function t(key, substitutions, fallback = '') {
  return TsukeruI18n.t(key, substitutions, fallback);
}

function createRuntimeResponseError(response, fallbackMessage) {
  const error = new Error(
    typeof response?.error === 'string' && response.error
      ? response.error
      : fallbackMessage
  );
  for (const field of ['status', 'httpStatus', 'errorCode', 'operation', 'rateLimitType', 'retryAfter', 'retryAt']) {
    if (response?.[field] !== undefined && response?.[field] !== null) {
      error[field] = response[field];
    }
  }
  return error;
}

// ── Dictionary tooltip: enable / click handling ───────────────────────────────

function enableDictionaryPopups() {
  watchSentenceAudio();
  // Remove handlers registered by ANY previous context so we never stack
  // duplicate listeners across repeated script injections.
  if (document.__tsukeruClickHandler__) {
    document.removeEventListener('click', document.__tsukeruClickHandler__, true);
  }
  if (document.__tsukeruDblClickHandler__) {
    document.removeEventListener('dblclick', document.__tsukeruDblClickHandler__, true);
  }
  if (document.__tsukeruScrollHandler__) {
    window.removeEventListener('scroll', document.__tsukeruScrollHandler__, true);
  }
  if (document.__tsukeruResizeHandler__) {
    window.removeEventListener('resize', document.__tsukeruResizeHandler__);
  }
  if (document.__tsukeruKeyHandler__) {
    document.removeEventListener('keydown', document.__tsukeruKeyHandler__, true);
  }

  // Older versions saved words on double-click; checking a word now adds it to Learning.
  document.__tsukeruClickHandler__ = handleDictionaryClick;
  document.__tsukeruDblClickHandler__ = null;

  document.addEventListener('click', handleDictionaryClick, true);
  // The tooltip follows its word through page scrolls and resizes and closes
  // once the word leaves the screen; scrolling inside it never closes it.
  document.__tsukeruScrollHandler__ = (event) => {
    const target = event.target;
    if (dictionaryTooltip && target && typeof target.nodeType === 'number' && dictionaryTooltip.contains(target)) {
      return;
    }
    scheduleTooltipReposition();
  };
  document.__tsukeruResizeHandler__ = scheduleTooltipReposition;
  document.__tsukeruKeyHandler__ = (event) => {
    if (event.key !== 'Escape' || !dictionaryTooltip?.classList.contains('show')) return;
    const reportModal = document.getElementById('tsukeru-content-report-modal');
    if (reportModal && !reportModal.classList.contains('hidden')) return;
    hideDefinitionTooltip();
  };
  window.addEventListener('scroll', document.__tsukeruScrollHandler__, { capture: true, passive: true });
  window.addEventListener('resize', document.__tsukeruResizeHandler__, { passive: true });
  document.addEventListener('keydown', document.__tsukeruKeyHandler__, true);
  loadTooltipSizePreference();
  // dictionaryEventsBound is a var global from content-main.js
  dictionaryEventsBound = true;
}

let tooltipRepositionFrame = 0;

function scheduleTooltipReposition() {
  if (tooltipRepositionFrame || !dictionaryTooltip?.classList.contains('show')) return;
  tooltipRepositionFrame = requestAnimationFrame(() => {
    tooltipRepositionFrame = 0;
    if (dictionaryTooltip?.classList.contains('show')) {
      positionTooltip(dictionaryTooltip._activeRuby, dictionaryTooltip);
    }
  });
}

// ── Tooltip size preference (Small / Medium / Large in the settings panel) ───

const TOOLTIP_SIZES = new Set(['small', 'medium', 'large']);
let tooltipSizePreference = 'medium';
let pitchAlwaysShown = false;

function applyTooltipSizePreference(tooltip) {
  if (tooltip) tooltip.dataset.tsukeruSize = tooltipSizePreference;
}

function loadTooltipSizePreference() {
  if (document.__tsukeruSizeListenerBound__) return;
  document.__tsukeruSizeListenerBound__ = true;
  chrome.storage?.sync?.get({ popupSize: 'medium', showPitch: false })
    .then(({ popupSize, showPitch }) => {
      pitchAlwaysShown = showPitch === true;
      tooltipSizePreference = TOOLTIP_SIZES.has(popupSize) ? popupSize : 'medium';
      applyTooltipSizePreference(dictionaryTooltip);
    })
    .catch(() => {});
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'sync' && changes.showPitch) {
      pitchAlwaysShown = changes.showPitch.newValue === true;
      dictionaryTooltip?.classList.toggle('tsukeru-show-pitch', pitchAlwaysShown);
    }
    if (area !== 'sync' || !changes.popupSize) return;
    const next = changes.popupSize.newValue;
    tooltipSizePreference = TOOLTIP_SIZES.has(next) ? next : 'medium';
    applyTooltipSizePreference(dictionaryTooltip);
    scheduleTooltipReposition();
  });
}

function handleDictionaryClick(event) {
  // ORPHAN CHECK: If the extension was reloaded, this script context is dead.
  if (!chrome.runtime?.id) {
    document.removeEventListener('click', handleDictionaryClick, true);
    return;
  }

  if (!event.isTrusted) return;

  if (!isFuriganaActive) {
    hideDefinitionTooltip();
    return;
  }

  // A word inside a page component's shadow root: event.target is the component, the path starts at the word.
  const origin = composedEventTarget(event);
  if (origin.closest('#tsukeru-word-tooltip')) {
    return;
  }

  // A click that ends a text selection is for the page dock, not the popup.
  if (clickEndsSelection(origin)) return;

  const targetEl = resolveAnalysisWordElement(origin);
  if (!targetEl) {
    hideDefinitionTooltip();
    return;
  }

  if (origin.closest('.alt-indicator')) return;

  const wordInfo = extractWordInfo(targetEl);
  if (!wordInfo.word) return;
  // A caption word: the player does not see the click, and the video pauses while the popup is open.
  if (typeof captionWordLookupStarted === 'function') captionWordLookupStarted(targetEl, event);

  // Links stay usable: a modifier click or Enter is left to the browser, and
  // clicking a link again while a word in it has the popup open follows it.
  const link = origin.closest('a[href]');
  if (link && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.detail === 0)) return;
  if (link && isTooltipOpenInside(link)) {
    hideDefinitionTooltip();
    return;
  }

  event.preventDefault();
  event.stopPropagation();

  if (handleStudyReveal(targetEl, wordInfo)) {
    hideDefinitionTooltip();
    return;
  }
  showDefinitionTooltip(targetEl, wordInfo, { x: event.clientX, y: event.clientY }, { trusted: event.isTrusted });
}

/**
 * Whether a click belongs to selected text. Text left selected somewhere else does not count: a
 * video player keeps presses from clearing it, and caption words must still open the popup.
 */
function clickEndsSelection(origin) {
  const selection = document.getSelection?.();
  if (!selection || selection.isCollapsed || !selection.toString().trim()) return false;
  // A selection cannot be compared with a word inside a shadow root.
  if (typeof selection.containsNode !== 'function' || origin.getRootNode?.() !== document) return true;
  return selection.containsNode(origin, true);
}

/** The element a click started on, also inside an open shadow root (where event.target is the root's host). */
function composedEventTarget(event) {
  const first = event.composedPath?.()[0];
  const node = first && typeof first.nodeType === 'number' ? first : event.target;
  return node?.nodeType === 3 ? node.parentElement || event.target : node || event.target;
}

function isTooltipOpenInside(element) {
  const active = dictionaryTooltip?._activeRuby;
  return Boolean(active && dictionaryTooltip.classList.contains('show') && element.contains(active));
}

/**
 * Open the dictionary popup on a word from the extension popup's This page
 * list, as if the reader had clicked it there.
 */
function openTooltipForWord(word, reading) {
  const target = isFuriganaActive ? findAnalysisWord(word, reading) : null;
  if (!target) return { found: false };
  target.scrollIntoView({ block: 'center', inline: 'nearest' });
  const wordInfo = extractWordInfo(target);
  if (!wordInfo.word) return { found: false };
  const rect = target.getBoundingClientRect();
  // The extension popup's own click asked for this word.
  showDefinitionTooltip(target, wordInfo, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }, { trusted: true });
  return { found: true };
}

/**
 * Open the tooltip for a My Words record inside the extension popup. A hidden
 * element stands in for the page's word: it carries the word, and the sentence
 * saved with it (`tsukeruSaved`). Opening it is not a lookup, so the record is
 * handed in and its count and reviews stay as they are.
 */
async function openSavedWordTooltip(record, sentence, { trusted = false, onClose = null } = {}) {
  hideDefinitionTooltip();
  loadTooltipSizePreference();
  watchPlusPlan();
  watchSentenceAudio();
  await refreshSentenceAudio();
  let anchor = document.getElementById('tsukeru-saved-word');
  if (!anchor) {
    anchor = document.createElement('span');
    anchor.id = 'tsukeru-saved-word';
    anchor.className = 'analysis-word';
    anchor.hidden = true;
    document.body.appendChild(anchor);
  }
  Object.assign(anchor.dataset, {
    surface: record.word,
    dictForm: record.word,
    // A kana word's reading is the word itself, so none is shown.
    reading: record.reading === record.word ? '' : record.reading,
    lookupReading: record.reading,
    jlpt: String(record.level || ''),
  });
  const readings = Array.isArray(record.sentenceReadings?.[sentence]) ? record.sentenceReadings[sentence] : [];
  anchor.tsukeruSaved = {
    identity: { id: record.id, word: record.word, reading: record.reading },
    context: { sentence, readings, shown: readings.map(([start, length, reading]) => [start, length, reading]) },
  };
  // An explanation kept with the word opens again without a request.
  const kept = record.explanation;
  const language = TsukeruI18n.language();
  if (sentence && kept?.sentence === sentence && kept.locale === EXPLANATION_LOCALE_TAGS[language]) {
    shownExplanations.set(`${language}\n${sentence}`, kept);
  }
  await showDefinitionTooltip(anchor, extractWordInfo(anchor), null, { trusted, record, onClose });
}

// ── Word info extraction ──────────────────────────────────────────────────────

function extractWordInfo(target) {
  const info = getAnalysisWordData(target);
  return {
    word: info.word || '',
    reading: info.reading || '',
    surface: info.surface || '',
    surfaceReading: info.surfaceReading || '',
    lookupReading: info.lookupReading || '',
    lookupReadingType: info.lookupReadingType || '',
    jlpt: info.jlpt || '',
    pos: info.pos || '',
    altReadings: info.altReadings || [],
    inflection: info.inflection || [],
    freq: info.freq || '',
    band: info.band || '',
    accent: info.accent || ''
  };
}

// ── Tooltip lifecycle ─────────────────────────────────────────────────────────

async function showDefinitionTooltip(ruby, wordInfo, point = null, { trusted = false, record = null, onClose = null } = {}) {
  const tooltip = ensureDictionaryTooltip();

  tooltip._lookupVersion = (tooltip._lookupVersion || 0) + 1;
  const myToken = tooltip._lookupVersion;
  await TsukeruI18n.ready();
  if (tooltip._lookupVersion !== myToken || ruby.isConnected === false) return;
  applyTsukeruUiTheme(tooltip);
  // tooltip-async-state.js registers on globalThis. Firefox content scripts run in a
  // sandbox where globalThis is not window, so read it from globalThis.
  if (!tooltip._asyncCoordinator && globalThis.TsukeruTooltipAsyncState?.createTooltipAsyncCoordinator) {
    tooltip._asyncCoordinator = globalThis.TsukeruTooltipAsyncState.createTooltipAsyncCoordinator();
  }
  tooltip._asyncCoordinator?.reset(wordInfo.word);

  tooltip.dataset.word = wordInfo.word;
  tooltip.classList.toggle('tsukeru-show-pitch', pitchAlwaysShown);
  if (tooltip._activeRuby && tooltip._activeRuby !== ruby) {
    tooltip._activeRuby.classList?.remove('tsukeru-active-word');
  }
  tooltip._activeRuby = ruby;
  tooltip._onClose = onClose;
  tooltip._activeWordInfo = wordInfo;
  tooltip._placementSide = '';
  tooltip._anchorIndex = 0;
  // A newly opened word is placed beside it, even after a move.
  tooltip._moved = false;
  tooltip._squeezed = 0;
  ruby.classList?.add('tsukeru-active-word');
  tooltip.innerHTML = getTooltipLoadingHtml(wordInfo);

  positionTooltip(ruby, tooltip, point);
  tooltip.classList.add('show');
  addTooltipInteractionHandlers();
  const definition = lookupDefinition(
    wordInfo.word,
    wordInfo.lookupReading,
    wordInfo.lookupReadingType
  );
  // Checking a word adds it to Learning, as on the website, unless it has no entry, is easy or is on no word list.
  const recordPromise = record ? Promise.resolve(record) : captureCheckedWord(ruby, wordInfo, 'lookup', definition);

  try {
    const definitionData = await definition;
    if (tooltip._lookupVersion !== myToken || tooltip.dataset.word !== wordInfo.word) return;
    renderDefinitionTooltip(tooltip, wordInfo, definitionData);
    bindTooltipProgress(tooltip, recordPromise, myToken);
    rememberWordDefinition(recordPromise, definitionData);
    startLocalizedTooltip(tooltip, wordInfo, definitionData, recordPromise, myToken, { trusted });
  } catch (err) {
    if (tooltip._lookupVersion !== myToken || tooltip.dataset.word !== wordInfo.word) return;
    console.error('Tsukeru: dictionary lookup failed', err);
    if (err?.rateLimitType || err?.errorCode === 'service_unavailable') {
      showRateLimitToast(err.errorCode === 'service_unavailable' ? 'service_unavailable' : (err.rateLimitType || 'service_unavailable'), err.retryAfter, err.retryAt, err.operation || 'dictionary');
    }
    tooltip.innerHTML = getTooltipErrorHtml(
      wordInfo,
      t('content_error_loading_definition', undefined, 'Error loading definition')
    );
    addTooltipInteractionHandlers();
    bindTooltipProgress(tooltip, recordPromise, myToken);
  }
}

/** Attach a tooltip surface (inside the fullscreen element while there is one; content-ui). */
function mountTooltipSurface(element, home) {
  if (typeof mountTsukeruSurface === 'function') {
    mountTsukeruSurface(element, home);
    return;
  }
  const parent = home === 'html' ? (document.documentElement || document.body) : document.body;
  if (element.parentNode !== parent) parent.appendChild(element);
}

function ensureDictionaryTooltip() {
  // dictionaryTooltip is a var global from content-main.js
  if (dictionaryTooltip && dictionaryTooltip.isConnected) {
    applyTsukeruUiTheme(dictionaryTooltip);
    // Fullscreen may have started since it was attached.
    mountTooltipSurface(dictionaryTooltip, 'html');
    return dictionaryTooltip;
  }
  const existing = document.getElementById('tsukeru-word-tooltip');
  if (existing) {
    dictionaryTooltip = existing;
    applyTsukeruUiTheme(existing);
    bindTooltipDrag(existing);
    return existing;
  }
  dictionaryTooltip = document.createElement('div');
  dictionaryTooltip.id = 'tsukeru-word-tooltip';
  dictionaryTooltip.className = 'tsukeru-word-tooltip';
  applyTsukeruUiTheme(dictionaryTooltip);
  applyTooltipSizePreference(dictionaryTooltip);
  // Mounted on <html> so a transform or filter on the page's <body> cannot
  // offset or clip the fixed-position tooltip; in fullscreen, inside the fullscreen element.
  mountTooltipSurface(dictionaryTooltip, 'html');
  bindTooltipDrag(dictionaryTooltip);
  if (typeof ResizeObserver === 'function') {
    // Content that loads or expands re-places the tooltip on its chosen side.
    new ResizeObserver(() => scheduleTooltipReposition()).observe(dictionaryTooltip);
  }
  return dictionaryTooltip;
}

function hideDefinitionTooltip() {
  const onClose = dictionaryTooltip?._onClose;
  if (dictionaryTooltip) {
    dictionaryTooltip._onClose = null;
    dictionaryTooltip._lookupVersion = (dictionaryTooltip._lookupVersion || 0) + 1;
    dictionaryTooltip._asyncCoordinator?.invalidate();
    dictionaryTooltip.classList.remove('show');
    dictionaryTooltip.innerHTML = '';
    dictionaryTooltip.dataset.word = '';
    dictionaryTooltip._activeRuby?.classList?.remove('tsukeru-active-word');
    dictionaryTooltip._activeRuby = null;
    dictionaryTooltip._activeWordInfo = null;
    dictionaryTooltip._placementSide = '';
    dictionaryTooltip._moved = false;
    dictionaryTooltip._squeezed = 0;
  }
  if (typeof captionLookupEnded === 'function') captionLookupEnded();
  onClose?.();
}

// ── Tooltip placement ─────────────────────────────────────────────────────────
// Keep identical to computeTooltipPlacement on the EZFurigana website; both run
// scripts/fixtures/tooltip-placement-cases.json (website docs/dictionary-popup.md).

const TOOLTIP_PLACEMENT_STICKY_HEIGHT = 160;

function pickTooltipAnchorRect(rects, point) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return 0;
  }
  let bestIndex = 0;
  let bestDistance = Infinity;
  rects.forEach((rect, index) => {
    const dx = Math.max(rect.left - point.x, 0, point.x - rect.right);
    const dy = Math.max(rect.top - point.y, 0, point.y - rect.bottom);
    const distance = dx * dx + dy * dy;
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  });
  return bestIndex;
}

function clampNumber(value, min, max) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function chooseTooltipSide(room, sides, needed, previousSide) {
  if (sides.includes(previousSide) && room[previousSide] >= Math.min(needed, TOOLTIP_PLACEMENT_STICKY_HEIGHT)) {
    return previousSide;
  }
  const fitting = sides.find((side) => room[side] >= needed);
  if (fitting) return fitting;
  return room[sides[0]] >= room[sides[1]] ? sides[0] : sides[1];
}

function computeTooltipPlacement(input) {
  const margin = Number.isFinite(input?.margin) ? input.margin : 12;
  const gap = Number.isFinite(input?.gap) ? input.gap : 8;
  const viewport = input?.viewport || { width: 0, height: 0 };
  const size = input?.size || { width: 0, height: 0 };
  const rects = (Array.isArray(input?.anchorRects) ? input.anchorRects : [])
    .filter((rect) => rect && (rect.right - rect.left > 0 || rect.bottom - rect.top > 0));
  if (rects.length === 0) return null;

  const anchorIndex = pickTooltipAnchorRect(rects, input.point);
  const rect = rects[anchorIndex];
  const anchorVisible = rect.bottom > 0 && rect.top < viewport.height
    && rect.right > 0 && rect.left < viewport.width;

  if (input.vertical) {
    const room = {
      right: viewport.width - margin - (rect.right + gap),
      left: rect.left - gap - margin,
    };
    const side = chooseTooltipSide(room, ['right', 'left'], size.width, input.previousSide);
    const maxWidth = Math.max(0, Math.floor(room[side]));
    const width = Math.min(size.width, maxWidth);
    const maxHeight = Math.max(0, viewport.height - margin * 2);
    const height = Math.min(size.height, maxHeight);
    const left = side === 'right' ? rect.right + gap : rect.left - gap - width;
    const top = clampNumber((rect.top + rect.bottom) / 2 - height / 2, margin, viewport.height - margin - height);
    return {
      left: Math.round(left), top: Math.round(top), side, maxHeight, maxWidth, anchorIndex, anchorVisible,
    };
  }

  const room = {
    below: viewport.height - margin - (rect.bottom + gap),
    above: rect.top - gap - margin,
  };
  const side = chooseTooltipSide(room, ['below', 'above'], size.height, input.previousSide);
  const maxHeight = Math.max(0, Math.floor(room[side]));
  const height = Math.min(size.height, maxHeight);
  const maxWidth = Math.max(0, viewport.width - margin * 2);
  const width = Math.min(size.width, maxWidth);
  const top = side === 'below' ? rect.bottom + gap : rect.top - gap - height;
  const left = clampNumber((rect.left + rect.right) / 2 - width / 2, margin, viewport.width - margin - width);
  return {
    left: Math.round(left), top: Math.round(top), side, maxHeight, maxWidth, anchorIndex, anchorVisible,
  };
}

/** Where a tooltip the reader dragged goes, kept inside the viewport (identical to EZFurigana's). */
function clampTooltipPosition(input) {
  const margin = Number.isFinite(input?.margin) ? input.margin : 12;
  const { size, viewport } = input;
  return {
    left: Math.round(clampNumber(input.left, margin, viewport.width - margin - size.width)),
    top: Math.round(clampNumber(input.top, margin, viewport.height - margin - size.height)),
  };
}

/**
 * Where a tooltip being dragged goes: as clampTooltipPosition, but pushed
 * against the top or bottom edge it gets shorter, down to `minHeight`, so a
 * tall one can still be moved. `size` is its full size, so it grows back when
 * pulled away (identical to EZFurigana's).
 */
function fitDraggedTooltip(input) {
  const margin = Number.isFinite(input?.margin) ? input.margin : 12;
  const { size, viewport } = input;
  const top = Math.max(input.top, margin);
  const room = Math.min(size.height - (top - input.top), viewport.height - margin - top);
  const height = Math.round(Math.max(room, Math.min(input.minHeight || 0, size.height)));
  return { ...clampTooltipPosition({ left: input.left, top, size: { width: size.width, height }, viewport, margin }), height };
}

// A tooltip dragged by its header stays where it was dropped: scrolls,
// resizes, and content growth only keep it on screen (website docs/dictionary-popup.md).
const TOOLTIP_DRAG_THRESHOLD = 4;
const TOOLTIP_VIEWPORT_MARGIN = 12;
// Pushed against the top or bottom edge, a tooltip gets no shorter than this.
const TOOLTIP_MIN_HEIGHT = 200;

function isTooltipDragHandle(tooltip, event) {
  if (event.button !== 0 || !event.isPrimary) return false;
  if (!tooltip.classList.contains('show') || tooltip.classList.contains('tsukeru-sheet')) return false;
  const target = event.target;
  if (!target || typeof target.closest !== 'function') return false;
  // Controls keep their clicks, and the word and its reading stay selectable.
  if (target.closest('button, a, input, select, textarea, [role="button"], [role="tab"], .tooltip-word-label, .tsukeru-reading-text')) return false;
  const header = tooltip.querySelector('.tsukeru-header-row');
  return Boolean(header) && event.clientY <= header.getBoundingClientRect().bottom;
}

function placeMovedTooltip(tooltip, left, top) {
  const rect = tooltip.getBoundingClientRect();
  const position = clampTooltipPosition({
    left,
    top,
    size: { width: rect.width, height: rect.height },
    viewport: { width: window.innerWidth, height: window.innerHeight },
    margin: TOOLTIP_VIEWPORT_MARGIN,
  });
  tooltip.style.left = `${position.left}px`;
  tooltip.style.top = `${position.top}px`;
  tooltip.style.transform = 'none';
}

/** The largest size of a moved tooltip: the viewport, or the height it was pushed down to. */
function setMovedTooltipLimits(tooltip) {
  const height = tooltip._squeezed || Math.max(0, window.innerHeight - TOOLTIP_VIEWPORT_MARGIN * 2);
  tooltip.style.setProperty('--tsukeru-tooltip-max-height', `${height}px`);
  tooltip.style.setProperty('--tsukeru-tooltip-max-width', `${Math.max(0, window.innerWidth - TOOLTIP_VIEWPORT_MARGIN * 2)}px`);
}

// Per script context, so a reloaded extension binds its own listeners.
const dragBoundTooltips = new WeakSet();

/** After a mouse click in a popup opened from a video's captions, the player's shortcuts work again. Menus and fields keep the keyboard. */
function returnTooltipFocus(tooltip, event) {
  if (!event.isTrusted || typeof returnFocusToPlayer !== 'function') return;
  if (!tooltip._activeRuby?.closest?.(CAPTION_LOOKUP_SELECTOR) || event.target.closest?.('select, input, textarea, a')) return;
  returnFocusToPlayer(tooltip);
}

function bindTooltipDrag(tooltip) {
  if (!tooltip || dragBoundTooltips.has(tooltip)) return;
  dragBoundTooltips.add(tooltip);
  tooltip.addEventListener('mouseup', (event) => returnTooltipFocus(tooltip, event));
  let drag = null;
  tooltip.addEventListener('pointerdown', (event) => {
    if (!event.isTrusted || !isTooltipDragHandle(tooltip, event)) return;
    const rect = tooltip.getBoundingClientRect();
    drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top, moving: false };
    try {
      tooltip.setPointerCapture(event.pointerId);
    } catch (_) {
      // The pointer is already gone; the move simply ends.
    }
    // Keep the page from starting its own drag or selection.
    event.preventDefault();
    event.stopPropagation();
  });
  tooltip.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moving) {
      if (Math.hypot(dx, dy) < TOOLTIP_DRAG_THRESHOLD) return;
      drag.moving = true;
      tooltip._moved = true;
      tooltip.classList.add('tsukeru-dragging');
      // Away from its word, the tooltip may use the whole viewport.
      tooltip._squeezed = 0;
      setMovedTooltipLimits(tooltip);
      drag.size = tooltip.getBoundingClientRect();
    }
    event.stopPropagation();
    // Pushed against the top or bottom edge it gets shorter, for this move only.
    const fitted = fitDraggedTooltip({
      left: drag.left + dx,
      top: drag.top + dy,
      size: { width: drag.size.width, height: drag.size.height },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      margin: TOOLTIP_VIEWPORT_MARGIN,
      minHeight: TOOLTIP_MIN_HEIGHT,
    });
    tooltip._squeezed = fitted.height < Math.round(drag.size.height) ? fitted.height : 0;
    setMovedTooltipLimits(tooltip);
    placeMovedTooltip(tooltip, fitted.left, fitted.top);
  });
  const endDrag = (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag = null;
    tooltip.classList.remove('tsukeru-dragging');
  };
  tooltip.addEventListener('pointerup', endDrag);
  tooltip.addEventListener('pointercancel', endDrag);
  tooltip.addEventListener('lostpointercapture', endDrag);
}

function isTooltipSheetLayout() {
  return Boolean(window.matchMedia?.('(max-width: 600px)').matches);
}

function positionTooltip(ruby, tooltip, point = null) {
  if (!ruby || !tooltip) return;
  // Narrow screens show a bottom sheet that CSS places.
  const sheet = isTooltipSheetLayout();
  tooltip.classList.toggle('tsukeru-sheet', sheet);
  if (sheet) {
    tooltip.style.left = '';
    tooltip.style.top = '';
    tooltip.style.removeProperty('--tsukeru-tooltip-max-height');
    tooltip.style.removeProperty('--tsukeru-tooltip-max-width');
    tooltip._moved = false;
    tooltip._squeezed = 0;
    return;
  }
  if (tooltip._moved) {
    // Where the reader dropped it, kept on screen; it no longer follows the word.
    setMovedTooltipLimits(tooltip);
    const rect = tooltip.getBoundingClientRect();
    placeMovedTooltip(tooltip, rect.left, rect.top);
    return;
  }
  if (ruby.isConnected === false) {
    hideDefinitionTooltip();
    return;
  }

  const rects = Array.from(ruby.getClientRects()).map((rect) => ({
    left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
  }));
  const anchorRects = point || rects.length <= 1 ? rects : [rects[tooltip._anchorIndex] || rects[0]];
  tooltip.style.removeProperty('--tsukeru-tooltip-max-height');
  tooltip.style.removeProperty('--tsukeru-tooltip-max-width');
  const measured = tooltip.getBoundingClientRect();
  const placement = computeTooltipPlacement({
    anchorRects,
    point,
    size: { width: measured.width || 320, height: measured.height || 200 },
    viewport: { width: window.innerWidth, height: window.innerHeight },
    // The short loading box says nothing about where the definition fits.
    previousSide: tooltip._placedLoading ? '' : tooltip._placementSide,
    vertical: String(getComputedStyle(ruby).writingMode || '').startsWith('vertical'),
  });
  if (!placement) return;
  if (!placement.anchorVisible) {
    hideDefinitionTooltip();
    return;
  }
  if (point) tooltip._anchorIndex = placement.anchorIndex;
  tooltip._placementSide = placement.side;
  tooltip._placedLoading = Boolean(tooltip.querySelector(':scope > .tsukeru-tooltip-loading'));
  tooltip.style.left = `${placement.left}px`;
  tooltip.style.top = `${placement.top}px`;
  tooltip.style.transform = 'none';
  tooltip.style.setProperty('--tsukeru-tooltip-max-height', `${placement.maxHeight}px`);
  tooltip.style.setProperty('--tsukeru-tooltip-max-width', `${placement.maxWidth}px`);
}

// ── Tooltip interaction handlers ──────────────────────────────────────────────

function addTooltipInteractionHandlers(reportInfo = null) {
  const tooltip = ensureDictionaryTooltip();
  const closeBtn = tooltip.querySelector('.tsukeru-tooltip-close');
  if (closeBtn) {
    closeBtn.onclick = (e) => {
      e.stopPropagation();
      hideDefinitionTooltip();
    };
  }

  const speakerBtn = tooltip.querySelector('.tsukeru-tooltip-speaker:not(.tsukeru-example-audio)');
  if (speakerBtn) {
    const { word, reading } = speakerBtn.dataset;
    speakerBtn.onclick = (e) => {
      e.stopPropagation();
      if (!e.isTrusted) return;
      speakWord(word, reading, speakerBtn);
    };
  }

  const sentenceBtn = tooltip.querySelector('.tsukeru-sentence-play');
  if (sentenceBtn) {
    const sentence = sentenceBtn.dataset.sentence || '';
    sentenceBtn.onclick = (e) => {
      e.stopPropagation();
      if (!e.isTrusted) return;
      speakSentence(sentenceBtn, sentence);
    };
  }

  const explainBtn = tooltip.querySelector('.tsukeru-explain-btn');
  if (explainBtn) bindSentenceExplain(tooltip, explainBtn);

  const reportBtn = tooltip.querySelector('.tsukeru-tooltip-report-btn');
  if (reportBtn) {
    reportBtn.onclick = (e) => {
      if (!e.isTrusted || !reportInfo) return;
      e.stopPropagation();
      const { word, reading } = reportInfo;
      let sentence = tooltip._activeRuby ? extractSentenceContext(tooltip._activeRuby) : '';
      if (sentence) sentence = getPlainTextFromHtml(sentence).substring(0, 200);

      const modal = ensureContentReportModal();
      pendingReadingReport = { word, reading, context: sentence };
      document.getElementById('tsukeru-crm-word').value = word;
      document.getElementById('tsukeru-crm-reading').value = reading;
      document.getElementById('tsukeru-crm-context').value = sentence;
      document.getElementById('tsukeru-crm-correct').value = '';
      document.getElementById('tsukeru-crm-error').classList.add('hidden');
      document.getElementById('tsukeru-crm-success').classList.add('hidden');
      document.getElementById('tsukeru-crm-submit').disabled = false;
      document.getElementById('tsukeru-crm-submit').textContent = t('content_report_submit', undefined, 'Submit Report');
      modal.classList.remove('hidden');
    };
  }

  tooltip.querySelectorAll('.tsukeru-alt-readings-toggle').forEach((altToggle) => {
    altToggle.onclick = (e) => {
      e.stopPropagation();
      const targetId = altToggle.dataset.target;
      const content = document.getElementById(targetId);
      const arrow = altToggle.querySelector('.tsukeru-alt-arrow');
      if (content) {
        const expanded = content.classList.contains('tsukeru-hidden');
        content.classList.toggle('tsukeru-hidden', !expanded);
        altToggle.setAttribute('aria-expanded', String(expanded));
        if (arrow) arrow.classList.toggle('tsukeru-rotate-180', expanded);
        requestAnimationFrame(() => positionTooltip(tooltip._activeRuby, tooltip));
      }
    };
  });
}

function isCurrentTooltipLookup(tooltip, version, word) {
  return Boolean(
    tooltip &&
    tooltip.classList.contains('show') &&
    tooltip._lookupVersion === version &&
    tooltip.dataset.word === word
  );
}

// ── Tooltip HTML builders ─────────────────────────────────────────────────────

function normalizeTooltipWordInfo(wordInfo) {
  if (typeof wordInfo === 'string') return { word: wordInfo, reading: '', jlpt: '', pos: '', altReadings: [] };
  return wordInfo || { word: '', reading: '', jlpt: '', pos: '', altReadings: [] };
}

function getTooltipMetadata(wordInfo) {
  const info = normalizeTooltipWordInfo(wordInfo);
  const rawJlpt = String(info.jlpt || '').trim();
  const jlpt = /^[1-5]$/.test(rawJlpt) ? rawJlpt : '';
  const pos = String(info.pos || '').split(',')[0].trim();
  const posCategory = normalizeTooltipPosCategory(pos);
  return { jlpt, pos, posCategory };
}

function normalizeTooltipPosCategory(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (!normalized) return 'other';
  if (/\b(auxiliary\s+)?verb\b/.test(normalized)) return 'verb';
  if (/\b(adjective|adj|na-adj|i-adj)\b/.test(normalized)) return 'adjective';
  if (/\b(noun|pronoun)\b/.test(normalized)) return 'noun';
  if (/\bparticle\b/.test(normalized)) return 'particle';
  if (/\badverb\b/.test(normalized)) return 'adverb';
  return 'other';
}

// data-inflection codes from the website's app/services/inflection_codes.py.
// Literal keys so locale validation sees them; read after TsukeruI18n is ready.
function getInflectionLabels() {
  return {
    polite: t('content_inflection_polite', undefined, 'polite'),
    negative: t('content_inflection_negative', undefined, 'negative'),
    past: t('content_inflection_past', undefined, 'past'),
    te: t('content_inflection_te', undefined, 'te-form'),
    want: t('content_inflection_want', undefined, 'want to'),
    causative: t('content_inflection_causative', undefined, 'causative'),
    passive: t('content_inflection_passive', undefined, 'passive'),
    potential: t('content_inflection_potential', undefined, 'potential'),
    passive_potential: t('content_inflection_passive_potential', undefined, 'passive/potential'),
    volitional: t('content_inflection_volitional', undefined, 'volitional'),
    conditional: t('content_inflection_conditional', undefined, 'conditional'),
    imperative: t('content_inflection_imperative', undefined, 'imperative'),
    adverbial: t('content_inflection_adverbial', undefined, 'adverb form'),
  };
}

function formatInflectionLabels(codes) {
  const labels = getInflectionLabels();
  return (Array.isArray(codes) ? codes : [])
    .filter((code) => Object.prototype.hasOwnProperty.call(labels, code))
    .map((code) => labels[code])
    .join(' · ');
}

// data-accent from the website's app/services/pitch_accent.py: "reading:downstep[,downstep]".
const PITCH_ACCENT_RE = /^([ぁ-ゖー]{1,40}):(\d{1,2}(?:,\d{1,2}){0,5})$/;
const SMALL_KANA = 'ぁぃぅぇぉゃゅょゎァィゥェォャュョヮ';

function splitMorae(reading) {
  const morae = [];
  for (const ch of Array.from(reading)) {
    if (SMALL_KANA.includes(ch) && morae.length > 0) morae[morae.length - 1] += ch;
    else morae.push(ch);
  }
  return morae;
}

function moraIsHigh(index, downstep) {
  if (downstep === 0) return index > 0;
  if (downstep === 1) return index === 0;
  return index > 0 && index < downstep;
}

/** Same pitch drawing as the website: a line over high morae and a tick at the drop, unseen until `tsukeru-show-pitch`. */
function renderTooltipReadingWithPitch(reading, accentValue) {
  const match = PITCH_ACCENT_RE.exec(String(accentValue || ''));
  if (!match || kata2hira(reading) !== match[1]) return escapeHtml(reading);
  const positions = match[2].split(',').map(Number);
  const downstep = positions[0];
  const morae = splitMorae(reading);
  if (downstep > morae.length) return escapeHtml(reading);
  const spans = morae.map((mora, index) => {
    const high = moraIsHigh(index, downstep);
    const classes = ['tsukeru-mora', high ? 'tsukeru-mora-high' : 'tsukeru-mora-low'];
    if (high && index > 0 && !moraIsHigh(index - 1, downstep)) classes.push('tsukeru-mora-rise');
    if (downstep > 0 && index === downstep - 1) classes.push('tsukeru-mora-drop');
    return `<span class="${classes.join(' ')}">${escapeHtml(mora)}</span>`;
  }).join('');
  const pattern = positions.map((position) => `[${position}]`).join(' ');
  const title = t('content_pitch_accent_title', [pattern], `Pitch accent ${pattern}`);
  return `<span class="tsukeru-pitch" title="${escapeHtml(title)}" aria-label="${escapeHtml(`${reading} ${title}`)}">${spans}</span>`;
}

/** "Play sentence" as the sentence it reads, the clicked word marked, and "Explain" beside it; one "Explain" button holding the sentence while sentence audio is off; empty without a sentence. */
function renderTooltipSentenceLine(sentence, word) {
  if (!sentence) return '';
  const at = word ? sentence.indexOf(word) : -1;
  // Two lines show about 36 characters: start a long sentence shortly before the word.
  const from = at > 24 ? at - 10 : 0;
  const lead = from > 0 ? '…' : '';
  const text = at < 0
    ? escapeHtml(sentence)
    : `${lead}${escapeHtml(sentence.slice(from, at))}<mark class="tsukeru-sentence-word">${escapeHtml(word)}</mark>${escapeHtml(sentence.slice(at + word.length))}`;
  const label = t('content_play_sentence', undefined, 'Play sentence');
  const explainLabel = t('content_explain_sentence', undefined, 'Explain this sentence');
  const explainText = escapeHtml(t('content_explain', undefined, 'Explain'));
  const explain = `<button type="button" class="tsukeru-explain-btn" title="${escapeHtml(explainLabel)}"
          aria-label="${escapeHtml(explainLabel)}" aria-expanded="false"><span class="tsukeru-explain-label">${explainText}</span></button>`;
  // Without sentence audio the row is one button: the sentence, on one line from shortly before the word, and "Explain".
  if (!sentenceAudioOn) {
    const start = at > 8 ? at - 6 : 0;
    const line = at < 0
      ? escapeHtml(sentence)
      : `${start > 0 ? '…' : ''}${escapeHtml(sentence.slice(start, at))}<mark class="tsukeru-sentence-word">${escapeHtml(word)}</mark>${escapeHtml(sentence.slice(at + word.length))}`;
    return `
      <div class="tsukeru-sentence-row">
      <button type="button" class="tsukeru-explain-btn tsukeru-explain-line" title="${escapeHtml(explainLabel)}"
          aria-label="${escapeHtml(`${explainLabel}: ${sentence}`)}" aria-expanded="false"><span class="tsukeru-explain-preview" lang="ja">${line}</span><span class="tsukeru-explain-label">${explainText}</span></button>
      </div>`;
  }
  return `
      <div class="tsukeru-sentence-row">
      <button type="button" class="tsukeru-sentence-play" data-sentence="${escapeHtml(sentence)}"
          title="${escapeHtml(label)}" aria-label="${escapeHtml(`${label}: ${sentence}`)}">
          <svg class="tsukeru-sentence-icon" width="16" height="16" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 4v12l10-6z" fill="currentColor"/></svg>
          <span class="tsukeru-sentence-text" lang="ja">${text}</span>
      </button>
      ${explain}
      </div>`;
}

/** Below the sentence line: the sentence Explain is about, its notice, and where the explanation opens. */
function renderTooltipExplainPanel(sentence) {
  if (!sentence) return '';
  return `
      <div class="tsukeru-explain" data-sentence="${escapeHtml(sentence)}">
          <p class="tsukeru-explain-sentence tsukeru-hidden" lang="ja"></p>
          <div class="tsukeru-explain-notice tsukeru-hidden" role="status"></div>
          <div class="tsukeru-explain-result tsukeru-hidden" aria-live="polite"></div>
      </div>`;
}

/** The clicked text when it differs from the headword: [Form] 食べなかった · negative · past. */
function renderTooltipFormLine(wordInfo, headword) {
  const surface = String(wordInfo?.surface || '').trim();
  if (!surface || surface === String(headword || '').trim()) return '';
  const inflectionText = formatInflectionLabels(wordInfo?.inflection);
  return `
      <div class="tsukeru-form-line">
          <span class="tooltip-badge tsukeru-badge-pos">${escapeHtml(t('content_form_label', undefined, 'Form'))}</span>
          <span class="tsukeru-form-surface" lang="ja">${escapeHtml(surface)}</span>${inflectionText ? `
          <span class="tsukeru-form-inflection">· ${escapeHtml(inflectionText)}</span>` : ''}
      </div>`;
}

function renderFrequencyBadge(tier) {
  const labels = {
    common: t('content_frequency_common', undefined, 'Common'),
    uncommon: t('content_frequency_uncommon', undefined, 'Uncommon'),
    rare: t('content_frequency_rare', undefined, 'Rare'),
  };
  if (!Object.prototype.hasOwnProperty.call(labels, tier)) return '';
  return `<span class="tooltip-badge tsukeru-badge-freq" data-freq="${tier}" title="${escapeHtml(t('content_frequency_title', undefined, 'How often this word appears in everyday Japanese'))}">${escapeHtml(labels[tier])}</span>`;
}

/** One row: the word, its reading and badges, then report and audio, with the close button in the corner. */
function renderTooltipHeaderHtml(wordInfo, controlsHtml = '', { readingHtml = '', actionsHtml = '' } = {}) {
  const info = normalizeTooltipWordInfo(wordInfo);
  const { jlpt, pos, posCategory } = getTooltipMetadata(info);
  const badges = `${jlpt ? `<span class="tooltip-badge tooltip-jlpt-badge tsukeru-badge-jlpt" data-jlpt="${jlpt}">N${jlpt}</span>` : ''}${renderFrequencyBadge(String(info.freq || ''))}${pos ? `<span class="tooltip-badge tooltip-pos-badge tooltip-pos-${posCategory} tsukeru-badge-pos">${escapeHtml(pos)}</span>` : ''}`;
  const controls = controlsHtml ? `<div class="tsukeru-header-right">${controlsHtml}</div>` : '';
  return `
    <div class="tooltip-word tooltip-word-header tsukeru-header-row">
      <div class="tsukeru-header-main">
        <span class="tooltip-word-label" lang="ja">${escapeHtml(String(info.word || ''))}</span>
        ${readingHtml ? `<div class="tooltip-reading tsukeru-reading-text" lang="ja">${readingHtml}</div>` : ''}
        ${badges ? `<span class="tsukeru-header-badges">${badges}</span>` : ''}
      </div>
      ${actionsHtml ? `<div class="tooltip-reading-actions tsukeru-reading-actions">${actionsHtml}</div>` : ''}
      ${controls}
    </div>`;
}

function getTooltipLoadingHtml(wordInfo) {
  const info = normalizeTooltipWordInfo(wordInfo);
  return `
    ${renderTooltipHeaderHtml(info, `<button type="button" class="tsukeru-tooltip-close" aria-label="${escapeHtml(t('content_close', undefined, 'Close'))}">&times;</button>`)}
    <div class="tooltip-loading tooltip-loading-inline tsukeru-tooltip-loading" role="status" aria-live="polite"><span class="tooltip-loading-spinner tsukeru-loader" aria-hidden="true"></span><span>${escapeHtml(t('content_loading', undefined, 'Loading...'))}</span></div>
  `;
}

function getTooltipErrorHtml(wordInfo, message) {
  const info = normalizeTooltipWordInfo(wordInfo);
  return `
    ${renderTooltipHeaderHtml(info, `<button type="button" class="tsukeru-tooltip-close" aria-label="${escapeHtml(t('content_close', undefined, 'Close'))}">&times;</button>`)}
    <div class="tooltip-error tooltip-state-message tsukeru-tooltip-error" role="status" aria-live="polite">${escapeHtml(message)}</div>
  `;
}

function generateAltReadingsDropdown(alternativeReadings, uniqueId) {
  if (!alternativeReadings || alternativeReadings.length === 0) return '';
  const altId = `tsukeru-alt-${uniqueId}`;
  return `
    <div class="tsukeru-alt-readings-container tooltip-learning-section">
      <button type="button" class="tsukeru-alt-readings-toggle tooltip-learning-toggle" data-target="${altId}" aria-expanded="false" aria-controls="${altId}">
        <span>${escapeHtml(t('content_alt_readings_count', [String(alternativeReadings.length)], `Alt. Readings (${alternativeReadings.length})`))}</span>
        <svg class="tsukeru-alt-arrow tooltip-disclosure-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path>
        </svg>
      </button>
      <div id="${altId}" class="tsukeru-alt-readings-content tsukeru-hidden">
        ${alternativeReadings.map(alt => `
          <div class="tsukeru-alt-reading-item">
            <span lang="ja">${escapeHtml(alt)}</span>
          </div>
        `).join('')}
      </div>
    </div>`;
}

// ── Definition rendering ──────────────────────────────────────────────────────

const JMDICT_SOURCE_URL = 'https://www.edrdg.org/jmdict/j_jmdict.html';
const TKGJE_HOME_URL = 'https://www.tkgje.jp/index.html';

function getTextValues(value) {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value)) return value.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim());
  return [];
}

function getSafeDictionarySourceUrl(source, value) {
  if (source === 'jmdict') return JMDICT_SOURCE_URL;
  if (source !== 'je_dict' || typeof value !== 'string' || !value) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.hostname !== 'www.tkgje.jp' || url.username || url.password || url.search || url.hash) return '';
    return /^\/entries\/[^/]+\/[^/]+\.html$/.test(url.pathname) ? url.href : '';
  } catch (_) {
    return '';
  }
}

/**
 * The source footer, as on the website: a TKGJE entry (English or translated)
 * with its own page links to it as "Full entry on TKGJE"; one without a page,
 * and JMdict, show "Source: name". Unlike the website, every link keeps
 * noreferrer so TKGJE is not told which page the reader was on.
 */
function getDictionarySourceHtml(normalized) {
  if (!normalized) return '';
  const link = (url, text, className) => `<a class="${className}" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text)}</a>`;
  if (normalized.source === 'je_dict' && normalized.sourceUrl) {
    return `<div class="tsukeru-dictionary-source">${link(normalized.sourceUrl, `${t('content_full_entry_tkgje', undefined, 'Full entry on TKGJE')} ↗`, 'tsukeru-full-entry-link')}</div>`;
  }
  const [name, url] = normalized.source === 'je_dict' ? ['TKGJE', TKGJE_HOME_URL] : ['JMdict', JMDICT_SOURCE_URL];
  return `<div class="tsukeru-dictionary-source"><span class="tsukeru-dictionary-source-label">${escapeHtml(t('utility_source', undefined, 'Source'))}:</span>${link(url, name, 'tsukeru-dictionary-source-link')}</div>`;
}

const EXAMPLE_ID_RE =/^[0-9]{5}_[A-Za-z0-9_-]{1,100}$/;
const SPEAKER_ICON_SVG = '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 4.5L6 7.5H3.5a1 1 0 00-1 1v3a1 1 0 001 1H6l3.5 3z"/><path d="M12.6 7.6a3.4 3.4 0 010 4.8"/><path d="M14.9 5.3a6.6 6.6 0 010 9.4"/></svg>';

function normalizeTkgjeExamples(examples, senses, definitionLang = 'en') {
  if (!Array.isArray(examples)) return;
  const valid = examples.map((example) => {
    if (!example || typeof example !== 'object') return null;
    const japanese = typeof example.japanese_ruby_html === 'string' && example.japanese_ruby_html
      ? { html: example.japanese_ruby_html }
      : typeof example.japanese_furigana_html === 'string' && example.japanese_furigana_html
        ? { html: example.japanese_furigana_html }
        : typeof example.japanese === 'string' && example.japanese.trim()
          ? { text: example.japanese }
          : null;
    const translated = definitionLang !== 'en' && typeof example.translation === 'string' ? example.translation.trim() : '';
    const english = translated || (typeof example.english === 'string' ? example.english.trim() : '');
    const translationLang = translated ? definitionLang : 'en';
    if (!japanese || (!english && definitionLang !== 'ja')) return null;
    const senseNumbers = Array.isArray(example.sense_numbers)
      ? example.sense_numbers.map(Number).filter(Number.isFinite)
      : [];
    // A recorded reading plays by example id (bg-api checks the id again).
    const id = typeof example.id === 'string' && EXAMPLE_ID_RE.test(example.id) ? example.id : '';
    return { japanese, english, translationLang, senseNumbers, audioId: example.audio === true ? id : '' };
  }).filter(Boolean);
  const unnumbered = valid.filter(example => example.senseNumbers.length === 0);
  let unnumberedIndex = 0;

  senses.forEach((sense) => {
    const forSense = Number.isFinite(sense.senseNumber)
      ? valid.filter(example => example.senseNumbers.includes(sense.senseNumber))
      : [];
    // Localized entries translate one example per sense; show that one so the
    // reader gets their own language instead of the English fallback.
    const numbered = forSense.find(example => example.translationLang !== 'en') || forSense[0] || null;
    sense.example = numbered || unnumbered[unnumberedIndex++] || null;
  });
}

function normalizeDefinitionData(data) {
  const localized = ['je_localized_cache', 'je_localized_generated'].includes(data?.source);
  const definitionLang = localized ? ({ ja: 'ja', ko: 'ko', zh: 'zh-CN', 'zh-Hant': 'zh-TW', es: 'es', fr: 'fr', 'pt-BR': 'pt-BR', vi: 'vi' }[data.locale] || 'en') : 'en';
  const richEntry = (data?.source === 'je_dict' || localized) && data.entry && typeof data.entry === 'object'
    ? data.entry
    : null;
  if (richEntry) {
    const senses = [];
    const byGloss = new Map();
    const addSense = (gloss, explanation = '', senseNumber = null) => {
      const cleanedGloss = String(gloss || '').trim();
      if (!cleanedGloss) return;
      const key = cleanedGloss.toLocaleLowerCase();
      const existing = byGloss.get(key);
      if (existing) {
        if (!existing.explanation && explanation) existing.explanation = explanation;
        if (!Number.isFinite(existing.senseNumber) && Number.isFinite(senseNumber)) existing.senseNumber = senseNumber;
        return;
      }
      const sense = { glosses: [cleanedGloss], pos: [], explanation: String(explanation || '').trim(), senseNumber };
      byGloss.set(key, sense);
      senses.push(sense);
    };
    getTextValues(richEntry.gloss).forEach(gloss => addSense(gloss));
    if (Array.isArray(richEntry.definitions)) {
      richEntry.definitions.forEach((definition) => {
        if (!definition || typeof definition !== 'object') return;
        const explanation = getTextValues(definition.explanation)[0] || '';
        const senseNumber = Number(definition.sense_number);
        getTextValues(definition.gloss).forEach(gloss => addSense(gloss, explanation, Number.isFinite(senseNumber) ? senseNumber : null));
      });
    }
    const trimmed = senses.slice(0, 6);
    if (trimmed.length > 0) {
      normalizeTkgjeExamples(richEntry.examples, trimmed, definitionLang);
      return {
        source: 'je_dict',
        definitionLang,
        localized,
        senses: trimmed,
        reading: String(richEntry.reading || '').trim(),
        headerPos: String((localized && Array.isArray(richEntry.pos) ? richEntry.pos.join(', ') : '') || richEntry.part_of_speech || (Array.isArray(richEntry.pos_tags) ? richEntry.pos_tags.join(', ') : '')).trim(),
        sourceUrl: getSafeDictionarySourceUrl('je_dict', richEntry.source_url || richEntry.tkgje_url)
      };
    }
  }

  if (!data || !Array.isArray(data.entries) || data.entries.length === 0) return null;
  const entry = data.entries[0];
  const senses = Array.isArray(entry.senses) ? entry.senses : [];
  const trimmed = [];
  for (const sense of senses) {
    const glosses = Array.isArray(sense.glosses) ? sense.glosses.filter(Boolean) : [];
    if (!glosses.length) continue;
    trimmed.push({
      glosses: glosses.slice(0, 3),
      pos: Array.isArray(sense.pos) ? sense.pos.slice(0, 3) : []
    });
    if (trimmed.length >= 6) break;
  }
  return {
    source: 'jmdict',
    senses: trimmed,
    reading: Array.isArray(entry.kana) && entry.kana.length ? entry.kana.join('、') : '',
    sourceUrl: getSafeDictionarySourceUrl('jmdict')
  };
}

function appendAttachedExamples(tooltip, senses) {
  if (!tooltip || !Array.isArray(senses) || typeof document === 'undefined') return;
  tooltip.querySelectorAll('.tsukeru-sense-attached-example').forEach((container) => {
    const index = Number(container.dataset.senseIndex);
    const example = senses[index]?.example;
    if (!example) return;
    const item = document.createElement('div');
    item.className = 'tsukeru-example-item';
    const japanese = document.createElement('div');
    japanese.className = 'tsukeru-example-jp';
    japanese.lang = 'ja';
    if (example.japanese.html) japanese.appendChild(sanitizeHtmlFragment(example.japanese.html));
    else japanese.textContent = example.japanese.text || '';
    if (example.audioId) {
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'tooltip-audio-btn tsukeru-tooltip-speaker tsukeru-example-audio';
      const exampleId = example.audioId;
      const label = t('content_play_example', undefined, 'Play example sentence');
      play.title = label;
      play.setAttribute('aria-label', label);
      play.innerHTML = SPEAKER_ICON_SVG;
      play.addEventListener('click', (event) => {
        event.stopPropagation();
        if (!event.isTrusted) return;
        playSupporterAudio(play, { action: 'playExample', exampleId });
      });
      japanese.append(play);
    }
    const english = document.createElement('div');
    english.className = 'tsukeru-example-en';
    english.lang = example.translationLang || 'en';
    appendDictionaryRubyText(english, example.english);
    item.append(japanese);
    if (example.english) item.append(english);
    container.replaceChildren(item);
  });
}

/** The header's report and play buttons for a word. */
function tooltipWordActionsHtml(displayWord, readingText, audioReading) {
  return `
              <button type="button" class="tooltip-report-btn tsukeru-tooltip-report-btn"
                  aria-label="${escapeHtml(t('content_report_wrong_reading', undefined, 'Report wrong reading'))}"
                  data-reading="${escapeHtml(readingText)}"
                  data-word="${escapeHtml(displayWord)}"
                  title="${escapeHtml(t('content_report_wrong_reading', undefined, 'Report wrong reading'))}">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                      <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"></path>
                      <line x1="4" y1="22" x2="4" y2="15"></line>
                  </svg>
              </button>
              <button type="button" class="tooltip-audio-btn tsukeru-tooltip-speaker"
                  aria-label="${escapeHtml(t('content_play_pronunciation', undefined, 'Play pronunciation'))}"
                  data-reading="${escapeHtml(audioReading)}"
                  data-word="${escapeHtml(displayWord)}"
                  title="${escapeHtml(t('content_play_pronunciation', undefined, 'Play pronunciation'))}">
                  <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M9.5 4.5L6 7.5H3.5a1 1 0 00-1 1v3a1 1 0 001 1H6l3.5 3z"/>
                      <path d="M12.6 7.6a3.4 3.4 0 010 4.8"/>
                      <path d="M14.9 5.3a6.6 6.6 0 010 9.4"/>
                  </svg>
              </button>
    `;
}

/** What a name without a dictionary entry is, from the answer's `name_kind`, or ''. */
function nameKindText(kind) {
  switch (kind) {
    case 'person': return t('content_name_person', undefined, "A person's name");
    case 'surname': return t('content_name_surname', undefined, 'A family name');
    case 'given': return t('content_name_given', undefined, 'A given name');
    case 'place': return t('content_name_place', undefined, 'A place name');
    case 'surname_place': return t('content_name_surname_place', undefined, 'A family name or place name');
    case 'org': return t('content_name_org', undefined, 'A company or organization');
    case 'name': return t('content_name_other', undefined, 'A name');
    default: return '';
  }
}

/** Whether a dictionary answer has nothing for the word; an error is not an answer. */
function hasNoEntry(data) {
  if (!data || data.error) return false;
  return !normalizeDefinitionData(data)?.senses.length;
}

/** A word the dictionary does not have: its reading and audio still show, and a name says what it is. */
function renderNoEntryTooltip(tooltip, wordInfo, data) {
  const readingText = String(wordInfo.reading || '');
  const header = renderTooltipHeaderHtml(wordInfo, `
    <button type="button" class="tooltip-close tsukeru-tooltip-close" aria-label="${escapeHtml(t('content_close', undefined, 'Close'))}">&times;</button>
  `, readingText ? {
    readingHtml: renderTooltipReadingWithPitch(readingText, wordInfo.accent),
    actionsHtml: tooltipWordActionsHtml(wordInfo.word, readingText, String(wordInfo.lookupReading || readingText)),
  } : {});
  const name = nameKindText(data?.name_kind);
  tooltip._isName = Boolean(name);
  tooltip.innerHTML = header + (name
    ? `<div class="tooltip-sense tsukeru-sense-row"><div class="tooltip-gloss tsukeru-sense-gloss">${escapeHtml(name)}</div></div>`
    : `<div class="tooltip-error tooltip-state-message tsukeru-tooltip-error" role="status" aria-live="polite">${escapeHtml(t('content_no_definition_found', undefined, 'No definition found'))}</div>`);
  addTooltipInteractionHandlers({ word: wordInfo.word, reading: readingText });
}

function renderDefinitionTooltip(tooltip, wordInfo, data) {
  if (data?.error) {
    tooltip.innerHTML = getTooltipErrorHtml(
      wordInfo,
      t('content_dictionary_unavailable', undefined, 'Dictionary not available')
    );
    addTooltipInteractionHandlers();
    return;
  }

  const normalized = normalizeDefinitionData(data);
  if (!normalized || normalized.senses.length === 0) {
    renderNoEntryTooltip(tooltip, normalizeTooltipWordInfo(wordInfo), data);
    return;
  }

  const headerWordInfo = normalized.headerPos ? { ...wordInfo, pos: normalized.headerPos } : wordInfo;
  const readingText = String(wordInfo.reading || normalized.reading || '');
  // The shown reading follows the furigana type; word audio needs the hiragana lookup reading.
  const audioReading = String(wordInfo.lookupReading || readingText);
  const displayWord = wordInfo.word;
  let html = renderTooltipHeaderHtml(headerWordInfo, `
    <button type="button" class="tooltip-close tsukeru-tooltip-close" aria-label="${escapeHtml(t('content_close', undefined, 'Close'))}">&times;</button>
  `, {
    readingHtml: renderTooltipReadingWithPitch(readingText, wordInfo.accent),
    actionsHtml: tooltipWordActionsHtml(displayWord, readingText, audioReading),
  });

  html += renderTooltipFormLine(wordInfo, displayWord);
  const sentenceWord = String(wordInfo.surface || displayWord || '');
  const sentenceContext = tooltip._activeRuby ? wordSentenceWithReadings(tooltip._activeRuby, sentenceWord) : { sentence: '', shown: [] };
  const tooltipSentence = sentenceContext.sentence;
  tooltip._explainContext = { word: sentenceWord, sentence: tooltipSentence, readings: sentenceContext.shown };
  html += renderTooltipSentenceLine(tooltipSentence, sentenceWord);
  html += renderTooltipExplainPanel(tooltipSentence);

  const kanjiCount = countTooltipKanji(displayWord);
  if (kanjiCount > 0) html += renderTooltipTabsHtml(kanjiCount);
  html += `<div class="tsukeru-tab-panel" role="tabpanel" data-tab-panel="meaning">`;

  // DICTIONARY_MAX_SENSES is a const from content-dom.js; the rest sit behind "+N more".
  const senses = normalized.senses;
  senses.forEach((sense, index) => {
    const gloss = (sense.glosses || []).join('; ');
    if (!gloss) return;

    const extraClass = index >= DICTIONARY_MAX_SENSES ? ' tsukeru-hidden tsukeru-extra-sense' : '';
    html += `<div class="tooltip-sense tooltip-definition-sense tsukeru-sense-row${extraClass}" lang="${normalized.definitionLang || 'en'}">`;
    if (sense.pos && sense.pos.length) {
      html += `<div class="tooltip-pos tsukeru-sense-pos">${escapeHtml(sense.pos.slice(0, 2).join(', '))}</div>`;
    }
    html += `<div class="tooltip-gloss tooltip-definition-gloss tsukeru-sense-gloss">${escapeHtml(gloss)}</div>`;
    if (sense.explanation) {
      html += `<div class="tsukeru-sense-explanation">${escapeHtml(sense.explanation)}</div>`;
    }
    if (sense.example) {
      html += `<div class="tsukeru-sense-attached-example" data-sense-index="${index}"></div>`;
    }
    html += `</div>`;
  });

  if (senses.length > DICTIONARY_MAX_SENSES) {
    const moreCount = String(senses.length - DICTIONARY_MAX_SENSES);
    html += `<button type="button" class="tsukeru-sense-more-toggle" aria-expanded="false">${escapeHtml(t('content_more_count', [moreCount], `+${moreCount} more`))}</button>`;
  }

  // Same order as the website card (docs/dictionary-popup.md in the website repo).
  // There is no looked-up example sentence: examples come only with TKGJE entries.
  html += generateAltReadingsDropdown(wordInfo.altReadings, Date.now());

  html += getDictionarySourceHtml(normalized);
  html += `</div>`;
  if (kanjiCount > 0) {
    html += `<div id="tsukeru-kanji-container" class="tsukeru-tab-panel tsukeru-kanji-panel tsukeru-hidden" role="tabpanel" data-tab-panel="kanji" data-section="kanji" data-state="idle" aria-live="polite"></div>`;
  }

  tooltip.innerHTML = html;
  // English entries name Japanese words with their readings too: {暇|ひま}.
  tooltip.querySelectorAll('.tsukeru-sense-gloss, .tsukeru-sense-explanation').forEach(element => {
    appendDictionaryRubyText(element, element.textContent);
  });
  appendAttachedExamples(tooltip, senses);
  const moreToggle = tooltip.querySelector('.tsukeru-sense-more-toggle');
  if (moreToggle) {
    moreToggle.onclick = (event) => {
      event.stopPropagation();
      tooltip.querySelectorAll('.tsukeru-extra-sense').forEach((row) => row.classList.remove('tsukeru-hidden'));
      moreToggle.remove();
    };
  }
  bindTooltipTabs(tooltip);
  tooltip.classList.add('show');
  addTooltipInteractionHandlers({ word: displayWord, reading: readingText });
  requestAnimationFrame(() => positionTooltip(tooltip._activeRuby, tooltip));
}

const TOOLTIP_KANJI_RE = /[㐀-䶿一-鿿豈-﫿]/;

function countTooltipKanji(text) {
  return Array.from(String(text || '')).filter((ch) => TOOLTIP_KANJI_RE.test(ch)).length;
}

function renderTooltipTabsHtml(kanjiCount) {
  return `
      <div class="tsukeru-tabs" role="tablist">
          <button type="button" class="tsukeru-tab" role="tab" data-tab="meaning" aria-selected="true">${escapeHtml(t('content_tab_meaning', undefined, 'Meaning'))}</button>
          <button type="button" class="tsukeru-tab" role="tab" data-tab="kanji" aria-selected="false" tabindex="-1">${escapeHtml(t('content_tab_kanji', undefined, 'Kanji'))} <span class="tsukeru-tab-count">${kanjiCount}</span></button>
      </div>`;
}

function selectTooltipTab(tooltip, name) {
  tooltip.querySelectorAll('.tsukeru-tab').forEach((tab) => {
    const selected = tab.dataset.tab === name;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  });
  tooltip.querySelectorAll('.tsukeru-tab-panel').forEach((panel) => {
    panel.classList.toggle('tsukeru-hidden', panel.dataset.tabPanel !== name);
  });
  const kanjiPanel = tooltip.querySelector('.tsukeru-kanji-panel');
  if (name === 'kanji' && kanjiPanel?.dataset.state === 'idle') {
    loadKanjiBreakdown(tooltip._activeWordInfo?.word);
  }
  requestAnimationFrame(() => positionTooltip(tooltip._activeRuby, tooltip));
}

function bindTooltipTabs(tooltip) {
  const tabs = Array.from(tooltip.querySelectorAll('.tsukeru-tab'));
  tabs.forEach((tab, index) => {
    tab.onclick = (event) => {
      event.stopPropagation();
      if (!event.isTrusted) return;
      selectTooltipTab(tooltip, tab.dataset.tab);
    };
    tab.onkeydown = (event) => {
      if (!event.isTrusted || (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')) return;
      event.preventDefault();
      const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      selectTooltipTab(tooltip, next.dataset.tab);
      next.focus();
    };
  });
}

// ── Dictionary lookup ─────────────────────────────────────────────────────────

function getDefinitionCacheKey(word, lookupReading = '', readingType = '') {
  return JSON.stringify([
    String(word || '').trim(),
    String(lookupReading || '').trim(),
    String(readingType || '').trim().toLowerCase()
  ]);
}

const CONTENT_DEFINITION_CACHE_MAX_ENTRIES = 100;
const CONTENT_DEFINITION_CACHE_TTL = 5 * 60 * 1000;

function clearDefinitionCaches() {
  definitionCacheGeneration += 1;
  definitionCache.clear();
  definitionPendingCache.clear();
}

function evictCompletedDefinitionCacheEntries() {
  const now = Date.now();
  for (const [key, entry] of definitionCache.entries()) {
    if (now - entry.timestamp >= CONTENT_DEFINITION_CACHE_TTL) definitionCache.delete(key);
  }
  while (definitionCache.size > CONTENT_DEFINITION_CACHE_MAX_ENTRIES) {
    const oldestKey = definitionCache.keys().next().value;
    if (oldestKey === undefined) break;
    definitionCache.delete(oldestKey);
  }
}

async function lookupDefinition(word, lookupReading = '', readingType = '') {
  // definitionCache is a var global from content-main.js
  const key = (word || '').trim();
  if (!key) return null;
  const normalizedReading = String(lookupReading || '').trim();
  const normalizedReadingType = String(readingType || '').trim().toLowerCase();
  const cacheKey = getDefinitionCacheKey(key, normalizedReading, normalizedReadingType);

  const cached = definitionCache.get(cacheKey);
  if (cached) {
    if (Date.now() - cached.timestamp < CONTENT_DEFINITION_CACHE_TTL) return cached.data;
    definitionCache.delete(cacheKey);
  }

  const sharedRequest = definitionPendingCache.get(cacheKey);
  if (sharedRequest) return sharedRequest;

  const message = { action: 'lookupDefinition', word: key };
  if (normalizedReading) message.reading = normalizedReading;
  if (normalizedReadingType) message.readingType = normalizedReadingType;
  const cacheGeneration = definitionCacheGeneration;
  const promise = chrome.runtime.sendMessage(message)
    .then((response) => {
      if (response?.success && response.data) {
        if (definitionCacheGeneration === cacheGeneration) {
          definitionCache.set(cacheKey, { data: response.data, timestamp: Date.now() });
          evictCompletedDefinitionCacheEntries();
        }
        if (definitionPendingCache.get(cacheKey) === promise) definitionPendingCache.delete(cacheKey);
        return response.data;
      }
      throw createRuntimeResponseError(response, 'Lookup failed');
    })
    .catch((error) => {
      if (definitionPendingCache.get(cacheKey) === promise) definitionPendingCache.delete(cacheKey);
      throw error;
    });

  definitionPendingCache.set(cacheKey, promise);
  return promise;
}

// ── Audio / TTS ───────────────────────────────────────────────────────────────

function speakWord(word, reading, buttonElement) {
  if (!word) return;
  if (buttonElement) buttonElement.classList.add('speaking');
  // The pitch marks show from the first time the word's recording plays until another word
  // opens. The browser voice may not follow them, so it does not bring them out.
  const tooltip = buttonElement?.closest?.('.tsukeru-word-tooltip');
  const lookup = tooltip?._lookupVersion;
  const showPitch = () => {
    if (tooltip && tooltip._lookupVersion === lookup) tooltip.classList.add('tsukeru-show-pitch');
  };
  // The browser voice reads kana as written; kanji it may misread.
  const spoken = isKanaReading(reading) ? reading : word;

  chrome.runtime.sendMessage({ action: 'playAudio', word, reading }, (response) => {
    if (!response?.success || !response.dataUrl) {
      if (buttonElement) buttonElement.classList.remove('speaking');
      fallbackTTS(spoken, buttonElement);
      return;
    }
    // Reject non-audio data URLs to prevent polyglot injection via compromised backend.
    if (!response.dataUrl.startsWith('data:audio/')) {
      if (buttonElement) buttonElement.classList.remove('speaking');
      fallbackTTS(spoken, buttonElement);
      return;
    }
    const audio = new Audio(response.dataUrl);
    audio.onended = () => { if (buttonElement) buttonElement.classList.remove('speaking'); };
    audio.onerror = () => {
      if (buttonElement) buttonElement.classList.remove('speaking');
      fallbackTTS(spoken, buttonElement);
    };
    audio.play().then(showPitch, () => {
      if (buttonElement) buttonElement.classList.remove('speaking');
      fallbackTTS(spoken, buttonElement);
    });
  });
}

function sentenceAudioMessage(code) {
  return TsukeruUiMessages.sentenceAudioMessage(code, t);
}

/** A refusal's toast link: sign in for free (Connect), or become a Supporter. */
function refusalLink(code, placement) {
  const offer = TsukeruUiMessages.refusalOffer(code);
  if (offer === 'connect') {
    return { href: TsukeruI18n.signInUrl('tsukeru_connect'), label: t('supporter_sign_in', undefined, 'Sign in') };
  }
  if (offer === 'pricing') {
    return planOffer(placement);
  }
  return null;
}

/** Show why sentence audio or Explain gave nothing, with the next step when there is one. */
function showRefusal(message, code, placement) {
  const link = refusalLink(code, placement);
  if (TsukeruUiMessages.refusalOffer(code) === 'pricing') noteTsukeruPrompt(placement);
  showToast(message, link ? { type: 'info', duration: 9000, link } : { type: 'error' });
}

// ── Whether EZFurigana offers sentence audio now ─────────────────────────────
// Off until the background says so; its buttons then show here and in the page dock.
let sentenceAudioOn = false;
let sentenceAudioWatched = false;

async function refreshSentenceAudio() {
  const answer = await askBackground({ action: 'sentenceAudioAvailable' });
  if (!answer?.success || sentenceAudioOn === (answer.available === true)) return;
  sentenceAudioOn = answer.available === true;
  if (typeof renderPageDockAudio === 'function') renderPageDockAudio();
}

/** Ask now, and again when the stored plan figures change. */
function watchSentenceAudio() {
  void refreshSentenceAudio();
  if (sentenceAudioWatched) return;
  sentenceAudioWatched = true;
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area === 'local' && changes.supporterPerks) void refreshSentenceAudio();
  });
}

// Shared with the popup's My Words, which shows the same notice.
const SENTENCE_AUDIO_NOTICE_KEY = 'sentenceAudioNoticeSeen';

/** Read the sentence shown on the "Play sentence" line with account audio, after the first-use notice. */
async function speakSentence(buttonElement, sentence) {
  if (!sentence || buttonElement.classList.contains('speaking')) return;
  const notice = dictionaryTooltip?.querySelector('.tsukeru-explain-notice');
  if (notice && !(await noticeSeen(SENTENCE_AUDIO_NOTICE_KEY))) {
    // Without an account token nothing is sent, so the notice is not shown either.
    const token = await askBackground({ action: 'hasSupporterToken' });
    if (!token?.success || token.account === true) {
      await confirmNotice(notice, SENTENCE_AUDIO_NOTICE_KEY, t(
        'content_sentence_audio_notice',
        undefined,
        'This sentence will be sent to ElevenLabs to make the audio.'
      ));
    }
  }
  playSupporterAudio(buttonElement, { action: 'playSentence', text: sentence });
}

/** Play an account clip (a sentence, or a recorded example) and explain a refusal. */
function playSupporterAudio(buttonElement, message) {
  if (buttonElement.classList.contains('speaking')) return;
  buttonElement.classList.add('speaking');
  const done = () => buttonElement.classList.remove('speaking');
  chrome.runtime.sendMessage(message, (response) => {
    // Reject non-audio data URLs to prevent polyglot injection via compromised backend.
    if (!response?.success || typeof response.dataUrl !== 'string' || !response.dataUrl.startsWith('data:audio/')) {
      done();
      showRefusal(sentenceAudioMessage(response?.error), response?.error, 'extension_sentence_audio');
      return;
    }
    const audio = new Audio(response.dataUrl);
    audio.onended = done;
    audio.onerror = done;
    audio.play().catch(done);
  });
}

// ── Explain (connected accounts) ──────────────────────────────────────────────

const EXPLAIN_NOTICE_KEY = 'explainNoticeSeen';
const MAX_SHOWN_EXPLANATIONS = 30;
// Explanations shown on this page, by language and sentence, so reopening a word does not ask again.
const shownExplanations = new Map();
// The display language as the tag EZFurigana keeps explanations under.
const EXPLANATION_LOCALE_TAGS = { en: 'en', ja: 'ja', ko: 'ko', 'zh-CN': 'zh', 'zh-TW': 'zh-Hant', es: 'es', fr: 'fr', 'pt-BR': 'pt-BR', vi: 'vi' };

/** Keep an explanation with the open word in My Words; the background validates it. */
function keepExplanation(element, sentence, explanation, language) {
  const identity = wordIdentityOf(element);
  const locale = EXPLANATION_LOCALE_TAGS[language];
  if (!identity || !locale || !chrome.runtime?.id) return;
  chrome.runtime.sendMessage({
    action: 'wordsSetExplanation',
    word: identity.word,
    reading: identity.reading,
    sentence,
    locale,
    explanation,
  })?.catch?.(() => {});
}

function askBackground(message) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response) => resolve(chrome.runtime.lastError ? null : response));
    } catch (_) {
      // Extension reloaded under the page.
      resolve(null);
    }
  });
}

function explainTextElement(tag, className, text, lang) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  if (lang) node.setAttribute('lang', lang);
  return node;
}

/** Append `text` to `target`, with `readings` ([start, length, reading]) as ruby. */
function appendRubyText(target, text, readings) {
  let at = 0;
  for (const [start, length, reading] of readings) {
    if (start < at || start + length > text.length) continue;
    if (start > at) target.append(document.createTextNode(text.slice(at, start)));
    const ruby = document.createElement('ruby');
    const rt = document.createElement('rt');
    rt.textContent = reading;
    ruby.append(document.createTextNode(text.slice(start, start + length)), rt);
    target.append(ruby);
    at = start + length;
  }
  if (at < text.length) target.append(document.createTextNode(text.slice(at)));
}

/** The readings of a sentence that fall inside its part from `from` to `to`, counted from that part's start. */
function readingsWithin(readings, from, to) {
  return readings.filter(([start, length]) => start >= from && start + length <= to)
    .map(([start, length, reading]) => [start - from, length, reading]);
}

/** Fill `box` with a sentence and the readings the page shows for it, `word` marked when it is in it. */
function renderSentenceWithReadings(box, sentence, readings = [], word = '') {
  box.replaceChildren();
  let from = word ? sentence.indexOf(word) : -1;
  if (from < 0) {
    appendRubyText(box, sentence, readings);
    return;
  }
  let to = from + word.length;
  // A reading over more than the word is marked whole.
  for (const [start, length] of readings) {
    if (start < to && start + length > from) {
      from = Math.min(from, start);
      to = Math.max(to, start + length);
    }
  }
  const mark = document.createElement('mark');
  mark.className = 'tsukeru-sentence-word';
  appendRubyText(mark, sentence.slice(from, to), readingsWithin(readings, from, to));
  appendRubyText(box, sentence.slice(0, from), readingsWithin(readings, 0, from));
  box.append(mark);
  appendRubyText(box, sentence.slice(to), readingsWithin(readings, to, sentence.length));
}

/**
 * Fill `box` with an explanation: the translation, the points, the note, and the AI line.
 * With the `sentence` and its `readings`, the pieces quoted from it get furigana too.
 * `left` is how many a free account has left this week, when the answer said so.
 */
function renderTooltipExplanation(box, explanation, language, { sentence = '', readings = [], left = null } = {}) {
  box.setAttribute('lang', language);
  box.replaceChildren(explainTextElement('p', 'tsukeru-explain-translation', explanation.translation));
  if (explanation.points.length) {
    const list = document.createElement('ul');
    list.className = 'tsukeru-explain-points';
    explanation.points.forEach((point) => {
      const item = document.createElement('li');
      const piece = explainTextElement('span', 'tsukeru-explain-piece', '', 'ja');
      const at = sentence.indexOf(point.japanese);
      appendRubyText(piece, point.japanese, at < 0 ? [] : readingsWithin(readings, at, at + point.japanese.length));
      item.append(
        piece,
        explainTextElement('span', 'tsukeru-explain-text', point.explanation),
      );
      list.append(item);
    });
    box.append(list);
  }
  if (explanation.note) box.append(explainTextElement('p', 'tsukeru-explain-note', explanation.note));
  const footer = explainTextElement('p', 'tsukeru-explain-ai', t('content_explain_ai_note', undefined, 'Written by AI. It can contain mistakes.'));
  if (Number.isInteger(left)) {
    footer.append(' ', explainTextElement('span', 'tsukeru-explain-left', t('content_explain_left_week', [String(left)], `${left} left this week`)));
  }
  box.append(footer);
  box.classList.remove('tsukeru-hidden');
}

async function noticeSeen(key) {
  try {
    const stored = await chrome.storage.local.get({ [key]: false });
    return stored[key] === true;
  } catch (_) {
    return false;
  }
}

/** A first-use notice (`message`) with its Continue button; resolves when it is pressed and remembers `key`. */
function confirmNotice(notice, key, message) {
  return new Promise((resolve) => {
    const proceed = explainTextElement('button', 'tsukeru-explain-continue', t('content_explain_continue', undefined, 'Continue'));
    proceed.type = 'button';
    proceed.onclick = (event) => {
      event.stopPropagation();
      if (!event.isTrusted) return;
      chrome.storage.local.set({ [key]: true }).catch(() => {});
      notice.classList.add('tsukeru-hidden');
      resolve();
    };
    notice.replaceChildren(explainTextElement('p', '', message), proceed);
    notice.classList.remove('tsukeru-hidden');
  });
}

/** Show or hide the sentence above its explanation; the row above keeps only its buttons meanwhile, so it is not there twice. */
function showExplainSentence(tooltip, panel, shown) {
  const line = panel.querySelector('.tsukeru-explain-sentence');
  if (!line) return;
  const { sentence, readings, word } = explainContextFor(tooltip, panel);
  if (shown) renderSentenceWithReadings(line, sentence, readings, word);
  line.classList.toggle('tsukeru-hidden', !shown);
  tooltip.querySelector('.tsukeru-sentence-row')?.classList.toggle('tsukeru-explaining', shown);
}

/** The panel's sentence with the readings and clicked word the tooltip was rendered with. */
function explainContextFor(tooltip, panel) {
  const sentence = panel.dataset.sentence || '';
  const context = tooltip._explainContext;
  return context?.sentence === sentence ? context : { sentence, readings: [], word: '' };
}

/** Wire "Explain" for a freshly rendered tooltip: toggle a shown explanation, or ask for one. */
function bindSentenceExplain(tooltip, button) {
  const panel = tooltip.querySelector('.tsukeru-explain');
  const notice = panel?.querySelector('.tsukeru-explain-notice');
  const result = panel?.querySelector('.tsukeru-explain-result');
  if (!panel || !notice || !result) return;
  const sentence = panel.dataset.sentence || '';
  const language = TsukeruI18n.language();
  const key = `${language}\n${sentence}`;
  const wordElement = tooltip._activeRuby || null;
  const open = (target, toggle, explanation, left = null) => {
    const { readings } = explainContextFor(tooltip, target);
    showExplainSentence(tooltip, target, true);
    renderTooltipExplanation(target.querySelector('.tsukeru-explain-result'), explanation, language, { sentence, readings, left });
    toggle.setAttribute('aria-expanded', 'true');
  };
  if (shownExplanations.has(key)) open(panel, button, shownExplanations.get(key));

  button.onclick = async (event) => {
    event.stopPropagation();
    if (!event.isTrusted || button.disabled) return;
    notice.classList.add('tsukeru-hidden');
    if (!result.classList.contains('tsukeru-hidden')) {
      result.classList.add('tsukeru-hidden');
      showExplainSentence(tooltip, panel, false);
      button.setAttribute('aria-expanded', 'false');
      return;
    }
    if (result.childElementCount) {
      result.classList.remove('tsukeru-hidden');
      showExplainSentence(tooltip, panel, true);
      button.setAttribute('aria-expanded', 'true');
      return;
    }
    const refuse = (code) => showRefusal(TsukeruUiMessages.explainMessage(code, t), code, 'extension_explain');
    // Without an account token nothing is sent, so the notice is not shown either.
    const token = await askBackground({ action: 'hasSupporterToken' });
    if (token?.success && token.account !== true) {
      refuse('account_required');
      return;
    }
    // The notice says this sentence will be sent, so it is there to see first.
    if (panel.isConnected) showExplainSentence(tooltip, panel, true);
    if (!(await noticeSeen(EXPLAIN_NOTICE_KEY))) {
      await confirmNotice(notice, EXPLAIN_NOTICE_KEY, t(
        'content_explain_notice',
        undefined,
        'This sentence will be sent to OpenAI to write the explanation, and OpenAI may use it to improve its models.'
      ));
    }
    button.disabled = true;
    const label = button.querySelector('.tsukeru-explain-label') || button;
    const idle = label.textContent;
    label.textContent = t('content_explain_working', undefined, 'Explaining…');
    const response = await askBackground({ action: 'explainSentence', text: sentence, language });
    button.disabled = false;
    label.textContent = idle;
    if (!response?.success || !response.explanation) {
      if (panel.isConnected) showExplainSentence(tooltip, panel, false);
      refuse(response?.error);
      return;
    }
    // Explanations are kept with the word, as on the website.
    if (wordElement) keepExplanation(wordElement, sentence, response.explanation, language);
    shownExplanations.delete(key);
    shownExplanations.set(key, response.explanation);
    while (shownExplanations.size > MAX_SHOWN_EXPLANATIONS) shownExplanations.delete(shownExplanations.keys().next().value);
    if (panel.isConnected) {
      open(panel, button, response.explanation, response.left);
      return;
    }
    // The tooltip re-rendered while waiting: show it in the panel that replaced this one.
    const live = [...(dictionaryTooltip?.querySelectorAll('.tsukeru-explain') || [])]
      .find((candidate) => candidate.dataset.sentence === sentence);
    const toggle = dictionaryTooltip?.querySelector('.tsukeru-explain-btn');
    if (live && toggle) open(live, toggle, response.explanation, response.left);
  };
}

function fallbackTTS(text, buttonElement) {
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'ja-JP';
    utterance.rate = 0.9;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;
    utterance.onend = () => { if (buttonElement) buttonElement.classList.remove('speaking'); };
    utterance.onerror = () => { if (buttonElement) buttonElement.classList.remove('speaking'); };
    window.speechSynthesis.speak(utterance);
  } else {
    if (buttonElement) buttonElement.classList.remove('speaking');
  }
}

function renderTooltipPanelLoading() {
  return `<div class="tooltip-loading tooltip-loading-inline tsukeru-async-loading" role="status" aria-live="polite"><span class="tooltip-loading-spinner tsukeru-loader" aria-hidden="true"></span><span>${escapeHtml(t('content_loading_kanji', undefined, 'Loading kanji...'))}</span></div>`;
}

function formatTooltipKanjiGrade(grade) {
  const value = Number.parseInt(grade, 10);
  if (value >= 1 && value <= 6) return t('content_kanji_grade', [String(value)], `Grade ${value}`);
  if (value === 7) return t('content_kanji_junior_high', undefined, 'Junior high');
  return '';
}

/** Kanji tab content, matching the website's renderKanjiPanel. */
function renderKanjiPanelHtml(data) {
  const characters = (Array.isArray(data?.characters) ? data.characters : [])
    .filter((item) => item && typeof item.character === 'string' && item.character);
  const chips = characters.length > 1 ? `
      <div class="tsukeru-kanji-chips">${characters.map((item, index) => `
          <button type="button" class="tsukeru-kanji-chip" data-kanji-index="${index}" aria-pressed="${index === 0}" lang="ja">${escapeHtml(item.character)}</button>`).join('')}
      </div>` : '';
  const details = characters.map((item, index) => {
    const level = Number(item.jlpt_level) || 0;
    const strokes = Number.parseInt(item.stroke_count, 10);
    const facts = [
      level >= 1 && level <= 5 ? `N${level}` : '',
      formatTooltipKanjiGrade(item.grade),
      strokes > 0 ? t('content_kanji_strokes', [String(strokes)], `${strokes} strokes`) : '',
    ].filter(Boolean);
    const onReadings = Array.isArray(item.on_readings) ? item.on_readings.slice(0, 4).join('、') : '';
    const kunReadings = Array.isArray(item.kun_readings) ? item.kun_readings.slice(0, 4).join('、') : '';
    const meanings = Array.isArray(item.meanings) ? item.meanings.slice(0, 4).join('; ') : '';
    const examples = (Array.isArray(item.examples) ? item.examples : [])
      .filter((example) => example && example.word)
      .slice(0, 3);
    return `
      <section class="tsukeru-kanji-detail${index === 0 ? '' : ' tsukeru-hidden'}" data-kanji-index="${index}">
          <div class="tsukeru-kanji-main">
              <div class="tsukeru-kanji-figure"><span class="tsukeru-kanji-glyph" lang="ja">${escapeHtml(item.character)}</span></div>
              <div class="tsukeru-kanji-facts">
                  ${facts.length ? `<div class="tsukeru-kanji-meta">${escapeHtml(facts.join(' · '))}</div>` : ''}
                  ${onReadings ? `<div class="tsukeru-kanji-reading" lang="ja"><span class="tsukeru-on-label">音</span> ${escapeHtml(onReadings)}</div>` : ''}
                  ${kunReadings ? `<div class="tsukeru-kanji-reading" lang="ja"><span class="tsukeru-kun-label">訓</span> ${escapeHtml(kunReadings)}</div>` : ''}
                  ${meanings ? `<div class="tsukeru-kanji-meaning" lang="en">${escapeHtml(meanings)}</div>` : ''}
              </div>
          </div>
          ${examples.length ? `
          <ul class="tsukeru-kanji-examples">${examples.map((example) => `
              <li><span class="tsukeru-kanji-example-word" lang="ja">${escapeHtml(example.word)}</span>${example.reading ? ` <span class="tsukeru-kanji-example-reading" lang="ja">${escapeHtml(example.reading)}</span>` : ''}${example.meaning ? ` <span class="tsukeru-kanji-example-meaning" lang="en">${escapeHtml(example.meaning)}</span>` : ''}</li>`).join('')}
          </ul>` : ''}
      </section>`;
  }).join('');
  const attribution = characters.some((item) => tooltipStrokePaths(item).length > 0)
    ? `
      <div class="tsukeru-stroke-attribution">${escapeHtml(t('content_stroke_order_data', undefined, 'Stroke order data:'))} <a href="${KANJIVG_URL}" target="_blank" rel="noopener noreferrer">KanjiVG</a> (CC BY-SA 3.0)</div>`
    : '';
  return chips + details + attribution;
}

// KanjiVG stroke paths from the website's kanji-breakdown: 109×109 canvas, stroke order.
const STROKE_PATH_RE = /^[MmCcSsLlHhVvZzQqTt0-9.,\- ]{1,4000}$/;
const STROKE_START_RE = /^M\s*(-?[\d.]+)[\s,]*(-?[\d.]+)/;
const SVG_NS = 'http://www.w3.org/2000/svg';
const KANJIVG_URL = 'https://kanjivg.tagaini.net';

function tooltipStrokePaths(item) {
  const strokes = Array.isArray(item?.strokes) ? item.strokes : [];
  if (strokes.length === 0 || strokes.length > 64) return [];
  return strokes.every((path) => typeof path === 'string' && STROKE_PATH_RE.test(path)) ? strokes : [];
}

function createSvgElement(name, attributes = {}) {
  const element = document.createElementNS(SVG_NS, name);
  Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, String(value)));
  return element;
}

function tooltipPrefersReducedMotion() {
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
}

/** Same diagram and controls as the website's mountStrokeDiagrams, built with DOM APIs. */
function buildStrokeDiagram(item) {
  const paths = tooltipStrokePaths(item);
  const svg = createSvgElement('svg', {
    class: 'tsukeru-stroke-svg',
    viewBox: '0 0 109 109',
    role: 'img',
    'aria-label': t('content_stroke_order_of', [item.character], `Stroke order of ${item.character}`),
  });
  svg.append(
    createSvgElement('line', { class: 'tsukeru-stroke-grid', x1: 54.5, y1: 0, x2: 54.5, y2: 109 }),
    createSvgElement('line', { class: 'tsukeru-stroke-grid', x1: 0, y1: 54.5, x2: 109, y2: 54.5 }),
  );
  const strokes = paths.map((d) => {
    const path = createSvgElement('path', { class: 'tsukeru-stroke', d });
    svg.append(path);
    return path;
  });
  const number = createSvgElement('text', { class: 'tsukeru-stroke-number' });
  svg.append(number);

  const controls = document.createElement('div');
  controls.className = 'tsukeru-stroke-controls';
  const play = document.createElement('button');
  play.type = 'button';
  play.className = 'tsukeru-stroke-btn';
  const step = document.createElement('button');
  step.type = 'button';
  step.className = 'tsukeru-stroke-btn';
  const nextLabel = t('content_next_stroke', undefined, 'Next stroke');
  step.setAttribute('aria-label', nextLabel);
  step.title = nextLabel;
  step.textContent = '→';
  const counter = document.createElement('span');
  counter.className = 'tsukeru-stroke-counter';
  controls.append(play, step, counter);

  let shown = strokes.length;
  let timer = null;

  const draw = (current) => {
    strokes.forEach((path, index) => {
      path.classList.toggle('tsukeru-stroke-drawn', index < shown);
      path.classList.toggle('tsukeru-stroke-current', index === current);
    });
    const start = current >= 0 ? STROKE_START_RE.exec(paths[current]) : null;
    number.textContent = start ? String(current + 1) : '';
    if (start) {
      number.setAttribute('x', String(Math.max(4, Number(start[1]) - 7)));
      number.setAttribute('y', String(Math.max(9, Number(start[2]) - 3)));
    }
    counter.textContent = `${shown} / ${strokes.length}`;
  };
  const setPlaying = (playing) => {
    play.textContent = playing ? '❚❚' : '▶';
    const label = playing
      ? t('content_pause_strokes', undefined, 'Pause')
      : t('content_play_strokes', undefined, 'Play stroke order');
    play.setAttribute('aria-label', label);
    play.title = label;
  };
  const stop = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    setPlaying(false);
  };
  const clearDashes = () => strokes.forEach((path) => {
    path.style.strokeDasharray = '';
    path.style.strokeDashoffset = '';
  });
  const animateStroke = (path) => {
    if (tooltipPrefersReducedMotion() || typeof path.getTotalLength !== 'function') return;
    const length = path.getTotalLength();
    path.style.transition = 'none';
    path.style.strokeDasharray = String(length);
    path.style.strokeDashoffset = String(length);
    path.getBoundingClientRect();
    path.style.transition = '';
    path.style.strokeDashoffset = '0';
  };
  const playNext = () => {
    if (!svg.isConnected || shown >= strokes.length) {
      stop();
      draw(-1);
      return;
    }
    shown += 1;
    draw(shown - 1);
    animateStroke(strokes[shown - 1]);
    timer = setTimeout(playNext, tooltipPrefersReducedMotion() ? 350 : 650);
  };

  play.addEventListener('click', (event) => {
    event.stopPropagation();
    if (timer !== null) {
      stop();
      return;
    }
    clearDashes();
    shown = 0;
    setPlaying(true);
    playNext();
  });
  step.addEventListener('click', (event) => {
    event.stopPropagation();
    stop();
    clearDashes();
    shown = shown >= strokes.length ? 1 : shown + 1;
    draw(shown - 1);
  });

  setPlaying(false);
  draw(-1);
  return { svg, controls };
}

function mountStrokeDiagrams(panel, data) {
  const characters = (Array.isArray(data?.characters) ? data.characters : [])
    .filter((item) => item && typeof item.character === 'string' && item.character);
  panel.querySelectorAll('.tsukeru-kanji-detail').forEach((detail) => {
    const item = characters[Number(detail.dataset.kanjiIndex)];
    const figure = detail.querySelector('.tsukeru-kanji-figure');
    if (!item || !figure || tooltipStrokePaths(item).length === 0) return;
    const { svg, controls } = buildStrokeDiagram(item);
    figure.replaceChildren(svg, controls);
  });
}

function bindKanjiChips(tooltip, panel) {
  panel.querySelectorAll('.tsukeru-kanji-chip').forEach((chip) => {
    chip.onclick = (event) => {
      event.stopPropagation();
      const index = chip.dataset.kanjiIndex;
      panel.querySelectorAll('.tsukeru-kanji-chip').forEach((other) => {
        other.setAttribute('aria-pressed', String(other === chip));
      });
      panel.querySelectorAll('.tsukeru-kanji-detail').forEach((detail) => {
        detail.classList.toggle('tsukeru-hidden', detail.dataset.kanjiIndex !== index);
      });
      requestAnimationFrame(() => positionTooltip(tooltip._activeRuby, tooltip));
    };
  });
}

function setKanjiPanelContent(tooltip, panel, state, html) {
  if (!panel || !panel.isConnected) return;
  panel.dataset.state = state;
  panel.innerHTML = html;
  if (state === 'loaded') bindKanjiChips(tooltip, panel);
  requestAnimationFrame(() => positionTooltip(tooltip._activeRuby, tooltip));
}

async function loadKanjiBreakdown(word) {
  const tooltip = ensureDictionaryTooltip();
  const panel = document.getElementById('tsukeru-kanji-container');
  const coordinator = tooltip._asyncCoordinator;
  if (!panel || !coordinator || !word) return;
  setKanjiPanelContent(tooltip, panel, 'loading', renderTooltipPanelLoading());
  const requestVersion = tooltip._lookupVersion;
  const unavailableHtml = `<div class="tsukeru-async-unavailable">${escapeHtml(t('content_kanji_unavailable', undefined, 'Kanji details are not available right now.'))}</div>`;
  return coordinator.open('kanji', async () => {
    const response = await chrome.runtime.sendMessage({ action: 'fetchKanjiBreakdown', word });
    if (!response?.success) {
      throw createRuntimeResponseError(response, 'Kanji breakdown lookup failed');
    }
    return response?.success && Array.isArray(response.data?.characters) && response.data.characters.length
      ? response.data
      : null;
  }, {
    onSuccess: (data) => {
      if (!isCurrentTooltipLookup(tooltip, requestVersion, word)) return;
      if (!data) {
        setKanjiPanelContent(tooltip, panel, 'empty', unavailableHtml);
        return;
      }
      setKanjiPanelContent(tooltip, panel, 'loaded', renderKanjiPanelHtml(data));
      mountStrokeDiagrams(panel, data);
    },
    onError: (error) => {
      if (!isCurrentTooltipLookup(tooltip, requestVersion, word)) return;
      console.warn('Tsukeru: kanji enrichment failed', error);
      if (error?.rateLimitType || error?.errorCode === 'service_unavailable') {
        showRateLimitToast(error.errorCode === 'service_unavailable' ? 'service_unavailable' : (error.rateLimitType || 'service_unavailable'), error.retryAfter, error.retryAt, 'dictionary');
      }
      setKanjiPanelContent(tooltip, panel, 'error', unavailableHtml);
    }
  });
}

// ── Report modal (in-page) ────────────────────────────────────────────────────

// Content-script lexical state is inaccessible to the page's scripts.
let pendingReadingReport = null;

function ensureContentReportModal() {
  let modal = document.getElementById('tsukeru-content-report-modal');
  if (modal) {
    applyTsukeruUiTheme(modal);
    // Fullscreen may have started since it was attached.
    mountTooltipSurface(modal, 'body');
    return modal;
  }

  modal = document.createElement('div');
  modal.id = 'tsukeru-content-report-modal';
  modal.className = 'tsukeru-content-report-modal hidden';
  applyTsukeruUiTheme(modal);

  modal.innerHTML = `
    <div class="tsukeru-crm-content">
      <div class="tsukeru-crm-header">
        <span>${escapeHtml(t('content_report_title', undefined, 'Report an incorrect reading'))}</span>
        <button type="button" id="tsukeru-crm-close" aria-label="${escapeHtml(t('content_close', undefined, 'Close'))}">&times;</button>
      </div>
      <div class="tsukeru-crm-body">
        <div id="tsukeru-crm-error" class="tsukeru-crm-msg tsukeru-crm-error hidden"></div>
        <div id="tsukeru-crm-success" class="tsukeru-crm-msg tsukeru-crm-success hidden"></div>
        <label class="tsukeru-crm-label">${escapeHtml(t('content_report_label_word', undefined, 'Word:'))}</label>
        <input type="text" id="tsukeru-crm-word" lang="ja" class="tsukeru-crm-input" readonly>
        <label class="tsukeru-crm-label">${escapeHtml(t('content_report_label_wrong_reading', undefined, 'Incorrect reading:'))}</label>
        <input type="text" id="tsukeru-crm-reading" lang="ja" class="tsukeru-crm-input" readonly>
        <label class="tsukeru-crm-label">${escapeHtml(t('content_report_label_context', undefined, 'Context:'))}</label>
        <textarea id="tsukeru-crm-context" lang="ja" class="tsukeru-crm-textarea" rows="2" readonly></textarea>
        <label class="tsukeru-crm-label">${escapeHtml(t('content_report_label_correction_optional', undefined, 'Correct reading (optional):'))}</label>
        <input type="text" id="tsukeru-crm-correct" lang="ja" class="tsukeru-crm-input">
        <button type="button" id="tsukeru-crm-submit" class="tsukeru-crm-submit">${escapeHtml(t('content_report_submit', undefined, 'Submit Report'))}</button>
      </div>
    </div>
  `;

  mountTooltipSurface(modal, 'body');

  document.getElementById('tsukeru-crm-close').onclick = () => {
    pendingReadingReport = null;
    modal.classList.add('hidden');
  };

  document.getElementById('tsukeru-crm-submit').onclick = (event) => {
    if (!event.isTrusted || !pendingReadingReport) return;
    const { word, reading, context } = pendingReadingReport;
    const correction = document.getElementById('tsukeru-crm-correct').value.trim();
    const errorDiv = document.getElementById('tsukeru-crm-error');
    const successDiv = document.getElementById('tsukeru-crm-success');
    const submitBtn = document.getElementById('tsukeru-crm-submit');

    errorDiv.classList.add('hidden');
    successDiv.classList.add('hidden');
    submitBtn.disabled = true;
    submitBtn.textContent = t('content_report_submitting', undefined, 'Submitting...');

    chrome.runtime.sendMessage({
      action: 'reportReadingError',
      payload: {
        word,
        reading,
        context_sentence: context,
        correct_reading: correction || null,
        consent_given: !!context
      }
    }, (response) => {
      submitBtn.disabled = false;
      submitBtn.textContent = t('content_report_submit', undefined, 'Submit Report');
      if (response && response.success) {
        successDiv.textContent = t('content_report_success', undefined, 'Thanks for your report!');
        successDiv.classList.remove('hidden');
        setTimeout(() => modal.classList.add('hidden'), 2000);
      } else {
        const failure = chrome.runtime.lastError ? {} : response;
        const msg = TsukeruUiMessages.errorMessage(failure, 'report', t);
        errorDiv.textContent = msg;
        errorDiv.classList.remove('hidden');
      }
    });
  };

  return modal;
}

// ── Sentence context extraction ───────────────────────────────────────────────

function extractSentenceContext(element) {
  // A saved word has no text around it, only its sentence.
  if (element.tsukeruSaved) return escapeHtml(element.tsukeruSaved.context.sentence);
  // A caption word's sentence is its caption line.
  const captionLine = element.closest('.tsukeru-caption-cue, .tsukeru-transcript-line-text, .caption-window, .jw-text-track-cue, .vjs-text-track-cue, .plyr__caption, .art-subtitle, .dplayer-subtitle');
  let container = captionLine || element.closest('p, article, section, blockquote');
  if (!captionLine && (!container || container.textContent.trim().length < 20)) {
    // The complete analysis wrapper may itself be a span. Start from its
    // parent so the fallback includes surrounding sentence context.
    container = element.parentElement?.closest('div, li, td, span');
  }
  if (!container) container = element.parentElement;
  // HTML, like every other answer here.
  if (!container) return escapeHtml(getPlainTextWithoutReadings(element));

  const markerAttr = 'data-tsukeru-target';
  const hadMarker = element.hasAttribute(markerAttr);
  element.setAttribute(markerAttr, '1');

  const clone = container.cloneNode(true);

  if (!hadMarker) {
    element.removeAttribute(markerAttr);
  }

  // cleanHTML and buildCenteredSnippet are defined in content-dom.js
  const cleanedHTML = cleanHTML(clone);

  const centered = buildCenteredSnippet(cleanedHTML, markerAttr, 40, 80);
  if (centered) return centered;

  if (cleanedHTML.length > 1000) {
    let cutPoint = cleanedHTML.lastIndexOf('。', 1000);
    if (cutPoint === -1 || cutPoint < 300) {
      cutPoint = cleanedHTML.lastIndexOf('、', 1000);
    }
    if (cutPoint === -1 || cutPoint < 300) {
      cutPoint = 1000;
    }
    return cleanedHTML.substring(0, cutPoint + 1) + (cutPoint < cleanedHTML.length - 1 ? '...' : '');
  }

  return cleanedHTML;
}

// ── My Words: checked words, Learning / Known, Study mode ─────────────────────
// Word rules come from word-rules.js (globalThis.TsukeruWords). The background
// store is the only writer; this file sends it requests and follows storage
// changes to mark words on the page.

function wordRules() {
  return globalThis.TsukeruWords || null;
}

function wordIdentityOf(element) {
  if (element?.tsukeruSaved) return element.tsukeruSaved.identity;
  const rules = wordRules();
  return rules && element ? rules.identityForWordInfo(getAnalysisWordData(element)) : null;
}

/**
 * The plain sentence around a word and the readings Tsukeru gave the words
 * in it, as [start, length, reading, word id] spans (as on EZFurigana);
 * `shown` are the readings in the page's own kana or romaji, for display.
 */
function wordSentenceWithReadings(element, word) {
  if (element?.tsukeruSaved) return element.tsukeruSaved.context;
  try {
    const around = blockTextAround(element);
    const found = around
      ? wordRules()?.sentenceWithReadingsAt(around.text, around.start, around.end, word, around.words)
      : null;
    const sentence = found?.sentence
      || wordRules()?.fitSentence(getPlainTextFromHtml(extractSentenceContext(element)), word) || '';
    // A "sentence" that is only the word adds nothing: no Play sentence, Explain or saved sentence.
    if (!sentence || wordRules()?.isWordOnlySentence(sentence, word, getAnalysisWordData(element).word)) {
      return { sentence: '', readings: [], shown: [] };
    }
    return found?.sentence ? found : { sentence, readings: [], shown: [] };
  } catch (_) {
    return { sentence: '', readings: [], shown: [] };
  }
}

const KANA_READING_RE = /^[ぁ-ゖァ-ヺー]+$/;

function isKanaReading(value) {
  return KANA_READING_RE.test(String(value || ''));
}

/**
 * A page word's reading in hiragana, as in hiragana furigana, or ''. A romaji
 * reading has no kana form on the page, except an uninflected word's, which is
 * its lookup reading.
 */
function sentenceKanaReading(info) {
  const shown = kata2hira(String(info.surfaceReading || '').trim());
  if (isKanaReading(shown)) return shown;
  const lookup = String(info.lookupReading || '').trim();
  return info.surface && info.surface === info.dictForm && isKanaReading(lookup) ? lookup : '';
}

/** A page word's readings (`reading` in hiragana, `shown` as on the page) and identity for its sentence span, or null for words without one. */
function sentenceWordOf(node) {
  if (!isAnalysisWordElement(node) || resolveAnalysisWordElement(node) !== node) return null;
  const info = getAnalysisWordData(node);
  const reading = sentenceKanaReading(info);
  const shown = String(info.surfaceReading || '').trim() || reading;
  if (!shown) return null;
  return {
    reading,
    shown,
    surface: info.surface || '',
    id: wordRules()?.identityForWordInfo(info)?.id || '',
    // A later part of a word split across inline tags (content-dom.js).
    continued: node.getAttribute?.('data-tsukeru-continued') === '1',
  };
}

// Elements that start a new line of text; their edges and <br> end a sentence.
const SENTENCE_BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'CAPTION', 'DD', 'DETAILS', 'DIV', 'DL', 'DT',
  'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE',
  'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);
const SENTENCE_SKIP_TAGS = new Set(['RT', 'RP', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'BUTTON']);
const SENTENCE_SCAN_LIMIT = 20000;

/**
 * The text of `container` without readings, with a line break at every nested
 * block and <br>, where `element` sits in it (-1 without one), and where each
 * page word with a reading sits in it (`words`, in order). Stops after
 * SENTENCE_SCAN_LIMIT characters.
 */
function textWithWords(container, element = null) {
  let text = '';
  let start = -1;
  let end = -1;
  const words = [];
  const visit = (node) => {
    if (text.length > SENTENCE_SCAN_LIMIT) return;
    if (node.nodeType === 3) {
      text += node.nodeValue || '';
      return;
    }
    if (node.nodeType !== 1 || SENTENCE_SKIP_TAGS.has(node.tagName)) return;
    if (node.getAttribute?.('data-tsukeru-reading-only') === 'true') return;
    const block = node !== container && SENTENCE_BLOCK_TAGS.has(node.tagName);
    if (block || node.tagName === 'BR') text += '\n';
    if (node === element) start = text.length;
    const unit = sentenceWordOf(node);
    const from = text.length;
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
    if (unit && text.length > from) {
      const last = words[words.length - 1];
      if (unit.continued && last && last.to === from) last.to = text.length;
      else words.push({ from, to: text.length, reading: unit.reading, shown: unit.shown || unit.reading, surface: unit.surface || '', id: unit.id });
    }
    if (node === element) end = text.length;
    if (block) text += '\n';
  };
  visit(container);
  return { text, start, end, words };
}

/**
 * `textWithWords` of the word's nearest block. Bounded: a word further than
 * SENTENCE_SCAN_LIMIT characters into its block gives null.
 */
function blockTextAround(element) {
  if (!element?.parentElement) return null;
  let container = element.parentElement;
  // A line in the Lines panel ends at its text: the time beside it is not part of the sentence.
  while (container && !SENTENCE_BLOCK_TAGS.has(container.tagName) && !container.matches?.(TRANSCRIPT_TEXT_SELECTOR)) container = container.parentElement;
  const around = textWithWords(container || element.parentElement, element);
  return around.start >= 0 && around.end >= around.start ? around : null;
}

/** The whole words in `container` as {surface, shown} for `shownReadings`; a word only partly there is left out. */
function wholeWordsIn(container) {
  const plain = (value) => String(value || '').normalize('NFC').replace(/\s+/g, ' ').trim();
  const { text, words } = textWithWords(container);
  return words.map((word) => ({ surface: plain(text.slice(word.from, word.to)), full: plain(word.surface), shown: word.shown }))
    .filter((word) => word.surface && (!word.full || word.full === word.surface))
    .map(({ surface, shown }) => ({ surface, shown }));
}

function noteLocalWordState(record) {
  if (!record?.id) return;
  if (record.state) wordStates.set(record.id, record.state);
  else wordStates.delete(record.id);
  scheduleWordStateRefresh();
}

/**
 * Record that the reader checked a word on this page (dictionary lookup or
 * Study reveal). A new word starts learning, unless the background holds it
 * (`held` says why); a known word stays known. A lookup passes its pending
 * `definition`, so that a word without an entry is not added; a failed lookup
 * says nothing about the word.
 * Resolves to {id, word, reading, state}, or null for words that are not tracked.
 */
async function captureCheckedWord(element, wordInfo, source, definition = null) {
  // The vocabulary estimate counts the lookup and the text read around it.
  globalThis.TsukeruPageVocab?.noteLookup(element);
  const identity = wordIdentityOf(element);
  if (!identity || !chrome.runtime?.id) return null;
  const countCheck = !countedWordIds.has(identity.id);
  countedWordIds.add(identity.id);
  const context = wordSentenceWithReadings(element, wordInfo?.surface || identity.word);
  const entry = !hasNoEntry(await Promise.resolve(definition).catch(() => null));
  try {
    const response = await chrome.runtime.sendMessage({
      action: 'wordsCapture',
      word: identity.word,
      reading: identity.reading,
      sentence: context.sentence,
      readings: context.readings,
      level: wordInfo?.jlpt || '',
      // With the level, tells the background whether the word is easy for the reader or on no word list.
      band: wordInfo?.band || '',
      entry,
      pos: wordInfo?.pos || '',
      countCheck,
      source,
    });
    const record = response?.success ? response.record : null;
    if (record) noteLocalWordState(record);
    return record;
  } catch (error) {
    console.warn('Tsukeru: could not record the checked word', error?.message);
    return null;
  }
}

async function setCheckedWordState(record, state, element) {
  const context = element ? wordSentenceWithReadings(element, record.word) : { sentence: '', readings: [] };
  try {
    const response = await chrome.runtime.sendMessage({
      action: 'wordsSetState',
      word: record.word,
      reading: record.reading,
      state,
      sentence: context.sentence,
      readings: context.readings,
    });
    const updated = response?.success ? response.record : null;
    if (updated) noteLocalWordState(updated);
    return updated;
  } catch (error) {
    console.warn('Tsukeru: could not change the word state', error?.message);
    return null;
  }
}

/** Keep the first definition the reader saw with the word, for My Words exports. */
async function rememberWordDefinition(recordPromise, data) {
  const record = await recordPromise;
  if (!record) return;
  const normalized = normalizeDefinitionData(data);
  const definition = (normalized?.senses || [])
    .slice(0, 2)
    .map((sense) => (sense.glosses || []).join('; '))
    .filter(Boolean)
    .join('; ');
  if (!definition) return;
  chrome.runtime.sendMessage({
    action: 'wordsSetDefinition',
    word: record.word,
    reading: record.reading,
    definition,
  }).catch(() => {});
}

async function setCheckedWordReviewFirst(record, on, element) {
  const context = element ? wordSentenceWithReadings(element, record.word) : { sentence: '', readings: [] };
  try {
    const response = await chrome.runtime.sendMessage({
      action: 'wordsSetReviewFirst',
      word: record.word,
      reading: record.reading,
      on,
      sentence: context.sentence,
      readings: context.readings,
    });
    const updated = response?.success ? response.record : null;
    if (updated) noteLocalWordState(updated);
    return { record: updated, full: response?.full === true };
  } catch (error) {
    console.warn('Tsukeru: could not change Review first', error?.message);
    return { record: null, full: false };
  }
}

/**
 * "Add to Anki": the word with this sentence. Sent at once when Anki desktop
 * is on (with a picture for a caption word, where the site allows it), else it
 * waits with My Words' new cards. Resolves to `{ ok, message }`.
 */
async function addWordToAnki(record, element) {
  const context = element ? wordSentenceWithReadings(element, record.word) : { sentence: '', readings: [] };
  // The picture shows the line on screen, so another line from the Lines panel goes without one.
  const caption = Boolean(element?.closest?.(CAPTION_LOOKUP_SELECTOR)) && !element.closest('.tsukeru-transcript-line:not([aria-current="true"])');
  const response = await askBackground({
    action: 'ankiAdd',
    word: record.word,
    reading: record.reading,
    sentence: context.sentence,
    readings: context.readings,
    ...(caption && { picture: captionPicture() }),
  });
  if (response?.success && response.sent) return { ok: true, message: t('anki_sent_now', undefined, 'Sent to Anki.') };
  if (response?.success && response.connected === false) {
    return { ok: true, message: t('anki_added_guest', undefined, 'Added to My Words. Sign in free to send it to Anki.') };
  }
  if (response?.success) {
    return { ok: true, message: t('anki_added_waiting', [String(response.newCards ?? 1)], `Ready in My Words: ${response.newCards ?? 1} new cards.`) };
  }
  return { ok: response?.error === 'anki_closed', message: ankiErrorMessage(response?.error) };
}

/** Why a card was not sent; the word itself is in My Words either way. */
function ankiErrorMessage(code) {
  switch (code) {
    case 'anki_closed': return t('anki_error_closed', undefined, 'Open Anki on this computer, then send your new cards from My Words.');
    case 'card_limit': return t('anki_error_limit', undefined, "You've used this month's Anki cards.");
    case 'account_required': return t('anki_error_sign_in', undefined, 'Sign in free to send words to Anki.');
    case 'rate_limited': return t('anki_error_busy', undefined, 'Another deck is being sent. Try again in a moment.');
    default: return t('anki_error_failed', undefined, "That didn't reach Anki. Your words are still in My Words.");
  }
}

/** Why a clicked word was not added to Learning, for the note above the buttons. */
function heldText(record, isName = false) {
  if (!record.held) return '';
  if (record.held === 'noEntry' && isName) return t('content_held_name', undefined, 'Not added: this is a name.');
  switch (record.held) {
    case 'easy': return t('content_held_easy', undefined, 'Not added: you probably know this word.');
    case 'unlisted': return t('content_held_unlisted', undefined, "Not added: it isn't on our word lists.");
    case 'noEntry': return t('content_held_no_entry', undefined, 'Not added: it has no dictionary entry.');
    default: return '';
  }
}

/**
 * The Learning / Known switch and the "Review first" button in the popup's
 * footer, the same controls as the website popup. Tapping the selected state again hides the
 * word (neither is selected then, as for a word that was not added, where a
 * note above the buttons says why).
 * Review first puts the word in Learning and first in line; the switch follows.
 * A reader who sends cards straight to Anki desktop gets "Add to Anki" in its place: for anyone
 * else that would only repeat what the lookup did, since My Words sends its new words together.
 */
function renderTooltipProgress(tooltip, record, { ankiDirect = false } = {}) {
  tooltip.querySelectorAll('.tooltip-progress, .tooltip-progress-foot').forEach((node) => node.remove());
  if (!record) return;
  if (!tooltip.querySelector('.tsukeru-header-row')) return;
  const group = document.createElement('div');
  group.className = 'tooltip-progress';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', t('content_word_state_for', [record.word], `Status of ${record.word}`));
  const hideHint = t('content_state_tap_to_hide', undefined, 'Tap again to hide this word from My Words');
  const firstLabel = t('content_review_first', undefined, 'Review first');
  const first = document.createElement('button');
  first.type = 'button';
  first.className = 'tooltip-review-first';
  const status = document.createElement('span');
  status.className = 'tooltip-review-first-note';
  status.setAttribute('role', 'status');
  const options = [
    ['learning', t('content_state_learning', undefined, 'Learning')],
    ['known', t('content_state_known', undefined, 'Known')],
  ].map(([state, label]) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'tooltip-progress-option';
    option.dataset.state = state;
    option.textContent = label;
    return option;
  });
  const show = (shown) => {
    options.forEach((other) => {
      const pressed = other.dataset.state === shown.state;
      other.setAttribute('aria-pressed', pressed ? 'true' : 'false');
      if (pressed) other.title = hideHint;
      else other.removeAttribute('title');
    });
    const on = shown.state === 'learning' && Boolean(shown.priorityAt);
    first.setAttribute('aria-pressed', on ? 'true' : 'false');
    first.textContent = on ? `✓ ${firstLabel}` : firstLabel;
  };
  options.forEach((option) => {
    const { state } = option.dataset;
    option.addEventListener('click', async (event) => {
      event.stopPropagation();
      if (!event.isTrusted) return;
      const next = option.getAttribute('aria-pressed') === 'true' ? 'ignored' : state;
      const updated = await setCheckedWordState(record, next, tooltip._activeRuby);
      if (!updated) return;
      status.textContent = '';
      show(updated);
    });
  });
  first.addEventListener('click', async (event) => {
    event.stopPropagation();
    if (!event.isTrusted) return;
    const on = first.getAttribute('aria-pressed') !== 'true';
    const result = await setCheckedWordReviewFirst(record, on, tooltip._activeRuby);
    if (result.full) {
      const max = String(globalThis.TsukeruWords?.REVIEW_FIRST_MAX || 20);
      status.textContent = t('content_review_first_full', [max], `Review first is full (${max} words)`);
      return;
    }
    status.textContent = '';
    if (result.record) show(result.record);
  });
  const anki = document.createElement('button');
  anki.type = 'button';
  anki.className = 'tooltip-review-first tooltip-add-anki';
  anki.textContent = t('anki_add', undefined, 'Add to Anki');
  anki.addEventListener('click', async (event) => {
    if (!event.isTrusted) return;
    event.stopPropagation();
    anki.disabled = true;
    const added = await addWordToAnki(record, tooltip._activeRuby);
    if (added.ok) {
      anki.textContent = `✓ ${t('anki_added', undefined, 'Added')}`;
      show({ ...record, state: 'learning' });
    } else {
      anki.disabled = false;
    }
    status.textContent = added.message;
  });
  group.append(...options);
  // The reader may have marked the word since, before the popup was drawn again (a translation).
  const marked = wordStates.get(record.id);
  const current = marked && marked !== record.state ? { ...record, state: marked, held: '' } : record;
  show(current);
  status.textContent = heldText(current, tooltip._isName);
  // It is about Learning / Known on the left; the other notes are about the button on the right.
  if (status.textContent) status.className += ' is-held';
  // The note takes its own line above the buttons while it shows.
  const foot = document.createElement('div');
  foot.className = 'tooltip-progress-foot';
  foot.append(status, group, ankiDirect ? anki : first);
  tooltip.appendChild(foot);
}

/** Whether cards go straight to Anki desktop (turned on in My Words; bg-anki checks the permission when one is sent). */
async function ankiDirectOn() {
  try {
    return (await chrome.storage.local.get({ ankiDirect: false })).ankiDirect === true;
  } catch (_) {
    return false;
  }
}

async function bindTooltipProgress(tooltip, recordPromise, token) {
  const [record, ankiDirect] = await Promise.all([recordPromise, ankiDirectOn()]);
  if (tooltip._lookupVersion !== token || !tooltip.classList.contains('show')) return;
  renderTooltipProgress(tooltip, record, { ankiDirect });
  requestAnimationFrame(() => positionTooltip(tooltip._activeRuby, tooltip));
}

function isStudyModeOn() {
  return document.documentElement.getAttribute('data-tsukeru-study') === 'on';
}

function hasVisibleReading(element) {
  const reading = element.querySelector?.('rt');
  if (!reading) return false;
  try {
    return window.getComputedStyle(reading).display !== 'none';
  } catch (_) {
    return true;
  }
}

/**
 * Study mode: the first click on a word with a reading reveals it and counts
 * as a check; the next click opens the dictionary as usual.
 */
function handleStudyReveal(element, wordInfo) {
  if (!isStudyModeOn() || element.classList.contains('tsukeru-revealed') || !hasVisibleReading(element)) return false;
  element.classList.add('tsukeru-revealed');
  captureCheckedWord(element, wordInfo, 'study');
  return true;
}

function clearStudyReveals() {
  document.querySelectorAll('.tsukeru-revealed').forEach((element) => element.classList.remove('tsukeru-revealed'));
}

/** Study mode and hidden readings on known words; both come from settings. */
function applyWordDisplaySettings(settings = {}) {
  const root = document.documentElement;
  const study = settings.studyMode === true ? 'on' : 'off';
  if (root.getAttribute('data-tsukeru-study') !== study) clearStudyReveals();
  root.setAttribute('data-tsukeru-study', study);
  root.setAttribute('data-tsukeru-hide-known', settings.hideKnownFurigana === false ? 'off' : 'on');
}

function clearWordDisplaySettings() {
  clearStudyReveals();
  document.documentElement.removeAttribute('data-tsukeru-study');
  document.documentElement.removeAttribute('data-tsukeru-hide-known');
  notePageWordsChanged();
}

// While furigana is still being added, the popup re-lists the page once
// insertions pause, and at least this often while they continue.
const PAGE_WORDS_NOTICE_QUIET_MS = 1200;
const PAGE_WORDS_NOTICE_MAX_WAIT_MS = 5000;

/**
 * Tell an open popup that furigana was added or removed, so Words in this
 * text re-lists the page: once changes pause, not after every inserted batch.
 */
function notePageWordsChanged() {
  const now = Date.now();
  pageWordsChangedAt = now;
  if (pageWordsNoticeTimer) return;
  pageWordsNoticeStartedAt = now;
  const settle = () => {
    const current = Date.now();
    const quiet = current - pageWordsChangedAt;
    const waited = current - pageWordsNoticeStartedAt;
    if (quiet < PAGE_WORDS_NOTICE_QUIET_MS && waited < PAGE_WORDS_NOTICE_MAX_WAIT_MS) {
      pageWordsNoticeTimer = setTimeout(settle, Math.min(
        PAGE_WORDS_NOTICE_QUIET_MS - quiet,
        PAGE_WORDS_NOTICE_MAX_WAIT_MS - waited
      ));
      return;
    }
    pageWordsNoticeTimer = 0;
    // No listener when the popup is closed; that is expected.
    chrome.runtime.sendMessage({ action: 'pageWordsChanged' })?.catch?.(() => {});
  };
  pageWordsNoticeTimer = setTimeout(settle, PAGE_WORDS_NOTICE_QUIET_MS);
}

/** Mark learning and known words: known words lose their readings, learning words keep them. */
function applyWordStatesTo(root) {
  notePageWordsChanged();
  const whole = root === document;
  if (!root || (!wordStates.size && !(whole && wordStatesApplied))) return;
  if (whole) wordStatesApplied = wordStates.size > 0;
  getAnalysisWordElements(root).forEach((element) => {
    const identity = wordIdentityOf(element);
    const state = identity ? wordStates.get(identity.id) : undefined;
    element.classList.toggle('tsukeru-learning', state === 'learning');
    element.classList.toggle('tsukeru-known', state === 'known');
  });
}

function scheduleWordStateRefresh() {
  if (!isFuriganaActive || wordStateRefreshFrame) return;
  wordStateRefreshFrame = requestAnimationFrame(() => {
    wordStateRefreshFrame = 0;
    applyWordStatesTo(document);
  });
}

async function refreshWordStates() {
  try {
    const response = await chrome.runtime.sendMessage({ action: 'wordsGetStates' });
    if (response?.success && response.states && typeof response.states === 'object') {
      wordStates = new Map(Object.entries(response.states));
    }
  } catch (error) {
    console.warn('Tsukeru: could not read word states', error?.message);
  }
  applyWordStatesTo(document);
}

/** Follow word changes made anywhere (other tabs, the popup, EZFurigana sync). */
function noteWordStateChanges(changes) {
  let touched = false;
  Object.entries(changes || {}).forEach(([key, change]) => {
    if (!key.startsWith('w:')) return;
    let id;
    try {
      id = decodeURIComponent(key.slice(2));
    } catch (_) {
      return;
    }
    const state = change?.newValue?.state;
    if (state) wordStates.set(id, state);
    else wordStates.delete(id);
    touched = true;
  });
  if (touched) scheduleWordStateRefresh();
}


/** Ruby tokens are text syntax, never trusted markup. Invalid braces stay literal. */
function appendDictionaryRubyText(element, value) {
  const text = String(value || '');
  const fragment = document.createDocumentFragment();
  const parts = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== '{') continue;
    if (index > start) parts.push(text.slice(start, index));
    const tokenStart = index;
    let depth = 1;
    while (++index < text.length && depth > 0) {
      if (text[index] === '{') depth += 1;
      if (text[index] === '}') depth -= 1;
    }
    // index points just after the closing brace (or the end of invalid text).
    parts.push(text.slice(tokenStart, index));
    start = index;
    index -= 1;
  }
  if (start < text.length) parts.push(text.slice(start));
  for (const part of parts) {
    const match = /^\{([^{}|<>\r\n]+)\|([\u3041-\u3096\u30a1-\u30fa\u30fc]+)\}$/u.exec(part);
    if (!match) { fragment.append(document.createTextNode(part)); continue; }
    const ruby = document.createElement('ruby');
    ruby.lang = 'ja';
    const rt = document.createElement('rt');
    rt.textContent = match[2];
    ruby.append(document.createTextNode(match[1]), rt);
    fragment.append(ruby);
  }
  element.replaceChildren(fragment);
}

function isCurrentTranslation(state) {
  return state.tooltip._translationState === state
    && state.tooltip._lookupVersion === state.token
    && state.tooltip.dataset.word === state.wordInfo.word
    && state.tooltip.classList.contains('show')
    && TsukeruI18n.language() === state.locale;
}

/** New translations a guest or free account has left this week; Supporters never see a count. */
function translationsLeft(state) {
  return !state.supporter && Number.isInteger(state.remaining) && state.remaining >= 0 ? state.remaining : null;
}

function translationNote(text, upsell) {
  const note = document.createElement('div');
  note.className = 'tsukeru-translation-note';
  note.setAttribute('role', 'status');
  note.setAttribute('aria-live', 'polite');
  note.textContent = text;
  if (upsell) {
    noteTsukeruPrompt('extension_translation');
    const link = document.createElement('a');
    link.className = 'tsukeru-translation-upsell';
    const offer = planOffer('extension_translation');
    link.href = offer.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = offer.label;
    note.append(document.createTextNode(' '), link);
  }
  return note;
}

function translationsLeftLabel(count) {
  const left = document.createElement('span');
  left.className = 'tsukeru-translation-left';
  left.textContent = t('dictionary_translations_left', [String(count)], `${count} left this week`);
  return left;
}

/** AI translation / English, the same two-state look as Learning / Known. */
function translationSwitch(state) {
  const group = document.createElement('div');
  group.className = 'tsukeru-translation-switch';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', t('dictionary_ai_translation', undefined, 'AI translation'));
  let pressed = null;
  [
    [true, t('dictionary_ai_translation', undefined, 'AI translation')],
    [false, t('dictionary_english_option', undefined, 'English')],
  ].forEach(([translation, label]) => {
    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'tsukeru-translation-option';
    option.dataset.view = translation ? 'translation' : 'english';
    const on = translation === state.showingTranslation;
    option.setAttribute('aria-pressed', on ? 'true' : 'false');
    option.textContent = label;
    option.addEventListener('click', event => handleTranslationView(event, state, translation));
    if (on) pressed = option;
    group.append(option);
  });
  return { group, focus: pressed };
}

/** The controls sit at the top of the Meaning tab, above the first sense. */
function placeTranslationControls(tooltip, controls) {
  const panel = tooltip.querySelector('.tsukeru-tab-panel');
  if (panel) panel.prepend(controls);
  else tooltip.append(controls);
}

function drawTranslationControls(state) {
  if (!isCurrentTranslation(state)) return;
  const { tooltip } = state;
  const previous = tooltip.querySelector('.tsukeru-translation-controls');
  state.restoreFocus ||= previous?.contains?.(document.activeElement) || false;
  previous?.remove();
  const controls = document.createElement('div');
  controls.className = 'tsukeru-translation-controls';
  const left = translationsLeft(state);
  let focus = null;
  if (state.translated) {
    const view = translationSwitch(state);
    controls.append(view.group);
    focus = view.focus;
  } else if (left === 0) {
    // The week's free translations are used up: no button, just what Supporter adds.
    const text = state.supporterDaily
      ? t('dictionary_translation_supporter_daily', [String(state.supporterDaily)], `Supporters get ${state.supporterDaily} new translations a day.`)
      : TsukeruUiMessages.dictionaryTranslationMessage('plan_limit', t);
    controls.append(translationsLeftLabel(0), translationNote(text, true));
  } else if (!state.supporter && TsukeruUiMessages.dictionaryTranslationOffersSupporter(state.reason)) {
    controls.append(translationNote(TsukeruUiMessages.dictionaryTranslationMessage(state.reason, t), true));
  } else {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tsukeru-translation-button';
    button.disabled = state.busy;
    if (state.busy) button.setAttribute('aria-busy', 'true');
    button.textContent = state.checking ? t('content_loading', undefined, 'Loading...')
      : state.busy ? t('dictionary_translation_loading', undefined, 'Translating…')
        : t('dictionary_translate', undefined, 'View translation');
    button.addEventListener('click', event => handleTranslationClick(event, state));
    controls.append(button);
    if (left !== null && !state.busy) controls.append(translationsLeftLabel(left));
    if (state.reason) controls.append(translationNote(TsukeruUiMessages.dictionaryTranslationMessage(state.reason, t), false));
    if (!button.disabled) focus = button;
  }
  placeTranslationControls(tooltip, controls);
  if (state.restoreFocus && focus) { focus.focus?.({ preventScroll: true }); state.restoreFocus = false; }
  requestAnimationFrame(() => positionTooltip(tooltip._activeRuby, tooltip));
}

function drawTranslationEntry(state) {
  if (!isCurrentTranslation(state)) return;
  state.tooltip._asyncCoordinator?.reset(state.wordInfo.word);
  renderDefinitionTooltip(state.tooltip, state.wordInfo,
    state.showingTranslation ? state.translated : state.english);
  bindTooltipProgress(state.tooltip, state.recordPromise, state.token);
  drawTranslationControls(state);
}

async function requestTooltipTranslation(state, cacheOnly) {
  const reply = await new Promise(resolve => {
    try {
      chrome.runtime.sendMessage({
        action: 'lookupLocalizedDefinition', word: state.wordInfo.word,
        reading: state.wordInfo.lookupReading || '', readingType: state.wordInfo.lookupReadingType || '',
        uiLocale: state.locale, cacheOnly,
      }, response => {
        if (chrome.runtime.lastError || !response?.success) resolve(null);
        else resolve(response);
      });
    } catch (_) { resolve(null); }
  });
  if (!isCurrentTranslation(state)) return;
  const result = reply?.data || null;
  if (typeof reply?.supporter === 'boolean') state.supporter = reply.supporter;
  if (Number.isInteger(result?.remaining) && result.remaining >= 0) state.remaining = result.remaining;
  if (Number.isInteger(result?.supporter_daily) && result.supporter_daily > 0) state.supporterDaily = result.supporter_daily;
  state.busy = false;
  state.checking = false;
  if (result && ['je_localized_cache', 'je_localized_generated'].includes(result.source)
      && result.locale === ({ ja: 'ja', ko: 'ko', 'zh-CN': 'zh', 'zh-TW': 'zh-Hant', es: 'es', fr: 'fr', 'pt-BR': 'pt-BR', vi: 'vi' }[state.locale])
      && result.entry && typeof result.entry === 'object') {
    state.translated = result;
    state.showingTranslation = true;
    state.reason = '';
    drawTranslationEntry(state);
    return;
  }
  const reason = result?.reason || 'service_unavailable';
  // A disabled feature, missing route or failed passive check leaves the English tooltip unchanged.
  if (reason === 'disabled' || (cacheOnly && !result)) {
    state.tooltip.querySelector('.tsukeru-translation-controls')?.remove();
    return;
  }
  // Supporters get a new translation without asking, started by the click that opened the word.
  if (cacheOnly && reason === 'not_cached' && state.supporter && state.trusted) {
    state.busy = true;
    state.reason = '';
    drawTranslationControls(state);
    void requestTooltipTranslation(state, false);
    return;
  }
  // Notes explain a reader's own request; the passive cache check only offers the button.
  state.reason = cacheOnly ? '' : reason;
  drawTranslationControls(state);
}

function handleTranslationView(event, state, translation) {
  if (!event.isTrusted || !state.translated || !isCurrentTranslation(state)) return;
  event.stopPropagation();
  if (state.showingTranslation === translation) return;
  state.restoreFocus = true;
  state.showingTranslation = translation;
  drawTranslationEntry(state);
}

function handleTranslationClick(event, state) {
  if (!event.isTrusted || state.busy || !isCurrentTranslation(state)) return;
  event.stopPropagation();
  state.restoreFocus = true;
  state.busy = true;
  state.reason = '';
  drawTranslationControls(state);
  void requestTooltipTranslation(state, false);
}

/**
 * Localized tooltips start in English and look for a stored translation.
 * `trusted` is true when a reader's own click opened the word; only then may
 * a Supporter's popup start a new translation by itself.
 */
function startLocalizedTooltip(tooltip, wordInfo, english, recordPromise, token, { trusted = false } = {}) {
  const locale = TsukeruI18n.language();
  if (!['ja', 'ko', 'zh-CN', 'zh-TW', 'es', 'fr', 'pt-BR', 'vi'].includes(locale) || english?.source !== 'je_dict' || !english.entry) return;
  const state = { tooltip, wordInfo, english, recordPromise, token, locale, trusted: trusted === true,
    translated: null, showingTranslation: false, busy: true, checking: true, reason: '',
    supporter: false, remaining: null, supporterDaily: 0 };
  tooltip._translationState = state;
  // Controls appear only after the cache check shows translations are available.
  void requestTooltipTranslation(state, true);
}
