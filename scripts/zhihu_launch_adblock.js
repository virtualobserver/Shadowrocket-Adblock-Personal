// 知乎开屏广告去广告脚本（适配 Shadowrocket http-response）
// 适用接口：
// 1. api.zhihu.com/commercial_api/real_time_launch_v2（实时开屏广告）
// 2. api.zhihu.com/commercial_api/launch_v2（预加载开屏缓存）
// 3. api.zhihu.com/commercial_api/sdk/prefetch（第三方开屏竞价 SDK 预加载配置）

(function () {
  const rawBody = typeof $response !== "undefined" ? $response.body : "";
  if (!rawBody) {
    $done({});
    return;
  }

  try {
    const obj = JSON.parse(rawBody);
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      $done({});
      return;
    }

    let modified = false;

    // 1. 清空 launch_v2 / real_time_launch_v2 中的内嵌 JSON 字符串 launch.ads
    if (typeof obj.launch === "string" && obj.launch.trim()) {
      try {
        const launchObj = JSON.parse(obj.launch);
        if (launchObj && typeof launchObj === "object" && Array.isArray(launchObj.ads) && launchObj.ads.length > 0) {
          launchObj.ads = [];
          obj.launch = JSON.stringify(launchObj);
          modified = true;
        }
      } catch (innerErr) {
        // launch 字段非合法 JSON 时忽略
      }
    } else if (obj.launch && typeof obj.launch === "object" && Array.isArray(obj.launch.ads) && obj.launch.ads.length > 0) {
      obj.launch.ads = [];
      modified = true;
    }

    if (Array.isArray(obj.ads) && obj.ads.length > 0) {
      obj.ads = [];
      modified = true;
    }

    // 2. 清空第三方开屏竞价 SDK 预加载列表并拉长刷新间隔（sdk/prefetch）
    if (Array.isArray(obj.sdk) && obj.sdk.length > 0) {
      obj.sdk = [];
      modified = true;
    }
    if ("timer" in obj && obj.timer !== 86400) {
      obj.timer = 86400;
      modified = true;
    }

    if (modified) {
      $done({ body: JSON.stringify(obj) });
      return;
    }

    $done({});
  } catch (err) {
    // 解析失败时安全兜底放行原始响应，保证知乎正常启动
    $done({});
  }
})();
