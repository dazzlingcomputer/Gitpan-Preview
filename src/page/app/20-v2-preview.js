/* ================= 2.0.0：代码高亮 / Markdown / 在线编辑 ================= */
var BT = String.fromCharCode(96);
function escH(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
var KW = {
  js: 'const let var function return if else for while do switch case break continue new class extends super this typeof instanceof in of import export from default async await yield try catch finally throw delete void null undefined true false static get set interface type enum implements public private protected readonly as declare namespace',
  py: 'def class return if elif else for while break continue pass import from as with try except finally raise lambda yield global nonlocal assert del in is not and or None True False async await self match case',
  c: 'int char float double long short unsigned signed void struct union enum typedef static const extern volatile register return if else for while do switch case default break continue goto sizeof auto bool true false NULL nullptr class public private protected virtual template typename namespace using new delete this try catch throw include define ifdef ifndef endif pragma',
  java: 'abstract boolean break byte case catch char class const continue default do double else enum extends final finally float for if implements import instanceof int interface long native new package private protected public return short static super switch synchronized this throw throws try void volatile while var record null true false val fun override object when',
  go: 'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var nil true false string int bool error byte rune',
  rs: 'as break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while async await dyn',
  sh: 'if then else elif fi for while until do done case esac function return in select echo export local read cd exit set unset source sudo',
  sql: 'select from where insert into values update set delete create table drop alter join left right inner outer on group by order having limit offset as and or not null is in like between union all distinct primary key foreign references index view begin commit'
};
var LANG = { js: 'js', mjs: 'js', cjs: 'js', ts: 'js', tsx: 'js', jsx: 'js', json: 'js', javascript: 'js', typescript: 'js', py: 'py', python: 'py', pyw: 'py', c: 'c', h: 'c', cpp: 'c', hpp: 'c', cc: 'c', cxx: 'c', cs: 'c', 'c++': 'c', java: 'java', kt: 'java', swift: 'java', php: 'js', dart: 'java', go: 'go', rs: 'rs', rust: 'rs', rb: 'py', sh: 'sh', bash: 'sh', zsh: 'sh', bat: 'sh', ps1: 'sh', yml: 'sh', yaml: 'sh', toml: 'sh', ini: 'sh', conf: 'sh', sql: 'sql', html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', vue: 'xml', css: 'css', scss: 'css', less: 'css' };
function span(c, s) { return '<span class="' + c + '">' + escH(s) + '</span>'; }
function scan(src, re, fn) {
  var out = '', last = 0, m;
  while ((m = re.exec(src))) {
    if (!m[0]) { re.lastIndex++; continue; }
    out += escH(src.slice(last, m.index)) + fn(m);
    last = re.lastIndex;
  }
  return out + escH(src.slice(last));
}
function highlight(src, ext) {
  var l = LANG[String(ext).toLowerCase()];
  if (!l || src.length > 400000) return escH(src);
  if (l === 'xml') return scan(src, /(<!--[\s\S]*?-->)|(<\/?[A-Za-z][\w:-]*|\/?>)|("[^"]*"|'[^']*')|([A-Za-z_:][\w:-]*(?==))/g, function (m) { return span(m[1] ? 'hc' : (m[2] ? 'hk' : (m[3] ? 'hs' : 'hf')), m[0]); });
  if (l === 'css') return scan(src, /(\/\*[\s\S]*?\*\/)|("[^"]*"|'[^']*')|(@[\w-]+)|([\w-]+(?=\s*:[^{}]*[;}]))|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|em|rem|%|s|ms|vh|vw|deg)?)/g, function (m) { return span(m[1] ? 'hc' : (m[2] ? 'hs' : (m[3] ? 'hk' : (m[4] ? 'hf' : 'hn'))), m[0]); });
  var kw = {}; KW[l].split(' ').forEach(function (w) { kw[w] = 1; });
  var com = l === 'py' || l === 'sh' ? '#[^\\n]*' : (l === 'sql' ? '--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/' : '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/' + (l === 'c' ? '|^[ \\t]*#[a-z]+' : ''));
  var str = (l === 'py' ? '"""[\\s\\S]*?"""|\'\'\'[\\s\\S]*?\'\'\'|' : '') + '"(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'' + (l === 'js' || l === 'go' ? '|' + BT + '(?:\\\\.|[^' + BT + '\\\\])*' + BT : '');
  var re = new RegExp('(' + com + ')|(' + str + ')|(\\b\\d[\\w.]*)|([A-Za-z_$][\\w$]*)(\\s*\\()?|(@[\\w.]+)', 'gm');
  return scan(src, re, function (m) {
    if (m[1]) return span('hc', m[1]);
    if (m[2]) return span('hs', m[2]);
    if (m[3]) return span('hn', m[3]);
    if (m[4]) { var w = m[4], isKw = kw[l === 'sql' ? w.toLowerCase() : w]; return (isKw ? span('hk', w) : (m[5] ? span('hf', w) : escH(w))) + escH(m[5] || ''); }
    return span('hm', m[0]);
  });
}
/* GitHub 资源经由 Cloudflare（Worker）代理读取，部分地区无法直连 GitHub 时也能显示 */
function ghProxy(u) {
  if (!/^https:\/\/(github\.com|([a-z0-9-]+\.)*githubusercontent\.com)\//i.test(u)) return '';
  return (S.share ? '/api/s/gh?s=' + S.share.id + '&u=' : '/api/gh?u=') + encodeURIComponent(u.replace(/&amp;/g, '&'));
}
/* ---- Markdown（先整体转义，再按语法生成有限的标签，避免注入） ---- */
function mdInline(s) {
  var codes = [];
  s = s.replace(new RegExp(BT + '+([^' + BT + ']+)' + BT + '+', 'g'), function (_, c) { codes.push('<code>' + escH(c) + '</code>'); return '\u0001' + (codes.length - 1) + '\u0001'; });
  s = escH(s);
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, function (_, alt, u) { var px = ghProxy(u); return px ? '<img loading="lazy" alt="' + alt + '" src="' + px + '">' : /^(data:image\/|\/)/.test(u) ? '<img alt="' + alt + '" src="' + u + '">' : (/^https?:/i.test(u) ? '<a href="' + u + '" target="_blank" rel="noopener noreferrer">🖼 ' + (alt || '图片') + '</a>' : alt); });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, function (_, t, u) { return /^(https?:|mailto:|#)/i.test(u) ? '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + t + '</a>' : t; });
  s = s.replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, function (_, a, b) { return '<strong>' + (a || b) + '</strong>'; }).replace(/\*([^*\n]+)\*/g, '<em>$1</em>').replace(/~~([^~]+)~~/g, '<del>$1</del>');
  return s.replace(/\u0001(\d+)\u0001/g, function (_, i) { return codes[+i]; });
}
function mdRender(src, depth) {
  var L = String(src).replace(/\r\n?/g, '\n').split('\n'), out = [], i = 0;
  var fence = new RegExp('^\\s*(' + BT + BT + BT + '+|~~~+)\\s*([\\w+#-]*)');
  var isList = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  function cells(r) { return r.trim().replace(/^\||\|$/g, '').split('|'); }
  while (i < L.length) {
    var l = L[i], m;
    if ((m = fence.exec(l))) {
      var buf = []; i++;
      while (i < L.length && L[i].trim().indexOf(m[1]) !== 0) buf.push(L[i++]);
      i++; out.push('<pre><code>' + highlight(buf.join('\n'), m[2]) + '</code></pre>'); continue;
    }
    if (!l.trim()) { i++; continue; }
    if ((m = /^(#{1,6})\s+(.*)$/.exec(l))) { out.push('<h' + m[1].length + '>' + mdInline(m[2].replace(/\s#+\s*$/, '')) + '</h' + m[1].length + '>'); i++; continue; }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { out.push('<hr>'); i++; continue; }
    if (/^\s*>/.test(l)) {
      var q = [];
      while (i < L.length && /^\s*>/.test(L[i])) q.push(L[i++].replace(/^\s*>\s?/, ''));
      out.push('<blockquote>' + ((depth || 0) < 5 ? mdRender(q.join('\n'), (depth || 0) + 1) : escH(q.join(' '))) + '</blockquote>'); continue;
    }
    if (l.indexOf('|') >= 0 && i + 1 < L.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(L[i + 1])) {
      var head = cells(l); i += 2; var rows = [];
      while (i < L.length && L[i].indexOf('|') >= 0 && L[i].trim()) rows.push(cells(L[i++]));
      out.push('<div class="mdt"><table><thead><tr>' + head.map(function (c) { return '<th>' + mdInline(c.trim()) + '</th>'; }).join('') + '</tr></thead><tbody>' + rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + mdInline(c.trim()) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>'); continue;
    }
    if (isList.test(l)) {
      var stack = [];
      while (i < L.length) {
        var mm = isList.exec(L[i]);
        if (!mm) { if (L[i].trim() && /^\s{2,}/.test(L[i])) { out.push(' ' + mdInline(L[i].trim())); i++; continue; } break; }
        var ind = mm[1].length, tag = /\d/.test(mm[2]) ? 'ol' : 'ul';
        while (stack.length && ind < stack[stack.length - 1].ind) out.push('</li></' + stack.pop().tag + '>');
        if (!stack.length || ind > stack[stack.length - 1].ind) { stack.push({ ind: ind, tag: tag }); out.push('<' + tag + '><li>'); }
        else out.push('</li><li>');
        var tx = mm[3], task = /^\[([ xX])\]\s+/.exec(tx);
        out.push((task ? '<input type="checkbox" disabled' + (task[1] !== ' ' ? ' checked' : '') + '> ' : '') + mdInline(task ? tx.slice(task[0].length) : tx));
        i++;
      }
      while (stack.length) out.push('</li></' + stack.pop().tag + '>');
      continue;
    }
    var para = [l]; i++;
    while (i < L.length && L[i].trim() && !fence.test(L[i]) && !/^(#{1,6}\s|\s*>)/.test(L[i]) && !isList.test(L[i])) para.push(L[i++]);
    out.push('<p>' + para.map(mdInline).join('<br>') + '</p>');
  }
  return out.join('');
}
/* ---- 在线编辑保存：走与上传相同的分片接口，用 replaceId 原位覆盖 ---- */
async function saveText(it, text) {
  var bytes = new TextEncoder().encode(text), id = uid(), shas = [];
  for (var from = 0; from < bytes.length; from += CHUNK) {
    var part = new Blob([bytes.subarray(from, from + CHUNK)]);
    var b64 = await readB64(part);
    var r = await fetch('/api/upload/blob', { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: b64 });
    var d = await r.json().catch(function () { return {}; });
    if (!r.ok || !d.sha) throw new Error(d.error || '保存失败');
    shas.push(d.sha);
  }
  await api('upload/finish', { json: { id: id, name: it.n, size: bytes.length, shas: shas, replaceId: it.id, parent: 'root' } });
  return { id: id, n: it.n, s: bytes.length, t: 'f', m: Date.now() };
}
/** 文本 / 代码 / Markdown 预览；返回清理函数（附带 editing() / canLeave() 供预览窗口判断能否离开） */
/* “.ts” 既可能是 TypeScript 源码，也可能是 MPEG-TS 视频：按文件内容区分（188 字节包的同步字节 0x47，且含有文本里不会出现的 0 字节） */
function isMpegTs(buf) {
  var b = new Uint8Array(buf);
  return b.length >= 564 && b[0] === 0x47 && b[188] === 0x47 && b[376] === 0x47 && b.subarray(0, 564).indexOf(0) >= 0;
}
function textPreview(it, wrap, head, dlBtn, ready, fail, alive, asVideo) {
  var LIM = 512 * 1024, EDIT_LIM = 2 * 1048576;
  var ext = extOf(it.n), isMd = ext === 'md' || ext === 'markdown';
  var tools = el('div', { class: 'pvtools' }), editing = false, text = '', truncated = false, cur = null;
  var bom = false, opening = false, dead = false, saving = false;
  function hasBom(buf) { var b = new Uint8Array(buf); return b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf; }
  function lf(s) { return s.replace(/\r\n?/g, '\n'); }
  function dirty() { return !!cur && cur.value() !== lf(text); }
  function canLeave() { return !editing || !dirty() || window.confirm(saving ? '正在保存中。现在关闭的话，一旦保存失败，修改将丢失。确定关闭？' : '放弃未保存的修改？'); }
  head.insertBefore(tools, dlBtn);
  var mode = ls('gp_mdmode') === 'raw' ? 'raw' : 'md';
  wrap.classList.add('txtw');
  function show() {
    wrap.innerHTML = '';
    if (isMd && mode === 'md') { var d = el('div', { class: 'mdv' }); d.innerHTML = mdRender(text); wrap.appendChild(d); }
    else { var pre = el('pre', { class: 'hl' }); pre.innerHTML = highlight(text, ext); wrap.appendChild(pre); }
    if (truncated) wrap.appendChild(el('div', { class: 'note', text: '文件较大，仅显示前 512 KB' }));
    paintTools();
  }
  function paintTools() {
    tools.innerHTML = '';
    if (editing) return;
    if (isMd) {
      var seg = el('div', { class: 'seg mdseg' });
      [['md', 'Markdown'], ['raw', '纯文本']].forEach(function (o) { seg.appendChild(el('button', { type: 'button', class: mode === o[0] ? 'on' : '', text: o[1], onclick: function () { mode = o[0]; ls('gp_mdmode', mode); show(); } })); });
      tools.appendChild(seg);
    }
    if (!S.share && !it.virt && it.s <= EDIT_LIM) tools.appendChild(el('button', { class: 'ib', title: '编辑', 'aria-label': '编辑', onclick: edit }, icon('pencil')));
  }
  async function edit() {
    if (opening || editing) return;
    opening = true;
    try {
      if (truncated) {
        var r = await fetch(fileURL(it.id)); if (!r.ok) throw new Error('读取失败');
        var full = await r.arrayBuffer();
        bom = hasBom(full); text = new TextDecoder('utf-8').decode(full); truncated = false;
      }
      if (text.indexOf('\ufffd') >= 0) { toast('该文件不是 UTF-8 文本，为避免损坏内容不支持在线编辑', 'err'); return; }
    } catch (e) { toast(e.message, 'err'); return; }
    finally { opening = false; }
    if (dead || !alive()) return; // 读取期间已切换文件或关闭预览
    var ratio = scrollRatio();
    editing = true;
    var crlf = /\r\n/.test(text) && !/(^|[^\r])\n/.test(text); // 全部为 CRLF 的文件，保存时保持原换行
    var ed = codeEditor({ text: text, ext: ext, onSave: save });
    cur = ed;
    wrap.innerHTML = ''; wrap.appendChild(ed.el); ed.enter(ratio);
    tools.innerHTML = '';
    head.classList.add('editing'); // 编辑时隐藏下载 / 关闭按钮，取消与保存位于标题栏最右侧
    var cancelBtn = el('button', { class: 'btn sm', type: 'button', text: '取消', onclick: function () { if (canLeave()) leave(); } });
    var saveBtn = el('button', { class: 'btn sm pri', type: 'button', onclick: save }, icon('save'), '保存');
    function lock(on) { ed.lock(on); cancelBtn.disabled = saveBtn.disabled = on; }
    function leave() { var r = ed.ratio(); editing = false; ed.destroy(); cur = null; head.classList.remove('editing'); show(); setRatio(r); }
    async function save() {
      if (saving || cur !== ed) return;
      saving = true; lock(true);
      try {
        var v = ed.value(), out = crlf ? v.replace(/\n/g, '\r\n') : v;
        var nit = await run('正在保存到云盘…', function () { return saveText(it, bom ? '\ufeff' + out : out); });
        Object.assign(it, nit); text = out;
        var info = head.querySelector('.pvt small');
        if (info) info.textContent = info.textContent.replace(/^[^·]*?(?= ·|$)/, fmtSize(nit.s));
        if (!dead) leave();
        toast('已保存', 'ok'); reload();
      } catch (e) {} finally { saving = false; if (cur === ed) lock(false); }
    }
    tools.appendChild(cancelBtn);
    tools.appendChild(saveBtn);
  }
  function scroller() { return wrap.querySelector('pre.hl, .mdv'); }
  function scrollRatio() { var s = scroller(); if (!s) return 0; var max = s.scrollHeight - s.clientHeight; return max > 0 ? s.scrollTop / max : 0; }
  function setRatio(r) { var s = scroller(); if (s) s.scrollTop = (s.scrollHeight - s.clientHeight) * r; }
  fetch(fileURL(it.id), it.s ? { headers: { Range: 'bytes=0-' + (LIM - 1) } } : {}).then(function (r) {
    if (!r.ok) throw new Error('读取失败（' + r.status + '）');
    return r.arrayBuffer();
  }).then(function (buf) {
    if (!alive()) return;
    if (ext === 'ts' && asVideo && isMpegTs(buf)) { asVideo(); return; }
    truncated = it.s > LIM; bom = hasBom(buf); text = new TextDecoder('utf-8').decode(buf);
    show(); ready();
  }).catch(function (e) { fail(e.message); });
  function cleanup() { dead = true; if (cur) cur.destroy(); head.classList.remove('editing'); tools.remove(); }
  cleanup.editing = function () { return editing; };
  cleanup.canLeave = canLeave;
  return cleanup;
}
