
/* ============================================================================
 * 2.0.0：回收站 / 重名冲突 / 分类统计
 *
 * 回收站的向后兼容设计：
 *   删除到回收站 = 把项目从 .gitpan/index.json 移出，登记到独立的 .gitpan/trash.json；
 *   分片（.gitpan/blobs/…）保持原样。旧版本只读取 index.json，因此看不到回收站里的文件，
 *   也不会受影响；旧版本写入的数据在 2.0.0 中同样原样可读。
 * ========================================================================== */
const P_TRASH = '.gitpan/trash.json';
const TRASH_DAYS = [-1, 0, 1, 7, 15, 30]; // -1 = 永久保留；0 = 直接永久删除
/* “永久保留”的到期时间：取 Date 能表示的最大值，旧版本（2.0.0）读到时也只会当作很久以后，回退版本不会误删 */
const TRASH_NEVER = 8640000000000000;
const DAY_MS = 86400000;
const emptyTrash = () => ({ v: 1, entries: {} });
async function loadTrash(env, head) {
  const t = await readText(env, head, P_TRASH);
  return t ? JSON.parse(t) : emptyTrash();
}
async function txTrash(env, tx) {
  if (!tx._trash) tx._trash = await loadTrash(env, tx.head);
  return tx._trash;
}
async function txShares(tx) {
  if (!tx._shares) tx._shares = await tx.getShares();
  return tx._shares;
}
function txSaveTrash(tx) {
  tx.tree = tx.tree.filter((x) => x.path !== P_TRASH);
  tx.tree.push({ path: P_TRASH, mode: '100644', type: 'blob', content: JSON.stringify(tx._trash) });
}
const conflictMode = (m) => (m === 'replace' || m === 'skip' ? m : 'rename');
const findChild = (ix, parent, name, selfId) => children(ix, parent).find((x) => x.id !== selfId && x.n.toLowerCase() === name.toLowerCase());

/** 从索引中摘下一棵子树，返回 { items, files } */
function detach(ix, rootId) {
  const cm = childMap(ix);
  const items = {}, files = [];
  const walk = (id) => {
    const e = ix.items[id];
    if (!e) return;
    items[id] = e;
    if (e.t === 'f') files.push(e);
    else (cm.get(id) || []).forEach((c) => walk(c.id));
    delete ix.items[id];
  };
  walk(rootId);
  return { items, files };
}
/** 永久删除一组文件的分片与云端缩略图 */
async function dropFiles(env, tx, files) {
  for (const f of files) for (let i = 0; i < f.c; i++) tx.tree.push({ path: chunkPath(f.id, i), mode: '100644', type: 'blob', sha: null });
  if (files.length) {
    (tx.dropped = tx.dropped || []).push(...files.map((f) => f.id));
    await thumbsDrop(env, tx, files.map((f) => f.id)).catch(() => {});
  }
}
/** 删除一个项目：days 为 0 时永久删除；否则进回收站（-1 表示永久保留） */
async function removeItem(env, tx, id, days) {
  const ix = tx.index, e = ix.items[id];
  if (!e) return;
  const from = pathOf(ix, e.p).map((p) => p.n);
  const { items, files } = detach(ix, id);
  if (!days) return dropFiles(env, tx, files);
  const trash = await txTrash(env, tx);
  const eid = newId(), now = Date.now();
  trash.entries[eid] = { id: eid, root: id, items, from, parent: e.p, at: now, exp: days < 0 ? TRASH_NEVER : now + days * DAY_MS };
  txSaveTrash(tx);
}
/** “全部替换”：被替换的项目直接永久删除（不进回收站），指向它的分享改指向新项目；
 *  被替换的文件夹里面如果还有单独分享过的内容，一并清理对应的分享记录 */
async function replaceItem(env, tx, oldId, newId_) {
  const shares = await txShares(tx);
  let touched = false;
  for (const s of Object.values(shares.items)) {
    if ((s.items || []).includes(oldId)) { s.items = s.items.map((x) => (x === oldId ? newId_ : x)); touched = true; }
  }
  for (const h of sharesHit(tx.index, [oldId], shares)) {
    if (h.all && !h.remain.includes(newId_)) delete shares.items[h.s.id]; // newId_ 在还原时可能尚未写回索引
    else h.s.items = h.remain;
    touched = true;
  }
  if (touched) tx.setShares(shares);
  await removeItem(env, tx, oldId, 0);
}
/** 被替换项是否可以安全删除：它本身及其内容不能包含本次操作的源项目或刚写入的项目（keep），否则改为自动重命名 */
function canReplace(ix, hitId, keep) {
  for (const id of keep) if (isUnder(ix, id, hitId)) return false;
  return true;
}

/* ---------- 重名检查 ---------- */
async function apiConflicts(R) {
  const b = await body(R);
  const { head, index } = await snapshot(R.env);
  const names = [];
  if (b.kind === 'upload') {
    const parent = b.parent || ROOT;
    assertDir(index, parent);
    const cm = childMap(index);
    for (const f of (Array.isArray(b.files) ? b.files : []).slice(0, 5000)) {
      let cur = parent;
      for (const seg of f.rel || []) {
        const d = (cm.get(cur) || []).find((x) => x.t === 'd' && x.n === seg);
        cur = d && d.id;
        if (!cur) break;
      }
      if (!cur) continue;
      const n = String(f.name || '');
      if ((cm.get(cur) || []).some((x) => x.t === 'f' && x.n.toLowerCase() === n.toLowerCase())) names.push([...(f.rel || []), n].join('/'));
    }
  } else if (b.kind === 'move' || b.kind === 'copy') {
    const to = b.to || ROOT;
    assertDir(index, to);
    for (const id of uniqIds(b.ids)) {
      const it = getItem(index, id);
      if (it.p === to) continue;
      if (findChild(index, to, it.n, id)) names.push(it.n);
    }
  } else if (b.kind === 'restore') {
    const trash = await loadTrash(R.env, head);
    const cm = childMap(index);
    const claimed = new Set();
    for (const en of pickEntries(trash, b)) {
      const root = en.items[en.root];
      let cur = index.items[en.parent] && index.items[en.parent].t === 'd' ? en.parent : (en.parent === ROOT ? ROOT : null);
      if (!cur) {
        cur = ROOT;
        for (const seg of en.from) {
          const d = (cm.get(cur) || []).find((x) => x.t === 'd' && x.n === seg);
          if (!d) { cur = 'new:' + en.from.join('/'); break; }
          cur = d.id;
        }
      }
      const key = cur + '\n' + root.n.toLowerCase();
      if (claimed.has(key) || (cm.get(cur) || []).some((x) => x.n.toLowerCase() === root.n.toLowerCase())) names.push(root.n);
      claimed.add(key);
    }
  } else throw new HttpError(400, '参数错误');
  return json({ names });
}

/* ---------- 回收站 ---------- */
function pickEntries(trash, b) {
  const all = Object.values(trash.entries);
  if (b.all) return all.sort((x, y) => x.at - y.at);
  const ids = uniqIds(b.ids);
  return ids.map((i) => trash.entries[i]).filter(Boolean);
}
async function purgeExpired(env) {
  const trash = await loadTrash(env, await getHead(env));
  const now = Date.now();
  if (!Object.values(trash.entries).some((e) => e.exp <= now)) return 0;
  if (siteCfg(await getConfig(env, await getHead(env))).trashDays === -1) return 0; // 永久保留：任何项目都不自动删除
  const info = await mutate(env, '回收站自动清理', async (tx) => {
    tx.skipIndex = true;
    const t = await txTrash(env, tx);
    const files = [];
    let n = 0;
    if (siteCfg(await getConfig(env, tx.head)).trashDays === -1) return { n, ids: [] };
    for (const en of Object.values(t.entries)) {
      if (en.exp > Date.now()) continue;
      files.push(...Object.values(en.items).filter((x) => x.t === 'f'));
      delete t.entries[en.id];
      n++;
    }
    await dropFiles(env, tx, files);
    txSaveTrash(tx);
    return { n, ids: tx.dropped || [] };
  });
  purgeMedia(info.ids);
  return info.n;
}
let lastPurge = 0;
function maybePurge(R) {
  if (Date.now() - lastPurge < 3600000) return;
  lastPurge = Date.now();
  if (R.ctx && R.ctx.waitUntil) R.ctx.waitUntil(purgeExpired(R.env).catch(() => {}));
}
async function apiTrashList(R) {
  await purgeExpired(R.env).catch(() => {});
  const head = await getHead(R.env);
  const trash = await loadTrash(R.env, head);
  const items = Object.values(trash.entries)
    .sort((a, b) => b.at - a.at)
    .map((en) => {
      const root = en.items[en.root], all = Object.values(en.items);
      return { id: en.id, fid: root.t === 'f' ? en.root : '', n: root.n, t: root.t, s: all.reduce((s, x) => s + (x.t === 'f' ? x.s : 0), 0), count: all.filter((x) => x.t === 'f').length, from: en.from.join(' / ') || '全部文件', at: en.at, exp: en.exp >= TRASH_NEVER ? 0 : en.exp }; // 返回给页面时 exp = 0 表示永久保留
    });
  return json({ items, days: siteCfg(await getConfig(R.env, head)).trashDays });
}
async function apiTrashRestore(R) {
  const b = await body(R);
  const mode = conflictMode(b.conflict);
  const out = await mutate(R.env, '从回收站还原', async (tx) => {
    const trash = await txTrash(R.env, tx);
    let restored = 0, skipped = 0;
    const made = new Set(); // 本次已经还原出来的项目：后面的同名项目不能把它们“替换”掉
    for (const en of pickEntries(trash, b)) {
      const ix = tx.index, root = en.items[en.root];
      let parent = en.parent === ROOT || (ix.items[en.parent] && ix.items[en.parent].t === 'd') ? en.parent : ensureDirs(ix, ROOT, en.from).id;
      const hit = findChild(ix, parent, root.n);
      let name = root.n;
      if (hit) {
        if (mode === 'skip') { skipped++; continue; }
        if (mode === 'replace' && canReplace(ix, hit.id, made)) await replaceItem(R.env, tx, hit.id, root.id);
        else name = uniqueName(ix, parent, name, null, root.t === 'd');
      }
      delete trash.entries[en.id];
      Object.assign(ix.items, en.items);
      ix.items[en.root] = { ...root, p: parent, n: name };
      made.add(en.root);
      restored++;
    }
    txSaveTrash(tx);
    return { restored, skipped };
  });
  return json(out);
}
async function apiTrashPurge(R) {
  const b = await body(R);
  const info = await mutate(R.env, '永久删除回收站项目', async (tx) => {
    tx.skipIndex = true;
    const trash = await txTrash(R.env, tx);
    const files = [];
    let n = 0;
    for (const en of pickEntries(trash, b)) {
      files.push(...Object.values(en.items).filter((x) => x.t === 'f'));
      delete trash.entries[en.id];
      n++;
    }
    await dropFiles(R.env, tx, files);
    txSaveTrash(tx);
    return { n, ids: tx.dropped || [] };
  });
  purgeMedia(info.ids);
  return json({ ok: true, purged: info.n });
}

/* ---------- 分类统计（设置 → 已存储） ---------- */
const CATS = {
  img: 'jpg jpeg png gif webp bmp svg avif heic heif tif tiff ico raw',
  video: 'mp4 mkv mk3d mts 3g2 f4v webm mov avi flv wmv m4v ts m2ts 3gp ogv rmvb',
  audio: 'mp3 flac wav aac m4a m4b ogg opus wma ape aiff',
  doc: 'txt md markdown pdf doc docx xls xlsx ppt pptx csv json xml yml yaml html htm css js mjs ts tsx jsx py c h cpp hpp java go rs rb php sh rtf epub log ini conf toml sql',
  apk: 'apk exe msi dmg pkg deb rpm ipa appimage msix',
  zip: 'zip rar 7z tar gz bz2 xz zst tgz iso',
};
const CAT_OF = Object.fromEntries(Object.entries(CATS).flatMap(([k, v]) => v.split(' ').map((x) => [x, k])));
async function storageByType(env, head, index) {
  const by = { img: 0, video: 0, audio: 0, doc: 0, apk: 0, zip: 0, other: 0, trash: 0 };
  for (const x of Object.values(index.items)) {
    if (x.t !== 'f') continue;
    by[CAT_OF[x.n.slice(x.n.lastIndexOf('.') + 1).toLowerCase()] || 'other'] += x.s;
  }
  for (const en of Object.values((await loadTrash(env, head)).entries)) for (const x of Object.values(en.items)) if (x.t === 'f') by.trash += x.s;
  return by;
}

/* ---------- 2.0.0(pre_release_3)：媒体播放进度（全局，保存在 .gitpan/progress.json） ----------
 * t = 0 表示“已播完 / 从头开始”，保留记录和时间戳，避免其他设备用本地的旧进度覆盖。最多保留 500 条。 */
const P_PROGRESS = '.gitpan/progress.json';
const PROGRESS_MAX = 500;
async function loadProgress(env, head) {
  const t = await readText(env, head, P_PROGRESS);
  try { const d = t ? JSON.parse(t) : null; return d && d.items ? d : { v: 1, items: {} }; } catch (_) { return { v: 1, items: {} }; }
}
async function apiProgressGet(R) {
  const id = R.url.searchParams.get('id') || '';
  const data = await loadProgress(R.env, await getHead(R.env));
  return json({ item: Object.prototype.hasOwnProperty.call(data.items, id) ? data.items[id] : null });
}
async function apiProgressPut(R) {
  const b = await body(R);
  const id = String(b.id || ''), t = Math.round(Number(b.t) * 10) / 10, d = Math.round(Number(b.d) * 10) / 10;
  if (!id || !(t >= 0) || !(d > 0) || t > d + 1) throw new HttpError(400, '播放进度无效');
  const { head, index } = await snapshot(R.env);
  if (!Object.prototype.hasOwnProperty.call(index.items, id)) return json({ ok: false });
  const before = (await loadProgress(R.env, head)).items[id];
  if (before ? Math.abs(before.t - t) < 1 : !t) return json({ ok: true, at: before ? before.at : 0 }); // 没有变化：不产生提交
  const at = Date.now();
  await mutate(R.env, '记录播放进度', async (tx) => {
    const data = await loadProgress(R.env, tx.head);
    data.items[id] = { t, d, at };
    const ids = Object.keys(data.items).filter((k) => tx.index.items[k]).sort((x, y) => data.items[y].at - data.items[x].at).slice(0, PROGRESS_MAX);
    const items = {};
    for (const k of ids) items[k] = data.items[k];
    tx.skipIndex = true;
    tx.tree.push({ path: P_PROGRESS, mode: '100644', type: 'blob', content: JSON.stringify({ v: 1, items }) });
  });
  return json({ ok: true, at });
}

Object.assign(ROUTES, {
  'GET progress': apiProgressGet,
  'PUT progress': apiProgressPut,
  'POST conflicts': apiConflicts,
  'GET trash/list': apiTrashList,
  'POST trash/restore': apiTrashRestore,
  'POST trash/purge': apiTrashPurge,
});
