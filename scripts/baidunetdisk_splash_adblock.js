// 百度网盘开屏与官方活动弹窗去广告脚本（适配 Shadowrocket http-response）
// 适用接口：
// 1. pan.baidu.com/act/api/activityentry*（主用：官方活动开屏与营销弹窗）
// 2. afd.baidu.com/afd/entry*（备用兜底：afd.baidu.com 默认已在 [Rule] 层直接 REJECT，此处保留空列表覆盖逻辑以备调试）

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

    // 1. 清除官方活动开屏与弹窗列表（activityentry）
    if (Array.isArray(obj.popup_list) && obj.popup_list.length > 0) {
      obj.popup_list = [];
      modified = true;
    }

    // 2. 清除百度 AFD 开屏广告并关闭热启动开屏（afd/entry）
    if (obj.res && typeof obj.res === "object") {
      if (Array.isArray(obj.res.ad) && obj.res.ad.length > 0) {
        obj.res.ad = [];
        modified = true;
      }

      if (obj.res.splash && typeof obj.res.splash === "object") {
        // 清理 src_ext_info 里的热启动开屏开关，避免切回后台再次弹出开屏
        if (typeof obj.res.splash.src_ext_info === "string" && obj.res.splash.src_ext_info.trim()) {
          try {
            const extInfo = JSON.parse(obj.res.splash.src_ext_info);
            if (extInfo && typeof extInfo === "object") {
              if (!extInfo.freq || typeof extInfo.freq !== "object") {
                extInfo.freq = {};
              }
              if (
                extInfo.freq.hot_switch !== 0 ||
                extInfo.freq.hot_splash_max_count !== 0 ||
                extInfo.freq.hot_background_time !== 604800
              ) {
                extInfo.freq.hot_switch = 0;
                extInfo.freq.hot_splash_max_count = 0;
                extInfo.freq.hot_background_time = 604800;
                obj.res.splash.src_ext_info = JSON.stringify(extInfo);
                modified = true;
              }
            }
          } catch (innerErr) {
            // src_ext_info 解析异常时忽略，保留主广告数组清空结果
          }
        }
      }
    }

    if (modified) {
      $done({ body: JSON.stringify(obj) });
      return;
    }
    $done({});
  } catch (err) {
    // JSON 解析失败时安全兜底返回原始响应
    $done({});
  }
})();
