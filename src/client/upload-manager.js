/* ================= 上传管理（0.1.6）=================
 * 同时上传文件数（1–3，默认 1）与“单文件分片并发”是两个独立的设置：
 *   总并发 = min(单文件分片并发 × 同时上传文件数, 设备上限)，由一个全局“槽位”信号量控制——不会因为多个文件而无限增加 GitHub 请求。
 *   设备上限：电脑 8、手机 4、低内存（≤2GB）2；遇到 GitHub 限流（403 / 429）自动把总并发降低并持续 60 秒。
 * 索引提交（upload/finish）在页面端串行：多个文件同时完成也不会同时提交索引。
 * 每完成一个文件就立即刷新当前目录（静默刷新：不整页重载、不清空列表、保持滚动位置与排序、不打断其他上传）。 */
function getUpFiles() { var v = parseInt(ls('gp_upfiles') || '', 10); return v >= 1 && v <= 3 ? v : 1; }
function getUpRetry() { var v = parseInt(ls('gp_upretry') || '', 10); return v >= 0 && v <= 6 ? v : 3; }
U.slots = 0; U.waiters = []; U.throttle = 0; U.throttleUntil = 0; U.active = 0; U.commitP = Promise.resolve(); U.kick = null;
function slotCap() {
  var cap = Math.min(getThreads() * getUpFiles(), DEV.mobile ? 4 : 8);
  if (devMem() <= 2) cap = Math.min(cap, 2);
  if (Date.now() < U.throttleUntil) cap = cap - U.throttle;
  return Math.max(1, cap);
}
function pumpSlots() { while (U.slots < slotCap() && U.waiters.length) { U.slots++; U.waiters.shift()(); } }
function acquireSlot() { return new Promise(function (res) { U.waiters.push(res); pumpSlots(); }); }
function releaseSlot() { U.slots = Math.max(0, U.slots - 1); pumpSlots(); }
function noteLimit() { U.throttle = Math.min(4, U.throttle + 1); U.throttleUntil = Date.now() + 60000; }
/** 索引提交串行化 */
function commitSerial(fn) {
  var p = U.commitP.then(fn, fn);
  U.commitP = p.then(noop0, noop0);
  return p;
}
function noop0() {}

/* ---- 当前目录静默刷新 ---- */
var RF = { busy: false, again: false };
function scrollSnap() {
  var a = [], n = UI.rows;
  while (n) { if (n.scrollTop) a.push([n, n.scrollTop]); n = n.parentElement; }
  a.push([window, window.scrollY]);
  return a;
}
function scrollRestore(a) { a.forEach(function (p) { try { if (p[0] === window) window.scrollTo(0, p[1]); else p[0].scrollTop = p[1]; } catch (e) {} }); }
async function refreshAfterUpload(t, parent) {
  if (!S.ready || S.share || S.mode !== 'dir' || !UI.rows) return;
  if (S.dir !== t.base && S.dir !== parent) return;
  if (RF.busy) { RF.again = true; return; }
  RF.busy = true;
  try {
    do {
      RF.again = false;
      var dir = S.dir, d = await api('list?dir=' + dir);
      if (S.dir !== dir || S.mode !== 'dir') break; // 用户已经切换目录
      var snap = scrollSnap(), have = {};
      d.items.forEach(function (x) { have[x.id] = 1; });
      S.items = d.items; S.path = d.path;
      Array.from(S.sel).forEach(function (id) { if (!have[id]) S.sel.delete(id); });
      renderAll(false);
      scrollRestore(snap);
    } while (RF.again);
  } catch (e) {} finally { RF.busy = false; }
}

/* ---- 任务栏 ---- */
function paintHead() {
  var tot = U.tasks.length, ok = 0, bad = 0, wait = 0;
  U.tasks.forEach(function (t) { if (t.status === 'ok') ok++; else if (t.status === 'err') bad++; else wait++; });
  var cls = 'ubt', txt;
  if (U.running || wait) txt = '正在上传（' + ok + ' / ' + (ok + bad + wait) + '）' + (getUpFiles() > 1 ? ' · 同时 ' + getUpFiles() + ' 个' : '');
  else if (!bad) { txt = '全部上传完成'; cls += ' ok'; }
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
  UI.uploading = U.running;
  if (!UI.ubCA) {
    UI.ubCA = el('button', { class: 'btn sm', type: 'button', style: 'margin-right:4px;white-space:nowrap' });
    UI.ubT.parentNode.insertBefore(UI.ubCA, UI.ubT.nextSibling);
  }
  var live = U.tasks.some(function (t) { return t.status === 'wait' || t.status === 'up'; });
  UI.ubCA.style.display = live || bad ? '' : 'none';
  UI.ubCA.textContent = live ? '取消全部' : '全部重试';
  UI.ubCA.onclick = function () {
    if (live) { U.tasks.slice().forEach(function (t) { if (t.status === 'wait' || t.status === 'up') cancelTask(t); }); }
    else { U.tasks.forEach(function (t) { if (t.status === 'err') { t.status = 'wait'; paintTask(t); } }); runQueue(); }
  };
}

/* ---- 分片上传 ---- */
async function uploadChunk(t, i, from, to) {
  await acquireSlot();
  try {
    if (t.cancel) throw new Error('已取消');
    var blob = await chunkBlob(t, from, to), tries = getUpRetry() + 1;
    for (var a = 0; a < tries; a++) {
      try { return await putBlob(t, i, blob, to - from); }
      catch (e) {
        if (e.limit) noteLimit();
        if (t.cancel || e.fatal || a === tries - 1) throw e;
        if (t.fly[i]) t.fly[i].f = 0;
        await sleep(1200 * Math.pow(2, a) + Math.random() * 600);
      }
    }
  } finally { releaseSlot(); }
}
async function uploadFile(t) {
  t.status = 'up'; t.err = ''; t.cancel = false; t.userCancel = false; t.fail = null; t.done = 0; t.loaded = 0; t.fly = {}; t.samples = []; t.finishing = false; t.speed = 0;
  paintTask(t);
  try {
    var parent = await ensureDirs(t.base, t.rel);
    var n = Math.ceil(t.size / CHUNK), shas = new Array(n), next = 0;
    var worker = async function () {
      while (!t.cancel) {
        var i = next++; if (i >= n) return;
        var from = i * CHUNK, to = Math.min(t.size, from + CHUNK);
        try { shas[i] = await uploadChunk(t, i, from, to); }
        catch (e) { if (!t.fail) t.fail = e; t.cancel = true; abortFly(t); return; }
        t.done += to - from; delete t.fly[i];
      }
    };
    var ws = [], th = Math.max(1, Math.min(getThreads(), n));
    for (var k = 0; k < th; k++) ws.push(worker());
    await Promise.all(ws);
    if (t.userCancel) throw new Error('已取消');
    if (t.fail) throw t.fail;
    t.finishing = true; paintTask(t);
    await commitSerial(function () { return api('upload/finish', { json: { id: t.id, parent: parent, name: t.name, size: t.size, shas: shas } }); });
    var f = t.file;
    t.status = 'ok'; t.loaded = t.size; t.file = null;
    paintTask(t); paintHead();
    thumbFromFile(t.id, t.name, f); // 本地文件直接生成缩略图（上传进行中会被调度器推迟，不抢带宽）
    refreshAfterUpload(t, parent); // 这个文件一完成就立即出现在列表里，不等其他文件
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
async function runQueue() {
  if (U.running) { if (U.kick) U.kick(); return; }
  U.running = true; U.dirCache = {}; U.throttle = 0; U.throttleUntil = 0; U.active = 0;
  U.timer = setInterval(tick, 300);
  try { if (navigator.wakeLock) U.wl = await navigator.wakeLock.request('screen'); } catch (e) {}
  paintHead();
  await new Promise(function (done) {
    function startMore() {
      var F = getUpFiles();
      while (U.active < F) {
        var t = U.tasks.find(function (x) { return x.status === 'wait'; });
        if (!t) break;
        U.active++; t.status = 'up'; // 立即占位，避免同一个任务被启动两次
        (function (task) {
          uploadFile(task).then(function () { U.active--; paintHead(); startMore(); });
        })(t);
      }
      if (!U.active) done();
    }
    U.kick = startMore; startMore();
  });
  U.kick = null; U.running = false; clearInterval(U.timer);
  try { if (U.wl) U.wl.release(); } catch (e) {} U.wl = null;
  tick(); paintHead();
  if (typeof thumbPump === 'function') thumbPump();
  if (typeof cloudKick === 'function') cloudKick();
}
