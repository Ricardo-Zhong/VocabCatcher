const wordCountEl = document.getElementById("word-count");
const weekCountEl = document.getElementById("week-count");
const statusPill = document.getElementById("status-pill");
const statusPillText = document.getElementById("status-pill-text");
const retryBtn = document.getElementById("retry-btn");
const urlInput = document.getElementById("webapp-url");
const saveUrlBtn = document.getElementById("save-url-btn");
const setupSection = document.getElementById("setup-section");
const setupStatus = document.getElementById("setup-status");
const modeToggle = document.getElementById("open-mode-toggle");
const modeLabelSidepanel = document.getElementById("open-mode-label-sidepanel");
const modeLabelPopup = document.getElementById("open-mode-label-popup");
const openModeHint = document.getElementById("open-mode-hint");
const manualInput = document.getElementById("manual-word");
const addBtn = document.getElementById("add-btn");
const searchInput = document.getElementById("search-input");
const searchCount = document.getElementById("search-count");
const filterChips = document.querySelectorAll(".filter-chip");
const filterPageCount = document.getElementById("filter-page-count");
const listHeaderLabel = document.getElementById("list-header-label");
const wordList = document.getElementById("word-list");
const sheetLink = document.getElementById("sheet-link");
const settingsLink = document.getElementById("settings-link");

let allItems = [];
let pendingWordSet = new Set();
// null = couldn't check this page (no content script, chrome:// page, …);
// otherwise the lowercased words this page's content script actually
// found and highlighted.
let matchedPageWords = null;
let activeFilter = "all";

const LIST_HEADER_LABELS = {
  all: "RECENT SAVES",
  page: "ON THIS PAGE",
  unsynced: "UNSYNCED",
  noted: "NOTED"
};

function refreshStatusPill() {
  chrome.storage.sync.get(["webAppUrl"], (settings) => {
    chrome.storage.local.get(
      ["vocabcatcher_queue", "vocabcatcher_delete_queue", "vocabcatcher_note_queue"],
      (data) => {
        const pending =
          (data.vocabcatcher_queue || []).length +
          (data.vocabcatcher_delete_queue || []).length +
          (data.vocabcatcher_note_queue || []).length;
        pendingWordSet = new Set(
          (data.vocabcatcher_queue || []).map((i) => (i.word || "").trim().toLowerCase()).filter(Boolean)
        );
        if (!settings.webAppUrl) {
          statusPill.className = "status-pill";
          statusPillText.textContent = "not configured";
        } else if (pending > 0) {
          statusPill.className = "status-pill pending";
          statusPillText.textContent = `${pending} pending`;
        } else {
          statusPill.className = "status-pill connected";
          statusPillText.textContent = "synced";
        }
        render();
      }
    );
  });
}

function loadRecent() {
  chrome.runtime.sendMessage({ type: "GET_RECENT" }, (res) => {
    allItems = (res && res.items) || [];
    wordCountEl.textContent = allItems.length ? `${allItems.length} words` : "";
    weekCountEl.textContent = allItems.length ? `${countThisWeek(allItems)} this week` : "";
    refreshStatusPill();
  });
}

// Refreshes the "This page" filter chip's count/availability against the
// active tab. Per product decision, an unreachable page (chrome://, no
// content script, etc.) disables the chip outright rather than showing a
// misleading "0" — falling back to "All" if it was the active filter.
function refreshPageMatch() {
  getMatchedWordsOnActiveTab().then((words) => {
    matchedPageWords = words;
    const pageChip = document.querySelector('.filter-chip[data-filter="page"]');
    if (matchedPageWords === null) {
      pageChip.disabled = true;
      pageChip.title = "Can't check this page";
      filterPageCount.textContent = "";
      if (activeFilter === "page") {
        activeFilter = "all";
        filterChips.forEach((c) => c.classList.toggle("active", c.dataset.filter === "all"));
      }
    } else {
      pageChip.disabled = false;
      pageChip.title = "";
      filterPageCount.textContent = ` · ${matchedPageWords.length}`;
    }
    render();
  });
}

function applyFilters() {
  const query = searchInput.value.trim().toLowerCase();
  let items = allItems;

  if (activeFilter === "page" && matchedPageWords) {
    const pageSet = new Set(matchedPageWords);
    items = items.filter((item) => pageSet.has((item.word || "").trim().toLowerCase()));
  } else if (activeFilter === "unsynced") {
    items = items.filter((item) => pendingWordSet.has((item.word || "").trim().toLowerCase()));
  } else if (activeFilter === "noted") {
    items = items.filter((item) => !!item.note);
  }

  if (query) {
    const filtered = items.filter((item) => matchesSearch(item, query));
    searchCount.textContent = `${filtered.length} of ${items.length}`;
    return filtered;
  }
  searchCount.textContent = "";
  return items;
}

function highlightContext(context, word) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = context.match(new RegExp(escaped, "i"));
  const frag = document.createDocumentFragment();
  frag.appendChild(document.createTextNode("“"));
  if (!match) {
    frag.appendChild(document.createTextNode(context));
  } else {
    const idx = match.index;
    frag.appendChild(document.createTextNode(context.slice(0, idx)));
    const mark = document.createElement("mark");
    mark.textContent = match[0];
    frag.appendChild(mark);
    frag.appendChild(document.createTextNode(context.slice(idx + match[0].length)));
  }
  frag.appendChild(document.createTextNode("”"));
  return frag;
}

function render() {
  listHeaderLabel.textContent = LIST_HEADER_LABELS[activeFilter] || "RECENT SAVES";

  const items = applyFilters();
  wordList.innerHTML = "";

  if (allItems.length === 0) {
    wordList.innerHTML = '<li class="hint">No words saved yet. Select text on any page and click "+ Save word".</li>';
    return;
  }
  if (items.length === 0) {
    wordList.innerHTML = '<li class="hint">No matches.</li>';
    return;
  }

  items.forEach((item) => {
    const li = document.createElement("li");
    const card = document.createElement("div");
    card.className = "word-card";

    const row = document.createElement("div");
    row.className = "word-item";

    const info = document.createElement("div");
    info.className = "w-info";

    const termRow = document.createElement("div");
    termRow.className = "w-term-row";

    const term = document.createElement("span");
    term.className = "w-term";
    term.textContent = item.word;
    termRow.appendChild(term);

    const entries = buildCombinedEntries(item);
    const pos = entries.map((e) => e.pos).find(Boolean);

    if (pos) {
      const playBtn = document.createElement("button");
      playBtn.className = "w-play-btn";
      playBtn.title = "Play pronunciation";
      playBtn.innerHTML = '<span class="w-play-icon"></span>';
      playBtn.addEventListener("click", () => {
        if (playBtn.classList.contains("is-playing")) {
          window.speechSynthesis.cancel();
          setPlayingState(playBtn, false);
          if (currentPlayBtn === playBtn) currentPlayBtn = null;
          return;
        }
        speakEnglish(item.word, playBtn);
      });
      termRow.appendChild(playBtn);

      const posEl = document.createElement("span");
      posEl.className = "w-pos";
      posEl.textContent = pos;
      termRow.appendChild(posEl);
    }

    if (pendingWordSet.has((item.word || "").trim().toLowerCase())) {
      const chip = document.createElement("span");
      chip.className = "w-pending-chip";
      chip.textContent = "pending";
      termRow.appendChild(chip);
    }

    info.appendChild(termRow);

    if (entries.length > 0) {
      const defList = document.createElement("ol");
      defList.className = "w-def-list";
      entries.forEach((entry) => {
        const defItem = document.createElement("li");
        if (entry.num) {
          const numEl = document.createElement("span");
          numEl.className = "w-def-num";
          numEl.textContent = `${entry.num}.`;
          defItem.appendChild(numEl);
        }
        const textEl = document.createElement("span");
        textEl.textContent = entry.text;
        defItem.appendChild(textEl);
        defList.appendChild(defItem);
      });
      info.appendChild(defList);
    } else {
      const plain = document.createElement("div");
      plain.className = "w-plain";
      plain.textContent = pickSubtitle(item);
      info.appendChild(plain);
    }

    if (item.context && item.context.trim() && item.context.trim().toLowerCase() !== item.word.trim().toLowerCase()) {
      const contextEl = document.createElement("div");
      contextEl.className = "w-context";
      contextEl.appendChild(highlightContext(item.context, item.word));
      info.appendChild(contextEl);
    }

    const actions = document.createElement("div");
    actions.className = "w-actions";

    const noteBtn = document.createElement("button");
    noteBtn.className = "w-note-btn";
    noteBtn.textContent = "Edit note";

    const delBtn = document.createElement("button");
    delBtn.className = "w-delete-btn";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", () => {
      delBtn.disabled = true;
      delBtn.textContent = "…";
      chrome.runtime.sendMessage({ type: "DELETE_WORD", payload: { word: item.word } }, () => {
        loadRecent();
      });
    });

    actions.appendChild(noteBtn);
    actions.appendChild(delBtn);

    row.appendChild(info);
    row.appendChild(actions);

    const noteEditor = document.createElement("div");
    noteEditor.className = "w-note-editor";
    noteEditor.style.display = "none";

    const noteTextarea = document.createElement("textarea");
    noteTextarea.className = "w-note-textarea";
    noteTextarea.placeholder = "Add a note…";
    noteTextarea.value = item.note || "";

    const noteActions = document.createElement("div");
    noteActions.className = "w-note-actions";

    const noteSaveBtn = document.createElement("button");
    noteSaveBtn.className = "w-note-save-btn";
    noteSaveBtn.textContent = "Save note";

    const noteCancelBtn = document.createElement("button");
    noteCancelBtn.className = "link-btn";
    noteCancelBtn.textContent = "Cancel";

    noteBtn.addEventListener("click", () => {
      const isOpen = noteEditor.style.display !== "none";
      noteEditor.style.display = isOpen ? "none" : "block";
      noteBtn.classList.toggle("active", !isOpen);
      card.classList.toggle("note-open", !isOpen);
      if (!isOpen) noteTextarea.focus();
    });

    noteCancelBtn.addEventListener("click", () => {
      noteTextarea.value = item.note || "";
      noteEditor.style.display = "none";
      noteBtn.classList.remove("active");
      card.classList.remove("note-open");
    });

    noteSaveBtn.addEventListener("click", () => {
      noteSaveBtn.disabled = true;
      noteSaveBtn.textContent = "Saving…";
      const note = noteTextarea.value.trim();
      chrome.runtime.sendMessage({ type: "SET_NOTE", payload: { word: item.word, note } }, () => {
        loadRecent();
      });
    });

    noteActions.appendChild(noteSaveBtn);
    noteActions.appendChild(noteCancelBtn);
    noteEditor.appendChild(noteTextarea);
    noteEditor.appendChild(noteActions);

    card.appendChild(row);
    card.appendChild(noteEditor);
    li.appendChild(card);
    wordList.appendChild(li);
  });
}

addBtn.addEventListener("click", () => {
  const word = manualInput.value.trim();
  if (!word) return;
  chrome.runtime.sendMessage(
    { type: "SAVE_WORD", payload: { word, context: word, url: "manual-entry", title: "Manual entry" } },
    (res) => {
      manualInput.value = "";
      if (res && res.duplicate) {
        addBtn.textContent = "Already exists";
        setTimeout(() => (addBtn.textContent = "Add"), 1200);
      }
      setTimeout(loadRecent, 200);
    }
  );
});

manualInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") addBtn.click();
});

retryBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "RETRY_SYNC" }, () => {
    setTimeout(refreshStatusPill, 300);
  });
});

searchInput.addEventListener("input", render);

filterChips.forEach((chip) => {
  chip.addEventListener("click", () => {
    if (chip.disabled) return;
    activeFilter = chip.dataset.filter;
    filterChips.forEach((c) => c.classList.toggle("active", c === chip));
    render();
  });
});

settingsLink.addEventListener("click", () => {
  const isOpen = setupSection.style.display !== "none";
  setupSection.style.display = isOpen ? "none" : "block";
});

sheetLink.addEventListener("click", (e) => {
  e.preventDefault();
  chrome.storage.local.get(["vocabcatcher_sheet_url"], (data) => {
    const url = data.vocabcatcher_sheet_url;
    if (url) {
      window.open(url, "_blank");
      return;
    }
    chrome.storage.sync.get(["webAppUrl"], (settings) => {
      if (!settings.webAppUrl) {
        setupSection.style.display = "block";
        urlInput.focus();
        return;
      }
      chrome.runtime.sendMessage({ type: "SYNC_WITH_SHEET" }, () => {
        chrome.storage.local.get(["vocabcatcher_sheet_url"], (data2) => {
          if (data2.vocabcatcher_sheet_url) window.open(data2.vocabcatcher_sheet_url, "_blank");
        });
      });
    });
  });
});

initSettingsSection({
  urlInput,
  saveUrlBtn,
  setupStatus,
  modeToggle,
  modeLabelSidepanel,
  modeLabelPopup,
  openModeHint,
  isPopup: false
});

loadRecent();
refreshPageMatch();
chrome.runtime.sendMessage({ type: "SYNC_WITH_SHEET" }, () => {
  loadRecent();
});
