// My Words search, as on EZFurigana: the icon shows for lists over 30 words,
// matches word or reading with katakana and hiragana alike, clears on switching
// lists, closes with Escape when empty, and says when nothing matches.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const { readFileSync } = process.getBuiltinModule('fs');

function fakeElement() {
  const listeners = {};
  const attributes = {};
  return {
    hidden: false,
    disabled: false,
    value: '',
    children: [],
    focused: false,
    replaceChildren(...nodes) { this.children = nodes; },
    appendChild(node) { this.children.push(node); },
    setAttribute(name, value) { attributes[name] = String(value); },
    getAttribute(name) { return attributes[name] ?? null; },
    addEventListener(type, handler) { listeners[type] = handler; },
    focus() { this.focused = true; },
    fire(type, event = {}) { listeners[type]?.({ preventDefault() {}, ...event }); },
  };
}

function load(browserName) {
  const fileUrl = new URL(`../${browserName}/js/popup-vocab.js`, import.meta.url);
  let source = readFileSync(fileUrl, 'utf8');
  source = source.replace(/import\s*\{[\s\S]*?\}\s*from\s*'\.\/popup-settings\.js';/, '')
    .replace(/import\s*\{[^}]*\}\s*from\s*'\.\/popup-dictionary\.js';/, '')
    .replace(/import\s*\{[^}]*\}\s*from\s*'\.\/popup-plus\.js';/, "const plusOffered = () => false; const planLink = (placement) => ({ href: TsukeruI18n.websiteUrl(`/pricing?from=tsukeru&placement=${placement}`), label: 'Become a Supporter' });");
  source = source.replaceAll('export ', '');
  source += '\nglobalThis.setRecords = (records) => { wordRecords = records; };';
  const elements = new Map();
  const sandbox = {
    t: (key, subs, fallback) => fallback || key,
    document: {
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, fakeElement());
        return elements.get(id);
      },
    },
  };
  vm.runInNewContext(source, sandbox, { filename: fileUrl.pathname });
  sandbox.buildLedgerRow = (record) => ({ word: record.word });
  sandbox.ezfuriganaUrl = (path) => `https://www.ezfurigana.com/${path}`;
  const el = (id) => sandbox.document.getElementById(id);
  return { sandbox, el };
}

const words = (count, state, word = (i) => `語${i}`, reading = (i) => `ご${i}`) =>
  Array.from({ length: count }, (_, i) => ({ word: word(i), reading: reading(i), state }));

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} search keys treat katakana as hiragana and full-width as half-width`, () => {
    const { sandbox } = load(browserName);
    assert.equal(sandbox.searchKey('カタカナ'), 'かたかな');
    assert.equal(sandbox.searchKey('ＡＢＣ'), 'abc');
    const records = [{ word: '猫', reading: 'ねこ' }, { word: 'テレビ', reading: 'てれび' }, { word: '犬', reading: 'いぬ' }];
    assert.deepEqual(sandbox.matchingRecords(records, sandbox.searchKey('ネコ')).map((r) => r.word), ['猫']);
    assert.deepEqual(sandbox.matchingRecords(records, sandbox.searchKey('てれ')).map((r) => r.word), ['テレビ']);
    assert.equal(sandbox.matchingRecords(records, '').length, 3);
  });

  test(`${browserName} search shows for long lists, filters, reports no match, and resets on switching lists`, () => {
    const { sandbox, el } = load(browserName);
    sandbox.initMyWordsTab();
    sandbox.setRecords([...words(30, 'learning'), ...words(31, 'known', (i) => (i === 0 ? 'テレビ' : `知${i}`), (i) => (i === 0 ? 'てれび' : `し${i}`))]);

    sandbox.selectList('learning');
    assert.equal(el('wordSearchToggle').hidden, true, '30 words: no search');
    assert.equal(el('clearLearningBtn').hidden, false);
    assert.equal(el('clearKnownBtn').hidden, true);
    assert.equal(el('knownWordsNote').hidden, true);

    sandbox.selectList('known');
    assert.equal(el('wordSearchToggle').hidden, false, '31 words: search');
    assert.equal(el('wordSearch').hidden, true);
    assert.equal(el('clearKnownBtn').hidden, false);
    assert.equal(el('clearLearningBtn').hidden, true);
    assert.equal(el('knownWordsNote').hidden, false);

    el('wordSearchToggle').fire('click');
    assert.equal(el('wordSearch').hidden, false);
    assert.equal(el('wordSearch').focused, true);
    assert.equal(el('wordSearchToggle').getAttribute('aria-expanded'), 'true');

    el('wordSearch').value = 'テレ';
    el('wordSearch').fire('input');
    assert.deepEqual(el('knownWordsList').children.map((row) => row.word), ['テレビ']);
    assert.equal(el('knownWordsMore').hidden, true);
    assert.equal(el('wordSearchEmpty').hidden, true);

    el('wordSearch').value = 'ない';
    el('wordSearch').fire('input');
    assert.equal(el('knownWordsList').hidden, true);
    assert.equal(el('wordSearchEmpty').hidden, false);
    assert.equal(el('knownWordsEmpty').hidden, true, 'the empty-list box is for an empty list, not a search');

    // Escape does nothing while there is text; switching lists clears and closes the search.
    el('wordSearch').fire('keydown', { key: 'Escape' });
    assert.equal(el('wordSearch').hidden, false);
    sandbox.selectList('learning');
    assert.equal(el('wordSearch').value, '');
    assert.equal(el('wordSearch').hidden, true);
    assert.equal(el('wordSearchEmpty').hidden, true);
    assert.equal(el('learningWordsList').children.length, 30);

    // Escape in an empty field closes it and returns focus to the icon.
    sandbox.selectList('known');
    el('wordSearchToggle').fire('click');
    el('wordSearchToggle').focused = false;
    el('wordSearch').fire('keydown', { key: 'Escape' });
    assert.equal(el('wordSearch').hidden, true);
    assert.equal(el('wordSearchToggle').focused, true);
    assert.equal(el('knownWordsList').children.length, 31);
  });

  test(`${browserName} search pages its matches with Show more`, () => {
    const { sandbox, el } = load(browserName);
    sandbox.initMyWordsTab();
    sandbox.setRecords(words(100, 'learning', (i) => (i % 2 ? `猫${i}` : `犬${i}`)));
    sandbox.selectList('learning');
    el('wordSearchToggle').fire('click');
    el('wordSearch').value = '猫';
    el('wordSearch').fire('input');
    assert.equal(el('learningWordsList').children.length, 40);
    assert.equal(el('learningWordsMore').hidden, false);
    el('learningWordsMore').fire('click');
    assert.equal(el('learningWordsList').children.length, 50);
    assert.equal(el('learningWordsMore').hidden, true);
    assert.ok(el('learningWordsList').children.every((row) => row.word.startsWith('猫')));
  });
}
