// B站分享链接去隐私化脚本（适配 Shadowrocket http-request 与 http-response）
// 原理：
// 1. http-request 阶段（不改写请求体以免破坏签名）：从 /x/share/click 请求体提取干净的目标链接
//    （如 share_content=https://b23.tv/BV19TCXz8Eii/p1），规范化后存入 $persistentStore。
// 2. http-response 阶段：将响应体 data.content / data.link / data.url 中的追踪短链（如 https://b23.tv/7CMwU4b）
//    或带隐私参数的 bilibili.com 链接替换为干净直链（如 https://www.bilibili.com/video/BV19TCXz8Eii），同时保留原标题文案。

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

  function splitUrl(rawUrl) {
    const m = String(rawUrl || "").match(/^(https?:)\/\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i);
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

  function buildVideoUrl(videoId, pageNum, timeSec) {
    let url = "https://www.bilibili.com/video/" + videoId;
    const params = [];
    if (pageNum && /^\d+$/.test(String(pageNum)) && Number(pageNum) > 1) {
      params.push("p=" + Number(pageNum));
    }
    if (timeSec && /^\d+(?:\.\d+)?$/.test(String(timeSec))) {
      params.push("t=" + String(timeSec));
    }
    if (params.length > 0) {
      url += "?" + params.join("&");
    }
    return url;
  }

  // 将 b23.tv 或 bilibili.com 链接规范化为无隐私追踪直链；不可直接还原的随机短链返回 null（或按 oid 回退）
  function normalizeBiliUrl(rawUrl, fallbackOid, shareOrigin, shareId, extraFields) {
    const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
    if (trimmed) {
      const parsed = splitUrl(trimmed);
      if (parsed) {
        const qPairs = parseQueryPairs(parsed.search);
        let qPage = null;
        let qTime = null;
        for (const item of qPairs) {
          if (item.key === "p" && /^\d+$/.test(item.val)) {
            qPage = item.val;
          } else if (item.key === "t" && /^\d+(?:\.\d+)?$/.test(item.val)) {
            qTime = item.val;
          }
        }

        // 1. 处理 b23.tv 链接（支持 BV / av / ep / ss / cv；随机短链留待 fallbackOid 判断或返回 null）
        if (parsed.host === "b23.tv" || parsed.host === "www.b23.tv") {
          const bvMatch = parsed.pathname.match(/^\/(BV[0-9A-Za-z]+|av\d+)(?:\/p(\d+))?\/?$/i);
          if (bvMatch) {
            const vid = bvMatch[1].toLowerCase().startsWith("av")
              ? bvMatch[1].toLowerCase()
              : bvMatch[1];
            return buildVideoUrl(vid, bvMatch[2] || qPage, qTime);
          }

          const bangumiMatch = parsed.pathname.match(/^\/((?:ep|ss)\d+)\/?$/i);
          if (bangumiMatch) {
            const base = "https://www.bilibili.com/bangumi/play/" + bangumiMatch[1].toLowerCase();
            return qTime ? base + "?t=" + qTime : base;
          }

          const cvMatch = parsed.pathname.match(/^\/(cv\d+)\/?$/i);
          if (cvMatch) {
            return "https://www.bilibili.com/read/" + cvMatch[1].toLowerCase();
          }

          // 随机短链（如 https://b23.tv/7CMwU4b）无法离线还原，继续尝试 oid 回退
        } else if (parsed.host === "bilibili.com" || parsed.host.endsWith(".bilibili.com")) {
          // 2. 处理 bilibili.com 域下链接
          const vidMatch = parsed.pathname.match(/^\/video\/(BV[0-9A-Za-z]+|av\d+)(?:\/p(\d+))?\/?$/i);
          if (vidMatch) {
            const vid = vidMatch[1].toLowerCase().startsWith("av")
              ? vidMatch[1].toLowerCase()
              : vidMatch[1];
            return buildVideoUrl(vid, vidMatch[2] || qPage, qTime);
          }

          const bgmMatch = parsed.pathname.match(/^\/bangumi\/play\/((?:ep|ss)\d+)\/?$/i);
          if (bgmMatch) {
            const base = "https://www.bilibili.com/bangumi/play/" + bgmMatch[1].toLowerCase();
            return qTime ? base + "?t=" + qTime : base;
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
        return "https://www.bilibili.com/video/av" + String(fallbackOid);
      }
    }

    return null;
  }

  function extractCleanUrlFromRequest(reqBody) {
    if (typeof reqBody !== "string" || !reqBody) {
      return null;
    }
    const form = parseFormBody(reqBody);
    const cleanUrl = normalizeBiliUrl(
      form.share_content || form.link || "",
      form.oid || "",
      form.share_origin || "",
      form.share_id || "",
      form.object_extra_fields || ""
    );
    if (!cleanUrl) {
      return null;
    }
    return {
      url: cleanUrl,
      sid: form.share_session_id || "",
      ts: Date.now(),
    };
  }

  function readCachedCleanUrl() {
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
      return parsed.url;
    } catch (e) {
      return null;
    }
  }

  // 剥离 URL 末尾可能粘连的英文收尾标点或未配对右括号，避免吞掉外层包裹符号
  function splitTrailingPunct(matched) {
    let core = matched;
    let suffix = "";
    while (core.length > 0) {
      const last = core[core.length - 1];
      if (last === "," || last === "." || last === ";" || last === "!" || last === "?" || last === "]") {
        suffix = last + suffix;
        core = core.slice(0, -1);
        continue;
      }
      if (last === ")") {
        const openCount = (core.match(/\(/g) || []).length;
        const closeCount = (core.match(/\)/g) || []).length;
        if (closeCount > openCount) {
          suffix = last + suffix;
          core = core.slice(0, -1);
          continue;
        }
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
    let next = text.replace(
      /https?:\/\/(?:www\.)?b23\.tv\/[A-Za-z0-9._~:/?#\[\]@!$&()*+,;=%-]+/gi,
      function (matched) {
        const parts = splitTrailingPunct(matched);
        const normalized = normalizeBiliUrl(parts.core, "", "");
        const replacement = normalized || fallbackCleanUrl;
        if (replacement && replacement !== parts.core) {
          changed = true;
          return replacement + parts.suffix;
        }
        return matched;
      }
    );

    // 再净化 bilibili.com 链接中的隐私追踪参数
    next = next.replace(
      /https?:\/\/[a-z0-9.-]*bilibili\.com\/[A-Za-z0-9._~:/?#\[\]@!$&()*+,;=%-]+/gi,
      function (matched) {
        const parts = splitTrailingPunct(matched);
        const normalized = normalizeBiliUrl(parts.core, "", "");
        if (normalized && normalized !== parts.core) {
          changed = true;
          return normalized + parts.suffix;
        }
        return matched;
      }
    );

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

    let cleanUrl = null;
    if (typeof $request !== "undefined" && $request && typeof $request.body === "string") {
      const fromReq = extractCleanUrlFromRequest($request.body);
      if (fromReq) {
        cleanUrl = fromReq.url;
      }
    }
    if (!cleanUrl) {
      cleanUrl = readCachedCleanUrl();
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
