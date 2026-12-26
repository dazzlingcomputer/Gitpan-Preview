
/* ============================================================================
 * 云端缩略图（0.1.6b）
 *
 * 位置：.gitpan/thumbs/ （不在文件索引里，所以不会出现在文件列表、文件数量和文件夹大小统计中）
 *   m-<0-f>.json     清单分片（按文件 ID 的首个十六进制字符分成 16 片，避免一个超大的清单）
 *   p/<时间>-<随机>.bin   “缩略图包”：一次批量上传的多张缩略图拼成一个 blob
 *
 * 为什么用“包 + 清单”而不是“一张缩略图一个文件”：GitHub 上每个文件都要单独创建 blob，读取也要单独调用一次 API。
 * 一次批量上传只需要 1 个 blob + 1 次提交（不管多少张），读取时同一个包里的相邻缩略图共用 Worker 的块缓存。
 *
 * 清单项：{ [文件ID]: { s: 文件大小, v: 算法版本, w: 'w'|'j'（webp / jpeg）, m: [包, 偏移, 长度], l?: [...], c: 创建时间 } }
 * 缩略图唯一标识 = 文件 ID + 文件大小 + 算法版本 + 尺寸级别：文件被替换（新 ID / 新大小）或算法升级后自然不匹配。
 * 权限：读取走与文件相同的登录 / 分享校验；上传只接受“文件存在且大小一致”的缩略图。
 * ========================================================================== */
const P_THUMBS = '.gitpan/thumbs';
const thShard = (id) => P_THUMBS + '/m-' + id[0] + '.json';
const TH_LIMIT = { m: 96 * 1024, l: 256 * 1024 }; // 单张上限
const TH_BODY_MAX = 6 * 1024 * 1024;
const TH_ITEMS_MAX = 120;
const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const thEmpty = () => ({ v: 1, items: {} });
async function thShardRead(env, head, id) {
  const t = await readText(env, head, thShard(id));
  if (!t) return { obj: thEmpty(), existed: false };
  try {
    const o = JSON.parse(t);
    return { obj: o && o.items ? o : thEmpty(), existed: true };
  } catch (_) {
    return { obj: thEmpty(), existed: true };
  }
}
function thKind(b) { // 校验魔数：只接受 WebP / JPEG
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'w';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'j';
  return '';
}
const thPackCache = new Map();
let thPackBytes = 0;
async function thPackRead(env, head, pack, off, len) {
  const key = pack + ':' + off + ':' + len;
  const hit = thPackCache.get(key);
  if (hit) { thPackCache.delete(key); thPackCache.set(key, hit); return hit; }
  const path = P_THUMBS + '/p/' + pack;
  for (let at = 0; ; at++) {
    mstat.api++;
    const res = await fetch(repoUrl(env, '/contents/' + encodeURI(path) + '?ref=' + head.commit), {
      headers: ghHeaders(env, { Accept: RAW_ACCEPT, Range: 'bytes=' + off + '-' + (off + len - 1) }),
    });
    if (res.status === 404 && at < 1) { await res.body?.cancel(); await sleep(300); continue; } // 刚提交后的复制延迟
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      if (res.status === 404) throw new HttpError(404, '缩略图不存在');
      throw ghError(res, d);
    }
    let buf = new Uint8Array(await res.arrayBuffer());
    if (res.status === 200 && buf.length > len) buf = buf.subarray(off, off + len); // 上游忽略了 Range
    if (buf.length !== len) throw new HttpError(502, '缩略图数据不完整');
    thPackCache.set(key, buf);
    thPackBytes += buf.length;
    while (thPackBytes > 8 * 1024 * 1024 && thPackCache.size > 1) {
      const k = thPackCache.keys().next().value;
      thPackBytes -= thPackCache.get(k).length;
      thPackCache.delete(k);
    }
    return buf;
  }
}
async function thServe(R, fid, size, ver, lvl, head) {
  const { obj } = await thShardRead(R.env, head, fid);
  const ent = obj.items[fid];
  const loc = ent && ent.s === size && ent.v === ver ? ent[lvl] : null;
  if (!loc) throw new HttpError(404, '没有云端缩略图');
  const buf = await thPackRead(R.env, head, loc[0], loc[1], loc[2]);
  return new Response(buf, {
    headers: {
      'Content-Type': ent.w === 'j' ? 'image/jpeg' : 'image/webp',
      'Cache-Control': 'private, max-age=31536000, immutable', // 键里含文件大小和算法版本，内容不可变
      'Content-Security-Policy': 'sandbox',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
function thParams(R) {
  const q = R.url.searchParams;
  const id = q.get('id');
  if (!validId(id)) throw new HttpError(400, '参数错误');
  const lvl = q.get('lvl') === 'l' ? 'l' : 'm';
  return { id, size: parseInt(q.get('sz') || '', 10), ver: parseInt(q.get('v') || '', 10), lvl }; // sz = 文件大小（s 在分享接口里已经表示分享 id）
}
async function apiThumbGet(R) {
  const p = thParams(R);
  return thServe(R, p.id, p.size, p.ver, p.lvl, await getHeadCached(R.env));
}
async function sThumb(R) { // 分享页面：按分享范围校验后读取
  const c = await openShare(R, R.url.searchParams.get('s'), true, true);
  const p = thParams(R);
  const e = c.index.items[p.id];
  if (!e || e.t !== 'f' || !inShare(c.index, c.s, p.id)) throw new HttpError(404, '文件不存在');
  return thServe(R, p.id, p.size, p.ver, p.lvl, c.head);
}
/** 批量查询哪些文件已有云端缩略图（一次请求代替 N 次 404） */
async function apiThumbsHas(R) {
  const b = await body(R);
  const items = Array.isArray(b.items) ? b.items.slice(0, 500) : [];
  const head = await getHeadCached(R.env);
  const shards = new Map(), have = {};
  for (const it of items) {
    if (!it || !validId(it.id)) continue;
    const c = it.id[0];
    if (!shards.has(c)) shards.set(c, (await thShardRead(R.env, head, it.id)).obj);
    const ent = shards.get(c).items[it.id];
    if (ent && ent.s === it.s && ent.v === it.v) have[it.id] = { m: !!ent.m, l: !!ent.l };
  }
  return json({ have });
}
/** 批量上传：请求体 = 4 字节头长度(BE) + JSON 头 { items:[{id,s,v,lvl,len}] } + 依次拼接的图片数据 */
async function apiThumbsPut(R) {
  const buf = new Uint8Array(await R.request.arrayBuffer());
  if (buf.length < 8 || buf.length > TH_BODY_MAX) throw new HttpError(413, '缩略图批次过大（上限 6MB）');
  const hl = u32(buf, 0);
  if (hl < 2 || 4 + hl > buf.length) throw new HttpError(400, '请求格式错误');
  let hdr;
  try { hdr = JSON.parse(new TextDecoder().decode(buf.subarray(4, 4 + hl))); } catch (_) { throw new HttpError(400, '请求格式错误'); }
  const list = Array.isArray(hdr.items) ? hdr.items.slice(0, TH_ITEMS_MAX) : [];
  const head0 = await getHead(R.env);
  const ix0 = await loadIndexRO(R.env, head0);
  const valid = [], skipped = [];
  let pos = 4 + hl;
  const parts = [];
  for (const it of list) {
    const len = Number(it && it.len);
    if (!Number.isInteger(len) || len < 16 || pos + len > buf.length) throw new HttpError(400, '请求格式错误');
    const data = buf.subarray(pos, pos + len);
    pos += len;
    const lvl = it.lvl === 'l' ? 'l' : 'm';
    const e = validId(it.id) ? ix0.items[it.id] : null;
    const w = thKind(data);
    if (!e || e.t !== 'f' || e.s !== it.s || !Number.isInteger(it.v) || it.v < 1 || it.v > 99 || !w || len > TH_LIMIT[lvl]) { skipped.push(it && it.id); continue; }
    valid.push({ id: it.id, s: it.s, v: it.v, lvl, w, off: 0, len });
    parts.push(data);
  }
  if (!valid.length) return json({ saved: 0, skipped });
  // 云盘里已经有同样的缩略图（同一文件大小、算法版本、格式、级别）就不重复写入：不产生新提交
  const pre = new Map(), fresh = [], freshParts = [];
  let existing = 0;
  for (let i = 0; i < valid.length; i++) {
    const v = valid[i], c = v.id[0];
    if (!pre.has(c)) pre.set(c, (await thShardRead(R.env, head0, v.id)).obj);
    const ent = pre.get(c).items[v.id];
    if (ent && ent.s === v.s && ent.v === v.v && ent.w === v.w && ent[v.lvl]) { existing++; continue; }
    fresh.push(v); freshParts.push(parts[i]);
  }
  if (!fresh.length) return json({ saved: 0, skipped, existing });
  valid.length = 0; valid.push(...fresh); parts.length = 0; parts.push(...freshParts);
  const packLen = parts.reduce((n, p) => n + p.length, 0);
  const pack = new Uint8Array(packLen);
  let o = 0;
  valid.forEach((v, i) => { v.off = o; pack.set(parts[i], o); o += parts[i].length; });
  const blob = await ghJson(R.env, 'POST', '/git/blobs', { content: toB64(pack), encoding: 'base64' });
  const name = Date.now().toString(36) + '-' + randHex(4) + '.bin';
  let saved = 0;
  await mutate(R.env, '缩略图 +' + valid.length, async (tx) => {
    tx.skipIndex = true;
    saved = 0;
    const byShard = new Map();
    for (const v of valid) {
      const e = tx.index.items[v.id];
      if (!e || e.t !== 'f' || e.s !== v.s) continue; // 提交前文件被删除 / 替换
      const c = v.id[0];
      if (!byShard.has(c)) byShard.set(c, (await thShardRead(R.env, tx.head, v.id)).obj);
      const obj = byShard.get(c);
      let ent = obj.items[v.id];
      if (!ent || ent.s !== v.s || ent.v !== v.v) ent = obj.items[v.id] = { s: v.s, v: v.v, w: v.w, c: Date.now() };
      if (ent.w !== v.w) continue; // 同一文件的两个级别必须是同一种格式
      ent[v.lvl] = [name, v.off, v.len];
      saved++;
    }
    if (!saved) throw new HttpError(409, '文件已变化，缩略图未保存');
    for (const [c, obj] of byShard) tx.tree.push({ path: P_THUMBS + '/m-' + c + '.json', mode: '100644', type: 'blob', content: JSON.stringify(obj) });
    tx.tree.push({ path: P_THUMBS + '/p/' + name, mode: '100644', type: 'blob', sha: blob.sha });
    tx.thumbShards = byShard;
  });
  return json({ saved, skipped, existing });
}
/** 文件被删除时：在同一次提交里清理对应的清单项（包文件里的空间留作垃圾，可用“清除云端缩略图”整体回收） */
async function thumbsDrop(env, tx, fileIds) {
  const byShard = new Map();
  for (const id of fileIds) {
    const c = id[0];
    if (!byShard.has(c)) byShard.set(c, await thShardRead(env, tx.head, id));
    delete byShard.get(c).obj.items[id];
  }
  for (const [c, s] of byShard) {
    if (!s.existed) continue;
    tx.tree.push({ path: P_THUMBS + '/m-' + c + '.json', mode: '100644', type: 'blob', content: JSON.stringify(s.obj) });
  }
}
async function thTreeList(env, head) {
  const res = await gh(env, 'GET', '/git/trees/' + head.commit + ':' + P_THUMBS + '?recursive=1');
  if (res.status === 404) { await res.body?.cancel(); return []; }
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw ghError(res, d);
  return (d.tree || []).filter((x) => x.type === 'blob');
}
async function apiThumbsStats(R) {
  const head = await getHead(R.env);
  const list = await thTreeList(R.env, head);
  let packBytes = 0, packs = 0, files = 0, liveBytes = 0;
  for (const x of list) if (x.path.startsWith('p/')) { packBytes += x.size || 0; packs++; }
  for (const x of list) {
    if (!/^m-[0-9a-f]\.json$/.test(x.path)) continue;
    const { obj } = await thShardRead(R.env, head, x.path[2] + '0000000000000000'.slice(1));
    for (const e of Object.values(obj.items)) { files++; for (const k of ['m', 'l']) if (e[k]) liveBytes += e[k][2]; }
  }
  return json({ files, liveBytes, packBytes, packs });
}
async function apiThumbsDelete(R) {
  const b = R.request.method === 'POST' ? await body(R) : {};
  const ids = b && Array.isArray(b.ids) ? uniqIds(b.ids) : null; // 没有 ids = 清除全部
  const removed = await mutate(R.env, ids ? '清理云端缩略图' : '清除云端缩略图', async (tx) => {
    tx.skipIndex = true;
    if (ids) { await thumbsDrop(R.env, tx, ids); return ids.length; }
    const list = await thTreeList(R.env, tx.head);
    list.forEach((x) => tx.tree.push({ path: P_THUMBS + '/' + x.path, mode: '100644', type: 'blob', sha: null }));
    return list.length;
  });
  return json({ ok: true, removed });
}
Object.assign(ROUTES, {
  'GET thumb': apiThumbGet,
  'POST thumbs/has': apiThumbsHas,
  'PUT thumbs/put': apiThumbsPut,
  'GET thumbs/stats': apiThumbsStats,
  'POST thumbs/delete': apiThumbsDelete,
  'DELETE thumbs': apiThumbsDelete,
});
Object.assign(SHARE_ROUTES, { 'GET s/thumb': sThumb });
