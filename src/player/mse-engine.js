/* ============================================================================
 * MSE 引擎（WebCodecs 失败后的自动回退）+ 原生引擎（非 MP4 容器，例如 WebM / MKV，最后的兜底）
 *
 * MP4 → fMP4 重封装（HEVC Main “只有声音”问题的工程处理）：
 *   · 初始化段里的 sample entry（avc1 / hvc1 / hev1 / av01 / mp4a …）**逐字节复用原文件的 stsd 条目**（含 hvcC / avcC / esds / colr / pasp），
 *     不再从解析出的字段重新构造配置——Profile IDC、兼容性标志、Level、约束标志、NALU 长度字段、VPS/SPS/PPS 都与码流保持一致；
 *   · MIME 的 codecs 串由同一份 hvcC 计算（Main = hvc1.1.6.L…，Main10 = hvc1.2.4.L…），并且 hvc1 / hev1 取自原文件的 sample entry 名称；
 *   · 每条轨道一个 SourceBuffer，先全部创建，再依次追加初始化段（0.1.5 修复的 “SourceBuffer limit” 问题保持不变）；
 *   · 实际画面验证：不只看 isTypeSupported——播放开始后检查 videoWidth 和 getVideoPlaybackQuality().totalVideoFrames，
 *     有声音但 2 秒内一帧画面都没解出来时报告“解码器没有输出画面”，而不是静默黑屏。
 * ========================================================================== */
import { PRIO } from './loader.js';
import { indexAtDts, syncAtOrBefore, byteRange } from './mp4.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const asc = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const u32 = (n) => Uint8Array.of(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const u16 = (n) => Uint8Array.of((n >> 8) & 255, n & 255);
const u64 = (n) => { const b = new Uint8Array(8); new DataView(b.buffer).setUint32(0, Math.floor(n / 4294967296)); new DataView(b.buffer).setUint32(4, n >>> 0); return b; };
const z = (n) => new Uint8Array(n);
function box(type, ...parts) {
  let len = 8; for (const p of parts) len += p.length;
  const out = new Uint8Array(len); new DataView(out.buffer).setUint32(0, len); out.set(asc(type), 4);
  let o = 8; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
const full = (type, ver, flags, ...parts) => box(type, Uint8Array.of(ver, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255), ...parts);
function matrix(rot) {
  const f = (x) => u32((x * 65536) >>> 0), m = { 0: [1, 0, 0, 1], 90: [0, 1, -1, 0], 180: [-1, 0, 0, -1], 270: [0, -1, 1, 0] }[rot] || [1, 0, 0, 1];
  const [a, b, c, d] = m;
  return Uint8Array.of(...f(a), ...f(b), ...u32(0), ...f(c), ...f(d), ...u32(0), ...u32(0), ...u32(0), ...u32(0x40000000));
}
export function buildInit(t) {
  const ftyp = box('ftyp', asc('isom'), u32(512), asc('isom'), asc('iso6'), asc('mp41'));
  const mvhd = full('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(0), u32(0x10000), u16(0x100), u16(0), z(8), matrix(0), z(24), u32(2));
  const vid = t.kind === 'video';
  const tkhd = full('tkhd', 0, 3, u32(0), u32(0), u32(t.id), u32(0), u32(0), z(8), u16(0), u16(0), u16(vid ? 0 : 0x100), u16(0), matrix(vid ? t.rotation : 0), u32(vid ? Math.round(t.width * 65536) : 0), u32(vid ? Math.round(t.height * 65536) : 0));
  const mdhd = full('mdhd', 0, 0, u32(0), u32(0), u32(t.timescale), u32(0), u16(0x55c4), u16(0));
  const hdlr = full('hdlr', 0, 0, u32(0), asc(vid ? 'vide' : 'soun'), z(12), Uint8Array.of(0));
  const mhd = vid ? full('vmhd', 0, 1, u16(0), z(6)) : full('smhd', 0, 0, u16(0), u16(0));
  const dinf = box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1)));
  const stbl = box('stbl', full('stsd', 0, 0, u32(1), t.entry), full('stts', 0, 0, u32(0)), full('stsc', 0, 0, u32(0)), full('stsz', 0, 0, u32(0), u32(0)), full('stco', 0, 0, u32(0)));
  const trak = box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', mhd, dinf, stbl)));
  const mvex = box('mvex', full('trex', 0, 0, u32(t.id), u32(1), u32(0), u32(0), u32(0)));
  const out = box('moov', mvhd, trak, mvex);
  const r = new Uint8Array(ftyp.length + out.length); r.set(ftyp); r.set(out, ftyp.length); return r;
}
/** 一个分片：moof + mdat。样本数据直接从已读取的文件范围里复制（长度前缀 NAL 原样保留，不转换） */
export function buildFragment(t, i0, i1, seq, src, base) {
  const n = i1 - i0 + 1, trunLen = 20 + 16 * n, trafLen = 8 + 16 + 20 + trunLen, moofLen = 8 + 16 + trafLen;
  let total = 0; for (let i = i0; i <= i1; i++) total += t.sizes[i];
  const out = new Uint8Array(moofLen + 8 + total), dv = new DataView(out.buffer);
  let o = 0;
  const hdr = (len, type) => { dv.setUint32(o, len); out.set(asc(type), o + 4); o += 8; };
  hdr(moofLen, 'moof');
  hdr(16, 'mfhd'); dv.setUint32(o, 0); dv.setUint32(o + 4, seq); o += 8;
  hdr(trafLen, 'traf');
  hdr(16, 'tfhd'); dv.setUint32(o, 0x020000); dv.setUint32(o + 4, t.id); o += 8; // default-base-is-moof
  hdr(20, 'tfdt'); dv.setUint32(o, 0x01000000); dv.setUint32(o + 4, Math.floor(t.dts[i0] / 4294967296)); dv.setUint32(o + 8, t.dts[i0] % 4294967296 >>> 0); o += 12;
  hdr(trunLen, 'trun'); dv.setUint32(o, 0x01000f01); dv.setUint32(o + 4, n); dv.setInt32(o + 8, moofLen + 8); o += 12;
  for (let i = i0; i <= i1; i++) {
    const dur = (i + 1 < t.samples ? t.dts[i + 1] : t.dts[i] + t.lastDelta) - t.dts[i];
    dv.setUint32(o, dur); dv.setUint32(o + 4, t.sizes[i]); dv.setUint32(o + 8, t.sync[i] ? 0x02000000 : 0x01010000); dv.setInt32(o + 12, t.cts[i]); o += 16;
  }
  dv.setUint32(o, 8 + total); out.set(asc('mdat'), o + 4); o += 8;
  for (let i = i0; i <= i1; i++) { const s = t.off[i] - base; out.set(src.subarray(s, s + t.sizes[i]), o); o += t.sizes[i]; }
  return out;
}
export const mimeOf = (t) => (t.kind === 'video' ? 'video/mp4' : 'audio/mp4') + '; codecs="' + t.codec + '"';

export class MseEngine {
  constructor(c) {
    this.c = c; this.L = c.loader; this.m = c.mp4; this.tl = c.tl; this.o = c.opts; this.emit = c.emit; this.video = c.video;
    this.duration = this.m.duration; this.gen = 0; this.destroyed = false; this.state = 'init'; this.wantPlay = false;
    this.sbs = {}; this.cur = {}; this.done = {}; this.seq = 1; this.ms = null; this.url = ''; this.stalls = 0; this.stallMs = 0; this.waitAt = 0; this.ready = false;
    this.seekMs = null;
  }
  setState(s) { if (this.state !== s) { this.state = s; this.emit('state', s); } }
  currentTime() { return this.video.currentTime || 0; }
  async init() {
    const tracks = [this.m.video, this.m.audio].filter(Boolean), v = this.video;
    if (!window.MediaSource) throw Object.assign(new Error('浏览器不支持 MediaSource（MSE）'), { code: 'no-mse' });
    const bad = tracks.filter((t) => !MediaSource.isTypeSupported(mimeOf(t)));
    for (const t of bad) {
      if (t.kind === 'video') throw Object.assign(new Error('MSE 不支持该视频编码：' + t.codec + (t.info.profile ? '（HEVC ' + t.info.profile + '，' + t.info.bitDepth + '-bit）' : '')), { code: 'mse-codec' });
      this.audioSkipped = t.codec; // 音频不支持：视频仍可播放（无声）
    }
    const use = tracks.filter((t) => !bad.includes(t));
    this.ms = new MediaSource(); this.url = URL.createObjectURL(this.ms);
    v.src = this.url;
    await new Promise((res, rej) => { this.ms.addEventListener('sourceopen', res, { once: true }); setTimeout(() => rej(Object.assign(new Error('MediaSource 打开超时'), { code: 'mse-open' })), 8000); });
    this.ms.duration = this.duration;
    for (const t of use) { // 先添加全部 SourceBuffer，再追加初始化段
      const sb = this.ms.addSourceBuffer(mimeOf(t)); sb.mode = 'segments';
      sb.timestampOffset = -t.shift / t.timescale;
      this.sbs[t.kind] = { sb, t }; this.cur[t.kind] = 0;
      sb.addEventListener('error', () => this.emit('fatal', Object.assign(new Error('SourceBuffer 追加出错（' + t.kind + '，' + t.codec + '）'), { code: 'sourcebuffer-error' })));
    }
    for (const k of Object.keys(this.sbs)) await this._append(this.sbs[k].sb, buildInit(this.sbs[k].t));
    this._bind();
    const start = Math.max(0, Math.min(this.o.startTime || 0, Math.max(0, this.duration - 0.5)));
    this._seekCursors(start);
    this.pumps = Object.keys(this.sbs).map((k) => this._pump(k, this.gen));
    // 等到起播所需的数据，并确认确实解出了画面
    await this._waitBuffered(start, 8000);
    if (start > 0) v.currentTime = start;
    v.volume = this.o.volume; v.muted = !!this.o.muted; v.playbackRate = this.o.rate || 1;
    this.ready = true; this.setState('ready');
  }
  _seekCursors(t) {
    for (const k of Object.keys(this.sbs)) {
      const tr = this.sbs[k].t; let i = indexAtDts(tr, t + tr.shift / tr.timescale * 0);
      if (k === 'video') { i = syncAtOrBefore(tr, i); if (i < 0) i = 0; } else i = Math.max(0, i - 1);
      this.cur[k] = i; this.done[k] = false;
    }
  }
  _append(sb, data) {
    return new Promise((res, rej) => {
      const ok = () => { sb.removeEventListener('error', er); res(); }, er = () => { sb.removeEventListener('updateend', ok); rej(new Error('appendBuffer 失败')); };
      sb.addEventListener('updateend', ok, { once: true }); sb.addEventListener('error', er, { once: true });
      try { sb.appendBuffer(data); } catch (e) { sb.removeEventListener('updateend', ok); sb.removeEventListener('error', er); rej(e); }
    });
  }
  _bufEnd(k, t) { const b = this.sbs[k].sb.buffered; for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.3 && b.end(i) >= t) return b.end(i); return t; }
  async _waitBuffered(t, ms) {
    const t0 = performance.now();
    while (performance.now() - t0 < ms && !this.destroyed) {
      const ks = Object.keys(this.sbs); if (ks.every((k) => this._bufEnd(k, t) - t >= Math.min(1, this.duration - t - 0.1) || this.done[k])) return;
      await sleep(40);
    }
    throw Object.assign(new Error('MSE 等待数据超时'), { code: 'mse-data-timeout' });
  }
  async _remove(sb, a, b) { if (b <= a || sb.updating) return; await new Promise((res) => { sb.addEventListener('updateend', res, { once: true }); try { sb.remove(a, b); } catch (_) { res(); } }); }
  async _pump(k, gen) {
    const { sb, t } = this.sbs[k], ahead = this.o.mobile ? 8 : 14;
    while (!this.destroyed && gen === this.gen) {
      const now = this.currentTime();
      if (this.cur[k] >= t.samples) { this.done[k] = true; if (Object.keys(this.sbs).every((x) => this.done[x]) && this.ms.readyState === 'open') { try { this.ms.endOfStream(); } catch (_) {} } await sleep(300); continue; }
      if (this._bufEnd(k, now) - now > ahead || sb.updating) { await sleep(200); continue; }
      // 一个分片：视频在关键帧处切分（≥1s、≤360 样本），音频约 1s
      const i0 = this.cur[k]; let i1 = i0, bytes = 0, dur = 0;
      const want = k === 'video' ? 1.0 : 1.0;
      while (i1 < t.samples && i1 - i0 < (k === 'video' ? 360 : 96) && bytes < 6 * 1048576) {
        bytes += t.sizes[i1]; dur += (t.lastDelta || 1) / t.timescale; i1++;
        if (k === 'video' && i1 < t.samples && t.sync[i1] && (t.dts[i1] - t.dts[i0]) / t.timescale >= want) break;
        if (k === 'audio' && (t.dts[Math.min(i1, t.samples - 1)] - t.dts[i0]) / t.timescale >= want) break;
      }
      i1--;
      const [a, b] = byteRange(t, i0, i1);
      let src; try { src = await this.L.read(a, b, { prio: this._bufEnd(k, now) - now < 1.5 ? PRIO.PLAY : PRIO.AHEAD, gen }); } catch (e) { if (gen !== this.gen || this.destroyed) return; this.emit('io-error', e); await sleep(500); continue; }
      if (gen !== this.gen || this.destroyed) return;
      const frag = buildFragment(t, i0, i1, this.seq++, src, a);
      try { await this._append(sb, frag); }
      catch (e) {
        if (gen !== this.gen) return;
        if (e && e.name === 'QuotaExceededError') { await this._remove(sb, 0, Math.max(0, now - 5)); await sleep(100); continue; } // 内存配额：先释放身后的数据
        this.emit('fatal', Object.assign(new Error('追加媒体片段失败（' + k + '）：' + ((e && e.message) || e)), { code: 'sourcebuffer-error' })); return;
      }
      if (gen === this.gen) this.cur[k] = i1 + 1;
      if (now > 40) this._remove(sb, 0, now - 30).catch(() => {}); // 控制身后缓冲
    }
  }
  _bind() {
    const v = this.video;
    this.ev = {
      waiting: () => { if (this.state === 'playing') { this.stalls++; this.waitAt = performance.now(); this.setState('buffering'); } },
      playing: () => { if (this.waitAt) { this.stallMs += performance.now() - this.waitAt; this.waitAt = 0; } this.setState('playing'); },
      pause: () => { if (!v.ended && this.state !== 'seeking') this.setState('paused'); },
      ended: () => this.setState('ended'),
      seeking: () => this._onSeeking(),
      seeked: () => { if (this._seekT0) { this.seekMs = performance.now() - this._seekT0; this._seekT0 = 0; this.emit('seeked', this.seekMs); } this.setState(v.paused ? 'paused' : 'playing'); },
      error: () => { const e = v.error; this.emit('fatal', Object.assign(new Error('媒体元素报错：' + (e ? e.message || ('code ' + e.code) : '未知')), { code: 'media-error' })); },
    };
    for (const k in this.ev) v.addEventListener(k, this.ev[k]);
  }
  _onSeeking() {
    const t = this.currentTime(); this._seekT0 = performance.now(); this.setState('seeking');
    const inBuf = Object.keys(this.sbs).every((k) => this._bufEnd(k, t) > t + 0.05);
    if (inBuf) return;
    const gen = ++this.gen; this.L.cancelStale(gen); this._seekCursors(t);
    const ks = Object.keys(this.sbs);
    (async () => { // 等正在进行的追加结束后再清理远处数据，然后重新泵入目标关键帧附近的数据
      for (const k of ks) { const sb = this.sbs[k].sb; while (sb.updating) await sleep(10); this._remove(sb, 0, Math.max(0, t - 15)).catch(() => {}); }
      this.pumps = ks.map((k) => this._pump(k, gen));
    })();
  }
  play() { this.wantPlay = true; const p = this.video.play(); if (p && p.catch) p.catch((e) => { if (e && e.name === 'NotAllowedError') { this.wantPlay = false; this.setState('paused'); this.emit('need-gesture'); } else if (e && e.name !== 'AbortError') this.emit('fatal', Object.assign(e, { code: 'play-failed' })); }); this._watchPicture(); }
  pause() { this.wantPlay = false; this.video.pause(); }
  seek(t) { this.video.currentTime = Math.max(0, Math.min(t, this.duration)); }
  setVolume(v, m) { this.video.volume = v; this.video.muted = !!m; }
  setRate(r) { this.video.playbackRate = r; }
  /** 画面验证：有时间在走但一帧都没解出来 = “只有声音” */
  _watchPicture() {
    if (this._pic || !this.m.video) return; const v = this.video, t0 = v.currentTime;
    this._pic = setTimeout(() => {
      this._pic = 0; if (this.destroyed || v.paused) return;
      const q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null, frames = q ? q.totalVideoFrames : v.videoWidth ? 1 : 0;
      if (v.currentTime - t0 > 1 && (!v.videoWidth || frames === 0)) {
        const t = this.m.video;
        this.emit('fatal', Object.assign(new Error('有声音但解码器没有输出任何画面（' + t.codec + (t.info.profile ? '，HEVC ' + t.info.profile + ' ' + t.info.bitDepth + '-bit' : '') + '）：当前设备 / 浏览器不能解码该视频编码'), { code: 'mse-black' }));
      }
    }, 2500);
  }
  bufferedRanges() { const k = this.sbs.video ? 'video' : Object.keys(this.sbs)[0]; if (!k) return []; const b = this.sbs[k].sb.buffered, r = []; for (let i = 0; i < b.length; i++) r.push([b.start(i), b.end(i)]); return r; }
  stats() {
    const v = this.video, q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null, t = this.m.video;
    return { engine: 'MSE', codec: t ? t.codec : '', hw: '浏览器决定', res: t ? Math.round(t.width) + '×' + Math.round(t.height) : '', fps: t ? t.fps : 0, bitrate: (t ? t.bitrate : 0) + (this.m.audio ? this.m.audio.bitrate : 0), decOut: null, present: null, dropped: q ? q.droppedVideoFrames : 0, skipped: 0, queued: 0, decQ: 0, audio: this.audioSkipped ? '不支持：' + this.audioSkipped : 'MSE', actx: '--', aBuf: 0, stalls: this.stalls, stallMs: Math.round(this.stallMs), ahead: Math.max(0, this._bufAhead()), seekMs: this.seekMs, frames: q ? q.totalVideoFrames : null };
  }
  _bufAhead() { const t = this.currentTime(); const k = this.sbs.video ? 'video' : Object.keys(this.sbs)[0]; return k ? this._bufEnd(k, t) - t : 0; }
  destroy() {
    this.destroyed = true; this.gen++; clearTimeout(this._pic);
    const v = this.video; for (const k in this.ev || {}) v.removeEventListener(k, this.ev[k]);
    try { v.pause(); v.removeAttribute('src'); v.load(); } catch (_) {}
    try { if (this.ms && this.ms.readyState === 'open') this.ms.endOfStream(); } catch (_) {}
    if (this.url) URL.revokeObjectURL(this.url);
    this.sbs = {};
  }
}

/** 原生引擎：直接把（经 Service Worker 分段缓存的）地址交给 <video>。用于 MP4 以外的容器，或 MSE 与 WebCodecs 都无法处理时的最后手段。 */
export class NativeEngine {
  constructor(c) { this.c = c; this.video = c.video; this.o = c.opts; this.emit = c.emit; this.tl = c.tl; this.state = 'init'; this.duration = 0; this.wantPlay = false; this.stalls = 0; this.destroyed = false; }
  setState(s) { if (this.state !== s) { this.state = s; this.emit('state', s); } }
  currentTime() { return this.video.currentTime || 0; }
  async init() {
    const v = this.video; this.duration = 0;
    v.src = this.c.url; v.preload = 'auto';
    this.ev = {
      loadedmetadata: () => { this.duration = v.duration || 0; this.emit('duration', this.duration); }, waiting: () => { if (this.state === 'playing') { this.stalls++; this.setState('buffering'); } },
      playing: () => this.setState('playing'), pause: () => { if (!v.ended) this.setState('paused'); }, ended: () => this.setState('ended'), seeking: () => this.setState('seeking'), seeked: () => this.setState(v.paused ? 'paused' : 'playing'),
      error: () => { const e = v.error; this.emit('fatal', Object.assign(new Error('浏览器无法播放该文件：' + (e ? e.message || 'code ' + e.code : '未知')), { code: 'media-error' })); },
    };
    for (const k in this.ev) v.addEventListener(k, this.ev[k]);
    await new Promise((res, rej) => { v.addEventListener('loadeddata', res, { once: true }); v.addEventListener('error', () => rej(Object.assign(new Error('浏览器不支持该视频格式 / 编码'), { code: 'native-unsupported' })), { once: true }); setTimeout(() => rej(Object.assign(new Error('等待媒体数据超时'), { code: 'data-timeout' })), 20000); });
    v.volume = this.o.volume; v.muted = !!this.o.muted; v.playbackRate = this.o.rate || 1;
    if (this.o.startTime > 0) v.currentTime = this.o.startTime;
    this.duration = v.duration || 0; this.setState('ready');
  }
  play() { this.wantPlay = true; const p = this.video.play(); if (p && p.catch) p.catch((e) => { if (e && e.name === 'NotAllowedError') this.emit('need-gesture'); }); }
  pause() { this.wantPlay = false; this.video.pause(); }
  seek(t) { this.video.currentTime = t; }
  setVolume(v, m) { this.video.volume = v; this.video.muted = !!m; }
  setRate(r) { this.video.playbackRate = r; }
  bufferedRanges() { const b = this.video.buffered, r = []; for (let i = 0; i < b.length; i++) r.push([b.start(i), b.end(i)]); return r; }
  stats() { const v = this.video, q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null; return { engine: '原生 <video>', codec: '', hw: '浏览器决定', res: v.videoWidth + '×' + v.videoHeight, fps: 0, bitrate: 0, dropped: q ? q.droppedVideoFrames : 0, skipped: 0, queued: 0, decQ: 0, audio: '原生', actx: '--', aBuf: 0, stalls: this.stalls, stallMs: 0, ahead: 0 }; }
  destroy() { this.destroyed = true; const v = this.video; for (const k in this.ev || {}) v.removeEventListener(k, this.ev[k]); try { v.pause(); v.removeAttribute('src'); v.load(); } catch (_) {} }
}
