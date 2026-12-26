/* ================= 2.0.0(pre_release_2)：音视频“缩小化”悬浮球 =================
 * 缩小化时预览窗口不关闭、不重建播放器，只是收起到悬浮球里继续播放；网盘界面可以正常浏览。
 * 悬浮球中间是音频封面（视频为实时画面），外圈是主题色的播放进度；可任意拖动，点击复原。
 * m.media 由预览窗口提供：{ kind, progress(), playing(), image() } */
var MINI = { mask: null, ball: null, cv: null, raf: 0, x: null, y: null, angle: 0, last: 0 };
function miniPlace() {
  if (!MINI.ball) return;
  if (MINI.x == null) { MINI.x = innerWidth - 104; MINI.y = innerHeight * .55 - 112; }
  MINI.x = Math.max(8, Math.min(innerWidth - 92, MINI.x)); MINI.y = Math.max(8, Math.min(innerHeight - 100, MINI.y));
  MINI.ball.style.left = MINI.x + 'px'; MINI.ball.style.top = MINI.y + 'px';
}
function miniCreate() {
  var cv = el('canvas'), d = Math.min(3, window.devicePixelRatio || 1);
  cv.width = cv.height = 84 * d; cv.getContext('2d').scale(d, d);
  var x = el('button', { class: 'mball-x', type: 'button', title: '停止播放并关闭', 'aria-label': '停止播放并关闭' }, icon('x'));
  var b = el('div', { class: 'ball mball', role: 'button', tabindex: '0', 'aria-label': '正在播放，点击展开播放器' }, el('div', { class: 'ball-in' }, cv), x);
  document.body.appendChild(b);
  MINI.ball = b; MINI.cv = cv;
  var down = null, dragged = false;
  x.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
  x.addEventListener('click', function (e) { e.stopPropagation(); miniClose(); });
  b.addEventListener('pointerdown', function (e) { dragged = false; down = { x: e.clientX, y: e.clientY, bx: MINI.x, by: MINI.y, moved: false }; b.setPointerCapture(e.pointerId); b.classList.add('drag'); });
  b.addEventListener('pointermove', function (e) {
    if (!down) return;
    var dx = e.clientX - down.x, dy = e.clientY - down.y;
    if (Math.abs(dx) + Math.abs(dy) > 6) down.moved = true;
    if (down.moved) { MINI.x = down.bx + dx; MINI.y = down.by + dy; miniPlace(); }
  });
  function up() {
    if (!down) return;
    dragged = down.moved; down = null; b.classList.remove('drag');
  }
  b.addEventListener('pointerup', up); b.addEventListener('pointercancel', up);
  /* 必须在 click（指针事件序列的最后一个）里展开：若在 pointerup 里展开，浏览器随后补发的 click
   * 会落到刚露出来的播放器上，表现为进度条意外跳动，或点中关闭按钮导致播放器直接退出 */
  b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); if (!dragged) miniRestore(); dragged = false; });
  b.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); miniRestore(); } });
  window.addEventListener('resize', miniPlace);
}
function miniHideBall() {
  cancelAnimationFrame(MINI.raf);
  if (!MINI.ball) return;
  MINI.ball.classList.remove('show');
  setTimeout(function () { if (!MINI.mask && MINI.ball) MINI.ball.style.display = 'none'; }, 350);
}
function miniShrink(m) {
  if (!m || !m.media) return;
  if (MINI.mask && MINI.mask !== m) miniClose();
  if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(function () {});
  MINI.mask = m;
  var i = MASKS.indexOf(m); if (i >= 0) MASKS.splice(i, 1);
  if (!MINI.ball) miniCreate();
  MINI.ball.style.display = ''; miniPlace();
  void MINI.ball.offsetWidth;
  MINI.ball.classList.add('show');
  if (document.activeElement && m.contains(document.activeElement)) document.activeElement.blur();
  clearTimeout(MINI.guard); m.classList.remove('restoring');
  m.classList.add('mini');
  var pv = m.querySelector('.pv');
  pv.getAnimations().forEach(function (a) { a.cancel(); }); // 上一次展开动画未结束时，先复位再量尺寸
  // 悬浮球此刻还在缩放入场，用它的最终位置与尺寸作为形变终点
  var target = { getBoundingClientRect: function () { return { left: MINI.x, top: MINI.y, width: 84, height: 84 }; } };
  morph(pv, true, function () { if (MINI.mask === m && m.classList.contains('mini')) m.classList.add('gone'); }, target);
  cancelAnimationFrame(MINI.raf); MINI.last = 0; miniDraw(0);
}
function miniRestore() {
  var m = MINI.mask; if (!m) return;
  MINI.mask = null;
  m.classList.add('restoring');
  clearTimeout(MINI.guard); MINI.guard = setTimeout(function () { m.classList.remove('restoring'); }, 450);
  m.classList.remove('gone'); m.classList.remove('mini');
  if (MASKS.indexOf(m) < 0) MASKS.push(m);
  var target = { getBoundingClientRect: function () { return { left: MINI.x, top: MINI.y, width: 84, height: 84 }; } };
  var pv = m.querySelector('.pv');
  pv.getAnimations().forEach(function (a) { if (a.cancel) a.cancel(); });
  morph(pv, false, null, target);
  miniHideBall();
}
function miniClose() {
  var m = MINI.mask; if (!m) return;
  MINI.mask = null; miniHideBall();
  m.close();
}
function miniDraw(ts) {
  var m = MINI.mask; if (!m) return;
  MINI.raf = requestAnimationFrame(miniDraw);
  var md = m.media, g = MINI.cv.getContext('2d'), C = 42;
  var css = getComputedStyle(document.documentElement);
  var card = css.getPropertyValue('--card').trim() || '#fff', track = css.getPropertyValue('--line').trim() || '#e5e7eb';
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
