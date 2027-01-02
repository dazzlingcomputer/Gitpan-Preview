/* ================= 缩略图 =================
 * 在浏览器里生成：图片缩放、视频取帧、音频读取内嵌封面（mp3 / flac / m4a）。
 *
 * 分级：32px（即时模糊预览，data: URL，列表打开时一次性批量读取）、128px（列表默认）、256px（高清，只在预览时按需生成）。
 *       一次解码同时产出 32 + 128，不会为了多个尺寸重复下载或解码。
 * 缓存：IndexedDB（v2）。键 = 文件ID | 文件大小 | 级别 | 算法版本，文件内容变化 / 算法升级都会自动失效；
 *       总量上限 64MB，按“最近使用时间”淘汰；读写合并成批，不在每个条目上单独开事务。
 * 调度：按设备内存 / CPU / 网络动态决定并发（1–6），可视区域优先，向滚动方向预取，
 *       离开视口且尚未开始的任务会被取消，同一个文件同一时间只有一个任务，视频任务不会占满所有槽位。 */
var THUMB_VER = 2; // 缩略图格式 / 算法版本：变更后旧缓存自动失效
var THUMB_LVL = { s: 32, m: 128, l: 256 };
var THUMB_MAX_IMG = 25 * 1024 * 1024; // 超过此大小的图片不生成缩略图（避免下载过多数据）
var THUMB_CAP = 64 * 1024 * 1024; // IndexedDB 缓存总量上限
var THUMB_Q = 0.8; // WebP 质量
var THUMB_URL_MAX = 300; // 内存中同时保留的 blob: 地址数量
var THUMB_URLS = {}; // 文件ID -> blob: 地址（128px；'' 表示该文件没有缩略图）
var THUMB_TINY = {}; // 文件ID -> data: 地址（32px）
var THUMB_FAIL = {}; // 本次访问中临时失败的文件ID，避免反复重试
var THUMB_ORDER = [];
var GPM = { thumb: { jobs: 0, genMs: 0, decodeMs: 0, decodeN: 0, hit: 0, tinyHit: 0, miss: 0, fail: 0, perm: 0, netBytes: 0, byKind: {} }, media: {}, marks: {} };
/** 简单的性能记录：供“设置 → 存储 → 性能诊断”查看，也可以在控制台读取 window.GPM */
function gpMark(name) { GPM.marks[name] = performance.now(); }
function gpSpan(from, to) { return GPM.marks[to] && GPM.marks[from] ? Math.round(GPM.marks[to] - GPM.marks[from]) : null; }
try { window.GPM = GPM; } catch (e) {}
/** 只读的运行状态快照（性能诊断和自动化测试使用；不含任何令牌 / 密码） */
GPM.dbg = function () { thumbTune(); return { thMax: TH.max, thRun: TH.run, thQ: TH.q.length, uploading: !!U.running, upActive: U.active, semCap: U.sem.cap, semUsed: U.sem.used, cloud: CLOUD.stat, cloudPend: CLOUD.pend.size, mode: thumbMode() }; };
try { performance.setResourceTimingBufferSize(1500); } catch (e) {} // 诊断要统计 /api/file 请求（是否经过 SW）：默认的 250 条缓冲很快会满

/* ---------- 设备能力 ---------- */
var DEV = (function () {
  var n = navigator, c = n.connection || n.mozConnection || {};
  var mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(n.userAgent) || (n.userAgentData && n.userAgentData.mobile) === true;
  return { mem: n.deviceMemory || 0, cores: n.hardwareConcurrency || 4, mobile: mobile, save: !!c.saveData, eff: c.effectiveType || '' };
})();
function devMem() { return DEV.mem || (DEV.mobile ? 3 : 4); } // 没有 deviceMemory（Safari / Firefox）时按“普通设备”估计
function thumbBaseConc() {
  var ov = parseInt(ls('gp_thumbconc') || '', 10);
  if (ov >= 1 && ov <= 6) return ov; // 高级选项里的手动上限
  var m = devMem(), n;
  if (m <= 2) n = 1; // 低内存：一次只处理一张
  else if (m <= 4) n = DEV.mobile ? 2 : 3;
  else if (m >= 8 && DEV.cores >= 8) n = 6; // 高性能
  else n = DEV.mobile ? 3 : 4;
  n = Math.min(n, Math.max(1, DEV.cores - 1));
  if (DEV.save || /(^|-)(2g|3g)$/.test(DEV.eff)) n = Math.min(n, 2);
  return Math.max(1, n);
}
/** 单张图片允许的最大像素数：超过则不解码（防止 OOM）。RGBA 解码后约 4 字节 / 像素 */
function thumbMaxPixels() { var m = devMem(); return m <= 2 ? 24e6 : (m <= 4 ? 64e6 : 144e6); }
function memRatio() { var pm = window.performance && performance.memory; return pm && pm.jsHeapSizeLimit ? pm.usedJSHeapSize / pm.jsHeapSizeLimit : 0; }
var WEBP_OK = (function () { // Safari 的 canvas 不能编码 WebP（会悄悄返回 PNG）：检测后改用 JPEG
  try { var c = document.createElement('canvas'); c.width = c.height = 1; return c.toDataURL('image/webp').indexOf('data:image/webp') === 0; } catch (e) { return false; }
})();

/* ---------- IndexedDB（v2） ---------- */
var TDB = null, idbBytes = 0, tEvicting = false, tInited = false;
function tdb() {
  if (!TDB) TDB = new Promise(function (res) {
    try {
      var r = indexedDB.open('gitpan-thumbs', 2);
      r.onupgradeneeded = function () {
        var db = r.result;
        if (!db.objectStoreNames.contains('t')) db.createObjectStore('t'); // v1 的旧记录：保留，首次命中时迁移
        if (!db.objectStoreNames.contains('th')) db.createObjectStore('th', { keyPath: 'k' }).createIndex('a', 'a');
        if (!db.objectStoreNames.contains('kf')) db.createObjectStore('kf'); // MP4 关键帧索引（轻量 JSON）
      };
      r.onsuccess = function () { var db = r.result; db.onversionchange = function () { db.close(); TDB = null; }; res(db); };
      r.onerror = r.onblocked = function () { res(null); };
    } catch (e) { res(null); }
  });
  return TDB;
}
var rdQ = [], rdPending = false;
/** 读取（同一个 tick 内的多次读取合并为一个事务） */
function tGet(k) {
  return new Promise(function (res) {
    rdQ.push({ k: k, res: res });
    if (!rdPending) { rdPending = true; Promise.resolve().then(flushReads); }
  });
}
function flushReads() {
  rdPending = false;
  var q = rdQ; rdQ = [];
  tdb().then(function (db) {
    var fail = function () { q.forEach(function (j) { j.res(undefined); }); };
    if (!db) { fail(); return; }
    try {
      var tx = db.transaction('th', 'readonly'), st = tx.objectStore('th');
      q.forEach(function (j) { var r = st.get(j.k); r.onsuccess = function () { j.res(r.result); }; r.onerror = function () { j.res(undefined); }; });
      tx.onabort = tx.onerror = fail;
    } catch (e) { fail(); }
  });
}
var wrQ = [], wrTimer = 0;
/** 写入（合并成批，400ms 内的写入共用一个事务） */
function tPut(rec) {
  wrQ.push(rec);
  if (!wrTimer) wrTimer = setTimeout(flushWrites, 400);
}
function flushWrites() {
  wrTimer = 0;
  var q = wrQ; wrQ = [];
  if (!q.length) return;
  tdb().then(function (db) {
    if (!db) return;
    try {
      var tx = db.transaction('th', 'readwrite'), st = tx.objectStore('th');
      q.forEach(function (r) { st.put(r); idbBytes += r.z || 0; });
      tx.oncomplete = function () { if (idbBytes > THUMB_CAP) tEvict(false); };
      tx.onerror = tx.onabort = function () { tEvict(true); }; // 多半是配额不足：清掉一半最久未用的
    } catch (e) { tEvict(true); }
  });
}
/** LRU：按最近使用时间从旧到新删除，直到总量 ≤ 80%（配额不足时 ≤ 50%） */
function tEvict(force) {
  if (tEvicting) return;
  tdb().then(function (db) {
    if (!db || tEvicting) return;
    tEvicting = true;
    try {
      var tx = db.transaction('th', 'readwrite'), st = tx.objectStore('th'), total = 0, recs = [];
      st.index('a').openCursor().onsuccess = function (ev) {
        var c = ev.target.result;
        if (c) { recs.push([c.value.k, c.value.z || 0]); total += c.value.z || 0; c.continue(); return; }
        var target = THUMB_CAP * (force ? 0.5 : 0.8);
        for (var i = 0; i < recs.length && total > target; i++) { st.delete(recs[i][0]); total -= recs[i][1]; }
        idbBytes = total;
      };
      tx.oncomplete = tx.onerror = tx.onabort = function () { tEvicting = false; };
    } catch (e) { tEvicting = false; }
  });
}
/** 统计当前缓存用量（也用于在启动后做一次容量检查） */
function tUsage() {
  return tdb().then(function (db) {
    if (!db) return { bytes: 0, count: 0 };
    return new Promise(function (res) {
      try {
        var tx = db.transaction('th', 'readonly'), total = 0, n = 0;
        tx.objectStore('th').openCursor().onsuccess = function (ev) {
          var c = ev.target.result;
          if (c) { total += c.value.z || 0; n++; c.continue(); }
        };
        tx.oncomplete = function () { idbBytes = total; res({ bytes: total, count: n }); };
        tx.onerror = tx.onabort = function () { res({ bytes: 0, count: 0 }); };
      } catch (e) { res({ bytes: 0, count: 0 }); }
    });
  });
}
function tInit() {
  if (tInited) return;
  tInited = true;
  tUsage().then(function (u) { if (u.bytes > THUMB_CAP) tEvict(false); });
}
function tClear() {
  return tdb().then(function (db) {
    if (!db) return;
    return new Promise(function (res) {
      try {
        var tx = db.transaction(['th', 't', 'kf'], 'readwrite');
        ['th', 't', 'kf'].forEach(function (n) { tx.objectStore(n).clear(); });
        tx.oncomplete = tx.onerror = tx.onabort = function () { idbBytes = 0; res(); };
      } catch (e) { res(); }
    });
  });
}
function tLegacy(id) { // v1 的旧缩略图（键 = 文件ID）。文件ID 的内容不可变，所以仍然有效
  return tdb().then(function (db) {
    if (!db || !db.objectStoreNames.contains('t')) return undefined;
    return new Promise(function (res) {
      try {
        var tx = db.transaction('t', 'readonly'), r = tx.objectStore('t').get(id);
        tx.oncomplete = function () { res(r.result); };
        tx.onerror = tx.onabort = function () { res(undefined); };
      } catch (e) { res(undefined); }
    });
  });
}
function tDelLegacy(id) { tdb().then(function (db) { try { if (db && db.objectStoreNames.contains('t')) db.transaction('t', 'readwrite').objectStore('t').delete(id); } catch (e) {} }); }
function tk(it, lvl) { return it.id + '|' + it.s + '|' + lvl + '|' + THUMB_VER; } // 缓存键：文件 ID + 大小 + 级别 + 算法版本
/** 读取某一级缩略图记录；null = 没有。负缓存（“没有缩略图”）14 天后过期，以便浏览器升级后重试。 */
async function thumbRead(it, lvl) {
  var rec = await tGet(tk(it, lvl)), now = Date.now();
  if (rec) {
    if (rec.n) return rec.exp > now ? rec : null;
    if (rec.b) {
      if (now - rec.a > 3600e3) { rec.a = now; tPut(rec); } // 最多每小时更新一次“最近使用时间”，避免频繁写入
      return rec;
    }
  }
  if (lvl === 'm') { // 迁移 v1 记录
    var old = await tLegacy(it.id);
    if (old && 'b' in old) {
      var r2 = old.b ? { k: tk(it, 'm'), id: it.id, lvl: 'm', b: old.b, z: old.b.size, a: now, c: old.t || now } : { k: tk(it, 'm'), id: it.id, lvl: 'm', b: null, n: 1, exp: now + 14 * 864e5, z: 0, a: now, c: now };
      tPut(r2); tDelLegacy(it.id);
      return r2.n ? null : r2;
    }
  }
  return null;
}

function thumbable(name) { var t = ftype(name); return t === 'img' || t === 'video' || t === 'audio'; }
function extOf(n) { var i = n.lastIndexOf('.'); return i < 0 ? '' : n.slice(i + 1).toLowerCase(); }
function perm(msg) { var e = new Error(msg); e.perm = true; return e; } // 确定性失败（无封面 / 无法解码 / 过大），会写入负缓存

/* ---------- 解码与绘制 ---------- */
function loadImg(blob) { // 降级路径：<img> 解码（SVG、不支持 createImageBitmap 的浏览器）
  return new Promise(function (res, rej) {
    var u = URL.createObjectURL(blob), im = new Image();
    im.onload = function () { URL.revokeObjectURL(u); res(im); };
    im.onerror = function () { URL.revokeObjectURL(u); rej(perm('图片无法解码')); };
    im.src = u;
  });
}
/**
 * 解码图片，尽量在解码阶段就缩小到“短边 256px”：
 *  - 宽高来自文件头（probeImage），保持宽高比，不会拉伸；
 *  - 带 EXIF 旋转（方向 > 1）的图片不使用解码缩放（不同浏览器对“先旋转还是先缩放”的实现不一致），
 *    改为 imageOrientation: from-image 解码后在 canvas 上缩放——这类图片很少，且已受像素上限保护；
 *  - 缩放后的宽高比与文件头不符（浏览器忽略 / 错误处理了缩放选项）→ 丢弃并重新解码；
 *  - createImageBitmap 失败 → 不带选项重试 → 再降级为 <img>。
 * 注意：“解码阶段缩放”是否真的避免完整解码取决于浏览器和图片格式，能保证的只有：不会同时持有完整位图和缩放位图。
 */
async function decodeScaled(blob, probe, ext) {
  var MIN = 256, t0 = performance.now(), out = null, bmp;
  function wrap(b) { return { img: b, w: b.width, h: b.height, close: function () { try { b.close(); } catch (e) {} } }; }
  if (ext !== 'svg' && typeof createImageBitmap === 'function') {
    try {
      var o = { imageOrientation: 'from-image' }, rotated = probe && probe.o > 1;
      if (!rotated && probe && probe.w && probe.h) {
        var k = Math.max(MIN / probe.w, MIN / probe.h);
        if (k < 1) {
          o.resizeWidth = Math.max(1, Math.round(probe.w * k));
          o.resizeHeight = Math.max(1, Math.round(probe.h * k));
          o.resizeQuality = probe.w * probe.h > 4e6 ? 'medium' : 'high';
        }
      }
      bmp = await createImageBitmap(blob, o);
      if (o.resizeWidth) {
        var want = probe.w / probe.h, got = bmp.width / bmp.height;
        if (Math.abs(got - want) > 0.03 * want) { bmp.close(); bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
      }
      out = wrap(bmp);
    } catch (e) {
      try { out = wrap(await createImageBitmap(blob)); } catch (e2) { out = null; }
    }
  }
  if (!out) { var im = await loadImg(blob); out = { img: im, w: im.naturalWidth || 256, h: im.naturalHeight || 256, close: function () { im.removeAttribute('src'); } }; }
  GPM.thumb.decodeMs += performance.now() - t0; GPM.thumb.decodeN++;
  return out;
}
function mkCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  var c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
/** 居中裁成正方形（cover），不拉伸 */
function coverDraw(img, sw, sh, S) {
  if (!sw || !sh) throw perm('尺寸无效');
  var c = mkCanvas(S, S), g = c.getContext('2d');
  if (!WEBP_OK) { g.fillStyle = '#fff'; g.fillRect(0, 0, S, S); } // JPEG 没有透明通道
  g.imageSmoothingQuality = 'high';
  var k = Math.max(S / sw, S / sh), w = sw * k, h = sh * k;
  g.drawImage(img, (S - w) / 2, (S - h) / 2, w, h);
  return c;
}
function encodeCanvas(c, q) {
  var type = WEBP_OK ? 'image/webp' : 'image/jpeg';
  if (c.convertToBlob) return c.convertToBlob({ type: type, quality: q });
  return new Promise(function (res, rej) { c.toBlob(function (b) { b ? res(b) : rej(new Error('缩略图编码失败')); }, type, q); });
}
function blobToDataURL(b) {
  return new Promise(function (res) { var r = new FileReader(); r.onload = function () { res(String(r.result)); }; r.onerror = function () { res(''); }; r.readAsDataURL(b); });
}
/** 从同一个解码结果产出多个级别：默认 32 + 128；want.l 为真时再加 256 */
async function makeLevels(img, sw, sh, want) {
  want = want || {};
  var out = {}, c128 = coverDraw(img, sw, sh, THUMB_LVL.m);
  out.m = await encodeCanvas(c128, THUMB_Q);
  var c32 = mkCanvas(THUMB_LVL.s, THUMB_LVL.s), g = c32.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(c128, 0, 0, THUMB_LVL.s, THUMB_LVL.s);
  out.u = await blobToDataURL(await encodeCanvas(c32, 0.6));
  if (want.l) out.l = await encodeCanvas(coverDraw(img, sw, sh, THUMB_LVL.l), THUMB_Q);
  return out;
}

/* ---------- 图片 ---------- */
async function imgThumb(name, src, sig, want) {
  var ext = extOf(name), sz = src.file ? src.file.size : src.size;
  if (sz > THUMB_MAX_IMG) throw perm('图片过大');
  var buf = null, head, probe = null, blob;
  if (ext !== 'svg') {
    // ≤ 8MB 的图片一次 Range 读完（经过 Worker 块缓存），头部直接从同一份数据里取，不额外请求
    if (src.file) head = await fetchBytes(src, 0, 131072, sig);
    else if (sz <= 8 * 1024 * 1024) { buf = await fetchBytes(src, 0, sz, sig); head = buf.subarray(0, 131072); GPM.thumb.netBytes += buf.length; }
    else { head = await fetchBytes(src, 0, 131072, sig); GPM.thumb.netBytes += head.length; }
    if (head.length < 8) throw perm('文件为空或无法读取');
    probe = probeImage(head);
    if (probe && probe.w && probe.h && probe.w * probe.h > thumbMaxPixels()) throw perm('图片分辨率过大（' + probe.w + '×' + probe.h + '）');
  }
  if (src.file) blob = src.file;
  else if (buf) blob = new Blob([buf]);
  else {
    var r = await fetch(src.url, { credentials: 'same-origin', signal: sig });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    blob = await r.blob();
    GPM.thumb.netBytes += blob.size;
  }
  if (ext === 'svg') blob = new Blob([blob], { type: 'image/svg+xml' });
  var d = await decodeScaled(blob, probe, ext);
  try { return await makeLevels(d.img, d.w, d.h, want); } finally { d.close(); }
}

/* ---------- 视频 ---------- */
var VMIME = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime', mkv: 'video/x-matroska', mk3d: 'video/x-matroska', m2ts: 'video/mp2t', mts: 'video/mp2t', '3gp': 'video/3gpp', '3g2': 'video/3gpp2', f4v: 'video/mp4', avi: 'video/x-msvideo' };
/**
 * 取视频的某一帧（frac = 0 为第一帧，否则为时长的 frac 位置）。
 * preload = metadata（不会预读大量数据），loadedmetadata 之后 seek 到目标时间，seeked 后绘制；
 * 30 秒超时；无论成功失败都会 pause + 清空 src + load()，释放解码器与网络连接。
 * 是否支持由浏览器决定：先用 canPlayType 判断容器，再看 <video> 的 error（解码失败 → 默认封面，不拖住队列）。
 */
function videoThumb(name, src, frac, sig, want) {
  return new Promise(function (res, rej) {
    var ext = extOf(name), mime = VMIME[ext] || 'video/mp4';
    var probe = document.createElement('video');
    var cp = probe.canPlayType ? probe.canPlayType(mime) : 'maybe';
    // 浏览器明确不支持该容器：直接用默认封面，不发任何请求（MKV / MOV 的 canPlayType 不总是准确，仍然尝试一次）
    if (!cp && ext !== 'mkv' && ext !== 'mov') { rej(perm('浏览器不支持该视频格式')); return; }
    var v = probe, url = src.file ? URL.createObjectURL(src.file) : src.url, done = false, tm, seekTm;
    v.muted = true; v.defaultMuted = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.preload = 'metadata';
    function fin(err, val) {
      if (done) return;
      done = true; clearTimeout(tm); clearTimeout(seekTm);
      v.onloadedmetadata = v.onloadeddata = v.onseeked = v.onerror = null;
      if (sig) sig.removeEventListener('abort', onAbort);
      try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) {}
      if (src.file) URL.revokeObjectURL(url);
      if (err) rej(err); else res(val);
    }
    function onAbort() { fin(new Error('已取消')); }
    function grab() {
      if (done) return;
      if (!v.videoWidth || !v.videoHeight) { fin(perm('没有视频画面')); return; }
      try { makeLevels(v, v.videoWidth, v.videoHeight, want).then(function (o) { fin(null, o); }, fin); } catch (e) { fin(e); }
    }
    if (sig) { if (sig.aborted) { fin(new Error('已取消')); return; } sig.addEventListener('abort', onAbort); }
    tm = setTimeout(function () { fin(new Error('视频加载超时')); }, 30000);
    v.onerror = function () {
      var c = v.error && v.error.code; // 3 = 解码错误，4 = 格式不支持 → 确定性失败；1 / 2 = 中止 / 网络 → 临时失败
      fin(c === 3 || c === 4 ? perm('浏览器无法解码该视频') : new Error('视频加载失败'));
    };
    v.onloadedmetadata = function () {
      var dur = isFinite(v.duration) ? v.duration : 0;
      var t = frac ? Math.max(0.05, dur * frac) : Math.min(0.05, dur / 2 || 0.05);
      v.onseeked = function () { if (v.readyState >= 2) grab(); else v.onloadeddata = grab; };
      try { v.currentTime = t; } catch (e) { fin(new Error('无法定位视频')); return; }
      // 极少数浏览器（部分 iOS 版本）不触发 seeked：readyState 已就绪时直接取帧
      seekTm = setTimeout(function () { if (!done && v.readyState >= 2) grab(); }, 4000);
    };
    v.src = url;
  });
}

/* ---------- 音频封面（mp3 / flac / m4a，解析逻辑见上方“二进制解析”） ---------- */
var AUDIO_COVER_EXT = { mp3: 1, flac: 1, m4a: 1, m4b: 1, aac: 1 };
async function audioThumb(name, src, sig, want) {
  var ext = extOf(name), size = src.file ? src.file.size : src.size;
  if (!AUDIO_COVER_EXT[ext]) throw perm('该音频格式不支持读取封面');
  var rd = bufReader(src, sig);
  var raw = await audioCover(rd, size, ext);
  if (!raw || raw.length < 16) throw perm('没有封面');
  if (raw.length > COVER_MAX) throw perm('封面过大');
  var probe = probeImage(raw.subarray(0, 131072));
  if (probe && probe.w && probe.h && probe.w * probe.h > thumbMaxPixels()) throw perm('封面分辨率过大');
  var d = await decodeScaled(new Blob([raw], { type: coverMime(raw) }), probe, '');
  try { return await makeLevels(d.img, d.w, d.h, want); } finally { d.close(); }
}
function makeThumb(name, src, sig, want) {
  var t = ftype(name);
  if (t === 'img') return imgThumb(name, src, sig, want);
  if (t === 'video') return videoThumb(name, src, 0, sig, want);
  if (t === 'audio') return audioThumb(name, src, sig, want);
  return Promise.reject(perm('类型不支持'));
}

/* ---------- 显示 ---------- */
function thumbSet(id, blob) {
  if (THUMB_URLS[id]) URL.revokeObjectURL(THUMB_URLS[id]);
  THUMB_URLS[id] = blob ? URL.createObjectURL(blob) : '';
  THUMB_ORDER.push(id);
  while (THUMB_ORDER.length > THUMB_URL_MAX) { // 限制同时存在的 blob: 地址数量；被回收的下次需要时会从 IndexedDB 重新读取
    var old = THUMB_ORDER.shift();
    if (THUMB_URLS[old]) URL.revokeObjectURL(THUMB_URLS[old]);
    delete THUMB_URLS[old];
  }
}
function thumbReset() {
  Object.keys(THUMB_URLS).forEach(function (k) { if (THUMB_URLS[k]) URL.revokeObjectURL(THUMB_URLS[k]); });
  THUMB_URLS = {}; THUMB_TINY = {}; THUMB_FAIL = {}; THUMB_ORDER = [];
}
function thumbBadge(fi, it) { if (ftype(it.n) === 'video') fi.appendChild(el('span', { class: 'vb' }, icon('play'))); }
function thumbApply(fi, it) {
  var u = THUMB_URLS[it.id];
  if (!u || !fi.isConnected) return;
  var im = el('img', { alt: '', draggable: 'false' });
  im.onload = function () { fi.innerHTML = ''; fi.classList.add('th'); fi.classList.remove('tn'); fi.appendChild(im); thumbBadge(fi, it); };
  im.onerror = function () { delete THUMB_URLS[it.id]; }; // blob: 地址已被回收：下次从缓存重新读取
  im.src = u;
}
function thumbTinyApply(fi, it) { // 32px 模糊预览（data: URL，立即可显示）
  var u = THUMB_TINY[it.id];
  if (!u || !fi.isConnected || (fi.classList.contains('th') && !fi.classList.contains('tn'))) return;
  fi.innerHTML = ''; fi.classList.add('th', 'tn');
  fi.appendChild(el('img', { alt: '', draggable: 'false', src: u }));
  thumbBadge(fi, it);
}
/** 一个事务批量读取整个列表的 32px 预览 */
function thumbTinyBatch(list) {
  var todo = list.filter(function (x) { return THUMB_URLS[x.it.id] === undefined && !THUMB_TINY[x.it.id]; });
  Promise.all(todo.map(function (x) { return tGet(tk(x.it, 's')); })).then(function (recs) {
    recs.forEach(function (r, i) {
      if (r && r.u) { THUMB_TINY[todo[i].it.id] = r.u; GPM.thumb.tinyHit++; thumbTinyApply(todo[i].fi, todo[i].it); }
    });
  });
}

/* ---------- 调度器 ---------- */
var TH = { io: null, near: null, jobs: new Map(), q: [], run: 0, vrun: 0, base: 0, max: 1, pen: 0, penAt: 0, dir: 1, lastY: 0, seq: 0, scrollBound: false, swLow: false };
var KIND_W = { img: 0, audio: 1, video: 2 }; // 资源优先级：图片 > 音频封面 > 视频取帧
/** 动态调整并发：内存压力（Chrome 可读 JS 堆占比）或连续失败时降低，平静 20 秒后恢复 */
function thumbTune() {
  if (!TH.base) TH.base = thumbBaseConc();
  var max = TH.base, r = memRatio();
  if (r > 0.9) max = 1; else if (r > 0.75) max = Math.max(1, Math.floor(TH.base / 2));
  if (TH.pen && Date.now() - TH.penAt > 20000) TH.pen = 0;
  max = Math.max(1, max - TH.pen);
  // 正在上传文件时保护上传：默认降速（只做当前可见的、并发 1、不取视频帧），可在“高级选项”里改成完全暂停或不限制
  var ug = uploadGuard();
  if (ug === 'pause') max = 0; else if (ug === 'slow') max = Math.min(max, 1);
  TH.max = max;
  // 页面内存吃紧时，同时通知 Service Worker 把媒体缓存压到 16MB
  if (r > 0.8 && !TH.swLow) { TH.swLow = true; swPost({ t: 'cfg', cap: 16 * 1048576 }); }
  else if (r && r < 0.6 && TH.swLow) { TH.swLow = false; swPost({ t: 'cfg', cap: mediaProfile().cap }); }
}
/** 有文件正在上传时缩略图任务该怎么做：'' = 不限制 / 'slow' / 'pause' */
function uploadGuard() {
  if (!(typeof U !== 'undefined' && U.running)) return '';
  var m = ls('gp_thumbup') || '';
  return m === 'off' ? '' : (m === 'pause' ? 'pause' : 'slow');
}
function thumbResume() { thumbPump(); cloudFlushSoon(); }
function thumbPenalty(err) {
  var msg = String((err && (err.name + ' ' + err.message)) || '');
  if (/RangeError|memory|Quota|allocation/i.test(msg)) { TH.pen = Math.min(TH.base - 1, TH.pen + 1); TH.penAt = Date.now(); }
}
function thumbNear(j) { return j.fis.some(function (f) { return f.isConnected && f._near; }); }
function thumbAlive(j) { return j.local || j.fis.some(function (f) { return f.isConnected && f._far !== false; }); }
function thumbScore(j, H) {
  var s = KIND_W[j.kind] * 60;
  if (j.local) return 900 + s; // 刚上传完用本地文件生成：不占网络，放在可视内容之后
  var near = false, d = 1e5;
  for (var i = 0; i < j.fis.length; i++) {
    var f = j.fis[i];
    if (!f.isConnected) continue;
    if (f._near) near = true;
    var r = f.getBoundingClientRect(), dd = r.top > H ? r.top - H : (r.bottom < 0 ? -r.bottom : 0);
    if ((r.top > H && TH.dir < 0) || (r.bottom < 0 && TH.dir > 0)) dd *= 2; // 在滚动方向的“后面”：优先级更低
    d = Math.min(d, dd);
  }
  return (near ? 0 : 1000) + s + d / 10;
}
function thumbPick() {
  var best = null, bs = Infinity, H = window.innerHeight || 800, vcap = TH.max >= 4 ? 2 : 1, ug = uploadGuard();
  for (var i = TH.q.length - 1; i >= 0; i--) {
    var j = TH.q[i];
    if (j.cancelled || !thumbAlive(j)) { TH.q.splice(i, 1); if (TH.jobs.get(j.id) === j) TH.jobs.delete(j.id); continue; } // 已离开视口且尚未开始：取消
    // 视频解码器很重：限制同时数量，并且并发 > 1 时始终给图片 / 音频至少留一个槽位
    if (j.kind === 'video' && (TH.vrun >= vcap || (TH.max > 1 && TH.vrun + 1 >= TH.max))) continue;
    if (ug && !j.local && (j.kind === 'video' || !thumbNear(j))) continue; // 上传中：只处理当前可见的图片 / 音频，视频取帧和预取区都先等一等
    var sc = thumbScore(j, H) + j.seq * 1e-6;
    if (sc < bs) { bs = sc; best = j; }
  }
  if (best) TH.q.splice(TH.q.indexOf(best), 1);
  return best;
}
function thumbPump() {
  thumbTune();
  while (TH.run < TH.max && !(TH.hold > 0)) { // 视频预览刚打开时暂停启动新的缩略图任务（已在运行的继续），避免和播放器抢连接
    var j = thumbPick();
    if (!j) break;
    TH.run++;
    if (j.kind === 'video') TH.vrun++;
    j.state = 'run';
    thumbRun(j);
  }
}
async function thumbRun(j) {
  var t0 = performance.now(), ac = new AbortController(), res = null, err = null;
  j.ac = ac;
  // 看门狗：即使底层任务不响应 abort，超时后也会释放并发槽位，队列不会永久卡住
  var limit = j.kind === 'video' ? 35000 : 45000, tm;
  var dog = new Promise(function (_, rej) { tm = setTimeout(function () { ac.abort(); rej(new Error('缩略图生成超时')); }, limit); });
  try {
    var src = j.local ? { file: j.file, size: j.file.size } : { url: fileURL(j.it.id), size: j.it.s };
    res = await Promise.race([makeThumb(j.it.n, src, ac.signal, j.want), dog]);
  } catch (e) { err = e; }
  clearTimeout(tm);
  TH.run--;
  if (j.kind === 'video') TH.vrun--;
  if (TH.jobs.get(j.id) === j) TH.jobs.delete(j.id);
  var ms = performance.now() - t0, G = GPM.thumb, K = G.byKind[j.kind] || (G.byKind[j.kind] = { n: 0, ms: 0 });
  if (res) {
    G.jobs++; G.genMs += ms; K.n++; K.ms += ms;
    thumbStore(j.it, res);
    j.fis.forEach(function (f) { thumbApply(f, j.it); });
  } else if (err && err.perm) {
    G.perm++;
    var now = Date.now();
    tPut({ k: tk(j.it, 'm'), id: j.it.id, lvl: 'm', b: null, n: 1, exp: now + 14 * 864e5, z: 0, a: now, c: now });
    thumbSet(j.it.id, null);
  } else if (!j.cancelled) {
    G.fail++; THUMB_FAIL[j.it.id] = 1; thumbPenalty(err); // 网络 / 超时等临时错误：本次访问不再重试，也不写缓存
  }
  thumbPump();
}
/* ---------- 保存位置：both（云盘 + 本地，默认）/ cloud / local ---------- */
function thumbMode() { var m = S.cfg && S.cfg.thumbMode; return m === 'cloud' || m === 'local' ? m : 'both'; }
function thumbToLocal() { return thumbMode() !== 'cloud'; }
function thumbToCloud() { return thumbMode() !== 'local' && !S.share; } // 访客（分享页）没有写权限
function thumbStore(it, res) {
  var now = Date.now();
  if (thumbToLocal()) { // 只保存在云盘时，本地不持久保存（只在内存里临时保留）
    tPut({ k: tk(it, 'm'), id: it.id, lvl: 'm', b: res.m, z: res.m.size, a: now, c: now });
    tPut({ k: tk(it, 's'), id: it.id, lvl: 's', u: res.u, b: null, z: (res.u || '').length, a: now, c: now });
    if (res.l) tPut({ k: tk(it, 'l'), id: it.id, lvl: 'l', b: res.l, z: res.l.size, a: now, c: now });
  }
  thumbSet(it.id, res.m);
  THUMB_TINY[it.id] = res.u;
  if (thumbToCloud()) cloudEnqueue(it, res.m, res.l); // 云端失败不影响本地，本地失败也不影响云端：两条路径互相独立
}

/* ---------- 云端缩略图（0.1.6b）：读取顺序 本地 → 云盘 → 现场生成；写入批量合并成一次 Git 提交 ---------- */
var THUMB_CLOUD_Q = {};
var CLOUD = { have: {}, miss: {}, hq: [], hTimer: 0, pend: new Map(), pBytes: 0, fTimer: 0, busy: false, down: 0, fails: 0, flights: 0, stat: { hit: 0, miss: 0, put: 0, putFail: 0, batches: 0, bytes: 0 } };
var CLOUD_VER = THUMB_VER;
/** 批量询问“这些文件云盘里有没有缩略图”：同一时刻要的合并成一次请求，避免每个文件一次 404 */
function cloudHas(it) {
  if (CLOUD.have[it.id] !== undefined) return Promise.resolve(CLOUD.have[it.id]);
  if (CLOUD.miss[it.id]) return Promise.resolve(false);
  if (S.share) return Promise.resolve(true); // 分享页没有批量查询权限：直接尝试读取，404 就当没有
  if (Date.now() < CLOUD.down) return Promise.resolve(false);
  return new Promise(function (res) {
    CLOUD.hq.push({ it: it, res: res });
    if (!CLOUD.hTimer) CLOUD.hTimer = setTimeout(cloudHasFlush, 40);
  });
}
async function cloudHasFlush() {
  CLOUD.hTimer = 0;
  var q = CLOUD.hq.splice(0, 400); if (CLOUD.hq.length) CLOUD.hTimer = setTimeout(cloudHasFlush, 40);
  if (!q.length) return;
  try {
    var d = await api('thumbs/has', { json: { items: q.map(function (x) { return { id: x.it.id, s: x.it.s, v: CLOUD_VER }; }) } });
    q.forEach(function (x) { var h = d.have && d.have[x.it.id]; if (h && h.m) CLOUD.have[x.it.id] = true; else CLOUD.miss[x.it.id] = 1; x.res(!!(h && h.m)); });
    CLOUD.fails = 0;
  } catch (e) { CLOUD.down = Date.now() + 60000; q.forEach(function (x) { x.res(false); }); } // 云盘暂时不可用：60 秒内不再查询，不阻塞列表
}
function cloudURL(it, lvl) {
  var qs = 'id=' + it.id + '&sz=' + it.s + '&v=' + CLOUD_VER + '&lvl=' + lvl;
  return S.share ? '/api/s/thumb?s=' + encodeURIComponent(S.share.id) + '&' + qs : '/api/thumb?' + qs;
}
/** 读取云端 128px 缩略图；失败 / 超时 / 没有 都返回 null，由调用方继续现场生成 */
async function cloudFetch(it) {
  if (S.cfg.thumbs === false) return null;
  try {
    if (!(await cloudHas(it))) { CLOUD.stat.miss++; return null; }
    var ac = new AbortController(), tm = setTimeout(function () { ac.abort(); }, 8000);
    try {
      var r = await fetch(cloudURL(it, 'm'), { credentials: 'same-origin', signal: ac.signal });
      if (!r.ok) { CLOUD.miss[it.id] = 1; delete CLOUD.have[it.id]; CLOUD.stat.miss++; return null; }
      var b = await r.blob();
      if (!b.size) return null;
      CLOUD.stat.hit++; return b;
    } finally { clearTimeout(tm); }
  } catch (e) { return null; }
}
async function tinyOf(blob) { // 32px 模糊预览（和现场生成的格式一致：data: URL）
  try {
    var bm = await createImageBitmap(blob), c = document.createElement('canvas'), k = 32 / Math.max(bm.width, bm.height);
    c.width = Math.max(1, Math.round(bm.width * k)); c.height = Math.max(1, Math.round(bm.height * k));
    c.getContext('2d').drawImage(bm, 0, 0, c.width, c.height); if (bm.close) bm.close();
    return c.toDataURL(WEBP_OK ? 'image/webp' : 'image/jpeg', 0.6);
  } catch (e) { return ''; }
}
/** 云盘命中：按当前保存位置写入本地（both / local），并在内存里显示 */
async function thumbFromCloud(it, blob) {
  var u = await tinyOf(blob), now = Date.now();
  if (thumbToLocal()) {
    tPut({ k: tk(it, 'm'), id: it.id, lvl: 'm', b: blob, z: blob.size, a: now, c: now, cl: 1 });
    if (u) tPut({ k: tk(it, 's'), id: it.id, lvl: 's', u: u, b: null, z: u.length, a: now, c: now });
  }
  thumbSet(it.id, blob); if (u) THUMB_TINY[it.id] = u;
}
/** 生成后的上传队列：合并成批，≤ 4MB / 100 张一次 PUT = 一次 Git 提交；上传文件期间先不传，结束后再传 */
function cloudEnqueue(it, m, l) {
  if (CLOUD.have[it.id] || !m || m.size > 96 * 1024 || (l && l.size > 256 * 1024)) return; // 已经在云盘里 / 超过单张上限：不上传
  if (CLOUD.pend.has(it.id)) return;
  CLOUD.pend.set(it.id, { it: it, m: m, l: l || null }); CLOUD.pBytes += m.size + (l ? l.size : 0);
  if (CLOUD.pend.size >= 100 || CLOUD.pBytes >= 3.5 * 1048576) cloudFlushSoon(300); else cloudFlushSoon(5000);
}
function cloudFlushSoon(ms) {
  if (CLOUD.fTimer) { if (ms == null || ms > 400) return; clearTimeout(CLOUD.fTimer); }
  CLOUD.fTimer = setTimeout(cloudFlush, ms == null ? 400 : ms);
}
async function cloudFlush() {
  CLOUD.fTimer = 0;
  if (CLOUD.busy || !CLOUD.pend.size || S.share) return;
  if (typeof U !== 'undefined' && U.running && (ls('gp_thumbup') || '') !== 'off') return; // 上传优先：结束后由 thumbResume() 触发
  if (Date.now() < CLOUD.down) { cloudFlushSoon(Math.max(1000, CLOUD.down - Date.now())); return; }
  CLOUD.busy = true;
  var batch = [], bytes = 0;
  for (var e of CLOUD.pend) { var v = e[1], n = v.m.size + (v.l ? v.l.size : 0); if (batch.length >= 100 || (batch.length && bytes + n > 4 * 1048576)) break; batch.push(v); bytes += n; }
  try {
    var items = [], parts = [];
    batch.forEach(function (v) {
      items.push({ id: v.it.id, s: v.it.s, v: CLOUD_VER, lvl: 'm', len: v.m.size }); parts.push(v.m);
      if (v.l) { items.push({ id: v.it.id, s: v.it.s, v: CLOUD_VER, lvl: 'l', len: v.l.size }); parts.push(v.l); }
    });
    var hdr = new TextEncoder().encode(JSON.stringify({ items: items })), h4 = new Uint8Array(4);
    new DataView(h4.buffer).setUint32(0, hdr.length);
    var res = await fetch('/api/thumbs/put', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body: new Blob([h4, hdr].concat(parts)) });
    var d = await res.json().catch(function () { return {}; });
    if (!res.ok) throw new Error(d.error || ('HTTP ' + res.status));
    batch.forEach(function (v) { CLOUD.pend.delete(v.it.id); CLOUD.have[v.it.id] = true; CLOUD.pBytes -= v.m.size + (v.l ? v.l.size : 0); markCloudSaved(v.it); });
    CLOUD.stat.put += d.saved || 0; CLOUD.stat.batches++; CLOUD.stat.bytes += bytes; CLOUD.fails = 0;
  } catch (er) {
    CLOUD.stat.putFail++; CLOUD.fails++;
    if (CLOUD.fails >= 4) { batch.forEach(function (v) { CLOUD.pend.delete(v.it.id); CLOUD.pBytes -= v.m.size + (v.l ? v.l.size : 0); }); CLOUD.fails = 0; } // 放弃这一批（下次打开时还会重新生成并重试）
    else CLOUD.down = Date.now() + Math.min(60000, 4000 * Math.pow(3, CLOUD.fails - 1));
  } finally {
    CLOUD.busy = false;
    if (CLOUD.pend.size) cloudFlushSoon(CLOUD.pend.size >= 100 ? 300 : 3000);
  }
}
/** 本地记录上“已同步到云盘”的标记（两端状态分别记录） */
async function markCloudSaved(it) { try { var r = await tGet(tk(it, 'm')); if (r && r.b && !r.cl) { r.cl = 1; tPut(r); } } catch (e) {} }
function thumbEnqueue(fi, it, local, file) {
  var job = { id: it.id, it: it, kind: ftype(it.n), fis: fi ? [fi] : [], state: 'q', ac: null, cancelled: false, local: !!local, file: file || null, want: null, seq: ++TH.seq };
  TH.jobs.set(it.id, job);
  TH.q.push(job);
  thumbPump();
}
/** 进入“预取区”的条目：先查缓存，没有才排队（同一个文件只会有一个任务） */
async function thumbShow(fi, it) {
  if (!S.cfg.thumbs || !fi.isConnected) return;
  var id = it.id, u = THUMB_URLS[id];
  if (u !== undefined) { if (u) thumbApply(fi, it); return; }
  if (THUMB_FAIL[id]) return;
  var job = TH.jobs.get(id);
  if (job) { if (job.fis.indexOf(fi) < 0) job.fis.push(fi); return; }
  var rec = await thumbRead(it, 'm');
  if (THUMB_URLS[id] === undefined && rec && rec.n) { thumbSet(id, null); GPM.thumb.hit++; return; } // 负缓存：确定没有缩略图，不再排队
  if (THUMB_URLS[id] === undefined && rec && rec.b) { thumbSet(id, rec.b); GPM.thumb.hit++; }
  u = THUMB_URLS[id];
  if (u !== undefined) { if (u) thumbApply(fi, it); return; }
  if (!fi.isConnected || fi._far === false) return; // 等待缓存读取期间已经滚走：不排队（回来时会再次触发）
  job = TH.jobs.get(id);
  if (job) { if (job.fis.indexOf(fi) < 0) job.fis.push(fi); return; }
  if (THUMB_CLOUD_Q[id]) { THUMB_CLOUD_Q[id].push(fi); return; } // 同一文件的云端读取只发一次
  if (!(S.cfg.thumbs === false)) {
    THUMB_CLOUD_Q[id] = [fi];
    var cb = await cloudFetch(it), fis = THUMB_CLOUD_Q[id] || []; delete THUMB_CLOUD_Q[id];
    if (cb) { await thumbFromCloud(it, cb); GPM.thumb.cloud = (GPM.thumb.cloud || 0) + 1; fis.forEach(function (f) { thumbApply(f, it); }); return; }
    fi = fis.find(function (f) { return f.isConnected && f._far !== false; }) || null;
    if (!fi) return;
    job = TH.jobs.get(id); if (job) { fis.forEach(function (f) { if (job.fis.indexOf(f) < 0) job.fis.push(f); }); return; }
  }
  GPM.thumb.miss++;
  thumbEnqueue(fi, it, false, null);
}
function thumbLeave(fi) {
  var it = fi._it, job = it && TH.jobs.get(it.id);
  if (!job || job.state !== 'q' || job.local) return;
  job.fis = job.fis.filter(function (f) { return f !== fi; });
  if (!job.fis.length) { job.cancelled = true; TH.jobs.delete(job.id); } // 尚未开始、也没有人需要：取消
}
function thumbBindScroll() {
  if (TH.scrollBound) return;
  TH.scrollBound = true;
  TH.lastY = window.scrollY || 0;
  window.addEventListener('scroll', function () { var y = window.scrollY || 0; if (y !== TH.lastY) { TH.dir = y > TH.lastY ? 1 : -1; TH.lastY = y; } }, { passive: true });
}
/** 渲染文件列表后调用：只为进入可视区域附近的条目生成缩略图 */
function thumbWatch(list) {
  if (TH.io) TH.io.disconnect();
  if (TH.near) TH.near.disconnect();
  var keep = {};
  list.forEach(function (x) { keep[x.it.id] = 1; });
  // 目录切换：不在新列表里的任务全部放弃（排队中的移除，运行中的 abort）
  TH.q = TH.q.filter(function (j) { if (j.local || keep[j.id]) return true; j.cancelled = true; TH.jobs.delete(j.id); return false; });
  TH.jobs.forEach(function (j) { if (!j.local && j.state === 'run' && !keep[j.id]) { j.cancelled = true; try { j.ac.abort(); } catch (e) {} } });
  if (!S.cfg.thumbs || !list.length) return;
  tInit(); thumbBindScroll(); thumbTune();
  thumbTinyBatch(list);
  if (!window.IntersectionObserver) { list.forEach(function (x) { x.fi._it = x.it; x.fi._near = true; thumbShow(x.fi, x.it); }); return; }
  // 两个观察器：near = 当前可见（最高优先级）；far = 可见区上下各 300px 的预取区
  TH.near = new IntersectionObserver(function (es) { es.forEach(function (e) { e.target._near = e.isIntersecting; }); thumbPump(); }, { rootMargin: '0px' });
  TH.io = new IntersectionObserver(function (es) {
    es.forEach(function (e) {
      var fi = e.target;
      fi._far = e.isIntersecting;
      if (e.isIntersecting) thumbShow(fi, fi._it); else thumbLeave(fi);
    });
  }, { rootMargin: '300px 0px 300px 0px' });
  list.forEach(function (x) { x.fi._it = x.it; TH.near.observe(x.fi); TH.io.observe(x.fi); });
}
/** 上传完成后直接用本地文件生成缩略图，省去再次下载 */
function thumbFromFile(id, name, file) {
  if (!S.cfg.thumbs || !file || !file.size || !thumbable(name) || TH.jobs.has(id)) return;
  thumbEnqueue(null, { id: id, n: name, s: file.size }, true, file);
}

/* ---------- 预览窗口使用的接口 ---------- */
var BLOB_URLS = {};
/** 取得已缓存的缩略图 blob: 地址（高清 256 优先，其次 128），没有则返回 null（不会触发下载） */
async function thumbPeek(it) {
  if (it.virt) return null;
  for (var i = 0, lv = ['l', 'm']; i < lv.length; i++) {
    var rec = await thumbRead(it, lv[i]);
    if (rec && rec.b) return { url: URL.createObjectURL(rec.b), lvl: lv[i] };
  }
  return null;
}
/** 预览里的图片已经完整加载并解码：复用它生成 256px 高清缩略图，不再额外下载 */
async function thumbFromElement(it, im) {
  if (it.virt) return;
  try {
    if (!S.cfg.thumbs || !im.naturalWidth || im.naturalWidth * im.naturalHeight > Math.min(36e6, thumbMaxPixels())) return;
    if (await thumbRead(it, 'l')) return;
    var sw = im.naturalWidth, sh = im.naturalHeight, k = Math.max(256 / sw, 256 / sh), bmp = null, src = im;
    if (k < 1 && typeof createImageBitmap === 'function') { try { bmp = await createImageBitmap(im, { resizeWidth: Math.round(sw * k), resizeHeight: Math.round(sh * k), resizeQuality: 'medium' }); src = bmp; sw = bmp.width; sh = bmp.height; } catch (e) { bmp = null; } }
    var out = await makeLevels(src, sw, sh, { l: true });
    if (bmp) bmp.close();
    var hadM = await thumbRead(it, 'm');
    if (!hadM) thumbStore(it, out);
    else { var now = Date.now(); tPut({ k: tk(it, 'l'), id: it.id, lvl: 'l', b: out.l, z: out.l.size, a: now, c: now }); }
  } catch (e) {}
}
var FRAC = { f10: 0.1, f50: 0.5, f90: 0.9 };
/** 视频预览帧（10% / 50% / 90%）：只在用户点“预览帧”时按顺序生成，每帧缓存到 IndexedDB */
function videoFrames(it, onFrame) {
  var ac = new AbortController(), keys = ['f10', 'f50', 'f90'];
  (async function () {
    for (var i = 0; i < keys.length && !ac.signal.aborted; i++) {
      try {
        var k = keys[i], rec = await thumbRead(it, k), blob = rec && rec.b;
        if (!blob) {
          var r = await videoThumb(it.n, { url: fileURL(it.id), size: it.s }, FRAC[k], ac.signal, { l: true });
          blob = r.l;
          var now = Date.now();
          tPut({ k: tk(it, k), id: it.id, lvl: k, b: blob, z: blob.size, a: now, c: now });
        }
        if (!ac.signal.aborted) onFrame(k, FRAC[k], blob);
      } catch (e) { if (ac.signal.aborted) return; }
    }
  })();
  return function () { ac.abort(); };
}
