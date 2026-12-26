/* ================= 启动 ================= */
(async function init() {
  try {
    var r = await fetch('/api/public', { credentials: 'same-origin' });
    var d = await r.json().catch(function () { return null; });
    if (!d) throw new Error('接口返回异常（HTTP ' + r.status + '）。若为 404，请确认已部署最新版 worker.js，并通过 Worker 的域名访问。');
    if (d.setup && d.setup.length) { showSetup(d.setup); return; }
    S.cfg.title = d.title || 'Gitpan'; S.cfg.name = d.name != null ? d.name : S.cfg.title; S.cfg.logo = d.logo || 0; S.cfg.thumbs = ls('gp_thumbs') !== '0'; absorbGlobal(d); S.cfg.split = d.split || 3;
    try { if ('serviceWorker' in navigator) navigator.serviceWorker.register('/gp-sw.js', { scope: '/' }).catch(function () {}); } catch (e) {}
    if (d.warn) setTimeout(function () { toast(d.warn, 'err', 6000); }, 400);
    setMeta();
    var sm = /^\/s\/([0-9a-f]{16})\/?$/.exec(location.pathname);
    if (sm) { initShare(sm[1]); return; }
    if (d.authed) startApp(); else showLogin();
  } catch (e) {
    $('#app').appendChild(el('div', { class: 'setup' }, el('h1', { text: '无法连接服务器' }), el('p', { class: 'lsub', style: 'margin-top:8px;line-height:1.7', text: (e && e.message) || '请检查网络后刷新重试。' })));
  }
})();
