// B站直播间去水印脚本（适配 Shadowrocket http-response）
// 必须开启 requires-body=1,max-size=-1
// 作用：关闭 getInfoByRoom 返回值中的直播间画面左上角 bilibili 直播与个人 UID 水印开关

(function () {
  const DEBUG = false;
  function logInfo(msg) {
    if (DEBUG && typeof console !== "undefined" && console && typeof console.log === "function") {
      console.log("[BiliLive] " + msg);
    }
  }

  try {
    const rawBody = typeof $response !== "undefined" && $response ? $response.body : null;
    if (typeof rawBody !== "string" || !rawBody) {
      $done({});
      return;
    }

    const obj = JSON.parse(rawBody);
    if (!obj || typeof obj !== "object" || !obj.data || typeof obj.data !== "object") {
      $done({});
      return;
    }

    const data = obj.data;
    let modified = false;

    if (
      data.new_switch_info &&
      typeof data.new_switch_info === "object" &&
      data.new_switch_info["room-player-watermark"] !== undefined &&
      data.new_switch_info["room-player-watermark"] !== 0
    ) {
      data.new_switch_info["room-player-watermark"] = 0;
      modified = true;
    }

    if (
      data.topic_room_info &&
      typeof data.topic_room_info === "object" &&
      data.topic_room_info.watermark !== undefined &&
      data.topic_room_info.watermark !== 0
    ) {
      data.topic_room_info.watermark = 0;
      modified = true;
    }

    if (
      data.module_control_infos &&
      data.module_control_infos.player_module &&
      data.module_control_infos.player_module.watermark === true
    ) {
      data.module_control_infos.player_module.watermark = false;
      modified = true;
    }

    if (
      data.pure_module_control_infos &&
      data.pure_module_control_infos.player_module &&
      data.pure_module_control_infos.player_module.watermark === true
    ) {
      data.pure_module_control_infos.player_module.watermark = false;
      modified = true;
    }

    if (
      data.player_watermark &&
      typeof data.player_watermark === "object" &&
      typeof data.player_watermark.url === "string" &&
      data.player_watermark.url !== ""
    ) {
      data.player_watermark.url = "";
      modified = true;
    }

    if (!modified) {
      $done({});
      return;
    }

    logInfo("watermark disabled");
    $done({ body: JSON.stringify(obj) });
  } catch (err) {
    $done({});
  }
})();
