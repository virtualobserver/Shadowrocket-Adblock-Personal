// B站分享链接去隐私化脚本（适配 Shadowrocket http-request 与 http-response）
// 原理：
// 1. http-request 阶段（不改写请求体以免破坏签名）：从 /x/share/click 请求体提取干净的目标链接
//    （如 share_content、oid 及时间标点 tid），规范化后存入 $persistentStore。
// 2. http-response 阶段：将响应体 data.content / data.link / data.url 中的追踪短链（如 https://b23.tv/AbCdEfG）
//    或带隐私参数的 bilibili.com 链接替换为干净直链（保留分 P 参数 p 与时间标点参数 t），同时保留原标题与标记点文案。

(function () {
  const STORE_KEY = "bili_share_clean_last";
  const CACHE_TTL_MS = 15000;

  // 需要剥离的 B 站分享与追踪参数集合
  const TRACKING_PARAMS = {
    share_from: true,
    share_medium: true,
    share_plat: true,
    share_session_id: true,
    share_source: true,
    share_tag: true,
    bbid: true,
    ts: true,
    vd_source: true,
    buvid: true,
    unique_k: true,
    spm_id_from: true,
    spmid: true,
    from_spmid: true,
    mid: true,
    is_story_h5: true,
    plat_id: true,
    from: true,
    seid: true,
    msource: true,
    refer_from: true,
    up_id: true,
    csource: true,
    share_times: true,
    timestamp: true,
    trackid: true,
  };

  function safeDecode(str) {
    if (typeof str !== "string") {
      return "";
    }
    const plusFixed = str.replace(/\+/g, " ");
    try {
      return decodeURIComponent(plusFixed);
    } catch (e) {
      return plusFixed;
    }
  }

  function parseFormBody(body) {
    const out = {};
    if (typeof body !== "string" || !body) {
      return out;
    }
    const pairs = body.split("&");
    for (const pair of pairs) {
      if (!pair) continue;
      const eqIdx = pair.indexOf("=");
      if (eqIdx === -1) {
        out[safeDecode(pair)] = "";
      } else {
        const k = safeDecode(pair.slice(0, eqIdx));
        const v = safeDecode(pair.slice(eqIdx + 1));
        out[k] = v;
      }
    }
    return out;
  }

  const RE_SPLIT_URL = /^(https?:)\/\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i;
  const RE_MARK_POINT = /【[^】]*标记点\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[^】]*】/;
  const RE_B23_URL = /https?:\/\/(?:www\.)?b23\.tv\/[A-Za-z0-9._~:/?#\[\]@!$&()*+,;=%-]+/gi;
  const RE_BILI_URL = /https?:\/\/[a-z0-9.-]*bilibili\.com\/[A-Za-z0-9._~:/?#\[\]@!$&()*+,;=%-]+/gi;

  function splitUrl(rawUrl) {
    const m = String(rawUrl || "").match(RE_SPLIT_URL);
    if (!m) {
      return null;
    }
    return {
      protocol: m[1].toLowerCase(),
      host: m[2].toLowerCase(),
      origin: m[1].toLowerCase() + "//" + m[2].toLowerCase(),
      pathname: m[3] || "/",
      search: m[4] || "",
      hash: m[5] || "",
    };
  }

  function parseQueryPairs(search) {
    const list = [];
    if (!search || search[0] !== "?") {
      return list;
    }
    const raw = search.slice(1);
    if (!raw) return list;
    for (const part of raw.split("&")) {
      if (!part) continue;
      const eq = part.indexOf("=");
      if (eq === -1) {
        list.push({ key: safeDecode(part), rawPair: part, val: "" });
      } else {
        const k = safeDecode(part.slice(0, eq));
        const v = safeDecode(part.slice(eq + 1));
        list.push({ key: k, rawPair: part, val: v });
      }
    }
    return list;
  }

  const BV_TABLE = "FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf";

  // 离线将十进制视频 aid 转为标准 BV 号（兼容 BigInt 缺失环境降级回 av 号）
  function av2bv(aidStr) {
    if (!aidStr || !/^\d+$/.test(String(aidStr))) {
      return null;
    }
    if (typeof BigInt !== "function") {
      return "av" + String(aidStr);
    }
    const xorCode = BigInt("23442827791579");
    const maxAid = BigInt("2251799813685248");
    const base = BigInt(58);
    const zero = BigInt(0);
    const arr = ["B", "V", "1", "0", "0", "0", "0", "0", "0", "0", "0", "0"];
    let bvIdx = arr.length - 1;
    let tmp = (maxAid | BigInt(String(aidStr))) ^ xorCode;
    while (tmp !== zero && bvIdx >= 3) {
      arr[bvIdx] = BV_TABLE.charAt(Number(tmp % base));
      tmp = tmp / base;
      bvIdx--;
    }
    let swap = arr[3];
    arr[3] = arr[9];
    arr[9] = swap;
    swap = arr[4];
    arr[4] = arr[7];
    arr[7] = swap;
    return arr.join("");
  }

  function parsePositiveIntStr(val) {
    if (val === undefined || val === null) {
      return null;
    }
    const s = String(val).trim();
    if (!/^\d+$/.test(s)) {
      return null;
    }
    return Number(s) > 0 ? s : null;
  }

  // 拼装时间标点参数：统一折算并输出标准 t（秒），避免与 start_progress 重复
  function appendTimeParams(params, timeSec, startProgressMs) {
    let secStr = timeSec && /^\d+(?:\.\d+)?$/.test(String(timeSec)) && Number(timeSec) > 0
      ? String(timeSec)
      : null;
    const msStr = parsePositiveIntStr(startProgressMs);

    if (!secStr && msStr) {
      const derivedSec = Math.floor(Number(msStr) / 1000);
      if (derivedSec > 0) {
        secStr = String(derivedSec);
      }
    }
    if (secStr) {
      params.push("t=" + secStr);
    }
  }

  function buildVideoUrl(videoId, pageNum, timeSec, startProgressMs) {
    let url = "https://www.bilibili.com/video/" + videoId;
    const params = [];
    if (pageNum && /^\d+$/.test(String(pageNum)) && Number(pageNum) > 1) {
      params.push("p=" + Number(pageNum));
    }
    appendTimeParams(params, timeSec, startProgressMs);
    if (params.length > 0) {
      url += "?" + params.join("&");
    }
    return url;
  }

  function buildBangumiUrl(epOrSs, timeSec, startProgressMs) {
    let url = "https://www.bilibili.com/bangumi/play/" + epOrSs.toLowerCase();
    const params = [];
    appendTimeParams(params, timeSec, startProgressMs);
    if (params.length > 0) {
      url += "?" + params.join("&");
    }
    return url;
  }

  // 从 object_extra_fields JSON 中提取可能存在的时间进度（毫秒）
  function extractProgressFromExtra(extraFields) {
    if (typeof extraFields !== "string" || !extraFields || extraFields[0] !== "{") {
      return null;
    }
    try {
      const obj = JSON.parse(extraFields);
      if (!obj || typeof obj !== "object") {
        return null;
      }
      return parsePositiveIntStr(obj.start_progress || obj.progress || obj.time_ms);
    } catch (e) {
      return null;
    }
  }

  // 从响应文案（如【视频标记点 08:48】或【视频标记点 1:08:48】）兜底解析秒数
  function parseMarkPointSecondsFromText(text) {
    if (typeof text !== "string" || !text || text.indexOf("标记点") === -1) {
      return null;
    }
    const m = text.match(RE_MARK_POINT);
    if (!m) {
      return null;
    }
    const h = m[1] ? Number(m[1]) : 0;
    const min = Number(m[2]);
    const sec = Number(m[3]);
    const total = h * 3600 + min * 60 + sec;
    return total > 0 ? total : null;
  }

  // 若干净视频/番剧链接尚未带时间参数，但响应文案明确含标记点，则补齐标准 t（秒）
  function attachMarkPointIfNeeded(cleanUrl, contentText) {
    if (typeof cleanUrl !== "string" || !cleanUrl) {
      return cleanUrl;
    }
    const parsed = splitUrl(cleanUrl);
    if (!parsed) {
      return cleanUrl;
    }
    const isVideoOrBangumi =
      (parsed.host === "www.bilibili.com" || parsed.host === "bilibili.com") &&
      (/^\/video\/(?:BV[0-9A-Za-z]+|av\d+)\/?$/i.test(parsed.pathname) ||
        /^\/bangumi\/play\/(?:ep|ss)\d+\/?$/i.test(parsed.pathname));
    if (!isVideoOrBangumi) {
      return cleanUrl;
    }

    const qPairs = parseQueryPairs(parsed.search);
    const hasT = qPairs.some((item) => item.key === "t" && item.val);
    if (hasT) {
      return cleanUrl;
    }

    const markSec = parseMarkPointSecondsFromText(contentText);
    if (!markSec) {
      return cleanUrl;
    }

    const sep = parsed.search ? "&" : "?";
    return parsed.origin + parsed.pathname + parsed.search + sep + "t=" + markSec + parsed.hash;
  }

  // 统一规范视频标识：av 号优先离线转为标准 BV 号，BV 号保持原样
  function normalizeVideoId(rawVid) {
    if (typeof rawVid !== "string" || !rawVid) {
      return rawVid;
    }
    if (/^av\d+$/i.test(rawVid)) {
      return av2bv(rawVid.slice(2)) || rawVid.toLowerCase();
    }
    return rawVid;
  }

  // 将 b23.tv 或 bilibili.com 链接规范化为无隐私追踪直链；不可直接还原的随机短链返回 null（或按 oid 回退）
  function normalizeBiliUrl(rawUrl, fallbackOid, shareOrigin, shareId, extraFields, markPointMs) {
    const extraMs = parsePositiveIntStr(markPointMs) || extractProgressFromExtra(extraFields);
    const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
    if (trimmed) {
      const parsed = splitUrl(trimmed);
      if (parsed) {
        const qPairs = parseQueryPairs(parsed.search);
        let qPage = null;
        let qTime = null;
        let qStartProgress = null;
        for (const item of qPairs) {
          if (item.key === "p" && /^\d+$/.test(item.val)) {
            qPage = item.val;
          } else if (item.key === "t" && /^\d+(?:\.\d+)?$/.test(item.val)) {
            qTime = item.val;
          } else if (item.key === "start_progress" && /^\d+$/.test(item.val)) {
            qStartProgress = item.val;
          }
        }
        const effectiveMs = qStartProgress || extraMs;

        // 1. 处理 b23.tv 链接（支持 BV / av / ep / ss / cv；随机短链留待 fallbackOid 判断或返回 null）
        if (parsed.host === "b23.tv" || parsed.host === "www.b23.tv") {
          const bvMatch = parsed.pathname.match(/^\/(BV[0-9A-Za-z]+|av\d+)(?:\/p(\d+))?\/?$/i);
          if (bvMatch) {
            const vid = normalizeVideoId(bvMatch[1]);
            return buildVideoUrl(vid, bvMatch[2] || qPage, qTime, effectiveMs);
          }

          const bangumiMatch = parsed.pathname.match(/^\/((?:ep|ss)\d+)\/?$/i);
          if (bangumiMatch) {
            return buildBangumiUrl(bangumiMatch[1], qTime, effectiveMs);
          }

          const cvMatch = parsed.pathname.match(/^\/(cv\d+)\/?$/i);
          if (cvMatch) {
            return "https://www.bilibili.com/read/" + cvMatch[1].toLowerCase();
          }

          // 随机短链（如 https://b23.tv/AbCdEfG）无法离线还原，继续尝试 oid 回退
        } else if (parsed.host === "bilibili.com" || parsed.host.endsWith(".bilibili.com")) {
          // 2. 处理 bilibili.com 域下链接
          const vidMatch = parsed.pathname.match(/^\/video\/(BV[0-9A-Za-z]+|av\d+)(?:\/p(\d+))?\/?$/i);
          if (vidMatch) {
            const vid = normalizeVideoId(vidMatch[1]);
            return buildVideoUrl(vid, vidMatch[2] || qPage, qTime, effectiveMs);
          }

          const bgmMatch = parsed.pathname.match(/^\/bangumi\/play\/((?:ep|ss)\d+)\/?$/i);
          if (bgmMatch) {
            return buildBangumiUrl(bgmMatch[1], qTime, effectiveMs);
          }

          // 其他 bilibili.com 页面（直播、专栏、动态、空间等）：剥离追踪参数，保留非追踪业务参数
          const kept = [];
          for (const item of qPairs) {
            if (!TRACKING_PARAMS[item.key]) {
              kept.push(item.rawPair);
            }
          }
          const cleanQuery = kept.length > 0 ? "?" + kept.join("&") : "";
          return parsed.origin + parsed.pathname + cleanQuery + parsed.hash;
        }
      }
    }

    // 3. 当 share_content 为空或非直链时，结合 oid、share_id、share_origin 与 object_extra_fields 构造干净直链
    if (fallbackOid && /^\d+$/.test(String(fallbackOid))) {
      const originStr = typeof shareOrigin === "string" ? shareOrigin.toLowerCase() : "";
      const idStr = typeof shareId === "string" ? shareId.toLowerCase() : "";
      const extraStr = typeof extraFields === "string" ? extraFields.toLowerCase() : "";

      if (
        idStr.indexOf("live.") !== -1 ||
        idStr.indexOf("live-room") !== -1 ||
        idStr.indexOf("live_room") !== -1 ||
        originStr.indexOf("live") !== -1 ||
        extraStr.indexOf("\"live_key\"") !== -1 ||
        extraStr.indexOf("\"room_id\"") !== -1
      ) {
        return "https://live.bilibili.com/" + String(fallbackOid);
      }

      if (
        idStr.indexOf("dynamic") !== -1 ||
        idStr.indexOf("opus") !== -1 ||
        originStr.indexOf("dynamic") !== -1 ||
        originStr.indexOf("opus") !== -1
      ) {
        return "https://www.bilibili.com/opus/" + String(fallbackOid);
      }

      if (idStr.indexOf("space") !== -1 || originStr.indexOf("space") !== -1) {
        return "https://space.bilibili.com/" + String(fallbackOid);
      }

      if (
        originStr.indexOf("vinfo") !== -1 ||
        originStr.indexOf("video") !== -1 ||
        idStr.indexOf("ugc-video") !== -1 ||
        idStr.indexOf("video-detail") !== -1
      ) {
        const videoId = av2bv(String(fallbackOid)) || ("av" + String(fallbackOid));
        return buildVideoUrl(videoId, null, null, extraMs);
      }
    }

    return null;
  }

  function extractCleanUrlFromRequest(reqBody) {
    if (typeof reqBody !== "string" || !reqBody) {
      return null;
    }
    const form = parseFormBody(reqBody);
    const channel = typeof form.share_channel === "string" ? form.share_channel.trim() : "";
    const rawTid = parsePositiveIntStr(form.tid);
    // 仅当 share_channel=MARK_POINT 时将 tid 直接视为时间标记点（毫秒），避免误伤其他场景的普通 tid 字段
    const markPointMs = channel.toUpperCase() === "MARK_POINT" ? rawTid : null;
    const cleanUrl = normalizeBiliUrl(
      form.share_content || form.link || "",
      form.oid || "",
      form.share_origin || "",
      form.share_id || "",
      form.object_extra_fields || "",
      markPointMs
    );
    if (!cleanUrl) {
      return null;
    }
    return {
      url: cleanUrl,
      sid: form.share_session_id || "",
      tid: rawTid || "",
      channel: channel,
      ts: Date.now(),
    };
  }

  function readCachedRecord() {
    if (typeof $persistentStore === "undefined" || !$persistentStore || typeof $persistentStore.read !== "function") {
      return null;
    }
    try {
      const raw = $persistentStore.read(STORE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.url !== "string" || !parsed.url) {
        return null;
      }
      if (typeof parsed.ts === "number" && Date.now() - parsed.ts > CACHE_TTL_MS) {
        return null;
      }
      return parsed;
    } catch (e) {
      return null;
    }
  }

  // 剥离 URL 末尾可能粘连的英文收尾标点或未配对右括号，避免吞掉外层包裹符号
  function splitTrailingPunct(matched) {
    let core = matched;
    let suffix = "";
    let openCount = 0;
    let closeCount = 0;
    for (let i = 0; i < core.length; i++) {
      const ch = core.charCodeAt(i);
      if (ch === 40) openCount++;
      else if (ch === 41) closeCount++;
    }
    while (core.length > 0) {
      const last = core[core.length - 1];
      if (last === "," || last === "." || last === ";" || last === "!" || last === "?" || last === "]") {
        suffix = last + suffix;
        core = core.slice(0, -1);
        continue;
      }
      if (last === ")" && closeCount > openCount) {
        closeCount--;
        suffix = last + suffix;
        core = core.slice(0, -1);
        continue;
      }
      break;
    }
    return { core: core, suffix: suffix };
  }

  function cleanTextUrls(text, fallbackCleanUrl) {
    if (typeof text !== "string" || !text) {
      return { text: text, changed: false };
    }
    let changed = false;

    // 仅匹配合法 ASCII URL 字符，避免吞掉紧邻的中文文案或全角标点
    let next = text.replace(RE_B23_URL, function (matched) {
      const parts = splitTrailingPunct(matched);
      const normalized = normalizeBiliUrl(parts.core, "", "");
      const replacement = normalized || fallbackCleanUrl;
      if (replacement && replacement !== parts.core) {
        changed = true;
        return replacement + parts.suffix;
      }
      return matched;
    });

    // 再净化 bilibili.com 链接中的隐私追踪参数
    next = next.replace(RE_BILI_URL, function (matched) {
      const parts = splitTrailingPunct(matched);
      const normalized = normalizeBiliUrl(parts.core, "", "");
      if (normalized && normalized !== parts.core) {
        changed = true;
        return normalized + parts.suffix;
      }
      return matched;
    });

    return { text: next, changed: changed };
  }

  try {
    const isResponse = typeof $response !== "undefined" && $response !== null;

    if (!isResponse) {
      // http-request 阶段：只读记录干净链接，绝不修改请求头或请求体
      const reqBody = typeof $request !== "undefined" && $request ? $request.body : "";
      const record = extractCleanUrlFromRequest(reqBody);
      if (
        record &&
        typeof $persistentStore !== "undefined" &&
        $persistentStore &&
        typeof $persistentStore.write === "function"
      ) {
        $persistentStore.write(JSON.stringify(record), STORE_KEY);
      }
      $done({});
      return;
    }

    // http-response 阶段：替换分享返回值中的追踪链接
    const rawBody = $response.body;
    if (typeof rawBody !== "string" || !rawBody) {
      $done({});
      return;
    }

    const obj = JSON.parse(rawBody);
    if (!obj || typeof obj !== "object" || !obj.data || typeof obj.data !== "object") {
      $done({});
      return;
    }

    let cachedRecord = null;
    let cleanUrl = null;
    if (typeof $request !== "undefined" && $request && typeof $request.body === "string") {
      cachedRecord = extractCleanUrlFromRequest($request.body);
      if (cachedRecord) {
        cleanUrl = cachedRecord.url;
      }
    }
    if (!cleanUrl) {
      cachedRecord = readCachedRecord();
      if (cachedRecord) {
        cleanUrl = cachedRecord.url;
      }
    }
    if (cleanUrl) {
      cleanUrl = attachMarkPointIfNeeded(cleanUrl, obj.data.content || "");
    }

    let modified = false;
    const fields = ["content", "link", "url"];
    for (const key of fields) {
      if (typeof obj.data[key] === "string" && obj.data[key]) {
        const res = cleanTextUrls(obj.data[key], cleanUrl);
        if (res.changed) {
          obj.data[key] = res.text;
          modified = true;
        }
      }
    }

    if (modified) {
      $done({ body: JSON.stringify(obj) });
      return;
    }

    $done({});
  } catch (err) {
    // 解析或运行异常时原样放行，不影响正常分享功能
    $done({});
  }
})();
