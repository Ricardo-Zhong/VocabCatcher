// Side panel UI, as a React app with no build step. React/ReactDOM/htm and
// react-shared.js (html/useSyncState/StatusPill/SettingsSection/
// splitContextMatch) are all classic <script> globals loaded before this
// file in sidepanel.html — see react-shared.js's header comment for why
// this isn't a <script type="module"> instead. pickSubtitle/
// buildCombinedEntries/matchesSearch/countThisWeek/getMatchedWordsOnActiveTab/
// SENSE_COLLAPSE_THRESHOLD come from common.js, shared with content.js.
const { useState, useEffect, useCallback, useMemo, useRef } = React;

const LIST_HEADER_LABELS = {
  all: "RECENT SAVES",
  page: "ON THIS PAGE",
  unsynced: "UNSYNCED",
  noted: "NOTED",
};

function WordCard({ item, pendingWordSet, onDeleted, onNoteSaved }) {
  const [noteOpen, setNoteOpen] = useState(false);
  const [draft, setDraft] = useState(item.note || "");
  const [expanded, setExpanded] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const cardRef = useRef(null);
  const textareaRef = useRef(null);

  // Closes the editor on an outside click. Unlike the old vanilla version,
  // there's no need to preserve/restore in-progress drafts across
  // background re-renders here — noteOpen/draft are this component's own
  // state, and React keeps that alive across re-renders on its own as long
  // as this card stays mounted under the same key (item.word).
  useEffect(() => {
    if (!noteOpen) return;
    const handler = (e) => {
      if (cardRef.current && !cardRef.current.contains(e.target)) {
        setNoteOpen(false);
        setDraft(item.note || "");
      }
    };
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, [noteOpen, item.note]);

  useEffect(() => {
    if (noteOpen && textareaRef.current) {
      textareaRef.current.focus();
      const len = textareaRef.current.value.length;
      textareaRef.current.setSelectionRange(len, len);
    }
  }, [noteOpen]);

  const entries = buildCombinedEntries(item);
  const pos = entries.map((e) => e.pos).find(Boolean);
  const isPending = pendingWordSet.has((item.word || "").trim().toLowerCase());
  const hasNote = !!(item.note && item.note.trim());
  const hasContext =
    item.context &&
    item.context.trim() &&
    item.context.trim().toLowerCase() !== item.word.trim().toLowerCase();
  const collapsible = entries.length > SENSE_COLLAPSE_THRESHOLD;
  const shownEntries = collapsible && !expanded ? entries.slice(0, 1) : entries;
  const ctx = hasContext ? splitContextMatch(item.context, item.word) : null;

  // Doesn't reuse common.js's speakEnglish(text, btn) — that toggles
  // classes directly on the DOM button it's given, which would fight
  // React's own re-renders of this button. speechSynthesis.cancel() below
  // fires the previous utterance's onend/onerror, so only one card ever
  // shows "playing" at a time without needing shared state.
  const togglePlay = () => {
    if (playing) {
      window.speechSynthesis.cancel();
      setPlaying(false);
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(item.word);
    utterance.lang = "en-US";
    utterance.rate = 0.95;
    utterance.onend = utterance.onerror = () => setPlaying(false);
    setPlaying(true);
    window.speechSynthesis.speak(utterance);
  };

  const handleToggleNote = () => {
    if (!noteOpen) setDraft(item.note || "");
    setNoteOpen((v) => !v);
  };

  const handleSaveNote = () => {
    setSaving(true);
    const note = draft.trim();
    setNoteOpen(false);
    chrome.runtime.sendMessage(
      { type: "SET_NOTE", payload: { word: item.word, note } },
      () => {
        setSaving(false);
        onNoteSaved();
      },
    );
  };

  const handleDelete = () => {
    setDeleting(true);
    chrome.runtime.sendMessage(
      { type: "DELETE_WORD", payload: { word: item.word } },
      onDeleted,
    );
  };

  return html`
    <li>
      <div
        ref=${cardRef}
        class=${"word-card" + (noteOpen ? " note-open" : "")}
        data-word=${item.word}>
        <div class="word-item">
          <div class="w-info">
            <div class="w-term-row">
              <span class="w-term">${item.word}</span>
              ${pos != null &&
              html`
                <button
                  key="play"
                  class=${"w-play-btn" + (playing ? " is-playing" : "")}
                  title=${playing ? "Stop pronunciation" : "Play pronunciation"}
                  onClick=${togglePlay}>
                  <span class="w-play-icon"></span>
                </button>
                <span key="pos" class="w-pos">${pos}</span>
              `}
              ${isPending && html`<span class="w-pending-chip">pending</span>`}
              <div class="w-actions">
                <button
                  class=${"w-note-btn" + (noteOpen ? " active" : "")}
                  onClick=${handleToggleNote}>
                  Edit note
                </button>
                <button
                  class="w-delete-btn"
                  disabled=${deleting}
                  onClick=${handleDelete}>
                  ${deleting ? "…" : "Delete"}
                </button>
              </div>
            </div>
            ${entries.length > 0
              ? html`
                  <ol key="def-list" class="w-def-list">
                    ${shownEntries.map(
                      (entry) => html`
                        <li key=${entry.num || entry.text}>
                          ${entry.num &&
                          html`<span class="w-def-num">${entry.num}.</span>`}
                          <span>${entry.text}</span>
                        </li>
                      `,
                    )}
                  </ol>
                  ${collapsible &&
                  html`
                    <button
                      key="more"
                      class="w-more-senses-link"
                      onClick=${() => setExpanded((v) => !v)}>
                      ${expanded
                        ? "Show less"
                        : `+${entries.length - 1} more senses`}
                    </button>
                  `}
                `
              : html`<div class="w-plain">${pickSubtitle(item)}</div>`}
            ${(hasNote || hasContext) && html`<div class="w-divider"></div>`}
            ${hasNote &&
            html`
              <div
                class="w-note-display"
                style=${{ display: noteOpen ? "none" : "flex" }}>
                <span class="w-note-label">note</span>
                <span class="w-note-text">${item.note}</span>
              </div>
            `}
            ${hasContext &&
            html`
              <div class="w-context">
                “${ctx.before}${ctx.match &&
                html`<mark>${ctx.match}</mark>`}${ctx.after}”
              </div>
            `}
          </div>
        </div>
        <div
          class="w-note-editor"
          style=${{ display: noteOpen ? "block" : "none" }}>
          <textarea
            ref=${textareaRef}
            class="w-note-textarea"
            placeholder="Add a note…"
            value=${draft}
            onInput=${(e) => setDraft(e.target.value)}
            onKeyDown=${(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSaveNote();
              }
            }} />
          <div class="w-note-actions">
            <button
              class="w-note-save-btn"
              disabled=${saving}
              onClick=${handleSaveNote}>
              ${saving ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      </div>
    </li>
  `;
}

function SidepanelApp() {
  const [allItems, setAllItems] = useState([]);
  const [activeFilter, setActiveFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [matchedPageWords, setMatchedPageWords] = useState(null);
  const [showSettings, setShowSettings] = useState(false);
  const [manualWord, setManualWord] = useState("");
  const [addLabel, setAddLabel] = useState("Add");
  const [syncState, refreshSync] = useSyncState();
  const settingsRef = useRef(null);

  const loadRecent = useCallback(() => {
    chrome.runtime.sendMessage({ type: "GET_RECENT" }, (res) => {
      setAllItems((res && res.items) || []);
      refreshSync();
    });
  }, [refreshSync]);

  const refreshPageMatch = useCallback(() => {
    getMatchedWordsOnActiveTab().then((words) => setMatchedPageWords(words));
  }, []);

  // Per product decision, an unreachable page (chrome://, no content
  // script, etc.) disables the "This page" chip outright rather than
  // showing a misleading "0" — falling back to "All" if it was active.
  useEffect(() => {
    if (matchedPageWords === null && activeFilter === "page") {
      setActiveFilter("all");
    }
  }, [matchedPageWords, activeFilter]);

  const filteredItems = useMemo(() => {
    let items = allItems;
    if (activeFilter === "page" && matchedPageWords) {
      const pageSet = new Set(matchedPageWords);
      items = items.filter((item) =>
        pageSet.has((item.word || "").trim().toLowerCase()),
      );
    } else if (activeFilter === "unsynced") {
      items = items.filter((item) =>
        syncState.pendingWordSet.has((item.word || "").trim().toLowerCase()),
      );
    } else if (activeFilter === "noted") {
      items = items.filter((item) => !!item.note);
    }
    return items;
  }, [allItems, activeFilter, matchedPageWords, syncState.pendingWordSet]);

  const query = searchQuery.trim().toLowerCase();
  const visibleItems = query
    ? filteredItems.filter((item) => matchesSearch(item, query))
    : filteredItems;

  useEffect(() => {
    loadRecent();
    refreshPageMatch();
    chrome.runtime.sendMessage({ type: "SYNC_WITH_SHEET" }, () => loadRecent());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keeps the panel in sync while it stays open — a word saved elsewhere
  // (another tab, the right-click menu, the background queue flushing)
  // should show up without the panel being closed and reopened.
  useEffect(() => {
    if (!(chrome.storage && chrome.storage.onChanged)) return;
    const listener = (changes, area) => {
      if (area === "local") {
        if (
          changes.vocabcatcher_log ||
          changes.vocabcatcher_queue ||
          changes.vocabcatcher_delete_queue ||
          changes.vocabcatcher_note_queue
        ) {
          loadRecent();
        }
        if (changes.vocabcatcher_log) refreshPageMatch();
      } else if (area === "sync") {
        // Data-source toggle in Settings flips this without going through
        // background.js, so the footer's "Open Google Sheet" link and the
        // status pill need their own listener to pick it up live.
        if (changes.webAppUrl || changes.vocabcatcher_data_mode) refreshSync();
      }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [loadRecent, refreshPageMatch, refreshSync]);

  const handleAdd = () => {
    const word = manualWord.trim();
    if (!word) return;
    chrome.runtime.sendMessage(
      {
        type: "SAVE_WORD",
        payload: {
          word,
          context: word,
          url: "manual-entry",
          title: "Manual entry",
        },
      },
      (res) => {
        setManualWord("");
        if (res && res.duplicate) {
          setAddLabel("Already exists");
          setTimeout(() => setAddLabel("Add"), 1200);
        }
        setTimeout(loadRecent, 200);
      },
    );
  };

  const handleRetry = () => {
    chrome.runtime.sendMessage({ type: "RETRY_SYNC" }, () =>
      setTimeout(refreshSync, 300),
    );
  };

  const handleSheetLink = (e) => {
    e.preventDefault();
    chrome.storage.local.get(["vocabcatcher_sheet_url"], (data) => {
      if (data.vocabcatcher_sheet_url) {
        window.open(data.vocabcatcher_sheet_url, "_blank");
        return;
      }
      chrome.storage.sync.get(["webAppUrl"], (settings) => {
        if (!settings.webAppUrl) {
          setShowSettings(true);
          setTimeout(
            () => settingsRef.current && settingsRef.current.focusUrlInput(),
            0,
          );
          return;
        }
        chrome.runtime.sendMessage({ type: "SYNC_WITH_SHEET" }, () => {
          chrome.storage.local.get(["vocabcatcher_sheet_url"], (data2) => {
            if (data2.vocabcatcher_sheet_url)
              window.open(data2.vocabcatcher_sheet_url, "_blank");
          });
        });
      });
    });
  };

  return html`
    <div class="app-root">
      <header>
        <div class="header-title">
          <img class="header-icon" src="icons/icon16.png" alt="" />
          <h1>VocabCatcher</h1>
          <span class="word-count"
            >${allItems.length ? `${allItems.length} words` : ""}</span
          >
          <span class="week-count"
            >${allItems.length
              ? `${countThisWeek(allItems)} this week`
              : ""}</span
          >
        </div>
        <div class="header-right">
          <${StatusPill}
            label=${syncState.label}
            className=${syncState.className} />
          <button class="link-btn" onClick=${handleRetry}>Retry</button>
        </div>
      </header>

      <section
        id="setup-section"
        style=${{ display: showSettings ? "block" : "none" }}>
        <${SettingsSection} ref=${settingsRef} isPopup=${false} />
      </section>

      <section id="add-section">
        <div class="input-row">
          <input
            type="text"
            placeholder="Add a word/phrase"
            value=${manualWord}
            onInput=${(e) => setManualWord(e.target.value)}
            onKeyDown=${(e) => e.key === "Enter" && handleAdd()} />
          <button onClick=${handleAdd}>${addLabel}</button>
        </div>
      </section>

      <section id="search-section">
        <div class="search-row">
          <span class="search-icon"></span>
          <input
            type="text"
            placeholder="Search words, definitions, notes"
            autocomplete="off"
            value=${searchQuery}
            onInput=${(e) => setSearchQuery(e.target.value)} />
          <span class="search-count">
            ${query ? `${visibleItems.length} of ${filteredItems.length}` : ""}
          </span>
        </div>
      </section>

      <div class="filter-row">
        <button
          class=${"filter-chip" + (activeFilter === "all" ? " active" : "")}
          onClick=${() => setActiveFilter("all")}>
          All
        </button>
        <button
          class=${"filter-chip" + (activeFilter === "page" ? " active" : "")}
          disabled=${matchedPageWords === null}
          title=${matchedPageWords === null ? "Can't check this page" : ""}
          onClick=${() => setActiveFilter("page")}>
          This page<span id="filter-page-count"
            >${matchedPageWords === null
              ? ""
              : ` · ${matchedPageWords.length}`}</span
          >
        </button>
        <button
          class=${"filter-chip" +
          (activeFilter === "unsynced" ? " active" : "")}
          onClick=${() => setActiveFilter("unsynced")}>
          Unsynced
        </button>
        <button
          class=${"filter-chip" + (activeFilter === "noted" ? " active" : "")}
          onClick=${() => setActiveFilter("noted")}>
          Noted
        </button>
      </div>

      <section id="list-section">
        <div class="list-header">
          <span>${LIST_HEADER_LABELS[activeFilter] || "RECENT SAVES"}</span>
        </div>
        <ul id="word-list">
          ${allItems.length === 0
            ? html`<li class="hint">
                No words saved yet. Select text on any page and click "+ Save
                word".
              </li>`
            : visibleItems.length === 0
              ? html`<li class="hint">No matches.</li>`
              : visibleItems.map(
                  (item) => html`
                    <${WordCard}
                      key=${item.word}
                      item=${item}
                      pendingWordSet=${syncState.pendingWordSet}
                      onDeleted=${loadRecent}
                      onNoteSaved=${loadRecent} />
                  `,
                )}
        </ul>
      </section>

      <footer id="popup-footer">
        <button class="link-btn" onClick=${() => setShowSettings((v) => !v)}>
          Settings
        </button>
        ${syncState.dataMode !== "local" &&
        html`<a class="link-btn" href="#" onClick=${handleSheetLink}
          >Open Google Sheet</a
        >`}
      </footer>
    </div>
  `;
}

ReactDOM.createRoot(document.getElementById("root")).render(
  html`<${SidepanelApp} />`,
);
