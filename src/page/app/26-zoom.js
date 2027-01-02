/* ================= 2.0.0(pre_release_3)：图片缩放 =================
 * 滚轮 / 触控板捏合 / 手机双指缩放，放大后可拖动查看；100% = 适应窗口的原始显示大小。
 * 触控板：捏合缩放；放大后双指移动查看；未放大时（或已滑到图片边缘时）左右滑动切换图片。
 * 只用 transform，不改变布局；返回清理函数。opt.swipe(±1) 切换上 / 下一张图片，opt.canSwipe 表示是否有其他图片。 */
var ZOOM_MAX = 8;
/* 触控板手势状态放在函数外：切换图片后，同一次滑动的惯性事件仍要被识别为“已经处理过”，否则会连续翻页 */
var WG = { at: -1e9, pad: false, mode: '', sx: 0, sy: 0, last: 0, done: false, enter: 0 };
var SWIPE_PX = 70;
function imageZoom(wrap, im, opt) {
  opt = opt || {};
  var slide = 0, slideT = 0, gesturing = false;
  var z = 1, x = 0, y = 0, pts = new Map(), pinch = null, drag = null, gz = 1;
  var pct = el('span', { class: 'zm-pct', text: '100%', 'aria-live': 'polite' });
  function zb(ic, label, fn, cls) { return el('button', { class: 'zm-b ' + (cls || ''), type: 'button', title: label, 'aria-label': label, onclick: fn }, icon(ic)); }
  var out = zb('minus', '缩小', function () { to(z / 1.25, null, null, true); });
  var inn = zb('plus', '放大', function () { to(z * 1.25, null, null, true); });
  var rst = zb('restore', '还原原始大小', function () { to(1, null, null, true); }, 'zm-r');
  var bar = el('div', { class: 'zm', role: 'toolbar', 'aria-label': '图片缩放' }, out, pct, inn, rst);
  var host = wrap.parentNode;
  host.appendChild(bar);
  wrap.classList.add('zoomable');
  function ready() { return im.complete && im.naturalWidth > 0 && im.offsetWidth > 0; }
  function center() { var r = wrap.getBoundingClientRect(); return { x: r.left + wrap.clientWidth / 2, y: r.top + wrap.clientHeight / 2 }; }
  function clampPan() {
    var mx = Math.max(0, (im.offsetWidth * z - wrap.clientWidth) / 2), my = Math.max(0, (im.offsetHeight * z - wrap.clientHeight) / 2);
    x = Math.max(-mx, Math.min(mx, x)); y = Math.max(-my, Math.min(my, y));
  }
  function paint(smooth) {
    clampPan();
    im.classList.toggle('zm-smooth', !!smooth);
    im.style.transform = z === 1 ? '' : 'translate(' + x + 'px,' + y + 'px) scale(' + z + ')';
    pct.textContent = Math.round(z * 100) + '%';
    var on = z > 1.001;
    bar.classList.toggle('show', on); wrap.classList.toggle('zoomed', on);
    out.disabled = !on; inn.disabled = z >= ZOOM_MAX - .001;
  }
  /** 缩放到 nz，保持屏幕坐标 (cx, cy) 下的图像点不动 */
  function to(nz, cx, cy, smooth) {
    if (!ready()) return;
    nz = Math.max(1, Math.min(ZOOM_MAX, nz));
    if (nz < 1.005) nz = 1;
    var c = center(), px = cx == null ? 0 : cx - c.x, py = cy == null ? 0 : cy - c.y, k = nz / z;
    x = px - (px - x) * k; y = py - (py - y) * k; z = nz;
    if (z === 1) { x = 0; y = 0; }
    paint(smooth);
  }
  /** 滑动切换时图片跟随手指移动；松手未达到阈值则弹回 */
  function follow(v, smooth) {
    slide = v;
    if (z !== 1) return;
    im.classList.toggle('zm-smooth', !!smooth);
    im.style.transform = v ? 'translate(' + v + 'px,0)' : '';
  }
  function atEdge(dx) {
    var mx = Math.max(0, (im.offsetWidth * z - wrap.clientWidth) / 2);
    return dx > 0 ? x <= -mx + 1 : x >= mx - 1;
  }
  function wheel(e) {
    e.preventDefault();
    if (gesturing) return;
    var unit = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? 400 : 1); // 先读 deltaMode（Firefox 依此决定 delta 的单位）
    var dx = e.deltaX * unit, dy = e.deltaY * unit;
    // 鼠标滚轮按“格”滚动（按行，或 wheelDelta 为 120 的整数倍且没有横向分量）；触控板是连续的小幅度事件
    var notch = e.deltaMode !== 0 || (!dx && !!e.wheelDeltaY && e.wheelDeltaY % 120 === 0);
    if (e.ctrlKey) { // 触控板捏合（Chrome / Edge / Firefox 表现为带 ctrlKey 的滚轮事件），或 Ctrl + 鼠标滚轮
      var big = notch && Math.abs(dy) >= 40, lim = big ? 120 : 30;
      to(z * Math.exp(-Math.max(-lim, Math.min(lim, dy)) * (big ? .0025 : .018)), e.clientX, e.clientY);
      return;
    }
    var now = performance.now(), fresh = now - WG.at > 200;
    WG.at = now;
    if (fresh) WG.pad = !notch; else if (!notch) WG.pad = true; // 一次手势内一旦识别为触控板就保持
    if (!WG.pad) { to(z * Math.exp(-Math.max(-120, Math.min(120, dy)) * .0018), e.clientX, e.clientY); return; }
    var ax = Math.abs(dx);
    // 上一次滑动的惯性还没停时又划了一次：幅度突然变大或方向反转
    var again = WG.done && ax > Math.abs(dy) && (ax > WG.last * 2 + 12 || (ax > 8 && dx * WG.sx < 0));
    WG.last = ax;
    if (fresh || again) { WG.mode = ''; WG.sx = 0; WG.sy = 0; WG.done = false; }
    WG.sx += dx; WG.sy += dy;
    if (!WG.mode) {
      if (Math.abs(WG.sx) + Math.abs(WG.sy) < 3) return;
      var horiz = Math.abs(WG.sx) > Math.abs(WG.sy);
      if (z > 1.001) WG.mode = horiz && opt.canSwipe && atEdge(WG.sx) ? 'swipe' : 'pan';
      else WG.mode = horiz ? 'swipe' : 'zoom';
      if (WG.mode === 'pan') { dx = WG.sx; dy = WG.sy; }
    }
    if (WG.mode === 'zoom') { to(z * Math.exp(-Math.max(-60, Math.min(60, dy)) * .006), e.clientX, e.clientY); return; }
    if (WG.mode === 'pan') { if (!ready()) return; x -= dx; y -= dy; paint(); return; }
    if (WG.done) return; // 已经翻过页：忽略剩余惯性
    clearTimeout(slideT);
    if (opt.canSwipe && Math.abs(WG.sx) >= SWIPE_PX) {
      WG.done = true; WG.enter = WG.sx > 0 ? 1 : -1;
      opt.swipe(WG.enter);
      return;
    }
    follow(opt.canSwipe ? -WG.sx : -Math.max(-30, Math.min(30, WG.sx * .2)));
    slideT = setTimeout(function () { follow(0, true); }, 220);
  }
  function two() { var a = Array.from(pts.values()); return { d: Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) || 1, x: (a[0].x + a[1].x) / 2, y: (a[0].y + a[1].y) / 2 }; }
  function down(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { wrap.setPointerCapture(e.pointerId); } catch (x2) {}
    if (pts.size === 2) { pinch = two(); drag = null; }
    else if (pts.size === 1) drag = { x: e.clientX, y: e.clientY };
  }
  function move(e) {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2 && pinch) {
      var n = two();
      x += n.x - pinch.x; y += n.y - pinch.y;
      to(z * n.d / pinch.d, n.x, n.y);
      pinch = n;
      if (z > 1) paint();
    } else if (pts.size === 1 && drag && z > 1) {
      x += e.clientX - drag.x; y += e.clientY - drag.y; drag = { x: e.clientX, y: e.clientY };
      wrap.classList.add('panning'); paint();
    }
  }
  function up(e) {
    pts.delete(e.pointerId);
    pinch = null; wrap.classList.remove('panning');
    drag = null;
    if (pts.size === 1) { var p = pts.values().next().value; drag = { x: p.x, y: p.y }; }
  }
  /* macOS Safari 的触控板捏合只发 gesture 事件；iOS 上双指走 pointer 事件，这里忽略 */
  function gstart(e) { e.preventDefault(); if (!pts.size) { gz = z; gesturing = true; } }
  function gchange(e) { e.preventDefault(); if (!pts.size) to(gz * Math.pow(e.scale, 1.6), e.clientX, e.clientY); }
  function gend(e) { e.preventDefault(); gz = 1; gesturing = false; }
  function key(e) {
    if (MASKS[MASKS.length - 1] !== wrap.closest('.mask') || e.ctrlKey || e.metaKey) return;
    if (e.key === '+' || e.key === '=') to(z * 1.25, null, null, true);
    else if (e.key === '-') to(z / 1.25, null, null, true);
    else if (e.key === '0') to(1, null, null, true);
  }
  function resize() { if (z > 1) paint(); }
  var evs = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up], ['gesturestart', gstart], ['gesturechange', gchange], ['gestureend', gend]];
  host.addEventListener('wheel', wheel, { passive: false }); // 整个预览区域都可以使用手势（图片四周的留白也算）
  if (WG.enter && wrap.animate && !matchMedia('(prefers-reduced-motion:reduce)').matches) wrap.animate([{ translate: WG.enter * 48 + 'px 0' }, { translate: '0 0' }], { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' });
  WG.enter = 0;
  evs.forEach(function (v) { wrap.addEventListener(v[0], v[1], { passive: false }); });
  bar.addEventListener('wheel', function (e) { e.preventDefault(); e.stopPropagation(); var c = center(); to(z * Math.exp(-Math.max(-120, Math.min(120, e.deltaY)) * (e.ctrlKey ? .01 : .0018)), c.x, c.y); }, { passive: false });
  document.addEventListener('keydown', key);
  window.addEventListener('resize', resize);
  return function () {
    evs.forEach(function (v) { wrap.removeEventListener(v[0], v[1], { passive: false }); });
    host.removeEventListener('wheel', wheel, { passive: false }); clearTimeout(slideT);
    document.removeEventListener('keydown', key); window.removeEventListener('resize', resize);
    bar.remove(); wrap.classList.remove('zoomable', 'zoomed', 'panning'); pts.clear();
  };
}
