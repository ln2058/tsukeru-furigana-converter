// Studying with subtitles: the reader's own files, the second language, lines
// with one new word, and subtitles named in a stream's playlist.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (browser, file) => readFileSync(new URL(`../${browser}/js/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const pick = (source, name) => source.slice(source.indexOf(`function ${name}(`), source.indexOf('\n}\n', source.indexOf(`function ${name}(`)) + 3);

for (const browser of ['chrome', 'firefox']) {
  const study = read(browser, 'content-caption-study.js');
  const layer = read(browser, 'content-caption-layer.js');

  test(`${browser} ASS subtitles: dialogue in any field order, without codes and drawings`, () => {
    const parse = new Function(`const CAPTION_MAX_CUES = 100;\n${pick(study, 'assTime')}${pick(study, 'parseAssSubtitles')}return parseAssSubtitles;`)();
    const file = ['[Script Info]', 'Title: x', '[Events]', 'Format: Layer, Start, End, Style, Text',
      'Dialogue: 0,0:00:01.50,0:00:03.00,Main,{\\an8\\i1}行こう、{\\i0}一緒に\\Nね', 'Comment: 0,0:00:01.00,0:00:02.00,Main,メモ',
      'Dialogue: 0,0:00:04.00,0:00:05.00,Main,{\\p1}m 0 0 l 1 1{\\p0}', 'Dialogue: 0,1:02:03.04,1:02:05.00,Main,はい, そう'].join('\r\n');
    assert.deepEqual(parse(file), [
      { start: 1.5, end: 3, text: '行こう、一緒に\nね' },
      { start: 3723.04, end: 3725, text: 'はい, そう' },
    ]);
  });

  test(`${browser} a file in Shift_JIS or EUC-JP reads as well as UTF-8`, () => {
    const decode = new Function('TextDecoder', `${pick(study, 'decodeSubtitleBytes')}return decodeSubtitleBytes;`)(TextDecoder);
    assert.equal(decode(new TextEncoder().encode('日本')), '日本');
    assert.equal(decode(new Uint8Array([0x93, 0xfa, 0x96, 0x7b])), '日本');
    assert.equal(decode(new Uint8Array([0xc6, 0xfc, 0xcb, 0xdc])), '日本');
  });

  test(`${browser} one new word counts only when the reader's other words are known`, () => {
    const single = new Function(`${pick(study, 'singleNewWord')}return singleNewWord;`)();
    assert.deepEqual(single([{ word: '傘' }], 50), { word: '傘' });
    assert.equal(single([{ word: '傘' }], 0), null);
    assert.equal(single([{ word: '傘' }, { word: '本' }], 50), null);
    assert.equal(single(null, 50), null, 'a line not processed yet');
  });

  test(`${browser} the second language shows only during its lines`, () => {
    const at = new Function(`${pick(study, 'secondLineAt')}return secondLineAt;`)();
    const cues = [{ start: 1, end: 3, text: 'Hello' }, { start: 2, end: 4, text: 'there' }];
    assert.deepEqual([at(cues, 0.5), at(cues, 1), at(cues, 2.5), at(cues, 4)], ['', 'Hello', 'Hello there', '']);
  });

  test(`${browser} a stream playlist names the Japanese subtitles, and only https parts are read`, () => {
    const languages = layer.match(/const CAPTION_JAPANESE_(?:LANG|LABEL)_RE[^\n]*\n/g).join('');
    const api = new Function(`${languages}const CAPTION_MAX_SEGMENTS = 400;\n${pick(layer, 'hlsAttributes')}${pick(layer, 'hlsJapaneseSubtitles')}${pick(layer, 'hlsSegments')}return { hlsJapaneseSubtitles, hlsSegments };`)();
    const master = ['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,LANGUAGE="ja",URI="audio.m3u8"',
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="English, CC",LANGUAGE="en",URI="en.m3u8"',
      '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="日本語",LANGUAGE="ja",URI="sub/ja.m3u8?t=1"'].join('\n');
    assert.equal(api.hlsJapaneseSubtitles(master, 'https://v.test/a/master.m3u8'), 'https://v.test/a/sub/ja.m3u8?t=1');
    assert.equal(api.hlsJapaneseSubtitles('#EXTM3U', 'https://v.test/a.m3u8'), '');
    assert.deepEqual(api.hlsSegments('#EXTINF:6,\n1.vtt\n\n#EXTINF:6,\nhttp://other.test/2.vtt\n', 'https://v.test/s/ja.m3u8'), ['https://v.test/s/1.vtt']);
  });
}
