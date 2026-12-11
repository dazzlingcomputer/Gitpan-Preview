/* ================= 云端缩略图（0.1.6）=================
 * 读取优先级：云盘 → 本地 IndexedDB → 快速生成（按设置保存）。云盘读取失败 / 超时只会回退，不会阻塞文件列表。
 * 保存位置：cloud（只云盘；本地不持久保存）/ local（只本地；不再上传）/ both（默认）。两端各自独立，一端失败不影响另一端。
 * 上传：批量（≤ 24 张 / 次 → 服务端一次 Git 提交），并且只在没有文件上传时进行——不和上传抢 GitHub 提交配额。
 * 分享页（访客）不使用云端缩略图（接口需要登录，遵循对应文件的权限）。 */
var CL = { man: null, loading: null, failAt: 0, q: [], keys: {}, timer: 0, busy: false, st: { hit: 0, miss: 0, fail: 0, up: 0, upFail: 0, readMs: 0, readN: 0 } };
function thumbMode() { var m = S.cfg && S.cfg.thumbMode; return m === 'cloud' || m === 'local' ? m : 'both'; }
function cloudOn() { return thumbMode() !== 'local' && !S.share && S.cfg.thumbs !== false; }
function localOn() { return thumbMode() !== 'cloud'; }
function cloudLoad() {
  if (CL.man) return Promise.resolve(CL.man);
  if (CL.loading) return CL.loading;
  if (Date.now() - CL.failAt < 30000) return Promise.resolve(null);
  CL.loading = api('thumbs/manifest').then(function (d) { CL.man = d; return d; }, function () { CL.failAt = Date.now(); return null; }).then(function (m) { CL.loading = null; return m; });
  return CL.loading;
}
/** 从云盘取 128px；没有 / 失败 / 超过 4 秒都返回 null（调用方继续查本地 → 生成） */
async function cloudThumb(it) {
  if (!cloudOn()) return null;
  var man = await Promise.race([cloudLoad(), sleep(1500).then(function () { return null; })]);
  if (!man) return null;
  var e = man.items[it.id];
  if (!e || e.s !== it.s || e.v !== THUMB_VER || e.l.indexOf(128) < 0) { CL.st.miss++; return null; }
  var t0 = performance.now(), ac = new AbortController(), tm = setTimeout(function () { ac.abort(); }, 4000);
  try {
    var r = await fetch('/api/thumb?id=' + it.id + '&px=128&v=' + e.v + '&s=' + e.s, { credentials: 'same-origin', signal: ac.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var b = await r.blob();
    if (!b.size) throw new Error('empty');
    CL.st.hit++; CL.st.readMs += performance.now() - t0; CL.st.readN++;
    return b;
  } catch (er) { CL.st.fail++; return null; } finally { clearTimeout(tm); }
}
function cloudHas(it, px) { var e = CL.man && CL.man.items[it.id]; return !!(e && e.s === it.s && e.v === THUMB_VER && e.l.indexOf(px) >= 0); }
function blobB64(b) { return new Promise(function (res, rej) { var fr = new FileReader(); fr.onload = function () { var s = fr.result; res(s.slice(s.indexOf(',') + 1)); }; fr.onerror = function () { rej(fr.error); }; fr.readAsDataURL(b); }); }
function dataUrlBlob(u) { var i = u.indexOf(','), m = /data:([^;]+)/.exec(u), bin = atob(u.slice(i + 1)), a = new Uint8Array(bin.length); for (var k = 0; k < bin.length; k++) a[k] = bin.charCodeAt(k); return new Blob([a], { type: m ? m[1] : 'image/webp' }); }
/** 生成完成后调用：把 32 / 128 / 256 加入云端上传队列（同一文件同一级别只入队一次） */
function cloudEnqueue(it, res) {
  if (!cloudOn() || it.local === 'x') return;
  var add = function (px, blob) {
    if (!blob || cloudHas(it, px)) return;
    var k = it.id + '|' + px; if (CL.keys[k]) return; CL.keys[k] = 1;
    CL.q.push({ id: it.id, s: it.s, v: THUMB_VER, px: px, blob: blob, tries: 0 });
  };
  add(128, res.m); add(256, res.l);
  if (res.u) { try { add(32, dataUrlBlob(res.u)); } catch (e) {} }
  cloudKick();
}
function cloudKick() {
  clearTimeout(CL.timer);
  if (!CL.q.length) return;
  // 有文件正在上传时不提交缩略图（避免争抢 GitHub 提交 / 配额）；上传结束后 runQueue 会再次调用 cloudKick
  if (U.running) return;
  CL.timer = setTimeout(cloudFlush, CL.q.length >= 20 ? 200 : 2500);
}
async function cloudFlush() {
  if (CL.busy || U.running || !CL.q.length || !cloudOn()) return;
  CL.busy = true;
  var batch = CL.q.splice(0, 24);
  try {
    var items = [];
    for (var i = 0; i < batch.length; i++) {
      var x = batch[i], ty = x.blob.type === 'image/jpeg' ? 'jpg' : 'webp';
      items.push({ id: x.id, s: x.s, v: x.v, px: x.px, e: ty, d: await blobB64(x.blob) });
    }
    await api('thumbs/batch', { method: 'PUT', json: { items: items } });
    CL.st.up += batch.length;
    batch.forEach(function (x) {
      delete CL.keys[x.id + '|' + x.px];
      if (CL.man) { var e = CL.man.items[x.id]; if (!e || e.s !== x.s || e.v !== x.v) e = CL.man.items[x.id] = { s: x.s, v: x.v, l: [] }; if (e.l.indexOf(x.px) < 0) e.l.push(x.px); }
    });
  } catch (e) {
    CL.st.upFail += batch.length;
    batch.forEach(function (x) { delete CL.keys[x.id + '|' + x.px]; if (++x.tries < 3) { CL.keys[x.id + '|' + x.px] = 1; CL.q.push(x); } }); // 失败重试（最多 3 次），本地缓存不受影响
  } finally { CL.busy = false; if (CL.q.length) CL.timer = setTimeout(cloudFlush, 4000); }
}
/** 预览窗口里生成的 256px：本地 / 云端按设置保存 */
function thumbPutL(it, blob) {
  var now = Date.now();
  if (localOn()) tPut({ k: tk(it, 'l'), id: it.id, lvl: 'l', b: blob, z: blob.size, a: now, c: now });
  cloudEnqueue(it, { m: null, l: blob, u: null });
}
async function cloudStats(force) {
  if (force) { CL.man = null; CL.failAt = 0; }
  var m = await cloudLoad();
  return m ? m.stats : null;
}
/** 切换为“仅本地”时的浮动提示：不会未经同意删除云端缩略图 */
function floatPrompt(msg, buttons) {
  var old = document.getElementById('gp-fp'); if (old) old.remove();
  var box = el('div', { id: 'gp-fp', style: 'position:fixed;left:50%;bottom:84px;transform:translateX(-50%);z-index:9999;max-width:min(92vw,460px);background:var(--card,#fff);color:var(--fg,#111);border:1px solid var(--bd,#ddd);border-radius:12px;box-shadow:0 10px 36px rgba(0,0,0,.28);padding:14px 16px' },
    el('div', { style: 'font-size:13.5px;line-height:1.6;margin-bottom:10px', text: msg }));
  var bar = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end' });
  buttons.forEach(function (b) { bar.appendChild(el('button', { class: 'btn' + (b.pri ? ' pri' : ''), type: 'button', text: b.text, onclick: function () { box.remove(); b.fn && b.fn(); } })); });
  box.appendChild(bar); document.body.appendChild(box);
  return box;
}
async function clearCloudThumbs() {
  var r = await run('正在清除云端缩略图…', function () { return api('thumbs/delete', { json: { all: true } }); });
  CL.man = null; CL.q = []; CL.keys = {}; CL.failAt = 0;
  toast('已清除云端缩略图（' + r.removed + ' 个文件）', 'ok');
}
function onThumbModeChanged(prev, next) {
  if (next !== 'local' || prev === 'local' || ls('gp_thumb_noask') === '1') return;
  cloudStats(true).then(function (st) {
    if (!st || !st.count) return;
    floatPrompt('当前已切换为仅保存在本地。云盘中可能仍然保留已有缩略图（' + st.files + ' 个文件，约 ' + (st.bytes / 1048576).toFixed(1) + ' MB），是否立即清除？', [
      { text: '清除云端缩略图', pri: true, fn: function () { clearCloudThumbs().catch(function () {}); } },
      { text: '暂时保留' },
      { text: '不再提示', fn: function () { ls('gp_thumb_noask', '1'); } }]);
  });
}

/* ---- 图片打开耗时分析（0.1.6）：把“慢”归因到 上游/Worker 读取 · 下载量 · 解码 · 缩略图任务阻塞 ---- */
GPM.img = GPM.img || [];
function imgTiming(it, im, url, tOpen, tReq, tRun) {
  var tLoad = performance.now(), rec = { n: it.n, size: it.s, w: im.naturalWidth, h: im.naturalHeight, open2req: Math.round(tReq - tOpen), req2load: Math.round(tLoad - tReq), ttfb: null, dl: null, decode: null, thumbJobs: tRun, cls: '' };
  try {
    var es = performance.getEntriesByName(new URL(url, location.href).href), e = es[es.length - 1];
    if (e && e.responseStart > 0) { rec.ttfb = Math.round(e.responseStart - e.requestStart); rec.dl = Math.round(e.responseEnd - e.responseStart); }
  } catch (x) {}
  var t1 = performance.now();
  (im.decode ? im.decode() : Promise.resolve()).catch(function () {}).then(function () {
    rec.decode = Math.round(performance.now() - t1);
    if (rec.ttfb != null && rec.ttfb > 1500) rec.cls = 'A/B 上游或 Worker 读取慢（首字节 ' + rec.ttfb + 'ms）';
    else if (rec.dl != null && rec.dl > 2500) rec.cls = 'C 图片数据量大 / 网络慢（下载 ' + rec.dl + 'ms）';
    else if (rec.decode > 400) rec.cls = 'D 浏览器解码慢（' + rec.decode + 'ms）';
    else if (rec.open2req > 300) rec.cls = 'E 预览窗口初始化慢（' + rec.open2req + 'ms）';
    else if (tRun > 0) rec.cls = 'F 打开时有 ' + tRun + ' 个缩略图任务在运行（已暂停新的任务）';
    else rec.cls = '正常';
    GPM.img.push(rec); if (GPM.img.length > 8) GPM.img.shift();
  });
}
function imgDiagText() {
  if (!GPM.img || !GPM.img.length) return '';
  return '\n\n【图片打开耗时】（点击→请求→首字节→下载→解码）\n' + GPM.img.map(function (r) {
    return r.n + '（' + fmtSize(r.size) + '，' + r.w + '×' + r.h + '）：点击到请求 ' + r.open2req + 'ms · 首字节 ' + (r.ttfb == null ? '--' : r.ttfb + 'ms') + ' · 下载 ' + (r.dl == null ? '--' : r.dl + 'ms') + ' · 解码 ' + (r.decode == null ? '--' : r.decode + 'ms') + ' · 请求到显示 ' + r.req2load + 'ms → ' + r.cls;
  }).join('\n');
}
