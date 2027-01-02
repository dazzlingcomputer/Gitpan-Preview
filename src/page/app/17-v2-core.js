/* ================= 2.0.0：图标 / 主题色 / 下拉框 / Logo 菜单 / 排序筛选 ================= */
/* ---- 全新图标：圆角线条 + 浅色填充的双色风格（Logo 的 branch 图标保持不变） ---- */
function soft(d) { return '<path d="' + d + '" fill="currentColor" stroke="none" opacity=".18"/>'; }
function line(d) { return '<path d="' + d + '"/>'; }
function duo(a, b) { return soft(a) + line(a) + (b ? line(b) : ''); }
var FOLDER_D = 'M3 7.5A2.5 2.5 0 0 1 5.5 5h3.2c.8 0 1.5.4 2 1l.8 1h7A2.5 2.5 0 0 1 21 9.500v7a2.500 2.500 0 0 1-2.500 2.500h-13A2.500 2.500 0 0 1 3 16.500z';
var DOC_D = 'M7 3h7l5 5v10.500a2.500 2.500 0 0 1-2.500 2.500h-9.500A2.500 2.500 0 0 1 4.500 18.500v-13A2.500 2.500 0 0 1 7 3z';
var CIRC = function (x, y, r) { return 'M' + (x - r) + ' ' + y + 'a' + r + ' ' + r + ' 0 1 0 ' + 2 * r + ' 0a' + r + ' ' + r + ' 0 1 0 ' + -2 * r + ' 0z'; };
var RECT = 'M6.500 3.500h11a3 3 0 0 1 3 3v11a3 3 0 0 1-3 3h-11a3 3 0 0 1-3-3v-11a3 3 0 0 1 3-3z';
Object.assign(IC, {
  upload: soft('M4 15h16v2.500a2.500 2.500 0 0 1-2.500 2.500h-11A2.500 2.500 0 0 1 4 17.500z') + line('M12 15V4M7.500 8.500 12 4l4.500 4.500M4 15v2.500A2.500 2.500 0 0 0 6.500 20h11a2.500 2.500 0 0 0 2.500-2.500V15'),
  download: soft('M4 15h16v2.500a2.500 2.500 0 0 1-2.500 2.500h-11A2.500 2.500 0 0 1 4 17.500z') + line('M12 4v11M7.500 10.500 12 15l4.500-4.500M4 15v2.500A2.500 2.500 0 0 0 6.500 20h11a2.500 2.500 0 0 0 2.500-2.500V15'),
  fileup: duo(DOC_D, 'M14 3v5h5M12 17.500v-6M9.500 14l2.500-2.500 2.500 2.500'),
  folderup: duo(FOLDER_D, 'M12 16v-5M9.800 13 12 10.800l2.200 2.200'),
  folderplus: duo(FOLDER_D, 'M12 10.500v5M9.500 13h5'),
  folder: duo(FOLDER_D),
  edit: duo('M4 20l1-4.500L15.500 5a2.100 2.100 0 0 1 3 0l.5.500a2.100 2.100 0 0 1 0 3L8.500 19z', 'M13.500 7l3.500 3.500'),
  pencil: duo('M4 20l1-4.500L15.500 5a2.100 2.100 0 0 1 3 0l.5.500a2.100 2.100 0 0 1 0 3L8.500 19z', 'M13.500 7l3.500 3.500'),
  move: duo(FOLDER_D, 'M9 13h6M12.800 10.800 15 13l-2.200 2.200'),
  copy: soft('M11 8h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z') + line('M11 8h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM5.500 15.500A2 2 0 0 1 4 13.500V6a2 2 0 0 1 2-2h7.500a2 2 0 0 1 2 1.500'),
  share: soft(CIRC(17.5, 5.5, 2.8) + CIRC(6.5, 12, 2.8) + CIRC(17.5, 18.5, 2.8)) + line(CIRC(17.5, 5.5, 2.8) + CIRC(6.5, 12, 2.8) + CIRC(17.5, 18.5, 2.8) + 'M9 10.600l6-3.700M9 13.400l6 3.700'),
  qr: duo('M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4z', 'M14 14h2.500v2.500H14zM20 14v.010M20 17.500V20h-2.500M14 20h.010'),
  link: line('M10 14a4 4 0 0 0 6 .400l3-3a4 4 0 0 0-5.700-5.700l-1.500 1.500M14 10a4 4 0 0 0-6-.400l-3 3a4 4 0 0 0 5.700 5.700l1.500-1.500'),
  trash: duo('M6 7h12l-.8 11.500a2.500 2.500 0 0 1-2.500 2.500H9.300a2.500 2.500 0 0 1-2.500-2.500z', 'M4 7h16M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M10 11v6M14 11v6'),
  restore: line('M4 5v5h5M4.500 10a8 8 0 1 1-.2 4.500M12 8.500V12l2.500 1.500'),
  settings: soft(CIRC(12, 12, 8)) + line('M4 6.500h9M17 6.500h3M4 12h3M11 12h9M4 17.500h11M19 17.500h1') + line(CIRC(15, 6.5, 2) + CIRC(9, 12, 2) + CIRC(17, 17.5, 2)),
  search: duo(CIRC(10.5, 10.5, 6.5), 'M15.500 15.500 20.500 20.500'),
  x: line('M6.500 6.500l11 11M17.500 6.500l-11 11'),
  check: line('M5 12.500l4.500 4.500L19 7.500'),
  chev: line('M9.500 6l6 6-6 6'),
  chevup: line('M6 14.500l6-6 6 6'),
  chevdown: line('M6 9.500l6 6 6-6'),
  home: duo('M4 10.500 12 4l8 6.500V18a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z', 'M9.500 20v-5a2.500 2.500 0 0 1 5 0v5'),
  file: duo(DOC_D, 'M14 3v5h5'),
  filetext: duo(DOC_D, 'M14 3v5h5M8.500 13h7M8.500 16.500h5'),
  image: duo(RECT, CIRC(9, 9, 1.6) + 'M4 17l4.500-4.500 3.500 3.500 3-3 5 5'),
  play: duo('M8 5.800c0-1 1.100-1.600 2-1.100l9 6.200a1.300 1.300 0 0 1 0 2.200l-9 6.200c-.9.500-2-.1-2-1.100z'),
  pause: duo('M7 5h3v14H7zM14 5h3v14h-3z'),
  prev: duo('M18 6.500v11l-9-5.500z', 'M6 6v12'),
  next: duo('M6 6.500v11l9-5.500z', 'M18 6v12'),
  music: soft(CIRC(6.5, 17.5, 3) + CIRC(17, 15.5, 3)) + line(CIRC(6.5, 17.5, 3) + CIRC(17, 15.5, 3) + 'M9.500 17.500V6.500l10.500-2.500v11.500M9.500 10l10.500-2.500'),
  vol: duo('M4 9.500h3L12 5v14l-5-4.500H4z', 'M15.500 9a4 4 0 0 1 0 6M18 6.500a7.500 7.500 0 0 1 0 11'),
  plus: line('M12 5v14M5 12h14'),
  minus: line('M5 12h14'),
  repeat: line('M17 3l3.500 3.500L17 10M3.500 12v-1.500a4 4 0 0 1 4-4h13M7 21l-3.500-3.500L7 14M20.500 12v1.500a4 4 0 0 1-4 4h-13'),
  repeat1: line('M17 3l3.500 3.500L17 10M3.500 12v-1.500a4 4 0 0 1 4-4h13M7 21l-3.500-3.500L7 14M20.500 12v1.500a4 4 0 0 1-4 4h-13M11 10.500l1.500-1v5.500'),
  shuffle: line('M17.500 4l3 3-3 3M17.500 14l3 3-3 3M3.500 17h3c5 0 6-10 11-10h3M3.500 7h3c2.200 0 3.600 1.900 4.800 4.100M13.500 14.500c1 1.500 2.300 2.500 4 2.500h3'),
  noswitch: line('M4 12h11M11.500 8l4 4-4 4M20 5v14'),
  wave: line('M3 12h.500M7 8v8M11 4.500v15M15 8.500v7M19 10.500v3'),
  archive: duo('M4 8h16v10a2.500 2.500 0 0 1-2.500 2.500h-11A2.500 2.500 0 0 1 4 18z', 'M3.500 4h17v4h-17zM10 12h4'),
  code: duo(RECT, 'M9.500 9 6.500 12l3 3M14.500 9l3 3-3 3'),
  sun: duo(CIRC(12, 12, 4), 'M12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M5.300 18.700l1.400-1.400M17.300 6.700l1.400-1.400'),
  moon: duo('M20 14.500A8.500 8.500 0 0 1 9.500 4 8.500 8.500 0 1 0 20 14.500z'),
  logout: duo('M10 4H6.500A2.500 2.500 0 0 0 4 6.500v11A2.500 2.500 0 0 0 6.500 20H10z', 'M15.500 8l4 4-4 4M19.500 12H10'),
  refresh: line('M20 11a8 8 0 0 0-14.500-4.500L4 8.500M4 4v4.500h4.500M4 13a8 8 0 0 0 14.500 4.500L20 15.500M20 20v-4.500h-4.500'),
  alert: duo(CIRC(12, 12, 9), 'M12 7.500V13M12 16.500v.010'),
  rotcw: line('M20 5v5h-5M19.500 10a8 8 0 1 0 .2 4.500'),
  rotccw: line('M4 5v5h5M4.500 10a8 8 0 1 1-.2 4.500'),
  inbox: duo('M3.500 13h5l1.500 2.500h4l1.500-2.500h5V18a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z', 'M3.500 13 6 5.500A2 2 0 0 1 8 4h8a2 2 0 0 1 2 1.500L20.500 13'),
  info: duo(CIRC(12, 12, 9), 'M12 11v6M12 7.500v.010'),
  filter: duo('M4 5h16l-6 7.500V18l-4 2v-7.500z'),
  sort: line('M7 4v16M3.500 16.500 7 20l3.500-3.500M17 20V4M13.500 7.500 17 4l3.500 3.500'),
  sortname: line('M3.500 18 8 6l4.500 12M5 14h6M15 6h5.500L15 18h5.500'),
  sorttime: duo(CIRC(12, 12, 9), 'M12 7v5l3.500 2'),
  sortsize: duo('M4 4h16v4H4z', 'M4 14h12M4 19h7'),
  minimize: line('M4.500 12h15'),
  eye: duo('M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z', CIRC(12, 12, 3)),
  save: duo('M4 6a2 2 0 0 1 2-2h11l3 3v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z', 'M8 4v5h7V4M8 20v-6h8v6'),
  palette: duo('M12 3a9 9 0 1 0 0 18c1.500 0 2-1 1.500-2.200-.6-1.300.2-2.800 2-2.800H18a3 3 0 0 0 3-3c0-5.500-4-10-9-10z', 'M7.500 11v.010M10.500 7.500v.010M15 8v.010'),
  github: line('M15 21v-3.500a3 3 0 0 0-.9-2.300c3-.3 6-1.500 6-6.500a5 5 0 0 0-1.400-3.500 4.700 4.700 0 0 0-.1-3.500s-1.200-.3-3.600 1.400a12.300 12.300 0 0 0-6 0C6.600 1.400 5.400 1.700 5.400 1.700a4.700 4.700 0 0 0-.1 3.500 5 5 0 0 0-1.4 3.500c0 5 3 6.200 6 6.500A3 3 0 0 0 9 17.500V21M9 18.500c-3 1-4-1-5.500-1.500'),
  files: duo(FOLDER_D)
});
ICO.video = 'play';

/* ---- 主题色（全局设置）：纯色 "#rrggbb" 或渐变 "#rrggbb,#rrggbb" ---- */
var DEF_ACCENT = '#3b82f6';
var ACCENTS = [['默认蓝', '#3b82f6'], ['绿意盎然', '#4caf7d'], ['蓝田生玉', '#3498db'], ['橙黄橘绿', '#f5a623'], ['热情似火', '#d64541'], ['粉装玉琢', '#f27f8d'], ['重斤球紫', '#9b59b6'], ['青出于黑', '#336f7a'],
  ['极光', '#06b6d4,#8b5cf6'], ['落日', '#f97316,#ec4899'], ['薄荷海', '#10b981,#3b82f6'], ['星夜', '#4f46e5,#9333ea']];
function accentCss(a) { var p = a.split(','); return p[1] ? 'linear-gradient(135deg,' + p[0] + ',' + p[1] + ')' : p[0]; }
function applyAccent(a) {
  a = a || DEF_ACCENT;
  var st = document.documentElement.style, p = a.split(',');
  S.cfg.accent = a; ls('gp_accent', a);
  if (a === DEF_ACCENT) { ['--acc', '--acc2', '--accbg', '--tint'].forEach(function (k) { st.removeProperty(k); }); return; }
  st.setProperty('--acc', p[0]);
  st.setProperty('--acc2', p[1] || 'color-mix(in srgb,' + p[0] + ' 72%,#fff)');
  st.setProperty('--accbg', accentCss(a));
  st.setProperty('--tint', 'color-mix(in srgb,' + p[0] + ' 11%,transparent)');
}
function accentColors() {
  var p = (S.cfg.accent || DEF_ACCENT).split(',');
  return [p[0], p[1] || p[0]];
}
applyAccent(ls('gp_accent') || DEF_ACCENT);

/* 服务端下发的全局设置 */
function absorbGlobal(c) {
  if (!c) return;
  ['trashDays', 'upFiles', 'upRetry', 'accents', 'accentNames', 'ball', 'playMode', 'remember', 'upMode'].forEach(function (k) { if (c[k] != null) S.cfg[k] = c[k]; });
  if (c.upBench !== undefined) S.cfg.upBench = c.upBench;
  if (c.accent) applyAccent(c.accent);
}

/* ---- 图片拖拽不再触发“上传”提示 ---- */
document.addEventListener('dragstart', function (e) { var t = e.target; if (t && (t.tagName === 'IMG' || t.tagName === 'VIDEO' || t.tagName === 'CANVAS' || (t.closest && t.closest('.pv,.setv,.ball')))) e.preventDefault(); }, true);

/* ---- 统一下拉框：隐藏原生 select，用 Gitpan 风格菜单替代 ---- */
function fancySelect(sel) {
  if (sel._fs) return;
  sel._fs = true;
  var label = el('span'), btn = el('button', { class: 'fsb inp', type: 'button', 'aria-haspopup': 'listbox' }, label, icon('chevdown')), menu = null;
  var desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  function paint() { var o = sel.options[sel.selectedIndex]; label.textContent = o ? o.textContent : ''; btn.disabled = sel.disabled; }
  Object.defineProperty(sel, 'value', { configurable: true, get: function () { return desc.get.call(sel); }, set: function (v) { desc.set.call(sel, v); paint(); } });
  function close() {
    if (!menu) return;
    var m = menu; menu = null; m.classList.remove('show'); btn.classList.remove('open');
    setTimeout(function () { m.remove(); }, 200);
    document.removeEventListener('pointerdown', out, true); window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', close);
  }
  function out(e) { if (menu && !menu.contains(e.target) && !btn.contains(e.target)) close(); }
  function onScroll(e) { if (menu && !menu.contains(e.target)) close(); }
  btn.addEventListener('click', function (e) {
    e.preventDefault(); e.stopPropagation();
    if (menu) { close(); return; }
    menu = el('div', { class: 'fsm', role: 'listbox' });
    Array.prototype.forEach.call(sel.options, function (o) {
      var on = o.value === desc.get.call(sel);
      menu.appendChild(el('button', { class: 'smi' + (on ? ' on' : ''), type: 'button', role: 'option', onclick: function (ev) {
        ev.stopPropagation(); close();
        if (!on) { sel.value = o.value; sel.dispatchEvent(new Event('change')); if (sel.onchange === null) paint(); }
      } }, el('span', { text: o.textContent }), on ? icon('check') : null));
    });
    document.body.appendChild(menu);
    var r = btn.getBoundingClientRect(), w = Math.max(r.width, 190), h = Math.min(menu.scrollHeight + 2, 300);
    var up = r.bottom + h + 10 > innerHeight && r.top > h;
    menu.style.cssText = 'width:' + w + 'px;left:' + Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px;top:' + (up ? r.top - h - 6 : r.bottom + 6) + 'px';
    btn.classList.add('open');
    requestAnimationFrame(function () { if (menu) menu.classList.add('show'); });
    document.addEventListener('pointerdown', out, true); window.addEventListener('scroll', onScroll, true); window.addEventListener('resize', close);
  });
  sel.classList.add('fs-native'); sel.tabIndex = -1;
  sel.parentNode.insertBefore(btn, sel.nextSibling);
  paint();
}
new MutationObserver(function () { Array.prototype.forEach.call(document.querySelectorAll('select:not(.fs-native)'), fancySelect); }).observe(document.body, { childList: true, subtree: true });

/* ---- 左上角网站图标菜单：单击弹出菜单，再次单击收起 ---- */
var brandMenu = null;
function closeBrandMenu() { if (!brandMenu) return; var m = brandMenu; brandMenu = null; m.classList.remove('show'); setTimeout(function () { m.remove(); }, 200); }
async function changeSiteIcon(src) {
  if (!src) return;
  try {
    var blob = await cropIcon(src);
    if (!blob) return;
    var r = await run('正在上传网站图标…', async function () {
      var res = await fetch('/api/logo', { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: blob });
      var d = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(d.error || '上传失败');
      return d;
    });
    S.cfg.logo = r.logo; renderBrand(); toast('网站图标已更新', 'ok');
  } catch (e) { if (e && e.message) toast(e.message, 'err'); }
}
function chooseSiteIcon() {
  var m = openMask();
  var inp = el('input', { type: 'file', accept: 'image/*', hidden: true });
  inp.onchange = function () { var f = inp.files[0]; m.close(); changeSiteIcon(f); };
  function item(ic, text, fn) { return el('button', { class: 'menu-i', type: 'button', onclick: fn }, icon(ic), el('span', { text: text })); }
  m.appendChild(el('div', { class: 'dlg' }, el('div', { class: 'dh', text: '更改网站图标' }), el('div', { class: 'db' },
    item('upload', '本地上传', function () { inp.click(); }),
    item('folder', '从网盘选择', async function () { m.close(); var f = await pickDriveImage(); if (!f) return; try { var r = await fetch(fileURL(f.id)); if (!r.ok) throw new Error('读取失败'); changeSiteIcon(await r.blob()); } catch (e) { toast(e.message, 'err'); } }),
    item('link', '输入图片 URL', async function () { m.close(); changeSiteIcon(await askIconUrl()); }), inp),
    el('div', { class: 'df' }, el('button', { class: 'btn', text: '取消', onclick: function () { m.close(); } }))));
}
async function doLogout() { await fetch('/api/logout', { method: 'POST' }); showLogin(); }
document.addEventListener('click', function (e) {
  if (brandMenu && !brandMenu.contains(e.target) && !(UI.logo && UI.logo.contains(e.target))) closeBrandMenu();
  if (!S.ready || S.share || !UI.logo || !UI.logo.contains(e.target)) return;
  e.stopPropagation(); e.preventDefault();
  if (brandMenu) { closeBrandMenu(); return; }
  var r = UI.logo.getBoundingClientRect();
  brandMenu = el('div', { class: 'fsm brandm', style: 'left:' + Math.max(8, r.left) + 'px;top:' + (r.bottom + 8) + 'px;width:190px' },
    el('button', { class: 'menu-i', type: 'button', onclick: function () { closeBrandMenu(); chooseSiteIcon(); } }, icon('image'), el('span', { text: '更改网站图标' })),
    el('button', { class: 'menu-i', type: 'button', onclick: function () { closeBrandMenu(); doLogout(); } }, icon('logout'), el('span', { text: '退出登录' })));
  document.body.appendChild(brandMenu);
  requestAnimationFrame(function () { if (brandMenu) brandMenu.classList.add('show'); });
}, true);

/* ---- 排序菜单（带图标）与文件类型筛选 ---- */
var FILTER = new Set();
var TYPE_NAMES = { dir: '文件夹', img: '图片', video: '视频', audio: '音频', txt: '文本', code: '代码', pdf: 'PDF', office: '办公文档', zip: '压缩包', file: '其他' };
function typeOf(it) { return it.t === 'd' ? 'dir' : ftype(it.n); }
var baseSorted = sorted;
sorted = function () { var a = baseSorted(); return FILTER.size ? a.filter(function (x) { return FILTER.has(typeOf(x)); }) : a; };
paintSort = function () {
  UI.sortBtn.innerHTML = '';
  UI.sortBtn.appendChild(icon('sort'));
  UI.sortBtn.appendChild(el('span', { text: SORTS[S.sort][2] }));
  UI.sortBtn.appendChild(icon('chevdown', 'sc-chev'));
  UI.sortMenu.innerHTML = '';
  var groups = { name: '按名称', time: '按修改时间', size: '按大小' }, last = '';
  SORTS.forEach(function (s, i) {
    if (s[0] !== last) { last = s[0]; UI.sortMenu.appendChild(el('div', { class: 'smg', text: groups[last] })); }
    UI.sortMenu.appendChild(el('button', {
      class: 'smi' + (i === S.sort ? ' on' : ''), type: 'button', role: 'option', 'aria-selected': i === S.sort ? 'true' : 'false',
      onclick: function (e) { e.stopPropagation(); S.sort = i; ls('gp_sort', i); closeSort(); renderList(true); }
    }, el('span', { class: 'smic' }, icon('sort' + s[0])), el('span', { class: 'smt', text: s[3] }), i === S.sort ? icon('check') : null));
  });
  paintFilter();
};
function paintFilter() {
  if (!UI.filterMenu) return;
  var count = {};
  S.items.forEach(function (x) { var t = typeOf(x); count[t] = (count[t] || 0) + 1; });
  UI.filterBtn.classList.toggle('on', FILTER.size > 0);
  UI.filterMenu.innerHTML = '';
  UI.filterMenu.appendChild(el('div', { class: 'smg', text: '按文件类型筛选' }));
  var keys = Object.keys(TYPE_NAMES).filter(function (k) { return count[k] || FILTER.has(k); });
  if (!keys.length) UI.filterMenu.appendChild(el('div', { class: 'smg', text: '当前没有文件' }));
  keys.forEach(function (k) {
    var on = FILTER.has(k);
    UI.filterMenu.appendChild(el('button', { class: 'smi' + (on ? ' on' : ''), type: 'button', role: 'menuitemcheckbox', 'aria-checked': on ? 'true' : 'false', onclick: function (e) {
      e.stopPropagation();
      if (FILTER.has(k)) FILTER.delete(k); else FILTER.add(k);
      S.sel.clear(); renderList(false); syncSel();
    } }, el('span', { class: 'fck' }, on ? icon('check') : null), el('span', { class: 'smic t-' + k }, icon(ICO[k])), el('span', { class: 'smt', text: TYPE_NAMES[k] }), el('small', { text: String(count[k] || 0) })));
  });
  if (FILTER.size) UI.filterMenu.appendChild(el('button', { class: 'smi', type: 'button', onclick: function (e) { e.stopPropagation(); FILTER.clear(); renderList(false); syncSel(); } }, el('span', { class: 'smic' }, icon('x')), el('span', { class: 'smt', text: '清除筛选' })));
}
var baseBuildCard = buildCard;
buildCard = function () {
  var card = baseBuildCard();
  FILTER.clear();
  UI.filterBtn = el('button', { class: 'sortb filterb', type: 'button', title: '筛选', 'aria-label': '筛选', onclick: function (e) { e.stopPropagation(); closeSort(); UI.filterWrap.classList.toggle('open'); } }, icon('filter'));
  UI.filterMenu = el('div', { class: 'smenu' });
  UI.filterWrap = el('div', { class: 'sortw' }, UI.filterBtn, UI.filterMenu);
  var tb = card.querySelector('.tb');
  tb.appendChild(el('div', { class: 'tbr' }, UI.sortWrap, UI.filterWrap));
  UI.sortBtn.addEventListener('click', function () { UI.filterWrap.classList.remove('open'); });
  return card;
};
document.addEventListener('click', function (e) { if (UI.filterWrap && !UI.filterWrap.contains(e.target)) UI.filterWrap.classList.remove('open'); });
