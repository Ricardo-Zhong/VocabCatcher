const statusPill = document.getElementById("status-pill");
const statusPillText = document.getElementById("status-pill-text");
const openPanelBtn = document.getElementById("open-panel-btn");
const manualInput = document.getElementById("manual-word");
const addBtn = document.getElementById("add-btn");
const statTotal = document.getElementById("stat-total");
const statWeek = document.getElementById("stat-week");
const statPage = document.getElementById("stat-page");
const urlInput = document.getElementById("webapp-url");
const saveUrlBtn = document.getElementById("save-url-btn");
const setupSection = document.getElementById("setup-section");
const setupStatus = document.getElementById("setup-status");
const settingsLink = document.getElementById("settings-link");
const sheetLink = document.getElementById("sheet-link");
const modeToggle = document.getElementById("open-mode-toggle");
const modeLabelSidepanel = document.getElementById("open-mode-label-sidepanel");
const modeLabelPopup = document.getElementById("open-mode-label-popup");
const openModeHint = document.getElementById("open-mode-hint");

function refreshStatusPill() {
  chrome.storage.sync.get(["webAppUrl"], (settings) => {
    chrome.storage.local.get(
      ["vocabcatcher_queue", "vocabcatcher_delete_queue", "vocabcatcher_note_queue"],
      (data) => {
        const pending =
          (data.vocabcatcher_queue || []).length +
          (data.vocabcatcher_delete_queue || []).length +
          (data.vocabcatcher_note_queue || []).length;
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
      }
    );
  });
}

function setStat(el, value) {
  if (value === null) {
    el.textContent = "—";
    el.classList.add("unavailable");
    el.title = "Can't check this page";
  } else {
    el.textContent = String(value);
    el.classList.remove("unavailable");
    el.title = "";
  }
}

function refreshStats() {
  chrome.runtime.sendMessage({ type: "GET_RECENT" }, (res) => {
    const items = (res && res.items) || [];
    statTotal.textContent = String(items.length);
    statWeek.textContent = String(countThisWeek(items));
  });
  getMatchedWordsOnActiveTab().then((words) => {
    setStat(statPage, words === null ? null : words.length);
  });
}

openPanelBtn.addEventListener("click", () => {
  chrome.windows.getCurrent((win) => {
    chrome.sidePanel.open({ windowId: win.id }, () => {
      window.close();
    });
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
        refreshStats();
        refreshStatusPill();
      }, 200);
    }
  );
});

manualInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") addBtn.click();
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
  isPopup: true
});

refreshStatusPill();
refreshStats();
chrome.runtime.sendMessage({ type: "SYNC_WITH_SHEET" }, () => {
  refreshStatusPill();
  refreshStats();
});
