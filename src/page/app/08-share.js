/* ================= 分享 ================= */
function shareLink(id) { return location.origin + '/s/' + id; }
function shareText(r) { return '分享：' + r.title + '\n链接：' + shareLink(r.id) + (r.code ? '\n提取码：' + r.code : ''); }
function randCode() {
  var cs = 'abcdefghjkmnpqrstuvwxyz23456789', a = new Uint8Array(6), s = '';
  crypto.getRandomValues(a);
  for (var i = 0; i < a.length; i++) s += cs.charAt(a[i] % cs.length);
  return s;
}
function segment(opts, val, cb) {
  var box = el('div', { class: 'seg full' }), cur = val;
  function paint() { Array.prototype.forEach.call(box.children, function (b) { b.classList.toggle('on', b._v === cur); }); }
  opts.forEach(function (o) {
    var b = el('button', { type: 'button', text: o[1], onclick: function () { cur = o[0]; paint(); if (cb) cb(cur); } });
    b._v = o[0]; box.appendChild(b);
  });
  paint();
  return { el: box, get: function () { return cur; }, set: function (v) { cur = v; paint(); } };
}
function field(label, ctl) { return el('div', { class: 'fld' }, el('span', { class: 'fl', text: label }), ctl); }
function directLink(tok) { return location.origin + '/d/' + tok; }
function fmtRemain(exp) {
  if (!exp) return '永久有效';
  var ms = exp - Date.now();
  if (ms <= 0) return '已过期';
  var m = Math.floor(ms / 60000);
  if (m < 1) return '不到 1 分钟';
  if (m < 60) return m + ' 分钟';
  var h = Math.floor(m / 60);
  if (h < 48) return h + ' 小时' + (m % 60 ? ' ' + (m % 60) + ' 分钟' : '');
  var d = Math.floor(h / 24);
  return d + ' 天' + (h % 24 ? ' ' + (h % 24) + ' 小时' : '');
}
var DIRECT_OPTS = [[30, '30 分钟'], [60, '1 小时'], [1440, '1 天'], [10080, '7 天'], [43200, '30 天'], [0, '永久有效']];
/* ---------- 分享二维码：默认折叠；内容就是完整分享链接（不含提取码）；本地生成，可下载 PNG ---------- */
function qrCanvas(text, px) {
  var q = qrcode(0, 'M'); q.addData(text); q.make();
  var n = q.getModuleCount(), quiet = 4, cell = Math.max(2, Math.floor(px / (n + quiet * 2))), size = cell * (n + quiet * 2);
  var c = document.createElement('canvas'); c.width = c.height = size;
  var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, size, size); g.fillStyle = '#000';
  for (var r = 0; r < n; r++) for (var k = 0; k < n; k++) if (q.isDark(r, k)) g.fillRect((k + quiet) * cell, (r + quiet) * cell, cell, cell);
  return c;
}
function qrPanel(text, name) {
  var wrap = el('div', { class: 'qrp' }), box = el('div', { class: 'qrbox', style: 'display:none' });
  var tog = el('button', { class: 'btn qrt', type: 'button' }, icon('qr'), '显示分享二维码');
  var cv = null;
  function show() {
    if (!cv) {
      try { cv = qrCanvas(text, 512); } catch (e) { toast('二维码生成失败：' + e.message, 'err'); return; }
      cv.className = 'qrc'; cv.setAttribute('aria-label', '分享二维码');
      var dl = el('button', { class: 'btn', type: 'button', onclick: function () {
        var big = qrCanvas(text, 1024);
        big.toBlob(function (bl) { var u = URL.createObjectURL(bl), a = el('a', { href: u, download: (name || '分享').replace(/[\\/:*?"<>|]/g, '_') + '-二维码.png' }); document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(u); }, 3000); }, 'image/png');
      } }, icon('download'), '下载二维码');
      var hide = el('button', { class: 'btn', type: 'button', onclick: function () { box.style.display = 'none'; tog.style.display = ''; } }, '收起二维码');
      box.appendChild(cv); box.appendChild(el('div', { class: 'qra' }, dl, hide));
      box.appendChild(el('div', { class: 'hint', style: 'text-align:center', text: '用手机扫码即可打开分享链接' }));
      wrap.appendChild(box);
    }
    box.style.display = ''; tog.style.display = 'none';
  }
  tog.onclick = show; wrap.appendChild(tog);
  return wrap;
}
async function opShare() {
  var items = selItems(); if (!items.length) return;
  var canDirect = items.length === 1;
  var ti = el('input', { class: 'inp', type: 'text', maxlength: '60', autocomplete: 'off', spellcheck: 'false', placeholder: '给这次分享起个主题' });
  ti.value = items.length === 1 ? items[0].n : items[0].n + ' 等 ' + items.length + ' 项';
  var dseg = segment([[1, '1 天'], [7, '7 天'], [30, '30 天'], [0, '永久有效']], 7);
  var mseg2 = segment(DIRECT_OPTS, 10080); mseg2.el.classList.add('wrap3');
  var mode = 'random', kind = 'normal';
  var ci = el('input', { class: 'inp', type: 'text', maxlength: '16', autocomplete: 'off', spellcheck: 'false' });
  var rf = el('button', { class: 'ib', type: 'button', title: '重新生成', 'aria-label': '重新生成', onclick: function () { ci.value = randCode(); } }, icon('refresh'));
  var crow = el('div', { class: 'cprow' }, ci, rf);
  var chint = el('div', { class: 'hint' });
  function setMode(m) {
    mode = m;
    if (m === 'none') { crow.style.display = 'none'; chint.textContent = '任何拿到链接的人都可以访问'; return; }
    crow.style.display = '';
    if (m === 'random') { ci.readOnly = true; rf.style.display = ''; ci.value = randCode(); chint.textContent = '已为你生成提取码，可点击右侧按钮重新生成'; }
    else { ci.readOnly = false; rf.style.display = 'none'; ci.value = ''; ci.placeholder = '4–16 位字母或数字'; chint.textContent = '请输入 4–16 位字母或数字'; ci.focus(); }
  }
  var mseg = segment([['none', '无提取码'], ['random', '随机生成'], ['custom', '自定义']], 'random', setMode);
  setMode('random');
  var fNormalDays = field('有效期', dseg.el), fCode = field('提取码', el('div', null, mseg.el, el('div', { style: 'height:8px' }), crow, chint));
  var fDirectMin = field('有效期', mseg2.el);
  var dHint = el('div', { class: 'hint dhint', text: '无需登录、无需提取码：任何拿到链接的人都能直接下载（文件夹会自动打包为 ZIP），到期或被你删除后立即失效。支持断点续传。' });
  function setKind(k) {
    kind = k;
    var d = k === 'direct';
    fNormalDays.style.display = d ? 'none' : ''; fCode.style.display = d ? 'none' : ''; fDirectMin.style.display = d ? '' : 'none'; dHint.style.display = d ? '' : 'none';
  }
  var kseg = segment([['normal', '网盘分享'], ['direct', '直链分享']], 'normal', function (v) {
    if (v === 'direct' && !canDirect) { toast('直链分享一次只支持一个文件或文件夹', 'err'); kseg.set('normal'); return; }
    setKind(v);
  });
  var kfield = field('分享方式', kseg.el);
  if (!canDirect) kfield.appendChild(el('div', { class: 'hint', text: '直链分享一次只支持一个文件或文件夹；当前选择了多项。' }));
  setKind('normal');
  var body = el('div', null, kfield, field('分享主题', ti), fNormalDays, fDirectMin, dHint, fCode);
  var r = await dialog({
    title: '分享（共 ' + items.length + ' 项）', body: body, ok: '分享', wide: true, focus: ti,
    check: async function () {
      if (kind === 'direct') {
        try {
          return await run('正在创建直链…', function () { return api('share/create', { json: { mode: 'direct', ids: [items[0].id], title: ti.value.trim(), minutes: mseg2.get() } }); });
        } catch (e) { return false; }
      }
      var c = mode === 'none' ? '' : ci.value.trim();
      if (mode !== 'none' && !/^[A-Za-z0-9]{4,16}$/.test(c)) { toast('提取码须为 4–16 位字母或数字', 'err'); ci.focus(); return false; }
      try {
        return await run('正在创建分享…', function () {
          return api('share/create', { json: { ids: items.map(function (x) { return x.id; }), title: ti.value.trim(), days: dseg.get(), code: c } });
        });
      } catch (e) { return false; }
    }
  });
  if (r) showShareResult(r);
}
function cprow(text) {
  var i = el('input', { class: 'inp', readonly: true });
  i.value = text;
  i.addEventListener('focus', function () { i.select(); });
  return el('div', { class: 'cprow' }, i, el('button', { class: 'btn pri', type: 'button', onclick: function () { copyText(text); } }, icon('copy'), '复制'));
}
function showShareResult(r) {
  var direct = r.type === 'direct', link = direct ? directLink(r.token) : shareLink(r.id);
  var kids = [field(direct ? '直链下载地址' : '分享链接', cprow(link))];
  if (!direct && r.code) {
    kids.push(field('提取码', cprow(r.code)));
    kids.push(el('button', { class: 'btn', type: 'button', style: 'width:100%;margin-bottom:12px', onclick: function () { copyText(shareText(r)); } }, icon('copy'), '复制链接和提取码'));
  }
  kids.push(el('p', { style: 'font-size:12.5px', text: (direct ? '直链无需登录和提取码，' : '') + (r.exp ? '有效期至 ' + fmtTime(r.exp) + '（剩余 ' + fmtRemain(r.exp) + '）' : '永久有效') + '。可在底部胶囊菜单的“我的分享”中查看、修改或删除。' }));
  kids.push(qrPanel(link, r.title));
  dialog({ title: direct ? '直链已创建' : '分享已创建', body: el('div', null, kids), ok: '完成', single: true, wide: true });
}
function openPage(title) {
  var v = el('div', { class: 'setv' });
  document.body.appendChild(v);
  var ent = { esc: close, close: function () {} };
  MASKS.push(ent);
  function close() { var i = MASKS.indexOf(ent); if (i >= 0) MASKS.splice(i, 1); pageLeave(v, -1); navSync(); }
  requestAnimationFrame(function () { requestAnimationFrame(function () { v.classList.add('show'); }); });
  var box = el('div', { class: 'sin' }, el('div', { class: 'sh' }, el('button', { class: 'ib', 'aria-label': '返回', onclick: close }, icon('chev')), el('h2', { text: title })));
  v.appendChild(box);
  return { box: box, close: close };
}
async function openShares() {
  var pg = openPage('我的分享');
  var holder = el('div');
  pg.box.appendChild(holder);
  holder.appendChild(el('div', { class: 'skel' }, el('i'), el('i'), el('i')));
  var data = [];
  function linkOf(s) { return s.type === 'direct' ? directLink(s.token) : shareLink(s.id); }
  async function refresh() {
    try { var d = await api('share/list'); data = d.items; draw(d.items); }
    catch (e) { holder.innerHTML = ''; holder.appendChild(el('div', { class: 'sc' }, el('div', { class: 'empty' }, icon('alert'), el('div', { text: '加载失败：' + e.message })))); }
  }
  async function del(s) {
    var ok = await confirmBox('删除分享', '将删除分享“' + s.title + '”，该' + (s.type === 'direct' ? '直链' : '分享链接') + '会立即失效（不会删除原文件）。', '删除', true);
    if (!ok) return;
    try { await run('正在删除…', function () { return api('share/delete', { json: { ids: [s.id] } }); }); toast('已删除分享', 'ok'); refresh(); } catch (e) {}
  }
  function stateOf(s) { return s.expired ? ['bad', '已过期'] : (s.missing ? ['bad', '文件已删除'] : ['ok', '有效']); }
  async function edit(s) {
    var direct = s.type === 'direct';
    var ti = el('input', { class: 'inp', type: 'text', maxlength: '60', autocomplete: 'off', spellcheck: 'false' }); ti.value = s.title;
    var seg = direct ? segment(DIRECT_OPTS, null) : segment([[1, '1 天'], [7, '7 天'], [30, '30 天'], [0, '永久有效']], null);
    if (direct) seg.el.classList.add('wrap3');
    var kids = [field('分享主题', ti), field('有效期（从现在起重新计算，不选则保持不变）', seg.el)];
    var ci = null;
    if (!direct) { ci = el('input', { class: 'inp', type: 'text', maxlength: '16', autocomplete: 'off', spellcheck: 'false', placeholder: '4–16 位字母或数字，留空表示无提取码' }); ci.value = s.code || ''; kids.push(field('提取码', ci)); }
    var r = await dialog({ title: '修改分享', body: el('div', null, kids), ok: '保存', wide: true, focus: ti, check: async function () {
      var j = { id: s.id, title: ti.value.trim() };
      var v = seg.get(); if (v !== null) j[direct ? 'minutes' : 'days'] = v;
      if (ci) { var c = ci.value.trim(); if (c && !/^[A-Za-z0-9]{4,16}$/.test(c)) { toast('提取码须为 4–16 位字母或数字', 'err'); return false; } j.code = c; }
      try { return await run('正在保存…', function () { return api('share/update', { json: j }); }); } catch (e) { return false; }
    } });
    if (r) { toast('已保存', 'ok'); refresh(); }
  }
  async function regen(s) {
    var ok = await confirmBox('重新生成直链', '将生成一个新的直链，旧链接会立即失效（已经发出去的链接将无法再下载）。确定继续吗？', '重新生成', true);
    if (!ok) return;
    try { var r = await run('正在重新生成…', function () { return api('share/update', { json: { id: s.id, regen: true } }); }); toast('已生成新的直链', 'ok'); await refresh(); var ns = data.find(function (x) { return x.id === s.id; }); if (ns) detail(ns); } catch (e) {}
  }
  function detail(s) {
    var direct = s.type === 'direct', link = linkOf(s), st = stateOf(s);
    function kv(k, v) { return el('div', { class: 'kv' }, el('span', { class: 'k', text: k }), el('span', { class: 'v', text: v })); }
    var names = s.count ? s.names.join('、') + (s.count > s.names.length ? ' 等 ' + s.count + ' 项' : '') : '（内容已被删除）';
    var kids = [
      kv('分享名称', s.title), kv('分享类型', direct ? '直链分享' : '网盘分享'), kv('对应文件', names),
      kv('创建时间', fmtTime(s.created)), kv('有效期', s.exp ? '至 ' + fmtTime(s.exp) : '永久有效'), kv('剩余有效时间', fmtRemain(s.exp)), kv('当前状态', st[1]),
    ];
    if (!direct) kids.push(kv('提取码', s.code || '无'));
    kids.push(field(direct ? '直链下载地址' : '分享链接', cprow(link)));
    if (!direct && s.code) kids.push(el('button', { class: 'btn', type: 'button', style: 'width:100%;margin-bottom:12px', onclick: function () { copyText(shareText(s)); } }, icon('copy'), '复制链接和提取码'));
    kids.push(qrPanel(link, s.title));
    var acts = el('div', { class: 'dact' },
      el('button', { class: 'btn', type: 'button', onclick: function () { m.close(); edit(s); } }, '修改'),
      direct ? el('button', { class: 'btn', type: 'button', onclick: function () { m.close(); regen(s); } }, icon('refresh'), '重新生成') : null,
      el('button', { class: 'btn danger', type: 'button', onclick: function () { m.close(); del(s); } }, icon('trash'), '删除'));
    kids.push(acts);
    var m = openMask();
    var dl = el('div', { class: 'dlg wide' }, el('div', { class: 'dh', text: '分享详情' }), el('div', { class: 'db' }, el('div', null, kids)), el('div', { class: 'df' }, el('button', { class: 'btn pri', type: 'button', text: '关闭', onclick: function () { m.close(); } })));
    m.appendChild(dl); m.esc = function () { m.close(); }; m.addEventListener('mousedown', function (e) { if (e.target === m) m.close(); });
  }
  function row(s) {
    var direct = s.type === 'direct', link = linkOf(s), st = stateOf(s);
    var names = s.count ? s.names.join('、') + (s.count > s.names.length ? ' 等 ' + s.count + ' 项' : '') : '（内容已被删除）';
    return el('div', { class: 'shi' + (s.expired || s.missing ? ' exp' : ''), 'data-type': direct ? 'direct' : 'normal' },
      el('span', { class: 'fi t-dir' }, icon(direct ? 'download' : 'link')),
      el('div', { class: 'shm' },
        el('div', { class: 'sht' }, el('span', { class: 'n', text: s.title, title: s.title }), el('span', { class: 'tag ty ' + (direct ? 'dir' : 'net'), text: direct ? '直链分享' : '网盘分享' }), el('span', { class: 'tag ' + st[0], text: st[1] })),
        el('div', { class: 'shs', text: '包含：' + names }),
        el('div', { class: 'shs', text: '创建于 ' + fmtTime(s.created) + ' · ' + (s.exp ? '有效期至 ' + fmtTime(s.exp) + (s.expired ? '' : '（剩余 ' + fmtRemain(s.exp) + '）') : '永久有效') + (direct ? '' : ' · ' + (s.code ? '提取码：' + s.code : '无提取码')) }),
        el('a', { class: 'shl', href: link, target: '_blank', rel: 'noopener', text: link })),
      el('div', { class: 'sha' },
        el('button', { class: 'ib', title: '复制链接', 'aria-label': '复制链接', onclick: function () { copyText(!direct && s.code ? shareText(s) : link); } }, icon('copy')),
        el('button', { class: 'ib', title: '详情 / 二维码 / 修改', 'aria-label': '详情', onclick: function () { detail(s); } }, icon('pencil')),
        el('button', { class: 'ib danger', title: '删除分享', 'aria-label': '删除分享', onclick: function () { del(s); } }, icon('trash'))));
  }
  function draw(items) {
    holder.innerHTML = '';
    if (!items.length) {
      holder.appendChild(el('div', { class: 'sc' }, el('div', { class: 'empty' }, icon('inbox'), el('div', { text: '还没有分享记录' }),
        el('div', { style: 'font-size:13px;margin-top:4px', text: '在主界面选中文件或文件夹后，点击右下角的分享按钮即可创建' }))));
      return;
    }
    var card = el('div', { class: 'sc' }, el('h3', { text: '共 ' + items.length + ' 条分享记录' }));
    items.forEach(function (s) { card.appendChild(row(s)); });
    holder.appendChild(card);
  }
  refresh();
}
/* ---------- 分享页（访客视图） ---------- */
function showShareError(msg) {
  var app = $('#app'); app.innerHTML = ''; UI = {};
  app.appendChild(el('div', { class: 'login' }, el('div', { class: 'lcard' }, logoNode(), el('h1', { text: '无法访问分享' }), el('div', { class: 'lsub', style: 'margin-bottom:0', text: msg }))));
}
function showShareCode(info) {
  var app = $('#app'); app.innerHTML = ''; UI = {};
  var inp = el('input', { class: 'inp', type: 'text', placeholder: '请输入提取码', autocomplete: 'off', spellcheck: 'false', maxlength: '16' });
  var err = el('div', { class: 'lerr' });
  var btn = el('button', { class: 'btn pri block', type: 'submit', text: '提取文件' });
  var card = el('form', { class: 'lcard' }, logoNode(), el('h1', { text: info.title }), el('div', { class: 'lsub', text: '该分享需要提取码才能访问' }), inp, err, btn);
  card.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (!inp.value.trim()) return;
    btn.disabled = true; err.textContent = '';
    try {
      var r = await fetch('/api/s/verify', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ s: S.share.id, code: inp.value.trim() }) });
      var d = await r.json().catch(function () { return {}; });
      if (!r.ok) throw new Error(d.error || '验证失败');
      card.classList.add('out');
      setTimeout(function () { initShare(S.share.id); }, 320);
    } catch (ex) {
      err.textContent = ex.message; btn.disabled = false;
      card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake'); inp.select();
    }
  });
  app.appendChild(el('div', { class: 'login' }, card));
  document.title = info.title + ' - ' + S.cfg.title;
  setTimeout(function () { inp.focus(); }, 100);
}
async function initShare(sid) {
  S.share = { id: sid }; S.ready = false;
  try {
    var r = await fetch('/api/s/info?s=' + sid, { credentials: 'same-origin' });
    var d = await r.json().catch(function () { return {}; });
    if (!r.ok) { showShareError(d.error || ('请求失败（HTTP ' + r.status + '）')); return; }
    S.share = { id: sid, title: d.title, exp: d.exp, created: d.created };
    if (d.needCode && !d.ok) showShareCode(d); else startShare();
  } catch (e) { showShareError('无法连接服务器，请检查网络后刷新重试'); }
}
function startShare() {
  S.ready = true; S.items = []; S.sel.clear(); S.rows = {}; S.mode = 'dir'; S.dir = 'root';
  var app = $('#app'); app.innerHTML = '';
  UI = {};
  UI.logo = el('div'); UI.title = el('div', { class: 'bt' });
  UI.themeBtn = el('button', { class: 'ib', 'aria-label': '切换主题', onclick: toggleTheme });
  UI.brand = el('div', { class: 'brand', style: 'cursor:default' }, UI.logo, UI.title);
  var hdr = el('header', { class: 'hdr' }, el('div', { class: 'hin' }, UI.brand, el('div', { class: 'hr' }, UI.themeBtn)));
  var info = el('div', { class: 'shinfo' }, el('div', { class: 'shit', text: S.share.title }),
    el('div', { class: 'shis', text: '分享于 ' + fmtTime(S.share.created) + ' · ' + (S.share.exp ? '有效期至 ' + fmtTime(S.share.exp) : '永久有效') }));
  UI.crumb = el('nav', { class: 'crumb' });
  var card = buildCard();
  var main = el('div', { id: 'main' }, hdr, el('div', { class: 'wrap' }, info, UI.crumb, card), el('div', { class: 'foot' }));
  UI.bRename = null;
  UI.gIdle = el('div', { class: 'fg' }, fab('download', '下载全部', function () { doDownload(S.items); }, 'pri', 0));
  UI.gSel = el('div', { class: 'fg hide' }, fab('download', '下载所选', opDownload, 'pri', 0));
  UI.fabs = el('div', { class: 'fabs' }, UI.gIdle, UI.gSel);
  app.appendChild(main); app.appendChild(UI.fabs);
  renderBrand(); applyTheme();
  document.title = S.share.title + ' - ' + S.cfg.title;
  load(hashDir());
}
