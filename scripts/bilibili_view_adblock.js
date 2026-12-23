// B站视频播放页（View/View 与 View/PlayPause gRPC）纯去广告脚本（适配 Shadowrocket http-response）
// 必须开启 requires-body=1,binary-body-mode=1,max-size=-1
// 作用：
// 1. 剔除 ViewReply 顶层 field 7（cm 商业广告区块，即播放器下方条幅广告）
// 2. 剔除简介 Tab -> 相关推荐（Module type=28, field 22）中的商业广告卡片（RelateCard type=5/8 或含 field 6）
// 3. 剔除视频暂停接口（View/PlayPause gRPC）中的暂停倒计时提示条与暂停广告主体（field 1/2/3），输出协议合法的空 gRPC 帧（保留未知非广告字段）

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

  // =========================================================================
  // ViewReply 相关推荐流商业广告剔除逻辑
  // =========================================================================

  // 流式判断 RelateCard 是否为商业广告卡片（type=5 CM / type=8 CM_STOCK 或含 field 6 cm 字段），命中立即短路零数组分配
  function isAdRelateCard(cardBuf) {
    let pos = 0;
    while (pos < cardBuf.length) {
      const tagRes = readVarint(cardBuf, pos);
      if (!tagRes) return false;
      pos = tagRes.next;
      const fieldNo = Math.floor(tagRes.value / 8);
      const wireType = tagRes.value & 7;
      if (fieldNo <= 0) return false;
      if (fieldNo === 6) return true;

      if (wireType === 0) {
        const vRes = readVarint(cardBuf, pos);
        if (!vRes) return false;
        if (fieldNo === 1 && (vRes.value === 5 || vRes.value === 8)) {
          return true;
        }
        pos = vRes.next;
      } else if (wireType === 1) {
        pos += 8;
      } else if (wireType === 5) {
        pos += 4;
      } else if (wireType === 2) {
        const lenRes = readVarint(cardBuf, pos);
        if (!lenRes) return false;
        pos = lenRes.next + lenRes.value;
      } else {
        return false;
      }
    }
    return false;
  }

  // 流式预检 Module 是否为 type === 28 (RELATES)，避免对非推荐模块（分 P、合集、UP 主信息等）构造全字段数组
  function hasModuleType28(modBuf) {
    let pos = 0;
    while (pos < modBuf.length) {
      const tagRes = readVarint(modBuf, pos);
      if (!tagRes) return false;
      pos = tagRes.next;
      const fieldNo = Math.floor(tagRes.value / 8);
      const wireType = tagRes.value & 7;
      if (wireType === 0) {
        const vRes = readVarint(modBuf, pos);
        if (!vRes) return false;
        if (fieldNo === 1) {
          return vRes.value === 28;
        }
        pos = vRes.next;
      } else if (wireType === 1) {
        pos += 8;
      } else if (wireType === 5) {
        pos += 4;
      } else if (wireType === 2) {
        const lenRes = readVarint(modBuf, pos);
        if (!lenRes) return false;
        pos = lenRes.next + lenRes.value;
      } else {
        return false;
      }
    }
    return false;
  }

  // 清理 Relates (Module.field 22) 中的广告卡片
  function cleanRelates(relatesBuf) {
    const fields = scanProtoFields(relatesBuf);
    if (!fields) {
      return null;
    }
    let changed = false;
    const chunks = [];
    for (const f of fields) {
      if (f.field === 1 && f.wireType === 2) {
        const cardBuf = relatesBuf.subarray(f.valStart, f.valEnd);
        if (isAdRelateCard(cardBuf)) {
          changed = true;
          continue;
        }
      }
      chunks.push(relatesBuf.subarray(f.start, f.end));
    }
    return changed ? concatChunks(chunks) : null;
  }

  // 清理 Module：仅处理 type === 28 (RELATES) 的模块
  function cleanModule(modBuf) {
    if (!hasModuleType28(modBuf)) {
      return null;
    }
    const fields = scanProtoFields(modBuf);
    if (!fields) {
      return null;
    }

    let changed = false;
    const chunks = [];
    for (const f of fields) {
      if (f.field === 22 && f.wireType === 2) {
        const cleaned = cleanRelates(modBuf.subarray(f.valStart, f.valEnd));
        if (cleaned) {
          changed = true;
          chunks.push(wrapField(22, cleaned));
          continue;
        }
      }
      chunks.push(modBuf.subarray(f.start, f.end));
    }
    return changed ? concatChunks(chunks) : null;
  }

  // 清理 IntroductionTab（field 2 为 repeated Module）
  function cleanIntroductionTab(introBuf) {
    const fields = scanProtoFields(introBuf);
    if (!fields) {
      return null;
    }
    let changed = false;
    const chunks = [];
    for (const f of fields) {
      if (f.field === 2 && f.wireType === 2) {
        const cleaned = cleanModule(introBuf.subarray(f.valStart, f.valEnd));
        if (cleaned) {
          changed = true;
          chunks.push(wrapField(2, cleaned));
          continue;
        }
      }
      chunks.push(introBuf.subarray(f.start, f.end));
    }
    return changed ? concatChunks(chunks) : null;
  }

  // 清理 TabModule（field 2 为 IntroductionTab）
  function cleanTabModule(tmBuf) {
    const fields = scanProtoFields(tmBuf);
    if (!fields) {
      return null;
    }
    let changed = false;
    const chunks = [];
    for (const f of fields) {
      if (f.field === 2 && f.wireType === 2) {
        const cleaned = cleanIntroductionTab(tmBuf.subarray(f.valStart, f.valEnd));
        if (cleaned) {
          changed = true;
          chunks.push(wrapField(2, cleaned));
          continue;
        }
      }
      chunks.push(tmBuf.subarray(f.start, f.end));
    }
    return changed ? concatChunks(chunks) : null;
  }

  // 清理 Tab（field 1 为 repeated TabModule）
  function cleanTab(tabBuf) {
    const fields = scanProtoFields(tabBuf);
    if (!fields) {
      return null;
    }
    let changed = false;
    const chunks = [];
    for (const f of fields) {
      if (f.field === 1 && f.wireType === 2) {
        const cleaned = cleanTabModule(tabBuf.subarray(f.valStart, f.valEnd));
        if (cleaned) {
          changed = true;
          chunks.push(wrapField(1, cleaned));
          continue;
        }
      }
      chunks.push(tabBuf.subarray(f.start, f.end));
    }
    return changed ? concatChunks(chunks) : null;
  }

  // =========================================================================
  // 主流程入口：解析 gRPC 帧 -> 解压 -> 剔除商业广告 -> 重封装未压缩 gRPC 帧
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
    const isPlayPause = /\/bilibili\.app\.viewunite\.v1\.View\/PlayPause(?:$|[/?#])/i.test(reqUrl);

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

    let modified = false;
    const topChunks = [];

    if (isPlayPause) {
      let hasPauseAd = false;
      for (const tf of topFields) {
        if (tf.field === 2 || tf.field === 3) {
          hasPauseAd = true;
          break;
        }
      }

      if (hasPauseAd) {
        for (const tf of topFields) {
          // 跳过 PlayPause 广告触发标志(1)、倒计时提示条(2)与暂停广告主体容器(3)，保留其余未知非广告字段
          if (tf.field === 1 || tf.field === 2 || tf.field === 3) {
            modified = true;
            continue;
          }
          topChunks.push(pbBytes.subarray(tf.start, tf.end));
        }
      }
    } else {
      for (const tf of topFields) {
        // 1. 直接跳过 ViewReply.cm (field 7)，消除播放器下方条幅广告与全局广告配置
        if (tf.field === 7) {
          modified = true;
          continue;
        }

        // 2. 递归剔除简介相关推荐流中的商业广告卡片
        if (tf.field === 5 && tf.wireType === 2) {
          const cleanedTab = cleanTab(pbBytes.subarray(tf.valStart, tf.valEnd));
          if (cleanedTab) {
            modified = true;
            topChunks.push(wrapField(5, cleanedTab));
            continue;
          }
        }

        topChunks.push(pbBytes.subarray(tf.start, tf.end));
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

    $done({ body: out });
  } catch (err) {
    // 任意异常兜底原样放行，确保视频播放与简介加载不受影响
    $done({});
  }
})();
