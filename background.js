// VocabCatcher background service worker
// Receives saved words, stores them locally, and pushes them to a
// Google Apps Script Web App endpoint that appends rows to a Google Sheet.

const QUEUE_KEY = "vocabcatcher_queue";
const DELETE_QUEUE_KEY = "vocabcatcher_delete_queue"; // words pending removal from the sheet
const NOTE_QUEUE_KEY = "vocabcatcher_note_queue"; // {word, note} edits pending delivery to the sheet
const LOG_KEY = "vocabcatcher_log"; // recent items for popup display, kept locally
const SHEET_URL_KEY = "vocabcatcher_sheet_url"; // cached spreadsheet URL, for the popup's "Open Google Sheet" link
const OPEN_MODE_KEY = "vocabcatcher_open_mode"; // "sidepanel" (default) | "popup" — which surface the toolbar icon opens
const DATA_MODE_KEY = "vocabcatcher_data_mode"; // "google" (default) | "local" — where words/definitions live

// Free, no-key-needed dictionary lookup, called directly from the client
// in both data modes (see buildDefinitionAndTranslationLocal_ below).
// Mirrors apps-script/Code.gs's getMeanings_ so both modes produce the
// same shape of definition text.
const DICTIONARY_API = "https://api.dictionaryapi.dev/api/v2/entries/en/";
const MAX_MEANINGS = 3;

// dictionaryapi.dev and the translation providers below have no fetch
// timeout of their own — measured directly, a single dictionaryapi.dev
// lookup has taken 15-20+ seconds before finally erroring out, with
// nothing to cut that short. Every network call in this file goes through
// this wrapper so a slow/unresponsive endpoint fails over quickly (to the
// existing "(...) failed" fallbacks) instead of leaving a save or preview
// hanging for tens of seconds.
async function fetchWithTimeout_(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...(options || {}), signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}
const DICTIONARY_TIMEOUT_MS = 5000;
const TRANSLATE_TIMEOUT_MS = 6000;
// Every save/delete/note-edit/list request to the user's own Google Apps
// Script Web App went through plain fetch() with no timeout at all — the
// one network call this timeout pass had missed. Apps Script Web Apps have
// a real cold-start cost (a few seconds is normal on the first hit after
// idle), so this is deliberately longer than the translation timeouts
// above rather than reusing them, but a hung/unreachable deployment still
// fails over to the retry queue in a bounded time instead of leaving
// "Save" hanging indefinitely.
const WEBAPP_TIMEOUT_MS = 10000;

// Session-scoped result cache (chrome.storage.session — survives the
// service worker being suspended/restarted, unlike a plain in-memory Map,
// but clears when the browser closes). Avoids re-running the exact same
// dictionary lookup or translation twice in a row — e.g. previewing a
// word with "译 Translate" and then saving it right after, which
// otherwise repeated the full network round trip for no reason. Only
// successful results are cached; failures are deliberately left
// uncached so a transient timeout/outage gets retried next time instead
// of being "stuck" for the rest of the session.
async function getCached_(key) {
  try {
    const data = await chrome.storage.session.get([key]);
    return data[key];
  } catch (e) {
    return undefined; // caching is a nice-to-have, never block on it
  }
}
async function setCached_(key, value) {
  try {
    await chrome.storage.session.set({ [key]: value });
  } catch (e) {
    // ignore — e.g. storage.session unavailable in an older Chrome
  }
}

// --- Translation providers ---
// MyMemory alone was both slow and, being routed through Apps Script's
// LanguageApp in "google" mode, meant every preview/save round-tripped to
// script.google.com — a Google domain that's unreliable from mainland
// China — before ever reaching a translation service. Translation now
// always happens client-side (see translateText_ below) using whichever
// provider the user picks in Settings, so users who can't reach Google
// smoothly can switch to Baidu or Youdao instead.
const TRANSLATE_PROVIDER_KEY = "vocabcatcher_translate_provider"; // "mymemory" (default) | "google" | "lingva" | "deepl" | "baidu" | "youdao"
const TRANSLATE_BAIDU_APPID_KEY = "vocabcatcher_translate_baidu_appid";
const TRANSLATE_BAIDU_SECRET_KEY = "vocabcatcher_translate_baidu_secret";
const TRANSLATE_YOUDAO_APPKEY_KEY = "vocabcatcher_translate_youdao_appkey";
const TRANSLATE_YOUDAO_SECRET_KEY = "vocabcatcher_translate_youdao_secret";
const TRANSLATE_LINGVA_INSTANCE_KEY = "vocabcatcher_translate_lingva_instance";
const TRANSLATE_DEEPL_KEY_KEY = "vocabcatcher_translate_deepl_key";

const MYMEMORY_API = "https://api.mymemory.translated.net/get";
const GOOGLE_TRANSLATE_API = "https://translate.googleapis.com/translate_a/single";
const BAIDU_TRANSLATE_API = "https://fanyi-api.baidu.com/api/trans/vip/translate";
const YOUDAO_TRANSLATE_API = "https://openapi.youdao.com/api";
// lingva.ml (the project's original demo instance) has been down for a
// while; lingva.dialectapp.org is a currently-live community instance —
// but public instances rotate in and out over time, hence the
// user-configurable URL in Settings rather than trusting this forever.
const LINGVA_DEFAULT_INSTANCE = "https://lingva.dialectapp.org";

// Short, on-page-friendly vendor names for the "0.8s · MyMemory"-style
// credit line the translate preview shows after a lookup finishes — the
// Settings dropdown's own labels carry parenthetical setup notes ("needs
// App ID + Secret Key") that don't belong in that compact footer.
const TRANSLATE_PROVIDER_LABELS = {
  mymemory: "MyMemory",
  google: "Google Translate",
  lingva: "Lingva Translate",
  deepl: "DeepL",
  baidu: "百度翻译",
  youdao: "有道翻译"
};

async function getTranslateSettings_() {
  const s = await chrome.storage.sync.get([
    TRANSLATE_PROVIDER_KEY,
    TRANSLATE_BAIDU_APPID_KEY,
    TRANSLATE_BAIDU_SECRET_KEY,
    TRANSLATE_YOUDAO_APPKEY_KEY,
    TRANSLATE_YOUDAO_SECRET_KEY,
    TRANSLATE_LINGVA_INSTANCE_KEY,
    TRANSLATE_DEEPL_KEY_KEY
  ]);
  return {
    provider: s[TRANSLATE_PROVIDER_KEY] || "mymemory",
    baiduAppId: s[TRANSLATE_BAIDU_APPID_KEY] || "",
    baiduSecret: s[TRANSLATE_BAIDU_SECRET_KEY] || "",
    youdaoAppKey: s[TRANSLATE_YOUDAO_APPKEY_KEY] || "",
    youdaoSecret: s[TRANSLATE_YOUDAO_SECRET_KEY] || "",
    lingvaInstance: s[TRANSLATE_LINGVA_INSTANCE_KEY] || LINGVA_DEFAULT_INSTANCE,
    deeplKey: s[TRANSLATE_DEEPL_KEY_KEY] || ""
  };
}

async function translateMyMemory_(text) {
  const res = await fetchWithTimeout_(
    `${MYMEMORY_API}?q=${encodeURIComponent(text)}&langpair=en|zh-CN`,
    undefined,
    TRANSLATE_TIMEOUT_MS
  );
  if (!res.ok) throw new Error("mymemory http " + res.status);
  const data = await res.json();
  return (data && data.responseData && data.responseData.translatedText) || "";
}

// Unofficial, keyless endpoint used by many free tools — same service
// Apps Script's LanguageApp calls under the hood, just reached directly.
// Still a Google domain, so it won't help users who can't reach Google at
// all, but it's fast for everyone else.
async function translateGoogleUnofficial_(text) {
  const url = `${GOOGLE_TRANSLATE_API}?client=gtx&sl=en&tl=zh-CN&dt=t&q=${encodeURIComponent(text)}`;
  const res = await fetchWithTimeout_(url, undefined, TRANSLATE_TIMEOUT_MS);
  if (!res.ok) throw new Error("google http " + res.status);
  const data = await res.json();
  const segments = (data && data[0]) || [];
  return segments.map((seg) => seg[0]).join("");
}

// Baidu's general translation API — requires a free App ID + Secret Key
// from fanyi-api.baidu.com. Signature is MD5(appid + query + salt + secret).
async function translateBaidu_(text, config) {
  if (!config.baiduAppId || !config.baiduSecret) throw new Error("Baidu credentials missing");
  const salt = String(Date.now());
  const sign = md5_(config.baiduAppId + text + salt + config.baiduSecret);
  const params = new URLSearchParams({
    q: text,
    from: "en",
    to: "zh",
    appid: config.baiduAppId,
    salt,
    sign
  });
  const res = await fetchWithTimeout_(
    `${BAIDU_TRANSLATE_API}?${params.toString()}`,
    undefined,
    TRANSLATE_TIMEOUT_MS
  );
  if (!res.ok) throw new Error("baidu http " + res.status);
  const data = await res.json();
  if (data.error_code) throw new Error("baidu error " + data.error_code);
  return (data.trans_result || []).map((r) => r.dst).join(" ");
}

async function sha256Hex_(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// Youdao's v3 API truncates long inputs into its signature per their spec:
// <=20 chars use the whole string, otherwise first10+length+last10.
function youdaoSignInput_(text) {
  const len = text.length;
  return len <= 20 ? text : text.substring(0, 10) + len + text.substring(len - 10);
}

// Youdao's general translation API — requires a free App Key + App Secret
// from ai.youdao.com. Signature is SHA256(appKey + input + salt + curtime + secret).
async function translateYoudao_(text, config) {
  if (!config.youdaoAppKey || !config.youdaoSecret) throw new Error("Youdao credentials missing");
  const salt = String(Date.now());
  const curtime = String(Math.round(Date.now() / 1000));
  const input = youdaoSignInput_(text);
  const sign = await sha256Hex_(config.youdaoAppKey + input + salt + curtime + config.youdaoSecret);
  const params = new URLSearchParams({
    q: text,
    from: "en",
    to: "zh-CHS",
    appKey: config.youdaoAppKey,
    salt,
    sign,
    signType: "v3",
    curtime
  });
  const res = await fetchWithTimeout_(
    YOUDAO_TRANSLATE_API,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString()
    },
    TRANSLATE_TIMEOUT_MS
  );
  if (!res.ok) throw new Error("youdao http " + res.status);
  const data = await res.json();
  if (data.errorCode !== "0") throw new Error("youdao error " + data.errorCode);
  return (data.translation || []).join(" ");
}

// Lingva Translate — an open-source, keyless frontend that proxies to
// Google Translate through a different domain (so it can dodge a direct
// block on Google's own domains for some users, though it's ultimately
// still translating via Google under the hood). Runs as public community
// instances with no uptime guarantee, so the instance URL is user-
// configurable in Settings rather than hardcoded to one host — if the
// default stops responding, self-hosting or picking another public
// instance (see github.com/thedaviddelta/lingva-translate for a list) is
// a matter of pasting a different URL, not editing code.
async function translateLingva_(text, config) {
  const base = (config.lingvaInstance || LINGVA_DEFAULT_INSTANCE).trim().replace(/\/+$/, "");
  if (!base) throw new Error("Lingva instance URL missing");
  const url = `${base}/api/v1/en/zh/${encodeURIComponent(text)}`;
  const res = await fetchWithTimeout_(url, undefined, TRANSLATE_TIMEOUT_MS);
  if (!res.ok) throw new Error("lingva http " + res.status);
  const data = await res.json();
  if (!data || typeof data.translation !== "string") throw new Error("lingva bad response");
  return data.translation;
}

// DeepL — needs a free API key from deepl.com/pro-api (500k chars/month
// free tier), but unlike Baidu/Youdao the auth is just one header, no
// request signing. Free-tier keys conventionally end in ":fx", which
// DeepL's own official clients use to pick the free vs. paid API host —
// mirrored here so users don't have to know or care which tier they're on.
async function translateDeepL_(text, config) {
  const key = (config.deeplKey || "").trim();
  if (!key) throw new Error("DeepL API key missing");
  const isFreeKey = /:fx$/i.test(key);
  const base = isFreeKey ? "https://api-free.deepl.com" : "https://api.deepl.com";
  const params = new URLSearchParams({ text, target_lang: "ZH" });
  const res = await fetchWithTimeout_(
    `${base}/v2/translate`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `DeepL-Auth-Key ${key}`
      },
      body: params.toString()
    },
    TRANSLATE_TIMEOUT_MS
  );
  if (!res.ok) throw new Error("deepl http " + res.status);
  const data = await res.json();
  const translation = data && data.translations && data.translations[0];
  if (!translation) throw new Error("deepl bad response");
  return translation.text || "";
}

// Dispatches to whichever provider is configured in Settings, falling
// back to the same "(translation failed)" marker Code.gs uses so both
// data modes keep showing a consistent placeholder on error.
async function translateText_(text) {
  if (!text) return "";
  const config = await getTranslateSettings_();

  const cacheKey = `vc_tr_${config.provider}:${text}`;
  const cached = await getCached_(cacheKey);
  if (cached !== undefined) return cached;

  let result;
  try {
    switch (config.provider) {
      case "google":
        result = (await translateGoogleUnofficial_(text)) || "";
        break;
      case "lingva":
        result = (await translateLingva_(text, config)) || "";
        break;
      case "deepl":
        result = (await translateDeepL_(text, config)) || "";
        break;
      case "baidu":
        result = (await translateBaidu_(text, config)) || "";
        break;
      case "youdao":
        result = (await translateYoudao_(text, config)) || "";
        break;
      case "mymemory":
      default:
        result = (await translateMyMemory_(text)) || "";
        break;
    }
  } catch (e) {
    return "(translation failed)"; // not cached, so a retry later isn't stuck repeating this
  }

  await setCached_(cacheKey, result);
  return result;
}

// Public-domain MD5 (RFC 1321), needed for Baidu's request signature —
// the Web Crypto API (available for SHA-256 below) deliberately omits MD5.
function md5_(str) {
  function rotateLeft(lValue, iShiftBits) {
    return (lValue << iShiftBits) | (lValue >>> (32 - iShiftBits));
  }
  function addUnsigned(lX, lY) {
    const lX8 = lX & 0x80000000;
    const lY8 = lY & 0x80000000;
    const lX4 = lX & 0x40000000;
    const lY4 = lY & 0x40000000;
    const lResult = (lX & 0x3fffffff) + (lY & 0x3fffffff);
    if (lX4 & lY4) return lResult ^ 0x80000000 ^ lX8 ^ lY8;
    if (lX4 | lY4) {
      if (lResult & 0x40000000) return lResult ^ 0xc0000000 ^ lX8 ^ lY8;
      return lResult ^ 0x40000000 ^ lX8 ^ lY8;
    }
    return lResult ^ lX8 ^ lY8;
  }
  function F(x, y, z) { return (x & y) | (~x & z); }
  function G(x, y, z) { return (x & z) | (y & ~z); }
  function H(x, y, z) { return x ^ y ^ z; }
  function I(x, y, z) { return y ^ (x | ~z); }
  function FF(a, b, c, d, x, s, ac) {
    a = addUnsigned(a, addUnsigned(addUnsigned(F(b, c, d), x), ac));
    return addUnsigned(rotateLeft(a, s), b);
  }
  function GG(a, b, c, d, x, s, ac) {
    a = addUnsigned(a, addUnsigned(addUnsigned(G(b, c, d), x), ac));
    return addUnsigned(rotateLeft(a, s), b);
  }
  function HH(a, b, c, d, x, s, ac) {
    a = addUnsigned(a, addUnsigned(addUnsigned(H(b, c, d), x), ac));
    return addUnsigned(rotateLeft(a, s), b);
  }
  function II(a, b, c, d, x, s, ac) {
    a = addUnsigned(a, addUnsigned(addUnsigned(I(b, c, d), x), ac));
    return addUnsigned(rotateLeft(a, s), b);
  }
  function convertToWordArray(str) {
    let lWordCount;
    const lMessageLength = str.length;
    const lNumberOfWordsTemp1 = lMessageLength + 8;
    const lNumberOfWordsTemp2 = (lNumberOfWordsTemp1 - (lNumberOfWordsTemp1 % 64)) / 64;
    const lNumberOfWords = (lNumberOfWordsTemp2 + 1) * 16;
    const lWordArray = new Array(lNumberOfWords - 1);
    let lBytePosition = 0;
    let lByteCount = 0;
    while (lByteCount < lMessageLength) {
      lWordCount = (lByteCount - (lByteCount % 4)) / 4;
      lBytePosition = (lByteCount % 4) * 8;
      lWordArray[lWordCount] = lWordArray[lWordCount] | (str.charCodeAt(lByteCount) << lBytePosition);
      lByteCount++;
    }
    lWordCount = (lByteCount - (lByteCount % 4)) / 4;
    lBytePosition = (lByteCount % 4) * 8;
    lWordArray[lWordCount] = lWordArray[lWordCount] | (0x80 << lBytePosition);
    lWordArray[lNumberOfWords - 2] = lMessageLength << 3;
    lWordArray[lNumberOfWords - 1] = lMessageLength >>> 29;
    return lWordArray;
  }
  function wordToHex(lValue) {
    let wordToHexValue = "", wordToHexValueTemp = "", lByte, lCount;
    for (lCount = 0; lCount <= 3; lCount++) {
      lByte = (lValue >>> (lCount * 8)) & 255;
      wordToHexValueTemp = "0" + lByte.toString(16);
      wordToHexValue += wordToHexValueTemp.substr(wordToHexValueTemp.length - 2, 2);
    }
    return wordToHexValue;
  }
  function utf8Encode(string) {
    return unescape(encodeURIComponent(string));
  }

  let x = [];
  let k, AA, BB, CC, DD, a, b, c, d;
  const S11 = 7, S12 = 12, S13 = 17, S14 = 22;
  const S21 = 5, S22 = 9, S23 = 14, S24 = 20;
  const S31 = 4, S32 = 11, S33 = 16, S34 = 23;
  const S41 = 6, S42 = 10, S43 = 15, S44 = 21;

  str = utf8Encode(str);
  x = convertToWordArray(str);
  a = 0x67452301; b = 0xefcdab89; c = 0x98badcfe; d = 0x10325476;

  for (k = 0; k < x.length; k += 16) {
    AA = a; BB = b; CC = c; DD = d;
    a = FF(a, b, c, d, x[k + 0], S11, 0xd76aa478);
    d = FF(d, a, b, c, x[k + 1], S12, 0xe8c7b756);
    c = FF(c, d, a, b, x[k + 2], S13, 0x242070db);
    b = FF(b, c, d, a, x[k + 3], S14, 0xc1bdceee);
    a = FF(a, b, c, d, x[k + 4], S11, 0xf57c0faf);
    d = FF(d, a, b, c, x[k + 5], S12, 0x4787c62a);
    c = FF(c, d, a, b, x[k + 6], S13, 0xa8304613);
    b = FF(b, c, d, a, x[k + 7], S14, 0xfd469501);
    a = FF(a, b, c, d, x[k + 8], S11, 0x698098d8);
    d = FF(d, a, b, c, x[k + 9], S12, 0x8b44f7af);
    c = FF(c, d, a, b, x[k + 10], S13, 0xffff5bb1);
    b = FF(b, c, d, a, x[k + 11], S14, 0x895cd7be);
    a = FF(a, b, c, d, x[k + 12], S11, 0x6b901122);
    d = FF(d, a, b, c, x[k + 13], S12, 0xfd987193);
    c = FF(c, d, a, b, x[k + 14], S13, 0xa679438e);
    b = FF(b, c, d, a, x[k + 15], S14, 0x49b40821);
    a = GG(a, b, c, d, x[k + 1], S21, 0xf61e2562);
    d = GG(d, a, b, c, x[k + 6], S22, 0xc040b340);
    c = GG(c, d, a, b, x[k + 11], S23, 0x265e5a51);
    b = GG(b, c, d, a, x[k + 0], S24, 0xe9b6c7aa);
    a = GG(a, b, c, d, x[k + 5], S21, 0xd62f105d);
    d = GG(d, a, b, c, x[k + 10], S22, 0x2441453);
    c = GG(c, d, a, b, x[k + 15], S23, 0xd8a1e681);
    b = GG(b, c, d, a, x[k + 4], S24, 0xe7d3fbc8);
    a = GG(a, b, c, d, x[k + 9], S21, 0x21e1cde6);
    d = GG(d, a, b, c, x[k + 14], S22, 0xc33707d6);
    c = GG(c, d, a, b, x[k + 3], S23, 0xf4d50d87);
    b = GG(b, c, d, a, x[k + 8], S24, 0x455a14ed);
    a = GG(a, b, c, d, x[k + 13], S21, 0xa9e3e905);
    d = GG(d, a, b, c, x[k + 2], S22, 0xfcefa3f8);
    c = GG(c, d, a, b, x[k + 7], S23, 0x676f02d9);
    b = GG(b, c, d, a, x[k + 12], S24, 0x8d2a4c8a);
    a = HH(a, b, c, d, x[k + 5], S31, 0xfffa3942);
    d = HH(d, a, b, c, x[k + 8], S32, 0x8771f681);
    c = HH(c, d, a, b, x[k + 11], S33, 0x6d9d6122);
    b = HH(b, c, d, a, x[k + 14], S34, 0xfde5380c);
    a = HH(a, b, c, d, x[k + 1], S31, 0xa4beea44);
    d = HH(d, a, b, c, x[k + 4], S32, 0x4bdecfa9);
    c = HH(c, d, a, b, x[k + 7], S33, 0xf6bb4b60);
    b = HH(b, c, d, a, x[k + 10], S34, 0xbebfbc70);
    a = HH(a, b, c, d, x[k + 13], S31, 0x289b7ec6);
    d = HH(d, a, b, c, x[k + 0], S32, 0xeaa127fa);
    c = HH(c, d, a, b, x[k + 3], S33, 0xd4ef3085);
    b = HH(b, c, d, a, x[k + 6], S34, 0x4881d05);
    a = HH(a, b, c, d, x[k + 9], S31, 0xd9d4d039);
    d = HH(d, a, b, c, x[k + 12], S32, 0xe6db99e5);
    c = HH(c, d, a, b, x[k + 15], S33, 0x1fa27cf8);
    b = HH(b, c, d, a, x[k + 2], S34, 0xc4ac5665);
    a = II(a, b, c, d, x[k + 0], S41, 0xf4292244);
    d = II(d, a, b, c, x[k + 7], S42, 0x432aff97);
    c = II(c, d, a, b, x[k + 14], S43, 0xab9423a7);
    b = II(b, c, d, a, x[k + 5], S44, 0xfc93a039);
    a = II(a, b, c, d, x[k + 12], S41, 0x655b59c3);
    d = II(d, a, b, c, x[k + 3], S42, 0x8f0ccc92);
    c = II(c, d, a, b, x[k + 10], S43, 0xffeff47d);
    b = II(b, c, d, a, x[k + 1], S44, 0x85845dd1);
    a = II(a, b, c, d, x[k + 8], S41, 0x6fa87e4f);
    d = II(d, a, b, c, x[k + 15], S42, 0xfe2ce6e0);
    c = II(c, d, a, b, x[k + 6], S43, 0xa3014314);
    b = II(b, c, d, a, x[k + 13], S44, 0x4e0811a1);
    a = II(a, b, c, d, x[k + 4], S41, 0xf7537e82);
    d = II(d, a, b, c, x[k + 11], S42, 0xbd3af235);
    c = II(c, d, a, b, x[k + 2], S43, 0x2ad7d2bb);
    b = II(b, c, d, a, x[k + 9], S44, 0xeb86d391);
    a = addUnsigned(a, AA);
    b = addUnsigned(b, BB);
    c = addUnsigned(c, CC);
    d = addUnsigned(d, DD);
  }

  return (wordToHex(a) + wordToHex(b) + wordToHex(c) + wordToHex(d)).toLowerCase();
}

async function getDataMode_() {
  const settings = await chrome.storage.sync.get([DATA_MODE_KEY]);
  return settings[DATA_MODE_KEY] === "local" ? "local" : "google";
}

// Words currently mid-delete. flushQueue() checks this before sending a
// queued save — otherwise a save that was queued moments earlier (e.g.
// while offline) can slip through and resurrect the row in the sheet
// right after (or during) a delete for that same word, since the queue
// snapshot flushQueue reads at the top of its loop can't see a delete
// that happens concurrently.
const wordsPendingDeletion = new Set();

// --- Context menu: right-click "Save to VocabCatcher" ---
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "vocabcatcher-save-selection",
    title: 'Save "%s" to VocabCatcher',
    contexts: ["selection"]
  });
  applyOpenMode();
});
chrome.runtime.onStartup.addListener(applyOpenMode);

// Neither manifest declares a default_popup — instead this toggles the
// action between the two ways of opening its UI, based on the user's
// Settings choice:
//   - "popup": setPopup registers popup.html, so clicking the toolbar
//     icon always shows the compact popup.
//   - "sidepanel" (default): setPopup is cleared and
//     setPanelBehavior({openPanelOnActionClick:true}) makes that same
//     click open the side panel directly instead.
// Either way, the compact popup's own "Open side panel" button and the
// side panel's own Settings link stay independently reachable regardless
// of which mode is active.
//
// Setting a popup does NOT implicitly cancel openPanelOnActionClick —
// that's a separate flag Chrome keeps around, and once it's been set to
// true it keeps opening the side panel on icon click even with a popup
// registered (this is what made switching to "popup" mode silently not
// work). So the popup branch must explicitly flip it back to false, not
// just leave it as whatever it was before.
async function applyOpenMode() {
  const data = await chrome.storage.sync.get([OPEN_MODE_KEY]);
  const usePopup = data[OPEN_MODE_KEY] === "popup";
  if (usePopup) {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
    await chrome.action.setPopup({ popup: "popup.html" });
  } else {
    await chrome.action.setPopup({ popup: "" });
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "vocabcatcher-save-selection" && info.selectionText) {
    saveWord({
      word: info.selectionText,
      context: info.selectionText,
      url: tab ? tab.url : "",
      title: tab ? tab.title : ""
    });
  }
});

// --- Message listener from content script / popup ---
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "SAVE_WORD") {
    saveWord(message.payload).then((result) => sendResponse(result));
    return true; // async response
  } else if (message.type === "GET_RECENT") {
    chrome.storage.local.get([LOG_KEY], (data) => {
      sendResponse({ items: data[LOG_KEY] || [] });
    });
    return true; // async response
  } else if (message.type === "RETRY_SYNC") {
    flushQueue().then(() => sendResponse({ ok: true }));
    return true;
  } else if (message.type === "DELETE_WORD") {
    deleteWord(message.payload).then((result) => sendResponse(result));
    return true; // async response
  } else if (message.type === "SET_NOTE") {
    setNote(message.payload).then((result) => sendResponse(result));
    return true; // async response
  } else if (message.type === "SYNC_WITH_SHEET") {
    syncWithSheet().then((result) => sendResponse(result));
    return true; // async response
  } else if (message.type === "FETCH_TRANSLATION") {
    fetchTranslation(message.text).then((result) => sendResponse(result));
    return true; // async response
  } else if (message.type === "IMPORT_WORDS") {
    importWords(message.payload.items).then((result) => sendResponse(result));
    return true; // async response
  } else if (message.type === "SET_OPEN_MODE") {
    chrome.storage.sync.set({ [OPEN_MODE_KEY]: message.mode }, () => {
      applyOpenMode()
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
    });
    return true; // async response
  }
});

// Computed entirely client-side (dictionary lookup + whichever translation
// provider is configured in Settings) regardless of data mode — previously
// "google" mode relayed this through the Apps Script Web App (and its
// LanguageApp-based translateToChinese_), so every preview round-tripped to
// script.google.com before ever reaching a translation service. That's both
// slower and, for users who can't reliably reach Google domains, prone to
// simply failing. Doing it locally also guarantees the preview always
// matches what saveWord() below actually stores.
async function fetchTranslation(text) {
  const [result, config] = await Promise.all([
    buildDefinitionAndTranslationLocal_(text),
    getTranslateSettings_()
  ]);
  return {
    ...result,
    failed: false,
    provider: TRANSLATE_PROVIDER_LABELS[config.provider] || config.provider
  };
}

// --- Local data mode: same dictionary+translation shape as
// apps-script/Code.gs, called directly from the client instead of relayed
// through a Google Apps Script Web App. dictionaryapi.dev and MyMemory are
// both free/keyless third-party services (neither is Google), so this mode
// needs no backend and no account of any kind.
async function getMeaningsLocal_(text) {
  const trimmed = (text || "").trim();
  if (!trimmed || trimmed.split(/\s+/).length > 1) return { meanings: [], failed: false };

  const cacheKey = "vc_dict_" + trimmed.toLowerCase();
  const cached = await getCached_(cacheKey);
  if (cached !== undefined) return cached;

  try {
    const res = await fetchWithTimeout_(
      DICTIONARY_API + encodeURIComponent(trimmed),
      undefined,
      DICTIONARY_TIMEOUT_MS
    );
    if (res.status === 404) {
      // Word genuinely not in the dictionary — cached too, since this is
      // a real answer (not a transient failure) and won't change later.
      const result = { meanings: [], failed: false };
      await setCached_(cacheKey, result);
      return result;
    }
    if (!res.ok) return { meanings: [], failed: true };
    const json = await res.json().catch(() => null);
    const meaningsRaw = (json && json[0] && json[0].meanings) || [];
    const results = [];
    for (const meaning of meaningsRaw) {
      const pos = meaning.partOfSpeech;
      for (const def of meaning.definitions || []) {
        if (!def.definition) continue;
        results.push({ pos, definition: def.definition });
        if (results.length >= MAX_MEANINGS) {
          const result = { meanings: results, failed: false };
          await setCached_(cacheKey, result);
          return result;
        }
      }
    }
    const result = { meanings: results, failed: false };
    await setCached_(cacheKey, result);
    return result;
  } catch (e) {
    return { meanings: [], failed: true }; // not cached — a timeout/outage is worth retrying next time
  }
}

async function translateToChineseLocal_(text) {
  if (!text) return "";
  return translateText_(text);
}

// Mirrors apps-script/Code.gs's buildDefinitionAndTranslation_.
async function buildDefinitionAndTranslationLocal_(word) {
  const lookup = await getMeaningsLocal_(word);
  if (lookup.failed) {
    return { definition: "(dictionary lookup failed)", translation: await translateToChineseLocal_(word) };
  }
  if (lookup.meanings.length > 0) {
    const translations = await Promise.all(
      lookup.meanings.map((m) => translateToChineseLocal_(m.definition))
    );
    return {
      definition: lookup.meanings.map((m, i) => `${i + 1}. (${m.pos}) ${m.definition}`).join("  "),
      translation: translations.map((t, i) => `${i + 1}. ${t}`).join("  ")
    };
  }
  return { definition: "", translation: await translateToChineseLocal_(word) };
}

async function isDuplicateLocal_(word) {
  const wordLower = word.trim().toLowerCase();
  const localData = await chrome.storage.local.get([LOG_KEY]);
  const log = localData[LOG_KEY] || [];
  return log.some((item) => (item.word || "").trim().toLowerCase() === wordLower);
}

async function addToLocalLog_(item) {
  const localData = await chrome.storage.local.get([LOG_KEY]);
  const log = localData[LOG_KEY] || [];
  log.unshift(item);
  await chrome.storage.local.set({ [LOG_KEY]: log.slice(0, 200) });
}

// Patches (or, with updates === null, removes) the log entry identified by
// word+savedAt — savedAt disambiguates a rapid re-save of the same word
// from the specific optimistic entry a given saveWord() call is trying to
// finish, so two overlapping saves of the same word can't cross-patch each
// other. A no-op if the entry is already gone (e.g. deleted while this was
// still in flight) rather than resurrecting it.
async function patchLocalLogEntry_(word, savedAt, updates) {
  const wordLower = word.trim().toLowerCase();
  const localData = await chrome.storage.local.get([LOG_KEY]);
  let log = localData[LOG_KEY] || [];
  const matches = (item) => (item.word || "").trim().toLowerCase() === wordLower && item.savedAt === savedAt;
  if (updates === null) {
    log = log.filter((item) => !matches(item));
  } else {
    const item = log.find(matches);
    if (!item) return;
    Object.assign(item, updates);
  }
  await chrome.storage.local.set({ [LOG_KEY]: log });
}

// The dictionary+translation lookup is the only slow part of a "local"
// mode save (no server round trip at all) — runs after saveWord() has
// already responded, patching in the real definition/translation once
// ready instead of making "Add" wait on it.
async function finishLocalSave_(word, savedAt) {
  const { definition, translation } = await buildDefinitionAndTranslationLocal_(word);
  await patchLocalLogEntry_(word, savedAt, { definition, translation });
}

// Runs everything slow about a "Google Sheet" mode save — the dictionary+
// translation lookup AND the Apps Script round trip — after saveWord() has
// already responded and shown the word in the list. Unlike local mode,
// whether this word is actually a duplicate can only be confirmed once the
// sheet (the source of truth) answers, so the optimistic entry saveWord()
// added is removed again here if it turns out to be one — a brief,
// self-correcting flash instead of making every save wait on that answer
// up front.
async function finishGoogleSave_(word, syncItem, savedAt) {
  const built = await buildDefinitionAndTranslationLocal_(word);
  syncItem.definition = built.definition;
  syncItem.translation = built.translation;

  let definition = built.definition;
  let translation = built.translation;
  let duplicate = false;
  let delivered = false;

  const wordLower = word.toLowerCase();
  const settings = await chrome.storage.sync.get(["webAppUrl"]);
  const webAppUrl = settings.webAppUrl;

  // A delete for this exact word raced ahead while the lookup above was
  // running — same guard flushQueue() uses, so this save doesn't resurrect
  // a row that's about to be (or just was) removed.
  if (webAppUrl && !wordsPendingDeletion.has(wordLower)) {
    try {
      const res = await fetchWithTimeout_(
        webAppUrl,
        {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=utf-8" },
          body: JSON.stringify(syncItem)
        },
        WEBAPP_TIMEOUT_MS
      );
      if (res.ok) {
        delivered = true;
        const data = await res.json().catch(() => null);
        if (data && data.status === "duplicate-skipped") {
          duplicate = true;
        } else if (data) {
          // Only overrides the client-computed values above if the
          // (possibly not-yet-redeployed) Web App actually echoes back
          // something — keeps what's shown locally in sync with what
          // really ended up in the sheet either way.
          if (data.definition) definition = data.definition;
          if (data.translation) translation = data.translation;
        }
      }
    } catch (e) {
      // offline or unreachable — fall through and queue for later retry
    }
  }

  if (duplicate) {
    await patchLocalLogEntry_(word, savedAt, null);
    return;
  }

  await patchLocalLogEntry_(word, savedAt, { definition, translation });

  if (!delivered) {
    // Not configured yet, or the direct send above failed — queue it so
    // the retry alarm (or RETRY_SYNC) can pick it up later.
    const queueData = await chrome.storage.local.get([QUEUE_KEY]);
    const queue = queueData[QUEUE_KEY] || [];
    queue.push(syncItem);
    await chrome.storage.local.set({ [QUEUE_KEY]: queue });
    flushQueue();
  }
}

// Responds as soon as the word is safely in the local list — the
// dictionary lookup, translation, and (in "Google Sheet" mode) the Apps
// Script round trip used to all block this response, which is what made
// "Save" itself feel slow even when everything was working normally, on
// top of ever being slow when something wasn't. finishLocalSave_/
// finishGoogleSave_ (above) do that work afterward and patch the same log
// entry in place — the side panel already listens for vocabcatcher_log
// storage changes (see sidepanel-app.js), so the definition/translation
// filling in a moment later needs no extra plumbing here.
async function saveWord(payload) {
  const word = (payload.word || "").trim();
  const savedAt = new Date().toISOString();

  // Kept locally (url/title) so the popup's recent list can still show
  // where a word came from, even though these are NOT sent to the sheet.
  const localItem = {
    word: word,
    context: payload.context || word,
    definition: "",
    translation: "",
    note: "",
    url: payload.url || "",
    title: payload.title || "",
    savedAt: savedAt
  };

  // What actually gets sent to Google Sheets — no URL/title, per user request.
  const syncItem = {
    word: word,
    context: payload.context || word,
    savedAt: savedAt
  };

  const dataMode = await getDataMode_();

  if (dataMode === "local") {
    // Local dedup is a plain local-storage read — fast and, unlike the
    // Google Sheet path, actually trustworthy up front (see isDuplicateLocal_
    // and finishGoogleSave_'s own comment on why that path can't do the
    // same), so it's still worth checking before ever touching the list.
    if (await isDuplicateLocal_(word)) {
      return { ok: true, duplicate: true };
    }
    await addToLocalLog_(localItem);
    finishLocalSave_(word, savedAt).catch((e) => console.error("finishLocalSave_ failed", e));
  } else {
    await addToLocalLog_(localItem);
    finishGoogleSave_(word, syncItem, savedAt).catch((e) => console.error("finishGoogleSave_ failed", e));
  }

  // Badge feedback
  chrome.action.setBadgeText({ text: "✓" });
  chrome.action.setBadgeBackgroundColor({ color: "#1f9d55" });
  setTimeout(() => chrome.action.setBadgeText({ text: "" }), 1500);

  return { ok: true, duplicate: false };
}

async function flushQueue() {
  if ((await getDataMode_()) === "local") return; // nothing external to flush to

  const settings = await chrome.storage.sync.get(["webAppUrl"]);
  const webAppUrl = settings.webAppUrl;
  if (!webAppUrl) return; // not configured yet, items stay queued locally

  const data = await chrome.storage.local.get([QUEUE_KEY]);
  let queue = data[QUEUE_KEY] || [];
  if (queue.length > 0) {
    const stillQueued = [];
    for (const item of queue) {
      const itemWord = (item.word || "").trim().toLowerCase();
      if (wordsPendingDeletion.has(itemWord)) {
        // A delete for this exact word is in flight right now — drop the
        // stale queued save instead of re-adding a row that's about to
        // be (or just was) removed.
        continue;
      }
      try {
        const res = await fetchWithTimeout_(
          webAppUrl,
          {
            method: "POST",
            headers: { "Content-Type": "text/plain;charset=utf-8" },
            body: JSON.stringify(item)
          },
          WEBAPP_TIMEOUT_MS
        );
        if (!res.ok) {
          stillQueued.push(item);
        }
      } catch (e) {
        stillQueued.push(item);
      }
    }
    await chrome.storage.local.set({ [QUEUE_KEY]: stillQueued });
  }

  const deleteData = await chrome.storage.local.get([DELETE_QUEUE_KEY]);
  let deleteQueue = deleteData[DELETE_QUEUE_KEY] || [];
  if (deleteQueue.length > 0) {
    const stillQueuedDeletes = [];
    for (const word of deleteQueue) {
      try {
        const res = await fetchWithTimeout_(
          webAppUrl,
          {
            method: "POST",
            headers: { "Content-Type": "text/plain;charset=utf-8" },
            body: JSON.stringify({ action: "delete", word })
          },
          WEBAPP_TIMEOUT_MS
        );
        if (!res.ok) {
          stillQueuedDeletes.push(word);
        }
      } catch (e) {
        stillQueuedDeletes.push(word);
      }
    }
    await chrome.storage.local.set({ [DELETE_QUEUE_KEY]: stillQueuedDeletes });
  }

  const noteData = await chrome.storage.local.get([NOTE_QUEUE_KEY]);
  let noteQueue = noteData[NOTE_QUEUE_KEY] || [];
  if (noteQueue.length > 0) {
    const stillQueuedNotes = [];
    for (const entry of noteQueue) {
      try {
        const res = await fetchWithTimeout_(
          webAppUrl,
          {
            method: "POST",
            headers: { "Content-Type": "text/plain;charset=utf-8" },
            body: JSON.stringify({ action: "note", word: entry.word, note: entry.note })
          },
          WEBAPP_TIMEOUT_MS
        );
        if (!res.ok) {
          stillQueuedNotes.push(entry);
        }
      } catch (e) {
        stillQueuedNotes.push(entry);
      }
    }
    await chrome.storage.local.set({ [NOTE_QUEUE_KEY]: stillQueuedNotes });
  }
}

// Removes a word both locally (recent log + any pending save queued for
// it) and from the sheet. If the sheet can't be reached right now, the
// word is queued so the retry alarm/RETRY_SYNC picks it up later — same
// pattern as saveWord's queueing, just for deletes.
async function deleteWord(payload) {
  const word = (payload.word || "").trim();
  const wordLower = word.toLowerCase();
  wordsPendingDeletion.add(wordLower);

  try {
    const localData = await chrome.storage.local.get([LOG_KEY]);
    const log = (localData[LOG_KEY] || []).filter(
      (item) => (item.word || "").trim().toLowerCase() !== wordLower
    );
    await chrome.storage.local.set({ [LOG_KEY]: log });

    const queueData = await chrome.storage.local.get([QUEUE_KEY]);
    const queue = (queueData[QUEUE_KEY] || []).filter(
      (item) => (item.word || "").trim().toLowerCase() !== wordLower
    );
    await chrome.storage.local.set({ [QUEUE_KEY]: queue });

    const dataMode = await getDataMode_();
    let delivered = dataMode === "local"; // nothing external to deliver to

    if (dataMode === "google") {
      const settings = await chrome.storage.sync.get(["webAppUrl"]);
      const webAppUrl = settings.webAppUrl;
      if (webAppUrl) {
        try {
          const res = await fetchWithTimeout_(
            webAppUrl,
            {
              method: "POST",
              headers: { "Content-Type": "text/plain;charset=utf-8" },
              body: JSON.stringify({ action: "delete", word })
            },
            WEBAPP_TIMEOUT_MS
          );
          delivered = res.ok;
        } catch (e) {
          // offline or unreachable — fall through and queue for later retry
        }
      }
    }

    if (!delivered) {
      const deleteData = await chrome.storage.local.get([DELETE_QUEUE_KEY]);
      const deleteQueue = deleteData[DELETE_QUEUE_KEY] || [];
      deleteQueue.push(word);
      await chrome.storage.local.set({ [DELETE_QUEUE_KEY]: deleteQueue });
    }

    return { ok: true, delivered };
  } finally {
    wordsPendingDeletion.delete(wordLower);
  }
}

// Updates a word's freeform note both locally and on the sheet. If the
// sheet can't be reached right now, queues the edit for the retry
// alarm/RETRY_SYNC — replacing any earlier queued edit for the same word
// rather than stacking them, since only the latest note matters.
async function setNote(payload) {
  const word = (payload.word || "").trim();
  const wordLower = word.toLowerCase();
  const note = (payload.note || "").trim();

  const localData = await chrome.storage.local.get([LOG_KEY]);
  const log = localData[LOG_KEY] || [];
  const item = log.find((i) => (i.word || "").trim().toLowerCase() === wordLower);
  if (item) {
    item.note = note;
    await chrome.storage.local.set({ [LOG_KEY]: log });
  }

  const dataMode = await getDataMode_();
  let delivered = dataMode === "local"; // nothing external to deliver to

  if (dataMode === "google") {
    const settings = await chrome.storage.sync.get(["webAppUrl"]);
    const webAppUrl = settings.webAppUrl;
    if (webAppUrl) {
      try {
        const res = await fetchWithTimeout_(
          webAppUrl,
          {
            method: "POST",
            headers: { "Content-Type": "text/plain;charset=utf-8" },
            body: JSON.stringify({ action: "note", word, note })
          },
          WEBAPP_TIMEOUT_MS
        );
        delivered = res.ok;
      } catch (e) {
        // offline or unreachable — fall through and queue for later retry
      }
    }
  }

  if (!delivered) {
    const noteData = await chrome.storage.local.get([NOTE_QUEUE_KEY]);
    const noteQueue = (noteData[NOTE_QUEUE_KEY] || []).filter(
      (entry) => (entry.word || "").trim().toLowerCase() !== wordLower
    );
    noteQueue.push({ word, note });
    await chrome.storage.local.set({ [NOTE_QUEUE_KEY]: noteQueue });
  }

  return { ok: true, delivered };
}

// Fetches the sheet's full current word list (source of truth). Returns
// null if not configured or unreachable, so callers can tell "nothing to
// sync against right now" apart from "the sheet is genuinely empty".
// Also caches the spreadsheet's own URL (SHEET_URL_KEY) as a side effect —
// the popup's "Open Google Sheet" link reads that instead of re-fetching,
// since the Web App URL itself doesn't reveal the spreadsheet's URL.
async function fetchSheetWords() {
  if ((await getDataMode_()) === "local") return null; // local mode has no sheet to fetch

  const settings = await chrome.storage.sync.get(["webAppUrl"]);
  const webAppUrl = settings.webAppUrl;
  if (!webAppUrl) return null;

  try {
    const res = await fetchWithTimeout_(
      webAppUrl,
      {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ action: "list" })
      },
      WEBAPP_TIMEOUT_MS
    );
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (!data || data.status !== "ok" || !Array.isArray(data.items)) return null;
    if (data.sheetUrl) await chrome.storage.local.set({ [SHEET_URL_KEY]: data.sheetUrl });
    return data.items;
  } catch (e) {
    return null;
  }
}

// Adds anything the sheet has that this device's local cache is missing
// (e.g. saved from another device/profile sharing the same sheet, or a
// row added directly in Google Sheets). Deliberately add-only: a word
// present locally but momentarily absent from the fetched sheet list is
// left alone rather than removed, because a bad/incomplete list response
// (stale deployment, transient error, wrong URL) is indistinguishable
// from a genuine deletion — and wiping the whole local cache on a false
// read is far worse than an occasional stale entry. Actual removals only
// ever happen through the explicit DELETE_WORD path.
async function syncWithSheet() {
  const sheetItems = await fetchSheetWords();
  if (sheetItems === null) return { ok: false };

  const sheetByWord = new Map(sheetItems.map((item) => [item.word.toLowerCase(), item]));

  const localData = await chrome.storage.local.get([LOG_KEY]);
  const existingLog = localData[LOG_KEY] || [];
  const existingWords = new Set(existingLog.map((item) => (item.word || "").trim().toLowerCase()));

  // Backfill a definition/translation/note for local items missing one —
  // e.g. saved while offline (definition/translation), or a note added
  // directly in the sheet, or from another device sharing it. Only fills
  // in blanks, never overwrites an existing local value — a note that's
  // already set locally might just be waiting in NOTE_QUEUE_KEY to reach
  // the sheet, and this shouldn't stomp it with stale sheet data.
  existingLog.forEach((item) => {
    const sheetItem = sheetByWord.get((item.word || "").trim().toLowerCase());
    if (!sheetItem) return;
    if (!item.definition && sheetItem.definition) item.definition = sheetItem.definition;
    if (!item.translation && sheetItem.translation) item.translation = sheetItem.translation;
    if (!item.note && sheetItem.note) item.note = sheetItem.note;
  });

  const merged = existingLog.slice();
  sheetItems.forEach((item) => {
    const w = item.word.toLowerCase();
    if (!existingWords.has(w)) {
      merged.unshift({
        word: item.word,
        context: item.context || item.word,
        definition: item.definition || "",
        translation: item.translation || "",
        note: item.note || "",
        url: "",
        title: "",
        savedAt: item.savedAt || new Date().toISOString()
      });
      existingWords.add(w);
    }
  });

  await chrome.storage.local.set({ [LOG_KEY]: merged.slice(0, 200) });
  return { ok: true };
}

// Merges a previously exported word list back into the local log — used by
// local data mode's Import button (Settings). Add-only and dedup-by-word
// like syncWithSheet's merge, but the source is a file the user picked
// instead of a live sheet, so a bad/incomplete file just yields 0 added
// rather than needing to be told apart from "nothing to sync yet".
async function importWords(items) {
  if (!Array.isArray(items)) return { ok: false, added: 0, skipped: 0 };

  const localData = await chrome.storage.local.get([LOG_KEY]);
  const existingLog = localData[LOG_KEY] || [];
  const existingWords = new Set(existingLog.map((item) => (item.word || "").trim().toLowerCase()));

  let added = 0;
  let skipped = 0;
  const merged = existingLog.slice();
  for (const raw of items) {
    const word = ((raw && raw.word) || "").toString().trim();
    if (!word) continue;
    const w = word.toLowerCase();
    if (existingWords.has(w)) {
      skipped++;
      continue;
    }
    merged.unshift({
      word: word,
      context: ((raw.context || word)).toString(),
      definition: (raw.definition || "").toString(),
      translation: (raw.translation || "").toString(),
      note: (raw.note || "").toString(),
      url: (raw.url || "").toString(),
      title: (raw.title || "").toString(),
      savedAt: raw.savedAt || new Date().toISOString()
    });
    existingWords.add(w);
    added++;
  }

  await chrome.storage.local.set({ [LOG_KEY]: merged.slice(0, 200) });
  return { ok: true, added, skipped };
}

// Retry queue every 60 seconds in case of earlier network/config issues
chrome.alarms.create("vocabcatcher-flush", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "vocabcatcher-flush") {
    flushQueue();
  }
});
