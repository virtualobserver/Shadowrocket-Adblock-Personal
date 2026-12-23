// QQ 音乐启动全屏运营/网赚签到弹窗拦截脚本（适配 Shadowrocket http-request + http-response）
// 必须开启 requires-body=1,binary-body-mode=1,max-size=-1
// 作用：
// 1. 在 http-request 阶段识别 u/u6/szu6/shu6.y.qq.com/cgi-bin/music[su].fcg 中的
//    music.yiflow.Nexus.GetAds（adposID=1 启动全屏弹窗位，如 DaySignAdDialog 网赚签到弹窗），
//    并以当前请求唯一 sign/mask 头为关联键写入短时状态，其余业务请求零修改直接放行。
// 2. 在 http-response 阶段仅对命中的弹窗响应返回协议合法的空广告结构（ad.enabled=false），
//    并按原响应编码自动封装为 RFC 7932 Brotli / RFC 1950 Zlib / 明文 JSON，其余响应直接透传。

(function () {
  const STORE_KEY = "sr_qqmusic_popup_pending";
  const PENDING_TTL_MS = 15000;
  const MAX_PENDING_ENTRIES = 16;
  const TARGET_ADPOS_IDS = { 1: true };

  function toUint8Array(raw) {
    if (!raw) {
      return null;
    }
    if (raw instanceof Uint8Array) {
      return raw;
    }
    if (typeof ArrayBuffer !== "undefined" && raw instanceof ArrayBuffer) {
      return new Uint8Array(raw);
    }
    return null;
  }

  function getHeaderCaseInsensitive(headers, name) {
    if (!headers || typeof headers !== "object") {
      return "";
    }
    const target = String(name || "").toLowerCase();
    const keys = Object.keys(headers);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === target) {
        return String(headers[keys[i]] || "");
      }
    }
    return "";
  }

  function getRequestToken(headers) {
    const sign = getHeaderCaseInsensitive(headers, "sign").trim();
    if (sign) {
      return sign;
    }
    const mask = getHeaderCaseInsensitive(headers, "mask").trim();
    return mask || "";
  }

  // =========================================================================
  // 无依赖 UTF-8 编解码（兼容无 TextEncoder/TextDecoder 的 JSC 运行时）
  // =========================================================================

  function utf8ToBytes(str) {
    if (typeof TextEncoder !== "undefined") {
      return new TextEncoder().encode(str);
    }
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let cp = str.charCodeAt(i);
      if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
        const low = str.charCodeAt(i + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          cp = ((cp - 0xd800) << 10) + (low - 0xdc00) + 0x10000;
          i++;
        }
      }
      if (cp < 0x80) {
        out.push(cp);
      } else if (cp < 0x800) {
        out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
      } else if (cp < 0x10000) {
        out.push(
          0xe0 | (cp >> 12),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        );
      } else {
        out.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        );
      }
    }
    return new Uint8Array(out);
  }

  function bytesToUtf8(bytes) {
    if (!bytes || bytes.length === 0) {
      return "";
    }
    if (typeof TextDecoder !== "undefined") {
      try {
        return new TextDecoder("utf-8").decode(bytes);
      } catch (e) {}
    }
    const parts = [];
    let i = 0;
    const n = bytes.length;
    while (i < n) {
      const b0 = bytes[i++];
      if (b0 < 0x80) {
        parts.push(String.fromCharCode(b0));
      } else if ((b0 & 0xe0) === 0xc0 && i < n) {
        const b1 = bytes[i++];
        parts.push(String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f)));
      } else if ((b0 & 0xf0) === 0xe0 && i + 1 < n) {
        const b1 = bytes[i++];
        const b2 = bytes[i++];
        parts.push(
          String.fromCharCode(
            ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)
          )
        );
      } else if ((b0 & 0xf8) === 0xf0 && i + 2 < n) {
        const b1 = bytes[i++];
        const b2 = bytes[i++];
        const b3 = bytes[i++];
        const cp =
          (((b0 & 0x07) << 18) |
            ((b1 & 0x3f) << 12) |
            ((b2 & 0x3f) << 6) |
            (b3 & 0x3f)) -
          0x10000;
        parts.push(
          String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff))
        );
      }
    }
    return parts.join("");
  }

  // =========================================================================
  // 纯 JS RFC 1950 (Zlib) + RFC 1951 (DEFLATE) 解压实现（9-bit 查表加速）
  // =========================================================================

  const LENGTH_BASE = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
    35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
  ];
  const LENGTH_EXTRA = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
    3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
  ];
  const DIST_BASE = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
    257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
  ];
  const DIST_EXTRA = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
    7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
  ];
  const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  const FAST_BITS = 9;
  const FAST_SIZE = 1 << FAST_BITS;
  const FAST_MASK = FAST_SIZE - 1;

  function buildHuffman(lengths, numSyms) {
    const MAX_BITS = 15;
    const count = new Int32Array(MAX_BITS + 1);
    for (let i = 0; i < numSyms; i++) {
      count[lengths[i]]++;
    }
    const fast = new Int32Array(FAST_SIZE);
    fast.fill(-1);
    if (count[0] === numSyms) {
      return { count: count, symbols: new Int32Array(0), fast: fast };
    }

    let left = 1;
    for (let len = 1; len <= MAX_BITS; len++) {
      left <<= 1;
      left -= count[len];
      if (left < 0) {
        return null;
      }
    }

    const offs = new Int32Array(MAX_BITS + 1);
    const nextCode = new Int32Array(MAX_BITS + 1);
    let code = 0;
    for (let len = 1; len <= MAX_BITS; len++) {
      code = (code + count[len - 1]) << 1;
      nextCode[len] = code;
      if (len < MAX_BITS) {
        offs[len + 1] = offs[len] + count[len];
      }
    }

    const symbols = new Int32Array(numSyms);
    for (let sym = 0; sym < numSyms; sym++) {
      const l = lengths[sym];
      if (l !== 0) {
        symbols[offs[l]++] = sym;
        const c = nextCode[l]++;
        if (l <= FAST_BITS) {
          let rev = 0;
          for (let b = 0; b < l; b++) {
            rev = (rev << 1) | ((c >>> b) & 1);
          }
          const entry = (l << 16) | sym;
          const step = 1 << l;
          for (let idx = rev; idx < FAST_SIZE; idx += step) {
            fast[idx] = entry;
          }
        }
      }
    }
    return { count: count, symbols: symbols, fast: fast };
  }

  let cachedFixedLitTree = null;
  let cachedFixedDistTree = null;

  function getFixedTrees() {
    if (!cachedFixedLitTree) {
      const litLens = new Uint8Array(288);
      for (let i = 0; i <= 143; i++) litLens[i] = 8;
      for (let i = 144; i <= 255; i++) litLens[i] = 9;
      for (let i = 256; i <= 279; i++) litLens[i] = 7;
      for (let i = 280; i <= 287; i++) litLens[i] = 8;
      cachedFixedLitTree = buildHuffman(litLens, 288);

      const distLens = new Uint8Array(30);
      for (let i = 0; i < 30; i++) distLens[i] = 5;
      cachedFixedDistTree = buildHuffman(distLens, 30);
    }
    return { lit: cachedFixedLitTree, dist: cachedFixedDistTree };
  }

  function isZlibHeaderAt(bytes, offset) {
    if (!bytes || bytes.length < offset + 6) {
      return false;
    }
    const cmf = bytes[offset];
    const flg = bytes[offset + 1];
    if ((cmf & 0x0f) !== 8 || (cmf >>> 4) > 7) {
      return false;
    }
    return ((cmf << 8) | flg) % 31 === 0;
  }

  function inflateZlib(src, startOffset) {
    const off = startOffset || 0;
    if (!isZlibHeaderAt(src, off)) {
      return null;
    }
    const flg = src[off + 1];
    let pos = off + 2;
    // FDICT 标志置位时跳过 4 字节预设字典校验和
    if (flg & 0x20) {
      pos += 4;
    }
    const deflateEnd = src.length - 4;
    if (pos >= deflateEnd) {
      return null;
    }

    let bitBuf = 0;
    let bitCnt = 0;

    function fillBits(need) {
      while (bitCnt < need && pos < deflateEnd) {
        bitBuf |= src[pos++] << bitCnt;
        bitCnt += 8;
      }
    }

    function readBits(n) {
      if (n === 0) return 0;
      if (bitCnt < n) {
        fillBits(n);
        if (bitCnt < n) {
          throw new Error("inflate eof");
        }
      }
      const val = bitBuf & ((1 << n) - 1);
      bitBuf >>>= n;
      bitCnt -= n;
      return val;
    }

    function alignByte() {
      // 预读快表可能已把后续 1~2 个完整字节读入 bitBuf，对齐字节边界时需将其退回 pos，仅丢弃当前字节剩余的 padding bits
      pos -= bitCnt >>> 3;
      bitBuf = 0;
      bitCnt = 0;
    }

    function decodeSymbol(tree) {
      if (bitCnt < 15 && pos < deflateEnd) {
        fillBits(15);
      }
      const fastEntry = tree.fast[bitBuf & FAST_MASK];
      if (fastEntry >= 0) {
        const fastLen = fastEntry >>> 16;
        if (fastLen <= bitCnt) {
          bitBuf >>>= fastLen;
          bitCnt -= fastLen;
          return fastEntry & 0xffff;
        }
      }

      let code = 0;
      let first = 0;
      let index = 0;
      for (let len = 1; len <= 15; len++) {
        if (bitCnt === 0) {
          if (pos >= deflateEnd) {
            throw new Error("inflate eof");
          }
          bitBuf = src[pos++];
          bitCnt = 8;
        }
        code |= bitBuf & 1;
        bitBuf >>>= 1;
        bitCnt--;
        const cnt = tree.count[len];
        if (code - cnt < first) {
          return tree.symbols[index + (code - first)];
        }
        index += cnt;
        first += cnt;
        first <<= 1;
        code <<= 1;
      }
      throw new Error("invalid huffman code");
    }

    let outCap = Math.max((src.length - off) * 4, 2048);
    let out = new Uint8Array(outCap);
    let outLen = 0;

    function ensureCap(extra) {
      if (outLen + extra <= outCap) {
        return;
      }
      while (outCap < outLen + extra) {
        outCap *= 2;
      }
      const next = new Uint8Array(outCap);
      next.set(out.subarray(0, outLen), 0);
      out = next;
    }

    let bfinal = 0;
    while (!bfinal) {
      bfinal = readBits(1);
      const btype = readBits(2);

      if (btype === 0) {
        alignByte();
        if (pos + 4 > deflateEnd) {
          return null;
        }
        const len = src[pos] | (src[pos + 1] << 8);
        const nlen = src[pos + 2] | (src[pos + 3] << 8);
        pos += 4;
        if (((len ^ nlen) & 0xffff) !== 0xffff || pos + len > deflateEnd) {
          return null;
        }
        ensureCap(len);
        out.set(src.subarray(pos, pos + len), outLen);
        outLen += len;
        pos += len;
      } else if (btype === 1 || btype === 2) {
        const fixed = getFixedTrees();
        let litTree = fixed.lit;
        let distTree = fixed.dist;

        if (btype === 2) {
          const hlit = readBits(5) + 257;
          const hdist = readBits(5) + 1;
          const hclen = readBits(4) + 4;

          const clLengths = new Uint8Array(19);
          for (let i = 0; i < hclen; i++) {
            clLengths[CL_ORDER[i]] = readBits(3);
          }
          const clTree = buildHuffman(clLengths, 19);
          if (!clTree) return null;

          const total = hlit + hdist;
          const lengths = new Uint8Array(total);
          let idx = 0;
          while (idx < total) {
            const sym = decodeSymbol(clTree);
            if (sym < 16) {
              lengths[idx++] = sym;
            } else {
              let rep = 0;
              let val = 0;
              if (sym === 16) {
                if (idx === 0) return null;
                val = lengths[idx - 1];
                rep = 3 + readBits(2);
              } else if (sym === 17) {
                val = 0;
                rep = 3 + readBits(3);
              } else {
                val = 0;
                rep = 11 + readBits(7);
              }
              if (idx + rep > total) return null;
              for (let k = 0; k < rep; k++) {
                lengths[idx++] = val;
              }
            }
          }

          litTree = buildHuffman(lengths.subarray(0, hlit), hlit);
          distTree = buildHuffman(lengths.subarray(hlit, total), hdist);
          if (!litTree || !distTree) return null;
        }

        while (true) {
          const sym = decodeSymbol(litTree);
          if (sym < 256) {
            ensureCap(1);
            out[outLen++] = sym;
          } else if (sym === 256) {
            break;
          } else {
            const lenIdx = sym - 257;
            if (lenIdx < 0 || lenIdx >= LENGTH_BASE.length) {
              return null;
            }
            const copyLen = LENGTH_BASE[lenIdx] + readBits(LENGTH_EXTRA[lenIdx]);
            const distSym = decodeSymbol(distTree);
            if (distSym < 0 || distSym >= DIST_BASE.length) {
              return null;
            }
            const dist = DIST_BASE[distSym] + readBits(DIST_EXTRA[distSym]);
            if (dist > outLen) {
              return null;
            }
            ensureCap(copyLen);
            if (dist >= copyLen) {
              out.set(out.subarray(outLen - dist, outLen - dist + copyLen), outLen);
              outLen += copyLen;
            } else {
              for (let k = 0; k < copyLen; k++) {
                out[outLen] = out[outLen - dist];
                outLen++;
              }
            }
          }
        }
      } else {
        return null;
      }
    }

    return out.subarray(0, outLen);
  }

  // =========================================================================
  // 无压缩封装编码器：RFC 7932 Brotli 与 RFC 1950 Zlib
  // =========================================================================

  function encodeBrotliStored(inputBytes) {
    const out = [];
    let offset = 0;
    let first = true;
    while (offset < inputBytes.length) {
      const chunkLen = Math.min(65536, inputBytes.length - offset);
      const mlenMinus1 = chunkLen - 1;
      if (first) {
        // WBITS=16(0) | ISLAST=0 | MNIBBLES=00(4) | MLEN-1(16b) | ISUNCOMPRESSED=1 | pad(3b)
        const h = (mlenMinus1 << 4) | (1 << 20);
        out.push(h & 0xff, (h >>> 8) & 0xff, (h >>> 16) & 0xff);
        first = false;
      } else {
        const h = (mlenMinus1 << 3) | (1 << 19);
        out.push(h & 0xff, (h >>> 8) & 0xff, (h >>> 16) & 0xff);
      }
      for (let i = 0; i < chunkLen; i++) {
        out.push(inputBytes[offset + i]);
      }
      offset += chunkLen;
    }
    // 结束空块：首块为空时写 0x06，否则写 0x03 (ISLAST=1, ISLASTEMPTY=1)
    out.push(first ? 0x06 : 0x03);
    return new Uint8Array(out);
  }

  function encodeZlibStored(inputBytes) {
    const out = [0x78, 0x01];
    let offset = 0;
    if (inputBytes.length === 0) {
      out.push(0x01, 0x00, 0x00, 0xff, 0xff);
    } else {
      while (offset < inputBytes.length) {
        const chunkLen = Math.min(65535, inputBytes.length - offset);
        const isLast = offset + chunkLen >= inputBytes.length ? 1 : 0;
        const nlen = chunkLen ^ 0xffff;
        out.push(
          isLast,
          chunkLen & 0xff,
          (chunkLen >>> 8) & 0xff,
          nlen & 0xff,
          (nlen >>> 8) & 0xff
        );
        for (let i = 0; i < chunkLen; i++) {
          out.push(inputBytes[offset + i]);
        }
        offset += chunkLen;
      }
    }
    // 计算 RFC 1950 尾部 Adler-32 校验和（大端）
    let s1 = 1;
    let s2 = 0;
    for (let i = 0; i < inputBytes.length; i++) {
      s1 = (s1 + inputBytes[i]) % 65521;
      s2 = (s2 + s1) % 65521;
    }
    const adler = ((s2 << 16) | s1) >>> 0;
    out.push(
      (adler >>> 24) & 0xff,
      (adler >>> 16) & 0xff,
      (adler >>> 8) & 0xff,
      adler & 0xff
    );
    return new Uint8Array(out);
  }

  // =========================================================================
  // 跨阶段短时登记表（以请求唯一 sign/mask 为键，自动 TTL 过期与容量裁剪）
  // =========================================================================

  function readPendingMap(now) {
    const map = {};
    if (typeof $persistentStore === "undefined" || !$persistentStore) {
      return map;
    }
    const raw = $persistentStore.read(STORE_KEY);
    if (!raw) {
      return map;
    }
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return map;
      }
      const keys = Object.keys(parsed);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const v = parsed[k];
        if (v && typeof v === "object" && now - Number(v.ts || 0) <= PENDING_TTL_MS) {
          map[k] = v;
        }
      }
    } catch (e) {}
    return map;
  }

  function writePendingMap(map) {
    if (typeof $persistentStore === "undefined" || !$persistentStore) {
      return;
    }
    const keys = Object.keys(map);
    if (keys.length === 0) {
      $persistentStore.write("", STORE_KEY);
      return;
    }
    if (keys.length > MAX_PENDING_ENTRIES) {
      keys.sort(function (a, b) {
        return Number((map[a] && map[a].ts) || 0) - Number((map[b] && map[b].ts) || 0);
      });
      const excess = keys.length - MAX_PENDING_ENTRIES;
      for (let i = 0; i < excess; i++) {
        delete map[keys[i]];
      }
    }
    $persistentStore.write(JSON.stringify(map), STORE_KEY);
  }

  // =========================================================================
  // 请求阶段：识别启动全屏广告弹窗 RPC（music.yiflow.Nexus.GetAds, adposID=1）
  // =========================================================================

  function decodeRequestJsonText(rawBody) {
    if (!rawBody) {
      return "";
    }
    if (typeof rawBody === "string") {
      return rawBody.charAt(0) === "{" ? rawBody : "";
    }
    const bytes = toUint8Array(rawBody);
    if (!bytes || bytes.length < 8) {
      return "";
    }
    if (bytes[0] === 0x7b) {
      return bytesToUtf8(bytes);
    }
    if (isZlibHeaderAt(bytes, 5)) {
      const inflated = inflateZlib(bytes, 5);
      return inflated ? bytesToUtf8(inflated) : "";
    }
    if (isZlibHeaderAt(bytes, 0)) {
      const inflated = inflateZlib(bytes, 0);
      return inflated ? bytesToUtf8(inflated) : "";
    }
    return "";
  }

  function handleRequest() {
    if (typeof $request === "undefined" || !$request) {
      $done({});
      return;
    }
    const method = String($request.method || "POST").toUpperCase();
    if (method !== "POST") {
      $done({});
      return;
    }
    const headers = $request.headers || {};
    const signType = getHeaderCaseInsensitive(headers, "x-sign-data-type").toLowerCase();
    // 快速跳过 Tars/JCE 等非 JSON 网关请求
    if (signType && signType !== "json") {
      $done({});
      return;
    }

    const reqToken = getRequestToken(headers);
    if (!reqToken) {
      $done({});
      return;
    }

    const reqText = decodeRequestJsonText($request.body);
    if (!reqText || reqText.indexOf("music.yiflow.Nexus") === -1 || reqText.indexOf("GetAds") === -1) {
      $done({});
      return;
    }

    let reqObj;
    try {
      reqObj = JSON.parse(reqText);
    } catch (e) {
      $done({});
      return;
    }
    if (!reqObj || typeof reqObj !== "object" || Array.isArray(reqObj)) {
      $done({});
      return;
    }

    const rpcKeys = [];
    const allKeys = Object.keys(reqObj);
    for (let i = 0; i < allKeys.length; i++) {
      if (allKeys[i] !== "comm") {
        rpcKeys.push(allKeys[i]);
      }
    }
    // 仅处理单方法独立弹窗请求，避免误伤合并的业务批量请求
    if (rpcKeys.length !== 1) {
      $done({});
      return;
    }

    const rpcKey = rpcKeys[0];
    const rpcItem = reqObj[rpcKey];
    if (
      !rpcItem ||
      typeof rpcItem !== "object" ||
      rpcItem.module !== "music.yiflow.Nexus" ||
      rpcItem.method !== "GetAds"
    ) {
      $done({});
      return;
    }

    const param = rpcItem.param;
    const adposID = param && typeof param === "object" ? Number(param.adposID) : NaN;
    if (!TARGET_ADPOS_IDS[adposID]) {
      $done({});
      return;
    }

    const now = Date.now();
    const map = readPendingMap(now);
    map[reqToken] = {
      reqKey: rpcKey,
      traceID: String((param && param.traceID) || ""),
      useBr: Boolean(reqObj.comm && Number(reqObj.comm.br) === 1),
      ts: now,
    };
    writePendingMap(map);
    $done({});
  }

  // =========================================================================
  // 响应阶段：对命中的启动弹窗返回协议合法的空广告响应
  // =========================================================================

  function buildEmptyAdsPayload(reqKey, traceID) {
    const nowTs = Date.now();
    const payload = {
      code: 0,
      ts: nowTs,
      start_ts: nowTs,
      traceid: "",
    };
    payload[reqKey] = {
      code: 0,
      data: {
        code: 0,
        msg: "",
        ad: {
          enabled: false,
          ID: 0,
          name: "",
          biz: "",
          schema: 0,
          legacy: "",
          hippyConfig: {
            ID: 0,
            ios_md5: "",
            ios_bundle: "",
            android_md5: "",
            android_bundle: "",
            entry: "",
            h5_url: "",
            delay: 0,
            version: "",
            timestamp: 0,
            bundle_version: 0,
            force_update: 0,
            preload_res: "",
            need_pack: 0,
            preRequest: 0,
            preRequestParam: "",
            server_md5: "",
            ssr_switch: 0,
            chunk_list: "",
            extra: "",
            status: 0,
          },
          context: null,
          materialsData: "",
          remaining: 0,
          clientFreqCtrl: false,
          refreshIntervalInSeconds: 0,
          styleID: "",
          adType: 0,
          labels: null,
          animationType: 0,
        },
        traceID: traceID || "",
        decision: null,
      },
    };
    return payload;
  }

  function handleResponse() {
    if (typeof $request === "undefined" || !$request || typeof $response === "undefined" || !$response) {
      $done({});
      return;
    }
    const reqToken = getRequestToken($request.headers || {});
    if (!reqToken) {
      $done({});
      return;
    }

    const now = Date.now();
    const map = readPendingMap(now);
    const meta = map[reqToken];
    if (!meta || !meta.reqKey) {
      // 非目标弹窗请求直接透传，不触碰响应体
      $done({});
      return;
    }

    delete map[reqToken];
    writePendingMap(map);

    const payload = buildEmptyAdsPayload(meta.reqKey, meta.traceID);
    const jsonBytes = utf8ToBytes(JSON.stringify(payload));
    const origBytes = toUint8Array($response.body);

    let outBytes;
    if (origBytes && origBytes.length > 0 && origBytes[0] === 0x7b) {
      outBytes = jsonBytes;
    } else if (origBytes && isZlibHeaderAt(origBytes, 0)) {
      outBytes = encodeZlibStored(jsonBytes);
    } else if (!meta.useBr && (!origBytes || origBytes.length === 0)) {
      outBytes = encodeZlibStored(jsonBytes);
    } else {
      outBytes = encodeBrotliStored(jsonBytes);
    }

    $done({ body: outBytes });
  }

  try {
    if (typeof $response !== "undefined" && $response) {
      handleResponse();
    } else {
      handleRequest();
    }
  } catch (err) {
    $done({});
  }
})();
