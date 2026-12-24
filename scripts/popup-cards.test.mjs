// Purpose: Check that the popup shows one asking card at a time, that the Anki sign-in offer stays closed, and that the dictionary popup moves to the roomier side once its definition has loaded.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const read = (browser, file) => readFileSync(new URL(`../${browser}/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const strip = (source) => source.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
const settle = () => new Promise((resolve) => setImmediate(resolve));

function page(ids, shown = []) {
  const elements = Object.fromEntries(ids.map((id) => [id, {
    id, hidden: !shown.includes(id), textContent: '', listeners: {},
    addEventListener(name, listener) { this.listeners[name] = listener; },
    setAttribute() {},
  }]));
  return { elements, document: { getElementById: (id) => elements[id] || null, querySelector: () => null } };
}

function storage(stored) {
  return { local: {
    async get() { return structuredClone(stored); },
    async set(items) { Object.assign(stored, items); },
    async remove(keys) { for (const key of [].concat(keys)) delete stored[key]; },
  } };
}

for (const browser of ['chrome', 'firefox']) {
  const note = async (stored, shown = []) => {
    const { elements, document } = page(['plusNote', 'plusNoteTitle', 'plusNoteText', 'plusNoteLink', 'plusNoteClose', 'pageLevelAsk', 'reviewPrompt', 'status'], shown);
    const sandbox = {
      Promise, Date, Math, Number, document,
      REVIEW_USAGE_KEY: 'reviewPromptUsage',
      TsukeruI18n: { language: () => 'en', websiteUrl: (path) => path },
      t: (_key, _values, fallback) => fallback,
      getActiveTab: async () => null, showNotice() {},
      chrome: { runtime: {}, storage: storage(stored) },
    };
    const settings = read(browser, 'js/popup-settings.js');
    const start = settings.indexOf('export function pageCardShown()');
    vm.runInNewContext(`${strip(settings.slice(start, settings.indexOf('\n}\n', start) + 3))}
${strip(read(browser, 'js/popup-plus.js'))}
globalThis.show = showOneTimeNote;`, sandbox);
    await sandbox.show();
    return elements;
  };

  test(`${browser} the one-time note waits for another card and keeps for later`, async () => {
    assert.equal((await note({ firstRun: true })).plusNote.hidden, false);
    const stored = { whatsNew: '5.0' };
    assert.equal((await note(stored, ['pageLevelAsk'])).plusNote.hidden, true);
    assert.equal(stored.whatsNew, '5.0', 'it shows at a later opening');
    assert.match((await note(stored)).plusNoteTitle.textContent, /What's new/);
  });

  test(`${browser} first steps are not shown to someone who already reads with furigana`, async () => {
    const stored = { firstRun: true, reviewPromptUsage: { activeDays: ['2026-12-24'] } };
    assert.equal((await note(stored)).plusNote.hidden, true);
    assert.equal('firstRun' in stored, false);
  });

  test(`${browser} the Anki sign-in offer can be closed for good, and the card returns once signed in`, async () => {
    const stored = {};
    const polls = [];
    let answer = { success: true, connected: false };
    const open = async () => {
      const { elements, document } = page(['ankiCard', 'ankiCardTitle', 'ankiCardText', 'ankiCardSend', 'ankiCardFile', 'ankiCardDirect', 'ankiCardHelp', 'ankiCardOffer', 'ankiCardClose']);
      const sandbox = {
        Promise, Math, String, document, planLink: () => ({}), t: (_key, _values, fallback) => fallback, TsukeruI18n: {}, window: {},
        setTimeout: (run) => { polls.push(run); return polls.length; }, clearTimeout() {},
        chrome: { runtime: { id: 'self', sendMessage: async () => answer, onMessage: { addListener() {} } }, storage: storage(stored) },
      };
      vm.runInNewContext(`${strip(read(browser, 'js/popup-anki.js'))}\ninitAnkiCard();\nglobalThis.refresh = refreshAnkiCard;`, sandbox);
      await sandbox.refresh();
      return elements;
    };
    const first = await open();
    assert.deepEqual([first.ankiCard.hidden, first.ankiCardClose.hidden], [false, false]);
    first.ankiCardClose.listeners.click();
    await settle();
    assert.equal(first.ankiCard.hidden, true);
    assert.equal((await open()).ankiCard.hidden, true);
    answer = { success: true, connected: true, newCards: 3 };
    const signedIn = await open();
    assert.deepEqual([signedIn.ankiCard.hidden, signedIn.ankiCardClose.hidden], [false, true]);

    // Reopened while a deck it did not start is being built: no second one, then the finished cards.
    answer = { success: true, connected: true, newCards: 3, building: true };
    const building = await open();
    assert.deepEqual([building.ankiCardSend.hidden, building.ankiCardText.textContent, polls.length], [true, 'Building your cards…', 1]);
    answer = { success: true, connected: true, newCards: 0, waiting: 3, building: false };
    polls.shift()();
    await settle();
    assert.deepEqual([building.ankiCardSend.hidden, building.ankiCardTitle.textContent], [false, '3 cards are ready']);
  });

  test(`${browser} the dictionary popup leaves a small space once its definition has loaded`, () => {
    const sandbox = {
      console, URL,
      window: { innerWidth: 1200, innerHeight: 640, matchMedia: () => ({ matches: false }) },
      getComputedStyle: () => ({ writingMode: '' }),
    };
    vm.runInNewContext(read(browser, 'js/content-tooltip.js'), sandbox);
    let height = 90;
    let loading = true;
    const tooltip = {
      classList: { toggle() {} }, style: { setProperty() {}, removeProperty() {} }, _placementSide: '', _anchorIndex: 0,
      getBoundingClientRect: () => ({ width: 320, height }),
      querySelector: () => (loading ? {} : null),
    };
    const ruby = { isConnected: true, getClientRects: () => [{ left: 500, right: 540, top: 390, bottom: 410 }] };
    sandbox.positionTooltip(ruby, tooltip);
    assert.equal(tooltip._placementSide, 'below');
    [height, loading] = [420, false];
    sandbox.positionTooltip(ruby, tooltip);
    assert.equal(tooltip._placementSide, 'above', 'more of the definition fits there');
    height = 200;
    sandbox.positionTooltip(ruby, tooltip);
    assert.equal(tooltip._placementSide, 'above', 'after that it stays put');
  });

  test(`${browser} the review card waits while another card shows`, () => {
    const main = read(browser, 'js/popup-main.js');
    assert.match(main, /import \{[^}]*\bshowOneTimeNote\b[^}]*\} from '\.\/popup-plus\.js';/);
    assert.ok(main.indexOf('=> showOneTimeNote()') < main.indexOf('=> initReviewPrompt('), 'the note comes before the review card');
    assert.match(read(browser, 'js/popup-review.js'), /if \(!decision\.show \|\| pageCardShown\(\)\) return;/);
  });
}
