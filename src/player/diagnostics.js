/* ============================================================================
 * 诊断：初始化时间线（5 段）+ 网络速度（四个口径分开统计）
 *
 *   初始化时间线：文件信息读取 → MP4 元数据解析 → 首个关键帧读取 → 解码器初始化 → 首帧解码与呈现
 *   网络口径：
 *     用户网络吞吐   —— 浏览器实际收到的有效字节（来自 Service Worker 的网络请求统计；没有 SW 时来自播放器自己的完整请求）
 *     上游吞吐       —— Worker → GitHub，来自 Worker 对每个上游请求的真实计时（/api/media-stats），缓存命中不计入
 *     缓存读取       —— 直接从内存缓存读出的字节速率，不是网络流量
 *     视频码率       —— 从样本表计算的真实平均码率
 *   没有有效样本时一律显示“--”，不会显示虚假速度。
 * ========================================================================== */
export const STAGES = [
  ['file', '1. 文件信息读取', '文件大小、分片数量、编码信息'],
  ['meta', '2. MP4 元数据解析', '读取 moov、轨道和样本表'],
  ['key', '3. 首个关键帧读取', '参数集（VPS/SPS/PPS）和首个随机访问点'],
  ['dec', '4. 解码器初始化', 'VideoDecoder / AudioDecoder'],
  ['frame', '5. 首帧解码与呈现', '从样本输入到画面显示'],
];
export class Timeline {
  constructor() { this.t0 = performance.now(); this.s = {}; this.events = []; }
  begin(k, note) { this.s[k] = { a: performance.now() - this.t0, b: null, note: note || '' }; }
  end(k, note) { const s = this.s[k] || (this.s[k] = { a: performance.now() - this.t0, b: null, note: '' }); s.b = performance.now() - this.t0; if (note) s.note = note; }
  fail(k, msg) { const s = this.s[k] || (this.s[k] = { a: performance.now() - this.t0, b: null, note: '' }); s.err = msg; s.b = performance.now() - this.t0; }
  note(k, note) { if (this.s[k]) this.s[k].note = note; }
  ev(name, info) { this.events.push({ t: Math.round(performance.now() - this.t0), name, info }); if (this.events.length > 80) this.events.shift(); }
  total() { const f = this.s.frame; return f && f.b != null ? f.b : null; }
  rows() { return STAGES.map(([k, name, desc]) => { const s = this.s[k]; return { k, name, desc, ms: s && s.b != null ? Math.round(s.b - s.a) : null, running: !!(s && s.b == null), err: s && s.err, note: s ? s.note : '' }; }); }
}
export const fmtMbps = (bps) => (bps == null || !isFinite(bps) ? '--' : (bps * 8 / 1e6).toFixed(bps * 8 < 1e7 ? 2 : 1) + ' Mbps');
export const fmtMBps = (bps) => (bps == null || !isFinite(bps) ? '--' : (bps / 1048576).toFixed(2) + ' MB/s');
export const fmtMB = (b) => (b == null ? '--' : (b / 1048576).toFixed(1) + ' MB');
export const fmtMs = (ms) => (ms == null ? '--' : ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : Math.round(ms) + ' ms');

/** 网络统计采集器：定期向 SW / Worker 取数；调用方只在“统计面板打开”或播放中低频使用 */
export class NetProbe {
  constructor(loader) { this.L = loader; this.sw = null; this.worker = null; this.busy = false; this.timer = 0; }
  start() { this.stop(); this.timer = setInterval(() => this.poll(), 1500); this.poll(); }
  stop() { clearInterval(this.timer); this.timer = 0; }
  async poll() {
    if (this.busy) return; this.busy = true;
    try {
      const ctl = navigator.serviceWorker && navigator.serviceWorker.controller;
      const p1 = ctl ? new Promise((res) => {
        const tm = setTimeout(() => { navigator.serviceWorker.removeEventListener('message', on); res(null); }, 1200);
        function on(ev) { if (ev.data && ev.data.t === 'stats') { clearTimeout(tm); navigator.serviceWorker.removeEventListener('message', on); res(ev.data.v); } }
        navigator.serviceWorker.addEventListener('message', on); try { ctl.postMessage({ t: 'stats' }); } catch (_) { res(null); }
      }) : Promise.resolve(null);
      const p2 = fetch('/api/media-stats?trace=0', { credentials: 'same-origin', cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      const [sw, wk] = await Promise.all([p1, p2]);
      if (sw && sw.net) this.sw = sw; if (wk) this.worker = wk;
    } finally { this.busy = false; }
  }
  /** 汇总成界面使用的数字。所有值为字节/秒，null = 没有有效样本 */
  speeds() {
    const now = performance.now(), L = this.L.snapshot(now), swn = this.sw && this.sw.net, up = this.worker && this.worker.upstreamSpeed;
    const viaSw = !!(swn && swn.rxN);
    const conn = navigator.connection || null;
    return {
      source: viaSw ? 'Service Worker（Worker→浏览器）' : '播放器（完整有效请求）',
      now: viaSw ? swn.rxNow : L.rxNow, avg: viaSw ? swn.rxAvg : L.rxAvg, peak: viaSw ? swn.peakRx || null : L.rxPeak,
      validBytes: viaSw ? swn.rxB : L.rxTotal,
      cacheNow: L.cacheNow != null ? L.cacheNow : (swn ? swn.cacheNow : null),
      upstream: up && up.avgBps ? up.avgBps : null, upstreamPeak: up && up.peakBps ? up.peakBps : null, upstreamTtfb: up ? up.ttfbMs : null, upstreamReqs: up ? up.reqs : null,
      conn: conn ? { type: conn.effectiveType || '', down: conn.downlink || null, rtt: conn.rtt || null, save: !!conn.saveData } : null,
      loader: L,
    };
  }
}
