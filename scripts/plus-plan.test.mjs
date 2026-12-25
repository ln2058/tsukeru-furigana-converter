// Tsukeru Plus: the daily page characters (bg-plan), the AI-reading pass and
// figures (bg-api), and the popup's Plus view (popup-plus).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const DAY = 24 * 60 * 60 * 1000;
const NOON = Date.UTC(2026, 11, 24, 12);
const LIMITS = { guest: 20000, free: 50000 };
const plain = (value) => JSON.parse(JSON.stringify(value));

function area(map = new Map()) {
  return {
    map,
    async get(key) {
      if (key && typeof key === 'object') return Object.fromEntries(Object.entries(key).map(([name, fallback]) => [name, map.has(name) ? map.get(name) : fallback]));
      return map.has(key) ? { [key]: structuredClone(map.get(key)) } : {};
    },
    async set(items) { for (const [key, value] of Object.entries(items)) map.set(key, structuredClone(value)); },
  };
}

function strip(source) {
  return source.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
}

function loadPlan(browser, { state = 'free', pageChars = LIMITS, now = NOON } = {}) {
  const local = area();
  const session = area();
  class FakeDate extends Date { static now() { return clock.now; } }
  const clock = { now };
  const sandbox = {
    setTimeout, clearTimeout, Promise, structuredClone, Date: FakeDate,
    getSupporterStatus: async () => ({ state }),
    getPlusPerks: async () => ({ pageChars }),
    localDay: (at) => new Date(at).toISOString().slice(0, 10),
    chrome: { storage: { local, session } },
  };
  vm.runInNewContext(`${strip(readFileSync(new URL(`../${browser}/js/bg-plan.js`, import.meta.url), 'utf8'))}
globalThis.api = { admitPage, notePageChars, pageAllowance, startPageGrace };`, sandbox);
  return { api: sandbox.api, clock };
}

const PAGE_A = 'a'.repeat(32);
const PAGE_B = 'b'.repeat(32);

for (const browser of ['chrome', 'firefox']) {
  test(`${browser} a started page finishes past the limit, and a new page is refused with one full prompt a day`, async () => {
    const { api, clock } = loadPlan(browser);
    assert.equal((await api.admitPage(PAGE_A, clock.now)).open, true);
    await api.notePageChars(60000);
    assert.equal((await api.admitPage(PAGE_A, clock.now)).open, true, 'the page already started');
    const first = await api.admitPage(PAGE_B, clock.now);
    assert.deepEqual([first.open, first.allowance.prompt, first.allowance.limit], [false, 'full', 50000]);
    assert.equal((await api.admitPage('c'.repeat(32), clock.now)).allowance.prompt, 'note');
    clock.now += DAY;
    assert.equal((await api.admitPage(PAGE_B, clock.now)).open, true, 'a new day');
  });

  test(`${browser} Plus has no page limit, and nobody has one while Plus is not offered or in the first days`, async () => {
    for (const options of [{ state: 'supporter' }, { pageChars: null }]) {
      const { api, clock } = loadPlan(browser, options);
      await api.notePageChars(900000);
      assert.equal((await api.admitPage(PAGE_A, clock.now)).open, true);
    }
    const { api, clock } = loadPlan(browser, { state: 'none' });
    await api.startPageGrace();
    await api.notePageChars(900000);
    assert.equal((await api.admitPage(PAGE_A, clock.now)).open, true);
    clock.now += 3 * DAY + 1;
    await api.notePageChars(20000);
    await api.startPageGrace();
    assert.equal((await api.admitPage(PAGE_B, clock.now)).open, false, 'the first days are given once');
  });

  test(`${browser} the AI pass goes with page text only for a paid plan or a running trial, and the account token never does`, async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = `v2.${'a'.repeat(32)}.1.${now + 86400}.${'b'.repeat(64)}`;
    const aiPass = `p1.plus.${'c'.repeat(32)}.${now + 20000}.${'d'.repeat(64)}`;
    const run = async (answer, sync = {}) => {
      const requests = [];
      const local = area(new Map([['tsukeruSupporter', { plan: answer.plan, token, expiresAt: now + 86400, checkedAt: Date.now() }]]));
      const sandbox = {
        console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
        setTimeout, clearTimeout, URL, Blob, Response, Headers, FormData, TextEncoder, TextDecoder, AbortController, crypto, structuredClone,
        kata2hira: (text) => text, normalizeDiscoverFeed: () => null,
        sha256Hash: async (text) => `h:${text}`, cacheGet: async () => null,
        cacheSet: async (key) => { sandbox.kept.push(key); }, kept: [],
        definitionCache: new Map(), DEFINITION_CACHE_TTL: 1, localizedCacheGet: async () => null, localizedCacheSet: async () => {},
        chrome: { runtime: { getManifest: () => ({ version: '5.0.0' }), getURL: (path) => path }, storage: { local, sync: area(new Map(Object.entries(sync))), session: area() }, i18n: { getUILanguage: () => 'en' } },
        fetch: async (url, options = {}) => {
          requests.push({ url: String(url), headers: { ...options.headers } });
          const json = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
          if (String(url).endsWith('/plan')) return json({ ok: true, ...answer });
          if (String(url).endsWith('/nonce')) return json({ nonce: 'n', expires_in: 300 });
          return json({ html: '__TSUKERU_SPLIT_1__<ruby>本<rt>ほん</rt></ruby>', ai: { active: Boolean(options.headers['x-tsukeru-pass']), checked: 1, eligible: 2, improved: 1, limit_reached: false } });
        },
      };
      vm.runInNewContext(`${strip(readFileSync(new URL(`../${browser}/js/bg-api.js`, import.meta.url), 'utf8'))}
globalThis.api = { handleFuriganaRequest, extensionPlan };`, sandbox);
      const result = await sandbox.api.handleFuriganaRequest({ textContent: '__TSUKERU_SPLIT_1__本', settings: {} });
      const page = requests.find((request) => request.url.endsWith('/furigana'));
      assert.equal(page.headers['x-tsukeru-supporter'], undefined);
      assert.equal(page.headers['x-tsukeru-ai'], '1');
      return { pass: page.headers['x-tsukeru-pass'], result, kept: sandbox.kept, plan: await sandbox.api.extensionPlan() };
    };
    const plus = await run({ plan: 'supporter', tier: 'plus', trial_until: null, ai_pass: { token: aiPass, expires_at: now + 20000 } });
    assert.equal(plus.pass, aiPass);
    assert.equal(plus.plan, 'plus');
    const trial = await run({ plan: 'supporter', tier: 'plus', trial_until: now + 86400, ai_pass: null });
    assert.equal(trial.plan, 'trial', 'a trial is counted apart from paid Plus');
    assert.equal(trial.pass, undefined, 'a server that gives trials no pass');
    const trialPass = aiPass.replace('.plus.', '.trial.');
    const taste = await run({ plan: 'supporter', tier: 'plus', trial_until: now + 86400, ai_pass: { token: trialPass, expires_at: now + 20000 } });
    assert.equal(taste.pass, trialPass);
    const ended = await run({ plan: 'supporter', tier: 'plus', trial_until: now - 10, ai_pass: { token: trialPass, expires_at: now + 20000 } });
    assert.equal(ended.pass, undefined);
    assert.deepEqual(plain(plus.result.ai), { active: true, checked: 1, eligible: 2, improved: 1, limitReached: false });
    assert.equal(plus.result.sentChars, 1);
    assert.deepEqual(plus.kept, ['h:本|hiragana|0|ai'], 'checked readings are kept apart');
    const off = await run({ plan: 'supporter', tier: 'plus', ai_pass: { token: aiPass, expires_at: now + 20000 } }, { aiReadings: false });
    assert.equal(off.pass, undefined);
    const free = await run({ plan: 'free', tier: 'free', trial_available: true, ai_pass: null });
    assert.equal(free.pass, undefined);
    assert.deepEqual(free.kept, ['h:本|hiragana|0'], 'as every earlier version kept them');
  });

  test(`${browser} the Plus view puts pages first for Japanese readers and video first for learners`, () => {
    const sandbox = {
      Promise, Date, Math, Number,
      TsukeruI18n: { language: () => 'es', websiteUrl: (path) => path },
      t: (_key, _values, fallback) => fallback,
      getActiveTab: async () => null, showNotice() {}, chrome: { runtime: {} }, document: {},
    };
    vm.runInNewContext(`${strip(readFileSync(new URL(`../${browser}/js/popup-plus.js`, import.meta.url), 'utf8'))}
globalThis.api = { plusRows, orderPlusRows, planLink };`, sandbox);
    const perks = {
      offered: true, pageChars: LIMITS, aiWords: { plus: 5000, supporter: 10000 }, captions: { free: 30, guest: 5 },
      explain: { free: 3, plus: 30, supporter: 50 }, dictionary: { free: 10, plus: 100, supporter: 200 }, anki: { free: 30, plus: 1000, supporter: 2000 },
    };
    const rows = sandbox.api.plusRows(perks);
    const order = (language) => plain(sandbox.api.orderPlusRows(rows, language).map((row) => row.id));
    assert.deepEqual(order('ja').slice(0, 3), ['ai', 'pages', 'video']);
    assert.deepEqual(order('es').slice(0, 3), ['video', 'words', 'ai']);
    // A switched-off feature leaves its row out.
    assert.ok(!sandbox.api.plusRows({ ...perks, aiWords: null, pageChars: null }).some((row) => ['ai', 'pages'].includes(row.id)));
    // Until the figures say Plus is on sale, links stay on the pricing page.
    assert.equal(sandbox.api.planLink('extension_ai').href, '/pricing?from=tsukeru&placement=extension_ai');
  });
}
