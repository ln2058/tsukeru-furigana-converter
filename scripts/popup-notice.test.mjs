import { loadI18n } from './i18n-harness.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const { readFileSync } = process.getBuiltinModule('fs');

function fakeNotice() {
  const label = { textContent: '' };
  const message = { textContent: '' };
  const attributes = {};
  return {
    hidden: true,
    dataset: {},
    label,
    message,
    attributes,
    setAttribute: (name, value) => { attributes[name] = value; },
    querySelector: (selector) => (selector === '.popup-notice-label' ? label : message),
  };
}

function loadNotices(browserName) {
  const fileUrl = new URL(`../${browserName}/js/popup-settings.js`, import.meta.url);
  const source = readFileSync(fileUrl, 'utf8')
    .replace(/import\s*\{[\s\S]*?\}\s*from\s*'[^']+';/g, '')
    .replaceAll('export ', '');
  const notice = fakeNotice();
  const sandbox = {
    console,
    chrome: { i18n: { getMessage: () => '' } },
    document: { getElementById: (id) => (id === 'status' ? notice : null) },
  };
  loadI18n(sandbox, browserName);
  vm.runInNewContext(source, sandbox, { filename: fileUrl.pathname });
  return { sandbox, notice };
}

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} a closed limit countdown stays closed, but a new error still shows`, () => {
    const { sandbox, notice } = loadNotices(browserName);

    sandbox.showNotice('Furigana paused. Try again in 30s.', 'limit');
    assert.equal(notice.hidden, false);
    assert.equal(notice.dataset.status, 'limit');
    assert.equal(notice.label.textContent, 'Limit');
    assert.equal(notice.attributes.role, 'status');

    sandbox.hideNotice({ dismissed: true });
    sandbox.showNotice('Furigana paused. Try again in 29s.', 'limit', { refresh: true });
    assert.equal(notice.hidden, true, 'the next countdown tick does not reopen it');

    sandbox.showNotice('Could not reach the page.', 'error');
    assert.equal(notice.hidden, false);
    assert.equal(notice.dataset.status, 'error');
    assert.equal(notice.attributes.role, 'alert');

    // The end of a countdown only removes a limit notice, never an error.
    sandbox.hideNotice({ kind: 'limit' });
    assert.equal(notice.hidden, false);
  });
}

// The caption tip (4.8.6): a quiet notice that never replaces another, and never returns once closed.
for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} the caption tip shows once, quietly, and only for a video with Japanese captions turned off`, async () => {
    const { sandbox, notice } = loadNotices(browserName);
    const local = new Map();
    let hint = 'track_off';
    const asked = [];
    sandbox.chrome.storage = { local: { get: async (key) => (local.has(key) ? { [key]: local.get(key) } : {}) } };
    sandbox.chrome.tabs = {
      query: async () => [{ id: 7, url: 'https://www.youtube.com/watch?v=x' }],
      sendMessage: async (tabId, message, options) => { asked.push([tabId, message, options]); return { hint }; },
    };

    await sandbox.showCaptionTip();
    assert.equal(notice.hidden, false);
    assert.equal(notice.dataset.status, 'info');
    assert.equal(notice.label.textContent, 'Tip');
    assert.equal(notice.attributes.role, 'status', 'a tip is not an alert');
    assert.match(notice.message.textContent, /Japanese captions/);
    assert.equal(notice.dataset.once, 'captionTipDone', 'closing it is remembered');
    assert.deepEqual(JSON.parse(JSON.stringify(asked[0])), [7, { action: 'getCaptionHint' }, { frameId: 0 }]);

    // Another notice replaces it, and forgets the tip's close.
    sandbox.showNotice('Could not reach the page.', 'error');
    assert.equal(notice.dataset.once, undefined);
    await sandbox.showCaptionTip();
    assert.equal(notice.dataset.status, 'error', 'a tip never covers another notice');

    notice.hidden = true;
    hint = '';
    await sandbox.showCaptionTip();
    assert.equal(notice.hidden, true, 'no tip without Japanese captions turned off');

    hint = 'track_off';
    local.set('captionTipDone', true);
    await sandbox.showCaptionTip();
    assert.equal(notice.hidden, true, 'closed once, or captions found: never again');

    const settings = readFileSync(new URL(`../${browserName}/js/popup-settings.js`, import.meta.url), 'utf8');
    assert.match(settings, /if \(once === CAPTION_TIP_DONE_KEY\) chrome\.storage\.local\.set\(\{ \[CAPTION_TIP_DONE_KEY\]: true \}\)/);
    const background = readFileSync(new URL(`../${browserName}/background.js`, import.meta.url), 'utf8');
    assert.match(background, /if \(message\.result === 'found'\) chrome\.storage\.local\.set\(\{ \[CAPTION_TIP_DONE_KEY\]: true \}\)/);
  });
}

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} the caption tip is checked again once Apply turns furigana on`, () => {
    const settings = readFileSync(new URL(`../${browserName}/js/popup-settings.js`, import.meta.url), 'utf8');
    const apply = settings.slice(settings.indexOf('async function applyFuriganaToPage'), settings.indexOf('async function clearFuriganaFromPage'));
    const success = apply.slice(apply.indexOf('if (response?.ok) {'), apply.indexOf('} else {', apply.indexOf('if (response?.ok) {')));
    assert.match(success, /void showCaptionTip\(\);/);
  });
}
