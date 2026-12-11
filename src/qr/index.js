// 本地二维码生成（qrcode-generator，MIT）：分享链接不会发送给任何第三方二维码服务
import qrcode from 'qrcode-generator';

function make(text) {
  const q = qrcode(0, 'M'); // 自动选择版本，纠错等级 M
  q.addData(String(text), 'Byte');
  q.make();
  return q;
}
/** 绘制到 canvas：整数像素的模块 + 4 模块静区（扫码要求），黑白高对比 */
function toCanvas(text, size) {
  const q = make(text), n = q.getModuleCount(), quiet = 4, cell = Math.max(2, Math.floor((size || 256) / (n + quiet * 2)));
  const px = cell * (n + quiet * 2), c = document.createElement('canvas');
  c.width = c.height = px;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, px, px); g.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (q.isDark(r, k)) g.fillRect((k + quiet) * cell, (r + quiet) * cell, cell, cell);
  return c;
}
function toPng(text, size) {
  const c = toCanvas(text, size || 512);
  return new Promise((res) => c.toBlob((b) => res(b), 'image/png'));
}
/** 供自动化测试使用的矩阵 */
function matrix(text) { const q = make(text), n = q.getModuleCount(), m = []; for (let r = 0; r < n; r++) { const row = []; for (let k = 0; k < n; k++) row.push(q.isDark(r, k) ? 1 : 0); m.push(row); } return m; }
window.GPQR = { toCanvas, toPng, matrix };
