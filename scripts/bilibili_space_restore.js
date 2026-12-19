// B站已注销账号个人主页还原脚本（适配 Shadowrocket http-response）
// 必须开启 requires-body=1,max-size=-1,timeout=10
// 作用：
// 1. 当正常账号访问 /x/v2/space 或 /x/v2/space/archive/cursor 返回 code === 0（且非空）时直接原样透传
// 2. 当已注销账号返回 -404 时，并发查询免登录公开接口（名片统计、投稿列表、公开收藏夹、追番、最近点赞、直播间）
//    按 B 站 iOS /x/v2/space 协议结构还原主页与「动态」Tab（复用原生 Dynamic/DynSpace 加载残存动态），并支持投稿列表无限下拉翻页

(function () {
  const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15";
  const DEFAULT_SPACE_BANNER = "https://i0.hdslb.com/bfs/space/cb1c3ef50e22b6096fde67febe863494caefebad.png";
  const SOFT_TIMEOUT_MS = 4000;
  const DELETED_VMID_STORE_KEY = "bili_deleted_space_vmids";
  const DELETED_VMID_TTL_MS = 24 * 60 * 60 * 1000;
  const MAX_CACHED_VMIDS = 30;

  function readDeletedVmidMap() {
    if (
      typeof $persistentStore === "undefined" ||
      !$persistentStore ||
      typeof $persistentStore.read !== "function"
    ) {
      return null;
    }
    try {
      const raw = $persistentStore.read(DELETED_VMID_STORE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function rememberDeletedVmid(vmid, authorName) {
    if (
      !vmid ||
      typeof $persistentStore === "undefined" ||
      !$persistentStore ||
      typeof $persistentStore.write !== "function"
    ) {
      return;
    }
    try {
      const map = readDeletedVmidMap() || {};
      const now = Date.now();
      const validEntries = [];
      for (const k of Object.keys(map)) {
        const entry = map[k];
        if (entry && typeof entry.ts === "number" && now - entry.ts < DELETED_VMID_TTL_MS && k !== String(vmid)) {
          validEntries.push([k, entry]);
        }
      }
      validEntries.sort(function (a, b) {
        return b[1].ts - a[1].ts;
      });
      const nextMap = {};
      nextMap[String(vmid)] = {
        name: authorName || "账号已注销",
        ts: now,
      };
      for (let i = 0; i < Math.min(validEntries.length, MAX_CACHED_VMIDS - 1); i++) {
        nextMap[validEntries[i][0]] = validEntries[i][1];
      }
      $persistentStore.write(JSON.stringify(nextMap), DELETED_VMID_STORE_KEY);
    } catch (e) {
      // 忽略持久化异常
    }
  }

  function getCachedDeletedAuthor(vmid) {
    const map = readDeletedVmidMap();
    if (!map) {
      return null;
    }
    const entry = map[String(vmid)];
    if (!entry || typeof entry.ts !== "number" || Date.now() - entry.ts >= DELETED_VMID_TTL_MS) {
      return undefined;
    }
    return entry.name || "账号已注销";
  }

  let finished = false;
  function finish(res) {
    if (finished) {
      return;
    }
    finished = true;
    $done(res);
  }

  const DEBUG = false;
  function logInfo(msg) {
    if (DEBUG && typeof console !== "undefined" && console && typeof console.log === "function") {
      console.log("[BiliSpace] " + msg);
    }
  }

  function getQueryParam(url, key) {
    const qIdx = url.indexOf("?");
    if (qIdx === -1) {
      return "";
    }
    const query = url.slice(qIdx + 1).split("#")[0];
    const parts = query.split("&");
    for (const part of parts) {
      if (!part) continue;
      const eq = part.indexOf("=");
      const k = eq === -1 ? part : part.slice(0, eq);
      if (k === key) {
        const rawVal = eq === -1 ? "" : part.slice(eq + 1);
        try {
          return decodeURIComponent(rawVal.replace(/\+/g, " "));
        } catch (e) {
          return rawVal;
        }
      }
    }
    return "";
  }

  function httpGetJson(url, cb) {
    if (typeof $httpClient === "undefined" || !$httpClient || typeof $httpClient.get !== "function") {
      cb(null);
      return;
    }
    try {
      $httpClient.get(
        {
          url: url,
          headers: {
            "User-Agent": UA,
            Accept: "application/json, text/plain, */*",
          },
        },
        function (err, resp, body) {
          if (err || !body || typeof body !== "string") {
            cb(null);
            return;
          }
          try {
            cb(JSON.parse(body));
          } catch (e) {
            cb(null);
          }
        }
      );
    } catch (e) {
      cb(null);
    }
  }

  function formatCountText(num) {
    const n = Number(num) || 0;
    if (n >= 10000) {
      return (n / 10000).toFixed(1).replace(/\.0$/, "") + "万";
    }
    return String(n);
  }

  function formatTimeText(tsSec) {
    const n = Number(tsSec) || 0;
    if (n <= 0) {
      return "";
    }
    const d = new Date(n * 1000);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + day;
  }

  function buildOrderList() {
    return [
      { title: "最新发布", value: "pubdate" },
      { title: "最多播放", value: "click" },
    ];
  }

  function buildEpisodicButton(vmid, totalCount, authorName) {
    return {
      text: "播放全部",
      uri:
        "bilibili://music/playlist/spacepage/" +
        vmid +
        "?desc=1&offset=0&oid=0&order=time&page_type=1&playlist_intro=" +
        encodeURIComponent("UP主的全部视频") +
        "&ps=20&sort_field=1&total_count=" +
        String(totalCount || 0) +
        "&user_name=" +
        encodeURIComponent(authorName || "账号已注销"),
    };
  }

  function mapMediaToArchiveItem(m, fallbackAuthor) {
    const firstCid = (m.pages && m.pages[0] && m.pages[0].id) || 0;
    const play = (m.cnt_info && Number(m.cnt_info.play)) || 0;
    const danmaku = (m.cnt_info && Number(m.cnt_info.danmaku)) || 0;
    const ctime = Number(m.pubtime || m.ctime || 0);
    const aidStr = String(m.id || "");
    const author = (m.upper && m.upper.name) || fallbackAuthor || "账号已注销";

    return {
      title: m.title || "",
      translated_title: "",
      translate_status: "",
      subtitle: "",
      tname: "",
      cover: m.cover || "",
      cover_icon: "",
      uri: "bilibili://video/" + aidStr + (firstCid ? "?cid=" + firstCid : ""),
      param: aidStr,
      goto: "av",
      length: "",
      duration: Number(m.duration) || 0,
      is_popular: false,
      is_steins: false,
      is_ugcpay: false,
      is_cooperation: false,
      is_pgc: false,
      is_live_playback: false,
      is_pugv: false,
      is_fold: false,
      is_oneself: false,
      view_self_type: 0,
      play: play,
      danmaku: danmaku,
      ctime: ctime,
      ugc_pay: 0,
      author: author,
      state: false,
      bvid: m.bv_id || "",
      videos: Number(m.page) || 1,
      first_cid: firstCid,
      view_content: formatCountText(play),
      icon_type: 0,
      publish_time_text: formatTimeText(ctime),
      cover_left_icon: "",
      cover_left_text: "",
      sub_title_icon: "",
    };
  }

  function mapLikeVideoToItem(v) {
    const stat = v.stat || {};
    const owner = v.owner || {};
    const play = Number(stat.view) || 0;
    const danmaku = Number(stat.danmaku) || 0;
    const ctime = Number(v.pubdate || v.ctime || 0);
    const aidStr = String(v.aid || "");
    const cid = Number(v.cid) || 0;

    return {
      title: v.title || "",
      translated_title: "",
      translate_status: "",
      subtitle: "",
      tname: v.tname || "",
      cover: v.pic || "",
      cover_icon: "",
      uri: "bilibili://video/" + aidStr + (cid ? "?cid=" + cid : ""),
      param: aidStr,
      goto: "av",
      length: "",
      duration: Number(v.duration) || 0,
      is_popular: false,
      is_steins: false,
      is_ugcpay: false,
      is_cooperation: false,
      is_pgc: false,
      is_live_playback: false,
      is_pugv: false,
      is_fold: false,
      is_oneself: false,
      view_self_type: 0,
      play: play,
      danmaku: danmaku,
      ctime: ctime,
      ugc_pay: 0,
      author: owner.name || "",
      state: false,
      bvid: v.bvid || "",
      videos: Number(v.videos) || 1,
      first_cid: cid,
      view_content: formatCountText(play),
      icon_type: 0,
      publish_time_text: formatTimeText(ctime),
      cover_left_icon: "",
      cover_left_text: "",
      sub_title_icon: "",
    };
  }

  function mapFavToItem(f, idx) {
    return {
      media_id: Number(f.id) || 0,
      id: Number(f.fid) || 0,
      mid: Number(f.mid) || 0,
      title: f.title || "收藏夹",
      cover: f.cover || "",
      count: Number(f.media_count) || 0,
      type: 2,
      is_public: 1,
      ctime: Number(f.ctime) || 0,
      mtime: Number(f.mtime) || 0,
      is_default: idx === 0,
    };
  }

  function mapBangumiToItem(s) {
    const newEp = s.new_ep || {};
    return {
      title: s.title || "",
      cover: s.cover || "",
      uri: "http://bangumi.bilibili.com/anime/" + String(s.season_id || ""),
      param: String(s.season_id || ""),
      goto: "bangumi",
      finish: s.is_finish ? 1 : 0,
      index: "",
      mtime: 0,
      newest_ep_index: newEp.index_show || "",
      is_started: Number(s.is_started) || 0,
      is_finish: String(s.is_finish || 0),
      newest_ep_id: String(newEp.id || ""),
      total_count: String(s.total_count || 0),
      attention: "",
    };
  }

  function buildAvatarObject(vmid, faceUrl) {
    return {
      container_size: { width: 1.5, height: 1.5 },
      fallback_layers: {
        layers: [
          {
            visible: true,
            general_spec: {
              pos_spec: { coordinate_pos: 2, axis_x: 0.75, axis_y: 0.75 },
              size_spec: { width: 1.05, height: 1.05 },
              render_spec: { opacity: 1 },
            },
            layer_config: { tags: { AVATAR_LAYER: {} }, is_critical: true },
            resource: {
              res_type: 5,
              res_native_draw: {
                draw_src: {
                  src_type: 3,
                  draw: {
                    draw_type: 1,
                    fill_mode: 1,
                    color_config: {
                      is_dark_mode_aware: true,
                      day: { argb: "#FFFFFFFF" },
                      night: { argb: "#FF17181A" },
                    },
                  },
                },
              },
            },
          },
          {
            visible: true,
            general_spec: {
              pos_spec: { coordinate_pos: 2, axis_x: 0.75, axis_y: 0.75 },
              size_spec: { width: 1, height: 1 },
              render_spec: { opacity: 1 },
            },
            layer_config: {
              tags: { AVATAR_LAYER: {} },
              is_critical: true,
              layer_mask: {
                general_spec: {
                  pos_spec: { coordinate_pos: 2, axis_x: 0.75, axis_y: 0.75 },
                  size_spec: { width: 1, height: 1 },
                  render_spec: { opacity: 1 },
                },
                mask_src: {
                  src_type: 3,
                  draw: {
                    draw_type: 1,
                    fill_mode: 1,
                    color_config: { day: { argb: "#FF000000" } },
                  },
                },
              },
            },
            resource: {
              res_type: 3,
              res_image: {
                image_src: {
                  src_type: 1,
                  placeholder: 6,
                  remote: { url: faceUrl, bfs_style: "widget-layer-avatar" },
                },
              },
            },
          },
        ],
        is_critical_group: true,
      },
      mid: String(vmid),
    };
  }

  function handleArchiveCursor(reqUrl, fallbackName) {
    const vmid = getQueryParam(reqUrl, "vmid");
    if (!/^\d+$/.test(vmid)) {
      finish({});
      return;
    }
    const cursorAid = getQueryParam(reqUrl, "aid");
    const rawPs = Number(getQueryParam(reqUrl, "ps")) || 20;
    const ps = Math.max(1, Math.min(50, rawPs));
    const fetchPs = cursorAid ? Math.min(50, ps + 1) : ps;

    let apiUrl =
      "https://api.bilibili.com/x/v2/medialist/resource/list?type=1&biz_id=" +
      vmid +
      "&bvid=&mobi_app=web&ps=" +
      fetchPs +
      "&direction=false";
    if (cursorAid && /^\d+$/.test(cursorAid)) {
      apiUrl += "&oid=" + cursorAid + "&otype=2";
    }

    httpGetJson(apiUrl, function (resp) {
      if (!resp || resp.code !== 0 || !resp.data) {
        finish({});
        return;
      }
      const rawList = Array.isArray(resp.data.media_list) ? resp.data.media_list : [];
      let authorName = fallbackName || "账号已注销";
      for (const m of rawList) {
        if (m && m.upper && m.upper.name) {
          authorName = m.upper.name;
          break;
        }
      }
      const filtered = [];
      for (const m of rawList) {
        if (cursorAid && String(m.id) === String(cursorAid)) {
          continue;
        }
        filtered.push(mapMediaToArchiveItem(m, authorName));
        if (filtered.length >= ps) {
          break;
        }
      }

      const totalCount = Number(resp.data.total_count) || 0;
      const nextCursor = filtered.length > 0 ? filtered[filtered.length - 1].param : "";
      const hasNext = Boolean(resp.data.has_more) && filtered.length > 0;

      const out = {
        code: 0,
        message: "0",
        ttl: 1,
        data: {
          episodic_button: buildEpisodicButton(vmid, totalCount, authorName),
          order: buildOrderList(),
          count: totalCount,
          item: filtered,
          last_watched_locator: null,
          has_next: hasNext,
          has_prev: false,
          next_cursor: nextCursor,
        },
      };

      logInfo("cursor mid=" + vmid + " cursor=" + (cursorAid || "0") + " items=" + filtered.length);
      finish({ body: JSON.stringify(out) });
    });
  }

  function handleSpaceRestore(reqUrl) {
    const vmid = getQueryParam(reqUrl, "vmid");
    if (!/^\d+$/.test(vmid)) {
      finish({});
      return;
    }

    const endpoints = {
      card: "https://api.bilibili.com/x/web-interface/card?mid=" + vmid,
      media:
        "https://api.bilibili.com/x/v2/medialist/resource/list?type=1&biz_id=" +
        vmid +
        "&bvid=&mobi_app=web&ps=20&direction=false",
      fav: "https://api.bilibili.com/x/v3/fav/folder/created/list?up_mid=" + vmid + "&pn=1&ps=20",
      bangumi:
        "https://api.bilibili.com/x/space/bangumi/follow/list?type=1&vmid=" + vmid + "&pn=1&ps=10",
      like: "https://api.bilibili.com/x/space/like/video?vmid=" + vmid,
      live: "https://api.live.bilibili.com/room/v1/Room/getRoomInfoOld?mid=" + vmid,
    };

    const results = {};
    const keys = Object.keys(endpoints);
    let pending = keys.length;
    let built = false;

    function buildAndFinish() {
      if (built) {
        return;
      }
      built = true;

      const cardResp = results.card;
      if (!cardResp || cardResp.code !== 0 || !cardResp.data || !cardResp.data.card) {
        finish({});
        return;
      }

      const cardData = cardResp.data;
      const rawCard = cardData.card;
      const authorName = rawCard.name || "账号已注销";
      rememberDeletedVmid(vmid, authorName);
      const faceUrl = rawCard.face || "https://i0.hdslb.com/bfs/face/member/noface.jpg";

      const mediaResp = results.media;
      const mediaData = mediaResp && mediaResp.code === 0 && mediaResp.data ? mediaResp.data : null;
      const rawMediaList = mediaData && Array.isArray(mediaData.media_list) ? mediaData.media_list : [];
      const archiveItems = rawMediaList.map(function (m) {
        return mapMediaToArchiveItem(m, authorName);
      });
      const archiveCount = Number(
        (mediaData && mediaData.total_count) || cardData.archive_count || archiveItems.length || 0
      );

      const favResp = results.fav;
      const favData = favResp && favResp.code === 0 && favResp.data ? favResp.data : null;
      const rawFavList = favData && Array.isArray(favData.list) ? favData.list : [];
      const favItems = rawFavList.map(mapFavToItem);
      const favCount = Number((favData && favData.count) || favItems.length || 0);

      const bgmResp = results.bangumi;
      const bgmData = bgmResp && bgmResp.code === 0 && bgmResp.data ? bgmResp.data : null;
      const rawBgmList = bgmData && Array.isArray(bgmData.list) ? bgmData.list : [];
      const bgmItems = rawBgmList.map(mapBangumiToItem);
      const bgmCount = Number((bgmData && bgmData.total) || bgmItems.length || 0);

      const likeResp = results.like;
      const likeData = likeResp && likeResp.code === 0 && likeResp.data ? likeResp.data : null;
      const rawLikeList = likeData && Array.isArray(likeData.list) ? likeData.list : [];
      const likeItems = rawLikeList.map(mapLikeVideoToItem);
      const likeCount = likeItems.length;

      const liveResp = results.live;
      const liveData = liveResp && liveResp.code === 0 && liveResp.data ? liveResp.data : null;
      const liveObj =
        liveData && liveData.roomid
          ? {
              roomStatus: Number(liveData.roomStatus) || 1,
              roundStatus: Number(liveData.roundStatus) || 0,
              liveStatus: Number(liveData.liveStatus) || 0,
              url: liveData.url || "https://live.bilibili.com/" + liveData.roomid,
              title: liveData.title || "",
              cover: liveData.cover || "",
              online: Number(liveData.online) || 0,
              roomid: Number(liveData.roomid) || 0,
              broadcast_type: Number(liveData.broadcast_type) || 0,
              online_hidden: Number(liveData.online_hidden) || 0,
              link:
                "https://live.bilibili.com/" +
                liveData.roomid +
                "?broadcast_type=" +
                (Number(liveData.broadcast_type) || 0) +
                "&is_room_feed=1",
            }
          : {
              roomStatus: 0,
              roundStatus: 0,
              liveStatus: 0,
              url: "",
              title: "",
              cover: "",
              online: 0,
              roomid: 0,
              broadcast_type: 0,
              online_hidden: 0,
              link: "",
            };

      const signText =
        rawCard.sign && String(rawCard.sign).trim()
          ? rawCard.sign
          : "已注销账号 · 主页残存公开数据已自动还原";

      const cardObj = {
        avatar: buildAvatarObject(vmid, faceUrl),
        mid: String(rawCard.mid || vmid),
        name: authorName,
        handle: "",
        approve: Boolean(rawCard.approve),
        rank: String(rawCard.rank || ""),
        face: faceUrl,
        DisplayRank: String(rawCard.DisplayRank || ""),
        regtime: Number(rawCard.regtime) || 0,
        spacesta: Number(rawCard.spacesta) || 0,
        birthday: rawCard.birthday || "",
        place: rawCard.place || "",
        description: rawCard.description || "",
        article: Number(rawCard.article) || 0,
        attentions: null,
        fans: Number(cardData.follower !== undefined ? cardData.follower : rawCard.fans) || 0,
        friend: Number(rawCard.friend) || 0,
        attention: Number(rawCard.attention) || 0,
        sign: signText,
        level_info: rawCard.level_info || {
          current_level: 0,
          current_min: 0,
          current_exp: 0,
          next_exp: 0,
          identity: 0,
        },
        pendant: rawCard.pendant || { pid: 0, name: "", image: "", expire: 0 },
        nameplate: rawCard.nameplate || { nid: 0, name: "", image: "", image_small: "" },
        official_verify: rawCard.official_verify || { type: -1, desc: "" },
        profession_verify: { icon: "", show_desc: "" },
        vip: rawCard.vip || { vipType: 0, vipStatus: 0 },
        silence: 0,
        control: 0,
        end_time: 0,
        silence_url: "",
        likes: {
          like_num: Number(cardData.like_num) || 0,
          skr_tip: "视频、专栏、动态累计获赞",
        },
        achieve: {
          is_default: true,
          image: "",
          achieve_url: "",
        },
        pr_info: {},
        relation: { status: 1 },
        is_deleted: 0,
        honours: { colour: { dark: "#CE8620", normal: "#F0900B" }, tags: [] },
        profession: { id: 0, name: "", show_name: "", is_show: 0 },
        school: { name: "" },
        space_tag: [],
        face_nft_new: 0,
        has_face_nft: false,
        nft_id: "",
        digital_id: "",
        digital_type: 0,
        has_digital_asset: false,
      };

      const tab2 = [
        { title: "主页", param: "home", icon: "" },
        { title: "动态", param: "dynamic", icon: "" },
      ];
      if (archiveItems.length > 0 || archiveCount > 0) {
        tab2.push({
          title: "投稿",
          param: "contribute",
          items: [{ title: "视频", param: "video", icon: "" }],
          icon: "",
        });
      }
      if (favItems.length > 0) {
        tab2.push({ title: "收藏", param: "favorite", icon: "" });
      }
      if (bgmItems.length > 0) {
        tab2.push({ title: "追番", param: "bangumi", icon: "" });
      }

      const restored = {
        code: 0,
        message: "OK",
        ttl: 1,
        data: {
          relation: -999,
          guest_relation: -999,
          medal: 0,
          default_tab: "home",
          is_params: true,
          setting: {
            channel: 1,
            fav_video: favItems.length > 0 ? 1 : 0,
            coins_video: 0,
            likes_video: likeItems.length > 0 ? 1 : 0,
            bangumi: bgmItems.length > 0 ? 1 : 0,
            played_game: 0,
            my_game_public: 0,
            groups: 0,
            comic: 0,
            bbq: 0,
            dress_up: 0,
            disable_following: 0,
            live_playback: 0,
            close_space_medal: 0,
            only_show_wearing: 0,
            disable_show_school: 1,
            disable_show_nft: 0,
            disable_show_fans: 0,
            charge_video: 0,
            lesson_video: 0,
          },
          tab: {
            archive: archiveItems.length > 0 || archiveCount > 0,
            article: false,
            clip: false,
            album: false,
            favorite: favItems.length > 0,
            bangumi: bgmItems.length > 0,
            coin: false,
            like: likeItems.length > 0,
            community: false,
            dynamic: true,
            audios: false,
            shop: false,
            mall: false,
            ugc_season: false,
            comic: false,
            cheese: false,
            sub_comic: false,
            activity: false,
            series: false,
            charging: false,
            opus: false,
            cheese_video: false,
            brand: false,
          },
          card: cardObj,
          images: {
            imgUrl: DEFAULT_SPACE_BANNER,
            night_imgurl: DEFAULT_SPACE_BANNER,
            goods_available: false,
          },
          live: liveObj,
          archive: {
            episodic_button: buildEpisodicButton(vmid, archiveCount, authorName),
            order: buildOrderList(),
            count: archiveCount,
            item: archiveItems,
          },
          series: { item: [] },
          article: { count: 0, item: [] },
          season: { count: bgmCount, item: bgmItems },
          coin_archive: { count: 0, item: [] },
          like_archive: { count: likeCount, item: likeItems },
          audios: { count: 0, item: [] },
          favourite2: { count: favCount, item: favItems },
          comic: { count: 0, item: [] },
          ugc_season: { count: 0, item: [] },
          cheese: { count: 0, item: [] },
          tab2: tab2,
          entry: [],
          space_button_list: [],
          ugc_season_ab: 1,
          ketang_ab: 1,
          home_season_fusion_exp: 0,
        },
      };

      logInfo(
        "restored mid=" +
          vmid +
          " arc=" +
          archiveCount +
          "(" +
          archiveItems.length +
          ") fav=" +
          favCount +
          " bgm=" +
          bgmCount +
          " like=" +
          likeCount
      );
      finish({ body: JSON.stringify(restored) });
    }

    const timer =
      typeof setTimeout === "function"
        ? setTimeout(function () {
            buildAndFinish();
          }, SOFT_TIMEOUT_MS)
        : null;

    for (const key of keys) {
      httpGetJson(endpoints[key], function (res) {
        results[key] = res;
        pending -= 1;
        if (pending <= 0) {
          if (timer && typeof clearTimeout === "function") {
            clearTimeout(timer);
          }
          buildAndFinish();
        }
      });
    }
  }

  try {
    const reqUrl =
      typeof $request !== "undefined" && $request && typeof $request.url === "string"
        ? $request.url
        : "";
    const rawBody =
      typeof $response !== "undefined" && $response && typeof $response.body === "string"
        ? $response.body
        : "";

    if (!reqUrl || !rawBody) {
      finish({});
      return;
    }

    const obj = JSON.parse(rawBody);
    if (!obj || typeof obj !== "object") {
      finish({});
      return;
    }

    const isCursor = /\/x\/v2\/space\/archive\/cursor(?:$|[/?#])/i.test(reqUrl);
    if (isCursor) {
      const hasItems = obj.code === 0 && obj.data && Array.isArray(obj.data.item) && obj.data.item.length > 0;
      if (hasItems) {
        finish({});
        return;
      }
      const vmid = getQueryParam(reqUrl, "vmid");
      const cachedAuthor = getCachedDeletedAuthor(vmid);
      // 仅当接口明确报错（如 -404），或该 vmid 已在进入主页时确认为已注销账号时才接管翻页，避免正常 0 投稿或翻页到底的账号误触发
      if (obj.code === 0 && cachedAuthor === undefined) {
        finish({});
        return;
      }
      handleArchiveCursor(reqUrl, cachedAuthor || "账号已注销");
      return;
    }

    if (obj.code !== -404) {
      finish({});
      return;
    }

    rememberDeletedVmid(getQueryParam(reqUrl, "vmid"), "账号已注销");
    handleSpaceRestore(reqUrl);
  } catch (err) {
    finish({});
  }
})();
