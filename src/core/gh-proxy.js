
/* ============================================================================
 * 2.0.0(pre_release_2)：GitHub 资源的 Cloudflare 流量代理
 *
 * 存储仓库里的内容本来就全部经由 Worker（/api/file、缩略图接口等）读取，浏览器不直接访问 api.github.com。
 * 这里补上“文档 / 设置里引用的外部 GitHub 资源”（Markdown 图片、提示音 URL）：由 Worker 代为读取，
 * 部分地区无法流畅访问 GitHub 时也能显示。
 * 安全限制：只允许 GitHub 自己的域名；不携带 TOKEN / Cookie；每一跳重定向都重新校验；只返回图片 / 音频 / 视频。
 * ========================================================================== */
const GH_PROXY_HOSTS = /^(github\.com|([a-z0-9-]+\.)*githubusercontent\.com)$/i;
const GH_PROXY_REDIRECT_HOSTS = /^github-[a-z0-9-]+\.s3\.amazonaws\.com$/i;
function ghProxyUrl(raw, redirected) {
  let u;
  try { u = new URL(raw); } catch (_) { throw new HttpError(400, '地址无效'); }
  if (u.protocol !== 'https:' || u.port || u.username || u.password || !(GH_PROXY_HOSTS.test(u.hostname) || (redirected && GH_PROXY_REDIRECT_HOSTS.test(u.hostname))))
    throw new HttpError(403, '只支持代理 GitHub 的资源');
  return u;
}
async function ghProxy(R) {
  let u = ghProxyUrl(R.url.searchParams.get('u') || '', false);
  const headers = { 'User-Agent': 'Gitpan', Accept: 'image/*,audio/*,video/*' };
  const range = R.request.headers.get('Range');
  if (range) headers.Range = range;
  let res;
  for (let hop = 0; ; hop++) {
    res = await fetch(u.toString(), { headers, redirect: 'manual', cf: { cacheEverything: true, cacheTtl: 86400 } });
    if (res.status < 300 || res.status >= 400) break;
    const next = res.headers.get('Location');
    await res.body?.cancel();
    if (!next || hop >= 4) throw new HttpError(502, '重定向次数过多');
    u = ghProxyUrl(new URL(next, u).toString(), true);
  }
  if (!res.ok) { await res.body?.cancel(); throw new HttpError(res.status === 404 ? 404 : 502, '读取 GitHub 资源失败（HTTP ' + res.status + '）'); }
  const type = res.headers.get('Content-Type') || '';
  if (!/^(image|audio|video)\//i.test(type)) { await res.body?.cancel(); throw new HttpError(415, '只代理图片、音频和视频'); }
  const h = {
    'Content-Type': type,
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': 'sandbox',
  };
  for (const k of ['Content-Length', 'Content-Range', 'Accept-Ranges']) if (res.headers.get(k)) h[k] = res.headers.get(k);
  return new Response(res.body, { status: res.status, headers: h });
}
async function sGhProxy(R) { // 分享页面：需要一个有效（且已通过提取码校验）的分享
  await openShare(R, R.url.searchParams.get('s'), true, true);
  return ghProxy(R);
}
Object.assign(ROUTES, { 'GET gh': ghProxy });
Object.assign(SHARE_ROUTES, { 'GET s/gh': sGhProxy });
