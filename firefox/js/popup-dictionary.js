/*
Module: popup-dictionary
Purpose: Open the pages' dictionary popup (content-tooltip.js) inside the extension popup for a saved word, as a sheet at the bottom of the window.

Inputs:
- A My Words record, the sentence shown with it, and the click that opened it.
- The page scripts the dictionary popup is made of, and content.css, from this extension.

Outputs:
- `openSavedWord(record, sentence, { trusted, onClose })`: resolves once the sheet is asked for; `onClose` runs when it closes.

Side Effects:
- Loads those scripts and the stylesheet into the extension popup on the first call only, with the shared variables content-main.js gives them on pages.
- Closes the sheet on Escape and on a click outside it; that click does nothing else, unless it opens another saved word.

Failure Modes:
- A script that does not load rejects the call, and the next call tries again.

Security Notes:
- Loads only this extension's own files by fixed path. The word and sentence are passed as data, never as markup.
*/
const SCRIPTS = ['content-ui.js', 'content-plus.js', 'content-dom.js', 'tooltip-async-state.js', 'content-tooltip.js'];
let loading = null;

function loadFile(tag, attributes) {
  return new Promise((resolve, reject) => {
    const element = document.createElement(tag);
    Object.assign(element, attributes);
    element.addEventListener('load', resolve);
    element.addEventListener('error', () => reject(new Error('Dictionary popup did not load')));
    document.head.appendChild(element);
  });
}

const openSheet = () => (globalThis.dictionaryTooltip?.classList.contains('show') ? globalThis.dictionaryTooltip : null);

/** Whether a saved word's dictionary entry covers the list. */
export function savedWordOpen() {
  return Boolean(openSheet());
}

function closeOnOutsideClick(event) {
  const sheet = openSheet();
  const target = event.target;
  if (!sheet || sheet.contains(target) || target.closest?.('#tsukeru-content-report-modal, .tsukeru-toast')) return;
  if (!target.closest?.('.word-ledger-open')) {
    event.preventDefault();
    event.stopPropagation();
  }
  globalThis.hideDefinitionTooltip();
}

function closeOnEscape(event) {
  if (event.key !== 'Escape' || !openSheet()) return;
  // The browser would close the whole extension popup.
  event.preventDefault();
  event.stopPropagation();
  globalThis.hideDefinitionTooltip();
}

async function load() {
  // content-main.js holds these on pages.
  Object.assign(globalThis, {
    isFuriganaActive: false,
    dictionaryTooltip: null,
    dictionaryEventsBound: false,
    definitionCache: new Map(),
    definitionPendingCache: new Map(),
    definitionCacheGeneration: 0,
    wordStates: new Map(),
    wordStatesApplied: false,
    wordStateRefreshFrame: 0,
    countedWordIds: new Set(),
    pageWordsNoticeTimer: 0,
    pageWordsChangedAt: 0,
    pageWordsNoticeStartedAt: 0,
    // No captions here (content-caption-tools.js).
    CAPTION_LOOKUP_SELECTOR: '.tsukeru-caption-cue',
  });
  await loadFile('link', { rel: 'stylesheet', href: 'content.css' });
  // One after another: each uses the ones before it.
  for (const file of SCRIPTS) await loadFile('script', { src: `js/${file}` });
  document.addEventListener('click', closeOnOutsideClick, true);
  document.addEventListener('keydown', closeOnEscape, true);
}

export async function openSavedWord(record, sentence, { trusted = false, onClose = () => {} } = {}) {
  loading ||= load();
  try {
    await loading;
  } catch (error) {
    loading = null;
    throw error;
  }
  await globalThis.openSavedWordTooltip(record, sentence, { trusted, onClose });
}
