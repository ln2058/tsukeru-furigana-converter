// The popup's Supporter view: which rows show, what each plan gets, and where
// its button goes, for each connection state.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const { readFileSync } = process.getBuiltinModule('fs');

function fakeNode(tag = 'div') {
  const node = {
    tag,
    className: '',
    textContent: '',
    hidden: false,
    href: '',
    dataset: {},
    attributes: {},
    children: [],
    classList: { toggle(name, on) { node.classes = { ...node.classes, [name]: on }; } },
    before(...items) { node.beforeItems = items; },
    setAttribute(name, value) { node.attributes[name] = value; },
    append(...items) { node.children.push(...items.map((item) => (typeof item === 'string' ? { ...fakeNode('#text'), textContent: item } : item))); },
    replaceChildren(...items) { node.children = items; },
  };
  return node;
}

function textOf(node) {
  return node.children.length ? node.children.map(textOf).join('') : node.textContent;
}

function findAll(node, className, found = []) {
  if (node.className.split(' ').includes(className)) found.push(node);
  node.children.forEach((child) => findAll(child, className, found));
  return found;
}

async function renderView(browserName, { state, entry, language = 'en', perks }) {
  const read = (file) => readFileSync(new URL(`../${browserName}/js/${file}`, import.meta.url), 'utf8')
    .replace(/import\s*\{[\s\S]*?\}\s*from\s*'[^']+';/g, '')
    .replaceAll('export ', '');
  // The table and notes are popup-plus.js's own, as in the Plus view.
  const plus = read('popup-plus.js');
  const shared = `const { orderPlusRows, planTable, planRowNote, videoWordsRow } = (() => { ${plus}\nreturn { orderPlusRows, planTable, planRowNote, videoWordsRow }; })();`;
  const source = `${shared}\n${read('popup-supporter.js')}`;
  const ids = Object.fromEntries([
    'supporterViewLede', 'supporterViewSignIn', 'supporterViewSignInText', 'supporterViewSignInLink',
    'supporterViewPlans', 'supporterViewSolo', 'supporterViewAction',
  ].map((id) => [id, fakeNode()]));
  const view = fakeNode();
  ids.supporterViewAction.parentElement = view;
  const sandbox = {
    // Plus is not on sale here; popup-plus.test.mjs covers its own view.
    plusOffered: () => false,
    setTimeout,
    clearTimeout,
    TsukeruI18n: {
      language: () => language,
      websiteUrl: (path = '') => `https://www.ezfurigana.com${path}`,
      signInUrl: (trigger) => `https://www.ezfurigana.com/auth/login?trigger=${trigger}`,
    },
    t: (_key, _substitutions, fallback) => fallback,
    chrome: { runtime: { sendMessage: async () => ({ success: true, perks }) } },
    document: { getElementById: (id) => ids[id] || null, createElement: fakeNode },
  };
  vm.runInNewContext(`${source}\nglobalThis.showSupporterView = showSupporterView;`, sandbox);
  sandbox.showSupporterView(state, entry);
  await new Promise((resolve) => setTimeout(resolve, 0));
  const rows = findAll(ids.supporterViewPlans, 'plus-table-title').length
    ? findAll(ids.supporterViewPlans, 'plus-table')[0].children[1].children.map((row) => {
        const cell = (className) => findAll(row, className).map(textOf)[0];
        return { title: cell('plus-table-title'), free: cell('plus-table-free'), supporter: cell('plus-table-plus') };
      })
    : [];
  const notes = findAll(ids.supporterViewPlans, 'supporter-view-note').map((note) => textOf(note.children[0]));
  const atTop = ids.supporterViewPlans.beforeItems?.[0] === ids.supporterViewAction;
  const atEnd = view.children.at(-1) === ids.supporterViewAction;
  return { ids, rows, notes, atTop, atEnd };
}

const PERKS = {
  sentenceAudio: { free: 3, supporter: 570 },
  explain: { free: 3, supporter: 50 },
  dictionary: { free: 10, supporter: 200 },
  captions: { free: 30, guest: 5, supporter: null },
};

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} a free account compares both plans and goes on to pricing from where it opened`, async () => {
    const { ids, rows, notes, atTop } = await renderView(browserName, { state: 'free', entry: 'account', perks: PERKS });
    // English has no translated dictionary to offer.
    assert.deepEqual(rows, [
      { title: 'Video captions', free: '30 min a day', supporter: 'No daily limit' },
      { title: 'New words from a video', free: 'First 5 words', supporter: 'All of them' },
      { title: 'Explain a sentence', free: '3 a week', supporter: '50 a day' },
      { title: 'Sentence audio', free: '3 a week', supporter: 'About 570 a month' },
    ]);
    assert.deepEqual(notes, ['New words from a video'], 'only what the table cannot say');
    assert.equal(atTop, true, 'the plans are the first step');
    assert.equal(ids.supporterViewAction.classes['is-secondary'], false);
    assert.equal(ids.supporterViewSignIn.hidden, true);
    assert.equal(ids.supporterViewSolo.hidden, false);
    assert.equal(ids.supporterViewAction.textContent, 'See plans and prices');
    assert.equal(ids.supporterViewAction.href, 'https://www.ezfurigana.com/pricing?from=tsukeru&placement=extension_account');
  });

  test(`${browserName} a reader with no account is asked to sign in, and sees the dictionary row in Korean`, async () => {
    const { ids, rows, atEnd } = await renderView(browserName, { state: 'none', entry: 'header', language: 'ko', perks: PERKS });
    assert.deepEqual(rows.map((row) => row.title), ['Video captions', 'New words from a video', 'Explain a sentence', 'Sentence audio', 'Dictionary in your language']);
    // Signing in is the first step; the plans come second, at the end.
    assert.equal(atEnd, true);
    assert.equal(ids.supporterViewSolo.hidden, true);
    assert.equal(ids.supporterViewAction.classes['is-secondary'], true);
    assert.equal(ids.supporterViewSignIn.hidden, false);
    assert.equal(ids.supporterViewSignInText.textContent, 'Sign in for free to start: 3 sentences a week to listen to and explain.');
    // One step: the website's sign-in, which returns to its signed-in page to connect.
    assert.equal(ids.supporterViewSignInLink.href, 'https://www.ezfurigana.com/auth/login?trigger=tsukeru_connect');
    assert.equal(ids.supporterViewAction.href, 'https://www.ezfurigana.com/pricing?from=tsukeru&placement=extension_header');
  });

  test(`${browserName} a Supporter sees only their own limits and a link to the account`, async () => {
    const { ids, rows } = await renderView(browserName, { state: 'supporter', entry: 'header', perks: PERKS });
    assert.deepEqual(rows.map((row) => [row.free, row.supporter]), [
      [undefined, 'No daily limit'],
      [undefined, 'All of them'],
      [undefined, '50 a day'],
      [undefined, 'About 570 a month'],
    ]);
    assert.equal(ids.supporterViewLede.textContent, "You're a Supporter. Thank you!");
    assert.equal(ids.supporterViewSolo.hidden, true);
    assert.equal(ids.supporterViewAction.href, 'https://www.ezfurigana.com/account');
  });

  test(`${browserName} without figures every feature is described with no numbers, and switched-off features are left out`, async () => {
    const none = await renderView(browserName, { state: 'free', entry: 'header', perks: null });
    assert.deepEqual(none.rows, []);
    assert.deepEqual(none.notes, ['Video captions', 'New words from a video', 'Explain a sentence', 'Sentence audio']);
    const off = await renderView(browserName, { state: 'free', entry: 'header', perks: { ...PERKS, explain: null } });
    assert.deepEqual(off.rows.map((row) => row.title), ['Video captions', 'New words from a video', 'Sentence audio']);
    const noCaptions = await renderView(browserName, { state: 'free', entry: 'header', perks: { ...PERKS, captions: null } });
    assert.deepEqual(noCaptions.rows.map((row) => row.title), ['Explain a sentence', 'Sentence audio']);
  });
}
