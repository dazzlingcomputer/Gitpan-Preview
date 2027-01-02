/* ================= 2.0.0：胶囊导航 / 回收站 / 重名处理 ================= */
var TABS = [['files', '文件', 'folder'], ['shares', '我的分享', 'share'], ['trash', '回收站', 'trash'], ['settings', '设置', 'settings']];
var NAV = { cur: 0, el: null };
/* 文件列表与“我的分享 / 回收站 / 设置”是并列关系：进入子页面时整个文件列表界面从 DOM 中销毁，返回时重新渲染。
 * 子页面放在普通文档流里，整个页面只有浏览器自己的一条滚动条。 */
var FV = { parked: false, el: null, y: 0, tm: 0 };
function filesLeave(dir) {
  var main = document.getElementById('main');
  if (!main || FV.parked) return;
  FV.parked = true; FV.el = main; FV.y = window.pageYOffset;
  if (UI.sortWrap) UI.sortWrap.classList.remove('open');
  if (UI.filterWrap) UI.filterWrap.classList.remove('open');
  main.style.top = -FV.y + 'px';
  main.style.setProperty('--to', (-dir * 28) + '%');
  main.classList.remove('back'); main.classList.add('leaving');
  clearTimeout(FV.tm);
  FV.tm = setTimeout(function () {
    if (!FV.parked) return;
    main.remove(); main.classList.remove('leaving'); main.style.top = '';
    if (UI.rows) UI.rows.innerHTML = '';
    S.rows = {};
    if (NAV.cur !== 2) thumbWatch([]);
  }, 380);
}
function filesReturn() {
  if (!FV.parked) return;
  FV.parked = false; clearTimeout(FV.tm);
  var main = FV.el, app = document.getElementById('app');
  if (!main || !app || !S.ready) return;
  main.classList.remove('leaving'); main.style.top = ''; main.classList.add('back');
  app.insertBefore(main, app.firstChild);
  renderAll(false);
  window.scrollTo(0, FV.y);
  if (S.mode === 'dir') refreshList().catch(function () {});
}
var baseRenderList = renderList;
renderList = function (anim) { if (FV.parked && !S.share) return; baseRenderList(anim); };
/** 子页面离场：固定在当前视觉位置后滑出，避免影响正在进入的页面布局 */
function pageLeave(v, dir) {
  if (v._leaving) return;
  v._leaving = true;
  v.style.top = -window.pageYOffset + 'px';
  v.style.setProperty('--from', (-dir * 100) + '%');
  v.classList.add('leaving'); v.classList.remove('show');
  setTimeout(function () { v.remove(); }, 450);
}
function buildCapsule() {
  var ind = el('i', { class: 'cap-ind' });
  var bar = el('nav', { class: 'capsule', 'aria-label': '主导航' }, ind);
  TABS.forEach(function (t, i) {
    bar.appendChild(el('button', { class: 'cap-b', type: 'button', 'data-tab': t[0], onclick: function (e) {
      var b = e.currentTarget; b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
      bar.classList.remove('squish'); void bar.offsetWidth; bar.classList.add('squish');
      switchTab(i);
    } }, icon(t[2]), el('span', { text: t[1] })));
  });
  NAV.el = bar; NAV.cur = 0; FV.parked = false; paintCapsule();
  return bar;
}
function paintCapsule() {
  if (!NAV.el) return;
  NAV.el.style.setProperty('--i', NAV.cur);
  Array.prototype.forEach.call(NAV.el.querySelectorAll('.cap-b'), function (b, i) { b.classList.toggle('on', i === NAV.cur); });
  document.body.classList.toggle('subview', NAV.cur > 0);
}
function switchTab(i) {
  if (i === NAV.cur) return;
  var prevTab = NAV.cur, dir = i > prevTab ? 1 : -1;
  var olds = Array.prototype.slice.call(document.querySelectorAll('.setv:not(.leaving)'));
  NAV.cur = i; paintCapsule();
  olds.forEach(function (v) {
    var j = MASKS.indexOf(v._ent); if (j >= 0) MASKS.splice(j, 1);
    pageLeave(v, i === 0 ? -1 : dir);
  });
  if (prevTab === 2) thumbWatch([]);
  if (i === 0) { filesReturn(); window.scrollTo(0, FV.y); return; }
  filesLeave(dir);
  window.scrollTo(0, 0);
  var n = MASKS.length, name = TABS[i][0];
  if (name === 'settings') openSettings(); else if (name === 'shares') openShares(); else openTrash();
  var all = document.querySelectorAll('.setv:not(.leaving)'), v = all[all.length - 1];
  v._ent = MASKS[n];
  v.style.setProperty('--from', (dir * 100) + '%');
}
function tabIndex(name) { for (var i = 0; i < TABS.length; i++) if (TABS[i][0] === name) return i; return 0; }
/* 页面自身的“返回”按钮 / Esc 关闭后同步胶囊状态 */
function navSync() { setTimeout(function () { if (!document.querySelector('.setv:not(.leaving)')) { NAV.cur = 0; paintCapsule(); filesReturn(); } }, 0); }

/* ---- 重名文件处理对话框 ---- */
function conflictDialog(names) {
  return new Promise(function (resolve) {
    var m = openMask(), done = false;
    function fin(v) { if (done) return; done = true; m.close(); resolve(v); }
    function b(text, v, cls) { return el('button', { class: 'btn ' + (cls || ''), type: 'button', 'data-mode': v || 'cancel', text: text, onclick: function () { fin(v); } }); }
    m.appendChild(el('div', { class: 'dlg wide' }, el('div', { class: 'dh', text: '发现重名文件' }),
      el('div', { class: 'db' }, el('p', { text: '目标位置存在 ' + names.length + ' 个重名文件：' }),
        el('div', { class: 'cflist' }, names.map(function (n) { return el('div', null, icon('file'), el('span', { text: n })); })),
        el('p', { class: 'warn', text: '注意：选择“全部替换”后，被替换的旧项目（文件夹则包括其中全部内容）会直接永久删除，不会进入回收站，无法恢复。' })),
      el('div', { class: 'df cfbtns' }, b('自动重命名', 'rename', 'pri'), b('跳过', 'skip'), b('全部替换', 'replace'), b('取消', null))));
    m.esc = function () { fin(null); };
  });
}
/** 返回 'rename' | 'replace' | 'skip'；null = 用户取消 */
async function checkConflicts(payload) {
  var r = await api('conflicts', { json: payload });
  if (!r.names.length) return 'rename';
  return conflictDialog(r.names);
}

/* ---- 删除：默认进入回收站 ---- */
opDelete = async function () {
  var items = selItems(); if (!items.length) return;
  var ids = items.map(function (x) { return x.id; });
  var name = items.length === 1 ? '“' + items[0].n + '”' : '这 ' + items.length + ' 个项目';
  var hits = await shareHits(ids);
  if (!S.ready) return;
  var days = S.cfg.trashDays == null ? 30 : S.cfg.trashDays;
  var body = el('div', null, el('p', { text: days ? '将把' + name + '移入回收站' + (days < 0 ? '并永久保留，不会自动删除。' : '，' + days + ' 天后自动永久删除。') : '将永久删除' + name + '（文件夹会连同里面的所有内容一起删除），此操作无法撤销。' }));
  if (hits.length) {
    var names = hits.slice(0, 3).map(function (h) { return '「' + h.title + '」'; }).join('、') + (hits.length > 3 ? ' 等 ' + hits.length + ' 个分享' : '');
    body.appendChild(el('p', { class: 'warn', text: '所选内容正在分享中（' + names + '），删除后对应的分享将一并失效，并同步从“我的分享”中删除记录。' }));
  }
  var ok = await dialog({ title: '确认删除', body: body, ok: days ? '移入回收站' : '删除', danger: true });
  if (!ok) return;
  try {
    var r = await run('正在删除…', function () { return api('delete', { json: { ids: ids } }); });
    toast((r.trashed ? '已移入回收站' : '已删除') + (hits.length ? '，对应的分享记录已同步移除' : ''), 'ok');
    reload();
  } catch (e) {}
};

/* ---- 回收站页面 ---- */
var TR_SORTS = [['name', 1, '名称 ↑', '名称（A → Z）', '按名称'], ['name', -1, '名称 ↓', '名称（Z → A）', '按名称'], ['time', -1, '时间 ↓', '删除时间（新 → 旧）', '按删除时间'], ['time', 1, '时间 ↑', '删除时间（旧 → 新）', '按删除时间'], ['size', -1, '大小 ↓', '大小（大 → 小）', '按大小'], ['size', 1, '大小 ↑', '大小（小 → 大）', '按大小']];
function openTrash() {
  var pg = openPage('回收站');
  var holder = el('div', { class: 'trv' }), sel = new Set(), items = [], filter = new Set();
  var sort = parseInt(ls('gp_trsort') || '2', 10); if (!TR_SORTS[sort]) sort = 2;
  var allRes = el('button', { class: 'btn sm', type: 'button', onclick: function () { restore({ all: true }); } }, icon('restore'), '全部还原');
  var allDel = el('button', { class: 'btn sm danger', type: 'button', onclick: function () { purge({ all: true }, items.length); } }, icon('trash'), '全部删除');
  var topActs = el('div', { class: 'tr-top' }, allRes, allDel);
  allRes.disabled = allDel.disabled = true;
  pg.box.querySelector('.sh').appendChild(topActs);
  pg.box.appendChild(holder);
  holder.appendChild(el('div', { class: 'skel' }, el('i'), el('i'), el('i')));
  async function refresh() {
    try { var d = await api('trash/list'); items = d.items; sel.clear(); S.cfg.trashDays = d.days; draw(true); }
    catch (e) { holder.innerHTML = ''; holder.appendChild(el('div', { class: 'sc' }, el('div', { class: 'empty' }, icon('alert'), el('div', { text: '加载失败：' + e.message })))); }
  }
  async function restore(q) {
    try {
      var mode = await checkConflicts(Object.assign({ kind: 'restore' }, q));
      if (!mode) return;
      var r = await run('正在还原…', function () { return api('trash/restore', { json: Object.assign({ conflict: mode }, q) }); });
      toast('已还原 ' + r.restored + ' 项' + (r.skipped ? '，跳过 ' + r.skipped + ' 项' : ''), 'ok');
      refresh();
    } catch (e) { toast(e.message, 'err'); }
  }
  async function purge(q, n) {
    if (!await confirmBox('永久删除', '将永久删除 ' + n + ' 个项目，此操作无法撤销。', '永久删除', true)) return;
    try { await run('正在删除…', function () { return api('trash/purge', { json: q }); }); toast('已永久删除', 'ok'); refresh(); } catch (e) {}
  }
  function typeKey(x) { return x.t === 'd' ? 'dir' : ftype(x.n); }
  function visible() {
    var s = TR_SORTS[sort], k = s[0], d = s[1];
    return items.filter(function (x) { return !filter.size || filter.has(typeKey(x)); }).sort(function (a, b) {
      if (a.t !== b.t) return a.t === 'd' ? -1 : 1;
      var r = k === 'size' ? a.s - b.s : (k === 'time' ? a.at - b.at : 0);
      if (!r) r = a.n.localeCompare(b.n, 'zh', { numeric: true, sensitivity: 'base' });
      return r * d;
    });
  }
  var openMenu = '';
  function onDoc(e) {
    if (!holder.isConnected) { document.removeEventListener('click', onDoc); return; }
    if (!(e.target.closest && e.target.closest('.trv .sortw'))) { openMenu = ''; Array.prototype.forEach.call(holder.querySelectorAll('.sortw'), function (w) { w.classList.remove('open'); }); }
  }
  document.addEventListener('click', onDoc);
  function menuWrap(name, btn, menu) {
    var w = el('div', { class: 'sortw' + (openMenu === name ? ' open' : '') }, btn, menu);
    btn.onclick = function (e) {
      e.stopPropagation();
      var on = !w.classList.contains('open');
      Array.prototype.forEach.call(holder.querySelectorAll('.sortw'), function (x) { x.classList.remove('open'); });
      w.classList.toggle('open', on); openMenu = on ? name : '';
    };
    return w;
  }
  function draw(anim) {
    holder.innerHTML = '';
    var tip = S.cfg.trashDays < 0 ? '回收站中的文件永久保留，不会自动删除（可在设置中修改）'
      : (S.cfg.trashDays ? '删除的文件保留 ' + S.cfg.trashDays + ' 天后自动永久删除（可在设置中修改）' : '当前设置为删除时直接永久删除');
    holder.appendChild(el('div', { class: 'trtip', text: tip }));
    allRes.disabled = allDel.disabled = !items.length;
    if (!items.length) { thumbWatch([]); holder.appendChild(el('div', { class: 'sc' }, el('div', { class: 'empty' }, icon('trash'), el('div', { text: '回收站是空的' })))); return; }
    var list = visible();
    var bRes = el('button', { class: 'btn sm', type: 'button', onclick: function () { restore({ ids: Array.from(sel) }); } }, icon('restore'), '还原');
    var bDel = el('button', { class: 'btn sm', type: 'button', onclick: function () { purge({ ids: Array.from(sel) }, sel.size); } }, icon('x'), '永久删除');
    var all = el('input', { type: 'checkbox', 'aria-label': '全选' });
    var cnt = el('div', { class: 'cnt' });
    var rows = [];
    function sync() {
      bRes.disabled = bDel.disabled = !sel.size;
      var n = list.filter(function (x) { return sel.has(x.id); }).length;
      all.checked = list.length > 0 && n === list.length;
      all.classList.toggle('part', n > 0 && n < list.length);
      cnt.innerHTML = '';
      cnt.appendChild(document.createTextNode('共' + list.length + '个项目'));
      if (sel.size) cnt.appendChild(el('small', { text: '已选择 ' + sel.size + ' 项' }));
      rows.forEach(function (r) { r.inp.checked = sel.has(r.id); r.row.classList.toggle('sel', sel.has(r.id)); });
    }
    all.onchange = function () { sel.clear(); if (all.checked) list.forEach(function (x) { sel.add(x.id); }); sync(); };
    var sortBtn = el('button', { class: 'sortb', type: 'button' }, icon('sort'), el('span', { text: TR_SORTS[sort][2] }), icon('chevdown', 'sc-chev'));
    var sortMenu = el('div', { class: 'smenu' }), lastG = '';
    TR_SORTS.forEach(function (s, i) {
      if (s[4] !== lastG) { lastG = s[4]; sortMenu.appendChild(el('div', { class: 'smg', text: s[4] })); }
      sortMenu.appendChild(el('button', { class: 'smi' + (i === sort ? ' on' : ''), type: 'button', onclick: function (e) { e.stopPropagation(); sort = i; ls('gp_trsort', i); openMenu = ''; draw(true); } }, el('span', { class: 'smic' }, icon('sort' + s[0])), el('span', { class: 'smt', text: s[3] }), i === sort ? icon('check') : null));
    });
    var fBtn = el('button', { class: 'sortb filterb' + (filter.size ? ' on' : ''), type: 'button', title: '筛选', 'aria-label': '筛选' }, icon('filter'));
    var fMenu = el('div', { class: 'smenu' }, el('div', { class: 'smg', text: '按文件类型筛选' }));
    var count = {}; items.forEach(function (x) { var k = typeKey(x); count[k] = (count[k] || 0) + 1; });
    Object.keys(TYPE_NAMES).filter(function (k) { return count[k] || filter.has(k); }).forEach(function (k) {
      var on = filter.has(k);
      fMenu.appendChild(el('button', { class: 'smi' + (on ? ' on' : ''), type: 'button', onclick: function (e) { e.stopPropagation(); if (on) filter.delete(k); else filter.add(k); sel.clear(); draw(false); } },
        el('span', { class: 'fck' }, on ? icon('check') : null), el('span', { class: 'smic t-' + k }, icon(ICO[k])), el('span', { class: 'smt', text: TYPE_NAMES[k] }), el('small', { text: String(count[k] || 0) })));
    });
    if (filter.size) fMenu.appendChild(el('button', { class: 'smi', type: 'button', onclick: function (e) { e.stopPropagation(); filter.clear(); draw(false); } }, el('span', { class: 'smic' }, icon('x')), el('span', { class: 'smt', text: '清除筛选' })));
    holder.appendChild(el('div', { class: 'trbar' }, el('label', { class: 'cb' }, all, el('span', { class: 'bx' }, icon('check'))), bRes, bDel));
    var card = el('div', { class: 'sc trc' }, el('div', { class: 'tb trhead' }, cnt, el('div', { class: 'tbr' }, menuWrap('sort', sortBtn, sortMenu), menuWrap('filter', fBtn, fMenu))));
    var thumbs = [];
    if (!list.length) card.appendChild(el('div', { class: 'empty' }, icon('filter'), el('div', { text: '没有符合筛选条件的项目' })));
    list.forEach(function (it, i) {
      var typ = typeKey(it);
      var fi = el('span', { class: 'fi t-' + typ }, icon(ICO[typ]));
      if (it.t === 'f' && it.fid && it.s > 0 && (typ === 'img' || typ === 'video' || typ === 'audio')) thumbs.push({ fi: fi, it: { id: it.fid, n: it.n, s: it.s, t: 'f', m: it.at } });
      var inp = el('input', { type: 'checkbox', 'aria-label': '选择 ' + it.n });
      var row = el('div', { class: 'tri' + (anim ? '' : ' noanim'), style: 'animation-delay:' + Math.min(i, 14) * 22 + 'ms', onclick: function () { if (sel.has(it.id)) sel.delete(it.id); else sel.add(it.id); sync(); } },
        el('label', { class: 'cb', onclick: function (e) { e.preventDefault(); } }, inp, el('span', { class: 'bx' }, icon('check'))),
        fi,
        el('div', { class: 'nt' }, el('div', { class: 'n', text: it.n, title: it.n }),
          el('div', { class: 'trs', text: (it.t === 'd' ? it.count + ' 个文件 · ' : '') + fmtSize(it.s) + ' · 原位置：' + it.from }),
          el('div', { class: 'trs', text: '删除于 ' + fmtTime(it.at) + ' · ' + (it.exp ? '剩余 ' + Math.max(0, Math.ceil((it.exp - Date.now()) / 86400000)) + ' 天' : '永久保留') })));
      rows.push({ id: it.id, inp: inp, row: row });
      card.appendChild(row);
    });
    holder.appendChild(card);
    sync();
    thumbWatch(thumbs);
  }
  refresh();
}
