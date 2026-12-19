// 百度贴吧个人主页原位「回帖」Tab 与回帖流面板脚本（适配 Shadowrocket http-request 与 http-response）
// 工作流：
// 1. http-response (/c/u/user/profile)：记录他人主页 UID / tieba_uid / 用户名 / portrait / 昵称 / 计数至 $persistentStore（不修改响应）
// 2. http-request (acs-*.js / radar.min.js)：剥离条件缓存头（If-None-Match / If-Modified-Since）防止 304 跳过注入
// 3. http-response (acs-*.js / radar.min.js)：原样保留原脚本，在末尾无损追加独立 IIFE，于个人主页原位挂载「回帖」Tab
// 4. http-request (/mo/q/sr-user-replies-data)：同源虚拟数据接口，未隐藏动态用户走贴吧官方 /c/u/feed/userpost，隐藏动态用户自动回退 https://tb.anova.me/getPostsNew 并并发富化吧名/时间/楼层/图片

(function () {
  const STORE_KEY = "sr_tieba_profile_cache_v1";
  const PB_TARGET_KEY = "sr_tieba_pb_target_v1";
  const TID_FORUM_KEY = "sr_tieba_tid_forum_v1";
  const PB_TARGET_TTL_MS = 8000;
  const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
  const MAX_CACHE_USERS = 20;
  const INJECT_MARKER = "__srTiebaRepliesBooted";

  // 高频普通看帖链路 (/c/f/pb/firstPage & /c/f/pb/page) 顶层极速短路：
  // 99.9% 未点击主页回帖跳楼的正常看帖/翻页场景下，直接 0 分配原样透传
  const earlyReqUrl =
    typeof $request !== "undefined" && $request && typeof $request.url === "string"
      ? $request.url
      : "";
  if (/\/c\/f\/pb\/(?:firstPage|page)(?:\?|$)/i.test(earlyReqUrl)) {
    const rawTarget =
      typeof $persistentStore !== "undefined" && $persistentStore && typeof $persistentStore.read === "function"
        ? $persistentStore.read(PB_TARGET_KEY)
        : "";
    if (!rawTarget) {
      $done({});
      return;
    }
  }

  // =========================================================================
  // 1. 纯 JS UTF-8 + RFC 1321 MD5（零外部依赖，用于贴吧移动端表单签名）
  // =========================================================================

  function utf8Bytes(str) {
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          c = ((c - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
          i++;
        }
      }
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else if (c < 0x10000) {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      } else {
        out.push(
          0xf0 | (c >> 18),
          0x80 | ((c >> 12) & 0x3f),
          0x80 | ((c >> 6) & 0x3f),
          0x80 | (c & 0x3f)
        );
      }
    }
    return out;
  }

  function md5Hex(input) {
    const bytes = utf8Bytes(String(input || ""));
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) {
      bytes.push(0);
    }
    const lowBits = bitLen >>> 0;
    const highBits = Math.floor(bitLen / 0x100000000) >>> 0;
    for (let i = 0; i < 4; i++) bytes.push((lowBits >>> (i * 8)) & 0xff);
    for (let i = 0; i < 4; i++) bytes.push((highBits >>> (i * 8)) & 0xff);

    const S = [
      7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
    ];
    const K = [
      0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
      0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
      0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
      0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
      0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
      0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
      0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
      0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
    ];

    let a0 = 0x67452301;
    let b0 = 0xefcdab89;
    let c0 = 0x98badcfe;
    let d0 = 0x10325476;

    for (let offset = 0; offset < bytes.length; offset += 64) {
      const M = new Array(16);
      for (let j = 0; j < 16; j++) {
        const idx = offset + j * 4;
        M[j] =
          (bytes[idx] |
            (bytes[idx + 1] << 8) |
            (bytes[idx + 2] << 16) |
            (bytes[idx + 3] << 24)) >>>
          0;
      }

      let A = a0;
      let B = b0;
      let C = c0;
      let D = d0;

      for (let i = 0; i < 64; i++) {
        let F = 0;
        let g = 0;
        if (i < 16) {
          F = (B & C) | (~B & D);
          g = i;
        } else if (i < 32) {
          F = (D & B) | (~D & C);
          g = (5 * i + 1) % 16;
        } else if (i < 48) {
          F = B ^ C ^ D;
          g = (3 * i + 5) % 16;
        } else {
          F = C ^ (B | ~D);
          g = (7 * i) % 16;
        }
        const sum = (A + F + K[i] + M[g]) >>> 0;
        A = D;
        D = C;
        C = B;
        const rot = ((sum << S[i]) | (sum >>> (32 - S[i]))) >>> 0;
        B = (B + rot) >>> 0;
      }

      a0 = (a0 + A) >>> 0;
      b0 = (b0 + B) >>> 0;
      c0 = (c0 + C) >>> 0;
      d0 = (d0 + D) >>> 0;
    }

    function wordToHex(w) {
      let hex = "";
      for (let i = 0; i < 4; i++) {
        const b = (w >>> (i * 8)) & 0xff;
        hex += (b < 16 ? "0" : "") + b.toString(16);
      }
      return hex;
    }

    return wordToHex(a0) + wordToHex(b0) + wordToHex(c0) + wordToHex(d0);
  }

  function signTiebaParams(params) {
    const keys = Object.keys(params).sort();
    let raw = "";
    for (const k of keys) {
      raw += k + "=" + params[k];
    }
    raw += "tiebaclient!!!";
    const signed = Object.assign({}, params);
    signed.sign = md5Hex(raw).toUpperCase();
    return signed;
  }

  function encodeForm(params) {
    return Object.keys(params)
      .map(function (k) {
        return encodeURIComponent(k) + "=" + encodeURIComponent(String(params[k]));
      })
      .join("&");
  }

  function parseQuery(urlStr) {
    const out = {};
    const qIdx = String(urlStr || "").indexOf("?");
    if (qIdx === -1) return out;
    const raw = urlStr.slice(qIdx + 1).split("#")[0];
    for (const pair of raw.split("&")) {
      if (!pair) continue;
      const eq = pair.indexOf("=");
      const k = eq === -1 ? pair : pair.slice(0, eq);
      const v = eq === -1 ? "" : pair.slice(eq + 1);
      try {
        out[decodeURIComponent(k)] = decodeURIComponent(v.replace(/\+/g, " "));
      } catch (e) {
        out[k] = v;
      }
    }
    return out;
  }

  function cleanPortrait(raw) {
    if (typeof raw !== "string") return "";
    return raw.split("?")[0].trim();
  }

  function toHttpsUrl(rawUrl) {
    if (typeof rawUrl !== "string" || !rawUrl) return "";
    return rawUrl.replace(/^http:\/\//i, "https://");
  }

  // =========================================================================
  // 2. $persistentStore 多用户 LRU 缓存管理
  // =========================================================================

  function readStore() {
    if (typeof $persistentStore === "undefined" || !$persistentStore || typeof $persistentStore.read !== "function") {
      return { users: [], latestUid: "" };
    }
    try {
      const raw = $persistentStore.read(STORE_KEY);
      if (!raw) return { users: [], latestUid: "" };
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.users)) {
        return { users: [], latestUid: "" };
      }
      return parsed;
    } catch (e) {
      return { users: [], latestUid: "" };
    }
  }

  function writeStore(storeObj) {
    if (typeof $persistentStore === "undefined" || !$persistentStore || typeof $persistentStore.write !== "function") {
      return;
    }
    try {
      $persistentStore.write(JSON.stringify(storeObj), STORE_KEY);
    } catch (e) {
      // 忽略持久化写入异常
    }
  }

  function cleanTiebaUid(raw) {
    const s = String(raw || "").trim();
    return /^\d+$/.test(s) ? s : "";
  }

  function cleanUsername(raw) {
    const s = String(raw || "").trim();
    return s && s !== "-" ? s : "";
  }

  function saveProfileRecord(nextRec) {
    if (!nextRec || (!nextRec.uid && !nextRec.tiebaUid)) return;
    const store = readStore();
    const now = Date.now();
    let existing = null;
    const kept = [];
    const nextUid = nextRec.uid ? String(nextRec.uid) : "";
    const nextTiebaUid = cleanTiebaUid(nextRec.tiebaUid);

    for (const item of store.users) {
      if (!item || typeof item !== "object" || (!item.uid && !item.tiebaUid)) continue;
      if (typeof item.ts === "number" && now - item.ts > CACHE_TTL_MS) continue;
      const sameUid = nextUid && item.uid && String(item.uid) === nextUid;
      const sameTiebaUid = nextTiebaUid && item.tiebaUid && String(item.tiebaUid) === nextTiebaUid;
      if (sameUid || sameTiebaUid) {
        if (!existing) existing = item;
        continue;
      }
      kept.push(item);
    }

    // 若本次为 1212 类轻量响应（postNum 与 threadNum 均为 0 或未携带 tieba_uid），保留此前同用户的非空字段与非零计数
    const mergedNickname =
      nextRec.nickname || nextRec.name || (existing ? existing.nickname || existing.name || "" : "");
    const merged = {
      uid: nextUid || (existing ? String(existing.uid || "") : ""),
      tiebaUid: nextTiebaUid || (existing ? cleanTiebaUid(existing.tiebaUid) : ""),
      username: cleanUsername(nextRec.username) || (existing ? cleanUsername(existing.username) : ""),
      nickname: mergedNickname,
      portrait: nextRec.portrait || (existing ? existing.portrait : ""),
      name: mergedNickname,
      postNum:
        nextRec.postNum > 0 || nextRec.threadNum > 0
          ? nextRec.postNum
          : existing
            ? existing.postNum || 0
            : 0,
      threadNum:
        nextRec.postNum > 0 || nextRec.threadNum > 0
          ? nextRec.threadNum
          : existing
            ? existing.threadNum || 0
            : 0,
      ts: now,
    };

    kept.unshift(merged);
    if (kept.length > MAX_CACHE_USERS) {
      kept.length = MAX_CACHE_USERS;
    }
    writeStore({ users: kept, latestUid: merged.uid || merged.tiebaUid });
    return merged;
  }

  function findProfileRecord(uidParam, portraitParam, nameParam, tiebaUidParam) {
    const store = readStore();
    const now = Date.now();
    const valid = store.users.filter(function (item) {
      return item && (item.uid || item.tiebaUid) && !(typeof item.ts === "number" && now - item.ts > CACHE_TTL_MS);
    });
    const cleanTuid = cleanTiebaUid(tiebaUidParam);

    function attachTiebaUid(hit) {
      if (hit && cleanTuid && !hit.tiebaUid) {
        return saveProfileRecord(Object.assign({}, hit, { tiebaUid: cleanTuid })) || hit;
      }
      return hit;
    }

    if (cleanTuid) {
      const hit = valid.find(function (u) {
        return u.tiebaUid && String(u.tiebaUid) === cleanTuid;
      });
      if (hit) return hit;
    }

    if (uidParam && /^\d+$/.test(String(uidParam))) {
      const hit = valid.find(function (u) {
        return u.uid && String(u.uid) === String(uidParam);
      });
      if (hit) return attachTiebaUid(hit);
      return {
        uid: String(uidParam),
        tiebaUid: cleanTuid,
        username: "",
        nickname: nameParam || "",
        portrait: cleanPortrait(portraitParam),
        name: nameParam || "",
        postNum: 0,
        threadNum: 0,
      };
    }

    const cp = cleanPortrait(portraitParam);
    if (cp) {
      const hit = valid.find(function (u) {
        return u.portrait && (u.portrait === cp || u.portrait.indexOf(cp) === 0 || cp.indexOf(u.portrait) === 0);
      });
      if (hit) return attachTiebaUid(hit);
    }

    if (nameParam) {
      const hit = valid.find(function (u) {
        return (u.name && u.name === nameParam) || (u.nickname && u.nickname === nameParam) || (u.username && u.username === nameParam);
      });
      if (hit) return attachTiebaUid(hit);
    }

    if (cleanTuid || cp || nameParam) {
      return {
        uid: "",
        tiebaUid: cleanTuid,
        username: "",
        nickname: nameParam || "",
        portrait: cp,
        name: nameParam || "",
        postNum: 0,
        threadNum: 0,
      };
    }

    if (store.latestUid) {
      const hit = valid.find(function (u) {
        return String(u.uid || u.tiebaUid) === String(store.latestUid);
      });
      if (hit) return hit;
    }

    return valid.length > 0 ? valid[0] : null;
  }

  // =========================================================================
  // 3. 阶段 1：记录他人个人主页 profile 信息（纯只读，原样放行响应）
  // =========================================================================

  function handleProfileResponse() {
    const rawBody = typeof $response !== "undefined" && $response ? $response.body : "";
    if (!rawBody) {
      $done({});
      return;
    }
    try {
      const obj = JSON.parse(rawBody);
      if (!obj || typeof obj !== "object" || !obj.user || typeof obj.user !== "object") {
        $done({});
        return;
      }

      // 排除本人“我的”主页（含 custom_grid / zone_info 或 log_param.uid 等于 user.id）
      if ("custom_grid" in obj || "zone_info" in obj) {
        $done({});
        return;
      }

      const targetUid = obj.user.id ? String(obj.user.id) : "";
      if (!targetUid || !/^\d+$/.test(targetUid)) {
        $done({});
        return;
      }

      let viewerUid = "";
      if (Array.isArray(obj.log_param)) {
        for (const item of obj.log_param) {
          if (item && item.key === "uid" && item.value) {
            viewerUid = String(item.value);
            break;
          }
        }
      }
      if (viewerUid && viewerUid === targetUid) {
        $done({});
        return;
      }

      const username = cleanUsername(obj.user.name || "");
      const nickname = String(obj.user.name_show || username || "").trim();
      saveProfileRecord({
        uid: targetUid,
        tiebaUid: cleanTiebaUid(obj.user.tieba_uid || ""),
        username: username,
        nickname: nickname,
        portrait: cleanPortrait(obj.user.portrait || ""),
        name: nickname,
        postNum: Number(obj.user.post_num || 0) || 0,
        threadNum: Number(obj.user.thread_num || 0) || 0,
      });
    } catch (e) {
      // 忽略 JSON 解析异常
    }
    $done({});
  }

  // =========================================================================
  // 4. 阶段 2 & 3：外链脚本去缓存 + 末尾无损追加原位 UI 注入脚本
  // =========================================================================

  function handleScriptRequest() {
    const rawHeaders = ($request && $request.headers) || null;
    if (!rawHeaders || typeof rawHeaders !== "object") {
      $done({});
      return;
    }
    let headers = null;
    for (const k of Object.keys(rawHeaders)) {
      const low = k.toLowerCase();
      if (low === "if-none-match" || low === "if-modified-since") {
        if (!headers) headers = Object.assign({}, rawHeaders);
        delete headers[k];
      }
    }
    $done(headers ? { headers: headers } : {});
  }

  // 生成注入至贴吧个人主页 WKWebView 内的独立客户端 UI 脚本
  function buildClientInjectCode() {
    return `(function () {
  if (window.${INJECT_MARKER}) return;
  window.${INJECT_MARKER} = true;

  var STYLE_ID = "sr-tieba-replies-style";
  var PANEL_ID = "sr-tieba-replies-panel";
  var TAB_ATTR = "data-sr-replies-tab";
  var DIM_CLASS = "sr-native-tab-dim";
  var HIDE_IND_CLASS = "sr-hide-native-indicator";
  var HIDE_EXTRA_BAR_ATTR = "data-sr-hidden-bar";
  var LIGHTBOX_ID = "sr-tieba-replies-lightbox";

  var state = {
    active: false,
    identityKey: "",
    portrait: "",
    uid: "",
    tiebaUid: "",
    userName: "",
    userMeta: null,
    items: [],
    seenPids: {},
    pn: 0,
    loading: false,
    hasMore: true,
    dataSource: "",
    error: "",
    forumFilter: "",
    keyword: "",
    tabAreaEl: null,
    tabHeaderWrapEl: null,
    tabHeaderEl: null,
    tabListEl: null,
    nativeContentEl: null,
    nativeContentPrevDisplay: "",
    injectedTabEl: null,
    searchTimer: null,
    loadMoreObserver: null,
    autoFetching: false,
    autoTimer: null,
    abortCtrl: null,
    fetchGen: 0,
    retryCount: 0,
    emptyStreak: 0,
    renderLimit: 80,
    renderedCount: 0,
    lastChipsSig: "",
    forumCounts: {},
    forumNamesSorted: [],
    forumOrderDirty: false,
    lastFilteredCount: 0,
    lastThemeSig: "",
    lastHref: ""
  };

  // 优先采样贴吧页面自身容器背景亮度，精准跟随贴吧 App 内日/夜模式（避免与系统主题错配）
  function isDarkTheme() {
    try {
      var probeEls = [
        state.tabHeaderWrapEl,
        state.tabAreaEl,
        state.tabHeaderEl,
        document.querySelector(".tab-header-wrapper"),
        document.querySelector(".tab-area"),
        document.body,
        document.documentElement
      ];
      for (var i = 0; i < probeEls.length; i++) {
        var el = probeEls[i];
        if (!el) continue;
        var bg = window.getComputedStyle(el).backgroundColor || "";
        var m = bg.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
        if (!m) continue;
        var alpha = m[4] !== undefined ? Number(m[4]) : 1;
        if (alpha < 0.15) continue;
        var lum = 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
        return lum < 128;
      }
      if (/skin\\/dark/i.test(navigator.userAgent || "")) return true;
      if (/skin\\/(light|normal|default)/i.test(navigator.userAgent || "")) return false;
      if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) return true;
    } catch (e) {}
    return false;
  }

  // 采样旁边原生未选中/选中 Tab 的真实计算色值，保证「回帖」Tab 与「贴子」「关注的吧」零色差
  function syncNativeTabColors(dark) {
    try {
      var root = document.documentElement;
      if (!root || !root.style) return;
      if (state.tabListEl && !state.active) {
        var nativeTabs = [];
        var chs = state.tabListEl.children;
        for (var i = 0; i < chs.length; i++) {
          if (chs[i].getAttribute(TAB_ATTR) !== "1") nativeTabs.push(chs[i]);
        }
        var activeEl = null;
        var idleEl = null;
        for (var j = 0; j < nativeTabs.length; j++) {
          var item = nativeTabs[j];
          var cls = item.className || "";
          if (/active|select|current|focus/i.test(cls)) {
            activeEl = item;
          } else if (!idleEl) {
            idleEl = item;
          }
        }
        if (!activeEl && nativeTabs.length > 0) activeEl = nativeTabs[0];
        if (!idleEl && nativeTabs.length > 1) idleEl = nativeTabs[nativeTabs.length - 1];

        function pickColorAndWeight(el) {
          if (!el) return null;
          var target = el.querySelector("span") || el;
          var cs = window.getComputedStyle(target);
          return cs && cs.color ? { color: cs.color, weight: cs.fontWeight || "400" } : null;
        }

        var idleStyle = pickColorAndWeight(idleEl);
        var activeStyle = pickColorAndWeight(activeEl);
        var nextIdleColor = idleStyle ? idleStyle.color : (dark ? "rgba(255,255,255,0.68)" : "rgba(0,0,0,0.55)");
        var nextIdleWeight = idleStyle ? idleStyle.weight : "400";
        var nextActiveColor = activeStyle ? activeStyle.color : (dark ? "#f3f5f8" : "#181a1f");
        var sig = (dark ? "1|" : "0|") + nextIdleColor + "|" + nextIdleWeight + "|" + nextActiveColor;
        if (sig !== state.lastThemeSig) {
          state.lastThemeSig = sig;
          root.style.setProperty("--sr-tab-color", nextIdleColor);
          root.style.setProperty("--sr-tab-weight", nextIdleWeight);
          root.style.setProperty("--sr-tab-active-color", nextActiveColor);
        }
      }
    } catch (e) {}
  }

  function syncThemeClasses() {
    var dark = isDarkTheme();
    var hasDarkCls = document.documentElement.classList.contains("sr-dark-page");
    if (dark && !hasDarkCls) {
      document.documentElement.classList.add("sr-dark-page");
    } else if (!dark && hasDarkCls) {
      document.documentElement.classList.remove("sr-dark-page");
    }
    syncNativeTabColors(dark);
    var panel = document.getElementById(PANEL_ID);
    if (panel) {
      var targetCls = "sr-tb-root sr-tb-panel" + (dark ? " sr-dark" : "");
      if (panel.className !== targetCls) {
        panel.className = targetCls;
      }
    }
    return dark;
  }

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = [
      ".sr-tb-root{--sr-bg:#f5f6f8;--sr-card:#ffffff;--sr-text:#181a1f;--sr-sub:#7d838f;--sr-border:rgba(0,0,0,.06);--sr-accent:#3c73ff;--sr-accent-soft:#edf3ff;--sr-accent-text:#356ae6;--sr-quote:#f2f4f8;--sr-input:#f1f3f7;--sr-subtag-bg:rgba(245,158,11,.13);--sr-subtag-text:#d97706;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Helvetica Neue',sans-serif;color:var(--sr-text);background:var(--sr-bg);box-sizing:border-box;}",
      ".sr-tb-root.sr-dark{--sr-bg:#111112;--sr-card:#1a1b1f;--sr-text:#e8eaef;--sr-sub:#8b919d;--sr-border:rgba(255,255,255,.06);--sr-accent:#5b8cff;--sr-accent-soft:rgba(91,140,255,.15);--sr-accent-text:#7ca4ff;--sr-quote:#23252b;--sr-input:#23252b;--sr-subtag-bg:rgba(251,191,36,.14);--sr-subtag-text:#f5b841;}",
      ".sr-tb-root *{box-sizing:border-box;}",
      "[data-sr-replies-tab='1']{position:relative !important;cursor:pointer;-webkit-tap-highlight-color:transparent;user-select:none;white-space:nowrap;}",
      "[data-sr-replies-tab='1'] .sr-tab-label{color:var(--sr-tab-color,inherit);font-weight:var(--sr-tab-weight,400);}",
      "[data-sr-replies-tab='1'].sr-tab-active .sr-tab-label{color:var(--sr-tab-active-color,#181a1f) !important;font-weight:600 !important;}",
      ".sr-dark-page [data-sr-replies-tab='1'].sr-tab-active .sr-tab-label{color:var(--sr-tab-active-color,#f3f5f8) !important;font-weight:600 !important;}",
      "[data-sr-replies-tab='1'].sr-tab-active::after{content:'';position:absolute;left:50%;bottom:-12px;transform:translateX(-50%);width:20px;height:3px;border-radius:2px;background:#4d7eff;}",
      ".sr-dark-page [data-sr-replies-tab='1'].sr-tab-active::after{background:#5b8cff;}",
      ".sr-native-tab-dim,.sr-native-tab-dim *{color:var(--sr-tab-color,inherit) !important;font-weight:var(--sr-tab-weight,400) !important;}",
      ".sr-hide-native-indicator > :not(.tab-header-list){opacity:0 !important;pointer-events:none !important;}",
      "[data-sr-hidden-bar='1']{opacity:0 !important;visibility:hidden !important;}",
      ".sr-tb-panel{width:100%;padding:10px 12px 40px;min-height:58vh;}",
      ".sr-tb-toolbar{background:var(--sr-card);border-radius:12px;padding:10px 12px;margin-bottom:10px;border:1px solid var(--sr-border);position:relative;overflow:hidden;}",
      ".sr-tb-progress{position:absolute;left:0;top:0;height:2px;width:0;background:var(--sr-accent);transition:width .25s ease,opacity .2s ease;opacity:0;}",
      ".sr-tb-progress.show{opacity:1;}",
      ".sr-tb-errbar{margin-top:8px;padding:6px 10px;border-radius:8px;background:rgba(239,68,68,.12);color:#ef4444;font-size:12px;display:none;align-items:center;justify-content:space-between;gap:8px;}",
      ".sr-dark .sr-tb-errbar{background:rgba(248,113,113,.15);color:#f87171;}",
      ".sr-tb-errbar.show{display:flex;}",
      ".sr-tb-errretry{border:none;background:transparent;color:inherit;font-size:12px;font-weight:600;text-decoration:underline;cursor:pointer;white-space:nowrap;}",
      ".sr-tb-toprow{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;}",
      ".sr-tb-stat{font-size:12px;color:var(--sr-sub);line-height:1.45;min-width:0;flex:1;}",
      ".sr-tb-srcbadge{display:inline-block;background:var(--sr-accent-soft);color:var(--sr-accent-text);font-size:11px;font-weight:500;padding:1px 7px;border-radius:999px;margin-right:6px;vertical-align:baseline;}",
      ".sr-tb-actions{display:flex;align-items:center;gap:6px;flex-shrink:0;}",
      ".sr-tb-refresh,.sr-tb-auto{flex-shrink:0;white-space:nowrap;border:none;background:var(--sr-accent-soft);color:var(--sr-accent-text);font-size:12px;font-weight:500;padding:5px 11px;border-radius:999px;cursor:pointer;}",
      ".sr-tb-auto.running{background:rgba(239,68,68,.15);color:#ef4444;}",
      ".sr-dark .sr-tb-auto.running{background:rgba(248,113,113,.18);color:#f87171;}",
      ".sr-tb-auto:disabled{opacity:.45;cursor:default;}",
      ".sr-tb-searchwrap{position:relative;display:flex;align-items:center;}",
      ".sr-tb-search{width:100%;border:none;outline:none;background:var(--sr-input);color:var(--sr-text);font-size:13px;padding:8px 32px 8px 11px;border-radius:9px;-webkit-appearance:none;}",
      ".sr-tb-search::placeholder{color:var(--sr-sub);opacity:.85;}",
      ".sr-tb-clear{position:absolute;right:7px;width:20px;height:20px;border:none;border-radius:50%;background:rgba(128,128,128,.22);color:var(--sr-text);font-size:13px;line-height:20px;text-align:center;padding:0;cursor:pointer;display:none;}",
      ".sr-tb-clear.show{display:block;}",
      ".sr-tb-chips{display:flex;flex-wrap:nowrap;overflow-x:auto;gap:6px;margin-top:9px;padding-bottom:2px;-webkit-overflow-scrolling:touch;}",
      ".sr-tb-chips::-webkit-scrollbar{display:none;}",
      ".sr-tb-chip{flex:0 0 auto;white-space:nowrap;border:1px solid var(--sr-border);background:transparent;color:var(--sr-sub);font-size:12px;padding:4px 10px;border-radius:999px;cursor:pointer;}",
      ".sr-tb-chip.active{background:var(--sr-accent);color:#fff;border-color:var(--sr-accent);font-weight:500;}",
      ".sr-tb-card{background:var(--sr-card);border-radius:12px;padding:12px;margin-bottom:9px;border:1px solid var(--sr-border);cursor:pointer;-webkit-tap-highlight-color:transparent;transition:opacity .12s;}",
      ".sr-tb-card:active{opacity:.72;}",
      ".sr-tb-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;}",
      ".sr-tb-tags{display:flex;align-items:center;gap:6px;min-width:0;flex-wrap:wrap;}",
      ".sr-tb-fname{background:var(--sr-accent-soft);color:var(--sr-accent-text);font-size:11px;font-weight:500;padding:2px 8px;border-radius:999px;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
      ".sr-tb-fltag{background:var(--sr-quote);color:var(--sr-sub);font-size:11px;padding:2px 7px;border-radius:999px;}",
      ".sr-tb-subtag{background:var(--sr-subtag-bg);color:var(--sr-subtag-text);font-size:11px;padding:2px 7px;border-radius:999px;}",
      ".sr-tb-deltag{background:rgba(239,68,68,.1);color:#ef4444;font-size:11px;padding:2px 7px;border-radius:999px;}",
      ".sr-dark .sr-tb-deltag{background:rgba(248,113,113,.15);color:#f87171;}",
      ".sr-tb-time{font-size:11px;color:var(--sr-sub);white-space:nowrap;flex-shrink:0;}",
      ".sr-tb-text{font-size:14px;line-height:1.6;word-break:break-word;white-space:pre-wrap;margin:0 0 8px;color:var(--sr-text);}",
      ".sr-tb-replyto{color:var(--sr-accent-text);font-weight:500;margin-right:4px;}",
      ".sr-tb-imgs{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;}",
      ".sr-tb-img{width:84px;height:84px;object-fit:cover;border-radius:8px;background:var(--sr-quote);cursor:pointer;}",
      ".sr-tb-quote{display:block;text-decoration:none;background:var(--sr-quote);border-radius:9px;padding:8px 10px;color:var(--sr-sub);font-size:12px;line-height:1.5;-webkit-tap-highlight-color:transparent;}",
      ".sr-tb-qreply{margin-bottom:6px;padding-left:8px;border-left:2.5px solid rgba(125,131,143,.38);color:var(--sr-sub);word-break:break-word;}",
      ".sr-tb-quser{color:var(--sr-text);opacity:.82;font-weight:500;margin-right:2px;}",
      ".sr-tb-qtitle{display:flex;align-items:baseline;gap:6px;color:var(--sr-text);font-weight:500;word-break:break-word;}",
      ".sr-tb-qlabel{flex-shrink:0;font-size:10px;font-weight:600;line-height:1.4;padding:1px 5px;border-radius:4px;background:rgba(125,131,143,.16);color:var(--sr-sub);}",
      ".sr-tb-foot{text-align:center;padding:8px 0 14px;}",
      ".sr-tb-more{border:none;background:var(--sr-card);color:var(--sr-accent-text);border:1px solid var(--sr-border);font-size:13px;font-weight:500;padding:9px 26px;border-radius:999px;cursor:pointer;}",
      ".sr-tb-more:disabled{opacity:.55;}",
      ".sr-tb-empty{text-align:center;color:var(--sr-sub);font-size:13px;padding:30px 16px;background:var(--sr-card);border-radius:12px;border:1px solid var(--sr-border);}",
      ".sr-tb-reset{margin-top:10px;border:none;background:var(--sr-accent-soft);color:var(--sr-accent-text);font-size:12px;font-weight:500;padding:6px 14px;border-radius:999px;cursor:pointer;}",
      ".sr-tb-lightbox{position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.9);display:none;align-items:center;justify-content:center;padding:16px;}",
      ".sr-tb-lightbox.open{display:flex;}",
      ".sr-tb-lightbox img{max-width:100%;max-height:92vh;border-radius:8px;object-fit:contain;}"
    ].join("");
    (document.head || document.documentElement).appendChild(style);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatTs(ts) {
    if (!ts) return "";
    var d = new Date(Number(ts) * 1000);
    if (isNaN(d.getTime())) return "";
    function pad(n) { return n < 10 ? "0" + n : String(n); }
    return (
      d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) +
      " " + pad(d.getHours()) + ":" + pad(d.getMinutes())
    );
  }

  function detectPageUserIdentity() {
    var portrait = "";
    var uid = "";
    var tiebaUid = "";
    var userName = "";
    try {
      var href = location.href || "";
      var pm = href.match(/[?&](?:portrait|friend_uid_portrait|un_portrait)=([^&#]+)/i);
      if (pm) portrait = decodeURIComponent(pm[1]).split("?")[0];
      var um = href.match(/[?&](?:uid|friend_uid)=(\\d+)/i);
      if (um) uid = um[1];
      var tum = href.match(/[?&]tieba_uid=(\\d+)/i);
      if (tum) tiebaUid = tum[1];

      if (!portrait) {
        var imgs = document.querySelectorAll("img[src*='tb.1.']");
        for (var i = 0; i < imgs.length; i++) {
          var src = imgs[i].getAttribute("src") || "";
          var m = src.match(/(tb\\.1\\.[A-Za-z0-9._-]+)/);
          if (m) {
            portrait = m[1];
            break;
          }
        }
      }

      if (!tiebaUid && document.body) {
        var bodyText = (document.body.innerText || "").slice(0, 1200);
        var idm = bodyText.match(/贴吧\\s*ID\\s*[：:]\\s*(\\d{4,15})/i);
        if (idm) tiebaUid = idm[1];
      }

      var nameEl = document.querySelector("[class*='user-name'],[class*='nickname'],[class*='name-show']");
      if (nameEl && nameEl.textContent) {
        userName = nameEl.textContent.trim().slice(0, 40);
      }
    } catch (e) {}
    return { portrait: portrait, uid: uid, tiebaUid: tiebaUid, userName: userName };
  }

  // 直接按贴吧个人主页真实 DOM 类名 (.tab-area > .tab-header-wrapper > .tab-header > .tab-header-list > .tab-item) 定位
  function findProfileTabStructure() {
    var tabArea = document.querySelector(".tab-area");
    if (!tabArea) return null;
    var tabList = tabArea.querySelector(".tab-header-list");
    if (!tabList) return null;
    var items = tabList.querySelectorAll(":scope > .tab-item");
    if (!items || items.length < 2) return null;

    var tabHeader = tabList.closest ? tabList.closest(".tab-header") : tabList.parentElement;
    var headerWrapper = tabList.closest ? tabList.closest(".tab-header-wrapper") : null;
    var nativeContent = null;
    for (var i = 0; i < tabArea.children.length; i++) {
      var ch = tabArea.children[i];
      if (ch === headerWrapper || ch.id === PANEL_ID) continue;
      if (ch.contains && ch.contains(tabList)) continue;
      nativeContent = ch;
      break;
    }

    return {
      tabArea: tabArea,
      tabHeaderWrap: headerWrapper,
      tabHeader: tabHeader,
      tabList: tabList,
      firstTab: items[0],
      refTab: items[items.length - 1],
      nativeContent: nativeContent
    };
  }

  // 纯原生跳帖方案：先登记目标主楼层 (tid, floorPid)，再直接走贴吧原生 unidispatch/pb?tid=<tid>
  // 零新增 WebView（丝滑不卡）、100% 保留个人主页返回栈，且由 Protobuf 请求拦截为首屏注入目标楼层 pid 与 mark=1
  function openNativeThread(tid, pid, quotaPid, isSub, floorReady) {
    if (!tid) return;
    var safeTid = String(tid).replace(/[^0-9]+/g, "");
    if (!safeTid) return;
    var floorPid = ((isSub && quotaPid) ? String(quotaPid) : String(pid || "")).replace(/[^0-9]+/g, "");
    function buildScheme(targetFloorPid) {
      var cleanPid = String(targetFloorPid || "").replace(/[^0-9]+/g, "");
      return (
        "com.baidu.tieba://unidispatch/pb?tid=" +
        encodeURIComponent(safeTid) +
        (cleanPid ? "&postId=" + encodeURIComponent(cleanPid) + "&floorId=" + encodeURIComponent(cleanPid) : "")
      );
    }

    if (!floorPid) {
      try {
        window.location.href = buildScheme("");
      } catch (e) {}
      return;
    }

    var jumped = false;
    function doJump(resolvedPid) {
      if (jumped) return;
      jumped = true;
      try {
        window.location.href = buildScheme(resolvedPid || floorPid);
      } catch (e) {}
    }

    // 已知真实主楼层时 direct=1 走 0ms 本地写入（80ms 超时兜底）；未富化条目由服务端通过 /c/f/pb/floor 反查父楼层（320ms 超时兜底）
    var isDirect = Boolean(floorReady || (isSub && quotaPid));
    var fallbackTimer = setTimeout(function () {
      doJump(floorPid);
    }, isDirect ? 80 : 320);
    var targetUrl =
      "https://tieba.baidu.com/mo/q/sr-pb-target?tid=" +
      encodeURIComponent(safeTid) +
      "&pid=" +
      encodeURIComponent(floorPid) +
      (isDirect ? "&direct=1" : "") +
      "&_=" +
      Date.now();

    try {
      fetch(targetUrl, { credentials: "same-origin", cache: "no-store" })
        .then(function (r) {
          return r.json();
        })
        .then(function (res) {
          clearTimeout(fallbackTimer);
          doJump((res && res.floorPid) || floorPid);
        })
        .catch(function () {
          clearTimeout(fallbackTimer);
          doJump(floorPid);
        });
    } catch (e) {
      clearTimeout(fallbackTimer);
      doJump(floorPid);
    }
  }

  function showLightbox(imgUrl) {
    var box = document.getElementById(LIGHTBOX_ID);
    if (!box) {
      box = document.createElement("div");
      box.id = LIGHTBOX_ID;
      box.className = "sr-tb-lightbox";
      box.innerHTML = "<img alt='预览图' />";
      box.addEventListener("click", function () {
        box.classList.remove("open");
      });
      document.body.appendChild(box);
    }
    box.querySelector("img").src = imgUrl;
    box.classList.add("open");
  }

  function cleanDisplayTitle(raw) {
    return String(raw || "").replace(/^(?:回复\\s*[：:]\\s*)+/i, "").trim();
  }

  function renderCardHtml(item) {
    var hasImgs = Array.isArray(item.images) && item.images.length > 0;
    var imgsHtml = "";
    if (hasImgs) {
      imgsHtml += "<div class='sr-tb-imgs'>";
      for (var m = 0; m < item.images.length; m++) {
        imgsHtml += "<img class='sr-tb-img' loading='lazy' decoding='async' src='" + escapeHtml(item.images[m]) + "' data-sr-preview='" + escapeHtml(item.images[m]) + "' />";
      }
      imgsHtml += "</div>";
    }

    var cleanTitle = cleanDisplayTitle(item.threadTitle);
    var cleanQUser = String(item.quotaUser || "").replace(/^@+/, "").trim();
    if (cleanQUser === "-") cleanQUser = "";
    var cleanQContent = String(item.quotaContent || "").trim();

    var quoteHtml = "";
    if (cleanTitle || cleanQContent) {
      quoteHtml += "<div class='sr-tb-quote'>";
      if (cleanQContent) {
        var qUserHtml = cleanQUser
          ? "<span class='sr-tb-quser'>@" + escapeHtml(cleanQUser) + "：</span>"
          : "";
        quoteHtml +=
          "<div class='sr-tb-qreply'" + (!cleanTitle ? " style='margin-bottom:0'" : "") + ">" +
            qUserHtml + escapeHtml(cleanQContent) +
          "</div>";
      }
      if (cleanTitle) {
        quoteHtml +=
          "<div class='sr-tb-qtitle'>" +
            "<span class='sr-tb-qlabel'>主帖</span>" +
            "<span>" + escapeHtml(cleanTitle) + "</span>" +
          "</div>";
      }
      quoteHtml += "</div>";
    }

    var cardAttr = item.tid
      ? " data-sr-tid='" +
        escapeHtml(item.tid) +
        "' data-sr-pid='" +
        escapeHtml(item.pid) +
        "' data-sr-qpid='" +
        escapeHtml(item.quotaPid || "") +
        "' data-sr-sub='" +
        (item.isSub ? "1" : "0") +
        "' data-sr-fready='" +
        (item.floorReady ? "1" : "0") +
        "'"
      : "";

    var timeStr = formatTs(item.createTime);
    var floorLabel = item.floorNum > 0 ? item.floorNum + "楼" : "";
    var headHtml = "";
    if (item.forumName || floorLabel || item.isSub || item.isDeleted || timeStr) {
      headHtml =
        "<div class='sr-tb-card-head'>" +
          "<div class='sr-tb-tags'>" +
            (item.forumName ? "<span class='sr-tb-fname'>" + escapeHtml(item.forumName) + "吧</span>" : "") +
            (floorLabel ? "<span class='sr-tb-fltag'>" + escapeHtml(floorLabel) + "</span>" : "") +
            (item.isSub ? "<span class='sr-tb-subtag'>楼中楼</span>" : "") +
            (item.isDeleted ? "<span class='sr-tb-deltag'>该楼已删</span>" : "") +
          "</div>" +
          (timeStr ? "<span class='sr-tb-time'>" + escapeHtml(timeStr) + "</span>" : "") +
        "</div>";
    }

    var rawReplyTo = String(item.replyTo || "").replace(/^@+/, "").trim();
    if (rawReplyTo === "-") rawReplyTo = "";
    var showReplyTo = rawReplyTo && rawReplyTo !== cleanQUser ? rawReplyTo : "";
    var bodyStr = String(item.text || "");
    var textHtml = "";
    if (bodyStr || showReplyTo || !hasImgs) {
      var innerText =
        (showReplyTo ? "<span class='sr-tb-replyto'>@" + escapeHtml(showReplyTo) + "</span>" : "") +
        escapeHtml(bodyStr || (hasImgs ? "" : "[非文本内容]"));
      textHtml = "<p class='sr-tb-text'>" + innerText + "</p>";
    }

    return (
      "<div class='sr-tb-card'" + cardAttr + ">" +
        headHtml +
        textHtml +
        imgsHtml +
        quoteHtml +
      "</div>"
    );
  }

  // 面板骨架仅构建一次，使用单一事件委托
  function ensurePanelShell(container) {
    if (!container) return;
    syncThemeClasses();
    if (container.__srShellReady) return;
    container.__srShellReady = true;

    container.innerHTML =
      "<div class='sr-tb-toolbar'>" +
        "<div class='sr-tb-progress' data-sr-progress='1'></div>" +
        "<div class='sr-tb-toprow'>" +
          "<span class='sr-tb-stat' data-sr-stat='1'></span>" +
          "<div class='sr-tb-actions'>" +
            "<button type='button' class='sr-tb-auto' data-sr-auto='1'>持续获取</button>" +
            "<button type='button' class='sr-tb-refresh' data-sr-refresh='1'>刷新</button>" +
          "</div>" +
        "</div>" +
        "<div class='sr-tb-searchwrap'>" +
          "<input class='sr-tb-search' type='search' placeholder='搜索回帖正文、原帖标题或贴吧名...' data-sr-search='1' />" +
          "<button type='button' class='sr-tb-clear' data-sr-clear='1' aria-label='清空搜索'>×</button>" +
        "</div>" +
        "<div class='sr-tb-chips' data-sr-chips='1'></div>" +
        "<div class='sr-tb-errbar' data-sr-errbar='1'>" +
          "<span data-sr-errtext='1'></span>" +
          "<button type='button' class='sr-tb-errretry' data-sr-retry='1'>重试</button>" +
        "</div>" +
      "</div>" +
      "<div data-sr-list='1'></div>" +
      "<div class='sr-tb-foot' data-sr-foot='1'></div>";

    var searchInput = container.querySelector("[data-sr-search='1']");
    var clearBtn = container.querySelector("[data-sr-clear='1']");
    if (searchInput) {
      searchInput.addEventListener("input", function (ev) {
        var val = ev.target.value || "";
        if (clearBtn) {
          clearBtn.classList.toggle("show", Boolean(val));
        }
        if (state.searchTimer) clearTimeout(state.searchTimer);
        state.searchTimer = setTimeout(function () {
          state.keyword = val;
          state.renderLimit = 80;
          updatePanelContent();
        }, 160);
      });
    }

    container.addEventListener("click", function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      var img = t.closest("[data-sr-preview]");
      if (img) {
        ev.preventDefault();
        ev.stopPropagation();
        showLightbox(img.getAttribute("data-sr-preview"));
        return;
      }
      var quoteLink = t.closest("[data-sr-tid]");
      if (quoteLink) {
        ev.preventDefault();
        ev.stopPropagation();
        openNativeThread(
          quoteLink.getAttribute("data-sr-tid") || "",
          quoteLink.getAttribute("data-sr-pid") || "",
          quoteLink.getAttribute("data-sr-qpid") || "",
          quoteLink.getAttribute("data-sr-sub") === "1",
          quoteLink.getAttribute("data-sr-fready") === "1"
        );
        return;
      }
      if (t.closest("[data-sr-clear='1']")) {
        state.keyword = "";
        state.renderLimit = 80;
        if (searchInput) searchInput.value = "";
        if (clearBtn) clearBtn.classList.remove("show");
        updatePanelContent();
        return;
      }
      if (t.closest("[data-sr-reset='1']")) {
        state.keyword = "";
        state.forumFilter = "";
        state.renderLimit = 80;
        if (searchInput) searchInput.value = "";
        if (clearBtn) clearBtn.classList.remove("show");
        updatePanelContent();
        return;
      }
      if (t.closest("[data-sr-auto='1']")) {
        toggleAutoFetch();
        return;
      }
      if (t.closest("[data-sr-retry='1']")) {
        state.error = "";
        state.retryCount = 0;
        loadNextPage();
        return;
      }
      if (t.closest("[data-sr-refresh='1']")) {
        resetRepliesData();
        if (searchInput) searchInput.value = "";
        if (clearBtn) clearBtn.classList.remove("show");
        loadNextPage();
        return;
      }
      if (t.closest("[data-sr-expand='1']")) {
        state.renderLimit += 80;
        updatePanelContent();
        return;
      }
      if (t.closest("[data-sr-more='1']")) {
        state.error = "";
        state.retryCount = 0;
        loadNextPage();
        return;
      }
      var chip = t.closest("[data-sr-forum]");
      if (chip) {
        state.forumFilter = chip.getAttribute("data-sr-forum") || "";
        state.renderLimit = 80;
        updatePanelContent();
      }
    });

    // 非筛选、非持续获取态下滑到底部自动加载下一页或展开更多已拉取卡片
    var footEl = container.querySelector("[data-sr-foot='1']");
    if (footEl && typeof IntersectionObserver !== "undefined") {
      state.loadMoreObserver = new IntersectionObserver(function (entries) {
        if (!state.active || state.autoFetching || state.loading || state.error) return;
        for (var i = 0; i < entries.length; i++) {
          if (!entries[i].isIntersecting) continue;
          var filteredLen = state.lastFilteredCount;
          if (state.renderedCount < filteredLen) {
            state.renderLimit += 80;
            updatePanelContent();
            break;
          }
          if (state.hasMore && !state.forumFilter && !(state.keyword || "").trim()) {
            loadNextPage();
            break;
          }
        }
      }, { rootMargin: "220px 0px" });
      state.loadMoreObserver.observe(footEl);
    }
  }

  function updateTabLabelCount() {
    if (!state.injectedTabEl) return;
    var labelEl = state.injectedTabEl.querySelector(".sr-tab-label");
    if (!labelEl) return;
    if (state.userMeta && state.userMeta.postNum > 0) {
      var est = Math.max(0, state.userMeta.postNum - (state.userMeta.threadNum || 0));
      if (est > 0) {
        labelEl.textContent = "回帖 " + est;
        return;
      }
    }
    labelEl.textContent = "回帖";
  }

  function indexIncomingItem(it) {
    var fn = String(it.forumName || "").trim();
    it._forum = fn;
    it._search = (
      (it.text || "") + " " +
      (it.replyTo || "") + " " +
      (it.threadTitle || "") + " " +
      fn + " " +
      (it.quotaUser || "") + " " +
      (it.quotaContent || "")
    ).toLowerCase();
    if (fn) {
      state.forumCounts[fn] = (state.forumCounts[fn] || 0) + 1;
      state.forumOrderDirty = true;
    }
  }

  function matchesFilter(it, kw) {
    if (state.forumFilter && (it._forum || it.forumName || "") !== state.forumFilter) return false;
    if (kw) {
      var hay = typeof it._search === "string"
        ? it._search
        : ((it.text || "") + " " + (it.threadTitle || "") + " " + (it.forumName || "") + " " + (it.quotaContent || "")).toLowerCase();
      if (hay.indexOf(kw) === -1) return false;
    }
    return true;
  }

  function getFilteredItems() {
    var kw = (state.keyword || "").trim().toLowerCase();
    var res = (!state.forumFilter && !kw)
      ? state.items
      : state.items.filter(function (it) {
          return matchesFilter(it, kw);
        });
    state.lastFilteredCount = res.length;
    return res;
  }

  // 轻量状态刷新：仅更新顶部计数、进度条、按钮、报错条与底部按钮，绝不重建卡片 DOM
  function updateStatusUI(container, filteredLen) {
    if (!container) return;
    var statEl = container.querySelector("[data-sr-stat='1']");
    var autoBtn = container.querySelector("[data-sr-auto='1']");
    var progEl = container.querySelector("[data-sr-progress='1']");
    var errBar = container.querySelector("[data-sr-errbar='1']");
    var errText = container.querySelector("[data-sr-errtext='1']");
    var footEl = container.querySelector("[data-sr-foot='1']");

    var kw = (state.keyword || "").trim().toLowerCase();
    var hasFilter = Boolean(state.forumFilter || kw);
    var totalFiltered = typeof filteredLen === "number" ? filteredLen : getFilteredItems().length;
    var estReplies = state.userMeta && state.userMeta.postNum > 0
      ? Math.max(0, state.userMeta.postNum - (state.userMeta.threadNum || 0))
      : 0;

    var isThird = state.dataSource === "third";
    var metaText = "";
    if (state.autoFetching) {
      metaText = "持续获取中(第" + (state.pn + (state.loading ? 1 : 0)) + "页) · 已拉 " + state.items.length + " 条";
    } else if (isThird) {
      metaText = "已加载 " + state.items.length + " 条近期回帖";
    } else {
      metaText = "已加载 " + state.items.length + " 条公开回帖";
    }
    if (!isThird && estReplies > 0) {
      metaText += " / 约 " + estReplies + " 条";
    }
    if (hasFilter) {
      metaText += "（匹配 " + totalFiltered + " 条）";
    }
    if (statEl) {
      if (isThird) {
        statEl.innerHTML = "<span class='sr-tb-srcbadge'>隐藏动态 · 第三方源</span>" + escapeHtml(metaText);
      } else {
        statEl.textContent = metaText;
      }
    }

    if (progEl) {
      if (state.autoFetching || state.loading) {
        var pct = (!isThird && estReplies > 0)
          ? Math.min(96, Math.max(8, Math.round((state.items.length / estReplies) * 100)))
          : Math.min(92, 12 + state.pn * 6);
        progEl.style.width = pct + "%";
        progEl.classList.add("show");
      } else {
        progEl.style.width = "0";
        progEl.classList.remove("show");
      }
    }

    if (autoBtn) {
      if (state.autoFetching) {
        autoBtn.textContent = "停止获取";
        autoBtn.classList.add("running");
        autoBtn.disabled = false;
      } else {
        autoBtn.textContent = "持续获取";
        autoBtn.classList.remove("running");
        autoBtn.disabled = !state.hasMore;
      }
    }

    if (errBar && errText) {
      if (state.error && state.items.length > 0) {
        errText.textContent = state.error;
        errBar.classList.add("show");
      } else {
        errBar.classList.remove("show");
      }
    }

    if (footEl) {
      if (state.renderedCount < totalFiltered) {
        var remain = totalFiltered - state.renderedCount;
        footEl.innerHTML =
          "<button type='button' class='sr-tb-more' data-sr-expand='1'>展开更多已加载回帖（剩余 " + remain + " 条）</button>";
      } else if (state.hasMore || state.loading) {
        footEl.innerHTML =
          "<button type='button' class='sr-tb-more' data-sr-more='1'" + (state.loading ? " disabled" : "") + ">" +
            (state.loading ? (state.autoFetching ? "正在持续拉取第 " + (state.pn + 1) + " 页..." : "加载中...") : "加载更多回帖") +
          "</button>";
      } else if (state.items.length > 0 && !state.hasMore) {
        footEl.innerHTML =
          "<span class='sr-tb-stat'>" +
          (isThird ? "已加载第三方数据源收录的全部近期回帖" : "已加载全部公开回帖") +
          "</span>";
      } else {
        footEl.innerHTML = "";
      }
    }
  }

  function updateStatusOnly() {
    var container = document.getElementById(PANEL_ID);
    if (!container || !state.active) return;
    ensurePanelShell(container);
    updateStatusUI(container);
  }

  function updatePanelContent(appendOnlyItems) {
    var container = document.getElementById(PANEL_ID);
    if (!container || !state.active) return;
    ensurePanelShell(container);

    var chipsEl = container.querySelector("[data-sr-chips='1']");
    var listEl = container.querySelector("[data-sr-list='1']");

    var forumCounts = state.forumCounts;
    if (state.forumOrderDirty) {
      state.forumNamesSorted = Object.keys(forumCounts).sort(function (a, b) {
        return forumCounts[b] - forumCounts[a];
      });
      state.forumOrderDirty = false;
    }
    var forumNames = state.forumNamesSorted;

    var kw = (state.keyword || "").trim().toLowerCase();
    var filtered = getFilteredItems();

    if (chipsEl) {
      if (forumNames.length > 0) {
        var topForums = forumNames.slice(0, 20);
        var chipsSig = state.forumFilter + "|" + state.items.length + "|" + topForums.map(function (f) { return f + ":" + forumCounts[f]; }).join(",");
        if (chipsSig !== state.lastChipsSig) {
          state.lastChipsSig = chipsSig;
          var prevScrollLeft = chipsEl.scrollLeft || 0;
          var cHtml = "<button type='button' class='sr-tb-chip" + (!state.forumFilter ? " active" : "") + "' data-sr-forum=''>全部 (" + state.items.length + ")</button>";
          for (var c = 0; c < topForums.length; c++) {
            var f = topForums[c];
            cHtml += "<button type='button' class='sr-tb-chip" + (state.forumFilter === f ? " active" : "") + "' data-sr-forum='" + escapeHtml(f) + "'>" + escapeHtml(f) + " (" + forumCounts[f] + ")</button>";
          }
          chipsEl.innerHTML = cHtml;
          chipsEl.style.display = "flex";
          chipsEl.scrollLeft = prevScrollLeft;
        }
      } else {
        state.lastChipsSig = "";
        chipsEl.innerHTML = "";
        chipsEl.style.display = "none";
      }
    }

    if (listEl) {
      var isIncremental = Array.isArray(appendOnlyItems);
      if (isIncremental && state.items.length > 0) {
        // 增量模式（含筛选态与持续获取态）：绝不销毁旧卡片，并受 renderLimit 保护防止超长列表卡顿
        var matchedNew = [];
        for (var a = 0; a < appendOnlyItems.length; a++) {
          if (matchesFilter(appendOnlyItems[a], kw)) {
            matchedNew.push(appendOnlyItems[a]);
          }
        }
        if (matchedNew.length > 0) {
          var hadCards = Boolean(listEl.querySelector(".sr-tb-card"));
          var slotsLeft = Math.max(0, state.renderLimit - state.renderedCount);
          if (!hadCards) {
            var initSlice = matchedNew.slice(0, state.renderLimit);
            var initHtml = "";
            for (var s = 0; s < initSlice.length; s++) initHtml += renderCardHtml(initSlice[s]);
            listEl.innerHTML = initHtml;
            state.renderedCount = initSlice.length;
          } else if (slotsLeft > 0) {
            var appendSlice = matchedNew.slice(0, slotsLeft);
            var addHtml = "";
            for (var u = 0; u < appendSlice.length; u++) addHtml += renderCardHtml(appendSlice[u]);
            listEl.insertAdjacentHTML("beforeend", addHtml);
            state.renderedCount += appendSlice.length;
          }
        }
      } else if (state.error && state.items.length === 0) {
        state.renderedCount = 0;
        listEl.innerHTML =
          "<div class='sr-tb-empty'>" +
            "<div>" + escapeHtml(state.error) + "</div>" +
            "<button type='button' class='sr-tb-reset' data-sr-retry='1'>点击重试</button>" +
          "</div>";
      } else if (state.loading && state.items.length === 0) {
        state.renderedCount = 0;
        listEl.innerHTML = "<div class='sr-tb-empty'>正在加载用户回帖...</div>";
      } else if (filtered.length === 0) {
        state.renderedCount = 0;
        if (state.items.length === 0) {
          listEl.innerHTML =
            state.dataSource === "third"
              ? "<div class='sr-tb-empty'>该用户已设置隐藏动态，第三方数据源暂未检索到近期回帖</div>"
              : "<div class='sr-tb-empty'>暂无公开回帖记录</div>";
        } else {
          listEl.innerHTML =
            "<div class='sr-tb-empty'>" +
              "<div>当前筛选条件下无匹配回帖</div>" +
              "<button type='button' class='sr-tb-reset' data-sr-reset='1'>清除筛选</button>" +
            "</div>";
        }
      } else {
        var visibleCount = Math.min(filtered.length, state.renderLimit);
        var allHtml = "";
        for (var k = 0; k < visibleCount; k++) {
          allHtml += renderCardHtml(filtered[k]);
        }
        listEl.innerHTML = allHtml;
        state.renderedCount = visibleCount;
      }
    }

    updateStatusUI(container, filtered.length);
  }

  function abortInFlightFetch() {
    if (state.abortCtrl) {
      try { state.abortCtrl.abort(); } catch (e) {}
      state.abortCtrl = null;
    }
  }

  function stopAutoFetch(silent) {
    state.autoFetching = false;
    state.retryCount = 0;
    if (state.autoTimer) {
      clearTimeout(state.autoTimer);
      state.autoTimer = null;
    }
    // 点击停止获取时立即中止在途请求，实现零延迟停止且不跳过当前页
    if (state.loading) {
      state.fetchGen++;
      abortInFlightFetch();
      state.loading = false;
    }
    if (!silent) {
      updateStatusOnly();
    }
  }

  function scheduleNextAutoFetch(gen, delayMs) {
    if (!state.autoFetching || !state.active || !state.hasMore) {
      stopAutoFetch(false);
      return;
    }
    if (state.autoTimer) {
      clearTimeout(state.autoTimer);
    }
    var wait = typeof delayMs === "number" ? delayMs : 350;
    state.autoTimer = setTimeout(function () {
      state.autoTimer = null;
      if (!state.autoFetching || !state.active || gen !== state.fetchGen) return;
      loadNextPage();
    }, wait);
  }

  function toggleAutoFetch() {
    if (state.autoFetching) {
      stopAutoFetch(false);
      return;
    }
    if (!state.hasMore) return;
    state.autoFetching = true;
    state.error = "";
    state.retryCount = 0;
    state.emptyStreak = 0;
    updateStatusOnly();
    if (!state.loading) {
      loadNextPage();
    }
  }

  function resetRepliesData() {
    stopAutoFetch(true);
    state.fetchGen++;
    state.items = [];
    state.seenPids = {};
    state.pn = 0;
    state.hasMore = true;
    state.dataSource = "";
    state.error = "";
    state.forumFilter = "";
    state.keyword = "";
    state.userMeta = null;
    state.retryCount = 0;
    state.emptyStreak = 0;
    state.renderLimit = 80;
    state.renderedCount = 0;
    state.lastChipsSig = "";
    state.forumCounts = {};
    state.forumNamesSorted = [];
    state.forumOrderDirty = false;
    state.lastFilteredCount = 0;
    updateTabLabelCount();
  }

  function syncUserIdentityIfChanged() {
    var info = detectPageUserIdentity();
    var nextKey = (info.uid || "") + "|" + (info.tiebaUid || "") + "|" + (info.portrait || "") + "|" + (info.userName || "");
    if (nextKey !== state.identityKey && (info.uid || info.tiebaUid || info.portrait || info.userName)) {
      state.identityKey = nextKey;
      state.uid = info.uid;
      state.tiebaUid = info.tiebaUid;
      state.portrait = info.portrait;
      state.userName = info.userName;
      resetRepliesData();
      if (state.active) {
        deactivateInlineTab();
      }
    }
  }

  function handleFetchFailure(reqGen, msg) {
    if (reqGen !== state.fetchGen) return;
    state.loading = false;
    state.abortCtrl = null;
    // 持续获取模式下遇到偶发波动自动退避重试最多 2 次，保留全部已加载数据
    if (state.autoFetching && state.retryCount < 2) {
      state.retryCount++;
      state.error = msg + "（自动重试 " + state.retryCount + "/2）";
      updateStatusOnly();
      scheduleNextAutoFetch(reqGen, state.retryCount * 1000);
      return;
    }
    state.error = msg;
    state.autoFetching = false;
    if (state.autoTimer) {
      clearTimeout(state.autoTimer);
      state.autoTimer = null;
    }
    if (state.items.length === 0) {
      updatePanelContent();
    } else {
      updateStatusOnly();
    }
  }

  function loadNextPage() {
    if (state.loading || !state.hasMore) return;
    syncUserIdentityIfChanged();
    var reqGen = state.fetchGen;
    state.loading = true;
    if (!state.autoFetching) {
      state.error = "";
    }
    // 已有卡片时仅轻刷新状态栏，绝不重建列表 DOM
    if (state.items.length === 0) {
      updatePanelContent();
    } else {
      updateStatusOnly();
    }

    var nextPn = state.pn + 1;
    // 全程保持每页 rn=20 一致，避免手动与持续获取切换导致分页偏移漏帖；已锁定第三方源时后续翻页直连第三方源
    var qs = ["pn=" + nextPn, "rn=20"];
    if (state.dataSource) qs.push("source=" + encodeURIComponent(state.dataSource));
    if (state.uid) qs.push("uid=" + encodeURIComponent(state.uid));
    if (state.tiebaUid) qs.push("tieba_uid=" + encodeURIComponent(state.tiebaUid));
    if (state.portrait) qs.push("portrait=" + encodeURIComponent(state.portrait));
    if (state.userName) qs.push("name=" + encodeURIComponent(state.userName));
    qs.push("_t=" + Date.now());

    abortInFlightFetch();
    var fetchOpts = { credentials: "same-origin" };
    if (typeof AbortController !== "undefined") {
      state.abortCtrl = new AbortController();
      fetchOpts.signal = state.abortCtrl.signal;
    }

    fetch("/mo/q/sr-user-replies-data?" + qs.join("&"), fetchOpts)
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (reqGen !== state.fetchGen) return;
        state.loading = false;
        state.abortCtrl = null;
        if (!res || !res.ok) {
          handleFetchFailure(reqGen, (res && res.error) || "回帖数据拉取失败");
          return;
        }
        state.error = "";
        state.retryCount = 0;
        state.pn = nextPn;
        if (res.source) {
          state.dataSource = res.source;
        }
        if (res.user) {
          state.userMeta = res.user;
          updateTabLabelCount();
        }
        var added = [];
        var incoming = Array.isArray(res.items) ? res.items : [];
        for (var i = 0; i < incoming.length; i++) {
          var it = incoming[i];
          var key = String(it.pid || it.url || (it.tid + "_" + (it.text || "").slice(0, 32) + "_" + i));
          if (!state.seenPids[key]) {
            state.seenPids[key] = true;
            indexIncomingItem(it);
            state.items.push(it);
            added.push(it);
          }
        }
        // 防死循环：连续 3 页无任何新增条目时视为已到真实末尾
        if (added.length === 0) {
          state.emptyStreak++;
        } else {
          state.emptyStreak = 0;
        }
        state.hasMore = Boolean(res.hasMore) && state.emptyStreak < 3;
        if (!state.hasMore) {
          stopAutoFetch(true);
        }
        updatePanelContent(nextPn > 1 ? added : null);
        if (state.autoFetching && state.hasMore && !state.error) {
          scheduleNextAutoFetch(reqGen, 350);
        }
      })
      .catch(function (err) {
        if (err && err.name === "AbortError") return;
        handleFetchFailure(reqGen, "网络请求异常：" + (err && err.message ? err.message : "请重试"));
      });
  }

  function setNativeTabsDim(dim) {
    if (state.tabListEl) {
      var children = state.tabListEl.children;
      for (var i = 0; i < children.length; i++) {
        var ch = children[i];
        if (ch.getAttribute(TAB_ATTR) === "1") continue;
        if (dim) {
          ch.classList.add(DIM_CLASS);
        } else {
          ch.classList.remove(DIM_CLASS);
        }
      }
    }
    if (state.tabHeaderEl) {
      if (dim) {
        state.tabHeaderEl.classList.add(HIDE_IND_CLASS);
      } else {
        state.tabHeaderEl.classList.remove(HIDE_IND_CLASS);
      }
    }
    // 精准隐藏贴吧原生 Tab 栏内残余的底部蓝色短指示条（防止切到「回帖」时出现双蓝条）
    var scope = state.tabHeaderWrapEl || state.tabHeaderEl;
    if (scope) {
      if (dim) {
        var nodes = scope.querySelectorAll("div, span, i, em");
        for (var j = 0; j < nodes.length; j++) {
          var el = nodes[j];
          if (el.closest && el.closest("[" + TAB_ATTR + "='1']")) continue;
          if (el.children.length > 0 || (el.textContent || "").trim()) continue;
          var r = el.getBoundingClientRect();
          if (r.height > 0 && r.height <= 8 && r.width >= 8 && r.width <= 60) {
            el.setAttribute(HIDE_EXTRA_BAR_ATTR, "1");
          }
        }
      } else {
        var hiddenBars = scope.querySelectorAll("[" + HIDE_EXTRA_BAR_ATTR + "='1']");
        for (var k = 0; k < hiddenBars.length; k++) {
          hiddenBars[k].removeAttribute(HIDE_EXTRA_BAR_ATTR);
        }
      }
    }
  }

  function activateInlineTab() {
    if (!state.tabAreaEl || !state.tabListEl || !state.injectedTabEl) return;
    syncUserIdentityIfChanged();
    state.active = true;
    syncThemeClasses();
    state.injectedTabEl.classList.add("sr-tab-active");
    setNativeTabsDim(true);

    if (!state.nativeContentEl || !document.body.contains(state.nativeContentEl)) {
      var st = findProfileTabStructure();
      if (st) state.nativeContentEl = st.nativeContent;
    }

    var panel = document.getElementById(PANEL_ID);
    if (!panel) {
      panel = document.createElement("div");
      panel.id = PANEL_ID;
      if (state.nativeContentEl && state.nativeContentEl.parentElement) {
        state.nativeContentEl.parentElement.insertBefore(panel, state.nativeContentEl.nextSibling);
      } else {
        state.tabAreaEl.appendChild(panel);
      }
    }
    panel.style.display = "block";

    if (state.nativeContentEl) {
      if (state.nativeContentEl.style.display !== "none") {
        state.nativeContentPrevDisplay = state.nativeContentEl.style.display || "";
      }
      state.nativeContentEl.style.display = "none";
    }

    if (state.items.length === 0 && !state.loading) {
      loadNextPage();
    } else {
      updatePanelContent();
    }
  }

  function deactivateInlineTab() {
    stopAutoFetch(true);
    state.active = false;
    if (state.injectedTabEl) {
      state.injectedTabEl.classList.remove("sr-tab-active");
    }
    setNativeTabsDim(false);
    var panel = document.getElementById(PANEL_ID);
    if (panel) {
      panel.style.display = "none";
    }
    if (state.nativeContentEl) {
      state.nativeContentEl.style.display = state.nativeContentPrevDisplay || "";
    }
  }

  function buildClonedTabElement(refTab) {
    // 克隆原生 .tab-item 完整保留 Vue data-v 属性与字体/排版类名，仅替换为干净的「回帖」文案
    var tab = refTab.cloneNode(false);
    tab.setAttribute(TAB_ATTR, "1");
    if (tab.classList) {
      var clsList = Array.prototype.slice.call(tab.classList);
      for (var i = 0; i < clsList.length; i++) {
        if (/active|select|current|focus/i.test(clsList[i])) {
          tab.classList.remove(clsList[i]);
        }
      }
    }
    var span = document.createElement("span");
    span.className = "sr-tab-label";
    span.textContent = "回帖";
    // 复制原生 span 的 Vue data-v 属性确保字体大小与行高像素级一致
    var origSpan = refTab.querySelector("span");
    if (origSpan && origSpan.attributes) {
      for (var j = 0; j < origSpan.attributes.length; j++) {
        var attr = origSpan.attributes[j];
        if (attr.name.indexOf("data-v-") === 0) {
          span.setAttribute(attr.name, attr.value);
        }
      }
    }
    tab.appendChild(span);
    return tab;
  }

  var observer = null;
  function stopObserver() {
    if (observer) {
      try { observer.disconnect(); } catch (e) {}
      observer = null;
    }
  }

  function tryMountInlineTab() {
    if (state.active) return;

    // 已挂载且仍在文档内：O(1) 极速检查，零 DOM 扫描开销
    if (state.injectedTabEl && document.body && document.body.contains(state.injectedTabEl)) {
      syncUserIdentityIfChanged();
      stopObserver();
      return;
    }

    var found = findProfileTabStructure();
    if (!found) {
      return;
    }

    ensureStyles();
    syncUserIdentityIfChanged();

    state.tabAreaEl = found.tabArea;
    state.tabHeaderWrapEl = found.tabHeaderWrap;
    state.tabHeaderEl = found.tabHeader;
    state.tabListEl = found.tabList;
    state.nativeContentEl = found.nativeContent;
    syncThemeClasses();

    var newTab = buildClonedTabElement(found.refTab);
    newTab.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      activateInlineTab();
    });

    if (!found.tabList.__srHookedNativeTabs) {
      found.tabList.__srHookedNativeTabs = true;
      found.tabList.addEventListener("click", function (ev) {
        var target = ev.target;
        if (target && target.closest && target.closest("[" + TAB_ATTR + "='1']")) {
          return;
        }
        if (state.active) {
          deactivateInlineTab();
        }
      }, true);
    }

    // 插在第一个 Tab（贴子）右侧
    if (found.firstTab.nextSibling) {
      found.tabList.insertBefore(newTab, found.firstTab.nextSibling);
    } else {
      found.tabList.appendChild(newTab);
    }
    state.injectedTabEl = newTab;
    stopObserver();
    // 延迟补采一次原生 Tab 真实色值，兼容贴吧异步注入夜间皮肤样式的时序
    setTimeout(function () {
      if (!state.active) syncThemeClasses();
    }, 450);
  }

  var mountTimer = null;
  function scheduleMount() {
    if (mountTimer || state.active) return;
    mountTimer = setTimeout(function () {
      mountTimer = null;
      try { tryMountInlineTab(); } catch (e) {}
    }, 150);
  }

  function boot() {
    scheduleMount();
    if (typeof MutationObserver !== "undefined" && document.documentElement) {
      observer = new MutationObserver(scheduleMount);
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }

    // 监听页面可见性与系统主题切换，切回前台时即时同步日/夜皮肤，后台隐藏时零轮询开销
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) {
        syncThemeClasses();
      }
    });
    if (window.matchMedia) {
      try {
        var mq = window.matchMedia("(prefers-color-scheme: dark)");
        if (mq && mq.addEventListener) {
          mq.addEventListener("change", function () { syncThemeClasses(); });
        }
      } catch (e) {}
    }

    var missTicks = 0;
    var pollTimer = setInterval(function () {
      try {
        if (document.hidden || state.active) return;
        var mounted = Boolean(state.injectedTabEl && state.injectedTabEl.isConnected);
        if (mounted) {
          missTicks = 0;
          var curHref = location.href || "";
          if (curHref !== state.lastHref) {
            state.lastHref = curHref;
            syncUserIdentityIfChanged();
            syncThemeClasses();
          }
          return;
        }
        tryMountInlineTab();
        if (state.injectedTabEl && state.injectedTabEl.isConnected) {
          state.lastHref = location.href || "";
          missTicks = 0;
          return;
        }
        // 非个人主页 H5（如活动页/吧务页）加载完成后连续约 10 秒未发现主页 Tab 结构，自动停止观测与轮询，实现零常驻开销
        if (document.readyState === "complete") {
          missTicks++;
          if (missTicks >= 4) {
            stopObserver();
            clearInterval(pollTimer);
          }
        }
      } catch (e) {}
    }, 2500);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();`;
  }

  function handleScriptResponse() {
    const rawBody = typeof $response !== "undefined" && $response ? $response.body : "";
    if (typeof rawBody !== "string" || !rawBody) {
      $done({});
      return;
    }
    if (rawBody.indexOf(INJECT_MARKER) !== -1) {
      $done({});
      return;
    }

    // 仅传回改写后的 body，不手动改动 headers，避免破坏 Shadowrocket 对 gzip 编码与 Content-Length 的自动重算
    const patchedBody = rawBody + "\n;\n" + buildClientInjectCode();
    $done({ body: patchedBody });
  }

  // =========================================================================
  // 5. 阶段 4：同源虚拟数据接口 (/mo/q/sr-user-replies-data)
  //    双源策略：未隐藏动态用户走贴吧官方 /c/u/feed/userpost；隐藏动态用户无缝回退 https://tb.anova.me/getPostsNew 并富化展示
  // =========================================================================

  function extractFragments(contentObj) {
    const textParts = [];
    const images = [];

    if (typeof contentObj === "string") {
      return { text: contentObj.trim(), images: images };
    }
    if (!Array.isArray(contentObj)) {
      return { text: "", images: images };
    }

    for (const frag of contentObj) {
      if (typeof frag === "string") {
        textParts.push(frag);
        continue;
      }
      if (!frag || typeof frag !== "object") continue;

      const fType = String(frag.type || "");
      const text = String(frag.text || "");
      const rawImg = String(frag.origin_src || frag.big_cdn_src || frag.cdn_src || frag.src || "");
      if (fType === "2") {
        const emo = String(frag.c || text);
        if (emo) textParts.push("[" + emo + "]");
      } else if (fType === "3" || (rawImg && (!text || text === "[图片]"))) {
        if (rawImg) {
          images.push(toHttpsUrl(rawImg));
        } else {
          textParts.push("[图片]");
        }
      } else if (fType === "5") {
        textParts.push("[视频]");
      } else if (fType === "10") {
        textParts.push("[语音]");
      } else if (text) {
        textParts.push(text);
      } else if (frag.link) {
        textParts.push(String(frag.link));
      }
    }

    return { text: textParts.join("").trim(), images: images };
  }

  function respondJson(payload) {
    $done({
      response: {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store, no-cache",
        },
        body: JSON.stringify(payload),
      },
    });
  }

  // 持久化缓存 tid -> 贴吧名（最多保留 200 条），加速翻页并支持已删楼层复用历史吧名
  function readTidForumCache() {
    if (typeof $persistentStore === "undefined" || !$persistentStore || typeof $persistentStore.read !== "function") {
      return {};
    }
    try {
      const raw = $persistentStore.read(TID_FORUM_KEY);
      if (!raw) return {};
      const obj = JSON.parse(raw);
      return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
    } catch (e) {
      return {};
    }
  }

  function writeTidForumCache(mapObj) {
    if (typeof $persistentStore === "undefined" || !$persistentStore || typeof $persistentStore.write !== "function") {
      return;
    }
    try {
      const keys = Object.keys(mapObj || {});
      const trimmed = {};
      const start = Math.max(0, keys.length - 200);
      for (let i = start; i < keys.length; i++) {
        const k = keys[i];
        if (mapObj[k]) trimmed[k] = mapObj[k];
      }
      $persistentStore.write(JSON.stringify(trimmed), TID_FORUM_KEY);
    } catch (e) {}
  }

  // 按优先级选取 tb.anova.me/getPostsNew 支持的身份参数：
  // 1. uid（对应手机贴吧资料页 tieba_uid，唯一且支持无用户名账号）
  // 2. username（传统百度用户名，排除 "-" 占位符）
  // 3. nickname（贴吧显示昵称兜底）
  function pickAnovaQueryIdentity(rec) {
    if (!rec || typeof rec !== "object") return null;
    const tuid = cleanTiebaUid(rec.tiebaUid);
    if (tuid) return { key: "uid", val: tuid };
    const uname = cleanUsername(rec.username);
    if (uname) return { key: "username", val: uname };
    const nick = String(rec.nickname || rec.name || "").trim();
    if (nick) return { key: "nickname", val: nick };
    return null;
  }

  // 若旧缓存或仅携带内部 uid / portrait 的记录尚未捕获完整身份（内部 uid 或 tieba_uid），自动调一次 /c/u/user/profile 补齐
  function ensureProfileIdentity(rec, needTiebaUid, callback) {
    const hasUid = Boolean(rec && rec.uid && /^\d+$/.test(String(rec.uid)));
    const hasTuid = Boolean(rec && cleanTiebaUid(rec.tiebaUid));
    if (!rec || (needTiebaUid ? hasTuid : hasUid)) {
      callback(rec);
      return;
    }
    const cleanPort = cleanPortrait(rec.portrait || "");
    if (
      (!hasUid && !cleanPort) ||
      typeof $httpClient === "undefined" ||
      !$httpClient ||
      typeof $httpClient.post !== "function"
    ) {
      callback(rec);
      return;
    }

    const reqParams = {
      _client_type: "2",
      _client_version: "12.52.1.0",
      need_post_count: "1",
    };
    if (hasUid) {
      reqParams.uid = String(rec.uid);
    } else {
      reqParams.friend_uid_portrait = cleanPort;
    }

    $httpClient.post(
      {
        url: "https://tiebac.baidu.com/c/u/user/profile",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "bdtb for Android 12.52.1.0",
        },
        body: encodeForm(signTiebaParams(reqParams)),
      },
      function (err, resp, body) {
        if (err || !body) {
          callback(rec);
          return;
        }
        try {
          const obj = JSON.parse(body);
          if (obj && obj.user && typeof obj.user === "object") {
            const username = cleanUsername(obj.user.name || "");
            const nickname = String(obj.user.name_show || username || rec.nickname || rec.name || "").trim();
            const updated = saveProfileRecord({
              uid: obj.user.id ? String(obj.user.id) : String(rec.uid || ""),
              tiebaUid: cleanTiebaUid(obj.user.tieba_uid || ""),
              username: username,
              nickname: nickname,
              portrait: cleanPortrait(obj.user.portrait || rec.portrait || ""),
              name: nickname,
              postNum: Number(obj.user.post_num || 0) || rec.postNum || 0,
              threadNum: Number(obj.user.thread_num || 0) || rec.threadNum || 0,
            });
            callback(updated || rec);
            return;
          }
        } catch (e) {}
        callback(rec);
      }
    );
  }

  // 剥离贴吧官方接口在回帖标题前自动拼接的 "回复：" / "回复:" 前缀，避免出现 "原帖：回复：..." 套娃
  function cleanThreadTitle(rawTitle) {
    return String(rawTitle || "").replace(/^(?:回复\s*[：:]\s*)+/i, "").trim();
  }

  // 拆分贴吧/第三方 API 的 "回复 <目标昵称> :<真实正文>" 模板字符串（同时清洗无用户名账号残留的空 "@"）
  function splitThirdPartyReplyContent(rawContent, selfNick) {
    const raw = String(rawContent || "").trim();
    const m = raw.match(/^回复\s+(.+?)\s:([\s\S]*)$/);
    if (!m) {
      return { replyTo: "", text: raw };
    }
    const target = m[1].replace(/^@+/, "").trim();
    const body = m[2].trim();
    if (!target || target === "-" || (selfNick && target === selfNick)) {
      return { replyTo: "", text: body };
    }
    return { replyTo: target, text: body };
  }

  // 当未还原出真实图片 URL（如该楼已删）时，将连续多个 "[图片][图片][图片]" 折叠为整洁的 "[图片 ×3]"
  function collapseInlineImagePlaceholders(text) {
    return String(text || "").replace(/(?:\[图片\]\s*){2,}/g, function (seg) {
      const cnt = (seg.match(/\[图片\]/g) || []).length;
      return cnt > 1 ? "[图片 ×" + cnt + "]" : seg;
    });
  }

  function parseAnovaPostEntry(post, selfNick) {
    if (!post || typeof post !== "object") return null;
    const href = toHttpsUrl(String(post.href || "").trim());
    const tidMatch = href.match(/\/p\/(\d+)/);
    const pidMatch = href.match(/[?&]pid=(\d+)/) || href.match(/#(\d+)(?:$|\?)/);
    const cidMatch = href.match(/[?&]cid=(\d+)/);

    const tid = tidMatch ? tidMatch[1] : String(post.tid || post.thread_id || "").replace(/[^0-9]+/g, "");
    const rawPid = pidMatch ? pidMatch[1] : String(post.pid || post.post_id || "").replace(/[^0-9]+/g, "");
    const rawCid = cidMatch && cidMatch[1] && cidMatch[1] !== "0" ? cidMatch[1] : "";

    const pid = rawCid || rawPid;
    const quotaPid = rawCid && rawPid && rawCid !== rawPid ? rawPid : "";
    const isSub = Boolean(quotaPid);
    const forumName = String(post.fname || post.forum_name || "").trim().replace(/吧$/, "");
    const threadTitle = cleanThreadTitle(post.title || "");
    const split = splitThirdPartyReplyContent(post.content || "", selfNick);
    const createTime = Number(post.create_time || post.time || 0) || 0;
    const images = Array.isArray(post.images)
      ? post.images
          .map(function (u) {
            return toHttpsUrl(String(u || ""));
          })
          .filter(Boolean)
      : [];

    if (!pid && !tid && !split.text && !threadTitle) return null;

    const url =
      href ||
      (tid && pid
        ? "https://tieba.baidu.com/p/" + tid + "?pid=" + pid + "#" + pid
        : tid
          ? "https://tieba.baidu.com/p/" + tid
          : "");

    return {
      pid: pid,
      tid: tid,
      fid: String(post.fid || post.forum_id || ""),
      forumName: forumName,
      threadTitle: threadTitle,
      floorNum: 0,
      isSub: isSub,
      isDeleted: false,
      floorReady: Boolean(quotaPid),
      createTime: createTime,
      replyTo: split.replyTo,
      text: split.text,
      images: images,
      quotaUser: "",
      quotaPid: quotaPid,
      quotaContent: "",
      url: url,
    };
  }

  // 有界并发调用贴吧 /c/f/pb/floor 为第三方源条目补齐所属贴吧名、精确时间、楼层号/楼中楼、层主原话与原图缩略图
  function enrichThirdPartyItems(items, selfNick, doneCallback) {
    if (!Array.isArray(items) || items.length === 0) {
      doneCallback(items);
      return;
    }

    const tidForumCache = readTidForumCache();
    let cacheDirty = false;
    for (const it of items) {
      if (!it.forumName && it.tid && tidForumCache[it.tid]) {
        it.forumName = tidForumCache[it.tid];
      }
    }

    if (typeof $httpClient === "undefined" || !$httpClient || typeof $httpClient.post !== "function") {
      for (const it of items) {
        if (!it.images || it.images.length === 0) {
          it.text = collapseInlineImagePlaceholders(it.text);
        }
      }
      doneCallback(items);
      return;
    }

    const tasks = items.filter(function (it) {
      return Boolean(it && it.tid && it.pid);
    });
    if (tasks.length === 0) {
      for (const it of items) {
        if (!it.images || it.images.length === 0) {
          it.text = collapseInlineImagePlaceholders(it.text);
        }
      }
      doneCallback(items);
      return;
    }

    let finished = false;
    let cursor = 0;
    let active = 0;
    let completed = 0;
    const CONCURRENCY = 6;
    const BUDGET_MS = 3200;
    let budgetTimer = null;

    function finalize() {
      if (finished) return;
      finished = true;
      if (budgetTimer && typeof clearTimeout === "function") {
        clearTimeout(budgetTimer);
        budgetTimer = null;
      }
      for (const it of items) {
        if (!it.forumName && it.tid && tidForumCache[it.tid]) {
          it.forumName = tidForumCache[it.tid];
        }
        if (!it.images || it.images.length === 0) {
          it.text = collapseInlineImagePlaceholders(it.text);
        }
      }
      if (cacheDirty) {
        writeTidForumCache(tidForumCache);
      }
      doneCallback(items);
    }

    if (typeof setTimeout === "function") {
      budgetTimer = setTimeout(finalize, BUDGET_MS);
    }

    function applyFloorResponse(item, fl) {
      if (!fl || typeof fl !== "object") return;
      const errCode = String(fl.error_code !== undefined ? fl.error_code : "");
      if (errCode === "4" || errCode === "28" || errCode === "29") {
        item.isDeleted = true;
        item.floorReady = true;
        return;
      }
      if (errCode !== "0") return;

      const fname = fl.forum && fl.forum.name ? String(fl.forum.name).trim().replace(/吧$/, "") : "";
      if (fname) {
        item.forumName = fname;
        if (item.tid && tidForumCache[item.tid] !== fname) {
          tidForumCache[item.tid] = fname;
          cacheDirty = true;
        }
      }
      if (!item.fid && fl.forum && fl.forum.id) {
        item.fid = String(fl.forum.id);
      }

      const postObj = fl.post && typeof fl.post === "object" ? fl.post : null;
      if (!postObj || !postObj.id) return;

      const parentPid = String(postObj.id);
      const floorNum = Number(postObj.floor || 0) || 0;
      if (floorNum > 0) item.floorNum = floorNum;

      if (parentPid === item.pid) {
        // 主楼层回帖：还原原图列表、表情、精确时间戳，并清理第三方源冗余的 1 楼楼主回复头
        item.isSub = false;
        item.floorReady = true;
        item.createTime = Number(postObj.time || 0) || item.createTime;
        const frag = extractFragments(postObj.content);
        if (frag.images.length > 0) {
          item.images = frag.images;
        }
        const sp = splitThirdPartyReplyContent(frag.text, selfNick);
        item.replyTo = sp.replyTo;
        item.text = sp.text;
        return;
      }

      // 楼中楼回帖：记录父楼层 quotaPid 与层主原话，并在 subpost_list 中匹配当前楼中楼条目
      item.isSub = true;
      item.quotaPid = parentPid;
      item.floorReady = true;

      const pAuthorRaw =
        postObj.author && typeof postObj.author === "object"
          ? String(postObj.author.name_show || postObj.author.name || "").replace(/^@+/, "").trim()
          : "";
      const pAuthor = pAuthorRaw === "-" ? "" : pAuthorRaw;
      const pFrag = extractFragments(postObj.content);
      item.quotaUser = pAuthor;
      item.quotaContent = collapseInlineImagePlaceholders(
        pFrag.text || (pFrag.images.length > 0 ? "[图片]" : "")
      );

      const subList = Array.isArray(fl.subpost_list) ? fl.subpost_list : [];
      let matchedSp = null;
      for (const spItem of subList) {
        if (spItem && String(spItem.id || "") === item.pid) {
          matchedSp = spItem;
          break;
        }
      }

      if (matchedSp) {
        item.createTime = Number(matchedSp.time || 0) || item.createTime;
        const spFrag = extractFragments(matchedSp.content);
        if (spFrag.images.length > 0) {
          item.images = spFrag.images;
        }
        const spSplit = splitThirdPartyReplyContent(spFrag.text, selfNick);
        // 若楼中楼直接回复该层层主，下方引用框已展示 "回复 @层主：..."，正文不再重复显示回复前缀
        item.replyTo = spSplit.replyTo && spSplit.replyTo !== pAuthor ? spSplit.replyTo : "";
        item.text = spSplit.text;
      } else if (item.replyTo && item.replyTo === pAuthor) {
        item.replyTo = "";
      }
    }

    function pump() {
      if (finished) return;
      if (completed >= tasks.length) {
        finalize();
        return;
      }
      while (!finished && active < CONCURRENCY && cursor < tasks.length) {
        const item = tasks[cursor++];
        active++;
        const floorParams = signTiebaParams({
          _client_type: "2",
          _client_version: "8.0.0",
          kz: item.tid,
          pid: item.pid,
        });
        $httpClient.post(
          {
            url: "https://tiebac.baidu.com/c/f/pb/floor",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              "User-Agent": "bdtb for Android 8.0.0",
            },
            body: encodeForm(floorParams),
          },
          function (err, resp, body) {
            active--;
            completed++;
            if (!finished && !err && body) {
              try {
                applyFloorResponse(item, JSON.parse(body));
              } catch (e) {}
            }
            if (!finished) {
              if (completed >= tasks.length) {
                finalize();
              } else {
                pump();
              }
            }
          }
        );
      }
    }

    pump();
  }

  // 隐藏动态用户：走第三方 https://tb.anova.me/getPostsNew 数据源并执行受控富化
  function fetchFromThirdPartyApi(initialRec, pn) {
    if (typeof $httpClient === "undefined" || !$httpClient || typeof $httpClient.get !== "function") {
      respondJson({ ok: false, error: "当前环境不支持 $httpClient.get" });
      return;
    }

    ensureProfileIdentity(initialRec, true, function (activeRec) {
      const ident = pickAnovaQueryIdentity(activeRec);
      if (!ident) {
        respondJson({
          ok: false,
          error: "暂未捕获当前主页用户标识，请退出重试或下拉刷新主页",
        });
        return;
      }

      const apiParams = {
        fname: "",
        [ident.key]: ident.val,
        page: String(pn),
      };

      $httpClient.get(
        {
          url: "https://tb.anova.me/getPostsNew?" + encodeForm(apiParams),
          headers: {
            Accept: "application/json, text/plain, */*",
            Referer: "https://tb.anova.me/",
            "User-Agent":
              "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
          },
        },
        function (error, response, data) {
          if (error || !data) {
            respondJson({
              ok: false,
              error: "拉取第三方回帖接口失败：" + String(error || "空响应"),
            });
            return;
          }
          try {
            const parsed = JSON.parse(data);
            if (!parsed || typeof parsed !== "object") {
              respondJson({ ok: false, error: "解析第三方回帖响应失败" });
              return;
            }

            if (!Array.isArray(parsed.posts)) {
              const msg = String(parsed.msg || "").trim();
              if (/没有查询到回复|暂无回复|无回复/.test(msg)) {
                respondJson({
                  ok: true,
                  source: "third",
                  pn: pn,
                  hasMore: false,
                  user: activeRec,
                  items: [],
                });
                return;
              }
              respondJson({
                ok: false,
                error: "第三方回帖接口返回：" + (msg || "查询失败"),
              });
              return;
            }

            let selfNick = String((activeRec && (activeRec.nickname || activeRec.name)) || "").trim();
            if (parsed.user && typeof parsed.user === "object") {
              if (parsed.user.nickname) {
                selfNick = String(parsed.user.nickname).trim() || selfNick;
                if (activeRec && !activeRec.name) {
                  activeRec.name = selfNick;
                  activeRec.nickname = selfNick;
                }
              }
              if (activeRec && !activeRec.portrait && typeof parsed.user.avatar === "string") {
                const pm = parsed.user.avatar.match(/(tb\.1\.[A-Za-z0-9._-]+)/);
                if (pm) activeRec.portrait = pm[1];
              }
            }

            const rawList = parsed.posts;
            const items = [];
            for (const entry of rawList) {
              const item = parseAnovaPostEntry(entry, selfNick);
              if (item) items.push(item);
            }

            const hasMore =
              (parsed.hasNext === 1 || parsed.hasNext === true || parsed.hasNext === "1") &&
              rawList.length > 0;

            enrichThirdPartyItems(items, selfNick, function (enrichedItems) {
              respondJson({
                ok: true,
                source: "third",
                pn: pn,
                hasMore: hasMore,
                user: activeRec,
                items: enrichedItems,
              });
            });
          } catch (parseErr) {
            respondJson({ ok: false, error: "解析第三方回帖响应失败" });
          }
        }
      );
    });
  }

  function handleRepliesDataRequest(reqUrl) {
    const query = parseQuery(reqUrl);
    const pn = Math.max(1, parseInt(query.pn || "1", 10) || 1);
    const rn = Math.min(30, Math.max(10, parseInt(query.rn || "20", 10) || 20));
    const forceThird = query.source === "third";

    const initialRec = findProfileRecord(
      query.uid || "",
      query.portrait || "",
      query.name || "",
      query.tieba_uid || ""
    );

    if (forceThird) {
      fetchFromThirdPartyApi(initialRec, pn);
      return;
    }

    ensureProfileIdentity(initialRec, false, function (record) {
      // 若无百度内部数字 uid（例如仅从页面拿到 tieba_uid 或昵称），直接走第三方数据源
      if (!record || !record.uid || !/^\d+$/.test(String(record.uid))) {
        fetchFromThirdPartyApi(record || initialRec, pn);
        return;
      }

      if (typeof $httpClient === "undefined" || !$httpClient || typeof $httpClient.post !== "function") {
        fetchFromThirdPartyApi(record, pn);
        return;
      }

      const signedParams = signTiebaParams({
        _client_type: "2",
        _client_version: "8.0.0",
        is_thread: "0",
        need_content: "1",
        pn: String(pn),
        rn: String(rn),
        uid: String(record.uid),
      });

      $httpClient.post(
        {
          url: "https://tiebac.baidu.com/c/u/feed/userpost",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": "bdtb for Android 8.0.0",
          },
          body: encodeForm(signedParams),
        },
        function (error, response, data) {
          if (error || !data) {
            respondJson({
              ok: false,
              error: "拉取贴吧回帖接口失败：" + String(error || "空响应"),
            });
            return;
          }
          try {
            const parsed = JSON.parse(data);
            const errCode = String(parsed.error_code || "0");
            if (errCode !== "0") {
              respondJson({
                ok: false,
                error: "贴吧接口返回错误 (" + errCode + ")：" + String(parsed.error_msg || ""),
              });
              return;
            }

            const rawList = Array.isArray(parsed.post_list) ? parsed.post_list : [];
            const isHidden = String(parsed.hide_post || "0") === "1" && rawList.length === 0;

            // 检测到该用户隐藏动态时，自动无缝切换至第三方 tb.anova.me/getPostsNew 数据源
            if (isHidden) {
              fetchFromThirdPartyApi(record, pn);
              return;
            }

            const items = [];
            const tidForumCache = readTidForumCache();
            let cacheDirty = false;

            for (const group of rawList) {
              if (!group || typeof group !== "object") continue;
              const tid = String(group.thread_id || "");
              const fid = String(group.forum_id || "");
              const forumName = String(group.forum_name || "").trim().replace(/吧$/, "");
              const threadTitle = cleanThreadTitle(group.title || "");
              if (tid && forumName && tidForumCache[tid] !== forumName) {
                tidForumCache[tid] = forumName;
                cacheDirty = true;
              }
              const groupTopPid = String(group.post_id || "");
              const quota = group.quota && typeof group.quota === "object" ? group.quota : null;
              const rawQuotaUser = quota ? String(quota.user_name || "").replace(/^@+/, "").trim() : "";
              const groupQuotaUser = rawQuotaUser === "-" ? "" : rawQuotaUser;
              const groupQuotaPid = quota && quota.post_id ? String(quota.post_id) : "";
              const groupQuotaContent = quota
                ? collapseInlineImagePlaceholders(String(quota.content || "").trim())
                : "";
              const contentList = Array.isArray(group.content) ? group.content : [];

              for (let idx = 0; idx < contentList.length; idx++) {
                const entry = contentList[idx];
                if (!entry || typeof entry !== "object") continue;
                const pid = String(entry.post_id || "");
                if (!pid) continue;
                const isSub = String(entry.post_type || "0") === "1";
                // 官方接口同一 group 下的 group.quota 仅属于顶层 group.post_id（即首条回帖），其余同帖回帖不可错绑同一引用
                const matchesGroupQuota = isSub && Boolean(quota) && (groupTopPid ? pid === groupTopPid : idx === 0);
                const quotaUser = matchesGroupQuota ? groupQuotaUser : "";
                const quotaPid = matchesGroupQuota ? groupQuotaPid : "";
                const quotaContent = matchesGroupQuota ? groupQuotaContent : "";

                const frag = extractFragments(entry.post_content);
                let replyTo = "";
                let bodyText = frag.text;
                if (bodyText) {
                  const spSplit = splitThirdPartyReplyContent(
                    bodyText,
                    String((record && (record.nickname || record.name)) || "").trim()
                  );
                  if (spSplit.text !== bodyText || spSplit.replyTo) {
                    bodyText = spSplit.text;
                    if (spSplit.replyTo && spSplit.replyTo !== quotaUser) {
                      replyTo = spSplit.replyTo;
                    }
                  }
                }
                if (!frag.images || frag.images.length === 0) {
                  bodyText = collapseInlineImagePlaceholders(bodyText);
                }
                const url = tid
                  ? "https://tieba.baidu.com/p/" + tid + "?pid=" + pid + "#" + pid
                  : "";
                items.push({
                  pid: pid,
                  tid: tid,
                  fid: fid,
                  forumName: forumName,
                  threadTitle: threadTitle,
                  floorNum: 0,
                  isSub: isSub,
                  isDeleted: false,
                  floorReady: !isSub || Boolean(quotaPid),
                  createTime: Number(entry.create_time || 0) || 0,
                  replyTo: replyTo,
                  text: bodyText,
                  images: frag.images,
                  quotaUser: quotaUser,
                  quotaPid: quotaPid,
                  quotaContent: quotaContent,
                  url: url,
                });
              }
            }

            if (cacheDirty) {
              writeTidForumCache(tidForumCache);
            }

            // 即使删帖缺口导致本页条目不足 rn，只要 rawList 非空仍允许继续翻下一页
            respondJson({
              ok: true,
              source: "official",
              pn: pn,
              hasMore: rawList.length > 0,
              user: record,
              items: items,
            });
          } catch (parseErr) {
            respondJson({ ok: false, error: "解析回帖响应失败" });
          }
        }
      );
    });
  }

  // =========================================================================
  // 5b. 阶段 4b/5：登记待定位楼层 + 改写原生 pb/firstPage & pb/page Protobuf 请求
  // =========================================================================

  function readPbTarget() {
    try {
      if (typeof $persistentStore === "undefined" || !$persistentStore) return null;
      const raw = $persistentStore.read(PB_TARGET_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      if (!obj || typeof obj !== "object" || !obj.tid || !obj.pid) return null;
      return obj;
    } catch (e) {
      return null;
    }
  }

  function writePbTarget(obj) {
    try {
      if (typeof $persistentStore === "undefined" || !$persistentStore) return;
      $persistentStore.write(obj ? JSON.stringify(obj) : "", PB_TARGET_KEY);
    } catch (e) {}
  }

  function handlePbTargetRequest(reqUrl) {
    const query = parseQuery(reqUrl);
    const tid = /^\d+$/.test(String(query.tid || "")) ? String(query.tid) : "";
    const pid = /^\d+$/.test(String(query.pid || "")) ? String(query.pid) : "";
    if (!tid || !pid) {
      respondJson({ ok: false });
      return;
    }

    // 先立即写入原始 pid 保底，防止前端超时提前唤起原生页面时无目标记录
    writePbTarget({
      tid: tid,
      pid: pid,
      ts: Date.now(),
      reqFirst: false,
      reqPage: false,
      respFirst: false,
      respPage: false,
    });

    if (
      query.direct === "1" ||
      typeof $httpClient === "undefined" ||
      !$httpClient ||
      typeof $httpClient.post !== "function"
    ) {
      respondJson({ ok: true, floorPid: pid });
      return;
    }

    // getPostsNew 返回的 href pid 可能是楼中楼 spid；通过 /c/f/pb/floor 统一反查真实主楼层 post.id，确保原生 pb/page 精准定位并置顶
    const floorParams = signTiebaParams({
      _client_type: "2",
      _client_version: "8.0.0",
      kz: tid,
      pid: pid,
    });

    $httpClient.post(
      {
        url: "https://tiebac.baidu.com/c/f/pb/floor",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "bdtb for Android 8.0.0",
        },
        body: encodeForm(floorParams),
      },
      function (err, resp, body) {
        let resolvedPid = pid;
        if (!err && body) {
          try {
            const fl = JSON.parse(body);
            if (
              fl &&
              String(fl.error_code || "0") === "0" &&
              fl.post &&
              fl.post.id &&
              /^\d+$/.test(String(fl.post.id))
            ) {
              resolvedPid = String(fl.post.id);
            }
          } catch (e) {}
        }
        if (resolvedPid !== pid) {
          writePbTarget({
            tid: tid,
            pid: resolvedPid,
            ts: Date.now(),
            reqFirst: false,
            reqPage: false,
            respFirst: false,
            respPage: false,
          });
        }
        respondJson({ ok: true, floorPid: resolvedPid });
      }
    );
  }

  function toUint8Array(raw) {
    if (!raw) return null;
    if (raw instanceof Uint8Array) return raw;
    if (typeof ArrayBuffer !== "undefined" && raw instanceof ArrayBuffer) return new Uint8Array(raw);
    return null;
  }

  function concatUint8(chunks) {
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }

  function findBytesSeq(haystack, needle, startPos) {
    const start = startPos || 0;
    const limit = haystack.length - needle.length;
    for (let i = start; i <= limit; i += 1) {
      let ok = true;
      for (let j = 0; j < needle.length; j += 1) {
        if (haystack[i + j] !== needle[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return i;
    }
    return -1;
  }

  function asciiBytes(str) {
    const arr = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i += 1) arr[i] = str.charCodeAt(i) & 0xff;
    return arr;
  }

  function readPbVarint(buf, pos) {
    let p = pos;
    let lo = 0;
    let hi = 0;
    let shift = 0;
    while (p < buf.length && p - pos < 10) {
      const b = buf[p];
      p += 1;
      const chunk = b & 0x7f;
      if (shift < 28) {
        lo |= chunk << shift;
      } else if (shift === 28) {
        lo |= (chunk & 0x0f) << 28;
        hi |= chunk >>> 4;
      } else {
        hi |= chunk << (shift - 32);
      }
      if ((b & 0x80) === 0) {
        const isNeg = (hi & 0x80000000) !== 0;
        const valNum = isNeg ? -1 : (hi >>> 0) * 4294967296 + (lo >>> 0);
        return { value: valNum, isNeg: isNeg, next: p };
      }
      shift += 7;
    }
    return null;
  }

  function encodePbVarintNum(num) {
    const bytes = [];
    let n = num;
    while (n >= 0x80) {
      bytes.push((n & 0x7f) | 0x80);
      n = Math.floor(n / 128);
    }
    bytes.push(n & 0x7f);
    return new Uint8Array(bytes);
  }

  // 十进制非负整数字符串转标准 Protobuf uint64 varint（不依赖 BigInt，精确到任意 64 位整数）
  function encodePbVarintDecStr(decStr) {
    let digits = String(decStr || "0").replace(/^0+(?=\d)/, "");
    if (!/^\d+$/.test(digits)) return new Uint8Array([0]);
    if (digits === "0") return new Uint8Array([0]);
    const bytes = [];
    while (digits !== "0") {
      let nextDigits = "";
      let rem = 0;
      for (let i = 0; i < digits.length; i += 1) {
        const cur = rem * 10 + (digits.charCodeAt(i) - 48);
        const q = Math.floor(cur / 128);
        rem = cur % 128;
        if (nextDigits.length > 0 || q > 0) {
          nextDigits += String(q);
        }
      }
      digits = nextDigits || "0";
      bytes.push(digits !== "0" ? (rem | 0x80) : rem);
    }
    return new Uint8Array(bytes);
  }

  function scanPbFields(buf) {
    const fields = [];
    let pos = 0;
    while (pos < buf.length) {
      const start = pos;
      const tag = readPbVarint(buf, pos);
      if (!tag) return null;
      pos = tag.next;
      const fieldNo = Math.floor(tag.value / 8);
      const wireType = tag.value & 7;
      if (fieldNo <= 0 || wireType === 3 || wireType === 4 || wireType > 5) return null;

      let valStart = pos;
      let valEnd = pos;
      let varintRes = null;
      if (wireType === 0) {
        varintRes = readPbVarint(buf, pos);
        if (!varintRes) return null;
        pos = varintRes.next;
        valEnd = pos;
      } else if (wireType === 1) {
        if (pos + 8 > buf.length) return null;
        pos += 8;
        valEnd = pos;
      } else if (wireType === 5) {
        if (pos + 4 > buf.length) return null;
        pos += 4;
        valEnd = pos;
      } else if (wireType === 2) {
        const lenRes = readPbVarint(buf, pos);
        if (!lenRes || lenRes.isNeg || pos + lenRes.value > buf.length) return null;
        pos = lenRes.next;
        valStart = pos;
        pos += lenRes.value;
        valEnd = pos;
      }

      fields.push({
        field: fieldNo,
        wireType: wireType,
        start: start,
        end: pos,
        valStart: valStart,
        valEnd: valEnd,
        varint: varintRes,
      });
    }
    return fields;
  }

  function bytesRangeEqual(buf, start, end, expected) {
    const len = end - start;
    if (len !== expected.length) return false;
    for (let i = 0; i < len; i += 1) {
      if (buf[start + i] !== expected[i]) return false;
    }
    return true;
  }

  function patchPbPageReqProto(pbBytes, targetTid, targetPid) {
    const topFields = scanPbFields(pbBytes);
    if (!topFields) return null;
    const targetTidBytes = encodePbVarintDecStr(targetTid);

    let patched = false;
    const topChunks = [];
    for (const tf of topFields) {
      if (tf.field === 1 && tf.wireType === 2) {
        const dataBuf = pbBytes.subarray(tf.valStart, tf.valEnd);
        const dataFields = scanPbFields(dataBuf);
        if (!dataFields) return null;

        let tidMatched = false;
        let reqPidVal = -1;
        let reqPnVal = 0;
        for (const df of dataFields) {
          if (df.field === 2 && df.wireType === 0) {
            tidMatched = bytesRangeEqual(dataBuf, df.valStart, df.valEnd, targetTidBytes);
          } else if (df.field === 4 && df.wireType === 0 && df.varint) {
            reqPidVal = df.varint.isNeg ? -1 : df.varint.value;
          } else if (df.field === 39 && df.wireType === 0 && df.varint && !df.varint.isNeg) {
            reqPnVal = df.varint.value;
          }
        }

        // 严格防误伤：仅当 tid 精确匹配（64 位 varint 字节无损比对）、客户端未自带正 pid、且为首屏请求 (pn <= 1) 时注入
        if (!tidMatched || reqPidVal > 0 || reqPnVal > 1) {
          return null;
        }

        let seenF4 = false;
        let seenF8 = false;
        const dataChunks = [];
        const f4Tag = encodePbVarintNum((4 << 3) | 0);
        const f4Val = encodePbVarintDecStr(targetPid);
        const f8Tag = encodePbVarintNum((8 << 3) | 0);
        const f8Val = encodePbVarintNum(1);

        for (const df of dataFields) {
          if (df.field === 4 && df.wireType === 0) {
            seenF4 = true;
            dataChunks.push(f4Tag, f4Val);
            continue;
          }
          if (df.field === 8 && df.wireType === 0) {
            seenF8 = true;
            dataChunks.push(f8Tag, f8Val);
            continue;
          }
          dataChunks.push(dataBuf.subarray(df.start, df.end));
        }
        if (!seenF4) dataChunks.push(f4Tag, f4Val);
        if (!seenF8) dataChunks.push(f8Tag, f8Val);

        const newData = concatUint8(dataChunks);
        topChunks.push(encodePbVarintNum((1 << 3) | 2), encodePbVarintNum(newData.length), newData);
        patched = true;
      } else {
        topChunks.push(pbBytes.subarray(tf.start, tf.end));
      }
    }

    return patched ? concatUint8(topChunks) : null;
  }

  function handlePbPageRequest(reqUrl) {
    const target = readPbTarget();
    if (!target || Date.now() - Number(target.ts || 0) > PB_TARGET_TTL_MS) {
      if (target) writePbTarget(null);
      $done({});
      return;
    }

    const isFirstPage = /\/c\/f\/pb\/firstPage(\?|$)/i.test(reqUrl);
    if (isFirstPage && target.reqFirst) {
      $done({});
      return;
    }
    if (!isFirstPage && target.reqPage) {
      $done({});
      return;
    }

    const rawBody = toUint8Array(typeof $request !== "undefined" && $request ? $request.body : null);
    if (!rawBody || rawBody.length < 16) {
      $done({});
      return;
    }

    // 解析 multipart/form-data 中的 name="data" 二进制段
    const marker = asciiBytes('name="data"');
    const headerSep = asciiBytes("\r\n\r\n");
    const endSep = asciiBytes("\r\n--");

    let pbStart = 0;
    let pbEnd = rawBody.length;
    const partIdx = findBytesSeq(rawBody, marker, 0);
    if (partIdx !== -1) {
      const sepIdx = findBytesSeq(rawBody, headerSep, partIdx);
      if (sepIdx === -1) {
        $done({});
        return;
      }
      pbStart = sepIdx + headerSep.length;
      const tailIdx = findBytesSeq(rawBody, endSep, pbStart);
      if (tailIdx === -1) {
        $done({});
        return;
      }
      pbEnd = tailIdx;
    }

    const pbSlice = rawBody.subarray(pbStart, pbEnd);
    const patchedPb = patchPbPageReqProto(pbSlice, String(target.tid), String(target.pid));
    if (!patchedPb) {
      $done({});
      return;
    }

    // 仅标记请求阶段已消费，保留 target 供随后的 http-response 阶段将目标楼层置顶至首屏首位
    if (isFirstPage) {
      target.reqFirst = true;
    } else {
      target.reqPage = true;
    }
    writePbTarget(target);

    const finalBody = partIdx !== -1
      ? concatUint8([rawBody.subarray(0, pbStart), patchedPb, rawBody.subarray(pbEnd)])
      : patchedPb;
    $done({ body: finalBody });
  }

  // 直接按 64 位标准 varint 字节序列匹配 Post 消息体中的全局唯一楼层 ID（field 1, varint），零精度损失且零字符串分配
  function postMatchesTargetVarint(postBytes, targetPidBytes) {
    let pos = 0;
    while (pos < postBytes.length) {
      const tag = readPbVarint(postBytes, pos);
      if (!tag) return false;
      pos = tag.next;
      const fieldNo = Math.floor(tag.value / 8);
      const wireType = tag.value & 7;
      if (fieldNo === 1 && wireType === 0) {
        let end = pos;
        while (end < postBytes.length && end - pos < 10) {
          const b = postBytes[end];
          end += 1;
          if ((b & 0x80) === 0) {
            return bytesRangeEqual(postBytes, pos, end, targetPidBytes);
          }
        }
        return false;
      }
      if (wireType === 0) {
        const v = readPbVarint(postBytes, pos);
        if (!v) return false;
        pos = v.next;
      } else if (wireType === 1) {
        pos += 8;
      } else if (wireType === 5) {
        pos += 4;
      } else if (wireType === 2) {
        const l = readPbVarint(postBytes, pos);
        if (!l || l.isNeg) return false;
        pos = l.next + l.value;
      } else {
        return false;
      }
    }
    return false;
  }

  // 在 PbPageResIdl.data.field 7 (post_list) 中把目标 pid 所在楼层原字节置顶到首位
  function promoteTargetPostInResp(respBytes, targetPid) {
    const topFields = scanPbFields(respBytes);
    if (!topFields) return null;
    const targetPidBytes = encodePbVarintDecStr(targetPid);

    let modified = false;
    const topChunks = [];
    for (const tf of topFields) {
      if (tf.field === 2 && tf.wireType === 2) {
        const dataBuf = respBytes.subarray(tf.valStart, tf.valEnd);
        const dataFields = scanPbFields(dataBuf);
        if (!dataFields) return null;

        const postSlots = [];
        let targetSlotPos = -1;
        for (let idx = 0; idx < dataFields.length; idx += 1) {
          const df = dataFields[idx];
          if (df.field === 7 && df.wireType === 2) {
            if (targetSlotPos === -1) {
              const postSlice = dataBuf.subarray(df.valStart, df.valEnd);
              if (postMatchesTargetVarint(postSlice, targetPidBytes)) {
                targetSlotPos = postSlots.length;
              }
            }
            postSlots.push(idx);
          }
        }

        // 未找到目标楼层或已在首位时严格幂等不改写
        if (targetSlotPos <= 0 || postSlots.length < 2) {
          topChunks.push(respBytes.subarray(tf.start, tf.end));
          continue;
        }

        // 将目标 Post 移到第一个 field 7 槽位，其余 field 7 按原顺序顺延，其他字段原位不动
        const reorderedSlots = [postSlots[targetSlotPos]];
        for (let k = 0; k < postSlots.length; k += 1) {
          if (k !== targetSlotPos) reorderedSlots.push(postSlots[k]);
        }

        const dataChunks = [];
        let slotCursor = 0;
        for (let idx = 0; idx < dataFields.length; idx += 1) {
          const df = dataFields[idx];
          if (df.field === 7 && df.wireType === 2) {
            const srcField = dataFields[reorderedSlots[slotCursor]];
            slotCursor += 1;
            dataChunks.push(dataBuf.subarray(srcField.start, srcField.end));
          } else {
            dataChunks.push(dataBuf.subarray(df.start, df.end));
          }
        }

        const newData = concatUint8(dataChunks);
        topChunks.push(encodePbVarintNum((2 << 3) | 2), encodePbVarintNum(newData.length), newData);
        modified = true;
      } else {
        topChunks.push(respBytes.subarray(tf.start, tf.end));
      }
    }

    return modified ? concatUint8(topChunks) : null;
  }

  function handlePbPageResponse(reqUrl) {
    const target = readPbTarget();
    if (!target || Date.now() - Number(target.ts || 0) > PB_TARGET_TTL_MS) {
      if (target) writePbTarget(null);
      $done({});
      return;
    }

    const isFirstPage = /\/c\/f\/pb\/firstPage(\?|$)/i.test(reqUrl);
    // 仅处理请求阶段已确认命中并注入过 pid 的那一次首屏响应，避免 8 秒窗口内看其他帖或翻第 2 页时误扫描/误清空
    if (isFirstPage ? (!target.reqFirst || target.respFirst) : (!target.reqPage || target.respPage)) {
      $done({});
      return;
    }

    const rawBody = toUint8Array(typeof $response !== "undefined" && $response ? $response.body : null);
    if (!rawBody || rawBody.length < 16) {
      $done({});
      return;
    }

    const patched = promoteTargetPostInResp(rawBody, String(target.pid));
    if (isFirstPage) {
      target.respFirst = true;
    } else {
      target.respPage = true;
    }
    // 贴吧客户端进帖时并发请求 firstPage 与 page，须待主列表响应 respPage 完成后再清空 target，确保双响应均完成置顶
    if (target.respPage) {
      writePbTarget(null);
    } else {
      writePbTarget(target);
    }

    if (!patched) {
      $done({});
      return;
    }
    $done({ body: patched });
  }

  // =========================================================================
  // 6. 主路由分发
  // =========================================================================

  try {
    const reqUrl = typeof $request !== "undefined" && $request && typeof $request.url === "string"
      ? $request.url
      : "";
    const isResponse = typeof $response !== "undefined" && $response !== null;

    if (!isResponse) {
      if (/\/mo\/q\/sr-user-replies-data(\?|$)/i.test(reqUrl)) {
        handleRepliesDataRequest(reqUrl);
        return;
      }
      if (/\/mo\/q\/sr-pb-target(\?|$)/i.test(reqUrl)) {
        handlePbTargetRequest(reqUrl);
        return;
      }
      if (/\/c\/f\/pb\/(firstPage|page)(\?|$)/i.test(reqUrl)) {
        handlePbPageRequest(reqUrl);
        return;
      }
      if (/\/(heicha\/mm\/\d+\/acs-\d+\.js|radar-sdk\/prod\/js\/[^/]+\/es5\/radar\.min\.js)(\?|$)/i.test(reqUrl)) {
        handleScriptRequest();
        return;
      }
      $done({});
      return;
    }

    if (/\/c\/f\/pb\/(firstPage|page)(\?|$)/i.test(reqUrl)) {
      handlePbPageResponse(reqUrl);
      return;
    }

    if (/\/c\/u\/user\/profile(\?|$)/i.test(reqUrl)) {
      handleProfileResponse();
      return;
    }

    if (/\/(heicha\/mm\/\d+\/acs-\d+\.js|radar-sdk\/prod\/js\/[^/]+\/es5\/radar\.min\.js)(\?|$)/i.test(reqUrl)) {
      handleScriptResponse();
      return;
    }

    $done({});
  } catch (err) {
    $done({});
  }
})();
