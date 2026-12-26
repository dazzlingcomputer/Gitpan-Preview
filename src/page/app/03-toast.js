/* ================= 提示 / 顶部进度条 ================= */
function toast(msg, type, ms) {
  var t = el('div', { class: 'toast ' + (type || '') }, type === 'load' ? el('div', { class: 'spin' }) : (type === 'ok' ? icon('check') : (type === 'err' ? icon('alert') : null)), el('span', { text: msg }));
  $('#toasts').appendChild(t);
  var closed = false;
  function close() { if (closed) return; closed = true; t.classList.add('out'); setTimeout(function () { t.remove(); }, 300); }
  if (type !== 'load') setTimeout(close, ms || (type === 'err' ? 4200 : 2200));
  return { close: close };
}
var barN = 0;
function bar(on) {
  var b = $('#topbar');
  if (on) { barN++; b.style.opacity = 1; b.style.width = '72%'; }
  else if (--barN <= 0) { barN = 0; b.style.width = '100%'; setTimeout(function () { if (!barN) { b.style.opacity = 0; setTimeout(function () { if (!barN) b.style.width = 0; }, 300); } }, 250); }
}
