// Shared helpers for popup-app.js (compact launcher), sidepanel-app.js
// (full panel), and content.js (on-page toolbar/preview) — kept in one
// place so these surfaces can't drift out of sync on parsing/formatting
// logic. Deliberately framework-agnostic (no React here): content.js runs
// in every visited page and stays plain DOM/JS, so this file can't lean on
// React without giving content.js a dependency it doesn't need.

// Code.gs stores this exact placeholder in the English Definition column
// when the dictionary API lookup errors out — useful to leave in the
// sheet as a record, but not a real definition, so treat it the same as
// "no definition" here and fall back to translation/context instead.
const FAILED_DEFINITION_MARKER = "(dictionary lookup failed)";

// Senses beyond this many stay collapsed behind a "+N more senses" toggle,
// so a word with a long dictionary entry doesn't dominate a word card.
const SENSE_COLLAPSE_THRESHOLD = 2;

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

// Wraps the word's occurrence in `context` with a <mark>, quoted, for
// display under a word card's definitions — e.g. "…the market started to
// <mark>hedge</mark> against inflation…".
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
