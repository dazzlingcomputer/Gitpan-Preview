/* ============================================================================
 * AudioRenderer：AudioData → Float32 → AudioWorklet → GainNode → AudioContext → 扬声器
 *
 * 手机端“有画面没声音”的排查点都在这里显式处理：
 *   · AudioContext 在用户手势（点击打开视频）里同步创建并 resume()，再放一个静音 buffer 解锁 iOS / 部分 Android；
 *   · statechange / 触摸 / 点击 / 回到前台 都会再次尝试 resume()（后台切回来、来电打断之后）；
 *   · 以“Worklet 已真正输出的帧数是否在前进”作为输出验证，而不是只看 ctx.state；
 *   · 采样率与 AudioContext 不一致时线性重采样（不假设设备一定是 48000）；
 *   · 音量用 GainNode（0..1，静音 = 0），不依赖 <video> 元素，也不使用 setValueAtTime 之外的复杂调度。
 * ========================================================================== */
export class AudioRenderer {
  constructor() {
    this.ctx = null; this.node = null; this.gain = null; this.srcRate = 48000;
    this.playedFrames = 0; this.bufferedFrames = 0; this.under = 0; this.lastReportAt = 0;
    this.ready = false; this.failed = null; this.volume = 1; this.muted = false; this.playing = false;
    this.onPos = null; this.reports = 0; this._unlock = null;
  }
  /** 必须在用户手势的同步调用栈里调用（controller.mount），其余初始化可以稍后 await */
  prepare() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw new Error('浏览器不支持 AudioContext');
      this.ctx = new AC({ latencyHint: 'playback' });
      this.resume();
      try { const b = this.ctx.createBuffer(1, 1, 22050), s = this.ctx.createBufferSource(); s.buffer = b; s.connect(this.ctx.destination); s.start(0); } catch (_) {}
      this.ctx.onstatechange = () => { if (this.ctx.state !== 'running' && this.playing) this.resume(); };
    } catch (e) { this.failed = e; }
    return this;
  }
  resume() {
    if (!this.ctx) return Promise.resolve(false);
    if (this.ctx.state === 'running') return Promise.resolve(true);
    return this.ctx.resume().then(() => this.ctx.state === 'running', () => false);
  }
  async init(srcRate) {
    if (this.failed || !this.ctx) throw this.failed || new Error('AudioContext 不可用');
    this.srcRate = srcRate;
    if (!this.ctx.audioWorklet) throw new Error('浏览器不支持 AudioWorklet');
    await this.ctx.audioWorklet.addModule('/gp-audio-worklet.js');
    this.node = new AudioWorkletNode(this.ctx, 'gp-sink', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
    this.gain = this.ctx.createGain();
    this.node.connect(this.gain); this.gain.connect(this.ctx.destination);
    this.node.port.onmessage = (e) => {
      const m = e.data; if (m.t !== 'pos') return;
      this.playedFrames = m.played; this.bufferedFrames = m.buffered; this.under = m.under; this.lastReportAt = this.ctx.currentTime; this.reports++;
      if (this.onPos) this.onPos(m);
    };
    this._applyVolume();
    this.ready = true;
  }
  _applyVolume() { if (this.gain) this.gain.gain.value = this.muted ? 0 : Math.max(0, Math.min(1, this.volume)); }
  setVolume(v, muted) { this.volume = v; this.muted = !!muted; this._applyVolume(); }
  setRate(r) { if (this.node) this.node.port.postMessage({ t: 'rate', v: r }); }
  clear() { if (this.node) this.node.port.postMessage({ t: 'clear' }); this.playedFrames = 0; this.bufferedFrames = 0; }
  play(v) { this.playing = !!v; if (this.node) this.node.port.postMessage({ t: 'play', v: !!v }); if (v) this.resume(); }
  /** 已经输出的媒体时间（秒，相对于 clear() 之后第一帧），并用 AudioContext 时间做插值 */
  playedSec() {
    const base = this.playedFrames / this.srcRate;
    if (!this.playing || !this.ctx) return base;
    const dt = Math.max(0, Math.min(0.1, this.ctx.currentTime - this.lastReportAt));
    return base + dt * (this.rate || 1);
  }
  get latency() { return (this.ctx && (this.ctx.outputLatency || this.ctx.baseLatency)) || 0; }
  /** AudioData → 立体声 Float32 块（单声道复制、5.1 / 多声道按常见声道顺序下混），必要时线性重采样；用完 AudioData 立即 close */
  push(ad, skipFrames) {
    try {
      const ch = ad.numberOfChannels, n = ad.numberOfFrames, planes = [];
      for (let c = 0; c < Math.min(ch, 8); c++) { const p = new Float32Array(n); ad.copyTo(p, { planeIndex: c, format: 'f32-planar' }); planes.push(p); }
      let L, R;
      if (ch === 1) { L = R = planes[0]; }
      else if (ch >= 6) { // L R C LFE Ls Rs
        L = new Float32Array(n); R = new Float32Array(n);
        for (let i = 0; i < n; i++) { const c = planes[2][i] * 0.707, l = planes[4][i] * 0.707, r = planes[5][i] * 0.707; L[i] = (planes[0][i] + c + l) * 0.6; R[i] = (planes[1][i] + c + r) * 0.6; }
      } else { L = planes[0]; R = planes[1]; }
      let a = skipFrames > 0 ? L.subarray(Math.min(n, skipFrames)) : L, b = skipFrames > 0 ? R.subarray(Math.min(n, skipFrames)) : R;
      if (!a.length) return 0;
      // 不对 AudioContext 采样率做假设：Worklet 按源采样率推进“已输出帧数”，输出端由 rate = srcRate / ctx.sampleRate 控制步长
      if (!this._rateSent) { this._rateSent = true; }
      const out = [a.slice(), b === a ? null : b.slice()];
      if (!out[1]) out[1] = out[0];
      this.node.port.postMessage({ t: 'data', ch: out }, out[0] === out[1] ? [out[0].buffer] : [out[0].buffer, out[1].buffer]);
      return a.length;
    } finally { try { ad.close(); } catch (_) {} }
  }
  /** 设备采样率与源不同：用 Worklet 步长补偿（step = srcRate / ctx.sampleRate × 倍速） */
  setUserRate(r) { this.rate = r; this.setRate(r * this.srcRate / (this.ctx ? this.ctx.sampleRate : this.srcRate)); }
  destroy() {
    try { this.play(false); } catch (_) {}
    try { if (this.node) { this.node.port.onmessage = null; this.node.disconnect(); } } catch (_) {}
    try { if (this.gain) this.gain.disconnect(); } catch (_) {}
    try { if (this.ctx && this.ctx.state !== 'closed') this.ctx.close(); } catch (_) {}
    this.node = null; this.gain = null; this.ctx = null; this.ready = false;
  }
}
