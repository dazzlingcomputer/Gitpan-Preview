/* ================= 2.1.0：在线压缩 · 右键菜单 ================= */
var CFMT = [
  ['zip', 'ZIP / ZIP64', [[0, '仅存储'], [1, '最快'], [6, '标准'], [9, '最高']], 6],
  ['7z', '7Z', [[1, '最快'], [5, '标准'], [7, '较高']], 5],
  ['tar', 'TAR（不压缩）', null, 0],
  ['tar.gz', 'TAR.GZ', [[1, '最快'], [6, '标准'], [9, '最高']], 6],
  ['tar.bz2', 'TAR.BZ2', [[1, '最快'], [5, '标准'], [9, '最高']], 5],
  ['tar.xz', 'TAR.XZ', [[1, '最快'], [5, '标准'], [7, '较高']], 5]
];
async function opCompress() {
  var items = selItems(); if (!items.length) return;
  var first = items[0], stem = items.length === 1 ? (first.t === 'f' ? first.n.replace(/\.[^.]+$/, '') : first.n) : '打包';
  var name = el('input', { type: 'text', class: 'inp', value: stem, maxlength: '200', 'aria-label': '压缩包名称' });
  var fmt = el('select', { class: 'inp', 'aria-label': '压缩格式' }), level = el('select', { class: 'inp', 'aria-label': '压缩等级' });
  CFMT.forEach(function (f) { fmt.appendChild(el('option', { value: f[0], text: f[1] })); });
  var lvRow = el('label', null, el('span', { text: '压缩等级' }), level);
  var hint = el('small', { class: 'cz-hint' });
  function paintLv() {
    var f = CFMT.filter(function (x) { return x[0] === fmt.value; })[0];
    level.innerHTML = ''; lvRow.style.display = f[2] ? '' : 'none';
    (f[2] || []).forEach(function (l) { level.appendChild(el('option', { value: String(l[0]), text: l[1] + '（' + l[0] + '）' })); });
    level.value = String(f[3]);
    var lim = arDeviceLimits();
    hint.textContent = /^(zip|tar|tar\.gz)$/.test(f[0]) ? '流式压缩，本设备上限 ' + Math.round(lim.stream / 1073741824) + ' GB。' : '需要在内存中压缩，本设备上限约 ' + Math.round((f[0] === '7z' ? lim.sevenz : lim.inner) / 1048576) + ' MB。';
    hint.textContent += '压缩期间请保持页面打开。';
  }
  fmt.onchange = paintLv; paintLv();
  var keep = el('input', { type: 'checkbox' }); keep.checked = true;
  var dest = S.dir;
  var where = el('span', { text: S.path.length ? S.path[S.path.length - 1].n : '全部文件' });
  var pick = el('button', { class: 'btn', type: 'button', text: '更改', onclick: async function () {
    var to = await pickFolder('选择输出位置', '保存到此处', new Set()); if (!to) return;
    dest = to;
    var d = await api('list?dir=' + to); where.textContent = d.path.length ? d.path.map(function (p) { return p.n; }).join(' / ') : '全部文件';
  } });
  var body = el('div', { class: 'cz' }, el('label', null, el('span', { text: '名称' }), name), el('label', null, el('span', { text: '格式' }), fmt), lvRow,
    el('label', { class: 'chk' }, keep, el('span', { text: '保留目录结构' })), el('div', { class: 'cz-dest' }, el('span', { text: '输出位置：' }), where, pick), hint);
  var ok = await dialog({ title: '压缩 ' + items.length + ' 个项目', body: body, ok: '开始压缩', wide: true, check: function () { if (!name.value.trim() || /[\/\\]/.test(name.value)) { toast('名称无效', 'err'); return false; } return true; } });
  if (!ok) return;
  var ext = '.' + fmt.value, out = name.value.trim();
  if (out.toLowerCase().slice(-ext.length) !== ext) out += ext;
  await runCompress({ ids: items.map(function (x) { return x.id; }), name: out, format: fmt.value, level: +level.value || 0, keep: keep.checked, dest: dest });
}
async function runCompress(o) {
  var client = arClient();
  var prog = arProgressBox(function () { client.cancel(); });
  var box = el('div', { class: 'cz-float' }, el('b', { text: o.name }), prog.el);
  try {
    var mode = await checkConflicts({ kind: 'upload', parent: o.dest, files: [{ rel: [], name: o.name }] });
    if (!mode || mode === 'skip') return;
    document.body.appendChild(box);
    prog.show('正在读取文件列表…');
    var tree = await api('tree?ids=' + o.ids.join(','));
    var files = tree.files, dirs = tree.dirs;
    if (!o.keep) {
      var used = new Set();
      files.forEach(function (f) {
        var base = f.path.split('/').pop(), n = base;
        for (var i = 2; used.has(n.toLowerCase()); i++) n = base.replace(/(\.[^.]*)?$/, ' (' + i + ')$1');
        used.add(n.toLowerCase()); f.path = n;
      });
      dirs = [];
    }
    var r = await client.call({ op: 'compress', format: o.format, level: o.level, dirs: dirs, limits: arDeviceLimits(), api: '/api/',
      files: files.map(function (f) { return { path: f.path, size: f.size, m: f.m, url: absURL(fileURL(f.id, true)) }; }) }, prog.update);
    prog.show('正在写入索引…');
    await finishSerial(function () { return api('upload/finish', { json: { id: r.file.id, parent: o.dest, name: o.name, size: r.file.size, shas: r.file.shas, conflict: mode } }); });
    toast('压缩完成：' + o.name + '（' + fmtSize(r.file.size) + '）', 'ok', 4000);
    reload();
  } catch (e) {
    if (e.code === 'cancel') toast('已取消压缩', 'ok'); else toast('压缩失败：' + e.message, 'err', 6000);
  } finally { client.cancel(); box.remove(); }
}
/* ---------- 文件列表右键菜单（手机长按同样触发 contextmenu） ---------- */
function closeRowMenu() { var x = document.querySelector('.ctxm'); if (x) x.remove(); document.removeEventListener('pointerdown', rowMenuOutside, true); }
function rowMenuOutside(e) { if (!e.target.closest || !e.target.closest('.ctxm')) closeRowMenu(); }
function rowMenu(it, x, y) {
  closeRowMenu();
  if (!S.sel.has(it.id)) { S.sel.clear(); S.sel.add(it.id); syncSel(); }
  var n = S.sel.size;
  var box = el('div', { class: 'ctxm', role: 'menu' });
  function add(ic, label, fn) { box.appendChild(el('button', { type: 'button', role: 'menuitem', onclick: function () { closeRowMenu(); fn(); } }, icon(ic), label)); }
  if (n === 1) add(it.t === 'd' ? 'folder' : 'filetext', it.t === 'f' && arIsArchive(it.n) ? '打开 / 解压' : '打开', function () { openItem(it); });
  add('archive', '压缩…', opCompress);
  add('download', '下载', opDownload);
  if (n === 1) add('edit', '重命名', opRename);
  add('move', '移动', opMove);
  add('copy', '复制', opCopy);
  add('share', '分享', opShare);
  add('trash', '删除', opDelete);
  document.body.appendChild(box);
  box.style.left = Math.max(8, Math.min(x, innerWidth - box.offsetWidth - 8)) + 'px';
  box.style.top = Math.max(8, Math.min(y, innerHeight - box.offsetHeight - 8)) + 'px';
  document.addEventListener('pointerdown', rowMenuOutside, true);
}
