/**
 * 知乎全站去广告响应处理脚本（Shadowrocket http-response）
 * 覆盖回答下方推荐广告、问题回答列表广告及首页推荐流广告，保留 /next 等正常占位字段。
 */

(function () {
  "use strict";

  /**
   * 判断列表项是否为广告卡片
   * 注意：正常接口（如 /next）的 answer 项可能携带空占位 ad_info: { data: "" }，
   * 因此必须确认 ad_info 内存在 ad 或 adjson 才判定为广告。
   * @param {unknown} item 待检测的数据项
   * @returns {boolean} 是否为广告项
   */
  function isAdItem(item) {
    if (!item || typeof item !== "object") {
      return false;
    }
    if (item.type === "ad" || item.type === "feed_advert" || item.type === "advert") {
      return true;
    }
    if (item.adjson) {
      return true;
    }
    if (item.ad_info && typeof item.ad_info === "object" && (item.ad_info.ad || item.ad_info.adjson)) {
      return true;
    }
    if (item.ad && typeof item.ad === "object") {
      return true;
    }
    return false;
  }

  /**
   * 过滤对象中指定数组字段里的广告项
   * @param {Record<string, unknown>} obj 响应 JSON 对象
   * @param {string} key 数组字段名
   * @returns {boolean} 是否移除了至少一项广告
   */
  function filterAdArray(obj, key) {
    const list = obj[key];
    if (!Array.isArray(list) || list.length === 0) {
      return false;
    }
    let kept = null;
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (isAdItem(item)) {
        if (!kept) kept = list.slice(0, i);
      } else if (kept) {
        kept.push(item);
      }
    }
    if (!kept) {
      return false;
    }
    obj[key] = kept;
    return true;
  }

  try {
    const rawBody = typeof $response !== "undefined" ? $response.body : "";
    if (!rawBody) {
      $done({});
      return;
    }

    const obj = JSON.parse(rawBody);
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      $done({});
      return;
    }

    let modified = false;

    // 清理问题页回答列表等接口顶层携带的商业广告对象
    if (obj.ad_info && typeof obj.ad_info === "object" && (obj.ad_info.ad || obj.ad_info.adjson)) {
      delete obj.ad_info;
      modified = true;
    }
    if (obj.adjson) {
      delete obj.adjson;
      modified = true;
    }

    // 统一过滤 data 与 dataV1 信息流数组中的广告项
    if (filterAdArray(obj, "data")) {
      modified = true;
    }
    if (filterAdArray(obj, "dataV1")) {
      modified = true;
    }

    if (modified) {
      $done({ body: JSON.stringify(obj) });
    } else {
      $done({});
    }
  } catch (err) {
    // 解析失败或非预期响应时透传原始内容，避免影响正常问答加载
    $done({});
  }
})();
