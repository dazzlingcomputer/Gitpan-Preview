/* ============================================================================
 * WebCodecs 引擎（默认播放引擎）
 *
 * 流水线：RangeLoader → MP4 样本表 → EncodedVideoChunk → VideoDecoder → VideoFrame 队列 → rAF 呈现（canvas）
 *                                   → EncodedAudioChunk → AudioDecoder → AudioData → AudioWorklet（音频主时钟）
 *   · 首帧：直接定位首个真正的随机访问点（校验 NAL 类型：H.264 IDR / HEVC BLA·IDR·CRA），一次读取关键帧 + 依赖样本，
 *           同时并行读取起播音频；解码器初始化与数据读取并行；首帧显示后才开始后台预读
 *   · 验证：不凭 VideoDecoder 对象存在判定支持——必须 isConfigSupported + 实际解出第一帧（超时 / 出错则换下一种硬件加速配置）
 *   · 背压：decodeQueueSize 与“已解码未显示帧数”都有上限（硬解的帧池有限，帧必须及时 close）；缓冲存在于“已缓存的编码字节”里
 *   · 时钟：单调时钟（performance.now）平滑推进，并以音频已输出帧数做软校正（>120ms 才硬校正）——不为追音频而批量丢帧
 *   · Seek：seek 代数 gen；旧代数的读取 / 解码结果一律丢弃；只读目标关键帧所在范围，不重读 moov
 * ========================================================================== */
import { PRIO } from './loader.js';
import { ptsOf, dtsOf, durOf, indexAtDts, syncAtOrBefore, syncAfter, byteRange, sampleIsRandomAccess } from './mp4.js';
import { VideoRenderer } from './video-renderer.js';
import { PrefetchScheduler } from './prefetch-scheduler.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export class Clock {
  constructor() { this.base = 0; this.t0 = 0; this.rate = 1; this.running = false; }
  now() { return this.running ? this.base + (performance.now() - this.t0) / 1000 * this.rate : this.base; }
  set(t) { this.base = t; this.t0 = performance.now(); }
  start() { if (!this.running) { this.set(this.base); this.running = true; } }
  stop() { this.base = this.now(); this.running = false; }
  setRate(r) { this.base = this.now(); this.t0 = performance.now(); this.rate = r; }
  nudge(d) { this.base += d; }
}
const SF = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
function adtsHeader(asc, len) { // 从 AudioSpecificConfig 生成 7 字节 ADTS 头（0.1.5 的 AAC“先 ADTS 重试”思路）
  const aot = asc[0] >> 3, sf = ((asc[0] & 7) << 1) | (asc[1] >> 7), ch = (asc[1] >> 3) & 15, n = len + 7;
  return new Uint8Array([0xff, 0xf1, ((aot - 1) << 6) | (sf << 2) | (ch >> 2), ((ch & 3) << 6) | (n >> 11), (n >> 3) & 0xff, ((n & 7) << 5) | 0x1f, 0xfc]);
}
const ASC_SF = (asc) => SF[((asc[0] & 7) << 1) | (asc[1] >> 7)] || 44100;

export class WebCodecsEngine {
  constructor(c) {
    this.c = c; this.L = c.loader; this.m = c.mp4; this.tl = c.tl; this.o = c.opts; this.emit = c.emit;
    this.v = this.m.video; this.a = this.m.audio; this.duration = this.m.duration;
    this.gen = 0; this.destroyed = false; this.state = 'init'; this.wantPlay = false;
    this.clock = new Clock(); this.vr = new VideoRenderer(c.canvas); this.vr.observe(c.box);
    this.vdec = null; this.adec = null; this.vcfg = null; this.hw = ''; this.audio = c.audio; this.audioMode = 'none'; this.audioReason = '';
    this.adts = false; this.audioBase = 0; this.audioActive = false;
    this.target = 0; this.held = null; this.preroll = null; this.lastOutTs = 0; this.videoEnded = false; this.audioEnded = false;
    this.inWin = []; this.outWin = []; this.vcur = 0; this.acur = 0; this.stall = { n: 0, ms: 0, since: 0, need: 0.6 };
    this.ready = false; this.errCount = 0; this.minFrames = 4; this.vmax = 10; this.sched = null; this.mon = 0;
    this.lsz = this.v ? (this.v.configType === 'avcC' ? (this.v.config[4] & 3) + 1 : (this.v.info.lengthSize || 4)) : 4;
    this.hevc = !!this.v && this.v.configType === 'hvcC';
    this.fps = this.v ? this.v.fps : 0;
    this.seeks = []; this.lastSeekAt = 0; this.audioStallSince = 0;
  }
  setState(s) { if (this.state !== s) { this.state = s; this.emit('state', s); } }
  currentTime() { return Math.min(this.duration || 1e9, Math.max(0, this.clock.now())); }

  /* ------------------------------------------------------------------ 初始化 */
  async init() {
    const v = this.v, tl = this.tl;
    if (!v) throw this._err('没有视频轨道', 'no-video');
    if (typeof VideoDecoder === 'undefined' || typeof EncodedVideoChunk === 'undefined') throw this._err('浏览器不支持 WebCodecs', 'no-webcodecs');
    const swap = v.rotation === 90 || v.rotation === 270, fw = Math.round(v.width), fh = Math.round(v.height);
    this.vr.setVideo(fw, fh, v.rotation, v.fps);
    this.vmax = Math.max(6, Math.min(this.o.mobile ? 8 : 14, Math.floor((this.o.mobile ? 160 : 360) * 1048576 / Math.max(1, fw * fh * 1.5))));
    this.minFrames = v.fps > 90 ? 8 : 4;
    // 起始位置：首个真正可解码的随机访问点
    const start = Math.max(0, Math.min(this.o.startTime || 0, Math.max(0, this.duration - 0.5)));
    this.target = start; this.clock.set(start);
    if (start > 0) this.preroll = Math.round(start * 1e6);
    const audioP = this._initAudio(); // 音频解码器 / Worklet 与视频数据读取并行初始化，失败不影响视频
    audioP.catch(() => {});
    tl.begin('key');
    const kfI = syncAtOrBefore(v, indexAtDts(v, start));
    const first = await this._readFirst(kfI < 0 ? 0 : kfI, this.gen);
    tl.end('key', '关键帧 #' + first.i + '，' + (first.bytes / 1024).toFixed(0) + ' KB，参数集来自 ' + v.configType);
    tl.begin('dec');
    const cfgs = this._videoConfigs(fw, fh);
    let lastErr = null, ok = false;
    for (const cfg of cfgs) {
      let sup = null; try { sup = await VideoDecoder.isConfigSupported(cfg); } catch (e) { lastErr = e; continue; }
      if (!sup || !sup.supported) { lastErr = this._err('解码器不支持 ' + v.codec + '（' + (cfg.hardwareAcceleration || 'default') + '）', 'codec-unsupported'); continue; }
      try { await this._startVideo(cfg, first); ok = true; this.hw = cfg.hardwareAcceleration; break; }
      catch (e) { lastErr = e; this._killVideo(); tl.ev('video-config-failed', cfg.hardwareAcceleration + ': ' + (e && e.message)); }
    }
    if (!ok) throw lastErr || this._err('没有可用的视频解码配置', 'codec-unsupported');
    await audioP;
    tl.note('dec', 'video=' + this.hw + '，audio=' + this.audioMode + (this.audioReason ? '（' + this.audioReason + '）' : ''));
    // 首帧显示后才开始后台预读 / 进入监控
    this.sched = new PrefetchScheduler(this.L, this.m, { mobile: this.o.mobile, getT: () => this.clock.now(), getGen: () => this.gen });
    this.sched.start();
    this.mon = setInterval(() => this._monitor(), 80);
    this.vr.start(this.clock);
    this._bindVis();
    this.ready = true; this.setState('ready');
    if (this.audioActive) { this.audio.setVolume(this.o.volume, this.o.muted); this.audio.setUserRate(this.o.rate || 1); }
    this._feedVideo(this.gen, first.i, first); // 首批数据已经交给解码器；继续后台喂入
    this._feedAudio(this.gen, start);
  }
  _err(msg, code) { const e = new Error(msg); e.code = code; return e; }
  _videoConfigs(w, h) {
    const base = { codec: this.v.codec, codedWidth: w, codedHeight: h, optimizeForLatency: true };
    if (this.v.config && (this.v.configType === 'avcC' || this.v.configType === 'hvcC')) base.description = this.v.config;
    // 优先硬解，失败时安全回退；不强制所有设备使用硬件解码
    return [{ ...base, hardwareAcceleration: 'prefer-hardware' }, { ...base, hardwareAcceleration: 'no-preference' }, { ...base, hardwareAcceleration: 'prefer-software' }];
  }
  /** 一次读取：关键帧 + 紧随其后的依赖样本（B 帧重排所需），并校验第一个样本确实是随机访问点 */
  async _readFirst(i, gen) {
    const v = this.v;
    for (let hop = 0; hop < 4; hop++) {
      let i1 = i, bytes = 0;
      while (i1 < v.samples && (i1 - i < 12 || bytes < 256 * 1024) && bytes < 3 * 1024 * 1024) bytes += v.sizes[i1++];
      i1 = Math.max(i, i1 - 1);
      const [a, b] = byteRange(v, i, i1);
      const audioP = this.a ? this._readAudioFirst(this.target) : null; // 起播音频与视频首批并行
      const buf = await this.L.read(a, b, { prio: PRIO.KEY, cls: 1, gen });
      if (audioP) audioP.catch(() => {});
      const s0 = buf.subarray(v.off[i] - a, v.off[i] - a + v.sizes[i]);
      if (!v.sync[i] || sampleIsRandomAccess(s0, this.lsz, this.hevc) || !(this.hevc || v.configType === 'avcC')) return { i, i1, a, b, buf, bytes: buf.length };
      const nx = syncAfter(v, i); // stss 标记了但不是 IDR/CRA：不能作为首个解码样本
      this.tl.ev('not-random-access', '#' + i);
      if (nx < 0) return { i, i1, a, b, buf, bytes: buf.length };
      i = nx;
    }
    throw this._err('找不到可解码的关键帧', 'no-keyframe');
  }
  _readAudioFirst(t) {
    const a = this.a; if (!a || !a.samples) return null;
    const i = indexAtDts(a, t), i1 = Math.min(a.samples - 1, i + Math.ceil(0.8 * a.timescale / Math.max(1, a.lastDelta || 1024)));
    const [x, y] = byteRange(a, i, i1);
    return this.L.read(x, y, { prio: PRIO.AUDIO0, cls: 1, gen: this.gen });
  }
  _startVideo(cfg, first) {
    return new Promise((resolve, reject) => {
      this.vcfg = cfg; let done = false, tm = 0;
      const fin = (e) => { if (done) return; done = true; clearTimeout(tm); e ? reject(e) : resolve(); };
      this._firstCb = () => fin(null);
      this.vdec = new VideoDecoder({ output: (f) => this._onFrame(f), error: (e) => { if (!done) fin(e); else this._onVideoError(e); } });
      try { this.vdec.configure(cfg); } catch (e) { fin(e); return; }
      tm = setTimeout(() => fin(this._err('首帧解码超时（8 秒内解码器没有输出画面）', 'decode-timeout')), 8000);
      this.tl.end('dec'); this.tl.begin('frame');
      this._decodeBatch(first.buf, first.a, first.i, first.i1);
      this.vcur = first.i1 + 1;
      if (first.i1 + 1 >= this.v.samples) this.vdec.flush().catch(() => {});
    }).then(() => { this._firstCb = null; });
  }
  _killVideo() { try { if (this.vdec && this.vdec.state !== 'closed') this.vdec.close(); } catch (_) {} this.vdec = null; this.vr.clear(); if (this.held) { try { this.held.close(); } catch (_) {} this.held = null; } }
  async _initAudio() {
    const a = this.a;
    if (!a) { this.audioMode = 'none'; this.audioReason = '无音轨'; return; }
    if (!this.audio || this.audio.failed) { this.audioMode = 'none'; this.audioReason = (this.audio && this.audio.failed && this.audio.failed.message) || '音频输出不可用'; this.audioDead = this.audioReason; return; }
    if (typeof AudioDecoder === 'undefined' || typeof EncodedAudioChunk === 'undefined') { this.audioMode = 'none'; this.audioReason = '浏览器不支持 AudioDecoder'; this.audioDead = this.audioReason; return; }
    if (!a.asc || !/^mp4a\.40\./.test(a.codec)) { this.audioMode = 'none'; this.audioReason = '音频编码 ' + (a.codec || a.entryType) + ' 暂不支持 WebCodecs'; this.audioDead = this.audioReason; return; }
    try {
      await this.audio.init(a.sampleRate || ASC_SF(a.asc));
      await this._configAudio(false);
      this.audioMode = this.adts ? 'adts' : 'raw'; this.audioActive = true;
    } catch (e) { this.audioMode = 'none'; this.audioReason = (e && e.message) || String(e); this.audioDead = this.audioReason; this.audioActive = false; }
  }
  async _configAudio(adts) {
    const a = this.a, rate = a.sampleRate || ASC_SF(a.asc), ch = a.channels || 2;
    const cfg = adts ? { codec: a.codec, sampleRate: rate, numberOfChannels: ch } : { codec: a.codec, sampleRate: rate, numberOfChannels: ch, description: a.asc };
    const sup = await AudioDecoder.isConfigSupported(cfg);
    if (!sup || !sup.supported) throw this._err('AudioDecoder 不支持 ' + a.codec + (adts ? '（ADTS）' : ''), 'audio-unsupported');
    if (this.adec && this.adec.state !== 'closed') { try { this.adec.close(); } catch (_) {} }
    this.adts = adts;
    this.adec = new AudioDecoder({ output: (d) => this._onAudio(d), error: (e) => this._onAudioError(e) });
    this.adec.configure(cfg);
  }

  /* ------------------------------------------------------------------ 视频：喂入 / 输出 */
  _decodeBatch(buf, base, i0, i1) {
    const v = this.v;
    for (let i = i0; i <= i1; i++) {
      if (!this.vdec || this.vdec.state !== 'configured') return;
      const o = v.off[i] - base;
      try {
        this.vdec.decode(new EncodedVideoChunk({ type: v.sync[i] ? 'key' : 'delta', timestamp: Math.round(ptsOf(v, i) * 1e6), duration: Math.round(durOf(v, i) * 1e6), data: buf.subarray(o, o + v.sizes[i]) }));
        this.inWin.push(performance.now());
      } catch (e) { this._onVideoError(e); return; }
    }
    if (this.inWin.length > 600) this.inWin.splice(0, this.inWin.length - 600);
  }
  _onFrame(f) {
    this.outWin.push(performance.now()); if (this.outWin.length > 600) this.outWin.shift();
    this.lastOutTs = f.timestamp;
    if (this.preroll != null) { // seek 之后：目标之前的帧只保留最后一帧（目标时间落在两帧之间时显示它），其余立即 close
      if (f.timestamp < this.preroll - this.vr.frameDur * 5e5) { if (this.held) { try { this.held.close(); } catch (_) {} } this.held = f; if (this._firstCb) this._firstCb(); return; }
      this.preroll = null;
      if (this.held) { this.vr.push(this.held); this.held = null; }
    }
    this.vr.push(f);
    if (this._firstCb) { if (this.clock.now() < f.timestamp / 1e6 && !this.clock.running) this.clock.set(f.timestamp / 1e6); this._firstCb(); }
  }
  _onVideoError(e) {
    if (this.destroyed) return;
    this.tl.ev('video-error', e && e.message);
    this.errCount++;
    const now = performance.now();
    if (this.errCount <= 2 && now - (this._lastRecover || 0) > 1500) { // 受控恢复：重建解码器并从当前位置重新开始（不重建整个播放器）
      this._lastRecover = now;
      this._recoverVideo().catch((er) => this.emit('fatal', er));
    } else this.emit('fatal', this._err('视频解码出错：' + ((e && e.message) || e), 'decode-error'));
  }
  async _recoverVideo() {
    const t = this.currentTime(); this._killVideo();
    const cfg = this.vcfg;
    this.vdec = new VideoDecoder({ output: (f) => this._onFrame(f), error: (e) => this._onVideoError(e) });
    this.vdec.configure(cfg);
    this._restart(t, true);
  }
  async _feedVideo(gen, i, first) {
    const v = this.v; let cur = i + (first ? first.i1 - i + 1 : 0);
    let pending = null;
    const nextRead = () => {
      if (cur >= v.samples) return null;
      let j = cur, bytes = 0; const cap = this.v.bitrate > 60e6 ? 4 * 1048576 : 2 * 1048576;
      while (j < v.samples && bytes < cap && j - cur < 240) bytes += v.sizes[j++];
      j--;
      const [a, b] = byteRange(v, cur, j);
      const dt = dtsOf(v, cur) - this.clock.now();
      const p = this.L.read(a, b, { prio: dt < 1.5 ? PRIO.PLAY : PRIO.AHEAD, cls: 0, gen });
      const r = { i0: cur, i1: j, a, p }; cur = j + 1; return r;
    };
    pending = nextRead();
    while (!this.destroyed && gen === this.gen) {
      if (!pending) { // 已读完全部样本：冲刷解码器，输出剩余帧
        this.videoEnded = true;
        try { await this.vdec.flush(); } catch (_) {}
        if (this.held && gen === this.gen) { this.vr.push(this.held); this.held = null; }
        return;
      }
      let rd;
      try { rd = await pending.p; } catch (e) {
        if (gen !== this.gen || this.destroyed) return;
        // 单次 Range 失败不重建播放器：等一会儿重新读取同一批样本（loader 内部已有有限次重试）
        const rng = byteRange(v, pending.i0, pending.i1);
        this.emit('io-error', e); await sleep(500);
        if (gen !== this.gen || this.destroyed) return;
        pending = { ...pending, p: this.L.read(rng[0], rng[1], { prio: PRIO.PLAY, gen }) }; continue;
      }
      if (gen !== this.gen) return;
      const cur0 = pending; pending = nextRead(); // 下一批的读取与当前批的解码流水线并行
      // 背压：解码队列 + 已解码未显示的帧都有上限
      while (!this.destroyed && gen === this.gen && this.vdec && (this.vdec.decodeQueueSize > 14 || this.vr.queued >= this.vmax)) await sleep(this.vr.queued >= this.vmax ? 6 : 2);
      if (this.destroyed || gen !== this.gen) return;
      this._decodeBatch(rd, cur0.a, cur0.i0, cur0.i1);
    }
  }

  /* ------------------------------------------------------------------ 音频：喂入 / 输出 */
  async _feedAudio(gen, t) {
    const a = this.a; if (!a || !this.audioActive || !a.samples) return;
    let i = Math.max(0, indexAtDts(a, t) - 1), pending = null;
    const mk = () => {
      if (i >= a.samples) return null;
      let j = i, bytes = 0; while (j < a.samples && bytes < 256 * 1024 && j - i < 96) bytes += a.sizes[j++];
      j--; const [x, y] = byteRange(a, i, j); const r = { i0: i, i1: j, x, p: this.L.read(x, y, { prio: dtsOf(a, i) - this.clock.now() < 1.5 ? PRIO.AUDIO0 : PRIO.AHEAD, cls: 0, gen }) }; i = j + 1; return r;
    };
    pending = mk();
    while (!this.destroyed && gen === this.gen && this.audioActive) {
      if (!pending) { this.audioEnded = true; try { await this.adec.flush(); } catch (_) {} return; }
      let buf;
      try { buf = await pending.p; } catch (e) { if (gen !== this.gen || this.destroyed) return; await sleep(400); pending.p = this.L.read(pending.x, byteRange(a, pending.i0, pending.i1)[1], { prio: PRIO.AUDIO0, gen }); continue; }
      if (gen !== this.gen) return;
      const cur = pending; pending = mk();
      while (!this.destroyed && gen === this.gen && this.audioActive && (this.audio.bufferedFrames / this.audio.srcRate > 4 || (this.adec && this.adec.decodeQueueSize > 24))) await sleep(30);
      if (gen !== this.gen || !this.adec || this.adec.state !== 'configured') return;
      for (let k = cur.i0; k <= cur.i1; k++) {
        const o = a.off[k] - cur.x; let data = buf.subarray(o, o + a.sizes[k]);
        if (this.adts) { const h = adtsHeader(a.asc, data.length), d2 = new Uint8Array(h.length + data.length); d2.set(h); d2.set(data, h.length); data = d2; }
        try { this.adec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(ptsOf(a, k) * 1e6), duration: Math.round(durOf(a, k) * 1e6), data })); } catch (e) { this._onAudioError(e); return; }
      }
    }
  }
  _onAudio(ad) {
    if (this.destroyed || !this.audioActive) { try { ad.close(); } catch (_) {} return; }
    const ts = ad.timestamp / 1e6;
    let skip = 0;
    if (!this.audioPushed) { // seek / 起播后第一块：裁掉目标之前的部分，并把音频起点对齐到目标时间
      if (ts + ad.duration / 1e6 <= this.target) { try { ad.close(); } catch (_) {} return; }
      skip = Math.max(0, Math.round((this.target - ts) * ad.sampleRate));
      this.audioBase = Math.max(ts, this.target); this.audioPushed = true;
    }
    this.audioOk = true; this.audioErrN = 0;
    this.audio.push(ad, skip);
  }
  async _onAudioError(e) {
    if (this.destroyed) return;
    this.tl.ev('audio-error', e && e.message);
    if (this._audioRecovering) return;
    this._audioRecovering = true;
    try {
      if (!this.adts && /^mp4a\.40\./.test(this.a.codec)) { // 恢复 1：改用 ADTS 封装重试（对应 0.1.5 的做法）
        await this._configAudio(true); this.audioMode = 'adts'; this._restartAudio(this.currentTime()); this.emit('audio-recovered', 'adts');
      } else throw e;
    } catch (er) { // 恢复失败：视频继续（静音），由控制器决定是否切换到 MSE 以获得声音
      this.audioActive = false; this.audioMode = 'none'; this.audioDead = (er && er.message) || '音频解码失败'; this.audioReason = this.audioDead;
      try { this.audio.play(false); } catch (_) {}
      this.emit('audio-dead', this.audioDead);
    } finally { this._audioRecovering = false; }
  }
  _restartAudio(t) {
    this.audioPushed = false; this.audioEnded = false; this.audio.clear();
    this._restart(t, false); // 新的 seek 代数：旧的喂入循环立即退出
  }

  /* ------------------------------------------------------------------ 控制 */
  play() { this.wantPlay = true; this.emit('want', true); if (this.state === 'ready' || this.state === 'paused' || this.state === 'ended') this._startOrWait(); }
  pause() { this.wantPlay = false; this.emit('want', false); if (this.clock.running) this.clock.stop(); if (this.audioActive) this.audio.play(false); if (this.state !== 'init') this.setState(this.state === 'ended' ? 'ended' : 'paused'); }
  _canStart() {
    const t = this.clock.now();
    const vOk = this.vr.queued >= Math.min(this.minFrames, this.vmax >> 1) || (this.videoEnded && this.vr.queued >= 1) || t >= this.duration - 0.1;
    const ahead = this.sched ? this.sched.bufferedEnd(this.v, t) - t : 99;
    const bufOk = ahead >= Math.min(this.stall.need, 2) || this.videoEnded || this.sched == null || ahead >= this.duration - t - 0.05;
    const aOk = !this.audioActive || this.audioEnded || (this.audio.bufferedFrames / this.audio.srcRate >= 0.25) || !this.a || t >= this.duration - 0.1;
    return vOk && bufOk && aOk;
  }
  _startOrWait() {
    if (this.state === 'ended') { this.seek(0); return; }
    if (!this.wantPlay) { if (this.state !== 'paused') this.setState('seeking'); return; }
    if (this._canStart()) this._begin(); else { this.setState(this.state === 'seeking' ? 'seeking' : 'buffering'); this._stallStart(); }
  }
  _begin() {
    if (!this.wantPlay) return;
    this._stallEnd();
    this.clock.set(this.clock.now()); this.clock.start();
    if (this.audioActive) { this.audio.play(true); }
    this.setState('playing');
  }
  _stallStart() { if (!this.stall.since) { this.stall.since = performance.now(); } }
  _stallEnd() { if (this.stall.since) { this.stall.ms += performance.now() - this.stall.since; this.stall.since = 0; } }
  setVolume(v, m) { this.o.volume = v; this.o.muted = m; if (this.audio) this.audio.setVolume(v, m); }
  setRate(r) { this.o.rate = r; this.clock.setRate(r); if (this.audioActive) this.audio.setUserRate(r); }
  async seek(t) {
    if (!this.ready) { this.o.startTime = t; return; }
    t = Math.max(0, Math.min(t, Math.max(0, this.duration - 0.05)));
    const t0 = performance.now(), play = this.wantPlay;
    this.clock.stop(); if (this.audioActive) this.audio.play(false);
    this.target = t; this.clock.set(t);
    this.setState('seeking'); this.tl.ev('seek', t.toFixed(2));
    this._restart(t, true);
    this.seeks.push({ at: t, t0 }); if (this.seeks.length > 20) this.seeks.shift();
    this.wantPlay = play;
  }
  /** 新代数：放弃旧读取 / 解码 → 重置解码器 → 从目标关键帧重新喂入。绝不重新读取 moov（元数据块受缓存保护） */
  _restart(t, resetVideo) {
    const gen = ++this.gen;
    this.L.cancelStale(gen);
    this.target = t; this.videoEnded = false; this.audioEnded = false; this.audioPushed = false;
    this.vr.clear(); if (this.held) { try { this.held.close(); } catch (_) {} this.held = null; }
    this.preroll = Math.round(t * 1e6); this.lastOutTs = 0;
    const v = this.v; let kf = syncAtOrBefore(v, indexAtDts(v, t)); if (kf < 0) kf = 0;
    if (resetVideo) {
      try { this.vdec.reset(); this.vdec.configure(this.vcfg); } catch (e) { try { this.vdec = new VideoDecoder({ output: (f) => this._onFrame(f), error: (er) => this._onVideoError(er) }); this.vdec.configure(this.vcfg); } catch (er) { this.emit('fatal', er); return; } }
    }
    if (this.audioActive) { this.audio.clear(); try { this.adec.reset(); this._reconfigAudio(); } catch (_) {} }
    this.L.dropFarFrom(v.off[kf], 3 * 1048576, this.L.budget * 0.6); // 旧位置的普通数据成为淘汰首选；元数据 / 关键帧受保护
    this._feedVideo(gen, kf, null);
    this._feedAudio(gen, t);
    this._startOrWait();
  }
  _reconfigAudio() {
    const a = this.a, rate = a.sampleRate || ASC_SF(a.asc), ch = a.channels || 2;
    this.adec.configure(this.adts ? { codec: a.codec, sampleRate: rate, numberOfChannels: ch } : { codec: a.codec, sampleRate: rate, numberOfChannels: ch, description: a.asc });
  }
  _monitor() {
    if (this.destroyed || !this.ready) return;
    const t = this.clock.now(), now = performance.now();
    // 音频时钟软校正
    if (this.state === 'playing' && this.audioActive && this.audioPushed && this.audio.reports) {
      const at = this.audioBase + this.audio.playedSec() - this.audio.latency, drift = at - t;
      if (this.audio.bufferedFrames > 0) { if (Math.abs(drift) > 0.12) this.clock.nudge(drift); else this.clock.nudge(drift * 0.08); }
      // 输出验证：应该在播放，但已输出帧数停止前进 → 尝试恢复 AudioContext；持续失败则交给控制器
      if (this.audio.bufferedFrames > 0) {
        if (this._lastPlayed === this.audio.playedFrames) { if (!this.audioStallSince) this.audioStallSince = now; else if (now - this.audioStallSince > 2500) { this.audioStallSince = now; this.audio.resume().then((ok) => { if (!ok) { this.audioActive = false; this.audioDead = 'AudioContext 无法恢复输出（' + (this.audio.ctx && this.audio.ctx.state) + '）'; this.emit('audio-dead', this.audioDead); } }); } }
        else this.audioStallSince = 0;
      }
      this._lastPlayed = this.audio.playedFrames;
    }
    if (this.state === 'playing') {
      if (this.videoEnded && this.vr.queued === 0 && t >= this.duration - 0.05) { this.clock.stop(); if (this.audioActive) this.audio.play(false); this.setState('ended'); return; }
      const starve = this.vr.queued === 0 && !this.videoEnded && this.lastOutTs / 1e6 <= t + this.vr.frameDur;
      if (starve) { if (!this._starveAt) this._starveAt = now; else if (now - this._starveAt > 150) { this._starveAt = 0; this._enterBuffering(); } } else this._starveAt = 0;
      if (this.audioActive && this.audio.bufferedFrames <= 0 && !this.audioEnded && this.audioPushed && now - (this._abAt || 0) > 400) { this._abAt = now; if (!this._audioUnder) this._audioUnder = now; else if (now - this._audioUnder > 250) { this._audioUnder = 0; this._enterBuffering(); } } else if (this.audio.bufferedFrames > 0) this._audioUnder = 0;
    } else if ((this.state === 'buffering' || this.state === 'seeking') && this.wantPlay) {
      if (this._canStart()) this._begin();
    } else if (this.state === 'seeking' && !this.wantPlay && this.vr.firstDrawn && this.preroll == null) this.setState('paused');
    if (this.state === 'seeking' && this.preroll == null && this.seeks.length) { const s = this.seeks[this.seeks.length - 1]; if (!s.done) { s.done = performance.now() - s.t0; this.emit('seeked', s.done); } }
  }
  _enterBuffering() {
    if (this.state !== 'playing') return;
    this.clock.stop(); if (this.audioActive) this.audio.play(false);
    this.stall.n++; this.stall.need = Math.min(4, 1 + 0.5 * this.stall.n); this._stallStart();
    this.tl.ev('buffering', 'need=' + this.stall.need);
    this.setState('buffering');
  }
  _bindVis() {
    this._vis = () => {
      if (document.hidden) { this._hid = setInterval(() => { if (this.state === 'playing') this.vr.step(this.clock.now(), true); }, 250); }
      else {
        clearInterval(this._hid);
        if (this.audioActive && this.audio) this.audio.resume();
        // 回到前台：如果视频落后音频太多（后台期间解码被限速），从当前位置重新对齐，而不是一次性丢掉大量帧
        if (this.ready && this.state === 'playing' && this.vr.queued === 0) this.seek(this.currentTime());
      }
    };
    document.addEventListener('visibilitychange', this._vis);
  }
  bufferedAhead() { return this.sched ? this.sched.bufferedEnd(this.v, this.clock.now()) : 0; }
  bufferedRanges() { const t = this.clock.now(), e = this.bufferedAhead(); return e > t ? [[t, e]] : []; }
  stats() {
    const now = performance.now(), cnt = (w) => { let n = 0; for (let i = w.length - 1; i >= 0 && now - w[i] < 1000; i--) n++; return n; };
    const v = this.v, a = this.a;
    return {
      engine: 'WebCodecs', codec: v.codec, hw: this.hw, res: Math.round(v.width) + '×' + Math.round(v.height), rot: v.rotation, fps: v.fps, bitrate: v.bitrate + (a ? a.bitrate : 0),
      decIn: cnt(this.inWin), decOut: cnt(this.outWin), present: this.vr.presentFps(), refresh: this.vr.refreshHz,
      dropped: this.vr.dropped, skipped: this.vr.skipped, queued: this.vr.queued, decQ: this.vdec ? this.vdec.decodeQueueSize : 0,
      audio: this.audioMode + (this.audioReason ? '（' + this.audioReason + '）' : ''), actx: this.audio && this.audio.ctx ? this.audio.ctx.state : '--', aBuf: this.audio ? this.audio.bufferedFrames / (this.audio.srcRate || 1) : 0,
      stalls: this.stall.n, stallMs: Math.round(this.stall.ms + (this.stall.since ? performance.now() - this.stall.since : 0)), ahead: this.bufferedAhead() - this.clock.now(), aheadTarget: this.sched ? this.sched.ahead : 0,
      seekMs: this.seeks.length ? this.seeks[this.seeks.length - 1].done || null : null,
    };
  }
  destroy() {
    this.destroyed = true; this.gen++;
    clearInterval(this.mon); clearInterval(this._hid); if (this._vis) document.removeEventListener('visibilitychange', this._vis);
    if (this.sched) this.sched.stop();
    this._killVideo();
    try { if (this.adec && this.adec.state !== 'closed') this.adec.close(); } catch (_) {}
    this.vr.destroy();
    if (this.audio) this.audio.destroy();
  }
}
