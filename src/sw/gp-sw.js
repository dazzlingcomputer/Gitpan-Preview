/* Gitpan 媒体加速（Service Worker） v3
 * 拦截 <video> / <audio> 发起的 Range 请求，拆成与 GitHub 20MB 分片对齐的小分段（1 / 2 / 4MB，由页面按设备决定），
 * 并发下载并缓存在内存里。
 *
 * v3 相比 v2 的关键变化（0.1.3b）：
 *  - 响应只包含“已经在内存里的数据”：先等第一个分段就绪，再返回一个有界的 206（Content-Range 如实描述返回的部分，
 *    浏览器会自动继续请求后面的部分）。因此响应头发出之后不会再因为后面的分段失败而被掐断；
 *  - 失败后的兜底不再是原样转发（bytes=0- 会变成整文件长流），而是有界的直连 Range，并计入统计和原因；
 *  - 每次请求有 requestId（SW 生成，随分段请求以 X-Gp-Req 发给 Worker），SW 保留最近的追踪记录，可与 Worker 日志按 id 关联；
 *  - 播放会话 sid、拖动代数 gen：旧会话的 release / seek 提示、旧请求的完成都不会改变新会话的位置与预读；
 *  - 优先级：当前位置需要 > 拖动目标 > 即将播放 > 普通预读 > 远距离；低优先级任务最多占用 并发-1 个槽位，永远给紧急请求留一个；
 *  - 分段下载有首字节超时和空闲超时，不再“整段 30 秒 × 3 次”地空等；每个响应都校验 206 / Content-Range / 长度；
 *  - 预读窗口按“码率 / 下载速度”自适应；统计新增：兜底直连、绕过原因、预读命中、被抢占、当前活动任务、SW 运行时长。
 * 缓存只在 SW 内存里，浏览器随时可能结束 SW（计数也随之清零，snapshot 里的 up 是本实例已运行毫秒数）。 */
'use strict';
var SWV = 3;
var MB = 1048576;
var TTFB_MS = 10000, IDLE_MS = 8000, READY_MS = 20000, DIRECT_MS = 20000, CAP_DIRECT = 4 * MB;
var P_NEED = 0, P_SEEK = 10, P_AHEAD = 100, P_BULK = 1000, P_FAR = 2000;
var capBytes = 48 * MB; // 缓存上限（页面可通过消息调低，例如内存紧张时）
var curConc = 4;
var curAuto = false, autoConc = 3; // au=1（音乐播放器）：并发数按实测下载速度自动增减
/** 按总吞吐（单段速度 × 并发中的分段数）决定目标线程数，每次最多调整 1；省流量 / 2G·3G 限制为 2 */
function tuneConc(ok) {
  if (!ok) { autoConc = Math.max(1, Math.floor(autoConc / 2)); return; }
  var total = net.kbps * Math.max(1, running);
  var target = total < 250 ? 2 : total < 1200 ? 3 : total < 4000 ? 4 : total < 9000 ? 6 : 8;
  var c = self.navigator && self.navigator.connection;
  if (c && (c.saveData || /(^|-)(2g|3g)$/.test(c.effectiveType || ''))) target = Math.min(target, 2);
  autoConc += target > autoConc ? 1 : (target < autoConc ? -1 : 0);
}
var files = new Map(); // 文件键 -> 文件状态
var ents = new Map(); // 文件键|分段大小|序号 -> 分段条目
var queue = []; // 等待下载的条目
var running = 0, lowRunning = 0;
var bytes = 0; // 已缓存的字节数（仅 state = done 的条目）
var pendingKf = new Map();
var st = { req: 0, seg: 0, segBytes: 0, hit: 0, miss: 0, aborted: 0, evict: 0, seeks: 0, hint: 0, hintStale: 0, workerHit: 0, workerMiss: 0, retry: 0, errors: 0, netErrors: 0, prefetch: 0, pfHit: 0, preempted: 0, ttfbMs: 0, ttfbN: 0, fallback: 0, bypass: 0, cancelReq: 0, partial: 0, started: Date.now() };
var fbReasons = {}, bypReasons = {};
var net = { kbps: 0, fails: 0, ok: 0 }; // kbps：单个分段下载速度的滑动平均（KB/s）
var traces = [], ridN = 0;
function noop() {}
function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
function sleep(ms, sig) {
  return new Promise(function (r) {
    var t = setTimeout(r, ms);
    if (sig) sig.addEventListener('abort', function () { clearTimeout(t); r(); });
  });
}
function abortErr() { var e = new Error('aborted'); e.name = 'AbortError'; return e; }
function jitter(ms) { return Math.round(ms * (0.5 + Math.random() * 0.5)); }
function count(map, k) { map[k] = (map[k] || 0) + 1; }
function newRid(tag) { ridN++; return 'sw' + (Date.now() % 1679616).toString(36) + ridN.toString(36) + (tag || ''); }
function tracePush(t) { traces.push(t); if (traces.length > 120) traces.shift(); }
function shortKey(k) { var m = /id=([0-9a-f]{6})/.exec(k); return m ? m[1] : k.slice(-12); }

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var d = req.destination;
  // 播放器的请求，或页面显式标记（X-Gp-Sw）的 Range 读取（例如 MP4 关键帧索引分析）
  if (d !== 'video' && d !== 'audio' && req.headers.get('X-Gp-Sw') !== '1') return;
  var u = new URL(req.url);
  if (u.origin !== self.location.origin) return;
  if (u.pathname !== '/api/file' && u.pathname !== '/api/s/file') return;
  if (u.searchParams.has('dl')) { st.bypass++; count(bypReasons, 'download'); return; }
  if (!u.searchParams.has('mt')) { st.bypass++; count(bypReasons, 'no-mt'); return; }
  var rg = req.headers.get('Range');
  if (!rg) { st.bypass++; count(bypReasons, 'no-range'); return; }
  var m = /^bytes=(\d*)-(\d*)$/.exec(rg.trim());
  if (!m || (m[1] === '' && m[2] === '')) { st.bypass++; count(bypReasons, 'bad-range'); return; }
  var aux = d !== 'video' && d !== 'audio'; // 页面的辅助读取（如 MP4 分析）：可以用缓存，但不代表播放位置
  var rid = req.headers.get('X-Gp-Req') || newRid(aux ? 'x' : '');
  e.respondWith(handle(u, m, rg, aux, rid, req.signal).catch(function (err) {
    if (err && err.name === 'AbortError') return new Response(null, { status: 499 });
    return direct(u, m, rid, (err && err.message) || 'error');
  }));
});
self.addEventListener('message', function (ev) {
  var d = ev.data || {}, f;
  if (d.t === 'cfg') {
    if (d.cap) { capBytes = clamp(d.cap, 4 * MB, 96 * MB); evict(); }
  } else if (d.t === 'release') { // 预览关闭：放弃预读、解除保护，并把缓存压到较低水位
    f = files.get(d.k);
    if (f && (!d.sid || !f.sid || d.sid === f.sid)) { f.active = false; cancelAll(f); unpin(f); evict(Math.floor(capBytes / 4)); } // 旧会话迟到的 release 不能影响重新打开的新会话
  } else if (d.t === 'seek') { // 页面在 seeking 事件里给的提示，比播放器自己的 Range 请求更早
    f = files.get(d.k);
    if (f && (!d.sid || !f.sid || d.sid === f.sid)) {
      if (d.gen != null) { if (d.gen < f.hintGen) { st.hintStale++; return; } f.hintGen = d.gen; }
      seekHint(f, d.time);
    }
  } else if (d.t === 'kf') { // MP4 关键帧索引：[[秒, 字节偏移], ...] 以及时长（用于估算码率）
    f = files.get(d.k);
    if (f) { f.kf = d.idx; if (d.dur > 0 && f.total) f.rate = f.total / d.dur; else if (d.dur > 0) f.dur = d.dur; }
    else { pendingKf.set(d.k, { idx: d.idx, dur: d.dur }); if (pendingKf.size > 8) pendingKf.delete(pendingKf.keys().next().value); }
  } else if (d.t === 'stats' && ev.source) {
    ev.source.postMessage({ t: 'stats', v: snapshot() });
  }
});

function snapshot() {
  var act = [];
  ents.forEach(function (e) { if (e.state === 'run' || e.state === 'q') act.push({ f: shortKey(e.f.key), i: e.idx, s: e.state, p: e.prio, r: e.refs }); });
  return {
    v: SWV, up: Date.now() - st.started,
    st: st, bytes: bytes, cap: capBytes, ents: ents.size, running: running, lowRunning: lowRunning, queued: queue.length, files: files.size,
    kbps: Math.round(net.kbps), conc: effConc(), hitRate: st.hit + st.miss ? st.hit / (st.hit + st.miss) : 0,
    ttfbMs: st.ttfbN ? Math.round(st.ttfbMs / st.ttfbN) : 0,
    fb: fbReasons, byp: bypReasons, active: act.slice(0, 12), traces: traces.slice(-40),
    fl: Array.from(files.values()).slice(0, 6).map(function (f) { return { k: shortKey(f.key), focus: f.focus, lastSeg: f.lastSeg, gen: f.gen, sid: f.sid, total: f.total, served: f.served, active: f.active }; }),
  };
}
/** 有效并发：页面给的并发数，在网速很慢或连续出错时下调（更多并发在慢网络下只会让“当前最需要的分段”更慢） */
function effConc() {
  var c = curAuto ? autoConc : curConc;
  if (net.kbps && net.kbps < 350) c = Math.min(c, 2);
  if (net.fails >= 3) c = Math.max(1, c - 1);
  return c;
}
function cfgFrom(u) {
  var mt = parseInt(u.searchParams.get('mt'), 10) || 4;
  var sg = parseInt(u.searchParams.get('sg'), 10);
  var cm = parseInt(u.searchParams.get('cm'), 10);
  // 分段只允许 1 / 2 / 4MB：它们都能整除 20MB 的 GitHub 分片，所以一个分段不会跨越两个 GitHub 分片
  return { auto: u.searchParams.get('au') === '1', conc: clamp(mt, 1, 8), seg: (sg === 1 || sg === 2 || sg === 4 ? sg : 2) * MB, cap: clamp(cm || 48, 8, 96) * MB };
}
function getFile(key, url, cfg) {
  var f = files.get(key);
  if (!f) {
    if (files.size >= 24) { // 文件状态表也要有上限：丢弃最久没用的、且没有缓存分段的
      var it = files.keys(), k;
      while (!(k = it.next()).done) {
        var o = files.get(k.value), used = false;
        ents.forEach(function (e) { if (e.f === o) used = true; });
        if (!used) { files.delete(k.value); break; }
      }
    }
    var pk = pendingKf.get(key);
    f = { key: key, url: url, seg: cfg.seg, total: 0, type: 'application/octet-stream', focus: 0, epoch: 0, gen: 0, hintGen: 0, sid: '', active: true,
      lastSeg: -1, tail: false, kf: pk ? pk.idx : null, rate: 0, dur: pk ? pk.dur : 0, served: 0 };
    pendingKf.delete(key);
    files.set(key, f);
  }
  f.active = true;
  return f;
}

/* ---------- 分段条目 ---------- */
function ekey(f, idx) { return f.key + '|' + f.seg + '|' + idx; }
function isLow(prio) { return prio >= P_AHEAD; }
/** 取得 / 创建分段。hold = 调用者将等待它（引用计数 +1）；pf = 预取（没有人在等，但属于当前位置） */
function want(f, idx, prio, hold, pf) {
  var k = ekey(f, idx), e = ents.get(k);
  if (e) {
    if (hold) e.refs++;
    if (pf) e.pf = true;
    if (e.state === 'q' && prio < e.prio) e.prio = prio;
    e.t = Date.now();
    ents.delete(k); ents.set(k, e); // 刷新 LRU 顺序
    if (e.state === 'done') { st.hit++; if (hold && e.wasPf) { st.pfHit++; e.wasPf = false; } }
    if (hold && !isLow(prio) && e.state === 'q') pump();
    return e;
  }
  e = { k: k, f: f, idx: idx, seg: f.seg, state: 'q', refs: hold ? 1 : 0, pf: !!pf, wasPf: !!pf && !hold, epoch: f.epoch, prio: prio, buf: null, size: 0,
    pin: false, cancelled: false, low: false, ac: new AbortController(), t: Date.now(), p: null, resolve: null, reject: null };
  e.p = new Promise(function (res, rej) { e.resolve = res; e.reject = rej; });
  e.p.catch(noop);
  ents.set(k, e);
  queue.push(e);
  st.miss++;
  if (pf && !hold) st.prefetch++;
  if (!isLow(prio) && running >= effConc()) preemptLow(); // 紧急请求不能被预读占满的槽位挡住
  pump();
  return e;
}
/** 所有槽位都被没人等待的低优先级预读占着时，中止其中一个，把槽位让给紧急请求 */
function preemptLow() {
  var victim = null;
  ents.forEach(function (e) { if (e.state === 'run' && e.low && e.refs <= 0 && (!victim || e.prio > victim.prio)) victim = e; });
  if (victim) { st.preempted++; victim.pf = false; maybeCancel(victim); }
}
function pump() {
  while (running < effConc() && queue.length) {
    var best = -1, i;
    for (i = 0; i < queue.length; i++) if (!queue[i].cancelled && (best < 0 || queue[i].prio < queue[best].prio)) best = i;
    if (best < 0) { queue.length = 0; break; }
    var e = queue[best];
    // 低优先级任务最多占用 并发-1 个槽位：永远给“当前位置 / 拖动目标”留一个，不会被预读堵住
    if (isLow(e.prio) && effConc() > 1 && lowRunning >= effConc() - 1) break;
    queue.splice(best, 1);
    e.state = 'run';
    e.low = isLow(e.prio);
    if (e.low) lowRunning++;
    running++;
    startRun(e);
  }
}
function finishSlot(e) { running--; if (e.low) lowRunning--; }
function startRun(e) {
  fetchSeg(e).then(function (buf) {
    finishSlot(e);
    if (e.cancelled && ents.get(e.k) !== e) { e.state = 'err'; e.reject(abortErr()); pump(); return; } // 已被放弃：丢弃结果，不记账
    e.buf = buf; e.size = buf.length; e.state = 'done'; e.t = Date.now();
    bytes += e.size; // 只在这里加一次；淘汰时只扣一次
    e.resolve(buf);
    evict();
    pump();
  }, function (err) {
    finishSlot(e);
    e.state = 'err';
    if (ents.get(e.k) === e) ents.delete(e.k);
    if (!e.cancelled) { st.errors++; net.fails++; net.ok = 0; if (curAuto) tuneConc(false); }
    e.reject(err);
    pump();
  });
}
/** 某个等待者不再需要这个分段 */
function release(e) {
  e.refs--;
  if (e.refs <= 0) maybeCancel(e);
}
function maybeCancel(e) {
  if (e.state === 'done' || e.state === 'err' || e.refs > 0) return;
  if (e.pf && e.epoch === e.f.epoch && e.f.active) return; // 属于当前位置的预取，保留
  e.cancelled = true;
  st.aborted++;
  if (e.state === 'q') {
    var i = queue.indexOf(e);
    if (i >= 0) queue.splice(i, 1);
    if (ents.get(e.k) === e) ents.delete(e.k);
    e.state = 'err';
    e.reject(abortErr());
  } else {
    if (ents.get(e.k) === e) ents.delete(e.k); // 立即移出：之后对同一分段的新请求会创建新条目，不会拿到被中止的这个
    e.ac.abort(); // 下载中：中止网络请求，startRun 的失败分支负责收尾
  }
}
/** 位置发生跳转后：放弃旧位置上没有人等待的预读 */
function cancelStale(f) {
  Array.from(ents.values()).forEach(function (e) {
    if (e.f === f && e.state !== 'done' && e.refs <= 0 && e.epoch < f.epoch) maybeCancel(e);
  });
}
function cancelAll(f) {
  Array.from(ents.values()).forEach(function (e) { if (e.f === f && e.state !== 'done' && e.refs <= 0) { e.pf = false; maybeCancel(e); } });
}
function unpin(f) { ents.forEach(function (e) { if (e.f === f) e.pin = false; }); }
/** 文件大小与之前记录的不一致（文件被替换 / 缓存键冲突）：丢弃这个文件所有已缓存的分段，重新开始 */
function invalidateFile(f) {
  Array.from(ents.values()).forEach(function (e) {
    if (e.f !== f) return;
    if (e.state === 'done') { bytes -= e.size; e.buf = null; e.state = 'gone'; ents.delete(e.k); }
    else if (e.state !== 'err') { e.refs = 0; e.pf = false; e.epoch = -1; maybeCancel(e); }
  });
  f.total = 0; f.rate = 0; f.lastSeg = -1;
}

/* ---------- 缓存淘汰 ---------- */
function evict(limit) {
  if (limit == null) limit = capBytes;
  if (bytes <= limit) return;
  var now = Date.now(), c = [];
  ents.forEach(function (e) {
    if (e.state === 'done' && e.refs <= 0 && !(e.pin && e.f.active)) c.push(e);
  });
  function score(e) {
    if (!e.f.active) return 1e9 + (now - e.t); // 已关闭的文件：最久未用的先淘汰
    var d = e.idx - e.f.focus; // 活动文件：离播放位置越远越先淘汰，后方（已播放）按 2 倍距离算
    return d < 0 ? -d * 2 : d;
  }
  c.sort(function (a, b) { return score(b) - score(a); });
  for (var i = 0; i < c.length && bytes > limit; i++) {
    var e = c[i];
    ents.delete(e.k);
    bytes -= e.size;
    e.buf = null;
    e.state = 'gone';
    st.evict++;
  }
}

/* ---------- 下载一个分段（首字节超时 + 空闲超时 + 有限重试 + 校验 + 可中止） ---------- */
async function readBody(r, sig, idleMs, expect) {
  var rd = r.body.getReader(), parts = [], got = 0, idle = false, tm;
  function arm() { clearTimeout(tm); tm = setTimeout(function () { idle = true; try { rd.cancel(); } catch (e) {} }, idleMs); }
  arm();
  try {
    for (;;) {
      var x = await rd.read();
      if (x.done) break;
      parts.push(x.value); got += x.value.length;
      if (got > expect) throw new Error('分段数据超出预期长度');
      arm();
    }
  } finally { clearTimeout(tm); }
  if (idle) { var te = new Error('下载停滞'); te.stall = true; throw te; }
  var out = new Uint8Array(got), p = 0;
  for (var i = 0; i < parts.length; i++) { out.set(parts[i], p); p += parts[i].length; }
  return out;
}
async function fetchSeg(e) {
  var f = e.f, a = e.idx * e.seg, b = a + e.seg - 1, lastErr;
  for (var t = 0; t < 3; t++) {
    if (e.cancelled) throw abortErr();
    var rid = newRid('s' + e.idx + (t ? 'r' + t : ''));
    var tr = { rid: rid, f: shortKey(f.key), rg: 'bytes=' + a + '-' + b, t0: Date.now(), st: 0, n: 0, ms: 0, cache: '', err: '', p: e.prio };
    var timedOut = false, ac = e.ac;
    var tm = setTimeout(function () { timedOut = true; ac.abort(); }, TTFB_MS); // 首字节超时（Worker 先读完整个分段才发响应头）
    try {
      var t0 = performance.now();
      var r = await fetch(f.url, { headers: { Range: 'bytes=' + a + '-' + b, 'X-Gp-Req': rid }, credentials: 'same-origin', signal: ac.signal });
      clearTimeout(tm);
      tr.st = r.status;
      if (r.status !== 206) {
        var er = new Error('HTTP ' + r.status); er.status = r.status;
        try { await r.body.cancel(); } catch (x) {}
        throw er;
      }
      var cr = /^bytes (\d+)-(\d+)\/(\d+)\s*$/.exec(r.headers.get('Content-Range') || '');
      if (!cr || parseInt(cr[1], 10) !== a) throw new Error('Content-Range 与请求不一致');
      var total = parseInt(cr[3], 10);
      if (f.total && f.total !== total) { invalidateFile(f); throw new Error('文件大小变化'); }
      var wantLen = Math.min(e.seg, total - a);
      if (parseInt(cr[2], 10) !== a + wantLen - 1) throw new Error('Content-Range 长度与分段不符');
      var ttfb = performance.now() - t0;
      var buf = await readBody(r, ac.signal, IDLE_MS, wantLen);
      if (buf.length !== wantLen) throw new Error('分段长度不符（' + buf.length + '/' + wantLen + '）');
      f.total = total; f.type = r.headers.get('Content-Type') || f.type;
      if (f.dur && !f.rate) f.rate = total / f.dur;
      var ms = Math.max(1, performance.now() - t0);
      var kbps = buf.length / 1024 / (ms / 1000);
      net.kbps = net.kbps ? net.kbps * 0.7 + kbps * 0.3 : kbps;
      if (++net.ok >= 5) { net.fails = 0; }
      if (curAuto) tuneConc(true);
      st.seg++; st.segBytes += buf.length; st.ttfbMs += ttfb; st.ttfbN++;
      var xc = r.headers.get('X-Gp-Cache'); tr.cache = xc || '';
      if (xc === 'hit') st.workerHit++; else if (xc) st.workerMiss++;
      tr.n = buf.length; tr.ms = Math.round(ms); tracePush(tr);
      return buf;
    } catch (err) {
      clearTimeout(tm);
      lastErr = err;
      tr.err = timedOut ? 'ttfb-timeout' : String((err && err.message) || err).slice(0, 80); tr.ms = Math.round(Date.now() - tr.t0); tracePush(tr);
      if (e.cancelled) throw abortErr();
      if (timedOut) e.ac = new AbortController();
      else if (err.status && err.status < 500 && err.status !== 429 && err.status !== 404) break; // 不可重试
      else if (!err.status && !(err instanceof TypeError) && !err.stall) { /* 校验类错误（长度 / Content-Range）：值得重试一次 */ }
      if (err instanceof TypeError) st.netErrors++; // 网络层错误（包括 net::ERR_HTTP2_PROTOCOL_ERROR）
      if (t < 2) { st.retry++; await sleep(jitter(300 * Math.pow(2, t)), e.ac.signal); }
    } finally { clearTimeout(tm); }
  }
  throw lastErr;
}

/* ---------- 兜底：有界直连（绝不原样转发 bytes=0- 这样的开放式请求） ---------- */
function directRange(m) {
  if (m[1] === '') return 'bytes=-' + Math.min(parseInt(m[2], 10), CAP_DIRECT);
  var s = parseInt(m[1], 10), e = m[2] ? Math.min(parseInt(m[2], 10), s + CAP_DIRECT - 1) : s + CAP_DIRECT - 1;
  return 'bytes=' + s + '-' + e;
}
function direct(u, m, rid, reason) {
  st.fallback++; count(fbReasons, String(reason).slice(0, 40));
  var clean = new URL(u.href);
  ['mt', 'sg', 'cm', 'sid', 'au'].forEach(function (k) { clean.searchParams.delete(k); });
  var ac = new AbortController(), tm = setTimeout(function () { ac.abort(); }, DIRECT_MS);
  var tr = { rid: rid + 'd', f: '', rg: directRange(m), t0: Date.now(), st: 0, n: 0, ms: 0, cache: 'direct', err: String(reason).slice(0, 60), p: -1 };
  return fetch(clean.pathname + clean.search, { headers: { Range: directRange(m), 'X-Gp-Req': rid + 'd' }, credentials: 'same-origin', signal: ac.signal })
    .then(function (r) { tr.st = r.status; tr.ms = Date.now() - tr.t0; tracePush(tr); clearTimeout(tm); return r; })
    .catch(function (err) { tr.err += ' / ' + String((err && err.message) || err).slice(0, 40); tracePush(tr); clearTimeout(tm); throw err; });
}

/* ---------- 预读窗口：按码率 / 下载速度自适应 ---------- */
function aheadSegs(f) {
  var conc = Math.max(1, effConc());
  if (f.served < 2) return Math.min(conc, 2); // 起播阶段：首帧优先，只多取一个分段，别让预读和首帧抢带宽
  if (!f.rate) return conc;
  var needSegs = Math.ceil((f.rate * 15) / f.seg); // 目标：领先播放位置约 15 秒
  var bps = net.kbps * 1024;
  if (bps && bps < f.rate * 1.3) return conc; // 下载速度勉强跟得上码率：尽量多取
  return clamp(needSegs, 1, conc);
}

/* ---------- 处理一个 Range 请求 ---------- */
function withTimeout(p, ms) {
  var tm;
  return Promise.race([p, new Promise(function (_, rej) { tm = setTimeout(function () { var e = new Error('等待分段超时'); rej(e); }, ms); })]).then(function (v) { clearTimeout(tm); return v; }, function (e) { clearTimeout(tm); throw e; });
}
async function handle(u, m, rg, aux, rid, signal) {
  var cfg = cfgFrom(u);
  var clean = new URL(u.href), sid = u.searchParams.get('sid') || '';
  ['mt', 'sg', 'cm', 'sid', 'au'].forEach(function (k) { clean.searchParams.delete(k); });
  var url = clean.pathname + clean.search, key = url;
  var f = getFile(key, url, cfg);
  curConc = cfg.conc;
  curAuto = cfg.auto;
  capBytes = cfg.cap;
  if (sid && f.sid !== sid) { // 新的播放会话（例如重新打开同一个视频）：旧会话的位置 / 预读 / 提示全部作废
    f.sid = sid; f.hintGen = 0; f.lastSeg = -1; f.served = 0; f.epoch++; f.gen++; cancelStale(f);
  }
  st.req++;
  var SEG = f.seg;
  if (!f.total) {
    // 第一次访问该文件：先下载起始位置所在的分段，顺便从 Content-Range 得到文件总大小
    var idx0 = m[1] === '' ? 0 : Math.floor(parseInt(m[1], 10) / SEG);
    var e0 = want(f, idx0, P_NEED, true, false);
    try { await withTimeout(e0.p, READY_MS); } finally { release(e0); }
    if (!f.total) throw new Error('无法确定文件大小');
  }
  var total = f.total, start, end;
  if (m[1] === '') {
    start = Math.max(0, total - parseInt(m[2], 10));
    end = total - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] ? Math.min(parseInt(m[2], 10), total - 1) : total - 1;
  }
  if (start >= total || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + total, 'X-Gp-Req': rid } });
  var first = Math.floor(start / SEG), last = Math.floor(end / SEG), tailIdx = Math.floor((total - 1) / SEG);

  // 位置判断：与上一次请求连续 → 顺序播放；否则视为拖动，放弃旧位置的预读。
  // myGen：本请求所属的“位置代数”。更晚的位置请求会让它过期，过期请求不能再改写播放位置 / 焦点 / 预读。
  var myGen = f.gen;
  if (aux) {
    // 辅助读取不改变播放位置：不触发拖动判断、不取消预读、不影响淘汰评分
  } else if (first === tailIdx && tailIdx > 1 && f.lastSeg !== tailIdx && f.lastSeg !== tailIdx - 1 && !m[2]) {
    // 常见于 moov 在文件末尾的 MP4：播放器先读尾部元数据再回到开头。头尾两个分段保护起来不被淘汰。
    f.tail = true;
    pinSeg(f, tailIdx); pinSeg(f, 0);
  } else {
    if (f.lastSeg >= 0 && first !== f.lastSeg && first !== f.lastSeg + 1) { f.epoch++; st.seeks++; cancelStale(f); }
    f.focus = first; f.gen++; myGen = f.gen;
  }
  var hdr = function (s, e2) {
    return {
      'Content-Type': f.type,
      'Content-Length': String(e2 - s + 1),
      'Content-Range': 'bytes ' + s + '-' + e2 + '/' + total,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=0',
      'X-Gp-Req': rid,
      'X-Gp-Sw': String(SWV),
    };
  };

  if (!aux) {
    /* 媒体元素的请求：只返回“已经在内存里”的数据（一个有界的 206）。
     * 先等第一个分段就绪（失败 → 抛出 → 有界直连兜底，此时响应头还没发出）；后面已经缓存好的分段顺带一起返回，
     * 没缓存的不等，由浏览器按 Content-Range 继续请求。这样响应头发出后不会再因为后续分段失败而被掐断。 */
    var held0 = want(f, first, P_NEED, true, false), aborted = false;
    var onAbort = function () { if (aborted) return; aborted = true; st.cancelReq++; release(held0); };
    if (signal) { if (signal.aborted) { onAbort(); throw abortErr(); } signal.addEventListener('abort', onAbort, { once: true }); }
    var buf0;
    try { buf0 = await withTimeout(held0.p, READY_MS); }
    catch (err) { if (!aborted) { aborted = true; release(held0); } throw err; }
    if (signal) signal.removeEventListener('abort', onAbort);
    if (aborted) throw abortErr();
    release(held0);
    var segsOut = [first];
    var maxSegs = 3;
    while (segsOut.length < maxSegs && segsOut[segsOut.length - 1] < last) {
      var nx = ents.get(ekey(f, segsOut[segsOut.length - 1] + 1));
      if (nx && nx.state === 'done') segsOut.push(nx.idx); else break;
    }
    var lastOut = segsOut[segsOut.length - 1];
    var rEnd = Math.min(end, (lastOut + 1) * SEG - 1);
    if (rEnd < end) st.partial++;
    var views = segsOut.map(function (idx) {
      var e3 = idx === first ? held0 : ents.get(ekey(f, idx)), b = idx === first ? buf0 : e3.buf;
      var s0 = idx * SEG, from = Math.max(start - s0, 0), to = Math.min(rEnd - s0 + 1, b.length);
      return from === 0 && to === b.length ? b : b.subarray(from, to);
    });
    if (myGen === f.gen) { f.lastSeg = lastOut; f.focus = Math.max(f.focus, lastOut); f.served++; }
    // 预读：紧随其后的分段（按码率 / 速度自适应）；只有“当前代”的请求才有资格预读
    if (myGen === f.gen) {
      var ah = aheadSegs(f);
      for (var q = 1; q <= ah && lastOut + q <= tailIdx; q++) {
        if (bytes + SEG * q > capBytes * 0.85) break;
        want(f, lastOut + q, q === 1 ? P_AHEAD : P_BULK + q, false, true);
      }
    }
    var body = new ReadableStream({ start: function (c) { views.forEach(function (v) { c.enqueue(v); }); c.close(); } });
    return new Response(body, { status: 206, headers: hdr(start, rEnd) });
  }

  /* 页面的辅助读取（MP4 分析等）：精确返回请求的整个范围，流式输出 */
  var nextFetch = first, nextEmit = first, held = {}, closed = false;
  function window_() { return Math.max(1, effConc()); }
  function top() {
    while (nextFetch <= last && nextFetch - nextEmit < window_()) {
      held[nextFetch] = want(f, nextFetch, P_NEED + (nextFetch - nextEmit), true, false);
      nextFetch++;
    }
    for (var k in held) if (held[k].state === 'q') held[k].prio = Math.min(held[k].prio, P_NEED + Number(k) - nextEmit);
  }
  function cleanup() {
    closed = true;
    for (var k in held) release(held[k]);
    held = {};
    nextFetch = last + 1;
  }
  var stream = new ReadableStream({
    start: function () { top(); },
    pull: async function (c) {
      if (closed) return;
      if (nextEmit > last) { c.close(); return; }
      top();
      var i = nextEmit, e = held[i], buf;
      try { buf = await e.p; } catch (err) { cleanup(); c.error(err); return; }
      if (closed) return;
      delete held[i];
      nextEmit++;
      var s = i * SEG, from = Math.max(start - s, 0), to = Math.min(end - s + 1, buf.length);
      c.enqueue(from === 0 && to === buf.length ? buf : buf.subarray(from, to)); // 视图，不复制
      release(e);
      top();
      if (nextEmit > last) { c.close(); closed = true; }
    },
    cancel: function () { cleanup(); },
  });
  return new Response(stream, { status: 206, headers: hdr(start, end) });
}
function pinSeg(f, idx) {
  var e = ents.get(ekey(f, idx));
  if (e) e.pin = true; else want(f, idx, P_FAR, false, true).pin = true;
}
/** 页面报告了拖动：先放弃旧位置的预读；有关键帧索引就直接预取目标关键帧所在分段（不做线性估算） */
function seekHint(f, time) {
  st.hint++;
  f.epoch++;
  cancelStale(f);
  var kf = f.kf;
  if (!kf || !kf.length || !(time >= 0) || !f.total) return;
  var lo = 0, hi = kf.length - 1;
  while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (kf[mid][0] <= time) lo = mid; else hi = mid - 1; }
  var idx = Math.min(Math.floor(kf[lo][1] / f.seg), Math.floor((f.total - 1) / f.seg));
  f.focus = idx;
  want(f, idx, P_SEEK, false, true);
  want(f, idx + 1, P_SEEK + 1, false, true);
}
