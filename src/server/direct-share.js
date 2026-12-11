/* ============================================================================
 * 直链分享（0.1.6）—— 与普通“网盘分享”共用 .gitpan/shares.json，用 type:'direct' 区分
 *
 *   · 链接：/d/<分享ID(16 hex)>.<密钥(48 hex = 192 位随机)>[/文件名]   （文件名只是给下载工具看的，不参与鉴权）
 *   · 令牌绑定：分享记录里保存 文件ID / 有效期 / 密钥；改 URL 无法访问其他文件
 *   · items 字段与普通分享相同（[文件ID]），所以“删除源文件 → 清理分享”的既有逻辑自动让直链失效
 *   · 重新生成 = 换新密钥，旧链接立即失效；修改有效期不需要换密钥（有效期保存在服务端）
 *   · 不记录任何下载统计：Worker 没有可靠的持久计数器，宁可不提供，也不显示不准确的数字
 * ========================================================================== */
const DIRECT_DAYS = [0, 1, 7, 30];
const directSecret = () => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');
const isDirect = (s) => !!s && s.type === 'direct';
const directPath = (s) => '/d/' + s.id + '.' + s.sk;
const shareTitleOf = (v) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60);

async function apiDirectCreate(R) {
  const b = await body(R);
  const fileId = b.id;
  const days = Number(b.days);
  if (!validId(fileId)) throw new HttpError(400, '参数错误');
  if (!DIRECT_DAYS.includes(days)) throw new HttpError(400, '有效期无效');
  const s = await mutate(R.env, '创建直链分享', async (tx) => {
    tx.skipIndex = true;
    const e = tx.index.items[fileId];
    if (!e || e.t !== 'f') throw new HttpError(400, '直链分享只支持单个文件');
    const shares = await tx.getShares();
    const now = Date.now();
    const id = newId();
    const item = {
      id, type: 'direct', title: shareTitleOf(b.title) || e.n, items: [fileId], file: fileId,
      sk: directSecret(), code: '', created: now, exp: days ? now + days * 86400000 : 0,
    };
    shares.items[id] = item;
    tx.setShares(shares);
    return item;
  });
  return json({ id: s.id, type: 'direct', path: directPath(s), title: s.title, created: s.created, exp: s.exp });
}

/** 修改分享：标题 / 有效期（两类分享通用）；regen=true 仅直链：换新密钥，旧链接立即失效 */
async function apiShareUpdate(R) {
  const b = await body(R);
  if (!validId(b.id)) throw new HttpError(400, '参数错误');
  if ('days' in b && !DIRECT_DAYS.includes(Number(b.days))) throw new HttpError(400, '有效期无效');
  const out = await mutate(R.env, '修改分享', async (tx) => {
    tx.skipIndex = true;
    const shares = await tx.getShares();
    const s = shares.items[b.id];
    if (!s) throw new HttpError(404, '分享不存在');
    if ('title' in b) s.title = shareTitleOf(b.title) || s.title;
    if ('days' in b) { const d = Number(b.days); s.exp = d ? Date.now() + d * 86400000 : 0; }
    if (b.regen) {
      if (!isDirect(s)) throw new HttpError(400, '只有直链分享可以重新生成链接');
      s.sk = directSecret();
      if (!('days' in b) && s.exp && s.exp < Date.now()) throw new HttpError(400, '分享已过期，请同时设置新的有效期');
    }
    tx.setShares(shares);
    return s;
  });
  return json({ id: out.id, type: isDirect(out) ? 'direct' : 'normal', title: out.title, exp: out.exp, path: isDirect(out) ? directPath(out) : undefined });
}

const plain = (status, text, extra) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...(extra || {}) } });
const asciiName = (n) => String(n).replace(/[^\x20-\x7e]|["\\%;]/g, '_');

/** 公开入口：GET / HEAD /d/<令牌>。不需要登录和提取码，但令牌必须与分享记录完全匹配，且未过期、文件仍然存在 */
async function directDownload(request, env, ctx, url) {
  const m = /^\/d\/([0-9a-f]{16})\.([0-9a-f]{48})(?:\/.*)?$/.exec(url.pathname);
  if (!m) return plain(404, '链接无效');
  const find = async (cached) => {
    const head = cached ? await getHeadCached(env) : await getHead(env);
    const [shares, index] = await Promise.all([loadShares(env, head), loadIndexRO(env, head)]);
    const s = shares.items[m[1]];
    if (!s || !isDirect(s) || !safeEq(String(s.sk || ''), m[2])) return null;
    return { s, e: index.items[s.file] };
  };
  // 刚创建的链接可能还不在 4 秒的 HEAD 缓存里：缓存查不到时回退到实时查询。已撤销的链接最多在缓存过期前（≤4 秒）仍可访问
  let hit = await find(true);
  if (!hit) hit = await find(false);
  if (!hit) return plain(404, '链接不存在或已被撤销');
  if (hit.s.exp && hit.s.exp < Date.now()) return plain(410, '链接已过期');
  if (!hit.e || hit.e.t !== 'f' || !hit.s.items.includes(hit.e.id)) return plain(404, '文件已被删除');
  const res = await serveFile({ request, env, ctx, url }, hit.e, true);
  const h = new Headers(res.headers);
  h.set('Cache-Control', 'no-store'); // 撤销 / 过期必须立即生效，不允许任何中间层缓存
  h.set('Referrer-Policy', 'no-referrer');
  h.set('X-Robots-Tag', 'noindex, nofollow');
  h.set('Content-Disposition', 'attachment; filename="' + asciiName(hit.e.n) + "\"; filename*=UTF-8''" + rfc5987(hit.e.n));
  return new Response(res.body, { status: res.status, headers: h });
}
