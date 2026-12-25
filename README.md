<div align="center">
  <img src="chrome/icons/icon128.png" alt="Tsukeru icon" width="128">
  <h1>Tsukeru</h1>
  <p>Furigana and dictionary tools for Japanese webpages.</p>
  <p>
    <a href="https://chromewebstore.google.com/detail/tsukeru-for-ezfurigana/lmfkndmjigoadbmidhlenapakagnbkpc">Chrome Web Store</a> ·
    <a href="https://microsoftedge.microsoft.com/addons/detail/tsukeru-for-ezfurigana/cdlcehkdgoaboeapgjdhnklgicmiknia">Edge Add-ons</a> ·
    <a href="https://addons.mozilla.org/en-US/firefox/addon/tsukeru-for-ezfurigana/">Firefox Add-ons</a>
  </p>
  <p>
    <a href="https://github.com/ln2058/tsukeru-furigana-converter/actions/workflows/test.yml"><img src="https://github.com/ln2058/tsukeru-furigana-converter/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
    <a href="https://github.com/ln2058/tsukeru-furigana-converter/releases/latest"><img src="https://img.shields.io/github/v/release/ln2058/tsukeru-furigana-converter" alt="Latest release"></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/ln2058/tsukeru-furigana-converter" alt="MIT License"></a>
  </p>
</div>

Tsukeru is a browser extension for Chrome, Microsoft Edge, and Firefox. It adds readings above kanji while preserving the layout of the page, with dictionary lookup, word lists, and Anki export.

Version **5.0.0** adds Tsukeru Plus, AI-checked readings, a panel with every line of a video's subtitles, your own subtitle files, one-press Anki cards, and Spanish, French, Brazilian Portuguese and Vietnamese. See the [changelog](CHANGELOG.md).

![Tsukeru adding furigana to a Japanese Wikipedia article, with its popup open](.github/images/furigana-on-any-website.webp)

## Features

- Add furigana to Japanese text on ordinary and dynamic webpages.
- Add furigana to Japanese captions on YouTube, Netflix and video players on other sites, and look up caption words as you watch (30 minutes a day on a free EZFurigana account, no daily limit for Supporters).
- Study with a video's subtitles: jump to any line, pause after each one, open your own subtitle file, or show a second language.
- Choose a minimum JLPT level and adjust reading size, colour, weight, and display style.
- Look up annotated words for definitions, parts of speech, JLPT level, word frequency, pitch accent, example sentences, and audio. The Kanji tab shows each character's readings, details, and stroke order. English entries prefer TKGJE data and fall back to JMdict.
- Read definitions in easy Japanese, Korean, Chinese, Spanish, French, Brazilian Portuguese or Vietnamese, with AI translation for untranslated entries within daily limits.
- Play the word's sentence aloud with an EZFurigana account, in the tooltip or in My Words. Free accounts can try it a few times a week; Supporters get much more.
- Explain the word's sentence in your display language with an EZFurigana account (a few times a week on a free account). The explanation is kept with the word in My Words.
- Add furigana automatically on sites you choose in Settings.
- Browse **Words in this text** and jump back to a word on the page. Numbers with the same counter are grouped together, such as 2024年 and 1998年 under 〜年.
- Keep **Learning** and **Known** lists in My Words, see how many words are due, and review them in the popup or on EZFurigana.
- Hide readings in **Study mode**. Click a word to reveal its reading, then click again to see its meaning.
- Hide furigana for Known words, or turn this off in Settings.
- Send new words to Anki on your computer (through [AnkiConnect](https://ankiweb.net/shared/info/2055492159)) or save them as an Anki file, or download a list as a CSV file.
- Highlight words by JLPT level or part of speech, and choose a light or dark theme.
- Handle changing content, such as comments and infinite scroll. YouTube, X and Reddit always do this; on other sites it is on by default.
- Use the extension in English, Japanese, Korean, Simplified or Traditional Chinese, Spanish, French, Brazilian Portuguese, or Vietnamese.
- With Tsukeru Plus or Supporter: AI-checked readings, and no daily limit on pages and video captions. Without an account 20,000 characters of page text a day are free, and 50,000 with a free account.

![The dictionary popup for 地方, with its JLPT level, pitch accent, audio, sentence tools and meanings](.github/images/dictionary.webp)
![Furigana on YouTube and X](.github/images/youtube-and-x.webp)
![Saving words in My Words and reviewing them on EZFurigana](.github/images/save-and-review.webp)

## Using Tsukeru

Open the extension and select **Apply Furigana**. You can also use the context menu or the keyboard shortcut:

- `Ctrl+Shift+F` (`Control+Shift+F` on macOS) in Chrome and Edge
- `Alt+Shift+A` (`Control+Shift+A` on macOS) in Firefox

The popup shows the shortcut your browser has set. You can change it in `chrome://extensions/shortcuts` (Chrome and Edge) or under **Manage Extension Shortcuts** in Firefox's add-ons page.

On shorter pages, Tsukeru can process the available Japanese text at once. On long pages (taller than three screens, or with a lot of text), it starts with visible and nearby sections, then processes more as you scroll. This keeps the page responsive and avoids sending unseen content in the background. The **Words in this text** list grows as more sections are processed.

The extension sends text in bounded batches to the [EZFurigana](https://www.ezfurigana.com) service. Returned markup is sanitized before it is added to the page. Results are cached for a limited time to avoid repeated requests.

## My Words and Study mode

Looking up a new kanji word, or revealing its reading in Study mode, adds it to Learning. Words already marked Known keep that state. You can change a word between Learning and Known in the dictionary tooltip or popup.

When words are due, My Words asks up to seven of them, one at a time: choose the reading, or type it once you nearly know the word. EZFurigana has more kinds of questions, and reviews words written only in kana. Known words have their furigana hidden by default. Turn off **Hide furigana for known words** in Settings if you prefer to keep the readings visible.

When you upgrade, words from the old saved vocabulary list move into Learning automatically. Words already in My Words keep their state. Single-kana entries stay in the old storage because My Words does not track them.

Words written only in kana, such as こんにちは and テレビ, are tracked too when you look them up, as long as they have at least two kana and are not grammar words like particles.

**Send to Anki**, at the top of My Words, builds a deck with readings, meanings, and audio from your new words. Tsukeru hands it to Anki on your computer if you turn that on, or saves it as a file. **Export to Anki**, in the **Export** menu, does the same, and **More options on EZFurigana** opens the export there, which can also include known words and cards you already exported. Under **Other formats**, **Download list (CSV)** saves the selected Learning or Known list with words, readings, definitions, and example sentences. CSV export can request missing definitions from EZFurigana and does not include audio.

## Sync with EZFurigana

Open a page on [EZFurigana](https://www.ezfurigana.com) to sync My Words with the website. The extension exchanges word records with that page in your browser. Its sync code does not make network requests. See the [EZFurigana privacy policy](https://www.ezfurigana.com/privacy) for how the website handles those records.

Reviews in the popup follow the same schedule as the website's. Each answer is saved in the extension at once and joins the website's schedule, streak and answer counts at the next sync; if a word was reviewed in both places, the later review counts. After the website merges the extension's changes, the extension adopts its word list and schedule. Words removed on the website are removed from the extension too. Changes you make in the extension while a sync is running are kept for the next exchange.

When you are signed in on EZFurigana, the page also connects the extension to your account, and the site confirms the first time. Settings shows the connection and plan. The account (free or Supporter) gets a token that the extension keeps in local storage and sends with plan checks, sentence audio, sentence explanations, and dictionary translations that may create a new entry (a free account's other translation lookups too, so its weekly count shows); the server checks the current plan on each use. If the connection expires, **Reconnect** renews it.

## Local HTML files

Tsukeru can process saved HTML files opened with `file://`.

For Chrome and Edge, open the extension's details page and enable **Allow access to file URLs**. Firefox does not require a separate file-access toggle. Local filesystem paths are not sent to the service or stored in My Words.

## Privacy and permissions

Tsukeru contains no advertising or third-party analytics code.

Settings, including the sites with automatic furigana, are kept in browser sync storage and are not sent to EZFurigana. My Words uses `chrome.storage.local` for words, readings, Learning or Known states, review times, short example sentences with their readings, sentence explanations, and details such as definitions and parts of speech. Furigana results are cached in IndexedDB, and service cooldowns use local browser storage.

The extension sends data to EZFurigana when a feature requires it:

- Japanese text when you apply furigana (never the page address). These requests include a random ID that changes every UTC day and another that changes every week, so EZFurigana can count daily and weekly users, and your browser's language (just the language, such as `en`), so it can see which languages readers use; there is no lasting install ID.
- A word and its reading for dictionary, example, kanji, or audio requests.
- While EZFurigana offers sentence audio (off since December 2026): the sentence you choose to play, with your account token. EZFurigana sends that sentence to ElevenLabs to make the audio; the first time, Tsukeru says so and waits for Continue.
- The sentence you choose to explain and your display language, with your account token. EZFurigana sends that sentence to OpenAI to write the explanation.
- Words and readings when CSV export needs to look up missing definitions.
- The captured word, reading, and context, plus any correction you enter, when you submit a reading report.
- Word records exchanged with an open EZFurigana page during sync, as described above.

Content scripts are declared for webpages so the extension can respond when you use it. They do not annotate a page or submit its text until you choose Apply, use the shortcut, or select the context-menu action, or open a page on a site you listed for automatic furigana. After Apply, optional dynamic-page processing can continue while the page changes.

A separate content script runs only on `https://www.ezfurigana.com` for word sync. It can sync while that page is open without applying furigana.

The extension uses these permissions:

- `activeTab` and `scripting` to work with the current page.
- `storage` for settings, vocabulary, caches, and cooldown state.
- `contextMenus` for Apply and Clear commands.
- `https://www.ezfurigana.com/*` as the only network host permission, for the EZFurigana API and audio proxy.

See the [EZFurigana privacy policy](https://www.ezfurigana.com/privacy) for information about the service.

## Install from source

There is no build step.

For Chrome or Edge:

1. Open the browser's extensions page.
2. Enable developer mode.
3. Choose **Load unpacked** and select the `chrome` folder.

For Firefox:

1. Open `about:debugging#/runtime/this-firefox`.
2. Choose **Load Temporary Add-on**.
3. Select `firefox/manifest.json`.

The Firefox installation is temporary and is removed when Firefox restarts.

## Development checks

Chrome and Firefox contain separate copies of the extension source. Changes that affect shared behavior should be applied to both.

Validate locale files with:

```bash
node scripts/validate-locales.js
```

Run the tests with:

```bash
node --test scripts/*.test.mjs
```

Check changed JavaScript files with `node --check`, followed by the file path. Load both browser versions manually to verify changes that affect page interaction or visual behaviour.

## Support

Issues and feature requests can be filed in the [GitHub repository](https://github.com/ln2058/tsukeru-furigana-converter/issues). Security problems should be reported privately as described in [SECURITY.md](SECURITY.md). See [CONTRIBUTING.md](CONTRIBUTING.md) if you would like to contribute.

## License

Tsukeru uses the [MIT License](LICENSE). Each browser folder also includes a copy of the license for packaged builds.
