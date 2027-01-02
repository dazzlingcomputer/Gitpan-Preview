/* ================= 网络请求 ================= */
async function api(path, opt) {
  opt = opt || {};
  var init = { method: opt.method || 'GET', headers: {}, credentials: 'same-origin' };
  if (opt.json !== undefined) { init.method = opt.method || 'POST'; init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opt.json); }
  var r = await fetch('/api/' + path, init);
  var data = null;
  try { data = await r.json(); } catch (e) {}
  if (r.status === 401 && !S.share) { showLogin(); throw new Error('登录已过期，请重新登录'); }
  if (!r.ok) {
    var msg;
    if (data && data.error) msg = data.error;
    else if (r.status === 404) msg = '接口不存在（404）：请确认已部署最新版 worker.js，且访问的是 Worker 的地址';
    else msg = '请求失败（HTTP ' + r.status + '）';
    var er = new Error(msg); er.status = r.status; throw er;
  }
  return data;
}
async function run(label, fn) {
  var t = toast(label, 'load');
  try { return await fn(); } catch (e) { toast(e.message, 'err'); throw e; } finally { t.close(); }
}
