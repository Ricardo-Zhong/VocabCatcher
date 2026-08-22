const urlInput = document.getElementById("webapp-url");
const saveUrlBtn = document.getElementById("save-url-btn");
const setupStatus = document.getElementById("setup-status");
const statusDot = document.getElementById("status-dot");
const manualInput = document.getElementById("manual-word");
const addBtn = document.getElementById("add-btn");
const wordList = document.getElementById("word-list");
const retryBtn = document.getElementById("retry-btn");

function refreshStatusDot() {
  chrome.storage.sync.get(["webAppUrl"], (settings) => {
    chrome.storage.local.get(
      ["vocabcatcher_queue", "vocabcatcher_delete_queue", "vocabcatcher_note_queue"],
      (data) => {
        const pending =
          (data.vocabcatcher_queue || []).length +
          (data.vocabcatcher_delete_queue || []).length +
          (data.vocabcatcher_note_queue || []).length;
        if (!settings.webAppUrl) {
          statusDot.className = "status-dot";
          statusDot.title = "Not configured";
        } else if (pending > 0) {
          statusDot.className = "status-dot pending";
          statusDot.title = `${pending} item(s) waiting to sync`;
        } else {
          statusDot.className = "status-dot connected";
          statusDot.title = "Synced";
        }
      }
    );
  });
}

function loadSettings() {
  chrome.storage.sync.get(["webAppUrl"], (settings) => {
    if (settings.webAppUrl) urlInput.value = settings.webAppUrl;
  });
  refreshStatusDot();
}

// Code.gs stores this exact placeholder in the English Definition column
// when the dictionary API lookup errors out — useful to leave in the
// sheet as a record, but not a real definition, so treat it the same as
// "no definition" here and fall back to translation/context instead.
const FAILED_DEFINITION_MARKER = "(dictionary lookup failed)";

function pickSubtitle(item) {
  if (item.note) return item.note;
  if (item.definition && item.definition !== FAILED_DEFINITION_MARKER) return item.definition;
  if (item.translation) return item.translation;
  return item.context || "";
}

function loadRecent() {
  chrome.runtime.sendMessage({ type: "GET_RECENT" }, (res) => {
    const items = (res && res.items) || [];
    wordList.innerHTML = "";
    if (items.length === 0) {
      wordList.innerHTML = '<li class="hint">No words saved yet. Select text on any page and click "+ Save word".</li>';
      return;
    }
    items.slice(0, 30).forEach((item) => {
      const li = document.createElement("li");

      const row = document.createElement("div");
      row.className = "word-item";

      const info = document.createElement("div");
      info.className = "w-info";

      const term = document.createElement("div");
      term.className = "w-term";
      term.textContent = item.word;

      const definitionEl = document.createElement("div");
      definitionEl.className = "w-definition";
      definitionEl.textContent = pickSubtitle(item);

      const toggleBtn = document.createElement("button");
      toggleBtn.className = "w-toggle";
      toggleBtn.textContent = "Show more";
      toggleBtn.addEventListener("click", () => {
        const expanded = definitionEl.classList.toggle("expanded");
        toggleBtn.textContent = expanded ? "Show less" : "Show more";
      });

      info.appendChild(term);
      info.appendChild(definitionEl);
      info.appendChild(toggleBtn);

      const actions = document.createElement("div");
      actions.className = "w-actions";

      // Always labeled "Edit note" — it opens the same editor whether a
      // note already exists (pre-filled) or not (blank), never a
      // one-shot "add" that can't be revisited.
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
          refreshStatusDot();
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
      noteSaveBtn.textContent = "Save";

      const noteCancelBtn = document.createElement("button");
      noteCancelBtn.className = "link-btn";
      noteCancelBtn.textContent = "Cancel";

      noteBtn.addEventListener("click", () => {
        const isOpen = noteEditor.style.display !== "none";
        noteEditor.style.display = isOpen ? "none" : "block";
        if (!isOpen) noteTextarea.focus();
      });

      noteCancelBtn.addEventListener("click", () => {
        noteTextarea.value = item.note || "";
        noteEditor.style.display = "none";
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

      li.appendChild(row);
      li.appendChild(noteEditor);
      wordList.appendChild(li);

      // Only show the toggle if the text is actually being clamped —
      // comparing scrollHeight to clientHeight requires the element to
      // already be laid out, hence doing this after it's in the DOM.
      if (definitionEl.scrollHeight > definitionEl.clientHeight + 1) {
        toggleBtn.style.display = "block";
      }
    });
  });
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

saveUrlBtn.addEventListener("click", () => {
  const url = urlInput.value.trim();
  if (!url.startsWith("https://script.google.com/")) {
    setupStatus.textContent = "That doesn't look like a valid Apps Script Web App URL.";
    setupStatus.style.color = "#c0392b";
    return;
  }
  chrome.storage.sync.set({ webAppUrl: url }, () => {
    setupStatus.textContent = "Saved. Syncing will resume automatically.";
    setupStatus.style.color = "#1f9d55";
    chrome.runtime.sendMessage({ type: "RETRY_SYNC" }, refreshStatusDot);
  });
});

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
      setTimeout(() => {
        loadRecent();
        refreshStatusDot();
      }, 200);
    }
  );
});

retryBtn.addEventListener("click", () => {
  chrome.runtime.sendMessage({ type: "RETRY_SYNC" }, () => {
    setTimeout(refreshStatusDot, 300);
  });
});

manualInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") addBtn.click();
});

loadSettings();
// Show the cached list immediately — GET_RECENT reads local storage only,
// no network round-trip — so the popup never opens to a blank flash.
loadRecent();
// Then reconcile against the sheet in the background and refresh again
// once that lands, picking up anything new without blocking the initial
// render (catches rows added/removed directly in Google Sheets, or from
// another device sharing the same sheet).
chrome.runtime.sendMessage({ type: "SYNC_WITH_SHEET" }, () => {
  loadRecent();
  refreshStatusDot();
});
