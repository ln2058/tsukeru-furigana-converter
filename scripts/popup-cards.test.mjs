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
      const { elements, document } = page(['ankiCard', 'ankiCardTitle', 'ankiCardText', 'ankiCardSend', 'ankiCardFile', 'ankiCardDirect', 'ankiCardHelp', 'ankiCardOffer', 'ankiCardMore', 'ankiCardExtra', 'ankiCardQuota', 'ankiCardClose']);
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
    assert.deepEqual([signedIn.ankiCard.hidden, signedIn.ankiCardClose.hidden], [false, false]);

    // Without new cards it can be closed too, until there are cards to send.
    answer = { success: true, connected: true, newCards: 0 };
    const empty = await open();
    assert.deepEqual([empty.ankiCard.hidden, empty.ankiCardClose.hidden], [false, false]);
    empty.ankiCardClose.listeners.click();
    await settle();
    assert.equal((await open()).ankiCard.hidden, true);
    answer = { success: true, connected: true, newCards: 2 };
    assert.equal((await open()).ankiCard.hidden, false);
    answer = { success: true, connected: true, newCards: 0 };
    assert.equal((await open()).ankiCard.hidden, true, 'still closed once those are sent');

    // Reopened while a deck it did not start is being built: no second one, then the finished cards.
    answer = { success: true, connected: true, newCards: 3, building: true };
    const building = await open();
    assert.deepEqual([building.ankiCardSend.hidden, building.ankiCardText.textContent, polls.length], [true, 'Building your cards…', 1]);
    answer = { success: true, connected: true, newCards: 0, waiting: 3, building: false };
    polls.shift()();
    await settle();
    assert.deepEqual([building.ankiCardSend.hidden, building.ankiCardTitle.textContent], [false, '3 cards are ready']);
    assert.equal(building.ankiCardClose.hidden, true, 'finished cards are already counted, so they stay in sight');

    // The month's figures wait behind More, and come out once little is left.
    answer = { success: true, connected: true, newCards: 3, limit: 30, used: 5 };
    const plenty = await open();
    assert.deepEqual([plenty.ankiCardTitle.textContent, plenty.ankiCardText.textContent, plenty.ankiCardExtra.hidden], ['3 words ready for Anki', '', true]);
    plenty.ankiCardMore.listeners.click();
    assert.deepEqual([plenty.ankiCardExtra.hidden, plenty.ankiCardQuota.textContent], [false, '25 of 30 left this month']);
    answer = { ...answer, used: 26 };
    assert.equal((await open()).ankiCardText.textContent, '4 of 30 left this month');

    // Past the month's limit it can be closed, until cards are left again.
    const month = { success: true, connected: true, newCards: 64, limit: 30 };
    const close = async (card) => { card.ankiCardClose.listeners.click(); await settle(); };
    answer = { ...month, used: 30 };
    const spent = await open();
    assert.deepEqual([spent.ankiCard.hidden, spent.ankiCardClose.hidden, spent.ankiCardText.textContent], [false, false, '0 of 30 left this month']);
    await close(spent);
    answer = { ...month, used: 30, newCards: 70 };
    assert.equal((await open()).ankiCard.hidden, true, 'more words do not bring it back');
    answer = { ...month, used: 0 };
    const next = await open();
    assert.equal(next.ankiCard.hidden, false, 'a new month does');
    // Closed with cards to send, it stays closed, past the limit too.
    await close(next);
    assert.equal((await open()).ankiCard.hidden, true);
    answer = { ...month, used: 30 };
    assert.equal((await open()).ankiCard.hidden, true);
  });

  test(`${browser} Export to Anki brings the closed box back, and makes the new cards there`, async () => {
    const choose = async (answer) => {
      const { elements, document } = page(['ankiCard', 'ankiCardTitle', 'ankiCardText', 'ankiCardSend', 'ankiCardFile', 'ankiCardDirect', 'ankiCardHelp', 'ankiCardOffer', 'ankiCardMore', 'ankiCardExtra', 'ankiCardQuota', 'ankiCardClose', 'ankiExportBtn']);
      const menu = { open: true, removeAttribute() { this.open = false; } };
      elements.ankiExportBtn.closest = () => menu;
      Object.assign(elements.ankiCard, { scrollIntoView() {}, focus() {} });
      const stored = { ankiSignInClosed: true, ankiEmptyClosed: true, ankiCardsClosed: 'cards' };
      const asked = [];
      const sandbox = {
        Promise, Math, String, document, planLink: () => ({}), t: (_key, _values, fallback) => fallback, TsukeruI18n: {}, window: {},
        setTimeout() {}, clearTimeout() {},
        chrome: {
          runtime: {
            id: 'self', onMessage: { addListener() {} },
            sendMessage: async ({ action }) => { asked.push(action); return action === 'ankiSend' ? { success: true, cards: 3 } : action === 'ankiFile' ? { success: false } : answer; },
          },
          storage: storage(stored),
        },
      };
      vm.runInNewContext(`${strip(read(browser, 'js/popup-anki.js'))}\ninitAnkiCard();\nglobalThis.refresh = refreshAnkiCard;`, sandbox);
      await sandbox.refresh();
      const before = elements.ankiCard.hidden;
      assert.equal(before, !answer.building);
      elements.ankiExportBtn.listeners.click();
      for (let turn = 0; turn < 5; turn += 1) await settle();
      assert.deepEqual(stored, {});
      assert.equal(elements.ankiCard.hidden, false);
      return { before, after: elements.ankiCard.hidden, menu: menu.open, made: asked.filter((action) => action !== 'ankiStatus') };
    };
    assert.deepEqual(await choose({ success: true, connected: false }), { before: true, after: false, menu: false, made: [] });
    assert.deepEqual((await choose({ success: true, connected: true, newCards: 3 })).made, ['ankiFile']);
    assert.deepEqual((await choose({ success: true, connected: true, newCards: 3, direct: true })).made, ['ankiSend']);
    assert.deepEqual((await choose({ success: true, connected: true, newCards: 0 })).made, []);
    assert.deepEqual((await choose({ success: true, connected: true, newCards: 3, building: true })).made, [], 'a deck is already being built');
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

  test(`${browser} AI-checked readings are a pill, and their details and offer wait for a click`, async () => {
    const open = async ({ counts, words = [], status = null }) => {
      const { elements, document } = page(['pageAi', 'pageAiLabel', 'pageAiPanel', 'pageAiText', 'pageAiWords', 'pageAiShow', 'pageAiLink'], []);
      for (const element of Object.values(elements)) {
        const attributes = {};
        Object.assign(element, {
          setAttribute: (name, value) => { attributes[name] = value; }, getAttribute: (name) => attributes[name] ?? null, replaceChildren() {},
        });
      }
      document.createElement = () => ({ append() {} });
      const noted = [];
      const sandbox = {
        Promise, Math, Number, String, document, REVIEW_USAGE_KEY: '', pageCardShown: () => false, showNotice() {},
        TsukeruI18n: { language: () => 'en', websiteUrl: (path) => path }, t: (_key, _values, fallback) => fallback,
        getActiveTab: async () => ({ id: 1 }),
        chrome: {
          runtime: {
            sendMessage: async (message) => {
              if (message.action === 'promptViewed') noted.push(message.placement);
              return { success: true, perks: { offered: true, aiWords: 100 }, status };
            },
          },
          tabs: { sendMessage: async () => ({ counts, words }) },
        },
      };
      vm.runInNewContext(`${strip(read(browser, 'js/popup-plus.js'))}\nglobalThis.refresh = refreshPageAi;`, sandbox);
      await sandbox.refresh();
      return { ...elements, noted };
    };
    const free = await open({ counts: { active: false, eligible: 12 } });
    assert.deepEqual([free.pageAi.hidden, free.pageAiPanel.hidden, free.pageAiLabel.textContent], [false, true, 'AI-checked readings']);
    assert.deepEqual(free.noted, [], 'an offer nobody opened is not counted as seen');
    free.pageAi.onclick();
    assert.deepEqual([free.pageAiPanel.hidden, free.pageAiLink.hidden, free.noted.length], [false, false, 1]);
    assert.match(free.pageAiText.textContent, /our own AI model/);
    free.pageAi.onclick();
    assert.equal(free.pageAiPanel.hidden, true);

    const paid = await open({ counts: { active: true, checked: 9 }, words: [{ word: '人気', before: 'ひとけ', now: 'にんき' }] });
    assert.deepEqual([paid.pageAiLabel.textContent, paid.pageAiLink.hidden], ['1 reading corrected by AI', true]);
    assert.equal((await open({ counts: { active: true, checked: 9 } })).pageAiLabel.textContent, 'AI checked');
    assert.equal((await open({ counts: { active: true, checked: 0 } })).pageAi.hidden, true);

    const trial = { state: 'supporter', tier: 'plus', trialUntil: 2000000000 };
    const fresh = await open({ counts: { active: true, checked: 9 }, status: trial });
    assert.equal(fresh.pageAiLink.hidden, true, 'no offer while the trial still has checks');
    const over = await open({ counts: { active: true, checked: 9, limitReached: true }, status: trial });
    assert.deepEqual([over.pageAiLabel.textContent, over.pageAiLink.hidden], ['AI checked', false]);
    assert.match(over.pageAiText.textContent, /No changes were needed\. You've used today's AI checks from your free trial/);
    const later = await open({ counts: { active: true, checked: 0, limitReached: true }, status: trial });
    assert.deepEqual([later.pageAi.hidden, later.pageAiLabel.textContent, later.pageAiLink.hidden], [false, 'AI-checked readings', false]);
    assert.match(later.pageAiText.textContent, /^You've used today's AI checks/, 'nothing here was checked, so it does not say so');
    const plus = await open({ counts: { active: true, checked: 0, limitReached: true }, status: { state: 'supporter', tier: 'plus' } });
    assert.deepEqual([plus.pageAiLink.hidden, plus.pageAiText.textContent], [true, "Today's AI checks are used, so the rest has normal readings."]);
  });

  test(`${browser} the review card waits while another card shows`, () => {
    const main = read(browser, 'js/popup-main.js');
    assert.match(main, /import \{[^}]*\bshowOneTimeNote\b[^}]*\} from '\.\/popup-plus\.js';/);
    assert.ok(main.indexOf('=> showOneTimeNote()') < main.indexOf('=> initReviewPrompt('), 'the note comes before the review card');
    assert.match(read(browser, 'js/popup-review.js'), /if \(!decision\.show \|\| pageCardShown\(\)\) return;/);
  });
}
