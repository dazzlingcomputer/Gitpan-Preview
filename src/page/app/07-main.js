/* ================= 主界面 ================= */
function hashDir() { var h = location.hash.slice(1); return /^[0-9a-f]{16}$/.test(h) ? h : 'root'; }
function go(id) {
  if (S.mode === 'search') { S.mode = 'dir'; UI.sInp.value = ''; }
  if (location.hash.slice(1) === id || (id === 'root' && !location.hash.slice(1))) load(id);
  else location.hash = id === 'root' ? '' : id;
  if (id === 'root' && location.hash) history.replaceState(null, '', location.pathname);
}
window.addEventListener('hashchange', function () { if (S.ready) { S.mode = 'dir'; UI.sInp && (UI.sInp.value = ''); load(hashDir()); } });
/* 悬浮圆形按钮 */
function fab(ic, tip, fn, cls, d) { return el('button', { class: 'fab ' + (cls || ''), 'data-tip': tip, 'aria-label': tip, onclick: fn, style: '--d:' + d }, icon(ic)); }
/* 文件列表卡片（主界面与分享页共用） */
function buildCard() {
  UI.cnt = el('div', { class: 'cnt' });
  UI.sortBtn = el('button', { class: 'sortb', type: 'button', 'aria-haspopup': 'listbox', onclick: function (e) { e.stopPropagation(); UI.sortWrap.classList.toggle('open'); } });
  UI.sortMenu = el('div', { class: 'smenu', role: 'listbox' });
  UI.sortWrap = el('div', { class: 'sortw' }, UI.sortBtn, UI.sortMenu);
  UI.all = el('input', { type: 'checkbox', 'aria-label': '全选' });
  UI.all.onchange = function () { if (UI.all.checked) sorted().forEach(function (x) { S.sel.add(x.id); }); else S.sel.clear(); syncSel(); };
  UI.rows = el('div', { class: 'rows' });
  var hd = el('div', { class: 'hd' }, el('label', { class: 'cb' }, UI.all, el('span', { class: 'bx' }, icon('check'))), el('div', { text: '名称' }), el('div', { class: 'sz', text: '大小' }), el('div', { class: 'tm', text: '修改时间' }));
  return el('div', { class: 'card' }, el('div', { class: 'tb' }, UI.cnt, UI.sortWrap), hd, UI.rows);
}
function startApp() {
  S.ready = true; S.share = null;
  var app = $('#app'); app.innerHTML = '';
  UI = {};
  UI.logo = el('div'); UI.title = el('div', { class: 'bt' });
  UI.sInp = el('input', { type: 'search', placeholder: '搜索文件和文件夹', autocomplete: 'off', 'aria-label': '搜索' });
  UI.sbox = el('div', { class: 'sbox' }, el('button', { class: 'ib', 'aria-label': '搜索', onclick: function () { UI.sbox.classList.toggle('open'); UI.sInp.focus(); } }, icon('search')), UI.sInp);
  UI.themeBtn = el('button', { class: 'ib', 'aria-label': '切换主题', onclick: toggleTheme });
  UI.brand = el('div', { class: 'brand', onclick: function () { go('root'); } }, UI.logo, UI.title);
  var hdr = el('header', { class: 'hdr' }, el('div', { class: 'hin' }, UI.brand, el('div', { class: 'hr' }, UI.sbox, UI.themeBtn)));
  UI.crumb = el('nav', { class: 'crumb' });
  var card = buildCard();
  var foot = el('div', { class: 'foot' });
  var main = el('div', { id: 'main' }, hdr, el('div', { class: 'wrap' }, UI.crumb, card), foot);
  UI.fileIn = el('input', { type: 'file', multiple: true, hidden: true });
  UI.dirIn = el('input', { type: 'file', hidden: true, webkitdirectory: true });
  UI.fileIn.onchange = function () { enqueue(Array.from(UI.fileIn.files).map(function (f) { return { file: f, rel: [] }; })); UI.fileIn.value = ''; };
  UI.dirIn.onchange = function () {
    enqueue(Array.from(UI.dirIn.files).map(function (f) { var p = (f.webkitRelativePath || f.name).split('/'); return { file: f, rel: p.slice(0, -1) }; }));
    UI.dirIn.value = '';
  };
  UI.bRename = fab('edit', '重命名', opRename, '', 5);
  UI.gIdle = el('div', { class: 'fg' }, fab('fileup', '上传文件', function () { UI.fileIn.click(); }, 'pri', 2), fab('folderup', '上传文件夹', function () { UI.dirIn.click(); }, '', 1), fab('folderplus', '新建文件夹', opMkdir, '', 0));
  UI.gSel = el('div', { class: 'fg hide' }, UI.bRename, fab('move', '移动', opMove, '', 4), fab('copy', '复制', opCopy, '', 3), fab('download', '下载', opDownload, '', 2), fab('archive', '压缩', opCompress, '', 2), fab('share', '分享', opShare, '', 1), fab('trash', '删除', opDelete, 'danger', 0));
  UI.fabs = el('div', { class: 'fabs' }, UI.gIdle, UI.gSel);
  UI.ubT = el('div', { class: 'ubt' });
  UI.ubL = el('div', { class: 'ubb' });
  UI.ubX = el('button', { class: 'ib sm', 'aria-label': '关闭', onclick: function () { if (!U.running) { U.tasks = []; UI.ub.classList.remove('show'); } } }, icon('x'));
  UI.ubC = el('button', { class: 'btn sm ubc', type: 'button', style: 'display:none', onclick: cancelAll }, '全部取消');
  UI.ub = el('div', { class: 'ub' }, el('div', { class: 'ubh' }, UI.ubT, UI.ubC,
    UI.ubM = el('button', { class: 'ib sm ubm', 'aria-label': '折叠', onclick: ubMinimize }, icon('chevup', 'chev')), UI.ubX), UI.ubL);
  UI.drop = el('div', { class: 'drop' }, el('div', null, icon('upload'), '松开鼠标，上传到当前文件夹'));
  app.appendChild(main); app.appendChild(UI.fabs); app.appendChild(UI.ub); app.appendChild(buildCapsule()); document.body.classList.remove('subview'); app.appendChild(UI.fileIn); app.appendChild(UI.dirIn); app.appendChild(UI.drop);
  renderBrand(); applyTheme(); bindSearch(); bindDrop();
  renderTasks();
  load(hashDir());
}
function renderBrand() {
  var n = logoNode(); UI.logo.replaceWith(n); UI.logo = n;
  UI.title.textContent = S.cfg.name; setMeta();
}
/* ---------- 加载目录 ---------- */
async function load(dir) {
  S.mode = 'dir';
  bar(true);
  if (!S.items.length) { UI.rows.innerHTML = ''; UI.rows.appendChild(el('div', { class: 'skel' }, el('i'), el('i'), el('i'))); }
  try {
    var d = await api((S.share ? 's/list?s=' + S.share.id + '&dir=' : 'list?dir=') + dir);
    S.dir = d.dir.id; S.path = d.path; S.items = d.items; S.sel.clear(); S.rows = {};
    renderAll(true);
  } catch (e) {
    if (S.share && e.status === 403) { initShare(S.share.id); return; }
    if (e.message.indexOf('登录') < 0) toast(e.message, 'err');
    if (dir !== 'root') { history.replaceState(null, '', location.pathname); load('root'); }
  } finally { bar(false); }
}
function reload() { return S.mode === 'search' ? doSearch(S.q) : load(S.dir); }
function bindSearch() {
  var t;
  UI.sInp.addEventListener('input', function () {
    clearTimeout(t);
    var q = UI.sInp.value.trim();
    t = setTimeout(function () { if (q) doSearch(q); else if (S.mode === 'search') load(S.dir); }, 300);
  });
}
async function doSearch(q) {
  bar(true);
  try {
    var d = await api('search?q=' + encodeURIComponent(q));
    S.mode = 'search'; S.q = q; S.items = d.items; S.sel.clear(); S.rows = {};
    renderAll(true);
  } catch (e) { toast(e.message, 'err'); } finally { bar(false); }
}
/* ---------- 渲染 ---------- */
var SORTS = [['name', 1, '名称 ↑', '名称（A → Z）'], ['name', -1, '名称 ↓', '名称（Z → A）'], ['time', -1, '时间 ↓', '修改时间（新 → 旧）'], ['time', 1, '时间 ↑', '修改时间（旧 → 新）'], ['size', -1, '大小 ↓', '大小（大 → 小）'], ['size', 1, '大小 ↑', '大小（小 → 大）']];
function closeSort() { if (UI.sortWrap) UI.sortWrap.classList.remove('open'); }
document.addEventListener('click', function (e) { if (UI.sortWrap && !UI.sortWrap.contains(e.target)) closeSort(); });
function paintSort() {
  UI.sortBtn.innerHTML = '';
  UI.sortBtn.appendChild(document.createTextNode('排序：' + SORTS[S.sort][2]));
  UI.sortBtn.appendChild(icon('chevdown'));
  UI.sortMenu.innerHTML = '';
  SORTS.forEach(function (s, i) {
    UI.sortMenu.appendChild(el('button', {
      class: 'smi' + (i === S.sort ? ' on' : ''), type: 'button', role: 'option', 'aria-selected': i === S.sort ? 'true' : 'false',
      onclick: function (e) { e.stopPropagation(); S.sort = i; ls('gp_sort', i); closeSort(); renderList(true); }
    }, el('span', { text: s[3] }), i === S.sort ? icon('check') : null));
  });
}
function sorted() {
  var s = SORTS[S.sort] || SORTS[0], k = s[0], d = s[1];
  return S.items.slice().sort(function (a, b) {
    if (a.t !== b.t) return a.t === 'd' ? -1 : 1;
    var r = 0;
    if (k === 'size') r = a.s - b.s; else if (k === 'time') r = a.m - b.m;
    if (!r) r = a.n.localeCompare(b.n, 'zh', { numeric: true, sensitivity: 'base' });
    return r * d;
  });
}
function renderAll(anim) { renderCrumb(); renderList(anim); syncSel(); }
function renderCrumb() {
  var c = UI.crumb; c.innerHTML = '';
  if (S.mode === 'search') {
    c.appendChild(el('a', { onclick: function () { UI.sInp.value = ''; load(S.dir); } }, icon('chev', ''), '返回'));
    c.appendChild(el('a', { class: 'cur', text: '搜索“' + S.q + '”' }));
    return;
  }
  var all = [{ id: 'root', n: S.share ? (S.share.title || '分享') : '全部文件' }].concat(S.path);
  all.forEach(function (p, i) {
    var last = i === all.length - 1;
    c.appendChild(el('a', { class: last ? 'cur' : '', style: 'animation-delay:' + i * 40 + 'ms', onclick: last ? null : function () { go(p.id); } }, i === 0 ? icon('home') : null, p.n));
    if (!last) c.appendChild(el('span', { class: 'sep' }, icon('chev')));
  });
  c.scrollLeft = 99999;
}
function openItem(it) {
  if (it.t === 'd') { go(it.id); return; }
  openPreview(it);
}
function renderList(anim) {
  var items = sorted();
  UI.rows.className = 'rows' + (anim ? '' : ' noanim');
  UI.rows.innerHTML = '';
  S.rows = {};
  paintSort();
  if (!items.length) {
    UI.rows.appendChild(el('div', { class: 'empty' }, icon('inbox'), el('div', { text: S.mode === 'search' ? '没有找到匹配的文件' : '这个文件夹是空的' }),
      (S.mode === 'search' || S.share) ? null : el('div', { style: 'font-size:13px;margin-top:4px', text: '点击右下角的按钮上传文件，或把文件拖到这里' })));
    return;
  }
  var thumbs = [];
  items.forEach(function (it, i) {
    var typ = it.t === 'd' ? 'dir' : ftype(it.n);
    var fi = el('span', { class: 'fi t-' + typ }, icon(ICO[typ]));
    if (it.t === 'f' && it.s > 0 && (typ === 'img' || typ === 'video' || typ === 'audio')) thumbs.push({ fi: fi, it: it });
    var inp = el('input', { type: 'checkbox', 'aria-label': '选择 ' + it.n });
    inp.checked = S.sel.has(it.id);
    inp.onchange = function () { if (inp.checked) S.sel.add(it.id); else S.sel.delete(it.id); syncSel(); };
    var cb = el('label', { class: 'cb', onclick: function (e) { e.stopPropagation(); } }, inp, el('span', { class: 'bx' }, icon('check')));
    var sub = S.mode === 'search' ? it.pp : ((it.t === 'd' ? '' : fmtSize(it.s) + ' · ') + fmtTime(it.m));
    var row = el('div', { class: 'row', style: '--i:' + Math.min(i, 14), onclick: function () { openItem(it); } }, cb,
      el('div', { class: 'nm' }, fi,
        el('div', { class: 'nt' }, el('div', { class: 'n', text: it.n, title: it.n }), el('div', { class: 'sub', text: sub }), S.mode === 'search' ? el('div', { class: 'pp', text: it.pp }) : null)),
      el('div', { class: 'sz', text: it.t === 'd' ? '—' : fmtSize(it.s) }), el('div', { class: 'tm', text: fmtTime(it.m) }));
    S.rows[it.id] = { row: row, inp: inp };
    if (!S.share) row.addEventListener('contextmenu', function (e) { e.preventDefault(); rowMenu(it, e.clientX, e.clientY); });
    UI.rows.appendChild(row);
  });
  thumbWatch(thumbs);
}
function syncSel() {
  var n = S.sel.size, total = S.items.length;
  Object.keys(S.rows).forEach(function (id) {
    var r = S.rows[id], on = S.sel.has(id);
    r.inp.checked = on; r.row.classList.toggle('sel', on);
  });
  UI.all.checked = total > 0 && n === total;
  UI.all.classList.toggle('part', n > 0 && n < total);
  UI.cnt.innerHTML = '';
  UI.cnt.appendChild(document.createTextNode(total + '个项目'));
  if (n) UI.cnt.appendChild(el('small', { text: '已选择 ' + n + ' 项' }));
  if (UI.gIdle) UI.gIdle.classList.toggle('hide', n > 0);
  if (UI.gSel) UI.gSel.classList.toggle('hide', n === 0);
  if (UI.bRename) UI.bRename.classList.toggle('off', n !== 1);
}
function selItems() { return S.items.filter(function (x) { return S.sel.has(x.id); }); }
/* ---------- 文件操作 ---------- */
async function opMkdir() {
  var v = await askText('新建文件夹', '', '创建');
  if (!v) return;
  try { await run('正在创建…', function () { return api('mkdir', { json: { parent: S.dir, name: v } }); }); toast('已创建文件夹', 'ok'); reload(); } catch (e) {}
}
async function opRename() {
  var it = selItems()[0]; if (!it) return;
  var v = await askText('重命名', it.n, '确定', it.t === 'f');
  if (!v || v === it.n) return;
  try { await run('正在重命名…', function () { return api('rename', { json: { id: it.id, name: v } }); }); toast('已重命名', 'ok'); reload(); } catch (e) {}
}
async function opMove() { return moveCopy('move', '移动到', '移动到此处', '正在移动…', '已移动'); }
async function opCopy() { return moveCopy('copy', '复制到', '复制到此处', '正在复制…', '已复制'); }
async function moveCopy(kind, title, okText, doing, done) {
  var items = selItems(); if (!items.length) return;
  var ex = new Set(items.filter(function (x) { return x.t === 'd'; }).map(function (x) { return x.id; }));
  var to = await pickFolder(title + '（共 ' + items.length + ' 项）', okText, ex);
  if (!to) return;
  try {
    var ids = items.map(function (x) { return x.id; });
    var mode = await checkConflicts({ kind: kind, ids: ids, to: to });
    if (!mode) return;
    await run(doing, function () { return api(kind, { json: { ids: ids, to: to, conflict: mode } }); });
    toast(done, 'ok'); reload();
  } catch (e) {}
}
function doDownload(items) {
  if (!items.length) { toast('没有可下载的内容', 'err'); return; }
  var allFiles = items.every(function (x) { return x.t === 'f'; });
  var limit = SPLITS.indexOf(S.cfg.split) >= 0 ? S.cfg.split : 3;
  if (items.length === 1 && allFiles) download(fileURL(items[0].id, true));
  else if (allFiles && items.length <= limit) {
    // 数量不超过设置值：分别创建多个下载任务，不打包（间隔创建，避免被浏览器合并或拦截）
    items.forEach(function (x, i) { setTimeout(function () { download(fileURL(x.id, true)); }, i * 400); });
    toast('已创建 ' + items.length + ' 个下载任务，请留意浏览器下载列表', 'ok', 3200);
  } else { download(zipURL(items.map(function (x) { return x.id; }).join(','))); toast('已开始打包下载，请留意浏览器下载列表', 'ok', 3200); }
}
function opDownload() { doDownload(selItems()); }
/* 删除前检测所选项目是否处于分享中；失败时返回空数组，不影响正常删除 */
async function shareHits(ids) {
  try {
    var c = await api('share/check', { json: { ids: ids } });
    return (c && c.hits) || [];
  } catch (e) { return []; }
}
async function opDelete() {
  var items = selItems(); if (!items.length) return;
  var ids = items.map(function (x) { return x.id; });
  var name = items.length === 1 ? '“' + items[0].n + '”' : '这 ' + items.length + ' 个项目';
  var hits = await shareHits(ids);
  if (!S.ready) return; // 检测期间登录已过期
  var body = el('div', null, el('p', { text: '将永久删除' + name + '（文件夹会连同里面的所有内容一起删除），此操作无法撤销。' }));
  if (hits.length) {
    var names = hits.slice(0, 3).map(function (h) { return '「' + h.title + '」'; }).join('、') + (hits.length > 3 ? ' 等 ' + hits.length + ' 个分享' : '');
    body.appendChild(el('p', { class: 'warn', text: '所选内容正在分享中（' + names + '），删除后对应的分享将一并失效，并同步从“我的分享”中删除记录。' }));
  }
  var ok = await dialog({ title: '确认删除', body: body, ok: '删除', danger: true });
  if (!ok) return;
  try {
    await run('正在删除…', function () { return api('delete', { json: { ids: ids } }); });
    toast(hits.length ? '已删除，对应的分享记录已同步移除' : '已删除', 'ok');
    reload();
  } catch (e) {}
}
