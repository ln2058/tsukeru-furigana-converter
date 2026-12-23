// Page text sent to the backend (content-dom): text that keeps changing slows down but always ends
// with its latest text, subtitle lines are never slowed, a result that cannot be placed is not
// retried forever, and a finished block on a long page still gets furigana when its text changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const TEXT = 3;
const ELEMENT = 1;

/** The top-level function `name` from a content script's source. */
function pick(source, name) {
  const start = source.search(new RegExp(`^(async )?function ${name}\\(`, 'm'));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n}\n', start) + 3);
}

function load(browserName) {
  const source = readFileSync(new URL(`../${browserName}/js/content-dom.js`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const constants = source.slice(source.indexOf('// Waits before sending page text'), source.indexOf('const DICTIONARY_MAX_SENSES'));
  const pacing = source.slice(source.indexOf('let textChangePace'), source.indexOf('function enqueueDynamicTargets'));
  const clock = { now: 0, timers: new Map(), id: 0 };
  const sandbox = {
    Node: { TEXT_NODE: TEXT, ELEMENT_NODE: ELEMENT },
    JAPANESE_CHAR_RE: /[぀-ヿ㐀-鿿]/,
    getMonotonicNow: () => clock.now,
    setTimeout: (callback, ms) => { clock.id += 1; clock.timers.set(clock.id, { callback, at: clock.now + ms }); return clock.id; },
    clearTimeout: (id) => clock.timers.delete(id),
    SITE_CONFIGS: { default: { debounceDelay: 1000, selectors: [] } },
    currentSite: 'default',
    longPageMode: true,
    lifecycleGeneration: 1,
    dynamicContainer: 'page',
    dynamicDrainContainer: null,
    dynamicSettings: { watchDynamic: true },
    dynamicProcessingOperation: null,
    dynamicDrainTimer: null,
    dynamicPendingTargets: new Set(),
    viewportVisibleBlocks: new Set(),
    viewportNearbyBlocks: new Set(),
    longPageBlockByElement: new Map(),
    intersectionObserver: null,
    cleanupPending: false,
    drains: [],
    isDynamicWorkCurrent: () => true,
    isExtensionOwnedElement: () => false,
    isManagedWrapperNode: () => false,
    isOwnedTextReplacementMutation: () => false,
    registerLongPageBlocks: () => [],
    getRegisteredLongPageBlockForNode: (node) => node.record,
    getLongPageRecordForTarget: (node) => node.record,
    hasOwnedLongPageText: (record) => Boolean(record.left || record.hidden),
    walkOwnedLongPageTextNodes: (record, callback) => { if (record.left) callback({ textContent: record.left }); },
  };
  const names = ['isLongPageBlockInBuffer', 'getOwnedLongPageText', 'canRetryPlacement', 'finalizeLongPageBatch', 'processLongPageMutations'];
  vm.runInNewContext(`${constants}${names.map((name) => pick(source, name)).join('')}
function drainDynamicQueue() { drains.push(getMonotonicNow()); }
${pacing}
globalThis.api = { noteTextChange, isTextChangeDue, clearTextChangeDue, noteTextSent, noteTextSettled, scheduleDynamicDrain,
  getNextDynamicDrainDelay, scheduleWaitingTextChanges, finalizeLongPageBatch, processLongPageMutations };`, sandbox);

  const advance = (ms) => {
    const end = clock.now + ms;
    for (;;) {
      const next = [...clock.timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      clock.timers.delete(next[0]);
      clock.now = next[1].at;
      next[1].callback();
    }
    clock.now = end;
  };
  return { sandbox, api: sandbox.api, clock, advance, source };
}

/** Change an element's text every `every` ms for `total` ms; answers when its text was sent (each request takes 100 ms). */
function sendsFor({ api, clock }, every, total, baseDelay = 400) {
  const element = { nodeType: ELEMENT };
  const sent = [];
  let pending = false;
  let settleAt = null;
  const start = clock.now;
  for (; clock.now < start + total; clock.now += 10) {
    const elapsed = clock.now - start;
    if (settleAt !== null && clock.now >= settleAt) { api.noteTextSettled([element]); settleAt = null; }
    if (elapsed % every === 0) { api.noteTextChange(element, baseDelay); pending = true; }
    if (pending && settleAt === null && api.isTextChangeDue(element)) {
      api.clearTextChangeDue(element);
      api.noteTextSent([element]);
      sent.push(elapsed);
      pending = false;
      settleAt = clock.now + 100;
    }
  }
  return sent;
}

const record = (left = '') => {
  const element = { nodeType: ELEMENT, isConnected: true };
  return { element, state: 'waiting', left };
};
const track = (sandbox, item) => {
  sandbox.longPageBlockByElement.set(item.element, item);
  sandbox.viewportVisibleBlocks.add(item.element);
};
const textMutation = (item, text) => ({ type: 'characterData', target: { nodeType: TEXT, textContent: text, parentElement: item.element, record: item } });

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} a fast countdown is sent once a second at first, then less and less often`, () => {
    const sent = sendsFor(load(browserName), 100, 60000);
    const gaps = sent.slice(1).map((at, index) => at - sent[index]);
    assert.ok(gaps.every((gap) => gap >= 990), `at least a second apart: ${gaps}`);
    assert.ok(gaps.at(-1) >= 7900 && gaps.at(-1) <= 8200, `slowest pace: ${gaps}`);
    assert.ok(sent.length <= 13, `${sent.length} requests in a minute`);
  });

  test(`${browserName} subtitle lines a few seconds apart are never slowed down`, () => {
    const sent = sendsFor(load(browserName), 2500, 60000);
    assert.equal(sent.length, 24);
    assert.ok(sent.every((at) => at % 2500 <= 410), `each line within the usual wait: ${sent}`);
  });

  test(`${browserName} constant changes cannot postpone a send, and text that stops changing is sent`, () => {
    const { api, clock } = load(browserName);
    const element = { nodeType: ELEMENT };
    for (; clock.now < 390; clock.now += 10) api.noteTextChange(element, 400);
    assert.equal(api.isTextChangeDue(element), false);
    clock.now = 400;
    assert.equal(api.isTextChangeDue(element), true);
  });

  test(`${browserName} an earlier send replaces a later one, and a slowed block does not hold up the others`, () => {
    const { sandbox, api, advance } = load(browserName);
    const ticker = record('秒');
    const nearby = record('文章');
    api.noteTextSent([ticker.element]);
    api.noteTextChange(ticker.element, 400);
    sandbox.dynamicPendingTargets.add(ticker.element);
    api.scheduleDynamicDrain({}, 'page', 1, api.getNextDynamicDrainDelay());
    advance(100);
    sandbox.dynamicPendingTargets.add(nearby.element);
    api.scheduleDynamicDrain({}, 'page', 1, api.getNextDynamicDrainDelay());
    advance(400);
    assert.deepEqual([...sandbox.drains], [500], 'the nearby block, not the ticker, sets the time');
    sandbox.dynamicPendingTargets.delete(nearby.element);
    api.scheduleWaitingTextChanges({}, 'page', 1);
    advance(600);
    assert.deepEqual([...sandbox.drains], [500, 1000], 'then the ticker, a second after it was last sent');
  });

  test(`${browserName} a result that cannot be placed is tried three times, then again only when the text changes`, () => {
    const { sandbox, api } = load(browserName);
    const block = record('第一話');
    track(sandbox, block);
    const settle = () => api.finalizeLongPageBatch({ touchedBlocks: new Set([block]) }, { generation: 1 });
    const states = [];
    for (let attempt = 0; attempt < 3; attempt += 1) { settle(); states.push(block.state); }
    assert.deepEqual(states, ['queued', 'queued', 'failed']);
    assert.equal(sandbox.dynamicPendingTargets.size, 0);
    block.left = '第二話';
    api.processLongPageMutations([textMutation(block, '第二話')], {}, 'page', 1);
    assert.equal(block.state, 'queued');
    settle();
    assert.equal(block.state, 'queued', 'new text gets its own tries');
  });

  test(`${browserName} hidden text left in a block is not counted as a failed try`, () => {
    const { sandbox, api } = load(browserName);
    const block = Object.assign(record(), { hidden: true });
    track(sandbox, block);
    for (let round = 0; round < 5; round += 1) api.finalizeLongPageBatch({ touchedBlocks: new Set([block]) }, { generation: 1 });
    assert.equal(block.state, 'queued');
  });

  test(`${browserName} a finished block on a long page is sent again when its Japanese text changes`, () => {
    const { sandbox, api } = load(browserName);
    const block = record();
    track(sandbox, block);
    api.finalizeLongPageBatch({ touchedBlocks: new Set([block]) }, { generation: 1 });
    assert.equal(block.state, 'complete');
    api.processLongPageMutations([textMutation(block, '12:34')], {}, 'page', 1);
    assert.equal(block.state, 'complete', 'a clock without Japanese is ignored');
    api.processLongPageMutations([textMutation(block, '新しい文章')], {}, 'page', 1);
    assert.equal(block.state, 'queued');
    assert.ok(sandbox.dynamicPendingTargets.has(block.element));
  });

  test(`${browserName} the first screen of a long page is still sent at once`, () => {
    const { source } = load(browserName);
    assert.match(pick(source, 'updateLongPageViewport'), /longPageFirstWorkState === 'pending' \? 0 : getNextDynamicDrainDelay\(\)/);
    assert.match(pick(source, 'drainLongPageQueue'), /batch\.full \? 0 : getNextDynamicDrainDelay\(\)/);
  });
}
