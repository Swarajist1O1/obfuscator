<img src="assets/icon-128.png" width="64" height="64" alt="">

# Obfuscator

A browser extension that hides how long a video is, so the runtime can't spoil the ending.

If you can see that 3 minutes are left while the hero is losing, you already know how it ends. Obfuscator removes that information everywhere it leaks, while keeping the player usable.

## Levels

Pick how much to hide with one click in the toolbar popup. The popup shows everything in one view. Its example shows three thumbnails and three still frames of the player (early, midway and late in a 23:47 video), so you can see how the wording changes as a video goes on. Hover a level for its description.

| Level | Thumbnails | Player | Time left |
|---|---|---|---|
| **Off** | `23:47` | `14:10 / 23:47` | as the site shows it |
| **1. Rounding** | `~25 min` | `14:10 / ~25 min` | `~10 min left` |
| **2. Vague** | `Long` | `14:10 / Long` | `Some time left` |
| **3. Blackout** (default) | nothing | `14:10` | nothing |

The progress bar isn't part of a level; it has its own setting (see [Progress bar](#progress-bar)). Neither is playlist hiding: **Playlist hiding** ("Series length hiding" on Netflix, Prime Video and JioHotstar) has its own switch, under the example in the popup and in a section of its own on the settings page. On, a playlist's length is hidden ("3 / ?") and its list stops a little past where you are ("Upcoming videos listed": none by default, or the next 1, 3 or 5, or all); off, playlists and series show as normal. Picking a level leaves it alone, and switching it off keeps its two settings for when it's back on. Settings from before, where Rounding hid nothing in playlists, start with it off.

Rounding also leaves chapters and timestamps visible. Vague and Blackout hide them.

Off is the master switch, not a preset: it changes nothing else, so picking a level again brings back exactly what you had, including the three switches. Channels you gave custom rules are still hidden at their own level while a site is Off (see *This channel* below); the switch at the top right of the popup turns those off too.

### Switches on top of a level

Below the levels are three switches: **Time left**, **Colour coding** and **Subversion**. Under them, the **Progress bar** menu picks Off or a bar style for this site (Padded by default); on the settings page it is a card under Subversion whose description follows the style picked. They aren't levels: the level decides *how* lengths are written, and the switches adjust that. Flipping one never changes your level, and switching levels keeps them. A switch is greyed out when its level gives it nothing to work on, for example at Blackout. In the popup each row is just its name and an ⓘ: hover or focus the ⓘ for what it does (and, when the row is greyed out, why).

#### Time left

Shows or hides the time left next to the player clock ("Some time left", "~10 min left"). Off hides it at every level but keeps the level's style for when you turn it back on. It's on by default, so Rounding and Vague show time left until you switch it off.

#### Colour coding

Tints every length that is shown: light green for short, green for medium, amber for long, red for very long. It works on thumbnail badges, the player's length and time left, at level 1 or 2 (and with any custom style that shows a length).

- A length gets the colour of its row in the words table, so the colour changes exactly when the word would. Time left uses the time-left table.
- With Subversion on, the colour follows the wrong length, never the real one, so it can't give the truth away.
- Text on a tint is always dark or white, whichever is readable.
- Settings offer two more scales: **Red to green** (the same colours the other way round, red for short and green for very long) and **Viridis**, which runs from yellow to dark purple and doesn't rely on telling red from green.

#### Subversion ("false intelligence")

Makes every length shown describe a believable but wrong length.

- The wrong length is off by 15–50% by default, sometimes shorter and sometimes longer, never exact. Both ends of that range are adjustable in settings with a two-handle slider (0–90%).
- Each video always gets the same wrong length, so its thumbnail and its player agree.
- With drift on, the estimate keeps changing while you watch, so time left can go *up*.
- If playback passes a wrong length that was too short, the estimate is revised upward instead of running out early.

How much you notice depends on the level. On Rounding, "~25 min" may become "~20 min" or "~30 min". On Vague, a word only changes when the wrong length crosses a boundary ("Medium" → "Long"), so the effect shows up mostly in the time-left wording. For the strongest effect, set the style to "Clock" in settings: you then get precise wrong times such as `19:12`, and the "Subversion" bar style draws the bar against the same wrong length, so it can fill up early (it then pulses) or the video can end with the bar half-way.

(In settings and code Subversion is still stored as `display.decoy`, so existing settings carry over.)

Changing anything a level controls makes it **Custom (based on X)**, with a one-click reset. Levels never touch your tuning: wording, rounding, colours, Subversion settings, rules and sites.

### Remembered per site

Each site keeps its own level. Use Rounding on Twitch and Vague on YouTube, and each site comes back the way you left it.

- **Remembered per site:** the level (including Off), the three switches, and the progress bar, and everything under "Advanced Obfuscation Settings" (Length leaks included) and "Playlist hiding".
- **Always per site:** channel lists and video type hiding (on or off, categories, title words and the fallback). Every site starts with suggestions that suit it.
- **Shared by all sites:** wording, rounding, colours and Subversion tuning.
- **Every site starts from its defaults** (Blackout, the Padded bar, video type hiding on for YouTube and Twitch and off for Netflix, Prime Video and JioHotstar), and there is no shared default to edit: changing one site never changes another. A site's starting values are `DEFAULTS` in `shared/settings.js`, plus anything in that site's `settings` in `shared/sites.js`. Settings from before this (when a "Default" applied to sites you hadn't set) were copied onto each of those sites, so nothing changed for them.
- **Off is per site too:** turning YouTube off leaves Twitch hiding as before. The switch at the top right of the popup, next to the gear, still pauses every site at once.
- **On the settings page** there are two tabs. **General** has what every site shares: the on/off switch, where it runs (each site with a link to its own settings), wording, colours and Subversion tuning, and the JSON editor. **Websites** has the "Settings for" picker and, for the site picked there, its own on/off switch first (the same switch as its row under General; while it's off, everything below it is greyed out), then its level with its switches and the progress bar card, "Advanced Obfuscation Settings" (each style, clicking ahead on the bar and the padding range, to customise the level further, with "Length leaks" as a sub-category), "Playlist hiding" ("Series length hiding" on streaming sites; not on Twitch), "Channel hiding" (YouTube and Twitch) and "Video type hiding", with the live preview. The page takes on the colour of the site picked (red for YouTube, purple for Twitch, crimson for Netflix, blue for Prime Video, magenta for JioHotstar), and so does the popup on each site; General keeps the usual rose. Each site shows only what it has: Netflix, Prime Video and JioHotstar have no channel lists (and Netflix and JioHotstar no elapsed time to keep), and Twitch lists only the leaks it has (chapters and the watched bar; it has no playlists). The popup's gear opens Websites for the site you're on, and the small gears on its Video type hiding and Playlist hiding rows open those sections. Each Length leaks switch is named for what it does ("Hide chapters", "Hide timestamps in comments", …), and its description says what you see as it is set now. When the settings match no level, a "Custom, based on …" card heads the level section and the four level cards are greyed out; the popup greys its four level buttons too, and its Custom note has an Edit link that opens that section.
- **In the popup**, the note under the levels says which site you are changing ("Settings saved for YouTube"). On any other tab there's nothing to set: the popup is just the on/off switch, the gear and a note to open a site.
- **On the settings page**, the "Settings for" picker at the top of the side panel chooses the site, and the sections it affects carry that site's name. "Reset YouTube to its defaults" forgets that site's changes.

A site gets its own copy the first time you change something while on it. Rules are stored only where you changed them, so better suggestions in an update reach every list you haven't edited. All four sites together take about 4 KB of the 8 KB that Chrome sync allows per setting.

### Settings page (for tinkering)

- **Advanced Obfuscation Settings:** pick the style separately for thumbnails, the player length and time left: hidden, rounded, words, acts ("Act II") or a clock. Each option shows example output, including what Subversion does to it.
- **Wording, colours & subversion:** edit the word tables ("Up to 20 min → Medium"), the time-left words and the act boundaries. Each card says which levels it changes: rounding is the Rounding level's, the word tables are Vague's, and colours are for Rounding and Vague. Acts carry no note: only a Custom level uses them. Set rounding to fine, normal or coarse. Pick the colour scheme; a legend shows which colour each word gets. Tune Subversion: the smallest and largest error (one slider with two handles), drift on/off and the drift interval. A demo shows what a 23:47 video might turn into.
- **Advanced:** all settings as JSON, with apply, revert, copy, export and import. Bad input is repaired (unknown keys are dropped, wrong types fall back to defaults) and the editor tells you when that happened.
- A sticky preview (thumbnails plus the three player frames) follows you down the page.

## What makes it different

Plenty of extensions just hide YouTube's timer. Obfuscator goes further in four ways:

1. <a id="progress-bar"></a>**Optional padded progress bar.** Its setting is the same at every level (Rounding, Vague and Blackout leave it alone):
   - *Off*: just skip buttons with ⟲/⟳ icons, plus a bar button in the player that shows or hides a Padded bar whenever you want one.
   - *Padded* (the default): a bar to scrub and see roughly where you are, drawn against a longer, fake length so it never reaches the right edge. It assumes the video is 1.3–2.2× its real length by default; the factor is different for each video and stays the same if you reload. The range is under "Advanced Obfuscation Settings", shown only while Padded is picked (the Off button's padded bar uses the same range). Settings saved before Padded became the default keep the bar they had.
   - *Subversion*: drawn against a wrong length, so it can fill up early or end half-way.
   - *Normal*: the site's own bar.
   - With Padded, Subversion or Normal picked the bar is always there, so the player has no show/hide button.
   - Clicking ahead on the bar (a setting under "Advanced Obfuscation Settings") stops at the furthest point you've watched, so a click can't land on the ending. To go further, use the skip buttons (−1m, −10s, +10s, +1m; these are fixed).
2. **Every leak, not just the timer.** It also hides:
   - thumbnail badges on every page (or replaces them with words, rounded times or wrong lengths); badges without numbers, like LIVE, UPCOMING or New, stay visible because they can't give a length away
   - a playlist's size on its thumbnail ("62 videos"), told like lengths at each level: "~60 videos" at Rounding, "Long playlist" at Vague, just "Playlist" at Blackout; with colour coding on they are tinted by size like lengths (not at Blackout, where a colour would give the size away)
   - the red "watched" bar on thumbnails
   - chapters
   - the "Most replayed" heat map
   - timestamps in comments and the description, masked at a fixed width so "1:23:45" and "12:34" look the same
   - transcript timestamps
   - end-screen cards, which pop up in the last 5–20 seconds
   - the first videos listed on a playlist card in search results ("Part 1 - … · 26:03"): the length is told like thumbnails at that level, or left out at Blackout. Their "View full playlist" link is drawn as a button so it's easy to find
   - playlist length: the panel and the player show "3 / ?" instead of "3 / 86", the panel lists only the current part (or the next few, as set under Playlist hiding) so you can't scroll down to "…Part 86 FINALE", and playlist pages hide "86 videos"
   - playlist pages (`/playlist?list=…`) are treated as one series: they list the videos up to the first one you haven't finished (read from YouTube's red "watched" bars), plus the same few upcoming ones as the panel, with a "Later videos hidden" note at the end. Under the note (here and in the panel next to the player), "Show the next 3" lists 3 more each time you press it, until you reload the page. Playlists that run last part first ("Part 13, Part 12, …") are spotted from the part numbers in the titles ("Part 13", "Ep. 5", "S01E05", "#13"), or from upload ages when titles have none, and are cut from the other end, with the note on top. If every video is from one channel and that channel has a rule of its own, the whole page follows it: "Never hide" lists everything and shows the count, "Custom: Blackout" cuts the list at Blackout even when the site is at Vague
   - thumbnail badges stay put when you hover a video. On some pages YouTube swaps its time badge for "Watch later" and "Add to queue" on hover, and ours used to vanish with it. With hover-to-reveal on, our badge shows the real length on hover instead
   - hover-preview clocks
3. **Video type hiding (on by default for YouTube and Twitch, off for Netflix, Prime Video and JioHotstar).** With it on, each video is judged on whether its length could spoil something, and each rule names a level: **Off** shows the length, while **Rounding**, **Vague** and **Blackout** hide it at that level, whatever the site's own level is. Sports and films get Blackout, gaming and entertainment Vague, vlogs Rounding, and tutorials, reviews and news are Off. Each site has its own rules, starting from suggestions that suit it, checked in this order (the first match wins):
   - channels with custom rules (always hidden, at their own level) and never-hide channels, which you can set with one click from the toolbar popup (YouTube and Twitch)
   - categories: YouTube's own, each at a level (Film & Animation and Sports at Blackout; Gaming, Entertainment and Comedy at Vague; People & Blogs and Travel & Events at Rounding; the rest, such as Education and Music, Off), or Twitch's games and categories typed in by name into an Off list (Just Chatting, Music, Art and the like) and a Blackout list (Sports, Chess, Poker, …). YouTube gives the category on a video's page only, so thumbnails go by their title
   - title words: an Off list ("tutorial", "review", "news", …), then a Blackout list ("highlights", "episode", "vs", "speedrun", …). Whole words, case-insensitive; a space or hyphen also matches none, so "semi final" finds "Semi-Final" and "semifinal"
   - a fallback for videos no rule matches: the site's level by default, or Off, Rounding, Vague or Blackout

   So a channel's own rule beats the category, the category beats the title, and all of them beat the site's level. With it off, these rules are skipped and everything is hidden at the site's level but never-hide channels. Films and series start with it off, so every title is hidden; turned on there, it lets trailers, teasers, recaps and extras show their length, and every other title is hidden.

   The popup's right column follows the page you're on, narrowest first. Netflix, Prime Video and JioHotstar have no channels, so there the popup is a single narrow column: the levels and switches, then the example, then *This video* at the bottom while a title is playing. That card is two rows there (its heading with the status beside it, then the title with a short "Show length" button), so the popup stays under Chrome's 600px and never scrolls.
   On YouTube and Twitch the right column starts with a **Video type hiding** switch, like Time left on the left (its ⓘ explains it).
   - **This video:** a wide thumbnail and the whole title (up to five lines), then whether its length is hidden (hover the tag to see which rule decided) beside a small "Show length" / "Hide length" button for this video only.
   - **This channel:** the creator's picture and name, then Site rules / Custom rules / Never hide, with a line saying what the choice does.
     - *Custom rules* gives the channel its own level: Rounding, Vague or Blackout. Its videos are always hidden at that level, in the player and on its thumbnails anywhere on the site, whatever the site's own level is, even when the site is set to Off (then only those channels are hidden). The Time left, Colour coding and Subversion switches still come from the site. The settings page lists these channels, each with its level.
   - **Channels on screen** (home, search, subscriptions, a channel's page, a playlist page): instead of a video, every channel whose videos are on screen, each with its picture and a picker: Site rules, Custom: Rounding / Vague / Blackout, or Never hide. It follows the page while the popup is open, so as you scroll, channels that leave the screen drop off and new ones appear. On a channel's own page that channel comes first.

   Video type hiding is set per site on the settings page, under Websites (and from the popup on YouTube and Twitch). The channel lists have their own *Channel hiding* section above it, since they come first either way.
4. **More than YouTube.** It also works on Twitch VODs, Netflix, Prime Video and JioHotstar (all experimental).
   - **Twitch** gets the same as YouTube: the stand-in clock (" / Long · Under an hour") in place of the VOD's total, the padded bar and skip buttons in Twitch's player, stand-in badges ("Long", "~9 hr 30 min", decoy or coloured clocks) on VOD cards everywhere (channel pages, game pages, search, the shelves under a VOD), hover to reveal, per-channel levels, Channels on screen in the popup, and auto rules where the game is the category. Twitch's chapter button (each game played, with its length) is hidden in the player and on cards, whatever the thumbnails show. Live streams and clips (a minute at most) are left alone; highlights and uploads count as VODs. Moving from one VOD to another inside Twitch, the new one stays hidden until Twitch shows its own title and channel, so a never-hide channel's VOD can't hand its decision on. A VOD that keeps playing in Twitch's mini player stays hidden. Twitch's auto rules leave out "game", "gameplay" and "vod" as hide words: they fit nearly every Twitch VOD, so the game decides instead.
   - **Netflix** gets the same player: the stand-in clock in place of Netflix's time remaining, and the padded or decoy bar and skip buttons. Netflix's player breaks when a script moves the video, so ours seek through Netflix's own player API, the way Firefox's picture-in-picture does. If that API ever goes away, there's no bar or skip buttons (they couldn't seek): the timeline stays hidden and you use Netflix's ±10s. Runtimes are hidden or replaced by stand-ins ("Long", "~45 min") on episodes, trailers, title cards, the hover card and the details modal, including "34 of 49m" progress lines, and the watched bars go with the thumbnail-progress leak. Hover a card to see its real runtime. The title in the player (show, episode and name) is what the auto rules read; Netflix takes its controls off the screen while you watch, so the title is remembered once seen, and until then the title counts as hidden.
     A series' size gives away how much story is left, so it's handled like a YouTube playlist, with the same settings, under "Series length hiding" (worded "Hide the number of seasons" and "Upcoming episodes listed"). "5 Seasons" reads "? Seasons", "Season 1 (8 Episodes)" loses its count, and the season picker lists no season after the one you're on; its last entry says "Later seasons (if any) hidden by Obfuscator", with a "Show the next season" button, so you can tell the list was cut (it says so even on a show's last season, which would otherwise give the ending away). Episode lists (on a title's page and in the details modal) stop a few episodes after the first one you haven't finished, so you can't scroll down to the finale. A note under the list says so, with "Show the next 3" and "Show the next season" buttons that list more until you reload. The details modal draws 10 episodes and an arrow for the rest: the arrow stays hidden while those 10 are cut short, and "Show the next 3" past episode 10 opens Netflix's full list itself. Newly listed episodes slide open one after another. The stand-in clock in the player sits in the timeline's row and no longer spills past the edge of the window.
   - **Prime Video** gets what Netflix gets. In the player, the stand-in clock replaces Prime's time remaining, and the padded or decoy bar replaces its seek bar. Our skip buttons sit next to Prime's ±10s, at their size (measured off Prime's, which grow with the window). Prime lets a script move the video, so these seek directly (after a jump Prime pauses a moment to load, then plays on). Prime's elapsed time stays or goes with "Show elapsed time". Prime takes its controls off the screen while you watch and draws them anew when you move the mouse; ours come back with them, and the title (show, episode and name) is remembered. Runtimes are hidden or replaced by stand-ins on a film's page, on episodes and in a card's hover box, and watched bars go with the thumbnail-progress leak.
     A series' size is handled as on Netflix, with the same switches and wording. "2 seasons" reads "? seasons" (by the title and under Details), and so does "5 episodes" over the list. The season picker lists no season after the one you're on, and the episode list stops a few episodes after the first one you haven't finished (an episode marked watched counts as finished). Each season is a page of its own, so "Show the next 3" and "Show the next season" are kept per show for as long as the tab is open. The season dropdown ends with the same "Later seasons (if any) hidden by Obfuscator" line as Netflix's.
     A long season is split into episode ranges ("Episodes 1-24", "Episodes 25-48", …), whose last number gives the season's length away. The range picker writes them "Episodes 1–?", "Episodes 25–?" (its screen-reader label too), lists no range after the one you're on, and ends with "Later episodes (if any) hidden by Obfuscator" and a "Show the next range" button. Picking a range moves you on as picking a season does.
   - **JioHotstar** (hotstar.com) gets the same player: the stand-in clock in place of JioHotstar's time remaining (it shows no elapsed time), the padded or decoy bar in place of its seek bar, and our skip buttons next to its ±10s. Hovering the seek bar shows a still from that point with its time; the time is hidden while the length is. Live streams (sport, news) are left alone. Runtimes ("1h 27m", "38m") are hidden or replaced by stand-ins on show and film pages, the home and Movies banners, episodes, wide cards and a card's hover box, and watched bars go with the thumbnail-progress leak.
     A series' size is handled as on Prime Video. "3 Seasons" reads "? Seasons" (its screen-reader sentence too). A show's page opens on its latest season, with a "Watch Latest Season, S4 E1" button whose "S4 E1" is the season count: that part is hidden, and the page is moved to the first season (or the one you got to) once per visit, the latest season's episodes staying out of sight until it has moved. Pick a tab yourself and it stays picked. The season tabs end at the one you're on, with "Later seasons (if any) hidden by Obfuscator" beside them, and the episode list is cut short with the same "Show the next 3" and "Show the next season" note. Rows of clips named after a later season ("Special Moments from Season 4") go with its tab. Daily shows (Anupama, …) list their newest episodes first, so cutting the list short would hide nothing worth hiding: it's left whole.

## Install (development)

Chrome, Edge or Brave:

1. Open `chrome://extensions`.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and pick this folder.

Firefox 128+: open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on**, and pick `manifest.json`.

## Development

```sh
npm test         # unit tests for the shared logic (Node 20+)
npm run check    # syntax-check every source file and the manifest
npm run smoke    # loads the extension in headless Chrome against dev/mock-youtube.html
npm run smoke:live   # same idea against real youtube.com (needs network) — catches stale selectors
npm run smoke:twitch # the same against real twitch.tv (Games Done Quick's VODs, a game's VODs, search)
npm run smoke:netflix # real netflix.com title pages (signed out), plus a mock of the player and browse pages served at Netflix's addresses
npm run smoke:prime  # real primevideo.com, signed out: a season's page, a film's page, and the player on a free title (needs Widevine)
npm run smoke:hotstar # real hotstar.com, signed out: a show's page, a daily show, a film's page, Movies, and the player on a free clip (needs Widevine)
SHOTS=/tmp/shots npm run smoke   # …and saves screenshots of the popup and options page
npm run reload   # check the code, then tell the browser to reload the extension (see below)
npm run zip      # package for store upload (leaves the dev-only auto-reloader out)
```

**Auto-reload.** You don't need to visit `chrome://extensions` after a change. When loaded unpacked, the extension runs a small development-only background script (`dev/reloader.js`) that watches `dev/reload-stamp.txt`. `npm run reload` bumps that file, and within about a second the browser reloads the extension and refreshes open tabs on supported sites. A tab that is playing audio is left alone, so a video you're watching isn't interrupted; it picks the update up on its next load. Load the extension by hand once to get the reloader; after that it keeps itself up to date.

There's no build step and no dependencies: what's in `src/` is what ships.

`npm run smoke` loads the extension through the DevTools protocol, because branded Chrome ignores `--load-extension`. It needs Google Chrome, or set `CHROME=/path/to/chrome`. It runs about 130 checks:
- CSS hiding works
- the fake bar mounts, is padded and blocks clicking ahead
- the skip buttons work
- number keys are blocked
- comment timestamps are masked
- unknown thumbnail badges are detected by their text
- each level puts the right badges and player text on the page, Custom and reset work, and the JSON editor round-trips
- the Time left switch drops time left without changing the level, and is disabled at Blackout
- the Subversion switch skews what a level shows without changing the level, and is disabled at Blackout
- colour coding tints badges and player text, keeps the wording, replaces the site's clock instead of doubling it, and leaves nothing behind when switched off
- the Subversion range slider saves both ends and never lets them cross
- Off leaves the page alone and remembers the level
- a LIVE badge on a stream thumbnail stays visible, and is hidden before it paints if YouTube reuses that badge for a duration
- the popup fits in one view without scrolling, even with a video, a long title and the Custom note
- bumping the reload stamp reloads the extension and refreshes the open video tab
- with video type hiding off every length is hidden; turning it on shows lengths on a tutorial but keeps them hidden on a "highlights" video
- each site has its own auto rules, and the settings page shows only what a site has (no channel lists on Netflix, Prime Video or JioHotstar, typed-in categories on Twitch)
- the popup's level picker, its switches and the three still frames

## How it works

```
src/
  shared/            pure logic, also loaded by Node tests
    sites.js         the sites and their templates ("channels": YouTube, Twitch; "streaming": Netflix, Prime, JioHotstar): features and default rules
    settings.js      schema, defaults, storage.sync helpers
    rules.js         decide(meta, settings) → {protect, reason}
    timestamps.js    "12:34" / "1h 47m" detection and masking
    abstract-time.js rounded / word / act / clock wording for lengths and time left, decoy lengths, colours
    presets.js       Off and the three levels (Rounding, Vague, Blackout), detect/apply; Time left, colour and Subversion are switches on top
    fakebar-math.js  padded and decoy ceilings, seek limits
  content/
    core.js          per-page decision, <html> CSS flags, DOM scanning helpers
    fakebar.js       the padded track + skip buttons (site-agnostic)
    timeinfo.js      stand-in player clock: " / Long · Under an hour"
    main-world/youtube-bridge.js   reads title/channel/category from YouTube's player API
    main-world/netflix-bridge.js   seeks through Netflix's player API (setting currentTime breaks Netflix)
    series.js        a series' size on Netflix, Prime Video and JioHotstar: season counts, the season picker, the episode list cut short
    sites/           youtube.js, twitch.js, netflix.js, prime.js, hotstar.js
    styles/          one stylesheet per site; all hiding is CSS keyed off <html> flags
  ui/                toolbar popup (level picker) and options page; preview.js renders both previews
dev/                 mock YouTube and Netflix pages, headless smoke tests, auto-reloader (reloader.js, reload.mjs), packaging,
                     small-icons.py (redraws the 16 and 32 px toolbar icons)
assets/              icons; 16 and 32 px are drawn separately (flat, high contrast) so the figure reads on a dark toolbar
```

- **Nothing flashes.** At `document_start`, `<html>` gets `obf-pending`, which hides everything until settings load and a decision is made. On a watch page with video type hiding on, the length stays hidden until the video's metadata arrives.
- **Mostly CSS.** `core.js` turns settings and the decision into classes such as `obf-protect`, `obf-p-chapters` and `obf-bar-fuzzy`, and each site stylesheet hides elements under them. When a site redesigns, the fix is usually one selector.
- **Badges we don't have selectors for** are found by their text: any element inside a thumbnail whose whole text is a duration gets `data-obf-dur` (plus `data-obf-secs`). Stand-in badges are drawn from that. Their label lives in an attribute and is rendered by CSS, so they add no text the scanner could mistake for a duration.
- **One source of wording.** The popup preview, the options examples and the content scripts all call the same `abstract-time.js`, so the preview can't disagree with the page.
- **Rule order** (first match wins): off → revealed this once → never-hide channel → channel with custom rules (at its own level) → site off → video type hiding off (hide everything at the site's level) → category (its level: Off, Rounding, Vague or Blackout) → title Off list → title Blackout list → fallback. A rule at a level hides the video at that level (the player, its leaks and its thumbnail badge), as a channel's own level does. The rules are the site's own.
- **Site templates** (`shared/sites.js`, for us rather than users). A new site picks a template and adds what's particular to it. The template says what the site has (channel lists, categories, which bar styles, player options and leaks) and gives its starting rules; the site's own keyword and category lists are added to the template's. The settings page and popup hide whatever a site doesn't have.

## Known limitations / roadmap

- **Selectors for live sites still need checking.** `npm run smoke:live` covers the YouTube watch page, the playlist panel, sidebar thumbnails and playlist pages. Comments, chapters, the heat map and end screens have only been tested against the mock page. `npm run smoke:twitch` covers Twitch's VOD player (clock, padded bar, skip buttons, chapters), channel, game and search cards, the popup, auto rules and site-off channel rules. The watched bar on Twitch cards only appears when signed in, so that rule is untested, and so is the mini player. Twitch's popout player, embeds on other sites (player.twitch.tv) and the end-of-VOD "up next" countdown aren't covered. `npm run smoke:netflix` covers Netflix's public title pages (signed out: episode runtimes, trailers, "? Seasons", the season picker and episode list cut short, levels, hover, auto rules). The player and the signed-in browse pages need an account, so that test runs them against a mock with Netflix's markup as we know it (`data-uia` attributes in the player, `previewModal` and `titleCard` class names on browse) and the player API Firefox uses: it proves our logic, not that the markup is still current. The player's episode list, "next episode" and Netflix's hover preview over the timeline are guesses. So are the details modal's "more episodes" arrow (`.section-divider` / `data-uia="section-expand"`) and the signed-in season dropdown (its entries are found by their text, "Season 2", and the episode panel inside the player isn't cut short). Trailer titles like "Season 5 Trailer" still name the latest season. `npm run smoke:prime` runs on real Prime Video, signed out. It covers a season's page (runtimes, "? seasons", the picker, the episode list cut short, levels), a long season's episode ranges (NARUTO, 80 episodes: "Episodes 1–?", the hidden ranges, both dropdowns' notes, "Show the next range", picking a range), a film's page, and the player on a title anyone can watch free: clock, bar, skip buttons, elapsed time, and the controls coming back. Playing needs Widevine, which the test borrows from your own Chrome profile; if that title stops being free, set `PRIME_FREE` to another one's address. Some things only appear when signed in, so their markup is a guess: the watched bars and "N min left" on cards and episodes, and any "show more episodes" button on a long season. So is the card hover box's runtime on pages other than /movie. Free titles carry ads, and so far the video's length has matched Prime's clock. If an ad were ever stitched into the video itself, the padded bar and stand-in clock would count it in the length. The "Next up" card near the end of an episode isn't hidden, and the runtime badge's screen-reader label ("Runtime 2 h 15 min") is left as it is. `npm run smoke:hotstar` runs on real JioHotstar, signed out (from India; elsewhere the site may not load). It covers a show's page (runtimes, "? Seasons", "S4 E1" hidden, the move to the first season, the tabs and episode list cut short, picking a tab, levels), a daily show, a film's page, the Movies page's banner and hover box, and the player. Episodes and films need an account to play, so the player is tested on a free clip (a 3-hour recap) that plays in the same player; set `HOTSTAR_CLIP` to another clip's address if it goes. The episode player's extras (next episode, episode list) haven't been seen, and neither have watched bars, "Continue Watching" or a signed-in show page, so those rules are guesses. The runtime's screen-reader sentence ("1 hours, 27 minutes") is left as it is, and so are trailer and clip titles that name a later season.
- On a playlist page, "where you are" comes from YouTube's red watched bars, so it needs watch history. Signed out or with history paused, the page lists from part 1. Not yet tested on playlists over 100 videos, which YouTube loads 100 at a time; if you're past part 100 the list should catch up as more loads.
- The OS media controls (Chrome's global media hub, lock screens) may still show the duration.
- Screen readers can still hear the real length: the real badge is only made transparent, and YouTube's clock has an `aria-label` with the full duration.
- Netflix's bar depends on an undocumented player API. It has been there for years (Firefox relies on it), but Netflix could change it.
- Not covered yet: m.youtube.com, Shorts, Disney+, Crunchyroll, podcast players.
- Spoilers in titles and thumbnails themselves (e.g. "Team X WINS!") are out of scope for now.
