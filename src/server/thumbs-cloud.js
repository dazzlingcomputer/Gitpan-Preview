/* ============================================================================
 * 云端缩略图（0.1.6）
 *
 *   存储：.gitpan/thumbs/<文件ID>/<算法版本>.<文件大小>/<边长>.webp|jpg     （不在 index.json 中，所以不会出现在文件列表 / 数量统计 / 文件夹大小里）
 *   清单：.gitpan/thumbs.json   { v:1, items:{ <文件ID>:{ s:文件大小, v:算法版本, t:时间, l:{ "32":{b:字节,e:"webp"}, ... } } } }
 *   提交成本：一次批量上传（≤ 24 张）= N 个 blob（并发创建）+ 1 次 tree + 1 次 commit，而不是每张缩略图一个提交
 *   唯一标识：文件ID + 文件大小 + 算法版本 + 边长。文件被替换（ID 或大小变化）后旧条目因键不匹配而不会被使用
 *   权限：全部接口都需要登录；读取时还会确认源文件仍然存在
 * ========================================================================== */
const P_THUMBS = '.gitpan/thumbs.json';
const THUMB_DIR = '.gitpan/thumbs/';
const THUMB_PX = [32, 128, 256];
const THUMB_BATCH_MAX = 24;
const THUMB_ONE_MAX = 160 * 1024;
const THUMB_ALGO = 2; // 与前端 THUMB_VER 保持一致；升级后旧版本条目会被识别为过期（stale）
const THUMB_EXT = { webp: 'image/webp', jpg: 'image/jpeg' };
const emptyThumbs = () => ({ v: 1, items: {} });
const thumbPathOf = (id, v, size, px, ext) => THUMB_DIR + id + '/' + v + '.' + size + '/' + px + '.' + ext;
async function loadThumbs(env, head) {
  const t = await readText(env, head, P_THUMBS);
  return t ? JSON.parse(t) : emptyThumbs();
}
function thumbEntryPaths(id, ent) {
  return Object.keys(ent.l || {}).map((px) => thumbPathOf(id, ent.v, ent.s, px, ent.l[px].e));
}
/** 文件删除 / 清理时调用：在同一次提交里移除缩略图文件和清单条目（没有相关条目时什么都不做） */
async function thumbsPurgeTx(env, tx, ids, all) {
  const man = await loadThumbs(env, tx.head);
  let n = 0;
  for (const id of all ? Object.keys(man.items) : ids) {
    const ent = man.items[id];
    if (!ent) continue;
    thumbEntryPaths(id, ent).forEach((p) => tx.tree.push({ path: p, mode: '100644', type: 'blob', sha: null }));
    delete man.items[id];
    n++;
  }
  if (n) tx.tree.push({ path: P_THUMBS, mode: '100644', type: 'blob', content: JSON.stringify(man) });
  return n;
}
function thumbStats(man) {
  let bytes = 0, files = 0, count = 0;
  for (const ent of Object.values(man.items)) {
    files++;
    for (const l of Object.values(ent.l || {})) { bytes += l.b || 0; count++; }
  }
  return { files, count, bytes };
}
async function apiThumbManifest(R) {
  const head = await getHeadCached(R.env);
  const man = await loadThumbs(R.env, head);
  const out = {};
  for (const [id, e] of Object.entries(man.items)) out[id] = { s: e.s, v: e.v, l: Object.keys(e.l || {}).map(Number) };
  return json({ items: out, stats: thumbStats(man), algo: THUMB_ALGO, max: THUMB_BATCH_MAX });
}
async function apiThumbGet(R) {
  const id = R.url.searchParams.get('id'), px = parseInt(R.url.searchParams.get('px'), 10);
  if (!validId(id) || !THUMB_PX.includes(px)) throw new HttpError(400, '参数错误');
  const head = await getHeadCached(R.env);
  const [man, index] = await Promise.all([loadThumbs(R.env, head), loadIndexRO(R.env, head)]);
  const ent = man.items[id], file = index.items[id];
  const l = ent && ent.l && ent.l[px];
  if (!ent || !l || !file || file.t !== 'f' || file.s !== ent.s) throw new HttpError(404, '云端没有该缩略图');
  const res = await fetchFileAt(R.env, head, thumbPathOf(id, ent.v, ent.s, px, l.e));
  if (!res) throw new HttpError(404, '云端缩略图文件缺失');
  return new Response(res.body, {
    headers: {
      'Content-Type': THUMB_EXT[l.e] || 'image/webp',
      'Cache-Control': 'private, max-age=31536000, immutable', // 键里含版本和大小：内容不可变
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'sandbox',
    },
  });
}
/** 批量上传：{ items:[{ id, s(文件大小), v(算法版本), px, e('webp'|'jpg'), d(base64) }] } —— 一次提交 */
async function apiThumbBatch(R) {
  const b = await body(R);
  const list = Array.isArray(b.items) ? b.items.slice(0, THUMB_BATCH_MAX) : [];
  if (!list.length) return json({ saved: 0, skipped: 0 });
  const { index } = await snapshot(R.env);
  const ok = [], skip = [];
  for (const x of list) {
    const f = validId(x && x.id) ? index.items[x.id] : null;
    const good = f && f.t === 'f' && f.s === x.s && Number.isInteger(x.v) && x.v >= 1 && x.v < 1000 && THUMB_PX.includes(x.px)
      && (x.e === 'webp' || x.e === 'jpg') && typeof x.d === 'string' && x.d.length > 20 && x.d.length < THUMB_ONE_MAX * 1.4 && /^[A-Za-z0-9+/=]+$/.test(x.d);
    (good ? ok : skip).push(x);
  }
  if (!ok.length) return json({ saved: 0, skipped: skip.length });
  // 并发创建 blob（每批 6 个，远低于 Worker 的子请求上限）
  const shas = new Array(ok.length);
  for (let i = 0; i < ok.length; i += 6) {
    await Promise.all(ok.slice(i, i + 6).map(async (x, k) => {
      const r = await ghJson(R.env, 'POST', '/git/blobs', { content: x.d, encoding: 'base64' });
      shas[i + k] = r.sha;
    }));
  }
  await mutate(R.env, '保存缩略图（' + ok.length + '）', async (tx) => {
    tx.skipIndex = true;
    const man = await loadThumbs(R.env, tx.head);
    ok.forEach((x, i) => {
      const cur = man.items[x.id];
      if (cur && (cur.v !== x.v || cur.s !== x.s)) { // 旧版本 / 旧大小：整体替换，旧文件一并删除
        thumbEntryPaths(x.id, cur).forEach((p) => tx.tree.push({ path: p, mode: '100644', type: 'blob', sha: null }));
        delete man.items[x.id];
      }
      const ent = man.items[x.id] || (man.items[x.id] = { s: x.s, v: x.v, t: Date.now(), l: {} });
      const old = ent.l[x.px];
      if (old && old.e !== x.e) tx.tree.push({ path: thumbPathOf(x.id, x.v, x.s, x.px, old.e), mode: '100644', type: 'blob', sha: null });
      ent.l[x.px] = { b: Math.floor(x.d.length * 0.75), e: x.e };
      ent.t = Date.now();
      tx.tree.push({ path: thumbPathOf(x.id, x.v, x.s, x.px, x.e), mode: '100644', type: 'blob', sha: shas[i] });
    });
    tx.tree.push({ path: P_THUMBS, mode: '100644', type: 'blob', content: JSON.stringify(man) });
  });
  return json({ saved: ok.length, skipped: skip.length });
}
/** 清除云端缩略图：{ all:true } 或 { ids:[...] }；{ stale:true } 只清除算法版本过期 / 源文件已不存在的条目 */
async function apiThumbDelete(R) {
  const b = await body(R);
  const out = await mutate(R.env, '清除云端缩略图', async (tx) => {
    tx.skipIndex = true;
    if (b.stale) {
      const man = await loadThumbs(R.env, tx.head);
      const dead = Object.keys(man.items).filter((id) => {
        const f = tx.index.items[id], e = man.items[id];
        return !f || f.s !== e.s || e.v !== THUMB_ALGO;
      });
      return { removed: await thumbsPurgeTx(R.env, tx, dead, false) };
    }
    return { removed: await thumbsPurgeTx(R.env, tx, b.all ? [] : uniqIds(b.ids), !!b.all) };
  });
  return json(out);
}
