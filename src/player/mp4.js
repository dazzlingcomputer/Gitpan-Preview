/* ============================================================================
 * MP4 Demuxer（ftyp / moov / mvhd / trak / tkhd / mdia / minf / stbl / stsd / stts / stsc / stsz / stco / co64 / stss / ctts / elst / hvcC / avcC / esds）
 *
 * 元数据读取策略（解决“moov 在文件末尾时初始化慢”）：
 *   1. 文件大小已知 → 文件头（HEAD）与文件尾（TAIL）两个窗口并行读取，只有一次往返；
 *   2. 在这两个窗口里沿顶层盒子（只读盒子头）定位 moov：moov 在开头 → 直接得到；在末尾 → 多数情况下已经在尾部窗口里；
 *   3. moov 比窗口大 → 按 moov 的精确范围读取；缓存按 256KB 块对齐，已经下载的窗口不会重复下载；
 *   4. 不会顺序读取整个文件；找不到 moov / 盒子损坏 / 分片 MP4 都给出明确错误，而不是无限等待。
 * 样本表展开为类型化数组（偏移 Float64 → 支持 > 4GB 的 co64 文件）。
 * ========================================================================== */
import { PRIO } from './loader.js';

const HEAD = 192 * 1024, TAIL = 1536 * 1024, MOOV_MAX = 192 * 1024 * 1024;
const td = new TextDecoder('latin1');
export class Mp4Error extends Error { constructor(msg, code) { super(msg); this.code = code || 'mp4'; } }
const fourcc = (b, o) => td.decode(b.subarray(o, o + 4));
const dvOf = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const u64 = (d, o) => d.getUint32(o) * 4294967296 + d.getUint32(o + 4);

/** 读一个盒子头：返回 { type, size, hdr }；size=0 表示“到文件末尾”，size=1 使用 64 位长度 */
export function boxHeader(b, o, fileEnd) {
  if (o + 8 > b.length) return null;
  const d = dvOf(b);
  let size = d.getUint32(o), hdr = 8;
  const type = fourcc(b, o + 4);
  if (size === 1) { if (o + 16 > b.length) return null; size = u64(d, o + 8); hdr = 16; }
  else if (size === 0) size = fileEnd - o;
  return { type, size, hdr };
}
function* kids(b, s, e) {
  let o = s;
  while (o + 8 <= e) {
    const h = boxHeader(b, o, e);
    if (!h || h.size < h.hdr || o + h.size > e) { if (h && h.size >= h.hdr) yield { type: h.type, s: o + h.hdr, e: e, o, trunc: true }; return; }
    yield { type: h.type, s: o + h.hdr, e: o + h.size, o };
    o += h.size;
  }
}
const find = (b, s, e, t) => { for (const k of kids(b, s, e)) if (k.type === t) return k; return null; };

export async function openMp4(loader, size, opt = {}) {
  const T = { t0: performance.now() };
  const gen = opt.gen;
  if (!(size > 16)) throw new Mp4Error('文件为空或太小，不是有效的 MP4', 'not-mp4');
  const hl = Math.min(size, HEAD), tl = size > HEAD ? Math.min(size - HEAD, TAIL) : 0;
  // 头尾并行读取
  const [head, tail] = await Promise.all([
    loader.read(0, hl - 1, { prio: PRIO.META, cls: 2, gen }),
    tl ? loader.read(size - tl, size - 1, { prio: PRIO.META, cls: 2, gen }) : null,
  ]);
  T.windows = performance.now() - T.t0;
  const f0 = boxHeader(head, 0, size);
  if (!f0 || (f0.type !== 'ftyp' && f0.type !== 'moov' && f0.type !== 'mdat' && f0.type !== 'free' && f0.type !== 'wide' && f0.type !== 'skip')) throw new Mp4Error('不是 MP4 / MOV 文件（文件头不是 ftyp）', 'not-mp4');
  let ftyp = null;
  const hdrAt = async (o) => { // 取偏移 o 处的盒子头：优先用已读窗口，其次精确读 16 字节所在的块
    if (o + 16 <= head.length) return boxHeader(head, o, size);
    if (tail && o >= size - tl && o + 16 <= size) return boxHeader(tail.subarray(o - (size - tl)), 0, size - o);
    const b = await loader.read(o, Math.min(size - 1, o + 15), { prio: PRIO.META, cls: 2, gen });
    return boxHeader(b, 0, size - o);
  };
  let off = 0, moov = null, frag = false;
  for (let hop = 0; hop < 24 && off < size - 7; hop++) {
    const h = await hdrAt(off);
    if (!h || h.size < h.hdr) throw new Mp4Error('MP4 盒子头损坏（偏移 ' + off + '）', 'corrupt');
    if (h.type === 'ftyp' && !ftyp && off + h.size <= head.length) ftyp = fourcc(head, off + 8);
    if (h.type === 'moov') { moov = { off, size: h.size }; break; }
    if (h.type === 'moof') frag = true;
    off += h.size;
  }
  if (!moov) throw new Mp4Error(frag ? '这是分片 MP4（fMP4），暂不支持用 WebCodecs 解析' : '没有找到 moov：文件可能损坏或上传不完整', frag ? 'fragmented' : 'no-moov');
  if (moov.size > MOOV_MAX || moov.off + moov.size > size) throw new Mp4Error('moov 大小异常（' + moov.size + ' 字节）：文件可能被截断', 'corrupt');
  T.locate = performance.now() - T.t0;
  // moov 数据：头 / 尾窗口里已有则直接切片，否则按精确范围读取（块缓存保证不会重复下载已经读过的部分）
  const mbuf = await loader.read(moov.off, moov.off + moov.size - 1, { prio: PRIO.META, cls: 2, gen });
  T.moovRead = performance.now() - T.t0;
  const out = parseMoov(mbuf);
  out.layout = { moovAt: moov.off < size / 2 ? 'head' : 'tail', moovOffset: moov.off, moovSize: moov.size, fileSize: size, ftyp };
  out.timing = { windowsMs: T.windows, locateMs: T.locate, moovMs: T.moovRead, parseMs: performance.now() - T.t0 - T.moovRead, totalMs: performance.now() - T.t0 };
  return out;
}

export function parseMoov(b) {
  const m = boxHeader(b, 0, b.length);
  if (!m || m.type !== 'moov') throw new Mp4Error('moov 数据无效', 'corrupt');
  const S = m.hdr, E = Math.min(b.length, m.size);
  const d = dvOf(b);
  let mvTs = 1000, mvDur = 0;
  const mvhd = find(b, S, E, 'mvhd');
  if (mvhd) { const v = b[mvhd.s]; if (v === 1) { mvTs = d.getUint32(mvhd.s + 20); mvDur = u64(d, mvhd.s + 24); } else { mvTs = d.getUint32(mvhd.s + 12); mvDur = d.getUint32(mvhd.s + 16); } }
  const tracks = [];
  for (const k of kids(b, S, E)) if (k.type === 'trak') { try { const t = parseTrak(b, d, k, mvTs); if (t) tracks.push(t); } catch (e) { if (e instanceof Mp4Error) { if (e.code === 'corrupt') throw e; } else throw e; } }
  if (!tracks.length) throw new Mp4Error('没有找到可用的音视频轨道', 'no-track');
  const video = tracks.find((t) => t.kind === 'video') || null, audio = tracks.find((t) => t.kind === 'audio') || null;
  const dur = Math.max(mvTs ? mvDur / mvTs : 0, ...tracks.map((t) => t.durationSec || 0));
  return { tracks, video, audio, duration: dur, movieTimescale: mvTs };
}

function parseTrak(b, d, trak, mvTs) {
  const t = { id: 0, kind: '', timescale: 1, durationSec: 0, width: 0, height: 0, rotation: 0, entry: null, entryType: '', config: null, configType: '', codec: '', info: {}, samples: 0 };
  const tkhd = find(b, trak.s, trak.e, 'tkhd'); if (!tkhd) return null;
  const v1 = b[tkhd.s] === 1, p = tkhd.s;
  t.id = d.getUint32(p + (v1 ? 20 : 12));
  const mo = p + (v1 ? 52 : 40);
  const a = d.getInt32(mo) / 65536, bb = d.getInt32(mo + 4) / 65536;
  t.rotation = ((Math.round(Math.atan2(bb, a) * 180 / Math.PI) % 360) + 360) % 360;
  t.width = d.getUint32(p + (v1 ? 88 : 76)) / 65536; t.height = d.getUint32(p + (v1 ? 92 : 80)) / 65536;
  const mdia = find(b, trak.s, trak.e, 'mdia'); if (!mdia) return null;
  const mdhd = find(b, mdia.s, mdia.e, 'mdhd'), hdlr = find(b, mdia.s, mdia.e, 'hdlr'), minf = find(b, mdia.s, mdia.e, 'minf');
  if (!mdhd || !hdlr || !minf) return null;
  { const v = b[mdhd.s]; if (v === 1) { t.timescale = d.getUint32(mdhd.s + 20); t.durationSec = u64(d, mdhd.s + 24) / t.timescale; } else { t.timescale = d.getUint32(mdhd.s + 12); t.durationSec = d.getUint32(mdhd.s + 16) / t.timescale; } }
  const ht = fourcc(b, hdlr.s + 8);
  t.kind = ht === 'vide' ? 'video' : ht === 'soun' ? 'audio' : '';
  if (!t.kind) return null;
  const stbl = find(b, minf.s, minf.e, 'stbl'); if (!stbl) throw new Mp4Error('轨道缺少 stbl', 'corrupt');
  const box = (n) => find(b, stbl.s, stbl.e, n);
  const stsd = box('stsd'), stts = box('stts'), stsc = box('stsc'), stsz = box('stsz') || box('stz2'), stco = box('stco'), co64 = box('co64');
  if (!stsd || !stts || !stsc || !stsz || !(stco || co64)) throw new Mp4Error('样本表不完整（缺少 stsd / stts / stsc / stsz / stco）：文件可能被截断', 'corrupt');
  parseStsd(b, d, stsd, t);
  // ---- stsz ----
  let n = d.getUint32(stsz.s + 8);
  const fixed = d.getUint32(stsz.s + 4);
  const sizes = new Uint32Array(n);
  if (stsz.type === 'stz2') throw new Mp4Error('不支持紧凑样本大小表（stz2）', 'unsupported');
  if (fixed) sizes.fill(fixed); else { if (stsz.s + 12 + n * 4 > stsz.e) throw new Mp4Error('stsz 被截断', 'corrupt'); for (let i = 0; i < n; i++) sizes[i] = d.getUint32(stsz.s + 12 + i * 4); }
  // ---- stco / co64 ----
  const cn = d.getUint32((stco || co64).s + 4), is64 = !!co64, cb = (stco || co64).s + 8;
  if (cb + cn * (is64 ? 8 : 4) > (stco || co64).e) throw new Mp4Error('chunk offset 表被截断', 'corrupt');
  const chunkOff = new Float64Array(cn);
  for (let i = 0; i < cn; i++) chunkOff[i] = is64 ? u64(d, cb + i * 8) : d.getUint32(cb + i * 4);
  // ---- stsc → 每个样本的文件偏移 ----
  const sn = d.getUint32(stsc.s + 4), sc = [];
  for (let i = 0; i < sn; i++) sc.push([d.getUint32(stsc.s + 8 + i * 12), d.getUint32(stsc.s + 12 + i * 12)]);
  const off = new Float64Array(n);
  let si = 0;
  for (let r = 0; r < sc.length; r++) {
    const first = sc[r][0] - 1, per = sc[r][1], last = r + 1 < sc.length ? sc[r + 1][0] - 1 : cn;
    for (let c = first; c < last && c < cn; c++) {
      let o = chunkOff[c];
      for (let k = 0; k < per && si < n; k++) { off[si] = o; o += sizes[si]; si++; }
    }
  }
  if (si < n) throw new Mp4Error('样本表与 chunk 表不一致（stsc 只覆盖了 ' + si + ' / ' + n + ' 个样本）', 'corrupt');
  // ---- stts → dts ----
  const dts = new Float64Array(n), tn = d.getUint32(stts.s + 4);
  let acc = 0, k2 = 0, lastDelta = 0;
  for (let i = 0; i < tn && k2 < n; i++) {
    const cnt = d.getUint32(stts.s + 8 + i * 8), dl = d.getUint32(stts.s + 12 + i * 8);
    for (let j = 0; j < cnt && k2 < n; j++) { dts[k2++] = acc; acc += dl; }
    lastDelta = dl;
  }
  while (k2 < n) { dts[k2++] = acc; acc += lastDelta; }
  // ---- ctts（版本 0 无符号 / 版本 1 有符号） ----
  const cts = new Float64Array(n); // 展示时间 = dts + cts
  const ctts = box('ctts');
  if (ctts) {
    const ver = b[ctts.s], cn2 = d.getUint32(ctts.s + 4); let q = 0;
    for (let i = 0; i < cn2 && q < n; i++) {
      const cnt = d.getUint32(ctts.s + 8 + i * 8), v = ver === 1 ? d.getInt32(ctts.s + 12 + i * 8) : d.getUint32(ctts.s + 12 + i * 8);
      for (let j = 0; j < cnt && q < n; j++) cts[q++] = v;
    }
  }
  // ---- stss ----
  const sync = new Uint8Array(n); const stss = box('stss');
  if (stss) { const c = d.getUint32(stss.s + 4); for (let i = 0; i < c; i++) { const x = d.getUint32(stss.s + 8 + i * 4) - 1; if (x >= 0 && x < n) sync[x] = 1; } } else sync.fill(1);
  const syncIdx = []; for (let i = 0; i < n; i++) if (sync[i]) syncIdx.push(i);
  // ---- elst：展示时间偏移（B 帧导致的起始延迟 / 空编辑） ----
  let shift = 0; // 单位：轨道 timescale；展示时间 = dts + cts - shift
  const edts = find(b, trak.s, trak.e, 'edts'), elst = edts && find(b, edts.s, edts.e, 'elst');
  if (elst) {
    const ver = b[elst.s], c = d.getUint32(elst.s + 4); let o = elst.s + 8, empty = 0;
    for (let i = 0; i < c; i++) {
      const dur = ver === 1 ? u64(d, o) : d.getUint32(o), mt = ver === 1 ? Number(BigInt.asIntN(64, (BigInt(d.getUint32(o + 8)) << 32n) | BigInt(d.getUint32(o + 12)))) : d.getInt32(o + 4);
      o += ver === 1 ? 20 : 12;
      if (mt === -1) { empty += dur; continue; }
      shift = mt - empty * t.timescale / (mvTs || 1000); break;
    }
  }
  t.samples = n; t.sizes = sizes; t.off = off; t.dts = dts; t.cts = cts; t.sync = sync; t.syncIdx = Int32Array.from(syncIdx); t.shift = shift;
  t.lastDelta = lastDelta;
  let tot = 0; for (let i = 0; i < n; i++) tot += sizes[i];
  t.bytes = tot; t.bitrate = t.durationSec ? tot * 8 / t.durationSec : 0;
  t.fps = t.kind === 'video' && n > 1 ? n / Math.max(0.001, (dts[n - 1] - dts[0] + lastDelta) / t.timescale) : 0;
  return t;
}

/* ---------- 编码配置 ---------- */
function parseStsd(b, d, stsd, t) {
  const cnt = d.getUint32(stsd.s + 4); if (!cnt) throw new Mp4Error('stsd 为空', 'corrupt');
  const eo = stsd.s + 8, esz = d.getUint32(eo), et = fourcc(b, eo + 4);
  if (eo + esz > stsd.e) throw new Mp4Error('stsd 被截断', 'corrupt');
  t.entryType = et; t.entry = b.slice(eo, eo + esz); // 原始 sample entry（含全部子盒子）：MSE 初始化段逐字节复用，绝不重新构造 hvcC / avcC
  let cs;
  if (t.kind === 'video') { cs = eo + 8 + 78; t.info.depth = d.getUint16(eo + 8 + 74); }
  else {
    const ver = d.getUint16(eo + 8 + 8);
    t.channels = d.getUint16(eo + 8 + 16); t.sampleRate = d.getUint32(eo + 8 + 24) / 65536;
    cs = eo + 8 + 28 + (ver === 1 ? 16 : ver === 2 ? 36 : 0);
  }
  for (const c of kids(b, cs, eo + esz)) {
    const raw = b.slice(c.s, c.e);
    if (c.type === 'avcC' || c.type === 'hvcC' || c.type === 'av1C' || c.type === 'vpcC' || c.type === 'dOps' || c.type === 'dfLa') { t.config = raw; t.configType = c.type; }
    else if (c.type === 'esds') { t.config = raw; t.configType = 'esds'; }
    else if (c.type === 'colr') t.info.colr = fourcc(b, c.s);
    else if (c.type === 'pasp') t.info.pasp = true;
  }
  t.codec = codecString(t);
}
function bits32rev(x) { let r = 0; for (let i = 0; i < 32; i++) { r = (r << 1) | (x & 1); x >>>= 1; } return r >>> 0; }
export function codecString(t) {
  const c = t.config, et = t.entryType;
  if (!c) return et;
  if (t.configType === 'avcC') return et + '.' + [c[1], c[2], c[3]].map((x) => x.toString(16).padStart(2, '0')).join('');
  if (t.configType === 'hvcC') {
    // hvcC: [0]=version [1]=profile_space(2) tier(1) profile_idc(5) [2..5]=compat flags [6..11]=constraint flags [12]=level
    const sp = ['', 'A', 'B', 'C'][c[1] >> 6], idc = c[1] & 31, tier = (c[1] >> 5) & 1 ? 'H' : 'L';
    const compat = bits32rev(((c[2] << 24) | (c[3] << 16) | (c[4] << 8) | c[5]) >>> 0).toString(16);
    let cons = Array.from(c.subarray(6, 12)); while (cons.length > 1 && cons[cons.length - 1] === 0) cons.pop();
    t.info.profileIdc = idc; t.info.bitDepth = (c[17] & 7) + 8; t.info.chroma = c[16] & 3; t.info.lengthSize = (c[21] & 3) + 1; t.info.level = c[12];
    t.info.profile = idc === 1 ? 'Main' : idc === 2 ? 'Main 10' : idc === 3 ? 'Main Still Picture' : idc === 4 ? 'RExt' : 'profile ' + idc;
    return et + '.' + sp + idc + '.' + compat + '.' + tier + c[12] + '.' + cons.map((x) => x.toString(16).toUpperCase()).join('.');
  }
  if (t.configType === 'av1C') {
    // av1C: [1]=seq_profile(3) seq_level_idx_0(5)  [2]=tier(1) high_bitdepth(1) twelve_bit(1) ...
    const prof = c[1] >> 5, lvl = c[1] & 31, tier = (c[2] >> 7) & 1 ? 'H' : 'M', hb = (c[2] >> 6) & 1, tb = (c[2] >> 5) & 1, bd = hb ? (tb ? 12 : 10) : 8;
    t.info.bitDepth = bd;
    return 'av01.' + prof + '.' + String(lvl).padStart(2, '0') + tier + '.' + String(bd).padStart(2, '0');
  }
  if (t.configType === 'vpcC') { t.info.bitDepth = c[6] >> 4; return 'vp09.' + String(c[4]).padStart(2, '0') + '.' + String(c[5]).padStart(2, '0') + '.' + String(c[6] >> 4).padStart(2, '0'); }
  if (t.configType === 'esds') {
    const asc = esdsAsc(c); if (asc) { t.asc = asc; const aot = asc[0] >> 3; t.info.aot = aot; return 'mp4a.40.' + aot; }
    return 'mp4a.40.2';
  }
  if (t.configType === 'dOps') return 'opus';
  if (t.configType === 'dfLa') return 'flac';
  return et;
}
/** 解析 esds 描述符链，取出 AudioSpecificConfig（0x05 DecSpecificInfo） */
export function esdsAsc(c) {
  let o = 4; // version+flags
  const len = () => { let l = 0, n = 0, x; do { x = c[o++]; l = (l << 7) | (x & 0x7f); } while ((x & 0x80) && ++n < 4); return l; };
  while (o < c.length) {
    const tag = c[o++], l = len();
    if (tag === 0x03) { o += 2; const fl = c[o++]; if (fl & 0x80) o += 2; if (fl & 0x40) o += 1 + c[o]; if (fl & 0x20) o += 2; continue; }
    if (tag === 0x04) { o += 13; continue; }
    if (tag === 0x05) return c.slice(o, o + l);
    o += l;
  }
  return null;
}

/* ---------- 样本查询 ---------- */
export const ptsOf = (t, i) => (t.dts[i] + t.cts[i] - t.shift) / t.timescale;
export const dtsOf = (t, i) => (t.dts[i] - t.shift) / t.timescale;
export const durOf = (t, i) => ((i + 1 < t.samples ? t.dts[i + 1] : t.dts[i] + t.lastDelta) - t.dts[i]) / t.timescale;
/** 解码顺序中最后一个 dts ≤ time 的样本 */
export function indexAtDts(t, time) {
  const x = time * t.timescale + t.shift; let lo = 0, hi = t.samples - 1;
  if (hi < 0) return 0;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (t.dts[m] <= x) lo = m; else hi = m - 1; }
  return lo;
}
/** index 之前（含）最近的同步样本（随机访问点）；没有则 -1 */
export function syncAtOrBefore(t, index) {
  const a = t.syncIdx; let lo = 0, hi = a.length - 1, r = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m] <= index) { r = a[m]; lo = m + 1; } else hi = m - 1; }
  return r;
}
export function syncAfter(t, index) {
  const a = t.syncIdx; let lo = 0, hi = a.length - 1, r = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m] > index) { r = a[m]; hi = m - 1; } else lo = m + 1; }
  return r;
}
/** 样本区间 [i0,i1] 在文件中的字节范围（样本在文件中通常单调递增；这里取最小 / 最大值以保证正确） */
export function byteRange(t, i0, i1) {
  let a = Infinity, z = -1;
  for (let i = i0; i <= i1; i++) { if (t.off[i] < a) a = t.off[i]; const e = t.off[i] + t.sizes[i] - 1; if (e > z) z = e; }
  return [a, z];
}
/** 最后一个展示时间 ≤ time 的样本数量上限：用于估算 [t0,t1] 秒内的样本区间 */
export function indexRangeForTime(t, t0, t1) { return [indexAtDts(t, t0), indexAtDts(t, t1)]; }

/** NAL 类型（长度前缀格式）：判断样本是否为真正的随机访问点（H.264 IDR=5；HEVC BLA/IDR/CRA=16..21） */
export function sampleIsRandomAccess(buf, lengthSize, hevc) {
  let o = 0;
  while (o + lengthSize < buf.length) {
    let n = 0; for (let i = 0; i < lengthSize; i++) n = n * 256 + buf[o + i];
    const h = buf[o + lengthSize]; if (h === undefined) break;
    const type = hevc ? (h >> 1) & 0x3f : h & 0x1f;
    if (hevc ? (type >= 16 && type <= 21) : type === 5) return true;
    if (!hevc && type === 1) return false;
    if (hevc && type < 16) return false;
    o += lengthSize + n; if (n <= 0) break;
  }
  return false;
}
