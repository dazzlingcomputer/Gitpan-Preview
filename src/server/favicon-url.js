/* ============================================================================
 * 网站图标：从 URL 取图（0.1.6）
 *
 * 浏览器直接加载外部图片会让 canvas 被“污染”（无法裁剪导出），所以由 Worker 代取：
 *   · 只允许 https、默认端口、无用户名密码；
 *   · 拒绝 IP 字面量、localhost / .local / .internal / 无点主机名（Worker 本身也无法访问内网，这里是额外的纵深防御）；
 *   · 手动处理重定向（最多 3 次），每一跳都重新校验；
 *   · 8 秒超时；响应必须是图片类型；最多读取 2MB，超过立即中止；
 *   · 取回的图片经裁剪后才作为站点图标保存到仓库——站点不依赖外部 URL，也不会把外部地址写进页面。
 * ========================================================================== */
const FAV_MAX = 2 * 1024 * 1024;
const FAV_TYPES = /^image\/(png|jpeg|jpg|webp|gif|avif|x-icon|vnd\.microsoft\.icon|svg\+xml)$/i;
function faviconUrlCheck(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch (_) { throw new HttpError(400, '链接格式不正确'); }
  if (u.protocol !== 'https:') throw new HttpError(400, '只支持 https:// 图片链接');
  if (u.username || u.password) throw new HttpError(400, '链接中不能包含用户名或密码');
  if (u.port && u.port !== '443') throw new HttpError(400, '只支持默认的 https 端口');
  const h = u.hostname.toLowerCase();
  if (h.includes(':') || h.startsWith('[') || /^[0-9.]+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) throw new HttpError(400, '不允许使用 IP 地址，请使用域名');
  if (!h.includes('.') || h === 'localhost' || /\.(local|localhost|internal|lan|home|corp|intranet)$/.test(h)) throw new HttpError(400, '不允许访问内网地址');
  return u;
}
async function apiLogoFetch(R) {
  const b = await body(R);
  let u = faviconUrlCheck(b.url);
  let res = null;
  for (let hop = 0; hop < 4; hop++) {
    res = await fetch(u.href, {
      redirect: 'manual', headers: { Accept: 'image/*', 'User-Agent': 'Gitpan-Icon-Fetch/0.1.6' }, signal: AbortSignal.timeout(8000),
    }).catch(() => { throw new HttpError(502, '无法下载该图片'); });
    if (res.status >= 300 && res.status < 400 && res.headers.get('Location')) {
      await res.body?.cancel();
      u = faviconUrlCheck(new URL(res.headers.get('Location'), u).href);
      continue;
    }
    break;
  }
  if (!res || !res.ok) { await res?.body?.cancel(); throw new HttpError(502, '图片服务器返回 ' + (res ? res.status : '错误')); }
  const type = (res.headers.get('Content-Type') || '').split(';')[0].trim();
  if (!FAV_TYPES.test(type)) { await res.body?.cancel(); throw new HttpError(415, '该链接不是受支持的图片类型（' + (type || '未知') + '）'); }
  const declared = parseInt(res.headers.get('Content-Length') || '0', 10);
  if (declared > FAV_MAX) { await res.body?.cancel(); throw new HttpError(413, '图片超过 2MB'); }
  const reader = res.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > FAV_MAX) { try { await reader.cancel(); } catch (_) {} throw new HttpError(413, '图片超过 2MB'); }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return new Response(out, { headers: { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' } });
}
