/* ============================================================================
 * PrefetchScheduler：自适应预读
 *   · 前瞻时长 = 桌面 8s / 手机 6s 起步；实测下载速度不足码率的 2.5 倍时拉长（≤ 30s），再受“缓存预算 × 55%”的字节上限约束
 *   · 视频、音频各自独立的并发上限（桌面 5 / 1，手机 3 / 1；码率很高且速度够时桌面视频最多 6，音频 2）
 *   · 远距离预读（FAR）只在没有更紧急任务时才会占用 1 个槽位，不会把缓存填满
 *   · 预读窗口以播放位置为中心每 300ms 重新计算；seek 后旧窗口自动失效（loader.cancelStale）
 *   · 只下载“还没有缓存、也没有在途”的片段；由 loader 的 in-flight 合并保证不会重复下载
 * ========================================================================== */
import { PRIO } from './loader.js';
import { indexAtDts, byteRange } from './mp4.js';

const PIECE = 2 * 1024 * 1024;
export class PrefetchScheduler {
  constructor(loader, mp4, o = {}) {
    this.L = loader; this.m = mp4; this.mobile = !!o.mobile; this.getT = o.getT; this.getGen = o.getGen;
    this.fly = { video: 0, audio: 0 }; this.timer = 0; this.ahead = 0; this.lastPlan = null; this.paused = false;
  }
  start() { this.stop(); this.timer = setInterval(() => this.tick(), 300); this.tick(); }
  stop() { clearInterval(this.timer); this.timer = 0; }
  bitrate() { const v = this.m.video, a = this.m.audio; return (v ? v.bitrate : 0) + (a ? a.bitrate : 0); }
  aheadSec() {
    let s = this.mobile ? 6 : 8;
    const B = this.bitrate(), R = this.L.rx.rate(performance.now(), 8000);
    if (R != null && B > 0) { const k = R * 8 / B; if (k < 1.2) s *= 2.5; else if (k < 2.5) s *= 1.6; }
    if (B > 60e6 && !this.mobile) s = Math.max(s, 10);
    s = Math.min(30, s);
    const cap = this.L.budget * 0.55;
    if (B > 0) s = Math.min(s, cap * 8 / B);
    return Math.max(2, s);
  }
  limits() {
    const B = this.bitrate();
    return this.mobile ? { video: 3, audio: 1 } : { video: B > 80e6 ? 6 : 5, audio: B > 40e6 ? 2 : 1 };
  }
  /** 从 t 开始，连续已缓存的时长（以样本为粒度抽样检查，足够用于 UI 与卡顿判断） */
  bufferedEnd(track, t) {
    if (!track || !track.samples) return t;
    let i = indexAtDts(track, t), last = t;
    const step = Math.max(1, Math.floor(track.fps / 4) || 4);
    for (; i < track.samples; i += step) {
      const a = track.off[i], b = a + track.sizes[i] - 1;
      if (!this.L.has(a, b)) break;
      last = (track.dts[i] - track.shift) / track.timescale;
    }
    return i >= track.samples ? track.durationSec : last;
  }
  tick() {
    if (this.paused || this.L.destroyed) return;
    const t = this.getT(), gen = this.getGen();
    this.L.tuneBudget();
    this.ahead = this.aheadSec();
    const lim = this.limits();
    const tracks = [['video', this.m.video], ['audio', this.m.audio]];
    for (const [kind, tr] of tracks) {
      if (!tr || !tr.samples) continue;
      const i0 = indexAtDts(tr, t), i1 = Math.min(tr.samples - 1, indexAtDts(tr, t + this.ahead));
      const [a, b] = byteRange(tr, i0, i1);
      if (kind === 'video') this.L.setPlayPos(a);
      const span = Math.max(1, b - a);
      for (let p = a; p <= b && this.fly[kind] < lim[kind]; p += PIECE) {
        const e = Math.min(b, p + PIECE - 1);
        if (this.L.has(p, e)) continue;
        const frac = (p - a) / span, tt = frac * this.ahead;
        const prio = tt < 1.5 ? PRIO.PLAY : tt < this.ahead * 0.7 ? PRIO.AHEAD : PRIO.FAR;
        this.fly[kind]++;
        this.L.prefetch(p, e, { prio, gen, cls: 0 }).then(() => { this.fly[kind]--; }, () => { this.fly[kind]--; });
      }
    }
  }
}
