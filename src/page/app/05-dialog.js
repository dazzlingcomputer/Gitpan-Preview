/* ================= 弹窗 ================= */
function openMask(cls) {
  var m = el('div', { class: 'mask ' + (cls || '') });
  document.body.appendChild(m);
  MASKS.push(m);
  requestAnimationFrame(function () { requestAnimationFrame(function () { m.classList.add('show'); }); });
  m.close = function () {
    var i = MASKS.indexOf(m); if (i >= 0) MASKS.splice(i, 1);
    m.classList.remove('show'); setTimeout(function () { m.remove(); }, 300);
    if (m.onclose) m.onclose();
  };
  return m;
}
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') {
    if (UI.sortWrap && UI.sortWrap.classList.contains('open')) { closeSort(); e.preventDefault(); return; }
    var m = MASKS[MASKS.length - 1];
    if (m) { m.esc ? m.esc() : m.close(); e.preventDefault(); }
  }
});
function dialog(o) {
  return new Promise(function (resolve) {
    var m = openMask();
    var okb = el('button', { class: 'btn ' + (o.danger ? 'danger' : 'pri'), text: o.ok || '确定' });
    var cb = el('button', { class: 'btn', text: '取消' });
    var dl = el('div', { class: 'dlg' + (o.wide ? ' wide' : '') }, el('div', { class: 'dh', text: o.title }), el('div', { class: 'db' }, o.body), el('div', { class: 'df' }, o.single ? [okb] : [cb, okb]));
    m.appendChild(dl);
    var fin = false, busy = false;
    function done(v) { if (fin) return; fin = true; m.close(); resolve(v); }
    m.esc = function () { done(null); };
    m.addEventListener('mousedown', function (e) { if (e.target === m) done(null); });
    cb.onclick = function () { done(null); };
    okb.onclick = async function () {
      if (busy) return;
      if (o.check) {
        busy = true;
        var v;
        try { v = await o.check(); } finally { busy = false; }
        if (v === false || v == null) return;
        done(v);
      } else done(true);
    };
    if (o.focus) {
      o.focus.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); okb.click(); } });
      setTimeout(function () { o.focus.focus(); if (o.sel) o.focus.setSelectionRange(o.sel[0], o.sel[1]); else if (o.focus.select) o.focus.select(); }, 80);
    }
  });
}
function askText(title, val, ok, isFile) {
  var inp = el('input', { class: 'inp', type: 'text', maxlength: '255', autocomplete: 'off', spellcheck: 'false' });
  inp.value = val || '';
  var dot = val ? val.lastIndexOf('.') : -1;
  return dialog({
    title: title, body: inp, ok: ok, focus: inp, sel: (isFile && dot > 0) ? [0, dot] : null,
    check: function () {
      var v = inp.value.trim();
      if (!v) { inp.focus(); return false; }
      if (/[\/\\]/.test(v)) { toast('名称不能包含 / 或 \\', 'err'); return false; }
      return v;
    }
  });
}
function confirmBox(title, text, ok, danger) { return dialog({ title: title, body: el('p', { text: text }), ok: ok, danger: danger }); }
async function pickFolder(title, okText, exclude) {
  var cur = { dir: 'root', path: [] };
  var crumbs = el('div', { class: 'pcrumb' }), list = el('div', { class: 'plist' });
  var box = el('div', { class: 'pick' }, crumbs, list);
  function draw(items) {
    crumbs.innerHTML = '';
    var all = [{ id: 'root', n: '全部文件' }].concat(cur.path);
    all.forEach(function (p, i) {
      var last = i === all.length - 1;
      crumbs.appendChild(el('a', { class: last ? 'cur' : '', text: p.n, onclick: last ? null : function () { nav(p.id); } }));
      if (!last) crumbs.appendChild(icon('chev'));
    });
    list.innerHTML = '';
    var dirs = items.filter(function (x) { return x.t === 'd' && !exclude.has(x.id); });
    if (!dirs.length) list.appendChild(el('div', { class: 'pe', text: '没有子文件夹' }));
    dirs.forEach(function (d, i) {
      list.appendChild(el('div', { class: 'pi', style: 'animation-delay:' + Math.min(i, 10) * 20 + 'ms', onclick: function () { nav(d.id); } }, el('span', { class: 'fi t-dir' }, icon('folder')), el('span', { class: 'n', text: d.n })));
    });
  }
  async function nav(id) {
    try { var d = await api('list?dir=' + id); cur.dir = d.dir.id; cur.path = d.path; draw(d.items); } catch (e) { toast(e.message, 'err'); }
  }
  var p = dialog({ title: title, body: box, ok: okText, wide: true, check: function () { return cur.dir; } });
  nav('root');
  return p;
}
