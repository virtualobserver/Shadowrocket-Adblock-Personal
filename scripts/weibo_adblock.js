// 微博全站去广告脚本（适配 Shadowrocket http-response）
// 覆盖：首页关注/推荐时间线、新版容器流、评论区推广、发现/热搜商业推广与正文扩展页

(function () {
  const rawBody = typeof $response !== "undefined" ? $response.body : "";
  if (!rawBody) {
    $done({});
    return;
  }

  // 判断单个节点（博文、卡片、热搜项或评论项）是否为商业广告
  function isAdNode(node) {
    if (!node || typeof node !== "object") {
      return false;
    }

    if (node.is_ad_card === 1) {
      return true;
    }

    if (node.mblogtypename === "广告" || node.mblogtypename === "热推" || node.mblogtypename === "荐读") {
      return true;
    }

    if (node.adType === "广告" || node.ad_type === "ad" || Boolean(node.commentAdType)) {
      return true;
    }

    // 仅当 ad_state=1 与 readtimetype="adMblog" 同时命中时判定为广告，避免误伤正常微博
    if (node.ad_state === 1 && node.readtimetype === "adMblog") {
      return true;
    }

    if (node.config_info && typeof node.config_info === "object" && node.config_info.ad_logo_text === "广告") {
      return true;
    }

    if (
      node.promotion &&
      typeof node.promotion === "object" &&
      (node.promotion.type === "ad" ||
        node.promotion.adtype ||
        node.promotion.monitor_url ||
        node.promotion.monitor_log ||
        node.promotion.direct_send)
    ) {
      return true;
    }

    if (node.page_info && typeof node.page_info === "object" && node.page_info.object_type === "ad") {
      return true;
    }

    // 118: 广告横幅/大卡片，217: 信息流推荐推广卡片
    if (node.card_type === 118 || node.card_type === 217) {
      return true;
    }

    // 热搜商业推广词条：仅当带有「商/荐」标签且同时包含推广标记时剔除，避免误伤正常热搜
    if (
      (node.icon_desc === "商" || node.icon_desc === "荐") &&
      Boolean(
        node.promotion ||
          node.adid ||
          node.is_ad_card === 1 ||
          (typeof node.scheme === "string" && (node.scheme.includes("adid=") || node.scheme.includes("promotion")))
      )
    ) {
      return true;
    }

    return false;
  }

  // 递归判断容器 item 是否为广告卡片
  function isAdContainerItem(item) {
    if (!item || typeof item !== "object") {
      return false;
    }
    if (isAdNode(item)) {
      return true;
    }
    if (item.data && isAdNode(item.data)) {
      return true;
    }
    if (item.mblog && isAdNode(item.mblog)) {
      return true;
    }
    if (item.category === "feed" && item.data && isAdNode(item.data)) {
      return true;
    }
    return false;
  }

  let modified = false;

  // 过滤普通节点数组并在发生剔除时标记 modified
  function filterNodeList(list) {
    if (!Array.isArray(list)) {
      return list;
    }
    const next = list.filter((node) => !isAdNode(node));
    if (next.length !== list.length) {
      modified = true;
    }
    return next;
  }

  // 递归清洗容器 items 数组（支持 item.items 子列表）
  function filterContainerItems(items) {
    if (!Array.isArray(items)) {
      return items;
    }
    const kept = [];
    for (const item of items) {
      if (isAdContainerItem(item)) {
        modified = true;
        continue;
      }
      if (item && Array.isArray(item.items)) {
        item.items = filterContainerItems(item.items);
      }
      if (item && item.data && Array.isArray(item.data.cards)) {
        item.data.cards = filterCards(item.data.cards);
      }
      kept.push(item);
    }
    return kept;
  }

  // 递归清洗发现/热搜/个人页 cards 数组（支持 card.card_group 子列表）
  function filterCards(cards) {
    if (!Array.isArray(cards)) {
      return cards;
    }
    const kept = [];
    for (const card of cards) {
      if (!card || typeof card !== "object") {
        kept.push(card);
        continue;
      }
      if (isAdNode(card)) {
        modified = true;
        continue;
      }
      if (card.mblog && isAdNode(card.mblog)) {
        modified = true;
        continue;
      }
      if (Array.isArray(card.card_group)) {
        card.card_group = filterCards(card.card_group);
        // 若卡片原本由 card_group 组成且过滤后已为空，则整张卡移除
        if (card.card_group.length === 0 && (card.card_type === 11 || card.card_type === 17)) {
          modified = true;
          continue;
        }
      }
      kept.push(card);
    }
    return kept;
  }

  // 清洗评论区 datas 数组
  function filterComments(datas) {
    if (!Array.isArray(datas)) {
      return datas;
    }
    const next = datas.filter((item) => {
      if (!item || typeof item !== "object") {
        return true;
      }
      if (item.adType || isAdNode(item)) {
        return false;
      }
      if (item.data && isAdNode(item.data)) {
        return false;
      }
      return true;
    });
    if (next.length !== datas.length) {
      modified = true;
    }
    return next;
  }

  try {
    const obj = JSON.parse(rawBody);
    if (!obj || typeof obj !== "object") {
      $done({});
      return;
    }

    // 1. 清除顶层直接下发的广告字段
    if ("ad" in obj) {
      delete obj.ad;
      modified = true;
    }
    if (Array.isArray(obj.advertises) && obj.advertises.length > 0) {
      obj.advertises = [];
      modified = true;
    }
    if ("ad_info" in obj) {
      delete obj.ad_info;
      modified = true;
    }

    // 2. 首页时间线 statuses 数组
    if (Array.isArray(obj.statuses)) {
      obj.statuses = filterNodeList(obj.statuses);
    }

    // 3. 新版容器流 items 数组（首页混排流、详情流、发现流、个人页）
    if (Array.isArray(obj.items)) {
      obj.items = filterContainerItems(obj.items);
    }

    // 4. 评论区 build_comments / container_detail_comment 的 datas 数组
    if (Array.isArray(obj.datas)) {
      obj.datas = filterComments(obj.datas);
    }

    // 5. 发现页、热搜、卡片列表 cards 数组
    if (Array.isArray(obj.cards)) {
      obj.cards = filterCards(obj.cards);
    }

    // 6. 正文扩展接口 (/2/statuses/extend) 中的广告与推广模块
    if (Array.isArray(obj.head_cards)) {
      obj.head_cards = filterCards(obj.head_cards);
    }
    if (Array.isArray(obj.recom_cards)) {
      obj.recom_cards = filterNodeList(obj.recom_cards);
    }
    if (obj.trend && typeof obj.trend === "object" && Array.isArray(obj.trend.cards)) {
      obj.trend.cards = filterCards(obj.trend.cards);
    }

    // 7. 微博详情页 (/2/statuses/container_detail) 头部与底部容器及扩展字段广告
    if (obj.pageHeader && obj.pageHeader.data && Array.isArray(obj.pageHeader.data.items)) {
      obj.pageHeader.data.items = filterContainerItems(obj.pageHeader.data.items);
    }
    if (obj.pageFooter && obj.pageFooter.data && Array.isArray(obj.pageFooter.data.items)) {
      obj.pageFooter.data.items = filterContainerItems(obj.pageFooter.data.items);
    }
    if (obj.detailInfo && typeof obj.detailInfo === "object" && obj.detailInfo.extend && typeof obj.detailInfo.extend === "object") {
      const ext = obj.detailInfo.extend;
      if ("ad" in ext) {
        delete ext.ad;
        modified = true;
      }
      if (Array.isArray(ext.advertises) && ext.advertises.length > 0) {
        ext.advertises = [];
        modified = true;
      }
      if (Array.isArray(ext.head_cards)) {
        ext.head_cards = filterCards(ext.head_cards);
      }
      if (Array.isArray(ext.recom_cards)) {
        ext.recom_cards = filterNodeList(ext.recom_cards);
      }
      if (ext.trend && typeof ext.trend === "object" && Array.isArray(ext.trend.cards)) {
        ext.trend.cards = filterCards(ext.trend.cards);
      }
    }

    // 兼容部分接口将列表包裹在 data 对象下的结构
    if (obj.data && typeof obj.data === "object") {
      if (Array.isArray(obj.data.statuses)) {
        obj.data.statuses = filterNodeList(obj.data.statuses);
      }
      if (Array.isArray(obj.data.items)) {
        obj.data.items = filterContainerItems(obj.data.items);
      }
      if (Array.isArray(obj.data.datas)) {
        obj.data.datas = filterComments(obj.data.datas);
      }
      if (Array.isArray(obj.data.cards)) {
        obj.data.cards = filterCards(obj.data.cards);
      }
    }

    if (modified) {
      $done({ body: JSON.stringify(obj) });
      return;
    }
    $done({});
  } catch (err) {
    // JSON 解析异常时安全放行原始响应，避免看微博白屏或闪退
    $done({});
  }
})();
