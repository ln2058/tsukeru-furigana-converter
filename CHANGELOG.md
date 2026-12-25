# Changelog

## 5.0.0 — 2026-12-25

### Added

- **Tsukeru Plus**: a plan for people who mostly use the extension, with no daily limit on pages and video captions, AI-checked readings, a video's new words in one press, and more Anki cards, explanations and translated meanings. Supporter includes all of it. You can try Plus free for 7 days, without a card. The star in the popup compares it with a free account.
- **AI-checked readings** (Plus and Supporter, with some each day in the free trial): EZFurigana's own AI model reads the sentence to choose between readings, such as にんき or ひとけ for 人気. This page shows which readings it changed and can mark them in the text. Turn it off in Settings.
- **Lines in this video**: a panel in the player with every subtitle line. Click a time to play from there, pause after each line, or repeat one. Drag its title to move it, also outside the video, and a bottom corner to resize it. Once you have marked 50 words Known, lines with just one new word are marked.
- **Your own subtitle files**: open an SRT, VTT, ASS or TTML file from the Lines panel and shift its timing. The file stays in your browser; only its Japanese lines are sent for furigana.
- **Second subtitle language** on YouTube and in players with other subtitles: choose the language in the Lines panel under More. The line shows clearly for a few seconds, then blurs until you point at it; click it to keep it clear.
- **Send to Anki** at the top of My Words, with the number of new cards. Send them straight to Anki on your computer through the AnkiConnect add-on, or save a file. With sending to your computer on, the dictionary popup has **Add to Anki** in place of Review first. A word from a video takes a picture of the scene with it, where the site allows that. Words you already sent, here or on EZFurigana, are not sent again.
- **Review in the popup**: when words are due, My Words asks up to seven of them, one at a time. Choose the reading, or type it in kana or romaji once you nearly know the word; missed words come back before the end. Reviews follow the same schedule as EZFurigana and join your streak there at the next sync.
- **Add all new words** of a video to My Words or Anki (Plus and Supporter). Free accounts see the first five.
- **Subtitle files on more sites**: TVer, ABEMA, Prime Video, Disney+, U-NEXT and Hulu Japan, and players that list their subtitles in a stream playlist, so upcoming lines get furigana before they show.
- **Four more languages**: Spanish, French, Brazilian Portuguese and Vietnamese, for the interface, explanations and word meanings.

### Changed

- **Page buttons take less room**: a small ふ tab at the edge of the page turns furigana on and off, with Study mode beside it. More has the furigana level, sites that always get furigana, and where the buttons go. Selecting Japanese text shows Explain, Listen and Copy next to it, and Copy keeps the readings, as 天気(てんき).
- **A calmer popup**: one button adds or hides furigana, This page starts with how much of the page you know and the words that are new to you, and Send to Anki is a single line.
- **The Supporter page in the popup** is a table comparing it with a free account, like the Tsukeru Plus page.
- **A tall dictionary popup can be moved up or down**: pushed against the top or bottom of the window it gets shorter, and it grows back when you pull it away.
- **Text on pages now has a daily limit without Plus**: 20,000 characters a day without an account and 50,000 with a free one. Version 4.8.0 said page text is never limited; this changes that. Most readers never reach it, a page you have started always finishes, and there is no limit for the first three days after installing or updating.
- **Discover is easier to scan**: larger, wide pictures as on EZFurigana's reading practice page, with the title and one line under it: level, how much you know, reading time and site.
- **Fewer cards in the popup**: This page shows one card at a time (your level, a note, or the review request) and one button for Tsukeru Plus. The Anki sign-in offer in My Words can be closed, and the word game suggestion is gone.
- **Tidier dictionary popup**: the word, its reading and its badges share one line with the audio button, so the meaning starts higher. Meanings stand out more, and examples have a rail of their own.
- **Pitch accent appears when you play a word** in the dictionary popup, instead of always. To see it all the time, turn on "Always show pitch accent" in Settings.
- **Explain shows the sentence**: the button in the dictionary popup holds the sentence it is about, and pressing it opens the sentence with furigana, above its explanation. The page buttons and video captions show furigana there too. The parts it quotes have furigana too, and a free account sees how many explanations are left this week.
- **My Words adds fewer words you don't need**: a word you click is not added when your level or the vocabulary estimate says you probably know it, when it is on no word list (mostly names), or when it has no dictionary entry. The dictionary popup says why, and Learning still adds it. Except for words without an entry, looking one up again on another day adds it.
- **Names in the dictionary popup**: a name without a dictionary entry says what it is, such as a person's name or a place name, and shows its reading and audio.
- **AI-checked readings take less room in the popup**: a small pill beside the page's level bar, like the one on EZFurigana. Click it for what our own AI model changed.
- **The Tsukeru Plus page in the popup is easier to compare**: one table with Free and Plus side by side.
- **Words in My Words open the full dictionary**: the same popup as on pages, over the list, with the translation into your language, the Kanji tab and examples, instead of a short line of meanings.
- **Export to Anki makes the cards in the popup** instead of opening EZFurigana, and brings back the Anki box if you closed it. The box can now be closed. Closed without new cards, it returns when there are some; closed after this month's cards are used up, it returns when you have cards again. The website's export is under More options.
- **Fewer buttons at the top of the popup**: Supporter, Settings and the theme. The source code and store review links are at the end of Settings.
- Links to plans open the Tsukeru Plus page once it is on sale.
- Updates are applied as soon as Tsukeru is idle.

### Fixed

- In video subtitles, "1 new" and the video's new words ignored your level. They now leave out words your level or the vocabulary estimate says you know, words you are learning, and interjections such as へえ. The word counts in the popup follow the same rule.
- In the dictionary popup, English explanations showed readings as {暇|ひま} instead of furigana.
- Common words one level below yours were added on the first click, although easy words should wait for a second one.
- Closing the popup while an Anki file was being made lost the file, although its cards were counted. The finished cards now wait in My Words for up to a week, and saving or sending them uses no more cards.
- On YouTube, furigana could push the last character of a caption line onto a row of its own.
- Sites whose address contains "x.com", such as Netflix and Dropbox, were treated as X, so text that loaded later could stay without furigana.
- The dictionary popup's buttons now answer only to your own clicks, not to a page's scripts.
- An Anki export that stops answering now ends with an error instead of blocking the next one.
- The dictionary popup could open in a space too small to show the meaning, although there was more room on the other side of the word. Its close button now always stays in the top right corner.

### Permissions

- One new optional permission, to reach Anki on this computer (127.0.0.1). The browser asks only when you turn on sending to Anki desktop.

## 4.8.7 — 2026-12-23

### Added

- **Romaji styles**: choose how romaji readings are spelled, as on EZFurigana: Hepburn (Tōkyō), Hepburn without macrons (Tokyo), doubled vowels (Toukyou, as before) or Kunrei-shiki (Tôkyô). With romaji on, press "ro" again in Settings to open the list. Tsukeru remembers your style when you switch to kana and back.
- **Turn on Japanese captions from the player**: when a YouTube video has Japanese captions that are turned off, Tsukeru offers to turn them on with one press. It asks once a video, and never again once you close it.

### Changed

- Captions are found in more video players: ones that make a new caption box for each line, and ones built as web components. The search also keeps going when captions start late, and starts over for the next video on the same page.
- "Play sentence", Listen in the page buttons, and the play button in My Words now show only while EZFurigana offers sentence audio, as on the website. It is off at the moment. Explain, word audio and recorded example sentences are not affected.
- Tsukeru sends fewer requests on pages you scroll and pages that keep changing: text just below the screen is grouped for a moment before it is sent, and text that changes nonstop (a countdown, for example) is updated less and less often. The first screen still gets furigana at once, and subtitle lines are not slowed down.
- Updated the vocabulary estimate model to EZFurigana's new JLPT and word frequency lists.

### Fixed

- On long pages, Tsukeru could process the same text over and over when its furigana could not be placed, or when the page kept putting its own text back, which used the processor and could send the same request many times. It now stops after three tries until the text changes.
- On long pages, text that changed in a part that already had furigana stayed without furigana until you scrolled away and back.
- When Tsukeru could not get the short-lived pass it needs for a request (a brief connection problem, for example), it now asks for one again and retries once, instead of showing an error.
- After moving to another video on the same page, the last video's subtitle file is no longer used for it.

## 4.8.6 — 2026-12-04

### Added

- **Furigana on captions in more video players**: on a site whose player Tsukeru does not know, it now looks for the player's caption box over the video while you watch, and shows its Japanese lines with furigana once it has seen two of them in the same place. Subtitle files a player loads as SRT or TTML (as well as WebVTT) are now read too, so upcoming lines get furigana before they show.
- **Furigana inside page components**: text in web components (open shadow roots), such as Bilibili's comment section, now gets furigana too, with the same look, Study mode, level filter and known words as the rest of the page. Click a word there to open the dictionary. Text near the screen is done first; the rest when you scroll to it.
- **Caption tip**: when you open the popup on a video that has Japanese captions turned off, a short tip says how to turn them on. It shows only until you close it once, or until Tsukeru has found Japanese captions for you.

### Changed

- **My Words looks like EZFurigana's**: the word list is one card with the Learning and Known tabs at the top. Lists of more than 30 words have a search icon on the right that finds a word by its spelling or reading (katakana and hiragana alike). The sync status, Hidden words, Clear list and Export now sit in a small row under the list.
- The dictionary popup's source line now matches the website's: on the right, "Full entry on TKGJE ↗" for a TKGJE entry with its own page (also when the entry is shown translated), otherwise "Source: TKGJE" or "Source: JMdict". Links still don't tell TKGJE which page you were reading.
- The dictionary popup no longer has an "Example sentence" section that looked up a sentence from Tatoeba, which often failed to load. Examples now come only with TKGJE entries, as on the website.
- Updated the vocabulary estimate model to EZFurigana's current tables.
- The anonymous caption counts now count a video only when you watch it (playing with sound, large enough and visible, for 5 seconds), not muted previews or small autoplay clips. They also say which kind of video player a watched video played in, and whether its captions were found, turned off, not in Japanese, drawn as pictures, or absent; never the page address.

### Fixed

- Video titles and other short text in a box of fixed height (such as titles on YouTube and Bilibili) no longer lose their last line when furigana is added: the box gets room for the readings and still shows the same number of lines.
- Caption words can be clicked in video players that lay their own controls over the video (such as TVer's and Bilibili's): the caption layer now sits above the player's overlays.
- The caption tools bar shows when you move the pointer over any video player, also in fullscreen on sites that draw their own controls.
- In the dictionary popup, the furigana of an example sentence scrolled under the popup's footer no longer shows through the footer.
- Bilibili's flowing comments (danmaku) no longer disappear with furigana on. Japanese comments get furigana; Chinese ones and the player's own labels are left alone. Captions in players still get furigana.

## 4.8.5 — 2026-11-27

### Changed

- Tsukeru now sends a few anonymous usage counts to EZFurigana, without cookies or any identifier: once a day, how many minutes of caption furigana you used, which video sites you tried captions on (from a fixed list of site names, never the address), and which Supporter offers were shown. Furigana requests also say whether you use Tsukeru without an account, with a free account or as a Supporter, and whether the text is a video caption.
- Furigana now also appears on captions in JW Player skins that draw them in a `.jw-subs` box, which some embedded video players use.

## 4.8.0 — 2026-11-25

### Added

- **Furigana on video captions**: Japanese subtitles on YouTube, Netflix and video players on other sites get furigana. Click a caption word to look it up; the video pauses while the dictionary is open and plays again when you close it. Upcoming lines are prepared ahead, so furigana shows as soon as a line appears.
- **Caption tools**: a small bar in the player replays the current line or moves to the previous or next one (also the `\`, `[` and `]` keys while the pointer is over the player; not on Netflix). Explain this line explains the whole sentence. Words in this video counts the video's words by JLPT level and how many are new to you; Supporters also see the full list, in the player and on This page.
- **Daily caption time**: a free EZFurigana account gets 30 minutes of caption furigana a day. Supporters have no daily limit. Without an account you can try it for 5 minutes, then sign in for free in one step from the player. Only playing videos with Japanese captions count, and other page text is never limited.
- **Video banner in Discover**: shows the caption feature, with links to YouTube and Netflix. Close it with × to hide it.
- **Review first**: a button at the bottom of the dictionary popup that stays in view while you scroll the popup. Words you pick come up first in your next EZFurigana review and stay first until you know them. You can pick up to 20 words at a time.
- **Page buttons**: on pages with furigana, a small bar at the bottom right turns furigana on and off, and reads aloud or explains Japanese text you select (up to 120 characters). Collapse it to one button, or turn it off under Settings > Page behavior. Explanations you have already received open again without using a try.
- **Supporter view**: the star at the top of the popup, and Become a Supporter on the account card, now open a short page in the popup that compares a free account and Supporter for sentence audio, Explain and, in Japanese, Korean and Chinese, the dictionary in your language.
- **Kana words in My Words**: words written only in kana, such as こんにちは and テレビ, can now be saved and reviewed like kanji words. Grammar words like particles, and single kana, are left out.
- **Hidden words**: tap Learning or Known again in the popup, or the × in My Words, to hide a word. Hidden words are not reviewed and are not added back when you look them up again. Find them under "Hidden" in My Words.

### Changed

- **Apply to new page content** is now on by default for new installs, so furigana keeps up as comments, "Load more" and infinite scroll add text. Your current setting is kept.
- Furigana on video captions is light by default, to stand out on the dark caption box; a colour you choose in Settings applies to captions too.
- The collapsed page buttons now show the Tsukeru icon, faint until you point at it.
- Tsukeru now also loads inside embedded video players on a page, so their captions can get furigana. It stays idle there until you apply furigana on the page.
- The Learning / Known switch moved from beside the reading to the bottom of the dictionary popup, next to Review first.
- Looking up a word that is easy for your level no longer adds it to My Words. If you look it up again on another day, it is added.

## 4.7.0 — 2026-11-23

### Added

- **Discover**: a new popup tab with five Japanese articles a day from other sites, picked for your level and what you enjoy. Each card shows the JLPT level, how much of it you know, and how many of your learning words it has. "Show all articles" lists the rest, by level and topic.
- Discover learns from the articles you open and read to the end, and from a like or dislike after you finish one. What it learns stays in this browser; "Reset what Discover learned" clears it.
- Reading a Discover article to the end counts toward your EZFurigana streak. Scrolling to the bottom without reading does not.
- **Recently read**: your last five finished articles, under today's picks.

### Changed

- Settings moved from its tab to the gear button in the header.
- Discover replaces the reading-picks suggestion on This page.
- My Words says how many words one review on EZFurigana asks about (at most seven), not every word waiting.
- The My Words review box no longer has a blue edge when words are due.
- Discover sends anonymous usage counts to EZFurigana to improve it, without cookies, tracking or personal data. Article pictures load from EZFurigana, not from the article's site.

## 4.6.0 — 2026-11-18

### Added

- **Your Japanese level**: after Tsukeru has added furigana for you, This page asks your level once (Beginner, N5 to N1, or Beyond N1; you can skip). Your first answer also sets the JLPT furigana level to match; after that you can change either one in Settings without changing the other. The level syncs with EZFurigana.
- **How much of a page you know**: This page shows "You know X%" with a label: Comfortable (95% or more), Stretch (85 to 94%) or Hard. It counts your Known words, plus an estimate for words you have not marked, based on your level and what you read. It is the same estimate EZFurigana uses.
- **Easier levels count as known**: with a level chosen, unmarked words two or more levels easier count as Known on This page (all N5 words for an N3 reader), and so do the most common words of the level just below. A word you mark yourself always keeps your mark.
- **Words you probably know**: when at least three unmarked words on a page are very likely known, This page offers to sort them: tap the ones you know (or Select all), then mark them Known together. Untapped words stay unmarked, and nothing is marked for you.
- The estimate learns from what you read: words you look up, and words read without a lookup around them (the lookup's sentence, the text between two lookups made close together, or a whole short page). For this, Tsukeru keeps only counts per word difficulty. They are shared only with EZFurigana, and with your account there if you are signed in. No words, sentences or page addresses are kept for it.
- Learning words have a faint underline on the page outside Study mode too.
- My Words shows a dot on the sync line once it has synced with EZFurigana.
- **Try sentence audio and Explain with a free account**: connect a free EZFurigana account to play and explain a few sentences a week, counted together with your use on EZFurigana. Without an account, Play sentence and Explain invite you to sign in; once the week's tries are used, they offer Supporter.
- **Something to read**: now and then, when This page has no words yet, Tsukeru suggests EZFurigana's reading picks: free stories, news and videos sorted by JLPT level, opened at your level. "Not now" hides it for two weeks, and it stops after you open the page. Not shown when Tsukeru is in Japanese.
- **Today's かくれんぼ**: now and then, My Words suggests かくれんぼ, EZFurigana's daily word game: find the hidden four-kana word in six tries. It shows for a day at most once a week; "Not now" hides it for two weeks, and it stops after you open the game.
- **Move the dictionary**: drag its top row to move it out of the way. It stays where you drop it while you scroll, and the next word opens beside that word again. Not on narrow screens, where the dictionary is a bottom sheet.

### Changed

- **Weekly dictionary translations**: without an account, Tsukeru gives a few new dictionary translations a week instead of a day, and a connected free account uses its own weekly translations. The dictionary shows how many are left this week.
- The "Supporter" tag next to Play sentence is gone, since everyone can try it now.
- **Always on this site, under Apply**: the switch that adds furigana automatically on the open site moved from Settings to just below Apply ("Always on youtube.com"). Settings still lists every site with automatic furigana, each with a remove button.
- **Review badge**: the toolbar number shows at most one review session (7 words), and it clears once you finish today's review on EZFurigana. Words still due come back tomorrow.
- **Smaller furigana sizes**: furigana size now goes down to 10% (it stopped at 40%).
- Words outside the JLPT lists are grouped under "No JLPT level" on This page instead of "Beyond N1": most of them are words the lists leave out, not harder ones.
- Adding furigana no longer sends the page address to EZFurigana; only the text is sent.
- **Play sentence**: the first time, Tsukeru says that the sentence goes to ElevenLabs to make the audio and waits for Continue, in the dictionary and in My Words. Without an account connected, nothing is sent and no notice is shown.
- Firefox: Tsukeru now needs Firefox 140 or later (142 on Android), and lists the data it sends (page text) when you install it.
- **My Words holds as many words as EZFurigana**: up to 5,000 Learning words and 20,000 Known words, kept separately, so a long Known list never pushes out new lookups. When Learning is full, words never reviewed go first.

### Fixed

- Firefox: the popup's rounded corners no longer show a sliver of a different colour.
- Syncing with an EZFurigana list of more than 5,000 words no longer removes words from this browser.
- **Pages that already have furigana**: words the site had already given furigana (as on NHK News Web Easy or web novel sites) now open the dictionary when clicked. The site's own furigana stays, and Tsukeru adds no second reading on top.

## 4.5.2 — 2026-11-14

### Changed

- **Weekly user count**: furigana requests also carry a random ID that changes every week (Monday, UTC), next to the daily one, so EZFurigana can count weekly users. Like the daily ID, it is not an install ID.
- Furigana requests also send your browser's language as a bare language code, such as `en` or `ja`, so EZFurigana can see which languages readers use. Nothing else about your browser or settings is sent.

### Fixed

- **Account links open in your language**: Connect account, Manage account and Reconnect in the popup, and the header star for Supporters, now open your EZFurigana account page in the popup's language (for example `/zh/account` in 简体中文) instead of always opening the English page.

## 4.5.1 — 2026-11-12

### Added

- **Simplified Chinese**: the popup, dictionary tooltip, notices, and settings are available in 简体中文, alongside English, Japanese, Korean, and Traditional Chinese. A browser set to Simplified Chinese uses it automatically, and dictionary translations and Explain this sentence work in it too.

### Changed

- **Chrome and Edge shortcut is `Ctrl+Shift+F` again** (`Control+Shift+F` on macOS). Chrome and Edge keep `Alt+Shift+A` for their own use and never assigned it to Tsukeru. Firefox keeps `Alt+Shift+A`. If the shortcut does not work or shows as not set, another extension may be using it: check your browser's extension shortcut settings and choose a different key.

### Fixed

- **Disconnected stays disconnected**: when you disconnect on your EZFurigana account page, Tsukeru no longer reconnects by itself when you switch tabs, reload, or the page rechecks. Only Connect account in the popup reconnects.
- **Fewer connection messages on EZFurigana**: "Tsukeru is connected" now appears only when the connection really changes, such as switching between Free and Supporter, or after you choose Connect. It no longer reappears when the tab regains focus or the page reloads.

## 4.5.0 — 2026-11-10

### Changed

- **Words split by links or formatting are read as one word**: text broken only by inline tags, such as a link around 行 in 行った or bold on part of 東京, is now read together, so it gets the right reading and one dictionary entry. Both parts open the same word.
- Rarer kanji are recognised as Japanese text: 々 and 〆, Extension A and B kanji such as 𠮟, and compatibility kanji such as 﨑.
- A Supporter's sentence explanation is kept with the word in My Words and synced with EZFurigana, as on the website.
- **New keyboard shortcut, the same in every browser**: `Alt+Shift+A` (`Control+Shift+A` on macOS) turns furigana on and off. The old Chrome shortcut blocked Redo (`Ctrl+Shift+Z`) in text boxes, and Firefox now uses `Ctrl+Shift+F` itself. Wikipedia leaves `Alt+Shift+A` free of its access keys. The popup shows the shortcut your browser has set; if your browser kept the old one, you can change it in the browser's extension shortcut settings.
- **Disconnecting stays disconnected**: after you choose Disconnect on your EZFurigana account page, Tsukeru stays disconnected, even on the website, until you choose Connect account in its popup. The account card checks the connection each time the popup opens, so it shows the disconnect straight away.
- My Words no longer shows a "Supporter" label on every sentence.
- When Explain needs a Supporter account, its notice now links to the Supporter page.
- When the only "sentence" around a word is the word itself (a heading or a list item with just 猫, say), the dictionary popup leaves out Play sentence and Explain, and the word is saved without it. My Words also skips sentences like that saved earlier.

### Fixed

- **Links with furigana can be followed**: clicking a word in a link opens its dictionary popup as before, and clicking the link again while the popup is open follows it. Ctrl/⌘-click, Shift-click and Enter on a link go straight to the link.

## 4.4.0 — 2026-11-10

### Added

- **Explain this sentence (Supporters)**: the dictionary tooltip has an Explain button to the right of Play sentence. It explains the sentence in your display language, with a translation and notes on its key parts. The first time, Tsukeru says that the sentence goes to OpenAI and waits for Continue. Without a Supporter connection, nothing is sent and a note explains that it is a Supporter feature.
- **Automatic furigana on chosen sites**: Settings > Page behavior has "Always add furigana on this site" for the open tab's site. Listed sites get furigana as soon as a page opens, and the list below the switch lets you remove a site. The list stays in your browser. A site means its exact address (www. counts as the same site), so other subdomains are not included.

### Changed

- Pages taller than three screens, such as most Wikipedia articles, now get furigana around what you are reading and add more as you scroll, instead of all at once.
- Words in this text updates once furigana stops being added, at most every few seconds while it continues, instead of every fraction of a second.
- Saved sentences in My Words keep the readings Tsukeru gave their words, and sync them with EZFurigana, so the website's review cards can show them.
- The keyboard shortcut and context menu now use your furigana size, colour, and weight, as the Apply button does.

## 4.3.1 — 2026-11-09

### Added

- **Example audio for Supporters**: dictionary examples recorded for TKGJE have a play button at the end of the sentence, like the word's. It doesn't use your sentence audio allowance.

### Changed

- My Words has fewer explanations: the review bar shows only when the next review is, the sync line says "Synced 5 min ago", and the Learning and Known lists keep one short hint each.

- **Dictionary translations at the top**: in Japanese, Korean, and Traditional Chinese, View translation now sits at the top of the Meaning tab and shows how many new translations you have left today. Once a word is translated, an AI translation / English switch replaces it. When the day's free translations are used up, the tooltip says how many Supporters get each day.
- **Supporters translate without a click**: when no translation is stored yet, a Supporter's tooltip starts one as soon as the word is opened.
- After Supporter checkout on EZFurigana, Tsukeru connects right away instead of on a later visit.
- Supporter links open EZFurigana's pricing page with a note that Tsukeru connects after checkout.
- In dark mode, the popup header no longer shows a light line at its rounded top corners.

## 4.3.0 — 2026-11-08

### Added

- **Sentence audio for Supporters**: the dictionary tooltip has a "Play sentence" line that shows the sentence it reads and plays it aloud. It uses your EZFurigana Supporter allowance.
- **EZFurigana connection**: Settings shows whether this browser is connected to EZFurigana and on which plan. Signing in to ezfurigana.com connects it, and the site confirms the first time. If the connection expires, Reconnect fixes it.
- **Export to Anki**: the My Words export menu opens EZFurigana's Anki export, which builds a deck with readings, meanings, and audio. CSV export stays under "Other formats".
- **My Words entries**: click a saved word to see its first meanings, in your display language when a translation is already available. Supporters can play each saved sentence aloud.
- When a day's free dictionary translations are used up, the tooltip says Supporters get more each day and links to Supporter. A Supporter who uses up the day sees English until tomorrow.

### Changed

- Clicking a word under Words in this text opens its dictionary popup on the page.
- The tooltip takes its sentence from the clicked word's own line, so sentences no longer run into nearby headings or list items, and closing quotes stay with the sentence. Saved words in My Words get the same cleaner sentences.
- Localized tooltips show the translated example for each meaning.
- Pitch-accent readings no longer split inside a sound such as しゅ, and long readings wrap the buttons onto the next line.
- Furigana requests include a random ID that changes every day, so EZFurigana can count daily users without a lasting identifier.

### Fixed

- Words with no JapanesePod101 recording no longer play its "not available" clip.

## 4.2.0 — 2026-11-02

### Added

- **Meaning and Kanji tabs**: the dictionary tooltip splits into tabs. Meaning shows the first three senses with a "+N more" toggle; Kanji loads when you open it and lists each character with its JLPT level, school grade, stroke count, readings, and common example words.
- **Stroke order**: the Kanji tab draws each character's strokes in order, with play and step controls. Stroke data comes from KanjiVG.
- **Word frequency**: a Common, Uncommon, or Rare badge next to the JLPT level shows how often a word appears in everyday Japanese.
- **Pitch accent**: the reading shows where the pitch rises and falls, using data from Kanjium.
- **Conjugation labels**: conjugated words show their form, such as 食べなかった · negative · past, with the dictionary form as the headword.
- **Popup size setting**: choose Small, Medium, or Large for the dictionary tooltip in Settings.

### Changed

- The tooltip opens beside the word instead of covering it, follows the word while you scroll, and closes when the word leaves the screen. Escape closes it.
- On narrow screens the tooltip opens as a sheet at the bottom of the screen with larger touch targets.
- The tooltip, report form, and notices use a plain paper background.

## 4.1.1 — 2026-10-21

Firefox only; the Chrome and Edge version number matches without changes.

### Added

- **Firefox for Android**: Tsukeru can be installed on Firefox for Android 120 and later.

### Changed

- On Android, the popup fills the screen, and Apply and Clear return to the page so furigana is added while the page is visible. The keyboard shortcut and right-click menu remain desktop-only.

## 4.1.0 — 2026-10-19

### Added

- **Korean and Traditional Chinese**: the popup, dictionary tooltip, notices, and settings are available in 한국어 and 繁體中文 (Taiwan), alongside English and Japanese.
- **Display language setting**: choose English, 日本語, 한국어, 繁體中文, or follow the browser language in Settings. Pages already open switch to the new language without reloading.
- **Dictionary translations**: with a Japanese, Korean, or Traditional Chinese display language, the dictionary tooltip shows definitions in easy Japanese (やさしい日本語, with readings), Korean, or Traditional Chinese. Translated words appear automatically; for others, a button requests an AI translation. The English entry stays one click away, and new translations are protected by strict server-side limits.
- **Review reminder**: after a week of use on at least three days, the popup occasionally asks you to support Tsukeru with a store review. It opens the store for your browser in your display language, offers Later and Don't ask again, and appears at most three times.

### Changed

- Translated definitions use language-appropriate fonts and safe Japanese ruby rendering. Saved words and CSV exports keep their English definitions.
- Supporter and store-review links follow the display language.

### Fixed

- JLPT and part-of-speech highlights cover the whole word with fonts that sit low in the line, such as the Japanese default font on Japanese Wikipedia in Firefox.

## 4.0.0 — 2026-10-08

### Added

- **My Words**: Learning and Known lists replace the old saved-vocabulary list. Looking up a new kanji word adds it to Learning, and you can switch a word between Learning and Known from the dictionary tooltip or the popup.
- **Review on EZFurigana**: the popup and toolbar badge show how many words are due, with a link to review them on the website.
- **Sync with EZFurigana**: My Words syncs with the website while an EZFurigana page is open.
- **Study mode**: readings are hidden; click a word to reveal its reading, then again to see its meaning.
- **Hide furigana for Known words**, with a setting to keep them visible.
- **Words in this text** groups numbers by their counter, such as 2024年 and 1998年 under 〜年.
- Light and dark themes, and highlighting by JLPT level or part of speech.

### Changed

- The popup is reorganized into This page, My Words, and Settings tabs, with a refreshed header and bundled IBM Plex Sans font.
- Eligible kanji words from the old saved-vocabulary list move into Learning automatically. Kana-only entries stay in the old storage.
- Anki export produces a CSV file of the selected list.
- Requests to EZFurigana include the extension version.

### Removed

- The Anki ZIP export with audio.

### Security

- Network access is limited to `https://www.ezfurigana.com`; other ezfurigana.com subdomains are no longer trusted for API calls, the audio proxy, or word sync.
- Dictionary tooltip markup escapes quotes in attribute values.
- Reading reports require a genuine click to open and submit, and the reported word, reading, and context cannot be changed by the page.

## Earlier versions

Releases before 4.0.0 are recorded in the [commit history](https://github.com/ln2058/tsukeru-furigana-converter/commits/main).
