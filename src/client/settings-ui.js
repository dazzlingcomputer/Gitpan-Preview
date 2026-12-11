/* ================= 设置页扩展（0.1.6）：网站图标多来源 / 缩略图保存位置 / 恢复默认设置 ================= */
var ICON_EXT = /\.(png|jpe?g|webp|ico|gif|avif|bmp|svg)$/i;
/** 从网盘选择一张图片：支持文件夹导航，只允许图片；返回 Blob（之后进入现有裁剪界面）。不会移动或修改所选文件。 */
async function pickImageFile() {
  var stack = [{ id: 'root', n: '全部文件' }], sel = null, list = el('div', { style: 'max-height:46vh;overflow:auto;border:1px solid var(--bd,#ddd);border-radius:10px' }), crumb = el('div', { style: 'font-size:12.5px;margin-bottom:8px;word-break:break-all' });
  async function go2(id) {
    list.innerHTML = ''; list.appendChild(el('div', { class: 'skel' }, el('i'), el('i')));
    try {
      var d = await api('list?dir=' + id);
      list.innerHTML = ''; sel = null;
      crumb.textContent = '位置：' + stack.map(function (x) { return x.n; }).join(' / ');
      if (stack.length > 1) list.appendChild(rowFor({ t: 'd', n: '↩ 返回上一级', up: true }));
      var shown = d.items.filter(function (x) { return x.t === 'd' || (x.t === 'f' && ICON_EXT.test(x.n)); });
      shown.sort(function (a, b) { return (a.t === 'd' ? 0 : 1) - (b.t === 'd' ? 0 : 1) || a.n.localeCompare(b.n); });
      if (!shown.length) list.appendChild(el('div', { class: 'empty', style: 'padding:18px', text: '这里没有图片，也没有子文件夹' }));
      shown.forEach(function (x) { list.appendChild(rowFor(x)); });
    } catch (e) { list.innerHTML = ''; list.appendChild(el('div', { class: 'empty', style: 'padding:18px', text: '加载失败：' + e.message })); }
  }
  function rowFor(x) {
    var tn = x.t === 'f' && THUMB_URLS[x.id] ? el('img', { src: THUMB_URLS[x.id], alt: '', style: 'width:36px;height:36px;object-fit:cover;border-radius:6px' }) : el('span', { class: 'fi t-' + (x.t === 'd' ? 'dir' : 'img') }, icon(x.t === 'd' ? ICO.dir : ICO.img));
    var r = el('div', { class: 'row', style: 'cursor:pointer;display:flex;align-items:center;gap:10px;padding:8px 10px' }, tn, el('div', { style: 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', text: x.n }), x.t === 'f' ? el('small', { text: fmtSize(x.s) }) : null);
    r.onclick = function () {
      if (x.up) { stack.pop(); go2(stack[stack.length - 1].id); return; }
      if (x.t === 'd') { stack.push({ id: x.id, n: x.n }); go2(x.id); return; }
      Array.prototype.forEach.call(list.children, function (c) { c.style.background = ''; });
      r.style.background = 'rgba(79,140,255,.16)'; sel = x;
    };
    return r;
  }
  go2('root');
  return dialog({
    title: '从网盘选择图片作为网站图标', body: el('div', null, crumb, list, el('div', { class: 'hint', style: 'margin-top:8px', text: '支持 PNG / JPEG / WebP / ICO / GIF / AVIF / SVG，单个文件不超过 8 MB。选择后进入裁剪界面，不会移动或修改原文件。' })), ok: '选择', wide: true,
    check: async function () {
      if (!sel) { toast('请先点选一张图片', 'err'); return false; }
      if (sel.s > 8 * 1048576) { toast('图片超过 8 MB，请选择更小的图片', 'err'); return false; }
      try { return await run('正在读取图片…', async function () { var r = await fetch(fileURL(sel.id), { credentials: 'same-origin' }); if (!r.ok) throw new Error('读取失败（HTTP ' + r.status + '）'); var b = await r.blob(); return b.type ? b : new Blob([b], { type: 'image/' + (extOf(sel.n) === 'jpg' ? 'jpeg' : extOf(sel.n)) }); }); }
      catch (e) { return false; }
    }
  });
}
/** 输入图片 URL：由 Worker 代取（仅 https、拒绝内网 / IP、2MB 上限、必须是图片），预览成功后进入裁剪界面 */
async function pickImageUrl() {
  var inp = el('input', { class: 'inp', type: 'url', placeholder: 'https://example.com/avatar.png', autocomplete: 'off', spellcheck: 'false' });
  var pv = el('div', { style: 'margin-top:12px;min-height:96px;display:flex;align-items:center;justify-content:center;border:1px dashed var(--bd,#ccc);border-radius:10px;font-size:12.5px;color:var(--mut,#888)', text: '输入链接后点击“预览”' });
  var got = null, urlObj = '';
  async function load() {
    var u = inp.value.trim();
    if (!/^https:\/\/[^\s]+$/i.test(u)) { toast('请输入以 https:// 开头的图片链接', 'err'); return null; }
    pv.textContent = '正在加载…';
    try {
      var r = await fetch('/api/logo/fetch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ url: u }) });
      if (!r.ok) { var d = await r.json().catch(function () { return {}; }); throw new Error(d.error || ('加载失败（HTTP ' + r.status + '）')); }
      var b = await r.blob();
      if (urlObj) URL.revokeObjectURL(urlObj);
      urlObj = URL.createObjectURL(b);
      await new Promise(function (res, rej) { var im = el('img', { alt: '', style: 'max-width:100%;max-height:160px;border-radius:8px' }); im.onload = function () { pv.innerHTML = ''; pv.appendChild(im); res(); }; im.onerror = function () { rej(new Error('图片无法解码')); }; im.src = urlObj; });
      got = b; return b;
    } catch (e) { got = null; pv.textContent = '无法加载：' + e.message; toast(e.message, 'err'); return null; }
  }
  var pb = el('button', { class: 'btn', type: 'button', text: '预览', onclick: load });
  var r = await dialog({
    title: '使用图片链接作为网站图标', body: el('div', null, el('div', { class: 'cprow' }, inp, pb), pv, el('div', { class: 'hint', style: 'margin-top:8px', text: '仅支持 HTTPS 图片链接。图片由 Gitpan 的服务端下载（不允许内网地址、最大 2 MB），经你裁剪确认后保存到仓库——网站不会依赖该外部链接。' })), ok: '下一步：裁剪', wide: true, focus: inp,
    check: async function () { return got || (await load()) || false; }
  });
  if (urlObj) URL.revokeObjectURL(urlObj);
  return r || null;
}
/** 恢复默认设置：先弹窗列出将恢复的内容；明确不会删除文件 / 分享 / Token / 索引 */
var PREF_KEYS = ['gp_threads', 'gp_upfiles', 'gp_upretry', 'gp_pthreads', 'gp_autoplay', 'gp_pcache', 'gp_thumbconc', 'gp_sort', 'gp_theme', 'gp_thumb_noask'];
async function resetDefaultsFlow(done) {
  var cbId = el('input', { type: 'checkbox' }), cbCache = el('input', { type: 'checkbox' });
  var mode = thumbMode();
  var lab = function (inp, t) { return el('label', { style: 'display:flex;gap:8px;align-items:flex-start;margin:8px 0;font-size:13px' }, inp, el('span', { text: t })); };
  var body = el('div', { style: 'font-size:13px;line-height:1.7' },
    el('div', { style: 'font-weight:600;margin-bottom:4px', text: '将恢复为默认值：' }),
    el('ul', { style: 'margin:0 0 8px 18px;padding:0' },
      el('li', { text: '站点设置：缩略图开关（开）、多文件下载方式（不超过 3 个文件）、缩略图保存位置（云盘和本地）' }),
      el('li', { text: '本设备偏好：同时上传文件数（1）、单文件分片并发（自动）、上传重试（3）、预览缓存线程数、预览自动播放、播放器缓存上限、缩略图并发、排序方式、主题（自动）' })),
    el('div', { style: 'font-weight:600;margin-bottom:4px', text: '不会发生：' }),
    el('ul', { style: 'margin:0 0 8px 18px;padding:0' },
      el('li', { text: '不会删除或修改任何网盘文件、文件夹和文件索引' }), el('li', { text: '不会删除上传的文件，也不会删除“我的分享”记录和分享链接' }), el('li', { text: '不会修改 GitHub Token、访问密码等环境变量（它们只存在于 Worker）' })),
    mode !== 'both' ? el('div', { class: 'hint', style: 'color:#b45309', text: '当前缩略图保存位置为“' + (mode === 'local' ? '仅本地' : '仅云盘') + '”，恢复后将变为“云盘和本地”；已有的云端缩略图不会被删除。' }) : null,
    lab(cbId, '同时恢复网站标题、网盘名称并移除自定义网站图标'), lab(cbCache, '同时清除本设备上的缩略图缓存（仅本地缓存，之后会重新生成）'));
  var ok = await dialog({ title: '恢复默认设置', body: body, ok: '确认恢复', wide: true, danger: true });
  if (!ok) return;
  try {
    var r = await run('正在恢复默认设置…', async function () {
      var c = await putConfig({ reset: 'site' });
      if (cbId.checked) { c = await putConfig({ title: 'Gitpan', name: 'Gitpan' }); if (S.cfg.logo) await api('logo', { method: 'DELETE' }); S.cfg.logo = 0; }
      return c;
    });
    absorbCfg(r);
    PREF_KEYS.forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
    if (cbCache.checked) { await tClear(); thumbReset(); }
    applyTheme(); renderBrand(); setMeta();
    if (S.ready && UI.rows && S.items.length) renderList(false);
    toast('已恢复默认设置', 'ok');
    if (done) done();
  } catch (e) {}
}
