/* ================= 2.0.0：设置页新增控件（主题色 / 提示音 / 存储示意图 / 关于） ================= */
async function saveGlobal(patch) {
  try { var r = await run('正在保存…', function () { return putConfig(patch); }); absorbCfg(r); toast('已保存', 'ok'); return true; } catch (e) { return false; }
}
function hsv2hex(h, s, v) {
  var f = function (n) { var k = (n + h / 60) % 6; return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255); };
  return rgb2hex(f(5), f(3), f(1));
}
function rgb2hex(r, g, b) { return '#' + [r, g, b].map(function (x) { return ('0' + Math.max(0, Math.min(255, x | 0)).toString(16)).slice(-2); }).join(''); }
function hex2rgb(h) { return [1, 3, 5].map(function (i) { return parseInt(h.substr(i, 2), 16); }); }
function rgb2hsv(c) {
  var r = c[0] / 255, g = c[1] / 255, b = c[2] / 255, mx = Math.max(r, g, b), d = mx - Math.min(r, g, b), h = 0;
  if (d) h = mx === r ? ((g - b) / d + 6) % 6 : (mx === g ? (b - r) / d + 2 : (r - g) / d + 4);
  return [h * 60, mx ? d / mx : 0, mx];
}
/** RGB 颜色面板：返回 "#rrggbb" / "#rrggbb,#rrggbb" 或 null */
function colorPicker() {
  var cur = accentColors(), cols = [cur[0], '#8b5cf6'], which = 0, grad = false, hsv = rgb2hsv(hex2rgb(cols[0]));
  var sv = el('div', { class: 'cp-sv' }, el('i')), hue = el('input', { type: 'range', class: 'cp-hue', min: '0', max: '359', 'aria-label': '色相' });
  var nums = ['R', 'G', 'B'].map(function (n) { return el('input', { class: 'inp', type: 'number', min: '0', max: '255', 'aria-label': n }); });
  var hex = el('input', { class: 'inp', maxlength: '7', 'aria-label': '十六进制颜色' });
  var prev = el('div', { class: 'cp-prev' });
  var stops = el('div', { class: 'seg' });
  var gsw = toggleSwitch(false, function (v) { grad = v; if (!v) pick(0); paint(); });
  function paint(skip) {
    cols[which] = hsv2hex(hsv[0], hsv[1], hsv[2]);
    sv.style.backgroundColor = hsv2hex(hsv[0], 1, 1);
    sv.firstChild.style.left = hsv[1] * 100 + '%'; sv.firstChild.style.top = (1 - hsv[2]) * 100 + '%';
    hue.value = String(Math.round(hsv[0]));
    var c = hex2rgb(cols[which]);
    nums.forEach(function (n, i) { if (skip !== n) n.value = c[i]; });
    if (skip !== hex) hex.value = cols[which];
    prev.style.background = accentCss(grad ? cols.join(',') : cols[0]);
    stops.style.display = grad ? '' : 'none';
    Array.prototype.forEach.call(stops.children, function (b, i) { b.classList.toggle('on', i === which); });
  }
  function pick(i) { which = i; hsv = rgb2hsv(hex2rgb(cols[i])); paint(); }
  ['起始色', '结束色'].forEach(function (t, i) { stops.appendChild(el('button', { type: 'button', text: t, onclick: function () { pick(i); } })); });
  function drag(e) {
    var r = sv.getBoundingClientRect();
    hsv[1] = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)); hsv[2] = 1 - Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)); paint();
  }
  sv.addEventListener('pointerdown', function (e) { sv.setPointerCapture(e.pointerId); drag(e); sv.onpointermove = drag; });
  sv.addEventListener('pointerup', function () { sv.onpointermove = null; });
  hue.oninput = function () { hsv[0] = +hue.value; paint(); };
  nums.forEach(function (n) { n.oninput = function () { hsv = rgb2hsv(hex2rgb(rgb2hex(+nums[0].value, +nums[1].value, +nums[2].value))); paint(n); }; });
  hex.oninput = function () { if (/^#[0-9a-f]{6}$/i.test(hex.value)) { hsv = rgb2hsv(hex2rgb(hex.value)); paint(hex); } };
  paint();
  var body = el('div', { class: 'cp' }, sv, hue,
    el('div', { class: 'cp-row' }, prev, el('label', null, 'R', nums[0]), el('label', null, 'G', nums[1]), el('label', null, 'B', nums[2])),
    el('div', { class: 'cp-row' }, el('label', { style: 'flex:1' }, 'HEX', hex), el('span', { text: '渐变色' }), gsw), stops);
  return dialog({ title: '添加主题色', body: body, ok: '使用此颜色', check: function () { return grad ? cols.join(',') : cols[0]; } });
}
function accentPicker() {
  var box = el('div', { class: 'accs' });
  /* 点击自定义主题色下方的文字 → 原地编辑：回车 / 点别处保存，Esc 取消，留空恢复默认名称 */
  function rename(label, val, fallback) {
    var old = (S.cfg.accentNames || {})[val] || '';
    var inp = el('input', { class: 'acc-inp', maxlength: '12', 'aria-label': '主题名称', placeholder: fallback, enterkeyhint: 'done' });
    inp.value = old || fallback;
    var done = false;
    async function finish(save) {
      if (done) return; done = true;
      var v = inp.value.trim();
      if (v === fallback) v = '';
      if (save && v !== old) {
        var names = Object.assign({}, S.cfg.accentNames);
        if (v) names[val] = v; else delete names[val];
        await saveGlobal({ accentNames: names });
      }
      if (inp.isConnected) draw();
    }
    inp.addEventListener('keydown', function (e) {
      e.stopPropagation(); // Esc 只取消编辑，不关闭设置页
      if (e.isComposing || e.keyCode === 229) return; // 输入法选词中的回车 / Esc 不处理
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    inp.addEventListener('blur', function () { finish(true); });
    label.replaceWith(inp);
    inp.focus(); inp.select();
  }
  function draw() {
    box.innerHTML = '';
    var custom = S.cfg.accents || [], names = S.cfg.accentNames || {};
    function item(name, val, isCustom) {
      var on = (S.cfg.accent || DEF_ACCENT).toLowerCase() === val.toLowerCase();
      var it = el('div', { class: 'acc' + (on ? ' on' : '') },
        el('button', { type: 'button', class: 'acc-sw', 'aria-label': name, style: 'background:' + accentCss(val), onclick: async function () {
          var old = S.cfg.accent; applyAccent(val); draw();
          if (!await saveGlobal({ accent: val })) { applyAccent(old); draw(); }
        } }, on ? icon('check') : null),
        isCustom ? el('button', { type: 'button', class: 'acc-name', title: name + '（点击重命名）', 'aria-label': '重命名 ' + name, onclick: function (e) { rename(e.currentTarget, val, isCustom); } }, name)
          : el('span', { text: name }));
      if (isCustom) it.appendChild(el('button', { type: 'button', class: 'acc-x', title: '移除', 'aria-label': '移除', onclick: async function () { if (await saveGlobal({ accents: custom.filter(function (x) { return x !== val; }) })) draw(); } }, icon('x')));
      box.appendChild(it);
    }
    ACCENTS.forEach(function (a) { item(a[0], a[1]); });
    custom.forEach(function (c, i) { var def = '自定义 ' + (i + 1); item(names[c] || def, c, def); });
    box.appendChild(el('div', { class: 'acc' }, el('button', { type: 'button', class: 'acc-sw add', 'aria-label': '添加主题', onclick: async function () {
      var c = await colorPicker(); if (!c) return;
      var list = custom.filter(function (x) { return x !== c; }).concat(c).slice(-16);
      applyAccent(c);
      await saveGlobal({ accent: c, accents: list }); draw();
    }, text: '+' }), el('span', { text: '添加主题' })));
  }
  draw();
  box.redraw = draw;
  return box;
}
function soundControls() {
  var cur = ls('gp_snd_src') || 'p1';
  var extra = el('div', { class: 'snd-extra' });
  var sel = el('select', { class: 'inp' });
  Object.keys(TONE_NAMES).forEach(function (k) { sel.appendChild(el('option', { value: k, text: TONE_NAMES[k] })); });
  sel.value = cur;
  var file = el('input', { type: 'file', accept: 'audio/*', hidden: true });
  file.onchange = async function () {
    var f = file.files[0]; if (!f) return;
    if (f.size > 8 * 1048576) { toast('提示音文件请小于 8 MB', 'err'); return; }
    await sndDB('readwrite', f); ls('gp_snd_name', f.name); paintExtra(); toast('已选择提示音', 'ok');
  };
  function paintExtra() {
    extra.innerHTML = '';
    var v = sel.value;
    if (v === 'local') extra.appendChild(el('button', { class: 'btn', type: 'button', onclick: function () { file.click(); } }, icon('upload'), ls('gp_snd_name') || '选择本地文件'));
    if (v === 'drive') extra.appendChild(el('button', { class: 'btn', type: 'button', onclick: async function () { var f = await pickDriveAudio(); if (!f) return; ls('gp_snd_id', f.id); ls('gp_snd_dname', f.n); paintExtra(); } }, icon('folder'), ls('gp_snd_dname') || '从云盘选择'));
    if (v === 'url') { var u = el('input', { class: 'inp', type: 'url', placeholder: 'https://…/sound.mp3' }); u.value = ls('gp_snd_url') || ''; u.onchange = function () { ls('gp_snd_url', u.value.trim()); }; extra.appendChild(u); }
    extra.appendChild(el('button', { class: 'btn', type: 'button', onclick: function () { playDoneSound(); } }, icon('play'), '试听'));
  }
  sel.onchange = function () { ls('gp_snd_src', sel.value); paintExtra(); if (TONES[sel.value]) playTone(sel.value); };
  paintExtra();
  return el('div', { class: 'snd' }, sel, extra, file);
}
/** 从网盘选择音频文件 */
function pickDriveAudio() {
  return new Promise(function (resolve) {
    var m = openMask(), list = el('div', { class: 'plist' }), done = false;
    function fin(v) { if (done) return; done = true; m.close(); resolve(v); }
    async function nav(dir, parents) {
      try {
        var d = await api('list?dir=' + dir);
        list.innerHTML = '';
        if (parents.length) list.appendChild(el('div', { class: 'pi', onclick: function () { nav(parents[parents.length - 1], parents.slice(0, -1)); } }, icon('chevup'), el('span', { text: '返回上一级' })));
        d.items.filter(function (x) { return x.t === 'd' || ftype(x.n) === 'audio'; }).forEach(function (x) {
          list.appendChild(el('div', { class: 'pi', onclick: function () { if (x.t === 'd') nav(x.id, parents.concat(dir)); else fin(x); } }, icon(x.t === 'd' ? 'folder' : 'music'), el('span', { text: x.n })));
        });
        if (!list.children.length) list.appendChild(el('div', { class: 'pe', text: '这里没有音频文件' }));
      } catch (e) { toast(e.message, 'err'); }
    }
    m.appendChild(el('div', { class: 'dlg' }, el('div', { class: 'dh', text: '选择云盘音频' }), el('div', { class: 'db' }, list), el('div', { class: 'df' }, el('button', { class: 'btn', text: '取消', onclick: function () { fin(null); } }))));
    m.esc = function () { fin(null); };
    nav('root', []);
  });
}
var STORE_CATS = [['img', '图片', '#0a7aff'], ['video', '视频', '#6d12d6'], ['audio', '音频', '#a259e6'], ['doc', '文档', '#2ba84a'], ['apk', '安装包', '#fbbf24'], ['zip', '压缩包', '#fb8c2e'], ['trash', '回收站', '#ea580c'], ['other', '其他文件', '#3f4566']];
function paintStorage(box, st) {
  var by = st.by || {}, total = STORE_CATS.reduce(function (s, c) { return s + (by[c[0]] || 0); }, 0);
  box.innerHTML = '';
  box.appendChild(el('div', { class: 'st-total' }, el('b', { text: fmtSize(total) }), el('span', { text: st.files + ' 个文件 · ' + st.folders + ' 个文件夹' })));
  var bar = el('div', { class: 'st-bar' });
  STORE_CATS.forEach(function (c) { if (by[c[0]]) bar.appendChild(el('i', { title: c[1] + ' ' + fmtSize(by[c[0]]), style: 'flex:' + by[c[0]] / total + ' 1 0;background:' + c[2] })); });
  box.appendChild(bar);
  box.appendChild(el('div', { class: 'st-list' }, STORE_CATS.map(function (c) { return el('div', null, el('i', { style: 'background:' + c[2] }), el('span', { text: c[1] }), el('b', { text: fmtSize(by[c[0]] || 0) })); })));
}
function aboutBlock() {
  return el('div', { class: 'about' }, brandLogoNode(), el('div', { class: 'ab-n', text: 'Gitpan' }), el('div', { class: 'ab-v', text: VER }),
    el('p', { text: 'Gitpan 是一个把 GitHub 私有仓库当作网盘的开源项目：部署在 Cloudflare Workers 上，支持大文件分片上传、在线预览与编辑、音视频播放、文件分享和回收站。' }),
    el('a', { class: 'btn pri', href: 'https://github.com/dazzlingcomputer/gitpan', target: '_blank', rel: 'noopener noreferrer' }, icon('github'), '打开项目地址'));
}
function applyUbSize() { document.body.classList.toggle('ub-large', ls('gp_ubsize') === 'large'); }
applyUbSize();
