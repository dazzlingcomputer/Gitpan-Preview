/* ================= 2.0.0(pre_release_3)：记住媒体播放进度 =================
 * 本地 localStorage 立即记录；登录用户同时同步到云盘（.gitpan/progress.json），换设备打开同一文件可续播。
 * 分享页访客只记在本设备。云端写入做了节流：暂停、关闭、切换、页面隐藏时写一次，持续播放时最多每 60 秒一次。
 * progressBind({ id, media: { time(), duration(), seek(t), playing() } }) 返回清理函数（必须在销毁播放器之前调用）。 */
var PG_KEY = 'gp_prog', PROGQ = { live: [], chain: {} };
function progAll() { try { return JSON.parse(ls(PG_KEY) || '{}') || {}; } catch (e) { return {}; } }
function progPut(id, e) {
  var all = progAll(); all[id] = e;
  var keys = Object.keys(all);
  if (keys.length > 200) keys.sort(function (a, b) { return all[a].at - all[b].at; }).slice(0, keys.length - 200).forEach(function (k) { delete all[k]; });
  ls(PG_KEY, JSON.stringify(all));
}
function progSend(id, t, d, keepalive) {
  var run = function () {
    return fetch('/api/progress', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: id, t: t, d: d }), keepalive: !!keepalive })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (r) { if (r && r.ok) { var e = progAll()[id]; if (e && Math.abs(e.t - t) < 1) progPut(id, { t: e.t, d: e.d, at: r.at || e.at }); } })
      .catch(function () {});
  };
  if (keepalive) return run(); // 页面即将关闭：不能排队
  PROGQ.chain[id] = (PROGQ.chain[id] || Promise.resolve()).then(run);
  return PROGQ.chain[id];
}
function progressBind(o) {
  if (S.cfg.remember === false || String(o.id).indexOf('v:') === 0) return function () {};
  var md = o.media, id = o.id, share = !!S.share;
  var local = progAll()[id] || null, server = null, serverDone = share, serverUsed = share;
  var appliedAt = 0, target = null, settled = false, done = false, wasPlaying = false, t0 = Date.now();
  var cur = null, lastLocal = 0, lastPush = Date.now(), pushed = local ? local.t : 0;
  if (!share) api('progress?id=' + encodeURIComponent(id)).then(function (r) { server = r && r.item; serverDone = true; }, function () { serverDone = true; });
  function jump(t, d) {
    if (!(t > 3 && t < d - 3)) return false;
    target = t; settled = false; appliedAt = Date.now(); md.seek(t);
    toast('已从 ' + fmtDur(t) + ' 继续播放', 'ok');
    return true;
  }
  function record() {
    var d = md.duration(), t = md.time();
    if (!appliedAt || !(d > 0) || !(t >= 0)) return;
    if (!settled) { // 跳转还没生效时读到的是旧位置，不能记录
      if (target == null || Math.abs(t - target) < 5 || Date.now() - appliedAt > 6000) settled = true;
      else return;
    }
    if (d - t < Math.max(3, Math.min(30, d * .02)) || t < 3) t = 0;
    cur = { t: Math.round(t * 10) / 10, d: Math.round(d * 10) / 10 };
  }
  function save() { if (cur && (local || cur.t)) { local = { t: cur.t, d: cur.d, at: Date.now() }; if (!share) local.u = 1; progPut(id, local); lastLocal = Date.now(); } }
  function push(keepalive) {
    if (share || !serverDone || !cur) return;
    if (Math.abs(cur.t - pushed) < 3 && !(cur.t === 0 && pushed > 0)) return;
    pushed = cur.t; lastPush = Date.now();
    progSend(id, cur.t, cur.d, keepalive);
  }
  function tick() {
    if (done) return;
    var d = md.duration();
    if (!(d > 0)) return;
    if (!appliedAt) {
      appliedAt = Date.now(); settled = true;
      if (local) jump(local.t, d);
    }
    if (!serverUsed && serverDone) { // 云端记录比本机新（在其他设备看过）：刚开始播放时改用云端位置
      serverUsed = true;
      if (server) {
        pushed = server.t;
        if ((!local || server.at > local.at) && Date.now() - t0 < 8000) {
          if (!jump(server.t, d) && target != null) { target = 0; settled = false; appliedAt = Date.now(); md.seek(0); }
          local = { t: server.t, d: server.d, at: server.at }; progPut(id, local);
        }
      }
    }
    if (!serverDone && Date.now() - t0 < 8000) return; // 等云端记录返回后再开始写入，避免旧进度覆盖新进度
    serverDone = true;
    var playing = md.playing();
    if (playing || wasPlaying) {
      record();
      if (!playing) { save(); push(); }
      else {
        if (Date.now() - lastLocal > 3000) save();
        if (Date.now() - lastPush > 60000) push();
      }
    }
    wasPlaying = playing;
  }
  var tm = setInterval(tick, 300);
  function flush(keepalive) {
    if (done || !serverDone) return;
    var before = cur ? cur.t : null;
    record();
    if (cur && (before !== cur.t || !local || Math.abs(local.t - cur.t) >= 1)) save();
    push(keepalive);
  }
  PROGQ.live.push(flush);
  return function () {
    if (done) return;
    flush(false);
    done = true; clearInterval(tm);
    var i = PROGQ.live.indexOf(flush); if (i >= 0) PROGQ.live.splice(i, 1);
  };
}
/* 页面关闭 / 刷新瞬间发出的请求不保证送达：带 u 标记（未确认写入云端）的记录在下次进入时补传，
 * 云端已有更新的记录（其他设备）时不覆盖 */
function progSync() {
  if (S.share || S.cfg.remember === false) return;
  var all = progAll();
  Object.keys(all).filter(function (id) { return all[id].u; }).slice(0, 20).reduce(function (chain, id) {
    return chain.then(async function () {
      var r = await fetch('/api/progress?id=' + encodeURIComponent(id));
      if (!r.ok) return;
      var sv = (await r.json()).item, cur = progAll()[id];
      if (!cur || !cur.u) return;
      if (sv && sv.at > cur.at) progPut(id, { t: sv.t, d: sv.d, at: sv.at });
      else await progSend(id, cur.t, cur.d);
    });
  }, Promise.resolve()).catch(function () {});
}
function progFlushAll() { PROGQ.live.forEach(function (f) { try { f(true); } catch (e) {} }); }
window.addEventListener('pagehide', progFlushAll);
document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') progFlushAll(); });
var baseStartApp = startApp;
startApp = function () { var r = baseStartApp.apply(this, arguments); setTimeout(progSync, 1500); return r; };
