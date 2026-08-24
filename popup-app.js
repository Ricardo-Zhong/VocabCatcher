// Compact popup UI — same React setup as sidepanel-app.js (see the header
// comment there). countThisWeek/getMatchedWordsOnActiveTab come from
// common.js, loaded as a global before this file.
const { useState, useEffect, useRef } = React;

function PopupApp() {
  const [syncState, refreshSync] = useSyncState();
  const [statTotal, setStatTotal] = useState(0);
  const [statWeek, setStatWeek] = useState(0);
  const [statPage, setStatPage] = useState(null); // null = can't check this page
  const [showSettings, setShowSettings] = useState(false);
  const [manualWord, setManualWord] = useState("");
  const [addLabel, setAddLabel] = useState("Add");
  const settingsRef = useRef(null);

  const refreshStats = () => {
    chrome.runtime.sendMessage({ type: "GET_RECENT" }, (res) => {
      const items = (res && res.items) || [];
      setStatTotal(items.length);
      setStatWeek(countThisWeek(items));
    });
    getMatchedWordsOnActiveTab().then((words) =>
      setStatPage(words === null ? null : words.length),
    );
  };

  useEffect(() => {
    refreshSync();
    refreshStats();
    chrome.runtime.sendMessage({ type: "SYNC_WITH_SHEET" }, () => {
      refreshSync();
      refreshStats();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Data-source toggle in Settings flips this without going through
  // background.js, so the footer's "Open Google Sheet" link and the
  // status pill need their own listener to pick it up live while the
  // popup stays open.
  useEffect(() => {
    if (!(chrome.storage && chrome.storage.onChanged)) return;
    const listener = (changes, area) => {
      if (
        area === "sync" &&
        (changes.webAppUrl || changes.vocabcatcher_data_mode)
      ) {
        refreshSync();
      }
    };
    chrome.storage.onChanged.addListener(listener);
    return () => chrome.storage.onChanged.removeListener(listener);
  }, [refreshSync]);

  const handleOpenPanel = () => {
    chrome.windows.getCurrent((win) => {
      chrome.sidePanel.open({ windowId: win.id }, () => window.close());
    });
  };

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
        setTimeout(() => {
          refreshStats();
          refreshSync();
        }, 200);
      },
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
        </div>
        <${StatusPill}
          label=${syncState.label}
          className=${syncState.className} />
      </header>

      <button class="primary-btn" onClick=${handleOpenPanel}>
        Open side panel
      </button>

      <section id="add-section">
        <div class="input-row">
          <input
            type="text"
            placeholder="Quick add a word"
            value=${manualWord}
            onInput=${(e) => setManualWord(e.target.value)}
            onKeyDown=${(e) => e.key === "Enter" && handleAdd()} />
          <button onClick=${handleAdd}>${addLabel}</button>
        </div>
      </section>

      <section id="stats-row">
        <div class="stat">
          <span class="stat-num">${String(statTotal)}</span>
          <span class="stat-label">saved</span>
        </div>
        <div class="stat">
          <span class="stat-num">${String(statWeek)}</span>
          <span class="stat-label">this week</span>
        </div>
        <div class="stat">
          <span
            class=${"stat-num" + (statPage === null ? " unavailable" : "")}
            title=${statPage === null ? "Can't check this page" : ""}>
            ${statPage === null ? "—" : String(statPage)}
          </span>
          <span class="stat-label">on this page</span>
        </div>
      </section>

      <section
        id="setup-section"
        style=${{ display: showSettings ? "block" : "none" }}>
        <${SettingsSection} ref=${settingsRef} isPopup=${true} />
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
  html`<${PopupApp} />`,
);
