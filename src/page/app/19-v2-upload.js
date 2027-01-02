/* ================= 2.0.0：重名检查 / 上传悬浮球 / 完成提示音 ================= */
var baseEnqueue = enqueue;
enqueue = async function (list) {
  if (!list || !list.length) return;
  audioCtx(); // 借用户手势解锁提示音
  var parent = S.dir;
  list.forEach(function (x) { x.base = parent; });
  try {
    var names = [];
    for (var at = 0; at < list.length; at += 5000) { // 接口单次最多检查 5000 个：分批检查
      var r = await api('conflicts', { json: { kind: 'upload', parent: parent, files: list.slice(at, at + 5000).map(function (x) { return { rel: x.rel || [], name: x.file.name }; }) } });
      names = names.concat(r.names);
    }
    if (names.length) {
      var mode = await conflictDialog(names);
      if (!mode) return;
      var set = new Set(names), replaced = new Set();
      var keyOf = function (x) { return (x.rel || []).concat(x.file.name).join('/'); };
      if (mode === 'skip') list = list.filter(function (x) { return !set.has(keyOf(x)); });
      else list.forEach(function (x) {
        if (mode !== 'replace') { x.conflict = mode; return; }
        // 替换是永久删除：只对确认过的重名文件生效；同一批里仅大小写不同的文件只有第一个执行替换，避免互相覆盖
        var k = keyOf(x), low = k.toLowerCase();
        if (set.has(k) && !replaced.has(low)) { replaced.add(low); x.conflict = 'replace'; } else x.conflict = 'rename';
      });
    }
  } catch (e) { toast(e.message, 'err'); return; }
  baseEnqueue(list);
  if (UI.ub && UI.ub.classList.contains('show')) ballHide();
};

/* ---- 提示音（仅本设备） ---- */
var ACTX = null;
function audioCtx() {
  try { if (!ACTX) ACTX = new (window.AudioContext || window.webkitAudioContext)(); if (ACTX.state === 'suspended') ACTX.resume(); } catch (e) {}
  return ACTX;
}
/* 三个内置提示音（WebAudio 实时合成）：[频率, 开始时间, 时长, 波形, 音量] */
var TONES = {
  p1: [[1046.5, 0, .5, 'sine', .25], [1318.5, .12, .5, 'sine', .22], [1568, .24, .8, 'sine', .2]],
  p2: [[880, 0, .18, 'triangle', .3], [1760, .14, .7, 'sine', .18]],
  p3: [[523.25, 0, .16, 'square', .08], [659.25, .11, .16, 'square', .08], [783.99, .22, .16, 'square', .08], [1046.5, .33, .5, 'square', .09]]
};
var TONE_NAMES = { p1: '清脆和弦', p2: '水滴叮咚', p3: '像素通关', local: '本地文件', drive: '云盘文件', url: '网络 URL' };
function playTone(k) {
  var c = audioCtx(); if (!c) return;
  (TONES[k] || TONES.p1).forEach(function (n) {
    var o = c.createOscillator(), g = c.createGain(), t = c.currentTime + .03 + n[1];
    o.type = n[3]; o.frequency.value = n[0];
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(n[4], t + .015); g.gain.exponentialRampToValueAtTime(0.0001, t + n[2]);
    o.connect(g); g.connect(c.destination); o.start(t); o.stop(t + n[2] + .05);
  });
}
function sndDB(mode, val) {
  return new Promise(function (res) {
    var rq = indexedDB.open('gp_sound', 1);
    rq.onupgradeneeded = function () { rq.result.createObjectStore('s'); };
    rq.onerror = function () { res(null); };
    rq.onsuccess = function () {
      var tx = rq.result.transaction('s', mode), st = tx.objectStore('s');
      var q = mode === 'readonly' ? st.get('f') : st.put(val, 'f');
      q.onsuccess = function () { res(mode === 'readonly' ? q.result : true); };
      q.onerror = function () { res(null); };
    };
  });
}
async function playDoneSound() {
  var src = ls('gp_snd_src') || 'p1';
  if (TONES[src]) { playTone(src); return; }
  var url = null;
  if (src === 'url') { url = ls('gp_snd_url'); if (url) url = ghProxy(url) || url; }
  else if (src === 'drive' && ls('gp_snd_id')) url = '/api/file?id=' + ls('gp_snd_id');
  else if (src === 'local') { var b = await sndDB('readonly'); if (b) url = URL.createObjectURL(b); }
  if (!url) { playTone('p1'); return; }
  var a = new Audio(url);
  a.play().catch(function () { playTone('p1'); });
}

/* ---- 上传悬浮球 ---- */
var BALL = { el: null, cv: null, raf: 0, x: null, y: null, level: 0, doneAt: 0, shown: false };
/* 悬浮球只由手动缩小产生：任务结束后常驻显示对勾（有失败时为感叹号），点击展开 */
function ballEnabled() { var m = S.cfg.ball || 'on'; return m === 'on' || (m === 'mobile' && matchMedia('(max-width:760px),(pointer:coarse)').matches); }
function upStats() {
  var s = { n: 0, ok: 0, l: 0, tot: 0, sp: 0, cur: 0 }, first = null;
  U.tasks.forEach(function (t) {
    if (t.status === 'cancel') return;
    s.n++; s.tot += t.size;
    if (t.status === 'ok') { s.ok++; s.l += t.size; }
    else if (t.status === 'up') { s.l += t.loaded; s.sp += t.speed || 0; if (!first) first = t; }
  });
  s.p = s.tot ? Math.min(1, s.l / s.tot) : (s.n && s.ok === s.n ? 1 : 0);
  s.cur = first && first.size ? Math.min(1, first.loaded / first.size) : s.p;
  return s;
}
function ballRect() { return BALL.el.getBoundingClientRect(); }
function ballPlace() {
  if (BALL.x == null) { BALL.x = innerWidth - 108; BALL.y = Math.max(90, innerHeight * .55); }
  BALL.x = Math.max(8, Math.min(innerWidth - 92, BALL.x)); BALL.y = Math.max(8, Math.min(innerHeight - 100, BALL.y));
  BALL.el.style.left = BALL.x + 'px'; BALL.el.style.top = BALL.y + 'px';
}
function ballCreate() {
  var cv = el('canvas'), d = Math.min(3, window.devicePixelRatio || 1);
  cv.width = cv.height = 84 * d; cv.getContext('2d').scale(d, d);
  var b = el('div', { class: 'ball', role: 'button', tabindex: '0', 'aria-label': '上传进度，点击展开' }, el('div', { class: 'ball-in' }, cv));
  document.body.appendChild(b);
  BALL.el = b; BALL.cv = cv;
  var down = null, dragged = false;
  b.addEventListener('pointerdown', function (e) { dragged = false; down = { x: e.clientX, y: e.clientY, bx: BALL.x, by: BALL.y, moved: false }; b.setPointerCapture(e.pointerId); b.classList.add('drag'); });
  b.addEventListener('pointermove', function (e) {
    if (!down) return;
    var dx = e.clientX - down.x, dy = e.clientY - down.y;
    if (Math.abs(dx) + Math.abs(dy) > 6) down.moved = true;
    if (down.moved) { BALL.x = down.bx + dx; BALL.y = down.by + dy; ballPlace(); }
  });
  function up() {
    if (!down) return;
    dragged = down.moved; down = null; b.classList.remove('drag');
  }
  b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
  b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); if (!dragged) ballExpand(); dragged = false; });
  b.addEventListener('keydown', function (e) { if (e.key === 'Enter') ballExpand(); });
  window.addEventListener('resize', ballPlace);
}
/* ---- 窗口缩小 / 复原动画（参考 Windows 11 的非线性曲线）----
 * 只动 transform 与 opacity（由合成器执行，不触发逐帧布局 / 重绘），不再逐帧改变圆角。 */
var WM = { down: 'cubic-bezier(.3,0,0,1)', up: 'cubic-bezier(.1,.9,.2,1)' };
function winCancel(e) { if (!e) return; (e._wm || []).forEach(function (a) { a.onfinish = null; a.cancel(); }); e._wm = null; }
/** panel 与目标矩形 s 之间的形变。opt.uniform：等比缩放（目标是圆球）；opt.partner：目标位置上的小窗口，同步交叉淡化 */
function winMorph(panel, s, toSmall, opt, done) {
  opt = opt || {};
  var other = opt.partner;
  winCancel(panel); winCancel(other);
  var p = panel.getBoundingClientRect();
  if (!panel.animate || !p.width || (window.matchMedia && matchMedia('(prefers-reduced-motion:reduce)').matches)) { if (done) done(); return; }
  var dx = s.left + s.width / 2 - p.left - p.width / 2, dy = s.top + s.height / 2 - p.top - p.height / 2;
  var sx = s.width / p.width, sy = s.height / Math.max(p.height, 1);
  if (opt.uniform) sx = sy = Math.min(s.width / p.width, s.height / Math.max(p.height, 1));
  var time = { duration: toSmall ? 400 : 440, fill: 'both' }, ease = { duration: time.duration, fill: 'both', easing: toSmall ? WM.down : WM.up };
  function move(node, from) { var a = [{ transform: from }, { transform: 'translate3d(0,0,0) scale(1,1)' }]; return node.animate(a, ease); }
  var big = 'translate3d(' + dx + 'px,' + dy + 'px,0) scale(' + sx + ',' + sy + ')';
  var main = panel.animate(toSmall ? [{ transform: 'translate3d(0,0,0) scale(1,1)' }, { transform: big }] : [{ transform: big }, { transform: 'translate3d(0,0,0) scale(1,1)' }], ease);
  var fade = panel.animate(toSmall ? [{ opacity: 1 }, { opacity: .9, offset: .25 }, { opacity: 0, offset: .75 }, { opacity: 0 }] : [{ opacity: 0 }, { opacity: 1, offset: .35 }, { opacity: 1 }], time);
  panel._wm = [main, fade];
  if (other) {
    var inv = 'translate3d(' + (-dx) + 'px,' + (-dy) + 'px,0) scale(' + (p.width / s.width) + ',' + (p.height / s.height) + ')';
    var pm = toSmall ? move(other, inv) : other.animate([{ transform: 'translate3d(0,0,0) scale(1,1)' }, { transform: inv }], ease);
    var pf = other.animate(toSmall ? [{ opacity: 0 }, { opacity: 0, offset: .2 }, { opacity: 1, offset: .7 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0, offset: .45 }, { opacity: 0 }], time);
    other._wm = [pm, pf];
  }
  main.onfinish = function () { if (done) done(); winCancel(panel); winCancel(other); }; // 先切到最终状态再撤销动画，避免末尾闪一帧
}
/** 面板缩进悬浮球 / 从悬浮球展开 */
function morph(panel, toBall, done) {
  winMorph(panel, { left: BALL.x, top: BALL.y, width: 84, height: 84 }, toBall, { uniform: true }, done);
}
/** 让悬浮球在面板快要抵达时再弹出 */
function ballArrive(b) {
  b.classList.add('arrive'); void b.offsetWidth; b.classList.add('show');
  clearTimeout(b._arr); b._arr = setTimeout(function () { b.classList.remove('arrive'); }, 700);
}
/** 8. 未开启悬浮球时：折叠 / 展开任务列表。按实际高度做动画（max-height 过渡在内容较少时看不出效果） */
function ubFold() {
  var l = UI.ubL, from = l.getBoundingClientRect().height;
  winCancel(l);
  UI.ub.classList.toggle('min');
  var to = l.getBoundingClientRect().height;
  if (!l.animate) return;
  l.style.overflow = 'hidden';
  var a = l.animate([{ height: from + 'px', maxHeight: from + 'px', opacity: from ? 1 : 0 }, { height: to + 'px', maxHeight: to + 'px', opacity: to ? 1 : 0 }], { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' });
  l._wm = [a];
  a.onfinish = function () { l.style.overflow = ''; l._wm = null; };
}
function ubMinimize() {
  if (!ballEnabled()) { ubFold(); return; }
  if (!BALL.el) ballCreate();
  if (!U.running) BALL.level = 1;
  BALL.shown = true; BALL.doneAt = 0; BALL.el.style.display = ''; BALL.el.classList.remove('show'); ballPlace();
  ballArrive(BALL.el);
  morph(UI.ub, true, function () { if (BALL.shown) { UI.ub.style.transition = 'none'; UI.ub.classList.remove('show'); void UI.ub.offsetWidth; UI.ub.style.transition = ''; } });
  cancelAnimationFrame(BALL.raf); ballDraw();
}
function ballHide() {
  if (!BALL.el) return;
  BALL.shown = false; BALL.el.classList.remove('show'); cancelAnimationFrame(BALL.raf);
  setTimeout(function () { if (!BALL.shown && BALL.el) BALL.el.style.display = 'none'; }, 350);
}
function ballExpand() {
  if (!UI.ub) return;
  UI.ub.style.transition = 'none';
  UI.ub.classList.remove('min'); UI.ub.classList.add('show'); void UI.ub.offsetWidth;
  morph(UI.ub, false, function () { UI.ub.style.transition = ''; });
  ballHide();
}
/* 波浪状态：迟滞阈值（开 2.2MB/s、关 1.6MB/s，且需保持一段时间）+ 振幅指数过渡 + 相位累加，避免临界值附近闪烁和跳变 */
function ballWaveStep(w, speed, dt) {
  dt = Math.max(0, Math.min(0.1, dt));
  var flip = w.on ? speed < 1.6 * 1048576 : speed > 2.2 * 1048576;
  w.hold = flip ? w.hold + dt : 0;
  if (w.hold >= (w.on ? 0.9 : 0.35)) { w.on = !w.on; w.hold = 0; }
  w.amp += ((w.on ? 1 : 0) - w.amp) * (1 - Math.exp(-dt * 5));
  if (w.amp < 0.002) w.amp = 0;
  w.phase = (w.phase + dt * 9) % (Math.PI * 2);
  return w;
}
var WAVE = { on: false, amp: 0, phase: 0, hold: 0, last: 0 };
function ballDraw(ts) {
  if (!BALL.shown) return;
  BALL.raf = requestAnimationFrame(ballDraw);
  var g = BALL.cv.getContext('2d'), t = (ts || 0) / 1000, s = upStats(), C = 42, R = 37, col = accentColors();
  var css = getComputedStyle(document.documentElement), card = css.getPropertyValue('--card') || '#fff', text = css.getPropertyValue('--text') || '#222', track = css.getPropertyValue('--line') || '#e5e7eb';
  var acc = css.getPropertyValue('--acc').trim() || col[0];
  if (S.cfg.accent && S.cfg.accent !== DEF_ACCENT) acc = col[0];
  var done = !U.running, failed = done && s.ok < s.n;
  if (done && !BALL.doneAt) BALL.doneAt = t;
  var k = BALL.doneAt ? Math.min(1, (t - BALL.doneAt) / .9) : 0;
  BALL.level += ((done ? 1 : s.p) - BALL.level) * .07;
  g.clearRect(0, 0, 84, 84);
  g.beginPath(); g.arc(C, C, 41, 0, 7); g.fillStyle = card; g.fill();
  g.save(); g.beginPath(); g.arc(C, C, 32.500, 0, 7); g.clip();
  g.globalAlpha = .08; g.fillStyle = acc; g.fillRect(0, 0, 84, 84);
  var h = 74.500 - BALL.level * 66;
  [[.38, 2.2, 1.6], [.85, 1.4, 0]].forEach(function (w, i) {
    g.beginPath(); g.moveTo(8, 84);
    var amp = BALL.level >= .995 ? 0 : 3.2 - i * .6;
    for (var x = 8; x <= 76; x += 2) g.lineTo(x, h + Math.sin(x / 9 + t * w[1] * 1.7 + w[2]) * amp);
    g.lineTo(76, 84); g.closePath(); g.globalAlpha = w[0]; g.fillStyle = i ? acc : col[1]; g.fill();
  });
  g.restore();
  // 外框：当前文件进度；速度 > 2MB/s 时呈水波纹
  g.globalAlpha = 1 - k; g.lineWidth = 4; g.lineCap = 'round';
  if (k < 1) {
    g.beginPath(); g.arc(C, C, R, 0, 7); g.strokeStyle = track; g.stroke();
    var end = -Math.PI / 2 + Math.PI * 2 * Math.max(.005, s.cur);
    ballWaveStep(WAVE, done ? 0 : s.sp, WAVE.last ? t - WAVE.last : 0.016); WAVE.last = t;
    g.beginPath();
    var steps = Math.max(1, Math.ceil((end + Math.PI / 2) / .04)); // 均分，末端精确落在进度位置
    for (var i2 = 0; i2 <= steps; i2++) {
      var a = -Math.PI / 2 + (end + Math.PI / 2) * i2 / steps;
      var r = R + (WAVE.amp ? Math.sin(a * 14 - WAVE.phase) * 2.1 * WAVE.amp : 0);
      g.lineTo(C + Math.cos(a) * r, C + Math.sin(a) * r);
    }
    g.strokeStyle = acc; g.stroke();
  }
  g.globalAlpha = 1;
  var onWater = BALL.level > .52;
  g.fillStyle = onWater ? '#fff' : text; g.textAlign = 'center'; g.textBaseline = 'middle';
  if (failed) { // 有失败的任务：显示感叹号并常驻，点击查看
    g.fillStyle = css.getPropertyValue('--warn').trim() || '#f59e0b'; g.beginPath(); g.arc(C, C, 20, 0, 7); g.fill();
    g.fillStyle = '#fff'; g.fillRect(39.5, 31, 5, 14); g.beginPath(); g.arc(C, 51.5, 3, 0, 7); g.fill();
    return;
  }
  if (done) {
    var q = Math.min(1, k * 1.3);
    g.strokeStyle = '#fff'; g.lineWidth = 5.5; g.lineJoin = 'round'; g.beginPath(); g.moveTo(28, 43);
    g.lineTo(28 + 10 * Math.min(1, q * 2), 43 + 10 * Math.min(1, q * 2));
    if (q > .5) g.lineTo(38 + 19 * (q - .5) * 2, 53 - 20 * (q - .5) * 2);
    g.stroke();
    return;
  }
  var items = [[s.ok + '/' + s.n, '文件'], [fmtSize(s.l).replace(' ', ''), fmtSize(s.tot).replace(' ', '')], [fmtSize(s.sp).replace(' ', ''), '每秒'], [Math.round(s.p * 100) + '%', '进度']];
  var period = 5, i = Math.floor(t / period) % 4, f = (t % period) / period;
  var alpha = Math.min(1, f * 14, (1 - f) * 14), dy = (1 - Math.min(1, f * 11)) * 5;
  g.globalAlpha = Math.max(0, alpha);
  if (onWater) { g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 3; }
  g.font = '700 13px system-ui,sans-serif'; g.fillText(items[i][0], C, C - 6 + dy, 60);
  g.font = '500 10px system-ui,sans-serif'; g.fillText((i === 1 ? '/ ' : '') + items[i][1], C, C + 9 + dy, 60);
  g.shadowBlur = 0; g.globalAlpha = 1;
}
var baseEndUploads = endUploads;
endUploads = function () {
  var was = U.running;
  baseEndUploads();
  if (was && U.tasks.some(function (t) { return t.status === 'ok'; }) && ls('gp_snd') !== '0') playDoneSound();
};
