/* ================= 分享（0.1.6）：网盘分享 + 直链分享 + 二维码 + 统一的“我的分享” ================= */
function directLink(path) { return location.origin + path; }
function leftText(exp) {
  if (!exp) return '永久有效';
  var ms = exp - Date.now();
  if (ms <= 0) return '已过期';
  var d = Math.floor(ms / 86400000), h = Math.floor(ms % 86400000 / 3600000), m = Math.floor(ms % 3600000 / 60000);
  return '剩余 ' + (d ? d + ' 天 ' : '') + (d || h ? h + ' 小时' : m + ' 分钟');
}
/** 二维码：默认收起；内容就是完整分享 URL（普通分享不包含提取码）；本地生成，不访问任何第三方服务 */
function qrBlock(url, fname) {
  var btn = el('button', { class: 'btn', type: 'button', style: 'width:100%;margin-top:4px' }, icon('link'), '显示分享二维码');
  var box = el('div', { style: 'display:none;text-align:center;margin-top:12px' }), cv = null;
  var dl = el('button', { class: 'btn', type: 'button' }, icon('download'), '下载二维码');
  var hide = el('button', { class: 'btn', type: 'button' }, '收起二维码');
  var acts = el('div', { style: 'display:flex;gap:8px;justify-content:center;margin-top:10px;flex-wrap:wrap' }, dl, hide);
  box.appendChild(acts);
  btn.onclick = function () {
    if (!window.GPQR) { toast('二维码组件未加载，请刷新页面', 'err'); return; }
    if (!cv) {
      cv = GPQR.toCanvas(url, 240);
      cv.style.cssText = 'width:' + cv.width + 'px;height:' + cv.height + 'px;max-width:100%;image-rendering:pixelated;border-radius:8px;background:#fff;border:1px solid var(--bd,#ddd)';
      cv.setAttribute('aria-label', '分享二维码');
      box.insertBefore(cv, acts);
    }
    box.style.display = ''; btn.style.display = 'none';
  };
  hide.onclick = function () { box.style.display = 'none'; btn.style.display = ''; };
  dl.onclick = async function () {
    var b = await GPQR.toPng(url, 512);
    var a = el('a', { href: URL.createObjectURL(b), download: (fname || 'share') + '-qrcode.png' });
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  };
  return el('div', null, btn, box);
}
async function opShare() {
  var items = selItems(); if (!items.length) return;
  var one = items.length === 1 && items[0].t === 'f' ? items[0] : null;
  var ti = el('input', { class: 'inp', type: 'text', maxlength: '60', autocomplete: 'off', spellcheck: 'false', placeholder: '给这次分享起个主题' });
  ti.value = items.length === 1 ? items[0].n : items[0].n + ' 等 ' + items.length + ' 项';
  var dseg = segment([[1, '1 天'], [7, '7 天'], [30, '30 天'], [0, '永久有效']], 7);
  var kind = 'normal';
  var ci = el('input', { class: 'inp', type: 'text', maxlength: '16', autocomplete: 'off', spellcheck: 'false' });
  var rf = el('button', { class: 'ib', type: 'button', title: '重新生成', 'aria-label': '重新生成', onclick: function () { ci.value = randCode(); } }, icon('refresh'));
  var crow = el('div', { class: 'cprow' }, ci, rf), chint = el('div', { class: 'hint' }), mode = 'random';
  function setMode(m) {
    mode = m;
    if (m === 'none') { crow.style.display = 'none'; chint.textContent = '任何拿到链接的人都可以访问'; return; }
    crow.style.display = '';
    if (m === 'random') { ci.readOnly = true; rf.style.display = ''; ci.value = randCode(); chint.textContent = '已为你生成提取码，可点击右侧按钮重新生成'; }
    else { ci.readOnly = false; rf.style.display = 'none'; ci.value = ''; ci.placeholder = '4–16 位字母或数字'; chint.textContent = '请输入 4–16 位字母或数字'; ci.focus(); }
  }
  var mseg = segment([['none', '无提取码'], ['random', '随机生成'], ['custom', '自定义']], 'random', setMode);
  setMode('random');
  var codeFld = field('提取码', el('div', null, mseg.el, el('div', { style: 'height:8px' }), crow, chint));
  var dirHint = el('div', { class: 'hint', style: 'margin-bottom:12px' });
  function setKind(k) {
    kind = k;
    codeFld.style.display = k === 'normal' ? '' : 'none';
    dirHint.style.display = k === 'direct' ? '' : 'none';
    dirHint.textContent = one ? '直链：打开链接即可直接下载“' + one.n + '”，无需登录、无需提取码，支持断点续传。请只发给信任的人，并设置合适的有效期。' : '直链分享只支持选中单个文件（不含文件夹）。请改为只选择一个文件，或使用“网盘分享”。';
  }
  var kseg = segment([['normal', '网盘分享'], ['direct', '直链分享']], 'normal', function (k) { setKind(k); });
  setKind('normal');
  var body = el('div', null, field('分享方式', kseg.el), dirHint, field('分享主题', ti), field('有效期', dseg.el), codeFld);
  var r = await dialog({
    title: '分享（共 ' + items.length + ' 项）', body: body, ok: '分享', wide: true, focus: ti,
    check: async function () {
      if (kind === 'direct') {
        if (!one) { toast('直链分享只支持单个文件', 'err'); return false; }
        try { return await run('正在创建直链…', function () { return api('share/direct', { json: { id: one.id, title: ti.value.trim(), days: dseg.get() } }); }); }
        catch (e) { return false; }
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
function showShareResult(r) {
  var direct = r.type === 'direct', link = direct ? directLink(r.path) : shareLink(r.id);
  var kids = [field(direct ? '直链（直接下载）' : '分享链接', cprow(link))];
  if (!direct && r.code) {
    kids.push(field('提取码', cprow(r.code)));
    kids.push(el('button', { class: 'btn', type: 'button', style: 'width:100%;margin-bottom:12px', onclick: function () { copyText(shareText(r)); } }, icon('copy'), '复制链接和提取码'));
  }
  kids.push(el('p', { style: 'font-size:12.5px', text: (r.exp ? '有效期至 ' + fmtTime(r.exp) + '（' + leftText(r.exp) + '）' : '永久有效') + '。可在主界面底部的“我的分享”中查看、修改或删除。' + (direct ? ' 删除源文件或删除该分享后，直链立即失效。' : '') }));
  kids.push(qrBlock(link, r.title || 'share'));
  dialog({ title: direct ? '直链已创建' : '分享已创建', body: el('div', null, kids), ok: '完成', single: true, wide: true });
}
function shareRowInfo(s) {
  var link = s.type === 'direct' ? directLink(s.path) : shareLink(s.id);
  return { link: link, left: leftText(s.exp), kind: s.type === 'direct' ? '直链分享' : '网盘分享' };
}
async function openShares() {
  var pg = openPage('我的分享');
  var holder = el('div');
  pg.box.appendChild(holder);
  holder.appendChild(el('div', { class: 'skel' }, el('i'), el('i'), el('i')));
  async function refresh() {
    try { var d = await api('share/list'); draw(d.items); }
    catch (e) { holder.innerHTML = ''; holder.appendChild(el('div', { class: 'sc' }, el('div', { class: 'empty' }, icon('alert'), el('div', { text: '加载失败：' + e.message })))); }
  }
  async function del(s) {
    var ok = await confirmBox('删除分享', '将删除分享“' + s.title + '”，该分享链接会立即失效（不会删除原文件）。', '删除', true);
    if (!ok) return;
    try { await run('正在删除…', function () { return api('share/delete', { json: { ids: [s.id] } }); }); toast('已删除分享', 'ok'); refresh(); } catch (e) {}
  }
  function details(s) {
    var i = shareRowInfo(s), names = s.count ? s.names.join('、') + (s.count > s.names.length ? ' 等 ' + s.count + ' 项' : '') : '（内容已被删除）';
    var rows = [['分享名称', s.title], ['分享类型', i.kind], ['对应文件', names + (s.size != null ? '（' + fmtSize(s.size) + '）' : '')], ['创建时间', fmtTime(s.created)],
      ['有效期', s.exp ? '至 ' + fmtTime(s.exp) : '永久有效'], ['剩余有效时间', i.left], ['当前状态', s.expired ? '已过期' : (s.count ? '有效' : '源文件已删除')]];
    if (s.type !== 'direct') rows.push(['提取码', s.code || '无']);
    var kids = rows.map(function (r) { return el('div', { class: 'sr' }, el('div', { class: 'sl', text: r[0] }), el('div', { class: 'kv', text: r[1] })); });
    kids.push(field('分享链接', cprow(i.link)), qrBlock(i.link, s.title));
    dialog({ title: '分享详情', body: el('div', null, kids), ok: '关闭', single: true, wide: true });
  }
  async function edit(s) {
    var direct = s.type === 'direct';
    var ti = el('input', { class: 'inp', type: 'text', maxlength: '60' }); ti.value = s.title;
    var dseg = segment([[-1, '不修改'], [1, '1 天'], [7, '7 天'], [30, '30 天'], [0, '永久有效']], -1);
    var rg = false, regBtn = null, body = el('div', null, field('分享名称', ti), field('有效期（从现在起重新计算）', dseg.el));
    if (direct) {
      regBtn = el('button', { class: 'btn', type: 'button', style: 'width:100%;margin-top:4px' }, icon('refresh'), '重新生成直链（旧链接立即失效）');
      regBtn.onclick = function () { rg = !rg; regBtn.classList.toggle('pri', rg); regBtn.textContent = rg ? '将重新生成直链（旧链接立即失效）— 点击取消' : '重新生成直链（旧链接立即失效）'; };
      body.appendChild(regBtn);
      body.appendChild(el('div', { class: 'hint', text: '仅修改有效期不会改变链接；只有“重新生成”才会换新令牌，旧链接随即失效。' }));
    }
    var r = await dialog({ title: '修改分享', body: body, ok: '保存', wide: true, focus: ti, check: async function () {
      var p = { id: s.id, title: ti.value.trim() || s.title };
      if (dseg.get() >= 0) p.days = dseg.get();
      if (rg) p.regen = true;
      if (rg && s.expired && p.days == null) { toast('该分享已过期，重新生成时请同时选择新的有效期', 'err'); return false; }
      try { return await run('正在保存…', function () { return api('share/update', { json: p }); }); } catch (e) { return false; }
    } });
    if (!r) return;
    toast('已保存', 'ok'); await refresh();
    if (r.path && rg) showShareResult({ type: 'direct', path: r.path, id: r.id, exp: r.exp, title: r.title });
  }
  function row(s) {
    var i = shareRowInfo(s);
    var names = s.count ? s.names.join('、') + (s.count > s.names.length ? ' 等 ' + s.count + ' 项' : '') : '（内容已被删除）';
    return el('div', { class: 'shi' + (s.expired ? ' exp' : '') },
      el('span', { class: 'fi t-dir' }, icon('link')),
      el('div', { class: 'shm' },
        el('div', { class: 'sht' }, el('span', { class: 'n', text: s.title, title: s.title }), el('span', { class: 'tag ' + (s.type === 'direct' ? '' : ''), text: i.kind, style: 'background:' + (s.type === 'direct' ? '#fde68a;color:#7c4a03' : '#dbeafe;color:#1e40af') }), el('span', { class: 'tag ' + (s.expired ? 'bad' : 'ok'), text: s.expired ? '已过期' : '有效' })),
        el('div', { class: 'shs', text: '文件：' + names }),
        el('div', { class: 'shs', text: '创建于 ' + fmtTime(s.created) + ' · ' + (s.exp ? '有效期至 ' + fmtTime(s.exp) : '永久有效') + ' · ' + i.left + (s.type === 'direct' ? '' : ' · ' + (s.code ? '提取码：' + s.code : '无提取码')) }),
        el('a', { class: 'shl', href: i.link, target: '_blank', rel: 'noopener', text: i.link })),
      el('div', { class: 'sha' },
        el('button', { class: 'ib', title: s.code && s.type !== 'direct' ? '复制链接和提取码' : '复制链接', 'aria-label': '复制', onclick: function () { copyText(s.code && s.type !== 'direct' ? shareText(s) : i.link); } }, icon('copy')),
        el('button', { class: 'ib', title: '详情 / 二维码', 'aria-label': '详情', onclick: function () { details(s); } }, icon('link')),
        el('button', { class: 'ib', title: '修改', 'aria-label': '修改', onclick: function () { edit(s); } }, icon('edit')),
        el('button', { class: 'ib danger', title: '删除分享', 'aria-label': '删除分享', onclick: function () { del(s); } }, icon('trash'))));
  }
  function draw(items) {
    holder.innerHTML = '';
    if (!items.length) {
      holder.appendChild(el('div', { class: 'sc' }, el('div', { class: 'empty' }, icon('inbox'), el('div', { text: '还没有分享记录' }),
        el('div', { style: 'font-size:13px;margin-top:4px', text: '在主界面选中文件或文件夹后，点击右下角的分享按钮即可创建' }))));
      return;
    }
    var card = el('div', { class: 'sc' }, el('h3', { text: '共 ' + items.length + ' 条分享记录（网盘分享 ' + items.filter(function (x) { return x.type !== 'direct'; }).length + ' · 直链分享 ' + items.filter(function (x) { return x.type === 'direct'; }).length + '）' }));
    items.forEach(function (s) { card.appendChild(row(s)); });
    holder.appendChild(card);
  }
  refresh();
}
