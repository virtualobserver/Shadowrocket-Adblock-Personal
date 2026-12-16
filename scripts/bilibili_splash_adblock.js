// B站开屏广告去广告脚本（适配 Shadowrocket http-response）
// 作用：返回 code=0 的合法空开屏排期（max_time=0、show/list/keep_ids 置空），
// 强制覆盖清空客户端本地磁盘缓存的开屏广告素材，避免返回 {} 触发故障转移或残留旧缓存。

(function () {
  const rawBody = typeof $response !== "undefined" ? $response.body : "";
  if (!rawBody) {
    $done({});
    return;
  }

  try {
    const obj = JSON.parse(rawBody);
    if (!obj || typeof obj !== "object" || !obj.data || typeof obj.data !== "object") {
      $done({});
      return;
    }

    let modified = false;

    if ("max_time" in obj.data && obj.data.max_time !== 0) {
      obj.data.max_time = 0;
      modified = true;
    }
    if ("min_interval" in obj.data && obj.data.min_interval !== 86400) {
      obj.data.min_interval = 86400;
      modified = true;
    }
    if ("pull_interval" in obj.data && obj.data.pull_interval !== 86400) {
      obj.data.pull_interval = 86400;
      modified = true;
    }

    const arrayKeys = ["show", "list", "keep_ids", "event_list", "preload"];
    for (const key of arrayKeys) {
      if (Array.isArray(obj.data[key]) && obj.data[key].length > 0) {
        obj.data[key] = [];
        modified = true;
      }
    }

    if (modified) {
      $done({ body: JSON.stringify(obj) });
      return;
    }
    $done({});
  } catch (err) {
    // 解析失败时安全兜底放行原始响应，避免影响 App 正常启动
    $done({});
  }
})();
