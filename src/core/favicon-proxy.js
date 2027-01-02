
/* ============================================================================
 * 网站图标：从 URL 导入（0.1.6b）
 *
 * 浏览器跨域读不到别人的图片（没有 CORS），所以由 Worker 代为下载，再交给前端的裁剪界面；
 * 确认后走原有的 PUT /api/logo 保存到 GitHub 仓库，因此最终不依赖任何外部站点。
 * 这是一个“让服务器去访问任意地址”的功能，必须防 SSRF：
 *   · 只接受 https://，端口只能是默认的 443，不允许 URL 里带用户名 / 密码；
 *   · 主机名不能是 IP 字面量（含 IPv6）、localhost、没有点的内网主机名，以及 .local / .internal / .lan 等保留后缀；
 *   · 不自动跟随重定向：最多手动跟随 3 次，每一跳都重新校验；
 *   · 8 秒超时，最大 2MB（边读边计数，超过立即中止）；
 *   · 只接受真正的位图（按文件头识别 PNG / JPEG / GIF / WebP / ICO / BMP / AVIF），拒绝 SVG 和其他类型；
 *   · 必须已登录，且只返回图片字节，不回传上游的任何响应头。
 * Cloudflare Workers 本身也无法连接到私有网段，这里是第二层防护。
 * ========================================================================== */
const FAV_MAX = 2 * 1024 * 1024;
function favUrlCheck(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch (_) { throw new HttpError(400, '地址格式不正确'); }
  if (u.protocol !== 'https:') throw new HttpError(400, '只支持 HTTPS 图片地址');
  if (u.username || u.password) throw new HttpError(400, '地址里不能包含用户名或密码');
  if (u.port && u.port !== '443') throw new HttpError(400, '只支持默认的 443 端口');
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!h || h.startsWith('[') || h.includes(':')) throw new HttpError(400, '不允许使用 IP 地址');
  if (/^[0-9.]+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) throw new HttpError(400, '不允许使用 IP 地址');
  if (!h.includes('.') || h === 'localhost' || /\.(localhost|local|internal|lan|home|corp|intranet|test|invalid|example)$/.test(h)) throw new HttpError(400, '不允许访问内网或保留地址');
  return u;
}
function favSniff(b) {
  const at = (o, s) => s.split('').every((c, i) => b[o + i] === c.charCodeAt(0));
  if (b.length > 8 && b[0] === 0x89 && at(1, 'PNG')) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 6 && (at(0, 'GIF87a') || at(0, 'GIF89a'))) return 'image/gif';
  if (b.length > 12 && at(0, 'RIFF') && at(8, 'WEBP')) return 'image/webp';
  if (b.length > 4 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) return 'image/x-icon';
  if (b.length > 2 && b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
  if (b.length > 12 && at(4, 'ftyp') && (at(8, 'avif') || at(8, 'avis'))) return 'image/avif';
  return '';
}
async function apiLogoFetch(R) {
  const b = await body(R);
  let u = favUrlCheck(b.url);
  let res;
  for (let hop = 0; ; hop++) {
    try {
      res = await fetch(u.toString(), { redirect: 'manual', headers: { Accept: 'image/*', 'User-Agent': 'Gitpan-Favicon-Import' }, signal: AbortSignal.timeout(8000) });
    } catch (_) { throw new HttpError(502, '无法下载该图片（连接失败或超时）'); }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      await res.body?.cancel();
      if (hop >= 3) throw new HttpError(400, '重定向次数过多');
      u = favUrlCheck(new URL(res.headers.get('location'), u).toString());
      continue;
    }
    break;
  }
  if (!res.ok) { await res.body?.cancel(); throw new HttpError(502, '图片下载失败（HTTP ' + res.status + '）'); }
  const cl = parseInt(res.headers.get('content-length') || '0', 10);
  if (cl > FAV_MAX) { await res.body?.cancel(); throw new HttpError(413, '图片不能超过 2MB'); }
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > FAV_MAX) { await reader.cancel(); throw new HttpError(413, '图片不能超过 2MB'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { bytes.set(c, o); o += c.length; }
  const type = favSniff(bytes);
  if (!type) throw new HttpError(400, '该地址返回的不是受支持的图片（支持 PNG / JPEG / GIF / WebP / ICO / BMP / AVIF）');
  return new Response(bytes, { headers: { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' } });
}
Object.assign(ROUTES, { 'POST logo/fetch': apiLogoFetch });
