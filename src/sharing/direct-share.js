
/* ============================================================================
 * 直链分享（0.1.6b）：无需登录 / 提取码，打开 /d/<令牌> 直接下载
 *
 * 记录与普通分享放在同一个 .gitpan/shares.json 里，用 type: 'direct' 区分（旧版本不认识该类型的记录，
 * 只会把它当成一个没有提取码的分享，但它的 id 不能用于打开 /s/<id>，见 openShare）。
 *   { id, type:'direct', title, items:[文件ID], key:<32位十六进制随机密钥>, created, exp }
 * 令牌 = id(16 hex) + key(32 hex)：id 用于 O(1) 查找，key 是 128 位随机数，不可预测。
 * 令牌与文件 ID、有效期绑定；重新生成会换 key（旧令牌立即失效）；删除分享 / 删除源文件后立即失效。
 * ========================================================================== */
const DIRECT_MINUTES = [30, 60, 1440, 10080, 43200, 0]; // 30 分钟 / 1 小时 / 1 天 / 7 天 / 30 天 / 永久
const randHex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
const isDirect = (s) => !!s && s.type === 'direct';
const directToken = (s) => s.id + s.key;
function directExp(minutes) {
  if (!DIRECT_MINUTES.includes(minutes)) throw new HttpError(400, '有效期无效');
  return minutes ? Date.now() + minutes * 60000 : 0;
}
async function apiDirectCreate(R, b) {
  const ids = uniqIds(b.ids);
  if (ids.length !== 1) throw new HttpError(400, '直链分享一次只能选择一个文件');
  const title = String(b.title == null ? '' : b.title).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60);
  const exp = directExp(Number(b.minutes));
  const s = await mutate(R.env, '创建直链分享', async (tx) => {
    tx.skipIndex = true;
    const e = getItem(tx.index, ids[0]);
    const shares = await tx.getShares();
    const id = newId();
    const item = { id, type: 'direct', title: title || e.n, items: [e.id], key: randHex(16), created: Date.now(), exp };
    shares.items[id] = item;
    tx.setShares(shares);
    return item;
  });
  return json({ id: s.id, type: 'direct', token: directToken(s), title: s.title, exp: s.exp, created: s.created });
}
/** 修改分享：普通分享可改标题 / 有效期（days）/ 提取码；直链可改标题 / 有效期（minutes）/ 重新生成令牌（regen） */
async function apiShareUpdate(R) {
  const b = await body(R);
  if (!validId(b.id)) throw new HttpError(400, '参数错误');
  const out = await mutate(R.env, '修改分享', async (tx) => {
    tx.skipIndex = true;
    const shares = await tx.getShares();
    const s = shares.items[b.id];
    if (!s) throw new HttpError(404, '分享不存在或已被取消');
    if ('title' in b) s.title = String(b.title == null ? '' : b.title).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || s.title;
    if (isDirect(s)) {
      if ('minutes' in b) s.exp = directExp(Number(b.minutes));
      if (b.regen) s.key = randHex(16); // 旧令牌立即失效
    } else {
      if ('days' in b) {
        const days = Number(b.days);
        if (![0, 1, 7, 30].includes(days)) throw new HttpError(400, '有效期无效');
        s.exp = days ? Date.now() + days * 86400000 : 0;
      }
      if ('code' in b) {
        const code = String(b.code == null ? '' : b.code).trim();
        if (code && !/^[A-Za-z0-9]{4,16}$/.test(code)) throw new HttpError(400, '提取码须为 4–16 位字母或数字');
        s.code = code;
      }
    }
    tx.setShares(shares);
    return s;
  });
  return json({ id: out.id, type: isDirect(out) ? 'direct' : 'normal', title: out.title, exp: out.exp || 0, code: out.code || '', token: isDirect(out) ? directToken(out) : undefined });
}
const plain = (status, text, extra) =>
  new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer', ...extra } });
async function openDirect(R, token, cached) {
  const m = /^([0-9a-f]{16})([0-9a-f]{32})$/.exec(token);
  if (!m) throw new HttpError(404, '链接无效');
  const head = cached ? await getHeadCached(R.env) : await getHead(R.env);
  const [shares, index] = await Promise.all([loadShares(R.env, head), loadIndexRO(R.env, head)]);
  const s = shares.items[m[1]];
  // 记录不存在 / 不是直链 / 密钥不对 一律返回 404，不给枚举提示
  if (!s || !isDirect(s) || !safeEq(s.key || '', m[2])) throw new HttpError(404, '链接无效或已被取消');
  if (s.exp && s.exp < Date.now()) throw new HttpError(410, '链接已过期');
  const e = index.items[s.items[0]];
  if (!e) throw new HttpError(404, '文件已被删除');
  return e;
}
/** GET / HEAD /d/<令牌>[/任意文件名]：支持 Range 与断点续传，复用 serveFile（Content-Length / Content-Disposition / 块缓存） */
async function directDownload(R) {
  try {
    const m = /^\/d\/([0-9a-f]{48})(?:\/.*)?$/.exec(R.url.pathname);
    if (!m) throw new HttpError(404, '链接无效');
    let e;
    try { e = await openDirect(R, m[1], true); }
    catch (err) { if (!(err instanceof HttpError) || err.status !== 404) throw err; e = await openDirect(R, m[1], false); } // 缓存可能稍旧：回退实时查询
    let res;
    if (e.t === 'd') { // 文件夹直链：自动打包为 ZIP 下载
      const { index, head } = await snapshot(R.env);
      const dir = getItem(index, e.id);
      res = zipResponse(R, index, head, [dir], dir.n);
      if (R.request.method === 'HEAD') res = new Response(null, { headers: res.headers });
    } else res = await serveFile(R, e, true);
    const h = new Headers(res.headers);
    h.set('Cache-Control', 'private, no-store');
    h.set('X-Robots-Tag', 'noindex');
    h.set('Referrer-Policy', 'no-referrer');
    return new Response(res.body, { status: res.status, headers: h });
  } catch (err) {
    if (err instanceof HttpError) return plain(err.status, err.message, err.headers || {});
    throw err;
  }
}
Object.assign(ROUTES, { 'POST share/update': apiShareUpdate });
