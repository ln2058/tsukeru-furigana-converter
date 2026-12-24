import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const { readFileSync } = process.getBuiltinModule('fs');

function loadPopupVocab(browserName, { language = 'en', respond = () => ({ success: false }), page = () => null, stored = {} } = {}) {
  const fileUrl = new URL(`../${browserName}/js/popup-vocab.js`, import.meta.url);
  const source = readFileSync(fileUrl, 'utf8')
    .replace(/import\s*\{[\s\S]*?\}\s*from\s*'\.\/popup-settings\.js';/, '')
    .replace(/import\s*\{[^}]*\}\s*from\s*'\.\/popup-dictionary\.js';/, '')
    .replace(/import\s*\{[^}]*\}\s*from\s*'\.\/popup-plus\.js';/, "const plusOffered = () => false; const planLink = (placement) => ({ href: TsukeruI18n.websiteUrl(`/pricing?from=tsukeru&placement=${placement}`), label: 'Become a Supporter' });")
    .replaceAll('export ', '');
  const sent = [];
  const tabMessages = [];
  const notices = [];
  const audios = [];
  let closed = 0;
  class FakeAudio {
    constructor(src) { this.src = src; audios.push(this); }
    addEventListener() {}
    play() { return Promise.resolve(); }
    pause() {}
  }
  const sandbox = {
    console,
    Audio: FakeAudio,
    DEFINITION_CACHE_TTL: 0,
    TsukeruI18n: { language: () => language },
    getActiveTab: async () => ({ id: 3, url: 'https://example.com/' }),
    isSupportedPageTab: () => true,
    showNotice: (message, kind) => notices.push([message, kind]),
    t: (_key, _subs, fallback) => fallback,
    document: { querySelectorAll: () => [] },
    close: () => { closed += 1; },
    chrome: {
      runtime: {
        lastError: undefined,
        sendMessage: (message, callback) => {
          sent.push(message);
          const response = respond(message);
          if (callback) callback(response);
          return Promise.resolve(response);
        },
      },
      storage: {
        local: {
          get: async (defaults) => ({ ...defaults, ...stored }),
          set: async (values) => { Object.assign(stored, values); },
        },
      },
      tabs: {
        sendMessage: async (tabId, message) => {
          tabMessages.push([tabId, message]);
          return page(message);
        },
      },
    },
  };
  sandbox.globalThis = sandbox;
  const context = vm.createContext(sandbox);
  const messagesUrl = new URL(`../${browserName}/js/ui-messages.js`, import.meta.url);
  vm.runInContext(readFileSync(messagesUrl, 'utf8'), context, { filename: messagesUrl.pathname });
  vm.runInContext(source, context, { filename: fileUrl.pathname });
  return { sandbox, context, sent, tabMessages, notices, audios, closed: () => closed };
}

const run = (harness, code) => vm.runInContext(code, harness.context);
const settle = () => new Promise((resolve) => setImmediate(resolve));

function fakeElement() {
  const node = {
    children: [], parent: null, className: '', textContent: '', attributes: {}, listeners: {},
    setAttribute(name, value) { node.attributes[name] = value; },
    addEventListener(name, listener) { node.listeners[name] = listener; },
    append(...nodes) { nodes.forEach((child) => node.appendChild(child)); },
    appendChild(child) { child.parent = node; node.children.push(child); },
    remove() { if (node.parent) node.parent.children = node.parent.children.filter((child) => child !== node); },
    querySelector: () => null,
  };
  return node;
}

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} a word under Words in this text opens its dictionary popup on the page`, async () => {
    const found = loadPopupVocab(browserName, { page: (message) => (message.action === 'openWordTooltip' ? { found: true } : null) });
    await run(found, "openWordOnPage({ word: '天気', reading: 'てんき' })");
    assert.deepEqual(found.tabMessages.map(([, message]) => message.action), ['openWordTooltip']);
    assert.equal(found.tabMessages[0][1].word, '天気');
    assert.equal(found.closed(), 1, 'the extension popup steps out of the way');

    // A page that cannot open it still scrolls to the word, and the popup stays.
    const missing = loadPopupVocab(browserName, { page: () => ({ found: false }) });
    await run(missing, "openWordOnPage({ word: '天気', reading: 'てんき' })");
    assert.deepEqual(missing.tabMessages.map(([, message]) => message.action), ['openWordTooltip', 'scrollToWord']);
    assert.equal(missing.closed(), 0);
  });

  test(`${browserName} a saved word opens in the dictionary with its sentence, and the list is read again after`, async () => {
    const harness = loadPopupVocab(browserName);
    const opened = [];
    harness.sandbox.openSavedWord = async (...args) => { opened.push(args); };
    harness.sandbox.record = { word: '天気', reading: 'てんき', state: 'learning', sentences: ['明日の天気を見た。'] };
    harness.sandbox.lists = 0;
    await run(harness, 'loadMyWords = async () => { lists += 1; }; openInDictionary(record, { isTrusted: true })');
    const [record, sentence, options] = opened[0];
    assert.equal(record.word, '天気');
    assert.equal(sentence, '明日の天気を見た。');
    assert.equal(options.trusted, true);
    options.onClose();
    assert.equal(harness.sandbox.lists, 1);

    harness.sandbox.openSavedWord = async () => { throw new Error('not loaded'); };
    await run(harness, 'openInDictionary(record, { isTrusted: true })');
    assert.equal(harness.notices.at(-1)[1], 'error');
  });

  test(`${browserName} a saved sentence plays account audio, and a refusal explains it`, () => {
    const button = () => {
      const classes = new Set();
      return { classes, classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name) } };
    };
    const supporter = loadPopupVocab(browserName, { respond: () => ({ success: true, dataUrl: 'data:audio/mpeg;base64,AA==' }) });
    supporter.sandbox.playSentence('天気がいい。', button());
    assert.deepEqual(supporter.sent.map((message) => ({ ...message })), [{ action: 'playSentence', text: '天気がいい。' }]);
    assert.equal(supporter.audios.length, 1);

    // A browser without an account is invited to sign in; a spent free week is offered Supporter.
    for (const [error, message] of [['account_required', /Sign in to try sentence audio for free/], ['free_daily_limit', /this week's free sentence audio/]]) {
      const refused = loadPopupVocab(browserName, { respond: () => ({ success: false, error }) });
      const refusedButton = button();
      refused.sandbox.playSentence('天気がいい。', refusedButton);
      assert.equal(refused.audios.length, 0);
      assert.equal(refused.notices.length, 1);
      assert.match(refused.notices[0][0], message);
      assert.equal(refused.notices[0][1], 'limit');
      assert.ok(!refusedButton.classes.has('is-playing'));
    }
  });

  test(`${browserName} the first sentence play waits for the ElevenLabs notice, once per browser`, async () => {
    const stored = {};
    // A free account's token is enough: the sentence is sent either way.
    const respond = (message) => (message.action === 'hasSupporterToken' ? { success: true, account: true, supporter: false } : { success: false });
    const harness = loadPopupVocab(browserName, { respond, stored });
    harness.sandbox.document.createElement = fakeElement;
    const row = fakeElement();
    const button = { closest: () => row };
    let continued = false;
    const waiting = harness.sandbox.confirmSentenceNotice(button).then(() => { continued = true; });
    await settle();
    assert.equal(row.children.length, 1);
    assert.match(row.children[0].children[0].textContent, /ElevenLabs/);
    const proceed = row.children[0].children[1];
    proceed.listeners.click({ isTrusted: false });
    await settle();
    assert.equal(continued, false);
    proceed.listeners.click({ isTrusted: true });
    await waiting;
    assert.equal(row.children.length, 0);
    assert.equal(stored.sentenceAudioNoticeSeen, true);

    const asked = harness.sent.length;
    await harness.sandbox.confirmSentenceNotice(button);
    assert.equal(harness.sent.length, asked, 'an accepted notice is not shown or checked again');

    // Without an account token nothing is sent, so there is no notice to accept.
    const free = loadPopupVocab(browserName, { respond: () => ({ success: true, account: false, supporter: false }) });
    const freeRow = fakeElement();
    await free.sandbox.confirmSentenceNotice({ closest: () => freeRow });
    assert.equal(freeRow.children.length, 0);
  });
}

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} the extension popup gives the dictionary popup every shared variable it has on pages`, () => {
    const read = (file) => readFileSync(new URL(`../${browserName}/js/${file}`, import.meta.url), 'utf8');
    const loader = read('popup-dictionary.js');
    const code = ['content-tooltip.js', 'content-ui.js', 'content-plus.js', 'tooltip-async-state.js']
      .map((file) => read(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')).join('\n');
    const shared = [...read('content-main.js').matchAll(/^ {2}var ([\w$]+)/gm)].map((match) => match[1]);
    assert.ok(shared.includes('definitionPendingCache'));
    const missing = shared.filter((name) => new RegExp(`(?<![\\w$.])${name}(?![\\w$])`).test(code) && !loader.includes(`${name}:`));
    assert.deepEqual(missing, []);
  });
}
