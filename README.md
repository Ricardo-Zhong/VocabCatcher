# VocabCatcher

A Chrome extension that lets you save unknown English words/phrases while
browsing, with automatic sync to a Google Sheet you own.

## What it does
- Select any word or phrase on any webpage → a small floating toolbar with
  **two buttons** appears:
  - **"+ Save word"** — saves it to your Google Sheet (same as before).
  - **"🔊 Translate"** — speaks the word aloud in English (via your
    browser's built-in text-to-speech) and shows a quick Chinese
    translation preview inline, WITHOUT saving it. Use this to preview a
    word before deciding whether to save it.
- Saving captures: the word/phrase, the specific comma-separated clause it
  appeared in (not the full sentence — just the clause containing the
  word), and a timestamp.
- Each saved word automatically gets:
  - Up to 3 numbered **English definitions** covering its distinct senses
    (via the free dictionaryapi.dev service — single words only;
    multi-word phrases are left blank since dictionary APIs don't cover
    phrases well).
  - A matching numbered **Chinese translation** per sense (each
    definition translated via Apps Script's built-in translate service —
    free, no API key). Phrases fall back to a single whole-phrase
    translation since there are no per-sense definitions to translate.
- Everything syncs automatically to a Google Sheet in your own Google
  account — free, no third-party server, fully under your control.
- You can also add words manually from the popup.
- Works offline: if sync fails (no internet, not configured yet), items
  queue locally and retry automatically every minute.
- Note: the source URL and page title are NOT sent to the sheet (by
  design) — they're kept locally only, so the popup can still show you
  where a word came from, but your sheet stays clean with just
  Date / Word / Definition / Translation / Context Clause.

## About "Claude checking my list weekly" (honest limitation)
This extension itself has no connection to Claude — it just writes to
your Google Sheet. If you want **Claude** to periodically review your
vocab list and use those words (annotated in Chinese) in conversation,
that's a separate, manual step for now:

1. In your Google Sheet: **File → Share → Publish to web → CSV**. Copy
   the published link.
2. Give that link to Claude in a conversation and ask it to check your
   list — Claude can fetch it live at that point.
3. True *autonomous* weekly runs (no need to ask each time) would
   require Anthropic's **Scheduled Tasks** feature in the Claude Desktop
   app / Cowork — a separate setup outside this extension, not something
   configured here.

## Setup (10 minutes, one-time)

### Step 1 — Create the Google Sheet backend
1. Go to [sheets.google.com](https://sheets.google.com) and create a new
   blank spreadsheet. Name it whatever you like (e.g. "My Vocabulary").
2. In the sheet, go to **Extensions → Apps Script**.
3. Delete any placeholder code, then paste in the contents of
   `apps-script/Code.gs` (included in this package).
4. Click **Deploy → New deployment**.
   - Click the gear icon next to "Select type" → choose **Web app**.
   - Description: anything, e.g. "VocabCatcher receiver".
   - Execute as: **Me**.
   - Who has access: **Anyone** (this only allows *writing* to your sheet
     via this specific script URL — it does not expose the sheet itself).
5. Click **Deploy**. The first time, Google will ask you to authorize the
   script — approve it (it's your own script, running under your own
   account).
6. Copy the **Web app URL** it gives you (starts with
   `https://script.google.com/macros/s/.../exec`). You'll need this in
   Step 3.

> **Already had an older version deployed?** If you set this up before
> and are now updating to this version, paste the new `Code.gs` over the
> old code, then go to **Deploy → Manage deployments → edit (pencil
> icon) → Version: New version → Deploy**. This keeps the same URL, so
> you don't need to update the extension popup again. If your sheet
> already has old headers (Source URL / Page Title columns), either
> delete the "VocabCatcher" tab and let it regenerate on the next save,
> or manually edit row 1 to match: Date, Word/Phrase, Context Clause,
> Translation (中文).

### Step 2 — Load the extension into Chrome
1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked**.
4. Select this `vocab-extension` folder (the one containing
   `manifest.json`).
5. The VocabCatcher icon should appear in your toolbar. Pin it for easy
   access.

### Step 3 — Connect the extension to your Sheet
1. Click the VocabCatcher icon in the toolbar.
2. Paste the Web app URL from Step 1 into the input field and click
   **Save**.
3. The status dot at the top turns green once configured.

## Using it
- Highlight any word/phrase on a webpage → click the small **"+ Save
  word"** button that pops up next to your selection.
- Or right-click a selection → **"Save '...' to VocabCatcher"**.
- Open the popup anytime to see your recent saves, check sync status, or
  manually add a word.
- Check your Google Sheet anytime — a new tab called **VocabCatcher** will
  contain columns: Date, Word/Phrase, Context Sentence, Source URL, Page
  Title.

## Sharing with others
Since it's a normal Google Sheet, you can share it the usual way (Share
button → add people, or "Anyone with the link — Viewer") to let others see
your collected vocabulary, or to collect words into a shared sheet if you
change the script's spreadsheet target.

## Notes / limitations
- Apple Notes has no public API for browser extensions to connect to
  directly, which is why this uses Google Sheets — it's free, has a real
  API, and is easy to review/sort/filter/search later. If you want the
  words in Apple Notes too, you can use Apple's **Shortcuts** app on
  Mac/iPhone with a periodic automation that reads the Google Sheet (via
  the Shortcuts "Get Contents of URL" action) and appends to a note — this
  is a small optional extra step outside the extension itself; ask if
  you'd like that Shortcut built.
- The extension only writes to the sheet; it never reads your existing
  sheet data.
- All data storage is either in your Chrome profile (local queue/recent
  list) or your own Google Sheet — nothing goes through a third-party
  server.

## Changelog
- **New:** English Definition and Translation now list up to 3 numbered
  senses per word (e.g. "bank" as a financial institution vs. a
  riverbank) instead of collapsing to just the first dictionary
  definition.
- **Fix:** the context clause could fail to capture any real surrounding
  sentence on pages that wrap selected text in small inline elements
  (`<span>`, `<a>`, `<b>`, etc. — common on news sites and JS-rendered
  pages). It now climbs up to a real block-level element before
  searching for sentence boundaries.
- **Fix:** the saved "context clause" could previously grab the wrong
  clause when your selected word appeared as a substring inside a longer
  word earlier in the sentence (e.g. selecting "exact" when "exactly"
  appeared earlier). Now uses the precise DOM selection position instead
  of a plain text search, so it always matches your actual selection.
- **New:** two-button toolbar — Save word, and Translate (speaks the
  word in English + shows a quick Chinese translation preview, without
  saving it).
