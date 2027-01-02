/* ================= 设置 ================= */
function toggleSwitch(on, cb) {
  var b = el('button', { class: 'sw' + (on ? ' on' : ''), type: 'button', role: 'switch', 'aria-checked': on ? 'true' : 'false' });
  b.set = function (v) { b.classList.toggle('on', v); b.setAttribute('aria-checked', v ? 'true' : 'false'); };
  b.onclick = function () { var v = !b.classList.contains('on'); b.set(v); cb(v, b); };
  return b;
}
function putConfig(patch) { return api('config', { method: 'PUT', json: patch }); }
function absorbCfg(c) {
  if (!c) return;
  if (c.title != null) S.cfg.title = c.title;
  if (c.name != null) S.cfg.name = c.name;
  if (c.logo != null) S.cfg.logo = c.logo;
  absorbGlobal(c);
  if (c.split != null) S.cfg.split = c.split;
  if (c.thumbMode != null) S.cfg.thumbMode = c.thumbMode;
}
/* 本设备的偏好项（恢复默认设置时一并清除；不包含播放位置、音量等播放状态） */
var PREF_KEYS = ['gp_threads', 'gp_upfiles', 'gp_upretry', 'gp_pthreads', 'gp_theme', 'gp_thumbconc', 'gp_thumbup', 'gp_autoplay', 'gp_player', 'gp_thumb_noask', 'gp_imgpar', 'gp_thumbs', 'gp_engine', 'gp_snd', 'gp_snd_src', 'gp_ubsize', 'gp_mdmode', 'gp_viz', 'gp_prog', 'gp_playmode'];
function getUpRetry() { var v = S.cfg.upRetry; return typeof v === 'number' ? v : 8; } /* 自动 = 8 次 */
/* 底部浮动提示（非模态）：用于“切换保存位置后是否清理已有缩略图”这类需要用户决定、但不应打断操作的场景 */
function floatPrompt(o) {
  var old = document.querySelector('.fprompt'); if (old) old.remove();
  var box = el('div', { class: 'fprompt', role: 'alertdialog' }, el('div', { class: 'fpt', text: o.text }));
  var acts = el('div', { class: 'fpa' });
  o.actions.forEach(function (a) {
    acts.appendChild(el('button', { class: 'btn' + (a.pri ? ' pri' : '') + (a.danger ? ' danger' : ''), type: 'button', text: a.text, onclick: async function () {
      try { if (a.fn) await a.fn(); } finally { box.classList.remove('show'); setTimeout(function () { box.remove(); }, 250); }
    } }));
  });
  box.appendChild(acts); document.body.appendChild(box);
  requestAnimationFrame(function () { box.classList.add('show'); });
  return box;
}
async function cloudThumbStats() { return api('thumbs/stats'); }
async function clearCloudThumbs() {
  var r = await run('正在清除云端缩略图…', function () { return api('thumbs', { method: 'DELETE' }); });
  toast('已清除云端缩略图', 'ok'); return r;
}
/* 缩略图保存位置切换后的善后：不会未经同意删除任何已有缩略图 */
async function afterThumbModeChange(mode) {
  if (mode === 'local' && ls('gp_thumb_noask') !== '1') {
    var st = null; try { st = await cloudThumbStats(); } catch (e) {}
    if (st && (st.files > 0 || st.packs > 0)) {
      floatPrompt({ text: '当前已切换为仅保存在本地。云盘中可能仍然保留已有缩略图（' + st.files + ' 个文件，约 ' + fmtSize(st.packBytes) + '），是否立即清除？', actions: [
        { text: '清除云端缩略图', danger: true, fn: function () { return clearCloudThumbs().catch(function () {}); } },
        { text: '暂时保留' },
        { text: '不再提示', fn: function () { ls('gp_thumb_noask', '1'); } } ] });
    }
  } else if (mode === 'cloud' && ls('gp_thumb_noask') !== '1') {
    var u = null; try { u = await tUsage(); } catch (e) {}
    if (u && u.count > 0) {
      floatPrompt({ text: '当前已切换为仅保存在云盘。本设备浏览器里仍保留着 ' + u.count + ' 项缩略图缓存，是否清除以释放空间？', actions: [
        { text: '清除本地缓存', danger: true, fn: async function () { await tClear(); thumbReset(); if (S.ready && UI.rows && S.items.length) renderList(false); toast('已清除本地缩略图缓存', 'ok'); } },
        { text: '暂时保留' },
        { text: '不再提示', fn: function () { ls('gp_thumb_noask', '1'); } } ] });
    }
  }
}
/* ---------- 从网盘选择图片（用于网站图标）：可进入文件夹，只列出图片 ---------- */
var ICON_IMG = /\.(png|jpe?g|webp|ico|gif|bmp|avif)$/i;
async function pickDriveImage() {
  var cur = { dir: 'root', path: [] }, chosen = null;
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
    list.innerHTML = ''; chosen = null;
    var dirs = items.filter(function (x) { return x.t === 'd'; }), imgs = items.filter(function (x) { return x.t === 'f' && ICON_IMG.test(x.n); });
    if (!dirs.length && !imgs.length) list.appendChild(el('div', { class: 'pe', text: '这里没有文件夹或图片（支持 PNG / JPEG / WebP / ICO / GIF / BMP / AVIF）' }));
    dirs.forEach(function (d) {
      list.appendChild(el('div', { class: 'pi', onclick: function () { nav(d.id); } }, el('span', { class: 'fi t-dir' }, icon('folder')), el('span', { class: 'pn', text: d.n }), icon('chev')));
    });
    imgs.forEach(function (f) {
      var fi = el('span', { class: 'fi t-img' }, icon('image'));
      var row = el('div', { class: 'pi pimg', role: 'option', onclick: function () {
        Array.prototype.forEach.call(list.children, function (c) { c.classList.remove('sel'); }); row.classList.add('sel'); chosen = f;
      } }, fi, el('span', { class: 'pn', text: f.n }), el('small', { text: fmtSize(f.s) }));
      list.appendChild(row);
      // 缩略图：优先本地缓存；没有就对小图直接加载原图（大图只显示图标，避免为了选图下载很多数据）
      thumbPeek(f).then(function (r) {
        var src = r ? r.url : (f.s <= 1.5 * 1048576 ? fileURL(f.id) : null);
        if (!src) return;
        var im = el('img', { alt: '', draggable: 'false' }); im.onload = function () { fi.innerHTML = ''; fi.classList.add('th'); fi.appendChild(im); }; im.src = src;
      }).catch(function () {});
    });
  }
  async function nav(id) {
    try { var d = await api('list?dir=' + id); cur.dir = d.dir.id; cur.path = d.path; draw(d.items); } catch (e) { toast(e.message, 'err'); }
  }
  var p = dialog({ title: '从网盘选择图片', body: box, ok: '选择', wide: true, check: function () { if (!chosen) { toast('请先点选一张图片', 'err'); return false; } return chosen; } });
  nav('root');
  return p;
}
/* ---------- 从 URL 导入图片：由 Worker 代为下载（带 SSRF 防护），确认后保存进你的 GitHub 仓库，不依赖外部站点 ---------- */
async function askIconUrl() {
  var inp = el('input', { class: 'inp', type: 'url', inputmode: 'url', placeholder: 'https://example.com/logo.png', autocomplete: 'off', spellcheck: 'false' });
  var prev = el('div', { class: 'urlprev' }), msg = el('div', { class: 'hint' }), blob = null, pu = null;
  var go = el('button', { class: 'btn', type: 'button', text: '预览' });
  async function doPreview() {
    var u = inp.value.trim(); blob = null; prev.innerHTML = ''; msg.textContent = ''; msg.classList.remove('err');
    if (!u) { msg.textContent = '请输入图片地址'; msg.classList.add('err'); return false; }
    if (!/^https:\/\//i.test(u)) { msg.textContent = '只支持 HTTPS 图片地址（不支持 http:// 和脚本协议）'; msg.classList.add('err'); return false; }
    try { new URL(u); } catch (e) { msg.textContent = '地址格式不正确'; msg.classList.add('err'); return false; }
    go.disabled = true; msg.textContent = '正在下载…';
    try {
      var res = await fetch('/api/logo/fetch', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: u }) });
      if (!res.ok) { var d = await res.json().catch(function () { return {}; }); throw new Error(d.error || ('下载失败（HTTP ' + res.status + '）')); }
      blob = await res.blob();
      if (pu) URL.revokeObjectURL(pu); pu = URL.createObjectURL(blob);
      var im = el('img', { alt: '预览', src: pu });
      await new Promise(function (ok, bad) { im.onload = ok; im.onerror = function () { bad(new Error('该图片无法显示')); }; });
      prev.appendChild(im); msg.textContent = '预览正常（' + fmtSize(blob.size) + '）。点“下一步”进入裁剪。';
      return true;
    } catch (e) { blob = null; msg.textContent = e.message; msg.classList.add('err'); return false; }
    finally { go.disabled = false; }
  }
  go.onclick = doPreview;
  var body = el('div', null, field('图片地址（HTTPS）', el('div', { class: 'cprow' }, inp, go)), prev, msg,
    el('div', { class: 'hint', text: '图片由服务器下载并检查（只接受 PNG / JPEG / GIF / WebP / ICO / BMP / AVIF，最大 2MB，不会访问内网地址）。确认后会保存到你的 GitHub 仓库，网站图标不会依赖这个外部链接。' }));
  var r = await dialog({ title: '输入图片 URL', body: body, ok: '下一步', wide: true, focus: inp, check: async function () { if (!blob && !(await doPreview())) return false; return blob; } });
  if (pu) URL.revokeObjectURL(pu);
  return r;
}
async function openSettings() {
  var v = el('div', { class: 'setv' });
  document.body.appendChild(v);
  var ent = { esc: close, close: function () {} };
  MASKS.push(ent);
  function close() { var i = MASKS.indexOf(ent); if (i >= 0) MASKS.splice(i, 1); pageLeave(v, -1); navSync(); }
  requestAnimationFrame(function () { requestAnimationFrame(function () { v.classList.add('show'); }); });
  var statEl = el('div', { class: 'kv', text: '加载中…' }), repoEl = el('div', { class: 'kv', text: '…' });
  var i;

  /* ---- 网站标题（只作用于浏览器标签页） ---- */
  var titleInp = el('input', { class: 'inp', maxlength: '60', placeholder: 'Gitpan' }); titleInp.value = S.cfg.title;
  async function saveTitle() {
    var t = titleInp.value.trim() || 'Gitpan';
    try { var r = await run('正在保存…', function () { return putConfig({ title: t }); }); absorbCfg(r); titleInp.value = S.cfg.title; renderBrand(); toast('网站标题已保存', 'ok'); } catch (e) {}
  }
  titleInp.addEventListener('keydown', function (e) { if (e.key === 'Enter') saveTitle(); });
  /* ---- 网盘名称（只作用于页面左上角 Logo 右侧） ---- */
  var nameInp = el('input', { class: 'inp', maxlength: '60', placeholder: 'Gitpan' }); nameInp.value = S.cfg.name;
  async function saveName() {
    var t = nameInp.value.trim() || 'Gitpan';
    try { var r = await run('正在保存…', function () { return putConfig({ name: t }); }); absorbCfg(r); nameInp.value = S.cfg.name; renderBrand(); toast('网盘名称已保存', 'ok'); } catch (e) {}
  }
  nameInp.addEventListener('keydown', function (e) { if (e.key === 'Enter') saveName(); });
  /* ---- 网站图标：三种来源（本地上传 / 从网盘选择 / 输入 URL），统一进入裁剪界面，确认后才设置 ---- */
  var logoBox = el('div'), logoActs = el('div', { class: 'acts wrapacts' });
  async function applyIcon(src) {
    if (!src) return;
    try {
      var blob = await cropIcon(src);
      if (!blob) return; // 取消
      var r = await run('正在上传网站图标…', async function () {
        var res = await fetch('/api/logo', { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: blob });
        var d = await res.json().catch(function () { return {}; });
        if (!res.ok) throw new Error(d.error || '上传失败');
        return d;
      });
      S.cfg.logo = r.logo; paintLogo(); renderBrand(); toast('网站图标已更新', 'ok');
    } catch (e) { if (e && e.message) toast(e.message, 'err'); }
  }
  function paintLogo() {
    var n = logoNode(); logoBox.innerHTML = ''; logoBox.appendChild(n);
    logoActs.innerHTML = '';
    logoActs.appendChild(el('button', { class: 'btn', type: 'button', 'data-act': 'icon-local', onclick: function () { lf.click(); } }, icon('upload'), '本地上传'));
    logoActs.appendChild(el('button', { class: 'btn', type: 'button', 'data-act': 'icon-drive', onclick: async function () { var f = await pickDriveImage(); if (!f) return; try { var blob = await run('正在读取图片…', async function () { var r = await fetch(fileURL(f.id), { credentials: 'same-origin' }); if (!r.ok) throw new Error('读取失败（HTTP ' + r.status + '）'); return r.blob(); }); await applyIcon(blob); } catch (e) { if (e && e.message) toast(e.message, 'err'); } } }, icon('folder'), '从网盘选择'));
    logoActs.appendChild(el('button', { class: 'btn', type: 'button', 'data-act': 'icon-url', onclick: async function () { var b = await askIconUrl(); if (b) await applyIcon(b); } }, icon('link'), '输入 URL'));
    if (S.cfg.logo) logoActs.appendChild(el('button', { class: 'btn', type: 'button', onclick: rmLogo }, '移除'));
  }
  var lf = el('input', { type: 'file', accept: 'image/*', hidden: true });
  lf.onchange = function () { var f = lf.files[0]; lf.value = ''; if (f) applyIcon(f); };
  async function rmLogo() {
    try { await run('正在移除…', function () { return api('logo', { method: 'DELETE' }); }); S.cfg.logo = 0; paintLogo(); renderBrand(); toast('已移除网站图标', 'ok'); } catch (e) {}
  }
  /* ---- 缩略图开关（仅本设备） ---- */
  var thSw = toggleSwitch(S.cfg.thumbs !== false, function (on) {
    ls('gp_thumbs', on ? '1' : '0'); S.cfg.thumbs = on;
    if (S.ready && UI.rows && S.items.length) renderList(false);
    toast(on ? '已开启缩略图' : '已关闭缩略图', 'ok');
  });
  function selectOf(opts, cur, onchange) {
    var sel = el('select', { class: 'inp' });
    opts.forEach(function (o) { sel.appendChild(el('option', { value: String(o[0]), text: o[1] })); });
    sel.value = String(cur); sel.onchange = function () { onchange(sel.value, sel); };
    return sel;
  }
  var auto = ['', '自动（推荐）'];
  function nOpts(from, to, unit) { var a = [auto]; for (var k = from; k <= to; k++) a.push([k, k + ' ' + unit]); return a; }
  /* ---- 上传与并发 ---- */
  var upFilesSel = selectOf([[1, '1 个'], [2, '2 个（默认）'], [3, '3 个']], getUpFiles(), function (v) { saveGlobal({ upFiles: +v }); });
  var modeUp = selectOf([['auto', '自动选择（默认）'], ['rest', 'REST API'], ['smart', 'Git Smart HTTP']], upMode(), function (v) { TR.smartDown = false; saveGlobal({ upMode: v }); });
  var benchRow;
  var benchBtn = el('button', { class: 'btn', type: 'button', 'data-act': 'up-bench', onclick: async function () {
    var ok = await dialog({ title: '测速并验证', body: el('p', { text: '将分别用 REST API 和 Git Smart HTTP 上传约 20MB 随机测试数据（临时对象，不进入文件列表；GitHub 稍后自行回收）。结果决定“自动选择”使用哪个通道。' }), ok: '开始' });
    if (!ok) return;
    var sm = benchRow.querySelector('small'); benchBtn.disabled = true;
    try {
      var r = await runTransportBench(function (t) { sm.textContent = t; });
      sm.textContent = benchText() + (r.probe.ok ? '' : ' Smart HTTP 不可用：' + r.probe.error);
      toast(r.probe.ok ? '测速完成' : 'Smart HTTP 验证失败', r.probe.ok ? 'ok' : 'err');
    } catch (e) { sm.textContent = '测速失败：' + e.message; }
    benchBtn.disabled = false;
  } }, '开始测速');
  var thSel = selectOf(nOpts(1, 6, '线程'), ls('gp_threads') || '', function (v) { ls('gp_threads', v); });
  var retrySel = selectOf([['auto', '自动（默认）'], [0, '不重试'], [1, '1 次'], [2, '2 次'], [3, '3 次'], [4, '4 次'], [5, '5 次']], S.cfg.upRetry == null ? 'auto' : S.cfg.upRetry, function (v) { saveGlobal({ upRetry: v === 'auto' ? v : +v }); });
  /* ---- 2.0.0 新增 ---- */
  var accBox = accentPicker();
  var trashSel = selectOf([[1, '保留 1 天'], [7, '保留 7 天'], [15, '保留 15 天'], [30, '保留 30 天（默认）'], [-1, '永久保留'], [0, '直接永久删除']], S.cfg.trashDays == null ? 30 : S.cfg.trashDays, function (v) { saveGlobal({ trashDays: +v }); });
  var ballSel = selectOf([['on', '开启（默认）'], ['mobile', '仅在手机端开启'], ['off', '关闭']], S.cfg.ball || 'on', function (v) { saveGlobal({ ball: v }); });
  var ubSel = selectOf([['normal', '标准（默认）'], ['large', '大']], ls('gp_ubsize') || 'normal', function (v) { ls('gp_ubsize', v); applyUbSize(); });
  var sndBox = soundControls();
  var sndFold = el('div', { class: 'fold' + (ls('gp_snd') !== '0' ? ' open' : '') });
  var sndSw = toggleSwitch(ls('gp_snd') !== '0', function (on) { ls('gp_snd', on ? '1' : '0'); sndFold.classList.toggle('open', on); if (on) playDoneSound(); });
  var stBox = el('div', { class: 'stg' }, el('div', { class: 'kv', text: '加载中…' }));
  /* ---- 多文件下载：不超过 N 个文件时分别下载，不打包 ---- */
  var splitSel = el('select', { class: 'inp' });
  SPLITS.forEach(function (n) { splitSel.appendChild(el('option', { value: String(n), text: n === 1 ? '关闭（多个文件一律打包）' : '不超过 ' + n + ' 个文件' })); });
  splitSel.value = String(S.cfg.split || 3);
  splitSel.onchange = async function () {
    var n = parseInt(splitSel.value, 10);
    try { var r = await run('正在保存…', function () { return putConfig({ split: n }); }); absorbCfg(r); toast('已保存', 'ok'); }
    catch (e) { splitSel.value = String(S.cfg.split || 3); }
  };
  /* ---- 主题 ---- */
  var seg = el('div', { class: 'seg' });
  [['auto', '自动'], ['light', '浅色'], ['dark', '深色']].forEach(function (o) {
    var b = el('button', { text: o[1], onclick: function () { ls('gp_theme', o[0]); applyTheme(); mark(); } });
    b.dataset.k = o[0]; seg.appendChild(b);
  });
  function mark() { var cur = ls('gp_theme') || 'auto'; Array.prototype.forEach.call(seg.children, function (b) { b.classList.toggle('on', b.dataset.k === cur); }); }
  mark();
  /* ---- 缩略图保存位置（站点级）：云盘 + 本地 / 只云盘 / 只本地 ---- */
  var modeSel = selectOf([['both', '保存在云盘和本地（推荐）'], ['cloud', '只保存在云盘'], ['local', '只保存在本地']], S.cfg.thumbMode || 'both', async function (v, sel) {
    try { var r = await run('正在保存…', function () { return putConfig({ thumbMode: v }); }); absorbCfg(r); toast('缩略图保存位置已更新', 'ok'); afterThumbModeChange(v); }
    catch (e) { sel.value = S.cfg.thumbMode || 'both'; }
  });
  /* ---- 本地 / 云端缩略图容量与清理 ---- */
  var cacheBtn = el('button', { class: 'btn', type: 'button', 'data-act': 'clear-local-thumbs', onclick: async function () {
    await tClear(); thumbReset();
    if (S.ready && UI.rows && S.items.length) renderList(false);
    toast('已清除本设备上的缩略图缓存', 'ok'); paintLocalUsage();
  } }, icon('trash'), '清除');
  var cacheRow = row('本地缩略图缓存', '', cacheBtn, '缩略图 缓存 清除 清理 本地 indexeddb');
  function paintLocalUsage() { tUsage().then(function (u) { var sm = cacheRow.querySelector('small'); if (sm) sm.textContent = '保存在本设备浏览器中：已使用 ' + (u.bytes / 1048576).toFixed(1) + ' MB / ' + (THUMB_CAP / 1048576) + ' MB（' + u.count + ' 项，按最近使用淘汰）；清除后会在需要时重新生成'; }); }
  var cloudBtn = el('button', { class: 'btn', type: 'button', 'data-act': 'clear-cloud-thumbs', onclick: async function () {
    var ok = await confirmBox('清除云端缩略图', '将删除 GitHub 仓库里 .gitpan/thumbs 下的全部缩略图（不会删除你的文件）。之后需要时会重新生成并按当前设置保存。', '清除', true);
    if (!ok) return; try { await clearCloudThumbs(); paintCloudUsage(); } catch (e) {}
  } }, icon('trash'), '清除');
  var cloudRow = row('云端缩略图容量', '正在统计…', el('div', { class: 'acts' }, el('button', { class: 'btn', type: 'button', onclick: function () { paintCloudUsage(true); } }, '刷新'), cloudBtn), '缩略图 云端 云盘 容量 清除 github');
  function paintCloudUsage(toastIt) {
    var sm = cloudRow.querySelector('small'); if (sm) sm.textContent = '正在统计…';
    cloudThumbStats().then(function (u) { if (sm) sm.textContent = u.files + ' 个文件的缩略图 · 有效 ' + fmtSize(u.liveBytes) + ' · 仓库占用 ' + fmtSize(u.packBytes) + '（' + u.packs + ' 个缩略图包）。保存在 .gitpan/thumbs，不计入文件数量和大小统计'; if (toastIt) toast('已刷新', 'ok'); }).catch(function (e) { if (sm) sm.textContent = '统计失败：' + e.message; });
  }
  /* ---- 高级选项 ---- */
  var thConcSel = selectOf(nOpts(1, 6, '个任务'), ls('gp_thumbconc') || '', function (v) { ls('gp_thumbconc', v); if (typeof thumbPump === 'function') { TH.base = 0; thumbPump(); } });
  var thUpSel = selectOf([['', '降速（推荐）'], ['pause', '上传时暂停生成'], ['off', '不限制']], ls('gp_thumbup') || '', function (v) { ls('gp_thumbup', v); });
  var imgParSel = selectOf([['', '单连接（默认）'], ['1', '并行读取（实验性）']], ls('gp_imgpar') || '', function (v) { ls('gp_imgpar', v); });
  var diagBtn = el('button', { class: 'btn', onclick: async function () {
    var pre = el('pre', { style: 'white-space:pre-wrap;word-break:break-all;font:12px/1.7 ui-monospace,Menlo,Consolas,monospace;max-height:55vh;overflow:auto;margin:0', text: '统计中…' });
    var p = dialog({ title: '性能诊断', body: pre, ok: '关闭', single: true, wide: true });
    pre.textContent = await gpDiag().catch(function (e) { return '读取失败：' + e.message; });
    await p;
  } }, '查看');
  /* ---- 恢复默认设置 ---- */
  async function resetDefaults() {
    var cbLocal = el('input', { type: 'checkbox' }), cbLogo = el('input', { type: 'checkbox' });
    var li = function (t) { return el('li', { text: t }); };
    var body = el('div', { class: 'rst' },
      el('p', { text: '将恢复为默认值的设置：' }),
      el('ul', null, li('网站标题、网盘名称、缩略图开关、多文件下载方式、主题色与自定义主题名称、回收站保留时间、上传设置、悬浮球'), li('缩略图保存位置（恢复为“云盘和本地”）'), li('本设备的上传并发、上传重试、预览缓存线程、缩略图并发、主题、视频自动播放等偏好')),
      el('p', { text: '不会受到影响：' }),
      el('ul', null, li('你的文件、文件夹和 GitHub 仓库里的所有内容'), li('普通分享和直链分享记录'), li('GitHub Token / 登录密码'), li('已有的云端缩略图：缩略图保存位置会恢复为“云盘和本地”，但不会删除云盘里已有的缩略图（需要时请在“缩略图与存储”里手动清除）'), li('播放位置、音量等播放状态')),
      el('label', { class: 'chk' }, cbLocal, el('span', { text: '同时清除本设备上的缩略图缓存（可选）' })),
      el('label', { class: 'chk' }, cbLogo, el('span', { text: '同时移除自定义网站图标（可选，默认保留）' })));
    var ok = await dialog({ title: '恢复默认设置', body: body, ok: '恢复默认', danger: true, wide: true, check: async function () {
      try { return await run('正在恢复…', function () { return putConfig({ reset: true, resetLogo: cbLogo.checked }); }); } catch (e) { return false; }
    } });
    if (!ok) return;
    absorbCfg(ok); if (cbLogo.checked) S.cfg.logo = 0; S.cfg.thumbs = true; setTimeout(applyUbSize, 50);
    PREF_KEYS.forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
    if (cbLocal.checked) { try { await tClear(); thumbReset(); } catch (e) {} }
    applyTheme(); renderBrand(); if (S.ready && UI.rows && S.items.length) renderList(false);
    toast('已恢复默认设置', 'ok'); close(); setTimeout(function () { switchTab(tabIndex('settings')); }, 450);
  }
  var resetBtn = el('button', { class: 'btn danger', type: 'button', 'data-act': 'reset-defaults', onclick: resetDefaults }, icon('refresh'), '恢复默认');

  /* ---- 设置项搜索：高级选项默认折叠，但搜索时会展开并参与匹配 ---- */
  var secs = [];
  function sec(n, h, opts) {
    var rows = Array.prototype.slice.call(arguments, 3);
    var head = el('h3', { text: h });
    var adv = !!(opts && opts.adv), fold = null;
    if (adv) fold = el('div', { class: 'fold' }, el('div', { class: 'fold-in' }, rows));
    var e = el('div', { class: 'sc' + (adv ? ' adv' : ''), style: '--i:' + n }, head, adv ? fold : rows);
    var o = { el: e, fold: fold, h: h, rows: rows, adv: !!(opts && opts.adv), open: !(opts && opts.adv) };
    if (o.adv) {
      head.classList.add('advh'); head.setAttribute('role', 'button'); head.tabIndex = 0;
      head.appendChild(el('span', { class: 'advs', text: '展开' })); head.appendChild(icon('chev', 'advc'));
      var tg = function () { o.open = !o.open; filt(); };
      head.onclick = tg; head.onkeydown = function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); tg(); } };
    }
    secs.push(o);
    return e;
  }
  function row(label, hint, ctl, kw) {
    var r = el('div', { class: 'sr' }, el('div', { class: 'sl' }, label, hint ? el('small', { text: hint }) : el('small')), ctl);
    r.dataset.k = (label + ' ' + (hint || '') + ' ' + (kw || '')).toLowerCase();
    return r;
  }
  var sIn = el('input', { type: 'search', placeholder: '搜索设置项', autocomplete: 'off', spellcheck: 'false', 'aria-label': '搜索设置项' });
  var empty = el('div', { class: 'sc', style: 'display:none' }, el('div', { class: 'empty' }, icon('search'), el('div', { text: '没有找到相关设置' })));
  function filt() {
    var q = sIn.value.trim().toLowerCase(), terms = q ? q.split(/\s+/) : [], any = false;
    secs.forEach(function (s) {
      var head = s.h.toLowerCase(), shown = 0;
      s.rows.forEach(function (r) {
        var k = r.dataset.k + ' ' + head, ok = terms.every(function (t) { return k.indexOf(t) >= 0; });
        r.style.display = ok || (!q && s.adv) ? '' : 'none';
        if (ok) shown++;
      });
      // 隐藏行不影响 CSS :last-child，需要手动标记搜索结果里最后一个可见项
      var vis_rows = q ? s.rows.filter(function (r) { return r.style.display !== 'none'; }) : [];
      s.rows.forEach(function (r) { r.classList.toggle('sr-last', !!q && r === vis_rows[vis_rows.length - 1]); });
      if (s.adv) {
        var vis = q ? shown > 0 : true; s.el.style.display = vis ? '' : 'none';
        s.fold.classList.toggle('open', !!(s.open || q));
        s.el.classList.toggle('open', !!(s.open || q));
        var tx = s.el.querySelector('.advs'); if (tx) tx.textContent = q ? '' : (s.open ? '收起' : '展开');
        if (vis) any = true;
        return;
      }
      s.el.style.display = shown ? '' : 'none';
      if (shown) any = true;
    });
    empty.style.display = any ? 'none' : '';
  }
  sIn.addEventListener('input', filt);
  sIn.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && sIn.value) { e.stopPropagation(); sIn.value = ''; filt(); }
  });

  var sections = [
    sec(0, '基础设置', null,
      row('网站标题', '只显示在浏览器标签页', el('div', { class: 'acts' }, titleInp, el('button', { class: 'btn pri', onclick: saveTitle, text: '保存' })), '标题 浏览器 标签页 title tab'),
      row('网盘名称', '只显示在页面左上角、Logo 右侧', el('div', { class: 'acts' }, nameInp, el('button', { class: 'btn pri', onclick: saveName, text: '保存' })), '名称 左上角 品牌 name'),
      (function () { var r = row('网站图标', '三种来源：本地上传、从网盘选择、输入图片 URL；都会进入裁剪 / 旋转界面，确认后才设置，并保存在 GitHub 仓库中', el('div', { class: 'iconset' }, logoBox, logoActs, lf), '图标 logo favicon 徽标 头像 裁剪 旋转 圆形 本地 上传 网盘 选择 url 链接 地址'); r.classList.add('stack'); return r; })(),
      row('主题', null, seg, '主题 深色 浅色 夜间 暗色 theme'),
      (function () { var r = row('主题色', '全局设置：按钮、进度条、图标等随主题色变化', accBox, '主题色 颜色 渐变 rgb color'); r.classList.add('stack'); return r; })(),
      row('缩略图', '在文件列表中显示图片、视频（首帧）和音频封面的缩略图', thSw, '缩略图 预览图 封面 图片 视频 音频 thumbnail'),
      row('回收站保留时间', '删除的文件先移入回收站，到期自动永久删除；选择“永久保留”则回收站中的文件永远不会自动删除（全局设置）', trashSel, '回收站 删除 保留 永久 永久保留 trash')),
    sec(1, '上传与并发', null,
      row('上传方式', '自动：依据本部署的测速结果；也可手动指定（全局设置）', modeUp, '上传 方式 通道 传输 rest api smart http git 自动'),
      (benchRow = row('上传通道测速', benchText(), benchBtn, '测速 性能 对比 rest smart http 上传')),
      row('同时上传文件数', '同时上传的文件个数，最多 3 个（全局设置）。这是“文件数”；每个文件内部的分片并发见下一项，两者合计受总并发预算限制', upFilesSel, '上传 同时 并发 文件数 多文件 队列'),
      row('单文件分片并发', '一个文件内部同时上传的 20MB 分片数，内存较小的设备建议 1–2 个（仅本设备）', thSel, '上传 线程 并发 分片 单文件'),
      row('上传失败重试', '分片上传失败后自动重试的次数（指数退避，全局设置）', retrySel, '上传 失败 重试 retry'),
      row('上传悬浮球', '上传进度框最小化时显示可拖动的悬浮球（全局设置）', ballSel, '悬浮球 上传 进度'),
      row('上传进度显示框大小', '仅本设备', ubSel, '上传 进度 框 大小 标准 大'),
      (function () {
        sndFold.appendChild(el('div', { class: 'fold-in' }, el('div', { class: 'snd-body' }, el('div', { class: 'sl' }, '提示音内容', el('small', { text: '内置 3 个提示音，或使用本地文件、云盘文件、URL' })), sndBox)));
        var r = el('div', { class: 'sr sndrow' }, el('div', { class: 'sndhead' }, el('div', { class: 'sl' }, '上传完成提示音', el('small', { text: '上传任务完成后播放（仅本设备）' })), sndSw), sndFold);
        r.dataset.k = '上传完成提示音 上传任务完成后播放 提示音内容 铃声 声音 通知 sound';
        return r;
      })()),
    sec(2, '下载与预览', null,
      row('记住媒体播放进度', '视频和音乐下次打开同一文件时从上次的位置继续播放（全局设置，多设备同步）', toggleSwitch(S.cfg.remember !== false, async function (on) {
        S.cfg.remember = on;
        if (!await saveGlobal({ remember: on })) S.cfg.remember = !on;
      }), '记住 媒体 播放 进度 续播 视频 音频 音乐 历史'),
      row('多文件下载方式', '同时下载的文件数量不超过该值时，分别创建多个下载任务，不打包为压缩包；包含文件夹时仍会打包', splitSel, '下载 打包 压缩包 zip 拆分 多个 文件 数量')),
    sec(3, '缩略图与存储', null,
      row('缩略图保存位置', '“云盘”是 GitHub 仓库里的 .gitpan/thumbs（批量提交、不会出现在文件列表）；“本地”是本设备浏览器的 IndexedDB。读取顺序：本地 → 云盘 → 现场生成', modeSel, '缩略图 保存 位置 云盘 本地 云端 indexeddb 仅 只'),
      cloudRow, cacheRow,
      row('GitHub 仓库', null, repoEl, '仓库 github repo'),
      (function () { var r = row('已存储', null, stBox, '容量 用量 文件 大小 图片 视频 音频 占用'); r.classList.add('stack'); return r; })()),
    sec(4, '高级选项', { adv: true },
      row('分片大小', null, el('div', { class: 'kv', text: '20 MB（固定）' }), '分片 大小 高级'),
      row('缩略图并发上限', '同时生成缩略图的任务数；内存或 CPU 紧张时会自动再降低', thConcSel, '缩略图 并发 线程 高级 cpu 内存'),
      row('上传时的缩略图生成', '有文件正在上传时：降速 = 只处理当前可见的并降低并发；暂停 = 完全暂停（正在查看的预览不受影响）', thUpSel, '缩略图 上传 暂停 降速 保护 高级'),
      row('图片原图读取方式', '打开大图时：单连接 = 一次读取整个文件（默认）；并行 = 拆成多个 Range 请求同时读取（Worker 同时向 GitHub 读取不同的段，上游单连接限速时更快，实验性）', imgParSel, '图片 原图 并行 单连接 range 打开 速度 高级'),
      row('性能诊断', '缩略图耗时与命中率、图片 / 播放器首帧 / 拖动耗时、媒体缓存命中率、Worker 上游读取量（仅统计本次访问）', diagBtn, '性能 诊断 统计 命中率 缓存 内存 耗时 调试 高级'),
      row('恢复默认设置', '把站点配置和本设备偏好恢复为默认值（不会删除文件、分享、Token 或云端缩略图）', resetBtn, '恢复 默认 重置 reset 设置')),
    sec(5, '账户', null, row('退出登录', '退出后需要重新输入密码', el('button', { class: 'btn', onclick: async function () { await fetch('/api/logout', { method: 'POST' }); close(); showLogin(); } }, icon('logout'), '退出'), '退出 登出 密码 logout')),
    sec(6, '关于', null, (function () { var r = el('div', { class: 'sr stack' }, aboutBlock()); r.dataset.k = '关于 about gitpan 项目 github'; return r; })())
  ];
  var head = el('div', { class: 'sh' }, el('button', { class: 'ib', 'aria-label': '返回', onclick: close }, icon('chev')), el('h2', { text: '设置' }),
    el('label', { class: 'ssb' }, icon('search'), sIn));
  v.appendChild(el('div', { class: 'sin' }, head, sections, empty));
  paintLogo(); filt(); paintLocalUsage(); paintCloudUsage();
  try {
    var c = await api('config');
    absorbCfg(c); renderBrand(); paintLogo();
    titleInp.value = S.cfg.title; nameInp.value = S.cfg.name; trashSel.value = String(S.cfg.trashDays); upFilesSel.value = String(getUpFiles()); modeUp.value = upMode(); benchRow.querySelector('small').textContent = benchText(); retrySel.value = String(S.cfg.upRetry); ballSel.value = S.cfg.ball || 'on'; accBox.redraw(); splitSel.value = String(S.cfg.split || 3); modeSel.value = S.cfg.thumbMode || 'both';
    repoEl.textContent = c.repo + '（' + c.branch + '）';
    paintStorage(stBox, c.stats);
  } catch (e) { stBox.textContent = '加载失败'; }
}
/* ---------- 网站图标：裁剪 / 旋转 ---------- */
async function cropIcon(file) {
  var url = URL.createObjectURL(file), im = new Image();
  try {
    await new Promise(function (res, rej) { im.onload = res; im.onerror = function () { rej(new Error('无法读取这张图片')); }; im.src = url; });
  } catch (e) { URL.revokeObjectURL(url); throw e; }
  var iw = im.naturalWidth || 256, ih = im.naturalHeight || 256;
  var K = 480, DP = K * 0.8, OUT = 256; // 预览画布边长 / 预览圆直径 / 输出边长
  var st = { x: 0, y: 0, z: 1, r: 0 }; // 偏移（以圆直径为单位）、缩放、旋转角度
  var cv = el('canvas', { class: 'crop-cv', width: K, height: K });
  var g = cv.getContext('2d');
  g.imageSmoothingQuality = 'high';
  function place(c, cx, cy, D) {
    c.translate(cx + st.x * D, cy + st.y * D);
    c.rotate(st.r * Math.PI / 180);
    var sc = D / Math.min(iw, ih) * st.z;
    c.scale(sc, sc);
    c.drawImage(im, -iw / 2, -ih / 2, iw, ih);
  }
  function paint() {
    g.clearRect(0, 0, K, K);
    g.fillStyle = '#10141b'; g.fillRect(0, 0, K, K);
    // 圆内用棋盘格表示透明区域
    g.save(); g.beginPath(); g.arc(K / 2, K / 2, DP / 2, 0, Math.PI * 2); g.clip();
    for (var yy = 0; yy < K; yy += 20) for (var xx = 0; xx < K; xx += 20) { g.fillStyle = ((xx + yy) / 20) % 2 ? '#2a303c' : '#343b48'; g.fillRect(xx, yy, 20, 20); }
    g.restore();
    g.save(); place(g, K / 2, K / 2, DP); g.restore();
    g.save(); g.fillStyle = 'rgba(8,10,14,.62)'; g.beginPath(); g.rect(0, 0, K, K); g.arc(K / 2, K / 2, DP / 2, 0, Math.PI * 2); g.fill('evenodd'); g.restore();
    g.save(); g.strokeStyle = 'rgba(255,255,255,.92)'; g.lineWidth = 2; g.beginPath(); g.arc(K / 2, K / 2, DP / 2, 0, Math.PI * 2); g.stroke(); g.restore();
  }
  var zIn = el('input', { type: 'range', min: '20', max: '500', step: '1', value: '100', 'aria-label': '缩放' });
  var rIn = el('input', { type: 'range', min: '-180', max: '180', step: '1', value: '0', 'aria-label': '旋转' });
  var zVal = el('span', { class: 'cv', text: '100%' }), rVal = el('span', { class: 'cv', text: '0°' });
  function sync() {
    zIn.value = Math.round(st.z * 100); zVal.textContent = Math.round(st.z * 100) + '%';
    rIn.value = Math.round(st.r); rVal.textContent = Math.round(st.r) + '°';
    paint();
  }
  function setZ(z) { st.z = Math.max(0.2, Math.min(5, z)); sync(); }
  function setR(r) { st.r = ((r + 180) % 360 + 360) % 360 - 180; sync(); }
  zIn.oninput = function () { setZ(zIn.value / 100); };
  rIn.oninput = function () { setR(+rIn.value); };
  // 拖动平移 / 双指缩放 / 滚轮缩放
  var ptrs = {};
  cv.addEventListener('pointerdown', function (e) {
    ptrs[e.pointerId] = { x: e.clientX, y: e.clientY };
    try { cv.setPointerCapture(e.pointerId); } catch (_) {}
    cv.classList.add('grab');
  });
  cv.addEventListener('pointermove', function (e) {
    var p = ptrs[e.pointerId]; if (!p) return;
    var ids = Object.keys(ptrs);
    if (ids.length >= 2) {
      var a = ptrs[ids[0]], b = ptrs[ids[1]], d0 = Math.hypot(a.x - b.x, a.y - b.y);
      p.x = e.clientX; p.y = e.clientY;
      var d1 = Math.hypot(a.x - b.x, a.y - b.y);
      if (d0 > 0 && d1 > 0) setZ(st.z * d1 / d0);
    } else {
      var rc = cv.getBoundingClientRect(), k = K / rc.width / DP;
      st.x += (e.clientX - p.x) * k; st.y += (e.clientY - p.y) * k;
      p.x = e.clientX; p.y = e.clientY; paint();
    }
  });
  function endPtr(e) { delete ptrs[e.pointerId]; if (!Object.keys(ptrs).length) cv.classList.remove('grab'); }
  cv.addEventListener('pointerup', endPtr); cv.addEventListener('pointercancel', endPtr);
  cv.addEventListener('wheel', function (e) { e.preventDefault(); setZ(st.z * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
  var box = el('div', { class: 'crop' }, cv,
    el('div', { class: 'cr-hint', text: '拖动图片调整位置，滚轮 / 双指缩放；圆圈内即为最终的圆形图标' }),
    el('div', { class: 'cr-row' }, el('span', { class: 'cl', text: '缩放' }), zIn, zVal),
    el('div', { class: 'cr-row' }, el('span', { class: 'cl', text: '旋转' }), rIn, rVal),
    el('div', { class: 'cr-btns' },
      el('button', { class: 'btn', type: 'button', onclick: function () { setR(st.r - 90); } }, icon('rotccw'), '向左 90°'),
      el('button', { class: 'btn', type: 'button', onclick: function () { setR(st.r + 90); } }, icon('rotcw'), '向右 90°'),
      el('button', { class: 'btn', type: 'button', onclick: function () { st.x = st.y = 0; st.z = 1; st.r = 0; sync(); } }, icon('refresh'), '重置')));
  sync();
  var blob = await dialog({
    title: '裁剪网站图标', body: box, ok: '确认并设置', wide: true,
    check: function () {
      return new Promise(function (res) {
        var o = document.createElement('canvas'); o.width = o.height = OUT;
        var c = o.getContext('2d'); c.imageSmoothingQuality = 'high';
        c.beginPath(); c.arc(OUT / 2, OUT / 2, OUT / 2, 0, Math.PI * 2); c.clip();
        place(c, OUT / 2, OUT / 2, OUT);
        o.toBlob(function (b) { if (!b) toast('图片处理失败', 'err'); res(b || false); }, 'image/png');
      });
    }
  });
  URL.revokeObjectURL(url);
  return blob || null;
}
