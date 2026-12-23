// B站增强模块 gRPC 响应净化脚本（适配 Shadowrocket http-response）
// 覆盖接口：View/ViewProgress、DM/DmView 与 Reply/ShareReplyMaterial
// 必须开启 requires-body=1,binary-body-mode=1,max-size=-1
// 作用：
// 1. 剔除 DM/DmView 中三连/关注/充电（#ATTENTION#）、订阅引导（#SUBSCRIBE#）、投票（#VOTE#）与评分（#GRADE# / #GRADE_SUMMARY#）互动弹窗（field 22），以及活动/云视听小电视推广角标贴图（field 18 activity_meta），保留 BGM 条幅、章节、缩略图、普通弹幕及关联视频跳转（#LINK#）等其他互动卡片
// 2. 剔除 View/ViewProgress 中对应 AttentionCard 引导区间（field 4.field 2）
// 3. 拦截 Reply/ShareReplyMaterial gRPC，将响应体 field 2 中的 b23.tv 追踪短链离线替换为无追踪参数的干净评论直链

(function () {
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

  // =========================================================================
  // 纯 JS RFC 1952 (GZIP) + RFC 1951 (DEFLATE) 解压实现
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

  const DEBUG = false;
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
          // 预构建 9-bit LSB 位反转一级快表，覆盖 >95% 高频码字，单次查表即可解码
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

  // 预构建 RFC 1951 固定哈夫曼树
  const FIXED_LIT_LENS = new Uint8Array(288);
  for (let i = 0; i <= 143; i++) FIXED_LIT_LENS[i] = 8;
  for (let i = 144; i <= 255; i++) FIXED_LIT_LENS[i] = 9;
  for (let i = 256; i <= 279; i++) FIXED_LIT_LENS[i] = 7;
  for (let i = 280; i <= 287; i++) FIXED_LIT_LENS[i] = 8;
  const FIXED_LIT_TREE = buildHuffman(FIXED_LIT_LENS, 288);

  const FIXED_DIST_LENS = new Uint8Array(30);
  for (let i = 0; i < 30; i++) FIXED_DIST_LENS[i] = 5;
  const FIXED_DIST_TREE = buildHuffman(FIXED_DIST_LENS, 30);

  function gunzip(src) {
    if (!src || src.length < 18) {
      return null;
    }
    // 校验 GZIP 魔数 (0x1f 0x8b) 与压缩方法 (8 = DEFLATE)
    if (src[0] !== 0x1f || src[1] !== 0x8b || src[2] !== 0x08) {
      return null;
    }

    const flg = src[3];
    let pos = 10;

    // FEXTRA
    if (flg & 0x04) {
      if (pos + 2 > src.length) return null;
      const xlen = src[pos] | (src[pos + 1] << 8);
      pos += 2 + xlen;
    }
    // FNAME
    if (flg & 0x08) {
      while (pos < src.length && src[pos] !== 0) pos++;
      pos++;
    }
    // FCOMMENT
    if (flg & 0x10) {
      while (pos < src.length && src[pos] !== 0) pos++;
      pos++;
    }
    // FHCRC
    if (flg & 0x02) {
      pos += 2;
    }
    if (pos >= src.length - 8) {
      return null;
    }

    const deflateEnd = src.length - 8;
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

    // 预估解压后长度（使用 GZIP 末尾 4 字节 ISIZE，并设定合理上下限）
    const isize =
      (src[src.length - 4] |
        (src[src.length - 3] << 8) |
        (src[src.length - 2] << 16) |
        (src[src.length - 1] << 24)) >>>
      0;
    let outCap = isize > 0 && isize < 32 * 1024 * 1024 ? isize : Math.max(src.length * 4, 4096);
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
        // 非压缩块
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
        let litTree = FIXED_LIT_TREE;
        let distTree = FIXED_DIST_TREE;

        if (btype === 2) {
          // 动态哈夫曼块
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
            // 非重叠区间直接批量内存拷贝，重叠区间逐字节复制以支持 RLE 滑动窗口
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
  // Protobuf Wire-Format 无损扫描与重建工具
  // =========================================================================

  function readVarint(buf, pos) {
    if (pos >= buf.length) return null;
    const b0 = buf[pos];
    if (b0 < 0x80) {
      return { value: b0, next: pos + 1 };
    }
    if (pos + 1 < buf.length) {
      const b1 = buf[pos + 1];
      if (b1 < 0x80) {
        return { value: (b0 & 0x7f) | (b1 << 7), next: pos + 2 };
      }
    }
    let val = 0;
    let factor = 1;
    let p = pos;
    while (p < buf.length) {
      const b = buf[p];
      p += 1;
      val += (b & 0x7f) * factor;
      if ((b & 0x80) === 0) {
        return { value: val, next: p };
      }
      factor *= 128;
      if (p - pos > 10) {
        return null;
      }
    }
    return null;
  }

  function encodeVarint(num) {
    const bytes = [];
    let n = num;
    while (n >= 0x80) {
      bytes.push((n & 0x7f) | 0x80);
      n = Math.floor(n / 128);
    }
    bytes.push(n & 0x7f);
    return new Uint8Array(bytes);
  }

  function scanProtoFields(buf) {
    const fields = [];
    let pos = 0;
    while (pos < buf.length) {
      const start = pos;
      const tagRes = readVarint(buf, pos);
      if (!tagRes) {
        return null;
      }
      pos = tagRes.next;
      const fieldNo = Math.floor(tagRes.value / 8);
      const wireType = tagRes.value & 7;
      if (fieldNo <= 0 || wireType === 3 || wireType === 4 || wireType > 5) {
        return null;
      }

      let valStart = pos;
      let valEnd = pos;
      let intVal = null;

      if (wireType === 0) {
        const vRes = readVarint(buf, pos);
        if (!vRes) {
          return null;
        }
        intVal = vRes.value;
        pos = vRes.next;
        valEnd = pos;
      } else if (wireType === 1) {
        if (pos + 8 > buf.length) {
          return null;
        }
        pos += 8;
        valEnd = pos;
      } else if (wireType === 5) {
        if (pos + 4 > buf.length) {
          return null;
        }
        pos += 4;
        valEnd = pos;
      } else if (wireType === 2) {
        const lenRes = readVarint(buf, pos);
        if (!lenRes) {
          return null;
        }
        pos = lenRes.next;
        valStart = pos;
        if (pos + lenRes.value > buf.length) {
          return null;
        }
        pos += lenRes.value;
        valEnd = pos;
      }

      fields.push({
        field: fieldNo,
        wireType: wireType,
        intVal: intVal,
        start: start,
        end: pos,
        valStart: valStart,
        valEnd: valEnd,
      });
    }
    return fields;
  }

  function concatChunks(chunks) {
    let total = 0;
    for (const c of chunks) {
      total += c.length;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }

  function wrapField(fieldNo, subBuf) {
    return concatChunks([
      encodeVarint((fieldNo << 3) | 2),
      encodeVarint(subBuf.length),
      subBuf,
    ]);
  }

  function bytesEqualAscii(buf, start, end, str) {
    if (end - start !== str.length) {
      return false;
    }
    for (let i = 0; i < str.length; i++) {
      if (buf[start + i] !== str.charCodeAt(i)) {
        return false;
      }
    }
    return true;
  }

  function encodeAscii(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) {
      out[i] = str.charCodeAt(i) & 0x7f;
    }
    return out;
  }

  // 使用 BigInt 精确解码 64 位 varint 为十进制字符串，避免 18~19 位动态/评论 ID 丢失精度
  function readVarintDec(buf, pos) {
    if (typeof BigInt === "function") {
      let val = BigInt(0);
      let shift = BigInt(0);
      const seven = BigInt(7);
      let p = pos;
      while (p < buf.length) {
        const b = buf[p++];
        val += BigInt(b & 0x7f) << shift;
        if ((b & 0x80) === 0) {
          return val.toString(10);
        }
        shift += seven;
        if (p - pos > 10) {
          return null;
        }
      }
      return null;
    }
    const res = readVarint(buf, pos);
    return res ? String(res.value) : null;
  }

  // =========================================================================
  // Reply/ShareReplyMaterial 评论分享链接去隐私化逻辑
  // =========================================================================

  const BV_TABLE = "FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf";

  function av2bv(aidStr) {
    if (!aidStr || !/^\d+$/.test(aidStr)) {
      return null;
    }
    if (typeof BigInt !== "function") {
      return "av" + aidStr;
    }
    const xorCode = BigInt("23442827791579");
    const maxAid = BigInt("2251799813685248");
    const base = BigInt(58);
    const zero = BigInt(0);
    const arr = ["B", "V", "1", "0", "0", "0", "0", "0", "0", "0", "0", "0"];
    let bvIdx = arr.length - 1;
    let tmp = (maxAid | BigInt(aidStr)) ^ xorCode;
    while (tmp !== zero && bvIdx >= 3) {
      arr[bvIdx] = BV_TABLE.charAt(Number(tmp % base));
      tmp = tmp / base;
      bvIdx--;
    }
    let swap = arr[3];
    arr[3] = arr[9];
    arr[9] = swap;
    swap = arr[4];
    arr[4] = arr[7];
    arr[7] = swap;
    return arr.join("");
  }

  // 从 ShareReplyMaterialResp.field 14 (ReplyInfo) 离线构造无追踪参数的干净评论直链
  function buildCleanReplyShareUrl(replyBuf) {
    const fields = scanProtoFields(replyBuf);
    if (!fields) {
      return null;
    }
    let rpid = "";
    let oid = "";
    let replyType = "";
    let root = "";

    for (const f of fields) {
      if (f.wireType !== 0) {
        continue;
      }
      if (f.field === 2) {
        rpid = readVarintDec(replyBuf, f.valStart) || "";
      } else if (f.field === 3) {
        oid = readVarintDec(replyBuf, f.valStart) || "";
      } else if (f.field === 4) {
        replyType = readVarintDec(replyBuf, f.valStart) || "";
      } else if (f.field === 6) {
        root = readVarintDec(replyBuf, f.valStart) || "";
      }
    }

    if (!oid || oid === "0") {
      return null;
    }

    let baseUrl = null;
    if (replyType === "1") {
      const bvid = av2bv(oid);
      if (!bvid) {
        return null;
      }
      baseUrl = "https://www.bilibili.com/video/" + bvid;
    } else if (replyType === "12") {
      baseUrl = "https://www.bilibili.com/read/cv" + oid;
    } else if (replyType === "11" || replyType === "17") {
      baseUrl = "https://www.bilibili.com/opus/" + oid;
    } else {
      return null;
    }

    if (!rpid || rpid === "0") {
      return baseUrl;
    }

    const rootId = root && root !== "0" ? root : rpid;
    let url = baseUrl + "?comment_on=1&comment_root_id=" + rootId;
    if (root && root !== "0" && root !== rpid) {
      url += "&comment_secondary_id=" + rpid;
    }
    url += "#reply" + rpid;
    return url;
  }

  // =========================================================================
  // DmView / ViewProgress 三连、关注、充电、投票与评分弹窗剔除逻辑
  // =========================================================================

  // 流式判断 CommandDm 是否为需屏蔽的互动弹窗，命中立即短路零数组分配：
  // - #ATTENTION# (type=5): 三连 / 关注 / 充电引导
  // - #SUBSCRIBE#: 订阅 / 关注引导卡片（仅按指令名精确匹配，避免误伤其他类型）
  // - #VOTE# (type=9): 投票弹窗
  // - #GRADE# (type=11) / #GRADE_SUMMARY# (type=12): 评分弹窗
  function isBlockedCommandDm(cmdBuf) {
    let pos = 0;
    while (pos < cmdBuf.length) {
      const tagRes = readVarint(cmdBuf, pos);
      if (!tagRes) return false;
      pos = tagRes.next;
      const fieldNo = Math.floor(tagRes.value / 8);
      const wireType = tagRes.value & 7;
      if (wireType === 0) {
        const vRes = readVarint(cmdBuf, pos);
        if (!vRes) return false;
        if (
          fieldNo === 11 &&
          (vRes.value === 5 || vRes.value === 9 || vRes.value === 11 || vRes.value === 12)
        ) {
          return true;
        }
        pos = vRes.next;
      } else if (wireType === 1) {
        pos += 8;
      } else if (wireType === 5) {
        pos += 4;
      } else if (wireType === 2) {
        const lenRes = readVarint(cmdBuf, pos);
        if (!lenRes) return false;
        const valStart = lenRes.next;
        const valEnd = valStart + lenRes.value;
        if (valEnd > cmdBuf.length) return false;
        if (
          fieldNo === 4 &&
          (bytesEqualAscii(cmdBuf, valStart, valEnd, "#ATTENTION#") ||
            bytesEqualAscii(cmdBuf, valStart, valEnd, "#SUBSCRIBE#") ||
            bytesEqualAscii(cmdBuf, valStart, valEnd, "#VOTE#") ||
            bytesEqualAscii(cmdBuf, valStart, valEnd, "#GRADE#") ||
            bytesEqualAscii(cmdBuf, valStart, valEnd, "#GRADE_SUMMARY#"))
        ) {
          return true;
        }
        pos = valEnd;
      } else {
        return false;
      }
    }
    return false;
  }

  // 清理 DmViewReply.field 22 (Command)：剔除三连/关注/充电、投票与评分弹窗，保留 #LINK# 等其他互动卡片
  function cleanDmCommand(cmdContainerBuf) {
    const fields = scanProtoFields(cmdContainerBuf);
    if (!fields) {
      return null;
    }
    let changed = false;
    const chunks = [];
    for (const f of fields) {
      if (f.field === 1 && f.wireType === 2) {
        const cmdBuf = cmdContainerBuf.subarray(f.valStart, f.valEnd);
        if (isBlockedCommandDm(cmdBuf)) {
          changed = true;
          continue;
        }
      }
      chunks.push(cmdContainerBuf.subarray(f.start, f.end));
    }
    return changed ? concatChunks(chunks) : null;
  }

  // 清理 ViewProgressReply.field 4 (DmResource)：剔除 field 2 (AttentionCard) 引导区间，保留其他子字段
  function cleanDmResource(dmResBuf) {
    const fields = scanProtoFields(dmResBuf);
    if (!fields) {
      return null;
    }
    let changed = false;
    const chunks = [];
    for (const f of fields) {
      if (f.field === 2) {
        changed = true;
        continue;
      }
      chunks.push(dmResBuf.subarray(f.start, f.end));
    }
    return changed ? concatChunks(chunks) : null;
  }

  function logInfo(msg) {
    if (DEBUG && typeof console !== "undefined" && console && typeof console.log === "function") {
      console.log("[BiliEnhanceGRPC] " + msg);
    }
  }

  // =========================================================================
  // 主流程入口：解析 gRPC 帧 -> 解压 -> 净化弹窗/分享链接 -> 重封装未压缩 gRPC 帧
  // =========================================================================

  const raw = toUint8Array(typeof $response !== "undefined" ? $response.body : null);
  if (!raw || raw.length < 5) {
    $done({});
    return;
  }

  try {
    const reqUrl =
      typeof $request !== "undefined" && $request && typeof $request.url === "string"
        ? $request.url.trim()
        : "";
    let isViewProgress = /\/bilibili\.app\.viewunite\.v1\.View\/ViewProgress(?:$|[/?#])/i.test(reqUrl);
    let isDmView = /\/bilibili\.community\.service\.dm\.v1\.DM\/DmView(?:$|[/?#])/i.test(reqUrl);
    let isShareReplyMaterial = /\/bilibili\.main\.community\.reply\.v1\.Reply\/ShareReplyMaterial(?:$|[/?#])/i.test(reqUrl);

    const compFlag = raw[0];
    const msgLen = ((raw[1] << 24) | (raw[2] << 16) | (raw[3] << 8) | raw[4]) >>> 0;
    if (msgLen === 0 || 5 + msgLen > raw.length) {
      $done({});
      return;
    }

    const framePayload = raw.subarray(5, 5 + msgLen);
    let pbBytes = null;
    if (compFlag === 1) {
      pbBytes = gunzip(framePayload);
    } else if (compFlag === 0) {
      pbBytes = framePayload;
    } else {
      $done({});
      return;
    }

    if (!pbBytes || pbBytes.length === 0) {
      $done({});
      return;
    }

    const topFields = scanProtoFields(pbBytes);
    if (!topFields) {
      $done({});
      return;
    }

    // 当运行环境未注入 $request.url 时，按三个增强接口独有的顶层字段特征安全兜底识别
    if (!isViewProgress && !isDmView && !isShareReplyMaterial && reqUrl === "") {
      let hasField22 = false;
      let hasField18 = false;
      let hasField14Msg = false;
      let hasField2Msg = false;
      let hasField4Msg = false;
      let allWithin1To4 = topFields.length > 0;
      for (const tf of topFields) {
        if (tf.field === 22 && tf.wireType === 2) hasField22 = true;
        if (tf.field === 18 && tf.wireType === 2) hasField18 = true;
        if (tf.field === 14 && tf.wireType === 2) hasField14Msg = true;
        if (tf.field === 2 && tf.wireType === 2) hasField2Msg = true;
        if (tf.field === 4 && tf.wireType === 2) hasField4Msg = true;
        if (tf.field < 1 || tf.field > 4) allWithin1To4 = false;
      }
      if (hasField22 || hasField18) {
        isDmView = true;
      } else if (hasField14Msg && hasField2Msg) {
        isShareReplyMaterial = true;
      } else if (allWithin1To4 && hasField4Msg) {
        isViewProgress = true;
      }
    }

    let modified = false;
    const topChunks = [];

    if (isDmView) {
      for (const tf of topFields) {
        // 剔除视频开头 0~5 秒活动/云视听小电视推广角标贴图 (activity_meta, field 18)
        if (tf.field === 18) {
          modified = true;
          continue;
        }
        if (tf.field === 22 && tf.wireType === 2 && tf.valEnd > tf.valStart) {
          const cleanedCmd = cleanDmCommand(pbBytes.subarray(tf.valStart, tf.valEnd));
          if (cleanedCmd !== null) {
            modified = true;
            topChunks.push(wrapField(22, cleanedCmd));
            continue;
          }
        }
        topChunks.push(pbBytes.subarray(tf.start, tf.end));
      }
    } else if (isViewProgress) {
      for (const tf of topFields) {
        if (tf.field === 4 && tf.wireType === 2 && tf.valEnd > tf.valStart) {
          const cleanedDmRes = cleanDmResource(pbBytes.subarray(tf.valStart, tf.valEnd));
          if (cleanedDmRes !== null) {
            modified = true;
            topChunks.push(wrapField(4, cleanedDmRes));
            continue;
          }
        }
        topChunks.push(pbBytes.subarray(tf.start, tf.end));
      }
    } else if (isShareReplyMaterial) {
      let cleanUrl = null;
      for (const tf of topFields) {
        if (tf.field === 14 && tf.wireType === 2 && tf.valEnd > tf.valStart) {
          cleanUrl = buildCleanReplyShareUrl(pbBytes.subarray(tf.valStart, tf.valEnd));
          if (cleanUrl) {
            break;
          }
        }
      }
      if (cleanUrl) {
        for (const tf of topFields) {
          if (
            tf.field === 2 &&
            tf.wireType === 2 &&
            !bytesEqualAscii(pbBytes, tf.valStart, tf.valEnd, cleanUrl)
          ) {
            modified = true;
            topChunks.push(wrapField(2, encodeAscii(cleanUrl)));
            continue;
          }
          topChunks.push(pbBytes.subarray(tf.start, tf.end));
        }
      }
    }

    if (!modified) {
      $done({});
      return;
    }

    const newPayload = concatChunks(topChunks);
    const tail = raw.subarray(5 + msgLen);
    const out = new Uint8Array(5 + newPayload.length + tail.length);
    const newLen = newPayload.length;

    // 封装为未压缩 gRPC 帧（compFlag = 0），保留原始响应头避免破坏 trailers
    out[0] = 0;
    out[1] = (newLen >>> 24) & 0xff;
    out[2] = (newLen >>> 16) & 0xff;
    out[3] = (newLen >>> 8) & 0xff;
    out[4] = newLen & 0xff;
    out.set(newPayload, 5);
    if (tail.length > 0) {
      out.set(tail, 5 + newPayload.length);
    }

    if (DEBUG) {
      const apiTag = isDmView
        ? "DmView"
        : isViewProgress
          ? "ViewProgress"
          : isShareReplyMaterial
            ? "ShareReplyMaterial"
            : "Unknown";
      logInfo(apiTag + " " + raw.length + "->" + out.length);
    }
    $done({ body: out });
  } catch (err) {
    // 任意异常兜底原样放行，确保视频弹幕与分享功能不受影响
    logInfo("error " + (err && err.message ? err.message : String(err)));
    $done({});
  }
})();
