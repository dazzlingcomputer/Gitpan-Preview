/* ================= 2.0.0(pre_release_3)：图片缩放 =================
 * 滚轮 / 触控板捏合 / 手机双指缩放，放大后可拖动查看；100% = 适应窗口的原始显示大小。
 * 只用 transform，不改变布局；返回清理函数。 */
var ZOOM_MAX = 8;
function imageZoom(wrap, im) {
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
  function wheel(e) {
    e.preventDefault();
    if (gz !== 1) return;
    var dy = e.deltaMode === 1 ? e.deltaY * 16 : (e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY);
    // 触控板捏合在 Chrome / Edge / Firefox 中表现为带 ctrlKey 的滚轮事件，幅度很小，需要更高的灵敏度
    dy = Math.max(-120, Math.min(120, dy));
    to(z * Math.exp(-dy * (e.ctrlKey ? .01 : .0018)), e.clientX, e.clientY);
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
  function gstart(e) { e.preventDefault(); if (!pts.size) gz = z; }
  function gchange(e) { e.preventDefault(); if (!pts.size) to(gz * e.scale, e.clientX, e.clientY); }
  function gend(e) { e.preventDefault(); gz = 1; }
  function key(e) {
    if (MASKS[MASKS.length - 1] !== wrap.closest('.mask') || e.ctrlKey || e.metaKey) return;
    if (e.key === '+' || e.key === '=') to(z * 1.25, null, null, true);
    else if (e.key === '-') to(z / 1.25, null, null, true);
    else if (e.key === '0') to(1, null, null, true);
  }
  function resize() { if (z > 1) paint(); }
  var evs = [['wheel', wheel], ['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up], ['gesturestart', gstart], ['gesturechange', gchange], ['gestureend', gend]];
  evs.forEach(function (v) { wrap.addEventListener(v[0], v[1], { passive: false }); });
  bar.addEventListener('wheel', function (e) { e.preventDefault(); var c = center(); to(z * Math.exp(-Math.max(-120, Math.min(120, e.deltaY)) * (e.ctrlKey ? .01 : .0018)), c.x, c.y); }, { passive: false });
  document.addEventListener('keydown', key);
  window.addEventListener('resize', resize);
  return function () {
    evs.forEach(function (v) { wrap.removeEventListener(v[0], v[1], { passive: false }); });
    document.removeEventListener('keydown', key); window.removeEventListener('resize', resize);
    bar.remove(); wrap.classList.remove('zoomable', 'zoomed', 'panning'); pts.clear();
  };
}
