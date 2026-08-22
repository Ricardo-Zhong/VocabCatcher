// Shared helpers for popup.js (compact launcher) and sidepanel.js (full
// panel) — kept in one place so the two surfaces can't drift out of sync
// on parsing/formatting logic the way popup.js alone used to.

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

// Code.gs joins senses as "1. (pos) text  2. (pos) text" (definition) or
// "1. text  2. text" (translation, no pos) — double-space separated, see
// apps-script/Code.gs. Split back into {num, pos, text} per sense.
function parseNumberedList(str) {
  if (!str) return [];
  return str
    .split(/\s{2,}(?=\d+\.\s)/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((part) => {
      const m = part.match(/^(\d+)\.\s*(?:\(([^)]+)\)\s*)?(.*)$/);
      return m ? { num: m[1], pos: m[2] || "", text: m[3] } : { num: "", pos: "", text: part };
    });
}

// Merges the English definition and Chinese translation per sense number
// into one combined fragment ("Able to recover quickly. 能快速恢复的") so
// each numbered entry carries both, instead of picking only one. Returns
// [] for phrases/words with no structured per-sense data — the caller
// falls back to pickSubtitle() for those.
function buildCombinedEntries(item) {
  const defList = parseNumberedList(item.definition && item.definition !== FAILED_DEFINITION_MARKER ? item.definition : "");
  const transList = parseNumberedList(item.translation || "");
  const transByNum = {};
  transList.forEach((t) => {
    transByNum[t.num] = t.text;
  });

  if (defList.length > 0) {
    return defList.map((d) => ({
      num: d.num,
      pos: d.pos,
      text: [d.text, transByNum[d.num]].filter(Boolean).join(" ")
    }));
  }
  if (transList.length > 1) return transList;
  return [];
}

function matchesSearch(item, query) {
  const haystack = [item.word, item.definition, item.translation, item.note, item.context]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(query);
}

// Items saved within the last 7 days — used for the "this week" stat.
function countThisWeek(items) {
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  return items.filter((item) => {
    const t = Date.parse(item.savedAt || "");
    return !isNaN(t) && t >= weekAgo;
  }).length;
}

// Tracks whichever play button currently shows the "playing" icon, so a
// new speak() call (or the button being clicked again to stop) can reset
// it back to the triangle — only one utterance plays at a time since
// speakEnglish always cancels the previous one first.
let currentPlayBtn = null;

function setPlayingState(btn, playing) {
  if (!btn) return;
  btn.classList.toggle("is-playing", playing);
  btn.title = playing ? "Stop pronunciation" : "Play pronunciation";
}

// Speaks the given text aloud in English using the browser's built-in
// speech synthesis. `btn`, if given, switches to a pause icon for as long
// as this utterance is actually speaking, and switches back once it
// finishes, errors, or gets superseded by another speakEnglish() call.
function speakEnglish(text, btn) {
  try {
    window.speechSynthesis.cancel();
    if (currentPlayBtn) setPlayingState(currentPlayBtn, false);

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "en-US";
    utterance.rate = 0.95;
    utterance.onend = utterance.onerror = () => {
      if (currentPlayBtn === btn) currentPlayBtn = null;
      setPlayingState(btn, false);
    };

    currentPlayBtn = btn || null;
    setPlayingState(btn, true);
    window.speechSynthesis.speak(utterance);
  } catch (e) {
    // speechSynthesis unsupported — fail silently, not critical
  }
}

// Asks the active tab's content script which saved words it actually
// found on the page (see content.js's GET_MATCHED_WORDS handler).
// Resolves to `null` — not an empty array — when there's no way to know
// (no active tab, a chrome:// /Web Store page, or no content script
// response), so callers can show an explicit "unavailable" state rather
// than a misleading "0".
function getMatchedWordsOnActiveTab() {
  return new Promise((resolve) => {
    if (!chrome.tabs) return resolve(null);
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || !tab.id) return resolve(null);
      chrome.tabs.sendMessage(tab.id, { type: "GET_MATCHED_WORDS" }, (res) => {
        if (chrome.runtime.lastError || !res) return resolve(null);
        resolve(res.words || []);
      });
    });
  });
}

// Wires up the shared Settings section (Web App URL + default open-mode
// toggle) that both popup.html and sidepanel.html embed identically.
//
// The open-mode toggle can't take effect on the surface that's currently
// showing it — background.js's applyOpenMode() only changes what a
// *future* toolbar-icon click does (chrome.action.setPopup /
// chrome.sidePanel.setPanelBehavior), it can't retarget a popup or side
// panel that's already open. For the popup that's harmless: a popup can
// close itself, so we do that automatically a moment after saving, and
// the very next icon click already uses the new mode. A side panel has
// no scriptable close() (only the user's own close button), so there
// `isPopup: false` instead leaves it open and tells the user to close it
// by hand for the change to take effect.
function initSettingsSection({
  urlInput,
  saveUrlBtn,
  setupStatus,
  modeToggle,
  modeLabelSidepanel,
  modeLabelPopup,
  openModeHint,
  isPopup
}) {
  function applyModeUI(mode) {
    const usePopup = mode === "popup";
    modeToggle.setAttribute("aria-checked", String(usePopup));
    modeLabelSidepanel.classList.toggle("active", !usePopup);
    modeLabelPopup.classList.toggle("active", usePopup);
  }

  chrome.storage.sync.get(["webAppUrl", "vocabcatcher_open_mode"], (settings) => {
    if (settings.webAppUrl) urlInput.value = settings.webAppUrl;
    const mode = settings.vocabcatcher_open_mode === "popup" ? "popup" : "sidepanel";
    applyModeUI(mode);
  });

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
      chrome.runtime.sendMessage({ type: "RETRY_SYNC" });
    });
  });

  modeToggle.addEventListener("click", () => {
    const wasPopup = modeToggle.getAttribute("aria-checked") === "true";
    const newMode = wasPopup ? "sidepanel" : "popup";
    applyModeUI(newMode);
    modeToggle.disabled = true;
    chrome.runtime.sendMessage({ type: "SET_OPEN_MODE", mode: newMode }, () => {
      modeToggle.disabled = false;
      openModeHint.style.display = "block";
      if (isPopup) {
        openModeHint.textContent = "Saved — reopening…";
        setTimeout(() => window.close(), 700);
      } else {
        const target = newMode === "popup" ? "compact popup" : "side panel";
        openModeHint.textContent = `Saved. Close this side panel — the next click on the toolbar icon will open the ${target}.`;
      }
    });
  });
}
