/* ================= 2.1.0：通用压缩包管理器 ================= */
function arDeviceLimits() {
  var mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent), M = 1048576, G = 1073741824;
  return mobile ? { inner: 300 * M, preview: 150 * M, total: 2 * G, sevenz: 300 * M, stream: 4 * G } : { inner: 1024 * M, preview: 500 * M, total: 2 * G, sevenz: 1024 * M, stream: 10 * G };
}
/** 一个可取消的压缩包任务通道；cancel 会终止 Web Worker（下次调用自动重建） */
function arClient() {
  var w = null, cur = null, seq = 0;
  function stop() { if (w) w.terminate(); w = null; }
  return {
    call: function (msg, onProgress) {
      if (!w) {
        w = new Worker('/gp-archive-worker.js');
        w.onmessage = function (e) {
          var d = e.data;
          if (!cur) return;
          if (d.type === 'progress') { if (cur.progress) cur.progress(d); return; }
          var c = cur; cur = null;
          if (d.type === 'done') c.res(d); else { var er = new Error(d.message); er.code = d.code; stop(); c.rej(er); }
        };
        w.onerror = function (e) { var c = cur; cur = null; stop(); if (c) c.rej(new Error('解码组件出错（可能内存不足）：' + (e.message || ''))); };
      }
      return new Promise(function (res, rej) { cur = { res: res, rej: rej, progress: onProgress }; msg.id = ++seq; w.postMessage(msg); });
    },
    cancel: function () { var c = cur; cur = null; stop(); if (c) { var e = new Error('已取消'); e.code = 'cancel'; c.rej(e); } },
    busy: function () { return !!cur; }
  };
}
function absURL(u) { return new URL(u, location.href).href; }
/** 进度条 + 取消按钮 */
function arProgressBox(onCancel) {
  var bar = el('i'), text = el('span', { class: 'arx-pt' });
  var box = el('div', { class: 'arx-prog', style: 'display:none' }, el('div', { class: 'arx-pl' }, text, el('button', { class: 'btn', type: 'button', text: '取消', onclick: onCancel })), el('div', { class: 'up' }, bar));
  return {
    el: box,
    show: function (t) { box.style.display = ''; text.textContent = t; bar.style.width = '0'; },
    update: function (d) { var p = d.total ? Math.min(100, d.done / d.total * 100) : 0; text.textContent = d.text + ' ' + fmtSize(d.done) + (d.total ? ' / ' + fmtSize(d.total) : ''); bar.style.width = p + '%'; },
    hide: function () { box.style.display = 'none'; }
  };
}
function openArchive(item) {
  var m = openMask('pvm arm'), client = arClient(), urls = [], dead = false;
  var entries = [], cwd = '', query = '', sortBy = 'name', sel = new Set(), password = '', busy = false;
  var limits = arDeviceLimits();
  var list = el('div', { class: 'arx-list' }), crumbs = el('div', { class: 'pcrumb arx-crumbs' }), info = el('div', { class: 'arx-info' });
  var search = el('input', { type: 'search', class: 'inp', placeholder: '搜索包内文件', 'aria-label': '搜索包内文件' });
  search.oninput = function () { query = search.value.trim().toLowerCase(); draw(); };
  var sorter = el('select', { class: 'inp', 'aria-label': '排序' });
  [['name', '按名称'], ['size', '按大小'], ['type', '按类型']].forEach(function (o) { sorter.appendChild(el('option', { value: o[0], text: o[1] })); });
  sorter.onchange = function () { sortBy = sorter.value; draw(); };
  var prog = arProgressBox(function () { client.cancel(); });
  var sub = el('input', { type: 'checkbox' }); sub.checked = true;
  var bX = el('button', { class: 'btn pri', type: 'button', text: '解压全部', onclick: function () { extractToDrive(null); } });
  var bS = el('button', { class: 'btn', type: 'button', text: '解压所选', onclick: function () { extractToDrive(selectedFiles()); } });
  var bD = el('button', { class: 'btn', type: 'button', text: '下载所选', onclick: function () { downloadFiles(selectedFiles()); } });
  var foot = el('div', { class: 'arx-foot' }, S.share ? null : el('label', { class: 'chk' }, sub, el('span', { text: '解压到同名子文件夹' })), el('div', { class: 'arx-btns' }, bD, S.share ? null : bS, S.share ? null : bX));
  var pv = el('div', { class: 'pv arx' },
    el('div', { class: 'pvh' }, el('div', { class: 'pvt' }, item.n, el('small', { text: fmtSize(item.s) })),
      el('button', { class: 'ib', title: '下载', 'aria-label': '下载', onclick: function () { download(fileURL(item.id, true)); } }, icon('download')),
      el('button', { class: 'ib', title: '关闭', 'aria-label': '关闭', onclick: function () { m.close(); } }, icon('x'))),
    el('div', { class: 'arx-tools' }, search, sorter), crumbs, info, list, prog.el, foot);
  m.appendChild(pv);
  m.esc = function () { m.close(); };
  m.onclose = function () { dead = true; client.cancel(); urls.forEach(function (u) { URL.revokeObjectURL(u); }); Object.keys(VFILE).forEach(function (k) { if (k.indexOf('v:' + item.id + ':') === 0) delete VFILE[k]; }); };
  function base(q) { return Object.assign(q, { url: absURL(fileURL(item.id, true)), size: item.s, name: item.n, password: password, limits: limits, api: '/api/' }); }
  function setBusy(b) { busy = b; [bX, bS, bD].forEach(function (x) { x.disabled = b; }); if (!b) { prog.hide(); paintSel(); } }
  function selectedFiles() {
    var out = [];
    entries.forEach(function (e) {
      if (e.dir || e.link || e.path == null) return;
      for (var p of sel) if (e.path === p || e.path.indexOf(p + '/') === 0) { out.push(e); return; }
    });
    return out;
  }
  function paintSel() { var n = sel.size; bS.disabled = bD.disabled = busy || !n; bX.disabled = busy || !entries.length; }
  /* 当前目录下的项目（目录由路径推导，很多压缩包不含目录项） */
  function view() {
    if (query) return entries.filter(function (e) { return e.path != null && !e.dir && e.path.toLowerCase().indexOf(query) >= 0; }).map(function (e) { return { name: e.path, path: e.path, dir: false, e: e, size: e.size }; });
    var map = new Map(), pre = cwd ? cwd + '/' : '';
    entries.forEach(function (e) {
      if (e.path == null || e.path.indexOf(pre) !== 0) return;
      var rest = e.path.slice(pre.length); if (!rest) return;
      var i = rest.indexOf('/'), name = i < 0 ? rest : rest.slice(0, i), isDir = i >= 0 || e.dir;
      var cur = map.get(name);
      if (!cur) map.set(name, cur = { name: name, path: pre + name, dir: isDir, size: 0, e: null });
      if (isDir) { cur.dir = true; if (!e.dir) cur.size += e.size; } else { cur.e = e; cur.size = e.size; }
    });
    return Array.from(map.values());
  }
  function draw() {
    crumbs.innerHTML = '';
    var parts = cwd ? cwd.split('/') : [];
    crumbs.appendChild(el('a', { text: '根目录', onclick: function () { cwd = ''; draw(); } }));
    parts.forEach(function (p, i) { crumbs.appendChild(icon('chev')); crumbs.appendChild(el('a', { text: p, onclick: function () { cwd = parts.slice(0, i + 1).join('/'); draw(); } })); });
    list.innerHTML = '';
    var rows = view().sort(function (a, b) {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;
      if (sortBy === 'size') return b.size - a.size;
      if (sortBy === 'type') { var c = ftype(a.name).localeCompare(ftype(b.name)); if (c) return c; }
      return a.name.localeCompare(b.name, 'zh');
    });
    var shown = rows.slice(0, 2000);
    shown.forEach(function (r) {
      var typ = r.dir ? 'dir' : ftype(r.name);
      var cb = el('input', { type: 'checkbox', 'aria-label': '选择 ' + r.name });
      cb.checked = sel.has(r.path);
      cb.onclick = function (ev) { ev.stopPropagation(); };
      cb.onchange = function () { if (cb.checked) sel.add(r.path); else sel.delete(r.path); paintSel(); };
      var link = r.e && r.e.link;
      list.appendChild(el('div', { class: 'arx-row', onclick: function () { if (r.dir) { cwd = r.path; query = search.value = ''; draw(); } else if (!link) preview(r.e); else toast('符号链接不会被解压', 'err'); } },
        cb, el('span', { class: 'fi t-' + typ }, icon(ICO[typ] || 'file')), el('span', { class: 'arx-n', text: r.name, title: r.name }),
        el('span', { class: 'arx-t', text: r.dir ? '文件夹' : (link ? '链接' : (r.e && r.e.enc ? '已加密' : (r.name.indexOf('.') > 0 ? r.name.split('.').pop().toUpperCase() : '文件'))) }),
        el('span', { class: 'arx-s', text: fmtSize(r.size) })));
    });
    if (!rows.length) list.appendChild(el('div', { class: 'empty' }, icon('inbox'), el('div', { text: query ? '没有匹配的文件' : '空' })));
    if (rows.length > shown.length) list.appendChild(el('div', { class: 'arx-info', text: '仅显示前 2000 项，请使用搜索' }));
    var bad = entries.filter(function (e) { return e.path == null || e.link; }).length;
    info.textContent = entries.filter(function (e) { return !e.dir; }).length + ' 个文件 · 解压后 ' + fmtSize(entries.reduce(function (a, e) { return a + (e.dir ? 0 : e.size); }, 0)) + (bad ? ' · ' + bad + ' 个不安全项目（路径穿越 / 链接）已屏蔽' : '');
    paintSel();
  }
  async function askPassword(msg) {
    var inp = el('input', { type: 'password', class: 'inp', style: 'width:100%', autocomplete: 'off', placeholder: '压缩包密码' });
    var v = await dialog({ title: msg, body: inp, ok: '确定', focus: inp, check: function () { return inp.value || false; } });
    return v || null;
  }
  /** 执行任务；遇到密码错误时询问密码后重试 */
  async function withPassword(fn) {
    for (;;) {
      try { return await fn(); } catch (e) {
        if (e.code !== 'password' || dead) throw e;
        var p = await askPassword(e.message);
        if (p == null) { var c = new Error('已取消'); c.code = 'cancel'; throw c; }
        password = p;
      }
    }
  }
  /** 选中了加密项目且还没有密码：开始工作前先询问 */
  async function needPassword(files) {
    if (password || !files.some(function (e) { return e.enc; })) return true;
    var p = await askPassword('请输入压缩包密码');
    if (p == null) return false;
    password = p; return true;
  }
  function report(e) { if (e.code !== 'cancel' && !dead) toast(e.message, 'err', 5000); }
  async function load() {
    setBusy(true); prog.show('正在读取压缩包目录…');
    try {
      var r = await withPassword(function () { return client.call(base({ op: 'list' }), prog.update); });
      if (dead) return;
      entries = r.entries; setBusy(false); draw();
    } catch (e) {
      if (dead) return;
      setBusy(false); list.innerHTML = ''; list.appendChild(el('div', { class: 'empty' }, icon('alert'), el('div', { text: e.message })));
    }
  }
  async function blobsOf(files) {
    return withPassword(function () { return client.call(base({ op: 'blobs', paths: files.map(function (e) { return e.raw; }) }), prog.update); });
  }
  async function preview(e) {
    if (busy) return;
    var name = e.path.split('/').pop(), typ = ftype(name);
    if (!await needPassword([e])) return;
    setBusy(true); prog.show('正在提取 ' + name + '…');
    try {
      var r = await blobsOf([e]);
      var blob = r.files[0].blob;
      var mime = { img: /\.svg$/i.test(name) ? 'image/svg+xml' : '', pdf: 'application/pdf' }[typ] || '';
      var u = URL.createObjectURL(mime ? new Blob([blob], { type: mime }) : blob); urls.push(u);
      setBusy(false);
      if (!PREV[typ]) { saveBlob(u, name); return; }
      var vid = 'v:' + item.id + ':' + urls.length;
      VFILE[vid] = u;
      openPreview({ id: vid, n: name, t: 'f', s: blob.size, m: e.m, virt: true });
    } catch (err) { setBusy(false); report(err); }
  }
  function saveBlob(u, name) { var a = el('a', { href: u, download: name }); document.body.appendChild(a); a.click(); a.remove(); }
  async function downloadFiles(files) {
    if (!files.length || busy) return;
    if (files.length > 20) { toast('一次最多直接下载 20 个文件，更多请使用“解压所选”', 'err'); return; }
    if (!await needPassword(files)) return;
    setBusy(true); prog.show('正在提取…');
    try {
      var r = await blobsOf(files);
      r.files.forEach(function (f, i) {
        var u = URL.createObjectURL(f.blob); urls.push(u);
        var e = files.filter(function (x) { return x.raw === f.raw; })[0];
        setTimeout(function () { saveBlob(u, e.path.split('/').pop()); }, i * 300);
      });
    } catch (err) { report(err); }
    setBusy(false);
  }
  async function extractToDrive(files) {
    if (busy) return;
    var all = !files;
    files = files || entries.filter(function (e) { return !e.dir && !e.link; });
    var unsafe = entries.filter(function (e) { return e.path == null; });
    if (all && unsafe.length) { toast('压缩包包含不安全路径，已拒绝“解压全部”；可手动勾选安全的文件解压', 'err', 5000); return; }
    var to = await pickFolder('解压到（' + files.length + ' 个文件）', '解压到此处', new Set());
    if (!to || dead) return;
    var stem = item.n.replace(/(\.tar)?\.[^.]+$/i, '') || '解压';
    var top = sub.checked ? [stem] : [];
    var parts = function (p) { return top.concat(p.split('/')).map(function (s) { return s.trim() || '_'; }); };
    var dirs = all ? entries.filter(function (e) { return e.dir && e.path != null; }) : [];
    try {
      var mode = 'rename';
      var check = files.map(function (e) { var p = parts(e.path); return { rel: p.slice(0, -1), name: p[p.length - 1] }; });
      var names = [];
      for (var at = 0; at < check.length; at += 5000) names = names.concat((await api('conflicts', { json: { kind: 'upload', parent: to, files: check.slice(at, at + 5000) } })).names);
      if (names.length) { mode = await conflictDialog(names); if (!mode) return; }
      if (mode === 'skip') {
        var have = new Set(names);
        files = files.filter(function (e) { return !have.has(parts(e.path).join('/')); });
      }
      if (!files.length && !dirs.length) { toast('没有需要解压的文件', 'ok'); return; }
      if (!await needPassword(files)) return;
      setBusy(true); prog.show('正在解压…');
      var out = [];
      if (files.length) {
        var r = await withPassword(function () { return client.call(base({ op: 'upload', paths: files.map(function (e) { return e.raw; }), names: {} }), prog.update); });
        out = r.files;
      }
      var items = dirs.map(function (d) { return { dir: true, parent: to, rel: parts(d.path) }; }).concat(out.map(function (f) {
        var p = parts(f.path);
        return { id: f.id, parent: to, rel: p.slice(0, -1), name: p[p.length - 1], size: f.size, shas: f.shas, conflict: mode };
      }));
      prog.show('正在写入索引…');
      for (var k = 0; k < items.length; k += 2000) await finishSerial(function () { return api('upload/finish-batch', { json: { items: items.slice(k, k + 2000) } }); });
      toast('已解压 ' + out.length + ' 个文件', 'ok'); reload();
    } catch (err) { report(err); }
    setBusy(false);
  }
  load();
}
