/* ================= 上传 ================= */
var U = { tasks: [], active: 0, running: false, dirCache: {}, timer: null, wl: null,
  sem: { cap: 0, max: 0, used: 0, q: [], ok: 0 }, finishQ: Promise.resolve(), rf: { busy: false, want: false } };
/* 单个文件内部的 20MB 分片并发（仅本设备） */
function getThreads() {
  var v = parseInt(ls('gp_threads') || '', 10);
  if (v >= 1 && v <= 6) return v;
  var mem = navigator.deviceMemory || 4, mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  var d = mem >= 8 ? 4 : (mem >= 4 ? 3 : 2);
  return mobile ? Math.min(d, 2) : d;
}
/* 同时上传的文件数：1 / 2 / 3，默认 1（仅本设备） */
function getUpFiles() { var v = S.cfg.upFiles; return v >= 1 && v <= 3 ? v : 2; }
/* 所有文件的分片并发总预算：每个在途分片会在内存里放一份约 27MB 的 base64 Blob，所以不能随“文件数 × 线程数”无限增长 */
function upTotalMax() {
  var mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent), mem = navigator.deviceMemory || (mobile ? 3 : 4);
  var cap = mem <= 2 ? 2 : (mobile ? 4 : (mem >= 8 ? 8 : (mem >= 4 ? 6 : 4)));
  return Math.max(1, Math.min(12, Math.max(getThreads(), cap)));
}
/* 全局信号量：在途分片数 ≤ cap；遇到限流 / 5xx 时自动降低 cap，连续成功后再慢慢恢复 */
function semInit() {
  var S2 = U.sem, want = ls('gp_threads') ? Math.min(upTotalMax(), Math.max(1, getThreads() * getUpFiles())) : upTotalMax();
  S2.max = want; if (!S2.cap || S2.cap > want) S2.cap = want;
}
function semAcquire() {
  var S2 = U.sem;
  return new Promise(function (res) { S2.q.push(res); semWake(); });
}
function semWake() {
  var S2 = U.sem;
  while (S2.q.length && S2.used < S2.cap) { S2.used++; S2.q.shift()(); }
}
function semRelease() { U.sem.used = Math.max(0, U.sem.used - 1); semWake(); }
function semGood() { var S2 = U.sem; if (++S2.ok >= 8 && S2.cap < S2.max) { S2.cap++; S2.ok = 0; semWake(); } }
function semBad(err) {
  var S2 = U.sem; S2.ok = 0;
  if (err && (err.status === 429 || err.status === 403 || err.status >= 500) && S2.cap > 1) S2.cap--;
}
function enqueue(list) {
  if (!list || !list.length) return;
  if (!U.running) U.tasks = [];
  // 去重：同一目录下、相同相对路径/文件名/大小/修改时间，且仍在排队或上传中的任务不再重复创建
  var seen = {};
  U.tasks.forEach(function (t) { if (t.status === 'wait' || t.status === 'up') seen[t.sig] = 1; });
  var fresh = [];
  list.forEach(function (x) {
    var sig = (x.base || S.dir) + '|' + (x.rel || []).join('/') + '|' + x.file.name + '|' + x.file.size + '|' + x.file.lastModified;
    if (seen[sig]) return;
    seen[sig] = 1; x.sig = sig; fresh.push(x);
  });
  if (!fresh.length) return;
  fresh.forEach(function (x) {
    U.tasks.push({ id: uid(), sig: x.sig, file: x.file, name: x.file.name, size: x.file.size, rel: x.rel || [], base: x.base || S.dir, conflict: x.conflict, status: 'wait', done: 0, loaded: 0, speed: 0, fly: {}, samples: [], err: '' });
  });
  UI.ub.classList.add('show'); UI.ub.classList.remove('min');
  renderTasks();
  runQueue();
}
function taskRow(t) {
  var typ = ftype(t.name);
  var bar = el('i'), stat = el('div', { class: 'us' }), btn = el('button', { class: 'ib sm' });
  var row = el('div', { class: 'ut' }, el('span', { class: 'fi t-' + typ }, icon(ICO[typ])),
    el('div', { class: 'ui' }, el('div', { class: 'un', text: (t.rel.length ? t.rel.join('/') + '/' : '') + t.name, title: t.name }), el('div', { class: 'up' }, bar), stat), btn);
  t.ui = { row: row, bar: bar, stat: stat, btn: btn };
  return row;
}
/* 显示顺序：失败的任务排在最上面，其余保持加入顺序。只调整界面，不改 U.tasks（不影响上传调度） */
function taskOrder() {
  function bad(t) { return t.status === 'err'; }
  return U.tasks.filter(bad).concat(U.tasks.filter(function (t) { return !bad(t); }));
}
function placeTask(t) {
  var list = taskOrder(), next = list[list.indexOf(t) + 1];
  var ref = next && next.ui && next.ui.row.parentNode === UI.ubL ? next.ui.row : null;
  if (t.ui.row.parentNode === UI.ubL && t.ui.row.nextSibling !== ref) UI.ubL.insertBefore(t.ui.row, ref);
}
function renderTasks() {
  UI.ubL.innerHTML = '';
  taskOrder().forEach(function (t) { UI.ubL.appendChild(taskRow(t)); t.ui.shown = t.status; paintTask(t); });
  paintHead();
}
function paintTask(t) {
  var u = t.ui; if (!u) return;
  var pct = t.size ? Math.min(100, t.loaded / t.size * 100) : (t.status === 'ok' ? 100 : 0);
  if (t.status === 'ok') pct = 100;
  u.bar.style.width = pct + '%';
  u.row.className = 'ut s-' + t.status;
  if (u.shown !== t.status) { // 状态变化时：失败项移到顶部；重试后回到原来的位置
    var was = u.shown; u.shown = t.status;
    if (t.status === 'err' || was === 'err') placeTask(t);
  }
  var txt = '';
  if (t.status === 'wait') txt = '等待上传 · 共 ' + fmtSize(t.size);
  else if (t.status === 'up') {
    if (t.finishing) txt = '正在写入云盘… · 共 ' + fmtSize(t.size);
    else {
      var left = t.speed > 0 ? (t.size - t.loaded) / t.speed : NaN;
      txt = '已上传 ' + fmtSize(t.loaded) + ' / ' + fmtSize(t.size) + '（' + pct.toFixed(0) + '%） · ' + (t.speed > 0 ? fmtSize(t.speed) + '/s' : '准备中') + ' · 剩余 ' + fmtEta(left);
    }
  } else if (t.status === 'ok') txt = '已完成 · ' + fmtSize(t.size) + ' / ' + fmtSize(t.size);
  else if (t.status === 'err') txt = '失败：' + t.err + '（已上传 ' + fmtSize(t.loaded) + ' / ' + fmtSize(t.size) + '）';
  u.stat.textContent = txt; u.stat.title = txt;
  var b = u.btn; b.innerHTML = ''; b.onclick = null; b.style.display = '';
  if (t.status === 'wait' || t.status === 'up') { b.appendChild(icon('x')); b.title = '取消'; b.onclick = function () { cancelTask(t); }; }
  else if (t.status === 'err') { b.appendChild(icon('refresh')); b.title = '重试'; b.onclick = function () { t.status = 'wait'; paintTask(t); runQueue(); }; }
  else b.style.display = 'none';
}
function paintTotal() {
  if (!UI.ubS) return;
  var l = 0, tot = 0, sp = 0;
  U.tasks.forEach(function (t) { tot += t.size; l += t.status === 'ok' ? t.size : (t.status === 'up' ? t.loaded : 0); if (t.status === 'up') sp += t.speed || 0; });
  if (!U.running || !tot) { UI.ubS.textContent = ''; return; }
  var left = sp > 0 ? (tot - l) / sp : NaN;
  UI.ubS.textContent = '剩余 ' + fmtEta(left) + ' · ' + Math.min(100, Math.round(l / tot * 100)) + '%';
}
function paintHead() {
  var tot = U.tasks.length, ok = 0, bad = 0, wait = 0;
  U.tasks.forEach(function (t) { if (t.status === 'ok') ok++; else if (t.status === 'err') bad++; else wait++; });
  var cls = 'ubt', txt;
  if (U.running || wait) txt = '正在上传（' + ok + ' / ' + (ok + bad + wait) + '）';
  else if (!bad) { txt = tot ? '全部上传完成' : '已取消全部上传'; cls += ' ok'; }
  else if (ok) { txt = '部分上传完成，' + ok + '个成功，' + bad + '个失败'; cls += ' part'; }
  else { txt = '上传失败，' + bad + '个失败'; cls += ' bad'; }
  UI.ubT.className = cls; UI.ubT.innerHTML = '';
  if (U.running || wait) UI.ubT.appendChild(el('div', { class: 'spin', style: 'width:16px;height:16px;border-width:2px' }));
  else if (!bad) UI.ubT.appendChild(icon('check')); else UI.ubT.appendChild(icon('alert'));
  UI.ubT.appendChild(el('span', { text: txt }));
  UI.ubS = el('small', { class: 'ubs' });
  UI.ubT.appendChild(UI.ubS);
  paintTotal();
  UI.ubX.style.display = (U.running || wait) ? 'none' : '';
  if (UI.ubC) UI.ubC.style.display = (U.running || wait) && U.tasks.length > 1 ? '' : 'none';
  UI.uploading = U.running;
}
function cancelTask(t, silent) {
  t.userCancel = true; t.cancel = true; abortFly(t);
  if (t.status === 'wait') t.status = 'cancel';
  if (t.status === 'cancel' || silent) {
    if (t.ui) t.ui.row.remove();
    U.tasks = U.tasks.filter(function (x) { return x !== t; });
    paintHead();
  }
}
function abortFly(t) { Object.keys(t.fly).forEach(function (k) { try { t.fly[k].x.abort(); } catch (e) {} }); }
function tick() {
  var now = Date.now();
  U.tasks.forEach(function (t) {
    if (t.status !== 'up') return;
    var fly = 0; for (var k in t.fly) fly += t.fly[k].f * t.fly[k].len;
    t.loaded = Math.min(t.size, t.done + fly);
    t.samples.push({ t: now, b: t.loaded });
    while (t.samples.length > 2 && now - t.samples[0].t > 4000) t.samples.shift();
    var a = t.samples[0], b = t.samples[t.samples.length - 1];
    t.speed = b.t > a.t ? Math.max(0, (b.b - a.b) / ((b.t - a.t) / 1000)) : 0;
    paintTask(t);
  });
  paintTotal();
}
function cancelAll() {
  U.tasks.slice().forEach(function (t) { if (t.status === 'wait' || t.status === 'up') cancelTask(t); });
  paintHead();
}
/* 调度：同时上传的文件数 ≤ gp_upfiles；每个文件完成后立即刷新文件列表，不等全部结束 */
async function runQueue() {
  if (U.running) { pumpUploads(); return; }
  U.running = true; U.dirCache = {}; semInit();
  if (typeof thumbTune === 'function') thumbTune(); // 上传开始：立刻按“上传保护”重新计算缩略图并发
  U.timer = setInterval(tick, 300);
  try { if (navigator.wakeLock) U.wl = await navigator.wakeLock.request('screen'); } catch (e) {}
  paintHead();
  pumpUploads();
}
function pumpUploads() {
  var max = getUpFiles();
  semInit();
  while (U.active < max) {
    var t = U.tasks.find(function (x) { return x.status === 'wait'; });
    if (!t) break;
    var batch = takeSmallBatch();
    if (batch) startBatch(batch); else startTask(t);
  }
  if (!U.active && !U.tasks.some(function (x) { return x.status === 'wait'; })) endUploads();
}
function startBatch(list) {
  U.active++;
  list.forEach(function (t) { t.status = 'up'; });
  uploadPackBatch(list).then(function () {}, function (e) { list.forEach(function (t) { if (t.status === 'up') { t.status = 'err'; t.err = e.message; paintTask(t); } }); }).then(function () {
    U.active--; paintHead();
    pumpUploads();
  });
}
function startTask(t) {
  U.active++; t.status = 'up';
  uploadFile(t).then(function () {}, function () {}).then(function () {
    U.active--; paintHead();
    pumpUploads();
  });
}
function endUploads() {
  if (!U.running) return;
  U.running = false; clearInterval(U.timer);
  try { if (U.wl) U.wl.release(); } catch (e) {} U.wl = null;
  tick(); paintHead();
  if (U.tasks.some(function (x) { return x.status === 'err'; })) UI.ubL.scrollTop = 0; // 有失败项时让它们直接可见
  if (typeof thumbResume === 'function') thumbResume();
}
/* ---------- 上传完成后增量刷新文件列表：合并并发的刷新请求，保留滚动位置和选择，不重播动画、不清空列表 ---------- */
function refreshListSoon(parent, base) {
  if (!S.ready || S.share || S.mode !== 'dir') return;
  if (S.dir !== parent && S.dir !== base) return;
  U.rf.want = true;
  if (U.rf.busy) return;
  U.rf.busy = true;
  (async function () {
    while (U.rf.want) {
      U.rf.want = false;
      try { await refreshList(); } catch (e) {}
    }
    U.rf.busy = false;
  })();
}
async function refreshList() {
  var dir = S.dir;
  var d = await api('list?dir=' + dir);
  if (S.dir !== dir || S.mode !== 'dir' || S.share) return;
  var y = window.pageYOffset, box = UI.rows && UI.rows.parentElement, sc = box ? box.scrollTop : 0;
  var ids = {}; d.items.forEach(function (x) { ids[x.id] = 1; });
  S.sel.forEach(function (id) { if (!ids[id]) S.sel.delete(id); });
  S.path = d.path; S.items = d.items;
  renderAll(false);
  window.scrollTo(0, y);
  if (box) box.scrollTop = sc;
}
window.addEventListener('beforeunload', function (e) { if (U.running) { e.preventDefault(); e.returnValue = ''; } });
async function ensureDirs(base, rel) {
  if (!rel.length) return base;
  var key = base + '/' + rel.join('/');
  if (U.dirCache[key]) return U.dirCache[key];
  var r = await api('upload/dirs', { json: { parent: base, path: rel } });
  U.dirCache[key] = r.id;
  return r.id;
}
function readB64(blob) {
  return new Promise(function (res, rej) {
    var fr = new FileReader();
    fr.onload = function () { var s = fr.result; res(s.slice(s.indexOf(',') + 1)); };
    fr.onerror = function () { rej(fr.error || new Error('读取文件失败')); };
    fr.readAsDataURL(blob);
  });
}
/* 分片 -> base64 文本 Blob：每次只读 3MB 到内存，拼接成浏览器托管的 Blob，JS 堆内存占用很小 */
async function chunkBlob(t, from, to) {
  var PIECE = 3 * 1024 * 1024, out = new Blob([]);
  for (var p = from; p < to; p += PIECE) {
    if (t.cancel) throw new Error('已取消');
    var s = await readB64(t.file.slice(p, Math.min(p + PIECE, to)));
    out = new Blob([out, s]);
  }
  return out;
}
function putPayload(t, i, p, rawLen) {
  return new Promise(function (res, rej) {
    var x = new XMLHttpRequest();
    x.open('PUT', p.url);
    x.setRequestHeader('Content-Type', 'text/plain');
    t.fly[i] = { x: x, f: 0, len: rawLen };
    x.upload.onprogress = function (e) { if (e.lengthComputable && t.fly[i]) t.fly[i].f = Math.min(e.loaded / e.total, 0.98); };
    x.onload = function () {
      var d = null; try { d = JSON.parse(x.responseText); } catch (e) {}
      if (x.status === 200 && d && (d.sha || (p.sha && d.ok))) return res(p.sha || d.sha);
      var er = new Error((d && d.error) || ('HTTP ' + x.status)); er.status = x.status;
      er.retryAfter = Math.min(120, +x.getResponseHeader('Retry-After') || 0);
      if (x.status === 401) { er.fatal = true; showLogin(); }
      if (x.status === 400 || x.status === 413) er.fatal = true;
      rej(er);
    };
    x.onerror = function () { rej(new Error('网络错误')); };
    x.onabort = function () { rej(new Error('已取消')); };
    x.send(p.body);
  });
}
async function uploadChunk(t, i, from, to) {
  var payload = null, maxRetry = getUpRetry();
  for (var a = 0; a <= maxRetry; a++) {
    try {
      if (!payload) payload = await chunkPayload(t, from, to);
      var sha = await putPayload(t, i, payload, to - from);
      if (payload.ref) t.refs.push(payload.ref);
      return sha;
    } catch (e) {
      if (t.cancel || e.fatal || a === maxRetry) throw e;
      // Smart HTTP：临时引用不能重复创建，重试时重新构造；自动模式下连续失败则退回 REST
      if (t.channel === 'smart') { payload = null; if (upMode() === 'auto' && a >= 1) { t.channel = 'rest'; TR.smartDown = true; } }
      if (t.fly[i]) t.fly[i].f = 0;
      await sleep(Math.max((e.retryAfter || 0) * 1000, Math.min(20000, 1200 * Math.pow(2, a))) + Math.random() * 600);
    }
  }
}
function finishSerial(fn) { var p = U.finishQ.then(fn); U.finishQ = p.catch(function () {}); return p; }
async function uploadFile(t) {
  t.status = 'up'; t.err = ''; t.cancel = false; t.userCancel = false; t.fail = null; t.done = 0; t.loaded = 0; t.fly = {}; t.samples = []; t.finishing = false; t.speed = 0;
  paintTask(t);
  try {
    var parent = await ensureDirs(t.base, t.rel);
    var n = Math.ceil(t.size / CHUNK), shas = new Array(n), next = 0;
    t.channel = upChannel(t.size < PACK_SMALL); t.refs = [];
    var saved = n ? await resumeLoad(t) : null;
    if (saved) { t.id = saved.id; Object.keys(saved.shas).forEach(function (k) { shas[+k] = saved.shas[k]; t.done += Math.min(CHUNK, t.size - k * CHUNK); }); t.resumed = true; t.loaded = t.done; }
    var worker = async function () {
      while (!t.cancel) {
        var i = next++; if (i >= n) return;
        if (shas[i]) continue; // 断点续传：该分片此前已成功
        var from = i * CHUNK, to = Math.min(t.size, from + CHUNK);
        await semAcquire();
        if (t.cancel) { semRelease(); return; }
        try { shas[i] = await uploadChunk(t, i, from, to); semGood(); if (n > 1) resumeSave(t, shas); }
        catch (e) { semBad(e); if (!t.fail) t.fail = e; t.cancel = true; abortFly(t); return; }
        finally { semRelease(); }
        t.done += to - from; delete t.fly[i];
      }
    };
    var ws = [], th = Math.max(1, Math.min(ls('gp_threads') ? getThreads() : upTotalMax(), n)); // 未手动指定时，单个大文件可用满全局预算
    for (var k = 0; k < th; k++) ws.push(worker());
    await Promise.all(ws);
    if (t.userCancel) throw new Error('已取消');
    if (t.fail) throw t.fail;
    t.finishing = true; paintTask(t);
    // 写入索引：同时完成的多个文件合并为一次 Git 提交
    var fin;
    try { fin = await finishItem({ id: t.id, parent: parent, name: t.name, size: t.size, shas: shas, conflict: t.conflict }); }
    catch (e) {
      // 断点记录里的对象可能已被 GitHub 回收：丢弃记录并完整重传一次
      if (!t.resumed || t.retried) throw e;
      await resumeDB('del', t.sig); t.resumed = false; t.retried = true;
      return uploadFile(t);
    }
    resumeDB('del', t.sig);
    queueCleanup(t.refs);
    taskDone(t, fin, parent);
  } catch (e) {
    if (t.userCancel) {
      t.status = 'cancel';
      if (t.ui) t.ui.row.remove();
      U.tasks = U.tasks.filter(function (x) { return x !== t; });
      return;
    }
    t.status = 'err'; t.err = e.message || '上传失败';
  }
  t.fly = {}; paintTask(t);
}
/* ---------- 拖拽上传 ---------- */
var dropBound = false;
function bindDrop() {
  if (dropBound) return; // 只绑定一次，避免重复登录/重新渲染后监听器叠加导致任务被创建多次
  dropBound = true;
  var n = 0;
  function hasFiles(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0; }
  function active() { return S.ready && !S.share && UI.drop; }
  window.addEventListener('dragenter', function (e) { if (!active() || !hasFiles(e)) return; n++; UI.drop.classList.add('show'); });
  window.addEventListener('dragleave', function (e) { if (!active() || !hasFiles(e)) return; n = Math.max(0, n - 1); if (!n) UI.drop.classList.remove('show'); });
  window.addEventListener('dragover', function (e) { if (active() && hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', async function (e) {
    if (!active() || !hasFiles(e)) return;
    e.preventDefault();
    if (e.__gpHandled) return; // 同一个 drop 事件只处理一次
    e.__gpHandled = true;
    n = 0; UI.drop.classList.remove('show');
    var list = await collectDrop(e.dataTransfer.items);
    enqueue(list);
  });
}
async function collectDrop(items) {
  var out = [], entries = [];
  for (var i = 0; i < items.length; i++) {
    var en = items[i].webkitGetAsEntry && items[i].webkitGetAsEntry();
    if (en) entries.push(en);
    else if (items[i].getAsFile) { var f = items[i].getAsFile(); if (f) out.push({ file: f, rel: [] }); }
  }
  async function walk(en, rel) {
    if (en.isFile) { var f = await new Promise(function (r, j) { en.file(r, j); }); out.push({ file: f, rel: rel }); }
    else {
      var rd = en.createReader(), all = [];
      while (true) { var b = await new Promise(function (r, j) { rd.readEntries(r, j); }); if (!b.length) break; all = all.concat(Array.from(b)); }
      for (var c = 0; c < all.length; c++) await walk(all[c], rel.concat(en.name));
    }
  }
  for (var k = 0; k < entries.length; k++) await walk(entries[k], []);
  return out;
}
/* @@PURE-BEGIN */
