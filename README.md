# VocabCatcher

**[English](#english) | [中文](#中文)**

---

## English

A Chrome extension that lets you save unknown English words/phrases while
browsing, with automatic sync to a Google Sheet you own.

### What it does
- Select any word or phrase on any webpage → a small floating toolbar with
  **two buttons** appears:
  - **"+ Save word"** — saves it to your Google Sheet (same as before).
  - **"🔊 Translate"** — speaks the word aloud in English (via your
    browser's built-in text-to-speech) and shows a quick Chinese
    translation preview inline, WITHOUT saving it. Use this to preview a
    word before deciding whether to save it.
- Saving captures: the word/phrase, the specific comma-separated clause it
  appeared in (not the full sentence — just the clause containing the
  word), and a timestamp.
- Each saved word automatically gets:
  - Up to 3 numbered **English definitions** covering its distinct senses
    (via the free dictionaryapi.dev service — single words only;
    multi-word phrases are left blank since dictionary APIs don't cover
    phrases well).
  - A matching numbered **Chinese translation** per sense (each
    definition translated via Apps Script's built-in translate service —
    free, no API key). Phrases fall back to a single whole-phrase
    translation since there are no per-sense definitions to translate.
- Everything syncs automatically to a Google Sheet in your own Google
  account — free, no third-party server, fully under your control.
- You can also add words manually from the side panel.
- Works offline: if sync fails (no internet, not configured yet), items
  queue locally and retry automatically every minute.
- Note: the source URL and page title are NOT sent to the sheet (by
  design) — they're kept locally only, so the side panel can still show
  you where a word came from, but your sheet stays clean with just
  Date / Word / Definition / Translation / Context Clause.
- Duplicate protection: before saving, the whole Word/Phrase column is
  checked (case-insensitive), so the same word is never added twice —
  even if saved on different days, not just back-to-back.

### About "Claude checking my list weekly" (honest limitation)
This extension itself has no connection to Claude — it just writes to
your Google Sheet. If you want **Claude** to periodically review your
vocab list and use those words (annotated in Chinese) in conversation,
that's a separate, manual step for now:

1. In your Google Sheet: **File → Share → Publish to web → CSV**. Copy
   the published link.
2. Give that link to Claude in a conversation and ask it to check your
   list — Claude can fetch it live at that point.
3. True *autonomous* weekly runs (no need to ask each time) would
   require Anthropic's **Scheduled Tasks** feature in the Claude Desktop
   app / Cowork — a separate setup outside this extension, not something
   configured here.

### Setup (10 minutes, one-time)

#### Step 1 — Create the Google Sheet backend
1. Go to [sheets.google.com](https://sheets.google.com) and create a new
   blank spreadsheet. Name it whatever you like (e.g. "My Vocabulary").
2. In the sheet, go to **Extensions → Apps Script**.
3. Delete any placeholder code, then paste in the contents of
   `apps-script/Code.gs` (included in this package).
4. Click **Deploy → New deployment**.
   - Click the gear icon next to "Select type" → choose **Web app**.
   - Description: anything, e.g. "VocabCatcher receiver".
   - Execute as: **Me**.
   - Who has access: **Anyone** (this only allows *writing* to your sheet
     via this specific script URL — it does not expose the sheet itself).
5. Click **Deploy**. The first time, Google will ask you to authorize the
   script — approve it (it's your own script, running under your own
   account).
6. Copy the **Web app URL** it gives you (starts with
   `https://script.google.com/macros/s/.../exec`). You'll need this in
   Step 3.

> **Already had an older version deployed?** If you set this up before
> and are now updating to this version, paste the new `Code.gs` over the
> old code, then go to **Deploy → Manage deployments → edit (pencil
> icon) → Version: New version → Deploy**. This keeps the same URL, so
> you don't need to update the extension popup again. If your sheet
> already has old headers (Source URL / Page Title columns), either
> delete the "VocabCatcher" tab and let it regenerate on the next save,
> or manually edit row 1 to match: Date, Word/Phrase, Context Clause,
> Translation (中文).

#### Step 2 — Load the extension into Chrome
1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode** (top-right toggle).
3. Click **Load unpacked**.
4. Select this `vocab-extension` folder (the one containing
   `manifest.json`).
5. The VocabCatcher icon should appear in your toolbar. Pin it for easy
   access.

#### Step 3 — Connect the extension to your Sheet
1. Click the VocabCatcher icon in the toolbar to open the side panel.
2. Click **Settings** at the bottom, paste the Web app URL from Step 1
   into the input field, and click **Save**.
3. The status pill at the top turns green ("Synced") once configured.

> **Can't reach Google (e.g. mainland China without a VPN)?** Open
> **Settings** and flip the **Data source** toggle to **Local only**.
> Words, definitions and translations are then saved on your device only
> — dictionary lookups use dictionaryapi.dev and MyMemory instead of
> Google, so none of Steps 1/3 are needed. The tradeoff: no automatic
> cross-device sync, and no "Open Google Sheet" link — instead, Settings
> gets **Export words** (downloads your list as a JSON file and reveals
> it in Finder/Explorer) and **Import words** (merges a previously
> exported file back in, skipping anything already saved) so you can
> move words to another device or back them up by hand. You can switch
> back to Google Sheet mode anytime; each mode's words are stored
> together in the same local list.

### Using it
- Highlight any word/phrase on a webpage → click the small **"+ Save
  word"** button that pops up next to your selection.
- Or right-click a selection → **"Save '...' to VocabCatcher"**.
- Click the toolbar icon anytime to open the side panel — it stays docked
  alongside the page while you browse, and shows your recent saves, sync
  status, and a search box, or lets you manually add a word.
- Check your Google Sheet anytime — a new tab called **VocabCatcher** will
  contain columns: Date, Word/Phrase, Context Sentence, Source URL, Page
  Title.

### Sharing with others
Since it's a normal Google Sheet, you can share it the usual way (Share
button → add people, or "Anyone with the link — Viewer") to let others see
your collected vocabulary, or to collect words into a shared sheet if you
change the script's spreadsheet target.

### Notes / limitations
- Apple Notes has no public API for browser extensions to connect to
  directly, which is why this uses Google Sheets — it's free, has a real
  API, and is easy to review/sort/filter/search later. If you want the
  words in Apple Notes too, you can use Apple's **Shortcuts** app on
  Mac/iPhone with a periodic automation that reads the Google Sheet (via
  the Shortcuts "Get Contents of URL" action) and appends to a note — this
  is a small optional extra step outside the extension itself; ask if
  you'd like that Shortcut built.
- The extension only writes to the sheet; it never reads your existing
  sheet data.
- All data storage is either in your Chrome profile (local queue/recent
  list) or your own Google Sheet — nothing goes through a third-party
  server.

### Changelog
- **New:** Local-only mode gets **Export words** / **Import words**
  buttons in Settings — export downloads the local word list as JSON and
  reveals it in Finder/Explorer; import merges a previously exported file
  back in, skipping words already saved.
- **New:** Settings now has a **Data source** toggle — **Google Sheet**
  (default, unchanged) or **Local only**, which skips the Apps Script
  relay entirely and calls dictionaryapi.dev/MyMemory directly, for use
  where Google is unreachable.
- **New:** English Definition and Translation now list up to 3 numbered
  senses per word (e.g. "bank" as a financial institution vs. a
  riverbank) instead of collapsing to just the first dictionary
  definition.
- **Fix:** the context clause could fail to capture any real surrounding
  sentence on pages that wrap selected text in small inline elements
  (`<span>`, `<a>`, `<b>`, etc. — common on news sites and JS-rendered
  pages). It now climbs up to a real block-level element before
  searching for sentence boundaries.
- **Fix:** the saved "context clause" could previously grab the wrong
  clause when your selected word appeared as a substring inside a longer
  word earlier in the sentence (e.g. selecting "exact" when "exactly"
  appeared earlier). Now uses the precise DOM selection position instead
  of a plain text search, so it always matches your actual selection.
- **New:** two-button toolbar — Save word, and Translate (speaks the
  word in English + shows a quick Chinese translation preview, without
  saving it).
- **Fix:** duplicate check now scans the entire Word/Phrase column (not
  just the last row), case-insensitive.

---

## 中文

一款 Chrome 浏览器扩展 (browser extension)，让你在浏览网页时随时保存不认识的英文单词或短语，并自动同步到你自己的 Google 表格 (Google Sheet)。

### 功能说明
- 在任意网页上选中一个单词或短语 → 会弹出一个带**两个按钮**的悬浮工具栏：
  - **"+ Save word"（保存单词）** — 保存到你的 Google 表格（与之前一致）。
  - **"🔊 Translate"（翻译）** — 通过浏览器内置的文字转语音 (text-to-speech) 朗读该单词的英文发音，同时在页面上即时显示中文翻译预览（不会保存）。可以在决定是否保存之前，先用它预览一下这个词。
- 保存时会记录：单词/短语本身、它所在的那个逗号分隔的分句 (clause)（不是整句话，只是包含该单词的那一部分），以及保存时间。
- 每个保存的单词会自动附带：
  - 最多 **3 条编号的英文释义 (English Definition)**，覆盖该词的不同词义（通过免费的 dictionaryapi.dev 服务获取——仅支持单个单词，多词短语该栏留空，因为词典类 API 通常不支持短语查询）。
  - 与每条释义对应的**编号中文翻译**（每条释义都通过 Apps Script 内置的翻译服务单独翻译——免费，无需 API 密钥）。短语没有分词义的释义，因此会退回为整个短语的单一翻译。
- 所有数据自动同步到你自己 Google 账号下的表格——免费，不经过任何第三方服务器，完全由你掌控。
- 你也可以在侧边栏 (side panel) 中手动添加单词。
- 支持离线使用：如果同步失败（没有网络，或尚未配置好），条目会先在本地排队，并每分钟自动重试。
- 注意：来源网址 (URL) 和页面标题 (Page Title) **不会**被发送到表格中（这是有意设计的）——它们只保存在本地，方便你在侧边栏里查看单词来源，但你的表格本身保持简洁，只有：
  **日期 / 单词 / 释义 / 中文翻译 / 上下文分句**。
- 防重复保护：保存前会检查整列单词（不区分大小写），确保同一个单词不会被重复添加——即使是不同天保存的，也会被识别，不只是连续保存才检测。

### 关于"Claude 每周检查我的单词表"（如实说明其局限性）
这个扩展本身与 Claude 没有任何连接——它只负责把数据写入你的 Google 表格。如果你希望 **Claude** 定期查看你的单词表，并在对话中使用这些词（用中文标注），目前只能通过以下手动方式实现：

1. 在你的 Google 表格中：**文件 → 共享 → 发布到网络 → CSV**，复制生成的链接。
2. 把这个链接发给 Claude，并让它检查你的单词表——这样 Claude 才能实时读取。
3. 若要实现真正**自动化**的每周检查（无需每次手动提醒），需要用到 Anthropic 的 **Scheduled Tasks（定时任务）** 功能，该功能位于 Claude 桌面版 / Cowork 中——这是独立于本扩展之外的另一项设置，不在本项目的配置范围内。

### 安装设置（约 10 分钟，只需一次）

#### 步骤 1 — 创建 Google 表格后端
1. 打开 [sheets.google.com](https://sheets.google.com)，新建一个空白表格，随意命名（例如 "My Vocabulary"）。
2. 在表格中，进入 **扩展程序 (Extensions) → Apps Script**。
3. 删除任何占位代码，粘贴进本项目附带的 `apps-script/Code.gs` 内容。
4. 点击 **部署 (Deploy) → 新建部署**。
   - 点击"选择类型"旁的齿轮图标 → 选择 **Web 应用**。
   - 说明：随意填写，例如 "VocabCatcher receiver"。
   - 执行身份：**我**。
   - 谁可以访问：**任何人**（这只允许通过该脚本网址向你的表格*写入*数据，并不会公开表格本身）。
5. 点击 **部署**。首次部署时 Google 会要求你为脚本授权——同意即可（这是你自己的脚本，运行在你自己的账号下）。
6. 复制生成的 **Web 应用网址 (Web app URL)**（以
   `https://script.google.com/macros/s/.../exec` 开头），步骤 3 会用到。

> **之前部署过旧版本？** 如果你以前配置过，现在想更新到这个版本，把新的 `Code.gs` 覆盖粘贴到旧代码上，然后进入 **部署 → 管理部署 → 编辑（铅笔图标） → 版本：新版本 → 部署**。这样网址保持不变，无需在扩展中重新配置。如果你的表格里还留有旧的表头（Source URL / Page Title 列），要么删除 "VocabCatcher" 工作表让它在下次保存时自动重新生成，要么手动把第一行改为：Date, Word/Phrase, Context Clause, Translation (中文)。

#### 步骤 2 — 在 Chrome 中加载扩展
1. 打开 `chrome://extensions`。
2. 打开右上角的**开发者模式**开关。
3. 点击 **加载已解压的扩展程序**。
4. 选择本 `vocab-extension` 文件夹（包含 `manifest.json` 的那个）。
5. 工具栏上应该会出现 VocabCatcher 图标，可以固定它以便随时使用。

#### 步骤 3 — 将扩展连接到你的表格
1. 点击工具栏上的 VocabCatcher 图标，打开侧边栏。
2. 点击底部的 **Settings（设置）**，粘贴步骤 1 得到的 Web 应用网址，点击 **Save（保存）**。
3. 配置成功后，顶部的状态指示条会变绿（显示 "Synced"）。

> **在中国大陆等无法访问 Google 的环境下使用？** 打开 **Settings（设置）**，
> 把 **Data source（数据来源）** 切换到 **Local only（仅本地）**。这样单词、
> 释义和翻译都只保存在本设备上——释义/翻译改为直接调用 dictionaryapi.dev
> 和 MyMemory，不再经过 Google，因此不需要完成步骤 1、3。代价是没有自动跨
> 设备同步，也不会出现"Open Google Sheet"链接——取而代之的是 **Export
> words（导出）** 和 **Import words（导入）**：导出会把单词列表存成一个
> JSON 文件并在 Finder/资源管理器中定位到它，导入则会把之前导出的文件合并
> 回来（已存在的单词会自动跳过），方便你手动搬到别的设备或做备份。你可以
> 随时切换回 Google Sheet 模式，两种模式下保存的单词共用同一份本地列表。

### 使用方法
- 在网页上选中任意单词/短语 → 点击弹出的小按钮 **"+ Save word"**。
- 或者右键点击选中内容 → **"Save '...' to VocabCatcher"**。
- 随时点击工具栏图标打开侧边栏——它会停靠在页面旁边，浏览时始终可见，显示你最近保存的记录、同步状态和搜索框，也可以在这里手动添加单词。
- 随时查看你的 Google 表格——名为 **VocabCatcher** 的工作表中会包含以下列：Date, Word/Phrase, Context Sentence, Source URL, Page Title。

### 与他人共享
由于本质上就是一个普通的 Google 表格，你可以用常规方式共享它（点击"共享"按钮 → 添加成员，或设置"知道链接的任何人 — 可查看"），让其他人看到你收集的词汇；如果你修改脚本指向的表格，也可以让多人共同收集到同一张表中。

### 说明与局限性
- Apple 备忘录 (Apple Notes) 没有供浏览器扩展直接连接的公开 API，这也是本项目选用 Google 表格的原因——免费、有真实可用的 API、便于日后查看/排序/筛选/搜索。如果你也想把单词同步进 Apple 备忘录，可以在 Mac/iPhone 上用 Apple 的 **快捷指令 (Shortcuts)** App，设置一个定期自动化流程，通过"获取 URL 内容"操作读取该 Google 表格并追加到备忘录中——这是扩展本身之外的一个小型可选步骤，如果需要，我可以帮你搭建这个快捷指令。
- 该扩展只会向表格中写入数据，绝不会读取你表格中已有的其他数据。
- 所有数据要么存储在你的 Chrome 浏览器本地（队列/最近记录），要么存储在你自己的 Google 表格中——不经过任何第三方服务器。

### 更新日志
- **新增：** 仅本地模式下，设置里新增了 **Export words（导出）** / **Import
  words（导入）** 按钮——导出会把本地单词列表存成 JSON 文件并在 Finder/
  资源管理器中定位到它；导入则会把之前导出的文件合并回来，已存在的单词会
  自动跳过。
- **新增：** 设置中新增 **Data source（数据来源）** 开关——**Google Sheet**
  （默认，行为不变）或 **Local only（仅本地）**，后者完全跳过 Apps Script
  中转，直接调用 dictionaryapi.dev/MyMemory，适用于无法访问 Google 的网络
  环境。
- **新增：** 英文释义和中文翻译现在最多会列出 3 条编号的词义（例如 "bank" 既可以是银行，也可以是河岸），不再只显示词典返回的第一条释义。
- **修复：** 在一些网站（新闻站点、JS 渲染页面等常见）会把选中文字包裹在很小的行内元素（`<span>`、`<a>`、`<b>` 等）中，导致上下文分句无法正确捕获真实的周围句子。现已改为先向上查找到真正的块级元素，再定位句子边界。
- **修复：** 此前保存的"上下文分句"有时会错误地匹配到另一处更早出现的相似片段（例如选中 "exact" 时，可能误匹配到更早出现的 "exactly" 所在的分句）。现已改为使用精确的 DOM 选区位置定位，而非简单的文本搜索，因此总能匹配到你实际选中的内容。
- **新增：** 双按钮工具栏——保存单词，以及翻译（朗读英文发音 + 显示中文翻译预览，不会保存）。
- **修复：** 查重逻辑现在会扫描整列单词（而不仅仅是最后一行），且不区分大小写。
