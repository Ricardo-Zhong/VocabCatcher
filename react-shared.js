// React pieces shared between sidepanel-app.js and popup-app.js. Loaded as
// a classic <script> — like common.js, its top-level declarations become
// globals the next <script> tag can see, rather than an ES module. Plain
// <script src> works when sidepanel.html/popup.html are opened directly as
// file:// (see dev-mock-chrome.js) or as chrome-extension://; a
// type="module" script's imports don't — file:// blocks them with a CORS
// error. content.js still uses common.js directly and never touches React,
// since injecting a React runtime into every visited page would be
// unnecessary weight/conflict risk for its small tooltip UI.
const html = htm.bind(React.createElement);

// Polls chrome.storage for the same "not configured / N pending / synced"
// status both surfaces show, plus (for the sidepanel's per-word "pending"
// chips) the lowercased set of words currently queued to sync. Call the
// returned refresh() after anything that might change queue/config state.
function useSyncState() {
  const [state, setState] = React.useState({
    label: "",
    className: "status-pill",
    pendingWordSet: new Set(),
    dataMode: "google",
  });

  const refresh = React.useCallback(() => {
    chrome.storage.sync.get(["webAppUrl", "vocabcatcher_data_mode"], (settings) => {
      const dataMode = settings.vocabcatcher_data_mode === "local" ? "local" : "google";
      chrome.storage.local.get(
        [
          "vocabcatcher_queue",
          "vocabcatcher_delete_queue",
          "vocabcatcher_note_queue",
        ],
        (data) => {
          const pending =
            (data.vocabcatcher_queue || []).length +
            (data.vocabcatcher_delete_queue || []).length +
            (data.vocabcatcher_note_queue || []).length;
          const pendingWordSet = new Set(
            (data.vocabcatcher_queue || [])
              .map((i) => (i.word || "").trim().toLowerCase())
              .filter(Boolean),
          );
          let label, className;
          if (dataMode === "local") {
            label = "local only";
            className = "status-pill";
          } else if (!settings.webAppUrl) {
            label = "not configured";
            className = "status-pill";
          } else if (pending > 0) {
            label = `${pending} pending`;
            className = "status-pill pending";
          } else {
            label = "synced";
            className = "status-pill connected";
          }
          setState({ label, className, pendingWordSet, dataMode });
        },
      );
    });
  }, []);

  return [state, refresh];
}

function StatusPill({ label, className }) {
  return html`
    <span class=${className} title="Sync status">
      <span class="status-pill-dot"></span>
      <span class="status-pill-text">${label}</span>
    </span>
  `;
}

// Splits `context` around its (case-insensitive) occurrence of `word` so a
// caller can wrap the match in a <mark> — the React-tree equivalent of
// common.js's highlightContext(), which instead builds a raw
// DocumentFragment for content.js's non-React DOM insertion.
function splitContextMatch(context, word) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = context.match(new RegExp(escaped, "i"));
  if (!match) return { before: context, match: null, after: "" };
  const idx = match.index;
  return {
    before: context.slice(0, idx),
    match: match[0],
    after: context.slice(idx + match[0].length),
  };
}

// The Web App URL + default open-mode settings, embedded identically by
// both surfaces. Exposes focusUrlInput() via ref so a parent can jump the
// user to it (e.g. "Open Google Sheet" clicked before sync is configured).
//
// The open-mode toggle can't take effect on the surface currently showing
// it — background.js's applyOpenMode() only changes what a *future*
// toolbar-icon click does. A popup can close itself, so it does, and the
// next icon click already uses the new mode. A side panel has no
// scriptable close(), so isPopup=false leaves it open with a hint instead.
const SettingsSection = React.forwardRef(function SettingsSection(
  { isPopup },
  ref,
) {
  const [url, setUrl] = React.useState("");
  const [mode, setMode] = React.useState("sidepanel");
  const [dataMode, setDataMode] = React.useState("google");
  const [statusMsg, setStatusMsg] = React.useState({ text: "", color: "" });
  const [hint, setHint] = React.useState({ text: "", visible: false });
  const [toggleDisabled, setToggleDisabled] = React.useState(false);
  const [importMsg, setImportMsg] = React.useState({ text: "", isError: false });
  const [translateProvider, setTranslateProvider] = React.useState("mymemory");
  const [baiduAppId, setBaiduAppId] = React.useState("");
  const [baiduSecret, setBaiduSecret] = React.useState("");
  const [youdaoAppKey, setYoudaoAppKey] = React.useState("");
  const [youdaoSecret, setYoudaoSecret] = React.useState("");
  const [lingvaInstance, setLingvaInstance] = React.useState("https://lingva.dialectapp.org");
  const [deeplKey, setDeeplKey] = React.useState("");
  const [translateMsg, setTranslateMsg] = React.useState({ text: "", color: "" });
  const inputRef = React.useRef(null);
  const importInputRef = React.useRef(null);

  React.useEffect(() => {
    chrome.storage.sync.get(
      [
        "webAppUrl",
        "vocabcatcher_open_mode",
        "vocabcatcher_data_mode",
        "vocabcatcher_translate_provider",
        "vocabcatcher_translate_baidu_appid",
        "vocabcatcher_translate_baidu_secret",
        "vocabcatcher_translate_youdao_appkey",
        "vocabcatcher_translate_youdao_secret",
        "vocabcatcher_translate_lingva_instance",
        "vocabcatcher_translate_deepl_key",
      ],
      (settings) => {
        if (settings.webAppUrl) setUrl(settings.webAppUrl);
        setMode(settings.vocabcatcher_open_mode === "popup" ? "popup" : "sidepanel");
        setDataMode(settings.vocabcatcher_data_mode === "local" ? "local" : "google");
        setTranslateProvider(settings.vocabcatcher_translate_provider || "mymemory");
        setBaiduAppId(settings.vocabcatcher_translate_baidu_appid || "");
        setBaiduSecret(settings.vocabcatcher_translate_baidu_secret || "");
        setYoudaoAppKey(settings.vocabcatcher_translate_youdao_appkey || "");
        setYoudaoSecret(settings.vocabcatcher_translate_youdao_secret || "");
        setLingvaInstance(settings.vocabcatcher_translate_lingva_instance || "https://lingva.dialectapp.org");
        setDeeplKey(settings.vocabcatcher_translate_deepl_key || "");
      },
    );
  }, []);

  // Takes effect immediately, same as changeDataMode below — background.js
  // reads vocabcatcher_translate_provider fresh on every translate call.
  const changeTranslateProvider = (provider) => {
    if (provider === translateProvider) return;
    setTranslateProvider(provider);
    chrome.storage.sync.set({ vocabcatcher_translate_provider: provider });
  };

  const saveBaiduCreds = () => {
    chrome.storage.sync.set(
      {
        vocabcatcher_translate_baidu_appid: baiduAppId.trim(),
        vocabcatcher_translate_baidu_secret: baiduSecret.trim(),
      },
      () => setTranslateMsg({ text: "Saved.", color: "#1f9d55" }),
    );
  };

  const saveYoudaoCreds = () => {
    chrome.storage.sync.set(
      {
        vocabcatcher_translate_youdao_appkey: youdaoAppKey.trim(),
        vocabcatcher_translate_youdao_secret: youdaoSecret.trim(),
      },
      () => setTranslateMsg({ text: "Saved.", color: "#1f9d55" }),
    );
  };

  const saveLingvaInstance = () => {
    const trimmed = lingvaInstance.trim().replace(/\/+$/, "");
    chrome.storage.sync.set(
      { vocabcatcher_translate_lingva_instance: trimmed || "https://lingva.dialectapp.org" },
      () => setTranslateMsg({ text: "Saved.", color: "#1f9d55" }),
    );
  };

  const saveDeeplKey = () => {
    chrome.storage.sync.set(
      { vocabcatcher_translate_deepl_key: deeplKey.trim() },
      () => setTranslateMsg({ text: "Saved.", color: "#1f9d55" }),
    );
  };

  // Switching modes takes effect immediately (background.js reads
  // vocabcatcher_data_mode fresh on every save/delete/note/sync call) — no
  // message round-trip needed, unlike the open-mode toggle below which has
  // to tell background.js to re-apply chrome.action/sidePanel settings.
  const changeDataMode = (newDataMode) => {
    if (newDataMode === dataMode) return;
    setDataMode(newDataMode);
    chrome.storage.sync.set({ vocabcatcher_data_mode: newDataMode });
  };

  React.useImperativeHandle(ref, () => ({
    focusUrlInput: () => inputRef.current && inputRef.current.focus(),
  }));

  const saveUrl = () => {
    const trimmed = url.trim();
    if (!trimmed.startsWith("https://script.google.com/")) {
      setStatusMsg({
        text: "That doesn't look like a valid Apps Script Web App URL.",
        color: "#c0392b",
      });
      return;
    }
    chrome.storage.sync.set({ webAppUrl: trimmed }, () => {
      setStatusMsg({
        text: "Saved. Syncing will resume automatically.",
        color: "#1f9d55",
      });
      chrome.runtime.sendMessage({ type: "RETRY_SYNC" });
    });
  };

  const changeOpenMode = (newMode) => {
    if (newMode === mode) return;
    setMode(newMode);
    setToggleDisabled(true);
    chrome.runtime.sendMessage({ type: "SET_OPEN_MODE", mode: newMode }, () => {
      setToggleDisabled(false);
      if (isPopup) {
        setHint({ text: "Saved — reopening…", visible: true });
        setTimeout(() => window.close(), 700);
      } else {
        const target = newMode === "popup" ? "compact popup" : "side panel";
        setHint({
          text: `Saved. Close this side panel — the next click on the toolbar icon will open the ${target}.`,
          visible: true,
        });
      }
    });
  };

  // Downloads the current local word list as JSON, then reveals it in the
  // OS file manager — the practical stand-in for "open the folder it's
  // stored in", since chrome.storage.local itself is an internal LevelDB
  // blob with no human-readable files to browse to.
  const handleExport = () => {
    chrome.runtime.sendMessage({ type: "GET_RECENT" }, (res) => {
      const items = (res && res.items) || [];
      const json = JSON.stringify(items, null, 2);
      const dataUrl = "data:application/json;charset=utf-8," + encodeURIComponent(json);
      const filename = `vocabcatcher-export-${new Date().toISOString().slice(0, 10)}.json`;
      chrome.downloads.download({ url: dataUrl, filename, saveAs: false }, (downloadId) => {
        if (downloadId != null) chrome.downloads.show(downloadId);
      });
    });
  };

  const handleImportClick = () => {
    if (importInputRef.current) importInputRef.current.click();
  };

  // Merges the picked file's words into the local log (add-only, deduped
  // by word — see background.js's importWords) rather than replacing it
  // outright, so importing on a device that already has some local words
  // can't accidentally wipe them.
  const handleImportFile = (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = ""; // allow re-picking the same file later
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      let items;
      try {
        items = JSON.parse(reader.result);
      } catch (err) {
        setImportMsg({ text: "That file isn't valid JSON.", isError: true });
        return;
      }
      if (!Array.isArray(items)) {
        setImportMsg({
          text: "Expected a JSON array of words (the format Export produces).",
          isError: true,
        });
        return;
      }
      chrome.runtime.sendMessage(
        { type: "IMPORT_WORDS", payload: { items } },
        (res) => {
          if (res && res.ok) {
            setImportMsg({
              text:
                `Imported ${res.added} word${res.added === 1 ? "" : "s"}` +
                (res.skipped ? `, skipped ${res.skipped} already saved.` : "."),
              isError: false,
            });
          } else {
            setImportMsg({ text: "Import failed.", isError: true });
          }
        },
      );
    };
    reader.readAsText(file);
  };

  const usePopup = mode === "popup";

  return html`
    <p class="settings-section-label">Data source</p>
    <div class="segmented-control" role="group" aria-label="Data source">
      <button
        type="button"
        class=${"segment" + (dataMode === "local" ? " active" : "")}
        aria-pressed=${String(dataMode === "local")}
        onClick=${() => changeDataMode("local")}>
        Local only
      </button>
      <button
        type="button"
        class=${"segment" + (dataMode === "google" ? " active" : "")}
        aria-pressed=${String(dataMode === "google")}
        onClick=${() => changeDataMode("google")}>
        Google Sheet
      </button>
    </div>
    ${dataMode === "google"
      ? html`
          <p class="hint">
            Paste your Google Apps Script Web App URL to enable Google Sheets sync.
          </p>
          <div class="input-row">
            <input
              ref=${inputRef}
              type="text"
              placeholder="https://script.google.com/macros/s/xxxxx/exec"
              value=${url}
              onInput=${(e) => setUrl(e.target.value)}
            />
            <button onClick=${saveUrl}>Save</button>
          </div>
          <p class="hint" style=${{ color: statusMsg.color || undefined }}>
            ${statusMsg.text}
          </p>
        `
      : html`
          <p class="hint">
            Words, definitions and translations are saved on this device
            only. Definitions use dictionaryapi.dev, translations use the
            service configured below, and nothing syncs across devices.
          </p>
          <div class="input-row">
            <button class="settings-outline-btn" onClick=${handleExport}>Export words</button>
            <button class="settings-outline-btn" onClick=${handleImportClick}>Import words</button>
          </div>
          <input
            ref=${importInputRef}
            type="file"
            accept="application/json,.json"
            style=${{ display: "none" }}
            onChange=${handleImportFile}
          />
          ${importMsg.text &&
          html`
            <div class=${"settings-callout" + (importMsg.isError ? " error" : "")}>
              ${importMsg.text}
            </div>
          `}
        `}
    <p class="settings-section-label">Translation service</p>
    <p class="hint">
      Used for the on-page "译 Translate" preview and every saved word's
      Chinese translation, in both data source modes. Switch here if
      translations feel slow or don't load at all.
    </p>
    <select
      class="settings-select"
      value=${translateProvider}
      onChange=${(e) => changeTranslateProvider(e.target.value)}>
      <option value="mymemory">MyMemory (free, no signup)</option>
      <option value="google">Google Translate (free, no signup)</option>
      <option value="lingva">Lingva Translate (free, no signup)</option>
      <option value="deepl">DeepL (needs a free API key)</option>
      <option value="baidu">百度翻译 Baidu (needs App ID + Secret Key)</option>
      <option value="youdao">有道翻译 Youdao (needs App Key + Secret)</option>
    </select>
    ${translateProvider === "lingva" &&
    html`
      <div class="input-row">
        <input
          type="text"
          placeholder="Lingva instance URL"
          value=${lingvaInstance}
          onInput=${(e) => setLingvaInstance(e.target.value)}
        />
        <button onClick=${saveLingvaInstance}>Save</button>
      </div>
      <p class="hint">
        A privacy-friendly Google Translate proxy — no key needed, but it
        runs on volunteer-hosted public instances with no uptime
        guarantee. If translations stop working, try a different instance
        from the list at
        <a href="https://github.com/thedaviddelta/lingva-translate" target="_blank" rel="noopener noreferrer">
          github.com/thedaviddelta/lingva-translate</a>, or self-host one.
      </p>
    `}
    ${translateProvider === "deepl" &&
    html`
      <div class="input-row">
        <input
          type="password"
          placeholder="DeepL API key"
          value=${deeplKey}
          onInput=${(e) => setDeeplKey(e.target.value)}
        />
        <button onClick=${saveDeeplKey}>Save</button>
      </div>
      <p class="hint">
        Free credentials (500k characters/month): sign up at
        <a href="https://www.deepl.com/pro-api" target="_blank" rel="noopener noreferrer">deepl.com/pro-api</a>.
        Free-tier keys ending in ":fx" are detected automatically.
      </p>
    `}
    ${translateProvider === "baidu" &&
    html`
      <input
        type="text"
        placeholder="Baidu App ID"
        value=${baiduAppId}
        onInput=${(e) => setBaiduAppId(e.target.value)}
      />
      <div class="input-row">
        <input
          type="password"
          placeholder="Baidu Secret Key"
          value=${baiduSecret}
          onInput=${(e) => setBaiduSecret(e.target.value)}
        />
        <button onClick=${saveBaiduCreds}>Save</button>
      </div>
      <p class="hint">
        Free credentials: register a "通用文本翻译" app at
        <a href="https://fanyi-api.baidu.com" target="_blank" rel="noopener noreferrer">fanyi-api.baidu.com</a>.
      </p>
    `}
    ${translateProvider === "youdao" &&
    html`
      <input
        type="text"
        placeholder="Youdao App Key"
        value=${youdaoAppKey}
        onInput=${(e) => setYoudaoAppKey(e.target.value)}
      />
      <div class="input-row">
        <input
          type="password"
          placeholder="Youdao App Secret"
          value=${youdaoSecret}
          onInput=${(e) => setYoudaoSecret(e.target.value)}
        />
        <button onClick=${saveYoudaoCreds}>Save</button>
      </div>
      <p class="hint">
        Free credentials: create a "文本翻译" application at
        <a href="https://ai.youdao.com" target="_blank" rel="noopener noreferrer">ai.youdao.com</a>.
      </p>
    `}
    ${translateMsg.text &&
    ["lingva", "deepl", "baidu", "youdao"].includes(translateProvider) &&
    html`<p class="hint" style=${{ color: translateMsg.color || undefined }}>${translateMsg.text}</p>`}
    <p class="settings-section-label">Toolbar icon opens</p>
    <div class="segmented-control" role="group" aria-label="Default open mode">
      <button
        type="button"
        class=${"segment" + (!usePopup ? " active" : "")}
        aria-pressed=${String(!usePopup)}
        disabled=${toggleDisabled}
        onClick=${() => changeOpenMode("sidepanel")}>
        Side panel
      </button>
      <button
        type="button"
        class=${"segment" + (usePopup ? " active" : "")}
        aria-pressed=${String(usePopup)}
        disabled=${toggleDisabled}
        onClick=${() => changeOpenMode("popup")}>
        Popup
      </button>
    </div>
    <p
      class="hint open-mode-hint"
      style=${{ display: hint.visible ? "block" : "none" }}>
      ${hint.text}
    </p>
  `;
});
