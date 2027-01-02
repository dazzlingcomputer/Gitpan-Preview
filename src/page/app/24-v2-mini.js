/* ================= 2.0.0：音视频“缩小化” =================
 * 缩小化时预览窗口不关闭、不重建播放器，只是收起来继续播放；网盘界面可以正常浏览。
 * 音频 → 悬浮球（封面 + 进度环）；视频 → 圆角悬浮窗（实时画面，中间播放 / 暂停，右上角关闭）。
 * 两者都可任意拖动，点击复原（触屏上视频播放中且按钮已隐藏时，第一下点击只唤出暂停按钮）。m.media 由预览窗口提供：{ kind, progress(), playing(), image(), toggle() } */
var MINI = { mask: null, ball: null, cv: null, win: null, wcv: null, raf: 0, x: null, y: null, wx: null, wy: null, ww: 320, wh: 180, angle: 0, last: 0, css: null, cssAt: 0, hover: false, touch: false, idleT: 0, revealAt: 0 };
function miniIsWin() { return !!(MINI.mask && MINI.mask.media && MINI.mask.media.kind === 'video'); }
function miniPlace() {
  if (MINI.ball) {
    if (MINI.x == null) { MINI.x = innerWidth - 104; MINI.y = innerHeight * .55 - 112; }
    MINI.x = Math.max(8, Math.min(innerWidth - 92, MINI.x)); MINI.y = Math.max(8, Math.min(innerHeight - 100, MINI.y));
    MINI.ball.style.left = MINI.x + 'px'; MINI.ball.style.top = MINI.y + 'px';
  }
  if (MINI.win) {
    if (MINI.wx == null) { MINI.wx = innerWidth > 640 ? innerWidth - MINI.ww - 84 : 12; MINI.wy = innerHeight - MINI.wh - (innerWidth > 900 ? 28 : 100); }
    MINI.wx = Math.max(8, Math.min(innerWidth - MINI.ww - 8, MINI.wx)); MINI.wy = Math.max(8, Math.min(innerHeight - MINI.wh - 8, MINI.wy));
    var s = MINI.win.style;
    s.left = MINI.wx + 'px'; s.top = MINI.wy + 'px'; s.width = MINI.ww + 'px'; s.height = MINI.wh + 'px';
  }
}
/** 拖动 + 点击复原（两种形态共用） */
function miniDrag(node, key) {
  var down = null, dragged = false;
  node.addEventListener('pointerdown', function (e) { if (e.button) return; dragged = false; down = { x: e.clientX, y: e.clientY, bx: MINI[key + 'x'], by: MINI[key + 'y'], moved: false }; node.setPointerCapture(e.pointerId); node.classList.add('drag'); });
  node.addEventListener('pointermove', function (e) {
    if (!down) return;
    var dx = e.clientX - down.x, dy = e.clientY - down.y;
    if (Math.abs(dx) + Math.abs(dy) > 6) down.moved = true;
    if (down.moved) { MINI[key + 'x'] = down.bx + dx; MINI[key + 'y'] = down.by + dy; miniPlace(); }
  });
  function up() { if (!down) return; dragged = down.moved; down = null; node.classList.remove('drag'); }
  node.addEventListener('pointerup', up); node.addEventListener('pointercancel', up);
  /* 必须在 click（指针事件序列的最后一个）里展开：若在 pointerup 里展开，浏览器随后补发的 click
   * 会落到刚露出来的播放器上，表现为进度条意外跳动，或点中关闭按钮导致播放器直接退出 */
  node.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); if (!dragged && !(key === 'w' && miniReveal())) miniRestore(); dragged = false; });
  node.addEventListener('keydown', function (e) { if (e.target === node && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); miniRestore(); } });
}
/* ---- 视频悬浮窗的播放 / 暂停按钮显隐（idle = 隐藏；暂停时始终显示）----
 * 鼠标：播放中移出浮窗 1 秒后淡出，移入淡入，停留期间一直显示。
 * 触屏：缩小后显示 1 秒淡出；隐藏时点一下只唤出按钮，再点按钮以外的地方才复原；快速双击任意位置直接复原。 */
var MINI_HIDE = 1000, MINI_REVEAL = 2000, MINI_DBL = 400;
function miniHovering() {
  if (MINI.touch) return false; // 触屏点过之后浏览器会残留 :hover，不能当作光标悬停
  return MINI.hover || (matchMedia('(hover:hover) and (pointer:fine)').matches && MINI.win.matches(':hover'));
}
function miniBtnShow() { clearTimeout(MINI.idleT); if (MINI.win) MINI.win.classList.remove('idle'); }
function miniBtnLater(ms) {
  clearTimeout(MINI.idleT);
  MINI.idleT = setTimeout(function () {
    var w = MINI.win;
    if (w && !w.classList.contains('paused') && !miniHovering()) w.classList.add('idle');
  }, ms);
}
/** 触屏点击浮窗：按钮隐藏时只唤出按钮（返回 true，表示这次点击不复原） */
function miniReveal() {
  if (!MINI.touch || !MINI.win.classList.contains('idle')) return false;
  MINI.revealAt = performance.now(); miniBtnShow(); miniBtnLater(MINI_REVEAL);
  return true;
}
function miniPlayClick() {
  if (MINI.touch && performance.now() - MINI.revealAt < MINI_DBL) { miniRestore(); return; } // 双击落在刚唤出的按钮上：按“双击复原”处理
  MINI.revealAt = 0;
  var md = MINI.mask && MINI.mask.media; if (md && md.toggle) md.toggle();
}
function miniBindHover(w) {
  function mouse(e) { return e.pointerType === 'mouse'; }
  w.addEventListener('pointerdown', function (e) { MINI.touch = !mouse(e); }, true);
  w.addEventListener('pointerenter', function (e) { if (mouse(e)) { MINI.touch = false; MINI.hover = true; miniBtnShow(); } });
  w.addEventListener('pointermove', function (e) { if (mouse(e) && (!MINI.hover || MINI.touch)) { MINI.touch = false; MINI.hover = true; miniBtnShow(); } });
  w.addEventListener('pointerleave', function (e) { if (mouse(e)) { MINI.hover = false; miniBtnLater(MINI_HIDE); } });
}
/** 每次缩小化前清掉上一个视频留下的画面、进度和按钮状态 */
function miniResetWin() {
  MINI.wcv.getContext('2d').clearRect(0, 0, MINI.wcv.width, MINI.wcv.height);
  MINI.wbar.style.transform = 'scaleX(0)';
  MINI.wpb.dataset.s = ''; MINI.hover = false; MINI.revealAt = 0;
  miniBtnShow();
}
/** 悬浮控件上的按钮：不触发拖动与复原 */
function miniButton(cls, label, ic, fn) {
  var b = el('button', { class: cls, type: 'button', title: label, 'aria-label': label }, icon(ic));
  b.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); fn(); });
  return b;
}
function miniCreate() {
  var cv = el('canvas'), d = Math.min(3, window.devicePixelRatio || 1);
  cv.width = cv.height = 84 * d; cv.getContext('2d').scale(d, d);
  var x = miniButton('mball-x', '停止播放并关闭', 'x', miniClose);
  var b = el('div', { class: 'ball mball', role: 'button', tabindex: '0', 'aria-label': '正在播放，点击展开播放器' }, el('div', { class: 'ball-in' }, cv), x);
  document.body.appendChild(b);
  MINI.ball = b; MINI.cv = cv;
  miniDrag(b, '');
}
function miniCreateWin() {
  var cv = el('canvas', { class: 'vf-cv' });
  var pb = miniButton('vf-play', '播放 / 暂停', 'pause', miniPlayClick);
  var x = miniButton('vf-x', '停止播放并关闭', 'x', miniClose);
  var bar = el('i');
  var w = el('div', { class: 'vfloat', role: 'button', tabindex: '0', 'aria-label': '视频正在播放，点击展开播放器', style: 'display:none' }, el('div', { class: 'vf-in' }, cv, el('div', { class: 'vf-bar' }, bar)), pb, x);
  document.body.appendChild(w);
  MINI.win = w; MINI.wcv = cv; MINI.wpb = pb; MINI.wbar = bar;
  miniDrag(w, 'w');
  miniBindHover(w);
}
window.addEventListener('resize', function () { if (MINI.win && miniIsWin()) miniSize(); miniPlace(); });
/** 悬浮窗按视频画面比例定尺寸 */
function miniSize() {
  var img = null; try { img = MINI.mask.media.image(); } catch (e) {}
  var w = img && (img.videoWidth || img.naturalWidth || img.width), h = img && (img.videoHeight || img.naturalHeight || img.height);
  var r = Math.max(.7, Math.min(2.4, w && h ? w / h : 16 / 9));
  var W = innerWidth > 640 ? 320 : Math.min(232, innerWidth - 24), H = W / r, max = innerWidth > 640 ? 240 : 200;
  if (H > max) { H = max; W = Math.max(150, H * r); }
  MINI.ww = Math.round(W); MINI.wh = Math.round(H);
}
function miniRect() {
  return miniIsWin() ? { left: MINI.wx, top: MINI.wy, width: MINI.ww, height: MINI.wh } : { left: MINI.x, top: MINI.y, width: 84, height: 84 };
}
function miniHideBall() {
  cancelAnimationFrame(MINI.raf); clearTimeout(MINI.idleT);
  var w = MINI.win;
  if (w && w.style.display !== 'none') { winCancel(w); w.classList.add('out'); setTimeout(function () { if (w.classList.contains('out')) { w.style.display = 'none'; w.classList.remove('out'); } }, 220); }
  if (!MINI.ball) return;
  MINI.ball.classList.remove('show');
  setTimeout(function () { if (!MINI.mask && MINI.ball) MINI.ball.style.display = 'none'; }, 350);
}
function miniShrink(m) {
  if (!m || !m.media) return;
  if (MINI.mask && MINI.mask !== m) miniClose();
  if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(function () {});
  MINI.mask = m;
  // 缩小时收起手机端音量滑块（只移除展开状态，音量与播放不变）
  Array.prototype.forEach.call(m.querySelectorAll('.ap-vol.open'), function (v) { v.classList.remove('open'); });
  var i = MASKS.indexOf(m); if (i >= 0) MASKS.splice(i, 1);
  var video = m.media.kind === 'video';
  if (video) { if (!MINI.win) miniCreateWin(); if (MINI.ball) MINI.ball.style.display = 'none'; miniSize(); miniResetWin(); MINI.win.classList.remove('out'); MINI.win.style.display = ''; }
  else { if (!MINI.ball) miniCreate(); if (MINI.win) MINI.win.style.display = 'none'; MINI.ball.style.display = ''; MINI.ball.classList.remove('show'); }
  miniPlace();
  if (document.activeElement && m.contains(document.activeElement)) document.activeElement.blur();
  clearTimeout(MINI.guard); m.classList.remove('restoring');
  cancelAnimationFrame(MINI.raf); MINI.last = 0; MINI.css = null; miniDraw(0); // 动画开始前先画好第一帧
  if (!video) ballArrive(MINI.ball);
  m.classList.add('mini');
  winMorph(m.querySelector('.pv'), miniRect(), true, video ? { partner: MINI.win } : { uniform: true }, function () { if (MINI.mask === m && m.classList.contains('mini')) m.classList.add('gone'); });
}
function miniRestore() {
  var m = MINI.mask; if (!m) return;
  var video = miniIsWin(), rect = miniRect(), w = MINI.win;
  MINI.mask = null; cancelAnimationFrame(MINI.raf);
  m.classList.add('restoring');
  clearTimeout(MINI.guard); MINI.guard = setTimeout(function () { m.classList.remove('restoring'); }, 480);
  m.classList.remove('gone'); m.classList.remove('mini');
  if (MASKS.indexOf(m) < 0) MASKS.push(m);
  var pv = m.querySelector('.pv');
  if (video) { clearTimeout(MINI.idleT); winMorph(pv, rect, false, { partner: w }, function () { if (!MINI.mask) w.style.display = 'none'; }); }
  else { winMorph(pv, rect, false, { uniform: true }); miniHideBall(); }
}
function miniClose() {
  var m = MINI.mask; if (!m) return;
  MINI.mask = null; miniHideBall();
  m.close();
}
/** 视频悬浮窗：复制当前画面、进度与播放状态 */
function miniDrawWin(md) {
  var cv = MINI.wcv, d = Math.min(2, window.devicePixelRatio || 1), W = Math.round(MINI.ww * d), H = Math.round(MINI.wh * d);
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  var g = cv.getContext('2d'), playing = false, p = 0, img = null;
  try { playing = md.playing(); p = md.progress(); img = md.image(); } catch (e) {}
  var w = img && (img.videoWidth || img.naturalWidth || img.width), h = img && (img.videoHeight || img.naturalHeight || img.height);
  if (w && h) {
    var k = Math.min(W / w, H / h);
    g.fillStyle = '#0b0d12'; g.fillRect(0, 0, W, H);
    try { g.drawImage(img, (W - w * k) / 2, (H - h * k) / 2, w * k, h * k); } catch (e) {}
  }
  MINI.wbar.style.transform = 'scaleX(' + Math.max(0, Math.min(1, p || 0)) + ')';
  var state = playing ? 'pause' : 'play';
  if (MINI.wpb.dataset.s !== state) { var first = !MINI.wpb.dataset.s; MINI.wpb.dataset.s = state; MINI.wpb.innerHTML = ''; MINI.wpb.appendChild(icon(state)); MINI.wpb.title = playing ? '暂停' : '播放'; MINI.wpb.setAttribute('aria-label', MINI.wpb.title); MINI.win.classList.toggle('paused', !playing);
    miniBtnShow(); if (playing) miniBtnLater(first ? MINI_HIDE + 400 : MINI_HIDE); // 首次多给 400ms：缩小动画结束后再计时 1 秒
  }
}
function miniDraw(ts) {
  var m = MINI.mask; if (!m) return;
  MINI.raf = requestAnimationFrame(miniDraw);
  var md = m.media;
  if (md && md.kind === 'video') { miniDrawWin(md); return; }
  var g = MINI.cv.getContext('2d'), C = 42;
  if (!MINI.css || ts - MINI.cssAt > 600) { // 读取计算样式较贵：缓存起来，不必每帧读取
    var css = getComputedStyle(document.documentElement);
    MINI.css = [css.getPropertyValue('--card').trim() || '#fff', css.getPropertyValue('--line').trim() || '#e5e7eb']; MINI.cssAt = ts || 0;
  }
  var card = MINI.css[0], track = MINI.css[1];
  var col = accentColors(), playing = false, p = 0, img = null;
  if (md) { try { playing = md.playing(); p = md.progress(); img = md.image(); } catch (e) {} }
  if (ts && MINI.last && playing && md && md.kind === 'audio') MINI.angle += (ts - MINI.last) / 1000 * .7;
  MINI.last = ts;
  g.clearRect(0, 0, 84, 84);
  g.beginPath(); g.arc(C, C, 41.5, 0, Math.PI * 2); g.fillStyle = card; g.fill();
  g.save(); g.beginPath(); g.arc(C, C, 33.5, 0, Math.PI * 2); g.clip();
  var grd = g.createLinearGradient(9, 9, 75, 75); grd.addColorStop(0, col[0]); grd.addColorStop(1, col[1]);
  g.fillStyle = md && md.kind === 'video' ? '#0b0d12' : grd; g.fillRect(8, 8, 68, 68);
  var w = img && (img.videoWidth || img.naturalWidth || img.width), h = img && (img.videoHeight || img.naturalHeight || img.height);
  if (w && h) {
    var side = Math.min(w, h);
    g.translate(C, C); if (md.kind === 'audio') g.rotate(MINI.angle % (Math.PI * 2)); // 只有音频封面旋转
    try { g.drawImage(img, (w - side) / 2, (h - side) / 2, side, side, -34, -34, 68, 68); } catch (e) {}
  } else { // 没有封面：画一个音符 / 播放图标
    g.strokeStyle = '#fff'; g.fillStyle = '#fff'; g.lineWidth = 3; g.lineCap = 'round'; g.lineJoin = 'round';
    if (md && md.kind === 'video') { g.beginPath(); g.moveTo(36, 31); g.lineTo(54, 42); g.lineTo(36, 53); g.closePath(); g.fill(); }
    else { g.beginPath(); g.moveTo(37, 52); g.lineTo(37, 31); g.lineTo(54, 27); g.lineTo(54, 48); g.stroke(); g.beginPath(); g.arc(33, 52, 4.5, 0, 7); g.fill(); g.beginPath(); g.arc(50, 48, 4.5, 0, 7); g.fill(); }
  }
  g.restore();
  if (!playing) {
    g.beginPath(); g.arc(C, C, 14, 0, Math.PI * 2); g.fillStyle = 'rgba(0,0,0,.55)'; g.fill();
    g.fillStyle = '#fff'; g.fillRect(36.5, 35.5, 3.6, 13); g.fillRect(44, 35.5, 3.6, 13);
  }
  g.lineWidth = 4.5; g.lineCap = 'round';
  g.beginPath(); g.arc(C, C, 37.5, 0, Math.PI * 2); g.strokeStyle = track; g.stroke();
  if (p > 0) {
    var ring = g.createLinearGradient(0, 0, 84, 84); ring.addColorStop(0, col[0]); ring.addColorStop(1, col[1]);
    g.beginPath(); g.arc(C, C, 37.5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, p)); g.strokeStyle = ring; g.stroke();
  }
}
