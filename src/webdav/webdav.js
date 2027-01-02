

/* ============================================================================
 * 2.1.0：WebDAV 服务端（挂载点 /dav/）
 *
 * 直接读写 .gitpan/index.json 与分片，没有第二份索引，网页端与 WebDAV 看到的是同一份数据。
 * 认证：HTTP Basic（用户名任意，密码 = WEBDAV_PASSWORD，未设置时 = PASSWORD）。GitHub Token 不下发。
 * PUT 是标准单请求上传：受 Cloudflare 请求体上限约束（Free / Pro 100MB），无法靠服务端分片绕过。
 * 锁（LOCK）是单实例内存中的“建议锁”，仅为兼容 Windows / Finder；并发安全靠 Git 提交的乐观重试 + If-Match。
 * ========================================================================== */
const DAV_ROOT = '/dav';
const DAV_METHODS = 'OPTIONS, PROPFIND, PROPPATCH, GET, HEAD, PUT, MKCOL, DELETE, MOVE, COPY, LOCK, UNLOCK';
const davLocks = new Map(); // 路径(小写) -> { token, exp, depth }
const xmlEsc = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const davEmpty = (status, headers) => new Response(null, { status, headers: headers || {} });
const davXml = (status, xml, headers) => new Response('<?xml version="1.0" encoding="utf-8"?>\n' + xml, { status, headers: { 'Content-Type': 'application/xml; charset=utf-8', ...headers } });
const davEtag = (e) => '"' + e.id + '-' + (e.s || 0) + '"';

function davSegments(pathname) {
  if (pathname !== DAV_ROOT && !pathname.startsWith(DAV_ROOT + '/')) throw new HttpError(403, '路径超出 WebDAV 范围');
  return pathname.slice(DAV_ROOT.length).split('/').filter(Boolean).map((s) => {
    let d;
    try { d = decodeURIComponent(s); } catch (_) { throw new HttpError(400, '路径编码无效'); }
    return cleanName(d);
  });
}
/** 返回 { entry, parent, name }；entry 为 null 表示不存在，parent 为 null 表示上级目录也不存在 */
function davResolve(ix, segs, cm) {
  const kids = cm || childMap(ix);
  let cur = { id: ROOT, t: 'd', n: '', m: 0 };
  for (let i = 0; i < segs.length; i++) {
    if (cur.t !== 'd') return { entry: null, parent: null, name: '' };
    const list = kids.get(cur.id) || [];
    const next = list.find((x) => x.n === segs[i]) || list.find((x) => x.n.toLowerCase() === segs[i].toLowerCase());
    if (!next) return { entry: null, parent: i === segs.length - 1 ? cur : null, name: segs[i] };
    if (i === segs.length - 1) return { entry: next, parent: cur, name: next.n };
    cur = next;
  }
  return { entry: cur, parent: null, name: '' };
}
const davHref = (segs, dir) => DAV_ROOT + segs.map((s) => '/' + rfc5987(s)).join('') + (dir ? '/' : '');
function davProps(e, segs) {
  const dir = e.t === 'd';
  const m = new Date(e.m || 0);
  const lock = davLocks.get(segs.join('/').toLowerCase());
  return '<D:response><D:href>' + xmlEsc(davHref(segs, dir)) + '</D:href><D:propstat><D:prop>' +
    '<D:displayname>' + xmlEsc(segs.length ? segs[segs.length - 1] : '') + '</D:displayname>' +
    '<D:resourcetype>' + (dir ? '<D:collection/>' : '') + '</D:resourcetype>' +
    '<D:getlastmodified>' + m.toUTCString() + '</D:getlastmodified>' +
    '<D:creationdate>' + m.toISOString() + '</D:creationdate>' +
    (dir ? '' : '<D:getcontentlength>' + (e.s || 0) + '</D:getcontentlength><D:getetag>' + xmlEsc(davEtag(e)) + '</D:getetag><D:getcontenttype>' + xmlEsc(mimeOf(e.n, false)) + '</D:getcontenttype>') +
    '<D:supportedlock><D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry></D:supportedlock>' +
    (lock && lock.exp > Date.now() ? '<D:lockdiscovery>' + davActiveLock(lock, segs) + '</D:lockdiscovery>' : '<D:lockdiscovery/>') +
    '</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>';
}
const davActiveLock = (l, segs) => '<D:activelock><D:locktype><D:write/></D:locktype><D:lockscope><D:exclusive/></D:lockscope><D:depth>' + l.depth + '</D:depth><D:timeout>Second-' + Math.max(1, Math.round((l.exp - Date.now()) / 1000)) + '</D:timeout><D:locktoken><D:href>' + l.token + '</D:href></D:locktoken><D:lockroot><D:href>' + xmlEsc(davHref(segs)) + '</D:href></D:lockroot></D:activelock>';
/** 目标（或其上级 depth:infinity 锁）被他人锁定时返回 423 */
function davCheckLock(request, segs) {
  const given = request.headers.get('If') || '';
  for (let i = segs.length; i >= 0; i--) {
    const l = davLocks.get(segs.slice(0, i).join('/').toLowerCase());
    if (!l || l.exp <= Date.now() || (i < segs.length && l.depth !== 'infinity')) continue;
    if (given.indexOf(l.token) < 0) throw new HttpError(423, '资源已被锁定');
  }
}
async function davAuth(request, env) {
  const h = request.headers.get('Authorization') || '';
  const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(h);
  if (!m) return false;
  let pw = '';
  try {
    const s = new TextDecoder().decode(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0)));
    pw = s.slice(s.indexOf(':') + 1);
  } catch (_) { return false; }
  const want = String(env.WEBDAV_PASSWORD || env.PASSWORD);
  const ok = safeEq(await hmac('gitpan-dav', pw), await hmac('gitpan-dav', want));
  if (!ok) await sleep(700);
  return ok;
}

async function davPropfind(R, segs) {
  const depth = (R.request.headers.get('Depth') || 'infinity').toLowerCase();
  const { index } = await snapshot(R.env);
  const cm = childMap(index);
  const { entry } = davResolve(index, segs, cm);
  if (!entry) throw new HttpError(404, '不存在');
  const out = [davProps(entry, segs)];
  const walk = (e, path, deep) => {
    for (const c of cm.get(e.id) || []) {
      const p = path.concat(c.n);
      out.push(davProps(c, p));
      if (out.length > 10000) throw new HttpError(403, '目录过大，请使用 Depth: 1');
      if (deep && c.t === 'd') walk(c, p, deep);
    }
  };
  if (depth !== '0' && entry.t === 'd') walk(entry, segs, depth === 'infinity');
  return davXml(207, '<D:multistatus xmlns:D="DAV:">' + out.join('') + '</D:multistatus>');
}
async function davGet(R, segs) {
  const { index } = await snapshot(R.env);
  const { entry } = davResolve(index, segs);
  if (!entry) throw new HttpError(404, '不存在');
  if (entry.t === 'd') {
    const list = children(index, entry.id).map((c) => '<li><a href="' + xmlEsc(davHref(segs.concat(c.n), c.t === 'd')) + '">' + xmlEsc(c.n) + '</a></li>').join('');
    return new Response(R.request.method === 'HEAD' ? null : '<!doctype html><meta charset="utf-8"><ul>' + list + '</ul>', { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'", 'Cache-Control': 'no-store' } });
  }
  const etag = davEtag(entry), modified = new Date(entry.m || 0).toUTCString();
  if (R.request.headers.get('If-None-Match') === etag) return davEmpty(304, { ETag: etag });
  let request = R.request;
  const ifRange = request.headers.get('If-Range');
  if (ifRange && ifRange !== etag && ifRange !== modified) {
    const h = new Headers(request.headers);
    h.delete('Range');
    request = new Request(request.url, { method: request.method, headers: h });
  }
  const res = await serveFile({ ...R, request }, entry, true);
  const headers = new Headers(res.headers);
  headers.set('Last-Modified', modified);
  headers.set('ETag', etag);
  headers.set('Cache-Control', 'private, no-cache'); // 网页端可能刚改过：客户端每次都应校验
  return new Response(res.body, { status: res.status, headers });
}
async function davPostBlob(env, data) {
  const b64 = b64Bytes(data);
  const pre = enc.encode('{"encoding":"base64","content":"'), suf = enc.encode('"}');
  const payload = new Uint8Array(pre.length + b64.length + suf.length);
  payload.set(pre, 0); payload.set(b64, pre.length); payload.set(suf, pre.length + b64.length);
  mstat.api++;
  const res = await fetch(repoUrl(env, '/git/blobs'), { method: 'POST', headers: ghHeaders(env, { 'Content-Type': 'application/json' }), body: payload });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw ghError(res, d);
  return d.sha;
}
/** 流式读取请求体，按 20MB 切片逐个创建 blob（内存中只有一个分片） */
async function davReceive(env, request) {
  const shas = [];
  let size = 0, n = 0, buf = null;
  const declared = request.headers.get('Content-Length') ?? request.headers.get('X-Expected-Entity-Length');
  if (request.body) {
    const reader = request.body.getReader();
    const cap = declared != null && +declared > 0 ? Math.min(CHUNK, +declared) : CHUNK;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      let at = 0;
      while (at < value.length) {
        if (!buf) buf = new Uint8Array(cap);
        if (n === buf.length && buf.length < CHUNK) { const bigger = new Uint8Array(CHUNK); bigger.set(buf); buf = bigger; }
        const k = Math.min(value.length - at, buf.length - n);
        buf.set(value.subarray(at, at + k), n);
        n += k; at += k; size += k;
        if (n === CHUNK) { shas.push(await davPostBlob(env, buf)); n = 0; }
      }
    }
  }
  if (n) shas.push(await davPostBlob(env, buf.subarray(0, n)));
  if (declared != null && +declared !== size) throw new HttpError(400, '请求体不完整');
  return { size, shas };
}
function davPrecondition(request, entry) {
  const match = request.headers.get('If-Match'), none = request.headers.get('If-None-Match');
  if (match && (!entry || (match !== '*' && !match.split(',').map((s) => s.trim()).includes(davEtag(entry))))) throw new HttpError(412, '文件已被修改');
  if (none === '*' && entry) throw new HttpError(412, '文件已存在');
}
function davTarget(ix, segs) {
  const r = davResolve(ix, segs);
  if (!segs.length) throw new HttpError(405, '不能对根目录执行此操作');
  if (!r.entry && !r.parent) throw new HttpError(409, '上级目录不存在');
  return r;
}
async function davPut(R, segs) {
  const { env, request } = R;
  davCheckLock(request, segs);
  if (request.headers.get('Content-Range')) throw new HttpError(400, '不支持 Content-Range 分段 PUT');
  // 上传数据之前先校验，避免白传
  {
    const { index } = await snapshot(env);
    const t = davTarget(index, segs);
    if (t.entry && t.entry.t === 'd') throw new HttpError(405, '目标是文件夹');
    davPrecondition(request, t.entry);
  }
  const { size, shas } = await davReceive(env, request);
  const id = newId();
  const res = await mutate(env, 'WebDAV 上传 ' + segs[segs.length - 1], async (tx) => {
    const ix = tx.index;
    const t = davTarget(ix, segs);
    if (t.entry && t.entry.t === 'd') throw new HttpError(405, '目标是文件夹');
    davPrecondition(request, t.entry); // 提交前再校验一次（并发修改）
    const parent = t.parent.id, name = t.entry ? t.entry.n : t.name;
    if (t.entry) {
      const shares = await txShares(tx);
      let touched = false;
      for (const s of Object.values(shares.items)) if ((s.items || []).includes(t.entry.id)) { s.items = s.items.map((x) => (x === t.entry.id ? id : x)); touched = true; }
      if (touched) tx.setShares(shares);
      await removeItem(env, tx, t.entry.id, 0);
    }
    ix.items[id] = { id, p: parent, n: name, t: 'f', s: size, m: Date.now(), c: shas.length, k: CHUNK };
    shas.forEach((sha, i) => tx.tree.push({ path: chunkPath(id, i), mode: '100644', type: 'blob', sha }));
    return { created: !t.entry, old: t.entry && t.entry.id };
  });
  if (res.old) purgeMedia([res.old]);
  return davEmpty(res.created ? 201 : 204, { ETag: '"' + id + '-' + size + '"' });
}
async function davMkcol(R, segs) {
  const { env, request } = R;
  davCheckLock(request, segs);
  if (request.body && (await request.arrayBuffer()).byteLength) throw new HttpError(415, 'MKCOL 不支持请求体');
  await mutate(env, 'WebDAV 新建文件夹 ' + (segs[segs.length - 1] || ''), (tx) => {
    const t = davTarget(tx.index, segs);
    if (t.entry) throw new HttpError(405, '已存在');
    const id = newId();
    tx.index.items[id] = { id, p: t.parent.id, n: t.name, t: 'd', m: Date.now() };
  });
  return davEmpty(201);
}
async function davDelete(R, segs) {
  const { env, request } = R;
  if (!segs.length) throw new HttpError(403, '不能删除根目录');
  davCheckLock(request, segs);
  const dropped = await mutate(env, 'WebDAV 删除 ' + segs[segs.length - 1], async (tx) => {
    const { entry } = davResolve(tx.index, segs);
    if (!entry) throw new HttpError(404, '不存在');
    davPrecondition(request, entry);
    const days = siteCfg(await getConfig(env, tx.head)).trashDays;
    const shares = await txShares(tx);
    const hits = sharesHit(tx.index, [entry.id], shares);
    for (const h of hits) { if (h.all) delete shares.items[h.s.id]; else h.s.items = h.remain; }
    if (hits.length) tx.setShares(shares);
    await removeItem(env, tx, entry.id, days);
    return tx.dropped || [];
  });
  purgeMedia(dropped);
  davLocks.delete(segs.join('/').toLowerCase());
  return davEmpty(204);
}
async function davMoveCopy(R, segs, copy) {
  const { env, request, url } = R;
  const dest = request.headers.get('Destination');
  if (!dest) throw new HttpError(400, '缺少 Destination');
  const du = new URL(dest, url);
  if (du.host !== url.host) throw new HttpError(502, '不支持跨服务器操作');
  const to = davSegments(du.pathname);
  const overwrite = (request.headers.get('Overwrite') || 'T').toUpperCase() !== 'F';
  const shallow = copy && request.headers.get('Depth') === '0';
  if (!segs.length || !to.length) throw new HttpError(403, '不能移动或覆盖根目录');
  if (!copy) davCheckLock(request, segs);
  davCheckLock(request, to);
  const res = await mutate(env, 'WebDAV ' + (copy ? '复制 ' : '移动 ') + segs[segs.length - 1], async (tx) => {
    const ix = tx.index;
    const src = davResolve(ix, segs).entry;
    if (!src) throw new HttpError(404, '源不存在');
    const t = davTarget(ix, to);
    const same = t.entry && t.entry.id === src.id;
    if (same && (copy || segs.join('/') === to.join('/'))) throw new HttpError(403, '源与目标相同');
    const parent = t.parent ? t.parent.id : ROOT;
    if (src.t === 'd' && (parent === src.id || isUnder(ix, parent, src.id))) throw new HttpError(409, '不能移动或复制到自身内部');
    const existed = t.entry && !same;
    if (existed && !overwrite) throw new HttpError(412, '目标已存在');
    // 目标是源的上级时，覆盖会连源一起删掉
    if (existed && isUnder(ix, src.id, t.entry.id)) throw new HttpError(409, '不能用子项覆盖它的上级目录');
    const name = to[to.length - 1];
    const now = Date.now();
    const id = copy ? newId() : src.id;
    let shas = null;
    const cm = childMap(ix);
    if (copy) {
      const files = [];
      const collect = (e) => (e.t === 'f' ? files.push(e) : shallow || (cm.get(e.id) || []).forEach(collect));
      collect(src);
      const need = files.filter((f) => f.c > 0).map((f) => f.id);
      shas = need.length ? await blobShaMap(env, tx.head, need) : new Map();
    }
    if (existed) await replaceItem(env, tx, t.entry.id, id);
    if (copy) {
      const dup = (e, p, n, nid) => {
        ix.items[nid] = { ...e, id: nid, p, n, m: now };
        if (e.t === 'f') {
          for (let i = 0; i < e.c; i++) {
            const sha = shas.get(chunkPath(e.id, i));
            if (!sha) throw new HttpError(500, '文件分片丢失：' + e.n);
            tx.tree.push({ path: chunkPath(nid, i), mode: '100644', type: 'blob', sha });
          }
        } else if (!shallow) (cm.get(e.id) || []).forEach((c) => dup(c, nid, c.n, newId()));
      };
      dup(src, parent, name, id);
    } else {
      src.p = parent;
      src.n = name;
      src.m = now;
    }
    return { created: !existed, dropped: tx.dropped || [] };
  });
  purgeMedia(res.dropped);
  if (!copy) davLocks.delete(segs.join('/').toLowerCase());
  return davEmpty(res.created ? 201 : 204);
}
async function davLock(R, segs) {
  const { request } = R;
  const text = await request.text();
  const key = segs.join('/').toLowerCase();
  const given = request.headers.get('If') || '';
  let lock = davLocks.get(key);
  if (lock && lock.exp > Date.now() && given.indexOf(lock.token) < 0) throw new HttpError(423, '资源已被锁定');
  const t = /Second-(\d+)/i.exec(request.headers.get('Timeout') || '');
  const ttl = Math.min(3600, t ? +t[1] : 600) * 1000;
  if (!text.trim()) { // 续期
    const m = /<(opaquelocktoken:[^>]+)>/.exec(given);
    if (!m) throw new HttpError(412, '缺少锁标识');
    lock = { token: m[1], exp: Date.now() + ttl, depth: lock ? lock.depth : 'infinity' };
  } else lock = { token: 'opaquelocktoken:' + crypto.randomUUID(), exp: Date.now() + ttl, depth: request.headers.get('Depth') === '0' ? '0' : 'infinity' };
  const { index } = await snapshot(R.env);
  const r = davResolve(index, segs);
  if (!r.entry && !r.parent) throw new HttpError(409, '上级目录不存在');
  davLocks.set(key, lock);
  if (davLocks.size > 500) davLocks.delete(davLocks.keys().next().value);
  // 不为“尚不存在的文件”创建空文件（避免多余提交）；随后的 PUT 会创建它
  return davXml(r.entry ? 200 : 201, '<D:prop xmlns:D="DAV:"><D:lockdiscovery>' + davActiveLock(lock, segs) + '</D:lockdiscovery></D:prop>', { 'Lock-Token': '<' + lock.token + '>' });
}
async function davProppatch(R, segs) {
  const text = (await R.request.text()).slice(0, 20000);
  const { index } = await snapshot(R.env);
  const { entry } = davResolve(index, segs);
  if (!entry) throw new HttpError(404, '不存在');
  // 属性不持久化（索引里没有对应字段）；按“接受”应答，Windows 资源管理器写时间戳时才不会报错
  const names = [];
  for (const block of text.match(/<(?:[\w-]+:)?prop[\s>][\s\S]*?<\/(?:[\w-]+:)?prop>/g) || []) {
    const inner = block.replace(/^<[^>]+>|<\/[^>]+>$/g, '');
    const re = /<(?:([\w-]+):)?([\w.-]+)((?:\s+[\w:.-]+="[^"<>]*")*)\s*(\/>|>[\s\S]*?<\/(?:\1:)?\2>)/g;
    let m;
    while ((m = re.exec(inner))) {
      const prefix = m[1] || '';
      const ns = new RegExp('xmlns' + (prefix ? ':' + prefix : '') + '="([^"<>]*)"').exec(m[3]) || new RegExp('xmlns' + (prefix ? ':' + prefix : '') + '="([^"<>]*)"').exec(text);
      names.push('<x:' + m[2] + ' xmlns:x="' + xmlEsc(ns ? ns[1] : 'DAV:') + '"/>');
    }
  }
  return davXml(207, '<D:multistatus xmlns:D="DAV:"><D:response><D:href>' + xmlEsc(davHref(segs, entry.t === 'd')) + '</D:href><D:propstat><D:prop>' + names.join('') + '</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>');
}
async function handleDav(request, env, ctx, url) {
  const method = request.method;
  if (method === 'OPTIONS') return davEmpty(200, { DAV: '1, 2', Allow: DAV_METHODS, 'MS-Author-Via': 'DAV', 'Accept-Ranges': 'bytes', 'Content-Length': '0' });
  if (missingEnv(env).length) return davEmpty(503);
  if (!(await davAuth(request, env))) return new Response('Unauthorized', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="Gitpan WebDAV", charset="UTF-8"' } });
  const R = { request, env, ctx, url };
  try {
    const segs = davSegments(url.pathname);
    if (method === 'PROPFIND') return await davPropfind(R, segs);
    if (method === 'GET' || method === 'HEAD') return await davGet(R, segs);
    if (method === 'PUT') return await davPut(R, segs);
    if (method === 'MKCOL') return await davMkcol(R, segs);
    if (method === 'DELETE') return await davDelete(R, segs);
    if (method === 'MOVE') return await davMoveCopy(R, segs, false);
    if (method === 'COPY') return await davMoveCopy(R, segs, true);
    if (method === 'LOCK') return await davLock(R, segs);
    if (method === 'UNLOCK') { davLocks.delete(segs.join('/').toLowerCase()); return davEmpty(204); }
    if (method === 'PROPPATCH') return await davProppatch(R, segs);
    return davEmpty(405, { Allow: DAV_METHODS });
  } catch (e) {
    if (e instanceof HttpError) return new Response(e.message, { status: e.status, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...(e.headers || {}) } });
    throw e;
  }
}
