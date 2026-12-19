// 百度贴吧首页推荐流 (/c/f/excellent/personalized) Protobuf 去广告脚本
// 适配 Shadowrocket http-response（必须开启 binary-body-mode=1 与 requires-body=1）
// 实测结构：顶层 field 2 为 data 消息体，data.field 9 为内嵌推广卡片（如「精选热推」），
// data.field 2 为正常帖子列表。本脚本仅无损剔除 data.field 9，保留其余全部字段原字节。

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
      if (wireType === 0) {
        const vRes = readVarint(buf, pos);
        if (!vRes) {
          return null;
        }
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

  const body = toUint8Array(typeof $response !== "undefined" ? $response.body : null);
  if (!body || body.length === 0) {
    $done({});
    return;
  }

  try {
    const topFields = scanProtoFields(body);
    if (!topFields) {
      $done({});
      return;
    }

    let modified = false;
    const topChunks = [];

    for (const tf of topFields) {
      if (tf.field === 2 && tf.wireType === 2) {
        const dataBuf = body.subarray(tf.valStart, tf.valEnd);
        const subFields = scanProtoFields(dataBuf);
        if (!subFields) {
          $done({});
          return;
        }

        let hasAdField = false;
        for (let i = 0; i < subFields.length; i++) {
          if (subFields[i].field === 9) {
            hasAdField = true;
            break;
          }
        }

        if (hasAdField) {
          const keptSubChunks = [];
          for (const sf of subFields) {
            // data.field 9 为推荐流内嵌广告卡片，直接剔除；其余全部原字节保留
            if (sf.field !== 9) {
              keptSubChunks.push(dataBuf.subarray(sf.start, sf.end));
            }
          }
          modified = true;
          const newData = concatChunks(keptSubChunks);
          const tagAndLen = encodeVarint((2 << 3) | 2);
          const lenBytes = encodeVarint(newData.length);
          topChunks.push(tagAndLen, lenBytes, newData);
        } else {
          topChunks.push(body.subarray(tf.start, tf.end));
        }
      } else {
        topChunks.push(body.subarray(tf.start, tf.end));
      }
    }

    if (!modified) {
      $done({});
      return;
    }

    const finalBody = concatChunks(topChunks);
    $done({ body: finalBody });
  } catch (err) {
    // 任意异常兜底放行原始响应，保证正常看帖不受影响
    $done({});
  }
})();
