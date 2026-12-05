/*!
 * Gitpan 0.1.1(b1)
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
const VERSION = '0.1.1(b1)';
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
  fetch(repoUrl(env, p), {
    method,
    headers: ghHeaders(env, body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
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
 * 文件流式读取 / ZIP
 * ========================================================================== */
async function fetchChunk(env, branch, id, i) {
  for (let a = 0; a < 3; a++) {
    const res = await fetch(repoUrl(env, '/contents/' + chunkPath(id, i) + '?ref=' + encodeURIComponent(branch)), {
      headers: ghHeaders(env, { Accept: 'application/vnd.github.raw+json' }),
    });
    if (res.ok) return res;
    if (res.status >= 500 || res.status === 429 || res.status === 404) {
      await res.body?.cancel();
      await sleep(500 * (a + 1)); // 404 也重试：刚提交的内容可能尚未同步到读取节点
      if (res.status === 404 && a === 2) throw new HttpError(404, '文件分片不存在或尚未同步，请稍后重试');
      continue;
    }
    throw ghError(res, await res.json().catch(() => ({})));
  }
  throw new HttpError(502, '读取分片失败');
}
/** 读取分片 i 中 [from, to]（含）范围的数据 */
async function* chunkParts(env, branch, e, i, from, to) {
  const res = await fetchChunk(env, branch, e.id, i);
  const reader = res.body.getReader();
  let pos = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const vs = pos, ve = pos + value.length;
      pos = ve;
      if (ve <= from) continue;
      if (vs > to) break;
      const a = Math.max(from - vs, 0), b = Math.min(to + 1 - vs, value.length);
      yield a === 0 && b === value.length ? value : value.subarray(a, b);
      if (ve > to) break;
    }
  } finally {
    try { await reader.cancel(); } catch (_) {}
  }
}
/** 把文件 [start,end] 字节顺序写入 writable。完整分片直接原生管道转发，几乎不占 CPU。 */
async function pipeFile(env, e, start, end, writable) {
  try {
    const branch = await getBranch(env);
    const k = e.k;
    for (let i = Math.floor(start / k); i <= Math.floor(end / k); i++) {
      const cs = i * k, len = Math.min(k, e.s - cs);
      const from = Math.max(start - cs, 0), to = Math.min(end - cs, len - 1);
      if (from === 0 && to === len - 1) {
        const res = await fetchChunk(env, branch, e.id, i);
        await res.body.pipeTo(writable, { preventClose: true });
      } else {
        const w = writable.getWriter();
        try {
          for await (const part of chunkParts(env, branch, e, i, from, to)) await w.write(part);
        } finally { w.releaseLock(); }
      }
    }
    await writable.close();
  } catch (err) {
    try { await writable.abort(err); } catch (_) {}
  }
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
  await mutate(R.env, '移动 ' + ids.length + ' 个项目', (tx) => {
    const ix = tx.index;
    assertDir(ix, to);
    for (const id of ids) {
      const it = getItem(ix, id);
      if (it.p === to) continue;
      if (it.t === 'd' && (to === it.id || isUnder(ix, to, it.id))) throw new HttpError(400, '不能将文件夹移动到其自身或子文件夹中');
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
    roots.forEach((r) => copyItem(r, to));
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
    // 先同步清理分享记录（与文件删除在同一次提交内完成）
    const shares = await tx.getShares();
    const hits = sharesHit(ix, ids, shares);
    for (const h of hits) {
      if (h.all) delete shares.items[h.s.id]; // 所有内容都被删除：整条分享删除
      else h.s.items = h.remain; // 只删除了其中一部分：仅移除被删除的部分
    }
    if (hits.length) tx.setShares(shares);
    const cm = childMap(ix);
    const kill = (id) => {
      const e = ix.items[id];
      if (!e) return;
      if (e.t === 'f') for (let i = 0; i < e.c; i++) tx.tree.push({ path: chunkPath(e.id, i), mode: '100644', type: 'blob', sha: null });
      else (cm.get(id) || []).forEach((c) => kill(c.id));
      delete ix.items[id];
    };
    ids.forEach(kill);
    return { shares: hits.length };
  });
  return json({ ok: true, shares: info.shares });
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
  const res = await mutate(R.env, '上传 ' + name0, (tx) => {
    const ix = tx.index;
    if (ix.items[id]) return { name: ix.items[id].n }; // 幂等：重复提交
    assertDir(ix, parent);
    const name = uniqueName(ix, parent, name0, null, false);
    ix.items[id] = { id, p: parent, n: name, t: 'f', s: size, m: Date.now(), c: n, k: CHUNK };
    shas.forEach((sha, i) => tx.tree.push({ path: chunkPath(id, i), mode: '100644', type: 'blob', sha }));
    return { name };
  });
  return json(res);
}
/** 输出文件内容（支持 Range / HEAD），所有“读取文件”的入口共用 */
async function serveFile(R, e, dl) {
  const { request, env, ctx } = R;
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
      if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
      status = 206;
    }
  }
  const len = size ? end - start + 1 : 0;
  const h = {
    'Content-Type': mimeOf(e.n, dl),
    'Content-Length': String(len),
    'Accept-Ranges': 'bytes',
    'Content-Disposition': (dl ? 'attachment' : 'inline') + "; filename*=UTF-8''" + rfc5987(e.n),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=3600',
  };
  if (status === 206) h['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
  if (/\.svg$/i.test(e.n)) h['Content-Security-Policy'] = 'sandbox';
  if (len === 0 || request.method === 'HEAD') return new Response(null, { status, headers: h });
  const { readable, writable } = new FixedLengthStream(len);
  ctx.waitUntil(pipeFile(env, e, start, end, writable));
  return new Response(readable, { status, headers: h });
}
async function apiFile(R) {
  const id = R.url.searchParams.get('id');
  if (!validId(id)) throw new HttpError(400, '参数错误');
  const find = async (cached) => {
    const head = cached ? await getHeadCached(R.env) : await getHead(R.env);
    return (await loadIndex(R.env, head)).items[id];
  };
  let e = await find(true);
  if (!e || e.t !== 'f') e = await find(false); // 缓存可能稍旧：回退到实时查询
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
      return {
        id: s.id, title: s.title, code: s.code || '', created: s.created, exp: s.exp || 0,
        expired: !!(s.exp && s.exp < now), names: alive.slice(0, 3).map((x) => x.n), count: alive.length,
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
  const [shares, index] = await Promise.all([loadShares(R.env, head), loadIndex(R.env, head)]);
  const s = shares.items[sid];
  if (!s) throw new HttpError(404, '分享不存在或已被取消');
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
/**
 * 站点配置（对外字段）：
 *   title   网站标题，只作用于浏览器标签页
 *   name    网盘名称，只作用于页面左上角 Logo 右侧（旧版本没有该字段时，沿用旧的网站标题）
 *   logo    网站图标版本号
 *   thumbs  是否显示缩略图（默认开启）
 *   split   同时下载不超过该数量的文件时分别下载、不打包（默认 3；1 表示关闭）
 */
function siteCfg(cfg) {
  const title = cfg.title || 'Gitpan';
  return {
    title,
    name: cfg.name !== undefined ? cfg.name || 'Gitpan' : title,
    logo: cfg.logo || 0,
    thumbs: cfg.thumbs !== false,
    split: SPLITS.includes(cfg.split) ? cfg.split : 3,
  };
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
  return json({ ...siteCfg(cfg), repo: repoSlug(R.env), branch: head.branch, chunk: CHUNK, stats: { files, folders, bytes } });
}
/** 部分更新：请求里带了哪些字段（title / name / thumbs / split）就只修改哪些字段 */
async function apiConfigPut(R) {
  const b = await body(R);
  const text = (v) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 60) || 'Gitpan';
  if ('split' in b && !SPLITS.includes(Number(b.split))) throw new HttpError(400, '下载拆分数量无效');
  const out = await mutate(R.env, '更新站点设置', async (tx) => {
    const cfg = await getConfig(R.env, tx.head);
    const cur = siteCfg(cfg);
    cfg.title = 'title' in b ? text(b.title) : cur.title;
    cfg.name = 'name' in b ? text(b.name) : cur.name; // 首次保存时固定下来，之后与网站标题互不影响
    if ('thumbs' in b) cfg.thumbs = !!b.thumbs;
    if ('split' in b) cfg.split = Number(b.split);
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
  if (!url.pathname.startsWith('/api/')) {
    if (url.pathname === '/favicon.ico') return new Response(null, { status: 204 });
    if (method !== 'GET' && method !== 'HEAD') return json({ error: '不支持的请求方式' }, 405);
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
function page() {
  return new Response(PAGE, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; media-src 'self' blob:; frame-src 'self' https://*.officeapps.live.com https://*.live.com; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}
export default {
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

const SW_JS = String.raw`/* Gitpan 媒体加速（Service Worker）
 * 拦截 <video> / <audio> 发起的 Range 请求，把它们拆成 4MB 的分段并多线程并发下载，
 * 已下载的分段缓存在内存（LRU，最多约 96MB），向播放器按顺序流式返回，从而减少卡顿、加快起播与拖动进度。 */
var SEG = 4 * 1024 * 1024;
var MAXC = 96 * 1024 * 1024;
var cache = new Map(); // 分段键 -> { p: Promise<Uint8Array>, size }
var cbytes = 0;
var metas = new Map(); // 文件键 -> { total, type }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function noop() {}

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var d = req.destination;
  if (d !== 'video' && d !== 'audio') return;
  var u = new URL(req.url);
  if (u.origin !== self.location.origin) return;
  if (u.pathname !== '/api/file' && u.pathname !== '/api/s/file') return;
  if (u.searchParams.has('dl') || !u.searchParams.has('mt')) return;
  var rg = req.headers.get('Range');
  if (!rg) return;
  var m = /^bytes=(\d*)-(\d*)$/.exec(rg.trim());
  if (!m || (m[1] === '' && m[2] === '')) return;
  e.respondWith(handle(u, m, rg).catch(function () { return fetch(req); }));
});

async function handle(u, m, rg) {
  var threads = Math.max(1, Math.min(8, parseInt(u.searchParams.get('mt'), 10) || 4));
  var clean = new URL(u.href);
  clean.searchParams.delete('mt');
  var url = clean.pathname + clean.search;
  var key = url;
  var meta = metas.get(key);
  if (!meta) {
    // 第一次访问该文件：先下载起始位置所在的分段，顺便从 Content-Range 得到文件总大小
    var idx0 = m[1] === '' ? 0 : Math.floor(parseInt(m[1], 10) / SEG);
    await seg(key, url, idx0);
    meta = metas.get(key);
    if (!meta) return fetch(url, { headers: { Range: rg }, credentials: 'same-origin' });
  }
  var total = meta.total, start, end;
  if (m[1] === '') {
    start = Math.max(0, total - parseInt(m[2], 10));
    end = total - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] ? Math.min(parseInt(m[2], 10), total - 1) : total - 1;
  }
  if (start >= total || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + total } });
  var first = Math.floor(start / SEG), last = Math.floor(end / SEG);
  var nextFetch = first, nextEmit = first, pend = {};
  function pump() {
    // 保持最多 threads 个分段同时处于“下载中 / 等待输出”状态
    while (nextFetch <= last && nextFetch - nextEmit < threads) {
      var p = seg(key, url, nextFetch);
      p.catch(noop);
      pend[nextFetch] = p;
      nextFetch++;
    }
  }
  var stream = new ReadableStream({
    start: function () { pump(); },
    pull: async function (c) {
      if (nextEmit > last) { c.close(); return; }
      pump();
      var i = nextEmit, buf;
      try { buf = await pend[i]; } catch (err) { c.error(err); return; }
      delete pend[i];
      nextEmit++;
      var s = i * SEG, from = Math.max(start - s, 0), to = Math.min(end - s + 1, buf.length);
      c.enqueue(buf.slice(from, to));
      pump();
      if (nextEmit > last) c.close();
    },
    cancel: function () { pend = {}; nextFetch = last + 1; },
  });
  return new Response(stream, {
    status: 206,
    headers: {
      'Content-Type': meta.type,
      'Content-Length': String(end - start + 1),
      'Content-Range': 'bytes ' + start + '-' + end + '/' + total,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=0',
    },
  });
}

function seg(key, url, idx) {
  var ck = key + '#' + idx;
  var hit = cache.get(ck);
  if (hit) { cache.delete(ck); cache.set(ck, hit); return hit.p; }
  var ent = { p: null, size: 0 };
  ent.p = load(key, url, idx).then(function (buf) {
    ent.size = buf.length;
    cbytes += buf.length;
    trim();
    return buf;
  }, function (err) {
    if (cache.get(ck) === ent) cache.delete(ck);
    throw err;
  });
  cache.set(ck, ent);
  return ent.p;
}
function trim() {
  if (cbytes <= MAXC) return;
  var keys = Array.from(cache.keys());
  for (var i = 0; i < keys.length && cbytes > MAXC; i++) {
    var v = cache.get(keys[i]);
    if (v && v.size) { cache.delete(keys[i]); cbytes -= v.size; }
  }
}
async function load(key, url, idx) {
  var a = idx * SEG, b = a + SEG - 1, lastErr;
  for (var t = 0; t < 3; t++) {
    try {
      var r = await fetch(url, { headers: { Range: 'bytes=' + a + '-' + b }, credentials: 'same-origin' });
      if (r.status !== 206) { var er = new Error('HTTP ' + r.status); er.status = r.status; throw er; }
      var cr = /\/(\d+)\s*$/.exec(r.headers.get('Content-Range') || '');
      var total = cr ? parseInt(cr[1], 10) : 0;
      if (total) {
        if (metas.size > 100) metas.delete(metas.keys().next().value);
        metas.set(key, { total: total, type: r.headers.get('Content-Type') || 'application/octet-stream' });
      }
      var buf = new Uint8Array(await r.arrayBuffer());
      if (total && buf.length !== Math.min(SEG, total - a)) throw new Error('分段长度不符');
      return buf;
    } catch (err) {
      lastErr = err;
      if (err.status && err.status < 500 && err.status !== 429 && err.status !== 404) break;
      await sleep(400 * (t + 1));
    }
  }
  throw lastErr;
}
`;

/* ============================================================================
 * 前端页面（单页应用，内嵌于 Worker）
 * 注意：下面是 String.raw 模板字符串，前端代码中不要出现反引号和 ${ 。
 * ========================================================================== */
const PAGE = String.raw`<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#f2f4f8">
<meta name="robots" content="noindex,nofollow">
<title>Gitpan</title>
<link id="favicon" rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Ccircle cx='16' cy='16' r='16' fill='%233b82f6'/%3E%3Cpath d='M12 9v11M20 12a8 8 0 0 1-8 8' stroke='white' stroke-width='2.4' fill='none' stroke-linecap='round'/%3E%3Ccircle cx='20' cy='11' r='2.6' fill='white'/%3E%3Ccircle cx='12' cy='21' r='2.6' fill='white'/%3E%3C/svg%3E">
<style>
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
:root{--bg:#f2f4f8;--card:#fff;--card2:#f7f9fc;--text:#1b2230;--sub:#7a8394;--line:#e8ecf2;--hover:#f5f7fb;--acc:#3b82f6;--acc2:#6366f1;--tint:rgba(59,130,246,.09);--danger:#ef4444;--ok:#10b981;--warn:#f59e0b;--shadow:0 1px 2px rgba(20,30,60,.04),0 10px 30px rgba(20,30,60,.07);--shadow2:0 18px 50px rgba(20,30,60,.22);--ease:cubic-bezier(.22,.9,.3,1);color-scheme:light}
:root[data-theme=dark]{--bg:#0e1117;--card:#161a22;--card2:#1b2029;--text:#e7eaf0;--sub:#8a93a5;--line:#252b37;--hover:#1b2029;--acc:#5b9bff;--tint:rgba(91,155,255,.14);--shadow:0 1px 2px rgba(0,0,0,.3),0 10px 30px rgba(0,0,0,.35);--shadow2:0 18px 50px rgba(0,0,0,.6);color-scheme:dark}
html{-webkit-text-size-adjust:100%}
body{font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",Roboto,sans-serif;background:var(--bg);color:var(--text);transition:background .3s,color .3s;overflow-x:hidden}
button,input,select{font:inherit;color:inherit}
button{cursor:pointer;border:0;background:none}
:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.ic{display:inline-flex;width:20px;height:20px;flex:none}.ic svg{width:100%;height:100%}
/* 进度条 / 加载 */
#topbar{position:fixed;top:0;left:0;height:3px;width:0;background:linear-gradient(90deg,var(--acc),var(--acc2));z-index:300;opacity:0;transition:width .5s var(--ease),opacity .3s}
.spin{width:22px;height:22px;border:2.5px solid var(--line);border-top-color:var(--acc);border-radius:50%;animation:rot .7s linear infinite;flex:none}
@keyframes rot{to{transform:rotate(360deg)}}
/* 版本号 */
#version{position:fixed;right:max(14px,env(safe-area-inset-right));bottom:max(8px,env(safe-area-inset-bottom));font-size:12px;color:#9aa1ae;z-index:500;pointer-events:none;user-select:none;letter-spacing:.2px}
/* 登录 */
.login{min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;animation:fade .5s var(--ease) both}
.lcard{width:min(380px,100%);background:var(--card);border-radius:22px;box-shadow:var(--shadow);padding:36px 30px 30px;text-align:center;transition:transform .4s var(--ease),opacity .4s}
.lcard.out{opacity:0;transform:translateY(-10px) scale(.97)}
.lcard .logo{width:76px;height:76px;margin:0 auto 14px}
.lcard h1{font-size:22px;font-weight:700;margin-bottom:4px;word-break:break-word}
.lsub{color:var(--sub);margin-bottom:22px}
.inp{width:100%;height:44px;border:1.5px solid var(--line);background:var(--card2);border-radius:12px;padding:0 14px;outline:0;transition:border-color .2s,box-shadow .2s,background .2s}
.inp:focus{border-color:var(--acc);box-shadow:0 0 0 4px var(--tint);background:var(--card)}
.lerr{color:var(--danger);min-height:20px;margin-top:10px;font-size:13px}
.shake{animation:shake .4s}
@keyframes shake{20%,60%{transform:translateX(-7px)}40%,80%{transform:translateX(7px)}}
.btn{height:40px;padding:0 20px;border-radius:11px;background:var(--card2);border:1px solid var(--line);font-weight:500;transition:transform .15s,background .2s,box-shadow .2s,opacity .2s;display:inline-flex;align-items:center;justify-content:center;gap:8px;white-space:nowrap;flex:none}
.btn:hover{background:var(--hover)}.btn:active{transform:scale(.97)}
.btn.pri{background:var(--acc);border-color:var(--acc);color:#fff}.btn.pri:hover{filter:brightness(1.07)}
.btn.danger{background:var(--danger);border-color:var(--danger);color:#fff}
.btn.block{width:100%;height:44px;margin-top:14px}
.btn[disabled]{opacity:.55;pointer-events:none}
.setup{max-width:460px;margin:20vh auto;padding:0 20px;text-align:left}
.setup code{background:var(--card2);border:1px solid var(--line);padding:1px 7px;border-radius:6px}
/* 圆形 Logo */
.logo{border-radius:50%;overflow:hidden;flex:none;background:linear-gradient(135deg,var(--acc),var(--acc2));display:flex;align-items:center;justify-content:center;color:#fff;box-shadow:0 0 0 2px var(--card),0 0 0 3.5px var(--line)}
.logo img{width:100%;height:100%;object-fit:cover;display:block}
.logo .ic{width:56%;height:56%}
/* 头部 */
#main{min-height:100vh;display:flex;flex-direction:column;animation:fade .45s var(--ease) both}
@keyframes fade{from{opacity:0}to{opacity:1}}
.hdr{position:sticky;top:0;z-index:40;background:color-mix(in srgb,var(--bg) 82%,transparent);backdrop-filter:saturate(1.6) blur(14px);-webkit-backdrop-filter:saturate(1.6) blur(14px);padding-top:env(safe-area-inset-top)}
.hin{max-width:1100px;margin:0 auto;height:64px;padding:0 16px;display:flex;align-items:center;justify-content:space-between;gap:12px}
.brand{display:flex;align-items:center;gap:12px;cursor:pointer;min-width:0}
.brand .logo{width:40px;height:40px}
.bt{font-size:19px;font-weight:700;letter-spacing:.2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hr{display:flex;align-items:center;gap:6px}
.ib{width:38px;height:38px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;color:var(--sub);transition:background .2s,color .2s,transform .2s;flex:none}
.ib:hover{background:var(--tint);color:var(--acc)}.ib:active{transform:scale(.9)}
.ib.danger:hover{background:rgba(239,68,68,.12);color:var(--danger)}
.ib.sm{width:30px;height:30px}.ib.sm .ic{width:17px;height:17px}
.sbox{display:flex;align-items:center;background:var(--card);border:1px solid var(--line);border-radius:22px;padding-left:2px;transition:border-color .2s,box-shadow .2s}
.sbox:focus-within{border-color:var(--acc);box-shadow:0 0 0 4px var(--tint)}
.sbox input{border:0;background:none;outline:0;height:36px;width:210px;padding-right:14px;transition:width .3s var(--ease),padding .3s,opacity .3s}
.sbox .ib{width:34px;height:34px}
/* 主体 */
.wrap{max-width:1100px;width:100%;margin:0 auto;padding:4px 16px 0;flex:1}
.crumb{display:flex;align-items:center;gap:2px;overflow-x:auto;white-space:nowrap;padding:8px 2px 14px;scrollbar-width:none}
.crumb::-webkit-scrollbar{display:none}
.crumb a{padding:4px 10px;border-radius:9px;color:var(--sub);cursor:pointer;display:inline-flex;align-items:center;gap:6px;transition:background .2s,color .2s;animation:crumbIn .35s var(--ease) both}
.crumb a:hover{background:var(--tint);color:var(--acc)}
.crumb a.cur{color:var(--text);font-weight:600;cursor:default}.crumb a.cur:hover{background:none;color:var(--text)}
.crumb .sep{color:var(--line);display:inline-flex}.crumb .sep .ic{width:16px;height:16px;color:var(--sub);opacity:.5}
@keyframes crumbIn{from{opacity:0;transform:translateX(-6px)}to{opacity:1;transform:none}}
.card{background:var(--card);border-radius:16px;box-shadow:var(--shadow);position:relative}
.rows{border-radius:0 0 16px 16px;overflow:hidden}
.tb{display:flex;align-items:center;justify-content:space-between;padding:14px 20px 10px;gap:10px;position:relative;z-index:5}
.cnt{font-weight:600;font-size:15px}.cnt small{color:var(--sub);font-weight:400;margin-left:8px;font-size:13px}
.sortb{display:inline-flex;align-items:center;gap:4px;color:var(--sub);padding:5px 10px;border-radius:9px;font-size:13px;transition:background .2s,color .2s}
.sortb:hover,.sortw.open .sortb{background:var(--tint);color:var(--acc)}
.sortb .ic{width:14px;height:14px;transition:transform .25s var(--ease)}.sortw.open .sortb .ic{transform:rotate(180deg)}
.sortw{position:relative}
.smenu{position:absolute;right:0;top:calc(100% + 6px);min-width:176px;background:var(--card);border:1px solid var(--line);border-radius:12px;box-shadow:var(--shadow2);padding:6px;z-index:35;opacity:0;visibility:hidden;transform:translateY(-6px) scale(.97);transform-origin:top right;transition:opacity .18s,transform .22s var(--ease),visibility 0s .22s}
.sortw.open .smenu{opacity:1;visibility:visible;transform:none;transition:opacity .18s,transform .22s var(--ease)}
.smi{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;padding:8px 10px;border-radius:8px;font-size:13.5px;text-align:left;color:var(--text);transition:background .15s,color .15s}
.smi:hover{background:var(--tint)}.smi.on{color:var(--acc);font-weight:600}.smi .ic{width:16px;height:16px}
.hd,.row{display:grid;grid-template-columns:48px minmax(0,1fr) 110px 170px;align-items:center}
.hd{padding:8px 12px 8px 20px;color:var(--sub);font-size:12.5px;border-bottom:1px solid var(--line);border-top:1px solid var(--line)}
.row{padding:9px 12px 9px 20px;cursor:pointer;position:relative;transition:background .18s;border-bottom:1px solid var(--line);animation:rise .4s var(--ease) both;animation-delay:calc(var(--i,0)*22ms)}
.rows.noanim .row{animation:none}
@keyframes rise{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
.row:last-child{border-bottom:0}
.row:hover{background:var(--hover)}
.row.sel{background:var(--tint)}
.row.sel::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--acc);animation:fade .2s}
.nm{display:flex;align-items:center;gap:12px;min-width:0}
.nt{min-width:0}.n{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:500}
.sub,.pp{color:var(--sub);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.sub{display:none}
.sz,.tm{color:var(--sub);font-size:13px}
.fi{width:36px;height:36px;border-radius:10px;display:inline-flex;align-items:center;justify-content:center;flex:none;color:var(--c,#94a3b8);background:color-mix(in srgb,var(--c,#94a3b8) 14%,transparent);transition:transform .25s var(--ease)}
.row:hover .fi{transform:scale(1.07)}
.row .fi{width:40px;height:40px}
.fi{position:relative}
.fi.th{overflow:hidden;background:var(--card2)}
.fi.th img{width:100%;height:100%;object-fit:cover;display:block;animation:fade .3s both}
.fi .vb{position:absolute;right:2px;bottom:2px;width:16px;height:16px;border-radius:50%;background:rgba(0,0,0,.62);color:#fff;display:flex;align-items:center;justify-content:center}
.fi .vb .ic{width:9px;height:9px;margin-left:1px}.fi .vb svg{fill:#fff;stroke:#fff}
.t-dir{--c:#f59e0b}.t-img{--c:#10b981}.t-txt{--c:#64748b}.t-code{--c:#6366f1}.t-video{--c:#ec4899}.t-audio{--c:#8b5cf6}.t-zip{--c:#f97316}.t-pdf{--c:#ef4444}.t-office{--c:#2563eb}.t-file{--c:#94a3b8}
.cb{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;cursor:pointer}
.cb input{position:absolute;opacity:0;width:0;height:0}
.bx{width:20px;height:20px;border-radius:6px;border:1.8px solid #b6bdca;display:inline-flex;align-items:center;justify-content:center;color:#fff;transition:background .18s,border-color .18s,transform .18s}
.bx .ic{width:14px;height:14px;transform:scale(0);transition:transform .2s var(--ease)}
.cb:hover .bx{border-color:var(--acc)}
.cb input:checked+.bx,.cb input.part+.bx{background:var(--acc);border-color:var(--acc)}
.cb input:checked+.bx .ic{transform:scale(1)}
.cb input:focus-visible+.bx{outline:2px solid var(--acc);outline-offset:2px}
.cb input.part+.bx::after{content:"";width:10px;height:2px;background:#fff;border-radius:2px}
.cb input.part+.bx .ic{display:none}
.empty{padding:70px 20px;text-align:center;color:var(--sub);animation:rise .5s var(--ease) both}
.empty .ic{width:54px;height:54px;opacity:.35;margin-bottom:10px}
.skel{padding:20px}.skel i{display:block;height:36px;border-radius:10px;margin-bottom:12px;background:linear-gradient(90deg,var(--card2),var(--hover),var(--card2));background-size:200% 100%;animation:sk 1.2s infinite}
@keyframes sk{to{background-position:-200% 0}}
.foot{display:flex;justify-content:center;gap:8px;flex-wrap:wrap;padding:34px 16px calc(46px + env(safe-area-inset-bottom))}
.setbtn{display:inline-flex;align-items:center;gap:8px;color:var(--sub);padding:8px 18px;border-radius:22px;transition:background .2s,color .2s,transform .2s;white-space:nowrap}
.setbtn:hover{background:var(--card);color:var(--acc);box-shadow:var(--shadow)}.setbtn:active{transform:scale(.96)}
/* 分享页信息 */
.shinfo{padding:6px 4px 4px}
.shit{font-size:20px;font-weight:700;word-break:break-all}
.shis{color:var(--sub);font-size:13px;margin-top:2px}
/* 右下角操作按钮 */
.fabs{position:fixed;right:max(18px,env(safe-area-inset-right));bottom:calc(36px + env(safe-area-inset-bottom));width:48px;height:0;z-index:60}
.fg{position:absolute;right:0;bottom:0;display:flex;flex-direction:column;align-items:flex-end;transition:opacity .25s,visibility 0s}
.fg.hide{opacity:0;visibility:hidden;pointer-events:none;transition:opacity .25s,visibility 0s .3s}
.fab{position:relative;width:48px;height:48px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;background:var(--card);color:var(--acc);box-shadow:0 4px 14px rgba(20,30,60,.18),0 0 0 1px var(--line);margin-top:12px;
  transition:transform .38s var(--ease) calc(var(--d,0)*38ms),opacity .3s calc(var(--d,0)*38ms),height .3s var(--ease),margin .3s var(--ease),background .2s,color .2s,box-shadow .2s}
.fab:hover{background:var(--acc);color:#fff;box-shadow:0 6px 18px rgba(59,130,246,.45)}
.fab:active{transform:scale(.92)}
.fab.pri{background:var(--acc);color:#fff}.fab.pri:hover{filter:brightness(1.08)}
.fab.danger{color:var(--danger)}.fab.danger:hover{background:var(--danger);box-shadow:0 6px 18px rgba(239,68,68,.45);color:#fff}
.fg.hide .fab{transform:translateY(14px) scale(.6);opacity:0}
.fab.off{height:0;margin-top:0;opacity:0;transform:scale(.4);pointer-events:none;box-shadow:none;overflow:hidden}
.fab::after{content:attr(data-tip);position:absolute;right:calc(100% + 12px);top:50%;transform:translate(8px,-50%);background:#1d2330;color:#fff;font-size:12.5px;padding:6px 11px;border-radius:8px;white-space:nowrap;opacity:0;pointer-events:none;transition:opacity .18s,transform .22s var(--ease)}
@media (hover:hover){.fab:hover::after{opacity:1;transform:translate(0,-50%)}}
.fab:focus-visible::after{opacity:1;transform:translate(0,-50%)}
/* 上传任务框 */
.ub{position:fixed;top:72px;right:16px;width:min(400px,calc(100vw - 24px));background:var(--card);border-radius:16px;box-shadow:var(--shadow2);border:1px solid var(--line);z-index:70;overflow:hidden;
  transform:translateX(24px);opacity:0;visibility:hidden;transition:transform .4s var(--ease),opacity .3s,visibility 0s .4s}
.ub.show{transform:none;opacity:1;visibility:visible;transition:transform .4s var(--ease),opacity .3s}
.ubh{display:flex;align-items:center;gap:8px;padding:10px 8px 10px 16px;border-bottom:1px solid var(--line)}
.ubt{flex:1;font-weight:600;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;display:flex;align-items:center;gap:8px}
.ubt>span{min-width:0;overflow:hidden;text-overflow:ellipsis}
.ubt .ubs{flex:none;font-weight:400;font-size:12px;color:var(--sub);margin-left:auto}
.ubt.ok{color:var(--ok)}.ubt.part{color:var(--warn)}.ubt.bad{color:var(--danger)}
.ubb{max-height:min(46vh,360px);overflow:auto;transition:max-height .35s var(--ease)}
.ub.min .ubb{max-height:0}
.ub .chev{transition:transform .3s var(--ease)}.ub.min .chev{transform:rotate(180deg)}
.ut{display:flex;align-items:center;gap:11px;padding:11px 10px 11px 16px;border-bottom:1px solid var(--line);animation:rise .35s var(--ease) both}
.ut:last-child{border-bottom:0}
.ui{flex:1;min-width:0}.un{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:13.5px;font-weight:500}
.up{height:5px;border-radius:5px;background:var(--line);margin:6px 0 4px;overflow:hidden}
.up i{display:block;height:100%;width:0;background:linear-gradient(90deg,var(--acc),var(--acc2));border-radius:5px;transition:width .3s linear}
.us{font-size:12px;line-height:1.45;color:var(--sub);word-break:break-all}
.s-ok .up i{background:var(--ok)}.s-err .up i{background:var(--danger)}.s-err .us{color:var(--danger)}
.s-wait .up i{opacity:.4}
.ut .fi{width:32px;height:32px}.ut .fi .ic{width:17px;height:17px}
/* 弹窗 */
.mask{position:fixed;inset:0;z-index:200;background:rgba(10,14,22,.45);backdrop-filter:blur(3px);-webkit-backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:16px;opacity:0;transition:opacity .28s}
.mask.show{opacity:1}
.dlg{width:min(420px,100%);background:var(--card);border-radius:18px;box-shadow:var(--shadow2);transform:translateY(16px) scale(.96);transition:transform .38s var(--ease);max-height:90vh;display:flex;flex-direction:column}
.dlg.wide{width:min(520px,100%)}
.mask.show .dlg{transform:none}
.dh{padding:20px 22px 6px;font-size:17px;font-weight:700}
.db{padding:10px 22px;overflow:auto;color:var(--text)}.db p{color:var(--sub);line-height:1.6;word-break:break-all}
.db p.warn{color:var(--text);font-weight:700;margin-top:10px}
.df{display:flex;justify-content:flex-end;gap:10px;padding:12px 22px 20px}
.fld{margin-bottom:14px}
.fld>.fl{display:block;font-size:13px;color:var(--sub);margin-bottom:6px;font-weight:500}
.fld .hint{font-size:12px;color:var(--sub);margin-top:6px}
.cprow{display:flex;gap:8px;align-items:center}
.cprow .inp{flex:1;min-width:0}
.seg.full{display:flex;width:100%}.seg.full button{flex:1;padding:6px 6px;white-space:nowrap}
.pick .pcrumb{display:flex;flex-wrap:wrap;gap:2px;margin-bottom:8px;align-items:center}
.pick .pcrumb a{padding:3px 8px;border-radius:8px;cursor:pointer;color:var(--sub);font-size:13px}.pick .pcrumb a:hover{background:var(--tint);color:var(--acc)}.pick .pcrumb a.cur{color:var(--text);font-weight:600;cursor:default}.pick .pcrumb a.cur:hover{background:none;color:var(--text)}
.plist{border:1px solid var(--line);border-radius:12px;height:260px;overflow:auto;background:var(--card2)}
.pi{display:flex;align-items:center;gap:10px;padding:9px 12px;cursor:pointer;border-bottom:1px solid var(--line);transition:background .15s;animation:rise .3s var(--ease) both}
.pi:hover{background:var(--tint)}.pi:last-child{border-bottom:0}.pi .fi{width:30px;height:30px}.pi .fi .ic{width:16px;height:16px}
.pe{height:100%;display:flex;align-items:center;justify-content:center;color:var(--sub)}
/* 预览 */
.mask.pvm{background:rgba(8,10,14,.8);backdrop-filter:blur(8px);padding:3vh 3vw}
.pv{width:min(1100px,100%);height:min(900px,100%);background:var(--card);border-radius:18px;box-shadow:var(--shadow2);display:flex;flex-direction:column;overflow:hidden;transform:translateY(20px) scale(.96);transition:transform .4s var(--ease)}
.mask.show .pv{transform:none}
.pvh{display:flex;align-items:center;gap:8px;padding:10px 10px 10px 18px;border-bottom:1px solid var(--line)}
.pvt{flex:1;min-width:0;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pvt small{color:var(--sub);font-weight:400;margin-left:10px}
.pvb{flex:1;position:relative;min-height:0;background:var(--card2);display:flex;align-items:center;justify-content:center;overflow:hidden}
.pvc{width:100%;height:100%;display:flex;align-items:center;justify-content:center;opacity:0;transform:scale(.98);transition:opacity .3s,transform .35s var(--ease)}
.pvc.in{opacity:1;transform:none}
.pvc img,.pvc video{max-width:100%;max-height:100%;object-fit:contain;display:block}
.pvc iframe{width:100%;height:100%;border:0;background:#fff}
.pvc pre{width:100%;height:100%;overflow:auto;padding:18px 22px;font:13px/1.65 ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;white-space:pre-wrap;word-break:break-all;align-self:flex-start;background:var(--card);tab-size:4}
.pvc .note{position:absolute;bottom:12px;left:50%;transform:translateX(-50%);background:rgba(0,0,0,.7);color:#fff;font-size:12px;padding:5px 12px;border-radius:14px}
.pvc.info{flex-direction:column;gap:6px;text-align:center;padding:20px}.pvc.info .fi{width:76px;height:76px;border-radius:22px;margin-bottom:10px}.pvc.info .fi .ic{width:38px;height:38px}
.pvc.info p{color:var(--sub)}
.nav{position:absolute;top:50%;width:44px;height:44px;margin-top:-22px;border-radius:50%;background:rgba(20,24,33,.55);color:#fff;display:flex;align-items:center;justify-content:center;transition:background .2s,transform .2s,opacity .2s;z-index:2;backdrop-filter:blur(4px)}
.nav:hover{background:rgba(20,24,33,.85)}.nav:active{transform:scale(.92)}.nav.l{left:14px}.nav.r{right:14px}.nav.l .ic{transform:rotate(180deg)}
.pvs{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none}
/* 设置页 / 我的分享页 */
.setv{position:fixed;inset:0;z-index:150;background:var(--bg);overflow:auto;opacity:0;transform:translateY(28px);transition:opacity .3s,transform .45s var(--ease);padding-bottom:70px}
.setv.show{opacity:1;transform:none}
.sin{max-width:720px;margin:0 auto;padding:calc(10px + env(safe-area-inset-top)) 16px 40px}
.sh{display:flex;align-items:center;gap:6px;height:56px;margin-bottom:6px}.sh h2{font-size:20px}
.sh .ib .ic{transform:rotate(180deg)}
.sh h2{white-space:nowrap}
.sh .ssb{margin-left:auto;display:flex;align-items:center;gap:6px;height:38px;padding:0 8px 0 12px;background:var(--card);border:1px solid var(--line);border-radius:20px;color:var(--sub);width:min(250px,56%);cursor:text;transition:border-color .2s,box-shadow .2s}
.ssb:focus-within{border-color:var(--acc);box-shadow:0 0 0 4px var(--tint)}
.ssb .ic{width:17px;height:17px}
.ssb input{flex:1;min-width:0;border:0;background:none;outline:0;height:100%;color:var(--text)}
.sw{position:relative;width:48px;height:28px;border-radius:14px;background:var(--line);flex:none;transition:background .25s}
.sw::after{content:"";position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.25);transition:transform .28s var(--ease)}
.sw.on{background:var(--acc)}.sw.on::after{transform:translateX(20px)}
.crop{display:flex;flex-direction:column;gap:12px;align-items:stretch}
.crop-cv{width:min(320px,100%);aspect-ratio:1;display:block;margin:0 auto;border-radius:14px;touch-action:none;cursor:grab;background:#10141b;user-select:none;-webkit-user-select:none}
.crop-cv.grab{cursor:grabbing}
.cr-hint{text-align:center;color:var(--sub);font-size:12.5px}
.cr-row{display:flex;align-items:center;gap:10px}
.cr-row .cl{width:34px;color:var(--sub);font-size:13px;flex:none}
.cr-row input[type=range]{flex:1;min-width:0;accent-color:var(--acc)}
.cr-row .cv{width:46px;text-align:right;font-size:12.5px;color:var(--sub);font-variant-numeric:tabular-nums;flex:none}
.cr-btns{display:flex;gap:8px;justify-content:center;flex-wrap:wrap}.cr-btns .btn{padding:0 14px;height:36px}
.sc{background:var(--card);border-radius:16px;box-shadow:var(--shadow);padding:6px 20px;margin-bottom:16px;animation:rise .45s var(--ease) both;animation-delay:calc(var(--i,0)*60ms)}
.sc h3{font-size:13px;color:var(--sub);font-weight:600;padding:14px 0 4px}
.sr{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:14px 0;border-bottom:1px solid var(--line);flex-wrap:wrap}
.sr:last-child{border-bottom:0}
.sr>label,.sr>.sl{font-weight:500}.sr small{display:block;color:var(--sub);font-weight:400;font-size:12.5px;margin-top:2px}
.sr .inp{width:min(300px,100%)}
.sr .logo{width:56px;height:56px}
.sr .acts{display:flex;gap:8px;align-items:center}
.seg{display:inline-flex;background:var(--card2);border:1px solid var(--line);border-radius:11px;padding:3px}
.seg button{padding:6px 16px;border-radius:8px;color:var(--sub);transition:background .2s,color .2s,box-shadow .2s}
.seg button.on{background:var(--card);color:var(--acc);box-shadow:0 1px 4px rgba(20,30,60,.15);font-weight:600}
select.inp{width:auto;min-width:140px;padding:0 10px}
.kv{color:var(--sub);word-break:break-all;text-align:right}
.shi{display:flex;align-items:flex-start;gap:12px;padding:14px 0;border-bottom:1px solid var(--line)}
.shi:last-child{border-bottom:0}
.shi.exp .shm{opacity:.65}
.shm{flex:1;min-width:0}
.sht{display:flex;align-items:center;min-width:0}
.sht .n{flex:0 1 auto}
.tag{flex:none;font-size:11px;padding:1px 8px;border-radius:10px;margin-left:8px;font-weight:500}
.tag.ok{color:var(--ok);background:rgba(16,185,129,.12)}.tag.bad{color:var(--danger);background:rgba(239,68,68,.12)}
.shs{color:var(--sub);font-size:12.5px;margin-top:2px;word-break:break-all}
.shl{display:block;font-size:12.5px;color:var(--acc);margin-top:2px;word-break:break-all;text-decoration:none}
.shl:hover{text-decoration:underline}
.sha{display:flex;gap:2px;flex:none}
/* 提示 */
#toasts{position:fixed;left:50%;bottom:calc(70px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:600;display:flex;flex-direction:column;align-items:center;gap:8px;pointer-events:none;width:calc(100% - 32px)}
.toast{background:#1d2330;color:#fff;padding:10px 18px;border-radius:24px;box-shadow:var(--shadow2);display:flex;align-items:center;gap:10px;max-width:100%;animation:toastIn .4s var(--ease) both;font-size:13.5px}
.toast.out{animation:toastOut .3s forwards}
.toast .ic{width:18px;height:18px}.toast.ok .ic{color:#34d399}.toast.err .ic{color:#f87171}
.toast .spin{width:18px;height:18px;border-color:rgba(255,255,255,.25);border-top-color:#fff}
@keyframes toastIn{from{opacity:0;transform:translateY(14px) scale(.95)}}
@keyframes toastOut{to{opacity:0;transform:translateY(8px) scale(.96)}}
/* 拖拽上传 */
.drop{position:fixed;inset:0;z-index:250;background:rgba(59,130,246,.14);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;opacity:0;pointer-events:none;transition:opacity .2s}
.drop.show{opacity:1}
.drop div{border:3px dashed var(--acc);border-radius:26px;padding:50px 60px;font-size:18px;font-weight:600;color:var(--acc);background:var(--card);display:flex;flex-direction:column;align-items:center;gap:10px;transform:scale(.94);transition:transform .3s var(--ease)}
.drop.show div{transform:none}.drop .ic{width:44px;height:44px}
/* 手机端 */
@media (max-width:640px){
  .hin{height:58px}.bt{font-size:17px}
  .hd,.row{grid-template-columns:44px minmax(0,1fr)}
  .hd{padding-left:12px}.row{padding:9px 12px 9px 12px}.sz,.tm{display:none}.sub{display:block}
  .hd .hc{display:none}
  .tb{padding:12px 14px 8px}
  .sbox input{width:0;padding:0;opacity:0}.sbox.open input{width:140px;padding-right:12px;opacity:1}
  .sbox{border-color:transparent;background:none}.sbox.open{background:var(--card);border-color:var(--line)}
  .brand .bt{max-width:34vw}
  .ub{top:64px;right:12px}
  .pv{border-radius:14px}.mask.pvm{padding:0}.pv{height:100%;border-radius:0}
  .nav{width:38px;height:38px;margin-top:-19px}.nav.l{left:8px}.nav.r{right:8px}
  .sc{padding:4px 16px}.fab{width:46px;height:46px}.fabs{width:46px}
  .sh .ssb{width:min(190px,54%)}
}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-delay:0s!important;transition-duration:.01ms!important;transition-delay:0s!important}}
</style>
</head>
<body>
<div id="topbar"></div>
<div id="app"></div>
<div id="toasts"></div>
<div id="version">版本0.1.1(b1)</div>
<script>
(function () {
'use strict';
/* ================= 基础工具 ================= */
var CHUNK = 20 * 1024 * 1024;
var VER = '0.1.1(b1)';
var $ = function (s, r) { return (r || document).querySelector(s); };
function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) {} return null; }
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function uid() { var a = new Uint8Array(8); crypto.getRandomValues(a); return Array.from(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
var IC = {
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  fileup: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M12 12v6"/><path d="m9 15 3-3 3 3"/>',
  folderup: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/><path d="M12 10v6"/><path d="m9 13 3-3 3 3"/>',
  folderplus: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/><line x1="12" y1="10" x2="12" y2="16"/><line x1="9" y1="13" x2="15" y2="13"/>',
  folder: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/>',
  edit: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/>',
  move: '<polyline points="5 9 2 12 5 15"/><polyline points="9 5 12 2 15 5"/><polyline points="15 19 12 22 9 19"/><polyline points="19 9 22 12 19 15"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="12" y1="2" x2="12" y2="22"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" x2="15.42" y1="13.51" y2="17.49"/><line x1="15.42" x2="8.59" y1="6.51" y2="10.49"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  chev: '<path d="m9 18 6-6-6-6"/>',
  chevup: '<path d="m18 15-6-6-6 6"/>',
  home: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>',
  filetext: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  archive: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  code: '<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  branch: '<line x1="6" x2="6" y1="3" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  alert: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
  chevdown: '<path d="m6 9 6 6 6-6"/>',
  rotcw: '<path d="M21 2v6h-6"/><path d="M21 13a9 9 0 1 1-3-7.7L21 8"/>',
  rotccw: '<path d="M3 2v6h6"/><path d="M3 13a9 9 0 1 0 3-7.7L3 8"/>',
  inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>'
};
function icon(n, cls) {
  var s = document.createElement('span');
  s.className = 'ic' + (cls ? ' ' + cls : '');
  s.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + (IC[n] || '') + '</svg>';
  return s;
}
function add(p, c) {
  if (c == null || c === false) return;
  if (Array.isArray(c)) c.forEach(function (x) { add(p, x); });
  else p.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
}
function el(tag, props) {
  var e = document.createElement(tag);
  props = props || {};
  for (var k in props) {
    var v = props[k];
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
    else if (k === 'style') e.style.cssText = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (var i = 2; i < arguments.length; i++) add(e, arguments[i]);
  return e;
}
function fmtSize(b) {
  if (!b) return '0 B';
  var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = Math.min(4, Math.floor(Math.log(b) / Math.log(1024)));
  var v = b / Math.pow(1024, i);
  return (v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)) + ' ' + u[i];
}
function fmtTime(ms) {
  if (!ms) return '—';
  var d = new Date(ms);
  function p(n) { return n < 10 ? '0' + n : '' + n; }
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function fmtEta(s) {
  if (!isFinite(s) || s <= 0) return '--';
  if (s < 60) return Math.ceil(s) + ' 秒';
  if (s < 3600) return Math.floor(s / 60) + ' 分 ' + Math.floor(s % 60) + ' 秒';
  return Math.floor(s / 3600) + ' 小时 ' + Math.floor((s % 3600) / 60) + ' 分';
}
var EXTS = {
  img: 'png jpg jpeg gif webp bmp svg ico avif',
  video: 'mp4 webm ogv mov m4v',
  audio: 'mp3 wav ogg m4a flac aac opus',
  pdf: 'pdf',
  office: 'doc docx docm xls xlsx xlsm ppt pptx pptm pps ppsx',
  zip: 'zip rar 7z tar gz tgz bz2 xz',
  txt: 'txt md markdown log csv tsv ini conf cfg bat rtf',
  code: 'js mjs cjs ts tsx jsx css scss html htm xml json yml yaml toml py java c cpp h hpp go rs php rb sh sql vue lua kt swift'
};
var EXMAP = {};
Object.keys(EXTS).forEach(function (k) { EXTS[k].split(' ').forEach(function (e) { EXMAP[e] = k; }); });
var ICO = { dir: 'folder', img: 'image', txt: 'filetext', code: 'code', video: 'play', audio: 'music', zip: 'archive', pdf: 'filetext', office: 'filetext', file: 'file' };
var PREV = { img: 1, video: 1, audio: 1, pdf: 1, office: 1, txt: 1, code: 1 };
function ftype(n) { var i = n.lastIndexOf('.'); return i < 0 ? 'file' : (EXMAP[n.slice(i + 1).toLowerCase()] || 'file'); }
/* 地址：普通模式访问网盘文件，分享模式访问分享内的文件 */
function fileURL(id, dl) { return (S.share ? '/api/s/file?s=' + S.share.id + '&id=' : '/api/file?id=') + id + (dl ? '&dl=1' : ''); }
function zipURL(ids) { return (S.share ? '/api/s/zip?s=' + S.share.id + '&ids=' : '/api/zip?ids=') + ids; }
async function officeSrc(it) {
  var d = await api(S.share ? 's/office?s=' + S.share.id + '&id=' + it.id : 'office-url?id=' + it.id);
  return d.url;
}
function download(url) { var a = el('a', { href: url, download: '' }); document.body.appendChild(a); a.click(); a.remove(); }
async function copyText(s) {
  try { await navigator.clipboard.writeText(s); toast('已复制', 'ok'); return; } catch (e) {}
  var ta = el('textarea', { style: 'position:fixed;opacity:0;left:-999px;top:0' });
  ta.value = s; document.body.appendChild(ta); ta.select();
  var ok = false; try { ok = document.execCommand('copy'); } catch (e) {}
  ta.remove();
  toast(ok ? '已复制' : '复制失败，请手动复制', ok ? 'ok' : 'err');
}
/* ================= 全局状态 ================= */
var SPLITS = [1, 2, 3, 5, 10];
var S = { cfg: { title: 'Gitpan', name: 'Gitpan', logo: 0, thumbs: true, split: 3 }, dir: 'root', path: [], items: [], sel: new Set(), mode: 'dir', q: '', rows: {}, ready: false, share: null, sort: parseInt(ls('gp_sort') || '0', 10) || 0 };
var UI = {};
var MASKS = [];
/* ================= 主题 ================= */
function isDark() { var p = ls('gp_theme') || 'auto'; return p === 'dark' || (p === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches); }
function applyTheme() {
  document.documentElement.setAttribute('data-theme', isDark() ? 'dark' : 'light');
  var m = $('meta[name=theme-color]'); if (m) m.content = isDark() ? '#0e1117' : '#f2f4f8';
  if (UI.themeBtn) { UI.themeBtn.innerHTML = ''; UI.themeBtn.appendChild(icon(isDark() ? 'sun' : 'moon')); }
}
function toggleTheme() { ls('gp_theme', isDark() ? 'light' : 'dark'); applyTheme(); }
try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme); } catch (e) {}
applyTheme();
/* ================= 提示 / 顶部进度条 ================= */
function toast(msg, type, ms) {
  var t = el('div', { class: 'toast ' + (type || '') }, type === 'load' ? el('div', { class: 'spin' }) : (type === 'ok' ? icon('check') : (type === 'err' ? icon('alert') : null)), el('span', { text: msg }));
  $('#toasts').appendChild(t);
  var closed = false;
  function close() { if (closed) return; closed = true; t.classList.add('out'); setTimeout(function () { t.remove(); }, 300); }
  if (type !== 'load') setTimeout(close, ms || (type === 'err' ? 4200 : 2200));
  return { close: close };
}
var barN = 0;
function bar(on) {
  var b = $('#topbar');
  if (on) { barN++; b.style.opacity = 1; b.style.width = '72%'; }
  else if (--barN <= 0) { barN = 0; b.style.width = '100%'; setTimeout(function () { if (!barN) { b.style.opacity = 0; setTimeout(function () { if (!barN) b.style.width = 0; }, 300); } }, 250); }
}
/* ================= 网络请求 ================= */
async function api(path, opt) {
  opt = opt || {};
  var init = { method: opt.method || 'GET', headers: {}, credentials: 'same-origin' };
  if (opt.json !== undefined) { init.method = opt.method || 'POST'; init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(opt.json); }
  var r = await fetch('/api/' + path, init);
  var data = null;
  try { data = await r.json(); } catch (e) {}
  if (r.status === 401 && !S.share) { showLogin(); throw new Error('登录已过期，请重新登录'); }
  if (!r.ok) {
    var msg;
    if (data && data.error) msg = data.error;
    else if (r.status === 404) msg = '接口不存在（404）：请确认已部署最新版 worker.js，且访问的是 Worker 的地址';
    else msg = '请求失败（HTTP ' + r.status + '）';
    var er = new Error(msg); er.status = r.status; throw er;
  }
  return data;
}
async function run(label, fn) {
  var t = toast(label, 'load');
  try { return await fn(); } catch (e) { toast(e.message, 'err'); throw e; } finally { t.close(); }
}
/* ================= 弹窗 ================= */
function openMask(cls) {
  var m = el('div', { class: 'mask ' + (cls || '') });
  document.body.appendChild(m);
  MASKS.push(m);
  requestAnimationFrame(function () { requestAnimationFrame(function () { m.classList.add('show'); }); });
  m.close = function () {
    var i = MASKS.indexOf(m); if (i >= 0) MASKS.splice(i, 1);
    m.classList.remove('show'); setTimeout(function () { m.remove(); }, 300);
    if (m.onclose) m.onclose();
  };
  return m;
}
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape') {
    if (UI.sortWrap && UI.sortWrap.classList.contains('open')) { closeSort(); e.preventDefault(); return; }
    var m = MASKS[MASKS.length - 1];
    if (m) { m.esc ? m.esc() : m.close(); e.preventDefault(); }
  }
});
function dialog(o) {
  return new Promise(function (resolve) {
    var m = openMask();
    var okb = el('button', { class: 'btn ' + (o.danger ? 'danger' : 'pri'), text: o.ok || '确定' });
    var cb = el('button', { class: 'btn', text: '取消' });
    var dl = el('div', { class: 'dlg' + (o.wide ? ' wide' : '') }, el('div', { class: 'dh', text: o.title }), el('div', { class: 'db' }, o.body), el('div', { class: 'df' }, o.single ? [okb] : [cb, okb]));
    m.appendChild(dl);
    var fin = false, busy = false;
    function done(v) { if (fin) return; fin = true; m.close(); resolve(v); }
    m.esc = function () { done(null); };
    m.addEventListener('mousedown', function (e) { if (e.target === m) done(null); });
    cb.onclick = function () { done(null); };
    okb.onclick = async function () {
      if (busy) return;
      if (o.check) {
        busy = true;
        var v;
        try { v = await o.check(); } finally { busy = false; }
        if (v === false || v == null) return;
        done(v);
      } else done(true);
    };
    if (o.focus) {
      o.focus.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); okb.click(); } });
      setTimeout(function () { o.focus.focus(); if (o.sel) o.focus.setSelectionRange(o.sel[0], o.sel[1]); else if (o.focus.select) o.focus.select(); }, 80);
    }
  });
}
function askText(title, val, ok, isFile) {
  var inp = el('input', { class: 'inp', type: 'text', maxlength: '255', autocomplete: 'off', spellcheck: 'false' });
  inp.value = val || '';
  var dot = val ? val.lastIndexOf('.') : -1;
  return dialog({
    title: title, body: inp, ok: ok, focus: inp, sel: (isFile && dot > 0) ? [0, dot] : null,
    check: function () {
      var v = inp.value.trim();
      if (!v) { inp.focus(); return false; }
      if (/[\/\\]/.test(v)) { toast('名称不能包含 / 或 \\', 'err'); return false; }
      return v;
    }
  });
}
function confirmBox(title, text, ok, danger) { return dialog({ title: title, body: el('p', { text: text }), ok: ok, danger: danger }); }
async function pickFolder(title, okText, exclude) {
  var cur = { dir: 'root', path: [] };
  var crumbs = el('div', { class: 'pcrumb' }), list = el('div', { class: 'plist' });
  var box = el('div', { class: 'pick' }, crumbs, list);
  function draw(items) {
    crumbs.innerHTML = '';
    var all = [{ id: 'root', n: '全部文件' }].concat(cur.path);
    all.forEach(function (p, i) {
      var last = i === all.length - 1;
      crumbs.appendChild(el('a', { class: last ? 'cur' : '', text: p.n, onclick: last ? null : function () { nav(p.id); } }));
      if (!last) crumbs.appendChild(icon('chev'));
    });
    list.innerHTML = '';
    var dirs = items.filter(function (x) { return x.t === 'd' && !exclude.has(x.id); });
    if (!dirs.length) list.appendChild(el('div', { class: 'pe', text: '没有子文件夹' }));
    dirs.forEach(function (d, i) {
      list.appendChild(el('div', { class: 'pi', style: 'animation-delay:' + Math.min(i, 10) * 20 + 'ms', onclick: function () { nav(d.id); } }, el('span', { class: 'fi t-dir' }, icon('folder')), el('span', { class: 'n', text: d.n })));
    });
  }
  async function nav(id) {
    try { var d = await api('list?dir=' + id); cur.dir = d.dir.id; cur.path = d.path; draw(d.items); } catch (e) { toast(e.message, 'err'); }
  }
  var p = dialog({ title: title, body: box, ok: okText, wide: true, check: function () { return cur.dir; } });
  nav('root');
  return p;
}
/* ================= 登录 ================= */
function closeAll() { MASKS.slice().forEach(function (m) { m.close(); }); document.querySelectorAll('.setv').forEach(function (v) { v.remove(); }); }
function logoNode(cls) {
  var d = el('div', { class: 'logo ' + (cls || '') });
  if (S.cfg.logo) d.appendChild(el('img', { src: '/api/logo?v=' + S.cfg.logo, alt: '' }));
  else d.appendChild(icon('branch'));
  return d;
}
function setMeta() {
  document.title = S.cfg.title;
  var f = $('#favicon');
  if (f && S.cfg.logo) f.href = '/api/logo?v=' + S.cfg.logo;
}
function showSetup(list) {
  $('#app').innerHTML = '';
  $('#app').appendChild(el('div', { class: 'setup' }, el('div', { class: 'lcard', style: 'text-align:left' },
    el('h1', { text: '还差一步：配置环境变量' }), el('p', { class: 'lsub', style: 'margin-top:8px', text: '请在 Cloudflare 的 Worker 设置中添加以下变量，然后刷新页面：' }),
    el('p', { style: 'line-height:2.2' }, list.map(function (k) { return el('code', { text: k, style: 'margin-right:8px' }); })),
    el('p', { class: 'lsub', style: 'margin:12px 0 0', text: '详见项目 README 的“部署”章节。' }))));
}
function showLogin() {
  if (UI.uploading) { U.tasks.forEach(function (t) { cancelTask(t, true); }); }
  closeAll(); S.ready = false; document.title = S.cfg.title;
  var app = $('#app'); app.innerHTML = ''; UI = {};
  var pw = el('input', { class: 'inp', type: 'password', placeholder: '请输入访问密码', autocomplete: 'current-password', autofocus: true });
  var err = el('div', { class: 'lerr' });
  var btn = el('button', { class: 'btn pri block', type: 'submit', text: '进入网盘' });
  var card = el('form', { class: 'lcard' }, logoNode(), el('h1', { text: S.cfg.name }), el('div', { class: 'lsub', text: '请输入密码以访问你的文件' }), pw, err, btn);
  card.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (!pw.value) return;
    btn.disabled = true; err.textContent = '';
    try {
      var r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw.value }) });
      var d = await r.json().catch(function () { return {}; });
      if (!r.ok) throw new Error(d.error || '登录失败');
      card.classList.add('out');
      setTimeout(startApp, 320);
    } catch (ex) {
      err.textContent = ex.message; btn.disabled = false;
      card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake'); pw.select();
    }
  });
  app.appendChild(el('div', { class: 'login' }, card));
  setTimeout(function () { pw.focus(); }, 100);
}
/* ================= 主界面 ================= */
function hashDir() { var h = location.hash.slice(1); return /^[0-9a-f]{16}$/.test(h) ? h : 'root'; }
function go(id) {
  if (S.mode === 'search') { S.mode = 'dir'; UI.sInp.value = ''; }
  if (location.hash.slice(1) === id || (id === 'root' && !location.hash.slice(1))) load(id);
  else location.hash = id === 'root' ? '' : id;
  if (id === 'root' && location.hash) history.replaceState(null, '', location.pathname);
}
window.addEventListener('hashchange', function () { if (S.ready) { S.mode = 'dir'; UI.sInp && (UI.sInp.value = ''); load(hashDir()); } });
/* 悬浮圆形按钮 */
function fab(ic, tip, fn, cls, d) { return el('button', { class: 'fab ' + (cls || ''), 'data-tip': tip, 'aria-label': tip, onclick: fn, style: '--d:' + d }, icon(ic)); }
/* 文件列表卡片（主界面与分享页共用） */
function buildCard() {
  UI.cnt = el('div', { class: 'cnt' });
  UI.sortBtn = el('button', { class: 'sortb', type: 'button', 'aria-haspopup': 'listbox', onclick: function (e) { e.stopPropagation(); UI.sortWrap.classList.toggle('open'); } });
  UI.sortMenu = el('div', { class: 'smenu', role: 'listbox' });
  UI.sortWrap = el('div', { class: 'sortw' }, UI.sortBtn, UI.sortMenu);
  UI.all = el('input', { type: 'checkbox', 'aria-label': '全选' });
  UI.all.onchange = function () { if (UI.all.checked) S.items.forEach(function (x) { S.sel.add(x.id); }); else S.sel.clear(); syncSel(); };
  UI.rows = el('div', { class: 'rows' });
  var hd = el('div', { class: 'hd' }, el('label', { class: 'cb' }, UI.all, el('span', { class: 'bx' }, icon('check'))), el('div', { text: '名称' }), el('div', { class: 'sz', text: '大小' }), el('div', { class: 'tm', text: '修改时间' }));
  return el('div', { class: 'card' }, el('div', { class: 'tb' }, UI.cnt, UI.sortWrap), hd, UI.rows);
}
function startApp() {
  S.ready = true; S.share = null;
  var app = $('#app'); app.innerHTML = '';
  UI = {};
  UI.logo = el('div'); UI.title = el('div', { class: 'bt' });
  UI.sInp = el('input', { type: 'search', placeholder: '搜索文件和文件夹', autocomplete: 'off', 'aria-label': '搜索' });
  UI.sbox = el('div', { class: 'sbox' }, el('button', { class: 'ib', 'aria-label': '搜索', onclick: function () { UI.sbox.classList.toggle('open'); UI.sInp.focus(); } }, icon('search')), UI.sInp);
  UI.themeBtn = el('button', { class: 'ib', 'aria-label': '切换主题', onclick: toggleTheme });
  UI.brand = el('div', { class: 'brand', onclick: function () { go('root'); } }, UI.logo, UI.title);
  var hdr = el('header', { class: 'hdr' }, el('div', { class: 'hin' }, UI.brand, el('div', { class: 'hr' }, UI.sbox, UI.themeBtn)));
  UI.crumb = el('nav', { class: 'crumb' });
  var card = buildCard();
  var foot = el('div', { class: 'foot' },
    el('button', { class: 'setbtn', onclick: openSettings }, icon('settings'), '设置'),
    el('button', { class: 'setbtn', onclick: openShares }, icon('link'), '我的分享'));
  var main = el('div', { id: 'main' }, hdr, el('div', { class: 'wrap' }, UI.crumb, card), foot);
  UI.fileIn = el('input', { type: 'file', multiple: true, hidden: true });
  UI.dirIn = el('input', { type: 'file', hidden: true, webkitdirectory: true });
  UI.fileIn.onchange = function () { enqueue(Array.from(UI.fileIn.files).map(function (f) { return { file: f, rel: [] }; })); UI.fileIn.value = ''; };
  UI.dirIn.onchange = function () {
    enqueue(Array.from(UI.dirIn.files).map(function (f) { var p = (f.webkitRelativePath || f.name).split('/'); return { file: f, rel: p.slice(0, -1) }; }));
    UI.dirIn.value = '';
  };
  UI.bRename = fab('edit', '重命名', opRename, '', 5);
  UI.gIdle = el('div', { class: 'fg' }, fab('fileup', '上传文件', function () { UI.fileIn.click(); }, 'pri', 2), fab('folderup', '上传文件夹', function () { UI.dirIn.click(); }, '', 1), fab('folderplus', '新建文件夹', opMkdir, '', 0));
  UI.gSel = el('div', { class: 'fg hide' }, UI.bRename, fab('move', '移动', opMove, '', 4), fab('copy', '复制', opCopy, '', 3), fab('download', '下载', opDownload, '', 2), fab('share', '分享', opShare, '', 1), fab('trash', '删除', opDelete, 'danger', 0));
  UI.fabs = el('div', { class: 'fabs' }, UI.gIdle, UI.gSel);
  UI.ubT = el('div', { class: 'ubt' });
  UI.ubL = el('div', { class: 'ubb' });
  UI.ubX = el('button', { class: 'ib sm', 'aria-label': '关闭', onclick: function () { if (!U.running) { U.tasks = []; UI.ub.classList.remove('show'); } } }, icon('x'));
  UI.ub = el('div', { class: 'ub' }, el('div', { class: 'ubh' }, UI.ubT,
    el('button', { class: 'ib sm', 'aria-label': '折叠', onclick: function () { UI.ub.classList.toggle('min'); } }, icon('chevup', 'chev')), UI.ubX), UI.ubL);
  UI.drop = el('div', { class: 'drop' }, el('div', null, icon('upload'), '松开鼠标，上传到当前文件夹'));
  app.appendChild(main); app.appendChild(UI.fabs); app.appendChild(UI.ub); app.appendChild(UI.fileIn); app.appendChild(UI.dirIn); app.appendChild(UI.drop);
  renderBrand(); applyTheme(); bindSearch(); bindDrop();
  renderTasks();
  load(hashDir());
}
function renderBrand() {
  var n = logoNode(); UI.logo.replaceWith(n); UI.logo = n;
  UI.title.textContent = S.cfg.name; setMeta();
}
/* ---------- 加载目录 ---------- */
async function load(dir) {
  S.mode = 'dir';
  bar(true);
  if (!S.items.length) { UI.rows.innerHTML = ''; UI.rows.appendChild(el('div', { class: 'skel' }, el('i'), el('i'), el('i'))); }
  try {
    var d = await api((S.share ? 's/list?s=' + S.share.id + '&dir=' : 'list?dir=') + dir);
    S.dir = d.dir.id; S.path = d.path; S.items = d.items; S.sel.clear(); S.rows = {};
    renderAll(true);
  } catch (e) {
    if (S.share && e.status === 403) { initShare(S.share.id); return; }
    if (e.message.indexOf('登录') < 0) toast(e.message, 'err');
    if (dir !== 'root') { history.replaceState(null, '', location.pathname); load('root'); }
  } finally { bar(false); }
}
function reload() { return S.mode === 'search' ? doSearch(S.q) : load(S.dir); }
function bindSearch() {
  var t;
  UI.sInp.addEventListener('input', function () {
    clearTimeout(t);
    var q = UI.sInp.value.trim();
    t = setTimeout(function () { if (q) doSearch(q); else if (S.mode === 'search') load(S.dir); }, 300);
  });
}
async function doSearch(q) {
  bar(true);
  try {
    var d = await api('search?q=' + encodeURIComponent(q));
    S.mode = 'search'; S.q = q; S.items = d.items; S.sel.clear(); S.rows = {};
    renderAll(true);
  } catch (e) { toast(e.message, 'err'); } finally { bar(false); }
}
/* ---------- 渲染 ---------- */
var SORTS = [['name', 1, '名称 ↑', '名称（A → Z）'], ['name', -1, '名称 ↓', '名称（Z → A）'], ['time', -1, '时间 ↓', '修改时间（新 → 旧）'], ['time', 1, '时间 ↑', '修改时间（旧 → 新）'], ['size', -1, '大小 ↓', '大小（大 → 小）'], ['size', 1, '大小 ↑', '大小（小 → 大）']];
function closeSort() { if (UI.sortWrap) UI.sortWrap.classList.remove('open'); }
document.addEventListener('click', function (e) { if (UI.sortWrap && !UI.sortWrap.contains(e.target)) closeSort(); });
function paintSort() {
  UI.sortBtn.innerHTML = '';
  UI.sortBtn.appendChild(document.createTextNode('排序：' + SORTS[S.sort][2]));
  UI.sortBtn.appendChild(icon('chevdown'));
  UI.sortMenu.innerHTML = '';
  SORTS.forEach(function (s, i) {
    UI.sortMenu.appendChild(el('button', {
      class: 'smi' + (i === S.sort ? ' on' : ''), type: 'button', role: 'option', 'aria-selected': i === S.sort ? 'true' : 'false',
      onclick: function (e) { e.stopPropagation(); S.sort = i; ls('gp_sort', i); closeSort(); renderList(true); }
    }, el('span', { text: s[3] }), i === S.sort ? icon('check') : null));
  });
}
function sorted() {
  var s = SORTS[S.sort] || SORTS[0], k = s[0], d = s[1];
  return S.items.slice().sort(function (a, b) {
    if (a.t !== b.t) return a.t === 'd' ? -1 : 1;
    var r = 0;
    if (k === 'size') r = a.s - b.s; else if (k === 'time') r = a.m - b.m;
    if (!r) r = a.n.localeCompare(b.n, 'zh', { numeric: true, sensitivity: 'base' });
    return r * d;
  });
}
function renderAll(anim) { renderCrumb(); renderList(anim); syncSel(); }
function renderCrumb() {
  var c = UI.crumb; c.innerHTML = '';
  if (S.mode === 'search') {
    c.appendChild(el('a', { onclick: function () { UI.sInp.value = ''; load(S.dir); } }, icon('chev', ''), '返回'));
    c.appendChild(el('a', { class: 'cur', text: '搜索“' + S.q + '”' }));
    return;
  }
  var all = [{ id: 'root', n: S.share ? (S.share.title || '分享') : '全部文件' }].concat(S.path);
  all.forEach(function (p, i) {
    var last = i === all.length - 1;
    c.appendChild(el('a', { class: last ? 'cur' : '', style: 'animation-delay:' + i * 40 + 'ms', onclick: last ? null : function () { go(p.id); } }, i === 0 ? icon('home') : null, p.n));
    if (!last) c.appendChild(el('span', { class: 'sep' }, icon('chev')));
  });
  c.scrollLeft = 99999;
}
function openItem(it) {
  if (it.t === 'd') { go(it.id); return; }
  openPreview(it);
}
function renderList(anim) {
  var items = sorted();
  UI.rows.className = 'rows' + (anim ? '' : ' noanim');
  UI.rows.innerHTML = '';
  S.rows = {};
  paintSort();
  if (!items.length) {
    UI.rows.appendChild(el('div', { class: 'empty' }, icon('inbox'), el('div', { text: S.mode === 'search' ? '没有找到匹配的文件' : '这个文件夹是空的' }),
      (S.mode === 'search' || S.share) ? null : el('div', { style: 'font-size:13px;margin-top:4px', text: '点击右下角的按钮上传文件，或把文件拖到这里' })));
    return;
  }
  var thumbs = [];
  items.forEach(function (it, i) {
    var typ = it.t === 'd' ? 'dir' : ftype(it.n);
    var fi = el('span', { class: 'fi t-' + typ }, icon(ICO[typ]));
    if (it.t === 'f' && it.s > 0 && (typ === 'img' || typ === 'video' || typ === 'audio')) thumbs.push({ fi: fi, it: it });
    var inp = el('input', { type: 'checkbox', 'aria-label': '选择 ' + it.n });
    inp.checked = S.sel.has(it.id);
    inp.onchange = function () { if (inp.checked) S.sel.add(it.id); else S.sel.delete(it.id); syncSel(); };
    var cb = el('label', { class: 'cb', onclick: function (e) { e.stopPropagation(); } }, inp, el('span', { class: 'bx' }, icon('check')));
    var sub = S.mode === 'search' ? it.pp : ((it.t === 'd' ? '' : fmtSize(it.s) + ' · ') + fmtTime(it.m));
    var row = el('div', { class: 'row', style: '--i:' + Math.min(i, 14), onclick: function () { openItem(it); } }, cb,
      el('div', { class: 'nm' }, fi,
        el('div', { class: 'nt' }, el('div', { class: 'n', text: it.n, title: it.n }), el('div', { class: 'sub', text: sub }), S.mode === 'search' ? el('div', { class: 'pp', text: it.pp }) : null)),
      el('div', { class: 'sz', text: it.t === 'd' ? '—' : fmtSize(it.s) }), el('div', { class: 'tm', text: fmtTime(it.m) }));
    S.rows[it.id] = { row: row, inp: inp };
    UI.rows.appendChild(row);
  });
  thumbWatch(thumbs);
}
function syncSel() {
  var n = S.sel.size, total = S.items.length;
  Object.keys(S.rows).forEach(function (id) {
    var r = S.rows[id], on = S.sel.has(id);
    r.inp.checked = on; r.row.classList.toggle('sel', on);
  });
  UI.all.checked = total > 0 && n === total;
  UI.all.classList.toggle('part', n > 0 && n < total);
  UI.cnt.innerHTML = '';
  UI.cnt.appendChild(document.createTextNode(total + '个项目'));
  if (n) UI.cnt.appendChild(el('small', { text: '已选择 ' + n + ' 项' }));
  if (UI.gIdle) UI.gIdle.classList.toggle('hide', n > 0);
  if (UI.gSel) UI.gSel.classList.toggle('hide', n === 0);
  if (UI.bRename) UI.bRename.classList.toggle('off', n !== 1);
}
function selItems() { return S.items.filter(function (x) { return S.sel.has(x.id); }); }
/* ---------- 文件操作 ---------- */
async function opMkdir() {
  var v = await askText('新建文件夹', '', '创建');
  if (!v) return;
  try { await run('正在创建…', function () { return api('mkdir', { json: { parent: S.dir, name: v } }); }); toast('已创建文件夹', 'ok'); reload(); } catch (e) {}
}
async function opRename() {
  var it = selItems()[0]; if (!it) return;
  var v = await askText('重命名', it.n, '确定', it.t === 'f');
  if (!v || v === it.n) return;
  try { await run('正在重命名…', function () { return api('rename', { json: { id: it.id, name: v } }); }); toast('已重命名', 'ok'); reload(); } catch (e) {}
}
async function opMove() { return moveCopy('move', '移动到', '移动到此处', '正在移动…', '已移动'); }
async function opCopy() { return moveCopy('copy', '复制到', '复制到此处', '正在复制…', '已复制'); }
async function moveCopy(kind, title, okText, doing, done) {
  var items = selItems(); if (!items.length) return;
  var ex = new Set(items.filter(function (x) { return x.t === 'd'; }).map(function (x) { return x.id; }));
  var to = await pickFolder(title + '（共 ' + items.length + ' 项）', okText, ex);
  if (!to) return;
  try {
    await run(doing, function () { return api(kind, { json: { ids: items.map(function (x) { return x.id; }), to: to } }); });
    toast(done, 'ok'); reload();
  } catch (e) {}
}
function doDownload(items) {
  if (!items.length) { toast('没有可下载的内容', 'err'); return; }
  var allFiles = items.every(function (x) { return x.t === 'f'; });
  var limit = SPLITS.indexOf(S.cfg.split) >= 0 ? S.cfg.split : 3;
  if (items.length === 1 && allFiles) download(fileURL(items[0].id, true));
  else if (allFiles && items.length <= limit) {
    // 数量不超过设置值：分别创建多个下载任务，不打包（间隔创建，避免被浏览器合并或拦截）
    items.forEach(function (x, i) { setTimeout(function () { download(fileURL(x.id, true)); }, i * 400); });
    toast('已创建 ' + items.length + ' 个下载任务，请留意浏览器下载列表', 'ok', 3200);
  } else { download(zipURL(items.map(function (x) { return x.id; }).join(','))); toast('已开始打包下载，请留意浏览器下载列表', 'ok', 3200); }
}
function opDownload() { doDownload(selItems()); }
/* 删除前检测所选项目是否处于分享中；失败时返回空数组，不影响正常删除 */
async function shareHits(ids) {
  try {
    var c = await api('share/check', { json: { ids: ids } });
    return (c && c.hits) || [];
  } catch (e) { return []; }
}
async function opDelete() {
  var items = selItems(); if (!items.length) return;
  var ids = items.map(function (x) { return x.id; });
  var name = items.length === 1 ? '“' + items[0].n + '”' : '这 ' + items.length + ' 个项目';
  var hits = await shareHits(ids);
  if (!S.ready) return; // 检测期间登录已过期
  var body = el('div', null, el('p', { text: '将永久删除' + name + '（文件夹会连同里面的所有内容一起删除），此操作无法撤销。' }));
  if (hits.length) {
    var names = hits.slice(0, 3).map(function (h) { return '「' + h.title + '」'; }).join('、') + (hits.length > 3 ? ' 等 ' + hits.length + ' 个分享' : '');
    body.appendChild(el('p', { class: 'warn', text: '所选内容正在分享中（' + names + '），删除后对应的分享将一并失效，并同步从“我的分享”中删除记录。' }));
  }
  var ok = await dialog({ title: '确认删除', body: body, ok: '删除', danger: true });
  if (!ok) return;
  try {
    await run('正在删除…', function () { return api('delete', { json: { ids: ids } }); });
    toast(hits.length ? '已删除，对应的分享记录已同步移除' : '已删除', 'ok');
    reload();
  } catch (e) {}
}
/* ================= 分享 ================= */
function shareLink(id) { return location.origin + '/s/' + id; }
function shareText(r) { return '分享：' + r.title + '\n链接：' + shareLink(r.id) + (r.code ? '\n提取码：' + r.code : ''); }
function randCode() {
  var cs = 'abcdefghjkmnpqrstuvwxyz23456789', a = new Uint8Array(6), s = '';
  crypto.getRandomValues(a);
  for (var i = 0; i < a.length; i++) s += cs.charAt(a[i] % cs.length);
  return s;
}
function segment(opts, val, cb) {
  var box = el('div', { class: 'seg full' }), cur = val;
  function paint() { Array.prototype.forEach.call(box.children, function (b) { b.classList.toggle('on', b._v === cur); }); }
  opts.forEach(function (o) {
    var b = el('button', { type: 'button', text: o[1], onclick: function () { cur = o[0]; paint(); if (cb) cb(cur); } });
    b._v = o[0]; box.appendChild(b);
  });
  paint();
  return { el: box, get: function () { return cur; } };
}
function field(label, ctl) { return el('div', { class: 'fld' }, el('span', { class: 'fl', text: label }), ctl); }
async function opShare() {
  var items = selItems(); if (!items.length) return;
  var ti = el('input', { class: 'inp', type: 'text', maxlength: '60', autocomplete: 'off', spellcheck: 'false', placeholder: '给这次分享起个主题' });
  ti.value = items.length === 1 ? items[0].n : items[0].n + ' 等 ' + items.length + ' 项';
  var dseg = segment([[1, '1 天'], [7, '7 天'], [30, '30 天'], [0, '永久有效']], 7);
  var mode = 'random';
  var ci = el('input', { class: 'inp', type: 'text', maxlength: '16', autocomplete: 'off', spellcheck: 'false' });
  var rf = el('button', { class: 'ib', type: 'button', title: '重新生成', 'aria-label': '重新生成', onclick: function () { ci.value = randCode(); } }, icon('refresh'));
  var crow = el('div', { class: 'cprow' }, ci, rf);
  var chint = el('div', { class: 'hint' });
  function setMode(m) {
    mode = m;
    if (m === 'none') { crow.style.display = 'none'; chint.textContent = '任何拿到链接的人都可以访问'; return; }
    crow.style.display = '';
    if (m === 'random') { ci.readOnly = true; rf.style.display = ''; ci.value = randCode(); chint.textContent = '已为你生成提取码，可点击右侧按钮重新生成'; }
    else { ci.readOnly = false; rf.style.display = 'none'; ci.value = ''; ci.placeholder = '4–16 位字母或数字'; chint.textContent = '请输入 4–16 位字母或数字'; ci.focus(); }
  }
  var mseg = segment([['none', '无提取码'], ['random', '随机生成'], ['custom', '自定义']], 'random', setMode);
  setMode('random');
  var body = el('div', null, field('分享主题', ti), field('有效期', dseg.el), field('提取码', el('div', null, mseg.el, el('div', { style: 'height:8px' }), crow, chint)));
  var r = await dialog({
    title: '分享（共 ' + items.length + ' 项）', body: body, ok: '分享', wide: true, focus: ti,
    check: async function () {
      var c = mode === 'none' ? '' : ci.value.trim();
      if (mode !== 'none' && !/^[A-Za-z0-9]{4,16}$/.test(c)) { toast('提取码须为 4–16 位字母或数字', 'err'); ci.focus(); return false; }
      try {
        return await run('正在创建分享…', function () {
          return api('share/create', { json: { ids: items.map(function (x) { return x.id; }), title: ti.value.trim(), days: dseg.get(), code: c } });
        });
      } catch (e) { return false; }
    }
  });
  if (r) showShareResult(r);
}
function cprow(text) {
  var i = el('input', { class: 'inp', readonly: true });
  i.value = text;
  i.addEventListener('focus', function () { i.select(); });
  return el('div', { class: 'cprow' }, i, el('button', { class: 'btn pri', type: 'button', onclick: function () { copyText(text); } }, icon('copy'), '复制'));
}
function showShareResult(r) {
  var kids = [field('分享链接', cprow(shareLink(r.id)))];
  if (r.code) {
    kids.push(field('提取码', cprow(r.code)));
    kids.push(el('button', { class: 'btn', type: 'button', style: 'width:100%;margin-bottom:12px', onclick: function () { copyText(shareText(r)); } }, icon('copy'), '复制链接和提取码'));
  }
  kids.push(el('p', { style: 'font-size:12.5px', text: (r.exp ? '有效期至 ' + fmtTime(r.exp) : '永久有效') + '。可在主界面底部的“我的分享”中查看或删除。' }));
  dialog({ title: '分享已创建', body: el('div', null, kids), ok: '完成', single: true, wide: true });
}
function openPage(title) {
  var v = el('div', { class: 'setv' });
  document.body.appendChild(v);
  var ent = { esc: close, close: function () {} };
  MASKS.push(ent);
  function close() { var i = MASKS.indexOf(ent); if (i >= 0) MASKS.splice(i, 1); v.classList.remove('show'); setTimeout(function () { v.remove(); }, 400); }
  requestAnimationFrame(function () { requestAnimationFrame(function () { v.classList.add('show'); }); });
  var box = el('div', { class: 'sin' }, el('div', { class: 'sh' }, el('button', { class: 'ib', 'aria-label': '返回', onclick: close }, icon('chev')), el('h2', { text: title })));
  v.appendChild(box);
  return { box: box, close: close };
}
async function openShares() {
  var pg = openPage('我的分享');
  var holder = el('div');
  pg.box.appendChild(holder);
  holder.appendChild(el('div', { class: 'skel' }, el('i'), el('i'), el('i')));
  async function refresh() {
    try { var d = await api('share/list'); draw(d.items); }
    catch (e) { holder.innerHTML = ''; holder.appendChild(el('div', { class: 'sc' }, el('div', { class: 'empty' }, icon('alert'), el('div', { text: '加载失败：' + e.message })))); }
  }
  async function del(s) {
    var ok = await confirmBox('删除分享', '将删除分享“' + s.title + '”，该分享链接会立即失效（不会删除原文件）。', '删除', true);
    if (!ok) return;
    try { await run('正在删除…', function () { return api('share/delete', { json: { ids: [s.id] } }); }); toast('已删除分享', 'ok'); refresh(); } catch (e) {}
  }
  function row(s) {
    var link = shareLink(s.id);
    var names = s.count ? s.names.join('、') + (s.count > s.names.length ? ' 等 ' + s.count + ' 项' : '') : '（内容已被删除）';
    return el('div', { class: 'shi' + (s.expired ? ' exp' : '') },
      el('span', { class: 'fi t-dir' }, icon('link')),
      el('div', { class: 'shm' },
        el('div', { class: 'sht' }, el('span', { class: 'n', text: s.title, title: s.title }), el('span', { class: 'tag ' + (s.expired ? 'bad' : 'ok'), text: s.expired ? '已过期' : '有效' })),
        el('div', { class: 'shs', text: '包含：' + names }),
        el('div', { class: 'shs', text: '创建于 ' + fmtTime(s.created) + ' · ' + (s.exp ? '有效期至 ' + fmtTime(s.exp) : '永久有效') + ' · ' + (s.code ? '提取码：' + s.code : '无提取码') }),
        el('a', { class: 'shl', href: link, target: '_blank', rel: 'noopener', text: link })),
      el('div', { class: 'sha' },
        el('button', { class: 'ib', title: s.code ? '复制链接和提取码' : '复制链接', 'aria-label': '复制', onclick: function () { copyText(s.code ? shareText(s) : link); } }, icon('copy')),
        el('button', { class: 'ib danger', title: '删除分享', 'aria-label': '删除分享', onclick: function () { del(s); } }, icon('trash'))));
  }
  function draw(items) {
    holder.innerHTML = '';
    if (!items.length) {
      holder.appendChild(el('div', { class: 'sc' }, el('div', { class: 'empty' }, icon('inbox'), el('div', { text: '还没有分享记录' }),
        el('div', { style: 'font-size:13px;margin-top:4px', text: '在主界面选中文件或文件夹后，点击右下角的分享按钮即可创建' }))));
      return;
    }
    var card = el('div', { class: 'sc' }, el('h3', { text: '共 ' + items.length + ' 条分享记录' }));
    items.forEach(function (s) { card.appendChild(row(s)); });
    holder.appendChild(card);
  }
  refresh();
}
/* ---------- 分享页（访客视图） ---------- */
function showShareError(msg) {
  var app = $('#app'); app.innerHTML = ''; UI = {};
  app.appendChild(el('div', { class: 'login' }, el('div', { class: 'lcard' }, logoNode(), el('h1', { text: '无法访问分享' }), el('div', { class: 'lsub', style: 'margin-bottom:0', text: msg }))));
}
function showShareCode(info) {
  var app = $('#app'); app.innerHTML = ''; UI = {};
  var inp = el('input', { class: 'inp', type: 'text', placeholder: '请输入提取码', autocomplete: 'off', spellcheck: 'false', maxlength: '16' });
  var err = el('div', { class: 'lerr' });
  var btn = el('button', { class: 'btn pri block', type: 'submit', text: '提取文件' });
  var card = el('form', { class: 'lcard' }, logoNode(), el('h1', { text: info.title }), el('div', { class: 'lsub', text: '该分享需要提取码才能访问' }), inp, err, btn);
  card.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (!inp.value.trim()) return;
    btn.disabled = true; err.textContent = '';
    try {
      var r = await fetch('/api/s/verify', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ s: S.share.id, code: inp.value.trim() }) });
      var d = await r.json().catch(function () { return {}; });
      if (!r.ok) throw new Error(d.error || '验证失败');
      card.classList.add('out');
      setTimeout(function () { initShare(S.share.id); }, 320);
    } catch (ex) {
      err.textContent = ex.message; btn.disabled = false;
      card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake'); inp.select();
    }
  });
  app.appendChild(el('div', { class: 'login' }, card));
  document.title = info.title + ' - ' + S.cfg.title;
  setTimeout(function () { inp.focus(); }, 100);
}
async function initShare(sid) {
  S.share = { id: sid }; S.ready = false;
  try {
    var r = await fetch('/api/s/info?s=' + sid, { credentials: 'same-origin' });
    var d = await r.json().catch(function () { return {}; });
    if (!r.ok) { showShareError(d.error || ('请求失败（HTTP ' + r.status + '）')); return; }
    S.share = { id: sid, title: d.title, exp: d.exp, created: d.created };
    if (d.needCode && !d.ok) showShareCode(d); else startShare();
  } catch (e) { showShareError('无法连接服务器，请检查网络后刷新重试'); }
}
function startShare() {
  S.ready = true; S.items = []; S.sel.clear(); S.rows = {}; S.mode = 'dir'; S.dir = 'root';
  var app = $('#app'); app.innerHTML = '';
  UI = {};
  UI.logo = el('div'); UI.title = el('div', { class: 'bt' });
  UI.themeBtn = el('button', { class: 'ib', 'aria-label': '切换主题', onclick: toggleTheme });
  UI.brand = el('div', { class: 'brand', style: 'cursor:default' }, UI.logo, UI.title);
  var hdr = el('header', { class: 'hdr' }, el('div', { class: 'hin' }, UI.brand, el('div', { class: 'hr' }, UI.themeBtn)));
  var info = el('div', { class: 'shinfo' }, el('div', { class: 'shit', text: S.share.title }),
    el('div', { class: 'shis', text: '分享于 ' + fmtTime(S.share.created) + ' · ' + (S.share.exp ? '有效期至 ' + fmtTime(S.share.exp) : '永久有效') }));
  UI.crumb = el('nav', { class: 'crumb' });
  var card = buildCard();
  var main = el('div', { id: 'main' }, hdr, el('div', { class: 'wrap' }, info, UI.crumb, card), el('div', { class: 'foot' }));
  UI.bRename = null;
  UI.gIdle = el('div', { class: 'fg' }, fab('download', '下载全部', function () { doDownload(S.items); }, 'pri', 0));
  UI.gSel = el('div', { class: 'fg hide' }, fab('download', '下载所选', opDownload, 'pri', 0));
  UI.fabs = el('div', { class: 'fabs' }, UI.gIdle, UI.gSel);
  app.appendChild(main); app.appendChild(UI.fabs);
  renderBrand(); applyTheme();
  document.title = S.share.title + ' - ' + S.cfg.title;
  load(hashDir());
}
/* ================= 上传 ================= */
var U = { tasks: [], running: false, dirCache: {}, timer: null, wl: null };
function getThreads() {
  var v = parseInt(ls('gp_threads') || '', 10);
  if (v >= 1 && v <= 6) return v;
  var mem = navigator.deviceMemory || 4, mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  var d = mem >= 8 ? 4 : (mem >= 4 ? 3 : 2);
  return mobile ? Math.min(d, 2) : d;
}
function enqueue(list) {
  if (!list || !list.length) return;
  if (!U.running) U.tasks = [];
  // 去重：同一目录下、相同相对路径/文件名/大小/修改时间，且仍在排队或上传中的任务不再重复创建
  var seen = {};
  U.tasks.forEach(function (t) { if (t.status === 'wait' || t.status === 'up') seen[t.sig] = 1; });
  var fresh = [];
  list.forEach(function (x) {
    var sig = S.dir + '|' + (x.rel || []).join('/') + '|' + x.file.name + '|' + x.file.size + '|' + x.file.lastModified;
    if (seen[sig]) return;
    seen[sig] = 1; x.sig = sig; fresh.push(x);
  });
  if (!fresh.length) return;
  fresh.forEach(function (x) {
    U.tasks.push({ id: uid(), sig: x.sig, file: x.file, name: x.file.name, size: x.file.size, rel: x.rel || [], base: S.dir, status: 'wait', done: 0, loaded: 0, speed: 0, fly: {}, samples: [], err: '' });
  });
  UI.ub.classList.add('show'); UI.ub.classList.remove('min');
  renderTasks();
  runQueue();
}
function taskRow(t) {
  var typ = ftype(t.name);
  var bar = el('i'), stat = el('div', { class: 'us' }), btn = el('button', { class: 'ib sm' });
  var row = el('div', { class: 'ut' }, el('span', { class: 'fi t-' + typ }, icon(ICO[typ])),
    el('div', { class: 'ui' }, el('div', { class: 'un', text: (t.rel.length ? t.rel.join('/') + '/' : '') + t.name, title: t.name }), el('div', { class: 'up' }, bar), stat), btn);
  t.ui = { row: row, bar: bar, stat: stat, btn: btn };
  return row;
}
function renderTasks() {
  UI.ubL.innerHTML = '';
  U.tasks.forEach(function (t) { UI.ubL.appendChild(taskRow(t)); paintTask(t); });
  paintHead();
}
function paintTask(t) {
  var u = t.ui; if (!u) return;
  var pct = t.size ? Math.min(100, t.loaded / t.size * 100) : (t.status === 'ok' ? 100 : 0);
  if (t.status === 'ok') pct = 100;
  u.bar.style.width = pct + '%';
  u.row.className = 'ut s-' + t.status;
  var txt = '';
  if (t.status === 'wait') txt = '等待上传 · 共 ' + fmtSize(t.size);
  else if (t.status === 'up') {
    if (t.finishing) txt = '正在写入仓库… · 共 ' + fmtSize(t.size);
    else {
      var left = t.speed > 0 ? (t.size - t.loaded) / t.speed : NaN;
      txt = '已上传 ' + fmtSize(t.loaded) + ' / ' + fmtSize(t.size) + '（' + pct.toFixed(0) + '%） · ' + (t.speed > 0 ? fmtSize(t.speed) + '/s' : '准备中') + ' · 剩余 ' + fmtEta(left);
    }
  } else if (t.status === 'ok') txt = '已完成 · ' + fmtSize(t.size) + ' / ' + fmtSize(t.size);
  else if (t.status === 'err') txt = '失败：' + t.err + '（已上传 ' + fmtSize(t.loaded) + ' / ' + fmtSize(t.size) + '）';
  u.stat.textContent = txt; u.stat.title = txt;
  var b = u.btn; b.innerHTML = ''; b.onclick = null; b.style.display = '';
  if (t.status === 'wait' || t.status === 'up') { b.appendChild(icon('x')); b.title = '取消'; b.onclick = function () { cancelTask(t); }; }
  else if (t.status === 'err') { b.appendChild(icon('refresh')); b.title = '重试'; b.onclick = function () { t.status = 'wait'; paintTask(t); runQueue(); }; }
  else b.style.display = 'none';
}
function paintTotal() {
  if (!UI.ubS) return;
  var l = 0, tot = 0;
  U.tasks.forEach(function (t) { tot += t.size; l += t.status === 'ok' ? t.size : (t.status === 'up' ? t.loaded : 0); });
  UI.ubS.textContent = U.running ? fmtSize(l) + ' / ' + fmtSize(tot) : '';
}
function paintHead() {
  var tot = U.tasks.length, ok = 0, bad = 0, wait = 0;
  U.tasks.forEach(function (t) { if (t.status === 'ok') ok++; else if (t.status === 'err') bad++; else wait++; });
  var cls = 'ubt', txt;
  if (U.running || wait) txt = '正在上传（' + ok + ' / ' + (ok + bad + wait) + '）';
  else if (!bad) { txt = '全部上传完成'; cls += ' ok'; }
  else if (ok) { txt = '部分上传完成，' + ok + '个成功，' + bad + '个失败'; cls += ' part'; }
  else { txt = '上传失败，' + bad + '个失败'; cls += ' bad'; }
  UI.ubT.className = cls; UI.ubT.innerHTML = '';
  if (U.running || wait) UI.ubT.appendChild(el('div', { class: 'spin', style: 'width:16px;height:16px;border-width:2px' }));
  else if (!bad) UI.ubT.appendChild(icon('check')); else UI.ubT.appendChild(icon('alert'));
  UI.ubT.appendChild(el('span', { text: txt }));
  UI.ubS = el('small', { class: 'ubs' });
  UI.ubT.appendChild(UI.ubS);
  paintTotal();
  UI.ubX.style.display = (U.running || wait) ? 'none' : '';
  UI.uploading = U.running;
}
function cancelTask(t, silent) {
  t.userCancel = true; t.cancel = true; abortFly(t);
  if (t.status === 'wait') t.status = 'cancel';
  if (t.status === 'cancel' || silent) {
    if (t.ui) t.ui.row.remove();
    U.tasks = U.tasks.filter(function (x) { return x !== t; });
    paintHead();
  }
}
function abortFly(t) { Object.keys(t.fly).forEach(function (k) { try { t.fly[k].x.abort(); } catch (e) {} }); }
function tick() {
  var now = Date.now();
  U.tasks.forEach(function (t) {
    if (t.status !== 'up') return;
    var fly = 0; for (var k in t.fly) fly += t.fly[k].f * t.fly[k].len;
    t.loaded = Math.min(t.size, t.done + fly);
    t.samples.push({ t: now, b: t.loaded });
    while (t.samples.length > 2 && now - t.samples[0].t > 4000) t.samples.shift();
    var a = t.samples[0], b = t.samples[t.samples.length - 1];
    t.speed = b.t > a.t ? Math.max(0, (b.b - a.b) / ((b.t - a.t) / 1000)) : 0;
    paintTask(t);
  });
  paintTotal();
}
async function runQueue() {
  if (U.running) return;
  U.running = true; U.dirCache = {}; var okBefore = U.tasks.filter(function (t) { return t.status === 'ok'; }).length;
  U.timer = setInterval(tick, 300);
  try { if (navigator.wakeLock) U.wl = await navigator.wakeLock.request('screen'); } catch (e) {}
  paintHead();
  while (true) {
    var t = U.tasks.find(function (x) { return x.status === 'wait'; });
    if (!t) break;
    await uploadFile(t);
    paintHead();
  }
  U.running = false; clearInterval(U.timer);
  try { if (U.wl) U.wl.release(); } catch (e) {} U.wl = null;
  tick(); paintHead();
  if (U.tasks.filter(function (t) { return t.status === 'ok'; }).length > okBefore && S.ready) reload();
}
window.addEventListener('beforeunload', function (e) { if (U.running) { e.preventDefault(); e.returnValue = ''; } });
async function ensureDirs(base, rel) {
  if (!rel.length) return base;
  var key = base + '/' + rel.join('/');
  if (U.dirCache[key]) return U.dirCache[key];
  var r = await api('upload/dirs', { json: { parent: base, path: rel } });
  U.dirCache[key] = r.id;
  return r.id;
}
function readB64(blob) {
  return new Promise(function (res, rej) {
    var fr = new FileReader();
    fr.onload = function () { var s = fr.result; res(s.slice(s.indexOf(',') + 1)); };
    fr.onerror = function () { rej(fr.error || new Error('读取文件失败')); };
    fr.readAsDataURL(blob);
  });
}
/* 分片 -> base64 文本 Blob：每次只读 3MB 到内存，拼接成浏览器托管的 Blob，JS 堆内存占用很小 */
async function chunkBlob(t, from, to) {
  var PIECE = 3 * 1024 * 1024, out = new Blob([]);
  for (var p = from; p < to; p += PIECE) {
    if (t.cancel) throw new Error('已取消');
    var s = await readB64(t.file.slice(p, Math.min(p + PIECE, to)));
    out = new Blob([out, s]);
  }
  return out;
}
function putBlob(t, i, blob, rawLen) {
  return new Promise(function (res, rej) {
    var x = new XMLHttpRequest();
    x.open('PUT', '/api/upload/blob');
    x.setRequestHeader('Content-Type', 'text/plain');
    t.fly[i] = { x: x, f: 0, len: rawLen };
    x.upload.onprogress = function (e) { if (e.lengthComputable && t.fly[i]) t.fly[i].f = Math.min(e.loaded / e.total, 0.98); };
    x.onload = function () {
      var d = null; try { d = JSON.parse(x.responseText); } catch (e) {}
      if (x.status === 200 && d && d.sha) return res(d.sha);
      var er = new Error((d && d.error) || ('HTTP ' + x.status));
      if (x.status === 401) { er.fatal = true; showLogin(); }
      if (x.status === 400 || x.status === 413) er.fatal = true;
      rej(er);
    };
    x.onerror = function () { rej(new Error('网络错误')); };
    x.onabort = function () { rej(new Error('已取消')); };
    x.send(blob);
  });
}
async function uploadChunk(t, i, from, to) {
  var blob = await chunkBlob(t, from, to);
  for (var a = 0; a < 4; a++) {
    try { return await putBlob(t, i, blob, to - from); }
    catch (e) {
      if (t.cancel || e.fatal || a === 3) throw e;
      if (t.fly[i]) t.fly[i].f = 0;
      await sleep(1200 * Math.pow(2, a) + Math.random() * 600);
    }
  }
}
async function uploadFile(t) {
  t.status = 'up'; t.err = ''; t.cancel = false; t.userCancel = false; t.fail = null; t.done = 0; t.loaded = 0; t.fly = {}; t.samples = []; t.finishing = false; t.speed = 0;
  paintTask(t);
  try {
    var parent = await ensureDirs(t.base, t.rel);
    var n = Math.ceil(t.size / CHUNK), shas = new Array(n), next = 0;
    var worker = async function () {
      while (!t.cancel) {
        var i = next++; if (i >= n) return;
        var from = i * CHUNK, to = Math.min(t.size, from + CHUNK);
        try { shas[i] = await uploadChunk(t, i, from, to); }
        catch (e) { if (!t.fail) t.fail = e; t.cancel = true; abortFly(t); return; }
        t.done += to - from; delete t.fly[i];
      }
    };
    var ws = [], th = Math.max(1, Math.min(getThreads(), n));
    for (var k = 0; k < th; k++) ws.push(worker());
    await Promise.all(ws);
    if (t.userCancel) throw new Error('已取消');
    if (t.fail) throw t.fail;
    t.finishing = true; paintTask(t);
    await api('upload/finish', { json: { id: t.id, parent: parent, name: t.name, size: t.size, shas: shas } });
    thumbFromFile(t.id, t.name, t.file);
    t.status = 'ok'; t.loaded = t.size; t.file = null;
  } catch (e) {
    if (t.userCancel) {
      t.status = 'cancel';
      if (t.ui) t.ui.row.remove();
      U.tasks = U.tasks.filter(function (x) { return x !== t; });
      return;
    }
    t.status = 'err'; t.err = e.message || '上传失败';
  }
  t.fly = {}; paintTask(t);
}
/* ---------- 拖拽上传 ---------- */
var dropBound = false;
function bindDrop() {
  if (dropBound) return; // 只绑定一次，避免重复登录/重新渲染后监听器叠加导致任务被创建多次
  dropBound = true;
  var n = 0;
  function hasFiles(e) { return e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') >= 0; }
  function active() { return S.ready && !S.share && UI.drop; }
  window.addEventListener('dragenter', function (e) { if (!active() || !hasFiles(e)) return; n++; UI.drop.classList.add('show'); });
  window.addEventListener('dragleave', function (e) { if (!active() || !hasFiles(e)) return; n = Math.max(0, n - 1); if (!n) UI.drop.classList.remove('show'); });
  window.addEventListener('dragover', function (e) { if (active() && hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', async function (e) {
    if (!active() || !hasFiles(e)) return;
    e.preventDefault();
    if (e.__gpHandled) return; // 同一个 drop 事件只处理一次
    e.__gpHandled = true;
    n = 0; UI.drop.classList.remove('show');
    var list = await collectDrop(e.dataTransfer.items);
    enqueue(list);
  });
}
async function collectDrop(items) {
  var out = [], entries = [];
  for (var i = 0; i < items.length; i++) {
    var en = items[i].webkitGetAsEntry && items[i].webkitGetAsEntry();
    if (en) entries.push(en);
    else if (items[i].getAsFile) { var f = items[i].getAsFile(); if (f) out.push({ file: f, rel: [] }); }
  }
  async function walk(en, rel) {
    if (en.isFile) { var f = await new Promise(function (r, j) { en.file(r, j); }); out.push({ file: f, rel: rel }); }
    else {
      var rd = en.createReader(), all = [];
      while (true) { var b = await new Promise(function (r, j) { rd.readEntries(r, j); }); if (!b.length) break; all = all.concat(Array.from(b)); }
      for (var c = 0; c < all.length; c++) await walk(all[c], rel.concat(en.name));
    }
  }
  for (var k = 0; k < entries.length; k++) await walk(entries[k], []);
  return out;
}
/* ================= 缩略图 =================
 * 在浏览器里生成：图片缩放、视频取第一帧、音频读取内嵌封面（mp3 / flac / m4a）。
 * 生成结果缓存在本设备的 IndexedDB 中（文件 ID 不会变化内容，因此长期有效），只为进入可视区域的条目生成。 */
var THUMB_SIZE = 128;
var THUMB_MAX_IMG = 25 * 1024 * 1024; // 超过此大小的图片不生成缩略图（避免下载过多数据）
var THUMB_URLS = {}; // 文件ID -> blob: 地址（'' 表示该文件没有缩略图）
var THUMB_FAIL = {}; // 本次访问中临时失败的文件ID，避免反复重试
var TH = { io: null, q: [], run: 0, max: 3 };
var TDB = null;
function tdb() {
  if (!TDB) TDB = new Promise(function (res) {
    try {
      var r = indexedDB.open('gitpan-thumbs', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('t'); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { res(null); };
    } catch (e) { res(null); }
  });
  return TDB;
}
function tReq(mode, fn) {
  return tdb().then(function (db) {
    if (!db) return undefined;
    return new Promise(function (res) {
      try {
        var tx = db.transaction('t', mode), rq = fn(tx.objectStore('t'));
        tx.oncomplete = function () { res(rq && rq.result); };
        tx.onerror = tx.onabort = function () { res(undefined); };
      } catch (e) { res(undefined); }
    });
  });
}
function tGet(id) { return tReq('readonly', function (st) { return st.get(id); }); }
function tPut(id, val) { return tReq('readwrite', function (st) { return st.put(val, id); }); }
function tClear() { return tReq('readwrite', function (st) { return st.clear(); }); }
function thumbReset() {
  Object.keys(THUMB_URLS).forEach(function (k) { if (THUMB_URLS[k]) URL.revokeObjectURL(THUMB_URLS[k]); });
  THUMB_URLS = {}; THUMB_FAIL = {};
}

function thumbable(name) { var t = ftype(name); return t === 'img' || t === 'video' || t === 'audio'; }
function extOf(n) { var i = n.lastIndexOf('.'); return i < 0 ? '' : n.slice(i + 1).toLowerCase(); }
function perm(msg) { var e = new Error(msg); e.perm = true; return e; } // 确定性失败（无封面 / 无法解码），会被缓存
/* 居中裁成正方形并缩小到 THUMB_SIZE */
function toThumb(src, sw, sh) {
  return new Promise(function (res, rej) {
    if (!sw || !sh) { rej(perm('尺寸无效')); return; }
    var c = document.createElement('canvas'); c.width = c.height = THUMB_SIZE;
    var g = c.getContext('2d'), k = Math.max(THUMB_SIZE / sw, THUMB_SIZE / sh), w = sw * k, h = sh * k;
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, (THUMB_SIZE - w) / 2, (THUMB_SIZE - h) / 2, w, h);
    c.toBlob(function (b) { b ? res(b) : rej(new Error('缩略图生成失败')); }, 'image/webp', 0.82);
  });
}
function loadImg(blob) {
  return new Promise(function (res, rej) {
    var u = URL.createObjectURL(blob), im = new Image();
    im.onload = function () { URL.revokeObjectURL(u); res(im); };
    im.onerror = function () { URL.revokeObjectURL(u); rej(perm('图片无法解码')); };
    im.src = u;
  });
}
async function imgThumb(name, src) {
  var blob, sz = src.file ? src.file.size : src.size;
  if (sz > THUMB_MAX_IMG) throw perm('图片过大');
  if (src.file) blob = src.file;
  else {
    var r = await fetch(src.url, { credentials: 'same-origin' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    blob = await r.blob();
  }
  if (extOf(name) === 'svg') blob = new Blob([blob], { type: 'image/svg+xml' });
  var im = await loadImg(blob);
  return toThumb(im, im.naturalWidth || 256, im.naturalHeight || 256);
}
/* 视频：只加载到第一帧就停止下载 */
function videoThumb(src) {
  return new Promise(function (res, rej) {
    var v = document.createElement('video'), url = src.file ? URL.createObjectURL(src.file) : src.url;
    var done = false, tm, seekTm;
    v.muted = true; v.preload = 'auto'; v.playsInline = true; v.setAttribute('playsinline', '');
    function fin(err, blob) {
      if (done) return; done = true; clearTimeout(tm); clearTimeout(seekTm);
      v.onloadeddata = v.onloadedmetadata = v.onseeked = v.onerror = null;
      try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) {}
      if (src.file) URL.revokeObjectURL(url);
      if (err) rej(err); else res(blob);
    }
    function grab() {
      if (done) return;
      if (!v.videoWidth) { fin(perm('没有视频画面')); return; }
      toThumb(v, v.videoWidth, v.videoHeight).then(function (b) { fin(null, b); }, function (e) { fin(e); });
    }
    tm = setTimeout(function () { fin(new Error('视频加载超时')); }, 30000);
    v.onerror = function () { fin(perm('浏览器无法解码该视频')); };
    v.onloadeddata = function () { setTimeout(grab, 40); };
    v.onloadedmetadata = function () {
      // 部分浏览器（如 iOS Safari）不会自动加载首帧：稍后手动定位到开头触发解码
      seekTm = setTimeout(function () { if (!done && v.readyState < 2) { v.onseeked = grab; try { v.currentTime = 0.01; } catch (e) {} } }, 1500);
    };
    v.src = url;
  });
}
/* 按偏移读取文件的一段字节：本地 File 直接切片，远程文件用 Range 请求（只下载需要的部分） */
function rangeReader(src) {
  return async function (off, len) {
    if (src.file) return new Uint8Array(await src.file.slice(off, off + len).arrayBuffer());
    var r = await fetch(src.url, { credentials: 'same-origin', headers: { Range: 'bytes=' + off + '-' + (off + len - 1) } });
    if (r.status === 416) return new Uint8Array(0);
    if (r.status !== 206 && r.status !== 200) throw new Error('HTTP ' + r.status);
    var b = new Uint8Array(await r.arrayBuffer());
    return r.status === 200 ? b.subarray(off, off + len) : b;
  };
}
function u32be(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
function synch(b, o) { return (b[o] & 127) * 2097152 + (b[o + 1] & 127) * 16384 + (b[o + 2] & 127) * 128 + (b[o + 3] & 127); }
function latin(b, s, e) { var t = ''; for (var i = s; i < e && i < b.length; i++) t += String.fromCharCode(b[i]); return t; }
function parseApic(f, v22) {
  var enc = f[0], i = 1, type;
  if (v22) i += 3; else { while (i < f.length && f[i] !== 0) i++; i++; }
  type = f[i]; i++;
  if (enc === 1 || enc === 2) { while (i + 1 < f.length && !(f[i] === 0 && f[i + 1] === 0)) i += 2; i += 2; }
  else { while (i < f.length && f[i] !== 0) i++; i++; }
  if (i >= f.length) return null;
  return { type: type, data: f.subarray(i) };
}
/* MP3：ID3v2 的 APIC（v2.2 为 PIC）帧 */
async function id3Cover(rd) {
  var h = await rd(0, 10);
  if (h.length < 10 || latin(h, 0, 3) !== 'ID3') return null;
  var ver = h[3], flags = h[5], size = synch(h, 6);
  if (size < 10 || size > 16 * 1024 * 1024) return null;
  var d = await rd(10, size);
  if (flags & 0x80) {
    var o = [], k;
    for (k = 0; k < d.length; k++) { o.push(d[k]); if (d[k] === 0xff && d[k + 1] === 0) k++; }
    d = Uint8Array.from(o);
  }
  var p = 0, best = null, idLen = ver === 2 ? 3 : 4, hdLen = ver === 2 ? 6 : 10;
  if (flags & 0x40) p = ver === 4 ? synch(d, 0) : u32be(d, 0) + 4;
  while (p + hdLen <= d.length) {
    if (d[p] === 0) break;
    var id = latin(d, p, p + idLen), fs;
    if (ver === 2) fs = (d[p + 3] << 16) | (d[p + 4] << 8) | d[p + 5];
    else if (ver === 4) fs = synch(d, p + 4);
    else fs = u32be(d, p + 4);
    var s = p + hdLen, e = s + fs;
    if (fs <= 0 || e > d.length) break;
    if (id === 'APIC' || id === 'PIC') {
      var pic = parseApic(d.subarray(s, e), ver === 2);
      if (pic && (!best || (pic.type === 3 && best.type !== 3))) best = pic;
      if (best && best.type === 3) break;
    }
    p = e;
  }
  return best ? best.data : null;
}
/* FLAC：METADATA_BLOCK_PICTURE（块类型 6） */
async function flacCover(rd) {
  var h = await rd(0, 4);
  if (h.length < 4 || latin(h, 0, 4) !== 'fLaC') return null;
  var off = 4, best = null;
  for (var n = 0; n < 64; n++) {
    var b = await rd(off, 4);
    if (b.length < 4) break;
    var type = b[0] & 0x7f, last = b[0] & 0x80, len = (b[1] << 16) | (b[2] << 8) | b[3];
    if (type === 6 && len > 32 && len < 16 * 1024 * 1024) {
      var d = await rd(off + 4, len);
      var pt = u32be(d, 0), p = 8 + u32be(d, 4);
      p += 4 + u32be(d, p); // 描述
      p += 16; // 宽、高、色深、颜色数
      var dl = u32be(d, p); p += 4;
      var img = d.subarray(p, p + dl);
      if (img.length > 16 && (!best || pt === 3)) best = img;
      if (pt === 3 && best) break;
    }
    if (last) break;
    off += 4 + len;
  }
  return best;
}
/* M4A：moov 中的 covr 原子 */
async function mp4Cover(rd, size) {
  var off = 0;
  for (var n = 0; n < 64 && off + 8 <= size; n++) {
    var h = await rd(off, 16);
    if (h.length < 8) break;
    var sz = u32be(h, 0), hd = 8, type = latin(h, 4, 8);
    if (sz === 1) { if (h.length < 16) break; sz = u32be(h, 8) * 4294967296 + u32be(h, 12); hd = 16; }
    else if (sz === 0) sz = size - off;
    if (sz < hd) break;
    if (type === 'moov') {
      if (sz > 32 * 1024 * 1024) return null;
      var m = await rd(off, sz);
      for (var i = 4; i + 28 < m.length; i++) {
        if (m[i] === 0x63 && m[i + 1] === 0x6f && m[i + 2] === 0x76 && m[i + 3] === 0x72) {
          var ds = u32be(m, i + 4);
          if (ds > 16 && latin(m, i + 8, i + 12) === 'data') return m.subarray(i + 20, Math.min(m.length, i + 4 + ds));
        }
      }
      return null;
    }
    off += sz;
  }
  return null;
}
async function audioThumb(name, src) {
  var ext = extOf(name), rd = rangeReader(src), size = src.file ? src.file.size : src.size, raw = null;
  if (ext === 'mp3') raw = await id3Cover(rd);
  else if (ext === 'flac') raw = await flacCover(rd);
  else if (ext === 'm4a') raw = await mp4Cover(rd, size);
  else throw perm('该音频格式不支持读取封面');
  if (!raw || raw.length < 16) throw perm('没有封面');
  var type = raw[0] === 0x89 ? 'image/png' : (raw[0] === 0x47 ? 'image/gif' : (raw[0] === 0x52 ? 'image/webp' : 'image/jpeg'));
  var im = await loadImg(new Blob([raw], { type: type }));
  return toThumb(im, im.naturalWidth, im.naturalHeight);
}
function makeThumb(name, src) {
  var t = ftype(name);
  if (t === 'img') return imgThumb(name, src);
  if (t === 'video') return videoThumb(src);
  if (t === 'audio') return audioThumb(name, src);
  return Promise.reject(perm('类型不支持'));
}
function thumbSet(id, blob) { THUMB_URLS[id] = blob ? URL.createObjectURL(blob) : ''; }
function thumbApply(fi, it) {
  var u = THUMB_URLS[it.id];
  if (!u) return;
  var im = el('img', { alt: '', draggable: 'false' });
  im.onload = function () {
    fi.innerHTML = ''; fi.classList.add('th'); fi.appendChild(im);
    if (ftype(it.n) === 'video') fi.appendChild(el('span', { class: 'vb' }, icon('play')));
  };
  im.src = u;
}
async function thumbShow(fi, it) {
  if (!S.cfg.thumbs || !fi.isConnected) return;
  var u = THUMB_URLS[it.id];
  if (u !== undefined) { if (u) thumbApply(fi, it); return; }
  if (THUMB_FAIL[it.id]) return;
  var rec = await tGet(it.id);
  if (rec && 'b' in rec) { thumbSet(it.id, rec.b); thumbApply(fi, it); return; }
  TH.q.push({ fi: fi, it: it });
  thumbPump();
}
function thumbPump() {
  while (TH.run < TH.max && TH.q.length) {
    var j = TH.q.shift();
    if (!j.fi.isConnected || !S.cfg.thumbs) continue;
    TH.run++;
    thumbWork(j).then(thumbDone, thumbDone);
  }
}
function thumbDone() { TH.run--; thumbPump(); }
async function thumbWork(j) {
  var it = j.it, blob = null;
  try { blob = await makeThumb(it.n, { url: fileURL(it.id), size: it.s }); }
  catch (e) {
    if (!e || !e.perm) { THUMB_FAIL[it.id] = 1; return; }
  }
  tPut(it.id, { b: blob || null, t: Date.now() });
  thumbSet(it.id, blob);
  thumbApply(j.fi, it);
}
/* 渲染文件列表后调用：只为进入可视区域的条目生成缩略图 */
function thumbWatch(list) {
  if (TH.io) TH.io.disconnect();
  TH.q = [];
  if (!S.cfg.thumbs || !list.length) return;
  if (!window.IntersectionObserver) { list.forEach(function (x) { thumbShow(x.fi, x.it); }); return; }
  if (!TH.io) TH.io = new IntersectionObserver(function (es) {
    es.forEach(function (e) {
      if (!e.isIntersecting) return;
      TH.io.unobserve(e.target);
      thumbShow(e.target, e.target._it);
    });
  }, { rootMargin: '200px' });
  list.forEach(function (x) { x.fi._it = x.it; TH.io.observe(x.fi); });
}
/* 上传完成后直接用本地文件生成缩略图，省去再次下载 */
function thumbFromFile(id, name, file) {
  if (!S.cfg.thumbs || !file || !file.size || !thumbable(name)) return;
  makeThumb(name, { file: file, size: file.size }).then(function (b) {
    tPut(id, { b: b || null, t: Date.now() }); thumbSet(id, b);
  }, function (e) { if (e && e.perm) tPut(id, { b: null, t: Date.now() }); });
}
/* ================= 预览 ================= */
/* 音量：记住手动调整后的音量与静音状态（localStorage，仅当前设备） */
function rememberVolume(m) {
  var vol = parseFloat(ls('gp_volume'));
  if (vol >= 0 && vol <= 1) m.volume = vol;
  if (ls('gp_muted') === '1') m.muted = true;
  m.addEventListener('volumechange', function () { ls('gp_volume', String(m.volume)); ls('gp_muted', m.muted ? '1' : '0'); });
}
/* 预览缓存线程数（仅当前设备） */
function previewThreads() {
  var n = parseInt(ls('gp_pthreads') || '', 10);
  if (n >= 2 && n <= 8) return n;
  return /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? 3 : 5;
}
/* 音视频地址：Service Worker 已接管页面时附带 mt 参数，由它拆分成多线程分段下载并缓存 */
function mediaURL(id) {
  var u = fileURL(id);
  return (navigator.serviceWorker && navigator.serviceWorker.controller) ? u + '&mt=' + previewThreads() : u;
}
function openPreview(item) {
  var list = S.items.filter(function (x) { return x.t === 'f' && PREV[ftype(x.n)]; });
  var idx = list.findIndex(function (x) { return x.id === item.id; });
  if (idx < 0) { list = [item]; idx = 0; }
  var m = openMask('pvm');
  var title = el('div', { class: 'pvt' }), body = el('div', { class: 'pvb' });
  var dlBtn = el('button', { class: 'ib', title: '下载', 'aria-label': '下载' }, icon('download'));
  var pv = el('div', { class: 'pv' }, el('div', { class: 'pvh' }, title, dlBtn, el('button', { class: 'ib', title: '关闭', 'aria-label': '关闭', onclick: function () { m.close(); } }, icon('x'))), body);
  m.appendChild(pv);
  m.addEventListener('mousedown', function (e) { if (e.target === m) m.close(); });
  var seq = 0;
  function nav(d) { if (list.length < 2) return; show((idx + d + list.length) % list.length); }
  var prev = el('button', { class: 'nav l', 'aria-label': '上一个', onclick: function () { nav(-1); } }, icon('chev'));
  var next = el('button', { class: 'nav r', 'aria-label': '下一个', onclick: function () { nav(1); } }, icon('chev'));
  function onKey(e) { if (MASKS[MASKS.length - 1] !== m) return; if (e.key === 'ArrowLeft') nav(-1); else if (e.key === 'ArrowRight') nav(1); }
  document.addEventListener('keydown', onKey);
  m.onclose = function () { document.removeEventListener('keydown', onKey); body.innerHTML = ''; };
  function show(i) {
    idx = i; var it = list[i], my = ++seq, typ = ftype(it.n);
    title.textContent = ''; title.appendChild(document.createTextNode(it.n)); title.appendChild(el('small', { text: fmtSize(it.s) + (list.length > 1 ? ' · ' + (i + 1) + ' / ' + list.length : '') }));
    dlBtn.onclick = function () { download(fileURL(it.id, true)); };
    body.innerHTML = '';
    var wrap = el('div', { class: 'pvc' }), spin = el('div', { class: 'pvs' }, el('div', { class: 'spin' }));
    body.appendChild(wrap);
    if (list.length > 1) { body.appendChild(prev); body.appendChild(next); }
    function ready() { if (my !== seq) return; spin.remove(); wrap.classList.add('in'); }
    function fail(msg) { if (my !== seq) return; spin.remove(); wrap.innerHTML = ''; wrap.className = 'pvc info in'; wrap.appendChild(el('p', { text: msg || '无法预览此文件' })); wrap.appendChild(el('button', { class: 'btn pri', style: 'margin-top:12px', onclick: function () { download(fileURL(it.id, true)); } }, icon('download'), '下载文件')); }
    var url = fileURL(it.id);
    if (typ === 'img') {
      body.appendChild(spin);
      var im = el('img', { alt: it.n }); im.onload = ready; im.onerror = function () { fail('图片加载失败'); }; im.src = url; wrap.appendChild(im);
    } else if (typ === 'video') {
      var vd = el('video', { controls: true, playsinline: true, preload: 'auto' });
      rememberVolume(vd);
      vd.onerror = function () { if (my !== seq) return; if (vd.src.indexOf('&mt=') > 0) { vd.src = url; vd.load(); } else fail('浏览器无法播放此视频格式，请下载后观看'); };
      vd.src = mediaURL(it.id); wrap.appendChild(vd); requestAnimationFrame(ready);
    } else if (typ === 'audio') {
      wrap.className = 'pvc info'; wrap.appendChild(el('span', { class: 'fi t-audio' }, icon('music'))); wrap.appendChild(el('p', { text: it.n }));
      var ad = el('audio', { controls: true, preload: 'auto', style: 'width:min(420px,86%);margin-top:14px' });
      rememberVolume(ad);
      ad.onerror = function () { if (my !== seq) return; if (ad.src.indexOf('&mt=') > 0) { ad.src = url; ad.load(); } else fail('浏览器无法播放此音频格式，请下载后收听'); };
      ad.src = mediaURL(it.id); wrap.appendChild(ad); requestAnimationFrame(ready);
    } else if (typ === 'pdf') {
      wrap.appendChild(el('iframe', { src: url, title: it.n })); requestAnimationFrame(ready);
    } else if (typ === 'office') {
      body.appendChild(spin);
      officeSrc(it).then(function (u) {
        if (my !== seq) return;
        var fr = el('iframe', { title: it.n, allowfullscreen: true });
        fr.onload = ready;
        fr.src = 'https://view.officeapps.live.com/op/embed.aspx?src=' + encodeURIComponent(u);
        wrap.appendChild(fr);
        setTimeout(ready, 20000);
      }).catch(function (e) { fail(e.message); });
    } else if (typ === 'txt' || typ === 'code') {
      body.appendChild(spin);
      var LIM = 512 * 1024;
      fetch(url, { headers: { Range: 'bytes=0-' + (LIM - 1) } }).then(function (r) {
        if (!r.ok) throw new Error('读取失败（' + r.status + '）');
        return r.arrayBuffer();
      }).then(function (buf) {
        if (my !== seq) return;
        var pre = el('pre'); pre.textContent = new TextDecoder('utf-8').decode(buf); wrap.appendChild(pre);
        if (it.s > LIM) wrap.appendChild(el('div', { class: 'note', text: '文件较大，仅显示前 512 KB' }));
        ready();
      }).catch(function (e) { fail(e.message); });
    } else {
      wrap.className = 'pvc info in'; wrap.appendChild(el('span', { class: 'fi t-' + typ }, icon(ICO[typ] || 'file'))); wrap.appendChild(el('div', { style: 'font-weight:600;word-break:break-all', text: it.n }));
      wrap.appendChild(el('p', { text: '此类型暂不支持预览 · ' + fmtSize(it.s) }));
      wrap.appendChild(el('button', { class: 'btn pri', style: 'margin-top:12px', onclick: function () { download(fileURL(it.id, true)); } }, icon('download'), '下载文件'));
    }
  }
  show(idx);
}
/* ================= 设置 ================= */
function toggleSwitch(on, cb) {
  var b = el('button', { class: 'sw' + (on ? ' on' : ''), type: 'button', role: 'switch', 'aria-checked': on ? 'true' : 'false' });
  b.set = function (v) { b.classList.toggle('on', v); b.setAttribute('aria-checked', v ? 'true' : 'false'); };
  b.onclick = function () { var v = !b.classList.contains('on'); b.set(v); cb(v, b); };
  return b;
}
function putConfig(patch) { return api('config', { method: 'PUT', json: patch }); }
function absorbCfg(c) {
  if (!c) return;
  if (c.title != null) S.cfg.title = c.title;
  if (c.name != null) S.cfg.name = c.name;
  if (c.logo != null) S.cfg.logo = c.logo;
  if (c.thumbs != null) S.cfg.thumbs = c.thumbs;
  if (c.split != null) S.cfg.split = c.split;
}
async function openSettings() {
  var v = el('div', { class: 'setv' });
  document.body.appendChild(v);
  var ent = { esc: close, close: function () {} };
  MASKS.push(ent);
  function close() { var i = MASKS.indexOf(ent); if (i >= 0) MASKS.splice(i, 1); v.classList.remove('show'); setTimeout(function () { v.remove(); }, 400); }
  requestAnimationFrame(function () { requestAnimationFrame(function () { v.classList.add('show'); }); });
  var statEl = el('div', { class: 'kv', text: '加载中…' }), repoEl = el('div', { class: 'kv', text: '…' });
  var i;

  /* ---- 网站标题（只作用于浏览器标签页） ---- */
  var titleInp = el('input', { class: 'inp', maxlength: '60', placeholder: 'Gitpan' }); titleInp.value = S.cfg.title;
  async function saveTitle() {
    var t = titleInp.value.trim() || 'Gitpan';
    try { var r = await run('正在保存…', function () { return putConfig({ title: t }); }); absorbCfg(r); titleInp.value = S.cfg.title; renderBrand(); toast('网站标题已保存', 'ok'); } catch (e) {}
  }
  titleInp.addEventListener('keydown', function (e) { if (e.key === 'Enter') saveTitle(); });
  /* ---- 网盘名称（只作用于页面左上角 Logo 右侧） ---- */
  var nameInp = el('input', { class: 'inp', maxlength: '60', placeholder: 'Gitpan' }); nameInp.value = S.cfg.name;
  async function saveName() {
    var t = nameInp.value.trim() || 'Gitpan';
    try { var r = await run('正在保存…', function () { return putConfig({ name: t }); }); absorbCfg(r); nameInp.value = S.cfg.name; renderBrand(); toast('网盘名称已保存', 'ok'); } catch (e) {}
  }
  nameInp.addEventListener('keydown', function (e) { if (e.key === 'Enter') saveName(); });
  /* ---- 网站图标（上传后裁剪 / 旋转，确认后才设置） ---- */
  var logoBox = el('div'), logoActs = el('div', { class: 'acts' });
  function paintLogo() {
    var n = logoNode(); logoBox.innerHTML = ''; logoBox.appendChild(n);
    logoActs.innerHTML = '';
    logoActs.appendChild(el('button', { class: 'btn', onclick: function () { lf.click(); } }, icon('upload'), '上传'));
    if (S.cfg.logo) logoActs.appendChild(el('button', { class: 'btn', onclick: rmLogo }, '移除'));
  }
  var lf = el('input', { type: 'file', accept: 'image/*', hidden: true });
  lf.onchange = async function () {
    var f = lf.files[0]; lf.value = ''; if (!f) return;
    try {
      var blob = await cropIcon(f);
      if (!blob) return; // 取消
      var r = await run('正在上传网站图标…', async function () {
        var res = await fetch('/api/logo', { method: 'PUT', headers: { 'Content-Type': 'image/png' }, body: blob });
        var d = await res.json().catch(function () { return {}; });
        if (!res.ok) throw new Error(d.error || '上传失败');
        return d;
      });
      S.cfg.logo = r.logo; paintLogo(); renderBrand(); toast('网站图标已更新', 'ok');
    } catch (e) { if (e && e.message) toast(e.message, 'err'); }
  };
  async function rmLogo() {
    try { await run('正在移除…', function () { return api('logo', { method: 'DELETE' }); }); S.cfg.logo = 0; paintLogo(); renderBrand(); toast('已移除网站图标', 'ok'); } catch (e) {}
  }
  /* ---- 缩略图开关（站点级） ---- */
  var thSw = toggleSwitch(S.cfg.thumbs !== false, async function (on, b) {
    try {
      var r = await run('正在保存…', function () { return putConfig({ thumbs: on }); });
      absorbCfg(r);
      if (S.ready && UI.rows && S.items.length) renderList(false);
      toast(on ? '已开启缩略图' : '已关闭缩略图', 'ok');
    } catch (e) { b.set(!on); }
  });
  /* ---- 上传线程数 / 预览缓存线程数（仅本设备） ---- */
  var thSel = el('select', { class: 'inp' }, el('option', { value: '', text: '自动（推荐）' }));
  for (i = 1; i <= 6; i++) thSel.appendChild(el('option', { value: String(i), text: i + ' 线程' }));
  thSel.value = ls('gp_threads') || '';
  thSel.onchange = function () { ls('gp_threads', thSel.value); };
  var ptSel = el('select', { class: 'inp' }, el('option', { value: '', text: '自动（推荐）' }));
  for (i = 2; i <= 8; i++) ptSel.appendChild(el('option', { value: String(i), text: i + ' 线程' }));
  ptSel.value = ls('gp_pthreads') || '';
  ptSel.onchange = function () { ls('gp_pthreads', ptSel.value); };
  /* ---- 多文件下载：不超过 N 个文件时分别下载，不打包 ---- */
  var splitSel = el('select', { class: 'inp' });
  SPLITS.forEach(function (n) { splitSel.appendChild(el('option', { value: String(n), text: n === 1 ? '关闭（多个文件一律打包）' : '不超过 ' + n + ' 个文件' })); });
  splitSel.value = String(S.cfg.split || 3);
  splitSel.onchange = async function () {
    var n = parseInt(splitSel.value, 10);
    try { var r = await run('正在保存…', function () { return putConfig({ split: n }); }); absorbCfg(r); toast('已保存', 'ok'); }
    catch (e) { splitSel.value = String(S.cfg.split || 3); }
  };
  /* ---- 主题 ---- */
  var seg = el('div', { class: 'seg' });
  [['auto', '自动'], ['light', '浅色'], ['dark', '深色']].forEach(function (o) {
    var b = el('button', { text: o[1], onclick: function () { ls('gp_theme', o[0]); applyTheme(); mark(); } });
    b.dataset.k = o[0]; seg.appendChild(b);
  });
  function mark() { var cur = ls('gp_theme') || 'auto'; Array.prototype.forEach.call(seg.children, function (b) { b.classList.toggle('on', b.dataset.k === cur); }); }
  mark();

  /* ---- 设置项搜索 ---- */
  var secs = [];
  function sec(n, h) {
    var rows = Array.prototype.slice.call(arguments, 2);
    var e = el('div', { class: 'sc', style: '--i:' + n }, el('h3', { text: h }), rows);
    secs.push({ el: e, h: h, rows: rows });
    return e;
  }
  function row(label, hint, ctl, kw) {
    var r = el('div', { class: 'sr' }, el('div', { class: 'sl' }, label, hint ? el('small', { text: hint }) : null), ctl);
    r.dataset.k = (label + ' ' + (hint || '') + ' ' + (kw || '')).toLowerCase();
    return r;
  }
  var sIn = el('input', { type: 'search', placeholder: '搜索设置项', autocomplete: 'off', spellcheck: 'false', 'aria-label': '搜索设置项' });
  var empty = el('div', { class: 'sc', style: 'display:none' }, el('div', { class: 'empty' }, icon('search'), el('div', { text: '没有找到相关设置' })));
  function filt() {
    var q = sIn.value.trim().toLowerCase(), terms = q ? q.split(/\s+/) : [], any = false;
    secs.forEach(function (s) {
      var head = s.h.toLowerCase(), shown = 0;
      s.rows.forEach(function (r) {
        var k = r.dataset.k + ' ' + head, ok = terms.every(function (t) { return k.indexOf(t) >= 0; });
        r.style.display = ok ? '' : 'none';
        if (ok) shown++;
      });
      s.el.style.display = shown ? '' : 'none';
      if (shown) any = true;
    });
    empty.style.display = any ? 'none' : '';
  }
  sIn.addEventListener('input', filt);
  sIn.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && sIn.value) { e.stopPropagation(); sIn.value = ''; filt(); }
  });

  var cacheBtn = el('button', { class: 'btn', onclick: async function () {
    await tClear(); thumbReset();
    if (S.ready && UI.rows && S.items.length) renderList(false);
    toast('已清除本设备上的缩略图缓存', 'ok');
  } }, icon('trash'), '清除');
  var sections = [
    sec(0, '站点',
      row('网站标题', '只显示在浏览器标签页', el('div', { class: 'acts' }, titleInp, el('button', { class: 'btn pri', onclick: saveTitle, text: '保存' })), '标题 浏览器 标签页 title tab'),
      row('网盘名称', '只显示在页面左上角、Logo 右侧', el('div', { class: 'acts' }, nameInp, el('button', { class: 'btn pri', onclick: saveName, text: '保存' })), '名称 左上角 品牌 name'),
      row('网站图标', '上传后可裁剪、旋转为圆形徽标，确认后才会设置；保存在 GitHub 仓库中', el('div', { class: 'acts' }, logoBox, logoActs, lf), '图标 logo favicon 徽标 头像 裁剪 旋转 圆形'),
      row('缩略图', '在文件列表中显示图片、视频（首帧）和音频封面的缩略图', thSw, '缩略图 预览图 封面 图片 视频 音频 thumbnail')),
    sec(1, '上传',
      row('上传线程数', '同时上传的分片数，内存较小的设备建议使用 1–2 个（仅本设备）', thSel, '上传 线程 并发 分片'),
      row('分片大小', null, el('div', { class: 'kv', text: '20 MB（固定）' }), '分片 大小')),
    sec(2, '下载与预览',
      row('多文件下载方式', '同时下载的文件数量不超过该值时，分别创建多个下载任务，不打包为压缩包；包含文件夹时仍会打包', splitSel, '下载 打包 压缩包 zip 拆分 多个 文件 数量'),
      row('预览缓存线程数', '预览音频 / 视频时的多线程下载缓存，减少卡顿（仅本设备）', ptSel, '预览 播放 音频 视频 缓存 多线程 卡顿 加载')),
    sec(3, '外观', row('主题', null, seg, '主题 深色 浅色 夜间 暗色 theme')),
    sec(4, '存储',
      row('GitHub 仓库', null, repoEl, '仓库 github repo'),
      row('已存储', null, statEl, '容量 用量 文件 大小'),
      row('缩略图缓存', '缩略图保存在本设备浏览器中；清除后会在需要时重新生成', cacheBtn, '缩略图 缓存 清除 清理')),
    sec(5, '账户', row('退出登录', '退出后需要重新输入密码', el('button', { class: 'btn', onclick: async function () { await fetch('/api/logout', { method: 'POST' }); close(); showLogin(); } }, icon('logout'), '退出'), '退出 登出 密码 logout'))
  ];
  var head = el('div', { class: 'sh' }, el('button', { class: 'ib', 'aria-label': '返回', onclick: close }, icon('chev')), el('h2', { text: '设置' }),
    el('label', { class: 'ssb' }, icon('search'), sIn));
  v.appendChild(el('div', { class: 'sin' }, head, sections, empty));
  paintLogo();
  try {
    var c = await api('config');
    absorbCfg(c); renderBrand(); paintLogo();
    titleInp.value = S.cfg.title; nameInp.value = S.cfg.name; thSw.set(S.cfg.thumbs !== false); splitSel.value = String(S.cfg.split || 3);
    repoEl.textContent = c.repo + '（' + c.branch + '）';
    statEl.textContent = c.stats.files + ' 个文件 · ' + c.stats.folders + ' 个文件夹 · ' + fmtSize(c.stats.bytes);
  } catch (e) { statEl.textContent = '加载失败'; }
}
/* ---------- 网站图标：裁剪 / 旋转 ---------- */
async function cropIcon(file) {
  var url = URL.createObjectURL(file), im = new Image();
  try {
    await new Promise(function (res, rej) { im.onload = res; im.onerror = function () { rej(new Error('无法读取这张图片')); }; im.src = url; });
  } catch (e) { URL.revokeObjectURL(url); throw e; }
  var iw = im.naturalWidth || 256, ih = im.naturalHeight || 256;
  var K = 480, DP = K * 0.8, OUT = 256; // 预览画布边长 / 预览圆直径 / 输出边长
  var st = { x: 0, y: 0, z: 1, r: 0 }; // 偏移（以圆直径为单位）、缩放、旋转角度
  var cv = el('canvas', { class: 'crop-cv', width: K, height: K });
  var g = cv.getContext('2d');
  g.imageSmoothingQuality = 'high';
  function place(c, cx, cy, D) {
    c.translate(cx + st.x * D, cy + st.y * D);
    c.rotate(st.r * Math.PI / 180);
    var sc = D / Math.min(iw, ih) * st.z;
    c.scale(sc, sc);
    c.drawImage(im, -iw / 2, -ih / 2, iw, ih);
  }
  function paint() {
    g.clearRect(0, 0, K, K);
    g.fillStyle = '#10141b'; g.fillRect(0, 0, K, K);
    // 圆内用棋盘格表示透明区域
    g.save(); g.beginPath(); g.arc(K / 2, K / 2, DP / 2, 0, Math.PI * 2); g.clip();
    for (var yy = 0; yy < K; yy += 20) for (var xx = 0; xx < K; xx += 20) { g.fillStyle = ((xx + yy) / 20) % 2 ? '#2a303c' : '#343b48'; g.fillRect(xx, yy, 20, 20); }
    g.restore();
    g.save(); place(g, K / 2, K / 2, DP); g.restore();
    g.save(); g.fillStyle = 'rgba(8,10,14,.62)'; g.beginPath(); g.rect(0, 0, K, K); g.arc(K / 2, K / 2, DP / 2, 0, Math.PI * 2); g.fill('evenodd'); g.restore();
    g.save(); g.strokeStyle = 'rgba(255,255,255,.92)'; g.lineWidth = 2; g.beginPath(); g.arc(K / 2, K / 2, DP / 2, 0, Math.PI * 2); g.stroke(); g.restore();
  }
  var zIn = el('input', { type: 'range', min: '20', max: '500', step: '1', value: '100', 'aria-label': '缩放' });
  var rIn = el('input', { type: 'range', min: '-180', max: '180', step: '1', value: '0', 'aria-label': '旋转' });
  var zVal = el('span', { class: 'cv', text: '100%' }), rVal = el('span', { class: 'cv', text: '0°' });
  function sync() {
    zIn.value = Math.round(st.z * 100); zVal.textContent = Math.round(st.z * 100) + '%';
    rIn.value = Math.round(st.r); rVal.textContent = Math.round(st.r) + '°';
    paint();
  }
  function setZ(z) { st.z = Math.max(0.2, Math.min(5, z)); sync(); }
  function setR(r) { st.r = ((r + 180) % 360 + 360) % 360 - 180; sync(); }
  zIn.oninput = function () { setZ(zIn.value / 100); };
  rIn.oninput = function () { setR(+rIn.value); };
  // 拖动平移 / 双指缩放 / 滚轮缩放
  var ptrs = {};
  cv.addEventListener('pointerdown', function (e) {
    ptrs[e.pointerId] = { x: e.clientX, y: e.clientY };
    try { cv.setPointerCapture(e.pointerId); } catch (_) {}
    cv.classList.add('grab');
  });
  cv.addEventListener('pointermove', function (e) {
    var p = ptrs[e.pointerId]; if (!p) return;
    var ids = Object.keys(ptrs);
    if (ids.length >= 2) {
      var a = ptrs[ids[0]], b = ptrs[ids[1]], d0 = Math.hypot(a.x - b.x, a.y - b.y);
      p.x = e.clientX; p.y = e.clientY;
      var d1 = Math.hypot(a.x - b.x, a.y - b.y);
      if (d0 > 0 && d1 > 0) setZ(st.z * d1 / d0);
    } else {
      var rc = cv.getBoundingClientRect(), k = K / rc.width / DP;
      st.x += (e.clientX - p.x) * k; st.y += (e.clientY - p.y) * k;
      p.x = e.clientX; p.y = e.clientY; paint();
    }
  });
  function endPtr(e) { delete ptrs[e.pointerId]; if (!Object.keys(ptrs).length) cv.classList.remove('grab'); }
  cv.addEventListener('pointerup', endPtr); cv.addEventListener('pointercancel', endPtr);
  cv.addEventListener('wheel', function (e) { e.preventDefault(); setZ(st.z * Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
  var box = el('div', { class: 'crop' }, cv,
    el('div', { class: 'cr-hint', text: '拖动图片调整位置，滚轮 / 双指缩放；圆圈内即为最终的圆形图标' }),
    el('div', { class: 'cr-row' }, el('span', { class: 'cl', text: '缩放' }), zIn, zVal),
    el('div', { class: 'cr-row' }, el('span', { class: 'cl', text: '旋转' }), rIn, rVal),
    el('div', { class: 'cr-btns' },
      el('button', { class: 'btn', type: 'button', onclick: function () { setR(st.r - 90); } }, icon('rotccw'), '向左 90°'),
      el('button', { class: 'btn', type: 'button', onclick: function () { setR(st.r + 90); } }, icon('rotcw'), '向右 90°'),
      el('button', { class: 'btn', type: 'button', onclick: function () { st.x = st.y = 0; st.z = 1; st.r = 0; sync(); } }, icon('refresh'), '重置')));
  sync();
  var blob = await dialog({
    title: '裁剪网站图标', body: box, ok: '确认并设置', wide: true,
    check: function () {
      return new Promise(function (res) {
        var o = document.createElement('canvas'); o.width = o.height = OUT;
        var c = o.getContext('2d'); c.imageSmoothingQuality = 'high';
        c.beginPath(); c.arc(OUT / 2, OUT / 2, OUT / 2, 0, Math.PI * 2); c.clip();
        place(c, OUT / 2, OUT / 2, OUT);
        o.toBlob(function (b) { if (!b) toast('图片处理失败', 'err'); res(b || false); }, 'image/png');
      });
    }
  });
  URL.revokeObjectURL(url);
  return blob || null;
}
/* ================= 启动 ================= */
(async function init() {
  try {
    var r = await fetch('/api/public', { credentials: 'same-origin' });
    var d = await r.json().catch(function () { return null; });
    if (!d) throw new Error('接口返回异常（HTTP ' + r.status + '）。若为 404，请确认已部署最新版 worker.js，并通过 Worker 的域名访问。');
    if (d.setup && d.setup.length) { showSetup(d.setup); return; }
    S.cfg.title = d.title || 'Gitpan'; S.cfg.name = d.name != null ? d.name : S.cfg.title; S.cfg.logo = d.logo || 0; S.cfg.thumbs = d.thumbs !== false; S.cfg.split = d.split || 3;
    try { if ('serviceWorker' in navigator) navigator.serviceWorker.register('/gp-sw.js', { scope: '/' }).catch(function () {}); } catch (e) {}
    if (d.warn) setTimeout(function () { toast(d.warn, 'err', 6000); }, 400);
    setMeta();
    var sm = /^\/s\/([0-9a-f]{16})\/?$/.exec(location.pathname);
    if (sm) { initShare(sm[1]); return; }
    if (d.authed) startApp(); else showLogin();
  } catch (e) {
    $('#app').appendChild(el('div', { class: 'setup' }, el('h1', { text: '无法连接服务器' }), el('p', { class: 'lsub', style: 'margin-top:8px;line-height:1.7', text: (e && e.message) || '请检查网络后刷新重试。' })));
  }
})();
})();
</script>
</body>
</html>`;
