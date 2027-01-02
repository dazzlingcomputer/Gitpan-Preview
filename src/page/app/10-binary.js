/* ================= 二进制解析（无 DOM 依赖）=================
 * 图片头探测、音频内嵌封面（MP3 ID3v2.2/2.3/2.4、FLAC、M4A）、MP4 布局与关键帧索引。
 * 所有解析都通过 rd(offset, length) 按需读取，只读取必要的字节范围，绝不读取整个文件。 */
var COVER_MAX = 8 * 1024 * 1024; // 内嵌封面原图上限
function u16le(b, o) { return b[o] | (b[o + 1] << 8); }
function u32le(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
function u16be(b, o) { return (b[o] << 8) | b[o + 1]; }
function u32be(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
function u64be(b, o) { return u32be(b, o) * 4294967296 + u32be(b, o + 4); }
function synch(b, o) { return (b[o] & 127) * 2097152 + (b[o + 1] & 127) * 16384 + (b[o + 2] & 127) * 128 + (b[o + 3] & 127); }
function latin(b, s, e) { var t = ''; for (var i = s; i < e && i < b.length; i++) t += String.fromCharCode(b[i]); return t; }

/* ---------- 图片头：尺寸 + EXIF 方向（用于在解码前拒绝超大图、决定是否能在解码阶段缩放） ---------- */
function probeImage(b) {
  var n = b.length;
  if (n >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { t: 'png', w: u32be(b, 16), h: u32be(b, 20), o: 1 };
  if (n >= 10 && latin(b, 0, 3) === 'GIF') return { t: 'gif', w: u16le(b, 6), h: u16le(b, 8), o: 1 };
  if (n >= 26 && b[0] === 0x42 && b[1] === 0x4d) { var bh = u32le(b, 22) | 0; return { t: 'bmp', w: u32le(b, 18), h: Math.abs(bh), o: 1 }; }
  if (n >= 30 && latin(b, 0, 4) === 'RIFF' && latin(b, 8, 12) === 'WEBP') {
    var ck = latin(b, 12, 16);
    if (ck === 'VP8X') return { t: 'webp', w: (b[24] | (b[25] << 8) | (b[26] << 16)) + 1, h: (b[27] | (b[28] << 8) | (b[29] << 16)) + 1, o: 1 };
    if (ck === 'VP8 ') return { t: 'webp', w: u16le(b, 26) & 0x3fff, h: u16le(b, 28) & 0x3fff, o: 1 };
    if (ck === 'VP8L') { var v = u32le(b, 21); return { t: 'webp', w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1, o: 1 }; }
    return null;
  }
  if (n >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    var i = 2, o = 1;
    while (i + 4 < n) {
      if (b[i] !== 0xff) { i++; continue; }
      var m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      var len = u16be(b, i + 2);
      if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        if (i + 9 > n) break;
        return { t: 'jpeg', w: u16be(b, i + 7), h: u16be(b, i + 5), o: o };
      }
      if (m === 0xe1 && latin(b, i + 4, i + 10) === 'Exif\0\0') o = exifOrient(b, i + 10, Math.min(n, i + 2 + len)) || o;
      if (m === 0xda) break; // 扫描数据开始，之后不会再有 SOF
      i += 2 + len;
    }
    return { t: 'jpeg', w: 0, h: 0, o: o };
  }
  return null;
}
function exifOrient(b, t, end) {
  if (t + 8 > end) return 0;
  var le = b[t] === 0x49; // 'II' 小端，'MM' 大端
  var r16 = function (p) { return le ? u16le(b, p) : u16be(b, p); }, r32 = function (p) { return le ? u32le(b, p) : u32be(b, p); };
  var ifd = t + r32(t + 4);
  if (ifd + 2 > end) return 0;
  var cnt = r16(ifd);
  for (var k = 0; k < cnt && ifd + 2 + k * 12 + 12 <= end; k++) {
    var p = ifd + 2 + k * 12;
    if (r16(p) === 0x0112) { var v = r16(p + 8); return v >= 1 && v <= 8 ? v : 0; }
  }
  return 0;
}

/* ---------- 按偏移读取：本地 File 直接切片；远程文件用 Range 请求 ---------- */
/* 页面层请求追踪：每个 Range 读取都有 requestId（X-Gp-Req），可以和 Service Worker / Worker 的追踪、日志按 id 对应 */
var PG = { n: 0, reqs: [] };
function pgRid() { PG.n++; return 'pg' + (Date.now() % 1679616).toString(36) + PG.n.toString(36); }
function pgNote(rec) { PG.reqs.push(rec); if (PG.reqs.length > 60) PG.reqs.shift(); }
function pgSleep(ms, sig) {
  return new Promise(function (res) {
    var t = setTimeout(res, ms);
    if (sig) sig.addEventListener('abort', function () { clearTimeout(t); res(); }, { once: true });
  });
}
/**
 * 读取 [off, off+len) 的一部分（服务器可以返回更短的 206：这是合法的，fetchBytes 会继续读取剩余部分）。
 * 瞬时错误（网络层错误 / 5xx / 429 / 404 同步延迟）做最多 3 次的指数退避 + 随机抖动重试；其它 4xx 不重试。
 */
async function fetchPart(src, off, len, sig) {
  var last;
  for (var a = 0; a < 3; a++) {
    if (sig && sig.aborted) throw new Error('已取消');
    var rid = pgRid(), rec = { rid: rid, rg: off + '+' + len, t0: Date.now(), st: 0, n: 0, ms: 0, err: '', a: a };
    try {
      var h = { Range: 'bytes=' + off + '-' + (off + len - 1), 'X-Gp-Req': rid };
      if (src.sw) h['X-Gp-Sw'] = '1'; // 让 Service Worker 用它的分段缓存响应（与播放器共用缓存）
      var r = await fetch(src.url, { credentials: 'same-origin', headers: h, signal: sig });
      rec.st = r.status;
      var out;
      if (r.status === 416) out = new Uint8Array(0);
      else if (r.status === 206) {
        var cr = /^bytes (\d+)-/.exec(r.headers.get('Content-Range') || '');
        if (cr && parseInt(cr[1], 10) !== off) { try { await r.body.cancel(); } catch (e) {} var ce = new Error('Content-Range 与请求不一致'); ce.status = 502; throw ce; }
        out = new Uint8Array(await r.arrayBuffer());
      } else if (r.status === 200) {
        // 服务器忽略了 Range（返回 200）：只读取需要的部分，然后立即停止下载
        var rd = r.body.getReader(), skip = off, parts = [], got = 0;
        try {
          while (got < len) {
            var x = await rd.read();
            if (x.done) break;
            var v = x.value;
            if (skip > 0) { var cut = Math.min(skip, v.length); skip -= cut; v = v.subarray(cut); }
            if (!v.length) continue;
            if (v.length > len - got) v = v.subarray(0, len - got);
            parts.push(v); got += v.length;
          }
        } finally { rd.cancel().catch(function () {}); }
        out = new Uint8Array(got);
        var pp = 0; parts.forEach(function (v2) { out.set(v2, pp); pp += v2.length; });
      } else {
        try { await r.body.cancel(); } catch (e) {}
        var he = new Error('HTTP ' + r.status); he.status = r.status; throw he;
      }
      rec.n = out.length; rec.ms = Date.now() - rec.t0; pgNote(rec);
      return out;
    } catch (e) {
      rec.err = String((e && e.message) || e).slice(0, 80); rec.ms = Date.now() - rec.t0; pgNote(rec);
      if (sig && sig.aborted) throw e;
      last = e;
      var retry = !e.status || e.status >= 500 || e.status === 429 || e.status === 408 || e.status === 404; // 没有 status = 网络层错误（包括 ERR_HTTP2_PROTOCOL_ERROR）
      if (!retry || a === 2) break;
      await pgSleep(backoffMs(a), sig);
    }
  }
  throw last;
}
/** 读取恰好 len 字节（文件末尾可能更少）。服务器 / Service Worker 返回较短的 206 时继续读取剩余部分，直到读满或文件结束。 */
async function fetchBytes(src, off, len, sig) {
  if (src.file) return new Uint8Array(await src.file.slice(off, off + len).arrayBuffer());
  if (src.size > 0) len = Math.max(0, Math.min(len, src.size - off)); // 不请求文件末尾之后的数据（避免多余的 416）
  var parts = [], got = 0, guard = 0;
  while (got < len && guard++ < 64) {
    var p = await fetchPart(src, off + got, len - got, sig);
    if (!p.length) break;
    if (p.length > len - got) p = p.subarray(0, len - got);
    parts.push(p); got += p.length;
  }
  if (parts.length === 1) return parts[0];
  var out = new Uint8Array(got), pos = 0;
  parts.forEach(function (v) { out.set(v, pos); pos += v.length; });
  return out;
}
/** 带窗口的读取器：小读取合并成 256KB 对齐的窗口（与 Worker 的块缓存对齐），避免为了几个字节发一次请求 */
function bufReader(src, sig) {
  var WIN = 256 * 1024, win = null, wOff = 0, n = 0;
  var rd = async function (off, len) {
    if (len <= 0) return new Uint8Array(0);
    if (src.file) return fetchBytes(src, off, len, sig);
    if (len > WIN) { n++; return fetchBytes(src, off, len, sig); }
    if (win && off >= wOff && off + len <= wOff + win.length) return win.subarray(off - wOff, off - wOff + len);
    var a = Math.floor(off / WIN) * WIN, span = off + len > a + WIN ? 2 * WIN : WIN;
    var b = await fetchBytes(src, a, span, sig);
    n++;
    win = b; wOff = a;
    return b.subarray(off - a, Math.min(b.length, off - a + len));
  };
  rd.count = function () { return n; };
  return rd;
}

/* ---------- MP3：ID3v2 的 APIC（v2.2 为 PIC）帧 ---------- */
function parseApic(f, v22) {
  var enc = f[0], i = 1, type;
  if (v22) i += 3; else { while (i < f.length && f[i] !== 0) i++; i++; } // MIME / 图片格式
  type = f[i]; i++;
  if (enc === 1 || enc === 2) { while (i + 1 < f.length && !(f[i] === 0 && f[i + 1] === 0)) i += 2; i += 2; } // UTF-16 描述，以 00 00 结束
  else { while (i < f.length && f[i] !== 0) i++; i++; }
  if (i >= f.length) return null;
  return { type: type, data: f.subarray(i) };
}
function deUnsync(d) { // 还原“同步安全”转换：FF 00 → FF
  var o = [], k;
  for (k = 0; k < d.length; k++) { o.push(d[k]); if (d[k] === 0xff && d[k + 1] === 0) k++; }
  return Uint8Array.from(o);
}
/** 只读取标签头，然后逐帧跳读帧头；只有 APIC 帧才读取内容。遇到异常标签返回 null（不抛错）。 */
async function id3Cover(rd) {
  try {
    var h = await rd(0, 10);
    if (h.length < 10 || latin(h, 0, 3) !== 'ID3') return null;
    var ver = h[3], flags = h[5], size = synch(h, 6);
    if (ver < 2 || ver > 4 || size < 10) return null;
    var whole = null;
    if (flags & 0x80) { // 全局“同步安全”：必须先整体还原，再解析帧
      if (size > COVER_MAX + 64 * 1024) return null;
      whole = deUnsync(await rd(10, size));
    }
    var idLen = ver === 2 ? 3 : 4, hdLen = ver === 2 ? 6 : 10, end = whole ? whole.length : size;
    var rdt = whole ? async function (o, n) { return whole.subarray(o, o + n); } : function (o, n) { return rd(10 + o, n); };
    var p = 0;
    if (flags & 0x40) { // 扩展头
      var eh = await rdt(0, 4);
      p = ver === 4 ? synch(eh, 0) : u32be(eh, 0) + 4;
    }
    var best = null;
    for (var n = 0; n < 512 && p + hdLen <= end; n++) {
      var fh = await rdt(p, hdLen);
      if (fh.length < hdLen || fh[0] === 0) break; // 填充
      var id = latin(fh, 0, idLen), fs, fl = 0;
      if (ver === 2) fs = (fh[3] << 16) | (fh[4] << 8) | fh[5];
      else { fs = ver === 4 ? synch(fh, 4) : u32be(fh, 4); fl = (fh[8] << 8) | fh[9]; }
      if (fs <= 0 || p + hdLen + fs > end) break;
      if ((id === 'APIC' || id === 'PIC') && fs <= COVER_MAX) {
        var skipFrame = false, extra = 0, unsync = false;
        if (ver === 3) { if (fl & 0x00c0) skipFrame = true; else if (fl & 0x0020) extra = 1; } // 压缩 / 加密：无法读取；分组标识 1 字节
        if (ver === 4) { if (fl & 0x000c) skipFrame = true; if (fl & 0x0040) extra += 1; if (fl & 0x0001) extra += 4; if (fl & 0x0002) unsync = true; }
        if (!skipFrame) {
          var body = await rdt(p + hdLen, fs);
          if (unsync) body = deUnsync(body);
          var pic = parseApic(body.subarray(extra), ver === 2);
          if (pic && pic.data.length > 16 && (!best || (pic.type === 3 && best.type !== 3))) best = { type: pic.type, data: pic.data.slice() };
          if (best && best.type === 3) break;
        }
      }
      p += hdLen + fs;
    }
    return best ? best.data : null;
  } catch (e) { return null; }
}

/* ---------- FLAC：METADATA_BLOCK_PICTURE（块类型 6） ---------- */
async function flacCover(rd) {
  try {
    var off = 0, h = await rd(0, 10);
    if (h.length >= 10 && latin(h, 0, 3) === 'ID3') off = 10 + synch(h, 6); // 文件开头有 ID3 标签
    var m = await rd(off, 4);
    if (m.length < 4 || latin(m, 0, 4) !== 'fLaC') return null;
    off += 4;
    var best = null;
    for (var n = 0; n < 128; n++) {
      var b = await rd(off, 4);
      if (b.length < 4) break;
      var type = b[0] & 0x7f, last = b[0] & 0x80, len = (b[1] << 16) | (b[2] << 8) | b[3];
      if (type === 6 && len > 32 && len <= COVER_MAX + 4096) {
        var d = await rd(off + 4, len), pt = u32be(d, 0), p = 8 + u32be(d, 4);
        p += 4 + u32be(d, p); // 描述
        p += 16; // 宽、高、色深、颜色数
        var dl = u32be(d, p); p += 4;
        if (dl > 16 && dl <= COVER_MAX && p + dl <= d.length && (!best || pt === 3)) best = { pt: pt, data: d.slice(p, p + dl) };
        if (best && best.pt === 3) break;
      }
      if (last) break;
      off += 4 + len; // 非图片块：直接跳过，不读取内容
    }
    return best ? best.data : null;
  } catch (e) { return null; }
}

/* ---------- MP4 / M4A：容器索引（只读取盒子头，跳过 mdat） ---------- */
async function boxAt(rd, off, end) {
  if (off + 8 > end) return null;
  var h = await rd(off, 16);
  if (h.length < 8) return null;
  var sz = u32be(h, 0), hd = 8, type = latin(h, 4, 8);
  if (sz === 1) { if (h.length < 16) return null; sz = u64be(h, 8); hd = 16; }
  else if (sz === 0) sz = end - off;
  if (sz < hd || off + sz > end) { if (off + sz > end && sz >= hd) sz = end - off; else return null; }
  return { off: off, size: sz, hd: hd, type: type };
}
/** 沿着 path（例如 ['moov','udta','meta','ilst','covr','data']）逐层向下找盒子，每一层只读取盒子头 */
async function mp4Find(rd, off, end, path) {
  for (var n = 0; n < 256; n++) {
    var b = await boxAt(rd, off, end);
    if (!b) return null;
    if (b.type === path[0]) {
      if (path.length === 1) return b;
      var cs = b.off + b.hd;
      if (b.type === 'meta') { // meta 通常是 full box（4 字节版本 / 标志，其后第一个子盒 hdlr 的类型字段在 +8）；QuickTime 风格的没有（hdlr 在 +4）
        var pk = await rd(cs, 12);
        if (pk.length >= 12 && latin(pk, 8, 12) === 'hdlr') cs += 4;
      }
      return mp4Find(rd, cs, b.off + b.size, path.slice(1));
    }
    off += b.size;
  }
  return null;
}
async function m4aCover(rd, size) {
  try {
    var d = await mp4Find(rd, 0, size, ['moov', 'udta', 'meta', 'ilst', 'covr', 'data']); // moov 在文件末尾时也只读盒子头
    if (!d) return null;
    var len = d.size - d.hd - 8;
    if (len < 16 || len > COVER_MAX) return null;
    return (await rd(d.off + d.hd + 8, len)).slice();
  } catch (e) { return null; }
}
/** 顶层盒子布局：moov 与 mdat 的先后决定是否为 “Fast Start” */
async function mp4Layout(rd, size) {
  var off = 0, lay = { brand: '', moov: null, mdat: null, boxes: 0, fastStart: false };
  for (var n = 0; n < 64; n++) {
    var b = await boxAt(rd, off, size);
    if (!b) break;
    lay.boxes++;
    if (b.type === 'ftyp') lay.brand = latin(await rd(b.off + b.hd, 4), 0, 4);
    if (b.type === 'moov' && !lay.moov) lay.moov = { off: b.off, size: b.size };
    if (b.type === 'mdat' && !lay.mdat) lay.mdat = { off: b.off, size: b.size };
    if (lay.moov && lay.mdat) break;
    off += b.size;
  }
  lay.fastStart = !!(lay.moov && (!lay.mdat || lay.moov.off < lay.mdat.off));
  return lay;
}
function coverMime(raw) {
  return raw[0] === 0x89 ? 'image/png' : (raw[0] === 0x47 ? 'image/gif' : (raw[0] === 0x52 ? 'image/webp' : (raw[0] === 0x42 ? 'image/bmp' : 'image/jpeg')));
}
async function audioCover(rd, size, ext) {
  var head = await rd(0, 12), raw = null;
  var k = latin(head, 0, 3) === 'ID3' ? 'id3' : (latin(head, 0, 4) === 'fLaC' ? 'flac' : (latin(head, 4, 8) === 'ftyp' ? 'mp4' : ''));
  if (!k) k = ext === 'mp3' ? 'id3' : (ext === 'flac' ? 'flac' : (ext === 'm4a' || ext === 'm4b' ? 'mp4' : ''));
  if (k === 'id3') {
    raw = await id3Cover(rd);
    if (!raw && ext === 'flac') raw = await flacCover(rd); // FLAC 文件前面带 ID3
  } else if (k === 'flac') raw = await flacCover(rd);
  else if (k === 'mp4') raw = await m4aCover(rd, size);
  return raw;
}

/* ---------- MP4 / MOV：moov 解析 → 时长 / 分辨率 / 编码 / 帧率 / 关键帧（时间 + 文件内真实字节偏移） ---------- */
var MOOV_MAX = 16 * 1024 * 1024; // moov 超过它就不解析（限制内存和 CPU；播放本身不受影响）
var SAMPLES_MAX = 4000000;
function kids(b, s, e) {
  var out = [], p = s;
  while (p + 8 <= e && out.length < 4096) {
    var sz = u32be(b, p), hd = 8, t = latin(b, p + 4, p + 8);
    if (sz === 1) { if (p + 16 > e) break; sz = u64be(b, p + 8); hd = 16; } else if (sz === 0) sz = e - p;
    if (sz < hd || p + sz > e) break;
    out.push({ t: t, s: p + hd, e: p + sz });
    p += sz;
  }
  return out;
}
function kid(b, box, t) { var a = kids(b, box.s, box.e); for (var i = 0; i < a.length; i++) if (a[i].t === t) return a[i]; return null; }
function hex2(n) { return ('0' + (n & 255).toString(16)).slice(-2); }
function pad2(n) { return ('0' + n).slice(-2); }
/** 视频样本条目的编码家族：h264 / hevc / av1 / vp9 / vp8 / mpeg4 / prores / encrypted / unknown */
function codecFamily(fc) {
  if (/^avc[1-4]$/.test(fc)) return 'h264';
  if (/^(hvc1|hev1|dvh1|dvhe)$/.test(fc)) return 'hevc';
  if (fc === 'av01') return 'av1';
  if (fc === 'vp09') return 'vp9';
  if (fc === 'vp08') return 'vp8';
  if (/^(mp4v|s263)$/.test(fc)) return 'mpeg4';
  if (/^ap(ch|cn|cs|co|4h|4x)$/.test(fc)) return 'prores';
  if (fc === 'encv' || fc === 'enca') return 'encrypted';
  return 'unknown';
}
/** hvcC → RFC 6381 编码串，例如 hvc1.1.6.L93.B0（Main）/ hvc1.2.4.L120.B0（Main 10） */
function hevcCodec(fc, b, c) {
  var o = c.s;
  if (o + 13 > c.e) return { codec: fc, bitDepth: 8 };
  var sp = b[o + 1] >> 6, tier = (b[o + 1] >> 5) & 1, idc = b[o + 1] & 31, compat = u32be(b, o + 2), rev = 0, i;
  for (i = 0; i < 32; i++) if ((compat >>> i) & 1) rev |= 1 << (31 - i);
  rev = rev >>> 0;
  var cons = []; for (i = 0; i < 6; i++) cons.push(b[o + 6 + i]);
  while (cons.length && cons[cons.length - 1] === 0) cons.pop();
  var s = fc + '.' + ['', 'A', 'B', 'C'][sp] + idc + '.' + rev.toString(16).toUpperCase() + '.' + (tier ? 'H' : 'L') + b[o + 12];
  cons.forEach(function (x) { s += '.' + hex2(x).toUpperCase(); });
  return { codec: s, bitDepth: o + 18 < c.e ? (b[o + 17] & 7) + 8 : 8, profile: idc };
}
function colorInfo(b, ents) { // colr(nclx) → 传输特性：16 = PQ（HDR10）/ 18 = HLG
  for (var i = 0; i < ents.length; i++) {
    if (ents[i].t === 'colr' && ents[i].e - ents[i].s >= 10 && latin(b, ents[i].s, ents[i].s + 4) === 'nclx') {
      var tr = u16be(b, ents[i].s + 6);
      return tr === 16 ? 'PQ' : (tr === 18 ? 'HLG' : '');
    }
  }
  return '';
}
function esdsAot(b, c) { // esds → mp4a.40.<audioObjectType>；解析失败时按 AAC-LC
  try {
    var p = c.s + 4;
    if (b[p] === 3) { p++; while (b[p] & 0x80) p++; p++; p += 2; var fl = b[p]; p++; if (fl & 0x80) p += 2; if (fl & 0x40) p += 1 + b[p]; if (fl & 0x20) p += 2; }
    if (b[p] === 4) {
      p++; while (b[p] & 0x80) p++; p++;
      var oti = b[p]; p += 13;
      if (oti === 0x6b || oti === 0x69) return 'mp3';
      if (b[p] === 5) { p++; while (b[p] & 0x80) p++; p++; var aot = b[p] >> 3; if (aot === 31) aot = 32 + (((b[p] & 7) << 3) | (b[p + 1] >> 5)); return 'mp4a.40.' + aot; }
      return 'mp4a.' + hex2(oti).toUpperCase();
    }
  } catch (e) {}
  return 'mp4a.40.2';
}
/** 解析一条 trak：类型 / 样本条目 / RFC6381 编码串 / 位深 / HDR / 声道 */
function parseTrack(b, trak) {
  var md = kid(b, trak, 'mdia'), hd = md && kid(b, md, 'hdlr');
  var h = hd ? latin(b, hd.s + 8, hd.s + 12) : '';
  var t = { kind: h === 'vide' ? 'video' : (h === 'soun' ? 'audio' : (h || 'other')), fourcc: '', family: '', codec: '', bitDepth: 8, hdr: '', w: 0, h: 0, ch: 0, rate: 0, dv: false, trak: trak, mdia: md, stbl: null };
  var minf = md && kid(b, md, 'minf'), stbl = minf && kid(b, minf, 'stbl');
  t.stbl = stbl;
  var stsd = stbl && kid(b, stbl, 'stsd');
  if (!stsd || stsd.s + 16 > stsd.e) return t;
  var es = stsd.s + 8, esz = u32be(b, es);
  if (esz < 8 || es + esz > stsd.e) return t;
  t.fourcc = latin(b, es + 4, es + 8);
  var cs, cfg;
  if (t.kind === 'video') {
    t.family = codecFamily(t.fourcc); t.codec = t.fourcc;
    t.w = u16be(b, es + 8 + 24); t.h = u16be(b, es + 8 + 26);
    cs = es + 8 + 78;
    var ch = kids(b, cs, es + esz);
    t.hdr = colorInfo(b, ch);
    t.dv = /^dv/.test(t.fourcc) || ch.some(function (x) { return x.t === 'dvcC' || x.t === 'dvvC'; });
    if (t.family === 'h264' && (cfg = ch.filter(function (x) { return x.t === 'avcC'; })[0]) && cfg.s + 4 <= cfg.e) {
      t.codec = t.fourcc + '.' + hex2(b[cfg.s + 1]) + hex2(b[cfg.s + 2]) + hex2(b[cfg.s + 3]);
      t.profile = b[cfg.s + 1];
    } else if (t.family === 'hevc' && (cfg = ch.filter(function (x) { return x.t === 'hvcC'; })[0])) {
      var hv = hevcCodec(t.fourcc === 'dvh1' || t.fourcc === 'dvhe' ? 'hvc1' : t.fourcc, b, cfg);
      t.codec = hv.codec; t.bitDepth = hv.bitDepth; t.profile = hv.profile;
    } else if (t.family === 'av1' && (cfg = ch.filter(function (x) { return x.t === 'av1C'; })[0]) && cfg.s + 4 <= cfg.e) {
      var pr = b[cfg.s + 1] >> 5, lv = b[cfg.s + 1] & 31, tr2 = b[cfg.s + 2] >> 7, hb = (b[cfg.s + 2] >> 6) & 1, tw = (b[cfg.s + 2] >> 5) & 1;
      t.bitDepth = tw ? 12 : (hb ? 10 : 8);
      t.codec = 'av01.' + pr + '.' + pad2(lv) + (tr2 ? 'H' : 'M') + '.' + pad2(t.bitDepth); t.profile = pr;
    } else if (t.family === 'vp9' && (cfg = ch.filter(function (x) { return x.t === 'vpcC'; })[0]) && cfg.s + 8 <= cfg.e) {
      t.bitDepth = b[cfg.s + 6] >> 4;
      t.codec = 'vp09.' + pad2(b[cfg.s + 4]) + '.' + pad2(b[cfg.s + 5]) + '.' + pad2(t.bitDepth || 8); t.profile = b[cfg.s + 4];
      if (cfg.s + 10 <= cfg.e && !t.hdr) { var vt = b[cfg.s + 9]; t.hdr = vt === 16 ? 'PQ' : (vt === 18 ? 'HLG' : ''); }
    } else if (t.family === 'vp8') t.codec = 'vp8';
    if (t.hdr || t.dv) t.dynamic = t.dv ? 'DolbyVision' : t.hdr;
  } else if (t.kind === 'audio') {
    t.ch = u16be(b, es + 8 + 16); t.rate = u32be(b, es + 8 + 24) >>> 16;
    var fc = t.fourcc, v = u16be(b, es + 8 + 8); // 声音样本条目版本：1 / 2 的头更长
    cs = es + 8 + 28 + (v === 1 ? 16 : (v === 2 ? 36 : 0));
    var ac = kids(b, cs, es + esz);
    t.family = fc === 'mp4a' ? 'aac' : (fc === 'Opus' ? 'opus' : (fc === 'fLaC' ? 'flac' : (fc === 'ac-3' ? 'ac3' : (fc === 'ec-3' ? 'eac3' : (fc === 'alac' ? 'alac' : (fc === 'enca' ? 'encrypted' : 'unknown'))))));
    t.codec = fc === 'mp4a' ? ((cfg = ac.filter(function (x) { return x.t === 'esds'; })[0]) ? esdsAot(b, cfg) : 'mp4a.40.2') : ({ Opus: 'opus', fLaC: 'flac', 'ac-3': 'ac-3', 'ec-3': 'ec-3', alac: 'alac' }[fc] || fc);
  }
  return t;
}
/**
 * 关键帧偏移来自 stss（同步样本）+ stsc/stco(co64)/stsz（样本 → 块 → 文件偏移），时间来自 stts + ctts + elst。
 * 不做任何线性估算；片段化 MP4（moof）没有 stbl 样本表，返回 frag: true。
 * 样本表不完整 / 被截断 / 前后不一致 / 偏移超出文件时一律放弃关键帧索引（res.err 说明原因），绝不给出错误的定位。
 * moov 位于文件尾部也一样：mp4Layout 只读各层盒子头就能找到它，随后只读取 moov 本身。
 */
async function mp4Index(rd, size) {
  var lay = await mp4Layout(rd, size), res = { layout: lay, dur: 0, w: 0, h: 0, codec: '', fps: 0, kf: [], frag: false, tracks: [], video: null, audio: null, err: '' };
  if (!lay.moov) { res.err = '没有 moov'; return res; }
  if (lay.moov.size > MOOV_MAX) { res.err = 'moov 过大（' + Math.round(lay.moov.size / 1048576) + 'MB），已跳过索引'; return res; }
  var b = await rd(lay.moov.off, lay.moov.size);
  if (b.length < lay.moov.size) { res.err = 'moov 读取不完整（' + b.length + '/' + lay.moov.size + '）'; return res; }
  var moov = { s: 8, e: b.length };
  if (u32be(b, 0) === 1) moov.s = 16;
  var mvhd = kid(b, moov, 'mvhd'), mts = 1000;
  if (mvhd) { var v1 = b[mvhd.s] === 1; mts = u32be(b, mvhd.s + (v1 ? 20 : 12)) || 1000; res.dur = (v1 ? u64be(b, mvhd.s + 24) : u32be(b, mvhd.s + 16)) / mts; }
  if (kid(b, moov, 'mvex')) res.frag = true;
  var traks = kids(b, moov.s, moov.e).filter(function (x) { return x.t === 'trak'; }), tr = null;
  traks.slice(0, 32).forEach(function (x) {
    var t = parseTrack(b, x);
    res.tracks.push({ kind: t.kind, fourcc: t.fourcc, family: t.family, codec: t.codec, bitDepth: t.bitDepth, hdr: t.dynamic || '', w: t.w, h: t.h, ch: t.ch, rate: t.rate });
    if (t.kind === 'video' && !tr && t.fourcc) { tr = t; res.video = res.tracks[res.tracks.length - 1]; }
    if (t.kind === 'audio' && !res.audio) res.audio = res.tracks[res.tracks.length - 1];
  });
  if (!tr) { res.err = '没有视频轨'; return res; }
  res.codec = tr.codec;
  var tk = kid(b, tr.trak, 'tkhd');
  if (tk) { res.w = u32be(b, tk.e - 8) / 65536; res.h = u32be(b, tk.e - 4) / 65536; }
  if (!res.w) { res.w = tr.w; res.h = tr.h; }
  var mdhd = kid(b, tr.mdia, 'mdhd'), ts = 1000, mdur = 0;
  if (mdhd) { var m1 = b[mdhd.s] === 1; ts = u32be(b, mdhd.s + (m1 ? 20 : 12)) || 1000; mdur = m1 ? u64be(b, mdhd.s + 24) : u32be(b, mdhd.s + 16); }
  var stbl = tr.stbl;
  if (!stbl) { res.err = '没有样本表'; return res; }
  var stts = kid(b, stbl, 'stts'), stss = kid(b, stbl, 'stss'), ctts = kid(b, stbl, 'ctts'), stsz = kid(b, stbl, 'stsz'), stsc = kid(b, stbl, 'stsc');
  var stco = kid(b, stbl, 'stco'), co64 = kid(b, stbl, 'co64');
  if (!stts || !stsz || !stsc || !(stco || co64)) { res.err = res.frag ? '' : '样本表不完整'; return res; }
  var nSamples = u32be(b, stsz.s + 8), uniform = u32be(b, stsz.s + 4);
  if (nSamples > SAMPLES_MAX) { res.err = '样本过多'; return res; }
  if (mdur > 0 && nSamples) res.fps = +(nSamples / (mdur / ts)).toFixed(3);
  // 完整性：每张表声明的条目数必须能装进盒子里（被截断的 moov / 损坏的文件在这里被拒绝，而不是读出越界的垃圾数）
  var tc = u32be(b, stts.s + 4), cc = ctts ? u32be(b, ctts.s + 4) : 0, scc = u32be(b, stsc.s + 4), sc = stss ? u32be(b, stss.s + 4) : 0;
  var cot = co64 || stco, nChunks = u32be(b, cot.s + 4), osz = co64 ? 8 : 4;
  if (stsz.s + 12 + (uniform ? 0 : nSamples * 4) > stsz.e || stts.s + 8 + tc * 8 > stts.e || stsc.s + 8 + scc * 12 > stsc.e || cot.s + 8 + nChunks * osz > cot.e ||
      (ctts && ctts.s + 8 + cc * 8 > ctts.e) || (stss && stss.s + 8 + sc * 4 > stss.e)) { res.err = '样本表被截断或损坏'; return res; }
  var syncs = [], z;
  if (stss) { for (var q = 0; q < sc; q++) syncs.push(u32be(b, stss.s + 8 + q * 4)); }
  else for (z = 1; z <= nSamples; z++) syncs.push(z); // 没有 stss：每一帧都是关键帧
  if (syncs.length > 200000) { res.err = '样本过多'; return res; }
  for (z = 0; z < syncs.length; z++) if (syncs[z] < 1 || syncs[z] > nSamples || (z && syncs[z] <= syncs[z - 1])) { res.err = '同步样本表不一致'; return res; }
  // 1) 时间：stts（DTS）+ ctts（PTS 偏移；版本 0 为无符号，版本 1 为有符号）。同步样本号是递增的，所以两个游标只需向前走一遍
  var sttsE = [], ctE = [], e1, sumS = 0, cv = ctts ? b[ctts.s] : 0;
  for (e1 = 0; e1 < tc; e1++) { sttsE.push([u32be(b, stts.s + 8 + e1 * 8), u32be(b, stts.s + 12 + e1 * 8)]); sumS += sttsE[e1][0]; }
  if (sumS !== nSamples) { res.err = '时间表与样本数不一致'; return res; }
  for (e1 = 0; e1 < cc; e1++) { var co = u32be(b, ctts.s + 12 + e1 * 8); ctE.push([u32be(b, ctts.s + 8 + e1 * 8), cv === 0 ? co : (co | 0)]); }
  var si = 0, sStart = 1, sAcc = 0, ci = 0, cStart = 1, times = new Array(syncs.length);
  for (var k = 0; k < syncs.length; k++) {
    var no = syncs[k];
    while (si < sttsE.length && no >= sStart + sttsE[si][0]) { sAcc += sttsE[si][0] * sttsE[si][1]; sStart += sttsE[si][0]; si++; }
    var dts = si < sttsE.length ? sAcc + (no - sStart) * sttsE[si][1] : sAcc;
    while (ci < ctE.length && no >= cStart + ctE[ci][0]) { cStart += ctE[ci][0]; ci++; }
    times[k] = dts + (ci < ctE.length ? ctE[ci][1] : 0);
  }
  // 2) 编辑列表：把媒体时间换算为呈现时间（只处理最常见的“起始偏移 / 空编辑”）
  var delay = 0, shift = 0, edts = kid(b, tr.trak, 'edts'), elst = edts && kid(b, edts, 'elst');
  if (elst && elst.s + 8 <= elst.e) {
    var ev = b[elst.s], ec = u32be(b, elst.s + 4), pos = elst.s + 8, mt0 = null;
    for (var x = 0; x < Math.min(ec, 2) && pos + (ev === 1 ? 20 : 12) <= elst.e; x++) {
      var segd, mtm;
      if (ev === 1) { segd = u64be(b, pos); mtm = (u32be(b, pos + 8) === 0xffffffff && u32be(b, pos + 12) === 0xffffffff) ? -1 : u64be(b, pos + 8); pos += 20; }
      else { segd = u32be(b, pos); mtm = u32be(b, pos + 4) | 0; pos += 12; }
      if (mtm === -1) delay += segd / mts; else { mt0 = mtm; break; }
    }
    if (mt0 != null) shift = mt0;
  }
  // 3) 字节偏移：stsc / stco(co64) / stsz。64 位偏移用 Number 精确表示到 2^53（足够 8PB）
  var cOffs = function (i2) { return co64 ? u64be(b, co64.s + 8 + i2 * 8) : u32be(b, stco.s + 8 + i2 * 4); };
  var runs = []; for (var r1 = 0; r1 < scc; r1++) {
    runs.push([u32be(b, stsc.s + 8 + r1 * 12), u32be(b, stsc.s + 12 + r1 * 12)]);
    if (runs[r1][0] < 1 || runs[r1][1] < 1 || (r1 === 0 ? runs[0][0] !== 1 : runs[r1][0] <= runs[r1 - 1][0])) { res.err = '块映射表不一致'; return res; }
  }
  if (!runs.length || !nChunks) { res.err = '块映射表为空'; return res; }
  var per = 0; for (var c0 = 1, rr = 0; c0 <= nChunks; c0++) { while (rr + 1 < runs.length && runs[rr + 1][0] <= c0) rr++; per += runs[rr][1]; }
  if (per !== nSamples) { res.err = '块映射与样本数不一致'; return res; }
  var sizeOf = function (n) { return uniform || u32be(b, stsz.s + 8 + n * 4); }; // 样本号从 1 开始：第 n 个样本在 stsz.s + 12 + (n - 1) * 4
  var kf = [], chunk = 1, first = 1, ri = 0;
  for (var j = 0; j < syncs.length; j++) {
    var s = syncs[j];
    for (;;) { // 找到包含样本 s 的块
      while (ri + 1 < runs.length && runs[ri + 1][0] <= chunk) ri++;
      var spc = runs[ri][1];
      if (s < first + spc || chunk >= nChunks) break;
      first += spc; chunk++;
    }
    var off2 = cOffs(chunk - 1);
    for (var n2 = first; n2 < s; n2++) off2 += sizeOf(n2);
    if (!(off2 >= 0 && off2 < size)) { res.err = '关键帧偏移超出文件范围（文件被截断？）'; res.kf = []; return res; }
    var t = Math.max(0, (times[j] - shift) / ts + delay);
    kf.push([+t.toFixed(3), off2]);
  }
  kf.sort(function (p, q2) { return p[0] - q2[0]; });
  res.kf = kf;
  return res;
}

