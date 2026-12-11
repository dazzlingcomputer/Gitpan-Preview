/* ============================================================================
 * VideoRenderer：基于 requestAnimationFrame 的呈现调度（WebCodecs）
 *
 *   · 画布尺寸只在“视频尺寸 / 旋转 / 容器大小”变化时调整一次（不是每帧）；绘制使用 drawImage(VideoFrame)，不做额外格式转换 / 复制
 *   · 每个 rAF：取“展示时间 ≤ 播放时钟”的最后一帧绘制，更早的帧关闭（VideoFrame.close()）——close 是释放解码器帧池的唯一方式
 *   · 区分四种帧率：解码输入 / 解码输出 / 实际呈现（canvas 绘制）/ 显示器刷新率
 *   · 120fps 视频在 60Hz 屏幕上：约一半的帧永远不会被显示，这是“显示跳过”(displaySkipped)，不是“丢帧”；
 *     只有“已经迟到超过 2 个刷新周期还没来得及显示”的帧才算 dropped（渲染跟不上）
 * ========================================================================== */
export class VideoRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.g = canvas.getContext('2d', { alpha: false, desynchronized: true }) || canvas.getContext('2d');
    this.q = []; this.last = null; this.vw = 0; this.vh = 0; this.rot = 0; this.cw = 0; this.ch = 0;
    this.present = 0; this.dropped = 0; this.skipped = 0; this.closedTotal = 0;
    this.pw = []; this.refreshHz = 0; this._raf = 0; this._rafT = 0; this._deltas = [];
    this.clock = null; this.frameDur = 1 / 30; this.onFirst = null; this.running = false; this.firstDrawn = false;
    this.onFrame = null; this.maxOut = 16; this.lastDrawTs = -1;
    this.ro = null; this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this._tick = this._tick.bind(this);
  }
  setVideo(w, h, rot, fps) {
    this.vw = w; this.vh = h; this.rot = rot || 0; this.frameDur = fps > 0 ? 1 / fps : 1 / 30;
    this._layout();
  }
  observe(box) {
    if (window.ResizeObserver) { this.ro = new ResizeObserver(() => this._layout()); this.ro.observe(box); }
    this.box = box;
  }
  _layout() {
    if (!this.vw) return;
    const swap = this.rot === 90 || this.rot === 270, dw = swap ? this.vh : this.vw, dh = swap ? this.vw : this.vh;
    const b = this.box ? this.box.getBoundingClientRect() : null;
    // 画布内部分辨率 = min(视频分辨率, 容器像素大小 × dpr)：4K 视频在 1080p 窗口里不必绘制 3840×2160
    let w = dw, h = dh;
    if (b && b.width > 0 && b.height > 0) {
      const k = Math.min(1, (b.width * this.dpr) / dw, (b.height * this.dpr) / dh);
      if (k < 1) { w = Math.max(2, Math.round(dw * k)); h = Math.max(2, Math.round(dh * k)); }
    }
    w = Math.min(w, 3840); h = Math.min(h, 3840);
    if (w !== this.cw || h !== this.ch) { this.cw = this.canvas.width = w; this.ch = this.canvas.height = h; this.lastDrawTs = -1; this.redraw(); }
  }
  push(frame) { this.q.push(frame); }
  get queued() { return this.q.length; }
  clear() { for (const f of this.q) this._close(f); this.q = []; }
  _close(f) { try { f.close(); } catch (_) {} this.closedTotal++; }
  start(clock) { this.clock = clock; if (!this.running) { this.running = true; this._raf = requestAnimationFrame(this._tick); } }
  stop() { this.running = false; cancelAnimationFrame(this._raf); }
  _draw(f) {
    const g = this.g, w = this.cw, h = this.ch;
    g.setTransform(1, 0, 0, 1, 0, 0);
    if (this.rot === 90) g.setTransform(0, 1, -1, 0, w, 0);
    else if (this.rot === 180) g.setTransform(-1, 0, 0, -1, w, h);
    else if (this.rot === 270) g.setTransform(0, -1, 1, 0, 0, h);
    const sw = this.rot === 90 || this.rot === 270;
    g.drawImage(f, 0, 0, sw ? h : w, sw ? w : h);
    this.lastDrawTs = f.timestamp;
  }
  redraw() { if (this.last) { try { this._draw(this.last); } catch (_) {} } }
  _tick(now) {
    if (!this.running) return;
    this._raf = requestAnimationFrame(this._tick);
    if (this._rafT) { const d = now - this._rafT; if (d > 2 && d < 100) { this._deltas.push(d); if (this._deltas.length > 90) { this._deltas.shift(); const s = this._deltas.slice().sort((a, b) => a - b); this.refreshHz = Math.round(1000 / s[s.length >> 1]); } } }
    this._rafT = now;
    this.step(this.clock ? this.clock.now() : 0);
  }
  /** 也在后台标签页由定时器调用（rAF 暂停时）：只推进队列、不绘制 */
  step(t, noDraw) {
    const q = this.q; let pick = -1;
    const us = t * 1e6, lateLimit = Math.max(2 / Math.max(30, this.refreshHz || 60), this.frameDur * 2) * 1e6;
    for (let i = 0; i < q.length; i++) { if (q[i].timestamp <= us + 1000) pick = i; else break; }
    if (pick < 0) return false;
    for (let i = 0; i < pick; i++) { // 被越过的帧：从未显示
      if (us - q[i].timestamp > lateLimit) this.dropped++; else this.skipped++;
      this._close(q[i]);
    }
    const f = q[pick];
    q.splice(0, pick + 1);
    if (!noDraw && f.timestamp !== this.lastDrawTs) {
      try { this._draw(f); this.present++; this.pw.push(performance.now()); if (this.pw.length > 240) this.pw.shift(); } catch (_) {}
      if (!this.firstDrawn) { this.firstDrawn = true; if (this.onFirst) this.onFirst(); }
    }
    if (this.last) this._close(this.last);
    this.last = f;
    if (this.onFrame) this.onFrame(f.timestamp / 1e6);
    return true;
  }
  presentFps() {
    const now = performance.now(); let n = 0;
    for (let i = this.pw.length - 1; i >= 0 && now - this.pw[i] < 1000; i--) n++;
    return n;
  }
  destroy() {
    this.stop(); this.clear();
    if (this.last) { this._close(this.last); this.last = null; }
    if (this.ro) this.ro.disconnect();
  }
}
