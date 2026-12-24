import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const { readFileSync } = process.getBuiltinModule('fs');

function response(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    headers: { get(name) { return headers[name] || headers[name.toLowerCase()] || ''; } },
    async json() {
      if (body === Symbol.for('invalid-json')) throw new Error('invalid json');
      return body;
    },
    async blob() { return new Blob([JSON.stringify(body)]); },
  };
}

function loadApi(browserName, route, { cacheLimit = 200, storage = null, manifestVersion = null, randomUUID = null, uiLanguage = null } = {}) {
  const apiUrl = new URL(`../${browserName}/js/bg-api.js`, import.meta.url);
  let source = readFileSync(apiUrl, 'utf8')
    .replace(/import\s+\{[\s\S]*?\}\s+from\s+'\.\/bg-cache\.js';\s*/m, '')
    .replace(/import\s+\{[\s\S]*?\}\s+from\s+'\.\/utils\.js';\s*/m, '')
    .replace(/import\s+\{[\s\S]*?\}\s+from\s+'\.\/discover\.js';\s*/m, '')
    .replace(/^export\s+/gm, '');
  source = source.replace(
    'const BACKGROUND_DEFINITION_CACHE_MAX_ENTRIES = 200;',
    `const BACKGROUND_DEFINITION_CACHE_MAX_ENTRIES = ${cacheLimit};`
  );
  source = `
    const definitionCache = new Map();
    const DEFINITION_CACHE_TTL = 300000;
    async function sha256Hash() { return 'hash'; }
    async function cacheGet() { return null; }
    async function cacheSet() {}
    const translations = new Map();
    async function localizedCacheGet(key) { return translations.get(key); }
    async function localizedCacheSet(key, data) { translations.set(key, data); }
    function kata2hira(value) { return value || ''; }
  ${source}
    globalThis.__api = {
      lookupDefinition,
      lookupLocalizedDefinition,
      getLocalizedDefinitionCacheKey,
      fetchKanjiBreakdown,
      normalizeDefinitionLookupArgs,
      getDefinitionCacheKey,
      requestExtensionJson,
      fetchWithCooldown,
      getRateLimitState,
      handleReportReadingError,
      fetchFromAPI,
      getExtensionDayId: _getExtensionDayId,
      getExtensionWeekId: _getExtensionWeekId,
      isoWeek: _isoWeek,
      storeSupporterHandoff,
      supporterHeaders,
      hasSupporterToken,
      getAccountToken,
      supporterRefreshDue,
      getSupporterPlan,
      getSupporterStatus,
      fetchSentenceAudio,
      fetchSentenceExplanation,
      getSupporterPerks,
      cleanSupporterPerks,
    };
  `;
  const calls = [];
  const sandbox = {
    console: { info() {}, warn() {}, error() {} },
    crypto: { randomUUID: randomUUID || (() => `${browserName}-session`) },
    URL,
    FormData,
    Blob,
    fetch: (url, options) => {
      calls.push({ url: String(url), options });
      return Promise.resolve(route(new URL(String(url)), options));
    },
    chrome: storage || manifestVersion || uiLanguage
      ? {
        ...(storage && { storage: { local: storage } }),
        ...(manifestVersion && { runtime: { getManifest: () => ({ version: manifestVersion }) } }),
        ...(uiLanguage && { i18n: { getUILanguage: () => uiLanguage } }),
      }
      : undefined,
  };
  vm.runInNewContext(source, sandbox, { filename: apiUrl.pathname });
  return { api: sandbox.__api, calls };
}

function queuedRoute(nonNonceResponses, nonceResponses = [response(200, { nonce: 'nonce-1', expires_in: 600 })]) {
  return (url) => {
    if (url.pathname === '/api/extension/nonce') return nonceResponses.shift() || response(500, { error: 'missing nonce fixture' });
    return nonNonceResponses.shift() || response(500, { error: 'missing response fixture' });
  };
}

function memoryStorage() {
  const values = {};
  return {
    values,
    async get(key) { return key in values ? { [key]: values[key] } : {}; },
    async set(entries) { Object.assign(values, entries); },
    async remove(key) { delete values[key]; },
  };
}

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} keeps the website's Supporter token for the plan check only`, async () => {
    const now = Date.now();
    const expiresAt = Math.floor(now / 1000) + 3 * 86_400;
    const token = `v2.${'a'.repeat(32)}.0.${expiresAt}.${'b'.repeat(64)}`;
    const storage = memoryStorage();
    const routes = [
      response(200, { ok: true, plan: 'supporter' }),
      response(200, { html: '<ruby>猫</ruby>' }, { 'content-type': 'application/json' }),
      response(401, { ok: false, error: 'invalid_token' }),
    ];
    const { api, calls } = loadApi(browserName, queuedRoute(routes), { storage });

    assert.equal(await api.supporterRefreshDue(now), true);
    await assert.rejects(api.storeSupporterHandoff({ plan: 'supporter', token: 'forged', expiresAt }, now));
    assert.deepEqual({ ...(await api.supporterHeaders(now)) }, {});
    assert.equal(await api.hasSupporterToken(now), false);
    assert.deepEqual({ ...(await api.getSupporterStatus(now)) }, { state: 'none' });

    const first = await api.storeSupporterHandoff({ plan: 'supporter', token, expiresAt }, now);
    assert.deepEqual({ ...first }, { plan: 'supporter', changed: true }, 'a new connection is confirmed once');
    const again = await api.storeSupporterHandoff({ plan: 'supporter', token, expiresAt }, now);
    assert.equal(again.changed, false, 'later visits stay quiet');
    assert.deepEqual({ ...(await api.getSupporterStatus(now)) }, { state: 'supporter', checkedAt: now, expiresAt, tier: 'supporter', trialUntil: null });
    assert.equal(await api.hasSupporterToken(now), true, 'known without a request');
    assert.equal(await api.supporterRefreshDue(now), false, 'checked at most daily');
    assert.equal(await api.supporterRefreshDue(now + 86_400_000), true);
    assert.equal(await api.getSupporterPlan(now), 'supporter');
    const planCall = calls.find(({ url }) => url.endsWith('/api/extension/plan'));
    assert.equal(planCall.options.headers['x-tsukeru-supporter'], token);
    assert.equal(planCall.options.credentials, 'omit');

    await api.fetchFromAPI('猫', {}, '');
    const furiganaCall = calls.find(({ url }) => url.endsWith('/api/extension/furigana'));
    assert.equal(furiganaCall.options.headers['x-tsukeru-supporter'], undefined, 'furigana stays anonymous');

    // A live token the backend refuses was disconnected on the website: it is
    // dropped, and website visits leave it disconnected until the popup's Connect.
    assert.equal(await api.getSupporterPlan(now + 2 * 3_600_000, { fresh: true }), 'free');
    assert.deepEqual({ ...storage.values.tsukeruSupporter }, { plan: 'disconnected', checkedAt: now + 2 * 3_600_000 });
    assert.equal(await api.hasSupporterToken(now), false);
    assert.equal(await api.supporterRefreshDue(now + 3 * 86_400_000), false);
    assert.deepEqual({ ...(await api.getSupporterStatus(now)) }, { state: 'disconnected' });
    const ignored = await api.storeSupporterHandoff({ plan: 'supporter', token, expiresAt }, now);
    assert.equal(ignored.changed, false, 'an automatic recheck cannot reconnect');
    assert.equal((await api.getSupporterStatus(now)).state, 'disconnected');
    const reconnected = await api.storeSupporterHandoff({ plan: 'supporter', token, expiresAt }, now, { connect: true });
    assert.equal(reconnected.changed, true, 'reconnecting is confirmed');
  });

  test(`${browserName} sentence audio needs an account token and reports refusals by code`, async () => {
    const now = Date.now();
    const expiresAt = Math.floor(now / 1000) + 3 * 86_400;
    const token = `v2.${'e'.repeat(32)}.0.${expiresAt}.${'f'.repeat(64)}`;
    const storage = memoryStorage();
    const routes = [
      response(429, { ok: false, error: 'monthly_limit' }),
      response(401, { ok: false, error: 'invalid_token' }),
    ];
    const { api, calls } = loadApi(browserName, queuedRoute(routes), { storage });

    await assert.rejects(api.fetchSentenceAudio('今日はいい天気ですね。'), { code: 'account_required' });
    assert.equal(calls.length, 0, 'no request without a token');

    await api.storeSupporterHandoff({ plan: 'supporter', token, expiresAt }, now);
    await assert.rejects(api.fetchSentenceAudio(' 今日はいい天気ですね。 '), { code: 'monthly_limit', status: 429 });
    const call = calls.find(({ url }) => url.endsWith('/api/extension/tts'));
    assert.equal(call.options.method, 'POST');
    assert.equal(call.options.headers['x-tsukeru-supporter'], token);
    assert.equal(call.options.credentials, 'omit');
    assert.deepEqual(JSON.parse(call.options.body), { text: '今日はいい天気ですね。' });

    // A rejected live token was disconnected; only Connect hands over a new one.
    await assert.rejects(api.fetchSentenceAudio('今日はいい天気ですね。'), { code: 'account_required' });
    assert.equal(storage.values.tsukeruSupporter.plan, 'disconnected');
    assert.equal(storage.values.tsukeruSupporter.token, undefined);
  });

  test(`${browserName} explains sentences only with an account token, as bounded plain text`, async () => {
    const now = Date.now();
    const expiresAt = Math.floor(now / 1000) + 3 * 86_400;
    const token = `v2.${'e'.repeat(32)}.0.${expiresAt}.${'f'.repeat(64)}`;
    const storage = memoryStorage();
    const json = { 'content-type': 'application/json' };
    const routes = [
      response(200, {
        ok: true,
        explanation: {
          translation: 'The weather is nice today.',
          points: [{ japanese: 'ですね', explanation: 'It asks for agreement.' }, { japanese: '', explanation: 'dropped' }],
          note: '',
          extra: '<b>ignored</b>',
        },
        allowance: { plan: 'supporter', used: 1, limit: 50 },
      }, json),
      response(429, { ok: false, error: 'daily_limit' }, json),
      response(401, { ok: false, error: 'invalid_token' }, json),
    ];
    const { api, calls } = loadApi(browserName, queuedRoute(routes), { storage });

    await assert.rejects(api.fetchSentenceExplanation('今日はいい天気ですね。', 'ko'), { code: 'account_required' });
    assert.equal(calls.length, 0, 'no request without a token');

    await api.storeSupporterHandoff({ plan: 'supporter', token, expiresAt }, now);
    const result = await api.fetchSentenceExplanation(' 今日はいい天気ですね。 ', 'zh-TW');
    assert.deepEqual(JSON.parse(JSON.stringify(result)), {
      explanation: {
        translation: 'The weather is nice today.',
        points: [{ japanese: 'ですね', explanation: 'It asks for agreement.' }],
        note: '',
      },
      limit: 50,
      left: null,
    });
    const call = calls.find(({ url }) => url.endsWith('/api/extension/explain'));
    assert.equal(call.options.headers['x-tsukeru-supporter'], token);
    assert.equal(call.options.credentials, 'omit');
    assert.deepEqual(JSON.parse(call.options.body), { text: '今日はいい天気ですね。', locale: 'zh-TW' });

    await assert.rejects(api.fetchSentenceExplanation('今日はいい天気ですね。', 'de'), { code: 'daily_limit', status: 429 });
    assert.equal(JSON.parse(calls.at(-1).options.body).locale, 'en', 'unknown languages ask for English');
    // A rejected live token was disconnected; only Connect hands over a new one.
    await assert.rejects(api.fetchSentenceExplanation('今日はいい天気ですね。', 'en'), { code: 'account_required' });
    assert.equal(storage.values.tsukeruSupporter.plan, 'disconnected');
  });

  test(`${browserName} answers an explanation it already has from this device, per language`, async () => {
    const now = Date.now();
    const expiresAt = Math.floor(now / 1000) + 3 * 86_400;
    const token = `v2.${'c'.repeat(32)}.0.${expiresAt}.${'d'.repeat(64)}`;
    const json = { 'content-type': 'application/json' };
    const explained = (translation) => response(200, {
      ok: true,
      explanation: { translation, points: [], note: '' },
      allowance: { plan: 'free', used: 1, limit: 3 },
    }, json);
    const { api, calls } = loadApi(browserName, queuedRoute([explained('It is raining.'), explained('비가 와요.')]), { storage: memoryStorage() });
    await api.storeSupporterHandoff({ plan: 'free', token, expiresAt }, now);
    const explains = () => calls.filter(({ url }) => url.endsWith('/api/extension/explain')).length;

    const first = await api.fetchSentenceExplanation('雨が降っている。', 'en');
    assert.equal(first.left, 2, 'a free account sees how many are left this week');
    const again = await api.fetchSentenceExplanation(' 雨が降っている。 ', 'en');
    assert.equal(again.explanation.translation, 'It is raining.');
    assert.equal(again.left, null, 'nothing was asked, so the count is not known');
    assert.equal(explains(), 1, 'the second press uses no request and no try');

    const korean = await api.fetchSentenceExplanation('雨が降っている。', 'ko');
    assert.equal(korean.explanation.translation, '비가 와요.');
    assert.equal(explains(), 2, 'another display language asks again');
  });

  test(`${browserName} keeps the Supporter view's figures 12 hours and falls back to the last ones`, async () => {
    const json = { 'content-type': 'application/json' };
    const body = {
      ok: true,
      version: 1,
      sentence_audio: { free_weekly_sentences: 3, supporter_monthly_sentences: 570 },
      sentence_explain: { free_weekly: 3, supporter_daily: 50 },
      // A feature the server switched off, and one with a figure that is not a count.
      translated_dictionary: null,
      video_captions: { free_daily_minutes: 20, guest_preview_minutes: 3 },
      extra: { free_weekly: '<b>9</b>' },
    };
    const storage = memoryStorage();
    const routes = [
      response(200, body, json),
      response(503, { ok: false }, json),
      response(200, { ...body, version: 2 }, json),
    ];
    const { api, calls } = loadApi(browserName, queuedRoute(routes), { storage });
    const now = Date.now();
    const expected = {
      sentenceAudio: { free: 3, supporter: 570 },
      explain: { free: 3, supporter: 50 },
      dictionary: null,
      captions: { free: 20, guest: 3, supporter: null },
    };

    assert.deepEqual(JSON.parse(JSON.stringify(await api.getSupporterPerks(now))), expected);
    // An older server sends no caption minutes; the extension's own figures apply.
    assert.deepEqual({ ...api.cleanSupporterPerks({ ...body, video_captions: undefined }).captions }, { free: 30, guest: 5, supporter: null });
    assert.deepEqual({ ...api.cleanSupporterPerks({ ...body, video_captions: { free_daily_minutes: 99999, guest_preview_minutes: '5' } }).captions }, { free: 30, guest: 5, supporter: null });
    const call = calls.find(({ url }) => url.endsWith('/api/extension/supporter-perks'));
    assert.equal(call.options.credentials, 'omit');
    assert.equal(call.options.headers['x-tsukeru-supporter'], undefined, 'no account token');

    // Within 12 hours no request is made.
    assert.deepEqual(JSON.parse(JSON.stringify(await api.getSupporterPerks(now + 60_000))), expected);
    assert.equal(calls.filter(({ url }) => url.endsWith('/supporter-perks')).length, 1);

    // Later, a failed request and an unknown version keep the last good figures.
    const later = now + 13 * 60 * 60 * 1000;
    assert.deepEqual(JSON.parse(JSON.stringify(await api.getSupporterPerks(later))), expected);
    assert.deepEqual(JSON.parse(JSON.stringify(await api.getSupporterPerks(later))), expected);
    assert.equal(calls.filter(({ url }) => url.endsWith('/supporter-perks')).length, 3);

    // With nothing kept, an unusable answer gives no figures at all.
    const fresh = loadApi(browserName, queuedRoute([response(200, { ok: true, version: 2 }, json)]), { storage: memoryStorage() });
    assert.equal(await fresh.api.getSupporterPerks(now), null);
  });

  test(`${browserName} notices a website disconnect from the popup and before the daily renewal`, async () => {
    const now = Date.now();
    const expiresAt = Math.floor(now / 1000) + 3 * 86_400;
    const token = `v2.${'1'.repeat(32)}.0.${expiresAt}.${'2'.repeat(64)}`;
    const storage = memoryStorage();
    const routes = [
      response(200, { ok: true, plan: 'supporter' }),
      response(401, { ok: false, error: 'invalid_token' }),
      response(200, { ok: true, plan: 'supporter' }),
      response(401, { ok: false, error: 'invalid_token' }),
    ];
    const { api, calls } = loadApi(browserName, queuedRoute(routes), { storage });
    const planCalls = () => calls.filter(({ url }) => url.endsWith('/api/extension/plan')).length;

    await api.storeSupporterHandoff({ plan: 'supporter', token, expiresAt }, now);
    assert.equal(await api.getSupporterPlan(now), 'supporter');
    assert.equal(await api.getSupporterPlan(now + 60_000), 'supporter', 'other callers reuse the hourly answer');
    assert.equal(planCalls(), 1);
    // The popup's account card asks again within the hour.
    assert.equal(await api.getSupporterPlan(now + 60_000, { fresh: true }), 'free');
    assert.deepEqual({ ...(await api.getSupporterStatus(now + 60_000)) }, { state: 'disconnected' });

    // The daily renewal first checks the token, and renews only a connected browser.
    await api.storeSupporterHandoff({ plan: 'supporter', token, expiresAt }, now, { connect: true });
    assert.equal(await api.supporterRefreshDue(now + 86_400_000), true);
    assert.equal(await api.supporterRefreshDue(now + 86_400_000), false, 'a disconnected token is not renewed');
    assert.equal(storage.values.tsukeruSupporter.plan, 'disconnected');
    assert.equal(planCalls(), 4);
  });

  test(`${browserName} treats a token refused near its expiry as expired, renewed on the next visit`, async () => {
    const now = Date.now();
    const expiresAt = Math.floor(now / 1000) + 5 * 60;
    const token = `v2.${'3'.repeat(32)}.0.${expiresAt}.${'4'.repeat(64)}`;
    const storage = memoryStorage();
    const { api } = loadApi(browserName, queuedRoute([response(401, { ok: false, error: 'invalid_token' })]), { storage });

    await api.storeSupporterHandoff({ plan: 'supporter', token, expiresAt }, now);
    assert.equal(await api.getSupporterPlan(now, { fresh: true }), 'free');
    assert.deepEqual({ ...(await api.getSupporterStatus(now)) }, { state: 'expired' });
    assert.equal(await api.supporterRefreshDue(now), true);
  });

  test(`${browserName} keeps a free account's token, and an older Free answer without one`, async () => {
    const now = Date.now();
    const storage = memoryStorage();
    const routes = [response(200, { ok: true, plan: 'free' }), response(200, { ok: true, plan: 'supporter' })];
    const { api, calls } = loadApi(browserName, queuedRoute(routes), { storage });

    // An older website answered Free without a token: ask again on the next visit.
    await api.storeSupporterHandoff({ plan: 'free', token: 'ignored' }, now);
    assert.deepEqual({ ...storage.values.tsukeruSupporter }, {
      plan: 'free', checkedAt: now, tier: 'free', trialUntil: null, trialAvailable: false,
    });
    assert.deepEqual({ ...(await api.supporterHeaders(now)) }, {});
    assert.equal(await api.supporterRefreshDue(now + 30_000), true);
    assert.equal(await api.getSupporterPlan(now), 'free');

    const freeExpiresAt = Math.floor(now / 1000) + 3 * 86_400;
    const freeToken = `v2.${'a'.repeat(32)}.0.${freeExpiresAt}.${'b'.repeat(64)}`;
    await api.storeSupporterHandoff({ plan: 'free', token: freeToken, expiresAt: freeExpiresAt }, now);
    assert.deepEqual({ ...(await api.getAccountToken(now)) }, { account: true, supporter: false });
    assert.equal(await api.hasSupporterToken(now), false);
    assert.deepEqual({ ...(await api.supporterHeaders(now)) }, { 'x-tsukeru-supporter': freeToken });
    assert.deepEqual({ ...(await api.getSupporterStatus(now)) }, { state: 'free', checkedAt: now, trialAvailable: false });
    // Asked again on the next visit, after checking the account has not disconnected this browser.
    assert.equal(await api.supporterRefreshDue(now + 30_000), false);
    assert.equal(await api.supporterRefreshDue(now + 60_000), true);
    // An upgrade keeps the same token and now shows as Supporter.
    assert.equal(await api.getSupporterPlan(now + 60_000, { fresh: true }), 'supporter');
    assert.equal(storage.values.tsukeruSupporter.plan, 'supporter');
    assert.equal(storage.values.tsukeruSupporter.token, freeToken);
    assert.equal(calls.length, 2);

    const expiresAt = Math.floor(now / 1000) + 60;
    const token = `v2.${'c'.repeat(32)}.0.${expiresAt}.${'d'.repeat(64)}`;
    await api.storeSupporterHandoff({ plan: 'supporter', token, expiresAt }, now);
    assert.deepEqual({ ...(await api.supporterHeaders(now + 61_000)) }, {});
    assert.equal(await api.getSupporterPlan(now + 61_000), 'free');
    assert.equal(await api.supporterRefreshDue(now + 61_000), true);
    assert.deepEqual({ ...(await api.getSupporterStatus(now + 61_000)) }, { state: 'expired' });
    assert.equal(calls.length, 2, 'no request without a live token');
  });

  test(`${browserName} furigana requests carry a day ID that is replaced each UTC day`, async () => {
    // The first value becomes the per-worker session ID when the module loads;
    // the second is the day ID and the third the week ID.
    const ids = [
      `${browserName}-session`,
      '3f2b8c1e-9d4a-4b6f-8e2c-7a1d5b9c0e34',
      '5d1c7e3a-2b4f-4a6e-9c8d-1e3f5a7b9c0d',
      '9a6e2d10-5c3b-4f7a-a1e8-2b4c6d8e0f12',
    ];
    const storage = memoryStorage();
    const furigana = () => response(200, { html: '<ruby>猫</ruby>' }, { 'content-type': 'application/json' });
    const { api, calls } = loadApi(browserName, queuedRoute([furigana(), furigana()]), {
      storage,
      randomUUID: () => ids.shift() || 'not-a-uuid',
    });

    await api.fetchFromAPI('猫', {}, '');
    await api.fetchFromAPI('猫', {}, '');
    const furiganaCalls = calls.filter(({ url }) => url.endsWith('/api/extension/furigana'));
    assert.equal(furiganaCalls.length, 2);
    for (const call of furiganaCalls) {
      assert.equal(call.options.headers['x-extension-day-id'], '3f2b8c1e-9d4a-4b6f-8e2c-7a1d5b9c0e34');
    }
    const nonceCall = calls.find(({ url }) => url.endsWith('/api/extension/nonce'));
    assert.equal(nonceCall.options.headers['x-extension-day-id'], undefined, 'only furigana requests carry it');
    assert.equal(nonceCall.options.headers['x-extension-week-id'], undefined, 'only furigana requests carry it');

    const tomorrow = Date.now() + 86_400_000;
    assert.equal(await api.getExtensionDayId(tomorrow), '9a6e2d10-5c3b-4f7a-a1e8-2b4c6d8e0f12');
    assert.equal(storage.values.tsukeruDayId.id, '9a6e2d10-5c3b-4f7a-a1e8-2b4c6d8e0f12');
  });

  test(`${browserName} furigana requests omit the day ID when no valid one can be made`, async () => {
    const furigana = response(200, { html: '<ruby>猫</ruby>' }, { 'content-type': 'application/json' });
    const { api, calls } = loadApi(browserName, queuedRoute([furigana]), { storage: memoryStorage() });

    const result = await api.fetchFromAPI('猫', {}, '');
    assert.equal(result.processedHTML, '<ruby>猫</ruby>');
    const call = calls.find(({ url }) => url.endsWith('/api/extension/furigana'));
    assert.equal(call.options.headers['x-extension-day-id'], undefined);
    assert.equal(call.options.headers['x-extension-week-id'], undefined);
    assert.equal(call.options.headers['x-extension-ui-language'], undefined);
  });

  test(`${browserName} furigana requests carry a week ID that is replaced each ISO week`, async () => {
    const ids = [
      `${browserName}-session`,
      '3f2b8c1e-9d4a-4b6f-8e2c-7a1d5b9c0e34',
      '5d1c7e3a-2b4f-4a6e-9c8d-1e3f5a7b9c0d',
      '9a6e2d10-5c3b-4f7a-a1e8-2b4c6d8e0f12',
      '0b2d4f6a-8c1e-4a3b-8d5f-7e9a1c3b5d7f',
    ];
    const storage = memoryStorage();
    const furigana = response(200, { html: '<ruby>猫</ruby>' }, { 'content-type': 'application/json' });
    const { api, calls } = loadApi(browserName, queuedRoute([furigana]), {
      storage,
      randomUUID: () => ids.shift() || 'not-a-uuid',
    });

    await api.fetchFromAPI('猫', {}, '');
    const call = calls.find(({ url }) => url.endsWith('/api/extension/furigana'));
    const weekId = '5d1c7e3a-2b4f-4a6e-9c8d-1e3f5a7b9c0d';
    assert.equal(call.options.headers['x-extension-week-id'], weekId);
    assert.equal(storage.values.tsukeruWeekId.id, weekId);

    // Sunday and Monday fall in different ISO weeks; days inside one week share it.
    const sunday = Date.parse('2026-11-15T23:00:00Z');
    const monday = Date.parse('2026-11-16T01:00:00Z');
    assert.equal(api.isoWeek(Date.parse('2026-11-09T00:00:00Z')), '2026-W46');
    assert.equal(api.isoWeek(sunday), '2026-W46');
    assert.equal(api.isoWeek(monday), '2026-W47');
    assert.equal(api.isoWeek(Date.parse('2021-01-03T12:00:00Z')), '2020-W53');
    assert.equal(api.isoWeek(Date.parse('2024-12-30T12:00:00Z')), '2025-W01');
    const thisWeek = storage.values.tsukeruWeekId.week;
    const nextWeek = Date.now() + 7 * 86_400_000;
    assert.equal(await api.getExtensionWeekId(nextWeek), '9a6e2d10-5c3b-4f7a-a1e8-2b4c6d8e0f12');
    assert.notEqual(storage.values.tsukeruWeekId.week, thisWeek);
  });

  test(`${browserName} furigana requests send only the primary subtag of the browser language`, async () => {
    for (const [uiLanguage, expected] of [['pt-BR', 'pt'], ['zh_TW', 'zh'], ['ja', 'ja'], ['not a language', undefined]]) {
      const furigana = response(200, { html: '<ruby>猫</ruby>' }, { 'content-type': 'application/json' });
      const { api, calls } = loadApi(browserName, queuedRoute([furigana]), { uiLanguage });
      await api.fetchFromAPI('猫', {}, '');
      const call = calls.find(({ url }) => url.endsWith('/api/extension/furigana'));
      assert.equal(call.options.headers['x-extension-ui-language'], expected, uiLanguage);
      const nonceCall = calls.find(({ url }) => url.endsWith('/api/extension/nonce'));
      assert.equal(nonceCall.options.headers['x-extension-ui-language'], undefined);
    }
  });
}

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} reading reports preserve their request contract and expose structured failure metadata`, async () => {
    const source = browserName === 'chrome' ? 'Chrome-Extension-TSUKERU' : 'Firefox-Extension-TSUKERU';
    const payload = { word: '猫', reading: 'ねこ', context_sentence: '猫です', suggested_reading: 'ネコ', consent_given: true };
    const fixture = loadApi(browserName, () => response(200, {}));
    await fixture.api.handleReportReadingError(payload, source);
    assert.equal(fixture.calls.length, 1, 'reports do not acquire a nonce');
    const call = fixture.calls[0];
    assert.equal(new URL(call.url).pathname, '/api/report-error');
    assert.equal(call.options.headers['X-Source'], source);
    assert.equal(call.options.credentials, 'omit');
    assert.deepEqual(JSON.parse(call.options.body), {
      word: '猫', reading: 'ねこ', context_sentence: '猫です', correct_reading: 'ネコ', consent_given: true,
    });
    await assert.rejects(() => fixture.api.handleReportReadingError({ word: {} }, source), e => e.errorCode === 'invalid_report');
    assert.equal(fixture.calls.length, 1, 'malformed reports are not sent');

    const limited = loadApi(browserName, () => response(429, { error: 'technical details' }, { 'Retry-After': '90' }));
    await assert.rejects(() => limited.api.handleReportReadingError(payload, source), e =>
      e.status === 429 && e.errorCode === 'rate_limited' && e.rateLimitType === 'report' && e.retryAfter === 90);
    assert.deepEqual(Object.keys(await limited.api.getRateLimitState()), [], 'report limits do not pause furigana');
  });

  test(`${browserName} network failures retain error codes`, async () => {
    const offline = loadApi(browserName, () => { throw new TypeError('Failed to fetch'); });
    await assert.rejects(() => offline.api.fetchWithCooldown('https://api.test/', {}, 'furigana'), e => e.errorCode === 'network_error');
    await assert.rejects(() => offline.api.handleReportReadingError({ word: '猫', reading: 'ねこ' }, 'test'), e => e.errorCode === 'network_error');
  });

  test(`${browserName} validates lookup arguments and builds reading-aware requests`, async () => {
    const { api, calls } = loadApi(browserName, queuedRoute([
      response(200, { entries: [{ kana: ['たべる'], senses: [] }] })
    ]));

    assert.deepEqual(JSON.parse(JSON.stringify(api.normalizeDefinitionLookupArgs(' 食べる ', ' たべる ', 'HIRAGANA'))), {
      word: '食べる', reading: 'たべる', readingType: 'hiragana'
    });
    assert.notEqual(api.getDefinitionCacheKey('行く', 'いく', 'hiragana'), api.getDefinitionCacheKey('行く', 'ゆく', 'hiragana'));
    await api.lookupDefinition(' 食べる ', 'たべる', 'hiragana');

    const request = new URL(calls.find(({ url }) => url.includes('/word-definition?')).url);
    assert.equal(request.searchParams.get('word'), '食べる');
    assert.equal(request.searchParams.get('reading'), 'たべる');
    assert.equal(request.searchParams.get('reading_type'), 'hiragana');
    assert.equal(request.searchParams.get('ext_nonce'), 'nonce-1');
    assert.equal(calls[1].options.headers['x-extension-session-id'], `${browserName}-session`);

    const before = calls.length;
    for (const args of [[{}, undefined, undefined], ['x'.repeat(65), undefined, undefined], ['x', {}, undefined], ['x', 'い', 'kanji']]) {
      assert.throws(() => api.normalizeDefinitionLookupArgs(...args));
    }
    assert.equal(calls.length, before, 'malformed arguments are rejected before fetching');
  });

  test(`${browserName} keeps cache identity separate for different readings and accepts empty definitions`, async () => {
    const { api, calls } = loadApi(browserName, queuedRoute([
      response(200, { entries: [] }),
      response(200, { entries: [{ kana: ['ゆく'], senses: [] }] })
    ]));
    await api.lookupDefinition('行く', 'いく', 'hiragana');
    await api.lookupDefinition('行く', 'いく', 'hiragana');
    await api.lookupDefinition('行く', 'ゆく', 'hiragana');
    assert.equal(calls.filter(({ url }) => url.includes('/word-definition?')).length, 2);
  });

  test(`${browserName} preserves additive TKGJE fields through the cached lookup`, async () => {
    const rich = {
      entries: [{ kanji: ['大人'], kana: ['おとな'], senses: [{ glosses: ['adult'], pos: ['noun'] }] }],
      source: 'je_dict',
      entry: { headword: '大人', reading: 'おとな', gloss: 'adult', examples: [] },
      alternatives: [],
    };
    const fixture = loadApi(browserName, queuedRoute([response(200, rich)]));
    const first = await fixture.api.lookupDefinition('大人', 'おとな', 'hiragana');
    const second = await fixture.api.lookupDefinition('大人', 'おとな', 'hiragana');
    assert.equal(first.source, 'je_dict');
    assert.equal(second.entry.headword, '大人');
    assert.equal(fixture.calls.filter(({ url }) => url.includes('/word-definition?')).length, 1);
  });

  test(`${browserName} shares identical pending lookups and retries after rejection`, async () => {
    let definitionCalls = 0;
    let rejectFirst;
    const firstResponse = new Promise((_, reject) => { rejectFirst = reject; });
    const fixture = loadApi(browserName, (url) => {
      if (url.pathname === '/api/extension/nonce') return response(200, { nonce: 'nonce-1', expires_in: 600 });
      if (url.pathname === '/api/extension/word-definition') {
        definitionCalls += 1;
        return definitionCalls === 1 ? firstResponse : response(200, { entries: [] });
      }
      return response(500, { error: 'unexpected request' });
    });

    const first = fixture.api.lookupDefinition('猫', 'ねこ', 'hiragana');
    const second = fixture.api.lookupDefinition('猫', 'ねこ', 'hiragana');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(definitionCalls, 1);

    rejectFirst(new Error('temporary lookup failure'));
    await assert.rejects(first, /API request failed/);
    await assert.rejects(second, /API request failed/);

    await fixture.api.lookupDefinition('猫', 'ねこ', 'hiragana');
    assert.equal(definitionCalls, 2);
  });

  test(`${browserName} evicts the oldest completed definition result`, async () => {
    const fixture = loadApi(browserName, queuedRoute([
      response(200, { entries: [] }),
      response(200, { entries: [] }),
      response(200, { entries: [] }),
      response(200, { entries: [] }),
    ]), { cacheLimit: 2 });

    await fixture.api.lookupDefinition('一', 'いち', 'hiragana');
    await fixture.api.lookupDefinition('二', 'に', 'hiragana');
    await fixture.api.lookupDefinition('三', 'さん', 'hiragana');
    assert.equal(fixture.calls.filter(({ url }) => url.includes('/word-definition?')).length, 3);

    await fixture.api.lookupDefinition('一', 'いち', 'hiragana');
    assert.equal(fixture.calls.filter(({ url }) => url.includes('/word-definition?')).length, 4);
  });

  test(`${browserName} retries one recognized nonce failure and stops after retry exhaustion`, async () => {
    const retryFixture = loadApi(browserName, queuedRoute([
      response(403, { error: 'Invalid or expired nonce' }),
      response(200, { entries: [] })
    ], [
      response(200, { nonce: 'nonce-1', expires_in: 600 }),
      response(200, { nonce: 'nonce-2', expires_in: 600 })
    ]));
    await retryFixture.api.lookupDefinition('猫', 'ねこ', 'hiragana');
    assert.equal(retryFixture.calls.filter(({ url }) => url.includes('/word-definition?')).length, 2);
    assert.equal(retryFixture.calls.filter(({ url }) => url.endsWith('/api/extension/nonce')).length, 2);
    assert.equal(new URL(retryFixture.calls[3].url).searchParams.get('ext_nonce'), 'nonce-2');

    const exhausted = loadApi(browserName, queuedRoute([
      response(403, { detail: 'Nonce required' }),
      response(403, { detail: 'Nonce required' })
    ], [
      response(200, { nonce: 'nonce-1', expires_in: 600 }),
      response(200, { nonce: 'nonce-2', expires_in: 600 })
    ]));
    await assert.rejects(() => exhausted.api.lookupDefinition('犬', 'いぬ', 'hiragana'), /Nonce required/);
    assert.equal(exhausted.calls.filter(({ url }) => url.includes('/word-definition?')).length, 2);
    assert.equal(exhausted.calls.filter(({ url }) => url.endsWith('/api/extension/nonce')).length, 2);
  });

  test(`${browserName} asks for a nonce again and retries once when the first nonce request failed`, async () => {
    const nonceCalls = (fixture) => fixture.calls.filter(({ url }) => url.endsWith('/api/extension/nonce')).length;
    const furiganaCalls = (fixture) => fixture.calls.filter(({ url }) => url.endsWith('/api/extension/furigana'));
    const required = () => response(403, { error: 'Nonce required' });
    const html = () => response(200, { html: '<ruby>猫</ruby>' }, { 'content-type': 'application/json' });
    const down = () => response(500, { error: 'Unavailable' });
    const nonce = () => response(200, { nonce: 'nonce-2', expires_in: 600 });

    const page = loadApi(browserName, queuedRoute([required(), html()], [down(), nonce()]));
    assert.equal((await page.api.fetchFromAPI('猫', {})).processedHTML, '<ruby>猫</ruby>');
    assert.deepEqual(furiganaCalls(page).map(({ options }) => options.body.get('ext_nonce')), [null, 'nonce-2']);
    assert.equal(nonceCalls(page), 2);

    const lookup = loadApi(browserName, queuedRoute([required(), response(200, { entries: [] })], [down(), nonce()]));
    await lookup.api.lookupDefinition('猫', 'ねこ', 'hiragana');
    assert.equal(new URL(lookup.calls.at(-1).url).searchParams.get('ext_nonce'), 'nonce-2');

    const stillDown = loadApi(browserName, queuedRoute([required(), html()], [down(), down()]));
    await assert.rejects(() => stillDown.api.fetchFromAPI('猫', {}), /Nonce required/);
    assert.equal(furiganaCalls(stillDown).length, 1, 'never repeated without a nonce');

    const refusedAgain = loadApi(browserName, queuedRoute([required(), required(), html()], [down(), nonce(), nonce()]));
    await assert.rejects(() => refusedAgain.api.fetchFromAPI('猫', {}), /Nonce required/);
    assert.equal(furiganaCalls(refusedAgain).length, 2, 'one retry only');
  });

  test(`${browserName} preserves nonce rate-limit metadata and does not retry generic rate/auth failures`, async () => {
    const refreshLimited = loadApi(browserName, queuedRoute([
      response(403, { error: 'Invalid or expired nonce' })
    ], [
      response(200, { nonce: 'nonce-1', expires_in: 600 }),
      response(429, { error: 'Nonce rate limited', rate_limit_type: 'nonce' }, { 'Retry-After': '12' })
    ]));
    await assert.rejects(
      () => refreshLimited.api.lookupDefinition('鳥', 'とり', 'hiragana'),
      (error) => error.status === 429 && error.rateLimitType === 'nonce' && error.retryAfter === 12
    );
    assert.equal(refreshLimited.calls.filter(({ url }) => url.includes('/word-definition?')).length, 1);

    for (const [status, body] of [[403, { error: 'Forbidden' }], [500, { error: 'Server error' }], [429, { error: 'Too many', rate_limit_type: 'dictionary' }]]) {
      const fixture = loadApi(browserName, queuedRoute([response(status, body)]));
      await assert.rejects(() => fixture.api.lookupDefinition('空', 'そら', 'hiragana'));
      assert.equal(fixture.calls.filter(({ url }) => url.includes('/word-definition')).length, 1);
      assert.equal(fixture.calls.filter(({ url }) => url.includes('/api/word-definition/')).length, 0);
    }
  });

  test(`${browserName} only uses the legacy dictionary route for 404 or 405`, async () => {
    for (const status of [404, 405]) {
      const fixture = loadApi(browserName, queuedRoute([
        response(status, { error: 'route unavailable' }),
        response(200, { entries: [] })
      ]));
      await fixture.api.lookupDefinition('見る', 'みる', 'hiragana');
      const legacy = fixture.calls.find(({ url }) => url.includes('/api/word-definition/'));
      assert.ok(legacy);
      const legacyUrl = new URL(legacy.url);
      assert.equal(legacyUrl.searchParams.get('reading'), 'みる');
      assert.equal(legacyUrl.searchParams.get('reading_type'), 'hiragana');
    }
  });

  test(`${browserName} sends the manifest version header only when it is valid`, async () => {
    const versioned = loadApi(browserName, queuedRoute([response(200, { entries: [] })]), { manifestVersion: '3.4.1' });
    await versioned.api.lookupDefinition('猫', '', '');
    assert.ok(versioned.calls.length >= 2);
    for (const call of versioned.calls) {
      assert.equal(call.options.headers['x-extension-version'], '3.4.1');
      assert.equal(call.options.headers['x-extension-session-id'], `${browserName}-session`);
    }

    const invalid = loadApi(browserName, queuedRoute([response(200, { entries: [] })]), { manifestVersion: 'dev build' });
    await invalid.api.lookupDefinition('猫', '', '');
    assert.ok(invalid.calls.every((call) => !('x-extension-version' in call.options.headers)));

    const missing = loadApi(browserName, queuedRoute([response(200, { entries: [] })]));
    await missing.api.lookupDefinition('猫', '', '');
    assert.ok(missing.calls.every((call) => !('x-extension-version' in call.options.headers)));
  });

  test(`${browserName} uses the same nonce/session JSON helper for the kanji breakdown`, async () => {
    const fixture = loadApi(browserName, queuedRoute([
      response(200, { characters: [] })
    ]));
    await fixture.api.fetchKanjiBreakdown('猫');
    // The extension no longer asks for looked-up (Tatoeba) example sentences.
    assert.equal(fixture.calls.some(({ url }) => url.includes('/api/example-sentence/')), false);
    const enrichmentCalls = fixture.calls.filter(({ url }) => url.includes('/api/kanji-breakdown/'));
    assert.equal(enrichmentCalls.length, 1);
    for (const call of enrichmentCalls) {
      assert.equal(new URL(call.url).searchParams.get('ext_nonce'), 'nonce-1');
      assert.equal(call.options.headers['x-extension-session-id'], `${browserName}-session`);
    }
  });

  test(`${browserName} shares concurrent nonce refresh`, async () => {
    const concurrent = loadApi(browserName, queuedRoute([
      response(403, { error: 'Invalid or expired nonce' }),
      response(403, { error: 'Invalid or expired nonce' }),
      response(200, { entries: [] }),
      response(200, { entries: [] })
    ], [
      response(200, { nonce: 'nonce-1', expires_in: 600 }),
      response(200, { nonce: 'nonce-2', expires_in: 600 })
    ]));
    await Promise.all([
      concurrent.api.lookupDefinition('上', 'うえ', 'hiragana'),
      concurrent.api.lookupDefinition('下', 'した', 'hiragana')
    ]);
    assert.equal(concurrent.calls.filter(({ url }) => url.endsWith('/api/extension/nonce')).length, 2);
  });

  test(`${browserName} stores one bounded cooldown per operation and honors Retry-After precedence`, async () => {
    let stored = {};
    const storage = {
      async get() { return { tsukeruRateLimitCooldowns: stored }; },
      async set(values) { stored = values.tsukeruRateLimitCooldowns || {}; },
    };
    const fixture = loadApi(browserName, (url) => {
      if (url.pathname === '/api/extension/word-definition') {
        return response(429, {
          error: 'Lookup limited',
          operation: 'dictionary',
          rate_limit_type: 'lookup',
          retry_after: 50,
        }, { 'Retry-After': '12' });
      }
      return response(200, { ok: true });
    }, { storage });

    await assert.rejects(
      () => fixture.api.fetchWithCooldown('https://api.test/api/extension/word-definition', {}, 'dictionary'),
      (error) => error.status === 429 && error.retryAfter === 12 && error.operation === 'dictionary',
    );
    const state = await fixture.api.getRateLimitState();
    assert.ok(state.dictionary?.expiresAt > Date.now());
    assert.equal(state.dictionary.rateLimitType, 'lookup');

    await assert.rejects(
      () => fixture.api.fetchWithCooldown('https://api.test/api/extension/word-definition', {}, 'dictionary'),
      (error) => error.status === 429 && error.operation === 'dictionary',
    );
    assert.equal(fixture.calls.length, 1, 'active cooldown prevents a duplicate request');

    await fixture.api.fetchWithCooldown('https://api.test/api/example-sentence/%E7%8C%AB', {}, 'examples');
    assert.equal(fixture.calls.length, 2, 'a different operation is not blocked');
  });

  test(`${browserName} keeps a delay-less 503 as availability feedback without a cooldown`, async () => {
    let stored = {};
    const storage = {
      async get() { return { tsukeruRateLimitCooldowns: stored }; },
      async set(values) { stored = values.tsukeruRateLimitCooldowns || {}; },
    };
    const fixture = loadApi(browserName, () => response(503, {
      error: 'Rate-limit storage unavailable',
      error_code: 'service_unavailable',
      operation: 'furigana',
    }), { storage });

    await assert.rejects(
      () => fixture.api.fetchWithCooldown('https://api.test/api/extension/furigana', {}, 'furigana'),
      (error) => error.status === 503 && error.errorCode === 'service_unavailable' && error.retryAfter == null,
    );
    assert.equal(Object.keys(await fixture.api.getRateLimitState()).length, 0);
  });
}

for (const browserName of ['chrome', 'firefox']) {
  test(`${browserName} localized requests map locales, preserve nonce and cache successful entries separately`, async () => {
    const fixture = loadApi(browserName, url => url.pathname.endsWith('/nonce')
      ? response(200, { nonce: 'localized-nonce', expires_in: 600 })
      : response(200, { source: 'je_localized_cache', locale: url.searchParams.get('locale'), entry: { gloss: 'translation' } }));
    assert.equal(await fixture.api.lookupLocalizedDefinition('本', '', '', 'en'), null);
    assert.equal(fixture.calls.length, 0);
    for (const [uiLocale, locale] of [['ja', 'ja'], ['ko', 'ko'], ['zh_TW', 'zh-Hant']]) {
      await fixture.api.lookupLocalizedDefinition('本', 'ほん', 'hiragana', uiLocale, { cacheOnly: true });
      const url = new URL(fixture.calls.at(-1).url);
      assert.equal(url.pathname, '/api/extension/ai-dictionary');
      assert.equal(url.searchParams.get('locale'), locale);
      assert.equal(url.searchParams.get('ext_nonce'), 'localized-nonce');
      assert.equal(url.searchParams.get('cache_only'), '1');
      assert.equal(url.searchParams.get('reading'), 'ほん');
      const count = fixture.calls.length;
      await fixture.api.lookupLocalizedDefinition('本', 'ほん', 'hiragana', uiLocale, { cacheOnly: false });
      assert.equal(fixture.calls.length, count, 'cached success avoids generation entirely');
    }
    assert.notEqual(fixture.api.getLocalizedDefinitionCacheKey('本', 'ほん', 'ja'), fixture.api.getLocalizedDefinitionCacheKey('本', 'ほん', 'ko'));
    await assert.rejects(() => fixture.api.lookupLocalizedDefinition('本', '', '', 'de'));
  });

  test(`${browserName} sends a Supporter's token only with localized lookups that may create an entry, a free account's with all`, async () => {
    const now = Date.now();
    const expiresAt = Math.floor(now / 1000) + 3 * 86_400;
    const token = `v2.${'9'.repeat(32)}.3.${expiresAt}.${'8'.repeat(64)}`;
    const storage = memoryStorage();
    const fixture = loadApi(browserName, url => url.pathname.endsWith('/nonce')
      ? response(200, { nonce: 'nonce', expires_in: 600 })
      : response(200, { source: 'je_english_fallback', reason: 'plan_limit', entry: { gloss: 'English' } }), { storage });
    await fixture.api.storeSupporterHandoff({ plan: 'supporter', token, expiresAt }, now);
    await fixture.api.lookupLocalizedDefinition('本', '', '', 'ko', { cacheOnly: true });
    await fixture.api.lookupLocalizedDefinition('本', '', '', 'ko', { cacheOnly: false });
    const lookups = fixture.calls.filter(({ url }) => url.includes('/api/extension/ai-dictionary'));
    assert.deepEqual(lookups.map(({ options }) => options.headers['x-tsukeru-supporter']), [undefined, token]);
    assert.ok(lookups.every(({ options }) => options.credentials === 'omit'));

    // A free account's cache-only lookups carry its token too, so the reply shows its weekly count.
    await fixture.api.storeSupporterHandoff({ plan: 'free', token, expiresAt }, now);
    await fixture.api.lookupLocalizedDefinition('傘', '', '', 'ko', { cacheOnly: true });
    const freeLookup = fixture.calls.filter(({ url }) => url.includes('/api/extension/ai-dictionary')).at(-1);
    assert.equal(freeLookup.options.headers['x-tsukeru-supporter'], token);
  });

  test(`${browserName} coalesces matching requests but separates cache-only from generation and never caches denials`, async () => {
    const releases = [];
    const fixture = loadApi(browserName, url => url.pathname.endsWith('/nonce')
      ? response(200, { nonce: 'nonce', expires_in: 600 })
      : new Promise(resolve => releases.push({ url, resolve })));
    const first = fixture.api.lookupLocalizedDefinition('本', '', '', 'ko', { cacheOnly: true });
    const duplicate = fixture.api.lookupLocalizedDefinition('本', '', '', 'ko', { cacheOnly: true });
    const generation = fixture.api.lookupLocalizedDefinition('本', '', '', 'ko', { cacheOnly: false });
    for (let count = 0; count < 30 && releases.length < 2; count += 1) await Promise.resolve();
    assert.equal(releases.length, 2);
    assert.deepEqual(releases.map(item => item.url.searchParams.get('cache_only')).sort(), ['0', '1']);
    for (const item of releases) item.resolve(response(200, { source: 'je_english_fallback', reason: 'rate_limited', entry: { gloss: 'English' } }));
    await Promise.all([first, duplicate, generation]);
    const again = fixture.api.lookupLocalizedDefinition('本', '', '', 'ko', { cacheOnly: true });
    for (let count = 0; count < 30 && releases.length < 3; count += 1) await Promise.resolve();
    assert.equal(releases.length, 3);
    releases[2].resolve(response(200, { source: 'je_english_fallback', reason: 'not_cached' }));
    await again;
  });
}
