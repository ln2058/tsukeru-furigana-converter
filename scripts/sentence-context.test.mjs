import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const { readFileSync } = process.getBuiltinModule('fs');

function load(browser) {
  const sandbox = {};
  const read = (rel) => readFileSync(new URL(`../${browser}/${rel}`, import.meta.url), 'utf8');
  vm.runInNewContext(read('js/word-rules.js'), sandbox);
  const tooltip = read('js/content-tooltip.js').replace(/\r\n/g, '\n');
  const start = tooltip.indexOf('// Elements that start a new line of text');
  const end = tooltip.indexOf('\n}\n', tooltip.indexOf('function blockTextAround')) + 2;
  // Page words: elements with a data-reading (and an optional data-id), as sentenceWordOf reads them.
  sandbox.sentenceWordOf = (node) => {
    const reading = node.getAttribute?.('data-reading');
    return reading ? { reading, id: node.getAttribute('data-id') || '' } : null;
  };
  vm.runInNewContext(`${tooltip.slice(start, end)}\nglobalThis.blockTextAround = blockTextAround;`, sandbox);
  const lineStart = tooltip.indexOf('/** "Play sentence" as the sentence it reads');
  const lineEnd = tooltip.indexOf('\n/** Below the sentence line');
  sandbox.escapeHtml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  sandbox.t = (_key, _subs, fallback) => fallback;
  sandbox.sentenceAudioOn = true;
  vm.runInNewContext(`${tooltip.slice(lineStart, lineEnd)}
globalThis.renderLine = renderTooltipSentenceLine;`, sandbox);
  sandbox.setAudio = (on) => { sandbox.sentenceAudioOn = on; };
  return sandbox;
}

// Minimal element/text nodes: enough for the walk (tagName, children, siblings, parent).
function el(tagName, children = [], attrs = {}) {
  const node = { nodeType: 1, tagName, firstChild: null, nextSibling: null, parentElement: null, getAttribute: (name) => attrs[name] ?? null };
  let previous = null;
  for (const child of children) {
    const item = typeof child === 'string' ? { nodeType: 3, nodeValue: child, nextSibling: null } : child;
    item.parentElement = node;
    if (previous) previous.nextSibling = item; else node.firstChild = item;
    previous = item;
  }
  return node;
}

// Enough of the DOM to draw into, and what was drawn.
function fakeElement(tag) {
  return {
    tag, children: [], className: '', classList: { remove() {}, add() {} }, setAttribute() {},
    set textContent(value) { this.children = [String(value)]; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
  };
}
const markup = (node) => (typeof node === 'string'
  ? node.replace(/</g, '&lt;')
  : `<${node.tag}>${node.children.map(markup).join('')}</${node.tag}>`);

function loadExplain(browser) {
  const tooltip = readFileSync(new URL(`../${browser}/js/content-tooltip.js`, import.meta.url), 'utf8');
  const sandbox = {
    document: { createElement: fakeElement, createTextNode: (text) => String(text) },
    t: (_key, _subs, fallback) => fallback,
  };
  const start = tooltip.indexOf('function explainTextElement');
  const end = tooltip.indexOf('\n}\n', tooltip.indexOf('function renderTooltipExplanation')) + 2;
  vm.runInNewContext(`${tooltip.slice(start, end)}
globalThis.renderSentence = renderSentenceWithReadings; globalThis.renderExplanation = renderTooltipExplanation;`, sandbox);
  return sandbox;
}

for (const browser of ['chrome', 'firefox']) {
  const { TsukeruWords: Words, blockTextAround, renderLine, setAudio } = load(browser);

  test(`${browser} picks only the sentence holding the word`, () => {
    const lines = 'ウィキペディアへようこそ\nウィキペディアは誰でも編集できるフリー百科事典です\n1,526,611本の記事をあなたと';
    const at = lines.indexOf('百科');
    assert.equal(Words.sentenceAt(lines, at, at + 2, '百科'), 'ウィキペディアは誰でも編集できるフリー百科事典です');

    const prose = '雨が降った。「傘を持って行こう。」と彼は言った。次の日は晴れた。';
    const word = prose.indexOf('傘');
    assert.equal(Words.sentenceAt(prose, word, word + 1, '傘'), '「傘を持って行こう。」');
    const said = prose.indexOf('彼');
    assert.equal(Words.sentenceAt(prose, said, said + 1, '彼'), 'と彼は言った。');
  });

  test(`${browser} reads nested blocks and line breaks as sentence edges, without readings`, () => {
    const ruby = el('RUBY', ['百科', el('RT', ['ひゃっか'])]);
    el('DIV', [
      el('DIV', ['ウィキペディアへようこそ']),
      el('DIV', ['ウィキペディアは誰でも編集できるフリー', ruby, '事典です']),
      el('DIV', ['1,526,611本の記事', el('BR'), 'あなたと']),
      el('P', ['選り抜き記事']),
    ]);
    const around = blockTextAround(ruby);
    assert.equal(around.text.slice(around.start, around.end), '百科');
    assert.equal(Words.sentenceAt(around.text, around.start, around.end, '百科'), 'ウィキペディアは誰でも編集できるフリー百科事典です');
  });

  test(`${browser} keeps the readings of the sentence's words, over their kanji only`, () => {
    const ate = el('SPAN', ['食べました'], { 'data-reading': 'たべました', 'data-id': '食べる\u0000たべる' });
    el('P', [
      el('SPAN', ['昨日'], { 'data-reading': 'きのう' }), 'は休み。',
      el('SPAN', ['今日'], { 'data-reading': 'きょう' }), 'はパンを', ate, '。',
    ]);
    const around = blockTextAround(ate);
    const found = Words.sentenceWithReadingsAt(around.text, around.start, around.end, '食べました', around.words);
    assert.equal(found.sentence, '今日はパンを食べました。');
    assert.deepEqual(JSON.parse(JSON.stringify(found.readings)), [[0, 2, 'きょう', ''], [6, 1, 'た', '食べる\u0000たべる']]);

    // A word is kept with the readings of its sentence, and only valid spans.
    const store = Words.createStore();
    const record = Words.captureWord(store, {
      word: '食べる', reading: 'たべる', sentence: found.sentence,
      readings: [...found.readings, [20, 5, 'あ', ''], [0, 1, 'kyou', '']],
    }, 1000);
    assert.deepEqual(JSON.parse(JSON.stringify(record.sentenceReadings)), {
      '今日はパンを食べました。': [[0, 2, 'きょう', ''], [6, 1, 'た', '食べる\u0000たべる']],
    });
  });

  test(`${browser} shows readings as the page has them: katakana over the kanji, romaji over the word`, () => {
    const shown = (words) => JSON.parse(JSON.stringify(Words.shownReadings('今日はパンを食べました。', words)));
    assert.deepEqual(shown([{ surface: '今日', shown: 'キョウ' }, { surface: '食べました', shown: 'タベました' }]), [[0, 2, 'キョウ'], [6, 1, 'タ']]);
    assert.deepEqual(shown([{ surface: '今日', shown: 'kyō' }, { surface: 'パン', shown: 'pan' }, { surface: '食べました', shown: 'tabemashita' }]),
      [[0, 2, 'kyō'], [6, 5, 'tabemashita']]);
    assert.deepEqual(shown([{ surface: '明日', shown: 'あした' }, { surface: '今日', shown: '' }]), [], 'no word there, or no reading');

    // The sentence around a word carries the shown readings beside the ones kept with it.
    const ate = el('SPAN', ['食べました'], { 'data-reading': 'たべました' });
    el('P', [el('SPAN', ['昨日'], { 'data-reading': 'きのう' }), 'は休み。パンを', ate, '。']);
    const around = blockTextAround(ate);
    const found = Words.sentenceWithReadingsAt(around.text, around.start, around.end, '食べました', around.words);
    assert.deepEqual(JSON.parse(JSON.stringify(found.shown)), [[3, 1, 'た']], 'only this sentence');
  });

  test(`${browser} draws a sentence and its quoted pieces with furigana, as text`, () => {
    const { renderSentence, renderExplanation } = loadExplain(browser);
    const draw = (...args) => { const box = fakeElement('p'); renderSentence(box, ...args); return markup(box); };
    const sentence = '今日は<b>雨</b>が降る。';
    assert.equal(draw(sentence, [[0, 2, 'きょう'], [6, 1, 'あめ'], [12, 1, 'ふ']], '降る'),
      '<p><ruby>今日<rt>きょう</rt></ruby>は&lt;b><ruby>雨<rt>あめ</rt></ruby>&lt;/b>が<mark><ruby>降<rt>ふ</rt></ruby>る</mark>。</p>');
    assert.equal(draw('大人気', [[0, 3, 'だいにんき']], '人気'), '<p><mark><ruby>大人気<rt>だいにんき</rt></ruby></mark></p>', 'a reading is never split');
    assert.equal(draw('雨。', undefined, '傘'), '<p>雨。</p>');

    const box = fakeElement('div');
    const explanation = { translation: 'It rains today.', points: [{ japanese: '雨が降る', explanation: 'x' }, { japanese: '今', explanation: 'y' }], note: '' };
    renderExplanation(box, explanation, 'en', { sentence: '今日は雨が降る。', readings: [[0, 2, 'きょう'], [3, 1, 'あめ'], [5, 1, 'ふ']], left: 2 });
    const html = markup(box);
    assert.ok(html.includes('<span><ruby>雨<rt>あめ</rt></ruby>が<ruby>降<rt>ふ</rt></ruby>る</span>'));
    assert.ok(html.includes('<span>今</span>'), 'half a word has no reading of its own');
    assert.ok(html.includes('2 left this week'));
    renderExplanation(box, explanation, 'en');
    assert.ok(!markup(box).includes('left this week') && !markup(box).includes('<ruby>'));
  });

  test(`${browser} shows the sentence it will read`, () => {
    assert.equal(renderLine('', '傘'), '', 'no line without a sentence');
    const html = renderLine('「傘」を<b>持って</b>行こう。', '傘');
    assert.ok(html.includes('data-sentence="「傘」を&lt;b>持って&lt;/b>行こう。"'));
    assert.ok(html.includes('「<mark class="tsukeru-sentence-word">傘</mark>」を&lt;b>'));
    // A word late in a long sentence stays visible; the whole sentence is still played.
    const long = `${'あ'.repeat(40)}傘を持って行こう。`;
    const late = renderLine(long, '傘');
    assert.ok(late.includes(`>…${'あ'.repeat(10)}<mark class="tsukeru-sentence-word">傘</mark>`));
    assert.ok(late.includes(`data-sentence="${long}"`));
    assert.ok(!html.includes('tsukeru-supporter-tag'), 'everyone can try it, so no Supporter tag');
  });

  test(`${browser} shows the sentence inside the Explain button while sentence audio is off`, () => {
    setAudio(false);
    const html = renderLine('傘を持って行こう。', '傘');
    setAudio(true);
    assert.ok(html.includes('tsukeru-explain-btn'));
    assert.ok(!html.includes('tsukeru-sentence-play'), 'nothing to play, as on the website');
    assert.equal((html.match(/<button/g) || []).length, 1, 'one button for the whole row');
    assert.match(html, /tsukeru-explain-preview" lang="ja"><mark class="tsukeru-sentence-word">傘<\/mark>を持って行こう。/);
    setAudio(false);
    const late = renderLine(`${'あ'.repeat(20)}傘を持って行こう。`, '傘');
    setAudio(true);
    assert.ok(late.includes(`>…${'あ'.repeat(6)}<mark`), 'a word late in the sentence stays on its one line');
    assert.ok(renderLine('傘を持って行こう。', '傘').includes('tsukeru-sentence-play'), 'back once it is on');
  });
}
