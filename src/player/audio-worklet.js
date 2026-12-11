/* AudioWorklet 处理器（作为 /gp-audio-worklet.js 由 Worker 提供，不经过打包）。
 * 主线程把解码后的 Float32 声道块通过 port 送进来；这里按 rate 重采样输出，并定期回报“已经真正输出的源帧数”——这是音频主时钟。 */
class GPSink extends AudioWorkletProcessor {
  constructor() {
    super();
    this.q = []; this.pos = 0; this.played = 0; this.buffered = 0; this.playing = false; this.rate = 1;
    this.under = 0; this.since = 0; this.frac = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.t === 'data') { this.q.push(m.ch); this.buffered += m.ch[0].length; }
      else if (m.t === 'clear') { this.q = []; this.pos = 0; this.played = 0; this.buffered = 0; this.frac = 0; this.since = 0; }
      else if (m.t === 'play') this.playing = !!m.v;
      else if (m.t === 'rate') this.rate = m.v > 0 ? m.v : 1;
    };
  }
  process(inputs, outputs) {
    const out = outputs[0], n = out[0].length, L = out[0], R = out[1] || out[0];
    let w = 0;
    if (this.playing) {
      const step = this.rate;
      while (w < n && this.q.length) {
        const blk = this.q[0], len = blk[0].length, a = blk[0], b = blk[1] || blk[0];
        while (w < n && this.pos < len) {
          const i = this.pos | 0, f = this.pos - i, j = i + 1 < len ? i + 1 : i;
          L[w] = a[i] + (a[j] - a[i]) * f; R[w] = b[i] + (b[j] - b[i]) * f;
          w++; this.pos += step; this.played += step;
        }
        if (this.pos >= len) { this.pos -= len; this.buffered -= len; this.q.shift(); }
      }
      if (w < n && this.buffered <= 0) this.under++;
    }
    for (let i = w; i < n; i++) { L[i] = 0; R[i] = 0; }
    this.since += n;
    if (this.since >= 2048) { this.since = 0; this.port.postMessage({ t: 'pos', played: this.played, buffered: Math.max(0, this.buffered - this.pos), under: this.under }); }
    return true;
  }
}
registerProcessor('gp-sink', GPSink);
