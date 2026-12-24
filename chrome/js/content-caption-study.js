/*
Module: content-caption-study
Purpose: Study with a video's subtitles: the transcript panel (jump to a line, add a word's line to Anki, lines with just one new word), pausing after each line and repeating a line, the reader's own subtitle file with a timing shift, a second subtitle language, the video's new words in one press, and the picture on an Anki card.

Inputs:
- The current cue list, video and player surfaces (content-caption-cues, -tools, content-captions).
- A subtitle file the reader chooses (SRT, VTT, ASS/SSA or TTML), read in this page.
- `youtube-second` messages from page-captions: the second language's track, asked for by the reader.
- Clicks, drags and key presses on Tsukeru's own controls.
- The reader's level and vocabulary estimate (`vocabGet`), and their My Words states: which words are new to them.
- `captionLinesPanel` in local storage: where the reader left the Lines panel; `captionSecondLanguage`: the second language they chose, and whether its line stays clear.

Outputs:
- The Lines panel, a one-line second-language strip, and the words panel's buttons.
- `captionPicture()`: a small JPEG of the frame on screen as base64, or '' where the site does not allow it.
- `parseAssSubtitles()`, `singleNewWord()` and `secondLineAt()`, used by the tests.

Side Effects:
- Seeks, pauses and plays the video as the reader asks; never on Netflix, whose player stops when it is seeked.
- Keeps the Lines panel's place and size, for normal viewing and for fullscreen, in local storage once it is moved or resized.
- Adds a Tsukeru caption layer to the video for the reader's own file (content-caption-layer).
- Sends chosen words to the background (`wordsAddMany`), which keeps My Words and Anki.
- Notes that the Lines panel was used, for the anonymous usage counters (`noteTsukeruFeature`).

Failure Modes:
- Once the daily caption allowance is used the panel closes, pausing and repeating stop, and opening it shows the limit card.
- When the video changes, an open panel shows the new video's lines, or says none are known until they arrive.
- Without a cue list the panel asks for YouTube's lines again, offers to turn Japanese captions on when they are off, and offers the reader's own file. A file that does not parse, or has no Japanese, says so.
- A stored place that is damaged, or no longer fits the window, is ignored or moved back inside.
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
const CAPTION_PANEL_KEY = 'captionLinesPanel';
const CAPTION_SECOND_KEY = 'captionSecondLanguage';
// The line shows clearly this long after it is turned on, so the reader sees where it is.
const CAPTION_SECOND_REVEAL_MS = 6000;
// Offered on YouTube, which translates into them when the video has no track of its own.
const CAPTION_SECOND_LANGUAGES = ['en', 'es', 'fr', 'de', 'it', 'pt-BR', 'nl', 'pl', 'ru', 'uk', 'tr', 'ar', 'hi', 'id', 'th', 'vi', 'ko', 'zh-Hans', 'zh-Hant'];
const CAPTION_PANEL_MIN_WIDTH = 260;
const CAPTION_PANEL_MIN_HEIGHT = 200;
const CAPTION_PANEL_MARGIN = 8;
const CAPTION_PANEL_DRAG_THRESHOLD = 4;

let captionStudy = { autoPause: false, repeat: false, line: -1, pausedAt: -1 };
let captionTranscript = null;
let captionSecond = { key: '', cues: [], root: null, wanted: false, revealUntil: 0 };
let captionSecondChoice = { language: '', clear: false };
// The second language's own track, and the mode it had before Tsukeru showed it instead.
let captionSecondTrack = null;
let captionStudyBound = false;
let captionFileInput = null;
// Where the reader left the Lines panel (null: its usual place), and whether its extra controls are open.
let captionPanelPlaces = { window: null, fullscreen: null };
let captionStudyMore = false;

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
  // Playing from a line picks the video up again at once.
  followTranscript(true);
}

// The reader's chosen level and vocabulary estimate, for which words are new to them.
let readerEstimate = null;

async function loadReaderEstimate() {
  const answer = await askBackground({ action: 'vocabGet' });
  if (answer?.success) readerEstimate = { ready: answer.ready === true, ability: Number(answer.ability), level: answer.level || null };
  return readerEstimate;
}

/** What a page word is to this reader (word-rules' wordStanding). */
function standingOf(identity, info) {
  return wordRules().wordStanding(info, wordStates.get(identity.id), readerEstimate);
}

/** The words of a processed line the reader does not know, by My Words identity: `standing` is 'new' or 'learning'. */
function unknownWordsInLine(cue) {
  const fresh = new Map();
  for (const piece of cue.pieces) {
    const html = captionPieceHtml(piece);
    if (html === null) return null;
    const box = document.createElement('p');
    box.append(sanitizeHtmlFragment(html));
    for (const element of getAnalysisWordElements(box)) {
      if (element.getAttribute?.('data-tsukeru-continued') === '1') continue;
      const identity = wordIdentityOf(element);
      if (!identity?.id) continue;
      const info = getAnalysisWordData(element);
      const standing = standingOf(identity, info);
      if (standing === 'new' || standing === 'learning') {
        fresh.set(identity.id, { ...identity, level: info.jlpt || '', band: info.band || '', standing });
      }
    }
  }
  return [...fresh.values()];
}

/** The one word a line has that is new, when everything else in it is known; a word being learned is not new. */
function singleNewWord(words, enoughKnown) {
  return Array.isArray(words) && words.length === 1 && words[0].standing === 'new' && enoughKnown ? words[0] : null;
}

/** Whether enough is known of the reader's vocabulary for "one new word" to mean anything: their level, or 50 words marked Known. */
function knowsReaderWords() {
  if (readerEstimate?.ready) return true;
  let count = 0;
  for (const state of wordStates.values()) if (state === 'known' && (count += 1) >= 50) break;
  return count >= 50;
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

/** The panel's controls: the everyday ones in one row, the rest behind More. */
function buildTranscriptControls(hasCues) {
  const controls = document.createElement('div');
  controls.className = 'tsukeru-caption-study-controls';
  const buttons = [];
  if (hasCues && canSeekCaptions()) {
    buttons.push(
      studyButton(t('caption_study_pause', undefined, 'Pause after each line'), () => setCaptionStudy('autoPause', !captionStudy.autoPause), { option: 'autoPause' }),
      studyButton(t('caption_study_repeat', undefined, 'Repeat this line'), () => setCaptionStudy('repeat', !captionStudy.repeat), { option: 'repeat' }),
    );
    buttons.forEach((button) => { button.title = button.textContent; });
    controls.append(...buttons);
  }
  // Without the everyday controls there is room for the others.
  const extra = buttons.length ? document.createElement('div') : controls;
  if (extra !== controls) {
    extra.className = 'tsukeru-caption-study-controls tsukeru-caption-study-extra';
    extra.hidden = !captionStudyMore;
    const more = studyButton(t('caption_study_more', undefined, 'More'), () => {
      captionStudyMore = !captionStudyMore;
      extra.hidden = !captionStudyMore;
      more.setAttribute('aria-expanded', String(captionStudyMore));
    }, { className: 'tsukeru-caption-study-more' });
    more.setAttribute('aria-expanded', String(captionStudyMore));
    controls.append(more);
  }
  if (hasCues && canOfferSecondLanguage()) {
    const second = studyButton(t('caption_study_second', undefined, 'Second language'), () => {
      captionSecond.wanted ? stopSecondLanguage() : startSecondLanguage();
      second.setAttribute('aria-pressed', String(captionSecond.wanted));
    }, { option: 'second' });
    second.setAttribute('aria-pressed', String(captionSecond.wanted));
    extra.append(second, secondLanguageSelect(second));
  }
  extra.append(studyButton(t('caption_file_open', undefined, 'Open subtitle file'), chooseSubtitleFile));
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
    extra.append(timing);
  }
  return { rows: extra === controls ? [controls] : [controls, extra], buttons, shift };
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
  const known = knowsReaderWords();
  for (const row of captionTranscript.list.children) {
    const cue = captionTranscript.cues[Number(row.dataset.index)];
    const text = row.querySelector('.tsukeru-transcript-line-text');
    if (!cue || !text) continue;
    if (text.dataset.ready !== 'true') fillTranscriptLine(text, cue);
    if (!known || row.dataset.checked === 'true' || text.dataset.ready !== 'true') continue;
    row.dataset.checked = 'true';
    const word = singleNewWord(unknownWordsInLine(cue), known);
    if (!word) continue;
    row.dataset.oneNew = 'true';
    const badge = captionText('span', 'tsukeru-transcript-line-new', t('caption_line_one_new', [word.word], `1 new: ${word.word}`));
    row.append(badge);
  }
  // Furigana makes lines taller: keep the current one in place.
  placeTranscriptLine();
}

/** Mark the open panel's lines again: the reader's level or estimate has arrived or changed. */
async function remarkTranscriptLines() {
  await loadReaderEstimate();
  if (!captionTranscript) return;
  for (const row of captionTranscript.list.children) {
    delete row.dataset.checked;
    delete row.dataset.oneNew;
    row.querySelector('.tsukeru-transcript-line-new')?.remove();
  }
  refreshTranscriptLines();
}

function closeTranscript() {
  captionTranscript = null;
}

/** The caption allowance ran out: close the panel and stop what only the panel can turn off. Returns whether it was open. */
function stopCaptionStudyAtLimit() {
  const open = captionPanel?.dataset.kind === 'lines';
  if (open) removeCaptionPanel();
  stopCaptionStudy();
  return open;
}

/** The panel was asked for past the allowance: check again (a new day, a new plan), then open it or say why not. */
async function openTranscriptPastLimit() {
  await refreshCaptionAllowance();
  if (captionGateOpen()) showCaptionTranscript();
  else showCaptionLimitCard({ asked: true });
}

/** The empty panel on YouTube: the video has Japanese captions, but they are off, so the player never loaded their lines. */
async function offerCaptionsForLines(body) {
  const id = currentSite === 'youtube' ? currentYoutubeVideoId() : '';
  if (!id) return;
  const tracks = await freshYoutubeCaptionTracks();
  if (!tracks?.japanese || tracks.showing || !body.isConnected || captionCueTrack || currentYoutubeVideoId() !== id) return;
  const actions = document.createElement('div');
  actions.className = 'tsukeru-caption-card-actions';
  const turnOn = document.createElement('button');
  turnOn.type = 'button';
  turnOn.className = 'tsukeru-caption-card-primary';
  turnOn.textContent = t('caption_turn_on_button', undefined, 'Turn on Japanese captions');
  // The panel fills in when the lines arrive.
  turnOn.addEventListener('click', (event) => { if (event.isTrusted) turnOnJapaneseCaptions(id); });
  actions.append(turnOn);
  body.append(actions);
}

/** The video's lines with their times; opens beside the video and follows it. */
function showCaptionTranscript() {
  if (!captionGateOpen()) {
    openTranscriptPastLimit();
    return;
  }
  closeTranscript();
  const cues = (captionCueTrack?.cues || []).slice(0, CAPTION_TRANSCRIPT_MAX);
  const body = openCaptionPanel('lines');
  const title = captionText('p', 'tsukeru-caption-card-title', t('caption_lines_title', undefined, 'Lines in this video'));
  bindPanelMoving(captionPanel, title);
  const { rows, buttons, shift } = buildTranscriptControls(cues.length > 0);
  body.append(title, ...rows);
  if (!cues.length) {
    body.append(captionText('p', 'tsukeru-caption-card-text', t('caption_lines_none', undefined, 'No subtitle lines are known for this video. You can open your own subtitle file.')));
    // A player that shows its captions as page text may have loaded a file Tsukeru has not looked for yet.
    findPlayerSubtitleFile('').then(() => {
      if (body.isConnected && captionCueTrack?.cues?.length) showCaptionTranscript();
    }).catch(() => {});
    requestYoutubeLines();
    offerCaptionsForLines(body);
    return;
  }
  noteTsukeruFeature('lines');
  const list = document.createElement('ol');
  list.className = 'tsukeru-transcript-lines';
  list.append(...cues.map(transcriptRow));
  body.append(list);
  captionTranscript = { key: captionCueTrack.key, body, list, cues, buttons, shift, current: -1, touchedAt: 0, following: true };
  for (const type of ['wheel', 'touchmove', 'pointerdown']) {
    list.addEventListener(type, (event) => {
      if (!captionTranscript) return;
      captionTranscript.touchedAt = Date.now();
      // A press on a line looks a word up; one on the list itself is its scrollbar.
      if (type !== 'pointerdown' || event.target === list) setTranscriptFollowing(false);
    }, { passive: true });
  }
  // A player that changes size (theatre mode, fullscreen) changes the list's height.
  new ResizeObserver(() => placeTranscriptLine()).observe(list);
  setTranscriptFollowing(true);
  updateTranscriptShift();
  refreshTranscriptLines();
  followTranscript(true);
  void remarkTranscriptLines();
  processWholeCaptionTrack();
}

/** The cue list was replaced, grew or was cleared (another video, a stream's next part): bring an open panel up to date. */
function refreshTranscriptTrack() {
  if (captionPanel?.dataset.kind !== 'lines') return;
  const cues = (captionCueTrack?.cues || []).slice(0, CAPTION_TRANSCRIPT_MAX);
  const shown = captionTranscript;
  if (!shown && !cues.length) return;
  // Players use the same key for the next video's track, so the lines themselves decide.
  const kept = shown && shown.key === captionCueTrack?.key && shown.cues.length <= cues.length
    && shown.cues.every((cue, index) => cue.start === cues[index].start && cue.text === cues[index].text);
  if (!kept) {
    if (captionSecond.wanted && captionSecond.key !== captionCueTrack?.key) stopSecondLanguage();
    showCaptionTranscript();
    return;
  }
  const added = cues.slice(shown.cues.length);
  if (!added.length) return;
  // More lines of the same video: the reader's place in the list stays.
  shown.list.append(...added.map((cue, index) => transcriptRow(cue, shown.cues.length + index)));
  shown.cues = cues;
  refreshTranscriptLines();
  followTranscript();
  processWholeCaptionTrack();
}

/** Follow the video, with the lines still to come blurred, or let the reader look around. */
function setTranscriptFollowing(on) {
  if (!captionTranscript) return;
  captionTranscript.following = on;
  captionTranscript.list.dataset.following = String(on);
}

/** Put the current line at the bottom of the list, so the next ones stay out of sight; a line taller than the list starts at its top. */
function placeTranscriptLine() {
  const list = captionTranscript?.list;
  const row = list?.children[captionTranscript.current];
  if (!row || !captionTranscript.following) return;
  const line = row.getBoundingClientRect();
  list.scrollTop += line.top - list.getBoundingClientRect().top - Math.max(0, list.clientHeight - line.height);
}

/** Mark the line on screen and keep it in view, unless the reader scrolled a moment ago. */
function followTranscript(force = false) {
  if (!captionTranscript) return;
  if (!captionTranscript.body.isConnected) return closeTranscript();
  const index = cueIndexAt(studyVideoTime());
  if (!force && index === captionTranscript.current) return undefined;
  captionTranscript.list.children[captionTranscript.current]?.removeAttribute('aria-current');
  captionTranscript.current = index;
  captionTranscript.list.dataset.started = String(index >= 0);
  const row = captionTranscript.list.children[index];
  if (!row) return undefined;
  row.setAttribute('aria-current', 'true');
  // Read here instead of in the player: counts as captions on screen, for the daily allowance too.
  noteCaptionText();
  if (force || Date.now() - captionTranscript.touchedAt > 5000) {
    setTranscriptFollowing(true);
    placeTranscriptLine();
    // Lines that were out of view get their real height only once drawn.
    requestAnimationFrame(() => requestAnimationFrame(placeTranscriptLine));
  }
  return undefined;
}

// ── Moving and resizing the Lines panel ──────────────────────────────────────
// Untouched, the panel sits in the player's corner. Once moved or resized it is fixed to the window
// (outside the player too), with one place for normal viewing and one for fullscreen.

function captionPanelMode() {
  return document.fullscreenElement ? 'fullscreen' : 'window';
}

/** A stored place, or null when it is not four usable numbers. */
function cleanPanelPlace(value) {
  const { left, top, width, height } = value && typeof value === 'object' ? value : {};
  return [left, top, width, height].every(Number.isFinite) && width > 0 && height > 0 ? { left, top, width, height } : null;
}

/** The place within the window: no smaller than usable, no larger than the window, never past its edges. */
function fitPanelPlace(place, viewport) {
  const between = (value, min, max) => Math.round(Math.min(Math.max(value, min), Math.max(min, max)));
  const room = { width: viewport.width - CAPTION_PANEL_MARGIN * 2, height: viewport.height - CAPTION_PANEL_MARGIN * 2 };
  const width = between(place.width, Math.min(CAPTION_PANEL_MIN_WIDTH, room.width), room.width);
  const height = between(place.height, Math.min(CAPTION_PANEL_MIN_HEIGHT, room.height), room.height);
  return {
    left: between(place.left, CAPTION_PANEL_MARGIN, viewport.width - CAPTION_PANEL_MARGIN - width),
    top: between(place.top, CAPTION_PANEL_MARGIN, viewport.height - CAPTION_PANEL_MARGIN - height),
    width,
    height,
  };
}

/** The place after dragging a bottom corner: the opposite top corner stays where it is. */
function resizePanelPlace(place, side, dx, dy, viewport) {
  const right = place.left + place.width;
  const height = Math.max(CAPTION_PANEL_MIN_HEIGHT, Math.min(place.height + dy, viewport.height - CAPTION_PANEL_MARGIN - place.top));
  if (side === 'left') {
    const left = Math.min(Math.max(place.left + dx, CAPTION_PANEL_MARGIN), right - CAPTION_PANEL_MIN_WIDTH);
    return { ...place, left, width: right - left, height };
  }
  return { ...place, width: Math.max(CAPTION_PANEL_MIN_WIDTH, Math.min(place.width + dx, viewport.width - CAPTION_PANEL_MARGIN - place.left)), height };
}

async function loadPanelPlaces() {
  try {
    const stored = (await chrome.storage.local.get(CAPTION_PANEL_KEY))[CAPTION_PANEL_KEY] || {};
    captionPanelPlaces = { window: cleanPanelPlace(stored.window), fullscreen: cleanPanelPlace(stored.fullscreen) };
    if (captionPanel?.dataset.kind === 'lines') mountCaptionPanel(captionPanel);
  } catch (_) { /* The usual place. */ }
}

async function savePanelPlace(mode) {
  try {
    const stored = (await chrome.storage.local.get(CAPTION_PANEL_KEY))[CAPTION_PANEL_KEY] || {};
    await chrome.storage.local.set({ [CAPTION_PANEL_KEY]: { ...stored, [mode]: captionPanelPlaces[mode] } });
  } catch (_) { /* Extension reloaded under the page: the place lasts until it closes. */ }
}

/** Put a panel where it belongs: the Lines panel where the reader left it, else in the player. */
function mountCaptionPanel(root) {
  const place = root.dataset.kind === 'lines' ? captionPanelPlaces[captionPanelMode()] : null;
  const list = root.querySelector('.tsukeru-transcript-lines');
  const scrolled = list?.scrollTop || 0;
  if (place) {
    const fit = fitPanelPlace(place, { width: window.innerWidth, height: window.innerHeight });
    root.dataset.placement = 'moved';
    for (const side of ['left', 'top', 'width', 'height']) root.style.setProperty(`--tsukeru-panel-${side}`, `${fit[side]}px`);
    const parent = tsukeruSurfaceParent('html');
    if (root.parentNode !== parent) parent.append(root);
  } else {
    mountCaptionSurface(root);
  }
  // Moving an element within the page resets its scrolling.
  if (list && list.scrollTop !== scrolled) list.scrollTop = scrolled;
  placeTranscriptLine();
}

/** Drag a handle of the panel; `change(place, dx, dy)` gives the new place. */
function bindPanelHandle(root, handle, change) {
  let drag = null;
  const capture = (event) => {
    try {
      handle.setPointerCapture(event.pointerId);
    } catch (_) { /* The pointer is already gone; the drag simply ends. */ }
  };
  handle.addEventListener('pointerdown', (event) => {
    if (!event.isTrusted || event.button !== 0) return;
    const { left, top, width, height } = root.getBoundingClientRect();
    drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, place: { left, top, width, height }, moving: false };
    capture(event);
    event.preventDefault();
  });
  handle.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    const starting = !drag.moving;
    if (starting && Math.hypot(dx, dy) < CAPTION_PANEL_DRAG_THRESHOLD) return;
    drag.moving = true;
    captionPanelPlaces[captionPanelMode()] = change(drag.place, dx, dy);
    mountCaptionPanel(root);
    // Leaving the player for the page drops the capture.
    if (starting) capture(event);
  });
  const end = (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const moved = drag.moving;
    drag = null;
    if (!moved) return;
    const mode = captionPanelMode();
    captionPanelPlaces[mode] = fitPanelPlace(captionPanelPlaces[mode], { width: window.innerWidth, height: window.innerHeight });
    savePanelPlace(mode);
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

/** The title moves the panel (double-click: back to its usual place), the bottom corners resize it. */
function bindPanelMoving(root, title) {
  title.title = t('caption_panel_move', undefined, 'Drag to move. Double-click to put it back.');
  bindPanelHandle(root, title, (place, dx, dy) => ({ ...place, left: place.left + dx, top: place.top + dy }));
  title.addEventListener('dblclick', (event) => {
    if (!event.isTrusted) return;
    const mode = captionPanelMode();
    captionPanelPlaces[mode] = null;
    mountCaptionPanel(root);
    savePanelPlace(mode);
  });
  for (const side of ['left', 'right']) {
    const corner = document.createElement('div');
    corner.className = 'tsukeru-caption-panel-corner';
    corner.dataset.side = side;
    corner.title = t('caption_panel_resize', undefined, 'Drag to resize');
    bindPanelHandle(root, corner, (place, dx, dy) => resizePanelPlace(place, side, dx, dy, { width: window.innerWidth, height: window.innerHeight }));
    root.append(corner);
  }
}

/** Fullscreen started or ended, or the window changed size. */
function refreshCaptionPanelPlace() {
  if (captionPanel?.isConnected) mountCaptionPanel(captionPanel);
}

// ── A second subtitle language ───────────────────────────────────────────────

/** A language without its region, and Chinese by its script: en-US is en, zh-TW is zh-Hant. */
function captionLanguageKey(tag) {
  const value = String(tag || '').toLowerCase();
  if (value.split('-')[0] === 'zh') return /hant|tw|hk|mo/.test(value) ? 'zh-Hant' : 'zh-Hans';
  return value.split('-')[0];
}

function secondTextTracks() {
  return Array.from(captionToolsVideo()?.textTracks || [])
    .filter((track) => ['subtitles', 'captions'].includes(track.kind) && track.language && captionLanguageKey(track.language) !== 'ja');
}

/** The languages to choose from: YouTube's, or those of the player's own tracks. */
function secondLanguageChoices() {
  if (currentSite === 'youtube') return CAPTION_SECOND_LANGUAGES;
  return [...new Map(secondTextTracks().map((track) => [captionLanguageKey(track.language), track.language])).values()];
}

/** The language the reader chose, else their display language (English for Japanese readers), else one the player has. */
function secondLanguage() {
  const display = TsukeruI18n.language();
  const choices = secondLanguageChoices();
  const has = (tag) => tag && choices.find((choice) => captionLanguageKey(choice) === captionLanguageKey(tag));
  return has(captionSecondChoice.language) || has(display === 'ja' ? 'en' : display) || choices[0] || 'en';
}

function secondLanguageMatches(tag) {
  return captionLanguageKey(tag) === captionLanguageKey(secondLanguage());
}

function secondTextTrack() {
  return secondTextTracks().find((track) => secondLanguageMatches(track.language)) || null;
}

function canOfferSecondLanguage() {
  return secondLanguageChoices().length > 0;
}

/** A language's name in that language. */
function captionLanguageName(tag) {
  try {
    const name = new Intl.DisplayNames([tag], { type: 'language' }).of(tag);
    return name.charAt(0).toLocaleUpperCase(tag) + name.slice(1);
  } catch (_) {
    return tag;
  }
}

/** The language menu beside the button; choosing a language also turns the second line on. */
function secondLanguageSelect(button) {
  const select = document.createElement('select');
  select.className = 'tsukeru-caption-study-button tsukeru-caption-study-select';
  select.setAttribute('aria-label', button.textContent);
  const current = secondLanguage();
  for (const language of secondLanguageChoices()) {
    const option = document.createElement('option');
    option.value = language;
    option.textContent = captionLanguageName(language);
    option.selected = language === current;
    select.append(option);
  }
  select.addEventListener('change', (event) => {
    if (!event.isTrusted) return;
    captionSecondChoice.language = select.value;
    saveSecondChoice();
    stopSecondLanguage();
    startSecondLanguage();
    button.setAttribute('aria-pressed', 'true');
    returnFocusToPlayer(select);
  });
  return select;
}

async function loadSecondChoice() {
  try {
    const stored = (await chrome.storage.local.get(CAPTION_SECOND_KEY))[CAPTION_SECOND_KEY];
    captionSecondChoice = { language: typeof stored?.language === 'string' ? stored.language.slice(0, 16) : '', clear: stored?.clear === true };
  } catch (_) { /* The display language, blurred. */ }
}

function saveSecondChoice() {
  try {
    chrome.storage.local.set({ [CAPTION_SECOND_KEY]: captionSecondChoice })?.catch?.(() => {});
  } catch (_) { /* Extension reloaded under the page. */ }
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
  captionSecond = { key: captionCueTrack?.key || '', cues: [], root: captionSecond.root, wanted: true, revealUntil: 0 };
  if (currentSite === 'youtube') {
    // page-captions loads the track in the page and passes it on.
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
  captionSecond = { key: '', cues: [], root: null, wanted: false, revealUntil: 0 };
}

/** The second language's track from YouTube's player (untrusted page data). */
function noteSecondYoutubeTrack(body, language) {
  // An answer for a language the reader has changed since is dropped.
  if (!captionSecond.wanted || !secondLanguageMatches(language)) return;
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
  if (!captionSecond.cues.length) showToast(t('caption_second_none', undefined, 'No subtitles were found in that language.'), { type: 'info' });
}

/** The strip under the player's top edge: blurred until the reader points at it, or clicks to keep it clear. */
function showSecondLine(time) {
  if (!captionSecond.wanted) return;
  if (captionSecond.key !== captionCueTrack?.key) return stopSecondLanguage();
  const line = secondLineAt(captionSecond.cues, time);
  if (!captionSecond.root) {
    const root = captionSurface('tsukeru-caption-second');
    root.tabIndex = 0;
    root.title = t('caption_second_hint', undefined, 'Point here to read it. Click to keep it clear.');
    const toggle = (event) => {
      if (!event.isTrusted || (event.type === 'keydown' && event.key !== 'Enter')) return;
      captionSecondChoice.clear = !captionSecondChoice.clear;
      captionSecond.revealUntil = 0;
      root.dataset.clear = String(captionSecondChoice.clear);
      saveSecondChoice();
    };
    root.addEventListener('click', toggle);
    root.addEventListener('keydown', toggle);
    captionSecond.root = root;
  }
  mountCaptionSurface(captionSecond.root);
  // Counted from the first line that shows.
  if (line && !captionSecond.revealUntil && !captionSecond.shown) captionSecond.revealUntil = Date.now() + CAPTION_SECOND_REVEAL_MS;
  if (line) captionSecond.shown = true;
  captionSecond.root.dataset.clear = String(captionSecondChoice.clear || Date.now() < captionSecond.revealUntil);
  if (captionSecond.root.textContent !== line) captionSecond.root.textContent = line;
  captionSecond.root.hidden = !line;
  return undefined;
}

// ── The video's new words ────────────────────────────────────────────────────

/** Each new word with the first line it appears in, for My Words and Anki. */
function videoStudyWords() {
  const words = new Map();
  for (const cue of captionCueTrack?.cues || []) {
    for (const identity of unknownWordsInLine(cue) || []) {
      if (identity.standing === 'new' && !words.has(identity.id)) {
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
  window.addEventListener('resize', refreshCaptionPanelPlace, { passive: true });
  // A moved panel is outside the player, so it does not go away with it: close it on pages without a video.
  document.addEventListener('yt-navigate-finish', () => {
    if (captionPanel?.dataset.kind === 'lines' && !currentYoutubeVideoId()) removeCaptionPanel();
  });
  loadPanelPlaces();
  loadSecondChoice();
}

function stopCaptionStudy() {
  closeTranscript();
  stopSecondLanguage();
  captionStudy = { autoPause: false, repeat: false, line: -1, pausedAt: -1 };
}
