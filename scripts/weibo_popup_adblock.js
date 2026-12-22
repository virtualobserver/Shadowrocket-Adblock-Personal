// 微博首页红包浮窗与营销弹窗去广告脚本（适配 Shadowrocket http-response）
// 适用接口：api.weibo.cn / api.weibo.com / mapi.weibo.cn / mapi.weibo.com 的 /2/push/active 与 /2/push/daily
// 覆盖：右下角网赚悬浮红包（ug_red_paper，如“必得 0.29元 点击激活”）、广告/红包/UG 浮窗白名单及日常拦截广告配置

(function () {
  const rawBody = typeof $response !== "undefined" ? $response.body : "";
  if (!rawBody) {
    $done({});
    return;
  }

  // 需要屏蔽的商业广告、红包与 UG 营销浮窗子类型（保留直播小窗、消息提醒等正常业务浮窗）
  const BLOCKED_FLOAT_SUBTYPES = new Set([
    "ad_launch",
    "ad",
    "ad_red_packet",
    "ad_vision_float_home",
    "ad_vision_float",
    "red_pocket",
    "find_red_packet",
    "ug_high_priority",
  ]);

  try {
    const obj = JSON.parse(rawBody);
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      $done({});
      return;
    }

    let modified = false;

    // 1. /2/push/active：移除右下角网赚悬浮红包字段（与服务端无红包时不返回该键的原生结构一致，避免 iOS 反序列化 NSNull）
    if ("ug_red_paper" in obj) {
      delete obj.ug_red_paper;
      modified = true;
    }

    // 2. /2/push/active：从浮窗允许队列中剔除商业广告、红包与 UG 营销浮窗
    if (Array.isArray(obj.floating_windows) && obj.floating_windows.length > 0) {
      const kept = obj.floating_windows.filter(
        (item) => !(item && typeof item === "object" && BLOCKED_FLOAT_SUBTYPES.has(item.subtype))
      );
      if (kept.length !== obj.floating_windows.length) {
        obj.floating_windows = kept;
        modified = true;
      }
    }

    // 3. /2/push/active：从强制展示浮窗列表中剔除广告与 UG 高优浮窗
    if (Array.isArray(obj.floating_windows_force_show) && obj.floating_windows_force_show.length > 0) {
      const keptForce = obj.floating_windows_force_show.filter((name) => !BLOCKED_FLOAT_SUBTYPES.has(name));
      if (keptForce.length !== obj.floating_windows_force_show.length) {
        obj.floating_windows_force_show = keptForce;
        modified = true;
      }
    }

    // 4. /2/push/daily：禁用 UG 红包浮窗 Lottie 动效展示上限与资源地址
    if (
      obj.ug_red_packet_lottie_config &&
      typeof obj.ug_red_packet_lottie_config === "object" &&
      !Array.isArray(obj.ug_red_packet_lottie_config)
    ) {
      const cfg = obj.ug_red_packet_lottie_config;
      if (cfg.show_max_num !== 0) {
        cfg.show_max_num = 0;
        modified = true;
      }
      if (typeof cfg.lottie_url === "string" && cfg.lottie_url.length > 0) {
        cfg.lottie_url = "";
        modified = true;
      }
    }

    // 5. /2/push/daily：关闭运营/品牌拦截弹窗广告开关
    if (
      obj.ug_adv &&
      typeof obj.ug_adv === "object" &&
      !Array.isArray(obj.ug_adv) &&
      obj.ug_adv.intercept_ad &&
      typeof obj.ug_adv.intercept_ad === "object" &&
      !Array.isArray(obj.ug_adv.intercept_ad)
    ) {
      const interceptAd = obj.ug_adv.intercept_ad;
      if (interceptAd.switch !== "0") {
        interceptAd.switch = "0";
        modified = true;
      }
      if (interceptAd.ios !== "0") {
        interceptAd.ios = "0";
        modified = true;
      }
    }

    if (!modified) {
      $done({});
      return;
    }

    $done({ body: JSON.stringify(obj) });
  } catch (err) {
    // JSON 解析异常时原样放行，避免影响微博初始化配置
    $done({});
  }
})();
