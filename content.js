// VocabCatcher content script
// Shows a small floating toolbar (Save + Translate) when the user selects
// text on any page.

const LOG_KEY = "vocabcatcher_log";

let floatingToolbar = null;
let lastSelectionText = "";
let lastContextSentence = "";

function removeToolbar() {
  if (floatingToolbar) {
    floatingToolbar.remove();
    floatingToolbar = null;
  }
}

// Positions an already-appended `toolbar` (needs to be in the DOM first
// so it has a real width/height) below `rect` (the selection/highlight
// it belongs to), then clamps it to the viewport — a selection near the
// right edge of the window previously left the fixed-width preview box
// running off-screen, and one near the bottom could do the same
// downward, so shift left / flip above when there isn't room.
function positionToolbarNear(toolbar, rect, gap) {
  const margin = 8;
  const toolbarRect = toolbar.getBoundingClientRect();

  let left = rect.left;
  const overflowRight =
    left + toolbarRect.width - (window.innerWidth - margin);
  if (overflowRight > 0) left -= overflowRight;
  if (left < margin) left = margin;

  let top = rect.bottom + gap;
  const overflowBottom =
    top + toolbarRect.height - (window.innerHeight - margin);
  if (overflowBottom > 0) {
    const above = rect.top - gap - toolbarRect.height;
    top = above >= margin ? above : top - overflowBottom;
  }

  toolbar.style.left = `${window.scrollX + left}px`;
  toolbar.style.top = `${window.scrollY + top}px`;
}

// currentPlayBtn/setPlayingState/speakEnglish live in common.js, shared
// with popup.js and sidepanel.js.

// Reloading/updating the extension orphans any content script already
// injected into open tabs — chrome.runtime becomes undefined there, so
// any sendMessage call on those stale tabs throws. Guard against that
// instead of letting it surface as an uncaught error.
function isExtensionContextValid() {
  return (
    typeof chrome !== "undefined" && !!chrome.runtime && !!chrome.runtime.id
  );
}

// parseNumberedList/buildCombinedEntries/FAILED_DEFINITION_MARKER live in
// common.js — same combined English-definition + Chinese-translation
// per-sense entries the sidepanel's word card renders, so the on-page
// preview shows exactly the same content instead of picking just one
// language. Falls back to whichever single language is available (e.g.
// the not-yet-saved translate preview, which only ever has a translation).
function buildPreviewEntries(definition, translation) {
  let entries = buildCombinedEntries({ definition, translation });
  if (entries.length === 0) entries = parseNumberedList(translation || "");
  if (entries.length === 0) {
    entries = parseNumberedList(
      definition && definition !== FAILED_DEFINITION_MARKER ? definition : "",
    );
  }
  if (entries.length === 0) {
    const text =
      translation ||
      (definition && definition !== FAILED_DEFINITION_MARKER ? definition : "");
    if (text) entries = [{ num: "", pos: "", text }];
  }
  return entries;
}

// Shared by the preview card and the selection toolbar's options row —
// a round button that speaks `word` aloud, toggling to a pause icon (and
// back) while it's actually playing.
function createPlayButton(word) {
  const playBtn = document.createElement("button");
  playBtn.className = "vocabcatcher-play-btn";
  playBtn.title = "Play pronunciation";
  playBtn.innerHTML = '<span class="vocabcatcher-play-icon"></span>';
  playBtn.addEventListener("click", (evt) => {
    evt.preventDefault();
    evt.stopPropagation();
    if (playBtn.classList.contains("is-playing")) {
      window.speechSynthesis.cancel();
      setPlayingState(playBtn, false);
      if (currentPlayBtn === playBtn) currentPlayBtn = null;
      return;
    }
    speakEnglish(word, playBtn);
  });
  return playBtn;
}

// Builds the shared preview-card header (term + play button + optional
// add button / "⋮" options menu) inside `previewBox` and returns the
// empty body element for the caller to fill with a loading message or
// the parsed definition list.
function renderPreviewCard(previewBox, word, { addBtn, menu } = {}) {
  previewBox.innerHTML = "";

  const header = document.createElement("div");
  header.className = "vocabcatcher-preview-header";

  // Word + play button + part-of-speech all live in one left-aligned
  // group, same as the side panel's term row — pos starts empty and gets
  // filled in once the definition lookup resolves (setPreviewBodyEntries/
  // renderWordCardBody). addBtn/menu ("⋮") stay on the right, unmoved.
  const left = document.createElement("div");
  left.className = "vocabcatcher-preview-left";

  const termEl = document.createElement("span");
  termEl.className = "vocabcatcher-preview-term";
  termEl.textContent = word;

  const playBtn = createPlayButton(word);

  const posEl = document.createElement("span");
  posEl.className = "vocabcatcher-preview-pos";

  left.appendChild(termEl);
  left.appendChild(playBtn);
  left.appendChild(posEl);

  const actions = document.createElement("div");
  actions.className = "vocabcatcher-preview-actions";

  if (addBtn) actions.appendChild(addBtn);
  if (menu) actions.appendChild(menu);

  header.appendChild(left);
  header.appendChild(actions);

  const body = document.createElement("div");
  body.className = "vocabcatcher-preview-body";

  previewBox.appendChild(header);
  previewBox.appendChild(body);
  return { body, posEl };
}

function setPreviewBodyText(body, text, posEl) {
  if (posEl) posEl.textContent = "";
  body.innerHTML = "";
  const line = document.createElement("div");
  line.className = "vocabcatcher-def-plain";
  line.textContent = text;
  body.appendChild(line);
}

// Renders the parsed definition/translation as a numbered list (1, 2, 3
// stacked top-to-bottom, not run together) when senses are numbered, or
// as a single plain line otherwise (e.g. loading/error text, or a
// not-yet-saved phrase with only a whole-string translation).
function setPreviewBodyEntries(body, definition, translation, posEl) {
  body.innerHTML = "";
  const entries = buildPreviewEntries(definition, translation);
  if (posEl) posEl.textContent = entries.map((e) => e.pos).find(Boolean) || "";
  if (entries.length === 0) return;

  if (!entries.some((e) => e.num)) {
    entries.forEach((entry) => {
      const line = document.createElement("div");
      line.className = "vocabcatcher-def-plain";
      line.textContent = entry.text;
      body.appendChild(line);
    });
    return;
  }

  const list = document.createElement("ol");
  list.className = "vocabcatcher-def-list";
  entries.forEach((entry) => {
    const item = document.createElement("li");
    if (entry.num) {
      const numEl = document.createElement("span");
      numEl.className = "vocabcatcher-def-num";
      numEl.textContent = `${entry.num}.`;
      item.appendChild(numEl);
    }
    const textEl = document.createElement("span");
    textEl.className = "vocabcatcher-def-text";
    textEl.textContent = entry.text;
    item.appendChild(textEl);
    list.appendChild(item);
  });
  body.appendChild(list);
}

// Small "0.4s · MyMemory"-style credit line appended below a freshly
// completed (not cached/pre-saved) translate lookup, so it's visible how
// long the lookup actually took and which provider produced it — handy
// for judging whether a slow/misbehaving provider is worth switching away
// from in Settings.
function appendTranslateMeta(body, elapsedMs, provider) {
  if (!provider) return;
  const meta = document.createElement("div");
  meta.className = "vocabcatcher-translate-meta";
  const seconds = (elapsedMs / 1000).toFixed(elapsedMs < 10000 ? 1 : 0);
  meta.textContent = `${seconds}s · ${provider}`;
  body.appendChild(meta);
}

// Renders an already-saved word's full card content — the same combined
// definition/translation entries (collapsed behind a "+N more senses"
// toggle past SENSE_COLLAPSE_THRESHOLD), note, and example sentence as
// the side panel's word card, using the identical common.js helpers, so
// the on-page preview and the side panel never show different content
// for the same saved word.
function renderWordCardBody(body, item, posEl) {
  body.innerHTML = "";

  const entries = buildCombinedEntries(item);
  if (posEl) posEl.textContent = entries.map((e) => e.pos).find(Boolean) || "";

  let hasTrailingContent = false;

  if (entries.length > 0) {
    const defList = document.createElement("ol");
    defList.className = "vocabcatcher-def-list";

    const fillDefList = (list) => {
      defList.innerHTML = "";
      list.forEach((entry) => {
        const li = document.createElement("li");
        if (entry.num) {
          const numEl = document.createElement("span");
          numEl.className = "vocabcatcher-def-num";
          numEl.textContent = `${entry.num}.`;
          li.appendChild(numEl);
        }
        const textEl = document.createElement("span");
        textEl.className = "vocabcatcher-def-text";
        textEl.textContent = entry.text;
        li.appendChild(textEl);
        defList.appendChild(li);
      });
    };

    const collapsible = entries.length > SENSE_COLLAPSE_THRESHOLD;
    fillDefList(collapsible ? entries.slice(0, 1) : entries);
    body.appendChild(defList);

    if (collapsible) {
      let expanded = false;
      const moreLink = document.createElement("button");
      moreLink.className = "vocabcatcher-more-senses-link";
      moreLink.textContent = `+${entries.length - 1} more senses`;
      moreLink.addEventListener("click", (evt) => {
        evt.preventDefault();
        evt.stopPropagation();
        expanded = !expanded;
        fillDefList(expanded ? entries : entries.slice(0, 1));
        moreLink.textContent = expanded
          ? "Show less"
          : `+${entries.length - 1} more senses`;
      });
      body.appendChild(moreLink);
    }
    hasTrailingContent = true;
  } else {
    const text = pickSubtitle(item);
    if (text) {
      const plain = document.createElement("div");
      plain.className = "vocabcatcher-def-plain";
      plain.textContent = text;
      body.appendChild(plain);
      hasTrailingContent = true;
    }
  }

  const hasNote = !!(item.note && item.note.trim());
  const hasContext =
    item.context &&
    item.context.trim() &&
    item.context.trim().toLowerCase() !==
      (item.word || "").trim().toLowerCase();

  if (hasTrailingContent && (hasNote || hasContext)) {
    const divider = document.createElement("div");
    divider.className = "vocabcatcher-divider";
    body.appendChild(divider);
  }

  if (hasNote) {
    const noteDisplay = document.createElement("div");
    noteDisplay.className = "vocabcatcher-note-display";
    const noteLabel = document.createElement("span");
    noteLabel.className = "vocabcatcher-note-label";
    noteLabel.textContent = "note";
    const noteText = document.createElement("span");
    noteText.className = "vocabcatcher-note-text";
    noteText.textContent = item.note;
    noteDisplay.appendChild(noteLabel);
    noteDisplay.appendChild(noteText);
    body.appendChild(noteDisplay);
  }

  if (hasContext) {
    const contextEl = document.createElement("div");
    contextEl.className = "vocabcatcher-context";
    contextEl.appendChild(highlightContext(item.context, item.word));
    body.appendChild(contextEl);
  }
}

// Asks the Apps Script backend to translate — same dictionary lookup +
// translateToChinese_ used when a word is actually saved, so a not-yet-
// saved word's preview matches what would end up in the sheet instead of
// showing only a bare translation. Routed through the background service
// worker so it isn't blocked by a page's CSP. Returns
// { translation, definition, failed } — failed distinguishes "the service
// errored" from "it responded but found nothing".
async function fetchTranslationPreview(text) {
  if (!isExtensionContextValid())
    return { translation: "", definition: "", failed: true };
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "FETCH_TRANSLATION", text }, (res) => {
      resolve(res || { translation: "", definition: "", failed: true });
    });
  });
}

// Shared by both the selection toolbar and the highlight-word menu: wires
// up a "Translate" button to swap the options row for a preview box with
// the Chinese translation and a pronunciation button. `getWord` is a
// thunk so the caller can supply the right text lazily (selection text vs.
// a clicked highlight's word). `onSave`, if given, adds an "+ Add" button
// to the preview so a not-yet-saved word can be saved right from the
// translation view instead of having to close it and start over.
function setupTranslateButton(
  translateBtn,
  optionsRow,
  previewBox,
  getWord,
  onSave,
  rect,
) {
  translateBtn.addEventListener("click", async (evt) => {
    evt.preventDefault();
    evt.stopPropagation();

    optionsRow.style.display = "none";
    previewBox.style.display = "block";
    // Swapping in the wider preview box can push it past the viewport
    // edge that the narrower options row fit inside — reposition now
    // that the toolbar has its new (bigger) size.
    if (rect) positionToolbarNear(floatingToolbar, rect, 8);

    const word = getWord();

    let addBtn = null;
    if (onSave) {
      addBtn = document.createElement("button");
      addBtn.className =
        "vocabcatcher-btn vocabcatcher-save-btn vocabcatcher-preview-add-btn";
      addBtn.textContent = "+ Add";
      addBtn.addEventListener("click", (evtAdd) => {
        evtAdd.preventDefault();
        evtAdd.stopPropagation();
        onSave(addBtn);
      });
    }

    const { body, posEl } = renderPreviewCard(previewBox, word, { addBtn });
    setPreviewBodyText(body, "Translating…", posEl);

    const startedAt = performance.now();
    const result = await fetchTranslationPreview(word);
    const elapsedMs = performance.now() - startedAt;
    if (result.translation || result.definition) {
      setPreviewBodyEntries(
        body,
        result.definition || "",
        result.translation || "",
        posEl,
      );
      appendTranslateMeta(body, elapsedMs, result.provider);
    } else {
      setPreviewBodyText(
        body,
        result.failed
          ? "(translation service unreachable — try again)"
          : "(no translation found)",
        posEl,
      );
    }
    if (rect) positionToolbarNear(floatingToolbar, rect, 8);
  });
}

// ---------------------------------------------------------------------
// Highlighting words already saved to the sheet, with a click-to-manage
// (Delete / Translate) menu.
// ---------------------------------------------------------------------

let savedWordsSet = new Set();
// lowercased word -> { translation, definition, note, context } already
// stored in the sheet, kept alongside savedWordsSet so the highlight-word
// menu can show the exact same content instead of running a fresh (and
// potentially different) lookup for something that's already saved.
let savedWordsData = new Map();
let highlightRegex = null;

const HIGHLIGHT_SKIP_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEXTAREA",
  "INPUT",
  "SELECT",
  "OPTION",
]);

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildHighlightRegex(words) {
  const escaped = Array.from(words)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);
  if (escaped.length === 0) return null;
  return new RegExp(`\\b(${escaped.join("|")})\\b`, "gi");
}

// Walks up from `node` to decide whether it (or any ancestor) is one we
// should never touch — form controls, script/style content, already
// highlighted text, or our own floating toolbar.
function shouldSkipNode(node) {
  let el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  while (el) {
    if (HIGHLIGHT_SKIP_TAGS.has(el.tagName)) return true;
    if (el.isContentEditable) return true;
    if (
      el.classList &&
      (el.classList.contains("vocabcatcher-highlight") ||
        el.classList.contains("vocabcatcher-toolbar"))
    ) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

function highlightTextNode(textNode, regex) {
  const text = textNode.nodeValue;
  regex.lastIndex = 0;
  if (!regex.test(text)) return;
  regex.lastIndex = 0;

  const frag = document.createDocumentFragment();
  let lastIndex = 0;
  let match;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      frag.appendChild(
        document.createTextNode(text.slice(lastIndex, match.index)),
      );
    }
    const mark = document.createElement("mark");
    mark.className = "vocabcatcher-highlight";
    mark.dataset.vocabWord = match[0];
    mark.textContent = match[0];
    frag.appendChild(mark);
    lastIndex = match.index + match[0].length;
    if (match[0].length === 0) regex.lastIndex++; // guard against zero-width matches
  }
  if (lastIndex < text.length) {
    frag.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
  if (!textNode.parentNode) return; // node may have been detached mid-walk
  textNode.parentNode.replaceChild(frag, textNode);
}

function highlightSavedWordsIn(root, regex) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim())
        return NodeFilter.FILTER_REJECT;
      if (shouldSkipNode(node)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes = [];
  let n;
  while ((n = walker.nextNode())) nodes.push(n);
  nodes.forEach((node) => highlightTextNode(node, regex));
}

// Un-highlights every mark for a given word on the current page (used
// right after a delete, and when another tab/the popup deletes the same
// word while this page is open).
function unwrapHighlightsForWord(word) {
  const target = (word || "").trim().toLowerCase();
  if (!target) return;
  document.querySelectorAll(".vocabcatcher-highlight").forEach((mark) => {
    if ((mark.dataset.vocabWord || "").trim().toLowerCase() === target) {
      const parent = mark.parentNode;
      if (!parent) return;
      parent.replaceChild(document.createTextNode(mark.textContent), mark);
      parent.normalize();
    }
  });
  savedWordsSet.delete(target);
  savedWordsData.delete(target);
  highlightRegex = buildHighlightRegex(savedWordsSet);
}

function buildSavedWordsData(items) {
  const map = new Map();
  items.forEach((i) => {
    const w = (i.word || "").trim().toLowerCase();
    if (!w) return;
    map.set(w, {
      translation: i.translation || "",
      definition: i.definition || "",
      note: i.note || "",
      context: i.context || "",
    });
  });
  return map;
}

function refreshSavedWords(onDone) {
  if (!isExtensionContextValid()) return;
  chrome.runtime.sendMessage({ type: "GET_RECENT" }, (res) => {
    const items = (res && res.items) || [];
    savedWordsSet = new Set(
      items.map((i) => (i.word || "").trim().toLowerCase()).filter(Boolean),
    );
    savedWordsData = buildSavedWordsData(items);
    highlightRegex = buildHighlightRegex(savedWordsSet);
    if (highlightRegex) highlightSavedWordsIn(document.body, highlightRegex);
    if (onDone) onDone();
  });
}

// Catches content added after the initial pass (infinite scroll, SPA
// navigation, etc). Only starts observing once the initial highlight
// pass has finished, so it doesn't re-process the mutations that pass
// itself just made.
let pendingHighlightNodes = [];
let highlightTimer = null;
const bodyObserver = new MutationObserver((mutations) => {
  if (!highlightRegex) return;
  mutations.forEach((m) => {
    m.addedNodes.forEach((node) => pendingHighlightNodes.push(node));
  });
  if (pendingHighlightNodes.length === 0) return;

  clearTimeout(highlightTimer);
  highlightTimer = setTimeout(() => {
    const nodes = pendingHighlightNodes;
    pendingHighlightNodes = [];
    nodes.forEach((node) => {
      if (!node.isConnected || !highlightRegex) return;
      if (shouldSkipNode(node)) return;
      if (node.nodeType === Node.TEXT_NODE) {
        highlightTextNode(node, highlightRegex);
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        highlightSavedWordsIn(node, highlightRegex);
      }
    });
  }, 400);
});

// Reconciles the local cache against the sheet once per page load, so a
// row deleted/added directly in Google Sheets (or from another
// device/profile) doesn't leave this page's highlighting out of sync
// with what's actually saved. Not kept continuously in sync — just this
// one pass — per the user's ask.
function runInitialHighlight() {
  if (!isExtensionContextValid()) return;
  chrome.runtime.sendMessage({ type: "SYNC_WITH_SHEET" }, () => {
    refreshSavedWords(() => {
      bodyObserver.observe(document.body, { childList: true, subtree: true });
    });
  });
}

if (
  document.readyState === "complete" ||
  document.readyState === "interactive"
) {
  runInitialHighlight();
} else {
  document.addEventListener("DOMContentLoaded", runInitialHighlight);
}

// Lets the popup/side panel ask "which of your saved words are actually
// on this page" for the "on this page" stat/filter, without re-scanning
// the page itself — reuses whatever highlightSavedWordsIn() already
// found rather than duplicating that regex walk.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "GET_MATCHED_WORDS") {
    const words = Array.from(
      document.querySelectorAll(".vocabcatcher-highlight"),
    )
      .map((el) => (el.dataset.vocabWord || "").trim().toLowerCase())
      .filter(Boolean);
    sendResponse({ words: Array.from(new Set(words)) });
  }
});

// Keeps highlighting in sync when a word is saved/deleted elsewhere
// (the popup, another tab, or the background queue retrying) while this
// page stays open.
if (
  typeof chrome !== "undefined" &&
  chrome.storage &&
  chrome.storage.onChanged
) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[LOG_KEY]) return;

    const oldItems = changes[LOG_KEY].oldValue || [];
    const newItems = changes[LOG_KEY].newValue || [];
    const oldWords = new Set(
      oldItems.map((i) => (i.word || "").trim().toLowerCase()).filter(Boolean),
    );
    const newWords = new Set(
      newItems.map((i) => (i.word || "").trim().toLowerCase()).filter(Boolean),
    );

    oldWords.forEach((w) => {
      if (!newWords.has(w)) unwrapHighlightsForWord(w);
    });

    const hasNewWord = Array.from(newWords).some((w) => !oldWords.has(w));

    savedWordsSet = newWords;
    savedWordsData = buildSavedWordsData(newItems);
    highlightRegex = buildHighlightRegex(savedWordsSet);
    if (hasNewWord && highlightRegex) {
      highlightSavedWordsIn(document.body, highlightRegex);
    }
  });
}

// Clicking a highlighted word shows a small Delete/Translate menu,
// reusing the same floating-toolbar UI as the selection toolbar.
document.addEventListener("click", (e) => {
  const mark = e.target.closest && e.target.closest(".vocabcatcher-highlight");
  if (!mark) return;
  e.preventDefault();
  e.stopPropagation();
  showHighlightMenu(mark);
});

// Replaces the preview body with a note editor pre-filled with whatever
// note is already cached for `word` (blank if none) — always "edit", per
// the user's ask, never a one-shot "add" that can't show what's there.
// Closes the whole toolbar on save, same as Delete does; the cached
// note itself is refreshed via the storage.onChanged listener once
// background.js's SET_NOTE write lands.
function showNoteEditor(body, word) {
  body.innerHTML = "";
  const cached = savedWordsData.get(word.trim().toLowerCase());

  const textarea = document.createElement("textarea");
  textarea.className = "vocabcatcher-note-textarea";
  textarea.placeholder = "Add a note…";
  textarea.value = (cached && cached.note) || "";

  const actionsRow = document.createElement("div");
  actionsRow.className = "vocabcatcher-note-actions";

  const saveBtn = document.createElement("button");
  saveBtn.className = "vocabcatcher-btn vocabcatcher-note-save-btn";
  saveBtn.textContent = "Save";
  saveBtn.addEventListener("click", (evt) => {
    evt.preventDefault();
    evt.stopPropagation();

    if (!isExtensionContextValid()) {
      saveBtn.textContent = "Refresh page to save";
      return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = "Saving…";
    const note = textarea.value.trim();
    chrome.runtime.sendMessage(
      { type: "SET_NOTE", payload: { word, note } },
      () => {
        removeToolbar();
      },
    );
  });

  actionsRow.appendChild(saveBtn);
  body.appendChild(textarea);
  body.appendChild(actionsRow);
  textarea.focus();
}

// For a word already saved to the sheet, there's no point asking the
// user to click "Translate" first — they clearly want to see the
// translation, so this shows the play button + translated result
// immediately, reusing the same preview-box styling as the selection
// toolbar's Translate button. The "⋮" menu offers Delete and Edit note.
function showHighlightMenu(mark) {
  removeToolbar();

  const word = mark.dataset.vocabWord || mark.textContent;
  const rect = mark.getBoundingClientRect();

  floatingToolbar = document.createElement("div");
  floatingToolbar.className = "vocabcatcher-toolbar";

  const previewBox = document.createElement("div");
  previewBox.className = "vocabcatcher-preview";
  previewBox.style.display = "block";

  const menuWrap = document.createElement("div");
  menuWrap.className = "vocabcatcher-menu-wrap";

  const menuBtn = document.createElement("button");
  menuBtn.className = "vocabcatcher-preview-menu-btn";
  menuBtn.title = "More options";
  menuBtn.textContent = "⋮";

  const menu = document.createElement("div");
  menu.className = "vocabcatcher-menu";
  menu.style.display = "none";

  const editNoteItem = document.createElement("button");
  editNoteItem.className = "vocabcatcher-menu-item";
  editNoteItem.textContent = "Edit note";

  const deleteItem = document.createElement("button");
  deleteItem.className = "vocabcatcher-menu-item vocabcatcher-menu-item-danger";
  deleteItem.textContent = "Delete";

  menuBtn.addEventListener("click", (evt) => {
    evt.preventDefault();
    evt.stopPropagation();
    menu.style.display = menu.style.display === "none" ? "block" : "none";
  });

  editNoteItem.addEventListener("click", (evt) => {
    evt.preventDefault();
    evt.stopPropagation();
    menu.style.display = "none";
    showNoteEditor(body, word);
  });

  deleteItem.addEventListener("click", (evt) => {
    evt.preventDefault();
    evt.stopPropagation();

    if (!isExtensionContextValid()) {
      deleteItem.textContent = "Refresh page to delete";
      setTimeout(removeToolbar, 1200);
      return;
    }

    deleteItem.disabled = true;
    deleteItem.textContent = "Deleting…";
    chrome.runtime.sendMessage(
      { type: "DELETE_WORD", payload: { word } },
      () => {
        unwrapHighlightsForWord(word);
        removeToolbar();
      },
    );
  });

  menu.appendChild(editNoteItem);
  menu.appendChild(deleteItem);
  menuWrap.appendChild(menuBtn);
  menuWrap.appendChild(menu);

  const { body, posEl } = renderPreviewCard(previewBox, word, {
    menu: menuWrap,
  });
  setPreviewBodyText(body, "Translating…", posEl);

  floatingToolbar.appendChild(previewBox);
  document.body.appendChild(floatingToolbar);
  positionToolbarNear(floatingToolbar, rect, 8);

  // This word is already saved — show the definition/translation/note/
  // context actually stored in the sheet (cached locally), same as the
  // side panel's word card, instead of running a fresh lookup which could
  // read differently (e.g. a word with multiple dictionary senses is
  // stored as a numbered list per sense, not a single plain translation)
  // and wouldn't have the note/context at all. Only fall back to a live
  // lookup if it's somehow not cached yet.
  const cached = savedWordsData.get(word.trim().toLowerCase());
  if (cached && cached.translation) {
    renderWordCardBody(body, { ...cached, word }, posEl);
  } else {
    const startedAt = performance.now();
    fetchTranslationPreview(word).then((result) => {
      const elapsedMs = performance.now() - startedAt;
      if (result.translation || result.definition) {
        renderWordCardBody(body, { ...result, word }, posEl);
        appendTranslateMeta(body, elapsedMs, result.provider);
      } else {
        setPreviewBodyText(
          body,
          result.failed
            ? "(translation service unreachable — try again)"
            : "(no translation found)",
          posEl,
        );
      }
    });
  }
}

// Saves the current selection (lastSelectionText/lastContextSentence),
// updating `button`'s label to reflect the result. Shared by the
// selection toolbar's "+ Save word" button and the translate preview's
// "+ Add" button, so saving works the same way from either spot.
function saveSelection(button, onDone) {
  if (!isExtensionContextValid()) {
    button.textContent = "Refresh page to save";
    button.classList.add("vocabcatcher-saved");
    if (onDone) onDone({ invalid: true });
    return;
  }

  chrome.runtime.sendMessage(
    {
      type: "SAVE_WORD",
      payload: {
        word: lastSelectionText,
        context: lastContextSentence,
        url: window.location.href,
        title: document.title,
      },
    },
    (res) => {
      button.textContent = res && res.duplicate ? "Already exists" : "Saved ✓";
      button.classList.add("vocabcatcher-saved");
      if (onDone) onDone(res);
    },
  );
}

// Only English selections should trigger the toolbar — a Chinese (or
// other CJK) selection has nothing for this extension to translate, so
// require at least one Latin letter and reject anything containing CJK
// characters.
function isEnglishSelection(text) {
  return /[a-zA-Z]/.test(text) && !/[一-鿿぀-ヿ가-힯]/.test(text);
}

document.addEventListener("mouseup", (e) => {
  // Ignore mouseups that originate from inside our own toolbar (e.g.
  // releasing a click on Save/Translate/Close) — otherwise this handler
  // would tear the toolbar down the instant a button is clicked.
  if (floatingToolbar && floatingToolbar.contains(e.target)) {
    return;
  }

  const selection = window.getSelection();
  const text = selection ? selection.toString().trim() : "";

  removeToolbar();

  if (!text || text.length < 1 || text.length > 200 || !isEnglishSelection(text)) {
    return;
  }

  lastSelectionText = text;
  lastContextSentence = getContextSentence(selection);

  const range = selection.getRangeAt(0);
  const rect = range.getBoundingClientRect();

  floatingToolbar = document.createElement("div");
  floatingToolbar.className = "vocabcatcher-toolbar";

  const optionsRow = document.createElement("div");
  optionsRow.className = "vocabcatcher-options-row";

  const saveBtn = document.createElement("button");
  saveBtn.className = "vocabcatcher-btn vocabcatcher-save-btn";
  saveBtn.textContent = "Add";

  const translateBtn = document.createElement("button");
  translateBtn.className = "vocabcatcher-btn vocabcatcher-translate-btn";
  translateBtn.textContent = "译 Translate";

  const playBtn = createPlayButton(text);

  const previewBox = document.createElement("div");
  previewBox.className = "vocabcatcher-preview";
  previewBox.style.display = "none";

  saveBtn.addEventListener("click", (evt) => {
    evt.preventDefault();
    evt.stopPropagation();
    saveSelection(saveBtn, (res) => {
      setTimeout(removeToolbar, res && res.invalid ? 1800 : 900);
    });
  });

  // Only offer "+ Add" inside the translate preview if this selection
  // isn't already a saved word — it already has a Delete option via the
  // highlight menu instead.
  const alreadySaved = savedWordsSet.has(text.toLowerCase());
  setupTranslateButton(
    translateBtn,
    optionsRow,
    previewBox,
    () => lastSelectionText,
    alreadySaved ? null : (addBtn) => saveSelection(addBtn),
    rect,
  );

  const translateGroup = document.createElement("div");
  translateGroup.className = "vocabcatcher-translate-group";
  translateGroup.appendChild(translateBtn);
  translateGroup.appendChild(playBtn);

  optionsRow.appendChild(saveBtn);
  optionsRow.appendChild(translateGroup);
  floatingToolbar.appendChild(optionsRow);
  floatingToolbar.appendChild(previewBox);

  document.body.appendChild(floatingToolbar);
  positionToolbarNear(floatingToolbar, rect, 8);
});

document.addEventListener("scroll", removeToolbar, true);

// Block-level tags we're willing to stop climbing at — reaching one of
// these usually means we've found a real paragraph/list item/etc. with
// full sentence text, rather than a small inline styling wrapper.
const CONTEXT_BLOCK_TAGS = new Set([
  "P",
  "LI",
  "TD",
  "TH",
  "BLOCKQUOTE",
  "FIGCAPTION",
  "DD",
  "DT",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "ARTICLE",
  "SECTION",
  "DIV",
  "BODY",
]);

function getContextSentence(selection) {
  try {
    const range = selection.getRangeAt(0);
    let container = range.commonAncestorContainer;
    if (container.nodeType !== Node.ELEMENT_NODE) {
      container = container.parentElement;
    }
    const selectedText = selection.toString().trim();
    if (!container || !selectedText) return selectedText;

    // Many modern pages wrap individual words/phrases in inline elements
    // (<span>, <a>, <b>, etc. — for styling, highlighting, or tracking)
    // that contain nothing but the selection itself. If we stopped there,
    // there'd be no surrounding sentence text to search through, so climb
    // up until we reach a block-level element or one that actually has
    // more text than just the selection.
    while (
      container &&
      container !== document.body &&
      !CONTEXT_BLOCK_TAGS.has(container.tagName) &&
      (container.innerText || container.textContent || "").trim().length <=
        selectedText.length + 5
    ) {
      container = container.parentElement;
    }
    if (!container) container = document.body;

    const fullText = container.innerText || container.textContent || "";
    if (!fullText) return selectedText;

    // BUG FIX: previously used fullText.indexOf(selectedText), which finds
    // the FIRST matching substring anywhere in the text — e.g. selecting
    // "exact" would incorrectly match inside an earlier "exactly". Instead,
    // compute the real character offset of the selection using the DOM
    // Range API, which reflects exactly where the user actually selected.
    let idx = -1;
    try {
      const preRange = document.createRange();
      preRange.selectNodeContents(container);
      preRange.setEnd(range.startContainer, range.startOffset);
      idx = preRange.toString().length;
    } catch (e) {
      idx = -1;
    }
    // Fallback if Range-based calc fails or looks wrong
    if (
      idx < 0 ||
      idx > fullText.length ||
      fullText.slice(idx, idx + selectedText.length) !== selectedText
    ) {
      idx = fullText.indexOf(selectedText);
    }
    if (idx === -1) return selectedText;

    const before = fullText.slice(0, idx);
    const after = fullText.slice(idx + selectedText.length);

    const sentenceStart = Math.max(
      before.lastIndexOf("."),
      before.lastIndexOf("!"),
      before.lastIndexOf("?"),
      before.lastIndexOf("\n"),
    );
    const afterMatch = after.search(/[.!?\n]/);
    const sentenceEnd = afterMatch === -1 ? after.length : afterMatch + 1;

    const sentence = (
      before.slice(sentenceStart + 1) +
      selectedText +
      after.slice(0, sentenceEnd)
    ).trim();

    if (sentence.length > 300) return selectedText;

    // Split by commas and keep only the clause containing the actual
    // selection (checked by position, same logic as above, applied
    // within the smaller sentence string this time).
    const sentenceIdx = sentence.indexOf(
      selectedText,
      Math.max(0, idx - (sentenceStart + 1)),
    );
    const clauses = [];
    let cursor = 0;
    sentence.split(",").forEach((raw) => {
      const start = cursor;
      const end = cursor + raw.length;
      clauses.push({ text: raw.trim(), start, end });
      cursor = end + 1; // +1 for the comma
    });

    const matching = clauses.find(
      (c) => sentenceIdx >= c.start && sentenceIdx < c.end,
    );
    return (matching && matching.text) || sentence;
  } catch (e) {
    return selection.toString().trim();
  }
}
