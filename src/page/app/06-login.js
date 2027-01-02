/* ================= 登录 ================= */
function closeAll() { miniClose(); ballHide(); MASKS.slice().forEach(function (m) { m.close(); }); document.querySelectorAll('.setv').forEach(function (v) { v.remove(); }); }
/* 页面自带的 Gitpan 默认图标（在被自定义网站图标替换之前记下来） */
var DEF_ICON = $('#favicon').getAttribute('href');
/** 固定的 Gitpan 项目图标：不随“网站图标”改变（用于“关于”） */
function brandLogoNode() { return el('div', { class: 'logo logo-gp' }, el('img', { src: DEF_ICON, alt: 'Gitpan' })); }
function logoNode(cls) {
  var d = el('div', { class: 'logo ' + (cls || '') });
  if (S.cfg.logo) d.appendChild(el('img', { src: '/api/logo?v=' + S.cfg.logo, alt: '' }));
  else d.appendChild(icon('branch'));
  return d;
}
function setMeta() {
  document.title = S.cfg.title;
  var f = $('#favicon');
  if (f) f.href = S.cfg.logo ? '/api/logo?v=' + S.cfg.logo : DEF_ICON; // 移除自定义图标后恢复默认标签页图标
}
function showSetup(list) {
  $('#app').innerHTML = '';
  $('#app').appendChild(el('div', { class: 'setup' }, el('div', { class: 'lcard', style: 'text-align:left' },
    el('h1', { text: '还差一步：配置环境变量' }), el('p', { class: 'lsub', style: 'margin-top:8px', text: '请在 Cloudflare 的 Worker 设置中添加以下变量，然后刷新页面：' }),
    el('p', { style: 'line-height:2.2' }, list.map(function (k) { return el('code', { text: k, style: 'margin-right:8px' }); })),
    el('p', { class: 'lsub', style: 'margin:12px 0 0', text: '详见项目 README 的“部署”章节。' }))));
}
function showLogin() {
  if (UI.uploading) { U.tasks.forEach(function (t) { cancelTask(t, true); }); }
  closeAll(); document.body.classList.remove('subview'); S.ready = false; document.title = S.cfg.title;
  var app = $('#app'); app.innerHTML = ''; UI = {};
  var pw = el('input', { class: 'inp', type: 'password', placeholder: '请输入访问密码', autocomplete: 'current-password', autofocus: true });
  var err = el('div', { class: 'lerr' });
  var btn = el('button', { class: 'btn pri block', type: 'submit', text: '进入网盘' });
  var card = el('form', { class: 'lcard' }, logoNode(), el('h1', { text: S.cfg.name }), el('div', { class: 'lsub', text: '输入密码以畅享云盘' }), pw, err, btn);
  card.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (!pw.value) return;
    btn.disabled = true; err.textContent = '';
    try {
      var r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw.value }) });
      var d = await r.json().catch(function () { return {}; });
      if (!r.ok) throw new Error(d.error || '登录失败');
      card.classList.add('out');
      setTimeout(startApp, 320);
    } catch (ex) {
      err.textContent = ex.message; btn.disabled = false;
      card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake'); pw.select();
    }
  });
  app.appendChild(el('div', { class: 'login' }, card));
  setTimeout(function () { pw.focus(); }, 100);
}
