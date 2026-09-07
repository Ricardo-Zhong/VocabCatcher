/**
 * VocabCatcher receiver.
 * 1. Open script.google.com, create a new project.
 * 2. Paste this code in.
 * 3. Run setup() once (see below) OR just deploy — the sheet/header
 *    will be created automatically on first save.
 * 4. Deploy > New deployment > Type: Web app
 *      - Execute as: Me
 *      - Who has access: Anyone
 *    Copy the resulting /exec URL into the extension popup.
 */

const SHEET_NAME = "VocabCatcher";
const HEADERS = ["Date", "Word/Phrase", "English Definition", "Translation (中文)", "Context Clause", "Note"];
const MAX_MEANINGS = 3;

// Bump this whenever you redeploy, then open the Web App URL directly in
// a browser (GET request) to confirm the live deployment actually
// matches this file — Executions/logs can be slow or unreliable to
// check, but this is immediate and needs no login to the script editor.
const SCRIPT_VERSION = "2026-09-07-client-side-translation";

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function doPost(e) {
  let data;
  try {
    data = JSON.parse(e.postData.contents);
  } catch (err) {
    return jsonResponse_({ status: "error", message: "Invalid request body" });
  }

  // Read-only requests don't touch the sheet, so they don't need the
  // lock below — no reason to make a translate-preview request wait on
  // a concurrent save/delete.
  if (data.action === "translate") {
    return handleTranslate_(data.word);
  }
  if (data.action === "list") {
    return handleList_(getSheet_());
  }

  // Serializes concurrent web app executions (e.g. several tabs syncing
  // at once) so two requests can't interleave their appendRow/deleteRow
  // calls and corrupt the sheet.
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(10000);
  } catch (err) {
    return jsonResponse_({ status: "error", message: "Server busy, please retry" });
  }

  try {
    const sheet = getSheet_();

    if (data.action === "delete") {
      return handleDelete_(sheet, data.word);
    }
    if (data.action === "note") {
      return handleSetNote_(sheet, data.word, data.note);
    }

    const word = (data.word || "").trim();
    if (!word) {
      // Never append a blank row. Guards against any payload this
      // deployment doesn't recognize (e.g. a newer extension version
      // sending an action added after this was deployed) silently
      // falling through to the save path with nothing to save.
      return jsonResponse_({ status: "error", message: "No word provided" });
    }

    // Check the ENTIRE Word/Phrase column (not just the last row) for an
    // existing match, case-insensitive, so duplicates saved at any earlier
    // point are also caught.
    const lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      const existingWords = sheet.getRange(2, 2, lastRow - 1, 1).getValues();
      const wordLower = word.toLowerCase();
      const isDuplicate = existingWords.some(
        (row) => (row[0] || "").toString().trim().toLowerCase() === wordLower
      );
      if (isDuplicate) {
        return jsonResponse_({ status: "duplicate-skipped" });
      }
    }

    // Newer extension versions compute the definition/translation
    // themselves (see background.js's buildDefinitionAndTranslationLocal_)
    // using whichever translation provider the user picked in Settings,
    // and send the results along instead of making this script do its own
    // dictionaryapi.dev/LanguageApp lookup — faster, and lets users who
    // can't reliably reach Google's translate service pick something else.
    // Presence of the `translation` key (even "") distinguishes that from
    // an older extension version, which never sends it and should still
    // get the old server-side behavior.
    let definition, translation;
    if (Object.prototype.hasOwnProperty.call(data, "translation")) {
      definition = (data.definition || "").toString();
      translation = (data.translation || "").toString();
    } else {
      const built = buildDefinitionAndTranslation_(word);
      definition = built.definition;
      translation = built.translation;
    }

    sheet.appendRow([
      data.savedAt ? new Date(data.savedAt) : new Date(),
      word,
      definition,
      translation,
      data.context || "",
      ""
    ]);

    return jsonResponse_({ status: "ok", translation: translation, definition: definition });
  } catch (err) {
    return jsonResponse_({ status: "error", message: err.message });
  } finally {
    lock.releaseLock();
  }
}

// Deletes every row whose Word/Phrase column matches (case-insensitive,
// trimmed) the given word. Iterates bottom-up so deleting a row doesn't
// shift the indices of rows still to be checked.
function handleDelete_(sheet, word) {
  const target = (word || "").trim().toLowerCase();
  if (!target) return jsonResponse_({ status: "error", message: "No word specified" });

  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return jsonResponse_({ status: "not-found" });

  const values = sheet.getRange(2, 2, lastRow - 1, 1).getValues();
  let deletedCount = 0;
  for (let i = values.length - 1; i >= 0; i--) {
    const cell = (values[i][0] || "").toString().trim().toLowerCase();
    if (cell === target) {
      sheet.deleteRow(i + 2); // +2: values[] is 0-based, sheet data starts at row 2
      deletedCount++;
    }
  }

  return jsonResponse_({ status: deletedCount > 0 ? "deleted" : "not-found", count: deletedCount });
}

// Sets (or clears, if note is empty) the Note column for every row whose
// Word/Phrase matches (case-insensitive, trimmed) — same matching rule as
// handleDelete_, so a word's note stays reachable by the same identity
// used everywhere else.
function handleSetNote_(sheet, word, note) {
  const target = (word || "").trim().toLowerCase();
  if (!target) return jsonResponse_({ status: "error", message: "No word specified" });

  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return jsonResponse_({ status: "not-found" });

  const values = sheet.getRange(2, 2, lastRow - 1, 1).getValues();
  let updatedCount = 0;
  for (let i = 0; i < values.length; i++) {
    const cell = (values[i][0] || "").toString().trim().toLowerCase();
    if (cell === target) {
      sheet.getRange(i + 2, 6).setValue(note || "");
      updatedCount++;
    }
  }

  return jsonResponse_({ status: updatedCount > 0 ? "ok" : "not-found", count: updatedCount });
}

// Ad-hoc lookup for words not yet saved (the selection toolbar's live
// preview, and the highlight menu's fallback when a saved word somehow
// isn't cached yet) — runs the exact same dictionary lookup + translation
// used at save time, so the preview matches what would actually end up in
// the sheet instead of showing only a bare translation.
function handleTranslate_(word) {
  const text = (word || "").trim();
  if (!text) return jsonResponse_({ status: "error", message: "No word provided" });
  const { definition, translation } = buildDefinitionAndTranslation_(text);
  return jsonResponse_({ status: "ok", translation: translation, definition: definition });
}

// Shared by the save path and the translate-preview path so both produce
// identical definition/translation text for the same word instead of
// drifting apart (previously the preview only ran translateToChinese_,
// dropping the English definition and per-sense numbering entirely).
function buildDefinitionAndTranslation_(word) {
  const lookup = getMeanings_(word);
  if (lookup.failed) {
    // The dictionary API errored/timed out — distinguish this from a
    // word that legitimately has no entry, so it doesn't silently look
    // identical to "nothing to define" in the sheet.
    return { definition: "(dictionary lookup failed)", translation: translateToChinese_(word) };
  }
  if (lookup.meanings.length > 0) {
    // Multiple distinct senses (e.g. "bank" as a financial institution
    // vs. a riverbank) — number them so the word/definition/translation
    // columns line up sense-by-sense instead of collapsing into one.
    return {
      definition: lookup.meanings.map((m, i) => `${i + 1}. (${m.pos}) ${m.definition}`).join("  "),
      translation: lookup.meanings.map((m, i) => `${i + 1}. ${translateToChinese_(m.definition)}`).join("  ")
    };
  }
  // Multi-word phrases aren't covered by the dictionary API, so fall back
  // to a single whole-phrase translation as before.
  return { definition: "", translation: translateToChinese_(word) };
}

// Returns every saved word/context/date as-is, so the extension can
// reconcile its local cache against the sheet — the source of truth —
// instead of trusting whatever it happened to cache on this device.
// Also includes the spreadsheet's own URL so the popup's "Open Google
// Sheet" link can jump straight there without the user having to paste a
// second URL anywhere — the Web App URL alone doesn't reveal it.
function handleList_(sheet) {
  const sheetUrl = SpreadsheetApp.getActiveSpreadsheet().getUrl();
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return jsonResponse_({ status: "ok", items: [], sheetUrl: sheetUrl });

  const values = sheet.getRange(2, 1, lastRow - 1, 6).getValues();
  const items = values
    .filter((row) => (row[1] || "").toString().trim() !== "")
    .map((row) => ({
      word: row[1].toString().trim(),
      definition: (row[2] || "").toString(),
      translation: (row[3] || "").toString(),
      context: (row[4] || "").toString(),
      note: (row[5] || "").toString(),
      savedAt: row[0] instanceof Date ? row[0].toISOString() : ""
    }));

  return jsonResponse_({ status: "ok", items: items, sheetUrl: sheetUrl });
}

// Uses the free dictionaryapi.dev service — no API key needed.
// Only works well for single words; multi-word phrases usually won't
// have an entry, in which case we return an empty, non-failed list and
// the caller falls back to a plain whole-phrase translation.
// Returns up to MAX_MEANINGS distinct {pos, definition} senses, pulled
// across the word's different parts of speech/meanings so that e.g.
// "bank" (n. financial institution) and "bank" (v. to tilt an aircraft)
// both have a chance to show up instead of only ever the first sense.
//
// `failed: true` means the lookup itself broke (network error, non-404
// error status, unparseable response) — distinct from `meanings: []`
// with `failed: false`, which means the API was reached fine and the
// word just has no entry (or wasn't a single word to begin with).
function getMeanings_(text) {
  if (!text || text.trim().split(/\s+/).length > 1) {
    return { meanings: [], failed: false };
  }
  try {
    const url = "https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeURIComponent(text.trim());
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    const code = res.getResponseCode();
    if (code === 404) {
      return { meanings: [], failed: false }; // word genuinely not in the dictionary
    }
    if (code !== 200) {
      return { meanings: [], failed: true };
    }

    const json = JSON.parse(res.getContentText());
    const meaningsRaw = (json[0] && json[0].meanings) || [];

    const results = [];
    for (const meaning of meaningsRaw) {
      const pos = meaning.partOfSpeech;
      for (const def of meaning.definitions || []) {
        if (!def.definition) continue;
        results.push({ pos: pos, definition: def.definition });
        if (results.length >= MAX_MEANINGS) return { meanings: results, failed: false };
      }
    }
    return { meanings: results, failed: false };
  } catch (err) {
    return { meanings: [], failed: true };
  }
}

// Uses Apps Script's built-in LanguageApp service — free, no API key needed.
function translateToChinese_(text) {
  if (!text) return "";
  try {
    return LanguageApp.translate(text, "en", "zh-CN");
  } catch (err) {
    return "(translation failed)";
  }
}

function doGet(e) {
  return jsonResponse_({
    status: "VocabCatcher endpoint is live. Use POST to add words.",
    version: SCRIPT_VERSION
  });
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

// Optional: run manually once from the Apps Script editor to pre-create
// the sheet and headers before your first extension save.
function setup() {
  getSheet_();
}

// Run manually once from the Apps Script editor (select this function in
// the toolbar dropdown, then Run) to clean up rows left behind by a past
// bug: blank rows (empty Word/Phrase, e.g. from an older deployment that
// didn't recognize a request type and fell through to the save path) and
// duplicate words (keeping only the most recent occurrence of each).
// Safe to run any time — does nothing if the sheet is already clean.
function cleanupSheet() {
  const sheet = getSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return;

  const values = sheet.getRange(2, 2, lastRow - 1, 1).getValues();
  const seen = new Set();
  for (let i = values.length - 1; i >= 0; i--) {
    const word = (values[i][0] || "").toString().trim();
    const key = word.toLowerCase();
    if (!word || seen.has(key)) {
      sheet.deleteRow(i + 2); // +2: values[] is 0-based, sheet data starts at row 2
    } else {
      seen.add(key);
    }
  }
}
