/*
Module: content-caption-study
Purpose: Study with a video's subtitles: the transcript panel (jump to a line, add a word's line to Anki, lines with just one new word), pausing after each line and repeating a line, the reader's own subtitle file with a timing shift, a second subtitle language, the video's new words in one press, and the picture on an Anki card.

Inputs:
- The current cue list, video and player surfaces (content-caption-cues, -tools, content-captions).
- A subtitle file the reader chooses (SRT, VTT, ASS/SSA or TTML), read in this page.
- `youtube-second` messages from page-captions: the second language's track, asked for by the reader.
- Clicks and key presses on Tsukeru's own controls.

Outputs:
- The Lines panel, a one-line second-language strip, and the words panel's buttons.
- `captionPicture()`: a small JPEG of the frame on screen as base64, or '' where the site does not allow it.
- `parseAssSubtitles()`, `singleNewWord()` and `secondLineAt()`, used by the tests.

Side Effects:
- Seeks, pauses and plays the video as the reader asks; never on Netflix, whose player stops when it is seeked.
- Adds a Tsukeru caption layer to the video for the reader's own file (content-caption-layer).
- Sends chosen words to the background (`wordsAddMany`), which keeps My Words and Anki.

Failure Modes:
- Without a cue list the panel offers the reader's own file. A file that does not parse, or has no Japanese, says so.
- A second language the player does not load leaves the strip hidden.

Security Notes:
- Subtitle files stay in the browser: only their Japanese lines go for furigana, like any caption.
- Everything from a file is set as text; processed lines go through the shared sanitizer.
- Controls act only on trusted input. A picture is taken only when the reader adds a word to Anki, and goes only to Anki on this computer.
*/

const CAPTION_FILE_MAX_BYTES = 4 * 1024 * 1024;
const CAPTION_TRANSCRIPT_MAX = 3000;
const CAPTION_SHIFT_STEP_S = 0.5;
const CAPTION_SHIFT_MAX_S = 600;
const CAPTION_PICTURE_WIDTH = 640;
const CAPTION_FREE_WORDS = 5;
const CAPTION_LINE_END_S = 0.12;

let captionStudy = { autoPause: false, repeat: false, line: -1, pausedAt: -1 };
let captionTranscript = null;
let captionSecond = { key: '', cues: [], root: null, wanted: false };
// The second language's own track, and the mode it had before Tsukeru showed it instead.
let captionSecondTrack = null;
let captionStudyBound = false;
let captionFileInput = null;

// ── Reading subtitle files ───────────────────────────────────────────────────

function assTime(value) {
  const match = String(value || '').trim().match(/^(\d+):(\d{2}):(\d{2})[.:](\d{1,2})$/);
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4].padEnd(2, '0')) / 100 : NaN;
}

/** ASS/SSA dialogue lines as `{ start, end, text }`, without styling codes and drawings. */
function parseAssSubtitles(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  let format = null;
  let inEvents = false;
  const found = [];
  for (const line of lines) {
    const section = line.match(/^\s*\[(.+?)\]\s*$/);
    if (section) {
      inEvents = section[1].toLowerCase() === 'events';
      continue;
    }
    if (!inEvents) continue;
    const entry = line.match(/^(Format|Dialogue)\s*:\s*(.*)$/i);
    if (!entry) continue;
    if (entry[1].toLowerCase() === 'format') {
      format = entry[2].split(',').map((name) => name.trim().toLowerCase());
      continue;
    }
    if (!format || !format.includes('text')) continue;
    // The text is the last field and may hold commas itself.
    const parts = entry[2].split(',');
    const fields = parts.slice(0, format.length - 1);
    fields.push(parts.slice(format.length - 1).join(','));
    const raw = fields[format.indexOf('text')] || '';
    if (/\{[^}]*\\p[1-9]/.test(raw)) continue;
    const plain = raw.replace(/\{[^}]*\}/g, '').replace(/\\N/gi, '\n').replace(/\\h/g, ' ').trim();
    if (plain) found.push({ start: assTime(fields[format.indexOf('start')]), end: assTime(fields[format.indexOf('end')]), text: plain });
    if (found.length >= CAPTION_MAX_CUES) break;
  }
  return found;
}

/** A subtitle file's Japanese cues, whichever of the four formats it is. */
function parseReaderSubtitles(text) {
  if (/^\s*\[events\]/im.test(text) && /^\s*dialogue\s*:/im.test(text)) {
    return finishCues(parseAssSubtitles(text).map((line) => plainCue(line.start, line.end, line.text)));
  }
  return parseSubtitleFile(text);
}

/** Japanese files are often not UTF-8: use Shift_JIS or EUC-JP when UTF-8 does not fit. */
function decodeSubtitleBytes(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (_) { /* Not UTF-8. */ }
  const guesses = ['shift_jis', 'euc-jp'].map((name) => new TextDecoder(name).decode(bytes));
  const damage = (value) => (value.match(/\uFFFD/g) || []).length;
  return damage(guesses[0]) <= damage(guesses[1]) ? guesses[0] : guesses[1];
}

function chooseSubtitleFile() {
  if (!captionFileInput) {
    captionFileInput = document.createElement('input');
    captionFileInput.type = 'file';
    captionFileInput.accept = '.srt,.vtt,.ass,.ssa,.ttml,.xml';
    captionFileInput.style.display = 'none';
    captionFileInput.setAttribute('data-tsukeru-extension-ui', 'true');
    captionFileInput.addEventListener('change', () => {
      const file = captionFileInput.files?.[0];
      captionFileInput.value = '';
      if (file) openSubtitleFile(file).catch(() => showCaptionFileProblem());
    });
    document.body.appendChild(captionFileInput);
  }
  captionFileInput.click();
}

function showCaptionFileProblem() {
  showToast(t('caption_file_problem', undefined, 'No Japanese subtitle lines were found in that file.'), { type: 'error' });
}

async function openSubtitleFile(file) {
  const video = captionToolsVideo();
  if (!video || file.size > CAPTION_FILE_MAX_BYTES) return showCaptionFileProblem();
  const cues = parseReaderSubtitles(decodeSubtitleBytes(new Uint8Array(await file.arrayBuffer())));
  if (!cues.length) return showCaptionFileProblem();
  setCaptionCueTrack(`reader:${file.name}:${file.size}`, 'reader', cues);
  captionClockOffset = 0;
  showReaderSubtitles(video);
  noteCaptionText();
  showCaptionTranscript();
  return undefined;
}

/** Move the subtitles against the video: positive shows them earlier. */
function shiftSubtitles(seconds) {
  if (!captionCueTrack) return;
  captionClockOffset = Math.max(-CAPTION_SHIFT_MAX_S, Math.min(CAPTION_SHIFT_MAX_S, Math.round((captionClockOffset + seconds) * 10) / 10));
  onCaptionPiecesStored();
  updateTranscriptShift();
  followTranscript(true);
}

// ── Lines ────────────────────────────────────────────────────────────────────

function studyVideoTime() {
  return captionCueTime(captionToolsVideo());
}

function seekToCue(cue) {
  const video = captionToolsVideo();
  if (!video || !cue || !canSeekCaptions()) return;
  captionStudy.pausedAt = -1;
  video.currentTime = Math.max(0, cue.start - captionClockOffset + 0.01);
  if (video.paused) video.play()?.catch?.(() => {});
}

/** The words of a processed line that are not yet known, by My Words identity. */
function newWordsInLine(cue) {
  const fresh = new Map();
  for (const piece of cue.pieces) {
    const html = captionPieceHtml(piece);
    if (html === null) return null;
    const box = document.createElement('p');
    box.append(sanitizeHtmlFragment(html));
    for (const element of getAnalysisWordElements(box)) {
      if (element.getAttribute?.('data-tsukeru-continued') === '1') continue;
      const identity = wordIdentityOf(element);
      const state = identity?.id ? wordStates.get(identity.id) : 'known';
      if (identity?.id && state !== 'known' && state !== 'ignored') {
        const info = getAnalysisWordData(element);
        fresh.set(identity.id, { ...identity, level: info.jlpt || '', band: info.band || '' });
      }
    }
  }
  return [...fresh.values()];
}

/** The one word a line has that is new, when everything else in it is known. */
function singleNewWord(words, knownCount) {
  return Array.isArray(words) && words.length === 1 && knownCount > 0 ? words[0] : null;
}

/** Whether the reader marks enough words Known for "one new word" to mean anything. */
function knownWordCount() {
  let count = 0;
  for (const state of wordStates.values()) if (state === 'known' && (count += 1) >= 50) break;
  return count >= 50 ? count : 0;
}

/** Pause after a line, or repeat it: checked as the video plays. */
function onCaptionStudyTime(event) {
  const video = event.target;
  if (!(video instanceof HTMLVideoElement) || (!captionStudy.autoPause && !captionStudy.repeat && !captionTranscript && !captionSecond.root)) return;
  if (video !== captionToolsVideo() || !captionCueTrack?.cues?.length) return;
  const cues = captionCueTrack.cues;
  const time = captionCueTime(video);
  followTranscript();
  showSecondLine(time);
  if (!canSeekCaptions()) return;
  const line = captionStudy.line >= 0 && cues[captionStudy.line] ? captionStudy.line : -1;
  const ended = line >= 0 && time >= cues[line].end - CAPTION_LINE_END_S && time < cues[line].end + 1.5;
  if (ended && captionStudy.repeat && !video.paused) {
    video.currentTime = Math.max(0, cues[line].start - captionClockOffset + 0.01);
    return;
  }
  if (ended && captionStudy.autoPause && captionStudy.pausedAt !== line && !video.paused) {
    captionStudy.pausedAt = line;
    video.pause();
    showCaptionTools();
    return;
  }
  const now = cueIndexAt(time);
  if (now !== captionStudy.line && !(captionStudy.repeat && ended)) {
    captionStudy.line = now;
    if (captionStudy.pausedAt !== now) captionStudy.pausedAt = -1;
  }
}

function setCaptionStudy(option, on) {
  captionStudy[option] = on;
  if (on) {
    // Repeating and pausing at the same line end would fight each other.
    captionStudy[option === 'repeat' ? 'autoPause' : 'repeat'] = false;
    captionStudy.line = cueIndexAt(studyVideoTime());
    captionStudy.pausedAt = -1;
  }
  captionTranscript?.buttons.forEach((button) => button.setAttribute('aria-pressed', String(captionStudy[button.dataset.option] === true)));
}

// ── The Lines panel ──────────────────────────────────────────────────────────

function studyButton(label, action, { option = '', className = '' } = {}) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `tsukeru-caption-study-button ${className}`.trim();
  button.textContent = label;
  if (option) {
    button.dataset.option = option;
    button.setAttribute('aria-pressed', String(captionStudy[option] === true));
  }
  button.addEventListener('click', (event) => { if (event.isTrusted) action(button); });
  return button;
}

function clockText(seconds) {
  const whole = Math.max(0, Math.floor(seconds));
  const tail = `${String(Math.floor(whole / 60) % 60).padStart(whole >= 3600 ? 2 : 1, '0')}:${String(whole % 60).padStart(2, '0')}`;
  return whole >= 3600 ? `${Math.floor(whole / 3600)}:${tail}` : tail;
}

function updateTranscriptShift() {
  const shift = captionTranscript?.shift;
  if (shift) shift.textContent = `${captionClockOffset > 0 ? '+' : ''}${captionClockOffset.toFixed(1)}s`;
}

function buildTranscriptControls(hasCues) {
  const controls = document.createElement('div');
  controls.className = 'tsukeru-caption-study-controls';
  const buttons = [];
  if (hasCues && canSeekCaptions()) {
    buttons.push(
      studyButton(t('caption_study_pause', undefined, 'Pause after each line'), () => setCaptionStudy('autoPause', !captionStudy.autoPause), { option: 'autoPause' }),
      studyButton(t('caption_study_repeat', undefined, 'Repeat this line'), () => setCaptionStudy('repeat', !captionStudy.repeat), { option: 'repeat' }),
    );
    controls.append(...buttons);
  }
  if (hasCues && canOfferSecondLanguage()) {
    controls.append(studyButton(t('caption_study_second', undefined, 'Second language'), (button) => {
      captionSecond.wanted ? stopSecondLanguage() : startSecondLanguage();
      button.setAttribute('aria-pressed', String(captionSecond.wanted));
    }, { option: 'second' }));
    controls.lastChild.setAttribute('aria-pressed', String(captionSecond.wanted));
  }
  controls.append(studyButton(t('caption_file_open', undefined, 'Open subtitle file'), chooseSubtitleFile));
  let shift = null;
  if (hasCues && !isNetflixPage()) {
    const timing = document.createElement('span');
    timing.className = 'tsukeru-caption-study-shift';
    shift = captionText('span', 'tsukeru-caption-study-shift-value', '');
    const later = studyButton('−', () => shiftSubtitles(-CAPTION_SHIFT_STEP_S));
    const earlier = studyButton('+', () => shiftSubtitles(CAPTION_SHIFT_STEP_S));
    later.setAttribute('aria-label', t('caption_shift_later', undefined, 'Show subtitles later'));
    earlier.setAttribute('aria-label', t('caption_shift_earlier', undefined, 'Show subtitles earlier'));
    timing.append(captionText('span', '', t('caption_shift', undefined, 'Timing')), later, shift, earlier);
    controls.append(timing);
  }
  return { controls, buttons, shift };
}

function transcriptRow(cue, index) {
  const row = document.createElement('li');
  row.className = 'tsukeru-transcript-line';
  row.dataset.index = String(index);
  const jump = document.createElement(canSeekCaptions() ? 'button' : 'span');
  if (jump.tagName === 'BUTTON') {
    jump.type = 'button';
    jump.title = t('caption_line_jump', undefined, 'Play from this line');
    jump.addEventListener('click', (event) => { if (event.isTrusted) seekToCue(cue); });
  }
  jump.className = 'tsukeru-transcript-line-time';
  jump.textContent = clockText(cue.start - captionClockOffset);
  const text = document.createElement('span');
  text.className = 'tsukeru-transcript-line-text';
  text.setAttribute('lang', 'ja');
  fillTranscriptLine(text, cue);
  row.append(jump, text);
  return row;
}

/** The line with furigana once it is processed, so its words open the dictionary; plain text before. */
function fillTranscriptLine(node, cue) {
  const pieces = cue.pieces.map((piece) => captionPieceHtml(piece));
  if (pieces.length && pieces.every((html) => html !== null)) {
    node.replaceChildren();
    pieces.forEach((html, index) => {
      if (index) node.append(document.createElement('br'));
      node.append(sanitizeHtmlFragment(html));
    });
    // The dictionary and word states read this marker, as in the caption layer.
    node.setAttribute('data-tsukeru-wrapper', '1');
    node.dataset.ready = 'true';
  } else {
    node.textContent = cue.text;
  }
}

/** Fill lines whose furigana arrived, and mark the ones with just one new word. */
function refreshTranscriptLines() {
  if (!captionTranscript) return;
  const known = knownWordCount();
  for (const row of captionTranscript.list.children) {
    const cue = captionTranscript.cues[Number(row.dataset.index)];
    const text = row.querySelector('.tsukeru-transcript-line-text');
    if (!cue || !text) continue;
    if (text.dataset.ready !== 'true') fillTranscriptLine(text, cue);
    if (!known || row.dataset.checked === 'true' || text.dataset.ready !== 'true') continue;
    row.dataset.checked = 'true';
    const word = singleNewWord(newWordsInLine(cue), known);
    if (!word) continue;
    row.dataset.oneNew = 'true';
    const badge = captionText('span', 'tsukeru-transcript-line-new', t('caption_line_one_new', [word.word], `1 new: ${word.word}`));
    row.append(badge);
  }
}

function closeTranscript() {
  captionTranscript = null;
}

/** The video's lines with their times; opens beside the video and follows it. */
function showCaptionTranscript() {
  const cues = (captionCueTrack?.cues || []).slice(0, CAPTION_TRANSCRIPT_MAX);
  const body = openCaptionPanel('lines');
  body.append(captionText('p', 'tsukeru-caption-card-title', t('caption_lines_title', undefined, 'Lines in this video')));
  const { controls, buttons, shift } = buildTranscriptControls(cues.length > 0);
  body.append(controls);
  if (!cues.length) {
    body.append(captionText('p', 'tsukeru-caption-card-text', t('caption_lines_none', undefined, 'No subtitle lines are known for this video. You can open your own subtitle file.')));
    // A player that shows its captions as page text may have loaded a file Tsukeru has not looked for yet.
    findPlayerSubtitleFile('').then(() => {
      if (body.isConnected && captionCueTrack?.cues?.length) showCaptionTranscript();
    }).catch(() => {});
    return;
  }
  const list = document.createElement('ol');
  list.className = 'tsukeru-transcript-lines';
  list.append(...cues.map(transcriptRow));
  body.append(list);
  captionTranscript = { body, list, cues, buttons, shift, current: -1, touchedAt: 0 };
  for (const type of ['wheel', 'touchmove', 'pointerdown']) list.addEventListener(type, () => { if (captionTranscript) captionTranscript.touchedAt = Date.now(); }, { passive: true });
  updateTranscriptShift();
  refreshTranscriptLines();
  followTranscript(true);
  processWholeCaptionTrack();
}

/** Mark the line on screen and keep it in view, unless the reader scrolled a moment ago. */
function followTranscript(force = false) {
  if (!captionTranscript) return;
  if (!captionTranscript.body.isConnected) return closeTranscript();
  const index = cueIndexAt(studyVideoTime());
  if (!force && index === captionTranscript.current) return undefined;
  captionTranscript.list.children[captionTranscript.current]?.removeAttribute('aria-current');
  captionTranscript.current = index;
  const row = captionTranscript.list.children[index];
  if (!row) return undefined;
  row.setAttribute('aria-current', 'true');
  if (force || Date.now() - captionTranscript.touchedAt > 5000) {
    const list = captionTranscript.list;
    list.scrollTop = row.offsetTop - list.offsetTop - list.clientHeight / 2 + row.clientHeight / 2;
  }
  return undefined;
}

// ── A second subtitle language ───────────────────────────────────────────────

/** The second language is the reader's display language, or English for Japanese readers. */
function secondLanguage() {
  const language = TsukeruI18n.language();
  return language === 'ja' ? 'en' : language;
}

function secondLanguageMatches(tag) {
  const wanted = secondLanguage().toLowerCase();
  const value = String(tag || '').toLowerCase();
  return value === wanted || value.split('-')[0] === wanted.split('-')[0];
}

function secondTextTrack() {
  return Array.from(captionToolsVideo()?.textTracks || [])
    .find((track) => ['subtitles', 'captions'].includes(track.kind) && secondLanguageMatches(track.language)) || null;
}

function canOfferSecondLanguage() {
  return currentSite === 'youtube' || Boolean(secondTextTrack());
}

function secondCues(track) {
  return Array.from(track?.cues || []).slice(0, CAPTION_MAX_CUES)
    .map((cue) => ({ start: cue.startTime, end: cue.endTime, text: stripVttTags(cue.text || '').replace(/\s+/g, ' ').trim() }))
    .filter((cue) => cue.text && cue.end > cue.start);
}

/** The second language's text during `time`. */
function secondLineAt(cues, time) {
  return cues.filter((cue) => cue.start <= time && cue.end > time).map((cue) => cue.text).join(' ').slice(0, 400);
}

function startSecondLanguage() {
  captionSecond = { key: captionCueTrack?.key || '', cues: [], root: captionSecond.root, wanted: true };
  if (currentSite === 'youtube') {
    // YouTube's own player loads the track; page-captions passes it on.
    window.postMessage({ source: 'tsukeru-content-captions', kind: 'youtube-second-request', video: currentYoutubeVideoId(), lang: secondLanguage() }, location.origin);
    return;
  }
  const track = secondTextTrack();
  if (!track) return;
  // `hidden` loads a track's cues without the browser drawing them behind the Japanese line.
  captionSecondTrack = { track, mode: track.mode };
  track.mode = 'hidden';
  const take = () => { captionSecond.cues = secondCues(track); };
  take();
  if (!captionSecond.cues.length) setTimeout(take, 1500);
}

function stopSecondLanguage() {
  if (captionSecondTrack) captionSecondTrack.track.mode = captionSecondTrack.mode;
  captionSecondTrack = null;
  captionSecond.root?.remove();
  captionSecond = { key: '', cues: [], root: null, wanted: false };
}

/** The second language's track from YouTube's player (untrusted page data). */
function noteSecondYoutubeTrack(body) {
  if (!captionSecond.wanted) return;
  try {
    const events = JSON.parse(body)?.events;
    captionSecond.cues = (Array.isArray(events) ? events : []).slice(0, CAPTION_MAX_CUES)
      .filter((event) => event && !event.aAppend && Array.isArray(event.segs))
      .map((event) => ({
        start: Number(event.tStartMs) / 1000,
        end: (Number(event.tStartMs) + Number(event.dDurationMs)) / 1000,
        text: event.segs.map((seg) => (typeof seg?.utf8 === 'string' ? seg.utf8 : '')).join('').replace(/\s+/g, ' ').trim(),
      }))
      .filter((cue) => cue.text && cue.end > cue.start);
  } catch (_) {
    captionSecond.cues = [];
  }
  if (!captionSecond.cues.length) showToast(t('caption_second_none', undefined, 'This video has no subtitles in your language.'), { type: 'info' });
}

/** The strip under the player's top edge: blurred until the reader points at it. */
function showSecondLine(time) {
  if (!captionSecond.wanted) return;
  if (captionSecond.key !== captionCueTrack?.key) return stopSecondLanguage();
  const line = secondLineAt(captionSecond.cues, time);
  if (!captionSecond.root) {
    captionSecond.root = captionSurface('tsukeru-caption-second');
    captionSecond.root.tabIndex = 0;
    captionSecond.root.title = t('caption_second_hint', undefined, 'Point here to read it');
  }
  mountCaptionSurface(captionSecond.root);
  if (captionSecond.root.textContent !== line) captionSecond.root.textContent = line;
  captionSecond.root.hidden = !line;
  return undefined;
}

// ── The video's new words ────────────────────────────────────────────────────

/** Each new word with the first line it appears in, for My Words and Anki. */
function videoStudyWords() {
  const words = new Map();
  for (const cue of captionCueTrack?.cues || []) {
    const fresh = newWordsInLine(cue);
    for (const identity of fresh || []) {
      if (!words.has(identity.id)) {
        words.set(identity.id, { word: identity.word, reading: identity.reading, level: identity.level, band: identity.band, sentence: cueSentenceText(cue) });
      }
    }
  }
  return [...words.values()];
}

/** The words panel's buttons for a paid plan: every new word to My Words, or on to Anki. */
function videoWordsActions() {
  const actions = document.createElement('div');
  actions.className = 'tsukeru-caption-card-actions';
  const note = captionText('p', 'tsukeru-caption-card-note', '');
  note.setAttribute('role', 'status');
  const add = async (button, anki) => {
    const words = videoStudyWords();
    if (!words.length) {
      note.textContent = t('video_words_no_new', undefined, 'No new words to add.');
      return;
    }
    button.disabled = true;
    const answer = await askBackground({ action: 'wordsAddMany', words, anki });
    button.disabled = false;
    if (!answer?.success) {
      note.textContent = ankiErrorMessage(answer?.error);
      return;
    }
    note.textContent = answer.sent
      ? t('anki_sent_count', [String(answer.sent)], `Sent ${answer.sent} cards to Anki.`)
      : t('video_words_added', [String(answer.added)], `Added ${answer.added} words to My Words.`);
  };
  const words = document.createElement('button');
  words.type = 'button';
  words.className = 'tsukeru-caption-card-primary';
  words.textContent = t('video_words_add_all', undefined, 'Add all to My Words');
  words.addEventListener('click', (event) => { if (event.isTrusted) add(words, false); });
  const anki = document.createElement('button');
  anki.type = 'button';
  anki.className = 'tsukeru-caption-card-later';
  anki.textContent = t('anki_add_all', undefined, 'Add all to Anki');
  anki.addEventListener('click', (event) => { if (event.isTrusted) add(anki, true); });
  actions.append(words, anki);
  return [actions, note];
}

// ── The picture on a card ────────────────────────────────────────────────────

/** The frame on screen as a small JPEG (base64, no prefix), or '' when the site or its protection does not allow it. */
function captionPicture() {
  const video = captionToolsVideo();
  if (!video?.videoWidth || !video.videoHeight) return '';
  try {
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(CAPTION_PICTURE_WIDTH, video.videoWidth);
    canvas.height = Math.round(canvas.width * (video.videoHeight / video.videoWidth));
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    // Protected video draws as plain black: no picture is better than that.
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let bright = 0;
    for (let i = 0; i < pixels.length; i += 4 * 97) if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 24) bright += 1;
    if (!bright) return '';
    return canvas.toDataURL('image/jpeg', 0.8).split(',')[1] || '';
  } catch (_) {
    return '';
  }
}

// ── Lifecycle ────────────────────────────────────────────────────────────────

function bindCaptionStudy() {
  if (captionStudyBound) return;
  captionStudyBound = true;
  document.addEventListener('timeupdate', onCaptionStudyTime, true);
}

function stopCaptionStudy() {
  closeTranscript();
  stopSecondLanguage();
  captionStudy = { autoPause: false, repeat: false, line: -1, pausedAt: -1 };
}
