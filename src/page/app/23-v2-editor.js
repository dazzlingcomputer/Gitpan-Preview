/* ================= 2.0.0(pre_release_2)：代码编辑器（高亮 + 行号 + 语法错误波浪线） =================
 * 编辑层结构：高亮层（在文档流中决定尺寸）+ 错误层（透明文字，只画红色波浪线）+ 透明文字的 textarea（负责输入与光标）。
 * 三层使用完全一致的字体 / 内边距 / 换行规则，滚动由同一个外层容器承担，因此天然对齐。
 * JavaScript 使用 acorn 解析器（首次编辑时从 /gp-lint.js 加载），其它语言使用内置的结构检查。 */
var LINT_LOADING = null;
function loadAcorn() {
  if (window.acorn) return Promise.resolve(window.acorn);
  if (LINT_LOADING) return LINT_LOADING;
  LINT_LOADING = new Promise(function (res) {
    var s = el('script', { src: '/gp-lint.js' });
    s.onload = function () { res(window.acorn || null); };
    s.onerror = function () { LINT_LOADING = null; res(null); };
    document.head.appendChild(s);
  });
  return LINT_LOADING;
}
function lintErr(list, from, to, msg) { if (list.length < 50) list.push({ from: Math.max(0, from), to: Math.max(from + 1, to), msg: msg }); }
/* ---- JSON ---- */
function lintJson(src) {
  var i = 0, n = src.length, out = [];
  function ws() { while (i < n && /[ \t\r\n\ufeff]/.test(src[i])) i++; }
  function bad(msg, a, b) { lintErr(out, a == null ? Math.min(i, n - 1) : a, b == null ? (a == null ? i + 1 : a + 1) : b, msg); throw 0; }
  function str() {
    var s = i; i++;
    while (i < n) {
      var c = src[i];
      if (c === '"') { i++; return; }
      if (c === '\n') bad('字符串没有结束', s, i);
      if (c === '\\') { if (!/["\\\/bfnrtu]/.test(src[i + 1] || '')) bad('无效的转义字符', i, i + 2); i += 2; continue; }
      if (c < ' ') bad('字符串中包含未转义的控制字符');
      i++;
    }
    bad('字符串没有结束', s, n);
  }
  function val(depth) {
    ws();
    if (depth > 400) bad('嵌套层级过深');
    var c = src[i];
    if (c === '{' || c === '[') {
      var close = c === '{' ? '}' : ']', open = i; i++; ws();
      if (src[i] === close) { i++; return; }
      for (;;) {
        ws();
        if (c === '{') {
          if (src[i] !== '"') bad(src[i] === close ? '多余的逗号' : '对象的键必须使用双引号');
          str(); ws();
          if (src[i] !== ':') bad('缺少冒号 “:”');
          i++;
        }
        val(depth + 1); ws();
        if (src[i] === ',') { var comma = i; i++; ws(); if (src[i] === close) bad('多余的逗号（JSON 不允许尾随逗号）', comma, comma + 1); continue; }
        if (src[i] === close) { i++; return; }
        if (i >= n) bad('缺少 “' + close + '”', open, open + 1);
        bad('缺少逗号或 “' + close + '”');
      }
    }
    if (c === '"') { str(); return; }
    var m = /^(true|false|null|-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?)/.exec(src.substr(i, 64));
    if (m) { i += m[0].length; return; }
    bad(i >= n ? 'JSON 意外结束' : '无法识别的值（字符串请用双引号）');
  }
  try { ws(); if (i < n) { val(0); ws(); if (i < n) bad('JSON 之后出现多余内容'); } } catch (e) {}
  return out;
}
/* ---- 括号 / 字符串 / 注释 ---- */
var PAIR = { ')': '(', ']': '[', '}': '{' };
function lintStruct(src, o) {
  var out = [], st = [], i = 0, n = src.length, last = '';
  function lineEnd(p) { var e = src.indexOf('\n', p); return e < 0 ? n : e; }
  while (i < n) {
    var c = src[i], d = src[i + 1];
    var top = st.length ? st[st.length - 1] : null;
    if (top && top.c === 'T') { // 模板字符串内部
      if (c === '\\') { i += 2; continue; }
      if (c === BT) { st.pop(); i++; last = 'a'; continue; }
      if (c === '$' && d === '{') { st.push({ c: '{', at: i + 1, tpl: true }); i += 2; last = '{'; continue; }
      i++; continue;
    }
    if ((o.slash && c === '/' && d === '/') || (o.hash && c === '#' && (!o.sh || i === 0 || /\s/.test(src[i - 1])))) { i = lineEnd(i); continue; }
    if (o.dash && c === '-' && d === '-') { i = lineEnd(i); continue; }
    if (o.block && c === '/' && d === '*') {
      var e = src.indexOf('*/', i + 2);
      if (e < 0) { lintErr(out, i, i + 2, '注释没有结束（缺少结束标记 */）'); break; }
      i = e + 2; continue;
    }
    if (o.triple && (c === '"' || c === "'") && d === c && src[i + 2] === c) {
      var t3 = src.indexOf(c + c + c, i + 3);
      if (t3 < 0) { lintErr(out, i, i + 3, '多行字符串没有结束'); break; }
      i = t3 + 3; last = 'a'; continue;
    }
    if (c === '"' || (c === "'" && !o.noSingle)) {
      var j = i + 1, closed = false;
      while (j < n) {
        if (src[j] === '\\' && !(o.sh && c === "'")) { j += 2; continue; }
        if (src[j] === c) { closed = true; break; }
        if (src[j] === '\n' && !o.multi) break;
        j++;
      }
      if (!closed) {
        if (o.lax) { i++; continue; }
        lintErr(out, i, lineEnd(i), '字符串没有结束（缺少 ' + c + '）'); i = o.multi ? n : lineEnd(i); continue;
      }
      i = j + 1; last = 'a'; continue;
    }
    if (o.tpl && c === BT) { st.push({ c: 'T', at: i }); i++; continue; }
    if (o.regex && c === '/' && (!last || /[(,=:\[!&|?{};+\-*%<>^~]/.test(last))) {
      var k = i + 1, cls = false, ok = false;
      for (; k < n && src[k] !== '\n'; k++) {
        if (src[k] === '\\') { k++; continue; }
        if (src[k] === '[') cls = true; else if (src[k] === ']') cls = false; else if (src[k] === '/' && !cls) { ok = true; break; }
      }
      if (ok) { i = k + 1; last = 'a'; continue; }
    }
    if (!o.nobr) {
      if (c === '(' || c === '[' || c === '{') st.push({ c: c, at: i });
      else if (PAIR[c]) {
        if (top && top.c === PAIR[c]) st.pop();
        else if (st.length > 1 && st[st.length - 2].c === PAIR[c]) { lintErr(out, top.at, top.at + 1, '“' + top.c + '” 没有闭合'); st.pop(); st.pop(); }
        else lintErr(out, i, i + 1, '多余或不匹配的 “' + c + '”');
      }
    }
    if (!/\s/.test(c)) last = /[\w$]/.test(c) ? 'a' : c;
    i++;
  }
  st.forEach(function (x) { lintErr(out, x.at, x.at + 1, x.c === 'T' ? '模板字符串没有结束' : '“' + x.c + '” 没有闭合'); });
  return out;
}
/* ---- Python：缩进与冒号 ---- */
function lintPython(src) {
  var out = lintStruct(src, { hash: true, triple: true });
  if (out.length) return out;
  var clean = src.replace(/("""|''')[\s\S]*?\1/g, function (m) { return m.replace(/[^\n]/g, '_'); });
  var lines = clean.split('\n'), off = 0, depth = 0, cont = false, stack = [0], needIndent = false, stmt = '', stmtAt = 0, stmtEnd = 0;
  for (var i = 0; i < lines.length; i++) {
    var raw = lines[i], code = raw.replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|#.*$/g, function (m, s) { return s ? '_' : ''; });
    var trimmed = code.trim(), ind = /^[ \t]*/.exec(raw)[0];
    if (!depth && !cont) {
      if (trimmed) {
        if (ind.indexOf(' ') >= 0 && ind.indexOf('\t') >= 0) lintErr(out, off, off + ind.length, '缩进中混用了空格和 Tab');
        var w = ind.replace(/\t/g, '        ').length;
        if (needIndent) { if (w <= stack[stack.length - 1]) lintErr(out, off, off + raw.length, '这里需要缩进的代码块'); else stack.push(w); needIndent = false; }
        else if (w > stack[stack.length - 1]) lintErr(out, off, off + ind.length, '多余的缩进');
        else { while (stack.length > 1 && w < stack[stack.length - 1]) stack.pop(); if (w !== stack[stack.length - 1]) lintErr(out, off, off + Math.max(1, ind.length), '缩进与任何外层代码块都不一致'); }
        stmt = ''; stmtAt = off + ind.length;
      }
    }
    var colonAtTop = false;
    for (var k = 0; k < code.length; k++) {
      var ch = code[k];
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
      else if (ch === ':' && !depth) colonAtTop = true;
    }
    stmt += ' ' + trimmed; if (trimmed) stmtEnd = off + raw.length;
    if (colonAtTop) stmt += '\u0001';
    cont = /\\\s*$/.test(code);
    if (!depth && !cont && stmt.trim()) {
      var s = stmt.trim();
      if (/^(async\s+)?(if|elif|else|for|while|def|class|try|except|finally|with)\b/.test(s)) {
        if (s.indexOf('\u0001') < 0) lintErr(out, stmtAt, stmtEnd, '语句末尾缺少冒号 “:”');
        else needIndent = /:\u0001?$/.test(s);
      } else needIndent = /:\u0001$/.test(s) && /^(match|case)\b/.test(s);
      stmt = '';
    }
    off += raw.length + 1;
  }
  return out;
}
/* ---- HTML / XML：标签匹配 ---- */
var VOID_TAGS = { area: 1, base: 1, br: 1, col: 1, embed: 1, hr: 1, img: 1, input: 1, link: 1, meta: 1, source: 1, track: 1, wbr: 1, param: 1 };
var OPT_TAGS = { p: 1, li: 1, dt: 1, dd: 1, tr: 1, td: 1, th: 1, thead: 1, tbody: 1, tfoot: 1, option: 1, optgroup: 1, html: 1, head: 1, body: 1, colgroup: 1, rt: 1, rp: 1 };
function lintMarkup(src, html) {
  var out = [], st = [], re = /<!--|<!\[CDATA\[|<[!?][^>]*>|<\/\s*([A-Za-z][\w:.-]*)\s*>|<([A-Za-z][\w:.-]*)((?:\s+|[^\s"'>\/=]+|=|"[^"]*"|'[^']*'|\/(?!>))*)(\/?>)?/g, m;
  while ((m = re.exec(src))) {
    if (m[0] === '<!--' || m[0] === '<![CDATA[') {
      var end = m[0] === '<!--' ? '-->' : ']]>', e = src.indexOf(end, re.lastIndex);
      if (e < 0) { lintErr(out, m.index, m.index + m[0].length, '注释没有结束'); break; }
      re.lastIndex = e + 3; continue;
    }
    if (m[1]) {
      var name = html ? m[1].toLowerCase() : m[1], k = st.length - 1;
      while (k >= 0 && st[k].n !== name) k--;
      if (k < 0) lintErr(out, m.index, re.lastIndex, '多余的结束标签 </' + m[1] + '>');
      else { for (var j = st.length - 1; j > k; j--) if (!html || !OPT_TAGS[st[j].n]) lintErr(out, st[j].at, st[j].end, '<' + st[j].n + '> 没有闭合'); st.length = k; }
    } else if (m[2]) {
      var tn = html ? m[2].toLowerCase() : m[2];
      if (!m[4]) { var le = src.indexOf('\n', m.index); lintErr(out, m.index, le < 0 ? src.length : le, '标签 <' + m[2] + '> 不完整（检查 “>” 和引号）'); continue; }
      if (m[4] === '/>' || (html && VOID_TAGS[tn])) continue;
      if (html && (tn === 'script' || tn === 'style')) {
        var ce = src.toLowerCase().indexOf('</' + tn, re.lastIndex);
        if (ce < 0) { lintErr(out, m.index, re.lastIndex, '<' + tn + '> 没有闭合'); break; }
        re.lastIndex = ce; st.push({ n: tn, at: m.index, end: m.index + tn.length + 1 }); continue;
      }
      st.push({ n: tn, at: m.index, end: m.index + tn.length + 1 });
    }
  }
  st.forEach(function (x) { if (!html || !OPT_TAGS[x.n]) lintErr(out, x.at, x.end, '<' + x.n + '> 没有闭合'); });
  return out;
}
function lintYaml(src) {
  var out = [], off = 0, block = -1;
  src.split('\n').forEach(function (l) {
    var ind = /^\s*/.exec(l)[0];
    if (block >= 0 && (!l.trim() || ind.length > block)) { off += l.length + 1; return; }
    block = -1;
    if (/^ *\t/.test(l) && l.trim()) lintErr(out, off, off + ind.length, 'YAML 不允许使用 Tab 缩进');
    if (/(:|-)\s+[|>][+-]?\d*\s*(#.*)?$/.test(l)) block = ind.length;
    var v = /(?::|^\s*-)\s+(["'])/.exec(l);
    if (v) {
      var q = v[1], rest = l.slice(v.index + v[0].length), re = q === '"' ? /(^|[^\\])"/ : /'/;
      if (!re.test(rest)) lintErr(out, off + v.index + v[0].length - 1, off + l.length, '引号没有闭合');
    }
    off += l.length + 1;
  });
  return out;
}
function lintCss(src, plain) {
  var out = lintStruct(src, { block: true, slash: !plain });
  if (out.length || !plain) return out;
  var clean = src.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, function (m) { return m.replace(/[^\n]/g, '_'); });
  var re = /\{([^{}]*)\}/g, m;
  while ((m = re.exec(clean))) {
    var at = m.index + 1;
    m[1].split(';').forEach(function (d) {
      var t = d.trim(), lead = d.length - d.replace(/^\s+/, '').length;
      if (t) {
        if (t.indexOf(':') < 0) lintErr(out, at + lead, at + lead + t.length, '无效的声明（缺少 “:”）');
        else if (/\n\s*[a-z-]+\s*:(?!:)/i.test(t)) lintErr(out, at + lead, at + lead + t.indexOf('\n'), '缺少分号 “;”');
      }
      at += d.length + 1;
    });
  }
  return out;
}
async function lintCode(src, ext) {
  if (src.length > 600000) return [];
  if (ext === 'json') return lintJson(src);
  if (ext === 'js' || ext === 'mjs' || ext === 'cjs') {
    var ac = await loadAcorn();
    if (ac) {
      var opts = { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true };
      var parse = function (type) { try { ac.parse(src, Object.assign({ sourceType: type }, opts)); return null; } catch (e) { return e; } };
      var e1 = parse(ext === 'cjs' ? 'script' : 'module');
      if (e1 && ext === 'js' && !parse('script')) e1 = null;
      if (!e1) return [];
      if (!(src[e1.pos] === '<' && /<[A-Za-z>]/.test(src.substr(e1.pos, 2)))) {
        var from = Math.min(e1.pos, Math.max(0, src.length - 1)), word = /^[\w$]+/.exec(src.slice(from, from + 80));
        var msg = String(e1.message).replace(/\s*\(\d+:\d+\)$/, '').replace('Unexpected token', '意外的符号').replace('Unterminated string constant', '字符串没有结束').replace('Unterminated template', '模板字符串没有结束').replace('Unterminated comment', '注释没有结束');
        return [{ from: from, to: from + (word ? word[0].length : 1), msg: '语法错误：' + msg }];
      }
    }
    return lintStruct(src, { slash: true, block: true, tpl: true, regex: true, lax: true });
  }
  if (ext === 'ts') return lintStruct(src, { slash: true, block: true, tpl: true, regex: true });
  if (ext === 'jsx' || ext === 'tsx') return lintStruct(src, { slash: true, block: true, tpl: true, regex: true, lax: true });
  if (ext === 'css') return lintCss(src, true);
  if (ext === 'scss' || ext === 'less') return lintCss(src, false);
  if (ext === 'py' || ext === 'pyw') return lintPython(src);
  if (ext === 'html' || ext === 'htm') return lintMarkup(src, true);
  if (ext === 'xml' || ext === 'svg') return lintMarkup(src, false);
  if (ext === 'yml' || ext === 'yaml') return lintYaml(src);
  if (ext === 'c' || ext === 'h' || ext === 'cpp' || ext === 'hpp' || ext === 'cc' || ext === 'java' || ext === 'cs') return lintStruct(src, { slash: true, block: true });
  if (ext === 'go') return lintStruct(src, { slash: true, block: true, tpl: false, lax: true });
  if (ext === 'rs') return lintStruct(src, { slash: true, block: true, noSingle: true, multi: true });
  if (ext === 'kt' || ext === 'swift' || ext === 'dart' || ext === 'php') return lintStruct(src, { slash: true, block: true, lax: true });
  if (ext === 'sql') return lintStruct(src, { dash: true, block: true, multi: true });
  if (ext === 'sh' || ext === 'bash' || ext === 'zsh') return lintStruct(src, { hash: true, sh: true, multi: true, nobr: true });
  return [];
}
function errorLayer(src, errs) {
  var list = errs.slice().sort(function (a, b) { return a.from - b.from; }), out = '', pos = 0;
  list.forEach(function (e) {
    var a = Math.max(pos, Math.min(e.from, src.length)), b = Math.max(a, Math.min(e.to, src.length));
    var seg = src.slice(a, b);
    if (seg.indexOf('\n') >= 0) seg = seg.slice(0, seg.indexOf('\n'));
    out += escH(src.slice(pos, a)) + '<span class="lint" title="' + escH(e.msg) + '">' + escH(seg || ' ') + '</span>';
    pos = a + seg.length;
    if (!seg && src[pos] === '\n') out += '';
  });
  return out + escH(src.slice(pos)) + '\n ';
}
/** 创建编辑器；o = { text, ext, line（进入时首个可见行）, onSave } */
function codeEditor(o) {
  var ext = String(o.ext).toLowerCase(), wrapMode = !LANG[ext] || ext === 'md' || ext === 'markdown';
  var hl = el('pre', { class: 'ed-hl', 'aria-hidden': 'true' }), er = el('pre', { class: 'ed-err', 'aria-hidden': 'true' });
  var ta = el('textarea', { class: 'ed-ta', spellcheck: 'false', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', wrap: wrapMode ? 'soft' : 'off', 'aria-label': '编辑内容' });
  ta.value = o.text;
  var gut = el('pre', { class: 'ed-gut', 'aria-hidden': 'true' });
  var inner = el('div', { class: 'ed-inner' }, hl, er, ta);
  var scroller = el('div', { class: 'ed-scroll' }, wrapMode ? null : gut, inner);
  var stText = el('span', { class: 'ed-msg' }), stPos = el('span', { class: 'ed-pos' });
  var status = el('button', { class: 'ed-status', type: 'button', title: '跳到下一个错误' }, el('i'), stText, stPos);
  var root = el('div', { class: 'ed' + (wrapMode ? ' wrapm' : '') }, scroller, status);
  var raf = 0, lt = 0, ver = 0, errs = [], lines = 0, nextErr = 0, errLines = '';
  function lineOf(p) { var n = 0; for (var i = ta.value.indexOf('\n'); i >= 0 && i < p; i = ta.value.indexOf('\n', i + 1)) n++; return n; }
  function paintGutter(force) {
    if (wrapMode) return;
    var n = ta.value.split('\n').length, bad = {};
    errs.forEach(function (e) { bad[lineOf(e.from)] = 1; });
    var key = Object.keys(bad).join(',');
    if (!force && n === lines && key === errLines) return;
    lines = n; errLines = key;
    var h = '';
    for (var i = 0; i < n; i++) h += (bad[i] ? '<b>' + (i + 1) + '</b>' : (i + 1)) + '\n';
    gut.innerHTML = h;
  }
  function paint() {
    raf = 0;
    var v = ta.value;
    hl.innerHTML = highlight(v, ext) + '\n ';
    root.classList.remove('typing');
  }
  function caret() {
    var p = ta.selectionStart, before = ta.value.slice(0, p), ln = before.split('\n').length;
    stPos.textContent = '第 ' + ln + ' 行，第 ' + (p - before.lastIndexOf('\n')) + ' 列';
  }
  function runLint() {
    var my = ++ver, v = ta.value;
    lintCode(v, ext).then(function (r) {
      if (my !== ver) return;
      errs = r; nextErr = 0;
      er.innerHTML = r.length ? errorLayer(v, r) : '';
      status.className = 'ed-status ' + (r.length ? 'bad' : 'ok');
      stText.textContent = r.length ? r.length + ' 个问题 · 第 ' + (lineOf(r[0].from) + 1) + ' 行：' + r[0].msg : (wrapMode ? '纯文本' : '未发现语法错误');
      paintGutter(false);
    });
  }
  function changed() {
    er.innerHTML = ''; ver++;
    if (ta.value.length > 150000) { root.classList.add('typing'); clearTimeout(raf); raf = setTimeout(paint, 250); }
    else paint();
    paintGutter(false); caret();
    clearTimeout(lt); lt = setTimeout(runLint, 450);
  }
  ta.addEventListener('input', changed);
  ['keyup', 'click', 'select'].forEach(function (t) { ta.addEventListener(t, caret); });
  ta.addEventListener('keydown', function (e) {
    e.stopPropagation();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); o.onSave(); return; }
    if (ta.readOnly) return; // 正在保存：不接受 Tab / 回车等改动
    if (e.key === 'Tab') { e.preventDefault(); ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end'); changed(); }
    else if (e.key === 'Enter' && !e.isComposing && !e.shiftKey) {
      e.preventDefault();
      var p = ta.selectionStart, line = ta.value.slice(ta.value.lastIndexOf('\n', p - 1) + 1, p), ind = /^[ \t]*/.exec(line)[0];
      if (/[{\[(]\s*$/.test(line) || (ext === 'py' && /:\s*$/.test(line))) ind += '  ';
      if (!document.execCommand || !document.execCommand('insertText', false, '\n' + ind)) ta.setRangeText('\n' + ind, p, ta.selectionEnd, 'end');
      changed();
    }
  });
  status.onclick = function () {
    if (!errs.length) return;
    var e = errs[nextErr++ % errs.length];
    ta.focus({ preventScroll: true }); ta.setSelectionRange(e.from, Math.min(e.to, ta.value.length)); caret();
    var lh = parseFloat(getComputedStyle(hl).lineHeight) || 21;
    scroller.scrollTo({ top: Math.max(0, lineOf(e.from) * lh - scroller.clientHeight / 3), behavior: 'smooth' });
    stText.textContent = '第 ' + (lineOf(e.from) + 1) + ' 行：' + e.msg;
  };
  paint(); paintGutter(true); runLint();
  return {
    el: root,
    value: function () { return ta.value; },
    lock: function (on) { ta.readOnly = !!on; },
    /** 进入编辑：保持阅读位置，光标放在当前首个可见行，而不是跳到末尾 */
    enter: function (ratio) {
      var max = scroller.scrollHeight - scroller.clientHeight, top = Math.max(0, max * (ratio || 0));
      var lh = parseFloat(getComputedStyle(hl).lineHeight) || 21;
      var first = top ? Math.ceil(top / lh) : 0, pos = 0;
      for (var i = 0; i < first; i++) { var k = ta.value.indexOf('\n', pos); if (k < 0) break; pos = k + 1; }
      ta.setSelectionRange(pos, pos);
      ta.focus({ preventScroll: true });
      scroller.scrollTop = top; scroller.scrollLeft = 0; ta.scrollTop = 0; caret();
      requestAnimationFrame(function () { scroller.scrollTop = top; });
    },
    ratio: function () { var max = scroller.scrollHeight - scroller.clientHeight; return max > 0 ? scroller.scrollTop / max : 0; },
    destroy: function () { ver++; clearTimeout(lt); clearTimeout(raf); }
  };
}
