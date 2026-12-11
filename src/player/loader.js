/* ============================================================================
 * RangeLoader —— 播放器唯一的数据入口（WebCodecs / MSE / 元数据读取都通过它，再经 Service Worker → Worker → GitHub）
 *
 *   · 缓存粒度 256KB 块；缺失的“相邻连续块”合并成一次 Range 请求（≤ MAX_REQ），不相邻的不合并
 *   · in-flight 合并：同一个块只会被一个请求下载，后来者等待（并把请求提升到更高优先级）
 *   · 优先级：META > KEY(首个随机访问点) > DEPS(首帧依赖) > AUDIO0(起播音频) > PLAY > AHEAD > FAR
 *     低优先级最多占 conc-2 个槽位（至少保留 2 个给紧急请求）；FAR 同时最多 1 个
 *   · seek / 新会话：cancelStale(gen) 放弃旧代数的低优先级预读（排队中的直接丢弃，进行中的 abort）
 *   · 缓存：元数据 / 关键帧块受保护；其余按“离播放位置的距离”淘汰（身后的先淘汰，远处的预读次之）
 *   · 预算随设备内存和 JS 堆压力动态调整；seek 之后旧位置的数据立刻成为淘汰首选
 *   · 速率统计只来自“完整、有效、非重复”的网络请求；缓存命中单独统计，绝不算作下载速度
 * ========================================================================== */
export const PRIO = { META: 0, KEY: 1, DEPS: 2, AUDIO0: 3, PLAY: 4, AHEAD: 5, FAR: 6 };
export const BLK = 256 * 1024;
const MAX_REQ = 4 * 1024 * 1024;

export class RateWindow {
  constructor() { this.s = []; this.peak = 0; this.total = 0; }
  /** 一次完成的传输：把字节按 [t0,t1] 均匀摊开，窗口内的速度 = 重叠部分字节 / 窗口长度（并发传输自然叠加） */
  add(t0, t1, bytes) {
    this.s.push([t0, Math.max(t1, t0 + 1), bytes]); this.total += bytes;
    if (this.s.length > 600) this.s.shift();
    const r = this.rate(t1, 2000);
    if (r != null && bytes >= 128 * 1024 && r > this.peak) this.peak = r;
  }
  rate(now, win) {
    const a = now - win; let b = 0, n = 0;
    for (let i = this.s.length - 1; i >= 0; i--) {
      const [t0, t1, by] = this.s[i];
      if (t1 < a) { if (now - t1 > win * 4) break; continue; }
      const ov = Math.min(t1, now) - Math.max(t0, a);
      if (ov > 0) { b += by * ov / (t1 - t0); n++; }
    }
    return n ? b / (win / 1000) : null; // 没有任何样本 → null（界面显示“--”），不编造数字
  }
}

export class RangeLoader {
  constructor(url, size, o = {}) {
    this.url = url; this.size = size;
    this.conc = o.conc || 6;
    this.mobile = !!o.mobile;
    this.budget = o.budget || 96 * 1024 * 1024;
    this.baseBudget = this.budget;
    this.blocks = new Map(); // idx → { d:Uint8Array, cls:0|1|2, t }   cls: 2=元数据 1=关键帧/首帧依赖 0=普通
    this.bytes = 0;
    this.flying = new Map(); // idx → job
    this.queue = []; this.running = 0; this.lowRunning = 0; this.farRunning = 0; this.seq = 0;
    this.gen = 0; this.playPos = 0; this.ridN = 0; this.destroyed = false;
    this.rx = new RateWindow();
    this.cacheWin = []; // [t, bytes]
    this.st = { reqs: 0, ok: 0, retries: 0, fails: 0, cancelled: 0, rxBytes: 0, wasted: 0, cacheBytes: 0, hitBlocks: 0, missBlocks: 0, joinBlocks: 0, evicted: 0, ttfbMs: 0, ttfbN: 0, last429: 0 };
    this.onError = o.onError || null;
    this.sid = o.sid || '';
    this._ev = 0;
  }
  nb(i) { return Math.min(BLK, this.size - i * BLK); }
  setPlayPos(off) { this.playPos = off; }
  /** 读取 [start,end]（含）。cls: 0 普通 / 1 关键帧 / 2 元数据（受保护，不会被远距离淘汰） */
  async read(start, end, o = {}) {
    if (this.destroyed) throw abortErr();
    end = Math.min(end, this.size - 1);
    if (start > end) return new Uint8Array(0);
    // 内存预算极小时，刚到达的块可能在组装前被淘汰：最多重新获取 2 次，而不是直接失败
    for (let a = 0; ; a++) {
      const waits = this._need(start, end, o.prio ?? PRIO.PLAY, o.cls || 0, o.gen ?? this.gen, o.signal);
      if (waits.length) await Promise.all(waits);
      try { return this._assemble(start, end, o.cls || 0, waits.length === 0 && a === 0); }
      catch (e) { if (a >= 2 || this.destroyed) throw e; }
    }
  }
  /** 预读：不返回数据，失败静默（由真正的 read 重试） */
  prefetch(start, end, o = {}) {
    if (this.destroyed || start > end) return Promise.resolve();
    end = Math.min(end, this.size - 1);
    const w = this._need(start, end, o.prio ?? PRIO.AHEAD, o.cls || 0, o.gen ?? this.gen, o.signal);
    return w.length ? Promise.all(w).then(noop, noop) : Promise.resolve();
  }
  has(start, end) {
    for (let i = Math.floor(start / BLK), j = Math.floor(Math.min(end, this.size - 1) / BLK); i <= j; i++) if (!this.blocks.has(i)) return false;
    return true;
  }
  _need(start, end, prio, cls, gen, signal) {
    const i0 = Math.floor(start / BLK), i1 = Math.floor(end / BLK), waits = [];
    let run = null;
    const flush = () => { if (run) { this._enqueue(run, prio, cls, gen, waits, signal); run = null; } };
    for (let i = i0; i <= i1; i++) {
      const b = this.blocks.get(i);
      if (b) { if (cls > b.cls) b.cls = cls; flush(); continue; }
      const fj = this.flying.get(i);
      if (fj) { // 已有请求在下载：合并，并把它提升到更高优先级
        flush();
        if (prio < fj.prio) { fj.prio = prio; this._sortQ(); }
        if (gen > fj.gen) fj.gen = gen;
        if (cls > fj.cls) fj.cls = cls;
        waits.push(fj.p); this.st.joinBlocks++;
        continue;
      }
      if (run && run.i1 === i - 1 && (run.i1 - run.i0 + 1) * BLK < MAX_REQ) run.i1 = i; else { flush(); run = { i0: i, i1: i }; }
    }
    flush();
    return waits;
  }
  _enqueue(r, prio, cls, gen, waits, signal) {
    const job = { i0: r.i0, i1: r.i1, prio, cls, gen, seq: ++this.seq, ac: new AbortController(), state: 'q', rx: 0, t0: 0 };
    job.p = new Promise((res, rej) => { job.res = res; job.rej = rej; });
    job.p.catch(noop);
    for (let i = r.i0; i <= r.i1; i++) this.flying.set(i, job);
    this.st.missBlocks += r.i1 - r.i0 + 1;
    this.queue.push(job);
    if (signal) signal.addEventListener('abort', () => { if (job.state === 'q' && job.prio >= PRIO.AHEAD) this._drop(job, abortErr()); }, { once: true });
    waits.push(job.p);
    this._sortQ();
    this._pump();
  }
  _sortQ() { this.queue.sort((a, b) => a.prio - b.prio || a.seq - b.seq); }
  _pump() {
    if (this.destroyed) return;
    while (this.running < this.conc && this.queue.length) {
      let pick = -1;
      const lowCap = Math.max(1, this.conc - 2);
      for (let k = 0; k < this.queue.length; k++) {
        const j = this.queue[k];
        if (j.prio >= PRIO.AHEAD && this.lowRunning >= lowCap) continue; // 低优先级不能占满全部槽位
        if (j.prio >= PRIO.FAR && (this.farRunning >= 1 || this.queue.some((x) => x.prio < PRIO.FAR && x.prio >= PRIO.PLAY))) continue;
        pick = k; break;
      }
      if (pick < 0) break;
      const job = this.queue.splice(pick, 1)[0];
      this.running++; if (job.prio >= PRIO.AHEAD) this.lowRunning++; if (job.prio >= PRIO.FAR) this.farRunning++;
      job.low = job.prio >= PRIO.AHEAD; job.far = job.prio >= PRIO.FAR;
      this._run(job);
    }
  }
  _drop(job, err) {
    const k = this.queue.indexOf(job); if (k >= 0) this.queue.splice(k, 1);
    for (let i = job.i0; i <= job.i1; i++) if (this.flying.get(i) === job) this.flying.delete(i);
    job.state = 'x'; job.rej(err); this.st.cancelled++;
  }
  /** seek / 新会话：放弃旧代数的低优先级任务。进行中的任务已收到的字节计入 wasted（不计入下载速度） */
  cancelStale(gen) {
    this.gen = gen;
    for (const job of this.queue.slice()) if (job.gen < gen && job.prio >= PRIO.AHEAD) this._drop(job, abortErr());
    const seen = new Set();
    for (const job of this.flying.values()) {
      if (seen.has(job)) continue; seen.add(job);
      if (job.state === 'run' && job.gen < gen && job.prio >= PRIO.AHEAD) job.ac.abort();
    }
  }
  async _run(job) {
    job.state = 'run'; job.t0 = performance.now();
    const start = job.i0 * BLK, end = Math.min((job.i1 + 1) * BLK, this.size) - 1, len = end - start + 1;
    let err = null, buf = null;
    for (let a = 0; a < 4 && !this.destroyed; a++) {
      try { buf = await this._fetch(job, start, end, len, a); err = null; break; }
      catch (e) {
        err = e;
        if (job.ac.signal.aborted || e.fatal || this.destroyed) break;
        if (a < 3) { this.st.retries++; if (e.status === 429) this.st.last429 = Date.now(); await sleep(Math.min(4000, (e.retryAfter || 250 * 2 ** a) + Math.random() * 150)); }
      }
    }
    this.running--; if (job.low) this.lowRunning--; if (job.far) this.farRunning--;
    for (let i = job.i0; i <= job.i1; i++) if (this.flying.get(i) === job) this.flying.delete(i);
    if (buf) {
      const t1 = performance.now();
      for (let i = job.i0; i <= job.i1; i++) {
        const o = (i - job.i0) * BLK;
        this._put(i, buf.subarray(o, o + this.nb(i)), job.cls);
      }
      this.rx.add(job.t0, t1, len); this.st.rxBytes += len; this.st.ok++;
      job.state = 'ok'; job.res();
      setTimeout(() => { if (!this.destroyed) this._evict(); }, 0); // 让等待者先组装数据，再淘汰
    } else {
      job.state = 'err';
      if (job.ac.signal.aborted) { this.st.cancelled++; this.st.wasted += job.rx; job.rej(abortErr()); }
      else { this.st.fails++; this.st.wasted += job.rx; if (this.onError) this.onError(err); job.rej(err || new Error('读取失败')); }
    }
    this._pump();
  }
  async _fetch(job, start, end, len, attempt) {
    const rid = 'pg' + (++this.ridN).toString(36) + (attempt ? 'r' + attempt : '');
    this.st.reqs++;
    const t0 = performance.now();
    let idle = null, timedOut = false;
    const kick = () => { clearTimeout(idle); idle = setTimeout(() => { timedOut = true; job.ac.abort(); }, 25000); };
    kick();
    try {
      const res = await fetch(this.url, { headers: { Range: 'bytes=' + start + '-' + end, 'X-Gp-Sw': '1', 'X-Gp-Req': rid }, credentials: 'same-origin', signal: job.ac.signal });
      if (res.status !== 206) {
        const er = new Error('HTTP ' + res.status); er.status = res.status;
        if (res.status === 200) { er.fatal = true; er.message = '服务器忽略了 Range 请求（返回 200）'; }
        else if (res.status === 416 || res.status === 401 || res.status === 403 || res.status === 400) er.fatal = true;
        const ra = parseFloat(res.headers.get('Retry-After') || ''); if (ra > 0) er.retryAfter = Math.min(8000, ra * 1000);
        try { await res.body.cancel(); } catch (_) {}
        throw er;
      }
      const cr = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('Content-Range') || '');
      if (!cr || +cr[1] !== start || +cr[2] !== end || +cr[3] !== this.size) { const er = new Error('Content-Range 与请求不一致'); er.fatal = false; try { await res.body.cancel(); } catch (_) {} throw er; }
      this.st.ttfbMs += performance.now() - t0; this.st.ttfbN++;
      const out = new Uint8Array(len); let n = 0;
      const rd = res.body.getReader();
      for (;;) {
        const { done, value } = await rd.read();
        if (done) break;
        if (n + value.length > len) throw new Error('响应数据多于请求范围');
        out.set(value, n); n += value.length; job.rx = n; kick();
      }
      if (n !== len) throw new Error('数据不完整（' + n + '/' + len + '）'); // 不缓存不完整数据
      return out;
    } catch (e) {
      if (timedOut) { const er = new Error('读取超时（25 秒没有数据）'); er.timeout = true; throw er; }
      throw e;
    } finally { clearTimeout(idle); }
  }
  _put(i, d, cls) {
    if (this.blocks.has(i)) return;
    this.blocks.set(i, { d, cls, t: performance.now() });
    this.bytes += d.length;
  }
  _assemble(start, end, cls, hit) {
    const i0 = Math.floor(start / BLK), i1 = Math.floor(end / BLK), out = new Uint8Array(end - start + 1);
    let o = 0;
    for (let i = i0; i <= i1; i++) {
      const b = this.blocks.get(i);
      if (!b) throw new Error('缓存块丢失（内存压力）');
      if (cls > b.cls) b.cls = cls;
      b.t = performance.now();
      const s = i === i0 ? start - i * BLK : 0, e = i === i1 ? end - i * BLK + 1 : b.d.length;
      out.set(b.d.subarray(s, e), o); o += e - s;
    }
    if (hit) { this.st.hitBlocks += i1 - i0 + 1; this.st.cacheBytes += out.length; this.cacheWin.push([performance.now(), out.length]); if (this.cacheWin.length > 300) this.cacheWin.shift(); }
    return out;
  }
  cacheRate(now) {
    const a = now - 2000; let b = 0, n = 0;
    for (let i = this.cacheWin.length - 1; i >= 0 && this.cacheWin[i][0] >= a; i--) { b += this.cacheWin[i][1]; n++; }
    return n ? b / 2 : null;
  }
  /** 预算：设备内存 × 页面堆压力。内存吃紧时缩小，淘汰随即发生 */
  tuneBudget() {
    let b = this.baseBudget;
    const pm = performance.memory;
    if (pm && pm.jsHeapSizeLimit) { const r = pm.usedJSHeapSize / pm.jsHeapSizeLimit; if (r > 0.85) b *= 0.4; else if (r > 0.7) b *= 0.65; }
    this.budget = Math.max(24 * 1024 * 1024, Math.round(b));
    return this.budget;
  }
  _evict() {
    if (this.bytes <= this.budget) return;
    const pos = this.playPos, ents = [];
    for (const [i, b] of this.blocks) {
      if (b.cls >= 2) continue; // 元数据始终保留
      const off = i * BLK, behind = pos - off;
      // 分数越大越先淘汰：身后的数据（越久越先）> 很远的前方 > 近处前方；关键帧块（cls 1）多给一倍保护
      let sc = behind > 0 ? 1e9 + behind : Math.max(0, off - pos) * 0.5;
      if (b.cls === 1) sc *= 0.1;
      ents.push([sc, i]);
    }
    ents.sort((a, b) => b[0] - a[0]);
    const target = this.budget * 0.9;
    for (const [, i] of ents) {
      if (this.bytes <= target) break;
      const b = this.blocks.get(i); this.bytes -= b.d.length; this.blocks.delete(i); this.st.evicted++;
    }
  }
  /** seek 之后：旧位置前后的普通块立刻成为淘汰首选（元数据 / 关键帧块保留） */
  dropFarFrom(off, keepBehind, keepAhead) {
    for (const [i, b] of this.blocks) {
      if (b.cls >= 1) continue;
      const o = i * BLK;
      if (o < off - keepBehind || o > off + keepAhead) { this.bytes -= b.d.length; this.blocks.delete(i); this.st.evicted++; }
    }
  }
  snapshot(now) {
    return {
      cacheBytes: this.bytes, budget: this.budget, blocks: this.blocks.size, flying: this.flying.size, queued: this.queue.length, running: this.running,
      rxNow: this.rx.rate(now, 2000), rxAvg: this.rx.rate(now, 10000), rxPeak: this.rx.peak || null, rxTotal: this.rx.total, cacheNow: this.cacheRate(now),
      ...this.st, hitRate: this.st.hitBlocks + this.st.missBlocks ? this.st.hitBlocks / (this.st.hitBlocks + this.st.missBlocks + this.st.joinBlocks) : 0,
      ttfbAvg: this.st.ttfbN ? this.st.ttfbMs / this.st.ttfbN : null,
    };
  }
  destroy() {
    this.destroyed = true;
    for (const j of this.queue.slice()) this._drop(j, abortErr());
    const seen = new Set();
    for (const j of this.flying.values()) if (!seen.has(j)) { seen.add(j); j.ac.abort(); }
    this.blocks.clear(); this.bytes = 0;
  }
}
const noop = () => {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function abortErr() { const e = new Error('aborted'); e.name = 'AbortError'; return e; }
