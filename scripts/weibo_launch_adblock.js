// 微博开屏与启动广告去广告脚本（适配 Shadowrocket http-response）
// 适用接口：bootpreload.uve.weibo.com/v2/ad/preload、sdkapp.uve.weibo.com/interface/sdk/sdkad.php 与 wbapp.uve.weibo.com/wbapplua/wbpullad.lua

(function () {
  const rawBody = typeof $response !== "undefined" ? $response.body : "";
  if (!rawBody) {
    $done({});
    return;
  }

  try {
    // sdkad.php 响应体末尾常带有 "OK" 字符串后缀（例如 {...}OK），需先剥离再解析
    const hasOkSuffix = rawBody.endsWith("OK");
    const jsonText = hasOkSuffix ? rawBody.slice(0, -2) : rawBody;
    const obj = JSON.parse(jsonText);

    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      $done({});
      return;
    }

    let modified = false;

    if (
      "background_interval" in obj ||
      "last_ad_show_interval" in obj ||
      "foreground_req_preload" in obj
    ) {
      // 新版 bootpreload.uve.weibo.com/v2/ad/preload 接口：返回合法空广告列表以覆盖清空本地磁盘旧缓存
      if (obj.background_interval !== 604800) {
        obj.background_interval = 604800;
        modified = true;
      }
      if (obj.last_ad_show_interval !== 604800) {
        obj.last_ad_show_interval = 604800;
        modified = true;
      }
      if (obj.foreground_req_preload !== false) {
        obj.foreground_req_preload = false;
        modified = true;
      }
      if (!Array.isArray(obj.ads) || obj.ads.length > 0) {
        obj.ads = [];
        modified = true;
      }
    } else {
      // 旧版 sdkad.php / wbpullad.lua 接口：拉长后台切回冷却时间并清空广告列表
      if (obj.background_delay_display_time !== 604800) {
        obj.background_delay_display_time = 604800;
        modified = true;
      }
      if (obj.show_push_splash_ad !== false) {
        obj.show_push_splash_ad = false;
        modified = true;
      }
      if (Array.isArray(obj.ads) && obj.ads.length > 0) {
        obj.ads = [];
        modified = true;
      }
      if (obj.cached_ad && typeof obj.cached_ad === "object" && Array.isArray(obj.cached_ad.ads) && obj.cached_ad.ads.length > 0) {
        obj.cached_ad.ads = [];
        modified = true;
      }
      if (obj.data && typeof obj.data === "object" && Array.isArray(obj.data.ads) && obj.data.ads.length > 0) {
        obj.data.ads = [];
        modified = true;
      }
    }

    if (!modified) {
      $done({});
      return;
    }

    const outBody = JSON.stringify(obj) + (hasOkSuffix ? "OK" : "");
    $done({ body: outBody });
  } catch (err) {
    // 解析失败时安全兜底返回原始响应，避免影响微博正常启动
    $done({});
  }
})();
