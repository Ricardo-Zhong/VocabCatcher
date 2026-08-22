// VocabCatcher background service worker
// Receives saved words, stores them locally, and pushes them to a
// Google Apps Script Web App endpoint that appends rows to a Google Sheet.

const QUEUE_KEY = "vocabcatcher_queue";
const DELETE_QUEUE_KEY = "vocabcatcher_delete_queue"; // words pending removal from the sheet
const NOTE_QUEUE_KEY = "vocabcatcher_note_queue"; // {word, note} edits pending delivery to the sheet
const LOG_KEY = "vocabcatcher_log"; // recent items for popup display, kept locally
const SHEET_URL_KEY = "vocabcatcher_sheet_url"; // cached spreadsheet URL, for the popup's "Open Google Sheet" link
const OPEN_MODE_KEY = "vocabcatcher_open_mode"; // "sidepanel" (default) | "popup" — which surface the toolbar icon opens

// Words currently mid-delete. flushQueue() checks this before sending a
// queued save — otherwise a save that was queued moments earlier (e.g.
// while offline) can slip through and resurrect the row in the sheet
// right after (or during) a delete for that same word, since the queue
// snapshot flushQueue reads at the top of its loop can't see a delete
// that happens concurrently.
const wordsPendingDeletion = new Set();

// --- Context menu: right-click "Save to VocabCatcher" ---
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "vocabcatcher-save-selection",
    title: 'Save "%s" to VocabCatcher',
    contexts: ["selection"]
  });
  applyOpenMode();
});
chrome.runtime.onStartup.addListener(applyOpenMode);

// Neither manifest declares a default_popup — instead this toggles the
// action between the two ways of opening its UI, based on the user's
// Settings choice:
//   - "popup": setPopup registers popup.html, so clicking the toolbar
//     icon always shows the compact popup.
//   - "sidepanel" (default): setPopup is cleared and
//     setPanelBehavior({openPanelOnActionClick:true}) makes that same
//     click open the side panel directly instead.
// Either way, the compact popup's own "Open side panel" button and the
// side panel's own Settings link stay independently reachable regardless
// of which mode is active.
//
// Setting a popup does NOT implicitly cancel openPanelOnActionClick —
// that's a separate flag Chrome keeps around, and once it's been set to
// true it keeps opening the side panel on icon click even with a popup
// registered (this is what made switching to "popup" mode silently not
// work). So the popup branch must explicitly flip it back to false, not
// just leave it as whatever it was before.
async function applyOpenMode() {
  const data = await chrome.storage.sync.get([OPEN_MODE_KEY]);
  const usePopup = data[OPEN_MODE_KEY] === "popup";
  if (usePopup) {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
    await chrome.action.setPopup({ popup: "popup.html" });
  } else {
    await chrome.action.setPopup({ popup: "" });
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "vocabcatcher-save-selection" && info.selectionText) {
    saveWord({
      word: info.selectionText,
      context: info.selectionText,
      url: tab ? tab.url : "",
      title: tab ? tab.title : ""
    });
  }
});

// --- Message listener from content script / popup ---
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "SAVE_WORD") {
    saveWord(message.payload).then((result) => sendResponse(result));
    return true; // async response
  } else if (message.type === "GET_RECENT") {
    chrome.storage.local.get([LOG_KEY], (data) => {
      sendResponse({ items: data[LOG_KEY] || [] });
    });
    return true; // async response
  } else if (message.type === "RETRY_SYNC") {
    flushQueue().then(() => sendResponse({ ok: true }));
    return true;
  } else if (message.type === "DELETE_WORD") {
    deleteWord(message.payload).then((result) => sendResponse(result));
    return true; // async response
  } else if (message.type === "SET_NOTE") {
    setNote(message.payload).then((result) => sendResponse(result));
    return true; // async response
  } else if (message.type === "SYNC_WITH_SHEET") {
    syncWithSheet().then((result) => sendResponse(result));
    return true; // async response
  } else if (message.type === "FETCH_TRANSLATION") {
    fetchTranslation(message.text).then((result) => sendResponse(result));
    return true; // async response
  } else if (message.type === "SET_OPEN_MODE") {
    chrome.storage.sync.set({ [OPEN_MODE_KEY]: message.mode }, () => {
      applyOpenMode()
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
    });
    return true; // async response
  }
});

// Routed through the same Apps Script endpoint (and its LanguageApp-based
// translateToChinese_) used when a word is actually saved — previously
// this called a different translation service (MyMemory), so a word's
// on-page preview could read differently from what ended up in the
// sheet. `failed: true` distinguishes "unreachable/not configured yet"
// from a genuinely empty translation.
async function fetchTranslation(text) {
  const settings = await chrome.storage.sync.get(["webAppUrl"]);
  const webAppUrl = settings.webAppUrl;
  if (!webAppUrl) return { translation: "", failed: true };

  try {
    const res = await fetch(webAppUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "translate", word: text })
    });
    if (!res.ok) return { translation: "", failed: true };
    const data = await res.json().catch(() => null);
    if (!data || data.status !== "ok") return { translation: "", failed: true };
    return { translation: data.translation || "", failed: false };
  } catch (e) {
    return { translation: "", failed: true };
  }
}

async function saveWord(payload) {
  const word = (payload.word || "").trim();

  // Kept locally (url/title) so the popup's recent list can still show
  // where a word came from, even though these are NOT sent to the sheet.
  // `definition` starts blank and gets filled in below once the sheet's
  // dictionary lookup responds — the popup shows this under each word
  // instead of the (often less useful) selection context.
  const localItem = {
    word: word,
    context: payload.context || word,
    definition: "",
    translation: "",
    note: "",
    url: payload.url || "",
    title: payload.title || "",
    savedAt: new Date().toISOString()
  };

  // What actually gets sent to Google Sheets — no URL/title, per user request.
  const syncItem = {
    word: word,
    context: payload.context || word,
    savedAt: localItem.savedAt
  };

  // The sheet (checked live by Code.gs) is the source of truth for
  // dedup — NOT anything cached locally. A local cache would go stale
  // the moment someone edits the sheet directly (e.g. clearing it), and
  // then incorrectly block re-saving words that no longer exist there.
  // So when we're online and configured, send immediately and ask the
  // sheet whether it's a duplicate, instead of queuing blind.
  const settings = await chrome.storage.sync.get(["webAppUrl"]);
  const webAppUrl = settings.webAppUrl;
  let duplicate = false;
  let delivered = false;

  if (webAppUrl) {
    try {
      const res = await fetch(webAppUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(syncItem)
      });
      if (res.ok) {
        delivered = true;
        const data = await res.json().catch(() => null);
        if (data && data.status === "duplicate-skipped") {
          duplicate = true;
        } else if (data) {
          localItem.definition = data.definition || "";
          localItem.translation = data.translation || "";
        }
      }
    } catch (e) {
      // offline or unreachable — fall through and queue for later retry
    }
  }

  if (duplicate) {
    return { ok: true, duplicate: true };
  }

  // Save to local recent-log (for popup display), capped at 200 items
  const localData = await chrome.storage.local.get([LOG_KEY]);
  const log = localData[LOG_KEY] || [];
  log.unshift(localItem);
  await chrome.storage.local.set({ [LOG_KEY]: log.slice(0, 200) });

  if (!delivered) {
    // Not configured yet, or the direct send above failed — queue it so
    // the retry alarm (or RETRY_SYNC) can pick it up later.
    const queueData = await chrome.storage.local.get([QUEUE_KEY]);
    const queue = queueData[QUEUE_KEY] || [];
    queue.push(syncItem);
    await chrome.storage.local.set({ [QUEUE_KEY]: queue });
    flushQueue();
  }

  // Badge feedback
  chrome.action.setBadgeText({ text: "✓" });
  chrome.action.setBadgeBackgroundColor({ color: "#1f9d55" });
  setTimeout(() => chrome.action.setBadgeText({ text: "" }), 1500);

  return { ok: true, duplicate: false };
}

async function flushQueue() {
  const settings = await chrome.storage.sync.get(["webAppUrl"]);
  const webAppUrl = settings.webAppUrl;
  if (!webAppUrl) return; // not configured yet, items stay queued locally

  const data = await chrome.storage.local.get([QUEUE_KEY]);
  let queue = data[QUEUE_KEY] || [];
  if (queue.length > 0) {
    const stillQueued = [];
    for (const item of queue) {
      const itemWord = (item.word || "").trim().toLowerCase();
      if (wordsPendingDeletion.has(itemWord)) {
        // A delete for this exact word is in flight right now — drop the
        // stale queued save instead of re-adding a row that's about to
        // be (or just was) removed.
        continue;
      }
      try {
        const res = await fetch(webAppUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify(item)
        });
        if (!res.ok) {
          stillQueued.push(item);
        }
      } catch (e) {
        stillQueued.push(item);
      }
    }
    await chrome.storage.local.set({ [QUEUE_KEY]: stillQueued });
  }

  const deleteData = await chrome.storage.local.get([DELETE_QUEUE_KEY]);
  let deleteQueue = deleteData[DELETE_QUEUE_KEY] || [];
  if (deleteQueue.length > 0) {
    const stillQueuedDeletes = [];
    for (const word of deleteQueue) {
      try {
        const res = await fetch(webAppUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({ action: "delete", word })
        });
        if (!res.ok) {
          stillQueuedDeletes.push(word);
        }
      } catch (e) {
        stillQueuedDeletes.push(word);
      }
    }
    await chrome.storage.local.set({ [DELETE_QUEUE_KEY]: stillQueuedDeletes });
  }

  const noteData = await chrome.storage.local.get([NOTE_QUEUE_KEY]);
  let noteQueue = noteData[NOTE_QUEUE_KEY] || [];
  if (noteQueue.length > 0) {
    const stillQueuedNotes = [];
    for (const entry of noteQueue) {
      try {
        const res = await fetch(webAppUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({ action: "note", word: entry.word, note: entry.note })
        });
        if (!res.ok) {
          stillQueuedNotes.push(entry);
        }
      } catch (e) {
        stillQueuedNotes.push(entry);
      }
    }
    await chrome.storage.local.set({ [NOTE_QUEUE_KEY]: stillQueuedNotes });
  }
}

// Removes a word both locally (recent log + any pending save queued for
// it) and from the sheet. If the sheet can't be reached right now, the
// word is queued so the retry alarm/RETRY_SYNC picks it up later — same
// pattern as saveWord's queueing, just for deletes.
async function deleteWord(payload) {
  const word = (payload.word || "").trim();
  const wordLower = word.toLowerCase();
  wordsPendingDeletion.add(wordLower);

  try {
    const localData = await chrome.storage.local.get([LOG_KEY]);
    const log = (localData[LOG_KEY] || []).filter(
      (item) => (item.word || "").trim().toLowerCase() !== wordLower
    );
    await chrome.storage.local.set({ [LOG_KEY]: log });

    const queueData = await chrome.storage.local.get([QUEUE_KEY]);
    const queue = (queueData[QUEUE_KEY] || []).filter(
      (item) => (item.word || "").trim().toLowerCase() !== wordLower
    );
    await chrome.storage.local.set({ [QUEUE_KEY]: queue });

    const settings = await chrome.storage.sync.get(["webAppUrl"]);
    const webAppUrl = settings.webAppUrl;
    let delivered = false;

    if (webAppUrl) {
      try {
        const res = await fetch(webAppUrl, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify({ action: "delete", word })
        });
        delivered = res.ok;
      } catch (e) {
        // offline or unreachable — fall through and queue for later retry
      }
    }

    if (!delivered) {
      const deleteData = await chrome.storage.local.get([DELETE_QUEUE_KEY]);
      const deleteQueue = deleteData[DELETE_QUEUE_KEY] || [];
      deleteQueue.push(word);
      await chrome.storage.local.set({ [DELETE_QUEUE_KEY]: deleteQueue });
    }

    return { ok: true, delivered };
  } finally {
    wordsPendingDeletion.delete(wordLower);
  }
}

// Updates a word's freeform note both locally and on the sheet. If the
// sheet can't be reached right now, queues the edit for the retry
// alarm/RETRY_SYNC — replacing any earlier queued edit for the same word
// rather than stacking them, since only the latest note matters.
async function setNote(payload) {
  const word = (payload.word || "").trim();
  const wordLower = word.toLowerCase();
  const note = (payload.note || "").trim();

  const localData = await chrome.storage.local.get([LOG_KEY]);
  const log = localData[LOG_KEY] || [];
  const item = log.find((i) => (i.word || "").trim().toLowerCase() === wordLower);
  if (item) {
    item.note = note;
    await chrome.storage.local.set({ [LOG_KEY]: log });
  }

  const settings = await chrome.storage.sync.get(["webAppUrl"]);
  const webAppUrl = settings.webAppUrl;
  let delivered = false;

  if (webAppUrl) {
    try {
      const res = await fetch(webAppUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "note", word, note })
      });
      delivered = res.ok;
    } catch (e) {
      // offline or unreachable — fall through and queue for later retry
    }
  }

  if (!delivered) {
    const noteData = await chrome.storage.local.get([NOTE_QUEUE_KEY]);
    const noteQueue = (noteData[NOTE_QUEUE_KEY] || []).filter(
      (entry) => (entry.word || "").trim().toLowerCase() !== wordLower
    );
    noteQueue.push({ word, note });
    await chrome.storage.local.set({ [NOTE_QUEUE_KEY]: noteQueue });
  }

  return { ok: true, delivered };
}

// Fetches the sheet's full current word list (source of truth). Returns
// null if not configured or unreachable, so callers can tell "nothing to
// sync against right now" apart from "the sheet is genuinely empty".
// Also caches the spreadsheet's own URL (SHEET_URL_KEY) as a side effect —
// the popup's "Open Google Sheet" link reads that instead of re-fetching,
// since the Web App URL itself doesn't reveal the spreadsheet's URL.
async function fetchSheetWords() {
  const settings = await chrome.storage.sync.get(["webAppUrl"]);
  const webAppUrl = settings.webAppUrl;
  if (!webAppUrl) return null;

  try {
    const res = await fetch(webAppUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "list" })
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || data.status !== "ok" || !Array.isArray(data.items)) return null;
    if (data.sheetUrl) await chrome.storage.local.set({ [SHEET_URL_KEY]: data.sheetUrl });
    return data.items;
  } catch (e) {
    return null;
  }
}

// Adds anything the sheet has that this device's local cache is missing
// (e.g. saved from another device/profile sharing the same sheet, or a
// row added directly in Google Sheets). Deliberately add-only: a word
// present locally but momentarily absent from the fetched sheet list is
// left alone rather than removed, because a bad/incomplete list response
// (stale deployment, transient error, wrong URL) is indistinguishable
// from a genuine deletion — and wiping the whole local cache on a false
// read is far worse than an occasional stale entry. Actual removals only
// ever happen through the explicit DELETE_WORD path.
async function syncWithSheet() {
  const sheetItems = await fetchSheetWords();
  if (sheetItems === null) return { ok: false };

  const sheetByWord = new Map(sheetItems.map((item) => [item.word.toLowerCase(), item]));

  const localData = await chrome.storage.local.get([LOG_KEY]);
  const existingLog = localData[LOG_KEY] || [];
  const existingWords = new Set(existingLog.map((item) => (item.word || "").trim().toLowerCase()));

  // Backfill a definition/translation/note for local items missing one —
  // e.g. saved while offline (definition/translation), or a note added
  // directly in the sheet, or from another device sharing it. Only fills
  // in blanks, never overwrites an existing local value — a note that's
  // already set locally might just be waiting in NOTE_QUEUE_KEY to reach
  // the sheet, and this shouldn't stomp it with stale sheet data.
  existingLog.forEach((item) => {
    const sheetItem = sheetByWord.get((item.word || "").trim().toLowerCase());
    if (!sheetItem) return;
    if (!item.definition && sheetItem.definition) item.definition = sheetItem.definition;
    if (!item.translation && sheetItem.translation) item.translation = sheetItem.translation;
    if (!item.note && sheetItem.note) item.note = sheetItem.note;
  });

  const merged = existingLog.slice();
  sheetItems.forEach((item) => {
    const w = item.word.toLowerCase();
    if (!existingWords.has(w)) {
      merged.unshift({
        word: item.word,
        context: item.context || item.word,
        definition: item.definition || "",
        translation: item.translation || "",
        note: item.note || "",
        url: "",
        title: "",
        savedAt: item.savedAt || new Date().toISOString()
      });
      existingWords.add(w);
    }
  });

  await chrome.storage.local.set({ [LOG_KEY]: merged.slice(0, 200) });
  return { ok: true };
}

// Retry queue every 60 seconds in case of earlier network/config issues
chrome.alarms.create("vocabcatcher-flush", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "vocabcatcher-flush") {
    flushQueue();
  }
});
