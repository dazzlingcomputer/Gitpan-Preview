/* ================= 预览 ================= */
/* 音量：记住手动调整后的音量与静音状态（localStorage，仅当前设备）。返回清理函数（移除监听器）。 */
function rememberVolume(m) {
  var vol = parseFloat(ls('gp_volume'));
  if (vol >= 0 && vol <= 1) m.volume = vol;
  if (ls('gp_muted') === '1') m.muted = true;
  function onv() { ls('gp_volume', String(m.volume)); ls('gp_muted', m.muted ? '1' : '0'); }
  m.addEventListener('volumechange', onv);
  return function () { m.removeEventListener('volumechange', onv); };
}
/**
 * 媒体参数：按设备决定“分段大小 / 并发数 / SW 缓存上限”。
 *   低内存手机 1MB·2·16MB；普通手机 2MB·3·32MB；普通电脑 2MB·4·48MB；高性能电脑 4MB·6·64MB。
 * 省流量 / 2G·3G 网络降低并发；页面内存紧张（Chrome 可读 JS 堆）时降低缓存。分段只能是 1 / 2 / 4MB（需整除 GitHub 的 20MB 分片）。
 * “设置 → 预览缓存线程数”仍然可以手动覆盖并发数。
 */
function mediaProfile() {
  var m = devMem(), seg, conc, cap;
  if (DEV.mobile) { if (m <= 2) { seg = 1; conc = 2; cap = 16; } else { seg = 2; conc = 3; cap = 32; } }
  else if (m >= 8 && DEV.cores >= 8) { seg = 4; conc = 6; cap = 64; }
  else { seg = 2; conc = 4; cap = 48; }
  if (DEV.save || /(^|-)(2g|3g)$/.test(DEV.eff)) { conc = Math.min(conc, 2); seg = Math.min(seg, 2); }
  if (memRatio() > 0.75) cap = Math.min(cap, 16);
  var n = parseInt(ls('gp_pthreads') || '', 10);
  if (n >= 2 && n <= 8) conc = n;
  return { seg: seg, conc: conc, cap: cap * 1048576 };
}
function swCtl() { return navigator.serviceWorker && navigator.serviceWorker.controller; }
function swPost(msg) { var c = swCtl(); if (c) { try { c.postMessage(msg); } catch (e) {} } }
function swStats() { // 向 Service Worker 请求缓存统计（1.5 秒超时）
  return new Promise(function (res) {
    if (!swCtl()) { res(null); return; }
    var tm = setTimeout(function () { navigator.serviceWorker.removeEventListener('message', on); res(null); }, 1500);
    function on(ev) { if (ev.data && ev.data.t === 'stats') { clearTimeout(tm); navigator.serviceWorker.removeEventListener('message', on); res(ev.data.v); } }
    navigator.serviceWorker.addEventListener('message', on);
    swPost({ t: 'stats' });
  });
}
/* 音视频地址：Service Worker 已接管页面时附带 mt / sg / cm 参数，由它拆分成与 GitHub 分片对齐的分段并发下载、缓存 */
function mediaURL(id, sid) {
  var u = fileURL(id);
  if (VFILE[id] || !swCtl()) return u;
  var p = mediaProfile();
  return u + '&mt=' + p.conc + '&sg=' + p.seg + '&cm=' + Math.round(p.cap / 1048576) + (sid ? '&sid=' + sid : '');
}
/** 彻底释放一个 <audio> / <video>：暂停、清空 src（中断下载）、load() 释放解码器、移出 DOM，并通知 SW 放弃预读 */
function releaseMedia(m, key, sid) {
  if (!m) return;
  try { m.pause(); } catch (e) {}
  try { m.removeAttribute('src'); m.removeAttribute('poster'); m.load(); } catch (e) {}
  if (m.parentNode) m.parentNode.removeChild(m);
  if (key) swPost({ t: 'release', k: key, sid: sid || '' }); // 带会话 id：重新打开同一个视频时，旧播放器迟到的 release 不会影响新会话
}
/* MP4 关键帧索引缓存（IndexedDB 的 kf 存储，轻量 JSON） */
function kfGet(k) {
  return tdb().then(function (db) {
    if (!db || !db.objectStoreNames.contains('kf')) return null;
    return new Promise(function (res) { try { var r = db.transaction('kf', 'readonly').objectStore('kf').get(k); r.onsuccess = function () { res(r.result || null); }; r.onerror = function () { res(null); }; } catch (e) { res(null); } });
  });
}
function kfPut(k, v) { tdb().then(function (db) { try { if (db && db.objectStoreNames.contains('kf')) db.transaction('kf', 'readwrite').objectStore('kf').put(v, k); } catch (e) {} }); }
function fmtDur(s) { s = Math.round(s); var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + ('0' + m).slice(-2) : m) + ':' + ('0' + x).slice(-2); }
/** 分析 MP4 / MOV 的 moov：布局（是否 Fast Start）、编码、分辨率、关键帧索引。结果缓存，并把关键帧索引交给 SW 用于拖动预取。 */
async function analyzeVideo(it, sig) {
  if (!/^(mp4|m4v|mov)$/.test(extOf(it.n))) return null;
  var ck = it.id + '|' + it.s + '|kf2', idx = await kfGet(ck); // 0.1.3b：解析结果增加了轨道 / 编码信息，旧缓存（kf1）自动失效并重新解析一次
  if (!idx) {
    var src = { url: mediaURL(it.id), size: it.s, sw: !!swCtl() }; // 走 SW 的分段缓存：moov 所在分段播放器已经下载过，直接命中
    var r = await mp4Index(bufReader(src, sig), it.s);
    idx = { layout: { brand: r.layout.brand, fastStart: r.layout.fastStart, moov: r.layout.moov, mdat: r.layout.mdat }, dur: r.dur, w: r.w, h: r.h, codec: r.codec, fps: r.fps, frag: r.frag, err: r.err || '', kf: r.kf.slice(0, 20000), video: r.video, audio: r.audio, tracks: r.tracks };
    if (!idx.err || idx.frag || idx.video) kfPut(ck, idx); // 即使关键帧索引不可用（例如样本表不完整），轨道 / 编码信息仍然有用
  }
  if (idx.kf && idx.kf.length) swPost({ t: 'kf', k: fileURL(it.id), idx: idx.kf, dur: idx.dur });
  return idx;
}
function videoInfo(it, idx) {
  var p = [extOf(it.n).toUpperCase()], advice = '';
  if (idx.w) p.push(Math.round(idx.w) + '×' + Math.round(idx.h));
  if (idx.video) p.push(trackLabel(idx.video)); else if (idx.codec) p.push(idx.codec);
  if (idx.audio) p.push('音频 ' + (idx.audio.codec || idx.audio.fourcc) + (idx.audio.ch ? ' ' + idx.audio.ch + 'ch' : ''));
  if (idx.fps) p.push(idx.fps + ' fps');
  if (idx.dur) p.push(fmtDur(idx.dur));
  if (idx.kf && idx.kf.length) p.push('关键帧 ' + idx.kf.length); else if (idx.err && !idx.frag) p.push('无关键帧索引（' + idx.err + '）');
  if (idx.frag) p.push('分片 MP4');
  else if (idx.layout && idx.layout.moov && !idx.layout.fastStart) {
    p.push('moov 在文件末尾');
    if (it.s > 50 * 1048576) advice = '建议上传前重排以加快起播（不重新编码）：ffmpeg -i in.mp4 -c copy -movflags +faststart out.mp4';
  }
  return { text: p.join(' · '), advice: advice };
}
/* ---------- 图片原图加载（0.1.6b）----------
 * 大图拆成几个并行的 Range 请求：Worker 端对应并行读取 GitHub（每个请求只读自己那一段），比单个长连接快；
 * 小图（≤1.5MB）直接一次读取。并记录各阶段耗时，便于区分是“上游慢 / Worker 慢 / 下载量大 / 解码慢”。
 * 不会降低原图质量：拿到的就是原文件字节。localStorage.gp_imgpar = '1' 开启并行读取（默认关闭，待真实环境验证后再作为默认）。 */
var IMG_MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon' };
async function loadImageBlob(it, sig, T) {
  var url = fileURL(it.id), size = it.s || 0, ext = (it.n.split('.').pop() || '').toLowerCase(), type = IMG_MIME[ext] || '';
  T.req = performance.now();
  var one = async function () {
    var r = await fetch(url, { signal: sig, credentials: 'same-origin' });
    if (T.first === undefined) T.first = performance.now();
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var b = await r.blob(); T.done = performance.now(); T.bytes = b.size; T.parts = 1;
    return type ? new Blob([b], { type: type }) : b;
  };
  if (size <= 0 || size <= 1572864 || ls('gp_imgpar') !== '1') return one(); // 默认单连接（与 0.1.5 一致）；并行读取是可选项，见“高级选项”
  var parts = Math.max(2, Math.min(6, Math.ceil(size / 3145728))), step = Math.ceil(size / parts), out = new Array(parts), got = 0, whole = null;
  T.parts = parts;
  try {
    await Promise.all(Array.from({ length: parts }, async function (_, i) {
      var a = i * step, e = Math.min(size, a + step) - 1;
      var r = await fetch(url, { headers: { Range: 'bytes=' + a + '-' + e }, signal: sig, credentials: 'same-origin' });
      if (T.first === undefined) T.first = performance.now();
      if (r.status === 200) { var all = await r.arrayBuffer(); if (all.byteLength === size) { whole = all; return; } throw new Error('size'); }
      if (r.status !== 206) throw new Error('HTTP ' + r.status);
      var buf = await r.arrayBuffer();
      if (buf.byteLength !== e - a + 1) throw new Error('short');
      out[i] = buf; got += buf.byteLength;
    }));
  } catch (e) { if (e && e.name === 'AbortError') throw e; return one(); }
  T.done = performance.now();
  if (whole) { T.bytes = whole.byteLength; return new Blob([whole], { type: type }); }
  T.bytes = got; return new Blob(out, { type: type });
}
function imgMetrics(T) {
  var m = GPM.img = GPM.img || { n: 0, last: null, all: [] };
  var r = { name: T.name, size: T.size, parts: T.parts || 1, fallback: !!T.fallback,
    reqMs: T.req != null ? Math.round(T.req - T.t0) : null, firstByteMs: T.first != null ? Math.round(T.first - T.t0) : null,
    downloadedMs: T.done != null ? Math.round(T.done - T.t0) : null, decodedMs: T.decoded != null ? Math.round(T.decoded - T.t0) : null, shownMs: Math.round(T.shown - T.t0) };
  m.n++; m.last = r; m.all.push(r); if (m.all.length > 12) m.all.shift();
}
function openPreview(item) {
  if (item.t === 'f' && !item.virt && arIsArchive(item.n)) { openArchive(item); return; }
  var list = S.items.filter(function (x) { return x.t === 'f' && PREV[ftype(x.n)]; });
  var idx = list.findIndex(function (x) { return x.id === item.id; });
  if (idx < 0) { list = [item]; idx = 0; }
  var m = openMask('pvm');
  var title = el('div', { class: 'pvt' }), body = el('div', { class: 'pvb' });
  var dlBtn = el('button', { class: 'ib', title: '下载', 'aria-label': '下载' }, icon('download'));
  var minBtn = el('button', { class: 'ib pvmin', title: '缩小化', 'aria-label': '缩小化', style: 'display:none', onclick: function () { miniShrink(m); } }, icon('minimize'));
  var pv = el('div', { class: 'pv' }, el('div', { class: 'pvh' }, title, dlBtn, minBtn, el('button', { class: 'ib', title: '关闭', 'aria-label': '关闭', onclick: function () { m.close(); } }, icon('x'))), body);
  m.appendChild(pv);
  m.addEventListener('mousedown', function (e) { if (e.target === m && !m.classList.contains('restoring') && canClose()) m.close(); });
  m.esc = function () { if (canClose()) m.close(); }; // 刚从悬浮球展开时忽略连点
  var seq = 0, cleans = [], txt = null; // txt：当前的文本预览（用于保护未保存的编辑）
  function canClose() { return !txt || txt.canLeave(); }
  /* 每次切换文件 / 关闭预览都会执行：移除监听器、释放播放器与 blob 地址、取消后台任务 */
  function runCleans() { var c = cleans; cleans = []; txt = null; c.forEach(function (f) { try { f(); } catch (e) {} }); }
  function on(t, ev, fn, opt) { t.addEventListener(ev, fn, opt); cleans.push(function () { t.removeEventListener(ev, fn, opt); }); }
  function nav(d) { if (list.length < 2) return; show((idx + d + list.length) % list.length); }
  /* 触控板左右滑动：只在图片之间切换 */
  function swipeImage(d) {
    var n = list.length;
    for (var k = 1; k < n; k++) { var j = ((idx + d * k) % n + n) % n; if (ftype(list[j].n) === 'img') { show(j); return; } }
  }
  /* 音乐上一首 / 下一首 / 播完续播：只在音频之间切换；随机模式按洗牌顺序走完一轮再重洗。没有其他音频时返回 false */
  var bag = [], history = [];
  function skipAudio(d, ended) {
    var audios = [];
    list.forEach(function (x, i) { if (ftype(x.n) === 'audio') audios.push(i); });
    if (audios.length < 2) return false;
    var j;
    if (playMode() === 'shuffle') {
      if (d < 0 && history.length) j = history.pop();
      else {
        bag = bag.filter(function (i) { return i !== idx; });
        if (!bag.length) { bag = audios.filter(function (i) { return i !== idx; }); for (var k = bag.length - 1; k > 0; k--) { var r = Math.floor(Math.random() * (k + 1)), t = bag[k]; bag[k] = bag[r]; bag[r] = t; } }
        j = bag.pop(); history.push(idx); if (history.length > 100) history.shift();
      }
    } else j = audios[(audios.indexOf(idx) + d + audios.length) % audios.length];
    show(j);
    return true;
  }
  var prev = el('button', { class: 'nav l', 'aria-label': '上一个', onclick: function () { nav(-1); } }, icon('chev'));
  var next = el('button', { class: 'nav r', 'aria-label': '下一个', onclick: function () { nav(1); } }, icon('chev'));
  function onKey(e) { if (MASKS[MASKS.length - 1] !== m) return; if (e.target && /TEXTAREA|INPUT/.test(e.target.tagName)) return; if (txt && txt.editing()) return; if (e.key === 'ArrowLeft') nav(-1); else if (e.key === 'ArrowRight') nav(1); }
  document.addEventListener('keydown', onKey);
  m.onclose = function () { document.removeEventListener('keydown', onKey); runCleans(); body.innerHTML = ''; m.media = null; if (m._au && m._au._actx) m._au._actx.close().catch(function () {}); m._au = null; if (MINI.mask === m) { MINI.mask = null; miniHideBall(); } };
  function show(i) {
    runCleans(); // 先释放上一个文件的播放器 / 监听器 / 后台任务
    idx = i; var it = list[i], my = ++seq, typ = it.mpegts ? 'video' : ftype(it.n); // mpegts：内容识别为视频的 .ts 文件
    var isMedia = typ === 'audio' || typ === 'video';
    if (isMedia && MINI.mask && MINI.mask !== m) miniClose(); // 同时只播放一个音视频
    m.media = null; minBtn.style.display = isMedia ? '' : 'none'; pv.classList.toggle('pv-video', typ === 'video');
    var key = fileURL(it.id);
    title.textContent = ''; title.appendChild(document.createTextNode(it.n)); title.appendChild(el('small', { text: fmtSize(it.s) + (list.length > 1 ? ' · ' + (i + 1) + ' / ' + list.length : '') }));
    dlBtn.onclick = function () { download(fileURL(it.id, true)); };
    body.innerHTML = '';
    var wrap = el('div', { class: 'pvc' }), spin = el('div', { class: 'pvs' }, el('div', { class: 'spin' }));
    body.appendChild(wrap);
    if (list.length > 1) { body.appendChild(prev); body.appendChild(next); }
    function ready() { if (my !== seq) return; spin.remove(); wrap.classList.add('in'); }
    function fail(msg) { if (my !== seq) return; spin.remove(); wrap.innerHTML = ''; wrap.className = 'pvc info in'; wrap.appendChild(el('p', { text: msg || '无法预览此文件' })); wrap.appendChild(el('button', { class: 'btn pri', style: 'margin-top:12px', onclick: function () { download(fileURL(it.id, true)); } }, icon('download'), '下载文件')); }
    /** 缓存里的缩略图（如果有）作为封面 / 占位；不触发任何下载 */
    function peek(cb) { thumbPeek(it).then(function (pk) { if (!pk) return; if (my !== seq) { URL.revokeObjectURL(pk.url); return; } cleans.push(function () { URL.revokeObjectURL(pk.url); }); cb(pk.url); }).catch(function () {}); }
    var url = fileURL(it.id);
    gpMark('pv:open');
    if (typ === 'img') {
      body.appendChild(spin);
      var im = el('img', { alt: it.n });
      peek(function (u) { if (!im.complete || !im.naturalWidth) { var ph = el('img', { class: 'ph', alt: '', src: u }); wrap.insertBefore(ph, im); im._ph = ph; } }); // 先显示缓存的缩略图，原图加载完成后替换
      var iac = new AbortController(), IT = { t0: performance.now(), name: it.n, size: it.s || 0 };
      cleans.push(function () { iac.abort(); im.onload = im.onerror = null; im.removeAttribute('src'); }); // 快速切换时中断尚未完成的大图下载
      im.onload = function () {
        IT.shown = performance.now(); imgMetrics(IT);
        if (im._ph) im._ph.remove();
        ready();
        thumbFromElement(it, im); // 只在预览真正打开时，用已经解码的原图生成 256px 高清缩略图（不额外下载）
      };
      im.onerror = function () { fail('图片加载失败（文件可能已损坏或格式不受支持）'); };
      wrap.appendChild(im);
      cleans.push(imageZoom(wrap, im, { swipe: swipeImage, canSwipe: list.filter(function (x) { return ftype(x.n) === 'img'; }).length > 1 }));
      (it.virt ? fetch(url).then(function (r) { return r.blob(); }) : loadImageBlob(it, iac.signal, IT)).then(function (blob) {
        if (my !== seq) return;
        var u = URL.createObjectURL(blob); cleans.push(function () { URL.revokeObjectURL(u); });
        IT.decodeStart = performance.now(); im.src = u;
        if (im.decode) im.decode().then(function () { IT.decoded = performance.now(); }, function () {});
      }, function (e) {
        if (my !== seq || (e && e.name === 'AbortError')) return;
        IT.fallback = true; im.src = url; // 并行读取失败：回退到浏览器自己加载
      });
    } else if (it.virt && (typ === 'video' || typ === 'office')) {
      if (typ === 'video') { wrap.className = 'pvc in'; wrap.appendChild(el('video', { src: url, controls: true, autoplay: true, playsinline: true, style: 'max-width:100%;max-height:100%' })); minBtn.style.display = 'none'; ready(); }
      else fail('压缩包内的 Office 文档无法在线预览，请解压后查看或直接下载');
    } else if (typ === 'video' && window.GPPlayer && !/\.(webm|ogv)$/i.test(it.n)) {
      /* 0.1.4b：自定义播放器（MSE + WebCodecs 混合引擎，不使用原生 controls）。localStorage.gp_player = 'legacy' 可退回 0.1.3b 的原生播放器 */
      wrap.className = 'pvc in gpp-host';
      var gpp = window.GPPlayer.mount(wrap, { url: url, name: it.n, size: it.s, fileId: it.id, downloadUrl: fileURL(it.id, true), autoplay: ls('gp_autoplay') !== '0', onClose: function () { m.close(); } });
      var ctl = function () { return gpp.controller(); };
      cleans.push(progressBind({ id: it.id, media: {
        time: function () { var c = ctl(); return c ? c.getSnapshot().currentTime : 0; },
        duration: function () { var c = ctl(); return c ? c.getSnapshot().duration : 0; },
        seek: function (t) { var c = ctl(); if (c) c.seek(t); },
        playing: function () { var c = ctl(), s = c && c.getSnapshot(); return !!s && s.state === 'playing'; } } }));
      cleans.push(function () { gpp.destroy(); });
      var posterImg = null;
      peek(function (u) { gpp.setPoster(u); posterImg = el('img', { src: u, alt: '' }); });
      var snapOf = function () { var c = gpp.controller(); return c ? c.getSnapshot() : null; };
      m.media = { kind: 'video', progress: function () { var s = snapOf(); return s && s.duration ? s.currentTime / s.duration : 0; },
        toggle: function () { var c = gpp.controller(); if (c) c.togglePlay(); },
        playing: function () { var s = snapOf(); return !!s && (s.state === 'playing' || (s.state === 'buffering' && s.wantPlay)); },
        image: function () { var v = wrap.querySelector('canvas.gpp-canvas') || wrap.querySelector('video.gpp-video'); if (v && (v.tagName === 'CANVAS' ? v.width > 2 : v.videoWidth)) return v; return posterImg; } };
      ready();
    } else if (typ === 'video') {
      /* 播放会话：sid 唯一；所有事件都经过 dispatch → psReduce，不属于当前会话的事件被忽略。
       * 普通 seek 只改 currentTime，不会重设 src / 不会 load()；只有“确实需要恢复媒体管线”时才受控重建（最多 2 次，保留目标时间）。 */
      var sid = uid(), ps = psNew(sid), tracker = seekTracker(), autoplay = ls('gp_autoplay') !== '0';
      var vd = el('video', { controls: true, playsinline: true, preload: autoplay ? 'auto' : 'metadata' });
      cleans.push(rememberVolume(vd));
      var t0 = performance.now(), seekAt = 0, played = 0, firstFrame = false, stateSince = performance.now(), lastLvl = '', pend = null, info = null, verdict = null, picChk = 0;
      var md = GPM.media; md.init = md.init || []; md.first = md.first || []; md.play = md.play || []; md.seek = md.seek || []; md.waits = md.waits || 0; md.errs = md.errs || []; md.playRes = md.playRes || []; md.recovers = md.recovers || 0; md.sessions = md.sessions || [];
      var mt = { sid: sid, name: it.n, ctl: !!swCtl(), t0: Date.now(), ev: {}, playCalls: 0, playRes: '', waits: 0, state: 'idle' };
      md.sessions.push(mt); if (md.sessions.length > 8) md.sessions.shift();
      var mark = function (n) { if (mt.ev[n] === undefined) mt.ev[n] = Math.round(performance.now() - t0); };
      /* 覆盖层：加载 / 缓冲 / 跳转显示转圈 + 文字；自动播放被拒显示“点击播放”；错误 / 不支持显示原因与操作。播放中不遮挡画面。 */
      var ovSpin = el('div', { class: 'spin' }), ovMsg = el('div', { class: 'pvom' }), ovAct = el('div', { class: 'pvoa' });
      var ov = el('div', { class: 'pvo' }, ovSpin, ovMsg, ovAct);
      var hold = true; TH.hold = (TH.hold | 0) + 1; // 预览打开期间暂停启动新的缩略图任务，别和播放器抢连接
      function relHold() { if (hold) { hold = false; TH.hold--; thumbPump(); } }
      cleans.push(relHold); var holdTm = setTimeout(relHold, 10000); cleans.push(function () { clearTimeout(holdTm); });
      function dlBtn2() { return el('button', { class: 'btn', onclick: function () { download(fileURL(it.id, true)); } }, icon('download'), '下载原文件'); }
      function paint() {
        var s = ps, spin = !!PS_SPIN[s.state], blk = s.state === 'error' || (s.state === 'unsupported' && !s.audioOnly);
        var tail = !!(info && info.layout && info.layout.moov && !info.layout.fastStart);
        var msg = psLabel(s, tail), show = spin || blk || s.state === 'unsupported' || (s.state === 'ready' && s.needClick);
        mt.state = s.state;
        ov.classList.toggle('on', show); ov.classList.toggle('blk', blk);
        ovSpin.style.display = spin ? '' : 'none';
        ovMsg.textContent = show ? msg : '';
        ovAct.innerHTML = '';
        if (s.state === 'ready' && s.needClick) ovAct.appendChild(el('button', { class: 'pvbig', 'aria-label': '点击播放', title: '点击播放', onclick: function () { playNow(); } }, icon('play')));
        if (s.state === 'error') { ovAct.appendChild(el('button', { class: 'btn pri', onclick: function () { dispatch({ t: 'retry' }); } }, '重试')); ovAct.appendChild(dlBtn2()); }
        if (s.state === 'unsupported') {
          if (s.audioOnly) ovAct.appendChild(el('button', { class: 'btn', onclick: function () { ov.classList.remove('on'); if (vd.paused) playNow(); } }, '仅播放音频'));
          ovAct.appendChild(dlBtn2());
        }
      }
      function dispatch(ev) {
        if (my !== seq) return; // 预览已切换 / 关闭：整个会话作废
        ev.sid = sid;
        var prev = ps.state;
        ps = psReduce(ps, ev);
        if (ps.state !== prev) { stateSince = performance.now(); lastLvl = ''; }
        paint();
        if (ps.fx === 'recover') recover();
      }
      /** 受控重建媒体管线：同一个 <video> 元素，同一个会话；保留目标时间（连续拖动时是最后一次拖动的位置）；第 2 次起改用不经 SW 的直连地址 */
      function recover() {
        var t = resumeTime(tracker, vd.currentTime), resume = ps.want || !vd.paused;
        md.recovers++; mt.recovers = (mt.recovers || 0) + 1;
        pend = { t: t, resume: resume };
        try { vd.pause(); } catch (e) {}
        vd.src = ps.recoveries >= 2 ? fileURL(it.id) : mediaURL(it.id, sid);
        vd.load();
      }
      /** 立即进入播放流程：在用户手势有效期内同步调用 play()；Promise 的两种结局都被处理 */
      function playNow() {
        dispatch({ t: 'play-requested' });
        mt.playCalls++;
        var tp = performance.now(), p;
        try { p = vd.play(); } catch (e) { mt.playRes = (e && e.name) || 'Error'; dispatch({ t: 'play-rejected', name: mt.playRes }); return; }
        if (p && p.then) p.then(function () { mt.playRes = 'ok'; md.playRes.push('ok'); mark('play-ok'); }, function (e) {
          var n = (e && e.name) || 'Error'; mt.playRes = n; md.playRes.push(n); // NotAllowedError（自动播放被拒）与 AbortError / NotSupportedError（加载 / 编码问题）分开处理
          dispatch({ t: 'play-rejected', name: n });
        });
      }
      function noPicture() {
        if (ps.state === 'unsupported' || my !== seq) return;
        if (info && info.err === '没有视频轨') return; // 本来就是纯音频
        var v = info && info.video;
        dispatch({ t: 'unsupported-video', msg: v ? unsupportedHelp(v) : '此视频的画面轨道无法被当前浏览器解码，只能听到声音（常见于 HEVC / H.265）。可下载原文件，用支持的播放器观看。Gitpan 不会也无法在服务端转码。', audioOk: true });
      }
      var wd = setInterval(function () { // 看门狗：加载 / 缓冲 / 跳转停留过久 → 先提示“比平时慢”，再转为带重试按钮的错误，不会无限转圈
        var lvl = psStallLevel(ps.state, performance.now() - stateSince);
        if (lvl && lvl !== lastLvl) { lastLvl = lvl; dispatch({ t: 'stall', level: lvl, msg: ps.state === 'loading-metadata' ? '读取视频信息超时：文件可能很大或元数据在文件末尾，网络较慢。可以重试，或下载原文件。' : '长时间没有收到视频数据，请检查网络后重试。' }); if (lvl === 'hard') { try { vd.pause(); } catch (e) {} } }
      }, 500);
      cleans.push(function () { clearInterval(wd); });
      on(vd, 'loadstart', function () { mark('loadstart'); });
      on(vd, 'loadedmetadata', function () {
        mark('loadedmetadata'); md.init.push(Math.round(performance.now() - t0));
        if (pend) { var pp = pend; pend = null; try { if (pp.t > 0) vd.currentTime = pp.t; } catch (e) {} if (pp.resume) playNow(); }
        dispatch({ t: 'metadata' });
      });
      on(vd, 'loadeddata', function () {
        mark('loadeddata'); relHold();
        if (!firstFrame) { firstFrame = true; md.first.push(Math.round(performance.now() - t0)); }
        dispatch({ t: 'loadeddata' });
      });
      on(vd, 'canplay', function () { mark('canplay'); dispatch({ t: 'canplay', playingNow: !vd.paused && vd.readyState >= 3 }); if (seekAt && vd.readyState >= 3 && vd.paused) { md.seek.push(Math.round(performance.now() - seekAt)); seekAt = 0; } });
      on(vd, 'play', function () { if (!played) played = performance.now(); });
      on(vd, 'playing', function () {
        mark('playing');
        if (played > 0) { md.play.push(Math.round(performance.now() - played)); played = -1; }
        if (seekAt) { md.seek.push(Math.round(performance.now() - seekAt)); seekAt = 0; }
        dispatch({ t: 'playing' });
        if (!picChk) picChk = setTimeout(function () { if (my === seq && noPictureAfterPlay(vd)) noPicture(); }, 1200); // 有声音但没有画面：视频轨没有被解码（HEVC 等）
      });
      on(vd, 'waiting', function () { md.waits++; mt.waits++; dispatch({ t: 'waiting' }); });
      on(vd, 'pause', function () { dispatch({ t: 'pause' }); });
      on(vd, 'ended', function () { dispatch({ t: 'ended' }); });
      on(vd, 'seeking', function () {
        seekAt = performance.now();
        var g = tracker.start(vd.currentTime);
        dispatch({ t: 'seeking', time: vd.currentTime });
        swPost({ t: 'seek', k: key, time: vd.currentTime, sid: sid, gen: g }); // 提前告诉 SW：放弃旧位置的预读，必要时预取目标关键帧；带代数，过期提示会被忽略
      });
      on(vd, 'seeked', function () { var g = tracker.gen; dispatch({ t: 'seeked', gen: g, playingNow: !vd.paused && vd.readyState >= 3 }); tracker.done(g); });
      on(vd, 'error', function () {
        if (my !== seq) return;
        var e = vd.error, code = e ? e.code : 0;
        md.errs.push(code + ':' + String((e && e.message) || '').slice(0, 60)); mt.err = code;
        dispatch({ t: 'error', code: code, codecBad: !!(verdict && verdict.state === 'unsupported'), msg: verdict && verdict.state === 'unsupported' ? verdict.detail : '' });
        if (!analyzing) analyze(); // 不支持的编码常常在 loadedmetadata 之前就报错：马上解析 moov，把“无法播放”换成具体的编码说明（HEVC / 10-bit / HDR …）
      });
      peek(function (u) { if (!vd.currentTime && vd.readyState < 2) vd.poster = u; });
      dispatch({ t: 'open', autoplay: autoplay });
      m.media = { kind: 'video', progress: function () { return vd.duration ? vd.currentTime / vd.duration : 0; }, playing: function () { return !vd.paused; }, image: function () { return vd.readyState >= 2 ? vd : null; },
        toggle: function () { if (vd.paused) vd.play().catch(function () {}); else vd.pause(); } };
      vd.src = mediaURL(it.id, sid); wrap.appendChild(vd); wrap.appendChild(ov); requestAnimationFrame(ready);
      cleans.push(progressBind({ id: it.id, media: { time: function () { return vd.currentTime; }, duration: function () { return isFinite(vd.duration) ? vd.duration : 0; }, seek: function (t) { vd.currentTime = t; }, playing: function () { return !vd.paused && !vd.seeking; } } }));
      cleans.push(function () { clearTimeout(picChk); releaseMedia(vd, key, sid); });
      if (autoplay) playNow(); // 点击预览 → 立即进入播放流程（此时用户手势仍然有效）
      // 容器分析（布局 / 编码 / 关键帧索引）与编码兼容性评估：元数据就绪后进行一次，结果缓存
      var aac = new AbortController(), chip = null, frames = null, analyzing = false;
      cleans.push(function () { aac.abort(); });
      function analyze() { // 只做一次：元数据就绪后（空闲时），或者 <video> 在元数据之前就出错时（立刻，用来给出具体的编码说明）
        if (analyzing) return; analyzing = true;
        var go = function () {
          if (my !== seq || aac.signal.aborted) return;
          analyzeVideo(it, aac.signal).then(function (r) {
            if (!r || my !== seq) return;
            info = r; paint();
            var inf = videoInfo(it, r);
            chip = el('div', { class: 'pvi' }, el('span', { text: inf.text }), inf.advice ? el('small', { text: inf.advice }) : null);
            body.appendChild(chip);
            if (r.video) {
              var mc = navigator.mediaCapabilities;
              assessVideo(r.video, { canPlayType: function (t) { return vd.canPlayType(t); }, decodingInfo: mc && mc.decodingInfo ? function (c) { return mc.decodingInfo(c); } : null }, r.fps).then(function (v) {
                if (my !== seq) return;
                verdict = v; mt.verdict = v.state + '/' + v.how;
                if (v.state === 'unsupported') {
                  if (chip) chip.appendChild(el('small', { text: '当前浏览器无法解码此视频轨' }));
                  dispatch({ t: 'unsupported-video', msg: v.detail, audioOk: !!r.audio });
                } else if (v.state === 'maybe' && chip) chip.appendChild(el('small', { text: '浏览器对此编码的支持不确定' }));
              }).catch(function () {});
            }
          }).catch(function () {});
        };
        go();
      }
      on(vd, 'loadedmetadata', function () { if (window.requestIdleCallback) requestIdleCallback(analyze, { timeout: 1500 }); else setTimeout(analyze, 400); }, { once: true });
      // 预览帧（10% / 50% / 90%）：只在用户点击后才生成
      var fbox = el('div', { class: 'pvf' });
      var fbtn = el('button', { class: 'btn', text: '预览帧', title: '生成 10% / 50% / 90% 位置的帧，点击可跳转' });
      fbtn.onclick = function () {
        fbtn.disabled = true; fbtn.textContent = '生成中…';
        frames = videoFrames(it, function (k, frac, blob) {
          var u = URL.createObjectURL(blob); cleans.push(function () { URL.revokeObjectURL(u); });
          fbox.appendChild(el('img', { src: u, alt: Math.round(frac * 100) + '%', title: '跳转到 ' + Math.round(frac * 100) + '%', onclick: function () { if (isFinite(vd.duration)) vd.currentTime = vd.duration * frac; } }));
          fbtn.remove();
        });
        cleans.push(function () { if (frames) frames(); });
      };
      fbox.appendChild(fbtn); body.appendChild(fbox);
    } else if (typ === 'audio') {
      wrap.className = 'pvc apw in'; body.classList.add('hasap');
      cleans.push(function () { body.classList.remove('hasap'); });
      cleans.push(audioPlayer({ wrap: wrap, it: it, holder: m, onSkip: skipAudio, onMedia: function (md) { m.media = md; } })); ready();
    } else if (typ === 'pdf') {
      wrap.appendChild(el('iframe', { src: url, title: it.n })); requestAnimationFrame(ready);
    } else if (typ === 'office') {
      body.appendChild(spin);
      officeSrc(it).then(function (u) {
        if (my !== seq) return;
        var fr = el('iframe', { title: it.n, allowfullscreen: true });
        fr.onload = ready;
        fr.src = 'https://view.officeapps.live.com/op/embed.aspx?src=' + encodeURIComponent(u);
        wrap.appendChild(fr);
        setTimeout(ready, 20000);
      }).catch(function (e) { fail(e.message); });
    } else if (typ === 'txt' || typ === 'code') {
      body.appendChild(spin);
      txt = textPreview(it, wrap, dlBtn.parentNode, dlBtn, ready, fail, function () { return my === seq; }, function () { it.mpegts = true; show(i); });
      cleans.push(txt);
    } else {
      wrap.className = 'pvc info in'; wrap.appendChild(el('span', { class: 'fi t-' + typ }, icon(ICO[typ] || 'file'))); wrap.appendChild(el('div', { style: 'font-weight:600;word-break:break-all', text: it.n }));
      wrap.appendChild(el('p', { text: '此类型暂不支持预览 · ' + fmtSize(it.s) }));
      wrap.appendChild(el('button', { class: 'btn pri', style: 'margin-top:12px', onclick: function () { download(fileURL(it.id, true)); } }, icon('download'), '下载文件'));
    }
  }
  show(idx);
}
/** 设置页“性能诊断”：汇总本机缩略图 / 播放器 / Service Worker / Worker 的统计（只有实际发生过的操作才有数据） */
/** 浏览器层：/api/file 请求里有多少经过了 Service Worker（workerStart > 0）——用来回答“Worker 读了很多、SW 却是 0”是口径不同还是绕过了 SW */
function resStats() {
  var o = { n: 0, sw: 0, bytes: 0 };
  try { performance.getEntriesByType('resource').forEach(function (e) { if (e.name.indexOf('/api/file') < 0 && e.name.indexOf('/api/s/file') < 0) return; o.n++; if (e.workerStart > 0) o.sw++; o.bytes += e.encodedBodySize || 0; }); } catch (e) {}
  return o;
}
async function gpDiag() {
  var G = GPM.thumb, M = GPM.media, L = [];
  var avg = function (a) { return a && a.length ? Math.round(a.reduce(function (x, y) { return x + y; }, 0) / a.length) : null; };
  var us = await tUsage(), sw = await swStats(), ws = null;
  try { var r = await fetch('/api/media-stats', { credentials: 'same-origin' }); if (r.ok) ws = await r.json(); } catch (e) {}
  L.push('【设备】内存 ' + (DEV.mem || '未知') + 'GB · CPU ' + DEV.cores + ' 核 · ' + (DEV.mobile ? '手机' : '电脑') + ' · 缩略图并发 ' + TH.max + '/' + (TH.base || thumbBaseConc()) + ' · 媒体参数 ' + JSON.stringify(mediaProfile()));
  L.push('【缩略图】生成 ' + G.jobs + ' 张，平均 ' + (G.jobs ? Math.round(G.genMs / G.jobs) : '-') + ' ms；解码平均 ' + (G.decodeN ? Math.round(G.decodeMs / G.decodeN) : '-') + ' ms；缓存命中 ' + G.hit + ' · 32px 预览命中 ' + G.tinyHit + ' · 未命中 ' + G.miss + ' · 无缩略图 ' + G.perm + ' · 失败 ' + G.fail + '；下载 ' + (G.netBytes / 1048576).toFixed(1) + ' MB');
  Object.keys(G.byKind).forEach(function (k) { L.push('    ' + k + '：' + G.byKind[k].n + ' 张，平均 ' + Math.round(G.byKind[k].ms / G.byKind[k].n) + ' ms'); });
  L.push('【缩略图缓存】' + us.count + ' 条 · ' + (us.bytes / 1048576).toFixed(1) + ' / ' + (THUMB_CAP / 1048576) + ' MB');
  var rs = resStats(), kb = function (n) { return (n / 1048576).toFixed(1) + ' MB'; };
  L.push('【播放器】初始化(元数据) ' + (avg(M.init) == null ? '-' : avg(M.init) + ' ms') + ' · 首帧 ' + (avg(M.first) == null ? '-' : avg(M.first) + ' ms') + ' · 点击播放→开始 ' + (avg(M.play) == null ? '-' : avg(M.play) + ' ms') + ' · 拖动→恢复 ' + (avg(M.seek) == null ? '-' : avg(M.seek) + ' ms（' + M.seek.length + ' 次）') +
    ' · 等待(waiting) ' + (M.waits || 0) + ' 次 · 受控恢复 ' + (M.recovers || 0) + ' 次 · play() 结果 ' + ((M.playRes || []).slice(-5).join(',') || '-') + ' · 媒体错误 ' + ((M.errs || []).slice(-5).join(',') || '无') + ' · 本页由 SW 控制：' + (swCtl() ? '是' : '否'));
  (M.sessions || []).slice(-3).forEach(function (m) {
    L.push('    会话 ' + m.sid.slice(0, 6) + ' ' + m.name + ' · 状态 ' + m.state + ' · 事件(ms) ' + Object.keys(m.ev).map(function (k) { return k + ':' + m.ev[k]; }).join(' ') + ' · play()×' + m.playCalls + '=' + (m.playRes || '-') + (m.verdict ? ' · 编码判定 ' + m.verdict : ''));
  });
  L.push('【页面请求】/api/file 资源 ' + rs.n + ' 个（经 Service Worker ' + rs.sw + ' 个 · 未经 SW ' + (rs.n - rs.sw) + ' 个）· 页面收到 ' + kb(rs.bytes) + '（缩略图的 <video> 直链读取属于“未经 SW”）');
  if (sw) {
    var swSt = sw.st, fbk = Object.keys(sw.fb || {}).map(function (k) { return k + '×' + sw.fb[k]; }).join(' '), byk = Object.keys(sw.byp || {}).map(function (k) { return k + '×' + sw.byp[k]; }).join(' ');
    L.push('【Service Worker v' + (sw.v || 2) + '】已运行 ' + Math.round((sw.up || 0) / 1000) + ' 秒（浏览器回收 SW 后计数会清零）· 播放器请求 ' + swSt.req + ' · 分段下载 ' + swSt.seg + ' 个（' + kb(swSt.segBytes) + '）· 内存命中率 ' + (sw.hitRate * 100).toFixed(0) + '% · 预读命中 ' + (swSt.pfHit || 0) + '/' + swSt.prefetch + ' · 放弃的预读 ' + swSt.aborted + '（被抢占 ' + (swSt.preempted || 0) + '）· 拖动 ' + swSt.seeks + '（提示 ' + swSt.hint + '，过期 ' + (swSt.hintStale || 0) + '）· 淘汰 ' + swSt.evict + ' · 缓存 ' + kb(sw.bytes) + '/' + (sw.cap / 1048576) + ' MB');
    L.push('    并发 ' + sw.conc + '（运行 ' + sw.running + '，其中预读 ' + (sw.lowRunning || 0) + '，排队 ' + sw.queued + '）· 分段均速 ' + sw.kbps + ' KB/s · 首字节 ' + sw.ttfbMs + ' ms · 重试 ' + swSt.retry + ' · 网络层错误(含 HTTP2 协议错误) ' + (swSt.netErrors || 0) + ' · 失败 ' + swSt.errors + ' · 浏览器取消 ' + (swSt.cancelReq || 0) + ' · 兜底直连 ' + (swSt.fallback || 0) + (fbk ? '（' + fbk + '）' : '') + ' · 未拦截 ' + (swSt.bypass || 0) + (byk ? '（' + byk + '）' : '') + ' · Worker 命中 ' + swSt.workerHit + '/' + (swSt.workerHit + swSt.workerMiss));
    (sw.active || []).slice(0, 4).forEach(function (a) { L.push('    活动任务 文件 ' + a.f + ' 段 ' + a.i + ' ' + a.s + ' 优先级 ' + a.p + ' 等待者 ' + a.r); });
  } else L.push('【Service Worker】未接管本页面（刷新一次后生效）· 此时播放器请求不经过 SW 分段缓存，分段下载为 0 属于预期');
  if (ws) {
    var b = ws.bytes || { upstreamReceivedBytes: ws.upBytes, usefulBytes: 0, discardedBytes: 0, downstreamBytes: 0 };
    var rsn = Object.keys(ws.reasons || {}).map(function (k) { return k + '×' + ws.reasons[k]; }).join(' ');
    L.push('【Worker 实例 v' + (ws.version || '?') + '】GitHub API 请求 ' + ws.api + '（读分片 ' + ws.up + '，重试 ' + (ws.upRetry || 0) + '，错误 ' + (ws.upErr || 0) + '）· 上游接收 ' + kb(b.upstreamReceivedBytes) + '（有用 ' + kb(b.usefulBytes) + ' · 丢弃 ' + kb(b.discardedBytes) + '）· 下发给浏览器 ' + kb(b.downstreamBytes) + ' · 上游 Range 成功 ' + ws.upRange + ' 次 / 回退整片 ' + ws.upFull + ' 次' + (rsn ? '（原因：' + rsn + '）' : '') + ' · raw 通道请求 ' + (ws.upRaw || 0));
    L.push('    块缓存命中率 ' + (ws.l1HitRate * 100).toFixed(0) + '% · 合并请求 ' + ws.l1Join + ' · 取消 ' + ws.aborted + ' · 缓存 ' + kb(ws.l1Bytes) + '/' + (ws.l1Max / 1048576) + ' MB · Cache API ' + (ws.l2Enabled ? '可用（命中 ' + ws.l2Hit + '）' : '不可用（workers.dev 域名下为正常现象）') + ' · 文件请求 ' + (ws.reqTotal || 0) + '（缓存路径 ' + ws.reqCached + ' / 流式 ' + ws.reqStream + ' / 开放 Range 截断 ' + (ws.reqClamped || 0) + '）· 响应头前失败 ' + (ws.preflightFail || 0) + ' · 响应头后失败(流中断) ' + (ws.streamFail || 0) + ' · 客户端取消 ' + (ws.streamCancel || 0) + ' · 旧索引补全 ' + (ws.legacyProbe || 0) + '（仅统计当前 Worker 实例，不同实例各自计数）');
    var wtr = (ws.traces || []).slice(-4);
    wtr.forEach(function (t) { L.push('    Worker 请求 ' + t.rid + ' ' + t.rg + ' → ' + t.st + ' ' + t.ms + 'ms ' + (t.cache || '') + (t.fb ? ' 回退:' + t.fb : '') + (t.err ? ' 错误:' + t.err : '') + ' 接收/有用/丢弃/下发 ' + t.recv + '/' + t.useful + '/' + t.discarded + '/' + t.down); });
  }
  if (sw && sw.traces && sw.traces.length) sw.traces.slice(-3).forEach(function (t) { L.push('    SW 分段 ' + t.rid + ' ' + t.rg + ' → ' + t.st + ' ' + t.ms + 'ms ' + (t.cache || '') + (t.err ? ' 错误:' + t.err : '')); });
  if (PG.reqs.length) PG.reqs.slice(-3).forEach(function (t) { L.push('    页面读取 ' + t.rid + ' ' + t.rg + ' → ' + t.st + ' ' + t.ms + 'ms' + (t.err ? ' 错误:' + t.err : '')); });
  L.push('（requestId：页面 pg*、SW sw*、Worker 日志里的 rid 相同；在 Cloudflare 日志里搜索它即可关联同一次请求。日志不含 Token / Cookie。）');
  if (GPM.img && GPM.img.last) { var q = GPM.img.last; L.push('【图片打开】' + q.name + '（' + fmtSize(q.size) + '，' + q.parts + ' 路并行' + (q.fallback ? '，已回退' : '') + '）：首字节 ' + q.firstByteMs + ' ms · 下载完成 ' + q.downloadedMs + ' ms · 解码完成 ' + (q.decodedMs == null ? '-' : q.decodedMs) + ' ms · 显示 ' + q.shownMs + ' ms'); }
  return L.join('\n');
}
