// Sending cards to Anki (bg-anki): which words are new, one deck for both ways
// of sending, and a deck Anki did not take being kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const plain = (value) => JSON.parse(JSON.stringify(value));
const word = (text, reading, day, state = 'learning') => ({
  id: `${text}\u0000${reading}`, word: text, reading, state, level: 3, sentences: [`${text}です。`], firstSeenAt: `2026-12-${day}T00:00:00Z`,
});
const RECORDS = [word('傘', 'かさ', '02'), word('本', 'ほん', '01'), word('空', 'そら', '03'), word('山', 'やま', '01', 'known')];

function load(browser, { sent = [], used = 0, limit = 30, direct = true, permission = true, anki = {}, files = {} } = {}) {
  const calls = { decks: [], anki: [], files: [], features: [] };
  const local = new Map([['ankiDirect', direct]]);
  const sandbox = {
    Promise, Date, Map, Set, Number, String, Object, Uint8Array, TextEncoder, crypto, AbortSignal, btoa, console, setInterval: () => 0, clearInterval() {},
    TsukeruI18n: { ready: async () => {}, language: () => 'zh-TW' },
    noteFeatureUsed: async (feature) => { calls.features.push(feature); return true; },
    handleWordsMessage: async (message) => (message.action === 'wordsList' ? { records: RECORDS } : { success: true, record: { id: '傘\u0000かさ' } }),
    fetchAnkiAllowance: async () => ({ used, limit, maxWords: 500, sent }),
    buildAnkiDeck: async (body) => { calls.decks.push(plain(body)); return { id: `deck${calls.decks.length}`, cards: body.words.length }; },
    fetchAnkiDeck: async (id) => {
      calls.files.push(id);
      if (files.error) throw Object.assign(new Error('deck'), { code: files.error });
      return new Uint8Array([1, 2]);
    },
    fetch: async (url, options) => {
      const { action, params } = JSON.parse(options.body);
      assert.equal(url, 'http://127.0.0.1:8765');
      if (anki.closed) throw new TypeError('refused');
      calls.anki.push([action, params]);
      const result = action in anki ? anki[action] : action === 'importPackage' ? true : 6;
      return { ok: true, json: async () => ({ result, error: null }) };
    },
    chrome: {
      runtime: { id: 'self', sendMessage: async () => {} },
      permissions: { contains: async () => permission },
      storage: { local: { get: async (key) => ({ [key]: local.get(key) }), set: async (items) => { for (const [key, value] of Object.entries(items)) local.set(key, value); } } },
    },
  };
  const source = readFileSync(new URL(`../${browser}/js/bg-anki.js`, import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
  vm.runInNewContext(`${source}\nglobalThis.api = { handleAnkiMessage, sendAddedWords };`, sandbox);
  const ask = (action, extra = {}, sender = { id: 'self' }) => sandbox.api.handleAnkiMessage({ action, ...extra }, sender).then(plain);
  return { ask, calls, anki, files, local };
}

for (const browser of ['chrome', 'firefox']) {
  test(`${browser} new cards are learning words not sent from anywhere, oldest first, within the month`, async () => {
    const { ask, calls } = load(browser, { sent: ['空\u0000そら'], used: 29 });
    assert.equal((await ask('ankiStatus')).newCards, 2);
    assert.deepEqual(await ask('ankiSend'), { success: true, cards: 1, left: 1 });
    assert.deepEqual(calls.decks[0].words.map((item) => item.word), ['本'], 'one card was left');
    assert.equal(calls.decks[0].locale, 'zh-Hant');
    assert.deepEqual(calls.anki.map(([action]) => action), ['version', 'storeMediaFile', 'importPackage', 'deleteMediaFile']);
  });

  test(`${browser} no card is counted while Anki is closed, and a deck it did not take is sent again without a new one`, async () => {
    const closed = load(browser, { anki: { closed: true } });
    assert.deepEqual(await closed.ask('ankiSend'), { success: false, error: 'anki_closed' });
    assert.equal(closed.calls.decks.length, 0);

    const refused = load(browser, { anki: { importPackage: false } });
    assert.equal((await refused.ask('ankiSend')).error, 'anki_failed');
    assert.deepEqual(refused.calls.features, [], 'a deck Anki did not take is not counted as sent');
    refused.anki.importPackage = true;
    assert.equal((await refused.ask('ankiSend')).success, true);
    assert.equal(refused.calls.decks.length, 1);
    assert.deepEqual(refused.calls.features, ['anki_desktop']);
  });

  test(`${browser} a word added from a video takes its picture to Anki, never to EZFurigana`, async () => {
    const { ask, calls } = load(browser);
    const added = await ask('ankiAdd', { word: '傘', reading: 'かさ', picture: 'AAAA' }, { id: 'self', tab: { id: 1 } });
    assert.equal(added.sent, true);
    const [sentWord] = calls.decks[0].words;
    assert.match(sentWord.image, /^ezf_i_[0-9a-f]{20}\.jpg$/);
    assert.ok(!JSON.stringify(calls.decks[0]).includes('AAAA'));
    assert.deepEqual(calls.anki[1], ['storeMediaFile', { filename: sentWord.image, data: 'AAAA' }]);
  });

  test(`${browser} a counted deck waits until it is saved: closing the popup loses no cards`, async () => {
    const { ask, calls } = load(browser, { direct: false });
    const built = await ask('ankiFile');
    assert.equal(built.cards, 3);
    // The popup closed before it could save: the deck is offered again, and nothing new is counted.
    assert.equal((await ask('ankiStatus')).waiting, 3);
    const again = await ask('ankiFile');
    assert.deepEqual([again.id, again.base64, calls.decks.length], [built.id, built.base64, 1]);
    await ask('ankiSaved', { id: built.id });
    assert.equal((await ask('ankiStatus')).waiting, 0);
  });

  test(`${browser} a deck whose file did not arrive is fetched later, and forgotten once EZFurigana no longer has it`, async () => {
    const { ask, calls, files } = load(browser, { direct: false, files: { error: 'anki_unavailable' } });
    assert.equal((await ask('ankiFile')).error, 'anki_unavailable');
    assert.equal((await ask('ankiStatus')).waiting, 3);
    files.error = '';
    assert.equal((await ask('ankiFile')).cards, 3);
    assert.equal(calls.decks.length, 1);

    const gone = load(browser, { direct: false, files: { error: 'anki_unavailable' } });
    await gone.ask('ankiFile');
    gone.files.error = 'not_found';
    await gone.ask('ankiFile');
    assert.equal((await gone.ask('ankiStatus')).waiting, 0);
  });

  test(`${browser} one word Anki did not take goes with the next send, uncounted`, async () => {
    const { ask, calls, anki } = load(browser, { anki: { importPackage: false } });
    assert.equal((await ask('ankiAdd', { word: '傘', reading: 'かさ' }, { id: 'self', tab: { id: 1 } })).error, 'anki_failed');
    anki.importPackage = true;
    assert.deepEqual(await ask('ankiSend'), { success: true, cards: 1, left: 0 });
    assert.equal(calls.decks.length, 1);
  });

  test(`${browser} the dictionary popup has one button beside the switch: Add to Anki only with Anki desktop on`, async () => {
    const source = readFileSync(new URL(`../${browser}/js/content-tooltip.js`, import.meta.url), 'utf8');
    const element = () => ({
      children: [], dataset: {}, setAttribute() {}, removeAttribute() {}, getAttribute: () => null, addEventListener() {},
      append(...items) { this.children.push(...items); }, appendChild(item) { this.children.push(item); },
    });
    const footer = async (stored) => {
      const tooltip = {
        ...element(), _lookupVersion: 1, classList: { contains: () => true }, querySelectorAll: () => [], querySelector: () => ({}),
      };
      const sandbox = {
        document: { createElement: element }, t: (_key, _subs, fallback) => fallback, requestAnimationFrame() {}, wordStates: new Map(),
        chrome: { storage: { local: { get: async (defaults) => ({ ...defaults, ...stored }) } } },
      };
      const start = source.indexOf('function heldText');
      const end = source.indexOf('\n}\n', source.indexOf('async function bindTooltipProgress')) + 2;
      vm.runInNewContext(`${source.slice(start, end)}\nglobalThis.bind = bindTooltipProgress;`, sandbox);
      await sandbox.bind(tooltip, Promise.resolve({ word: '傘', state: 'learning' }), 1);
      return tooltip.children[0].children.slice(2).map((button) => button.textContent);
    };
    assert.deepEqual(await footer({}), ['Review first']);
    assert.deepEqual(await footer({ ankiDirect: true }), ['Add to Anki']);
  });

  test(`${browser} a page may only add a word, and without the permission nothing reaches Anki`, async () => {
    const page = { id: 'self', tab: { id: 1 } };
    const { ask } = load(browser);
    for (const action of ['ankiSend', 'ankiFile', 'ankiStatus', 'ankiDirect']) assert.equal((await ask(action, {}, page)).error, 'not_allowed');
    const without = load(browser, { permission: false });
    assert.equal((await without.ask('ankiAdd', { word: '傘', reading: 'かさ' }, page)).sent, false);
    assert.equal((await without.ask('ankiDirect', { on: true })).error, 'anki_denied');
    assert.deepEqual(without.calls.anki, []);
  });
}
