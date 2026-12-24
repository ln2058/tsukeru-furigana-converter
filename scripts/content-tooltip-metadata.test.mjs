import { loadI18n } from './i18n-harness.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const { readFileSync } = process.getBuiltinModule('fs');

const tooltipFiles = [
  new URL('../chrome/js/content-tooltip.js', import.meta.url),
  new URL('../firefox/js/content-tooltip.js', import.meta.url),
];

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function createTooltip() {
  return {
    innerHTML: '',
    isConnected: true,
    classList: {
      add() {},
      remove() {},
      contains() { return true; },
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  };
}

function loadRenderer(tooltipUrl) {
  const sandbox = {
    chrome: { i18n: { getMessage() { return ''; } } },
    console,
    URL,
    escapeHtml,
    requestAnimationFrame() {},
    applyTsukeruUiTheme() {},
    document: {
      createElement() {
        let text = '';
        return {
          set textContent(value) { text = String(value); },
          get innerHTML() { return escapeHtml(text); },
        };
      },
      getElementById() { return null; },
    },
    DICTIONARY_MAX_SENSES: 5,
  };

  loadI18n(sandbox, tooltipUrl.pathname.includes('/firefox/') ? 'firefox' : 'chrome');
  vm.runInNewContext(readFileSync(tooltipUrl, 'utf8'), sandbox, {
    filename: tooltipUrl.pathname,
  });

  const tooltip = createTooltip();
  sandbox.dictionaryTooltip = tooltip;
  return { sandbox, tooltip };
}

for (const tooltipUrl of tooltipFiles) {
  const browserName = tooltipUrl.pathname.includes('/firefox/') ? 'Firefox' : 'Chrome';

  test(`${browserName} dictionary renderers retain supplied metadata in every state`, () => {
    const { sandbox, tooltip } = loadRenderer(tooltipUrl);
    const wordInfo = { word: '猫', reading: 'ねこ', jlpt: '3', pos: 'Noun, common' };
    const definition = { entries: [{ kana: ['ねこ'], senses: [{ glosses: ['cat'], pos: ['noun'] }] }] };

    const loadingHtml = sandbox.getTooltipLoadingHtml(wordInfo);
    sandbox.renderDefinitionTooltip(tooltip, wordInfo, definition);
    const successHtml = tooltip.innerHTML;
    sandbox.renderDefinitionTooltip(tooltip, wordInfo, { entries: [] });
    const noDefinitionHtml = tooltip.innerHTML;
    sandbox.renderDefinitionTooltip(tooltip, wordInfo, { error: true });
    const errorHtml = tooltip.innerHTML;

    for (const html of [loadingHtml, successHtml, noDefinitionHtml, errorHtml]) {
      assert.match(html, /data-jlpt="3"/);
      assert.match(html, />N3<\/span>/);
      assert.match(html, /tooltip-jlpt-badge/);
      assert.match(html, /tooltip-pos-badge/);
      assert.match(html, /tooltip-pos-noun/);
      assert.match(html, />Noun<\/span>/);
    }
    assert.match(loadingHtml, /tooltip-loading-spinner/);
    assert.match(successHtml, /tooltip-word-header/);
    assert.match(noDefinitionHtml, /No definition found/);
    assert.match(errorHtml, /Dictionary not available/);
  });

  test(`${browserName} dictionary renderers do not invent missing or invalid metadata`, () => {
    const { sandbox, tooltip } = loadRenderer(tooltipUrl);
    const missingInfo = { word: '水', reading: 'みず', jlpt: '', pos: '' };
    const invalidInfo = { word: '火', reading: 'ひ', jlpt: '9', pos: '' };
    const definition = { entries: [{ kana: ['みず'], senses: [{ glosses: ['water'], pos: [] }] }] };

    const states = [
      sandbox.getTooltipLoadingHtml(missingInfo),
      sandbox.getTooltipErrorHtml(missingInfo, 'No definition found'),
    ];
    sandbox.renderDefinitionTooltip(tooltip, missingInfo, definition);
    states.push(tooltip.innerHTML);
    sandbox.renderDefinitionTooltip(tooltip, invalidInfo, { entries: [] });
    states.push(tooltip.innerHTML);

    for (const html of states) {
      assert.doesNotMatch(html, /tooltip-jlpt-badge/);
      assert.doesNotMatch(html, /tooltip-pos-badge/);
      assert.doesNotMatch(html, />N[1-5]<\/span>/);
    }

    const unknownPosHtml = sandbox.getTooltipLoadingHtml({ word: '空', reading: 'そら', pos: 'Interjection' });
    assert.match(unknownPosHtml, /tooltip-pos-other/);
  });

  test(`${browserName} renders rich TKGJE definitions with safe source metadata`, () => {
    const { sandbox, tooltip } = loadRenderer(tooltipUrl);
    const rich = {
      source: 'je_dict',
      entry: {
        headword: '大人',
        reading: 'おとな',
        part_of_speech: 'noun',
        gloss: 'adult',
        definitions: [
          { sense_number: 1, gloss: 'adult', explanation: 'A grown person.' },
          { sense_number: 2, gloss: 'grown-up' },
        ],
        examples: [{ sense_numbers: [1], japanese_ruby_html: '<ruby>大人<rt>おとな</rt></ruby>', english: 'Adult.' }],
        source_url: 'https://www.tkgje.jp/entries/02500/02856_otona.html',
      },
    };
    const normalized = sandbox.normalizeDefinitionData(rich);
    assert.equal(normalized.source, 'je_dict');
    assert.equal(normalized.reading, 'おとな');
    assert.equal(normalized.headerPos, 'noun');
    assert.deepEqual(JSON.parse(JSON.stringify(normalized.senses.map(sense => sense.glosses[0]))), ['adult', 'grown-up']);
    assert.equal(normalized.senses[0].explanation, 'A grown person.');
    assert.equal(normalized.sourceUrl, rich.entry.source_url);

    sandbox.renderDefinitionTooltip(tooltip, { word: '大人', reading: '', jlpt: '3', pos: '' }, rich);
    assert.match(tooltip.innerHTML, /A grown person\./);
    assert.match(tooltip.innerHTML, /tooltip-pos-noun/);
    assert.match(tooltip.innerHTML, /TKGJE/);
    assert.doesNotMatch(tooltip.innerHTML, /tsukeru-example-container/);
  });

  test(`${browserName} source footer matches the website, without sending the referrer`, () => {
    const { sandbox, tooltip } = loadRenderer(tooltipUrl);
    const info = { word: '大人', reading: '', jlpt: '', pos: '' };
    const footer = () => tooltip.innerHTML.match(/<div class="tsukeru-dictionary-source">[\s\S]*?<\/div>/)?.[0] || '';
    const entry = { reading: 'おとな', gloss: 'adult', definitions: [{ sense_number: 1, gloss: 'adult' }] };
    const page = 'https://www.tkgje.jp/entries/02500/02856_otona.html';

    sandbox.renderDefinitionTooltip(tooltip, info, { source: 'je_dict', entry: { ...entry, source_url: page } });
    assert.match(footer(), new RegExp(`class="tsukeru-full-entry-link" href="${page}" target="_blank" rel="noopener noreferrer">Full entry on TKGJE ↗</a>`));
    assert.doesNotMatch(footer(), /Source/);

    // A translated entry names its page as tkgje_url, as the website reads it.
    sandbox.renderDefinitionTooltip(tooltip, info, { source: 'je_localized_cache', locale: 'ja', entry: { ...entry, tkgje_url: page } });
    assert.match(footer(), /tsukeru-full-entry-link/);

    sandbox.renderDefinitionTooltip(tooltip, info, { source: 'je_dict', entry });
    assert.match(footer(), /Source:<\/span><a class="tsukeru-dictionary-source-link" href="https:\/\/www\.tkgje\.jp\/index\.html" target="_blank" rel="noopener noreferrer">TKGJE<\/a>/);
    // No looked-up (Tatoeba) example sentence section, for a TKGJE entry without examples or for JMdict.
    assert.doesNotMatch(tooltip.innerHTML, /tsukeru-example-container|tsukeru-async-section/);

    sandbox.renderDefinitionTooltip(tooltip, info, { entries: [{ kana: ['おとな'], senses: [{ glosses: ['adult'] }] }] });
    assert.match(footer(), /Source:<\/span><a class="tsukeru-dictionary-source-link" href="https:\/\/www\.edrdg\.org\/jmdict\/j_jmdict\.html" target="_blank" rel="noopener noreferrer">JMdict<\/a>/);
    assert.doesNotMatch(tooltip.innerHTML, /tsukeru-example-container|tsukeru-async-section/);
  });

  test(`${browserName} rejects unsafe TKGJE source URLs and keeps attached example selection bounded`, () => {
    const { sandbox } = loadRenderer(tooltipUrl);
    for (const url of [
      'http://www.tkgje.jp/entries/02500/02856_otona.html',
      'https://evil.example/entries/02500/02856_otona.html',
      'https://www.tkgje.jp/entries/02500/02856_otona.html?next=https://evil.example',
      'https://user:pass@www.tkgje.jp/entries/02500/02856_otona.html',
      'https://www.tkgje.jp/index.html',
    ]) {
      assert.equal(sandbox.getSafeDictionarySourceUrl('je_dict', url), '');
    }
    const normalized = sandbox.normalizeDefinitionData({
      source: 'je_dict',
      entry: {
        reading: 'おとな',
        gloss: 'adult',
        definitions: [{ sense_number: 1, gloss: 'adult' }, { sense_number: 2, gloss: 'grown-up' }],
        examples: [
          { sense_numbers: [1], japanese_ruby_html: '<ruby>大人<rt>おとな</rt></ruby>', english: 'Adult.' },
          { sense_numbers: [1], japanese_ruby_html: '<ruby>別<rt>べつ</rt></ruby>', english: 'Duplicate sense.' },
          { japanese: '大人です', english: 'No sense number.' },
        ],
      },
    });
    assert.equal(normalized.senses.filter(sense => sense.example).length, 2);
    assert.equal(normalized.senses[0].example.english, 'Adult.');
    assert.equal(normalized.senses[1].example.english, 'No sense number.');
  });

  test(`${browserName} falls back to the additive entries projection when the rich entry is empty`, () => {
    const { sandbox, tooltip } = loadRenderer(tooltipUrl);
    const data = {
      source: 'je_dict',
      entry: { headword: '猫', reading: 'ねこ', definitions: [] },
      entries: [{ kana: ['ねこ'], senses: [{ glosses: ['cat'], pos: ['noun'] }] }],
    };
    const normalized = sandbox.normalizeDefinitionData(data);
    assert.equal(normalized.source, 'jmdict');
    assert.deepEqual(JSON.parse(JSON.stringify(normalized.senses[0].glosses)), ['cat']);
    sandbox.renderDefinitionTooltip(tooltip, { word: '猫', reading: 'ねこ', jlpt: '', pos: '' }, data);
    assert.match(tooltip.innerHTML, />cat</);
    assert.doesNotMatch(tooltip.innerHTML, />TKGJE</);
  });
}

for (const tooltipUrl of tooltipFiles) {
  const browserName = tooltipUrl.pathname.includes('/firefox/') ? 'Firefox' : 'Chrome';

  test(`${browserName} says what a name without an entry is, with its reading and audio`, () => {
    const { sandbox, tooltip } = loadRenderer(tooltipUrl);
    const render = (kind) => {
      sandbox.renderDefinitionTooltip(tooltip, { word: '宮崎駿', reading: 'みやざきはやお', pos: 'Noun' }, { entries: [], name_kind: kind });
      return tooltip.innerHTML;
    };
    const html = render('person');
    assert.match(html, /A person&#39;s name/);
    assert.doesNotMatch(html, /No definition found|tooltip-error/);
    assert.equal(sandbox.heldText({ held: 'noEntry' }, tooltip._isName), 'Not added: this is a name.');
    assert.match(html, /みやざきはやお/);
    assert.match(html, /tsukeru-tooltip-speaker/);
    assert.match(html, /tsukeru-tooltip-report-btn/);
    // Without a kind, or with one this version does not know, the plain message stays.
    for (const kind of [undefined, '', '<b>x</b>']) {
      assert.match(render(kind), /No definition found/);
      assert.doesNotMatch(tooltip.innerHTML, /<b>x/);
    }
    // A name the dictionary has keeps its definition.
    sandbox.renderDefinitionTooltip(tooltip, { word: '東京', reading: 'とうきょう' },
      { name_kind: 'place', entries: [{ kana: ['とうきょう'], senses: [{ glosses: ['Tokyo'], pos: [] }] }] });
    assert.match(tooltip.innerHTML, /Tokyo/);
    assert.doesNotMatch(tooltip.innerHTML, /A place name/);
  });

  test(`${browserName} a lookup tells the background whether the word has an entry, its band and level`, async () => {
    const { sandbox } = loadRenderer(tooltipUrl);
    const sent = [];
    sandbox.chrome.runtime = { id: 'x', async sendMessage(message) { sent.push(message); return { success: true, record: null }; } };
    sandbox.countedWordIds = new Set();
    sandbox.wordIdentityOf = () => ({ id: 'a', word: '学校', reading: 'がっこう' });
    sandbox.wordSentenceWithReadings = () => ({ sentence: '', readings: [] });
    const found = { entries: [{ kana: ['がっこう'], senses: [{ glosses: ['school'], pos: [] }] }] };
    const capture = (definition) => sandbox.captureCheckedWord({}, { surface: '学校', jlpt: '5', band: '0' }, 'lookup', definition);
    await capture(Promise.resolve(found));
    await capture(Promise.resolve({ entries: [] }));
    await capture(Promise.resolve({ error: 'Dictionary not available' }));
    await capture(Promise.reject(new Error('offline')));
    await capture(null);
    assert.deepEqual(sent.map((message) => message.entry), [true, false, true, true, true]);
    assert.deepEqual([sent[0].band, sent[0].level], ['0', '5']);
  });
}

for (const tooltipUrl of tooltipFiles) {
  const browserName = tooltipUrl.pathname.includes('/firefox/') ? 'Firefox' : 'Chrome';

  test(`${browserName} a saved word opens with its own sentence and readings, and is not counted as a lookup`, async () => {
    const { sandbox } = loadRenderer(tooltipUrl);
    const anchor = { dataset: {} };
    const shown = [];
    Object.assign(sandbox, {
      hideDefinitionTooltip() {}, loadTooltipSizePreference() {}, watchPlusPlan() {}, watchSentenceAudio() {}, refreshSentenceAudio: async () => {},
      extractWordInfo: (element) => ({ ...element.dataset }),
      showDefinitionTooltip: async (...args) => { shown.push(args); },
    });
    sandbox.document.getElementById = () => anchor;
    const sentence = '明日の天気を見た。';
    const record = {
      id: '天気\u0000てんき', word: '天気', reading: 'てんき', level: 5, state: 'learning',
      sentenceReadings: { [sentence]: [[3, 2, 'てんき', '天気\u0000てんき']] },
    };
    await sandbox.openSavedWordTooltip(record, sentence, { trusted: true });
    const [element, info, , options] = shown[0];
    assert.deepEqual([info.dictForm, info.reading, info.jlpt], ['天気', 'てんき', '5']);
    assert.equal(options.record, record, 'the record is handed in, so nothing is captured');
    assert.equal(sandbox.wordIdentityOf(element).id, record.id);
    const context = JSON.parse(JSON.stringify(sandbox.wordSentenceWithReadings(element, '天気')));
    assert.deepEqual(context, { sentence, readings: [[3, 2, 'てんき', '天気\u0000てんき']], shown: [[3, 2, 'てんき']] });
    assert.equal(sandbox.extractSentenceContext(element), sentence, 'a report gets the saved sentence too');

    await sandbox.openSavedWordTooltip({ id: 'テレビ\u0000テレビ', word: 'テレビ', reading: 'テレビ' }, '');
    assert.equal(shown[1][1].reading, '', 'a kana word needs no reading');
  });
}
