/* ================= 2.1.0：上传通道（REST / Git Smart HTTP）· Web Worker · 断点记录 · 批量提交 ================= */
var UPW = { list: [], next: 0, seq: 0, wait: {}, dead: false };
function upWorker(msg) {
  if (UPW.dead || !window.Worker) return Promise.reject(new Error('no-worker'));
  var n = Math.max(1, Math.min(2, (navigator.hardwareConcurrency || 2) - 1));
  if (UPW.list.length < n) {
    var w = new Worker('/gp-upload-worker.js');
    w.onmessage = function (e) { var p = UPW.wait[e.data.id]; if (!p) return; delete UPW.wait[e.data.id]; if (e.data.error) p.rej(new Error(e.data.error)); else p.res(e.data); };
    w.onerror = function () { UPW.dead = true; Object.keys(UPW.wait).forEach(function (k) { UPW.wait[k].rej(new Error('no-worker')); delete UPW.wait[k]; }); };
    UPW.list.push(w);
  }
  var id = ++UPW.seq;
  return new Promise(function (res, rej) {
    UPW.wait[id] = { res: res, rej: rej };
    msg.id = id;
    UPW.list[UPW.next++ % UPW.list.length].postMessage(msg);
  });
}
/* ---------- 通道选择 ---------- */
var TR = { smartDown: false };
function upMode() { return S.cfg.upMode || 'auto'; }
/** 自动模式：只有本部署“测速”实测 Smart HTTP 更快（且没有失败）时才使用它 */
function upChannel(small) {
  var m = upMode();
  if (m === 'rest' || m === 'smart') return m;
  var b = S.cfg.upBench;
  if (TR.smartDown || !b || b.failed || !window.Worker) return 'rest';
  var smart = small ? b.smartSmall : b.smartLarge, rest = small ? b.restSmall : b.restLarge;
  return smart > rest * 1.1 ? 'smart' : 'rest';
}
function tmpRefName() { return Date.now() + '-' + [].map.call(crypto.getRandomValues(new Uint8Array(8)), function (b) { return (b < 16 ? '0' : '') + b.toString(16); }).join(''); }
/** 生成一个分片的上传载荷 */
async function chunkPayload(t, from, to) {
  if (t.channel === 'smart') {
    var ref = tmpRefName();
    var r = await upWorker({ op: 'pack', ref: 'refs/gitpan/tmp/' + ref, blobs: [t.file.slice(from, to)] });
    return { url: '/api/upload/pack?ref=' + ref, body: r.blob, sha: r.shas[0], ref: { ref: ref, sha: r.commit } };
  }
  var blob;
  try { blob = (await upWorker({ op: 'b64', blob: t.file.slice(from, to) })).blob; }
  catch (e) { if (e.message !== 'no-worker') throw e; blob = await chunkBlob(t, from, to); }
  return { url: '/api/upload/blob', body: blob };
}
/* 临时引用清理：提交索引之后合并为一次请求 */
var CLEAN = { q: [], timer: 0 };
function queueCleanup(refs) {
  if (!refs || !refs.length) return;
  CLEAN.q = CLEAN.q.concat(refs);
  clearTimeout(CLEAN.timer);
  CLEAN.timer = setTimeout(function () { var list = CLEAN.q.splice(0); api('transport/cleanup', { json: { refs: list } }).catch(function () {}); }, 2500);
}
/* ---------- 断点记录：已成功的分片 SHA（IndexedDB） ---------- */
function resumeDB(mode, key, val) {
  return new Promise(function (res) {
    try {
      var rq = indexedDB.open('gp_resume', 1);
      rq.onupgradeneeded = function () { rq.result.createObjectStore('s'); };
      rq.onerror = function () { res(null); };
      rq.onsuccess = function () {
        var db = rq.result, tx = db.transaction('s', mode === 'get' ? 'readonly' : 'readwrite'), st = tx.objectStore('s');
        var q = mode === 'get' ? st.get(key) : (mode === 'put' ? st.put(val, key) : st.delete(key));
        q.onsuccess = function () { res(mode === 'get' ? q.result : true); };
        q.onerror = function () { res(null); };
        tx.oncomplete = function () { db.close(); };
      };
    } catch (e) { res(null); }
  });
}
async function resumeLoad(t) {
  var r = await resumeDB('get', t.sig);
  if (r && Date.now() - r.at < 20 * 3600 * 1000 && r.size === t.size) return r;
  return null;
}
function resumeSave(t, shas) { var m = {}; shas.forEach(function (s, i) { if (s) m[i] = s; }); return resumeDB('put', t.sig, { id: t.id, size: t.size, shas: m, at: Date.now() }); }
/* ---------- 批量提交：上一个提交进行中时，新完成的文件会累积到下一批 ---------- */
var FB = { q: [], busy: false };
function finishItem(item) {
  return new Promise(function (res, rej) {
    FB.q.push({ item: item, res: res, rej: rej });
    if (!FB.busy) { FB.busy = true; setTimeout(flushFinish, 120); }
  });
}
async function flushFinish() {
  while (FB.q.length) {
    var batch = FB.q.splice(0, 200);
    try {
      var r = await finishSerial(function () { return api('upload/finish-batch', { json: { items: batch.map(function (b) { return b.item; }) } }); });
      batch.forEach(function (b, i) { b.res(r.items[i]); });
    } catch (e) {
      // 整批失败：逐个提交，避免一个坏项拖累其他文件
      for (var k = 0; k < batch.length; k++) {
        try { var one = batch[k].item; batch[k].res(await finishSerial(function () { return api('upload/finish', { json: one }); })); }
        catch (e2) { batch[k].rej(e2); }
      }
    }
  }
  FB.busy = false;
}
/* ---------- 小文件打包（仅 Smart HTTP）：多个文件放进一个 PACK ---------- */
var PACK_SMALL = 4 * 1048576, PACK_MAX = 18 * 1048576, PACK_N = 100;
function takeSmallBatch() {
  if (upChannel(true) !== 'smart') return null;
  var out = [], size = 0;
  for (var i = 0; i < U.tasks.length && out.length < PACK_N; i++) {
    var t = U.tasks[i];
    if (t.status !== 'wait' || !t.size || t.size >= PACK_SMALL || size + t.size > PACK_MAX) continue;
    out.push(t); size += t.size;
  }
  return out.length > 1 ? out : null;
}
async function uploadPackBatch(list) {
  var flight = null;
  list.forEach(function (t) { t.status = 'up'; t.err = ''; t.cancel = false; t.userCancel = false; t.done = 0; t.loaded = 0; t.fly = {}; t.samples = []; t.speed = 0; t.finishing = false; paintTask(t); });
  await semAcquire();
  var push = null, ref = null;
  try {
    var parents = [];
    for (var i = 0; i < list.length; i++) parents.push(await ensureDirs(list[i].base, list[i].rel));
    var maxRetry = getUpRetry();
    for (var a = 0; ; a++) {
      try {
        ref = tmpRefName();
        push = await upWorker({ op: 'pack', ref: 'refs/gitpan/tmp/' + ref, blobs: list.map(function (t) { return t.file; }) });
        await new Promise(function (res, rej) {
          var x = flight = new XMLHttpRequest();
          x.open('PUT', '/api/upload/pack?ref=' + ref);
          x.upload.onprogress = function (e) { if (!e.lengthComputable) return; var f = Math.min(0.98, e.loaded / e.total); list.forEach(function (t) { t.fly = { 0: { x: { abort: function () {} }, f: f, len: t.size } }; }); };
          x.onload = function () { if (x.status === 200) return res(); var d = null; try { d = JSON.parse(x.responseText); } catch (e) {} var er = new Error((d && d.error) || ('HTTP ' + x.status)); er.status = x.status; rej(er); };
          x.onerror = function () { rej(new Error('网络错误')); };
          x.onabort = function () { rej(new Error('已取消')); };
          x.send(push.blob);
        });
        semGood();
        break;
      } catch (e) {
        semBad(e);
        if (a >= maxRetry || list.every(function (t) { return t.userCancel; })) throw e;
        if (upMode() === 'auto' && a >= 1) throw e;
        await sleep(Math.min(20000, 1200 * Math.pow(2, a)) + Math.random() * 600);
      }
    }
  } catch (e) {
    semRelease();
    var fallback = upMode() === 'auto';
    if (fallback) TR.smartDown = true;
    list.forEach(function (t) {
      t.fly = {};
      if (t.userCancel) { dropTask(t); return; }
      if (fallback) t.status = 'wait'; else { t.status = 'err'; t.err = e.message || '上传失败'; }
      paintTask(t);
    });
    return;
  }
  semRelease();
  var done = list.map(function (t, i) {
    if (t.userCancel) { dropTask(t); return null; }
    t.finishing = true; t.done = t.size; t.fly = {}; paintTask(t);
    return finishItem({ id: t.id, parent: parents[i], name: t.name, size: t.size, shas: [push.shas[i]], conflict: t.conflict }).then(function (fin) {
      taskDone(t, fin, parents[i]);
    }, function (e) { t.status = 'err'; t.err = e.message || '写入索引失败'; paintTask(t); });
  });
  await Promise.all(done);
  queueCleanup([{ ref: ref, sha: push.commit }]);
}
function dropTask(t) {
  t.status = 'cancel';
  if (t.ui) t.ui.row.remove();
  U.tasks = U.tasks.filter(function (x) { return x !== t; });
}
function taskDone(t, fin, parent) {
  if (fin && fin.name) t.name = fin.name;
  if (t.file) thumbFromFile(t.id, t.name, t.file);
  t.status = 'ok'; t.loaded = t.size; t.file = null; t.finishing = false;
  t.parent = parent; paintTask(t);
  refreshListSoon(parent, t.base);
}
/* ---------- 测速：在当前部署上对比两种通道，结果决定“自动”模式 ---------- */
function xhrPut(url, body) {
  return new Promise(function (res, rej) {
    var x = new XMLHttpRequest();
    x.open('PUT', url);
    x.onload = function () { var d = null; try { d = JSON.parse(x.responseText); } catch (e) {} if (x.status === 200) res(d); else rej(new Error((d && d.error) || ('HTTP ' + x.status))); };
    x.onerror = function () { rej(new Error('网络错误')); };
    x.send(body);
  });
}
function randomBlob(n) { var u = new Uint8Array(n); for (var i = 0; i < n; i += 65536) crypto.getRandomValues(u.subarray(i, Math.min(n, i + 65536))); return new Blob([u]); }
async function runTransportBench(note) {
  note('正在验证 Smart HTTP 推送…');
  var probe = await api('transport/probe', { method: 'POST' });
  var res = { restLarge: 0, smartLarge: 0, restSmall: 0, smartSmall: 0, failed: probe.ok ? 0 : 1, t: Date.now() };
  var LARGE = 5 * 1048576, ROUNDS = 2, SMALL = 12, refs = [];
  async function rest(blob) { var p = await upWorker({ op: 'b64', blob: blob }); await xhrPut('/api/upload/blob', p.blob); }
  async function smart(blobs) { var ref = tmpRefName(); var p = await upWorker({ op: 'pack', ref: 'refs/gitpan/tmp/' + ref, blobs: blobs }); await xhrPut('/api/upload/pack?ref=' + ref, p.blob); refs.push({ ref: ref, sha: p.commit }); }
  async function timed(fn) { var a = performance.now(); await fn(); return (performance.now() - a) / 1000; }
  try {
    var tr = 0, ts = 0;
    for (var i = 0; i < ROUNDS; i++) {
      note('大分片对照 ' + (i + 1) + ' / ' + ROUNDS + '…');
      var a = randomBlob(LARGE), b = randomBlob(LARGE);
      tr += await timed(function () { return rest(a); });
      if (probe.ok) ts += await timed(function () { return smart([b]); });
    }
    res.restLarge = +(LARGE * ROUNDS / 1048576 / tr).toFixed(3);
    if (probe.ok) res.smartLarge = +(LARGE * ROUNDS / 1048576 / ts).toFixed(3);
    note('小文件对照…');
    var files = [];
    for (var k = 0; k < SMALL; k++) files.push(randomBlob(16384));
    var at = 0;
    res.restSmall = +(SMALL / await timed(function () { var w = async function () { while (at < SMALL) await rest(files[at++]); }; return Promise.all([w(), w(), w()]); })).toFixed(3);
    if (probe.ok) res.smartSmall = +(SMALL / await timed(function () { return smart(files.map(function () { return randomBlob(16384); })); })).toFixed(3);
  } catch (e) { res.failed = 1; probe.error = probe.error || e.message; }
  queueCleanup(refs);
  TR.smartDown = false;
  var c = await putConfig({ upBench: res });
  absorbCfg(c);
  return { probe: probe, bench: res };
}
function benchText() {
  var b = S.cfg.upBench;
  if (!b || !b.t) return '尚未测速：“自动”使用 REST API';
  var s = '上次实测（' + fmtTime(b.t) + '）：大分片 REST ' + b.restLarge + ' / Smart ' + (b.smartLarge || '—') + ' MB/s；小文件 REST ' + b.restSmall + ' / Smart ' + (b.smartSmall || '—') + ' 个/s';
  var big = !b.failed && b.smartLarge > b.restLarge * 1.1, small = !b.failed && b.smartSmall > b.restSmall * 1.1;
  return s + '。“自动”：大文件用 ' + (big ? 'Smart HTTP' : 'REST') + '，小文件用 ' + (small ? 'Smart HTTP' : 'REST') + (b.failed ? '（测速中有失败）' : '');
}
