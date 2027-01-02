/*!
 * Gitpan @@VERSION@@
 * 以 GitHub 私有仓库作为存储的网盘，运行在 Cloudflare Workers 上。
 *
 * 环境变量：
 *   PASSWORD  访问密码
 *   NAME      存储仓库所属的 GitHub 用户名（或组织名），例如：dazzlingcomputer
 *   REPO      存储仓库名称（不含用户名），例如：gitpan-storage
 *   TOKEN     GitHub API Token（需要该仓库的 Contents 读写权限）
 *   BRANCH    （可选）使用的分支，默认为仓库默认分支
 *
 * 本文件是完整的单文件 Worker（后端 + 前端页面），可直接粘贴到 Cloudflare 控制台部署。
 */
const VERSION = '@@VERSION@@';
const CHUNK = 20 * 1024 * 1024; // 分片大小：20MB
const ROOT = 'root';
const GH = 'https://api.github.com';
const P_INDEX = '.gitpan/index.json'; // 文件索引（不在文件列表中显示）
const P_CONFIG = '.gitpan/config.json'; // 站点配置（不在文件列表中显示）
const P_SHARES = '.gitpan/shares.json'; // 分享记录（不在文件列表中显示）
const P_LOGO = '.gitpan/logo.bin'; // 站点 Logo
const SESSION_MS = 30 * 24 * 3600 * 1000;
const OFFICE_MS = 2 * 3600 * 1000; // Office 预览临时链接有效期
const enc = new TextEncoder();

/* ============================================================================
 * 通用工具
 * ========================================================================== */
class HttpError extends Error {
  constructor(status, message, headers) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (i) => String(i).padStart(5, '0');
const chunkPath = (id, i) => '.gitpan/blobs/' + id + '/' + pad(i);
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
const rfc5987 = (s) => encodeURIComponent(s).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const newId = () => [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('');
const validId = (s) => typeof s === 'string' && /^[0-9a-f]{16}$/.test(s);
function cleanName(n) {
  n = String(n == null ? '' : n).replace(/[\u0000-\u001f]/g, '').trim();
  if (!n || n === '.' || n === '..' || /[\/\\]/.test(n) || n.length > 255) throw new HttpError(400, '名称无效：不能为空，且不能包含 / 或 \\');
  return n;
}
const MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  svg: 'image/svg+xml', ico: 'image/x-icon', avif: 'image/avif',
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime',
  mkv: 'video/x-matroska', mk3d: 'video/x-matroska', m2ts: 'video/mp2t', mts: 'video/mp2t', '3gp': 'video/3gpp', '3g2': 'video/3gpp2', f4v: 'video/mp4',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', aac: 'audio/aac', opus: 'audio/ogg',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const TEXT_EXT = new Set(('txt md markdown log csv tsv ini conf cfg bat rtf js mjs cjs ts tsx jsx css scss html htm xml json yml yaml toml ' +
  'py java c cpp h hpp go rs php rb sh sql vue lua kt swift').split(' '));
function mimeOf(name, download) {
  if (download) return 'application/octet-stream';
  const ext = (name.split('.').pop() || '').toLowerCase();
  if (TEXT_EXT.has(ext)) return 'text/plain; charset=utf-8'; // 包括 html：只当文本显示，避免脚本执行
  return MIME[ext] || 'application/octet-stream';
}

/* ============================================================================
 * 登录会话（HMAC 签名 Cookie，无需存储）
 * ========================================================================== */
async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function safeEq(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function getCookie(request, name) {
  const part = (request.headers.get('Cookie') || '').split(';').map((s) => s.trim()).find((s) => s.startsWith(name + '='));
  return part ? part.slice(name.length + 1) : '';
}
function cookieStr(value, maxAge, url, name) {
  return (name || 'gp_session') + '=' + value + '; Path=/; Max-Age=' + maxAge + '; HttpOnly; SameSite=Lax' + (url.protocol === 'https:' ? '; Secure' : '');
}
async function isAuthed(request, env) {
  const c = getCookie(request, 'gp_session');
  const [exp, sig] = c.split('.');
  if (!(+exp > Date.now()) || !sig) return false;
  return safeEq(sig, await hmac(env.PASSWORD, 'gitpan-session:' + exp));
}
async function login(request, env, url) {
  let pw = '';
  try { pw = String((await request.json()).password || ''); } catch (_) {}
  const ok = safeEq(await hmac('gitpan-cmp', pw), await hmac('gitpan-cmp', env.PASSWORD));
  if (!ok) {
    await sleep(700);
    throw new HttpError(401, '密码错误');
  }
  const exp = Date.now() + SESSION_MS;
  const token = exp + '.' + (await hmac(env.PASSWORD, 'gitpan-session:' + exp));
  return json({ ok: true }, 200, { 'Set-Cookie': cookieStr(token, SESSION_MS / 1000, url) });
}

/* ============================================================================
 * GitHub 存储层（Git Data API）
 *
 * 仓库结构：
 *   .gitpan/index.json            文件/文件夹索引
 *   .gitpan/config.json           站点配置
 *   .gitpan/shares.json           分享记录
 *   .gitpan/logo.bin              站点 Logo
 *   .gitpan/blobs/<文件ID>/00000  文件分片（每片 ≤ 20MB）
 *
 * 分片通过 Git blob 接口并发上传（互不冲突），全部完成后用一次提交写入。
 * ========================================================================== */
/** 仓库全名 NAME/REPO（容错：REPO 误填成“用户名/仓库名”时也能正常工作） */
function repoSlug(env) {
  const name = String(env.NAME || '').trim();
  let repo = String(env.REPO || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  if (repo.includes('/')) return repo;
  return name + '/' + repo;
}
const repoUrl = (env, p) => GH + '/repos/' + repoSlug(env) + p;
const ghHeaders = (env, extra) => ({
  Authorization: 'Bearer ' + String(env.TOKEN || '').trim(),
  'User-Agent': 'Gitpan',
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  ...extra,
});
function ghError(res, data) {
  const msg = (data && data.message) || res.statusText || '';
  if (res.status === 401) return new HttpError(502, 'TOKEN 无效或已过期，请重新生成 GitHub Token');
  if (res.status === 403 || res.status === 429)
    return new HttpError(429, 'GitHub 限流或权限不足：' + msg, { 'Retry-After': res.headers.get('retry-after') || '30' });
  if (res.status === 404) return new HttpError(502, 'GitHub 返回 404（未找到所请求的资源）：' + msg);
  return new HttpError(502, 'GitHub ' + res.status + '：' + msg);
}
const gh = (env, method, p, body) =>
  (mstat.api++, fetch(repoUrl(env, p), {
    method,
    headers: ghHeaders(env, body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined,
  }));
async function ghJson(env, method, p, body) {
  const res = await gh(env, method, p, body);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw ghError(res, data);
  return data;
}
/** 诊断“找不到仓库(404)”的真实原因，给出可操作的提示 */
async function diagnose(env, res) {
  const slug = repoSlug(env);
  if (res.status === 401) return new HttpError(502, 'TOKEN 无效或已过期，请重新生成 GitHub Token 并更新环境变量 TOKEN');
  if (res.status === 403) {
    const d = await res.json().catch(() => ({}));
    return new HttpError(429, 'GitHub 拒绝访问：' + (d.message || 'TOKEN 权限不足或请求被限流'), { 'Retry-After': res.headers.get('retry-after') || '30' });
  }
  if (res.status === 404) {
    let who = '';
    const u = await fetch(GH + '/user', { headers: ghHeaders(env) }).catch(() => null);
    if (u && u.status === 401) return new HttpError(502, 'TOKEN 无效或已过期，请重新生成 GitHub Token 并更新环境变量 TOKEN');
    if (u && u.ok) who = '（该 TOKEN 属于账号 ' + ((await u.json().catch(() => ({}))).login || '?') + '）';
    return new HttpError(502,
      '找不到仓库 ' + slug + who + '。请检查：①NAME 是仓库所有者的用户名；②REPO 只填仓库名，不要带用户名；' +
      '③仓库名拼写与大小写；④若使用 Fine-grained Token，需在 Repository access 中勾选该仓库，并授予 Contents: Read and write 权限；' +
      '⑤若使用 Classic Token，私有仓库需勾选 repo 权限。');
  }
  return ghError(res, await res.json().catch(() => ({})));
}
let _repo = null;
async function getRepoInfo(env) {
  const slug = repoSlug(env);
  if (_repo && _repo.slug === slug && Date.now() - _repo.t < 60000) return _repo;
  mstat.api++;
  const res = await fetch(GH + '/repos/' + slug, { headers: ghHeaders(env) });
  if (!res.ok) throw await diagnose(env, res);
  const d = await res.json();
  if (d.permissions && d.permissions.push === false)
    throw new HttpError(502, 'TOKEN 对仓库 ' + slug + ' 只有只读权限，请授予 Contents: Read and write（写入）权限');
  _repo = { slug, t: Date.now(), branch: d.default_branch || 'main' };
  return _repo;
}
async function getBranch(env) {
  const info = await getRepoInfo(env);
  return String(env.BRANCH || '').trim() || info.branch;
}
const treeCache = new Map(); // commit sha -> tree sha
const fileCache = new Map(); // commit:path -> text|null
const remember = (map, k, v, max) => {
  map.set(k, v);
  if (map.size > max) map.delete(map.keys().next().value);
};
async function getHead(env) {
  const branch = await getBranch(env);
  let res = await gh(env, 'GET', '/git/ref/heads/' + encodeURI(branch));
  if (res.status === 409) {
    // 空仓库：先用 Contents API 创建首个提交
    const init = await gh(env, 'PUT', '/contents/.gitpan/README.md', {
      message: 'Initialize Gitpan storage',
      content: btoa('Gitpan storage. Do not edit this directory manually.\n'),
    });
    if (!init.ok) throw ghError(init, await init.json().catch(() => ({})));
    res = await gh(env, 'GET', '/git/ref/heads/' + encodeURI(branch));
  }
  const d = await res.json().catch(() => ({}));
  if (res.status === 404) throw new HttpError(502, '仓库 ' + repoSlug(env) + ' 中找不到分支 “' + branch + '”，请检查环境变量 BRANCH（留空则使用默认分支）');
  if (!res.ok) throw ghError(res, d);
  const commit = d.object.sha;
  let tree = treeCache.get(commit);
  if (!tree) {
    tree = (await ghJson(env, 'GET', '/git/commits/' + commit)).tree.sha;
    remember(treeCache, commit, tree, 50);
  }
  return { branch, commit, tree };
}
/**
 * 只读场景（文件内容读取）使用的 HEAD 短缓存（4 秒）。
 * 音频 / 视频多线程分段下载会在短时间内发起大量 Range 请求，缓存可以省掉每次请求里重复的 GitHub 引用查询。
 * 写入（mutate）成功后会立即刷新本缓存；其他实例上的缓存过期前读不到新文件时，调用方会回退到实时查询。
 */
let headMemo = { t: 0, v: null };
async function getHeadCached(env) {
  if (headMemo.v && Date.now() - headMemo.t < 4000) return headMemo.v;
  const v = await getHead(env);
  headMemo = { t: Date.now(), v };
  return v;
}
const RAW = { Accept: 'application/vnd.github.raw+json' };
/**
 * 读取某个提交里的文件。Contents API 偶尔会在刚提交后短暂返回 404（复制延迟），
 * 因此 404 时改用 Git 对象（tree/blob）确认文件是否真的不存在，避免把“暂时读不到”误判为“不存在”。
 * 返回 Response，文件确实不存在时返回 null。
 */
async function fetchFileAt(env, head, path) {
  mstat.api++;
  const res = await fetch(repoUrl(env, '/contents/' + encodeURI(path) + '?ref=' + head.commit), { headers: ghHeaders(env, RAW) });
  if (res.ok) return res;
  if (res.status !== 404) throw ghError(res, await res.json().catch(() => ({})));
  await res.body?.cancel();
  const parts = path.split('/');
  let treeSha = head.tree;
  for (let i = 0; i < parts.length; i++) {
    const t = await ghJson(env, 'GET', '/git/trees/' + treeSha);
    const e = t.tree.find((x) => x.path === parts[i]);
    if (!e) return null;
    if (i === parts.length - 1) {
      if (e.type !== 'blob') return null;
      const b = await fetch(repoUrl(env, '/git/blobs/' + e.sha), { headers: ghHeaders(env, RAW) });
      if (!b.ok) throw ghError(b, await b.json().catch(() => ({})));
      return b;
    }
    treeSha = e.sha;
  }
  return null;
}
async function readText(env, head, path) {
  const key = head.commit + ':' + path;
  if (fileCache.has(key)) return fileCache.get(key);
  const res = await fetchFileAt(env, head, path);
  const text = res ? await res.text() : null;
  remember(fileCache, key, text, 30);
  return text;
}
const emptyIndex = () => ({ v: 1, items: {} });
async function loadIndex(env, head) {
  const t = await readText(env, head, P_INDEX);
  return t ? JSON.parse(t) : emptyIndex();
}
/** 只读场景（文件读取 / 分享访问）使用：同一份索引文本只解析一次。返回的对象不得修改。 */
let idxMemo = { text: null, obj: null };
async function loadIndexRO(env, head) {
  const t = await readText(env, head, P_INDEX);
  if (!t) return emptyIndex();
  if (idxMemo.text !== t) idxMemo = { text: t, obj: JSON.parse(t) };
  return idxMemo.obj;
}
const emptyShares = () => ({ v: 1, items: {} });
async function loadShares(env, head) {
  const t = await readText(env, head, P_SHARES);
  return t ? JSON.parse(t) : emptyShares();
}
async function getConfig(env, head) {
  const t = await readText(env, head, P_CONFIG);
  return t ? JSON.parse(t) : {};
}
async function snapshot(env) {
  const head = await getHead(env);
  return { head, index: await loadIndex(env, head) };
}
/**
 * 事务式修改：读取最新索引 → fn 修改 → 创建 tree / commit → 更新分支。
 * 分支被他人更新（非快进）时自动重试，重试只重复轻量步骤，不重传分片。
 * tx.skipIndex = true 表示本次不修改文件索引（例如只修改分享记录）。
 */
async function mutate(env, message, fn) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const head = await getHead(env);
    const tx = { head, index: await loadIndex(env, head), tree: [], cfgText: null, sharesText: null, skipIndex: false };
    tx.setConfig = (cfg) => {
      tx.cfgText = JSON.stringify(cfg);
      tx.tree.push({ path: P_CONFIG, mode: '100644', type: 'blob', content: tx.cfgText });
    };
    tx.getShares = () => loadShares(env, head);
    tx.setShares = (sh) => { tx.sharesText = JSON.stringify(sh); };
    const result = await fn(tx);
    let indexText = null;
    if (!tx.skipIndex) {
      indexText = JSON.stringify(tx.index);
      tx.tree.push({ path: P_INDEX, mode: '100644', type: 'blob', content: indexText });
    }
    if (tx.sharesText) tx.tree.push({ path: P_SHARES, mode: '100644', type: 'blob', content: tx.sharesText });
    const tree = await ghJson(env, 'POST', '/git/trees', { base_tree: head.tree, tree: tx.tree });
    const commit = await ghJson(env, 'POST', '/git/commits', { message: message.slice(0, 120), tree: tree.sha, parents: [head.commit] });
    const upd = await gh(env, 'PATCH', '/git/refs/heads/' + encodeURI(head.branch), { sha: commit.sha, force: false });
    if (upd.ok) {
      await upd.body?.cancel();
      remember(treeCache, commit.sha, tree.sha, 50);
      headMemo = { t: Date.now(), v: { branch: head.branch, commit: commit.sha, tree: tree.sha } };
      const oldIdx = head.commit + ':' + P_INDEX, oldSh = head.commit + ':' + P_SHARES;
      if (indexText != null) remember(fileCache, commit.sha + ':' + P_INDEX, indexText, 30);
      else if (fileCache.has(oldIdx)) remember(fileCache, commit.sha + ':' + P_INDEX, fileCache.get(oldIdx), 30);
      if (tx.sharesText) remember(fileCache, commit.sha + ':' + P_SHARES, tx.sharesText, 30);
      else if (fileCache.has(oldSh)) remember(fileCache, commit.sha + ':' + P_SHARES, fileCache.get(oldSh), 30);
      if (tx.cfgText) remember(fileCache, commit.sha + ':' + P_CONFIG, tx.cfgText, 30);
      if (tx.dropped) purgeMedia(tx.dropped); // 永久删除（含“替换”）的文件：释放实例内的分片缓存
      return result;
    }
    const d = await upd.json().catch(() => ({}));
    if (upd.status === 422 || upd.status === 409) {
      await sleep(150 + Math.random() * 400 * (attempt + 1));
      continue;
    }
    throw ghError(upd, d);
  }
  throw new HttpError(409, '仓库正忙，请稍后重试');
}
/** 取得若干文件的分片 blob sha（用于复制：新路径直接引用同一个 blob，无需重传） */
async function blobShaMap(env, head, ids) {
  const m = new Map();
  const t = await ghJson(env, 'GET', '/git/trees/' + head.tree + '?recursive=1');
  if (!t.truncated) {
    for (const e of t.tree) if (e.type === 'blob' && e.path.startsWith('.gitpan/blobs/')) m.set(e.path, e.sha);
    return m;
  }
  for (const id of ids) {
    const s = await ghJson(env, 'GET', '/git/trees/' + head.commit + ':.gitpan/blobs/' + id);
    for (const e of s.tree) m.set('.gitpan/blobs/' + id + '/' + e.path, e.sha);
  }
  return m;
}

/* ============================================================================
 * 索引操作
 * index.items[id] = { id, p: 父级ID, n: 名称, t: 'f'|'d', s: 大小, m: 修改时间, c: 分片数, k: 分片大小 }
 * ========================================================================== */
const childMap = (ix) => {
  const m = new Map();
  for (const it of Object.values(ix.items)) {
    if (!m.has(it.p)) m.set(it.p, []);
    m.get(it.p).push(it);
  }
  return m;
};
const children = (ix, parent) => Object.values(ix.items).filter((x) => x.p === parent);
const isDir = (ix, id) => id === ROOT || (ix.items[id] && ix.items[id].t === 'd');
function assertDir(ix, id) {
  if (!isDir(ix, id)) throw new HttpError(404, '目标文件夹不存在');
}
function getItem(ix, id) {
  const it = ix.items[id];
  if (!it) throw new HttpError(404, '项目不存在，可能已被删除');
  return it;
}
function isUnder(ix, id, ancestor) {
  for (let cur = id, n = 0; cur && cur !== ROOT && n < 1000; n++) {
    if (cur === ancestor) return true;
    cur = ix.items[cur] ? ix.items[cur].p : null;
  }
  return false;
}
function pathOf(ix, id) {
  const out = [];
  for (let cur = id, n = 0; cur && cur !== ROOT && ix.items[cur] && n < 1000; n++) {
    out.unshift({ id: cur, n: ix.items[cur].n });
    cur = ix.items[cur].p;
  }
  return out;
}
function uniqueName(ix, parent, name, selfId, dir) {
  const names = new Set(children(ix, parent).filter((x) => x.id !== selfId).map((x) => x.n.toLowerCase()));
  if (!names.has(name.toLowerCase())) return name;
  const dot = dir ? -1 : name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 1; ; i++) {
    const c = base + ' (' + i + ')' + ext;
    if (!names.has(c.toLowerCase())) return c;
  }
}
const pub = (x) => ({ id: x.id, n: x.n, t: x.t, s: x.s || 0, m: x.m });
function uniqIds(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 5000) throw new HttpError(400, '参数错误');
  const s = new Set(ids);
  for (const id of s) if (!validId(id)) throw new HttpError(400, '参数错误');
  return [...s];
}
/** 逐级确保文件夹存在（mkdir -p），返回最终文件夹 ID */
function ensureDirs(ix, parent, names) {
  let cur = parent, created = false;
  for (const raw of names) {
    const name = cleanName(raw);
    const hit = children(ix, cur).find((x) => x.t === 'd' && x.n === name);
    if (hit) cur = hit.id;
    else {
      const id = newId();
      ix.items[id] = { id, p: cur, n: uniqueName(ix, cur, name, null, true), t: 'd', m: Date.now() };
      cur = id;
      created = true;
    }
  }
  return { id: cur, created };
}
const body = async (R) => {
  try { return await R.request.json(); } catch (_) { throw new HttpError(400, '请求格式错误'); }
};

/* ============================================================================
 * 文件流式读取 / 媒体分块缓存 / ZIP
 *
 * 0.1.2b 起，读取文件内容的路径分成两条：
 *
 *   1) 小范围 Range（≤ MEDIA.MAX_RANGE，音视频播放器与 Service Worker 的分段请求、封面解析、文本预览）
 *      → 走“块缓存”：把 20MB 的 GitHub 分片按 256KB 为单位切块，
 *        L1（Worker 实例内存，LRU，有容量上限）→ L2（Cache API，探测可用才启用）→ GitHub（带 Range 的上游请求）。
 *        · 同一个块并发请求只会向 GitHub 发起一次（in-flight 合并）；
 *        · 连续缺失的块合并成一次上游 Range 请求；
 *        · 正在被响应使用的块被“pin”住，不会被淘汰；响应结束 / 客户端取消时释放；
 *        · 所有等待者都离开后，尚未完成的上游请求会被 AbortController 取消。
 *   2) 整个文件 / 大范围（下载、ZIP、Range 超过 8MB）→ 原有的流式转发，不缓冲，不占内存。
 *      未对齐到分片边界的部分同样改为带 Range 的上游请求，不再“从分片起点读到目标位置再丢弃”。
 *
 * 缓存键 = 文件ID + 分片序号 + 块序号。文件 ID 是随机生成且内容不可变的（修改 / 重新上传都会产生新 ID），
 * 并且在读缓存之前一定先完成“登录 / 分享权限 + 索引中存在该文件”的校验，所以不会向未授权者泄露数据。
 * ========================================================================== */
const RAW_ACCEPT = 'application/vnd.github.raw+json';
const MEDIA = {
  BLK: 256 * 1024, // 块大小（与前端读取封面的窗口对齐）
  MAX_RANGE: 8 * 1024 * 1024, // 不超过该长度的 Range 才走块缓存
  OPEN_RANGE: 2 * 1024 * 1024, // 内联播放的开放式 / 超大 Range（bytes=0-）只返回这么多（合法的 206 部分响应），避免整文件长流；视频缩略图只需要文件头 / 尾的元数据，2MB 足够
  SB: 4, // L2 以 4 个块（1MB）为一个单位
  CACHE_VER: 3, // 缓存版本：变更后 L2 旧条目自动失效（键里带版本号）
  L2_TTL: 6 * 3600, // L2 条目最长保留 6 小时（Cache API 本身也不保证长期保留）
  L2_HOST: 'https://cache.gitpan.internal/m3/',
  READY_MS: 30000, // 响应头发出前，等待全部数据块就绪的上限；超时返回 504 而不是半途中断
  RETRY: { max: 3, base: 300, cap: 4000 }, // 上游瞬时错误：有限次数指数退避 + 随机抖动
  BAD_MS: 10 * 60 * 1000, // 某上游通道“忽略 Range”后，多久内不再探测
  FALLBACK_AHEAD: 2 * 1024 * 1024, // 上游忽略 Range 时：既然已经在读整片，顺带缓存目标之后的这一小段
  TRACE_MAX: 200,
};
/**
 * 运行统计（仅当前 Worker 实例，重启即清零；GET /api/media-stats 查看）。
 * 字节口径（四个数字互相独立，不会互相冒充）：
 *   upBytes      upstreamReceivedBytes：Worker 从上游实际读到的字节（包含被丢弃的前缀；cancel 之后上游在途的数据读不到，会略有低估）
 *   upUseful     usefulBytes：真正用于响应 / 写入缓存的字节
 *   upDiscarded  discardedBytes：读到之后被丢弃的字节（上游忽略 Range 时的前缀、超出需要的尾部）
 *   downBytes    downstreamBytes：实际写给浏览器的字节（只统计写入成功的）
 */
const mstat = {
  since: Date.now(), api: 0, up: 0, upRange: 0, upFull: 0, upRetry: 0, upErr: 0, upRaw: 0,
  upBytes: 0, upUseful: 0, upDiscarded: 0, downBytes: 0,
  l1Hit: 0, l1Miss: 0, l1Join: 0, l2Hit: 0, l2Miss: 0, l2Put: 0, aborted: 0, evict: 0, reqCached: 0, reqStream: 0,
  reqClamped: 0, reqTotal: 0, preflightFail: 0, streamFail: 0, streamCancel: 0, legacyProbe: 0, fullPrefetch: 0,
  reasons: {}, // 回退 / 失败原因 → 次数
};
const bump = (reason) => {
  if (!(reason in mstat.reasons) && Object.keys(mstat.reasons).length >= 40) return;
  mstat.reasons[reason] = (mstat.reasons[reason] || 0) + 1;
};
/* ---------- 请求追踪：requestId 贯穿 浏览器 → Service Worker → Worker（不记录 Token / Authorization / Cookie） ---------- */
const traces = [];
const RID_RE = /^[A-Za-z0-9._-]{4,64}$/;
function newRq(request, e, kind) {
  let id = request.headers.get('X-Gp-Req') || '';
  if (!RID_RE.test(id)) id = 'wk-' + newId().slice(0, 10);
  return {
    id, sid: (request.headers.get('X-Gp-Session') || '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40), sk: parseInt(request.headers.get('X-Gp-Seek') || '0', 10) || 0, t0: Date.now(), fid: e ? e.id : '', rg: request.headers.get('Range') || '', kind: kind || '', up: [],
    recv: 0, useful: 0, discarded: 0, down: 0, status: 0, cache: '', fb: '', cancelled: false, err: '', done: false,
  };
}
/** 结束一个请求：写入追踪环形缓冲区，并输出一行不含敏感信息的 JSON 日志（env.GP_LOG = '0' 可关闭日志行） */
function finishRq(env, rq, patch) {
  if (rq.done) return;
  rq.done = true;
  if (patch) Object.assign(rq, patch);
  const rec = {
    rid: rq.id, sid: rq.sid, sk: rq.sk, fid: rq.fid, rg: rq.rg, st: rq.status, kind: rq.kind, ms: Date.now() - rq.t0,
    cache: rq.cache, fb: rq.fb, cancelled: rq.cancelled, err: rq.err,
    recv: rq.recv, useful: rq.useful, discarded: rq.discarded, down: rq.down,
    up: rq.up.slice(0, 6).map((u) => ({ mode: u.mode, rg: u.rg, st: u.st, cr: u.cr, cl: u.cl, ce: u.ce, a: u.a, err: u.err })),
  };
  traces.push(rec);
  if (traces.length > MEDIA.TRACE_MAX) traces.shift();
  if (!env || env.GP_LOG !== '0') { try { console.log(JSON.stringify({ gp: 'file', ...rec })); } catch (_) {} }
}
function herr(status, message, code, headers) {
  const e = new HttpError(status, message, headers);
  e.code = code || '';
  return e;
}
const cancelErr = () => { const e = herr(499, '已取消', 'cancelled'); e.cancelled = true; return e; };
function sleepAbortable(ms, signal) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });
}
/** 指数退避 + 随机抖动（0.5–1 倍）；尊重 Retry-After（最多等 5 秒） */
function retryDelay(a, res) {
  let d = Math.min(MEDIA.RETRY.cap, MEDIA.RETRY.base * 2 ** a);
  const ra = res ? parseInt(res.headers.get('retry-after'), 10) : 0;
  if (ra > 0) d = Math.max(d, Math.min(ra * 1000, 5000));
  return Math.round(d * (0.5 + Math.random() * 0.5));
}
function transient(res) {
  const s = res.status;
  if (s >= 500 || s === 429 || s === 408) return true;
  return s === 403 && (res.headers.get('retry-after') || res.headers.get('x-ratelimit-remaining') === '0'); // 次级限流
}
const cancelBody = (res) => { try { res.body && res.body.cancel().catch(() => {}); } catch (_) {} };

/**
 * 旧索引兼容：很早的版本写入的索引可能没有分片大小 k。没有 k 时 Math.floor(start / undefined) 是 NaN，
 * 循环不会执行，响应体是空的，却声明了 Content-Length —— 这会让浏览器报 ERR_HTTP2_PROTOCOL_ERROR。
 * 这里补全 k：单分片文件直接用文件大小；多分片文件向上游探测第 0 片的真实大小（结果按文件 ID 缓存）。
 */
const legacyK = new Map();
async function entryOf(env, e, rq) {
  if (!Number.isSafeInteger(e.s) || e.s < 0) throw herr(500, '索引中的文件大小无效（' + String(e.s) + '），请联系管理员检查 .gitpan/index.json', 'bad-size');
  if (Number.isSafeInteger(e.k) && e.k > 0) return e;
  let k = legacyK.get(e.id);
  if (!k) {
    mstat.legacyProbe++;
    bump('legacy-no-k');
    if (rq) rq.fb = rq.fb || 'legacy-no-k';
    if (e.s <= CHUNK) k = Math.max(e.s, 1);
    else {
      try {
        const branch = await getBranch(env);
        const r = await probeShard(env, branch, e.id, 0);
        k = r > 0 ? r : CHUNK;
      } catch (_) { k = CHUNK; }
    }
    remember(legacyK, e.id, k, 200);
  }
  return { ...e, k };
}
/** 读取第 i 片的真实大小（Range: bytes=0-0 → Content-Range 总长；上游忽略 Range 时用 Content-Length 并立即取消） */
async function probeShard(env, branch, id, i) {
  mstat.api++;
  const res = await fetch(repoUrl(env, '/contents/' + chunkPath(id, i) + '?ref=' + encodeURIComponent(branch)), {
    headers: ghHeaders(env, { Accept: RAW_ACCEPT, Range: 'bytes=0-0' }),
  });
  try {
    if (res.status === 206) { const m = /\/(\d+)\s*$/.exec(res.headers.get('Content-Range') || ''); return m ? +m[1] : 0; }
    if (res.ok) return parseInt(res.headers.get('Content-Length'), 10) || 0;
    return 0;
  } finally { cancelBody(res); }
}

/**
 * 读取整个分片 i（ZIP / 大范围下载使用）。瞬时错误做有限次数的指数退避重试；
 * 如果声明了 Content-Length 就与索引推算的分片长度核对，不一致直接报错（而不是发出一个注定被截断的响应）。
 */
async function fetchChunk(env, branch, id, i, expect, rq) {
  let last;
  for (let a = 0; a < MEDIA.RETRY.max; a++) {
    mstat.api++; mstat.up++;
    if (a) mstat.upRetry++;
    const u = { mode: 'contents', rg: 'full', a };
    if (rq && rq.up.length < 8) rq.up.push(u);
    let res;
    try {
      res = await fetch(repoUrl(env, '/contents/' + chunkPath(id, i) + '?ref=' + encodeURIComponent(branch)), { headers: ghHeaders(env, { Accept: RAW_ACCEPT }) });
    } catch (err) {
      u.err = 'net:' + String(err && err.message).slice(0, 80);
      last = herr(502, '连接 GitHub 失败', 'upstream-network');
      await sleep(retryDelay(a));
      continue;
    }
    u.st = res.status; u.cl = res.headers.get('content-length') || ''; u.ce = res.headers.get('content-encoding') || '';
    if (res.ok) {
      const cl = parseInt(u.cl, 10);
      if (expect && !u.ce && cl && cl !== expect) {
        cancelBody(res); mstat.upErr++; bump('shard-size-mismatch');
        throw herr(502, '分片 ' + i + ' 的实际大小（' + cl + '）与索引（' + expect + '）不符，文件可能由异常流程写入', 'shard-size-mismatch');
      }
      return res;
    }
    if (transient(res) || res.status === 404) {
      cancelBody(res);
      last = res.status === 404 ? herr(404, '文件分片不存在或尚未同步，请稍后重试', 'shard-missing') : herr(res.status === 429 ? 429 : 502, 'GitHub 暂时不可用（' + res.status + '）', 'upstream-' + res.status, res.status === 429 ? { 'Retry-After': '2' } : undefined);
      await sleep(retryDelay(a, res));
      continue;
    }
    mstat.upErr++;
    throw ghError(res, await res.json().catch(() => ({})));
  }
  mstat.upErr++;
  throw last || herr(502, '读取分片失败', 'upstream');
}
/** 顺序读取整个分片 i（ZIP 打包使用；[from,to] 范围外的数据会被丢弃，ZIP 总是读取完整分片） */
async function* chunkParts(env, branch, e, i, from, to) {
  const res = await fetchChunk(env, branch, e.id, i, Math.min(e.k, e.s - i * e.k));
  const reader = res.body.getReader();
  let pos = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const vs = pos, ve = pos + value.length;
      pos = ve;
      mstat.upBytes += value.length;
      if (ve <= from) { mstat.upDiscarded += value.length; continue; }
      if (vs > to) { mstat.upDiscarded += value.length; break; }
      const a = Math.max(from - vs, 0), b = Math.min(to + 1 - vs, value.length);
      mstat.upUseful += b - a; mstat.upDiscarded += value.length - (b - a);
      yield a === 0 && b === value.length ? value : value.subarray(a, b);
      if (ve > to) break;
    }
  } finally {
    try { await reader.cancel(); } catch (_) {}
  }
}

/* ---------- 上游通道：contents（GitHub Contents API raw，默认）/ raw（raw.githubusercontent.com） ---------- */
const upMode = { contents: { badUntil: 0, reason: '', streak: 0 }, raw: { badUntil: 0, reason: '', streak: 0 } };
/**
 * 通道顺序。环境变量 GP_UPSTREAM：auto（默认：contents 优先；它连续忽略 Range 时再探测 raw）/ contents / raw。
 * 所有通道都被标记为“忽略 Range”时不再探测（避免每个请求都多花一次请求），直接走受控的整片回退，BAD_MS 之后重新探测。
 */
function upstreamModes(env) {
  const pref = String(env.GP_UPSTREAM || 'auto').toLowerCase();
  if (pref === 'contents') return ['contents'];
  if (pref === 'raw') return ['raw', 'contents'];
  const now = Date.now();
  const order = ['contents', 'raw'].filter((m) => upMode[m].badUntil < now);
  return order.length ? order : ['contents'];
}
function upstreamUrl(env, mode, branch, id, i) {
  const p = chunkPath(id, i);
  if (mode === 'raw') return 'https://raw.githubusercontent.com/' + repoSlug(env) + '/' + encodeURI(branch) + '/' + p;
  return repoUrl(env, '/contents/' + p + '?ref=' + encodeURIComponent(branch));
}
function upstreamHeaders(env, mode, range) {
  if (mode === 'raw') return { Authorization: 'token ' + String(env.TOKEN || '').trim(), 'User-Agent': 'Gitpan', Range: range };
  return ghHeaders(env, { Accept: RAW_ACCEPT, Range: range });
}
function markIgnored(mode, ignored) {
  const m = upMode[mode];
  if (!ignored) { m.streak = 0; return; }
  m.streak++;
  if (m.streak >= 2) { m.badUntil = Date.now() + MEDIA.BAD_MS; m.reason = 'range-ignored'; }
}
/**
 * 向某个通道请求 [rs, re]（分片内偏移，含）。返回 { res, skip, mode, range }：
 *   range = true  → 上游返回 206，且 Content-Range 与请求完全一致（已校验），skip = 0
 *   range = false → 上游忽略 Range 返回 200（已核对 Content-Length），skip = rs（调用方读取时先丢弃前 rs 字节）
 * 绝不把 200 当成 206；Content-Range 不一致、分片大小与索引不符、416 都直接报错（带 code），不缓存、不拼接。
 */
async function tryUpstream(env, mode, branch, id, i, rs, re, clen, signal, rq) {
  const url = upstreamUrl(env, mode, branch, id, i), range = 'bytes=' + rs + '-' + re;
  let last;
  for (let a = 0; a < MEDIA.RETRY.max; a++) {
    if (signal && signal.aborted) throw cancelErr();
    if (mode === 'contents') mstat.api++; else mstat.upRaw++;
    mstat.up++;
    if (a) mstat.upRetry++;
    const u = { mode, rg: range, a };
    if (rq.up.length < 8) rq.up.push(u);
    let res;
    try {
      res = await fetch(url, { headers: upstreamHeaders(env, mode, range), signal });
    } catch (err) {
      if (signal && signal.aborted) throw cancelErr();
      u.err = 'net:' + String((err && err.message) || err).slice(0, 80);
      last = herr(502, '连接 GitHub 失败', 'upstream-network');
      await sleepAbortable(retryDelay(a), signal);
      continue;
    }
    u.st = res.status; u.cr = res.headers.get('content-range') || ''; u.cl = res.headers.get('content-length') || ''; u.ce = res.headers.get('content-encoding') || '';
    if (res.status === 206) {
      const m = /^bytes (\d+)-(\d+)\/(\d+|\*)\s*$/.exec(u.cr);
      if (!m || +m[1] !== rs || +m[2] !== re || (m[3] !== '*' && +m[3] !== clen)) {
        cancelBody(res); mstat.upErr++; bump('range-mismatch'); u.err = 'content-range-mismatch';
        throw herr(502, '上游返回的 Content-Range（' + (u.cr || '无') + '）与请求（' + range + '，按索引推算的分片长度 ' + clen + '）不一致；如果只有旧文件出现，说明索引里的文件大小与实际分片不符', 'range-mismatch');
      }
      markIgnored(mode, false);
      return { res, skip: 0, mode, range: true };
    }
    if (res.status === 200) {
      const cl = parseInt(u.cl, 10);
      if (!u.ce && cl && cl !== clen) {
        cancelBody(res); mstat.upErr++; bump('shard-size-mismatch'); u.err = 'shard-size-mismatch';
        throw herr(502, '分片 ' + i + ' 的实际大小（' + cl + '）与索引（' + clen + '）不符，文件可能由异常流程写入', 'shard-size-mismatch');
      }
      markIgnored(mode, true);
      return { res, skip: rs, mode, range: false };
    }
    if (res.status === 416) {
      cancelBody(res); mstat.upErr++; bump('range-unsatisfiable'); u.err = '416';
      throw herr(502, '上游报告请求范围超出分片大小（索引中的文件大小可能与实际分片不一致）', 'range-unsatisfiable');
    }
    if (transient(res) || res.status === 404) {
      cancelBody(res);
      last = res.status === 404 ? herr(404, '文件分片不存在或尚未同步，请稍后重试', 'shard-missing') : herr(res.status === 429 ? 429 : 502, 'GitHub 暂时不可用（' + res.status + '）', 'upstream-' + res.status, res.status === 429 ? { 'Retry-After': '2' } : undefined);
      await sleepAbortable(retryDelay(a, res), signal);
      continue;
    }
    mstat.upErr++;
    throw ghError(res, await res.json().catch(() => ({})));
  }
  mstat.upErr++;
  bump(last && last.code ? last.code : 'upstream');
  throw last || herr(502, '读取分片失败', 'upstream');
}
/**
 * 读取分片 i 的 [rs, re]：按通道顺序尝试，优先使用真正支持 Range 的通道。
 * 所有通道都忽略 Range 时，使用第一个通道的 200 响应做“读取并丢弃前缀”的受控回退，并记录原因（rq.fb / mstat.reasons）。
 */
async function openUpstream(env, branch, id, i, rs, re, clen, signal, rq) {
  const modes = upstreamModes(env);
  let kept = null, lastErr = null;
  for (let mi = 0; mi < modes.length; mi++) {
    let r;
    try { r = await tryUpstream(env, modes[mi], branch, id, i, rs, re, clen, signal, rq); }
    catch (err) {
      // 只有“通道本身表现异常”（Content-Range 不符 / 网络 / 5xx / 限流）才改走另一个通道；404、分片大小不符、权限问题换通道也一样，直接报错
      const other = /^(range-mismatch|upstream-)/.test(err.code || '');
      if (err.cancelled || !other || mi === modes.length - 1 && !kept) { if (kept) cancelBody(kept.res); throw err; }
      if (kept) { upMode[modes[mi]].badUntil = Date.now() + MEDIA.BAD_MS; upMode[modes[mi]].reason = err.code || 'error'; break; } // 备用通道失败：沿用已有的 200
      lastErr = err;
      continue;
    }
    if (r.range) { if (kept) cancelBody(kept.res); mstat.upRange++; return r; }
    if (!kept) kept = r; else cancelBody(r.res);
  }
  if (kept) {
    mstat.upFull++;
    bump('range-ignored');
    rq.fb = rq.fb || 'range-ignored:' + kept.mode;
    return kept;
  }
  throw lastErr || herr(502, '读取分片失败', 'upstream');
}
/**
 * 从上游响应中取出恰好 want 字节（先丢弃 skip 字节），依次回调 onData（可返回 Promise 以实现背压）。
 * 统计：读到的全部字节 → upBytes（接收）；用于响应的 → upUseful；其余 → upDiscarded。
 */
async function drain(res, skip, want, onData, rq) {
  const reader = res.body.getReader();
  let toSkip = skip, got = 0;
  try {
    while (got < want) {
      const { done, value } = await reader.read();
      if (done) break;
      let v = value;
      mstat.upBytes += v.length;
      if (rq) rq.recv += v.length;
      if (toSkip > 0) {
        const cut = Math.min(toSkip, v.length);
        toSkip -= cut;
        mstat.upDiscarded += cut; if (rq) rq.discarded += cut;
        v = v.subarray(cut);
        if (!v.length) continue;
      }
      if (v.length > want - got) {
        const extra = v.length - (want - got);
        mstat.upDiscarded += extra; if (rq) rq.discarded += extra;
        v = v.subarray(0, want - got);
      }
      got += v.length;
      mstat.upUseful += v.length; if (rq) rq.useful += v.length;
      await onData(v);
    }
  } finally {
    try { await reader.cancel(); } catch (_) {}
  }
  if (got < want) throw herr(502, '上游返回的数据不完整（需要 ' + want + ' 字节，只收到 ' + got + '）', 'short-body');
}

/* ---------- L1：Worker 实例内存块缓存 ---------- */
const l1 = new Map(); // 键 → { buf, pin }；Map 的迭代顺序即 LRU 顺序（最久未使用在前）
let l1Bytes = 0;
let l1Max = 32 * 1024 * 1024;
const flying = new Map(); // 键 → 正在下载的块 { p, resolve, reject, waiters:Set<lease>, run }
/** 容量上限可用环境变量 MEDIA_CACHE_MB（4–64）调整。注意：每个 Worker 实例内存上限为 128MB。 */
function l1Config(env) {
  const n = parseInt(env.MEDIA_CACHE_MB, 10);
  l1Max = (n >= 4 && n <= 64 ? n : 32) * 1024 * 1024;
}
function l1Trim() {
  if (l1Bytes <= l1Max) return;
  for (const [k, ent] of l1) {
    if (l1Bytes <= l1Max) break;
    if (ent.pin > 0) continue; // 正在被响应使用，不能淘汰
    l1.delete(k);
    l1Bytes -= ent.buf.length;
    mstat.evict++;
  }
}
/** 写入 L1（同一个键只记一次字节数），并把块 pin 给仍在等待它的请求 */
function l1Put(key, buf, waiters) {
  let ent = l1.get(key);
  if (ent) { l1.delete(key); l1.set(key, ent); } // 已存在：只刷新 LRU，不重复计数
  else { ent = { buf, pin: 0 }; l1.set(key, ent); l1Bytes += buf.length; }
  for (const lease of waiters) if (!lease.released) { ent.pin++; lease.pinned.push(key); }
  l1Trim();
  return ent;
}
/** 文件被删除后立即清掉它的 L1 块（仍被 pin 的块在响应结束后由 LRU 自然淘汰） */
function purgeMedia(ids) {
  for (const id of ids) {
    const pre = id + ':';
    for (const [k, ent] of l1) {
      if (k.startsWith(pre) && ent.pin === 0) { l1.delete(k); l1Bytes -= ent.buf.length; }
    }
  }
}
const newLease = () => ({ pinned: [], runs: new Set(), released: false });
/**
 * 释放租约：解除 pin；没有任何等待者的未完成上游请求会被取消。
 * 被取消的 run 立刻把自己未完成的块从 flying 摘掉 —— 否则在“取消已发出、失败尚未传播”的间隙里，
 * 新来的消费者会加入这个已经被中止的 run，并因为别人的取消而失败（共享读取被一个消费者误伤）。
 */
function leaseRelease(L) {
  if (L.released) return;
  L.released = true;
  for (const k of L.pinned) {
    const ent = l1.get(k);
    if (ent && ent.pin > 0) ent.pin--;
  }
  L.pinned = [];
  for (const r of L.runs) {
    r.refs--;
    // 需要的块都已完成时（只剩“顺带缓存”的尾部读取）不中止：它有上限，并且能让下一个顺序请求命中缓存
    if (r.refs <= 0 && !r.done && !r.aborted && r.bl.some((b) => !b.fl.settled)) {
      r.aborted = true;
      for (const b of r.bl) if (!b.fl.settled && flying.get(b.key) === b.fl) flying.delete(b.key);
      r.ac.abort();
      mstat.aborted++;
      if (r.rq) r.rq.cancelled = true;
    }
  }
  L.runs.clear();
  l1Trim();
}

/* ---------- L2：Cache API（尽力而为） ---------- */
let l2p = null;
/**
 * Cache API 在 *.workers.dev 域名下是空操作，且只在同一数据中心内共享、不保证保留，
 * 因此首次使用时做一次写入 + 读取探测，不可用就整体关闭（回退为只有 L1）。
 */
function l2Open() {
  if (!l2p) l2p = (async () => {
    try {
      if (typeof caches === 'undefined' || !caches.default) return null;
      const k = new Request(MEDIA.L2_HOST + 'probe');
      await caches.default.put(k, new Response('1', { headers: { 'Cache-Control': 'max-age=60' } }));
      return (await caches.default.match(k)) ? caches.default : null;
    } catch (_) { return null; }
  })();
  return l2p;
}
const l2Key = (env, e, ci, sb) => new Request(MEDIA.L2_HOST + encodeURIComponent(repoSlug(env).toLowerCase()) + '/' + e.id + '/' + e.s + '/' + ci + '/' + sb);

/**
 * 为“分片 ci 的 [from,to]”规划块：命中 L1 的直接取用，正在下载的加入等待，其余连续缺失的块合成 run 启动一次上游请求。
 * 返回 [{ j, p }]，p 解析为该块的字节（Uint8Array，只读，不要修改）。
 */
function planBlocks(env, ctx, e, ci, from, to, lease, rq) {
  const BLK = MEDIA.BLK, clen = Math.min(e.k, e.s - ci * e.k);
  const j0 = Math.floor(from / BLK), j1 = Math.floor(to / BLK);
  const out = [], runs = [];
  let run = null;
  for (let j = j0; j <= j1; j++) {
    const key = e.id + ':' + ci + ':' + j;
    const hit = l1.get(key);
    if (hit) {
      l1.delete(key); l1.set(key, hit); // 刷新 LRU
      hit.pin++; lease.pinned.push(key);
      out.push({ j, p: Promise.resolve(hit.buf) });
      mstat.l1Hit++; run = null;
      continue;
    }
    const fl = flying.get(key);
    if (fl && !fl.run.aborted && env.MEDIA_COALESCE !== '0') { // 已有请求正在下载这个块：合并
      fl.waiters.add(lease);
      if (!lease.runs.has(fl.run)) { lease.runs.add(fl.run); fl.run.refs++; }
      out.push({ j, p: fl.p });
      mstat.l1Join++; run = null;
      continue;
    }
    const nf = { waiters: new Set([lease]), run: null, settled: false };
    nf.p = new Promise((res, rej) => { nf.resolve = res; nf.reject = rej; });
    nf.p.catch(() => {}); // 没有等待者时不产生 unhandled rejection
    if (!run || run.bl[run.bl.length - 1].j !== j - 1) {
      run = { bl: [], refs: 1, ac: new AbortController(), done: false, aborted: false, rq };
      runs.push(run);
    }
    run.bl.push({ j, key, fl: nf });
    nf.run = run;
    flying.set(key, nf);
    out.push({ j, p: nf.p });
    mstat.l1Miss++;
  }
  for (const r of runs) { lease.runs.add(r); loadRun(env, ctx, e, ci, r, clen).catch(() => {}); }
  return out;
}
/** 完成一个块：写入 L1、通知等待者 */
function settleBlock(b, buf) {
  const { fl, key } = b;
  if (fl.settled) return;
  fl.settled = true;
  if (flying.get(key) === fl) flying.delete(key);
  l1Put(key, buf, fl.waiters);
  fl.resolve(buf);
}
function failRun(run, err) {
  for (const b of run.bl) {
    const { fl, key } = b;
    if (fl.settled) continue;
    fl.settled = true;
    if (flying.get(key) === fl) flying.delete(key);
    fl.reject(err);
  }
}
async function loadRun(env, ctx, e, ci, run, clen) {
  const BLK = MEDIA.BLK, SB = MEDIA.SB, bl = run.bl, rq = run.rq;
  const blen = (j) => Math.min(BLK, clen - j * BLK);
  try {
    let next = 0;
    const cache = await l2Open();
    // 1) L2：只检查 run 开头对齐的 1MB 单位（缓存是顺序写入的，前面未命中，后面基本也不会命中）
    while (cache && next < bl.length && bl[next].j % SB === 0) {
      const sb = bl[next].j / SB, n = Math.min(SB, bl.length - next);
      const want = Math.min(SB * BLK, clen - sb * SB * BLK);
      let got = 0;
      for (let q = 0; q < n; q++) got += blen(bl[next + q].j);
      if (got !== want) break; // 该单位没有完整落在本次缺失范围内
      let data = null;
      try {
        const r = await cache.match(l2Key(env, e, ci, sb));
        if (r) { const u = new Uint8Array(await r.arrayBuffer()); if (u.length === want) data = u; } // 长度不符 = 损坏 / 不完整，当作未命中
      } catch (_) {}
      if (!data) { mstat.l2Miss++; break; }
      mstat.l2Hit++;
      for (let q = 0, o = 0; q < n; q++) { const L = blen(bl[next + q].j); settleBlock(bl[next + q], data.slice(o, o + L)); o += L; }
      next += n;
    }
    // 2) 上游：剩余的连续块合并成一次 Range 请求
    if (next < bl.length) {
      const branch = await getBranch(env);
      const rs = bl[next].j * BLK, last = bl[bl.length - 1].j, re = Math.min((last + 1) * BLK, clen) - 1;
      const up = await openUpstream(env, branch, e.id, ci, rs, re, clen, run.ac.signal, rq);
      // 上游忽略了 Range：已经在读整片，顺带缓存目标之后一小段（有上限），让顺序播放的下一个请求不必再从分片起点读起
      let reEff = re;
      if (!up.range) reEff = Math.min(clen - 1, Math.floor((re + MEDIA.FALLBACK_AHEAD) / BLK) * BLK + BLK - 1, re + Math.floor(l1Max / 4));
      const baseKey = e.id + ':' + ci + ':';
      let q = next, cur = null, fill = 0, curJ = Math.floor(rs / BLK);
      await drain(up.res, up.skip, reEff - rs + 1, (v) => {
        let o = 0;
        while (o < v.length) {
          if (!cur) cur = new Uint8Array(blen(curJ));
          const n = Math.min(cur.length - fill, v.length - o);
          cur.set(v.subarray(o, o + n), fill);
          fill += n; o += n;
          if (fill === cur.length) {
            if (q < bl.length && bl[q].j === curJ) { settleBlock(bl[q], cur); q++; }
            else if (!l1.has(baseKey + curJ) && !flying.has(baseKey + curJ)) { l1Put(baseKey + curJ, cur, []); mstat.fullPrefetch++; }
            cur = null; fill = 0; curJ++;
          }
        }
      }, rq);
      // 3) 写入 L2：只写完整、对齐的 1MB 单位（写入失败不影响本次响应）
      if (cache) {
        for (let s = next; s < bl.length; ) {
          if (bl[s].j % SB !== 0) { s++; continue; }
          const sb = bl[s].j / SB, want = Math.min(SB * BLK, clen - sb * SB * BLK);
          let n = 0, got = 0;
          while (s + n < bl.length && n < SB && bl[s + n].j === bl[s].j + n) { got += blen(bl[s + n].j); n++; }
          if (got === want) {
            const out = new Uint8Array(want);
            for (let z = 0, o = 0; z < n; z++) {
              const b = l1.get(bl[s + z].key);
              if (!b) { got = -1; break; }
              out.set(b.buf, o); o += b.buf.length;
            }
            if (got === want) {
              mstat.l2Put++;
              ctx.waitUntil(cache.put(l2Key(env, e, ci, sb), new Response(out, { headers: { 'Cache-Control': 'public, max-age=' + MEDIA.L2_TTL } })).catch(() => {}));
            }
          }
          s += Math.max(n, 1);
        }
      }
    }
    run.done = true;
  } catch (err) {
    run.done = true;
    if (!(err instanceof HttpError)) err = herr(502, '读取上游失败：' + String((err && err.message) || err).slice(0, 120), 'upstream-error');
    if (rq && !rq.err) rq.err = err.code || String(err.message).slice(0, 80);
    failRun(run, err);
  }
}
/** 把 [start,end]（文件内偏移）规划成若干分片内的块读取 */
function planRange(env, ctx, e, start, end, rq) {
  l1Config(env);
  const lease = newLease(), parts = [], k = e.k;
  let hit0 = mstat.l1Hit, miss0 = mstat.l1Miss, join0 = mstat.l1Join;
  for (let ci = Math.floor(start / k); ci <= Math.floor(end / k); ci++) {
    const cs = ci * k, clen = Math.min(k, e.s - cs);
    const from = Math.max(start - cs, 0), to = Math.min(end - cs, clen - 1);
    parts.push({ from, to, blocks: planBlocks(env, ctx, e, ci, from, to, lease, rq) });
  }
  return { lease, parts, hit: mstat.l1Hit - hit0, join: mstat.l1Join - join0, miss: mstat.l1Miss - miss0 };
}
/**
 * 等待计划中的全部块就绪，之后才允许发出响应头。
 * 这是 ERR_HTTP2_PROTOCOL_ERROR 的主要修复：以前先发 206 响应头、再异步读取上游，上游一旦失败只能中途 abort 流，
 * 浏览器看到的就是 HTTP/2 协议错误；现在失败会变成带 requestId 的 502 / 504 JSON 错误，调用方（Service Worker）可以按状态码重试。
 */
async function readyAll(plan) {
  const ps = [];
  for (const part of plan.parts) for (const b of part.blocks) ps.push(b.p);
  let tm;
  const timeout = new Promise((_, rej) => { tm = setTimeout(() => rej(herr(504, '读取上游超时', 'ready-timeout', { 'Retry-After': '1' })), MEDIA.READY_MS); });
  try { await Promise.race([Promise.all(ps), timeout]); } finally { clearTimeout(tm); }
}
/** 按顺序把（已就绪的）块写入响应。写入的是副本：避免运行时在写入后接管（detach）缓存中的 ArrayBuffer。 */
async function writeRange(env, plan, writable, rq, expect) {
  const BLK = MEDIA.BLK;
  const w = writable.getWriter();
  let written = 0;
  try {
    for (const part of plan.parts) {
      for (const b of part.blocks) {
        const buf = await b.p;
        const bs = b.j * BLK;
        const a = Math.max(part.from - bs, 0), z = Math.min(part.to + 1 - bs, buf.length);
        if (z - a !== Math.min(part.to + 1, bs + BLK) - Math.max(part.from, bs)) throw herr(500, '缓存块长度异常', 'bad-block');
        await w.write(buf.slice(a, z));
        written += z - a; mstat.downBytes += z - a; rq.down += z - a;
      }
    }
    if (written !== expect) throw herr(500, '输出长度与声明不符', 'length-mismatch');
    await w.close();
    finishRq(env, rq, { status: rq.status });
  } catch (err) {
    // 响应头已经发出：此时只能中止流。客户端取消属于正常情况，单独计数；其余情况说明数据路径有 bug，必须能在日志里按 requestId 找到。
    const cancelled = !(err instanceof HttpError);
    if (cancelled) mstat.streamCancel++; else { mstat.streamFail++; bump('stream-' + (err.code || 'error')); }
    try { await w.abort(err); } catch (_) {}
    finishRq(env, rq, { cancelled, err: cancelled ? 'client-cancel' : (err.code || err.message) });
  } finally {
    leaseRelease(plan.lease);
  }
}
/**
 * 把文件 [start,end] 字节顺序写入 writable（流式，不缓冲）。完整分片直接原生管道转发，几乎不占 CPU。
 * firstOpen：serveFile 在发出响应头之前已经打开的第一个上游响应（失败可以变成正常的 HTTP 错误，而不是中途断流）。
 */
async function pipeFile(env, e, start, end, writable, rq, first) {
  let sent = 0;
  try {
    const branch = await getBranch(env);
    const k = e.k;
    for (let i = Math.floor(start / k); i <= Math.floor(end / k); i++) {
      const cs = i * k, len = Math.min(k, e.s - cs);
      const from = Math.max(start - cs, 0), to = Math.min(end - cs, len - 1);
      const pre = first && first.i === i ? first : null;
      if (from === 0 && to === len - 1) {
        const res = pre ? pre.up.res : await fetchChunk(env, branch, e.id, i, len, rq);
        await res.body.pipeTo(writable, { preventClose: true });
        mstat.upBytes += len; mstat.upUseful += len; rq.recv += len; rq.useful += len;
      } else {
        // 部分分片：直接向上游请求 [from,to]，不再从分片起点读起
        const up = pre ? pre.up : await openUpstream(env, branch, e.id, i, from, to, len, undefined, rq);
        if (up.skip === 0) {
          await up.res.body.pipeTo(writable, { preventClose: true });
          mstat.upBytes += to - from + 1; mstat.upUseful += to - from + 1; rq.recv += to - from + 1; rq.useful += to - from + 1;
        } else {
          const w = writable.getWriter();
          try { await drain(up.res, up.skip, to - from + 1, (v) => w.write(v), rq); } finally { w.releaseLock(); }
        }
      }
      sent += to - from + 1;
      mstat.downBytes += to - from + 1; rq.down += to - from + 1;
    }
    await writable.close();
    finishRq(env, rq);
  } catch (err) {
    mstat.streamFail++; bump('stream-' + (err && err.code ? err.code : 'error'));
    try { await writable.abort(err); } catch (_) {}
    finishRq(env, rq, { err: (err && (err.code || err.message)) || 'stream-error' });
  }
}
async function apiMediaStats(R) {
  const cache = await l2Open();
  const reqs = mstat.l1Hit + mstat.l1Join + mstat.l1Miss;
  const n = Math.max(0, Math.min(MEDIA.TRACE_MAX, parseInt(R && R.url && R.url.searchParams.get('trace'), 10) || 30));
  return json({
    ...mstat, version: VERSION, uptimeMs: Date.now() - mstat.since,
    l1Bytes, l1Max, l1Blocks: l1.size, flying: flying.size, l2Enabled: !!cache,
    l1HitRate: reqs ? (mstat.l1Hit + mstat.l1Join) / reqs : 0,
    upstream: { contents: { ...upMode.contents }, raw: { ...upMode.raw }, pref: 'auto' },
    // 为了与旧字段兼容保留 upBytes；新的四个口径见上方说明
    bytes: { upstreamReceivedBytes: mstat.upBytes, usefulBytes: mstat.upUseful, discardedBytes: mstat.upDiscarded, downstreamBytes: mstat.downBytes },
    traces: traces.slice(-n),
  });
}
const CRC_T = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf, crc) {
  let c = (crc || 0) ^ 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_T[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosTime(ms) {
  const d = new Date(ms || Date.now());
  const y = Math.max(1980, d.getFullYear());
  return [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()];
}
class Buf {
  constructor(n) { this.b = new Uint8Array(n); this.v = new DataView(this.b.buffer); this.o = 0; }
  u16(x) { this.v.setUint16(this.o, x, true); this.o += 2; return this; }
  u32(x) { this.v.setUint32(this.o, x >>> 0, true); this.o += 4; return this; }
  u64(x) { this.v.setBigUint64(this.o, BigInt(x), true); this.o += 8; return this; }
  bytes(a) { this.b.set(a, this.o); this.o += a.length; return this; }
}
/** 流式 ZIP（STORE，无压缩；支持 ZIP64，可打包超过 4GB 的文件） */
async function* zipGen(env, branch, list) {
  const cd = [];
  let off = 0;
  const emit = (u8) => { off += u8.length; return u8; };
  for (const it of list) {
    const nb = enc.encode(it.path + (it.dir ? '/' : ''));
    const size = it.dir ? 0 : it.e.s;
    const z64 = size >= 0xffffffff;
    const [dt, dd] = dosTime(it.m);
    const flags = it.dir ? 0x0800 : 0x0808;
    const extra = z64 ? 20 : 0;
    const h = new Buf(30 + nb.length + extra);
    h.u32(0x04034b50).u16(z64 ? 45 : 20).u16(flags).u16(0).u16(dt).u16(dd).u32(0)
      .u32(z64 ? 0xffffffff : 0).u32(z64 ? 0xffffffff : 0).u16(nb.length).u16(extra).bytes(nb);
    if (z64) h.u16(1).u16(16).u64(0).u64(0);
    const hoff = off;
    yield emit(h.b);
    let crc = 0;
    if (!it.dir && size > 0) {
      for (let i = 0, n = Math.ceil(size / it.e.k); i < n; i++) {
        const len = Math.min(it.e.k, size - i * it.e.k);
        for await (const part of chunkParts(env, branch, it.e, i, 0, len - 1)) {
          crc = crc32(part, crc);
          yield emit(part);
        }
      }
    }
    if (!it.dir) {
      const d = new Buf(z64 ? 24 : 16);
      d.u32(0x08074b50).u32(crc);
      if (z64) d.u64(size).u64(size); else d.u32(size).u32(size);
      yield emit(d.b);
    }
    cd.push({ nb, size, z64, crc, hoff, flags, dt, dd, dir: it.dir });
  }
  const cdStart = off;
  for (const c of cd) {
    const needOff = c.hoff >= 0xffffffff;
    const fields = [];
    if (c.z64) fields.push(c.size, c.size);
    if (needOff) fields.push(c.hoff);
    const extra = fields.length ? 4 + fields.length * 8 : 0;
    const b = new Buf(46 + c.nb.length + extra);
    b.u32(0x02014b50).u16(45).u16(c.z64 || needOff ? 45 : 20).u16(c.flags).u16(0).u16(c.dt).u16(c.dd).u32(c.crc)
      .u32(c.z64 ? 0xffffffff : c.size).u32(c.z64 ? 0xffffffff : c.size)
      .u16(c.nb.length).u16(extra).u16(0).u16(0).u16(0).u32(c.dir ? 0x10 : 0).u32(needOff ? 0xffffffff : c.hoff).bytes(c.nb);
    if (extra) {
      b.u16(1).u16(fields.length * 8);
      fields.forEach((f) => b.u64(f));
    }
    yield emit(b.b);
  }
  const cdSize = off - cdStart, n = cd.length;
  const big = n >= 0xffff || cdStart >= 0xffffffff || cdSize >= 0xffffffff;
  if (big) {
    const z = new Buf(76);
    z.u32(0x06064b50).u64(44).u16(45).u16(45).u32(0).u32(0).u64(n).u64(n).u64(cdSize).u64(cdStart);
    z.u32(0x07064b50).u32(0).u64(off).u32(1);
    yield emit(z.b);
  }
  const e = new Buf(22);
  e.u32(0x06054b50).u16(0).u16(0).u16(big ? 0xffff : n).u16(big ? 0xffff : n)
    .u32(big ? 0xffffffff : cdSize).u32(big ? 0xffffffff : cdStart).u16(0);
  yield e.b;
}
function genToStream(gen) {
  return new ReadableStream({
    async pull(c) {
      try {
        const { value, done } = await gen.next();
        if (done) c.close(); else c.enqueue(value);
      } catch (err) { c.error(err); }
    },
    cancel() { return gen.return(); },
  });
}

/* ============================================================================
 * API 处理函数
 * ========================================================================== */
async function apiList(R) {
  const dir = R.url.searchParams.get('dir') || ROOT;
  maybePurge(R);
  const { index } = await snapshot(R.env);
  if (dir !== ROOT && !(validId(dir) && isDir(index, dir))) throw new HttpError(404, '文件夹不存在');
  return json({
    dir: { id: dir, name: dir === ROOT ? '' : index.items[dir].n },
    path: pathOf(index, dir),
    items: children(index, dir).map(pub),
  });
}
async function apiSearch(R) {
  const q = (R.url.searchParams.get('q') || '').trim().toLowerCase();
  if (!q) return json({ items: [] });
  const { index } = await snapshot(R.env);
  const items = Object.values(index.items)
    .filter((x) => x.n.toLowerCase().includes(q))
    .slice(0, 300)
    .map((x) => ({ ...pub(x), pp: pathOf(index, x.p).map((p) => p.n).join(' / ') || '全部文件' }));
  return json({ items });
}
async function apiMkdir(R) {
  const b = await body(R);
  const name = cleanName(b.name);
  const id = await mutate(R.env, '新建文件夹 ' + name, (tx) => {
    assertDir(tx.index, b.parent || ROOT);
    if (children(tx.index, b.parent || ROOT).some((x) => x.n.toLowerCase() === name.toLowerCase()))
      throw new HttpError(409, '已存在同名项目');
    const id = newId();
    tx.index.items[id] = { id, p: b.parent || ROOT, n: name, t: 'd', m: Date.now() };
    return id;
  });
  return json({ id });
}
async function apiRename(R) {
  const b = await body(R);
  const name = cleanName(b.name);
  if (!validId(b.id)) throw new HttpError(400, '参数错误');
  await mutate(R.env, '重命名为 ' + name, (tx) => {
    const it = getItem(tx.index, b.id);
    if (children(tx.index, it.p).some((x) => x.id !== it.id && x.n.toLowerCase() === name.toLowerCase()))
      throw new HttpError(409, '已存在同名项目');
    it.n = name;
    it.m = Date.now();
  });
  return json({ ok: true });
}
async function apiMove(R) {
  const b = await body(R);
  const ids = uniqIds(b.ids);
  const to = b.to || ROOT;
  const mode = conflictMode(b.conflict);
  await mutate(R.env, '移动 ' + ids.length + ' 个项目', async (tx) => {
    const ix = tx.index;
    assertDir(ix, to);
    const keep = new Set(ids.filter((id) => ix.items[id]));
    for (const id of ids) {
      const it = getItem(ix, id);
      if (it.p === to) continue;
      if (it.t === 'd' && (to === it.id || isUnder(ix, to, it.id))) throw new HttpError(400, '不能将文件夹移动到其自身或子文件夹中');
      const hit = findChild(ix, to, it.n, it.id);
      if (hit && mode === 'skip') continue;
      // 被替换项若是（或包含）本次移动的任一项目则改为重命名：替换是永久删除，不能把源文件一起删掉
      if (hit && mode === 'replace' && canReplace(ix, hit.id, keep)) await replaceItem(R.env, tx, hit.id, it.id);
      it.p = to;
      it.n = uniqueName(ix, to, it.n, it.id, it.t === 'd');
    }
  });
  return json({ ok: true });
}
async function apiCopy(R) {
  const b = await body(R);
  const ids = uniqIds(b.ids);
  const to = b.to || ROOT;
  const n = await mutate(R.env, '复制 ' + ids.length + ' 个项目', async (tx) => {
    const ix = tx.index;
    assertDir(ix, to);
    const roots = ids.map((id) => getItem(ix, id));
    for (const r of roots)
      if (r.t === 'd' && (to === r.id || isUnder(ix, to, r.id))) throw new HttpError(400, '不能将文件夹复制到其自身或子文件夹中');
    const cm = childMap(ix);
    const files = [];
    const collect = (e) => (e.t === 'f' ? files.push(e) : (cm.get(e.id) || []).forEach(collect));
    roots.forEach(collect);
    const needIds = files.filter((f) => f.c > 0).map((f) => f.id);
    const shas = needIds.length ? await blobShaMap(R.env, tx.head, needIds) : new Map();
    let count = 0;
    const now = Date.now();
    const copyItem = (e, parent) => {
      const id = newId();
      ix.items[id] = { ...e, id, p: parent, n: uniqueName(ix, parent, e.n, null, e.t === 'd'), m: now };
      count++;
      if (e.t === 'f') {
        for (let i = 0; i < e.c; i++) {
          const sha = shas.get(chunkPath(e.id, i));
          if (!sha) throw new HttpError(500, '文件分片丢失：' + e.n);
          tx.tree.push({ path: chunkPath(id, i), mode: '100644', type: 'blob', sha });
        }
      } else (cm.get(e.id) || []).forEach((c) => copyItem(c, id));
    };
    const mode = conflictMode(b.conflict);
    const keep = new Set(ids);
    for (const r of roots) {
      const hit = r.p === to ? null : findChild(ix, to, r.n, r.id);
      if (hit && mode === 'skip') continue;
      const replacing = hit && mode === 'replace' && canReplace(ix, hit.id, keep); // 复制前判断：此时副本还不存在
      copyItem(r, to);
      const made = Object.values(ix.items).filter((x) => x.p === to && x.m === now).pop();
      if (replacing) {
        // copyItem 给副本起了带序号的名字；删除旧项目后恢复原名
        await replaceItem(R.env, tx, hit.id, made.id);
        made.n = r.n;
      }
      keep.add(made.id);
    }
    return count;
  });
  return json({ ok: true, count: n });
}
/**
 * 找出会被“本次删除”影响的分享（必须在索引条目真正删除之前调用）。
 * 分享的某个根，自己或任一祖先在删除集合里，即视为被删除。
 * 返回 [{ s: 分享记录, hit: 被删除的根, remain: 保留的根, all: 删除后分享是否已无任何有效内容 }]
 */
function sharesHit(ix, delIds, shares) {
  const out = [];
  for (const s of Object.values((shares && shares.items) || {})) {
    const roots = s.items || [];
    const hit = roots.filter((id) => delIds.some((d) => isUnder(ix, id, d)));
    if (!hit.length) continue;
    const remain = roots.filter((id) => !hit.includes(id));
    out.push({ s, hit, remain, all: !remain.some((id) => ix.items[id]) });
  }
  return out;
}
async function apiDelete(R) {
  const b = await body(R);
  const ids = uniqIds(b.ids);
  const info = await mutate(R.env, '删除 ' + ids.length + ' 个项目', async (tx) => {
    const ix = tx.index;
    const days = b.permanent ? 0 : siteCfg(await getConfig(R.env, tx.head)).trashDays;
    // 先同步清理分享记录（与文件删除在同一次提交内完成）
    const shares = await txShares(tx);
    const hits = sharesHit(ix, ids, shares);
    for (const h of hits) {
      if (h.all) delete shares.items[h.s.id]; // 所有内容都被删除：整条分享删除
      else h.s.items = h.remain; // 只删除了其中一部分：仅移除被删除的部分
    }
    if (hits.length) tx.setShares(shares);
    // 父子同时被选中时只处理父级
    const roots = ids.filter((id) => !ids.some((o) => o !== id && ix.items[o] && isUnder(ix, id, o)));
    for (const id of roots) await removeItem(R.env, tx, id, days);
    return { shares: hits.length, files: tx.dropped || [], trashed: days !== 0 };
  });
  purgeMedia(info.files || []);
  return json({ ok: true, shares: info.shares, trashed: info.trashed });
}
async function apiDirs(R) {
  const b = await body(R);
  const parent = b.parent || ROOT;
  const names = Array.isArray(b.path) ? b.path.slice(0, 40) : [];
  const snap = await snapshot(R.env);
  assertDir(snap.index, parent);
  const probe = ensureDirs(snap.index, parent, names);
  if (!probe.created) return json({ id: probe.id });
  const id = await mutate(R.env, '创建文件夹', (tx) => {
    assertDir(tx.index, parent);
    return ensureDirs(tx.index, parent, names).id;
  });
  return json({ id });
}
/** 接收一个 base64 文本分片，以流的方式转发给 GitHub 创建 blob（不在 Worker 内缓冲） */
async function apiBlob(R) {
  const { request, env, ctx } = R;
  if (!request.body) throw new HttpError(400, '缺少数据');
  const len = parseInt(request.headers.get('content-length') || '0', 10);
  if (len > Math.ceil(CHUNK / 3) * 4 + 1024) throw new HttpError(413, '分片过大');
  const pre = enc.encode('{"encoding":"base64","content":"');
  const suf = enc.encode('"}');
  let reqBody;
  if (len > 0) {
    const { readable, writable } = new FixedLengthStream(pre.length + len + suf.length);
    ctx.waitUntil((async () => {
      try {
        const w = writable.getWriter();
        await w.write(pre);
        w.releaseLock();
        await request.body.pipeTo(writable, { preventClose: true });
        const w2 = writable.getWriter();
        await w2.write(suf);
        await w2.close();
      } catch (err) {
        try { await writable.abort(err); } catch (_) {}
      }
    })());
    reqBody = readable;
  } else {
    reqBody = '{"encoding":"base64","content":"' + (await request.text()).trim() + '"}';
  }
  const res = await fetch(repoUrl(env, '/git/blobs'), {
    method: 'POST',
    headers: ghHeaders(env, { 'Content-Type': 'application/json' }),
    body: reqBody,
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw ghError(res, d);
  return json({ sha: d.sha });
}
async function apiFinish(R) {
  const b = await body(R);
  const { id, size, shas } = b;
  const parent = b.parent || ROOT;
  const name0 = cleanName(b.name);
  if (!validId(id) || !Number.isSafeInteger(size) || size < 0) throw new HttpError(400, '参数错误');
  const n = Math.ceil(size / CHUNK);
  if (!Array.isArray(shas) || shas.length !== n || !shas.every((s) => /^[0-9a-f]{40}$/.test(s)))
    throw new HttpError(400, '分片信息不完整');
  const mode = conflictMode(b.conflict);
  const res = await mutate(R.env, '上传 ' + name0, async (tx) => {
    const ix = tx.index;
    if (ix.items[id]) return { name: ix.items[id].n }; // 幂等：重复提交
    let dir = parent, name = null;
    if (b.replaceId) { // 在线编辑保存：新内容使用新 ID（旧缓存自然失效），沿用原名称与位置
      const old = getItem(ix, b.replaceId);
      if (old.t !== 'f') throw new HttpError(400, '参数错误');
      dir = old.p;
      name = old.n;
      const shares = await txShares(tx);
      for (const s of Object.values(shares.items)) s.items = (s.items || []).map((x) => (x === old.id ? id : x));
      tx.setShares(shares);
      await removeItem(R.env, tx, old.id, 0);
    }
    assertDir(ix, dir);
    if (!name) {
      const hit = findChild(ix, dir, name0);
      if (hit && mode === 'skip') return { name: hit.n, skipped: true };
      if (hit && mode === 'replace' && hit.t === 'f') await replaceItem(R.env, tx, hit.id, id);
      name = uniqueName(ix, dir, name0, null, false);
    }
    ix.items[id] = { id, p: dir, n: name, t: 'f', s: size, m: Date.now(), c: n, k: CHUNK };
    shas.forEach((sha, i) => tx.tree.push({ path: chunkPath(id, i), mode: '100644', type: 'blob', sha }));
    return { name, id };
  });
  if (b.replaceId) purgeMedia([b.replaceId]);
  return json(res);
}
/** 输出文件内容（支持 Range / HEAD），所有“读取文件”的入口共用 */
/** 文件读取失败 → 带 requestId 的 JSON 错误（响应头发出之前就能报错，浏览器不会看到被中途掐断的流） */
function failResp(env, rq, err) {
  if (err && err.cancelled) { mstat.streamCancel++; }
  if (!(err instanceof HttpError)) {
    // 非预期异常（不是 HttpError）：保留真实的异常名和信息（以前统一显示为“读取文件失败”，无法定位），
    // 并按“可重试的暂时性故障”返回 503 + Retry-After，播放器 / Service Worker 会退避重试。
    const nm = String((err && err.name) || 'Error').slice(0, 40), msg = String((err && err.message) || err).slice(0, 120);
    console.error('[gitpan] preflight internal error rid=' + rq.id + ' ' + nm + ': ' + msg);
    bump('internal:' + nm);
    err = herr(503, '读取文件失败（' + nm + '）：' + msg, 'internal', { 'Retry-After': '1' });
  }
  mstat.preflightFail++;
  bump('preflight-' + (err.code || err.status));
  finishRq(env, rq, { status: err.status, err: err.code || err.message });
  return json({ error: err.message, code: err.code || '', rid: rq.id }, err.status, { ...(err.headers || {}), 'X-Gp-Req': rq.id, 'Cache-Control': 'no-store' });
}
async function serveFile(R, e0, dl) {
  const { request, env, ctx } = R;
  const rq = newRq(request, e0, dl ? 'download' : 'inline');
  mstat.reqTotal++;
  try {
    const e = await entryOf(env, e0, rq);
    const size = e.s;
    let start = 0, end = size - 1, status = 200;
    const rg = request.headers.get('Range');
    if (rg && size > 0) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(rg.trim());
      if (m && (m[1] || m[2])) {
        if (m[1] === '') start = Math.max(0, size - parseInt(m[2], 10));
        else {
          start = parseInt(m[1], 10);
          if (m[2]) end = Math.min(end, parseInt(m[2], 10));
        }
        if (start > end || start >= size) {
          finishRq(env, rq, { status: 416 });
          return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size, 'X-Gp-Req': rq.id } });
        }
        status = 206;
      }
    }
    const ctype = mimeOf(e.n, dl);
    // 内联播放的开放式 / 超大 Range（例如 bytes=0-）：只返回一段（合法的 206，浏览器会继续请求后面的部分）。
    // 这样即使请求绕过了 Service Worker（缩略图 <video>、SW 不可用），也不会触发“整文件长流”，失败的影响范围也只有这一段。
    if (status === 206 && !dl && /^(video|audio)\//.test(ctype) && end - start + 1 > MEDIA.MAX_RANGE) {
      end = start + MEDIA.OPEN_RANGE - 1;
      mstat.reqClamped++;
      rq.clamped = true;
    }
    const len = size ? end - start + 1 : 0;
    const h = {
      'Content-Type': ctype,
      'Content-Length': String(len),
      'Accept-Ranges': 'bytes',
      'Content-Disposition': (dl ? 'attachment' : 'inline') + "; filename*=UTF-8''" + rfc5987(e.n),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=3600',
      ETag: '"' + e.id + '-' + size + '"', // 文件 ID 对应的内容不可变，强校验器让 If-Range 正常工作
      'X-Gp-Req': rq.id,
    };
    if (status === 206) h['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
    if (/\.svg$/i.test(e.n)) h['Content-Security-Policy'] = 'sandbox';
    rq.status = status;
    if (len === 0 || request.method === 'HEAD') {
      finishRq(env, rq);
      return new Response(null, { status, headers: h });
    }
    let cacheFailed = false;
    if (status === 206 && len <= MEDIA.MAX_RANGE) try {
      // 小范围：块缓存（命中不访问 GitHub；缺失的块合并成一次上游 Range 请求）。全部块就绪后才发响应头。
      const tUp0 = Date.now();
      let plan = planRange(env, ctx, e, start, end, rq);
      mstat.reqCached++;
      rq.cache = plan.miss ? (plan.hit || plan.join ? 'partial' : 'miss') : 'hit';
      h['X-Gp-Cache'] = rq.cache;
      for (let at = 0; ; at++) {
        try { await readyAll(plan); break; } catch (err) {
          leaseRelease(plan.lease);
          // 响应头还没发出：上游瞬时失败（5xx / 限流 / 非预期异常）先在 Worker 内重新规划并重试一次，
          // 失败的块已从 flying 表摘掉，重新规划会发起新的上游请求；404 / 参数错误 / 等待超时不重试。
          const retriable = !(err instanceof HttpError) || ((err.status >= 500 || err.status === 429) && err.code !== 'ready-timeout');
          if (at >= 1 || !retriable) throw err;
          mstat.upRetry++; bump('preflight-retry');
          await sleep(150 + Math.random() * 250);
          plan = planRange(env, ctx, e, start, end, rq);
        }
      }
      // 本次请求向 GitHub 实际读取的字节数和等待时间（只统计由这个请求发起的上游读取，被合并 / 命中缓存的不算），播放器据此显示“上游下载速度”
      if (rq.recv > 0) h['X-Gp-Up'] = rq.recv + ';' + (Date.now() - tUp0);
      const { readable, writable } = new FixedLengthStream(len);
      ctx.waitUntil(writeRange(env, plan, writable, rq, len));
      return new Response(readable, { status, headers: h });
    } catch (err) {
      // 块缓存阶段的内部异常（跨请求 I/O、内存压力等）过去直接变成 503；现在改走直通流
      if (err instanceof HttpError && err.code !== 'ready-timeout') throw err;
      cacheFailed = true;
      bump('blockcache-fallback');
      delete h['X-Gp-Cache'];
    }
    if (cacheFailed) rq.err = '';
    // 图片原图：使用 Cloudflare 边缘缓存（文件 ID 对应的内容不可变；登录 / 分享校验在此之前已经完成）
    let edgeKey = null;
    if (status === 200 && !dl && /^image\//.test(ctype) && len <= CHUNK && typeof caches !== 'undefined' && caches.default) {
      edgeKey = 'https://gp-cache.invalid/full/' + e.id + '/' + size;
      const hit = await caches.default.match(edgeKey).catch(() => null);
      if (hit) {
        rq.cache = 'edge';
        finishRq(env, rq);
        return new Response(hit.body, { status, headers: { ...h, 'X-Gp-Cache': 'edge' } });
      }
    }
    // 整个文件 / 大范围（下载、ZIP 之外的普通下载）：流式转发。第一个上游响应在发出响应头之前打开并校验。
    mstat.reqStream++;
    rq.cache = 'stream';
    const branch = await getBranch(env);
    const k = e.k, i0 = Math.floor(start / k), cs = i0 * k, clen = Math.min(k, size - cs);
    const from = Math.max(start - cs, 0), to = Math.min(end - cs, clen - 1);
    const first = { i: i0, up: from === 0 && to === clen - 1
      ? { res: await fetchChunk(env, branch, e.id, i0, clen, rq), skip: 0 }
      : await openUpstream(env, branch, e.id, i0, from, to, clen, undefined, rq) };
    const { readable, writable } = new FixedLengthStream(len);
    ctx.waitUntil(pipeFile(env, e, start, end, writable, rq, first));
    if (edgeKey) {
      const [out, copy] = readable.tee();
      ctx.waitUntil(caches.default.put(edgeKey, new Response(copy, { headers: { 'Content-Type': ctype, 'Content-Length': String(len), 'Cache-Control': 'public, max-age=86400' } })).catch(() => {}));
      return new Response(out, { status, headers: h });
    }
    return new Response(readable, { status, headers: h });
  } catch (err) {
    return failResp(env, rq, err);
  }
}
async function apiFile(R) {
  const id = R.url.searchParams.get('id');
  if (!validId(id)) throw new HttpError(400, '参数错误');
  const find = async (cached) => {
    const head = cached ? await getHeadCached(R.env) : await getHead(R.env);
    return (await loadIndexRO(R.env, head)).items[id];
  };
  let e = await find(true);
  if (!e || e.t !== 'f') e = await find(false); // 缓存可能稍旧：回退到实时查询
  if (!e || e.t !== 'f') { // 回收站里的文件（仅登录用户）：回收站界面生成缩略图用
    const trash = await loadTrash(R.env, await getHeadCached(R.env));
    for (const en of Object.values(trash.entries)) if (en.items[id]) { e = en.items[id]; break; }
  }
  if (!e || e.t !== 'f') throw new HttpError(404, '文件不存在');
  return serveFile(R, e, R.url.searchParams.has('dl'));
}
function zipResponse(R, index, head, roots, name) {
  const cm = childMap(index);
  const list = [];
  const walk = (e, prefix) => {
    if (e.t === 'd') {
      list.push({ path: prefix + e.n, dir: true, m: e.m });
      (cm.get(e.id) || []).forEach((c) => walk(c, prefix + e.n + '/'));
    } else list.push({ path: prefix + e.n, e, m: e.m });
  };
  roots.forEach((r) => walk(r, ''));
  return new Response(genToStream(zipGen(R.env, head.branch, list)), {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': "attachment; filename*=UTF-8''" + rfc5987(name + '.zip'),
      'Cache-Control': 'no-store',
    },
  });
}
async function apiZip(R) {
  const ids = uniqIds((R.url.searchParams.get('ids') || '').split(',').filter(Boolean));
  const { index, head } = await snapshot(R.env);
  const roots = ids.map((id) => getItem(index, id));
  const name = roots.length === 1 ? roots[0].n : 'gitpan-' + new Date().toISOString().slice(0, 10);
  return zipResponse(R, index, head, roots, name);
}
/* ---------- Office 在线预览：生成带签名的临时公开链接 ---------- */
async function officeUrl(R, e) {
  const exp = Date.now() + OFFICE_MS;
  const sig = await hmac(R.env.PASSWORD, 'gitpan-office:' + e.id + ':' + exp);
  const ext = ((e.n.split('.').pop() || '').toLowerCase().replace(/[^a-z0-9]/g, '')) || 'docx';
  return R.url.origin + '/o/' + e.id + '.' + exp + '.' + sig + '/document.' + ext;
}
async function apiOfficeUrl(R) {
  const id = R.url.searchParams.get('id');
  if (!validId(id)) throw new HttpError(400, '参数错误');
  const { index } = await snapshot(R.env);
  const e = index.items[id];
  if (!e || e.t !== 'f') throw new HttpError(404, '文件不存在');
  return json({ url: await officeUrl(R, e) });
}
/** 公开路径 /o/<id>.<exp>.<sig>/document.ext —— 仅供 Microsoft Office 在线服务拉取文件 */
async function officeFile(R) {
  const seg = R.url.pathname.split('/');
  const [id, exp, sig] = (seg[2] || '').split('.');
  if (!validId(id) || !(+exp > Date.now()) || !sig || !safeEq(sig, await hmac(R.env.PASSWORD, 'gitpan-office:' + id + ':' + exp)))
    throw new HttpError(403, '链接无效或已过期');
  const { index } = await snapshot(R.env);
  const e = index.items[id];
  if (!e || e.t !== 'f') throw new HttpError(404, '文件不存在');
  return serveFile(R, e, false);
}
/* ---------- 分享（登录后管理） ---------- */
const RAND_CODE = 'abcdefghjkmnpqrstuvwxyz23456789';
async function apiShareCreate(R) {
  const b = await body(R);
  if (b.mode === 'direct') return apiDirectCreate(R, b);
  const ids = uniqIds(b.ids);
  const title = String(b.title == null ? '' : b.title).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60);
  const days = Number(b.days);
  if (![0, 1, 7, 30].includes(days)) throw new HttpError(400, '有效期无效');
  const code = String(b.code == null ? '' : b.code).trim();
  if (code && !/^[A-Za-z0-9]{4,16}$/.test(code)) throw new HttpError(400, '提取码须为 4–16 位字母或数字');
  const s = await mutate(R.env, '创建分享', async (tx) => {
    tx.skipIndex = true;
    const roots = ids.map((id) => getItem(tx.index, id));
    const shares = await tx.getShares();
    const now = Date.now();
    const id = newId();
    const item = {
      id,
      title: title || (roots.length === 1 ? roots[0].n : roots[0].n + ' 等 ' + roots.length + ' 项'),
      items: ids,
      code,
      created: now,
      exp: days ? now + days * 86400000 : 0,
    };
    shares.items[id] = item;
    tx.setShares(shares);
    return item;
  });
  return json({ id: s.id, title: s.title, code: s.code, exp: s.exp, created: s.created });
}
async function apiShareList(R) {
  const { head, index } = await snapshot(R.env);
  const shares = await loadShares(R.env, head);
  const now = Date.now();
  const items = Object.values(shares.items)
    .sort((a, b) => b.created - a.created)
    .map((s) => {
      const alive = s.items.map((id) => index.items[id]).filter(Boolean);
      const direct = s.type === 'direct';
      return {
        id: s.id, type: direct ? 'direct' : 'normal', title: s.title, code: s.code || '', created: s.created, exp: s.exp || 0,
        expired: !!(s.exp && s.exp < now), names: alive.slice(0, 3).map((x) => x.n), count: alive.length,
        token: direct ? s.id + s.key : undefined, size: direct && alive[0] ? alive[0].s : undefined, missing: direct ? !alive.length : undefined,
      };
    });
  return json({ items });
}
async function apiShareDelete(R) {
  const b = await body(R);
  const ids = uniqIds(b.ids);
  await mutate(R.env, '删除分享', async (tx) => {
    tx.skipIndex = true;
    const shares = await tx.getShares();
    for (const id of ids) delete shares.items[id];
    tx.setShares(shares);
  });
  return json({ ok: true });
}
/** 删除文件前检测：所选项目是否处于分享中（只读，不修改任何数据） */
async function apiShareCheck(R) {
  const b = await body(R);
  const ids = uniqIds(b.ids);
  const { head, index } = await snapshot(R.env);
  const shares = await loadShares(R.env, head);
  const hits = sharesHit(index, ids, shares).map((h) => ({ id: h.s.id, title: h.s.title, all: h.all }));
  return json({ hits });
}
/* ---------- 分享（公开访问） ---------- */
const inShare = (ix, s, id) => s.items.some((r) => isUnder(ix, id, r));
async function openShare(R, sid, need = true, cached = false) {
  if (!validId(sid)) throw new HttpError(404, '分享不存在或已被取消');
  const head = cached ? await getHeadCached(R.env) : await getHead(R.env);
  const [shares, index] = await Promise.all([loadShares(R.env, head), loadIndexRO(R.env, head)]);
  const s = shares.items[sid];
  if (!s || s.type === 'direct') throw new HttpError(404, '分享不存在或已被取消'); // 直链记录不能当普通分享打开
  if (s.exp && s.exp < Date.now()) throw new HttpError(410, '分享已过期');
  let ok = !s.code;
  if (!ok) {
    const [exp, sig] = getCookie(R.request, 'gp_s_' + sid).split('.');
    ok = +exp > Date.now() && !!sig && safeEq(sig, await hmac(R.env.PASSWORD, 'gitpan-share:' + sid + ':' + s.code + ':' + exp));
  }
  if (need && !ok) throw new HttpError(403, '需要提取码');
  return { s, index, head, ok };
}
async function sInfo(R) {
  const c = await openShare(R, R.url.searchParams.get('s'), false);
  return json({ title: c.s.title, created: c.s.created, exp: c.s.exp || 0, needCode: !!c.s.code, ok: c.ok });
}
async function sVerify(R) {
  const b = await body(R);
  const c = await openShare(R, b.s, false);
  const headers = {};
  if (c.s.code) {
    const good = safeEq(await hmac('gitpan-cmp', String(b.code || '').trim()), await hmac('gitpan-cmp', c.s.code));
    if (!good) {
      await sleep(700);
      throw new HttpError(403, '提取码错误');
    }
    const exp = Math.min(Date.now() + 7 * 86400000, c.s.exp || Infinity);
    const maxAge = Math.max(1, Math.floor((exp - Date.now()) / 1000));
    const token = exp + '.' + (await hmac(R.env.PASSWORD, 'gitpan-share:' + c.s.id + ':' + c.s.code + ':' + exp));
    headers['Set-Cookie'] = cookieStr(token, maxAge, R.url, 'gp_s_' + c.s.id);
  }
  return json({ ok: true }, 200, headers);
}
async function sList(R) {
  const c = await openShare(R, R.url.searchParams.get('s'));
  const dir = R.url.searchParams.get('dir') || ROOT;
  const ix = c.index, s = c.s;
  if (dir === ROOT)
    return json({ dir: { id: ROOT, name: '' }, path: [], items: s.items.map((id) => ix.items[id]).filter(Boolean).map(pub) });
  if (!validId(dir) || !ix.items[dir] || ix.items[dir].t !== 'd' || !inShare(ix, s, dir)) throw new HttpError(404, '文件夹不存在');
  let path = pathOf(ix, dir);
  const k = path.findIndex((p) => s.items.includes(p.id));
  if (k > 0) path = path.slice(k);
  return json({ dir: { id: dir, name: ix.items[dir].n }, path, items: children(ix, dir).map(pub) });
}
function shareFileOf(R, c) {
  const id = R.url.searchParams.get('id');
  if (!validId(id)) throw new HttpError(400, '参数错误');
  const e = c.index.items[id];
  if (!e || e.t !== 'f' || !inShare(c.index, c.s, id)) throw new HttpError(404, '文件不存在');
  return e;
}
async function sFile(R) {
  const sid = R.url.searchParams.get('s');
  let e;
  try {
    e = shareFileOf(R, await openShare(R, sid, true, true));
  } catch (err) {
    if (!(err instanceof HttpError) || err.status !== 404) throw err;
    e = shareFileOf(R, await openShare(R, sid, true, false)); // 缓存可能稍旧：回退到实时查询
  }
  return serveFile(R, e, R.url.searchParams.has('dl'));
}
async function sOffice(R) {
  const c = await openShare(R, R.url.searchParams.get('s'));
  return json({ url: await officeUrl(R, shareFileOf(R, c)) });
}
async function sZip(R) {
  const c = await openShare(R, R.url.searchParams.get('s'));
  const raw = (R.url.searchParams.get('ids') || '').split(',').filter(Boolean);
  let roots;
  if (raw.length) {
    roots = uniqIds(raw).map((id) => {
      const e = getItem(c.index, id);
      if (!inShare(c.index, c.s, id)) throw new HttpError(404, '项目不存在');
      return e;
    });
  } else roots = c.s.items.map((id) => c.index.items[id]).filter(Boolean);
  if (!roots.length) throw new HttpError(404, '分享内容已不存在');
  return zipResponse(R, c.index, c.head, roots, roots.length === 1 ? roots[0].n : c.s.title);
}
/* ---------- 站点配置 / Logo ---------- */
const SPLITS = [1, 2, 3, 5, 10];
const THUMB_MODES = ['both', 'cloud', 'local'];
/**
 * 站点配置（对外字段）：
 *   title   网站标题，只作用于浏览器标签页
 *   name    网盘名称，只作用于页面左上角 Logo 右侧（旧版本没有该字段时，沿用旧的网站标题）
 *   logo    网站图标版本号
 *   thumbs  是否显示缩略图（默认开启）
 *   split   同时下载不超过该数量的文件时分别下载、不打包（默认 3；1 表示关闭）
 */
const ACCENT_RE = /^#[0-9a-f]{6}(,#[0-9a-f]{6})?$/i;
const PLAY_MODES = ['loop', 'one', 'shuffle', 'off']; // 音乐播放模式：列表循环 / 单曲循环 / 列表随机 / 禁用切换
/** 自定义主题色名称：{ 颜色值: 名称 }，名称最长 12 个字符，最多 16 条 */
function cleanAccentNames(v, keep) {
  const out = {};
  if (!v || typeof v !== 'object') return out;
  for (const [k, n] of Object.entries(v)) {
    const name = Array.from(String(n == null ? '' : n).replace(/[\u0000-\u001f]/g, '').trim()).slice(0, 12).join('').trim();
    if (name && ACCENT_RE.test(k) && (!keep || keep.includes(k)) && Object.keys(out).length < 16) out[k] = name;
  }
  return out;
}
function siteCfg(cfg) {
  const title = cfg.title || 'Gitpan';
  return {
    title,
    name: cfg.name !== undefined ? cfg.name || 'Gitpan' : title,
    logo: cfg.logo || 0,
    thumbs: cfg.thumbs !== false,
    split: SPLITS.includes(cfg.split) ? cfg.split : 3,
    // 缩略图保存位置：both = 云盘 + 本地（默认）/ cloud = 只存云盘 / local = 只存本地。旧配置没有该字段时按默认值处理
    thumbMode: THUMB_MODES.includes(cfg.thumbMode) ? cfg.thumbMode : 'both',
    trashDays: TRASH_DAYS.includes(cfg.trashDays) ? cfg.trashDays : 30,
    upFiles: [1, 2, 3].includes(cfg.upFiles) ? cfg.upFiles : 2,
    upRetry: [0, 1, 2, 3, 4, 5].includes(cfg.upRetry) ? cfg.upRetry : 'auto',
    accent: ACCENT_RE.test(cfg.accent || '') ? cfg.accent : '#3b82f6',
    accents: Array.isArray(cfg.accents) ? cfg.accents.filter((c) => ACCENT_RE.test(c)).slice(0, 16) : [],
    accentNames: cleanAccentNames(cfg.accentNames),
    ball: ['on', 'mobile', 'off'].includes(cfg.ball) ? cfg.ball : 'on',
    playMode: PLAY_MODES.includes(cfg.playMode) ? cfg.playMode : 'loop',
    remember: cfg.remember !== false,
    upMode: UP_MODES.includes(cfg.upMode) ? cfg.upMode : 'auto',
    upBench: cleanBench(cfg.upBench),
  };
}
const UP_MODES = ['auto', 'rest', 'smart'];
/** 本部署环境的实测结果（由“测速”按钮写入），自动模式只依据它选择通道 */
function cleanBench(b) {
  if (!b || typeof b !== 'object') return null;
  const num = (v) => (Number.isFinite(+v) && +v >= 0 ? +v : 0);
  return { restLarge: num(b.restLarge), smartLarge: num(b.smartLarge), restSmall: num(b.restSmall), smartSmall: num(b.smartSmall), failed: num(b.failed), t: num(b.t) };
}
let pubCache = { t: 0, v: null };
async function publicInfo(request, env, missing) {
  const out = { version: VERSION, chunk: CHUNK, ...siteCfg({}), authed: false };
  if (missing.length) return json({ ...out, setup: missing });
  out.authed = await isAuthed(request, env);
  try {
    if (Date.now() - pubCache.t > 15000) {
      const cfg = await getConfig(env, await getHead(env));
      pubCache = { t: Date.now(), v: siteCfg(cfg) };
    }
    Object.assign(out, pubCache.v);
  } catch (e) {
    out.warn = e.message;
  }
  return json(out);
}
async function apiConfigGet(R) {
  const { head, index } = await snapshot(R.env);
  const cfg = await getConfig(R.env, head);
  let files = 0, folders = 0, bytes = 0;
  for (const x of Object.values(index.items)) {
    if (x.t === 'f') { files++; bytes += x.s; } else folders++;
  }
  return json({ ...siteCfg(cfg), repo: repoSlug(R.env), branch: head.branch, chunk: CHUNK, stats: { files, folders, bytes, by: await storageByType(R.env, head, index) } });
}
/** 部分更新：请求里带了哪些字段（title / name / thumbs / split）就只修改哪些字段 */
async function apiConfigPut(R) {
  const b = await body(R);
  const text = (v) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || 'Gitpan';
  if ('split' in b && !SPLITS.includes(Number(b.split))) throw new HttpError(400, '下载拆分数量无效');
  if ('thumbMode' in b && !THUMB_MODES.includes(b.thumbMode)) throw new HttpError(400, '缩略图保存位置无效');
  const out = await mutate(R.env, '更新站点设置', async (tx) => {
    const cfg = await getConfig(R.env, tx.head);
    if (b.reset) {
      // 恢复默认：只重置站点配置（标题 / 名称 / 缩略图 / 下载方式 / 缩略图保存位置），不动文件、分享、索引和 Token；
      // 网站图标默认保留，只有 resetLogo 为真时才移除
      for (const k of ['title', 'name', 'thumbs', 'split', 'thumbMode', 'trashDays', 'upFiles', 'upRetry', 'accent', 'accents', 'accentNames', 'ball', 'playMode', 'remember', 'upMode', 'upBench']) delete cfg[k];
      if (b.resetLogo && cfg.logo) { delete cfg.logo; delete cfg.logoType; tx.tree.push({ path: P_LOGO, mode: '100644', type: 'blob', sha: null }); }
      tx.skipIndex = true;
      tx.setConfig(cfg);
      return siteCfg(cfg);
    }
    const cur = siteCfg(cfg);
    cfg.title = 'title' in b ? text(b.title) : cur.title;
    cfg.name = 'name' in b ? text(b.name) : cur.name; // 首次保存时固定下来，之后与网站标题互不影响
    if ('thumbs' in b) cfg.thumbs = !!b.thumbs;
    if ('split' in b) cfg.split = Number(b.split);
    if ('thumbMode' in b) cfg.thumbMode = b.thumbMode;
    if ('trashDays' in b && TRASH_DAYS.includes(Number(b.trashDays))) cfg.trashDays = Number(b.trashDays);
    // 切换为“永久保留”时，把回收站里已有的项目一并改为永久保留（之后再改回按天保留，它们也不会突然被清理）
    if ('trashDays' in b && Number(b.trashDays) === -1) {
      const trash = await txTrash(R.env, tx);
      if (Object.values(trash.entries).some((e) => e.exp !== TRASH_NEVER)) {
        for (const e of Object.values(trash.entries)) e.exp = TRASH_NEVER;
        txSaveTrash(tx);
      }
    }
    if ('upFiles' in b && [1, 2, 3].includes(Number(b.upFiles))) cfg.upFiles = Number(b.upFiles);
    if ('upMode' in b && UP_MODES.includes(b.upMode)) cfg.upMode = b.upMode;
    if ('upBench' in b) cfg.upBench = cleanBench(b.upBench);
    if ('upRetry' in b) cfg.upRetry = b.upRetry === 'auto' ? 'auto' : Math.max(0, Math.min(5, Number(b.upRetry) || 0));
    if ('accent' in b && ACCENT_RE.test(b.accent)) cfg.accent = b.accent;
    if ('accents' in b && Array.isArray(b.accents)) cfg.accents = b.accents.filter((c) => ACCENT_RE.test(c)).slice(0, 16);
    if ('accentNames' in b) cfg.accentNames = cleanAccentNames(b.accentNames);
    if (cfg.accentNames) cfg.accentNames = cleanAccentNames(cfg.accentNames, siteCfg(cfg).accents); // 移除的主题色不保留名称
    if ('ball' in b && ['on', 'mobile', 'off'].includes(b.ball)) cfg.ball = b.ball;
    if ('playMode' in b && PLAY_MODES.includes(b.playMode)) cfg.playMode = b.playMode;
    if ('remember' in b) cfg.remember = !!b.remember;
    cfg.schema = 2; // 配置结构版本（0.1.6b）：旧配置缺少的字段按默认值处理，这里只做标记
    tx.skipIndex = true;
    tx.setConfig(cfg);
    return siteCfg(cfg);
  });
  pubCache.t = 0;
  return json(out);
}
function toB64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
async function apiLogoPut(R) {
  const buf = new Uint8Array(await R.request.arrayBuffer());
  const type = (R.request.headers.get('content-type') || '').split(';')[0];
  if (!/^image\//.test(type)) throw new HttpError(400, '请上传图片文件');
  if (!buf.length || buf.length > 2 * 1024 * 1024) throw new HttpError(413, '网站图标不能超过 2MB');
  const blob = await ghJson(R.env, 'POST', '/git/blobs', { content: toB64(buf), encoding: 'base64' });
  const v = Date.now();
  await mutate(R.env, '更新网站图标', async (tx) => {
    const cfg = await getConfig(R.env, tx.head);
    cfg.logo = v;
    cfg.logoType = type;
    tx.tree.push({ path: P_LOGO, mode: '100644', type: 'blob', sha: blob.sha });
    tx.setConfig(cfg);
  });
  pubCache.t = 0;
  return json({ logo: v });
}
async function apiLogoDelete(R) {
  await mutate(R.env, '移除网站图标', async (tx) => {
    const cfg = await getConfig(R.env, tx.head);
    if (!cfg.logo) return;
    delete cfg.logo;
    delete cfg.logoType;
    tx.tree.push({ path: P_LOGO, mode: '100644', type: 'blob', sha: null });
    tx.setConfig(cfg);
  });
  pubCache.t = 0;
  return json({ logo: 0 });
}
async function getLogo(env) {
  const head = await getHead(env);
  const cfg = await getConfig(env, head);
  if (!cfg.logo) throw new HttpError(404, '未设置网站图标');
  const res = await fetchFileAt(env, head, P_LOGO);
  if (!res) throw new HttpError(404, '网站图标文件不存在');
  return new Response(res.body, {
    headers: {
      'Content-Type': cfg.logoType || 'image/png',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Content-Security-Policy': 'sandbox',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/* ============================================================================
 * 路由
 * ========================================================================== */
const ROUTES = {
  'PUT upload/pack': apiUploadPack,
  'POST upload/finish-batch': apiFinishBatch,
  'POST transport/probe': apiTransportProbe,
  'POST transport/cleanup': apiTransportCleanup,
  'GET tree': apiTree,
  'GET list': apiList,
  'GET search': apiSearch,
  'POST mkdir': apiMkdir,
  'POST rename': apiRename,
  'POST move': apiMove,
  'POST copy': apiCopy,
  'POST delete': apiDelete,
  'POST upload/dirs': apiDirs,
  'PUT upload/blob': apiBlob,
  'POST upload/finish': apiFinish,
  'GET file': apiFile,
  'GET media-stats': apiMediaStats,
  'HEAD file': apiFile,
  'GET zip': apiZip,
  'GET office-url': apiOfficeUrl,
  'POST share/create': apiShareCreate,
  'GET share/list': apiShareList,
  'POST share/delete': apiShareDelete,
  'POST share/check': apiShareCheck,
  'GET config': apiConfigGet,
  'PUT config': apiConfigPut,
  'PUT logo': apiLogoPut,
  'DELETE logo': apiLogoDelete,
};
/** 无需登录、凭分享链接（及提取码）访问的接口 */
const SHARE_ROUTES = {
  'GET s/info': sInfo,
  'POST s/verify': sVerify,
  'GET s/list': sList,
  'GET s/file': sFile,
  'HEAD s/file': sFile,
  'GET s/zip': sZip,
  'GET s/office': sOffice,
};
function missingEnv(env) {
  const miss = [];
  if (!env.PASSWORD) miss.push('PASSWORD');
  if (!env.TOKEN) miss.push('TOKEN');
  if (!env.REPO) miss.push('REPO');
  if (!env.NAME && !String(env.REPO || '').includes('/')) miss.push('NAME');
  return miss;
}
async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const method = request.method;
  if (url.pathname === '/dav' || url.pathname.startsWith('/dav/')) return handleDav(request, env, ctx, url);
  // Windows / Finder 会在根路径探测 WebDAV 能力
  if (method === 'OPTIONS' && !url.pathname.startsWith('/api/')) return handleDav(request, env, ctx, url);
  if (method === 'PROPFIND') return new Response('WebDAV 地址是 /dav/', { status: 405, headers: { Allow: 'GET, HEAD, OPTIONS' } });
  if (!url.pathname.startsWith('/api/')) {
    if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
    if (method !== 'GET' && method !== 'HEAD') return json({ error: '不支持的请求方式' }, 405);
    if (url.pathname === '/gp-player.js') {
      return new Response(PLAYER_JS, {
        headers: {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=300', // 版本更新后最多 5 分钟生效
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    if (url.pathname === '/gp-stream.js') { // MKV / MPEG-TS 播放扩展，打开这类视频时按需加载
      return new Response(STREAM_JS, {
        headers: {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=300',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    if (url.pathname === '/gp-lint.js') { // 编辑器用的 JavaScript 语法解析器（acorn），首次编辑时按需加载
      return new Response(LINT_JS, {
        headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' },
      });
    }
    const asset = gpAsset(url.pathname);
    if (asset) return asset;
    if (url.pathname === '/gp-sw.js') {
      return new Response(SW_JS, {
        headers: {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-cache',
          'Service-Worker-Allowed': '/',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
    if (url.pathname.startsWith('/d/')) {
      if (missingEnv(env).length) throw new HttpError(500, '缺少环境变量');
      return directDownload({ request, env, ctx, url });
    }
    if (url.pathname.startsWith('/o/')) {
      if (missingEnv(env).length) throw new HttpError(500, '缺少环境变量');
      return officeFile({ request, env, ctx, url });
    }
    return page(); // 单页应用：任何前端路径都返回页面，不会出现 404
  }
  const route = url.pathname.slice(5).replace(/\/$/, '');
  const missing = missingEnv(env);
  if (route === 'public') return publicInfo(request, env, missing);
  if (missing.length) throw new HttpError(500, '缺少环境变量：' + missing.join('、'));
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repoSlug(env)))
    throw new HttpError(500, '环境变量 NAME / REPO 格式不正确：NAME 填用户名，REPO 只填仓库名');
  if (route === 'login' && method === 'POST') return login(request, env, url);
  if (route === 'logout') return json({ ok: true }, 200, { 'Set-Cookie': cookieStr('', 0, url) });
  if (route === 'logo' && method === 'GET') return getLogo(env);
  if (route.startsWith('s/')) {
    const sf = SHARE_ROUTES[method + ' ' + route];
    if (!sf) throw new HttpError(404, '接口不存在：' + method + ' /api/' + route);
    return sf({ request, env, ctx, url });
  }
  if (!(await isAuthed(request, env))) throw new HttpError(401, '未登录或登录已过期');
  const fn = ROUTES[method + ' ' + route];
  if (!fn) throw new HttpError(404, '接口不存在：' + method + ' /api/' + route);
  return fn({ request, env, ctx, url });
}
/** 2.1.0：上传 / 压缩包 Web Worker 及其依赖（内嵌在 worker.js 中，按需加载） */
function gpAsset(path) {
  const js = { '/gp-upload-worker.js': UPLOAD_WORKER_JS, '/gp-archive-worker.js': ARCHIVE_WORKER_JS, '/gp-7z.js': SEVENZ_JS, '/gp-fflate.js': FFLATE_JS }[path];
  if (js) return new Response(js, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' } });
  if (path !== '/gp-7z.wasm') return null;
  const gz = Uint8Array.from(atob(SEVENZ_WASM_GZ), (c) => c.charCodeAt(0));
  return new Response(new Response(gz).body.pipeThrough(new DecompressionStream('gzip')), { headers: { 'Content-Type': 'application/wasm', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' } });
}
function page() {
  return new Response(PAGE, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; media-src 'self' blob: https:; frame-src 'self' blob: https://*.officeapps.live.com https://*.live.com; connect-src 'self' blob:; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}
export default {
  // Cron Trigger（见 wrangler.toml）：每天清理回收站中过期的项目
  async scheduled(event, env, ctx) {
    if (!missingEnv(env).length) ctx.waitUntil(purgeExpired(env).then(() => purgeTmpRefs(env)));
  },
  async fetch(request, env, ctx) {
    try {
      return await handle(request, env, ctx);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status, e.headers || {});
      console.error(e);
      return json({ error: (e && e.message) || '服务器内部错误' }, 500);
    }
  },
};

