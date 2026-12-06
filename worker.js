/*!
 * Gitpan 0.1.4b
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
const VERSION = '0.1.4b';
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
    if (fl && !fl.run.aborted) { // 已有请求正在下载这个块：合并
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
    const files = [];
    const kill = (id) => {
      const e = ix.items[id];
      if (!e) return;
      if (e.t === 'f') files.push(e.id);
      if (e.t === 'f') for (let i = 0; i < e.c; i++) tx.tree.push({ path: chunkPath(e.id, i), mode: '100644', type: 'blob', sha: null });
      else (cm.get(id) || []).forEach((c) => kill(c.id));
      delete ix.items[id];
    };
    ids.forEach(kill);
    return { shares: hits.length, files };
  });
  purgeMedia(info.files || []);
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
/** 文件读取失败 → 带 requestId 的 JSON 错误（响应头发出之前就能报错，浏览器不会看到被中途掐断的流） */
function failResp(env, rq, err) {
  if (err && err.cancelled) { mstat.streamCancel++; }
  if (!(err instanceof HttpError)) err = herr(502, '读取文件失败：' + String((err && err.message) || err).slice(0, 120), 'internal');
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
    if (status === 206 && len <= MEDIA.MAX_RANGE) {
      // 小范围：块缓存（命中不访问 GitHub；缺失的块合并成一次上游 Range 请求）。全部块就绪后才发响应头。
      const plan = planRange(env, ctx, e, start, end, rq);
      mstat.reqCached++;
      rq.cache = plan.miss ? (plan.hit || plan.join ? 'partial' : 'miss') : 'hit';
      h['X-Gp-Cache'] = rq.cache;
      try { await readyAll(plan); } catch (err) { leaseRelease(plan.lease); throw err; }
      const { readable, writable } = new FixedLengthStream(len);
      ctx.waitUntil(writeRange(env, plan, writable, rq, len));
      return new Response(readable, { status, headers: h });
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
  const [shares, index] = await Promise.all([loadShares(R.env, head), loadIndexRO(R.env, head)]);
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

/** 自定义播放器（MSE + WebCodecs）：由 scripts/build-worker.mjs 从 src/player 打包生成，不含任何密钥 */
const PLAYER_JS = "\"use strict\";(()=>{var Hp=Object.create;var ls=Object.defineProperty;var qp=Object.getOwnPropertyDescriptor;var Lp=Object.getOwnPropertyNames;var Gp=Object.getPrototypeOf,Yp=Object.prototype.hasOwnProperty;var Vp=(t,e,a)=>e in t?ls(t,e,{enumerable:!0,configurable:!0,writable:!0,value:a}):t[e]=a;var ve=(t,e)=>()=>{try{return e||t((e={exports:{}}).exports,e),e.exports}catch(a){throw e=0,a}};var jp=(t,e,a,n)=>{if(e&&typeof e==\"object\"||typeof e==\"function\")for(let i of Lp(e))!Yp.call(t,i)&&i!==a&&ls(t,i,{get:()=>e[i],enumerable:!(n=qp(e,i))||n.enumerable});return t};var ft=(t,e,a)=>(a=t!=null?Hp(Gp(t)):{},jp(e||!t||!t.__esModule?ls(a,\"default\",{value:t,enumerable:!0}):a,t));var f=(t,e,a)=>Vp(t,typeof e!=\"symbol\"?e+\"\":e,a);var hc=ve(at=>{\"use strict\";function os(t,e){var a=t.length;t.push(e);t:for(;0<a;){var n=a-1>>>1,i=t[n];if(0<el(i,e))t[n]=e,t[a]=i,a=n;else break t}}function ge(t){return t.length===0?null:t[0]}function nl(t){if(t.length===0)return null;var e=t[0],a=t.pop();if(a!==e){t[0]=a;t:for(var n=0,i=t.length,l=i>>>1;n<l;){var u=2*(n+1)-1,s=t[u],r=u+1,o=t[r];if(0>el(s,a))r<i&&0>el(o,s)?(t[n]=o,t[r]=a,n=r):(t[n]=s,t[u]=a,n=u);else if(r<i&&0>el(o,a))t[n]=o,t[r]=a,n=r;else break t}}return e}function el(t,e){var a=t.sortIndex-e.sortIndex;return a!==0?a:t.id-e.id}at.unstable_now=void 0;typeof performance==\"object\"&&typeof performance.now==\"function\"?(ic=performance,at.unstable_now=function(){return ic.now()}):(us=Date,lc=us.now(),at.unstable_now=function(){return us.now()-lc});var ic,us,lc,we=[],Je=[],Qp=1,ee=null,Ct=3,cs=!1,Jn=!1,Fn=!1,fs=!1,rc=typeof setTimeout==\"function\"?setTimeout:null,oc=typeof clearTimeout==\"function\"?clearTimeout:null,uc=typeof setImmediate<\"u\"?setImmediate:null;function al(t){for(var e=ge(Je);e!==null;){if(e.callback===null)nl(Je);else if(e.startTime<=t)nl(Je),e.sortIndex=e.expirationTime,os(we,e);else break;e=ge(Je)}}function ds(t){if(Fn=!1,al(t),!Jn)if(ge(we)!==null)Jn=!0,$a||($a=!0,Pa());else{var e=ge(Je);e!==null&&hs(ds,e.startTime-t)}}var $a=!1,Pn=-1,cc=5,fc=-1;function dc(){return fs?!0:!(at.unstable_now()-fc<cc)}function ss(){if(fs=!1,$a){var t=at.unstable_now();fc=t;var e=!0;try{t:{Jn=!1,Fn&&(Fn=!1,oc(Pn),Pn=-1),cs=!0;var a=Ct;try{e:{for(al(t),ee=ge(we);ee!==null&&!(ee.expirationTime>t&&dc());){var n=ee.callback;if(typeof n==\"function\"){ee.callback=null,Ct=ee.priorityLevel;var i=n(ee.expirationTime<=t);if(t=at.unstable_now(),typeof i==\"function\"){ee.callback=i,al(t),e=!0;break e}ee===ge(we)&&nl(we),al(t)}else nl(we);ee=ge(we)}if(ee!==null)e=!0;else{var l=ge(Je);l!==null&&hs(ds,l.startTime-t),e=!1}}break t}finally{ee=null,Ct=a,cs=!1}e=void 0}}finally{e?Pa():$a=!1}}}var Pa;typeof uc==\"function\"?Pa=function(){uc(ss)}:typeof MessageChannel<\"u\"?(rs=new MessageChannel,sc=rs.port2,rs.port1.onmessage=ss,Pa=function(){sc.postMessage(null)}):Pa=function(){rc(ss,0)};var rs,sc;function hs(t,e){Pn=rc(function(){t(at.unstable_now())},e)}at.unstable_IdlePriority=5;at.unstable_ImmediatePriority=1;at.unstable_LowPriority=4;at.unstable_NormalPriority=3;at.unstable_Profiling=null;at.unstable_UserBlockingPriority=2;at.unstable_cancelCallback=function(t){t.callback=null};at.unstable_forceFrameRate=function(t){0>t||125<t?console.error(\"forceFrameRate takes a positive int between 0 and 125, forcing frame rates higher than 125 fps is not supported\"):cc=0<t?Math.floor(1e3/t):5};at.unstable_getCurrentPriorityLevel=function(){return Ct};at.unstable_next=function(t){switch(Ct){case 1:case 2:case 3:var e=3;break;default:e=Ct}var a=Ct;Ct=e;try{return t()}finally{Ct=a}};at.unstable_requestPaint=function(){fs=!0};at.unstable_runWithPriority=function(t,e){switch(t){case 1:case 2:case 3:case 4:case 5:break;default:t=3}var a=Ct;Ct=t;try{return e()}finally{Ct=a}};at.unstable_scheduleCallback=function(t,e,a){var n=at.unstable_now();switch(typeof a==\"object\"&&a!==null?(a=a.delay,a=typeof a==\"number\"&&0<a?n+a:n):a=n,t){case 1:var i=-1;break;case 2:i=250;break;case 5:i=1073741823;break;case 4:i=1e4;break;default:i=5e3}return i=a+i,t={id:Qp++,callback:e,priorityLevel:t,startTime:a,expirationTime:i,sortIndex:-1},a>n?(t.sortIndex=a,os(Je,t),ge(we)===null&&t===ge(Je)&&(Fn?(oc(Pn),Pn=-1):Fn=!0,hs(ds,a-n))):(t.sortIndex=i,os(we,t),Jn||cs||(Jn=!0,$a||($a=!0,Pa()))),t};at.unstable_shouldYield=dc;at.unstable_wrapCallback=function(t){var e=Ct;return function(){var a=Ct;Ct=e;try{return t.apply(this,arguments)}finally{Ct=a}}}});var pc=ve((hg,mc)=>{\"use strict\";mc.exports=hc()});var xc=ve(U=>{\"use strict\";var ys=Symbol.for(\"react.transitional.element\"),Xp=Symbol.for(\"react.portal\"),Zp=Symbol.for(\"react.fragment\"),Kp=Symbol.for(\"react.strict_mode\"),Jp=Symbol.for(\"react.profiler\"),Fp=Symbol.for(\"react.consumer\"),Pp=Symbol.for(\"react.context\"),$p=Symbol.for(\"react.forward_ref\"),Wp=Symbol.for(\"react.suspense\"),Ip=Symbol.for(\"react.memo\"),Sc=Symbol.for(\"react.lazy\"),t0=Symbol.for(\"react.activity\"),yc=Symbol.iterator;function e0(t){return t===null||typeof t!=\"object\"?null:(t=yc&&t[yc]||t[\"@@iterator\"],typeof t==\"function\"?t:null)}var Tc={isMounted:function(){return!1},enqueueForceUpdate:function(){},enqueueReplaceState:function(){},enqueueSetState:function(){}},Ec=Object.assign,Mc={};function Ia(t,e,a){this.props=t,this.context=e,this.refs=Mc,this.updater=a||Tc}Ia.prototype.isReactComponent={};Ia.prototype.setState=function(t,e){if(typeof t!=\"object\"&&typeof t!=\"function\"&&t!=null)throw Error(\"takes an object of state variables to update or a function which returns an object of state variables.\");this.updater.enqueueSetState(this,t,e,\"setState\")};Ia.prototype.forceUpdate=function(t){this.updater.enqueueForceUpdate(this,t,\"forceUpdate\")};function kc(){}kc.prototype=Ia.prototype;function vs(t,e,a){this.props=t,this.context=e,this.refs=Mc,this.updater=a||Tc}var gs=vs.prototype=new kc;gs.constructor=vs;Ec(gs,Ia.prototype);gs.isPureReactComponent=!0;var vc=Array.isArray;function ps(){}var $={H:null,A:null,T:null,S:null},Ac=Object.prototype.hasOwnProperty;function bs(t,e,a){var n=a.ref;return{$$typeof:ys,type:t,key:e,ref:n!==void 0?n:null,props:a}}function a0(t,e){return bs(t.type,e,t.props)}function Ss(t){return typeof t==\"object\"&&t!==null&&t.$$typeof===ys}function n0(t){var e={\"=\":\"=0\",\":\":\"=2\"};return\"$\"+t.replace(/[=:]/g,function(a){return e[a]})}var gc=/\\/+/g;function ms(t,e){return typeof t==\"object\"&&t!==null&&t.key!=null?n0(\"\"+t.key):e.toString(36)}function i0(t){switch(t.status){case\"fulfilled\":return t.value;case\"rejected\":throw t.reason;default:switch(typeof t.status==\"string\"?t.then(ps,ps):(t.status=\"pending\",t.then(function(e){t.status===\"pending\"&&(t.status=\"fulfilled\",t.value=e)},function(e){t.status===\"pending\"&&(t.status=\"rejected\",t.reason=e)})),t.status){case\"fulfilled\":return t.value;case\"rejected\":throw t.reason}}throw t}function Wa(t,e,a,n,i){var l=typeof t;(l===\"undefined\"||l===\"boolean\")&&(t=null);var u=!1;if(t===null)u=!0;else switch(l){case\"bigint\":case\"string\":case\"number\":u=!0;break;case\"object\":switch(t.$$typeof){case ys:case Xp:u=!0;break;case Sc:return u=t._init,Wa(u(t._payload),e,a,n,i)}}if(u)return i=i(t),u=n===\"\"?\".\"+ms(t,0):n,vc(i)?(a=\"\",u!=null&&(a=u.replace(gc,\"$&/\")+\"/\"),Wa(i,e,a,\"\",function(o){return o})):i!=null&&(Ss(i)&&(i=a0(i,a+(i.key==null||t&&t.key===i.key?\"\":(\"\"+i.key).replace(gc,\"$&/\")+\"/\")+u)),e.push(i)),1;u=0;var s=n===\"\"?\".\":n+\":\";if(vc(t))for(var r=0;r<t.length;r++)n=t[r],l=s+ms(n,r),u+=Wa(n,e,a,l,i);else if(r=e0(t),typeof r==\"function\")for(t=r.call(t),r=0;!(n=t.next()).done;)n=n.value,l=s+ms(n,r++),u+=Wa(n,e,a,l,i);else if(l===\"object\"){if(typeof t.then==\"function\")return Wa(i0(t),e,a,n,i);throw e=String(t),Error(\"Objects are not valid as a React child (found: \"+(e===\"[object Object]\"?\"object with keys {\"+Object.keys(t).join(\", \")+\"}\":e)+\"). If you meant to render a collection of children, use an array instead.\")}return u}function il(t,e,a){if(t==null)return t;var n=[],i=0;return Wa(t,n,\"\",\"\",function(l){return e.call(a,l,i++)}),n}function l0(t){if(t._status===-1){var e=t._result;e=e(),e.then(function(a){(t._status===0||t._status===-1)&&(t._status=1,t._result=a)},function(a){(t._status===0||t._status===-1)&&(t._status=2,t._result=a)}),t._status===-1&&(t._status=0,t._result=e)}if(t._status===1)return t._result.default;throw t._result}var bc=typeof reportError==\"function\"?reportError:function(t){if(typeof window==\"object\"&&typeof window.ErrorEvent==\"function\"){var e=new window.ErrorEvent(\"error\",{bubbles:!0,cancelable:!0,message:typeof t==\"object\"&&t!==null&&typeof t.message==\"string\"?String(t.message):String(t),error:t});if(!window.dispatchEvent(e))return}else if(typeof process==\"object\"&&typeof process.emit==\"function\"){process.emit(\"uncaughtException\",t);return}console.error(t)},u0={map:il,forEach:function(t,e,a){il(t,function(){e.apply(this,arguments)},a)},count:function(t){var e=0;return il(t,function(){e++}),e},toArray:function(t){return il(t,function(e){return e})||[]},only:function(t){if(!Ss(t))throw Error(\"React.Children.only expected to receive a single React element child.\");return t}};U.Activity=t0;U.Children=u0;U.Component=Ia;U.Fragment=Zp;U.Profiler=Jp;U.PureComponent=vs;U.StrictMode=Kp;U.Suspense=Wp;U.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE=$;U.__COMPILER_RUNTIME={__proto__:null,c:function(t){return $.H.useMemoCache(t)}};U.cache=function(t){return function(){return t.apply(null,arguments)}};U.cacheSignal=function(){return null};U.cloneElement=function(t,e,a){if(t==null)throw Error(\"The argument must be a React element, but you passed \"+t+\".\");var n=Ec({},t.props),i=t.key;if(e!=null)for(l in e.key!==void 0&&(i=\"\"+e.key),e)!Ac.call(e,l)||l===\"key\"||l===\"__self\"||l===\"__source\"||l===\"ref\"&&e.ref===void 0||(n[l]=e[l]);var l=arguments.length-2;if(l===1)n.children=a;else if(1<l){for(var u=Array(l),s=0;s<l;s++)u[s]=arguments[s+2];n.children=u}return bs(t.type,i,n)};U.createContext=function(t){return t={$$typeof:Pp,_currentValue:t,_currentValue2:t,_threadCount:0,Provider:null,Consumer:null},t.Provider=t,t.Consumer={$$typeof:Fp,_context:t},t};U.createElement=function(t,e,a){var n,i={},l=null;if(e!=null)for(n in e.key!==void 0&&(l=\"\"+e.key),e)Ac.call(e,n)&&n!==\"key\"&&n!==\"__self\"&&n!==\"__source\"&&(i[n]=e[n]);var u=arguments.length-2;if(u===1)i.children=a;else if(1<u){for(var s=Array(u),r=0;r<u;r++)s[r]=arguments[r+2];i.children=s}if(t&&t.defaultProps)for(n in u=t.defaultProps,u)i[n]===void 0&&(i[n]=u[n]);return bs(t,l,i)};U.createRef=function(){return{current:null}};U.forwardRef=function(t){return{$$typeof:$p,render:t}};U.isValidElement=Ss;U.lazy=function(t){return{$$typeof:Sc,_payload:{_status:-1,_result:t},_init:l0}};U.memo=function(t,e){return{$$typeof:Ip,type:t,compare:e===void 0?null:e}};U.startTransition=function(t){var e=$.T,a={};$.T=a;try{var n=t(),i=$.S;i!==null&&i(a,n),typeof n==\"object\"&&n!==null&&typeof n.then==\"function\"&&n.then(ps,bc)}catch(l){bc(l)}finally{e!==null&&a.types!==null&&(e.types=a.types),$.T=e}};U.unstable_useCacheRefresh=function(){return $.H.useCacheRefresh()};U.use=function(t){return $.H.use(t)};U.useActionState=function(t,e,a){return $.H.useActionState(t,e,a)};U.useCallback=function(t,e){return $.H.useCallback(t,e)};U.useContext=function(t){return $.H.useContext(t)};U.useDebugValue=function(){};U.useDeferredValue=function(t,e){return $.H.useDeferredValue(t,e)};U.useEffect=function(t,e){return $.H.useEffect(t,e)};U.useEffectEvent=function(t){return $.H.useEffectEvent(t)};U.useId=function(){return $.H.useId()};U.useImperativeHandle=function(t,e,a){return $.H.useImperativeHandle(t,e,a)};U.useInsertionEffect=function(t,e){return $.H.useInsertionEffect(t,e)};U.useLayoutEffect=function(t,e){return $.H.useLayoutEffect(t,e)};U.useMemo=function(t,e){return $.H.useMemo(t,e)};U.useOptimistic=function(t,e){return $.H.useOptimistic(t,e)};U.useReducer=function(t,e,a){return $.H.useReducer(t,e,a)};U.useRef=function(t){return $.H.useRef(t)};U.useState=function(t){return $.H.useState(t)};U.useSyncExternalStore=function(t,e,a){return $.H.useSyncExternalStore(t,e,a)};U.useTransition=function(){return $.H.useTransition()};U.version=\"19.2.6\"});var tn=ve((pg,wc)=>{\"use strict\";wc.exports=xc()});var Cc=ve(Ut=>{\"use strict\";var s0=tn();function zc(t){var e=\"https://react.dev/errors/\"+t;if(1<arguments.length){e+=\"?args[]=\"+encodeURIComponent(arguments[1]);for(var a=2;a<arguments.length;a++)e+=\"&args[]=\"+encodeURIComponent(arguments[a])}return\"Minified React error #\"+t+\"; visit \"+e+\" for the full message or use the non-minified dev environment for full errors and additional helpful warnings.\"}function Fe(){}var Ot={d:{f:Fe,r:function(){throw Error(zc(522))},D:Fe,C:Fe,L:Fe,m:Fe,X:Fe,S:Fe,M:Fe},p:0,findDOMNode:null},r0=Symbol.for(\"react.portal\");function o0(t,e,a){var n=3<arguments.length&&arguments[3]!==void 0?arguments[3]:null;return{$$typeof:r0,key:n==null?null:\"\"+n,children:t,containerInfo:e,implementation:a}}var $n=s0.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;function ll(t,e){if(t===\"font\")return\"\";if(typeof e==\"string\")return e===\"use-credentials\"?e:\"\"}Ut.__DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE=Ot;Ut.createPortal=function(t,e){var a=2<arguments.length&&arguments[2]!==void 0?arguments[2]:null;if(!e||e.nodeType!==1&&e.nodeType!==9&&e.nodeType!==11)throw Error(zc(299));return o0(t,e,null,a)};Ut.flushSync=function(t){var e=$n.T,a=Ot.p;try{if($n.T=null,Ot.p=2,t)return t()}finally{$n.T=e,Ot.p=a,Ot.d.f()}};Ut.preconnect=function(t,e){typeof t==\"string\"&&(e?(e=e.crossOrigin,e=typeof e==\"string\"?e===\"use-credentials\"?e:\"\":void 0):e=null,Ot.d.C(t,e))};Ut.prefetchDNS=function(t){typeof t==\"string\"&&Ot.d.D(t)};Ut.preinit=function(t,e){if(typeof t==\"string\"&&e&&typeof e.as==\"string\"){var a=e.as,n=ll(a,e.crossOrigin),i=typeof e.integrity==\"string\"?e.integrity:void 0,l=typeof e.fetchPriority==\"string\"?e.fetchPriority:void 0;a===\"style\"?Ot.d.S(t,typeof e.precedence==\"string\"?e.precedence:void 0,{crossOrigin:n,integrity:i,fetchPriority:l}):a===\"script\"&&Ot.d.X(t,{crossOrigin:n,integrity:i,fetchPriority:l,nonce:typeof e.nonce==\"string\"?e.nonce:void 0})}};Ut.preinitModule=function(t,e){if(typeof t==\"string\")if(typeof e==\"object\"&&e!==null){if(e.as==null||e.as===\"script\"){var a=ll(e.as,e.crossOrigin);Ot.d.M(t,{crossOrigin:a,integrity:typeof e.integrity==\"string\"?e.integrity:void 0,nonce:typeof e.nonce==\"string\"?e.nonce:void 0})}}else e==null&&Ot.d.M(t)};Ut.preload=function(t,e){if(typeof t==\"string\"&&typeof e==\"object\"&&e!==null&&typeof e.as==\"string\"){var a=e.as,n=ll(a,e.crossOrigin);Ot.d.L(t,a,{crossOrigin:n,integrity:typeof e.integrity==\"string\"?e.integrity:void 0,nonce:typeof e.nonce==\"string\"?e.nonce:void 0,type:typeof e.type==\"string\"?e.type:void 0,fetchPriority:typeof e.fetchPriority==\"string\"?e.fetchPriority:void 0,referrerPolicy:typeof e.referrerPolicy==\"string\"?e.referrerPolicy:void 0,imageSrcSet:typeof e.imageSrcSet==\"string\"?e.imageSrcSet:void 0,imageSizes:typeof e.imageSizes==\"string\"?e.imageSizes:void 0,media:typeof e.media==\"string\"?e.media:void 0})}};Ut.preloadModule=function(t,e){if(typeof t==\"string\")if(e){var a=ll(e.as,e.crossOrigin);Ot.d.m(t,{as:typeof e.as==\"string\"&&e.as!==\"script\"?e.as:void 0,crossOrigin:a,integrity:typeof e.integrity==\"string\"?e.integrity:void 0})}else Ot.d.m(t)};Ut.requestFormReset=function(t){Ot.d.r(t)};Ut.unstable_batchedUpdates=function(t,e){return t(e)};Ut.useFormState=function(t,e,a){return $n.H.useFormState(t,e,a)};Ut.useFormStatus=function(){return $n.H.useHostTransitionStatus()};Ut.version=\"19.2.6\"});var Oc=ve((vg,Rc)=>{\"use strict\";function Dc(){if(!(typeof __REACT_DEVTOOLS_GLOBAL_HOOK__>\"u\"||typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE!=\"function\"))try{__REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE(Dc)}catch(t){console.error(t)}}Dc(),Rc.exports=Cc()});var Xm=ve(Du=>{\"use strict\";var vt=pc(),ld=tn(),c0=Oc();function T(t){var e=\"https://react.dev/errors/\"+t;if(1<arguments.length){e+=\"?args[]=\"+encodeURIComponent(arguments[1]);for(var a=2;a<arguments.length;a++)e+=\"&args[]=\"+encodeURIComponent(arguments[a])}return\"Minified React error #\"+t+\"; visit \"+e+\" for the full message or use the non-minified dev environment for full errors and additional helpful warnings.\"}function ud(t){return!(!t||t.nodeType!==1&&t.nodeType!==9&&t.nodeType!==11)}function Hi(t){var e=t,a=t;if(t.alternate)for(;e.return;)e=e.return;else{t=e;do e=t,(e.flags&4098)!==0&&(a=e.return),t=e.return;while(t)}return e.tag===3?a:null}function sd(t){if(t.tag===13){var e=t.memoizedState;if(e===null&&(t=t.alternate,t!==null&&(e=t.memoizedState)),e!==null)return e.dehydrated}return null}function rd(t){if(t.tag===31){var e=t.memoizedState;if(e===null&&(t=t.alternate,t!==null&&(e=t.memoizedState)),e!==null)return e.dehydrated}return null}function Uc(t){if(Hi(t)!==t)throw Error(T(188))}function f0(t){var e=t.alternate;if(!e){if(e=Hi(t),e===null)throw Error(T(188));return e!==t?null:t}for(var a=t,n=e;;){var i=a.return;if(i===null)break;var l=i.alternate;if(l===null){if(n=i.return,n!==null){a=n;continue}break}if(i.child===l.child){for(l=i.child;l;){if(l===a)return Uc(i),t;if(l===n)return Uc(i),e;l=l.sibling}throw Error(T(188))}if(a.return!==n.return)a=i,n=l;else{for(var u=!1,s=i.child;s;){if(s===a){u=!0,a=i,n=l;break}if(s===n){u=!0,n=i,a=l;break}s=s.sibling}if(!u){for(s=l.child;s;){if(s===a){u=!0,a=l,n=i;break}if(s===n){u=!0,n=l,a=i;break}s=s.sibling}if(!u)throw Error(T(189))}}if(a.alternate!==n)throw Error(T(190))}if(a.tag!==3)throw Error(T(188));return a.stateNode.current===a?t:e}function od(t){var e=t.tag;if(e===5||e===26||e===27||e===6)return t;for(t=t.child;t!==null;){if(e=od(t),e!==null)return e;t=t.sibling}return null}var tt=Object.assign,d0=Symbol.for(\"react.element\"),ul=Symbol.for(\"react.transitional.element\"),li=Symbol.for(\"react.portal\"),sn=Symbol.for(\"react.fragment\"),cd=Symbol.for(\"react.strict_mode\"),tr=Symbol.for(\"react.profiler\"),fd=Symbol.for(\"react.consumer\"),Be=Symbol.for(\"react.context\"),Fr=Symbol.for(\"react.forward_ref\"),er=Symbol.for(\"react.suspense\"),ar=Symbol.for(\"react.suspense_list\"),Pr=Symbol.for(\"react.memo\"),Pe=Symbol.for(\"react.lazy\"),nr=Symbol.for(\"react.activity\"),h0=Symbol.for(\"react.memo_cache_sentinel\"),_c=Symbol.iterator;function Wn(t){return t===null||typeof t!=\"object\"?null:(t=_c&&t[_c]||t[\"@@iterator\"],typeof t==\"function\"?t:null)}var m0=Symbol.for(\"react.client.reference\");function ir(t){if(t==null)return null;if(typeof t==\"function\")return t.$$typeof===m0?null:t.displayName||t.name||null;if(typeof t==\"string\")return t;switch(t){case sn:return\"Fragment\";case tr:return\"Profiler\";case cd:return\"StrictMode\";case er:return\"Suspense\";case ar:return\"SuspenseList\";case nr:return\"Activity\"}if(typeof t==\"object\")switch(t.$$typeof){case li:return\"Portal\";case Be:return t.displayName||\"Context\";case fd:return(t._context.displayName||\"Context\")+\".Consumer\";case Fr:var e=t.render;return t=t.displayName,t||(t=e.displayName||e.name||\"\",t=t!==\"\"?\"ForwardRef(\"+t+\")\":\"ForwardRef\"),t;case Pr:return e=t.displayName||null,e!==null?e:ir(t.type)||\"Memo\";case Pe:e=t._payload,t=t._init;try{return ir(t(e))}catch{}}return null}var ui=Array.isArray,D=ld.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE,Y=c0.__DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE,_a={pending:!1,data:null,method:null,action:null},lr=[],rn=-1;function Me(t){return{current:t}}function St(t){0>rn||(t.current=lr[rn],lr[rn]=null,rn--)}function P(t,e){rn++,lr[rn]=t.current,t.current=e}var Ee=Me(null),Mi=Me(null),sa=Me(null),Ll=Me(null);function Gl(t,e){switch(P(sa,e),P(Mi,t),P(Ee,null),e.nodeType){case 9:case 11:t=(t=e.documentElement)&&(t=t.namespaceURI)?Vf(t):0;break;default:if(t=e.tagName,e=e.namespaceURI)e=Vf(e),t=Rm(e,t);else switch(t){case\"svg\":t=1;break;case\"math\":t=2;break;default:t=0}}St(Ee),P(Ee,t)}function xn(){St(Ee),St(Mi),St(sa)}function ur(t){t.memoizedState!==null&&P(Ll,t);var e=Ee.current,a=Rm(e,t.type);e!==a&&(P(Mi,t),P(Ee,a))}function Yl(t){Mi.current===t&&(St(Ee),St(Mi)),Ll.current===t&&(St(Ll),_i._currentValue=_a)}var Ts,Bc;function Da(t){if(Ts===void 0)try{throw Error()}catch(a){var e=a.stack.trim().match(/\\n( *(at )?)/);Ts=e&&e[1]||\"\",Bc=-1<a.stack.indexOf(`\n    at`)?\" (<anonymous>)\":-1<a.stack.indexOf(\"@\")?\"@unknown:0:0\":\"\"}return`\n`+Ts+t+Bc}var Es=!1;function Ms(t,e){if(!t||Es)return\"\";Es=!0;var a=Error.prepareStackTrace;Error.prepareStackTrace=void 0;try{var n={DetermineComponentFrameRoot:function(){try{if(e){var h=function(){throw Error()};if(Object.defineProperty(h.prototype,\"props\",{set:function(){throw Error()}}),typeof Reflect==\"object\"&&Reflect.construct){try{Reflect.construct(h,[])}catch(p){var c=p}Reflect.construct(t,[],h)}else{try{h.call()}catch(p){c=p}t.call(h.prototype)}}else{try{throw Error()}catch(p){c=p}(h=t())&&typeof h.catch==\"function\"&&h.catch(function(){})}}catch(p){if(p&&c&&typeof p.stack==\"string\")return[p.stack,c.stack]}return[null,null]}};n.DetermineComponentFrameRoot.displayName=\"DetermineComponentFrameRoot\";var i=Object.getOwnPropertyDescriptor(n.DetermineComponentFrameRoot,\"name\");i&&i.configurable&&Object.defineProperty(n.DetermineComponentFrameRoot,\"name\",{value:\"DetermineComponentFrameRoot\"});var l=n.DetermineComponentFrameRoot(),u=l[0],s=l[1];if(u&&s){var r=u.split(`\n`),o=s.split(`\n`);for(i=n=0;n<r.length&&!r[n].includes(\"DetermineComponentFrameRoot\");)n++;for(;i<o.length&&!o[i].includes(\"DetermineComponentFrameRoot\");)i++;if(n===r.length||i===o.length)for(n=r.length-1,i=o.length-1;1<=n&&0<=i&&r[n]!==o[i];)i--;for(;1<=n&&0<=i;n--,i--)if(r[n]!==o[i]){if(n!==1||i!==1)do if(n--,i--,0>i||r[n]!==o[i]){var d=`\n`+r[n].replace(\" at new \",\" at \");return t.displayName&&d.includes(\"<anonymous>\")&&(d=d.replace(\"<anonymous>\",t.displayName)),d}while(1<=n&&0<=i);break}}}finally{Es=!1,Error.prepareStackTrace=a}return(a=t?t.displayName||t.name:\"\")?Da(a):\"\"}function p0(t,e){switch(t.tag){case 26:case 27:case 5:return Da(t.type);case 16:return Da(\"Lazy\");case 13:return t.child!==e&&e!==null?Da(\"Suspense Fallback\"):Da(\"Suspense\");case 19:return Da(\"SuspenseList\");case 0:case 15:return Ms(t.type,!1);case 11:return Ms(t.type.render,!1);case 1:return Ms(t.type,!0);case 31:return Da(\"Activity\");default:return\"\"}}function Nc(t){try{var e=\"\",a=null;do e+=p0(t,a),a=t,t=t.return;while(t);return e}catch(n){return`\nError generating stack: `+n.message+`\n`+n.stack}}var sr=Object.prototype.hasOwnProperty,$r=vt.unstable_scheduleCallback,ks=vt.unstable_cancelCallback,y0=vt.unstable_shouldYield,v0=vt.unstable_requestPaint,Kt=vt.unstable_now,g0=vt.unstable_getCurrentPriorityLevel,dd=vt.unstable_ImmediatePriority,hd=vt.unstable_UserBlockingPriority,Vl=vt.unstable_NormalPriority,b0=vt.unstable_LowPriority,md=vt.unstable_IdlePriority,S0=vt.log,T0=vt.unstable_setDisableYieldValue,qi=null,Jt=null;function aa(t){if(typeof S0==\"function\"&&T0(t),Jt&&typeof Jt.setStrictMode==\"function\")try{Jt.setStrictMode(qi,t)}catch{}}var Ft=Math.clz32?Math.clz32:k0,E0=Math.log,M0=Math.LN2;function k0(t){return t>>>=0,t===0?32:31-(E0(t)/M0|0)|0}var sl=256,rl=262144,ol=4194304;function Ra(t){var e=t&42;if(e!==0)return e;switch(t&-t){case 1:return 1;case 2:return 2;case 4:return 4;case 8:return 8;case 16:return 16;case 32:return 32;case 64:return 64;case 128:return 128;case 256:case 512:case 1024:case 2048:case 4096:case 8192:case 16384:case 32768:case 65536:case 131072:return t&261888;case 262144:case 524288:case 1048576:case 2097152:return t&3932160;case 4194304:case 8388608:case 16777216:case 33554432:return t&62914560;case 67108864:return 67108864;case 134217728:return 134217728;case 268435456:return 268435456;case 536870912:return 536870912;case 1073741824:return 0;default:return t}}function mu(t,e,a){var n=t.pendingLanes;if(n===0)return 0;var i=0,l=t.suspendedLanes,u=t.pingedLanes;t=t.warmLanes;var s=n&134217727;return s!==0?(n=s&~l,n!==0?i=Ra(n):(u&=s,u!==0?i=Ra(u):a||(a=s&~t,a!==0&&(i=Ra(a))))):(s=n&~l,s!==0?i=Ra(s):u!==0?i=Ra(u):a||(a=n&~t,a!==0&&(i=Ra(a)))),i===0?0:e!==0&&e!==i&&(e&l)===0&&(l=i&-i,a=e&-e,l>=a||l===32&&(a&4194048)!==0)?e:i}function Li(t,e){return(t.pendingLanes&~(t.suspendedLanes&~t.pingedLanes)&e)===0}function A0(t,e){switch(t){case 1:case 2:case 4:case 8:case 64:return e+250;case 16:case 32:case 128:case 256:case 512:case 1024:case 2048:case 4096:case 8192:case 16384:case 32768:case 65536:case 131072:case 262144:case 524288:case 1048576:case 2097152:return e+5e3;case 4194304:case 8388608:case 16777216:case 33554432:return-1;case 67108864:case 134217728:case 268435456:case 536870912:case 1073741824:return-1;default:return-1}}function pd(){var t=ol;return ol<<=1,(ol&62914560)===0&&(ol=4194304),t}function As(t){for(var e=[],a=0;31>a;a++)e.push(t);return e}function Gi(t,e){t.pendingLanes|=e,e!==268435456&&(t.suspendedLanes=0,t.pingedLanes=0,t.warmLanes=0)}function x0(t,e,a,n,i,l){var u=t.pendingLanes;t.pendingLanes=a,t.suspendedLanes=0,t.pingedLanes=0,t.warmLanes=0,t.expiredLanes&=a,t.entangledLanes&=a,t.errorRecoveryDisabledLanes&=a,t.shellSuspendCounter=0;var s=t.entanglements,r=t.expirationTimes,o=t.hiddenUpdates;for(a=u&~a;0<a;){var d=31-Ft(a),h=1<<d;s[d]=0,r[d]=-1;var c=o[d];if(c!==null)for(o[d]=null,d=0;d<c.length;d++){var p=c[d];p!==null&&(p.lane&=-536870913)}a&=~h}n!==0&&yd(t,n,0),l!==0&&i===0&&t.tag!==0&&(t.suspendedLanes|=l&~(u&~e))}function yd(t,e,a){t.pendingLanes|=e,t.suspendedLanes&=~e;var n=31-Ft(e);t.entangledLanes|=e,t.entanglements[n]=t.entanglements[n]|1073741824|a&261930}function vd(t,e){var a=t.entangledLanes|=e;for(t=t.entanglements;a;){var n=31-Ft(a),i=1<<n;i&e|t[n]&e&&(t[n]|=e),a&=~i}}function gd(t,e){var a=e&-e;return a=(a&42)!==0?1:Wr(a),(a&(t.suspendedLanes|e))!==0?0:a}function Wr(t){switch(t){case 2:t=1;break;case 8:t=4;break;case 32:t=16;break;case 256:case 512:case 1024:case 2048:case 4096:case 8192:case 16384:case 32768:case 65536:case 131072:case 262144:case 524288:case 1048576:case 2097152:case 4194304:case 8388608:case 16777216:case 33554432:t=128;break;case 268435456:t=134217728;break;default:t=0}return t}function Ir(t){return t&=-t,2<t?8<t?(t&134217727)!==0?32:268435456:8:2}function bd(){var t=Y.p;return t!==0?t:(t=window.event,t===void 0?32:Vm(t.type))}function Hc(t,e){var a=Y.p;try{return Y.p=t,e()}finally{Y.p=a}}var Sa=Math.random().toString(36).slice(2),kt=\"__reactFiber$\"+Sa,Yt=\"__reactProps$\"+Sa,Hn=\"__reactContainer$\"+Sa,rr=\"__reactEvents$\"+Sa,w0=\"__reactListeners$\"+Sa,z0=\"__reactHandles$\"+Sa,qc=\"__reactResources$\"+Sa,Yi=\"__reactMarker$\"+Sa;function to(t){delete t[kt],delete t[Yt],delete t[rr],delete t[w0],delete t[z0]}function on(t){var e=t[kt];if(e)return e;for(var a=t.parentNode;a;){if(e=a[Hn]||a[kt]){if(a=e.alternate,e.child!==null||a!==null&&a.child!==null)for(t=Kf(t);t!==null;){if(a=t[kt])return a;t=Kf(t)}return e}t=a,a=t.parentNode}return null}function qn(t){if(t=t[kt]||t[Hn]){var e=t.tag;if(e===5||e===6||e===13||e===31||e===26||e===27||e===3)return t}return null}function si(t){var e=t.tag;if(e===5||e===26||e===27||e===6)return t.stateNode;throw Error(T(33))}function bn(t){var e=t[qc];return e||(e=t[qc]={hoistableStyles:new Map,hoistableScripts:new Map}),e}function bt(t){t[Yi]=!0}var Sd=new Set,Td={};function Qa(t,e){wn(t,e),wn(t+\"Capture\",e)}function wn(t,e){for(Td[t]=e,t=0;t<e.length;t++)Sd.add(e[t])}var C0=RegExp(\"^[:A-Z_a-z\\\\u00C0-\\\\u00D6\\\\u00D8-\\\\u00F6\\\\u00F8-\\\\u02FF\\\\u0370-\\\\u037D\\\\u037F-\\\\u1FFF\\\\u200C-\\\\u200D\\\\u2070-\\\\u218F\\\\u2C00-\\\\u2FEF\\\\u3001-\\\\uD7FF\\\\uF900-\\\\uFDCF\\\\uFDF0-\\\\uFFFD][:A-Z_a-z\\\\u00C0-\\\\u00D6\\\\u00D8-\\\\u00F6\\\\u00F8-\\\\u02FF\\\\u0370-\\\\u037D\\\\u037F-\\\\u1FFF\\\\u200C-\\\\u200D\\\\u2070-\\\\u218F\\\\u2C00-\\\\u2FEF\\\\u3001-\\\\uD7FF\\\\uF900-\\\\uFDCF\\\\uFDF0-\\\\uFFFD\\\\-.0-9\\\\u00B7\\\\u0300-\\\\u036F\\\\u203F-\\\\u2040]*$\"),Lc={},Gc={};function D0(t){return sr.call(Gc,t)?!0:sr.call(Lc,t)?!1:C0.test(t)?Gc[t]=!0:(Lc[t]=!0,!1)}function kl(t,e,a){if(D0(e))if(a===null)t.removeAttribute(e);else{switch(typeof a){case\"undefined\":case\"function\":case\"symbol\":t.removeAttribute(e);return;case\"boolean\":var n=e.toLowerCase().slice(0,5);if(n!==\"data-\"&&n!==\"aria-\"){t.removeAttribute(e);return}}t.setAttribute(e,\"\"+a)}}function cl(t,e,a){if(a===null)t.removeAttribute(e);else{switch(typeof a){case\"undefined\":case\"function\":case\"symbol\":case\"boolean\":t.removeAttribute(e);return}t.setAttribute(e,\"\"+a)}}function ze(t,e,a,n){if(n===null)t.removeAttribute(a);else{switch(typeof n){case\"undefined\":case\"function\":case\"symbol\":case\"boolean\":t.removeAttribute(a);return}t.setAttributeNS(e,a,\"\"+n)}}function ne(t){switch(typeof t){case\"bigint\":case\"boolean\":case\"number\":case\"string\":case\"undefined\":return t;case\"object\":return t;default:return\"\"}}function Ed(t){var e=t.type;return(t=t.nodeName)&&t.toLowerCase()===\"input\"&&(e===\"checkbox\"||e===\"radio\")}function R0(t,e,a){var n=Object.getOwnPropertyDescriptor(t.constructor.prototype,e);if(!t.hasOwnProperty(e)&&typeof n<\"u\"&&typeof n.get==\"function\"&&typeof n.set==\"function\"){var i=n.get,l=n.set;return Object.defineProperty(t,e,{configurable:!0,get:function(){return i.call(this)},set:function(u){a=\"\"+u,l.call(this,u)}}),Object.defineProperty(t,e,{enumerable:n.enumerable}),{getValue:function(){return a},setValue:function(u){a=\"\"+u},stopTracking:function(){t._valueTracker=null,delete t[e]}}}}function or(t){if(!t._valueTracker){var e=Ed(t)?\"checked\":\"value\";t._valueTracker=R0(t,e,\"\"+t[e])}}function Md(t){if(!t)return!1;var e=t._valueTracker;if(!e)return!0;var a=e.getValue(),n=\"\";return t&&(n=Ed(t)?t.checked?\"true\":\"false\":t.value),t=n,t!==a?(e.setValue(t),!0):!1}function jl(t){if(t=t||(typeof document<\"u\"?document:void 0),typeof t>\"u\")return null;try{return t.activeElement||t.body}catch{return t.body}}var O0=/[\\n\"\\\\]/g;function ue(t){return t.replace(O0,function(e){return\"\\\\\"+e.charCodeAt(0).toString(16)+\" \"})}function cr(t,e,a,n,i,l,u,s){t.name=\"\",u!=null&&typeof u!=\"function\"&&typeof u!=\"symbol\"&&typeof u!=\"boolean\"?t.type=u:t.removeAttribute(\"type\"),e!=null?u===\"number\"?(e===0&&t.value===\"\"||t.value!=e)&&(t.value=\"\"+ne(e)):t.value!==\"\"+ne(e)&&(t.value=\"\"+ne(e)):u!==\"submit\"&&u!==\"reset\"||t.removeAttribute(\"value\"),e!=null?fr(t,u,ne(e)):a!=null?fr(t,u,ne(a)):n!=null&&t.removeAttribute(\"value\"),i==null&&l!=null&&(t.defaultChecked=!!l),i!=null&&(t.checked=i&&typeof i!=\"function\"&&typeof i!=\"symbol\"),s!=null&&typeof s!=\"function\"&&typeof s!=\"symbol\"&&typeof s!=\"boolean\"?t.name=\"\"+ne(s):t.removeAttribute(\"name\")}function kd(t,e,a,n,i,l,u,s){if(l!=null&&typeof l!=\"function\"&&typeof l!=\"symbol\"&&typeof l!=\"boolean\"&&(t.type=l),e!=null||a!=null){if(!(l!==\"submit\"&&l!==\"reset\"||e!=null)){or(t);return}a=a!=null?\"\"+ne(a):\"\",e=e!=null?\"\"+ne(e):a,s||e===t.value||(t.value=e),t.defaultValue=e}n=n??i,n=typeof n!=\"function\"&&typeof n!=\"symbol\"&&!!n,t.checked=s?t.checked:!!n,t.defaultChecked=!!n,u!=null&&typeof u!=\"function\"&&typeof u!=\"symbol\"&&typeof u!=\"boolean\"&&(t.name=u),or(t)}function fr(t,e,a){e===\"number\"&&jl(t.ownerDocument)===t||t.defaultValue===\"\"+a||(t.defaultValue=\"\"+a)}function Sn(t,e,a,n){if(t=t.options,e){e={};for(var i=0;i<a.length;i++)e[\"$\"+a[i]]=!0;for(a=0;a<t.length;a++)i=e.hasOwnProperty(\"$\"+t[a].value),t[a].selected!==i&&(t[a].selected=i),i&&n&&(t[a].defaultSelected=!0)}else{for(a=\"\"+ne(a),e=null,i=0;i<t.length;i++){if(t[i].value===a){t[i].selected=!0,n&&(t[i].defaultSelected=!0);return}e!==null||t[i].disabled||(e=t[i])}e!==null&&(e.selected=!0)}}function Ad(t,e,a){if(e!=null&&(e=\"\"+ne(e),e!==t.value&&(t.value=e),a==null)){t.defaultValue!==e&&(t.defaultValue=e);return}t.defaultValue=a!=null?\"\"+ne(a):\"\"}function xd(t,e,a,n){if(e==null){if(n!=null){if(a!=null)throw Error(T(92));if(ui(n)){if(1<n.length)throw Error(T(93));n=n[0]}a=n}a==null&&(a=\"\"),e=a}a=ne(e),t.defaultValue=a,n=t.textContent,n===a&&n!==\"\"&&n!==null&&(t.value=n),or(t)}function zn(t,e){if(e){var a=t.firstChild;if(a&&a===t.lastChild&&a.nodeType===3){a.nodeValue=e;return}}t.textContent=e}var U0=new Set(\"animationIterationCount aspectRatio borderImageOutset borderImageSlice borderImageWidth boxFlex boxFlexGroup boxOrdinalGroup columnCount columns flex flexGrow flexPositive flexShrink flexNegative flexOrder gridArea gridRow gridRowEnd gridRowSpan gridRowStart gridColumn gridColumnEnd gridColumnSpan gridColumnStart fontWeight lineClamp lineHeight opacity order orphans scale tabSize widows zIndex zoom fillOpacity floodOpacity stopOpacity strokeDasharray strokeDashoffset strokeMiterlimit strokeOpacity strokeWidth MozAnimationIterationCount MozBoxFlex MozBoxFlexGroup MozLineClamp msAnimationIterationCount msFlex msZoom msFlexGrow msFlexNegative msFlexOrder msFlexPositive msFlexShrink msGridColumn msGridColumnSpan msGridRow msGridRowSpan WebkitAnimationIterationCount WebkitBoxFlex WebKitBoxFlexGroup WebkitBoxOrdinalGroup WebkitColumnCount WebkitColumns WebkitFlex WebkitFlexGrow WebkitFlexPositive WebkitFlexShrink WebkitLineClamp\".split(\" \"));function Yc(t,e,a){var n=e.indexOf(\"--\")===0;a==null||typeof a==\"boolean\"||a===\"\"?n?t.setProperty(e,\"\"):e===\"float\"?t.cssFloat=\"\":t[e]=\"\":n?t.setProperty(e,a):typeof a!=\"number\"||a===0||U0.has(e)?e===\"float\"?t.cssFloat=a:t[e]=(\"\"+a).trim():t[e]=a+\"px\"}function wd(t,e,a){if(e!=null&&typeof e!=\"object\")throw Error(T(62));if(t=t.style,a!=null){for(var n in a)!a.hasOwnProperty(n)||e!=null&&e.hasOwnProperty(n)||(n.indexOf(\"--\")===0?t.setProperty(n,\"\"):n===\"float\"?t.cssFloat=\"\":t[n]=\"\");for(var i in e)n=e[i],e.hasOwnProperty(i)&&a[i]!==n&&Yc(t,i,n)}else for(var l in e)e.hasOwnProperty(l)&&Yc(t,l,e[l])}function eo(t){if(t.indexOf(\"-\")===-1)return!1;switch(t){case\"annotation-xml\":case\"color-profile\":case\"font-face\":case\"font-face-src\":case\"font-face-uri\":case\"font-face-format\":case\"font-face-name\":case\"missing-glyph\":return!1;default:return!0}}var _0=new Map([[\"acceptCharset\",\"accept-charset\"],[\"htmlFor\",\"for\"],[\"httpEquiv\",\"http-equiv\"],[\"crossOrigin\",\"crossorigin\"],[\"accentHeight\",\"accent-height\"],[\"alignmentBaseline\",\"alignment-baseline\"],[\"arabicForm\",\"arabic-form\"],[\"baselineShift\",\"baseline-shift\"],[\"capHeight\",\"cap-height\"],[\"clipPath\",\"clip-path\"],[\"clipRule\",\"clip-rule\"],[\"colorInterpolation\",\"color-interpolation\"],[\"colorInterpolationFilters\",\"color-interpolation-filters\"],[\"colorProfile\",\"color-profile\"],[\"colorRendering\",\"color-rendering\"],[\"dominantBaseline\",\"dominant-baseline\"],[\"enableBackground\",\"enable-background\"],[\"fillOpacity\",\"fill-opacity\"],[\"fillRule\",\"fill-rule\"],[\"floodColor\",\"flood-color\"],[\"floodOpacity\",\"flood-opacity\"],[\"fontFamily\",\"font-family\"],[\"fontSize\",\"font-size\"],[\"fontSizeAdjust\",\"font-size-adjust\"],[\"fontStretch\",\"font-stretch\"],[\"fontStyle\",\"font-style\"],[\"fontVariant\",\"font-variant\"],[\"fontWeight\",\"font-weight\"],[\"glyphName\",\"glyph-name\"],[\"glyphOrientationHorizontal\",\"glyph-orientation-horizontal\"],[\"glyphOrientationVertical\",\"glyph-orientation-vertical\"],[\"horizAdvX\",\"horiz-adv-x\"],[\"horizOriginX\",\"horiz-origin-x\"],[\"imageRendering\",\"image-rendering\"],[\"letterSpacing\",\"letter-spacing\"],[\"lightingColor\",\"lighting-color\"],[\"markerEnd\",\"marker-end\"],[\"markerMid\",\"marker-mid\"],[\"markerStart\",\"marker-start\"],[\"overlinePosition\",\"overline-position\"],[\"overlineThickness\",\"overline-thickness\"],[\"paintOrder\",\"paint-order\"],[\"panose-1\",\"panose-1\"],[\"pointerEvents\",\"pointer-events\"],[\"renderingIntent\",\"rendering-intent\"],[\"shapeRendering\",\"shape-rendering\"],[\"stopColor\",\"stop-color\"],[\"stopOpacity\",\"stop-opacity\"],[\"strikethroughPosition\",\"strikethrough-position\"],[\"strikethroughThickness\",\"strikethrough-thickness\"],[\"strokeDasharray\",\"stroke-dasharray\"],[\"strokeDashoffset\",\"stroke-dashoffset\"],[\"strokeLinecap\",\"stroke-linecap\"],[\"strokeLinejoin\",\"stroke-linejoin\"],[\"strokeMiterlimit\",\"stroke-miterlimit\"],[\"strokeOpacity\",\"stroke-opacity\"],[\"strokeWidth\",\"stroke-width\"],[\"textAnchor\",\"text-anchor\"],[\"textDecoration\",\"text-decoration\"],[\"textRendering\",\"text-rendering\"],[\"transformOrigin\",\"transform-origin\"],[\"underlinePosition\",\"underline-position\"],[\"underlineThickness\",\"underline-thickness\"],[\"unicodeBidi\",\"unicode-bidi\"],[\"unicodeRange\",\"unicode-range\"],[\"unitsPerEm\",\"units-per-em\"],[\"vAlphabetic\",\"v-alphabetic\"],[\"vHanging\",\"v-hanging\"],[\"vIdeographic\",\"v-ideographic\"],[\"vMathematical\",\"v-mathematical\"],[\"vectorEffect\",\"vector-effect\"],[\"vertAdvY\",\"vert-adv-y\"],[\"vertOriginX\",\"vert-origin-x\"],[\"vertOriginY\",\"vert-origin-y\"],[\"wordSpacing\",\"word-spacing\"],[\"writingMode\",\"writing-mode\"],[\"xmlnsXlink\",\"xmlns:xlink\"],[\"xHeight\",\"x-height\"]]),B0=/^[\\u0000-\\u001F ]*j[\\r\\n\\t]*a[\\r\\n\\t]*v[\\r\\n\\t]*a[\\r\\n\\t]*s[\\r\\n\\t]*c[\\r\\n\\t]*r[\\r\\n\\t]*i[\\r\\n\\t]*p[\\r\\n\\t]*t[\\r\\n\\t]*:/i;function Al(t){return B0.test(\"\"+t)?\"javascript:throw new Error('React has blocked a javascript: URL as a security precaution.')\":t}function Ne(){}var dr=null;function ao(t){return t=t.target||t.srcElement||window,t.correspondingUseElement&&(t=t.correspondingUseElement),t.nodeType===3?t.parentNode:t}var cn=null,Tn=null;function Vc(t){var e=qn(t);if(e&&(t=e.stateNode)){var a=t[Yt]||null;t:switch(t=e.stateNode,e.type){case\"input\":if(cr(t,a.value,a.defaultValue,a.defaultValue,a.checked,a.defaultChecked,a.type,a.name),e=a.name,a.type===\"radio\"&&e!=null){for(a=t;a.parentNode;)a=a.parentNode;for(a=a.querySelectorAll('input[name=\"'+ue(\"\"+e)+'\"][type=\"radio\"]'),e=0;e<a.length;e++){var n=a[e];if(n!==t&&n.form===t.form){var i=n[Yt]||null;if(!i)throw Error(T(90));cr(n,i.value,i.defaultValue,i.defaultValue,i.checked,i.defaultChecked,i.type,i.name)}}for(e=0;e<a.length;e++)n=a[e],n.form===t.form&&Md(n)}break t;case\"textarea\":Ad(t,a.value,a.defaultValue);break t;case\"select\":e=a.value,e!=null&&Sn(t,!!a.multiple,e,!1)}}}var xs=!1;function zd(t,e,a){if(xs)return t(e,a);xs=!0;try{var n=t(e);return n}finally{if(xs=!1,(cn!==null||Tn!==null)&&(xu(),cn&&(e=cn,t=Tn,Tn=cn=null,Vc(e),t)))for(e=0;e<t.length;e++)Vc(t[e])}}function ki(t,e){var a=t.stateNode;if(a===null)return null;var n=a[Yt]||null;if(n===null)return null;a=n[e];t:switch(e){case\"onClick\":case\"onClickCapture\":case\"onDoubleClick\":case\"onDoubleClickCapture\":case\"onMouseDown\":case\"onMouseDownCapture\":case\"onMouseMove\":case\"onMouseMoveCapture\":case\"onMouseUp\":case\"onMouseUpCapture\":case\"onMouseEnter\":(n=!n.disabled)||(t=t.type,n=!(t===\"button\"||t===\"input\"||t===\"select\"||t===\"textarea\")),t=!n;break t;default:t=!1}if(t)return null;if(a&&typeof a!=\"function\")throw Error(T(231,e,typeof a));return a}var Ye=!(typeof window>\"u\"||typeof window.document>\"u\"||typeof window.document.createElement>\"u\"),hr=!1;if(Ye)try{en={},Object.defineProperty(en,\"passive\",{get:function(){hr=!0}}),window.addEventListener(\"test\",en,en),window.removeEventListener(\"test\",en,en)}catch{hr=!1}var en,na=null,no=null,xl=null;function Cd(){if(xl)return xl;var t,e=no,a=e.length,n,i=\"value\"in na?na.value:na.textContent,l=i.length;for(t=0;t<a&&e[t]===i[t];t++);var u=a-t;for(n=1;n<=u&&e[a-n]===i[l-n];n++);return xl=i.slice(t,1<n?1-n:void 0)}function wl(t){var e=t.keyCode;return\"charCode\"in t?(t=t.charCode,t===0&&e===13&&(t=13)):t=e,t===10&&(t=13),32<=t||t===13?t:0}function fl(){return!0}function jc(){return!1}function Vt(t){function e(a,n,i,l,u){this._reactName=a,this._targetInst=i,this.type=n,this.nativeEvent=l,this.target=u,this.currentTarget=null;for(var s in t)t.hasOwnProperty(s)&&(a=t[s],this[s]=a?a(l):l[s]);return this.isDefaultPrevented=(l.defaultPrevented!=null?l.defaultPrevented:l.returnValue===!1)?fl:jc,this.isPropagationStopped=jc,this}return tt(e.prototype,{preventDefault:function(){this.defaultPrevented=!0;var a=this.nativeEvent;a&&(a.preventDefault?a.preventDefault():typeof a.returnValue!=\"unknown\"&&(a.returnValue=!1),this.isDefaultPrevented=fl)},stopPropagation:function(){var a=this.nativeEvent;a&&(a.stopPropagation?a.stopPropagation():typeof a.cancelBubble!=\"unknown\"&&(a.cancelBubble=!0),this.isPropagationStopped=fl)},persist:function(){},isPersistent:fl}),e}var Xa={eventPhase:0,bubbles:0,cancelable:0,timeStamp:function(t){return t.timeStamp||Date.now()},defaultPrevented:0,isTrusted:0},pu=Vt(Xa),Vi=tt({},Xa,{view:0,detail:0}),N0=Vt(Vi),ws,zs,In,yu=tt({},Vi,{screenX:0,screenY:0,clientX:0,clientY:0,pageX:0,pageY:0,ctrlKey:0,shiftKey:0,altKey:0,metaKey:0,getModifierState:io,button:0,buttons:0,relatedTarget:function(t){return t.relatedTarget===void 0?t.fromElement===t.srcElement?t.toElement:t.fromElement:t.relatedTarget},movementX:function(t){return\"movementX\"in t?t.movementX:(t!==In&&(In&&t.type===\"mousemove\"?(ws=t.screenX-In.screenX,zs=t.screenY-In.screenY):zs=ws=0,In=t),ws)},movementY:function(t){return\"movementY\"in t?t.movementY:zs}}),Qc=Vt(yu),H0=tt({},yu,{dataTransfer:0}),q0=Vt(H0),L0=tt({},Vi,{relatedTarget:0}),Cs=Vt(L0),G0=tt({},Xa,{animationName:0,elapsedTime:0,pseudoElement:0}),Y0=Vt(G0),V0=tt({},Xa,{clipboardData:function(t){return\"clipboardData\"in t?t.clipboardData:window.clipboardData}}),j0=Vt(V0),Q0=tt({},Xa,{data:0}),Xc=Vt(Q0),X0={Esc:\"Escape\",Spacebar:\" \",Left:\"ArrowLeft\",Up:\"ArrowUp\",Right:\"ArrowRight\",Down:\"ArrowDown\",Del:\"Delete\",Win:\"OS\",Menu:\"ContextMenu\",Apps:\"ContextMenu\",Scroll:\"ScrollLock\",MozPrintableKey:\"Unidentified\"},Z0={8:\"Backspace\",9:\"Tab\",12:\"Clear\",13:\"Enter\",16:\"Shift\",17:\"Control\",18:\"Alt\",19:\"Pause\",20:\"CapsLock\",27:\"Escape\",32:\" \",33:\"PageUp\",34:\"PageDown\",35:\"End\",36:\"Home\",37:\"ArrowLeft\",38:\"ArrowUp\",39:\"ArrowRight\",40:\"ArrowDown\",45:\"Insert\",46:\"Delete\",112:\"F1\",113:\"F2\",114:\"F3\",115:\"F4\",116:\"F5\",117:\"F6\",118:\"F7\",119:\"F8\",120:\"F9\",121:\"F10\",122:\"F11\",123:\"F12\",144:\"NumLock\",145:\"ScrollLock\",224:\"Meta\"},K0={Alt:\"altKey\",Control:\"ctrlKey\",Meta:\"metaKey\",Shift:\"shiftKey\"};function J0(t){var e=this.nativeEvent;return e.getModifierState?e.getModifierState(t):(t=K0[t])?!!e[t]:!1}function io(){return J0}var F0=tt({},Vi,{key:function(t){if(t.key){var e=X0[t.key]||t.key;if(e!==\"Unidentified\")return e}return t.type===\"keypress\"?(t=wl(t),t===13?\"Enter\":String.fromCharCode(t)):t.type===\"keydown\"||t.type===\"keyup\"?Z0[t.keyCode]||\"Unidentified\":\"\"},code:0,location:0,ctrlKey:0,shiftKey:0,altKey:0,metaKey:0,repeat:0,locale:0,getModifierState:io,charCode:function(t){return t.type===\"keypress\"?wl(t):0},keyCode:function(t){return t.type===\"keydown\"||t.type===\"keyup\"?t.keyCode:0},which:function(t){return t.type===\"keypress\"?wl(t):t.type===\"keydown\"||t.type===\"keyup\"?t.keyCode:0}}),P0=Vt(F0),$0=tt({},yu,{pointerId:0,width:0,height:0,pressure:0,tangentialPressure:0,tiltX:0,tiltY:0,twist:0,pointerType:0,isPrimary:0}),Zc=Vt($0),W0=tt({},Vi,{touches:0,targetTouches:0,changedTouches:0,altKey:0,metaKey:0,ctrlKey:0,shiftKey:0,getModifierState:io}),I0=Vt(W0),ty=tt({},Xa,{propertyName:0,elapsedTime:0,pseudoElement:0}),ey=Vt(ty),ay=tt({},yu,{deltaX:function(t){return\"deltaX\"in t?t.deltaX:\"wheelDeltaX\"in t?-t.wheelDeltaX:0},deltaY:function(t){return\"deltaY\"in t?t.deltaY:\"wheelDeltaY\"in t?-t.wheelDeltaY:\"wheelDelta\"in t?-t.wheelDelta:0},deltaZ:0,deltaMode:0}),ny=Vt(ay),iy=tt({},Xa,{newState:0,oldState:0}),ly=Vt(iy),uy=[9,13,27,32],lo=Ye&&\"CompositionEvent\"in window,ci=null;Ye&&\"documentMode\"in document&&(ci=document.documentMode);var sy=Ye&&\"TextEvent\"in window&&!ci,Dd=Ye&&(!lo||ci&&8<ci&&11>=ci),Kc=\" \",Jc=!1;function Rd(t,e){switch(t){case\"keyup\":return uy.indexOf(e.keyCode)!==-1;case\"keydown\":return e.keyCode!==229;case\"keypress\":case\"mousedown\":case\"focusout\":return!0;default:return!1}}function Od(t){return t=t.detail,typeof t==\"object\"&&\"data\"in t?t.data:null}var fn=!1;function ry(t,e){switch(t){case\"compositionend\":return Od(e);case\"keypress\":return e.which!==32?null:(Jc=!0,Kc);case\"textInput\":return t=e.data,t===Kc&&Jc?null:t;default:return null}}function oy(t,e){if(fn)return t===\"compositionend\"||!lo&&Rd(t,e)?(t=Cd(),xl=no=na=null,fn=!1,t):null;switch(t){case\"paste\":return null;case\"keypress\":if(!(e.ctrlKey||e.altKey||e.metaKey)||e.ctrlKey&&e.altKey){if(e.char&&1<e.char.length)return e.char;if(e.which)return String.fromCharCode(e.which)}return null;case\"compositionend\":return Dd&&e.locale!==\"ko\"?null:e.data;default:return null}}var cy={color:!0,date:!0,datetime:!0,\"datetime-local\":!0,email:!0,month:!0,number:!0,password:!0,range:!0,search:!0,tel:!0,text:!0,time:!0,url:!0,week:!0};function Fc(t){var e=t&&t.nodeName&&t.nodeName.toLowerCase();return e===\"input\"?!!cy[t.type]:e===\"textarea\"}function Ud(t,e,a,n){cn?Tn?Tn.push(n):Tn=[n]:cn=n,e=su(e,\"onChange\"),0<e.length&&(a=new pu(\"onChange\",\"change\",null,a,n),t.push({event:a,listeners:e}))}var fi=null,Ai=null;function fy(t){zm(t,0)}function vu(t){var e=si(t);if(Md(e))return t}function Pc(t,e){if(t===\"change\")return e}var _d=!1;Ye&&(Ye?(hl=\"oninput\"in document,hl||(Ds=document.createElement(\"div\"),Ds.setAttribute(\"oninput\",\"return;\"),hl=typeof Ds.oninput==\"function\"),dl=hl):dl=!1,_d=dl&&(!document.documentMode||9<document.documentMode));var dl,hl,Ds;function $c(){fi&&(fi.detachEvent(\"onpropertychange\",Bd),Ai=fi=null)}function Bd(t){if(t.propertyName===\"value\"&&vu(Ai)){var e=[];Ud(e,Ai,t,ao(t)),zd(fy,e)}}function dy(t,e,a){t===\"focusin\"?($c(),fi=e,Ai=a,fi.attachEvent(\"onpropertychange\",Bd)):t===\"focusout\"&&$c()}function hy(t){if(t===\"selectionchange\"||t===\"keyup\"||t===\"keydown\")return vu(Ai)}function my(t,e){if(t===\"click\")return vu(e)}function py(t,e){if(t===\"input\"||t===\"change\")return vu(e)}function yy(t,e){return t===e&&(t!==0||1/t===1/e)||t!==t&&e!==e}var $t=typeof Object.is==\"function\"?Object.is:yy;function xi(t,e){if($t(t,e))return!0;if(typeof t!=\"object\"||t===null||typeof e!=\"object\"||e===null)return!1;var a=Object.keys(t),n=Object.keys(e);if(a.length!==n.length)return!1;for(n=0;n<a.length;n++){var i=a[n];if(!sr.call(e,i)||!$t(t[i],e[i]))return!1}return!0}function Wc(t){for(;t&&t.firstChild;)t=t.firstChild;return t}function Ic(t,e){var a=Wc(t);t=0;for(var n;a;){if(a.nodeType===3){if(n=t+a.textContent.length,t<=e&&n>=e)return{node:a,offset:e-t};t=n}t:{for(;a;){if(a.nextSibling){a=a.nextSibling;break t}a=a.parentNode}a=void 0}a=Wc(a)}}function Nd(t,e){return t&&e?t===e?!0:t&&t.nodeType===3?!1:e&&e.nodeType===3?Nd(t,e.parentNode):\"contains\"in t?t.contains(e):t.compareDocumentPosition?!!(t.compareDocumentPosition(e)&16):!1:!1}function Hd(t){t=t!=null&&t.ownerDocument!=null&&t.ownerDocument.defaultView!=null?t.ownerDocument.defaultView:window;for(var e=jl(t.document);e instanceof t.HTMLIFrameElement;){try{var a=typeof e.contentWindow.location.href==\"string\"}catch{a=!1}if(a)t=e.contentWindow;else break;e=jl(t.document)}return e}function uo(t){var e=t&&t.nodeName&&t.nodeName.toLowerCase();return e&&(e===\"input\"&&(t.type===\"text\"||t.type===\"search\"||t.type===\"tel\"||t.type===\"url\"||t.type===\"password\")||e===\"textarea\"||t.contentEditable===\"true\")}var vy=Ye&&\"documentMode\"in document&&11>=document.documentMode,dn=null,mr=null,di=null,pr=!1;function tf(t,e,a){var n=a.window===a?a.document:a.nodeType===9?a:a.ownerDocument;pr||dn==null||dn!==jl(n)||(n=dn,\"selectionStart\"in n&&uo(n)?n={start:n.selectionStart,end:n.selectionEnd}:(n=(n.ownerDocument&&n.ownerDocument.defaultView||window).getSelection(),n={anchorNode:n.anchorNode,anchorOffset:n.anchorOffset,focusNode:n.focusNode,focusOffset:n.focusOffset}),di&&xi(di,n)||(di=n,n=su(mr,\"onSelect\"),0<n.length&&(e=new pu(\"onSelect\",\"select\",null,e,a),t.push({event:e,listeners:n}),e.target=dn)))}function Ca(t,e){var a={};return a[t.toLowerCase()]=e.toLowerCase(),a[\"Webkit\"+t]=\"webkit\"+e,a[\"Moz\"+t]=\"moz\"+e,a}var hn={animationend:Ca(\"Animation\",\"AnimationEnd\"),animationiteration:Ca(\"Animation\",\"AnimationIteration\"),animationstart:Ca(\"Animation\",\"AnimationStart\"),transitionrun:Ca(\"Transition\",\"TransitionRun\"),transitionstart:Ca(\"Transition\",\"TransitionStart\"),transitioncancel:Ca(\"Transition\",\"TransitionCancel\"),transitionend:Ca(\"Transition\",\"TransitionEnd\")},Rs={},qd={};Ye&&(qd=document.createElement(\"div\").style,\"AnimationEvent\"in window||(delete hn.animationend.animation,delete hn.animationiteration.animation,delete hn.animationstart.animation),\"TransitionEvent\"in window||delete hn.transitionend.transition);function Za(t){if(Rs[t])return Rs[t];if(!hn[t])return t;var e=hn[t],a;for(a in e)if(e.hasOwnProperty(a)&&a in qd)return Rs[t]=e[a];return t}var Ld=Za(\"animationend\"),Gd=Za(\"animationiteration\"),Yd=Za(\"animationstart\"),gy=Za(\"transitionrun\"),by=Za(\"transitionstart\"),Sy=Za(\"transitioncancel\"),Vd=Za(\"transitionend\"),jd=new Map,yr=\"abort auxClick beforeToggle cancel canPlay canPlayThrough click close contextMenu copy cut drag dragEnd dragEnter dragExit dragLeave dragOver dragStart drop durationChange emptied encrypted ended error gotPointerCapture input invalid keyDown keyPress keyUp load loadedData loadedMetadata loadStart lostPointerCapture mouseDown mouseMove mouseOut mouseOver mouseUp paste pause play playing pointerCancel pointerDown pointerMove pointerOut pointerOver pointerUp progress rateChange reset resize seeked seeking stalled submit suspend timeUpdate touchCancel touchEnd touchStart volumeChange scroll toggle touchMove waiting wheel\".split(\" \");yr.push(\"scrollEnd\");function ye(t,e){jd.set(t,e),Qa(e,[t])}var Ql=typeof reportError==\"function\"?reportError:function(t){if(typeof window==\"object\"&&typeof window.ErrorEvent==\"function\"){var e=new window.ErrorEvent(\"error\",{bubbles:!0,cancelable:!0,message:typeof t==\"object\"&&t!==null&&typeof t.message==\"string\"?String(t.message):String(t),error:t});if(!window.dispatchEvent(e))return}else if(typeof process==\"object\"&&typeof process.emit==\"function\"){process.emit(\"uncaughtException\",t);return}console.error(t)},ae=[],mn=0,so=0;function gu(){for(var t=mn,e=so=mn=0;e<t;){var a=ae[e];ae[e++]=null;var n=ae[e];ae[e++]=null;var i=ae[e];ae[e++]=null;var l=ae[e];if(ae[e++]=null,n!==null&&i!==null){var u=n.pending;u===null?i.next=i:(i.next=u.next,u.next=i),n.pending=i}l!==0&&Qd(a,i,l)}}function bu(t,e,a,n){ae[mn++]=t,ae[mn++]=e,ae[mn++]=a,ae[mn++]=n,so|=n,t.lanes|=n,t=t.alternate,t!==null&&(t.lanes|=n)}function ro(t,e,a,n){return bu(t,e,a,n),Xl(t)}function Ka(t,e){return bu(t,null,null,e),Xl(t)}function Qd(t,e,a){t.lanes|=a;var n=t.alternate;n!==null&&(n.lanes|=a);for(var i=!1,l=t.return;l!==null;)l.childLanes|=a,n=l.alternate,n!==null&&(n.childLanes|=a),l.tag===22&&(t=l.stateNode,t===null||t._visibility&1||(i=!0)),t=l,l=l.return;return t.tag===3?(l=t.stateNode,i&&e!==null&&(i=31-Ft(a),t=l.hiddenUpdates,n=t[i],n===null?t[i]=[e]:n.push(e),e.lane=a|536870912),l):null}function Xl(t){if(50<Ti)throw Ti=0,Hr=null,Error(T(185));for(var e=t.return;e!==null;)t=e,e=t.return;return t.tag===3?t.stateNode:null}var pn={};function Ty(t,e,a,n){this.tag=t,this.key=a,this.sibling=this.child=this.return=this.stateNode=this.type=this.elementType=null,this.index=0,this.refCleanup=this.ref=null,this.pendingProps=e,this.dependencies=this.memoizedState=this.updateQueue=this.memoizedProps=null,this.mode=n,this.subtreeFlags=this.flags=0,this.deletions=null,this.childLanes=this.lanes=0,this.alternate=null}function Xt(t,e,a,n){return new Ty(t,e,a,n)}function oo(t){return t=t.prototype,!(!t||!t.isReactComponent)}function qe(t,e){var a=t.alternate;return a===null?(a=Xt(t.tag,e,t.key,t.mode),a.elementType=t.elementType,a.type=t.type,a.stateNode=t.stateNode,a.alternate=t,t.alternate=a):(a.pendingProps=e,a.type=t.type,a.flags=0,a.subtreeFlags=0,a.deletions=null),a.flags=t.flags&65011712,a.childLanes=t.childLanes,a.lanes=t.lanes,a.child=t.child,a.memoizedProps=t.memoizedProps,a.memoizedState=t.memoizedState,a.updateQueue=t.updateQueue,e=t.dependencies,a.dependencies=e===null?null:{lanes:e.lanes,firstContext:e.firstContext},a.sibling=t.sibling,a.index=t.index,a.ref=t.ref,a.refCleanup=t.refCleanup,a}function Xd(t,e){t.flags&=65011714;var a=t.alternate;return a===null?(t.childLanes=0,t.lanes=e,t.child=null,t.subtreeFlags=0,t.memoizedProps=null,t.memoizedState=null,t.updateQueue=null,t.dependencies=null,t.stateNode=null):(t.childLanes=a.childLanes,t.lanes=a.lanes,t.child=a.child,t.subtreeFlags=0,t.deletions=null,t.memoizedProps=a.memoizedProps,t.memoizedState=a.memoizedState,t.updateQueue=a.updateQueue,t.type=a.type,e=a.dependencies,t.dependencies=e===null?null:{lanes:e.lanes,firstContext:e.firstContext}),t}function zl(t,e,a,n,i,l){var u=0;if(n=t,typeof t==\"function\")oo(t)&&(u=1);else if(typeof t==\"string\")u=kv(t,a,Ee.current)?26:t===\"html\"||t===\"head\"||t===\"body\"?27:5;else t:switch(t){case nr:return t=Xt(31,a,e,i),t.elementType=nr,t.lanes=l,t;case sn:return Ba(a.children,i,l,e);case cd:u=8,i|=24;break;case tr:return t=Xt(12,a,e,i|2),t.elementType=tr,t.lanes=l,t;case er:return t=Xt(13,a,e,i),t.elementType=er,t.lanes=l,t;case ar:return t=Xt(19,a,e,i),t.elementType=ar,t.lanes=l,t;default:if(typeof t==\"object\"&&t!==null)switch(t.$$typeof){case Be:u=10;break t;case fd:u=9;break t;case Fr:u=11;break t;case Pr:u=14;break t;case Pe:u=16,n=null;break t}u=29,a=Error(T(130,t===null?\"null\":typeof t,\"\")),n=null}return e=Xt(u,a,e,i),e.elementType=t,e.type=n,e.lanes=l,e}function Ba(t,e,a,n){return t=Xt(7,t,n,e),t.lanes=a,t}function Os(t,e,a){return t=Xt(6,t,null,e),t.lanes=a,t}function Zd(t){var e=Xt(18,null,null,0);return e.stateNode=t,e}function Us(t,e,a){return e=Xt(4,t.children!==null?t.children:[],t.key,e),e.lanes=a,e.stateNode={containerInfo:t.containerInfo,pendingChildren:null,implementation:t.implementation},e}var ef=new WeakMap;function se(t,e){if(typeof t==\"object\"&&t!==null){var a=ef.get(t);return a!==void 0?a:(e={value:t,source:e,stack:Nc(e)},ef.set(t,e),e)}return{value:t,source:e,stack:Nc(e)}}var yn=[],vn=0,Zl=null,wi=0,ie=[],le=0,ya=null,be=1,Se=\"\";function Ue(t,e){yn[vn++]=wi,yn[vn++]=Zl,Zl=t,wi=e}function Kd(t,e,a){ie[le++]=be,ie[le++]=Se,ie[le++]=ya,ya=t;var n=be;t=Se;var i=32-Ft(n)-1;n&=~(1<<i),a+=1;var l=32-Ft(e)+i;if(30<l){var u=i-i%5;l=(n&(1<<u)-1).toString(32),n>>=u,i-=u,be=1<<32-Ft(e)+i|a<<i|n,Se=l+t}else be=1<<l|a<<i|n,Se=t}function co(t){t.return!==null&&(Ue(t,1),Kd(t,1,0))}function fo(t){for(;t===Zl;)Zl=yn[--vn],yn[vn]=null,wi=yn[--vn],yn[vn]=null;for(;t===ya;)ya=ie[--le],ie[le]=null,Se=ie[--le],ie[le]=null,be=ie[--le],ie[le]=null}function Jd(t,e){ie[le++]=be,ie[le++]=Se,ie[le++]=ya,be=e.id,Se=e.overflow,ya=t}var At=null,I=null,L=!1,ra=null,re=!1,vr=Error(T(519));function va(t){var e=Error(T(418,1<arguments.length&&arguments[1]!==void 0&&arguments[1]?\"text\":\"HTML\",\"\"));throw zi(se(e,t)),vr}function af(t){var e=t.stateNode,a=t.type,n=t.memoizedProps;switch(e[kt]=t,e[Yt]=n,a){case\"dialog\":N(\"cancel\",e),N(\"close\",e);break;case\"iframe\":case\"object\":case\"embed\":N(\"load\",e);break;case\"video\":case\"audio\":for(a=0;a<Oi.length;a++)N(Oi[a],e);break;case\"source\":N(\"error\",e);break;case\"img\":case\"image\":case\"link\":N(\"error\",e),N(\"load\",e);break;case\"details\":N(\"toggle\",e);break;case\"input\":N(\"invalid\",e),kd(e,n.value,n.defaultValue,n.checked,n.defaultChecked,n.type,n.name,!0);break;case\"select\":N(\"invalid\",e);break;case\"textarea\":N(\"invalid\",e),xd(e,n.value,n.defaultValue,n.children)}a=n.children,typeof a!=\"string\"&&typeof a!=\"number\"&&typeof a!=\"bigint\"||e.textContent===\"\"+a||n.suppressHydrationWarning===!0||Dm(e.textContent,a)?(n.popover!=null&&(N(\"beforetoggle\",e),N(\"toggle\",e)),n.onScroll!=null&&N(\"scroll\",e),n.onScrollEnd!=null&&N(\"scrollend\",e),n.onClick!=null&&(e.onclick=Ne),e=!0):e=!1,e||va(t,!0)}function nf(t){for(At=t.return;At;)switch(At.tag){case 5:case 31:case 13:re=!1;return;case 27:case 3:re=!0;return;default:At=At.return}}function an(t){if(t!==At)return!1;if(!L)return nf(t),L=!0,!1;var e=t.tag,a;if((a=e!==3&&e!==27)&&((a=e===5)&&(a=t.type,a=!(a!==\"form\"&&a!==\"button\")||Vr(t.type,t.memoizedProps)),a=!a),a&&I&&va(t),nf(t),e===13){if(t=t.memoizedState,t=t!==null?t.dehydrated:null,!t)throw Error(T(317));I=Zf(t)}else if(e===31){if(t=t.memoizedState,t=t!==null?t.dehydrated:null,!t)throw Error(T(317));I=Zf(t)}else e===27?(e=I,Ta(t.type)?(t=Zr,Zr=null,I=t):I=e):I=At?ce(t.stateNode.nextSibling):null;return!0}function La(){I=At=null,L=!1}function _s(){var t=ra;return t!==null&&(Lt===null?Lt=t:Lt.push.apply(Lt,t),ra=null),t}function zi(t){ra===null?ra=[t]:ra.push(t)}var gr=Me(null),Ja=null,He=null;function We(t,e,a){P(gr,e._currentValue),e._currentValue=a}function Le(t){t._currentValue=gr.current,St(gr)}function br(t,e,a){for(;t!==null;){var n=t.alternate;if((t.childLanes&e)!==e?(t.childLanes|=e,n!==null&&(n.childLanes|=e)):n!==null&&(n.childLanes&e)!==e&&(n.childLanes|=e),t===a)break;t=t.return}}function Sr(t,e,a,n){var i=t.child;for(i!==null&&(i.return=t);i!==null;){var l=i.dependencies;if(l!==null){var u=i.child;l=l.firstContext;t:for(;l!==null;){var s=l;l=i;for(var r=0;r<e.length;r++)if(s.context===e[r]){l.lanes|=a,s=l.alternate,s!==null&&(s.lanes|=a),br(l.return,a,t),n||(u=null);break t}l=s.next}}else if(i.tag===18){if(u=i.return,u===null)throw Error(T(341));u.lanes|=a,l=u.alternate,l!==null&&(l.lanes|=a),br(u,a,t),u=null}else u=i.child;if(u!==null)u.return=i;else for(u=i;u!==null;){if(u===t){u=null;break}if(i=u.sibling,i!==null){i.return=u.return,u=i;break}u=u.return}i=u}}function Ln(t,e,a,n){t=null;for(var i=e,l=!1;i!==null;){if(!l){if((i.flags&524288)!==0)l=!0;else if((i.flags&262144)!==0)break}if(i.tag===10){var u=i.alternate;if(u===null)throw Error(T(387));if(u=u.memoizedProps,u!==null){var s=i.type;$t(i.pendingProps.value,u.value)||(t!==null?t.push(s):t=[s])}}else if(i===Ll.current){if(u=i.alternate,u===null)throw Error(T(387));u.memoizedState.memoizedState!==i.memoizedState.memoizedState&&(t!==null?t.push(_i):t=[_i])}i=i.return}t!==null&&Sr(e,t,a,n),e.flags|=262144}function Kl(t){for(t=t.firstContext;t!==null;){if(!$t(t.context._currentValue,t.memoizedValue))return!0;t=t.next}return!1}function Ga(t){Ja=t,He=null,t=t.dependencies,t!==null&&(t.firstContext=null)}function xt(t){return Fd(Ja,t)}function ml(t,e){return Ja===null&&Ga(t),Fd(t,e)}function Fd(t,e){var a=e._currentValue;if(e={context:e,memoizedValue:a,next:null},He===null){if(t===null)throw Error(T(308));He=e,t.dependencies={lanes:0,firstContext:e},t.flags|=524288}else He=He.next=e;return a}var Ey=typeof AbortController<\"u\"?AbortController:function(){var t=[],e=this.signal={aborted:!1,addEventListener:function(a,n){t.push(n)}};this.abort=function(){e.aborted=!0,t.forEach(function(a){return a()})}},My=vt.unstable_scheduleCallback,ky=vt.unstable_NormalPriority,mt={$$typeof:Be,Consumer:null,Provider:null,_currentValue:null,_currentValue2:null,_threadCount:0};function ho(){return{controller:new Ey,data:new Map,refCount:0}}function ji(t){t.refCount--,t.refCount===0&&My(ky,function(){t.controller.abort()})}var hi=null,Tr=0,Cn=0,En=null;function Ay(t,e){if(hi===null){var a=hi=[];Tr=0,Cn=qo(),En={status:\"pending\",value:void 0,then:function(n){a.push(n)}}}return Tr++,e.then(lf,lf),e}function lf(){if(--Tr===0&&hi!==null){En!==null&&(En.status=\"fulfilled\");var t=hi;hi=null,Cn=0,En=null;for(var e=0;e<t.length;e++)(0,t[e])()}}function xy(t,e){var a=[],n={status:\"pending\",value:null,reason:null,then:function(i){a.push(i)}};return t.then(function(){n.status=\"fulfilled\",n.value=e;for(var i=0;i<a.length;i++)(0,a[i])(e)},function(i){for(n.status=\"rejected\",n.reason=i,i=0;i<a.length;i++)(0,a[i])(void 0)}),n}var uf=D.S;D.S=function(t,e){om=Kt(),typeof e==\"object\"&&e!==null&&typeof e.then==\"function\"&&Ay(t,e),uf!==null&&uf(t,e)};var Na=Me(null);function mo(){var t=Na.current;return t!==null?t:J.pooledCache}function Cl(t,e){e===null?P(Na,Na.current):P(Na,e.pool)}function Pd(){var t=mo();return t===null?null:{parent:mt._currentValue,pool:t}}var Gn=Error(T(460)),po=Error(T(474)),Su=Error(T(542)),Jl={then:function(){}};function sf(t){return t=t.status,t===\"fulfilled\"||t===\"rejected\"}function $d(t,e,a){switch(a=t[a],a===void 0?t.push(e):a!==e&&(e.then(Ne,Ne),e=a),e.status){case\"fulfilled\":return e.value;case\"rejected\":throw t=e.reason,of(t),t;default:if(typeof e.status==\"string\")e.then(Ne,Ne);else{if(t=J,t!==null&&100<t.shellSuspendCounter)throw Error(T(482));t=e,t.status=\"pending\",t.then(function(n){if(e.status===\"pending\"){var i=e;i.status=\"fulfilled\",i.value=n}},function(n){if(e.status===\"pending\"){var i=e;i.status=\"rejected\",i.reason=n}})}switch(e.status){case\"fulfilled\":return e.value;case\"rejected\":throw t=e.reason,of(t),t}throw Ha=e,Gn}}function Oa(t){try{var e=t._init;return e(t._payload)}catch(a){throw a!==null&&typeof a==\"object\"&&typeof a.then==\"function\"?(Ha=a,Gn):a}}var Ha=null;function rf(){if(Ha===null)throw Error(T(459));var t=Ha;return Ha=null,t}function of(t){if(t===Gn||t===Su)throw Error(T(483))}var Mn=null,Ci=0;function pl(t){var e=Ci;return Ci+=1,Mn===null&&(Mn=[]),$d(Mn,t,e)}function ti(t,e){e=e.props.ref,t.ref=e!==void 0?e:null}function yl(t,e){throw e.$$typeof===d0?Error(T(525)):(t=Object.prototype.toString.call(e),Error(T(31,t===\"[object Object]\"?\"object with keys {\"+Object.keys(e).join(\", \")+\"}\":t)))}function Wd(t){function e(y,m){if(t){var v=y.deletions;v===null?(y.deletions=[m],y.flags|=16):v.push(m)}}function a(y,m){if(!t)return null;for(;m!==null;)e(y,m),m=m.sibling;return null}function n(y){for(var m=new Map;y!==null;)y.key!==null?m.set(y.key,y):m.set(y.index,y),y=y.sibling;return m}function i(y,m){return y=qe(y,m),y.index=0,y.sibling=null,y}function l(y,m,v){return y.index=v,t?(v=y.alternate,v!==null?(v=v.index,v<m?(y.flags|=67108866,m):v):(y.flags|=67108866,m)):(y.flags|=1048576,m)}function u(y){return t&&y.alternate===null&&(y.flags|=67108866),y}function s(y,m,v,S){return m===null||m.tag!==6?(m=Os(v,y.mode,S),m.return=y,m):(m=i(m,v),m.return=y,m)}function r(y,m,v,S){var A=v.type;return A===sn?d(y,m,v.props.children,S,v.key):m!==null&&(m.elementType===A||typeof A==\"object\"&&A!==null&&A.$$typeof===Pe&&Oa(A)===m.type)?(m=i(m,v.props),ti(m,v),m.return=y,m):(m=zl(v.type,v.key,v.props,null,y.mode,S),ti(m,v),m.return=y,m)}function o(y,m,v,S){return m===null||m.tag!==4||m.stateNode.containerInfo!==v.containerInfo||m.stateNode.implementation!==v.implementation?(m=Us(v,y.mode,S),m.return=y,m):(m=i(m,v.children||[]),m.return=y,m)}function d(y,m,v,S,A){return m===null||m.tag!==7?(m=Ba(v,y.mode,S,A),m.return=y,m):(m=i(m,v),m.return=y,m)}function h(y,m,v){if(typeof m==\"string\"&&m!==\"\"||typeof m==\"number\"||typeof m==\"bigint\")return m=Os(\"\"+m,y.mode,v),m.return=y,m;if(typeof m==\"object\"&&m!==null){switch(m.$$typeof){case ul:return v=zl(m.type,m.key,m.props,null,y.mode,v),ti(v,m),v.return=y,v;case li:return m=Us(m,y.mode,v),m.return=y,m;case Pe:return m=Oa(m),h(y,m,v)}if(ui(m)||Wn(m))return m=Ba(m,y.mode,v,null),m.return=y,m;if(typeof m.then==\"function\")return h(y,pl(m),v);if(m.$$typeof===Be)return h(y,ml(y,m),v);yl(y,m)}return null}function c(y,m,v,S){var A=m!==null?m.key:null;if(typeof v==\"string\"&&v!==\"\"||typeof v==\"number\"||typeof v==\"bigint\")return A!==null?null:s(y,m,\"\"+v,S);if(typeof v==\"object\"&&v!==null){switch(v.$$typeof){case ul:return v.key===A?r(y,m,v,S):null;case li:return v.key===A?o(y,m,v,S):null;case Pe:return v=Oa(v),c(y,m,v,S)}if(ui(v)||Wn(v))return A!==null?null:d(y,m,v,S,null);if(typeof v.then==\"function\")return c(y,m,pl(v),S);if(v.$$typeof===Be)return c(y,m,ml(y,v),S);yl(y,v)}return null}function p(y,m,v,S,A){if(typeof S==\"string\"&&S!==\"\"||typeof S==\"number\"||typeof S==\"bigint\")return y=y.get(v)||null,s(m,y,\"\"+S,A);if(typeof S==\"object\"&&S!==null){switch(S.$$typeof){case ul:return y=y.get(S.key===null?v:S.key)||null,r(m,y,S,A);case li:return y=y.get(S.key===null?v:S.key)||null,o(m,y,S,A);case Pe:return S=Oa(S),p(y,m,v,S,A)}if(ui(S)||Wn(S))return y=y.get(v)||null,d(m,y,S,A,null);if(typeof S.then==\"function\")return p(y,m,v,pl(S),A);if(S.$$typeof===Be)return p(y,m,v,ml(m,S),A);yl(m,S)}return null}function b(y,m,v,S){for(var A=null,x=null,M=m,R=m=0,z=null;M!==null&&R<v.length;R++){M.index>R?(z=M,M=null):z=M.sibling;var O=c(y,M,v[R],S);if(O===null){M===null&&(M=z);break}t&&M&&O.alternate===null&&e(y,M),m=l(O,m,R),x===null?A=O:x.sibling=O,x=O,M=z}if(R===v.length)return a(y,M),L&&Ue(y,R),A;if(M===null){for(;R<v.length;R++)M=h(y,v[R],S),M!==null&&(m=l(M,m,R),x===null?A=M:x.sibling=M,x=M);return L&&Ue(y,R),A}for(M=n(M);R<v.length;R++)z=p(M,y,R,v[R],S),z!==null&&(t&&z.alternate!==null&&M.delete(z.key===null?R:z.key),m=l(z,m,R),x===null?A=z:x.sibling=z,x=z);return t&&M.forEach(function(F){return e(y,F)}),L&&Ue(y,R),A}function g(y,m,v,S){if(v==null)throw Error(T(151));for(var A=null,x=null,M=m,R=m=0,z=null,O=v.next();M!==null&&!O.done;R++,O=v.next()){M.index>R?(z=M,M=null):z=M.sibling;var F=c(y,M,O.value,S);if(F===null){M===null&&(M=z);break}t&&M&&F.alternate===null&&e(y,M),m=l(F,m,R),x===null?A=F:x.sibling=F,x=F,M=z}if(O.done)return a(y,M),L&&Ue(y,R),A;if(M===null){for(;!O.done;R++,O=v.next())O=h(y,O.value,S),O!==null&&(m=l(O,m,R),x===null?A=O:x.sibling=O,x=O);return L&&Ue(y,R),A}for(M=n(M);!O.done;R++,O=v.next())O=p(M,y,R,O.value,S),O!==null&&(t&&O.alternate!==null&&M.delete(O.key===null?R:O.key),m=l(O,m,R),x===null?A=O:x.sibling=O,x=O);return t&&M.forEach(function(Dt){return e(y,Dt)}),L&&Ue(y,R),A}function E(y,m,v,S){if(typeof v==\"object\"&&v!==null&&v.type===sn&&v.key===null&&(v=v.props.children),typeof v==\"object\"&&v!==null){switch(v.$$typeof){case ul:t:{for(var A=v.key;m!==null;){if(m.key===A){if(A=v.type,A===sn){if(m.tag===7){a(y,m.sibling),S=i(m,v.props.children),S.return=y,y=S;break t}}else if(m.elementType===A||typeof A==\"object\"&&A!==null&&A.$$typeof===Pe&&Oa(A)===m.type){a(y,m.sibling),S=i(m,v.props),ti(S,v),S.return=y,y=S;break t}a(y,m);break}else e(y,m);m=m.sibling}v.type===sn?(S=Ba(v.props.children,y.mode,S,v.key),S.return=y,y=S):(S=zl(v.type,v.key,v.props,null,y.mode,S),ti(S,v),S.return=y,y=S)}return u(y);case li:t:{for(A=v.key;m!==null;){if(m.key===A)if(m.tag===4&&m.stateNode.containerInfo===v.containerInfo&&m.stateNode.implementation===v.implementation){a(y,m.sibling),S=i(m,v.children||[]),S.return=y,y=S;break t}else{a(y,m);break}else e(y,m);m=m.sibling}S=Us(v,y.mode,S),S.return=y,y=S}return u(y);case Pe:return v=Oa(v),E(y,m,v,S)}if(ui(v))return b(y,m,v,S);if(Wn(v)){if(A=Wn(v),typeof A!=\"function\")throw Error(T(150));return v=A.call(v),g(y,m,v,S)}if(typeof v.then==\"function\")return E(y,m,pl(v),S);if(v.$$typeof===Be)return E(y,m,ml(y,v),S);yl(y,v)}return typeof v==\"string\"&&v!==\"\"||typeof v==\"number\"||typeof v==\"bigint\"?(v=\"\"+v,m!==null&&m.tag===6?(a(y,m.sibling),S=i(m,v),S.return=y,y=S):(a(y,m),S=Os(v,y.mode,S),S.return=y,y=S),u(y)):a(y,m)}return function(y,m,v,S){try{Ci=0;var A=E(y,m,v,S);return Mn=null,A}catch(M){if(M===Gn||M===Su)throw M;var x=Xt(29,M,null,y.mode);return x.lanes=S,x.return=y,x}}}var Ya=Wd(!0),Id=Wd(!1),$e=!1;function yo(t){t.updateQueue={baseState:t.memoizedState,firstBaseUpdate:null,lastBaseUpdate:null,shared:{pending:null,lanes:0,hiddenCallbacks:null},callbacks:null}}function Er(t,e){t=t.updateQueue,e.updateQueue===t&&(e.updateQueue={baseState:t.baseState,firstBaseUpdate:t.firstBaseUpdate,lastBaseUpdate:t.lastBaseUpdate,shared:t.shared,callbacks:null})}function oa(t){return{lane:t,tag:0,payload:null,callback:null,next:null}}function ca(t,e,a){var n=t.updateQueue;if(n===null)return null;if(n=n.shared,(G&2)!==0){var i=n.pending;return i===null?e.next=e:(e.next=i.next,i.next=e),n.pending=e,e=Xl(t),Qd(t,null,a),e}return bu(t,n,e,a),Xl(t)}function mi(t,e,a){if(e=e.updateQueue,e!==null&&(e=e.shared,(a&4194048)!==0)){var n=e.lanes;n&=t.pendingLanes,a|=n,e.lanes=a,vd(t,a)}}function Bs(t,e){var a=t.updateQueue,n=t.alternate;if(n!==null&&(n=n.updateQueue,a===n)){var i=null,l=null;if(a=a.firstBaseUpdate,a!==null){do{var u={lane:a.lane,tag:a.tag,payload:a.payload,callback:null,next:null};l===null?i=l=u:l=l.next=u,a=a.next}while(a!==null);l===null?i=l=e:l=l.next=e}else i=l=e;a={baseState:n.baseState,firstBaseUpdate:i,lastBaseUpdate:l,shared:n.shared,callbacks:n.callbacks},t.updateQueue=a;return}t=a.lastBaseUpdate,t===null?a.firstBaseUpdate=e:t.next=e,a.lastBaseUpdate=e}var Mr=!1;function pi(){if(Mr){var t=En;if(t!==null)throw t}}function yi(t,e,a,n){Mr=!1;var i=t.updateQueue;$e=!1;var l=i.firstBaseUpdate,u=i.lastBaseUpdate,s=i.shared.pending;if(s!==null){i.shared.pending=null;var r=s,o=r.next;r.next=null,u===null?l=o:u.next=o,u=r;var d=t.alternate;d!==null&&(d=d.updateQueue,s=d.lastBaseUpdate,s!==u&&(s===null?d.firstBaseUpdate=o:s.next=o,d.lastBaseUpdate=r))}if(l!==null){var h=i.baseState;u=0,d=o=r=null,s=l;do{var c=s.lane&-536870913,p=c!==s.lane;if(p?(q&c)===c:(n&c)===c){c!==0&&c===Cn&&(Mr=!0),d!==null&&(d=d.next={lane:0,tag:s.tag,payload:s.payload,callback:null,next:null});t:{var b=t,g=s;c=e;var E=a;switch(g.tag){case 1:if(b=g.payload,typeof b==\"function\"){h=b.call(E,h,c);break t}h=b;break t;case 3:b.flags=b.flags&-65537|128;case 0:if(b=g.payload,c=typeof b==\"function\"?b.call(E,h,c):b,c==null)break t;h=tt({},h,c);break t;case 2:$e=!0}}c=s.callback,c!==null&&(t.flags|=64,p&&(t.flags|=8192),p=i.callbacks,p===null?i.callbacks=[c]:p.push(c))}else p={lane:c,tag:s.tag,payload:s.payload,callback:s.callback,next:null},d===null?(o=d=p,r=h):d=d.next=p,u|=c;if(s=s.next,s===null){if(s=i.shared.pending,s===null)break;p=s,s=p.next,p.next=null,i.lastBaseUpdate=p,i.shared.pending=null}}while(!0);d===null&&(r=h),i.baseState=r,i.firstBaseUpdate=o,i.lastBaseUpdate=d,l===null&&(i.shared.lanes=0),ba|=u,t.lanes=u,t.memoizedState=h}}function th(t,e){if(typeof t!=\"function\")throw Error(T(191,t));t.call(e)}function eh(t,e){var a=t.callbacks;if(a!==null)for(t.callbacks=null,t=0;t<a.length;t++)th(a[t],e)}var Dn=Me(null),Fl=Me(0);function cf(t,e){t=Xe,P(Fl,t),P(Dn,e),Xe=t|e.baseLanes}function kr(){P(Fl,Xe),P(Dn,Dn.current)}function vo(){Xe=Fl.current,St(Dn),St(Fl)}var Wt=Me(null),oe=null;function Ie(t){var e=t.alternate;P(ot,ot.current&1),P(Wt,t),oe===null&&(e===null||Dn.current!==null||e.memoizedState!==null)&&(oe=t)}function Ar(t){P(ot,ot.current),P(Wt,t),oe===null&&(oe=t)}function ah(t){t.tag===22?(P(ot,ot.current),P(Wt,t),oe===null&&(oe=t)):ta(t)}function ta(){P(ot,ot.current),P(Wt,Wt.current)}function Qt(t){St(Wt),oe===t&&(oe=null),St(ot)}var ot=Me(0);function Pl(t){for(var e=t;e!==null;){if(e.tag===13){var a=e.memoizedState;if(a!==null&&(a=a.dehydrated,a===null||Qr(a)||Xr(a)))return e}else if(e.tag===19&&(e.memoizedProps.revealOrder===\"forwards\"||e.memoizedProps.revealOrder===\"backwards\"||e.memoizedProps.revealOrder===\"unstable_legacy-backwards\"||e.memoizedProps.revealOrder===\"together\")){if((e.flags&128)!==0)return e}else if(e.child!==null){e.child.return=e,e=e.child;continue}if(e===t)break;for(;e.sibling===null;){if(e.return===null||e.return===t)return null;e=e.return}e.sibling.return=e.return,e=e.sibling}return null}var Ve=0,_=null,X=null,dt=null,$l=!1,kn=!1,Va=!1,Wl=0,Di=0,An=null,wy=0;function ut(){throw Error(T(321))}function go(t,e){if(e===null)return!1;for(var a=0;a<e.length&&a<t.length;a++)if(!$t(t[a],e[a]))return!1;return!0}function bo(t,e,a,n,i,l){return Ve=l,_=e,e.memoizedState=null,e.updateQueue=null,e.lanes=0,D.H=t===null||t.memoizedState===null?Uh:Do,Va=!1,l=a(n,i),Va=!1,kn&&(l=ih(e,a,n,i)),nh(t),l}function nh(t){D.H=Ri;var e=X!==null&&X.next!==null;if(Ve=0,dt=X=_=null,$l=!1,Di=0,An=null,e)throw Error(T(300));t===null||pt||(t=t.dependencies,t!==null&&Kl(t)&&(pt=!0))}function ih(t,e,a,n){_=t;var i=0;do{if(kn&&(An=null),Di=0,kn=!1,25<=i)throw Error(T(301));if(i+=1,dt=X=null,t.updateQueue!=null){var l=t.updateQueue;l.lastEffect=null,l.events=null,l.stores=null,l.memoCache!=null&&(l.memoCache.index=0)}D.H=_h,l=e(a,n)}while(kn);return l}function zy(){var t=D.H,e=t.useState()[0];return e=typeof e.then==\"function\"?Qi(e):e,t=t.useState()[0],(X!==null?X.memoizedState:null)!==t&&(_.flags|=1024),e}function So(){var t=Wl!==0;return Wl=0,t}function To(t,e,a){e.updateQueue=t.updateQueue,e.flags&=-2053,t.lanes&=~a}function Eo(t){if($l){for(t=t.memoizedState;t!==null;){var e=t.queue;e!==null&&(e.pending=null),t=t.next}$l=!1}Ve=0,dt=X=_=null,kn=!1,Di=Wl=0,An=null}function _t(){var t={memoizedState:null,baseState:null,baseQueue:null,queue:null,next:null};return dt===null?_.memoizedState=dt=t:dt=dt.next=t,dt}function ct(){if(X===null){var t=_.alternate;t=t!==null?t.memoizedState:null}else t=X.next;var e=dt===null?_.memoizedState:dt.next;if(e!==null)dt=e,X=t;else{if(t===null)throw _.alternate===null?Error(T(467)):Error(T(310));X=t,t={memoizedState:X.memoizedState,baseState:X.baseState,baseQueue:X.baseQueue,queue:X.queue,next:null},dt===null?_.memoizedState=dt=t:dt=dt.next=t}return dt}function Tu(){return{lastEffect:null,events:null,stores:null,memoCache:null}}function Qi(t){var e=Di;return Di+=1,An===null&&(An=[]),t=$d(An,t,e),e=_,(dt===null?e.memoizedState:dt.next)===null&&(e=e.alternate,D.H=e===null||e.memoizedState===null?Uh:Do),t}function Eu(t){if(t!==null&&typeof t==\"object\"){if(typeof t.then==\"function\")return Qi(t);if(t.$$typeof===Be)return xt(t)}throw Error(T(438,String(t)))}function Mo(t){var e=null,a=_.updateQueue;if(a!==null&&(e=a.memoCache),e==null){var n=_.alternate;n!==null&&(n=n.updateQueue,n!==null&&(n=n.memoCache,n!=null&&(e={data:n.data.map(function(i){return i.slice()}),index:0})))}if(e==null&&(e={data:[],index:0}),a===null&&(a=Tu(),_.updateQueue=a),a.memoCache=e,a=e.data[e.index],a===void 0)for(a=e.data[e.index]=Array(t),n=0;n<t;n++)a[n]=h0;return e.index++,a}function je(t,e){return typeof e==\"function\"?e(t):e}function Dl(t){var e=ct();return ko(e,X,t)}function ko(t,e,a){var n=t.queue;if(n===null)throw Error(T(311));n.lastRenderedReducer=a;var i=t.baseQueue,l=n.pending;if(l!==null){if(i!==null){var u=i.next;i.next=l.next,l.next=u}e.baseQueue=i=l,n.pending=null}if(l=t.baseState,i===null)t.memoizedState=l;else{e=i.next;var s=u=null,r=null,o=e,d=!1;do{var h=o.lane&-536870913;if(h!==o.lane?(q&h)===h:(Ve&h)===h){var c=o.revertLane;if(c===0)r!==null&&(r=r.next={lane:0,revertLane:0,gesture:null,action:o.action,hasEagerState:o.hasEagerState,eagerState:o.eagerState,next:null}),h===Cn&&(d=!0);else if((Ve&c)===c){o=o.next,c===Cn&&(d=!0);continue}else h={lane:0,revertLane:o.revertLane,gesture:null,action:o.action,hasEagerState:o.hasEagerState,eagerState:o.eagerState,next:null},r===null?(s=r=h,u=l):r=r.next=h,_.lanes|=c,ba|=c;h=o.action,Va&&a(l,h),l=o.hasEagerState?o.eagerState:a(l,h)}else c={lane:h,revertLane:o.revertLane,gesture:o.gesture,action:o.action,hasEagerState:o.hasEagerState,eagerState:o.eagerState,next:null},r===null?(s=r=c,u=l):r=r.next=c,_.lanes|=h,ba|=h;o=o.next}while(o!==null&&o!==e);if(r===null?u=l:r.next=s,!$t(l,t.memoizedState)&&(pt=!0,d&&(a=En,a!==null)))throw a;t.memoizedState=l,t.baseState=u,t.baseQueue=r,n.lastRenderedState=l}return i===null&&(n.lanes=0),[t.memoizedState,n.dispatch]}function Ns(t){var e=ct(),a=e.queue;if(a===null)throw Error(T(311));a.lastRenderedReducer=t;var n=a.dispatch,i=a.pending,l=e.memoizedState;if(i!==null){a.pending=null;var u=i=i.next;do l=t(l,u.action),u=u.next;while(u!==i);$t(l,e.memoizedState)||(pt=!0),e.memoizedState=l,e.baseQueue===null&&(e.baseState=l),a.lastRenderedState=l}return[l,n]}function lh(t,e,a){var n=_,i=ct(),l=L;if(l){if(a===void 0)throw Error(T(407));a=a()}else a=e();var u=!$t((X||i).memoizedState,a);if(u&&(i.memoizedState=a,pt=!0),i=i.queue,Ao(rh.bind(null,n,i,t),[t]),i.getSnapshot!==e||u||dt!==null&&dt.memoizedState.tag&1){if(n.flags|=2048,Rn(9,{destroy:void 0},sh.bind(null,n,i,a,e),null),J===null)throw Error(T(349));l||(Ve&127)!==0||uh(n,e,a)}return a}function uh(t,e,a){t.flags|=16384,t={getSnapshot:e,value:a},e=_.updateQueue,e===null?(e=Tu(),_.updateQueue=e,e.stores=[t]):(a=e.stores,a===null?e.stores=[t]:a.push(t))}function sh(t,e,a,n){e.value=a,e.getSnapshot=n,oh(e)&&ch(t)}function rh(t,e,a){return a(function(){oh(e)&&ch(t)})}function oh(t){var e=t.getSnapshot;t=t.value;try{var a=e();return!$t(t,a)}catch{return!0}}function ch(t){var e=Ka(t,2);e!==null&&Gt(e,t,2)}function xr(t){var e=_t();if(typeof t==\"function\"){var a=t;if(t=a(),Va){aa(!0);try{a()}finally{aa(!1)}}}return e.memoizedState=e.baseState=t,e.queue={pending:null,lanes:0,dispatch:null,lastRenderedReducer:je,lastRenderedState:t},e}function fh(t,e,a,n){return t.baseState=a,ko(t,X,typeof n==\"function\"?n:je)}function Cy(t,e,a,n,i){if(ku(t))throw Error(T(485));if(t=e.action,t!==null){var l={payload:i,action:t,next:null,isTransition:!0,status:\"pending\",value:null,reason:null,listeners:[],then:function(u){l.listeners.push(u)}};D.T!==null?a(!0):l.isTransition=!1,n(l),a=e.pending,a===null?(l.next=e.pending=l,dh(e,l)):(l.next=a.next,e.pending=a.next=l)}}function dh(t,e){var a=e.action,n=e.payload,i=t.state;if(e.isTransition){var l=D.T,u={};D.T=u;try{var s=a(i,n),r=D.S;r!==null&&r(u,s),ff(t,e,s)}catch(o){wr(t,e,o)}finally{l!==null&&u.types!==null&&(l.types=u.types),D.T=l}}else try{l=a(i,n),ff(t,e,l)}catch(o){wr(t,e,o)}}function ff(t,e,a){a!==null&&typeof a==\"object\"&&typeof a.then==\"function\"?a.then(function(n){df(t,e,n)},function(n){return wr(t,e,n)}):df(t,e,a)}function df(t,e,a){e.status=\"fulfilled\",e.value=a,hh(e),t.state=a,e=t.pending,e!==null&&(a=e.next,a===e?t.pending=null:(a=a.next,e.next=a,dh(t,a)))}function wr(t,e,a){var n=t.pending;if(t.pending=null,n!==null){n=n.next;do e.status=\"rejected\",e.reason=a,hh(e),e=e.next;while(e!==n)}t.action=null}function hh(t){t=t.listeners;for(var e=0;e<t.length;e++)(0,t[e])()}function mh(t,e){return e}function hf(t,e){if(L){var a=J.formState;if(a!==null){t:{var n=_;if(L){if(I){e:{for(var i=I,l=re;i.nodeType!==8;){if(!l){i=null;break e}if(i=ce(i.nextSibling),i===null){i=null;break e}}l=i.data,i=l===\"F!\"||l===\"F\"?i:null}if(i){I=ce(i.nextSibling),n=i.data===\"F!\";break t}}va(n)}n=!1}n&&(e=a[0])}}return a=_t(),a.memoizedState=a.baseState=e,n={pending:null,lanes:0,dispatch:null,lastRenderedReducer:mh,lastRenderedState:e},a.queue=n,a=Dh.bind(null,_,n),n.dispatch=a,n=xr(!1),l=Co.bind(null,_,!1,n.queue),n=_t(),i={state:e,dispatch:null,action:t,pending:null},n.queue=i,a=Cy.bind(null,_,i,l,a),i.dispatch=a,n.memoizedState=t,[e,a,!1]}function mf(t){var e=ct();return ph(e,X,t)}function ph(t,e,a){if(e=ko(t,e,mh)[0],t=Dl(je)[0],typeof e==\"object\"&&e!==null&&typeof e.then==\"function\")try{var n=Qi(e)}catch(u){throw u===Gn?Su:u}else n=e;e=ct();var i=e.queue,l=i.dispatch;return a!==e.memoizedState&&(_.flags|=2048,Rn(9,{destroy:void 0},Dy.bind(null,i,a),null)),[n,l,t]}function Dy(t,e){t.action=e}function pf(t){var e=ct(),a=X;if(a!==null)return ph(e,a,t);ct(),e=e.memoizedState,a=ct();var n=a.queue.dispatch;return a.memoizedState=t,[e,n,!1]}function Rn(t,e,a,n){return t={tag:t,create:a,deps:n,inst:e,next:null},e=_.updateQueue,e===null&&(e=Tu(),_.updateQueue=e),a=e.lastEffect,a===null?e.lastEffect=t.next=t:(n=a.next,a.next=t,t.next=n,e.lastEffect=t),t}function yh(){return ct().memoizedState}function Rl(t,e,a,n){var i=_t();_.flags|=t,i.memoizedState=Rn(1|e,{destroy:void 0},a,n===void 0?null:n)}function Mu(t,e,a,n){var i=ct();n=n===void 0?null:n;var l=i.memoizedState.inst;X!==null&&n!==null&&go(n,X.memoizedState.deps)?i.memoizedState=Rn(e,l,a,n):(_.flags|=t,i.memoizedState=Rn(1|e,l,a,n))}function yf(t,e){Rl(8390656,8,t,e)}function Ao(t,e){Mu(2048,8,t,e)}function Ry(t){_.flags|=4;var e=_.updateQueue;if(e===null)e=Tu(),_.updateQueue=e,e.events=[t];else{var a=e.events;a===null?e.events=[t]:a.push(t)}}function vh(t){var e=ct().memoizedState;return Ry({ref:e,nextImpl:t}),function(){if((G&2)!==0)throw Error(T(440));return e.impl.apply(void 0,arguments)}}function gh(t,e){return Mu(4,2,t,e)}function bh(t,e){return Mu(4,4,t,e)}function Sh(t,e){if(typeof e==\"function\"){t=t();var a=e(t);return function(){typeof a==\"function\"?a():e(null)}}if(e!=null)return t=t(),e.current=t,function(){e.current=null}}function Th(t,e,a){a=a!=null?a.concat([t]):null,Mu(4,4,Sh.bind(null,e,t),a)}function xo(){}function Eh(t,e){var a=ct();e=e===void 0?null:e;var n=a.memoizedState;return e!==null&&go(e,n[1])?n[0]:(a.memoizedState=[t,e],t)}function Mh(t,e){var a=ct();e=e===void 0?null:e;var n=a.memoizedState;if(e!==null&&go(e,n[1]))return n[0];if(n=t(),Va){aa(!0);try{t()}finally{aa(!1)}}return a.memoizedState=[n,e],n}function wo(t,e,a){return a===void 0||(Ve&1073741824)!==0&&(q&261930)===0?t.memoizedState=e:(t.memoizedState=a,t=fm(),_.lanes|=t,ba|=t,a)}function kh(t,e,a,n){return $t(a,e)?a:Dn.current!==null?(t=wo(t,a,n),$t(t,e)||(pt=!0),t):(Ve&42)===0||(Ve&1073741824)!==0&&(q&261930)===0?(pt=!0,t.memoizedState=a):(t=fm(),_.lanes|=t,ba|=t,e)}function Ah(t,e,a,n,i){var l=Y.p;Y.p=l!==0&&8>l?l:8;var u=D.T,s={};D.T=s,Co(t,!1,e,a);try{var r=i(),o=D.S;if(o!==null&&o(s,r),r!==null&&typeof r==\"object\"&&typeof r.then==\"function\"){var d=xy(r,n);vi(t,e,d,Pt(t))}else vi(t,e,n,Pt(t))}catch(h){vi(t,e,{then:function(){},status:\"rejected\",reason:h},Pt())}finally{Y.p=l,u!==null&&s.types!==null&&(u.types=s.types),D.T=u}}function Oy(){}function zr(t,e,a,n){if(t.tag!==5)throw Error(T(476));var i=xh(t).queue;Ah(t,i,e,_a,a===null?Oy:function(){return wh(t),a(n)})}function xh(t){var e=t.memoizedState;if(e!==null)return e;e={memoizedState:_a,baseState:_a,baseQueue:null,queue:{pending:null,lanes:0,dispatch:null,lastRenderedReducer:je,lastRenderedState:_a},next:null};var a={};return e.next={memoizedState:a,baseState:a,baseQueue:null,queue:{pending:null,lanes:0,dispatch:null,lastRenderedReducer:je,lastRenderedState:a},next:null},t.memoizedState=e,t=t.alternate,t!==null&&(t.memoizedState=e),e}function wh(t){var e=xh(t);e.next===null&&(e=t.alternate.memoizedState),vi(t,e.next.queue,{},Pt())}function zo(){return xt(_i)}function zh(){return ct().memoizedState}function Ch(){return ct().memoizedState}function Uy(t){for(var e=t.return;e!==null;){switch(e.tag){case 24:case 3:var a=Pt();t=oa(a);var n=ca(e,t,a);n!==null&&(Gt(n,e,a),mi(n,e,a)),e={cache:ho()},t.payload=e;return}e=e.return}}function _y(t,e,a){var n=Pt();a={lane:n,revertLane:0,gesture:null,action:a,hasEagerState:!1,eagerState:null,next:null},ku(t)?Rh(e,a):(a=ro(t,e,a,n),a!==null&&(Gt(a,t,n),Oh(a,e,n)))}function Dh(t,e,a){var n=Pt();vi(t,e,a,n)}function vi(t,e,a,n){var i={lane:n,revertLane:0,gesture:null,action:a,hasEagerState:!1,eagerState:null,next:null};if(ku(t))Rh(e,i);else{var l=t.alternate;if(t.lanes===0&&(l===null||l.lanes===0)&&(l=e.lastRenderedReducer,l!==null))try{var u=e.lastRenderedState,s=l(u,a);if(i.hasEagerState=!0,i.eagerState=s,$t(s,u))return bu(t,e,i,0),J===null&&gu(),!1}catch{}if(a=ro(t,e,i,n),a!==null)return Gt(a,t,n),Oh(a,e,n),!0}return!1}function Co(t,e,a,n){if(n={lane:2,revertLane:qo(),gesture:null,action:n,hasEagerState:!1,eagerState:null,next:null},ku(t)){if(e)throw Error(T(479))}else e=ro(t,a,n,2),e!==null&&Gt(e,t,2)}function ku(t){var e=t.alternate;return t===_||e!==null&&e===_}function Rh(t,e){kn=$l=!0;var a=t.pending;a===null?e.next=e:(e.next=a.next,a.next=e),t.pending=e}function Oh(t,e,a){if((a&4194048)!==0){var n=e.lanes;n&=t.pendingLanes,a|=n,e.lanes=a,vd(t,a)}}var Ri={readContext:xt,use:Eu,useCallback:ut,useContext:ut,useEffect:ut,useImperativeHandle:ut,useLayoutEffect:ut,useInsertionEffect:ut,useMemo:ut,useReducer:ut,useRef:ut,useState:ut,useDebugValue:ut,useDeferredValue:ut,useTransition:ut,useSyncExternalStore:ut,useId:ut,useHostTransitionStatus:ut,useFormState:ut,useActionState:ut,useOptimistic:ut,useMemoCache:ut,useCacheRefresh:ut};Ri.useEffectEvent=ut;var Uh={readContext:xt,use:Eu,useCallback:function(t,e){return _t().memoizedState=[t,e===void 0?null:e],t},useContext:xt,useEffect:yf,useImperativeHandle:function(t,e,a){a=a!=null?a.concat([t]):null,Rl(4194308,4,Sh.bind(null,e,t),a)},useLayoutEffect:function(t,e){return Rl(4194308,4,t,e)},useInsertionEffect:function(t,e){Rl(4,2,t,e)},useMemo:function(t,e){var a=_t();e=e===void 0?null:e;var n=t();if(Va){aa(!0);try{t()}finally{aa(!1)}}return a.memoizedState=[n,e],n},useReducer:function(t,e,a){var n=_t();if(a!==void 0){var i=a(e);if(Va){aa(!0);try{a(e)}finally{aa(!1)}}}else i=e;return n.memoizedState=n.baseState=i,t={pending:null,lanes:0,dispatch:null,lastRenderedReducer:t,lastRenderedState:i},n.queue=t,t=t.dispatch=_y.bind(null,_,t),[n.memoizedState,t]},useRef:function(t){var e=_t();return t={current:t},e.memoizedState=t},useState:function(t){t=xr(t);var e=t.queue,a=Dh.bind(null,_,e);return e.dispatch=a,[t.memoizedState,a]},useDebugValue:xo,useDeferredValue:function(t,e){var a=_t();return wo(a,t,e)},useTransition:function(){var t=xr(!1);return t=Ah.bind(null,_,t.queue,!0,!1),_t().memoizedState=t,[!1,t]},useSyncExternalStore:function(t,e,a){var n=_,i=_t();if(L){if(a===void 0)throw Error(T(407));a=a()}else{if(a=e(),J===null)throw Error(T(349));(q&127)!==0||uh(n,e,a)}i.memoizedState=a;var l={value:a,getSnapshot:e};return i.queue=l,yf(rh.bind(null,n,l,t),[t]),n.flags|=2048,Rn(9,{destroy:void 0},sh.bind(null,n,l,a,e),null),a},useId:function(){var t=_t(),e=J.identifierPrefix;if(L){var a=Se,n=be;a=(n&~(1<<32-Ft(n)-1)).toString(32)+a,e=\"_\"+e+\"R_\"+a,a=Wl++,0<a&&(e+=\"H\"+a.toString(32)),e+=\"_\"}else a=wy++,e=\"_\"+e+\"r_\"+a.toString(32)+\"_\";return t.memoizedState=e},useHostTransitionStatus:zo,useFormState:hf,useActionState:hf,useOptimistic:function(t){var e=_t();e.memoizedState=e.baseState=t;var a={pending:null,lanes:0,dispatch:null,lastRenderedReducer:null,lastRenderedState:null};return e.queue=a,e=Co.bind(null,_,!0,a),a.dispatch=e,[t,e]},useMemoCache:Mo,useCacheRefresh:function(){return _t().memoizedState=Uy.bind(null,_)},useEffectEvent:function(t){var e=_t(),a={impl:t};return e.memoizedState=a,function(){if((G&2)!==0)throw Error(T(440));return a.impl.apply(void 0,arguments)}}},Do={readContext:xt,use:Eu,useCallback:Eh,useContext:xt,useEffect:Ao,useImperativeHandle:Th,useInsertionEffect:gh,useLayoutEffect:bh,useMemo:Mh,useReducer:Dl,useRef:yh,useState:function(){return Dl(je)},useDebugValue:xo,useDeferredValue:function(t,e){var a=ct();return kh(a,X.memoizedState,t,e)},useTransition:function(){var t=Dl(je)[0],e=ct().memoizedState;return[typeof t==\"boolean\"?t:Qi(t),e]},useSyncExternalStore:lh,useId:zh,useHostTransitionStatus:zo,useFormState:mf,useActionState:mf,useOptimistic:function(t,e){var a=ct();return fh(a,X,t,e)},useMemoCache:Mo,useCacheRefresh:Ch};Do.useEffectEvent=vh;var _h={readContext:xt,use:Eu,useCallback:Eh,useContext:xt,useEffect:Ao,useImperativeHandle:Th,useInsertionEffect:gh,useLayoutEffect:bh,useMemo:Mh,useReducer:Ns,useRef:yh,useState:function(){return Ns(je)},useDebugValue:xo,useDeferredValue:function(t,e){var a=ct();return X===null?wo(a,t,e):kh(a,X.memoizedState,t,e)},useTransition:function(){var t=Ns(je)[0],e=ct().memoizedState;return[typeof t==\"boolean\"?t:Qi(t),e]},useSyncExternalStore:lh,useId:zh,useHostTransitionStatus:zo,useFormState:pf,useActionState:pf,useOptimistic:function(t,e){var a=ct();return X!==null?fh(a,X,t,e):(a.baseState=t,[t,a.queue.dispatch])},useMemoCache:Mo,useCacheRefresh:Ch};_h.useEffectEvent=vh;function Hs(t,e,a,n){e=t.memoizedState,a=a(n,e),a=a==null?e:tt({},e,a),t.memoizedState=a,t.lanes===0&&(t.updateQueue.baseState=a)}var Cr={enqueueSetState:function(t,e,a){t=t._reactInternals;var n=Pt(),i=oa(n);i.payload=e,a!=null&&(i.callback=a),e=ca(t,i,n),e!==null&&(Gt(e,t,n),mi(e,t,n))},enqueueReplaceState:function(t,e,a){t=t._reactInternals;var n=Pt(),i=oa(n);i.tag=1,i.payload=e,a!=null&&(i.callback=a),e=ca(t,i,n),e!==null&&(Gt(e,t,n),mi(e,t,n))},enqueueForceUpdate:function(t,e){t=t._reactInternals;var a=Pt(),n=oa(a);n.tag=2,e!=null&&(n.callback=e),e=ca(t,n,a),e!==null&&(Gt(e,t,a),mi(e,t,a))}};function vf(t,e,a,n,i,l,u){return t=t.stateNode,typeof t.shouldComponentUpdate==\"function\"?t.shouldComponentUpdate(n,l,u):e.prototype&&e.prototype.isPureReactComponent?!xi(a,n)||!xi(i,l):!0}function gf(t,e,a,n){t=e.state,typeof e.componentWillReceiveProps==\"function\"&&e.componentWillReceiveProps(a,n),typeof e.UNSAFE_componentWillReceiveProps==\"function\"&&e.UNSAFE_componentWillReceiveProps(a,n),e.state!==t&&Cr.enqueueReplaceState(e,e.state,null)}function ja(t,e){var a=e;if(\"ref\"in e){a={};for(var n in e)n!==\"ref\"&&(a[n]=e[n])}if(t=t.defaultProps){a===e&&(a=tt({},a));for(var i in t)a[i]===void 0&&(a[i]=t[i])}return a}function Bh(t){Ql(t)}function Nh(t){console.error(t)}function Hh(t){Ql(t)}function Il(t,e){try{var a=t.onUncaughtError;a(e.value,{componentStack:e.stack})}catch(n){setTimeout(function(){throw n})}}function bf(t,e,a){try{var n=t.onCaughtError;n(a.value,{componentStack:a.stack,errorBoundary:e.tag===1?e.stateNode:null})}catch(i){setTimeout(function(){throw i})}}function Dr(t,e,a){return a=oa(a),a.tag=3,a.payload={element:null},a.callback=function(){Il(t,e)},a}function qh(t){return t=oa(t),t.tag=3,t}function Lh(t,e,a,n){var i=a.type.getDerivedStateFromError;if(typeof i==\"function\"){var l=n.value;t.payload=function(){return i(l)},t.callback=function(){bf(e,a,n)}}var u=a.stateNode;u!==null&&typeof u.componentDidCatch==\"function\"&&(t.callback=function(){bf(e,a,n),typeof i!=\"function\"&&(fa===null?fa=new Set([this]):fa.add(this));var s=n.stack;this.componentDidCatch(n.value,{componentStack:s!==null?s:\"\"})})}function By(t,e,a,n,i){if(a.flags|=32768,n!==null&&typeof n==\"object\"&&typeof n.then==\"function\"){if(e=a.alternate,e!==null&&Ln(e,a,i,!0),a=Wt.current,a!==null){switch(a.tag){case 31:case 13:return oe===null?iu():a.alternate===null&&st===0&&(st=3),a.flags&=-257,a.flags|=65536,a.lanes=i,n===Jl?a.flags|=16384:(e=a.updateQueue,e===null?a.updateQueue=new Set([n]):e.add(n),Js(t,n,i)),!1;case 22:return a.flags|=65536,n===Jl?a.flags|=16384:(e=a.updateQueue,e===null?(e={transitions:null,markerInstances:null,retryQueue:new Set([n])},a.updateQueue=e):(a=e.retryQueue,a===null?e.retryQueue=new Set([n]):a.add(n)),Js(t,n,i)),!1}throw Error(T(435,a.tag))}return Js(t,n,i),iu(),!1}if(L)return e=Wt.current,e!==null?((e.flags&65536)===0&&(e.flags|=256),e.flags|=65536,e.lanes=i,n!==vr&&(t=Error(T(422),{cause:n}),zi(se(t,a)))):(n!==vr&&(e=Error(T(423),{cause:n}),zi(se(e,a))),t=t.current.alternate,t.flags|=65536,i&=-i,t.lanes|=i,n=se(n,a),i=Dr(t.stateNode,n,i),Bs(t,i),st!==4&&(st=2)),!1;var l=Error(T(520),{cause:n});if(l=se(l,a),Si===null?Si=[l]:Si.push(l),st!==4&&(st=2),e===null)return!0;n=se(n,a),a=e;do{switch(a.tag){case 3:return a.flags|=65536,t=i&-i,a.lanes|=t,t=Dr(a.stateNode,n,t),Bs(a,t),!1;case 1:if(e=a.type,l=a.stateNode,(a.flags&128)===0&&(typeof e.getDerivedStateFromError==\"function\"||l!==null&&typeof l.componentDidCatch==\"function\"&&(fa===null||!fa.has(l))))return a.flags|=65536,i&=-i,a.lanes|=i,i=qh(i),Lh(i,t,a,n),Bs(a,i),!1}a=a.return}while(a!==null);return!1}var Ro=Error(T(461)),pt=!1;function Mt(t,e,a,n){e.child=t===null?Id(e,null,a,n):Ya(e,t.child,a,n)}function Sf(t,e,a,n,i){a=a.render;var l=e.ref;if(\"ref\"in n){var u={};for(var s in n)s!==\"ref\"&&(u[s]=n[s])}else u=n;return Ga(e),n=bo(t,e,a,u,l,i),s=So(),t!==null&&!pt?(To(t,e,i),Qe(t,e,i)):(L&&s&&co(e),e.flags|=1,Mt(t,e,n,i),e.child)}function Tf(t,e,a,n,i){if(t===null){var l=a.type;return typeof l==\"function\"&&!oo(l)&&l.defaultProps===void 0&&a.compare===null?(e.tag=15,e.type=l,Gh(t,e,l,n,i)):(t=zl(a.type,null,n,e,e.mode,i),t.ref=e.ref,t.return=e,e.child=t)}if(l=t.child,!Oo(t,i)){var u=l.memoizedProps;if(a=a.compare,a=a!==null?a:xi,a(u,n)&&t.ref===e.ref)return Qe(t,e,i)}return e.flags|=1,t=qe(l,n),t.ref=e.ref,t.return=e,e.child=t}function Gh(t,e,a,n,i){if(t!==null){var l=t.memoizedProps;if(xi(l,n)&&t.ref===e.ref)if(pt=!1,e.pendingProps=n=l,Oo(t,i))(t.flags&131072)!==0&&(pt=!0);else return e.lanes=t.lanes,Qe(t,e,i)}return Rr(t,e,a,n,i)}function Yh(t,e,a,n){var i=n.children,l=t!==null?t.memoizedState:null;if(t===null&&e.stateNode===null&&(e.stateNode={_visibility:1,_pendingMarkers:null,_retryCache:null,_transitions:null}),n.mode===\"hidden\"){if((e.flags&128)!==0){if(l=l!==null?l.baseLanes|a:a,t!==null){for(n=e.child=t.child,i=0;n!==null;)i=i|n.lanes|n.childLanes,n=n.sibling;n=i&~l}else n=0,e.child=null;return Ef(t,e,l,a,n)}if((a&536870912)!==0)e.memoizedState={baseLanes:0,cachePool:null},t!==null&&Cl(e,l!==null?l.cachePool:null),l!==null?cf(e,l):kr(),ah(e);else return n=e.lanes=536870912,Ef(t,e,l!==null?l.baseLanes|a:a,a,n)}else l!==null?(Cl(e,l.cachePool),cf(e,l),ta(e),e.memoizedState=null):(t!==null&&Cl(e,null),kr(),ta(e));return Mt(t,e,i,a),e.child}function ri(t,e){return t!==null&&t.tag===22||e.stateNode!==null||(e.stateNode={_visibility:1,_pendingMarkers:null,_retryCache:null,_transitions:null}),e.sibling}function Ef(t,e,a,n,i){var l=mo();return l=l===null?null:{parent:mt._currentValue,pool:l},e.memoizedState={baseLanes:a,cachePool:l},t!==null&&Cl(e,null),kr(),ah(e),t!==null&&Ln(t,e,n,!0),e.childLanes=i,null}function Ol(t,e){return e=tu({mode:e.mode,children:e.children},t.mode),e.ref=t.ref,t.child=e,e.return=t,e}function Mf(t,e,a){return Ya(e,t.child,null,a),t=Ol(e,e.pendingProps),t.flags|=2,Qt(e),e.memoizedState=null,t}function Ny(t,e,a){var n=e.pendingProps,i=(e.flags&128)!==0;if(e.flags&=-129,t===null){if(L){if(n.mode===\"hidden\")return t=Ol(e,n),e.lanes=536870912,ri(null,t);if(Ar(e),(t=I)?(t=Um(t,re),t=t!==null&&t.data===\"&\"?t:null,t!==null&&(e.memoizedState={dehydrated:t,treeContext:ya!==null?{id:be,overflow:Se}:null,retryLane:536870912,hydrationErrors:null},a=Zd(t),a.return=e,e.child=a,At=e,I=null)):t=null,t===null)throw va(e);return e.lanes=536870912,null}return Ol(e,n)}var l=t.memoizedState;if(l!==null){var u=l.dehydrated;if(Ar(e),i)if(e.flags&256)e.flags&=-257,e=Mf(t,e,a);else if(e.memoizedState!==null)e.child=t.child,e.flags|=128,e=null;else throw Error(T(558));else if(pt||Ln(t,e,a,!1),i=(a&t.childLanes)!==0,pt||i){if(n=J,n!==null&&(u=gd(n,a),u!==0&&u!==l.retryLane))throw l.retryLane=u,Ka(t,u),Gt(n,t,u),Ro;iu(),e=Mf(t,e,a)}else t=l.treeContext,I=ce(u.nextSibling),At=e,L=!0,ra=null,re=!1,t!==null&&Jd(e,t),e=Ol(e,n),e.flags|=4096;return e}return t=qe(t.child,{mode:n.mode,children:n.children}),t.ref=e.ref,e.child=t,t.return=e,t}function Ul(t,e){var a=e.ref;if(a===null)t!==null&&t.ref!==null&&(e.flags|=4194816);else{if(typeof a!=\"function\"&&typeof a!=\"object\")throw Error(T(284));(t===null||t.ref!==a)&&(e.flags|=4194816)}}function Rr(t,e,a,n,i){return Ga(e),a=bo(t,e,a,n,void 0,i),n=So(),t!==null&&!pt?(To(t,e,i),Qe(t,e,i)):(L&&n&&co(e),e.flags|=1,Mt(t,e,a,i),e.child)}function kf(t,e,a,n,i,l){return Ga(e),e.updateQueue=null,a=ih(e,n,a,i),nh(t),n=So(),t!==null&&!pt?(To(t,e,l),Qe(t,e,l)):(L&&n&&co(e),e.flags|=1,Mt(t,e,a,l),e.child)}function Af(t,e,a,n,i){if(Ga(e),e.stateNode===null){var l=pn,u=a.contextType;typeof u==\"object\"&&u!==null&&(l=xt(u)),l=new a(n,l),e.memoizedState=l.state!==null&&l.state!==void 0?l.state:null,l.updater=Cr,e.stateNode=l,l._reactInternals=e,l=e.stateNode,l.props=n,l.state=e.memoizedState,l.refs={},yo(e),u=a.contextType,l.context=typeof u==\"object\"&&u!==null?xt(u):pn,l.state=e.memoizedState,u=a.getDerivedStateFromProps,typeof u==\"function\"&&(Hs(e,a,u,n),l.state=e.memoizedState),typeof a.getDerivedStateFromProps==\"function\"||typeof l.getSnapshotBeforeUpdate==\"function\"||typeof l.UNSAFE_componentWillMount!=\"function\"&&typeof l.componentWillMount!=\"function\"||(u=l.state,typeof l.componentWillMount==\"function\"&&l.componentWillMount(),typeof l.UNSAFE_componentWillMount==\"function\"&&l.UNSAFE_componentWillMount(),u!==l.state&&Cr.enqueueReplaceState(l,l.state,null),yi(e,n,l,i),pi(),l.state=e.memoizedState),typeof l.componentDidMount==\"function\"&&(e.flags|=4194308),n=!0}else if(t===null){l=e.stateNode;var s=e.memoizedProps,r=ja(a,s);l.props=r;var o=l.context,d=a.contextType;u=pn,typeof d==\"object\"&&d!==null&&(u=xt(d));var h=a.getDerivedStateFromProps;d=typeof h==\"function\"||typeof l.getSnapshotBeforeUpdate==\"function\",s=e.pendingProps!==s,d||typeof l.UNSAFE_componentWillReceiveProps!=\"function\"&&typeof l.componentWillReceiveProps!=\"function\"||(s||o!==u)&&gf(e,l,n,u),$e=!1;var c=e.memoizedState;l.state=c,yi(e,n,l,i),pi(),o=e.memoizedState,s||c!==o||$e?(typeof h==\"function\"&&(Hs(e,a,h,n),o=e.memoizedState),(r=$e||vf(e,a,r,n,c,o,u))?(d||typeof l.UNSAFE_componentWillMount!=\"function\"&&typeof l.componentWillMount!=\"function\"||(typeof l.componentWillMount==\"function\"&&l.componentWillMount(),typeof l.UNSAFE_componentWillMount==\"function\"&&l.UNSAFE_componentWillMount()),typeof l.componentDidMount==\"function\"&&(e.flags|=4194308)):(typeof l.componentDidMount==\"function\"&&(e.flags|=4194308),e.memoizedProps=n,e.memoizedState=o),l.props=n,l.state=o,l.context=u,n=r):(typeof l.componentDidMount==\"function\"&&(e.flags|=4194308),n=!1)}else{l=e.stateNode,Er(t,e),u=e.memoizedProps,d=ja(a,u),l.props=d,h=e.pendingProps,c=l.context,o=a.contextType,r=pn,typeof o==\"object\"&&o!==null&&(r=xt(o)),s=a.getDerivedStateFromProps,(o=typeof s==\"function\"||typeof l.getSnapshotBeforeUpdate==\"function\")||typeof l.UNSAFE_componentWillReceiveProps!=\"function\"&&typeof l.componentWillReceiveProps!=\"function\"||(u!==h||c!==r)&&gf(e,l,n,r),$e=!1,c=e.memoizedState,l.state=c,yi(e,n,l,i),pi();var p=e.memoizedState;u!==h||c!==p||$e||t!==null&&t.dependencies!==null&&Kl(t.dependencies)?(typeof s==\"function\"&&(Hs(e,a,s,n),p=e.memoizedState),(d=$e||vf(e,a,d,n,c,p,r)||t!==null&&t.dependencies!==null&&Kl(t.dependencies))?(o||typeof l.UNSAFE_componentWillUpdate!=\"function\"&&typeof l.componentWillUpdate!=\"function\"||(typeof l.componentWillUpdate==\"function\"&&l.componentWillUpdate(n,p,r),typeof l.UNSAFE_componentWillUpdate==\"function\"&&l.UNSAFE_componentWillUpdate(n,p,r)),typeof l.componentDidUpdate==\"function\"&&(e.flags|=4),typeof l.getSnapshotBeforeUpdate==\"function\"&&(e.flags|=1024)):(typeof l.componentDidUpdate!=\"function\"||u===t.memoizedProps&&c===t.memoizedState||(e.flags|=4),typeof l.getSnapshotBeforeUpdate!=\"function\"||u===t.memoizedProps&&c===t.memoizedState||(e.flags|=1024),e.memoizedProps=n,e.memoizedState=p),l.props=n,l.state=p,l.context=r,n=d):(typeof l.componentDidUpdate!=\"function\"||u===t.memoizedProps&&c===t.memoizedState||(e.flags|=4),typeof l.getSnapshotBeforeUpdate!=\"function\"||u===t.memoizedProps&&c===t.memoizedState||(e.flags|=1024),n=!1)}return l=n,Ul(t,e),n=(e.flags&128)!==0,l||n?(l=e.stateNode,a=n&&typeof a.getDerivedStateFromError!=\"function\"?null:l.render(),e.flags|=1,t!==null&&n?(e.child=Ya(e,t.child,null,i),e.child=Ya(e,null,a,i)):Mt(t,e,a,i),e.memoizedState=l.state,t=e.child):t=Qe(t,e,i),t}function xf(t,e,a,n){return La(),e.flags|=256,Mt(t,e,a,n),e.child}var qs={dehydrated:null,treeContext:null,retryLane:0,hydrationErrors:null};function Ls(t){return{baseLanes:t,cachePool:Pd()}}function Gs(t,e,a){return t=t!==null?t.childLanes&~a:0,e&&(t|=Zt),t}function Vh(t,e,a){var n=e.pendingProps,i=!1,l=(e.flags&128)!==0,u;if((u=l)||(u=t!==null&&t.memoizedState===null?!1:(ot.current&2)!==0),u&&(i=!0,e.flags&=-129),u=(e.flags&32)!==0,e.flags&=-33,t===null){if(L){if(i?Ie(e):ta(e),(t=I)?(t=Um(t,re),t=t!==null&&t.data!==\"&\"?t:null,t!==null&&(e.memoizedState={dehydrated:t,treeContext:ya!==null?{id:be,overflow:Se}:null,retryLane:536870912,hydrationErrors:null},a=Zd(t),a.return=e,e.child=a,At=e,I=null)):t=null,t===null)throw va(e);return Xr(t)?e.lanes=32:e.lanes=536870912,null}var s=n.children;return n=n.fallback,i?(ta(e),i=e.mode,s=tu({mode:\"hidden\",children:s},i),n=Ba(n,i,a,null),s.return=e,n.return=e,s.sibling=n,e.child=s,n=e.child,n.memoizedState=Ls(a),n.childLanes=Gs(t,u,a),e.memoizedState=qs,ri(null,n)):(Ie(e),Or(e,s))}var r=t.memoizedState;if(r!==null&&(s=r.dehydrated,s!==null)){if(l)e.flags&256?(Ie(e),e.flags&=-257,e=Ys(t,e,a)):e.memoizedState!==null?(ta(e),e.child=t.child,e.flags|=128,e=null):(ta(e),s=n.fallback,i=e.mode,n=tu({mode:\"visible\",children:n.children},i),s=Ba(s,i,a,null),s.flags|=2,n.return=e,s.return=e,n.sibling=s,e.child=n,Ya(e,t.child,null,a),n=e.child,n.memoizedState=Ls(a),n.childLanes=Gs(t,u,a),e.memoizedState=qs,e=ri(null,n));else if(Ie(e),Xr(s)){if(u=s.nextSibling&&s.nextSibling.dataset,u)var o=u.dgst;u=o,n=Error(T(419)),n.stack=\"\",n.digest=u,zi({value:n,source:null,stack:null}),e=Ys(t,e,a)}else if(pt||Ln(t,e,a,!1),u=(a&t.childLanes)!==0,pt||u){if(u=J,u!==null&&(n=gd(u,a),n!==0&&n!==r.retryLane))throw r.retryLane=n,Ka(t,n),Gt(u,t,n),Ro;Qr(s)||iu(),e=Ys(t,e,a)}else Qr(s)?(e.flags|=192,e.child=t.child,e=null):(t=r.treeContext,I=ce(s.nextSibling),At=e,L=!0,ra=null,re=!1,t!==null&&Jd(e,t),e=Or(e,n.children),e.flags|=4096);return e}return i?(ta(e),s=n.fallback,i=e.mode,r=t.child,o=r.sibling,n=qe(r,{mode:\"hidden\",children:n.children}),n.subtreeFlags=r.subtreeFlags&65011712,o!==null?s=qe(o,s):(s=Ba(s,i,a,null),s.flags|=2),s.return=e,n.return=e,n.sibling=s,e.child=n,ri(null,n),n=e.child,s=t.child.memoizedState,s===null?s=Ls(a):(i=s.cachePool,i!==null?(r=mt._currentValue,i=i.parent!==r?{parent:r,pool:r}:i):i=Pd(),s={baseLanes:s.baseLanes|a,cachePool:i}),n.memoizedState=s,n.childLanes=Gs(t,u,a),e.memoizedState=qs,ri(t.child,n)):(Ie(e),a=t.child,t=a.sibling,a=qe(a,{mode:\"visible\",children:n.children}),a.return=e,a.sibling=null,t!==null&&(u=e.deletions,u===null?(e.deletions=[t],e.flags|=16):u.push(t)),e.child=a,e.memoizedState=null,a)}function Or(t,e){return e=tu({mode:\"visible\",children:e},t.mode),e.return=t,t.child=e}function tu(t,e){return t=Xt(22,t,null,e),t.lanes=0,t}function Ys(t,e,a){return Ya(e,t.child,null,a),t=Or(e,e.pendingProps.children),t.flags|=2,e.memoizedState=null,t}function wf(t,e,a){t.lanes|=e;var n=t.alternate;n!==null&&(n.lanes|=e),br(t.return,e,a)}function Vs(t,e,a,n,i,l){var u=t.memoizedState;u===null?t.memoizedState={isBackwards:e,rendering:null,renderingStartTime:0,last:n,tail:a,tailMode:i,treeForkCount:l}:(u.isBackwards=e,u.rendering=null,u.renderingStartTime=0,u.last=n,u.tail=a,u.tailMode=i,u.treeForkCount=l)}function jh(t,e,a){var n=e.pendingProps,i=n.revealOrder,l=n.tail;n=n.children;var u=ot.current,s=(u&2)!==0;if(s?(u=u&1|2,e.flags|=128):u&=1,P(ot,u),Mt(t,e,n,a),n=L?wi:0,!s&&t!==null&&(t.flags&128)!==0)t:for(t=e.child;t!==null;){if(t.tag===13)t.memoizedState!==null&&wf(t,a,e);else if(t.tag===19)wf(t,a,e);else if(t.child!==null){t.child.return=t,t=t.child;continue}if(t===e)break t;for(;t.sibling===null;){if(t.return===null||t.return===e)break t;t=t.return}t.sibling.return=t.return,t=t.sibling}switch(i){case\"forwards\":for(a=e.child,i=null;a!==null;)t=a.alternate,t!==null&&Pl(t)===null&&(i=a),a=a.sibling;a=i,a===null?(i=e.child,e.child=null):(i=a.sibling,a.sibling=null),Vs(e,!1,i,a,l,n);break;case\"backwards\":case\"unstable_legacy-backwards\":for(a=null,i=e.child,e.child=null;i!==null;){if(t=i.alternate,t!==null&&Pl(t)===null){e.child=i;break}t=i.sibling,i.sibling=a,a=i,i=t}Vs(e,!0,a,null,l,n);break;case\"together\":Vs(e,!1,null,null,void 0,n);break;default:e.memoizedState=null}return e.child}function Qe(t,e,a){if(t!==null&&(e.dependencies=t.dependencies),ba|=e.lanes,(a&e.childLanes)===0)if(t!==null){if(Ln(t,e,a,!1),(a&e.childLanes)===0)return null}else return null;if(t!==null&&e.child!==t.child)throw Error(T(153));if(e.child!==null){for(t=e.child,a=qe(t,t.pendingProps),e.child=a,a.return=e;t.sibling!==null;)t=t.sibling,a=a.sibling=qe(t,t.pendingProps),a.return=e;a.sibling=null}return e.child}function Oo(t,e){return(t.lanes&e)!==0?!0:(t=t.dependencies,!!(t!==null&&Kl(t)))}function Hy(t,e,a){switch(e.tag){case 3:Gl(e,e.stateNode.containerInfo),We(e,mt,t.memoizedState.cache),La();break;case 27:case 5:ur(e);break;case 4:Gl(e,e.stateNode.containerInfo);break;case 10:We(e,e.type,e.memoizedProps.value);break;case 31:if(e.memoizedState!==null)return e.flags|=128,Ar(e),null;break;case 13:var n=e.memoizedState;if(n!==null)return n.dehydrated!==null?(Ie(e),e.flags|=128,null):(a&e.child.childLanes)!==0?Vh(t,e,a):(Ie(e),t=Qe(t,e,a),t!==null?t.sibling:null);Ie(e);break;case 19:var i=(t.flags&128)!==0;if(n=(a&e.childLanes)!==0,n||(Ln(t,e,a,!1),n=(a&e.childLanes)!==0),i){if(n)return jh(t,e,a);e.flags|=128}if(i=e.memoizedState,i!==null&&(i.rendering=null,i.tail=null,i.lastEffect=null),P(ot,ot.current),n)break;return null;case 22:return e.lanes=0,Yh(t,e,a,e.pendingProps);case 24:We(e,mt,t.memoizedState.cache)}return Qe(t,e,a)}function Qh(t,e,a){if(t!==null)if(t.memoizedProps!==e.pendingProps)pt=!0;else{if(!Oo(t,a)&&(e.flags&128)===0)return pt=!1,Hy(t,e,a);pt=(t.flags&131072)!==0}else pt=!1,L&&(e.flags&1048576)!==0&&Kd(e,wi,e.index);switch(e.lanes=0,e.tag){case 16:t:{var n=e.pendingProps;if(t=Oa(e.elementType),e.type=t,typeof t==\"function\")oo(t)?(n=ja(t,n),e.tag=1,e=Af(null,e,t,n,a)):(e.tag=0,e=Rr(null,e,t,n,a));else{if(t!=null){var i=t.$$typeof;if(i===Fr){e.tag=11,e=Sf(null,e,t,n,a);break t}else if(i===Pr){e.tag=14,e=Tf(null,e,t,n,a);break t}}throw e=ir(t)||t,Error(T(306,e,\"\"))}}return e;case 0:return Rr(t,e,e.type,e.pendingProps,a);case 1:return n=e.type,i=ja(n,e.pendingProps),Af(t,e,n,i,a);case 3:t:{if(Gl(e,e.stateNode.containerInfo),t===null)throw Error(T(387));n=e.pendingProps;var l=e.memoizedState;i=l.element,Er(t,e),yi(e,n,null,a);var u=e.memoizedState;if(n=u.cache,We(e,mt,n),n!==l.cache&&Sr(e,[mt],a,!0),pi(),n=u.element,l.isDehydrated)if(l={element:n,isDehydrated:!1,cache:u.cache},e.updateQueue.baseState=l,e.memoizedState=l,e.flags&256){e=xf(t,e,n,a);break t}else if(n!==i){i=se(Error(T(424)),e),zi(i),e=xf(t,e,n,a);break t}else for(t=e.stateNode.containerInfo,t.nodeType===9?t=t.body:t=t.nodeName===\"HTML\"?t.ownerDocument.body:t,I=ce(t.firstChild),At=e,L=!0,ra=null,re=!0,a=Id(e,null,n,a),e.child=a;a;)a.flags=a.flags&-3|4096,a=a.sibling;else{if(La(),n===i){e=Qe(t,e,a);break t}Mt(t,e,n,a)}e=e.child}return e;case 26:return Ul(t,e),t===null?(a=Ff(e.type,null,e.pendingProps,null))?e.memoizedState=a:L||(a=e.type,t=e.pendingProps,n=ru(sa.current).createElement(a),n[kt]=e,n[Yt]=t,wt(n,a,t),bt(n),e.stateNode=n):e.memoizedState=Ff(e.type,t.memoizedProps,e.pendingProps,t.memoizedState),null;case 27:return ur(e),t===null&&L&&(n=e.stateNode=_m(e.type,e.pendingProps,sa.current),At=e,re=!0,i=I,Ta(e.type)?(Zr=i,I=ce(n.firstChild)):I=i),Mt(t,e,e.pendingProps.children,a),Ul(t,e),t===null&&(e.flags|=4194304),e.child;case 5:return t===null&&L&&((i=n=I)&&(n=fv(n,e.type,e.pendingProps,re),n!==null?(e.stateNode=n,At=e,I=ce(n.firstChild),re=!1,i=!0):i=!1),i||va(e)),ur(e),i=e.type,l=e.pendingProps,u=t!==null?t.memoizedProps:null,n=l.children,Vr(i,l)?n=null:u!==null&&Vr(i,u)&&(e.flags|=32),e.memoizedState!==null&&(i=bo(t,e,zy,null,null,a),_i._currentValue=i),Ul(t,e),Mt(t,e,n,a),e.child;case 6:return t===null&&L&&((t=a=I)&&(a=dv(a,e.pendingProps,re),a!==null?(e.stateNode=a,At=e,I=null,t=!0):t=!1),t||va(e)),null;case 13:return Vh(t,e,a);case 4:return Gl(e,e.stateNode.containerInfo),n=e.pendingProps,t===null?e.child=Ya(e,null,n,a):Mt(t,e,n,a),e.child;case 11:return Sf(t,e,e.type,e.pendingProps,a);case 7:return Mt(t,e,e.pendingProps,a),e.child;case 8:return Mt(t,e,e.pendingProps.children,a),e.child;case 12:return Mt(t,e,e.pendingProps.children,a),e.child;case 10:return n=e.pendingProps,We(e,e.type,n.value),Mt(t,e,n.children,a),e.child;case 9:return i=e.type._context,n=e.pendingProps.children,Ga(e),i=xt(i),n=n(i),e.flags|=1,Mt(t,e,n,a),e.child;case 14:return Tf(t,e,e.type,e.pendingProps,a);case 15:return Gh(t,e,e.type,e.pendingProps,a);case 19:return jh(t,e,a);case 31:return Ny(t,e,a);case 22:return Yh(t,e,a,e.pendingProps);case 24:return Ga(e),n=xt(mt),t===null?(i=mo(),i===null&&(i=J,l=ho(),i.pooledCache=l,l.refCount++,l!==null&&(i.pooledCacheLanes|=a),i=l),e.memoizedState={parent:n,cache:i},yo(e),We(e,mt,i)):((t.lanes&a)!==0&&(Er(t,e),yi(e,null,null,a),pi()),i=t.memoizedState,l=e.memoizedState,i.parent!==n?(i={parent:n,cache:n},e.memoizedState=i,e.lanes===0&&(e.memoizedState=e.updateQueue.baseState=i),We(e,mt,n)):(n=l.cache,We(e,mt,n),n!==i.cache&&Sr(e,[mt],a,!0))),Mt(t,e,e.pendingProps.children,a),e.child;case 29:throw e.pendingProps}throw Error(T(156,e.tag))}function Ce(t){t.flags|=4}function js(t,e,a,n,i){if((e=(t.mode&32)!==0)&&(e=!1),e){if(t.flags|=16777216,(i&335544128)===i)if(t.stateNode.complete)t.flags|=8192;else if(mm())t.flags|=8192;else throw Ha=Jl,po}else t.flags&=-16777217}function zf(t,e){if(e.type!==\"stylesheet\"||(e.state.loading&4)!==0)t.flags&=-16777217;else if(t.flags|=16777216,!Hm(e))if(mm())t.flags|=8192;else throw Ha=Jl,po}function vl(t,e){e!==null&&(t.flags|=4),t.flags&16384&&(e=t.tag!==22?pd():536870912,t.lanes|=e,On|=e)}function ei(t,e){if(!L)switch(t.tailMode){case\"hidden\":e=t.tail;for(var a=null;e!==null;)e.alternate!==null&&(a=e),e=e.sibling;a===null?t.tail=null:a.sibling=null;break;case\"collapsed\":a=t.tail;for(var n=null;a!==null;)a.alternate!==null&&(n=a),a=a.sibling;n===null?e||t.tail===null?t.tail=null:t.tail.sibling=null:n.sibling=null}}function W(t){var e=t.alternate!==null&&t.alternate.child===t.child,a=0,n=0;if(e)for(var i=t.child;i!==null;)a|=i.lanes|i.childLanes,n|=i.subtreeFlags&65011712,n|=i.flags&65011712,i.return=t,i=i.sibling;else for(i=t.child;i!==null;)a|=i.lanes|i.childLanes,n|=i.subtreeFlags,n|=i.flags,i.return=t,i=i.sibling;return t.subtreeFlags|=n,t.childLanes=a,e}function qy(t,e,a){var n=e.pendingProps;switch(fo(e),e.tag){case 16:case 15:case 0:case 11:case 7:case 8:case 12:case 9:case 14:return W(e),null;case 1:return W(e),null;case 3:return a=e.stateNode,n=null,t!==null&&(n=t.memoizedState.cache),e.memoizedState.cache!==n&&(e.flags|=2048),Le(mt),xn(),a.pendingContext&&(a.context=a.pendingContext,a.pendingContext=null),(t===null||t.child===null)&&(an(e)?Ce(e):t===null||t.memoizedState.isDehydrated&&(e.flags&256)===0||(e.flags|=1024,_s())),W(e),null;case 26:var i=e.type,l=e.memoizedState;return t===null?(Ce(e),l!==null?(W(e),zf(e,l)):(W(e),js(e,i,null,n,a))):l?l!==t.memoizedState?(Ce(e),W(e),zf(e,l)):(W(e),e.flags&=-16777217):(t=t.memoizedProps,t!==n&&Ce(e),W(e),js(e,i,t,n,a)),null;case 27:if(Yl(e),a=sa.current,i=e.type,t!==null&&e.stateNode!=null)t.memoizedProps!==n&&Ce(e);else{if(!n){if(e.stateNode===null)throw Error(T(166));return W(e),null}t=Ee.current,an(e)?af(e,t):(t=_m(i,n,a),e.stateNode=t,Ce(e))}return W(e),null;case 5:if(Yl(e),i=e.type,t!==null&&e.stateNode!=null)t.memoizedProps!==n&&Ce(e);else{if(!n){if(e.stateNode===null)throw Error(T(166));return W(e),null}if(l=Ee.current,an(e))af(e,l);else{var u=ru(sa.current);switch(l){case 1:l=u.createElementNS(\"http://www.w3.org/2000/svg\",i);break;case 2:l=u.createElementNS(\"http://www.w3.org/1998/Math/MathML\",i);break;default:switch(i){case\"svg\":l=u.createElementNS(\"http://www.w3.org/2000/svg\",i);break;case\"math\":l=u.createElementNS(\"http://www.w3.org/1998/Math/MathML\",i);break;case\"script\":l=u.createElement(\"div\"),l.innerHTML=\"<script><\\/script>\",l=l.removeChild(l.firstChild);break;case\"select\":l=typeof n.is==\"string\"?u.createElement(\"select\",{is:n.is}):u.createElement(\"select\"),n.multiple?l.multiple=!0:n.size&&(l.size=n.size);break;default:l=typeof n.is==\"string\"?u.createElement(i,{is:n.is}):u.createElement(i)}}l[kt]=e,l[Yt]=n;t:for(u=e.child;u!==null;){if(u.tag===5||u.tag===6)l.appendChild(u.stateNode);else if(u.tag!==4&&u.tag!==27&&u.child!==null){u.child.return=u,u=u.child;continue}if(u===e)break t;for(;u.sibling===null;){if(u.return===null||u.return===e)break t;u=u.return}u.sibling.return=u.return,u=u.sibling}e.stateNode=l;t:switch(wt(l,i,n),i){case\"button\":case\"input\":case\"select\":case\"textarea\":n=!!n.autoFocus;break t;case\"img\":n=!0;break t;default:n=!1}n&&Ce(e)}}return W(e),js(e,e.type,t===null?null:t.memoizedProps,e.pendingProps,a),null;case 6:if(t&&e.stateNode!=null)t.memoizedProps!==n&&Ce(e);else{if(typeof n!=\"string\"&&e.stateNode===null)throw Error(T(166));if(t=sa.current,an(e)){if(t=e.stateNode,a=e.memoizedProps,n=null,i=At,i!==null)switch(i.tag){case 27:case 5:n=i.memoizedProps}t[kt]=e,t=!!(t.nodeValue===a||n!==null&&n.suppressHydrationWarning===!0||Dm(t.nodeValue,a)),t||va(e,!0)}else t=ru(t).createTextNode(n),t[kt]=e,e.stateNode=t}return W(e),null;case 31:if(a=e.memoizedState,t===null||t.memoizedState!==null){if(n=an(e),a!==null){if(t===null){if(!n)throw Error(T(318));if(t=e.memoizedState,t=t!==null?t.dehydrated:null,!t)throw Error(T(557));t[kt]=e}else La(),(e.flags&128)===0&&(e.memoizedState=null),e.flags|=4;W(e),t=!1}else a=_s(),t!==null&&t.memoizedState!==null&&(t.memoizedState.hydrationErrors=a),t=!0;if(!t)return e.flags&256?(Qt(e),e):(Qt(e),null);if((e.flags&128)!==0)throw Error(T(558))}return W(e),null;case 13:if(n=e.memoizedState,t===null||t.memoizedState!==null&&t.memoizedState.dehydrated!==null){if(i=an(e),n!==null&&n.dehydrated!==null){if(t===null){if(!i)throw Error(T(318));if(i=e.memoizedState,i=i!==null?i.dehydrated:null,!i)throw Error(T(317));i[kt]=e}else La(),(e.flags&128)===0&&(e.memoizedState=null),e.flags|=4;W(e),i=!1}else i=_s(),t!==null&&t.memoizedState!==null&&(t.memoizedState.hydrationErrors=i),i=!0;if(!i)return e.flags&256?(Qt(e),e):(Qt(e),null)}return Qt(e),(e.flags&128)!==0?(e.lanes=a,e):(a=n!==null,t=t!==null&&t.memoizedState!==null,a&&(n=e.child,i=null,n.alternate!==null&&n.alternate.memoizedState!==null&&n.alternate.memoizedState.cachePool!==null&&(i=n.alternate.memoizedState.cachePool.pool),l=null,n.memoizedState!==null&&n.memoizedState.cachePool!==null&&(l=n.memoizedState.cachePool.pool),l!==i&&(n.flags|=2048)),a!==t&&a&&(e.child.flags|=8192),vl(e,e.updateQueue),W(e),null);case 4:return xn(),t===null&&Lo(e.stateNode.containerInfo),W(e),null;case 10:return Le(e.type),W(e),null;case 19:if(St(ot),n=e.memoizedState,n===null)return W(e),null;if(i=(e.flags&128)!==0,l=n.rendering,l===null)if(i)ei(n,!1);else{if(st!==0||t!==null&&(t.flags&128)!==0)for(t=e.child;t!==null;){if(l=Pl(t),l!==null){for(e.flags|=128,ei(n,!1),t=l.updateQueue,e.updateQueue=t,vl(e,t),e.subtreeFlags=0,t=a,a=e.child;a!==null;)Xd(a,t),a=a.sibling;return P(ot,ot.current&1|2),L&&Ue(e,n.treeForkCount),e.child}t=t.sibling}n.tail!==null&&Kt()>au&&(e.flags|=128,i=!0,ei(n,!1),e.lanes=4194304)}else{if(!i)if(t=Pl(l),t!==null){if(e.flags|=128,i=!0,t=t.updateQueue,e.updateQueue=t,vl(e,t),ei(n,!0),n.tail===null&&n.tailMode===\"hidden\"&&!l.alternate&&!L)return W(e),null}else 2*Kt()-n.renderingStartTime>au&&a!==536870912&&(e.flags|=128,i=!0,ei(n,!1),e.lanes=4194304);n.isBackwards?(l.sibling=e.child,e.child=l):(t=n.last,t!==null?t.sibling=l:e.child=l,n.last=l)}return n.tail!==null?(t=n.tail,n.rendering=t,n.tail=t.sibling,n.renderingStartTime=Kt(),t.sibling=null,a=ot.current,P(ot,i?a&1|2:a&1),L&&Ue(e,n.treeForkCount),t):(W(e),null);case 22:case 23:return Qt(e),vo(),n=e.memoizedState!==null,t!==null?t.memoizedState!==null!==n&&(e.flags|=8192):n&&(e.flags|=8192),n?(a&536870912)!==0&&(e.flags&128)===0&&(W(e),e.subtreeFlags&6&&(e.flags|=8192)):W(e),a=e.updateQueue,a!==null&&vl(e,a.retryQueue),a=null,t!==null&&t.memoizedState!==null&&t.memoizedState.cachePool!==null&&(a=t.memoizedState.cachePool.pool),n=null,e.memoizedState!==null&&e.memoizedState.cachePool!==null&&(n=e.memoizedState.cachePool.pool),n!==a&&(e.flags|=2048),t!==null&&St(Na),null;case 24:return a=null,t!==null&&(a=t.memoizedState.cache),e.memoizedState.cache!==a&&(e.flags|=2048),Le(mt),W(e),null;case 25:return null;case 30:return null}throw Error(T(156,e.tag))}function Ly(t,e){switch(fo(e),e.tag){case 1:return t=e.flags,t&65536?(e.flags=t&-65537|128,e):null;case 3:return Le(mt),xn(),t=e.flags,(t&65536)!==0&&(t&128)===0?(e.flags=t&-65537|128,e):null;case 26:case 27:case 5:return Yl(e),null;case 31:if(e.memoizedState!==null){if(Qt(e),e.alternate===null)throw Error(T(340));La()}return t=e.flags,t&65536?(e.flags=t&-65537|128,e):null;case 13:if(Qt(e),t=e.memoizedState,t!==null&&t.dehydrated!==null){if(e.alternate===null)throw Error(T(340));La()}return t=e.flags,t&65536?(e.flags=t&-65537|128,e):null;case 19:return St(ot),null;case 4:return xn(),null;case 10:return Le(e.type),null;case 22:case 23:return Qt(e),vo(),t!==null&&St(Na),t=e.flags,t&65536?(e.flags=t&-65537|128,e):null;case 24:return Le(mt),null;case 25:return null;default:return null}}function Xh(t,e){switch(fo(e),e.tag){case 3:Le(mt),xn();break;case 26:case 27:case 5:Yl(e);break;case 4:xn();break;case 31:e.memoizedState!==null&&Qt(e);break;case 13:Qt(e);break;case 19:St(ot);break;case 10:Le(e.type);break;case 22:case 23:Qt(e),vo(),t!==null&&St(Na);break;case 24:Le(mt)}}function Xi(t,e){try{var a=e.updateQueue,n=a!==null?a.lastEffect:null;if(n!==null){var i=n.next;a=i;do{if((a.tag&t)===t){n=void 0;var l=a.create,u=a.inst;n=l(),u.destroy=n}a=a.next}while(a!==i)}}catch(s){j(e,e.return,s)}}function ga(t,e,a){try{var n=e.updateQueue,i=n!==null?n.lastEffect:null;if(i!==null){var l=i.next;n=l;do{if((n.tag&t)===t){var u=n.inst,s=u.destroy;if(s!==void 0){u.destroy=void 0,i=e;var r=a,o=s;try{o()}catch(d){j(i,r,d)}}}n=n.next}while(n!==l)}}catch(d){j(e,e.return,d)}}function Zh(t){var e=t.updateQueue;if(e!==null){var a=t.stateNode;try{eh(e,a)}catch(n){j(t,t.return,n)}}}function Kh(t,e,a){a.props=ja(t.type,t.memoizedProps),a.state=t.memoizedState;try{a.componentWillUnmount()}catch(n){j(t,e,n)}}function gi(t,e){try{var a=t.ref;if(a!==null){switch(t.tag){case 26:case 27:case 5:var n=t.stateNode;break;case 30:n=t.stateNode;break;default:n=t.stateNode}typeof a==\"function\"?t.refCleanup=a(n):a.current=n}}catch(i){j(t,e,i)}}function Te(t,e){var a=t.ref,n=t.refCleanup;if(a!==null)if(typeof n==\"function\")try{n()}catch(i){j(t,e,i)}finally{t.refCleanup=null,t=t.alternate,t!=null&&(t.refCleanup=null)}else if(typeof a==\"function\")try{a(null)}catch(i){j(t,e,i)}else a.current=null}function Jh(t){var e=t.type,a=t.memoizedProps,n=t.stateNode;try{t:switch(e){case\"button\":case\"input\":case\"select\":case\"textarea\":a.autoFocus&&n.focus();break t;case\"img\":a.src?n.src=a.src:a.srcSet&&(n.srcset=a.srcSet)}}catch(i){j(t,t.return,i)}}function Qs(t,e,a){try{var n=t.stateNode;lv(n,t.type,a,e),n[Yt]=e}catch(i){j(t,t.return,i)}}function Fh(t){return t.tag===5||t.tag===3||t.tag===26||t.tag===27&&Ta(t.type)||t.tag===4}function Xs(t){t:for(;;){for(;t.sibling===null;){if(t.return===null||Fh(t.return))return null;t=t.return}for(t.sibling.return=t.return,t=t.sibling;t.tag!==5&&t.tag!==6&&t.tag!==18;){if(t.tag===27&&Ta(t.type)||t.flags&2||t.child===null||t.tag===4)continue t;t.child.return=t,t=t.child}if(!(t.flags&2))return t.stateNode}}function Ur(t,e,a){var n=t.tag;if(n===5||n===6)t=t.stateNode,e?(a.nodeType===9?a.body:a.nodeName===\"HTML\"?a.ownerDocument.body:a).insertBefore(t,e):(e=a.nodeType===9?a.body:a.nodeName===\"HTML\"?a.ownerDocument.body:a,e.appendChild(t),a=a._reactRootContainer,a!=null||e.onclick!==null||(e.onclick=Ne));else if(n!==4&&(n===27&&Ta(t.type)&&(a=t.stateNode,e=null),t=t.child,t!==null))for(Ur(t,e,a),t=t.sibling;t!==null;)Ur(t,e,a),t=t.sibling}function eu(t,e,a){var n=t.tag;if(n===5||n===6)t=t.stateNode,e?a.insertBefore(t,e):a.appendChild(t);else if(n!==4&&(n===27&&Ta(t.type)&&(a=t.stateNode),t=t.child,t!==null))for(eu(t,e,a),t=t.sibling;t!==null;)eu(t,e,a),t=t.sibling}function Ph(t){var e=t.stateNode,a=t.memoizedProps;try{for(var n=t.type,i=e.attributes;i.length;)e.removeAttributeNode(i[0]);wt(e,n,a),e[kt]=t,e[Yt]=a}catch(l){j(t,t.return,l)}}var _e=!1,ht=!1,Zs=!1,Cf=typeof WeakSet==\"function\"?WeakSet:Set,gt=null;function Gy(t,e){if(t=t.containerInfo,Gr=du,t=Hd(t),uo(t)){if(\"selectionStart\"in t)var a={start:t.selectionStart,end:t.selectionEnd};else t:{a=(a=t.ownerDocument)&&a.defaultView||window;var n=a.getSelection&&a.getSelection();if(n&&n.rangeCount!==0){a=n.anchorNode;var i=n.anchorOffset,l=n.focusNode;n=n.focusOffset;try{a.nodeType,l.nodeType}catch{a=null;break t}var u=0,s=-1,r=-1,o=0,d=0,h=t,c=null;e:for(;;){for(var p;h!==a||i!==0&&h.nodeType!==3||(s=u+i),h!==l||n!==0&&h.nodeType!==3||(r=u+n),h.nodeType===3&&(u+=h.nodeValue.length),(p=h.firstChild)!==null;)c=h,h=p;for(;;){if(h===t)break e;if(c===a&&++o===i&&(s=u),c===l&&++d===n&&(r=u),(p=h.nextSibling)!==null)break;h=c,c=h.parentNode}h=p}a=s===-1||r===-1?null:{start:s,end:r}}else a=null}a=a||{start:0,end:0}}else a=null;for(Yr={focusedElem:t,selectionRange:a},du=!1,gt=e;gt!==null;)if(e=gt,t=e.child,(e.subtreeFlags&1028)!==0&&t!==null)t.return=e,gt=t;else for(;gt!==null;){switch(e=gt,l=e.alternate,t=e.flags,e.tag){case 0:if((t&4)!==0&&(t=e.updateQueue,t=t!==null?t.events:null,t!==null))for(a=0;a<t.length;a++)i=t[a],i.ref.impl=i.nextImpl;break;case 11:case 15:break;case 1:if((t&1024)!==0&&l!==null){t=void 0,a=e,i=l.memoizedProps,l=l.memoizedState,n=a.stateNode;try{var b=ja(a.type,i);t=n.getSnapshotBeforeUpdate(b,l),n.__reactInternalSnapshotBeforeUpdate=t}catch(g){j(a,a.return,g)}}break;case 3:if((t&1024)!==0){if(t=e.stateNode.containerInfo,a=t.nodeType,a===9)jr(t);else if(a===1)switch(t.nodeName){case\"HEAD\":case\"HTML\":case\"BODY\":jr(t);break;default:t.textContent=\"\"}}break;case 5:case 26:case 27:case 6:case 4:case 17:break;default:if((t&1024)!==0)throw Error(T(163))}if(t=e.sibling,t!==null){t.return=e.return,gt=t;break}gt=e.return}}function $h(t,e,a){var n=a.flags;switch(a.tag){case 0:case 11:case 15:Re(t,a),n&4&&Xi(5,a);break;case 1:if(Re(t,a),n&4)if(t=a.stateNode,e===null)try{t.componentDidMount()}catch(u){j(a,a.return,u)}else{var i=ja(a.type,e.memoizedProps);e=e.memoizedState;try{t.componentDidUpdate(i,e,t.__reactInternalSnapshotBeforeUpdate)}catch(u){j(a,a.return,u)}}n&64&&Zh(a),n&512&&gi(a,a.return);break;case 3:if(Re(t,a),n&64&&(t=a.updateQueue,t!==null)){if(e=null,a.child!==null)switch(a.child.tag){case 27:case 5:e=a.child.stateNode;break;case 1:e=a.child.stateNode}try{eh(t,e)}catch(u){j(a,a.return,u)}}break;case 27:e===null&&n&4&&Ph(a);case 26:case 5:Re(t,a),e===null&&n&4&&Jh(a),n&512&&gi(a,a.return);break;case 12:Re(t,a);break;case 31:Re(t,a),n&4&&tm(t,a);break;case 13:Re(t,a),n&4&&em(t,a),n&64&&(t=a.memoizedState,t!==null&&(t=t.dehydrated,t!==null&&(a=Fy.bind(null,a),hv(t,a))));break;case 22:if(n=a.memoizedState!==null||_e,!n){e=e!==null&&e.memoizedState!==null||ht,i=_e;var l=ht;_e=n,(ht=e)&&!l?Oe(t,a,(a.subtreeFlags&8772)!==0):Re(t,a),_e=i,ht=l}break;case 30:break;default:Re(t,a)}}function Wh(t){var e=t.alternate;e!==null&&(t.alternate=null,Wh(e)),t.child=null,t.deletions=null,t.sibling=null,t.tag===5&&(e=t.stateNode,e!==null&&to(e)),t.stateNode=null,t.return=null,t.dependencies=null,t.memoizedProps=null,t.memoizedState=null,t.pendingProps=null,t.stateNode=null,t.updateQueue=null}var nt=null,qt=!1;function De(t,e,a){for(a=a.child;a!==null;)Ih(t,e,a),a=a.sibling}function Ih(t,e,a){if(Jt&&typeof Jt.onCommitFiberUnmount==\"function\")try{Jt.onCommitFiberUnmount(qi,a)}catch{}switch(a.tag){case 26:ht||Te(a,e),De(t,e,a),a.memoizedState?a.memoizedState.count--:a.stateNode&&(a=a.stateNode,a.parentNode.removeChild(a));break;case 27:ht||Te(a,e);var n=nt,i=qt;Ta(a.type)&&(nt=a.stateNode,qt=!1),De(t,e,a),Ei(a.stateNode),nt=n,qt=i;break;case 5:ht||Te(a,e);case 6:if(n=nt,i=qt,nt=null,De(t,e,a),nt=n,qt=i,nt!==null)if(qt)try{(nt.nodeType===9?nt.body:nt.nodeName===\"HTML\"?nt.ownerDocument.body:nt).removeChild(a.stateNode)}catch(l){j(a,e,l)}else try{nt.removeChild(a.stateNode)}catch(l){j(a,e,l)}break;case 18:nt!==null&&(qt?(t=nt,Qf(t.nodeType===9?t.body:t.nodeName===\"HTML\"?t.ownerDocument.body:t,a.stateNode),Nn(t)):Qf(nt,a.stateNode));break;case 4:n=nt,i=qt,nt=a.stateNode.containerInfo,qt=!0,De(t,e,a),nt=n,qt=i;break;case 0:case 11:case 14:case 15:ga(2,a,e),ht||ga(4,a,e),De(t,e,a);break;case 1:ht||(Te(a,e),n=a.stateNode,typeof n.componentWillUnmount==\"function\"&&Kh(a,e,n)),De(t,e,a);break;case 21:De(t,e,a);break;case 22:ht=(n=ht)||a.memoizedState!==null,De(t,e,a),ht=n;break;default:De(t,e,a)}}function tm(t,e){if(e.memoizedState===null&&(t=e.alternate,t!==null&&(t=t.memoizedState,t!==null))){t=t.dehydrated;try{Nn(t)}catch(a){j(e,e.return,a)}}}function em(t,e){if(e.memoizedState===null&&(t=e.alternate,t!==null&&(t=t.memoizedState,t!==null&&(t=t.dehydrated,t!==null))))try{Nn(t)}catch(a){j(e,e.return,a)}}function Yy(t){switch(t.tag){case 31:case 13:case 19:var e=t.stateNode;return e===null&&(e=t.stateNode=new Cf),e;case 22:return t=t.stateNode,e=t._retryCache,e===null&&(e=t._retryCache=new Cf),e;default:throw Error(T(435,t.tag))}}function gl(t,e){var a=Yy(t);e.forEach(function(n){if(!a.has(n)){a.add(n);var i=Py.bind(null,t,n);n.then(i,i)}})}function Nt(t,e){var a=e.deletions;if(a!==null)for(var n=0;n<a.length;n++){var i=a[n],l=t,u=e,s=u;t:for(;s!==null;){switch(s.tag){case 27:if(Ta(s.type)){nt=s.stateNode,qt=!1;break t}break;case 5:nt=s.stateNode,qt=!1;break t;case 3:case 4:nt=s.stateNode.containerInfo,qt=!0;break t}s=s.return}if(nt===null)throw Error(T(160));Ih(l,u,i),nt=null,qt=!1,l=i.alternate,l!==null&&(l.return=null),i.return=null}if(e.subtreeFlags&13886)for(e=e.child;e!==null;)am(e,t),e=e.sibling}var pe=null;function am(t,e){var a=t.alternate,n=t.flags;switch(t.tag){case 0:case 11:case 14:case 15:Nt(e,t),Ht(t),n&4&&(ga(3,t,t.return),Xi(3,t),ga(5,t,t.return));break;case 1:Nt(e,t),Ht(t),n&512&&(ht||a===null||Te(a,a.return)),n&64&&_e&&(t=t.updateQueue,t!==null&&(n=t.callbacks,n!==null&&(a=t.shared.hiddenCallbacks,t.shared.hiddenCallbacks=a===null?n:a.concat(n))));break;case 26:var i=pe;if(Nt(e,t),Ht(t),n&512&&(ht||a===null||Te(a,a.return)),n&4){var l=a!==null?a.memoizedState:null;if(n=t.memoizedState,a===null)if(n===null)if(t.stateNode===null){t:{n=t.type,a=t.memoizedProps,i=i.ownerDocument||i;e:switch(n){case\"title\":l=i.getElementsByTagName(\"title\")[0],(!l||l[Yi]||l[kt]||l.namespaceURI===\"http://www.w3.org/2000/svg\"||l.hasAttribute(\"itemprop\"))&&(l=i.createElement(n),i.head.insertBefore(l,i.querySelector(\"head > title\"))),wt(l,n,a),l[kt]=t,bt(l),n=l;break t;case\"link\":var u=$f(\"link\",\"href\",i).get(n+(a.href||\"\"));if(u){for(var s=0;s<u.length;s++)if(l=u[s],l.getAttribute(\"href\")===(a.href==null||a.href===\"\"?null:a.href)&&l.getAttribute(\"rel\")===(a.rel==null?null:a.rel)&&l.getAttribute(\"title\")===(a.title==null?null:a.title)&&l.getAttribute(\"crossorigin\")===(a.crossOrigin==null?null:a.crossOrigin)){u.splice(s,1);break e}}l=i.createElement(n),wt(l,n,a),i.head.appendChild(l);break;case\"meta\":if(u=$f(\"meta\",\"content\",i).get(n+(a.content||\"\"))){for(s=0;s<u.length;s++)if(l=u[s],l.getAttribute(\"content\")===(a.content==null?null:\"\"+a.content)&&l.getAttribute(\"name\")===(a.name==null?null:a.name)&&l.getAttribute(\"property\")===(a.property==null?null:a.property)&&l.getAttribute(\"http-equiv\")===(a.httpEquiv==null?null:a.httpEquiv)&&l.getAttribute(\"charset\")===(a.charSet==null?null:a.charSet)){u.splice(s,1);break e}}l=i.createElement(n),wt(l,n,a),i.head.appendChild(l);break;default:throw Error(T(468,n))}l[kt]=t,bt(l),n=l}t.stateNode=n}else Wf(i,t.type,t.stateNode);else t.stateNode=Pf(i,n,t.memoizedProps);else l!==n?(l===null?a.stateNode!==null&&(a=a.stateNode,a.parentNode.removeChild(a)):l.count--,n===null?Wf(i,t.type,t.stateNode):Pf(i,n,t.memoizedProps)):n===null&&t.stateNode!==null&&Qs(t,t.memoizedProps,a.memoizedProps)}break;case 27:Nt(e,t),Ht(t),n&512&&(ht||a===null||Te(a,a.return)),a!==null&&n&4&&Qs(t,t.memoizedProps,a.memoizedProps);break;case 5:if(Nt(e,t),Ht(t),n&512&&(ht||a===null||Te(a,a.return)),t.flags&32){i=t.stateNode;try{zn(i,\"\")}catch(b){j(t,t.return,b)}}n&4&&t.stateNode!=null&&(i=t.memoizedProps,Qs(t,i,a!==null?a.memoizedProps:i)),n&1024&&(Zs=!0);break;case 6:if(Nt(e,t),Ht(t),n&4){if(t.stateNode===null)throw Error(T(162));n=t.memoizedProps,a=t.stateNode;try{a.nodeValue=n}catch(b){j(t,t.return,b)}}break;case 3:if(Nl=null,i=pe,pe=ou(e.containerInfo),Nt(e,t),pe=i,Ht(t),n&4&&a!==null&&a.memoizedState.isDehydrated)try{Nn(e.containerInfo)}catch(b){j(t,t.return,b)}Zs&&(Zs=!1,nm(t));break;case 4:n=pe,pe=ou(t.stateNode.containerInfo),Nt(e,t),Ht(t),pe=n;break;case 12:Nt(e,t),Ht(t);break;case 31:Nt(e,t),Ht(t),n&4&&(n=t.updateQueue,n!==null&&(t.updateQueue=null,gl(t,n)));break;case 13:Nt(e,t),Ht(t),t.child.flags&8192&&t.memoizedState!==null!=(a!==null&&a.memoizedState!==null)&&(Au=Kt()),n&4&&(n=t.updateQueue,n!==null&&(t.updateQueue=null,gl(t,n)));break;case 22:i=t.memoizedState!==null;var r=a!==null&&a.memoizedState!==null,o=_e,d=ht;if(_e=o||i,ht=d||r,Nt(e,t),ht=d,_e=o,Ht(t),n&8192)t:for(e=t.stateNode,e._visibility=i?e._visibility&-2:e._visibility|1,i&&(a===null||r||_e||ht||Ua(t)),a=null,e=t;;){if(e.tag===5||e.tag===26){if(a===null){r=a=e;try{if(l=r.stateNode,i)u=l.style,typeof u.setProperty==\"function\"?u.setProperty(\"display\",\"none\",\"important\"):u.display=\"none\";else{s=r.stateNode;var h=r.memoizedProps.style,c=h!=null&&h.hasOwnProperty(\"display\")?h.display:null;s.style.display=c==null||typeof c==\"boolean\"?\"\":(\"\"+c).trim()}}catch(b){j(r,r.return,b)}}}else if(e.tag===6){if(a===null){r=e;try{r.stateNode.nodeValue=i?\"\":r.memoizedProps}catch(b){j(r,r.return,b)}}}else if(e.tag===18){if(a===null){r=e;try{var p=r.stateNode;i?Xf(p,!0):Xf(r.stateNode,!1)}catch(b){j(r,r.return,b)}}}else if((e.tag!==22&&e.tag!==23||e.memoizedState===null||e===t)&&e.child!==null){e.child.return=e,e=e.child;continue}if(e===t)break t;for(;e.sibling===null;){if(e.return===null||e.return===t)break t;a===e&&(a=null),e=e.return}a===e&&(a=null),e.sibling.return=e.return,e=e.sibling}n&4&&(n=t.updateQueue,n!==null&&(a=n.retryQueue,a!==null&&(n.retryQueue=null,gl(t,a))));break;case 19:Nt(e,t),Ht(t),n&4&&(n=t.updateQueue,n!==null&&(t.updateQueue=null,gl(t,n)));break;case 30:break;case 21:break;default:Nt(e,t),Ht(t)}}function Ht(t){var e=t.flags;if(e&2){try{for(var a,n=t.return;n!==null;){if(Fh(n)){a=n;break}n=n.return}if(a==null)throw Error(T(160));switch(a.tag){case 27:var i=a.stateNode,l=Xs(t);eu(t,l,i);break;case 5:var u=a.stateNode;a.flags&32&&(zn(u,\"\"),a.flags&=-33);var s=Xs(t);eu(t,s,u);break;case 3:case 4:var r=a.stateNode.containerInfo,o=Xs(t);Ur(t,o,r);break;default:throw Error(T(161))}}catch(d){j(t,t.return,d)}t.flags&=-3}e&4096&&(t.flags&=-4097)}function nm(t){if(t.subtreeFlags&1024)for(t=t.child;t!==null;){var e=t;nm(e),e.tag===5&&e.flags&1024&&e.stateNode.reset(),t=t.sibling}}function Re(t,e){if(e.subtreeFlags&8772)for(e=e.child;e!==null;)$h(t,e.alternate,e),e=e.sibling}function Ua(t){for(t=t.child;t!==null;){var e=t;switch(e.tag){case 0:case 11:case 14:case 15:ga(4,e,e.return),Ua(e);break;case 1:Te(e,e.return);var a=e.stateNode;typeof a.componentWillUnmount==\"function\"&&Kh(e,e.return,a),Ua(e);break;case 27:Ei(e.stateNode);case 26:case 5:Te(e,e.return),Ua(e);break;case 22:e.memoizedState===null&&Ua(e);break;case 30:Ua(e);break;default:Ua(e)}t=t.sibling}}function Oe(t,e,a){for(a=a&&(e.subtreeFlags&8772)!==0,e=e.child;e!==null;){var n=e.alternate,i=t,l=e,u=l.flags;switch(l.tag){case 0:case 11:case 15:Oe(i,l,a),Xi(4,l);break;case 1:if(Oe(i,l,a),n=l,i=n.stateNode,typeof i.componentDidMount==\"function\")try{i.componentDidMount()}catch(o){j(n,n.return,o)}if(n=l,i=n.updateQueue,i!==null){var s=n.stateNode;try{var r=i.shared.hiddenCallbacks;if(r!==null)for(i.shared.hiddenCallbacks=null,i=0;i<r.length;i++)th(r[i],s)}catch(o){j(n,n.return,o)}}a&&u&64&&Zh(l),gi(l,l.return);break;case 27:Ph(l);case 26:case 5:Oe(i,l,a),a&&n===null&&u&4&&Jh(l),gi(l,l.return);break;case 12:Oe(i,l,a);break;case 31:Oe(i,l,a),a&&u&4&&tm(i,l);break;case 13:Oe(i,l,a),a&&u&4&&em(i,l);break;case 22:l.memoizedState===null&&Oe(i,l,a),gi(l,l.return);break;case 30:break;default:Oe(i,l,a)}e=e.sibling}}function Uo(t,e){var a=null;t!==null&&t.memoizedState!==null&&t.memoizedState.cachePool!==null&&(a=t.memoizedState.cachePool.pool),t=null,e.memoizedState!==null&&e.memoizedState.cachePool!==null&&(t=e.memoizedState.cachePool.pool),t!==a&&(t!=null&&t.refCount++,a!=null&&ji(a))}function _o(t,e){t=null,e.alternate!==null&&(t=e.alternate.memoizedState.cache),e=e.memoizedState.cache,e!==t&&(e.refCount++,t!=null&&ji(t))}function me(t,e,a,n){if(e.subtreeFlags&10256)for(e=e.child;e!==null;)im(t,e,a,n),e=e.sibling}function im(t,e,a,n){var i=e.flags;switch(e.tag){case 0:case 11:case 15:me(t,e,a,n),i&2048&&Xi(9,e);break;case 1:me(t,e,a,n);break;case 3:me(t,e,a,n),i&2048&&(t=null,e.alternate!==null&&(t=e.alternate.memoizedState.cache),e=e.memoizedState.cache,e!==t&&(e.refCount++,t!=null&&ji(t)));break;case 12:if(i&2048){me(t,e,a,n),t=e.stateNode;try{var l=e.memoizedProps,u=l.id,s=l.onPostCommit;typeof s==\"function\"&&s(u,e.alternate===null?\"mount\":\"update\",t.passiveEffectDuration,-0)}catch(r){j(e,e.return,r)}}else me(t,e,a,n);break;case 31:me(t,e,a,n);break;case 13:me(t,e,a,n);break;case 23:break;case 22:l=e.stateNode,u=e.alternate,e.memoizedState!==null?l._visibility&2?me(t,e,a,n):bi(t,e):l._visibility&2?me(t,e,a,n):(l._visibility|=2,ln(t,e,a,n,(e.subtreeFlags&10256)!==0||!1)),i&2048&&Uo(u,e);break;case 24:me(t,e,a,n),i&2048&&_o(e.alternate,e);break;default:me(t,e,a,n)}}function ln(t,e,a,n,i){for(i=i&&((e.subtreeFlags&10256)!==0||!1),e=e.child;e!==null;){var l=t,u=e,s=a,r=n,o=u.flags;switch(u.tag){case 0:case 11:case 15:ln(l,u,s,r,i),Xi(8,u);break;case 23:break;case 22:var d=u.stateNode;u.memoizedState!==null?d._visibility&2?ln(l,u,s,r,i):bi(l,u):(d._visibility|=2,ln(l,u,s,r,i)),i&&o&2048&&Uo(u.alternate,u);break;case 24:ln(l,u,s,r,i),i&&o&2048&&_o(u.alternate,u);break;default:ln(l,u,s,r,i)}e=e.sibling}}function bi(t,e){if(e.subtreeFlags&10256)for(e=e.child;e!==null;){var a=t,n=e,i=n.flags;switch(n.tag){case 22:bi(a,n),i&2048&&Uo(n.alternate,n);break;case 24:bi(a,n),i&2048&&_o(n.alternate,n);break;default:bi(a,n)}e=e.sibling}}var oi=8192;function nn(t,e,a){if(t.subtreeFlags&oi)for(t=t.child;t!==null;)lm(t,e,a),t=t.sibling}function lm(t,e,a){switch(t.tag){case 26:nn(t,e,a),t.flags&oi&&t.memoizedState!==null&&Av(a,pe,t.memoizedState,t.memoizedProps);break;case 5:nn(t,e,a);break;case 3:case 4:var n=pe;pe=ou(t.stateNode.containerInfo),nn(t,e,a),pe=n;break;case 22:t.memoizedState===null&&(n=t.alternate,n!==null&&n.memoizedState!==null?(n=oi,oi=16777216,nn(t,e,a),oi=n):nn(t,e,a));break;default:nn(t,e,a)}}function um(t){var e=t.alternate;if(e!==null&&(t=e.child,t!==null)){e.child=null;do e=t.sibling,t.sibling=null,t=e;while(t!==null)}}function ai(t){var e=t.deletions;if((t.flags&16)!==0){if(e!==null)for(var a=0;a<e.length;a++){var n=e[a];gt=n,rm(n,t)}um(t)}if(t.subtreeFlags&10256)for(t=t.child;t!==null;)sm(t),t=t.sibling}function sm(t){switch(t.tag){case 0:case 11:case 15:ai(t),t.flags&2048&&ga(9,t,t.return);break;case 3:ai(t);break;case 12:ai(t);break;case 22:var e=t.stateNode;t.memoizedState!==null&&e._visibility&2&&(t.return===null||t.return.tag!==13)?(e._visibility&=-3,_l(t)):ai(t);break;default:ai(t)}}function _l(t){var e=t.deletions;if((t.flags&16)!==0){if(e!==null)for(var a=0;a<e.length;a++){var n=e[a];gt=n,rm(n,t)}um(t)}for(t=t.child;t!==null;){switch(e=t,e.tag){case 0:case 11:case 15:ga(8,e,e.return),_l(e);break;case 22:a=e.stateNode,a._visibility&2&&(a._visibility&=-3,_l(e));break;default:_l(e)}t=t.sibling}}function rm(t,e){for(;gt!==null;){var a=gt;switch(a.tag){case 0:case 11:case 15:ga(8,a,e);break;case 23:case 22:if(a.memoizedState!==null&&a.memoizedState.cachePool!==null){var n=a.memoizedState.cachePool.pool;n!=null&&n.refCount++}break;case 24:ji(a.memoizedState.cache)}if(n=a.child,n!==null)n.return=a,gt=n;else t:for(a=t;gt!==null;){n=gt;var i=n.sibling,l=n.return;if(Wh(n),n===a){gt=null;break t}if(i!==null){i.return=l,gt=i;break t}gt=l}}}var Vy={getCacheForType:function(t){var e=xt(mt),a=e.data.get(t);return a===void 0&&(a=t(),e.data.set(t,a)),a},cacheSignal:function(){return xt(mt).controller.signal}},jy=typeof WeakMap==\"function\"?WeakMap:Map,G=0,J=null,H=null,q=0,V=0,jt=null,ia=!1,Yn=!1,Bo=!1,Xe=0,st=0,ba=0,qa=0,No=0,Zt=0,On=0,Si=null,Lt=null,_r=!1,Au=0,om=0,au=1/0,nu=null,fa=null,yt=0,da=null,Un=null,Ge=0,Br=0,Nr=null,cm=null,Ti=0,Hr=null;function Pt(){return(G&2)!==0&&q!==0?q&-q:D.T!==null?qo():bd()}function fm(){if(Zt===0)if((q&536870912)===0||L){var t=rl;rl<<=1,(rl&3932160)===0&&(rl=262144),Zt=t}else Zt=536870912;return t=Wt.current,t!==null&&(t.flags|=32),Zt}function Gt(t,e,a){(t===J&&(V===2||V===9)||t.cancelPendingCommit!==null)&&(_n(t,0),la(t,q,Zt,!1)),Gi(t,a),((G&2)===0||t!==J)&&(t===J&&((G&2)===0&&(qa|=a),st===4&&la(t,q,Zt,!1)),ke(t))}function dm(t,e,a){if((G&6)!==0)throw Error(T(327));var n=!a&&(e&127)===0&&(e&t.expiredLanes)===0||Li(t,e),i=n?Zy(t,e):Ks(t,e,!0),l=n;do{if(i===0){Yn&&!n&&la(t,e,0,!1);break}else{if(a=t.current.alternate,l&&!Qy(a)){i=Ks(t,e,!1),l=!1;continue}if(i===2){if(l=e,t.errorRecoveryDisabledLanes&l)var u=0;else u=t.pendingLanes&-536870913,u=u!==0?u:u&536870912?536870912:0;if(u!==0){e=u;t:{var s=t;i=Si;var r=s.current.memoizedState.isDehydrated;if(r&&(_n(s,u).flags|=256),u=Ks(s,u,!1),u!==2){if(Bo&&!r){s.errorRecoveryDisabledLanes|=l,qa|=l,i=4;break t}l=Lt,Lt=i,l!==null&&(Lt===null?Lt=l:Lt.push.apply(Lt,l))}i=u}if(l=!1,i!==2)continue}}if(i===1){_n(t,0),la(t,e,0,!0);break}t:{switch(n=t,l=i,l){case 0:case 1:throw Error(T(345));case 4:if((e&4194048)!==e)break;case 6:la(n,e,Zt,!ia);break t;case 2:Lt=null;break;case 3:case 5:break;default:throw Error(T(329))}if((e&62914560)===e&&(i=Au+300-Kt(),10<i)){if(la(n,e,Zt,!ia),mu(n,0,!0)!==0)break t;Ge=e,n.timeoutHandle=Om(Df.bind(null,n,a,Lt,nu,_r,e,Zt,qa,On,ia,l,\"Throttled\",-0,0),i);break t}Df(n,a,Lt,nu,_r,e,Zt,qa,On,ia,l,null,-0,0)}}break}while(!0);ke(t)}function Df(t,e,a,n,i,l,u,s,r,o,d,h,c,p){if(t.timeoutHandle=-1,h=e.subtreeFlags,h&8192||(h&16785408)===16785408){h={stylesheets:null,count:0,imgCount:0,imgBytes:0,suspenseyImages:[],waitingForImages:!0,waitingForViewTransition:!1,unsuspend:Ne},lm(e,l,h);var b=(l&62914560)===l?Au-Kt():(l&4194048)===l?om-Kt():0;if(b=xv(h,b),b!==null){Ge=l,t.cancelPendingCommit=b(Of.bind(null,t,e,l,a,n,i,u,s,r,d,h,null,c,p)),la(t,l,u,!o);return}}Of(t,e,l,a,n,i,u,s,r)}function Qy(t){for(var e=t;;){var a=e.tag;if((a===0||a===11||a===15)&&e.flags&16384&&(a=e.updateQueue,a!==null&&(a=a.stores,a!==null)))for(var n=0;n<a.length;n++){var i=a[n],l=i.getSnapshot;i=i.value;try{if(!$t(l(),i))return!1}catch{return!1}}if(a=e.child,e.subtreeFlags&16384&&a!==null)a.return=e,e=a;else{if(e===t)break;for(;e.sibling===null;){if(e.return===null||e.return===t)return!0;e=e.return}e.sibling.return=e.return,e=e.sibling}}return!0}function la(t,e,a,n){e&=~No,e&=~qa,t.suspendedLanes|=e,t.pingedLanes&=~e,n&&(t.warmLanes|=e),n=t.expirationTimes;for(var i=e;0<i;){var l=31-Ft(i),u=1<<l;n[l]=-1,i&=~u}a!==0&&yd(t,a,e)}function xu(){return(G&6)===0?(Zi(0,!1),!1):!0}function Ho(){if(H!==null){if(V===0)var t=H.return;else t=H,He=Ja=null,Eo(t),Mn=null,Ci=0,t=H;for(;t!==null;)Xh(t.alternate,t),t=t.return;H=null}}function _n(t,e){var a=t.timeoutHandle;a!==-1&&(t.timeoutHandle=-1,rv(a)),a=t.cancelPendingCommit,a!==null&&(t.cancelPendingCommit=null,a()),Ge=0,Ho(),J=t,H=a=qe(t.current,null),q=e,V=0,jt=null,ia=!1,Yn=Li(t,e),Bo=!1,On=Zt=No=qa=ba=st=0,Lt=Si=null,_r=!1,(e&8)!==0&&(e|=e&32);var n=t.entangledLanes;if(n!==0)for(t=t.entanglements,n&=e;0<n;){var i=31-Ft(n),l=1<<i;e|=t[i],n&=~l}return Xe=e,gu(),a}function hm(t,e){_=null,D.H=Ri,e===Gn||e===Su?(e=rf(),V=3):e===po?(e=rf(),V=4):V=e===Ro?8:e!==null&&typeof e==\"object\"&&typeof e.then==\"function\"?6:1,jt=e,H===null&&(st=1,Il(t,se(e,t.current)))}function mm(){var t=Wt.current;return t===null?!0:(q&4194048)===q?oe===null:(q&62914560)===q||(q&536870912)!==0?t===oe:!1}function pm(){var t=D.H;return D.H=Ri,t===null?Ri:t}function ym(){var t=D.A;return D.A=Vy,t}function iu(){st=4,ia||(q&4194048)!==q&&Wt.current!==null||(Yn=!0),(ba&134217727)===0&&(qa&134217727)===0||J===null||la(J,q,Zt,!1)}function Ks(t,e,a){var n=G;G|=2;var i=pm(),l=ym();(J!==t||q!==e)&&(nu=null,_n(t,e)),e=!1;var u=st;t:do try{if(V!==0&&H!==null){var s=H,r=jt;switch(V){case 8:Ho(),u=6;break t;case 3:case 2:case 9:case 6:Wt.current===null&&(e=!0);var o=V;if(V=0,jt=null,gn(t,s,r,o),a&&Yn){u=0;break t}break;default:o=V,V=0,jt=null,gn(t,s,r,o)}}Xy(),u=st;break}catch(d){hm(t,d)}while(!0);return e&&t.shellSuspendCounter++,He=Ja=null,G=n,D.H=i,D.A=l,H===null&&(J=null,q=0,gu()),u}function Xy(){for(;H!==null;)vm(H)}function Zy(t,e){var a=G;G|=2;var n=pm(),i=ym();J!==t||q!==e?(nu=null,au=Kt()+500,_n(t,e)):Yn=Li(t,e);t:do try{if(V!==0&&H!==null){e=H;var l=jt;e:switch(V){case 1:V=0,jt=null,gn(t,e,l,1);break;case 2:case 9:if(sf(l)){V=0,jt=null,Rf(e);break}e=function(){V!==2&&V!==9||J!==t||(V=7),ke(t)},l.then(e,e);break t;case 3:V=7;break t;case 4:V=5;break t;case 7:sf(l)?(V=0,jt=null,Rf(e)):(V=0,jt=null,gn(t,e,l,7));break;case 5:var u=null;switch(H.tag){case 26:u=H.memoizedState;case 5:case 27:var s=H;if(u?Hm(u):s.stateNode.complete){V=0,jt=null;var r=s.sibling;if(r!==null)H=r;else{var o=s.return;o!==null?(H=o,wu(o)):H=null}break e}}V=0,jt=null,gn(t,e,l,5);break;case 6:V=0,jt=null,gn(t,e,l,6);break;case 8:Ho(),st=6;break t;default:throw Error(T(462))}}Ky();break}catch(d){hm(t,d)}while(!0);return He=Ja=null,D.H=n,D.A=i,G=a,H!==null?0:(J=null,q=0,gu(),st)}function Ky(){for(;H!==null&&!y0();)vm(H)}function vm(t){var e=Qh(t.alternate,t,Xe);t.memoizedProps=t.pendingProps,e===null?wu(t):H=e}function Rf(t){var e=t,a=e.alternate;switch(e.tag){case 15:case 0:e=kf(a,e,e.pendingProps,e.type,void 0,q);break;case 11:e=kf(a,e,e.pendingProps,e.type.render,e.ref,q);break;case 5:Eo(e);default:Xh(a,e),e=H=Xd(e,Xe),e=Qh(a,e,Xe)}t.memoizedProps=t.pendingProps,e===null?wu(t):H=e}function gn(t,e,a,n){He=Ja=null,Eo(e),Mn=null,Ci=0;var i=e.return;try{if(By(t,i,e,a,q)){st=1,Il(t,se(a,t.current)),H=null;return}}catch(l){if(i!==null)throw H=i,l;st=1,Il(t,se(a,t.current)),H=null;return}e.flags&32768?(L||n===1?t=!0:Yn||(q&536870912)!==0?t=!1:(ia=t=!0,(n===2||n===9||n===3||n===6)&&(n=Wt.current,n!==null&&n.tag===13&&(n.flags|=16384))),gm(e,t)):wu(e)}function wu(t){var e=t;do{if((e.flags&32768)!==0){gm(e,ia);return}t=e.return;var a=qy(e.alternate,e,Xe);if(a!==null){H=a;return}if(e=e.sibling,e!==null){H=e;return}H=e=t}while(e!==null);st===0&&(st=5)}function gm(t,e){do{var a=Ly(t.alternate,t);if(a!==null){a.flags&=32767,H=a;return}if(a=t.return,a!==null&&(a.flags|=32768,a.subtreeFlags=0,a.deletions=null),!e&&(t=t.sibling,t!==null)){H=t;return}H=t=a}while(t!==null);st=6,H=null}function Of(t,e,a,n,i,l,u,s,r){t.cancelPendingCommit=null;do zu();while(yt!==0);if((G&6)!==0)throw Error(T(327));if(e!==null){if(e===t.current)throw Error(T(177));if(l=e.lanes|e.childLanes,l|=so,x0(t,a,l,u,s,r),t===J&&(H=J=null,q=0),Un=e,da=t,Ge=a,Br=l,Nr=i,cm=n,(e.subtreeFlags&10256)!==0||(e.flags&10256)!==0?(t.callbackNode=null,t.callbackPriority=0,$y(Vl,function(){return Mm(),null})):(t.callbackNode=null,t.callbackPriority=0),n=(e.flags&13878)!==0,(e.subtreeFlags&13878)!==0||n){n=D.T,D.T=null,i=Y.p,Y.p=2,u=G,G|=4;try{Gy(t,e,a)}finally{G=u,Y.p=i,D.T=n}}yt=1,bm(),Sm(),Tm()}}function bm(){if(yt===1){yt=0;var t=da,e=Un,a=(e.flags&13878)!==0;if((e.subtreeFlags&13878)!==0||a){a=D.T,D.T=null;var n=Y.p;Y.p=2;var i=G;G|=4;try{am(e,t);var l=Yr,u=Hd(t.containerInfo),s=l.focusedElem,r=l.selectionRange;if(u!==s&&s&&s.ownerDocument&&Nd(s.ownerDocument.documentElement,s)){if(r!==null&&uo(s)){var o=r.start,d=r.end;if(d===void 0&&(d=o),\"selectionStart\"in s)s.selectionStart=o,s.selectionEnd=Math.min(d,s.value.length);else{var h=s.ownerDocument||document,c=h&&h.defaultView||window;if(c.getSelection){var p=c.getSelection(),b=s.textContent.length,g=Math.min(r.start,b),E=r.end===void 0?g:Math.min(r.end,b);!p.extend&&g>E&&(u=E,E=g,g=u);var y=Ic(s,g),m=Ic(s,E);if(y&&m&&(p.rangeCount!==1||p.anchorNode!==y.node||p.anchorOffset!==y.offset||p.focusNode!==m.node||p.focusOffset!==m.offset)){var v=h.createRange();v.setStart(y.node,y.offset),p.removeAllRanges(),g>E?(p.addRange(v),p.extend(m.node,m.offset)):(v.setEnd(m.node,m.offset),p.addRange(v))}}}}for(h=[],p=s;p=p.parentNode;)p.nodeType===1&&h.push({element:p,left:p.scrollLeft,top:p.scrollTop});for(typeof s.focus==\"function\"&&s.focus(),s=0;s<h.length;s++){var S=h[s];S.element.scrollLeft=S.left,S.element.scrollTop=S.top}}du=!!Gr,Yr=Gr=null}finally{G=i,Y.p=n,D.T=a}}t.current=e,yt=2}}function Sm(){if(yt===2){yt=0;var t=da,e=Un,a=(e.flags&8772)!==0;if((e.subtreeFlags&8772)!==0||a){a=D.T,D.T=null;var n=Y.p;Y.p=2;var i=G;G|=4;try{$h(t,e.alternate,e)}finally{G=i,Y.p=n,D.T=a}}yt=3}}function Tm(){if(yt===4||yt===3){yt=0,v0();var t=da,e=Un,a=Ge,n=cm;(e.subtreeFlags&10256)!==0||(e.flags&10256)!==0?yt=5:(yt=0,Un=da=null,Em(t,t.pendingLanes));var i=t.pendingLanes;if(i===0&&(fa=null),Ir(a),e=e.stateNode,Jt&&typeof Jt.onCommitFiberRoot==\"function\")try{Jt.onCommitFiberRoot(qi,e,void 0,(e.current.flags&128)===128)}catch{}if(n!==null){e=D.T,i=Y.p,Y.p=2,D.T=null;try{for(var l=t.onRecoverableError,u=0;u<n.length;u++){var s=n[u];l(s.value,{componentStack:s.stack})}}finally{D.T=e,Y.p=i}}(Ge&3)!==0&&zu(),ke(t),i=t.pendingLanes,(a&261930)!==0&&(i&42)!==0?t===Hr?Ti++:(Ti=0,Hr=t):Ti=0,Zi(0,!1)}}function Em(t,e){(t.pooledCacheLanes&=e)===0&&(e=t.pooledCache,e!=null&&(t.pooledCache=null,ji(e)))}function zu(){return bm(),Sm(),Tm(),Mm()}function Mm(){if(yt!==5)return!1;var t=da,e=Br;Br=0;var a=Ir(Ge),n=D.T,i=Y.p;try{Y.p=32>a?32:a,D.T=null,a=Nr,Nr=null;var l=da,u=Ge;if(yt=0,Un=da=null,Ge=0,(G&6)!==0)throw Error(T(331));var s=G;if(G|=4,sm(l.current),im(l,l.current,u,a),G=s,Zi(0,!1),Jt&&typeof Jt.onPostCommitFiberRoot==\"function\")try{Jt.onPostCommitFiberRoot(qi,l)}catch{}return!0}finally{Y.p=i,D.T=n,Em(t,e)}}function Uf(t,e,a){e=se(a,e),e=Dr(t.stateNode,e,2),t=ca(t,e,2),t!==null&&(Gi(t,2),ke(t))}function j(t,e,a){if(t.tag===3)Uf(t,t,a);else for(;e!==null;){if(e.tag===3){Uf(e,t,a);break}else if(e.tag===1){var n=e.stateNode;if(typeof e.type.getDerivedStateFromError==\"function\"||typeof n.componentDidCatch==\"function\"&&(fa===null||!fa.has(n))){t=se(a,t),a=qh(2),n=ca(e,a,2),n!==null&&(Lh(a,n,e,t),Gi(n,2),ke(n));break}}e=e.return}}function Js(t,e,a){var n=t.pingCache;if(n===null){n=t.pingCache=new jy;var i=new Set;n.set(e,i)}else i=n.get(e),i===void 0&&(i=new Set,n.set(e,i));i.has(a)||(Bo=!0,i.add(a),t=Jy.bind(null,t,e,a),e.then(t,t))}function Jy(t,e,a){var n=t.pingCache;n!==null&&n.delete(e),t.pingedLanes|=t.suspendedLanes&a,t.warmLanes&=~a,J===t&&(q&a)===a&&(st===4||st===3&&(q&62914560)===q&&300>Kt()-Au?(G&2)===0&&_n(t,0):No|=a,On===q&&(On=0)),ke(t)}function km(t,e){e===0&&(e=pd()),t=Ka(t,e),t!==null&&(Gi(t,e),ke(t))}function Fy(t){var e=t.memoizedState,a=0;e!==null&&(a=e.retryLane),km(t,a)}function Py(t,e){var a=0;switch(t.tag){case 31:case 13:var n=t.stateNode,i=t.memoizedState;i!==null&&(a=i.retryLane);break;case 19:n=t.stateNode;break;case 22:n=t.stateNode._retryCache;break;default:throw Error(T(314))}n!==null&&n.delete(e),km(t,a)}function $y(t,e){return $r(t,e)}var lu=null,un=null,qr=!1,uu=!1,Fs=!1,ua=0;function ke(t){t!==un&&t.next===null&&(un===null?lu=un=t:un=un.next=t),uu=!0,qr||(qr=!0,Iy())}function Zi(t,e){if(!Fs&&uu){Fs=!0;do for(var a=!1,n=lu;n!==null;){if(!e)if(t!==0){var i=n.pendingLanes;if(i===0)var l=0;else{var u=n.suspendedLanes,s=n.pingedLanes;l=(1<<31-Ft(42|t)+1)-1,l&=i&~(u&~s),l=l&201326741?l&201326741|1:l?l|2:0}l!==0&&(a=!0,_f(n,l))}else l=q,l=mu(n,n===J?l:0,n.cancelPendingCommit!==null||n.timeoutHandle!==-1),(l&3)===0||Li(n,l)||(a=!0,_f(n,l));n=n.next}while(a);Fs=!1}}function Wy(){Am()}function Am(){uu=qr=!1;var t=0;ua!==0&&sv()&&(t=ua);for(var e=Kt(),a=null,n=lu;n!==null;){var i=n.next,l=xm(n,e);l===0?(n.next=null,a===null?lu=i:a.next=i,i===null&&(un=a)):(a=n,(t!==0||(l&3)!==0)&&(uu=!0)),n=i}yt!==0&&yt!==5||Zi(t,!1),ua!==0&&(ua=0)}function xm(t,e){for(var a=t.suspendedLanes,n=t.pingedLanes,i=t.expirationTimes,l=t.pendingLanes&-62914561;0<l;){var u=31-Ft(l),s=1<<u,r=i[u];r===-1?((s&a)===0||(s&n)!==0)&&(i[u]=A0(s,e)):r<=e&&(t.expiredLanes|=s),l&=~s}if(e=J,a=q,a=mu(t,t===e?a:0,t.cancelPendingCommit!==null||t.timeoutHandle!==-1),n=t.callbackNode,a===0||t===e&&(V===2||V===9)||t.cancelPendingCommit!==null)return n!==null&&n!==null&&ks(n),t.callbackNode=null,t.callbackPriority=0;if((a&3)===0||Li(t,a)){if(e=a&-a,e===t.callbackPriority)return e;switch(n!==null&&ks(n),Ir(a)){case 2:case 8:a=hd;break;case 32:a=Vl;break;case 268435456:a=md;break;default:a=Vl}return n=wm.bind(null,t),a=$r(a,n),t.callbackPriority=e,t.callbackNode=a,e}return n!==null&&n!==null&&ks(n),t.callbackPriority=2,t.callbackNode=null,2}function wm(t,e){if(yt!==0&&yt!==5)return t.callbackNode=null,t.callbackPriority=0,null;var a=t.callbackNode;if(zu()&&t.callbackNode!==a)return null;var n=q;return n=mu(t,t===J?n:0,t.cancelPendingCommit!==null||t.timeoutHandle!==-1),n===0?null:(dm(t,n,e),xm(t,Kt()),t.callbackNode!=null&&t.callbackNode===a?wm.bind(null,t):null)}function _f(t,e){if(zu())return null;dm(t,e,!0)}function Iy(){ov(function(){(G&6)!==0?$r(dd,Wy):Am()})}function qo(){if(ua===0){var t=Cn;t===0&&(t=sl,sl<<=1,(sl&261888)===0&&(sl=256)),ua=t}return ua}function Bf(t){return t==null||typeof t==\"symbol\"||typeof t==\"boolean\"?null:typeof t==\"function\"?t:Al(\"\"+t)}function Nf(t,e){var a=e.ownerDocument.createElement(\"input\");return a.name=e.name,a.value=e.value,t.id&&a.setAttribute(\"form\",t.id),e.parentNode.insertBefore(a,e),t=new FormData(t),a.parentNode.removeChild(a),t}function tv(t,e,a,n,i){if(e===\"submit\"&&a&&a.stateNode===i){var l=Bf((i[Yt]||null).action),u=n.submitter;u&&(e=(e=u[Yt]||null)?Bf(e.formAction):u.getAttribute(\"formAction\"),e!==null&&(l=e,u=null));var s=new pu(\"action\",\"action\",null,n,i);t.push({event:s,listeners:[{instance:null,listener:function(){if(n.defaultPrevented){if(ua!==0){var r=u?Nf(i,u):new FormData(i);zr(a,{pending:!0,data:r,method:i.method,action:l},null,r)}}else typeof l==\"function\"&&(s.preventDefault(),r=u?Nf(i,u):new FormData(i),zr(a,{pending:!0,data:r,method:i.method,action:l},l,r))},currentTarget:i}]})}}for(bl=0;bl<yr.length;bl++)Sl=yr[bl],Hf=Sl.toLowerCase(),qf=Sl[0].toUpperCase()+Sl.slice(1),ye(Hf,\"on\"+qf);var Sl,Hf,qf,bl;ye(Ld,\"onAnimationEnd\");ye(Gd,\"onAnimationIteration\");ye(Yd,\"onAnimationStart\");ye(\"dblclick\",\"onDoubleClick\");ye(\"focusin\",\"onFocus\");ye(\"focusout\",\"onBlur\");ye(gy,\"onTransitionRun\");ye(by,\"onTransitionStart\");ye(Sy,\"onTransitionCancel\");ye(Vd,\"onTransitionEnd\");wn(\"onMouseEnter\",[\"mouseout\",\"mouseover\"]);wn(\"onMouseLeave\",[\"mouseout\",\"mouseover\"]);wn(\"onPointerEnter\",[\"pointerout\",\"pointerover\"]);wn(\"onPointerLeave\",[\"pointerout\",\"pointerover\"]);Qa(\"onChange\",\"change click focusin focusout input keydown keyup selectionchange\".split(\" \"));Qa(\"onSelect\",\"focusout contextmenu dragend focusin keydown keyup mousedown mouseup selectionchange\".split(\" \"));Qa(\"onBeforeInput\",[\"compositionend\",\"keypress\",\"textInput\",\"paste\"]);Qa(\"onCompositionEnd\",\"compositionend focusout keydown keypress keyup mousedown\".split(\" \"));Qa(\"onCompositionStart\",\"compositionstart focusout keydown keypress keyup mousedown\".split(\" \"));Qa(\"onCompositionUpdate\",\"compositionupdate focusout keydown keypress keyup mousedown\".split(\" \"));var Oi=\"abort canplay canplaythrough durationchange emptied encrypted ended error loadeddata loadedmetadata loadstart pause play playing progress ratechange resize seeked seeking stalled suspend timeupdate volumechange waiting\".split(\" \"),ev=new Set(\"beforetoggle cancel close invalid load scroll scrollend toggle\".split(\" \").concat(Oi));function zm(t,e){e=(e&4)!==0;for(var a=0;a<t.length;a++){var n=t[a],i=n.event;n=n.listeners;t:{var l=void 0;if(e)for(var u=n.length-1;0<=u;u--){var s=n[u],r=s.instance,o=s.currentTarget;if(s=s.listener,r!==l&&i.isPropagationStopped())break t;l=s,i.currentTarget=o;try{l(i)}catch(d){Ql(d)}i.currentTarget=null,l=r}else for(u=0;u<n.length;u++){if(s=n[u],r=s.instance,o=s.currentTarget,s=s.listener,r!==l&&i.isPropagationStopped())break t;l=s,i.currentTarget=o;try{l(i)}catch(d){Ql(d)}i.currentTarget=null,l=r}}}}function N(t,e){var a=e[rr];a===void 0&&(a=e[rr]=new Set);var n=t+\"__bubble\";a.has(n)||(Cm(e,t,2,!1),a.add(n))}function Ps(t,e,a){var n=0;e&&(n|=4),Cm(a,t,n,e)}var Tl=\"_reactListening\"+Math.random().toString(36).slice(2);function Lo(t){if(!t[Tl]){t[Tl]=!0,Sd.forEach(function(a){a!==\"selectionchange\"&&(ev.has(a)||Ps(a,!1,t),Ps(a,!0,t))});var e=t.nodeType===9?t:t.ownerDocument;e===null||e[Tl]||(e[Tl]=!0,Ps(\"selectionchange\",!1,e))}}function Cm(t,e,a,n){switch(Vm(e)){case 2:var i=Cv;break;case 8:i=Dv;break;default:i=jo}a=i.bind(null,e,a,t),i=void 0,!hr||e!==\"touchstart\"&&e!==\"touchmove\"&&e!==\"wheel\"||(i=!0),n?i!==void 0?t.addEventListener(e,a,{capture:!0,passive:i}):t.addEventListener(e,a,!0):i!==void 0?t.addEventListener(e,a,{passive:i}):t.addEventListener(e,a,!1)}function $s(t,e,a,n,i){var l=n;if((e&1)===0&&(e&2)===0&&n!==null)t:for(;;){if(n===null)return;var u=n.tag;if(u===3||u===4){var s=n.stateNode.containerInfo;if(s===i)break;if(u===4)for(u=n.return;u!==null;){var r=u.tag;if((r===3||r===4)&&u.stateNode.containerInfo===i)return;u=u.return}for(;s!==null;){if(u=on(s),u===null)return;if(r=u.tag,r===5||r===6||r===26||r===27){n=l=u;continue t}s=s.parentNode}}n=n.return}zd(function(){var o=l,d=ao(a),h=[];t:{var c=jd.get(t);if(c!==void 0){var p=pu,b=t;switch(t){case\"keypress\":if(wl(a)===0)break t;case\"keydown\":case\"keyup\":p=P0;break;case\"focusin\":b=\"focus\",p=Cs;break;case\"focusout\":b=\"blur\",p=Cs;break;case\"beforeblur\":case\"afterblur\":p=Cs;break;case\"click\":if(a.button===2)break t;case\"auxclick\":case\"dblclick\":case\"mousedown\":case\"mousemove\":case\"mouseup\":case\"mouseout\":case\"mouseover\":case\"contextmenu\":p=Qc;break;case\"drag\":case\"dragend\":case\"dragenter\":case\"dragexit\":case\"dragleave\":case\"dragover\":case\"dragstart\":case\"drop\":p=q0;break;case\"touchcancel\":case\"touchend\":case\"touchmove\":case\"touchstart\":p=I0;break;case Ld:case Gd:case Yd:p=Y0;break;case Vd:p=ey;break;case\"scroll\":case\"scrollend\":p=N0;break;case\"wheel\":p=ny;break;case\"copy\":case\"cut\":case\"paste\":p=j0;break;case\"gotpointercapture\":case\"lostpointercapture\":case\"pointercancel\":case\"pointerdown\":case\"pointermove\":case\"pointerout\":case\"pointerover\":case\"pointerup\":p=Zc;break;case\"toggle\":case\"beforetoggle\":p=ly}var g=(e&4)!==0,E=!g&&(t===\"scroll\"||t===\"scrollend\"),y=g?c!==null?c+\"Capture\":null:c;g=[];for(var m=o,v;m!==null;){var S=m;if(v=S.stateNode,S=S.tag,S!==5&&S!==26&&S!==27||v===null||y===null||(S=ki(m,y),S!=null&&g.push(Ui(m,S,v))),E)break;m=m.return}0<g.length&&(c=new p(c,b,null,a,d),h.push({event:c,listeners:g}))}}if((e&7)===0){t:{if(c=t===\"mouseover\"||t===\"pointerover\",p=t===\"mouseout\"||t===\"pointerout\",c&&a!==dr&&(b=a.relatedTarget||a.fromElement)&&(on(b)||b[Hn]))break t;if((p||c)&&(c=d.window===d?d:(c=d.ownerDocument)?c.defaultView||c.parentWindow:window,p?(b=a.relatedTarget||a.toElement,p=o,b=b?on(b):null,b!==null&&(E=Hi(b),g=b.tag,b!==E||g!==5&&g!==27&&g!==6)&&(b=null)):(p=null,b=o),p!==b)){if(g=Qc,S=\"onMouseLeave\",y=\"onMouseEnter\",m=\"mouse\",(t===\"pointerout\"||t===\"pointerover\")&&(g=Zc,S=\"onPointerLeave\",y=\"onPointerEnter\",m=\"pointer\"),E=p==null?c:si(p),v=b==null?c:si(b),c=new g(S,m+\"leave\",p,a,d),c.target=E,c.relatedTarget=v,S=null,on(d)===o&&(g=new g(y,m+\"enter\",b,a,d),g.target=v,g.relatedTarget=E,S=g),E=S,p&&b)e:{for(g=av,y=p,m=b,v=0,S=y;S;S=g(S))v++;S=0;for(var A=m;A;A=g(A))S++;for(;0<v-S;)y=g(y),v--;for(;0<S-v;)m=g(m),S--;for(;v--;){if(y===m||m!==null&&y===m.alternate){g=y;break e}y=g(y),m=g(m)}g=null}else g=null;p!==null&&Lf(h,c,p,g,!1),b!==null&&E!==null&&Lf(h,E,b,g,!0)}}t:{if(c=o?si(o):window,p=c.nodeName&&c.nodeName.toLowerCase(),p===\"select\"||p===\"input\"&&c.type===\"file\")var x=Pc;else if(Fc(c))if(_d)x=py;else{x=hy;var M=dy}else p=c.nodeName,!p||p.toLowerCase()!==\"input\"||c.type!==\"checkbox\"&&c.type!==\"radio\"?o&&eo(o.elementType)&&(x=Pc):x=my;if(x&&(x=x(t,o))){Ud(h,x,a,d);break t}M&&M(t,c,o),t===\"focusout\"&&o&&c.type===\"number\"&&o.memoizedProps.value!=null&&fr(c,\"number\",c.value)}switch(M=o?si(o):window,t){case\"focusin\":(Fc(M)||M.contentEditable===\"true\")&&(dn=M,mr=o,di=null);break;case\"focusout\":di=mr=dn=null;break;case\"mousedown\":pr=!0;break;case\"contextmenu\":case\"mouseup\":case\"dragend\":pr=!1,tf(h,a,d);break;case\"selectionchange\":if(vy)break;case\"keydown\":case\"keyup\":tf(h,a,d)}var R;if(lo)t:{switch(t){case\"compositionstart\":var z=\"onCompositionStart\";break t;case\"compositionend\":z=\"onCompositionEnd\";break t;case\"compositionupdate\":z=\"onCompositionUpdate\";break t}z=void 0}else fn?Rd(t,a)&&(z=\"onCompositionEnd\"):t===\"keydown\"&&a.keyCode===229&&(z=\"onCompositionStart\");z&&(Dd&&a.locale!==\"ko\"&&(fn||z!==\"onCompositionStart\"?z===\"onCompositionEnd\"&&fn&&(R=Cd()):(na=d,no=\"value\"in na?na.value:na.textContent,fn=!0)),M=su(o,z),0<M.length&&(z=new Xc(z,t,null,a,d),h.push({event:z,listeners:M}),R?z.data=R:(R=Od(a),R!==null&&(z.data=R)))),(R=sy?ry(t,a):oy(t,a))&&(z=su(o,\"onBeforeInput\"),0<z.length&&(M=new Xc(\"onBeforeInput\",\"beforeinput\",null,a,d),h.push({event:M,listeners:z}),M.data=R)),tv(h,t,o,a,d)}zm(h,e)})}function Ui(t,e,a){return{instance:t,listener:e,currentTarget:a}}function su(t,e){for(var a=e+\"Capture\",n=[];t!==null;){var i=t,l=i.stateNode;if(i=i.tag,i!==5&&i!==26&&i!==27||l===null||(i=ki(t,a),i!=null&&n.unshift(Ui(t,i,l)),i=ki(t,e),i!=null&&n.push(Ui(t,i,l))),t.tag===3)return n;t=t.return}return[]}function av(t){if(t===null)return null;do t=t.return;while(t&&t.tag!==5&&t.tag!==27);return t||null}function Lf(t,e,a,n,i){for(var l=e._reactName,u=[];a!==null&&a!==n;){var s=a,r=s.alternate,o=s.stateNode;if(s=s.tag,r!==null&&r===n)break;s!==5&&s!==26&&s!==27||o===null||(r=o,i?(o=ki(a,l),o!=null&&u.unshift(Ui(a,o,r))):i||(o=ki(a,l),o!=null&&u.push(Ui(a,o,r)))),a=a.return}u.length!==0&&t.push({event:e,listeners:u})}var nv=/\\r\\n?/g,iv=/\\u0000|\\uFFFD/g;function Gf(t){return(typeof t==\"string\"?t:\"\"+t).replace(nv,`\n`).replace(iv,\"\")}function Dm(t,e){return e=Gf(e),Gf(t)===e}function Q(t,e,a,n,i,l){switch(a){case\"children\":typeof n==\"string\"?e===\"body\"||e===\"textarea\"&&n===\"\"||zn(t,n):(typeof n==\"number\"||typeof n==\"bigint\")&&e!==\"body\"&&zn(t,\"\"+n);break;case\"className\":cl(t,\"class\",n);break;case\"tabIndex\":cl(t,\"tabindex\",n);break;case\"dir\":case\"role\":case\"viewBox\":case\"width\":case\"height\":cl(t,a,n);break;case\"style\":wd(t,n,l);break;case\"data\":if(e!==\"object\"){cl(t,\"data\",n);break}case\"src\":case\"href\":if(n===\"\"&&(e!==\"a\"||a!==\"href\")){t.removeAttribute(a);break}if(n==null||typeof n==\"function\"||typeof n==\"symbol\"||typeof n==\"boolean\"){t.removeAttribute(a);break}n=Al(\"\"+n),t.setAttribute(a,n);break;case\"action\":case\"formAction\":if(typeof n==\"function\"){t.setAttribute(a,\"javascript:throw new Error('A React form was unexpectedly submitted. If you called form.submit() manually, consider using form.requestSubmit() instead. If you\\\\'re trying to use event.stopPropagation() in a submit event handler, consider also calling event.preventDefault().')\");break}else typeof l==\"function\"&&(a===\"formAction\"?(e!==\"input\"&&Q(t,e,\"name\",i.name,i,null),Q(t,e,\"formEncType\",i.formEncType,i,null),Q(t,e,\"formMethod\",i.formMethod,i,null),Q(t,e,\"formTarget\",i.formTarget,i,null)):(Q(t,e,\"encType\",i.encType,i,null),Q(t,e,\"method\",i.method,i,null),Q(t,e,\"target\",i.target,i,null)));if(n==null||typeof n==\"symbol\"||typeof n==\"boolean\"){t.removeAttribute(a);break}n=Al(\"\"+n),t.setAttribute(a,n);break;case\"onClick\":n!=null&&(t.onclick=Ne);break;case\"onScroll\":n!=null&&N(\"scroll\",t);break;case\"onScrollEnd\":n!=null&&N(\"scrollend\",t);break;case\"dangerouslySetInnerHTML\":if(n!=null){if(typeof n!=\"object\"||!(\"__html\"in n))throw Error(T(61));if(a=n.__html,a!=null){if(i.children!=null)throw Error(T(60));t.innerHTML=a}}break;case\"multiple\":t.multiple=n&&typeof n!=\"function\"&&typeof n!=\"symbol\";break;case\"muted\":t.muted=n&&typeof n!=\"function\"&&typeof n!=\"symbol\";break;case\"suppressContentEditableWarning\":case\"suppressHydrationWarning\":case\"defaultValue\":case\"defaultChecked\":case\"innerHTML\":case\"ref\":break;case\"autoFocus\":break;case\"xlinkHref\":if(n==null||typeof n==\"function\"||typeof n==\"boolean\"||typeof n==\"symbol\"){t.removeAttribute(\"xlink:href\");break}a=Al(\"\"+n),t.setAttributeNS(\"http://www.w3.org/1999/xlink\",\"xlink:href\",a);break;case\"contentEditable\":case\"spellCheck\":case\"draggable\":case\"value\":case\"autoReverse\":case\"externalResourcesRequired\":case\"focusable\":case\"preserveAlpha\":n!=null&&typeof n!=\"function\"&&typeof n!=\"symbol\"?t.setAttribute(a,\"\"+n):t.removeAttribute(a);break;case\"inert\":case\"allowFullScreen\":case\"async\":case\"autoPlay\":case\"controls\":case\"default\":case\"defer\":case\"disabled\":case\"disablePictureInPicture\":case\"disableRemotePlayback\":case\"formNoValidate\":case\"hidden\":case\"loop\":case\"noModule\":case\"noValidate\":case\"open\":case\"playsInline\":case\"readOnly\":case\"required\":case\"reversed\":case\"scoped\":case\"seamless\":case\"itemScope\":n&&typeof n!=\"function\"&&typeof n!=\"symbol\"?t.setAttribute(a,\"\"):t.removeAttribute(a);break;case\"capture\":case\"download\":n===!0?t.setAttribute(a,\"\"):n!==!1&&n!=null&&typeof n!=\"function\"&&typeof n!=\"symbol\"?t.setAttribute(a,n):t.removeAttribute(a);break;case\"cols\":case\"rows\":case\"size\":case\"span\":n!=null&&typeof n!=\"function\"&&typeof n!=\"symbol\"&&!isNaN(n)&&1<=n?t.setAttribute(a,n):t.removeAttribute(a);break;case\"rowSpan\":case\"start\":n==null||typeof n==\"function\"||typeof n==\"symbol\"||isNaN(n)?t.removeAttribute(a):t.setAttribute(a,n);break;case\"popover\":N(\"beforetoggle\",t),N(\"toggle\",t),kl(t,\"popover\",n);break;case\"xlinkActuate\":ze(t,\"http://www.w3.org/1999/xlink\",\"xlink:actuate\",n);break;case\"xlinkArcrole\":ze(t,\"http://www.w3.org/1999/xlink\",\"xlink:arcrole\",n);break;case\"xlinkRole\":ze(t,\"http://www.w3.org/1999/xlink\",\"xlink:role\",n);break;case\"xlinkShow\":ze(t,\"http://www.w3.org/1999/xlink\",\"xlink:show\",n);break;case\"xlinkTitle\":ze(t,\"http://www.w3.org/1999/xlink\",\"xlink:title\",n);break;case\"xlinkType\":ze(t,\"http://www.w3.org/1999/xlink\",\"xlink:type\",n);break;case\"xmlBase\":ze(t,\"http://www.w3.org/XML/1998/namespace\",\"xml:base\",n);break;case\"xmlLang\":ze(t,\"http://www.w3.org/XML/1998/namespace\",\"xml:lang\",n);break;case\"xmlSpace\":ze(t,\"http://www.w3.org/XML/1998/namespace\",\"xml:space\",n);break;case\"is\":kl(t,\"is\",n);break;case\"innerText\":case\"textContent\":break;default:(!(2<a.length)||a[0]!==\"o\"&&a[0]!==\"O\"||a[1]!==\"n\"&&a[1]!==\"N\")&&(a=_0.get(a)||a,kl(t,a,n))}}function Lr(t,e,a,n,i,l){switch(a){case\"style\":wd(t,n,l);break;case\"dangerouslySetInnerHTML\":if(n!=null){if(typeof n!=\"object\"||!(\"__html\"in n))throw Error(T(61));if(a=n.__html,a!=null){if(i.children!=null)throw Error(T(60));t.innerHTML=a}}break;case\"children\":typeof n==\"string\"?zn(t,n):(typeof n==\"number\"||typeof n==\"bigint\")&&zn(t,\"\"+n);break;case\"onScroll\":n!=null&&N(\"scroll\",t);break;case\"onScrollEnd\":n!=null&&N(\"scrollend\",t);break;case\"onClick\":n!=null&&(t.onclick=Ne);break;case\"suppressContentEditableWarning\":case\"suppressHydrationWarning\":case\"innerHTML\":case\"ref\":break;case\"innerText\":case\"textContent\":break;default:if(!Td.hasOwnProperty(a))t:{if(a[0]===\"o\"&&a[1]===\"n\"&&(i=a.endsWith(\"Capture\"),e=a.slice(2,i?a.length-7:void 0),l=t[Yt]||null,l=l!=null?l[a]:null,typeof l==\"function\"&&t.removeEventListener(e,l,i),typeof n==\"function\")){typeof l!=\"function\"&&l!==null&&(a in t?t[a]=null:t.hasAttribute(a)&&t.removeAttribute(a)),t.addEventListener(e,n,i);break t}a in t?t[a]=n:n===!0?t.setAttribute(a,\"\"):kl(t,a,n)}}}function wt(t,e,a){switch(e){case\"div\":case\"span\":case\"svg\":case\"path\":case\"a\":case\"g\":case\"p\":case\"li\":break;case\"img\":N(\"error\",t),N(\"load\",t);var n=!1,i=!1,l;for(l in a)if(a.hasOwnProperty(l)){var u=a[l];if(u!=null)switch(l){case\"src\":n=!0;break;case\"srcSet\":i=!0;break;case\"children\":case\"dangerouslySetInnerHTML\":throw Error(T(137,e));default:Q(t,e,l,u,a,null)}}i&&Q(t,e,\"srcSet\",a.srcSet,a,null),n&&Q(t,e,\"src\",a.src,a,null);return;case\"input\":N(\"invalid\",t);var s=l=u=i=null,r=null,o=null;for(n in a)if(a.hasOwnProperty(n)){var d=a[n];if(d!=null)switch(n){case\"name\":i=d;break;case\"type\":u=d;break;case\"checked\":r=d;break;case\"defaultChecked\":o=d;break;case\"value\":l=d;break;case\"defaultValue\":s=d;break;case\"children\":case\"dangerouslySetInnerHTML\":if(d!=null)throw Error(T(137,e));break;default:Q(t,e,n,d,a,null)}}kd(t,l,s,r,o,u,i,!1);return;case\"select\":N(\"invalid\",t),n=u=l=null;for(i in a)if(a.hasOwnProperty(i)&&(s=a[i],s!=null))switch(i){case\"value\":l=s;break;case\"defaultValue\":u=s;break;case\"multiple\":n=s;default:Q(t,e,i,s,a,null)}e=l,a=u,t.multiple=!!n,e!=null?Sn(t,!!n,e,!1):a!=null&&Sn(t,!!n,a,!0);return;case\"textarea\":N(\"invalid\",t),l=i=n=null;for(u in a)if(a.hasOwnProperty(u)&&(s=a[u],s!=null))switch(u){case\"value\":n=s;break;case\"defaultValue\":i=s;break;case\"children\":l=s;break;case\"dangerouslySetInnerHTML\":if(s!=null)throw Error(T(91));break;default:Q(t,e,u,s,a,null)}xd(t,n,i,l);return;case\"option\":for(r in a)a.hasOwnProperty(r)&&(n=a[r],n!=null)&&(r===\"selected\"?t.selected=n&&typeof n!=\"function\"&&typeof n!=\"symbol\":Q(t,e,r,n,a,null));return;case\"dialog\":N(\"beforetoggle\",t),N(\"toggle\",t),N(\"cancel\",t),N(\"close\",t);break;case\"iframe\":case\"object\":N(\"load\",t);break;case\"video\":case\"audio\":for(n=0;n<Oi.length;n++)N(Oi[n],t);break;case\"image\":N(\"error\",t),N(\"load\",t);break;case\"details\":N(\"toggle\",t);break;case\"embed\":case\"source\":case\"link\":N(\"error\",t),N(\"load\",t);case\"area\":case\"base\":case\"br\":case\"col\":case\"hr\":case\"keygen\":case\"meta\":case\"param\":case\"track\":case\"wbr\":case\"menuitem\":for(o in a)if(a.hasOwnProperty(o)&&(n=a[o],n!=null))switch(o){case\"children\":case\"dangerouslySetInnerHTML\":throw Error(T(137,e));default:Q(t,e,o,n,a,null)}return;default:if(eo(e)){for(d in a)a.hasOwnProperty(d)&&(n=a[d],n!==void 0&&Lr(t,e,d,n,a,void 0));return}}for(s in a)a.hasOwnProperty(s)&&(n=a[s],n!=null&&Q(t,e,s,n,a,null))}function lv(t,e,a,n){switch(e){case\"div\":case\"span\":case\"svg\":case\"path\":case\"a\":case\"g\":case\"p\":case\"li\":break;case\"input\":var i=null,l=null,u=null,s=null,r=null,o=null,d=null;for(p in a){var h=a[p];if(a.hasOwnProperty(p)&&h!=null)switch(p){case\"checked\":break;case\"value\":break;case\"defaultValue\":r=h;default:n.hasOwnProperty(p)||Q(t,e,p,null,n,h)}}for(var c in n){var p=n[c];if(h=a[c],n.hasOwnProperty(c)&&(p!=null||h!=null))switch(c){case\"type\":l=p;break;case\"name\":i=p;break;case\"checked\":o=p;break;case\"defaultChecked\":d=p;break;case\"value\":u=p;break;case\"defaultValue\":s=p;break;case\"children\":case\"dangerouslySetInnerHTML\":if(p!=null)throw Error(T(137,e));break;default:p!==h&&Q(t,e,c,p,n,h)}}cr(t,u,s,r,o,d,l,i);return;case\"select\":p=u=s=c=null;for(l in a)if(r=a[l],a.hasOwnProperty(l)&&r!=null)switch(l){case\"value\":break;case\"multiple\":p=r;default:n.hasOwnProperty(l)||Q(t,e,l,null,n,r)}for(i in n)if(l=n[i],r=a[i],n.hasOwnProperty(i)&&(l!=null||r!=null))switch(i){case\"value\":c=l;break;case\"defaultValue\":s=l;break;case\"multiple\":u=l;default:l!==r&&Q(t,e,i,l,n,r)}e=s,a=u,n=p,c!=null?Sn(t,!!a,c,!1):!!n!=!!a&&(e!=null?Sn(t,!!a,e,!0):Sn(t,!!a,a?[]:\"\",!1));return;case\"textarea\":p=c=null;for(s in a)if(i=a[s],a.hasOwnProperty(s)&&i!=null&&!n.hasOwnProperty(s))switch(s){case\"value\":break;case\"children\":break;default:Q(t,e,s,null,n,i)}for(u in n)if(i=n[u],l=a[u],n.hasOwnProperty(u)&&(i!=null||l!=null))switch(u){case\"value\":c=i;break;case\"defaultValue\":p=i;break;case\"children\":break;case\"dangerouslySetInnerHTML\":if(i!=null)throw Error(T(91));break;default:i!==l&&Q(t,e,u,i,n,l)}Ad(t,c,p);return;case\"option\":for(var b in a)c=a[b],a.hasOwnProperty(b)&&c!=null&&!n.hasOwnProperty(b)&&(b===\"selected\"?t.selected=!1:Q(t,e,b,null,n,c));for(r in n)c=n[r],p=a[r],n.hasOwnProperty(r)&&c!==p&&(c!=null||p!=null)&&(r===\"selected\"?t.selected=c&&typeof c!=\"function\"&&typeof c!=\"symbol\":Q(t,e,r,c,n,p));return;case\"img\":case\"link\":case\"area\":case\"base\":case\"br\":case\"col\":case\"embed\":case\"hr\":case\"keygen\":case\"meta\":case\"param\":case\"source\":case\"track\":case\"wbr\":case\"menuitem\":for(var g in a)c=a[g],a.hasOwnProperty(g)&&c!=null&&!n.hasOwnProperty(g)&&Q(t,e,g,null,n,c);for(o in n)if(c=n[o],p=a[o],n.hasOwnProperty(o)&&c!==p&&(c!=null||p!=null))switch(o){case\"children\":case\"dangerouslySetInnerHTML\":if(c!=null)throw Error(T(137,e));break;default:Q(t,e,o,c,n,p)}return;default:if(eo(e)){for(var E in a)c=a[E],a.hasOwnProperty(E)&&c!==void 0&&!n.hasOwnProperty(E)&&Lr(t,e,E,void 0,n,c);for(d in n)c=n[d],p=a[d],!n.hasOwnProperty(d)||c===p||c===void 0&&p===void 0||Lr(t,e,d,c,n,p);return}}for(var y in a)c=a[y],a.hasOwnProperty(y)&&c!=null&&!n.hasOwnProperty(y)&&Q(t,e,y,null,n,c);for(h in n)c=n[h],p=a[h],!n.hasOwnProperty(h)||c===p||c==null&&p==null||Q(t,e,h,c,n,p)}function Yf(t){switch(t){case\"css\":case\"script\":case\"font\":case\"img\":case\"image\":case\"input\":case\"link\":return!0;default:return!1}}function uv(){if(typeof performance.getEntriesByType==\"function\"){for(var t=0,e=0,a=performance.getEntriesByType(\"resource\"),n=0;n<a.length;n++){var i=a[n],l=i.transferSize,u=i.initiatorType,s=i.duration;if(l&&s&&Yf(u)){for(u=0,s=i.responseEnd,n+=1;n<a.length;n++){var r=a[n],o=r.startTime;if(o>s)break;var d=r.transferSize,h=r.initiatorType;d&&Yf(h)&&(r=r.responseEnd,u+=d*(r<s?1:(s-o)/(r-o)))}if(--n,e+=8*(l+u)/(i.duration/1e3),t++,10<t)break}}if(0<t)return e/t/1e6}return navigator.connection&&(t=navigator.connection.downlink,typeof t==\"number\")?t:5}var Gr=null,Yr=null;function ru(t){return t.nodeType===9?t:t.ownerDocument}function Vf(t){switch(t){case\"http://www.w3.org/2000/svg\":return 1;case\"http://www.w3.org/1998/Math/MathML\":return 2;default:return 0}}function Rm(t,e){if(t===0)switch(e){case\"svg\":return 1;case\"math\":return 2;default:return 0}return t===1&&e===\"foreignObject\"?0:t}function Vr(t,e){return t===\"textarea\"||t===\"noscript\"||typeof e.children==\"string\"||typeof e.children==\"number\"||typeof e.children==\"bigint\"||typeof e.dangerouslySetInnerHTML==\"object\"&&e.dangerouslySetInnerHTML!==null&&e.dangerouslySetInnerHTML.__html!=null}var Ws=null;function sv(){var t=window.event;return t&&t.type===\"popstate\"?t===Ws?!1:(Ws=t,!0):(Ws=null,!1)}var Om=typeof setTimeout==\"function\"?setTimeout:void 0,rv=typeof clearTimeout==\"function\"?clearTimeout:void 0,jf=typeof Promise==\"function\"?Promise:void 0,ov=typeof queueMicrotask==\"function\"?queueMicrotask:typeof jf<\"u\"?function(t){return jf.resolve(null).then(t).catch(cv)}:Om;function cv(t){setTimeout(function(){throw t})}function Ta(t){return t===\"head\"}function Qf(t,e){var a=e,n=0;do{var i=a.nextSibling;if(t.removeChild(a),i&&i.nodeType===8)if(a=i.data,a===\"/$\"||a===\"/&\"){if(n===0){t.removeChild(i),Nn(e);return}n--}else if(a===\"$\"||a===\"$?\"||a===\"$~\"||a===\"$!\"||a===\"&\")n++;else if(a===\"html\")Ei(t.ownerDocument.documentElement);else if(a===\"head\"){a=t.ownerDocument.head,Ei(a);for(var l=a.firstChild;l;){var u=l.nextSibling,s=l.nodeName;l[Yi]||s===\"SCRIPT\"||s===\"STYLE\"||s===\"LINK\"&&l.rel.toLowerCase()===\"stylesheet\"||a.removeChild(l),l=u}}else a===\"body\"&&Ei(t.ownerDocument.body);a=i}while(a);Nn(e)}function Xf(t,e){var a=t;t=0;do{var n=a.nextSibling;if(a.nodeType===1?e?(a._stashedDisplay=a.style.display,a.style.display=\"none\"):(a.style.display=a._stashedDisplay||\"\",a.getAttribute(\"style\")===\"\"&&a.removeAttribute(\"style\")):a.nodeType===3&&(e?(a._stashedText=a.nodeValue,a.nodeValue=\"\"):a.nodeValue=a._stashedText||\"\"),n&&n.nodeType===8)if(a=n.data,a===\"/$\"){if(t===0)break;t--}else a!==\"$\"&&a!==\"$?\"&&a!==\"$~\"&&a!==\"$!\"||t++;a=n}while(a)}function jr(t){var e=t.firstChild;for(e&&e.nodeType===10&&(e=e.nextSibling);e;){var a=e;switch(e=e.nextSibling,a.nodeName){case\"HTML\":case\"HEAD\":case\"BODY\":jr(a),to(a);continue;case\"SCRIPT\":case\"STYLE\":continue;case\"LINK\":if(a.rel.toLowerCase()===\"stylesheet\")continue}t.removeChild(a)}}function fv(t,e,a,n){for(;t.nodeType===1;){var i=a;if(t.nodeName.toLowerCase()!==e.toLowerCase()){if(!n&&(t.nodeName!==\"INPUT\"||t.type!==\"hidden\"))break}else if(n){if(!t[Yi])switch(e){case\"meta\":if(!t.hasAttribute(\"itemprop\"))break;return t;case\"link\":if(l=t.getAttribute(\"rel\"),l===\"stylesheet\"&&t.hasAttribute(\"data-precedence\"))break;if(l!==i.rel||t.getAttribute(\"href\")!==(i.href==null||i.href===\"\"?null:i.href)||t.getAttribute(\"crossorigin\")!==(i.crossOrigin==null?null:i.crossOrigin)||t.getAttribute(\"title\")!==(i.title==null?null:i.title))break;return t;case\"style\":if(t.hasAttribute(\"data-precedence\"))break;return t;case\"script\":if(l=t.getAttribute(\"src\"),(l!==(i.src==null?null:i.src)||t.getAttribute(\"type\")!==(i.type==null?null:i.type)||t.getAttribute(\"crossorigin\")!==(i.crossOrigin==null?null:i.crossOrigin))&&l&&t.hasAttribute(\"async\")&&!t.hasAttribute(\"itemprop\"))break;return t;default:return t}}else if(e===\"input\"&&t.type===\"hidden\"){var l=i.name==null?null:\"\"+i.name;if(i.type===\"hidden\"&&t.getAttribute(\"name\")===l)return t}else return t;if(t=ce(t.nextSibling),t===null)break}return null}function dv(t,e,a){if(e===\"\")return null;for(;t.nodeType!==3;)if((t.nodeType!==1||t.nodeName!==\"INPUT\"||t.type!==\"hidden\")&&!a||(t=ce(t.nextSibling),t===null))return null;return t}function Um(t,e){for(;t.nodeType!==8;)if((t.nodeType!==1||t.nodeName!==\"INPUT\"||t.type!==\"hidden\")&&!e||(t=ce(t.nextSibling),t===null))return null;return t}function Qr(t){return t.data===\"$?\"||t.data===\"$~\"}function Xr(t){return t.data===\"$!\"||t.data===\"$?\"&&t.ownerDocument.readyState!==\"loading\"}function hv(t,e){var a=t.ownerDocument;if(t.data===\"$~\")t._reactRetry=e;else if(t.data!==\"$?\"||a.readyState!==\"loading\")e();else{var n=function(){e(),a.removeEventListener(\"DOMContentLoaded\",n)};a.addEventListener(\"DOMContentLoaded\",n),t._reactRetry=n}}function ce(t){for(;t!=null;t=t.nextSibling){var e=t.nodeType;if(e===1||e===3)break;if(e===8){if(e=t.data,e===\"$\"||e===\"$!\"||e===\"$?\"||e===\"$~\"||e===\"&\"||e===\"F!\"||e===\"F\")break;if(e===\"/$\"||e===\"/&\")return null}}return t}var Zr=null;function Zf(t){t=t.nextSibling;for(var e=0;t;){if(t.nodeType===8){var a=t.data;if(a===\"/$\"||a===\"/&\"){if(e===0)return ce(t.nextSibling);e--}else a!==\"$\"&&a!==\"$!\"&&a!==\"$?\"&&a!==\"$~\"&&a!==\"&\"||e++}t=t.nextSibling}return null}function Kf(t){t=t.previousSibling;for(var e=0;t;){if(t.nodeType===8){var a=t.data;if(a===\"$\"||a===\"$!\"||a===\"$?\"||a===\"$~\"||a===\"&\"){if(e===0)return t;e--}else a!==\"/$\"&&a!==\"/&\"||e++}t=t.previousSibling}return null}function _m(t,e,a){switch(e=ru(a),t){case\"html\":if(t=e.documentElement,!t)throw Error(T(452));return t;case\"head\":if(t=e.head,!t)throw Error(T(453));return t;case\"body\":if(t=e.body,!t)throw Error(T(454));return t;default:throw Error(T(451))}}function Ei(t){for(var e=t.attributes;e.length;)t.removeAttributeNode(e[0]);to(t)}var fe=new Map,Jf=new Set;function ou(t){return typeof t.getRootNode==\"function\"?t.getRootNode():t.nodeType===9?t:t.ownerDocument}var Ze=Y.d;Y.d={f:mv,r:pv,D:yv,C:vv,L:gv,m:bv,X:Tv,S:Sv,M:Ev};function mv(){var t=Ze.f(),e=xu();return t||e}function pv(t){var e=qn(t);e!==null&&e.tag===5&&e.type===\"form\"?wh(e):Ze.r(t)}var Vn=typeof document>\"u\"?null:document;function Bm(t,e,a){var n=Vn;if(n&&typeof e==\"string\"&&e){var i=ue(e);i='link[rel=\"'+t+'\"][href=\"'+i+'\"]',typeof a==\"string\"&&(i+='[crossorigin=\"'+a+'\"]'),Jf.has(i)||(Jf.add(i),t={rel:t,crossOrigin:a,href:e},n.querySelector(i)===null&&(e=n.createElement(\"link\"),wt(e,\"link\",t),bt(e),n.head.appendChild(e)))}}function yv(t){Ze.D(t),Bm(\"dns-prefetch\",t,null)}function vv(t,e){Ze.C(t,e),Bm(\"preconnect\",t,e)}function gv(t,e,a){Ze.L(t,e,a);var n=Vn;if(n&&t&&e){var i='link[rel=\"preload\"][as=\"'+ue(e)+'\"]';e===\"image\"&&a&&a.imageSrcSet?(i+='[imagesrcset=\"'+ue(a.imageSrcSet)+'\"]',typeof a.imageSizes==\"string\"&&(i+='[imagesizes=\"'+ue(a.imageSizes)+'\"]')):i+='[href=\"'+ue(t)+'\"]';var l=i;switch(e){case\"style\":l=Bn(t);break;case\"script\":l=jn(t)}fe.has(l)||(t=tt({rel:\"preload\",href:e===\"image\"&&a&&a.imageSrcSet?void 0:t,as:e},a),fe.set(l,t),n.querySelector(i)!==null||e===\"style\"&&n.querySelector(Ki(l))||e===\"script\"&&n.querySelector(Ji(l))||(e=n.createElement(\"link\"),wt(e,\"link\",t),bt(e),n.head.appendChild(e)))}}function bv(t,e){Ze.m(t,e);var a=Vn;if(a&&t){var n=e&&typeof e.as==\"string\"?e.as:\"script\",i='link[rel=\"modulepreload\"][as=\"'+ue(n)+'\"][href=\"'+ue(t)+'\"]',l=i;switch(n){case\"audioworklet\":case\"paintworklet\":case\"serviceworker\":case\"sharedworker\":case\"worker\":case\"script\":l=jn(t)}if(!fe.has(l)&&(t=tt({rel:\"modulepreload\",href:t},e),fe.set(l,t),a.querySelector(i)===null)){switch(n){case\"audioworklet\":case\"paintworklet\":case\"serviceworker\":case\"sharedworker\":case\"worker\":case\"script\":if(a.querySelector(Ji(l)))return}n=a.createElement(\"link\"),wt(n,\"link\",t),bt(n),a.head.appendChild(n)}}}function Sv(t,e,a){Ze.S(t,e,a);var n=Vn;if(n&&t){var i=bn(n).hoistableStyles,l=Bn(t);e=e||\"default\";var u=i.get(l);if(!u){var s={loading:0,preload:null};if(u=n.querySelector(Ki(l)))s.loading=5;else{t=tt({rel:\"stylesheet\",href:t,\"data-precedence\":e},a),(a=fe.get(l))&&Go(t,a);var r=u=n.createElement(\"link\");bt(r),wt(r,\"link\",t),r._p=new Promise(function(o,d){r.onload=o,r.onerror=d}),r.addEventListener(\"load\",function(){s.loading|=1}),r.addEventListener(\"error\",function(){s.loading|=2}),s.loading|=4,Bl(u,e,n)}u={type:\"stylesheet\",instance:u,count:1,state:s},i.set(l,u)}}}function Tv(t,e){Ze.X(t,e);var a=Vn;if(a&&t){var n=bn(a).hoistableScripts,i=jn(t),l=n.get(i);l||(l=a.querySelector(Ji(i)),l||(t=tt({src:t,async:!0},e),(e=fe.get(i))&&Yo(t,e),l=a.createElement(\"script\"),bt(l),wt(l,\"link\",t),a.head.appendChild(l)),l={type:\"script\",instance:l,count:1,state:null},n.set(i,l))}}function Ev(t,e){Ze.M(t,e);var a=Vn;if(a&&t){var n=bn(a).hoistableScripts,i=jn(t),l=n.get(i);l||(l=a.querySelector(Ji(i)),l||(t=tt({src:t,async:!0,type:\"module\"},e),(e=fe.get(i))&&Yo(t,e),l=a.createElement(\"script\"),bt(l),wt(l,\"link\",t),a.head.appendChild(l)),l={type:\"script\",instance:l,count:1,state:null},n.set(i,l))}}function Ff(t,e,a,n){var i=(i=sa.current)?ou(i):null;if(!i)throw Error(T(446));switch(t){case\"meta\":case\"title\":return null;case\"style\":return typeof a.precedence==\"string\"&&typeof a.href==\"string\"?(e=Bn(a.href),a=bn(i).hoistableStyles,n=a.get(e),n||(n={type:\"style\",instance:null,count:0,state:null},a.set(e,n)),n):{type:\"void\",instance:null,count:0,state:null};case\"link\":if(a.rel===\"stylesheet\"&&typeof a.href==\"string\"&&typeof a.precedence==\"string\"){t=Bn(a.href);var l=bn(i).hoistableStyles,u=l.get(t);if(u||(i=i.ownerDocument||i,u={type:\"stylesheet\",instance:null,count:0,state:{loading:0,preload:null}},l.set(t,u),(l=i.querySelector(Ki(t)))&&!l._p&&(u.instance=l,u.state.loading=5),fe.has(t)||(a={rel:\"preload\",as:\"style\",href:a.href,crossOrigin:a.crossOrigin,integrity:a.integrity,media:a.media,hrefLang:a.hrefLang,referrerPolicy:a.referrerPolicy},fe.set(t,a),l||Mv(i,t,a,u.state))),e&&n===null)throw Error(T(528,\"\"));return u}if(e&&n!==null)throw Error(T(529,\"\"));return null;case\"script\":return e=a.async,a=a.src,typeof a==\"string\"&&e&&typeof e!=\"function\"&&typeof e!=\"symbol\"?(e=jn(a),a=bn(i).hoistableScripts,n=a.get(e),n||(n={type:\"script\",instance:null,count:0,state:null},a.set(e,n)),n):{type:\"void\",instance:null,count:0,state:null};default:throw Error(T(444,t))}}function Bn(t){return'href=\"'+ue(t)+'\"'}function Ki(t){return'link[rel=\"stylesheet\"]['+t+\"]\"}function Nm(t){return tt({},t,{\"data-precedence\":t.precedence,precedence:null})}function Mv(t,e,a,n){t.querySelector('link[rel=\"preload\"][as=\"style\"]['+e+\"]\")?n.loading=1:(e=t.createElement(\"link\"),n.preload=e,e.addEventListener(\"load\",function(){return n.loading|=1}),e.addEventListener(\"error\",function(){return n.loading|=2}),wt(e,\"link\",a),bt(e),t.head.appendChild(e))}function jn(t){return'[src=\"'+ue(t)+'\"]'}function Ji(t){return\"script[async]\"+t}function Pf(t,e,a){if(e.count++,e.instance===null)switch(e.type){case\"style\":var n=t.querySelector('style[data-href~=\"'+ue(a.href)+'\"]');if(n)return e.instance=n,bt(n),n;var i=tt({},a,{\"data-href\":a.href,\"data-precedence\":a.precedence,href:null,precedence:null});return n=(t.ownerDocument||t).createElement(\"style\"),bt(n),wt(n,\"style\",i),Bl(n,a.precedence,t),e.instance=n;case\"stylesheet\":i=Bn(a.href);var l=t.querySelector(Ki(i));if(l)return e.state.loading|=4,e.instance=l,bt(l),l;n=Nm(a),(i=fe.get(i))&&Go(n,i),l=(t.ownerDocument||t).createElement(\"link\"),bt(l);var u=l;return u._p=new Promise(function(s,r){u.onload=s,u.onerror=r}),wt(l,\"link\",n),e.state.loading|=4,Bl(l,a.precedence,t),e.instance=l;case\"script\":return l=jn(a.src),(i=t.querySelector(Ji(l)))?(e.instance=i,bt(i),i):(n=a,(i=fe.get(l))&&(n=tt({},a),Yo(n,i)),t=t.ownerDocument||t,i=t.createElement(\"script\"),bt(i),wt(i,\"link\",n),t.head.appendChild(i),e.instance=i);case\"void\":return null;default:throw Error(T(443,e.type))}else e.type===\"stylesheet\"&&(e.state.loading&4)===0&&(n=e.instance,e.state.loading|=4,Bl(n,a.precedence,t));return e.instance}function Bl(t,e,a){for(var n=a.querySelectorAll('link[rel=\"stylesheet\"][data-precedence],style[data-precedence]'),i=n.length?n[n.length-1]:null,l=i,u=0;u<n.length;u++){var s=n[u];if(s.dataset.precedence===e)l=s;else if(l!==i)break}l?l.parentNode.insertBefore(t,l.nextSibling):(e=a.nodeType===9?a.head:a,e.insertBefore(t,e.firstChild))}function Go(t,e){t.crossOrigin==null&&(t.crossOrigin=e.crossOrigin),t.referrerPolicy==null&&(t.referrerPolicy=e.referrerPolicy),t.title==null&&(t.title=e.title)}function Yo(t,e){t.crossOrigin==null&&(t.crossOrigin=e.crossOrigin),t.referrerPolicy==null&&(t.referrerPolicy=e.referrerPolicy),t.integrity==null&&(t.integrity=e.integrity)}var Nl=null;function $f(t,e,a){if(Nl===null){var n=new Map,i=Nl=new Map;i.set(a,n)}else i=Nl,n=i.get(a),n||(n=new Map,i.set(a,n));if(n.has(t))return n;for(n.set(t,null),a=a.getElementsByTagName(t),i=0;i<a.length;i++){var l=a[i];if(!(l[Yi]||l[kt]||t===\"link\"&&l.getAttribute(\"rel\")===\"stylesheet\")&&l.namespaceURI!==\"http://www.w3.org/2000/svg\"){var u=l.getAttribute(e)||\"\";u=t+u;var s=n.get(u);s?s.push(l):n.set(u,[l])}}return n}function Wf(t,e,a){t=t.ownerDocument||t,t.head.insertBefore(a,e===\"title\"?t.querySelector(\"head > title\"):null)}function kv(t,e,a){if(a===1||e.itemProp!=null)return!1;switch(t){case\"meta\":case\"title\":return!0;case\"style\":if(typeof e.precedence!=\"string\"||typeof e.href!=\"string\"||e.href===\"\")break;return!0;case\"link\":if(typeof e.rel!=\"string\"||typeof e.href!=\"string\"||e.href===\"\"||e.onLoad||e.onError)break;return e.rel===\"stylesheet\"?(t=e.disabled,typeof e.precedence==\"string\"&&t==null):!0;case\"script\":if(e.async&&typeof e.async!=\"function\"&&typeof e.async!=\"symbol\"&&!e.onLoad&&!e.onError&&e.src&&typeof e.src==\"string\")return!0}return!1}function Hm(t){return!(t.type===\"stylesheet\"&&(t.state.loading&3)===0)}function Av(t,e,a,n){if(a.type===\"stylesheet\"&&(typeof n.media!=\"string\"||matchMedia(n.media).matches!==!1)&&(a.state.loading&4)===0){if(a.instance===null){var i=Bn(n.href),l=e.querySelector(Ki(i));if(l){e=l._p,e!==null&&typeof e==\"object\"&&typeof e.then==\"function\"&&(t.count++,t=cu.bind(t),e.then(t,t)),a.state.loading|=4,a.instance=l,bt(l);return}l=e.ownerDocument||e,n=Nm(n),(i=fe.get(i))&&Go(n,i),l=l.createElement(\"link\"),bt(l);var u=l;u._p=new Promise(function(s,r){u.onload=s,u.onerror=r}),wt(l,\"link\",n),a.instance=l}t.stylesheets===null&&(t.stylesheets=new Map),t.stylesheets.set(a,e),(e=a.state.preload)&&(a.state.loading&3)===0&&(t.count++,a=cu.bind(t),e.addEventListener(\"load\",a),e.addEventListener(\"error\",a))}}var Is=0;function xv(t,e){return t.stylesheets&&t.count===0&&Hl(t,t.stylesheets),0<t.count||0<t.imgCount?function(a){var n=setTimeout(function(){if(t.stylesheets&&Hl(t,t.stylesheets),t.unsuspend){var l=t.unsuspend;t.unsuspend=null,l()}},6e4+e);0<t.imgBytes&&Is===0&&(Is=62500*uv());var i=setTimeout(function(){if(t.waitingForImages=!1,t.count===0&&(t.stylesheets&&Hl(t,t.stylesheets),t.unsuspend)){var l=t.unsuspend;t.unsuspend=null,l()}},(t.imgBytes>Is?50:800)+e);return t.unsuspend=a,function(){t.unsuspend=null,clearTimeout(n),clearTimeout(i)}}:null}function cu(){if(this.count--,this.count===0&&(this.imgCount===0||!this.waitingForImages)){if(this.stylesheets)Hl(this,this.stylesheets);else if(this.unsuspend){var t=this.unsuspend;this.unsuspend=null,t()}}}var fu=null;function Hl(t,e){t.stylesheets=null,t.unsuspend!==null&&(t.count++,fu=new Map,e.forEach(wv,t),fu=null,cu.call(t))}function wv(t,e){if(!(e.state.loading&4)){var a=fu.get(t);if(a)var n=a.get(null);else{a=new Map,fu.set(t,a);for(var i=t.querySelectorAll(\"link[data-precedence],style[data-precedence]\"),l=0;l<i.length;l++){var u=i[l];(u.nodeName===\"LINK\"||u.getAttribute(\"media\")!==\"not all\")&&(a.set(u.dataset.precedence,u),n=u)}n&&a.set(null,n)}i=e.instance,u=i.getAttribute(\"data-precedence\"),l=a.get(u)||n,l===n&&a.set(null,i),a.set(u,i),this.count++,n=cu.bind(this),i.addEventListener(\"load\",n),i.addEventListener(\"error\",n),l?l.parentNode.insertBefore(i,l.nextSibling):(t=t.nodeType===9?t.head:t,t.insertBefore(i,t.firstChild)),e.state.loading|=4}}var _i={$$typeof:Be,Provider:null,Consumer:null,_currentValue:_a,_currentValue2:_a,_threadCount:0};function zv(t,e,a,n,i,l,u,s,r){this.tag=1,this.containerInfo=t,this.pingCache=this.current=this.pendingChildren=null,this.timeoutHandle=-1,this.callbackNode=this.next=this.pendingContext=this.context=this.cancelPendingCommit=null,this.callbackPriority=0,this.expirationTimes=As(-1),this.entangledLanes=this.shellSuspendCounter=this.errorRecoveryDisabledLanes=this.expiredLanes=this.warmLanes=this.pingedLanes=this.suspendedLanes=this.pendingLanes=0,this.entanglements=As(0),this.hiddenUpdates=As(null),this.identifierPrefix=n,this.onUncaughtError=i,this.onCaughtError=l,this.onRecoverableError=u,this.pooledCache=null,this.pooledCacheLanes=0,this.formState=r,this.incompleteTransitions=new Map}function qm(t,e,a,n,i,l,u,s,r,o,d,h){return t=new zv(t,e,a,u,r,o,d,h,s),e=1,l===!0&&(e|=24),l=Xt(3,null,null,e),t.current=l,l.stateNode=t,e=ho(),e.refCount++,t.pooledCache=e,e.refCount++,l.memoizedState={element:n,isDehydrated:a,cache:e},yo(l),t}function Lm(t){return t?(t=pn,t):pn}function Gm(t,e,a,n,i,l){i=Lm(i),n.context===null?n.context=i:n.pendingContext=i,n=oa(e),n.payload={element:a},l=l===void 0?null:l,l!==null&&(n.callback=l),a=ca(t,n,e),a!==null&&(Gt(a,t,e),mi(a,t,e))}function If(t,e){if(t=t.memoizedState,t!==null&&t.dehydrated!==null){var a=t.retryLane;t.retryLane=a!==0&&a<e?a:e}}function Vo(t,e){If(t,e),(t=t.alternate)&&If(t,e)}function Ym(t){if(t.tag===13||t.tag===31){var e=Ka(t,67108864);e!==null&&Gt(e,t,67108864),Vo(t,67108864)}}function td(t){if(t.tag===13||t.tag===31){var e=Pt();e=Wr(e);var a=Ka(t,e);a!==null&&Gt(a,t,e),Vo(t,e)}}var du=!0;function Cv(t,e,a,n){var i=D.T;D.T=null;var l=Y.p;try{Y.p=2,jo(t,e,a,n)}finally{Y.p=l,D.T=i}}function Dv(t,e,a,n){var i=D.T;D.T=null;var l=Y.p;try{Y.p=8,jo(t,e,a,n)}finally{Y.p=l,D.T=i}}function jo(t,e,a,n){if(du){var i=Kr(n);if(i===null)$s(t,e,n,hu,a),ed(t,n);else if(Ov(i,t,e,a,n))n.stopPropagation();else if(ed(t,n),e&4&&-1<Rv.indexOf(t)){for(;i!==null;){var l=qn(i);if(l!==null)switch(l.tag){case 3:if(l=l.stateNode,l.current.memoizedState.isDehydrated){var u=Ra(l.pendingLanes);if(u!==0){var s=l;for(s.pendingLanes|=2,s.entangledLanes|=2;u;){var r=1<<31-Ft(u);s.entanglements[1]|=r,u&=~r}ke(l),(G&6)===0&&(au=Kt()+500,Zi(0,!1))}}break;case 31:case 13:s=Ka(l,2),s!==null&&Gt(s,l,2),xu(),Vo(l,2)}if(l=Kr(n),l===null&&$s(t,e,n,hu,a),l===i)break;i=l}i!==null&&n.stopPropagation()}else $s(t,e,n,null,a)}}function Kr(t){return t=ao(t),Qo(t)}var hu=null;function Qo(t){if(hu=null,t=on(t),t!==null){var e=Hi(t);if(e===null)t=null;else{var a=e.tag;if(a===13){if(t=sd(e),t!==null)return t;t=null}else if(a===31){if(t=rd(e),t!==null)return t;t=null}else if(a===3){if(e.stateNode.current.memoizedState.isDehydrated)return e.tag===3?e.stateNode.containerInfo:null;t=null}else e!==t&&(t=null)}}return hu=t,null}function Vm(t){switch(t){case\"beforetoggle\":case\"cancel\":case\"click\":case\"close\":case\"contextmenu\":case\"copy\":case\"cut\":case\"auxclick\":case\"dblclick\":case\"dragend\":case\"dragstart\":case\"drop\":case\"focusin\":case\"focusout\":case\"input\":case\"invalid\":case\"keydown\":case\"keypress\":case\"keyup\":case\"mousedown\":case\"mouseup\":case\"paste\":case\"pause\":case\"play\":case\"pointercancel\":case\"pointerdown\":case\"pointerup\":case\"ratechange\":case\"reset\":case\"resize\":case\"seeked\":case\"submit\":case\"toggle\":case\"touchcancel\":case\"touchend\":case\"touchstart\":case\"volumechange\":case\"change\":case\"selectionchange\":case\"textInput\":case\"compositionstart\":case\"compositionend\":case\"compositionupdate\":case\"beforeblur\":case\"afterblur\":case\"beforeinput\":case\"blur\":case\"fullscreenchange\":case\"focus\":case\"hashchange\":case\"popstate\":case\"select\":case\"selectstart\":return 2;case\"drag\":case\"dragenter\":case\"dragexit\":case\"dragleave\":case\"dragover\":case\"mousemove\":case\"mouseout\":case\"mouseover\":case\"pointermove\":case\"pointerout\":case\"pointerover\":case\"scroll\":case\"touchmove\":case\"wheel\":case\"mouseenter\":case\"mouseleave\":case\"pointerenter\":case\"pointerleave\":return 8;case\"message\":switch(g0()){case dd:return 2;case hd:return 8;case Vl:case b0:return 32;case md:return 268435456;default:return 32}default:return 32}}var Jr=!1,ha=null,ma=null,pa=null,Bi=new Map,Ni=new Map,ea=[],Rv=\"mousedown mouseup touchcancel touchend touchstart auxclick dblclick pointercancel pointerdown pointerup dragend dragstart drop compositionend compositionstart keydown keypress keyup input textInput copy cut paste click change contextmenu reset\".split(\" \");function ed(t,e){switch(t){case\"focusin\":case\"focusout\":ha=null;break;case\"dragenter\":case\"dragleave\":ma=null;break;case\"mouseover\":case\"mouseout\":pa=null;break;case\"pointerover\":case\"pointerout\":Bi.delete(e.pointerId);break;case\"gotpointercapture\":case\"lostpointercapture\":Ni.delete(e.pointerId)}}function ni(t,e,a,n,i,l){return t===null||t.nativeEvent!==l?(t={blockedOn:e,domEventName:a,eventSystemFlags:n,nativeEvent:l,targetContainers:[i]},e!==null&&(e=qn(e),e!==null&&Ym(e)),t):(t.eventSystemFlags|=n,e=t.targetContainers,i!==null&&e.indexOf(i)===-1&&e.push(i),t)}function Ov(t,e,a,n,i){switch(e){case\"focusin\":return ha=ni(ha,t,e,a,n,i),!0;case\"dragenter\":return ma=ni(ma,t,e,a,n,i),!0;case\"mouseover\":return pa=ni(pa,t,e,a,n,i),!0;case\"pointerover\":var l=i.pointerId;return Bi.set(l,ni(Bi.get(l)||null,t,e,a,n,i)),!0;case\"gotpointercapture\":return l=i.pointerId,Ni.set(l,ni(Ni.get(l)||null,t,e,a,n,i)),!0}return!1}function jm(t){var e=on(t.target);if(e!==null){var a=Hi(e);if(a!==null){if(e=a.tag,e===13){if(e=sd(a),e!==null){t.blockedOn=e,Hc(t.priority,function(){td(a)});return}}else if(e===31){if(e=rd(a),e!==null){t.blockedOn=e,Hc(t.priority,function(){td(a)});return}}else if(e===3&&a.stateNode.current.memoizedState.isDehydrated){t.blockedOn=a.tag===3?a.stateNode.containerInfo:null;return}}}t.blockedOn=null}function ql(t){if(t.blockedOn!==null)return!1;for(var e=t.targetContainers;0<e.length;){var a=Kr(t.nativeEvent);if(a===null){a=t.nativeEvent;var n=new a.constructor(a.type,a);dr=n,a.target.dispatchEvent(n),dr=null}else return e=qn(a),e!==null&&Ym(e),t.blockedOn=a,!1;e.shift()}return!0}function ad(t,e,a){ql(t)&&a.delete(e)}function Uv(){Jr=!1,ha!==null&&ql(ha)&&(ha=null),ma!==null&&ql(ma)&&(ma=null),pa!==null&&ql(pa)&&(pa=null),Bi.forEach(ad),Ni.forEach(ad)}function El(t,e){t.blockedOn===e&&(t.blockedOn=null,Jr||(Jr=!0,vt.unstable_scheduleCallback(vt.unstable_NormalPriority,Uv)))}var Ml=null;function nd(t){Ml!==t&&(Ml=t,vt.unstable_scheduleCallback(vt.unstable_NormalPriority,function(){Ml===t&&(Ml=null);for(var e=0;e<t.length;e+=3){var a=t[e],n=t[e+1],i=t[e+2];if(typeof n!=\"function\"){if(Qo(n||a)===null)continue;break}var l=qn(a);l!==null&&(t.splice(e,3),e-=3,zr(l,{pending:!0,data:i,method:a.method,action:n},n,i))}}))}function Nn(t){function e(r){return El(r,t)}ha!==null&&El(ha,t),ma!==null&&El(ma,t),pa!==null&&El(pa,t),Bi.forEach(e),Ni.forEach(e);for(var a=0;a<ea.length;a++){var n=ea[a];n.blockedOn===t&&(n.blockedOn=null)}for(;0<ea.length&&(a=ea[0],a.blockedOn===null);)jm(a),a.blockedOn===null&&ea.shift();if(a=(t.ownerDocument||t).$$reactFormReplay,a!=null)for(n=0;n<a.length;n+=3){var i=a[n],l=a[n+1],u=i[Yt]||null;if(typeof l==\"function\")u||nd(a);else if(u){var s=null;if(l&&l.hasAttribute(\"formAction\")){if(i=l,u=l[Yt]||null)s=u.formAction;else if(Qo(i)!==null)continue}else s=u.action;typeof s==\"function\"?a[n+1]=s:(a.splice(n,3),n-=3),nd(a)}}}function Qm(){function t(l){l.canIntercept&&l.info===\"react-transition\"&&l.intercept({handler:function(){return new Promise(function(u){return i=u})},focusReset:\"manual\",scroll:\"manual\"})}function e(){i!==null&&(i(),i=null),n||setTimeout(a,20)}function a(){if(!n&&!navigation.transition){var l=navigation.currentEntry;l&&l.url!=null&&navigation.navigate(l.url,{state:l.getState(),info:\"react-transition\",history:\"replace\"})}}if(typeof navigation==\"object\"){var n=!1,i=null;return navigation.addEventListener(\"navigate\",t),navigation.addEventListener(\"navigatesuccess\",e),navigation.addEventListener(\"navigateerror\",e),setTimeout(a,100),function(){n=!0,navigation.removeEventListener(\"navigate\",t),navigation.removeEventListener(\"navigatesuccess\",e),navigation.removeEventListener(\"navigateerror\",e),i!==null&&(i(),i=null)}}}function Xo(t){this._internalRoot=t}Cu.prototype.render=Xo.prototype.render=function(t){var e=this._internalRoot;if(e===null)throw Error(T(409));var a=e.current,n=Pt();Gm(a,n,t,e,null,null)};Cu.prototype.unmount=Xo.prototype.unmount=function(){var t=this._internalRoot;if(t!==null){this._internalRoot=null;var e=t.containerInfo;Gm(t.current,2,null,t,null,null),xu(),e[Hn]=null}};function Cu(t){this._internalRoot=t}Cu.prototype.unstable_scheduleHydration=function(t){if(t){var e=bd();t={blockedOn:null,target:t,priority:e};for(var a=0;a<ea.length&&e!==0&&e<ea[a].priority;a++);ea.splice(a,0,t),a===0&&jm(t)}};var id=ld.version;if(id!==\"19.2.6\")throw Error(T(527,id,\"19.2.6\"));Y.findDOMNode=function(t){var e=t._reactInternals;if(e===void 0)throw typeof t.render==\"function\"?Error(T(188)):(t=Object.keys(t).join(\",\"),Error(T(268,t)));return t=f0(e),t=t!==null?od(t):null,t=t===null?null:t.stateNode,t};var _v={bundleType:0,version:\"19.2.6\",rendererPackageName:\"react-dom\",currentDispatcherRef:D,reconcilerVersion:\"19.2.6\"};if(typeof __REACT_DEVTOOLS_GLOBAL_HOOK__<\"u\"&&(ii=__REACT_DEVTOOLS_GLOBAL_HOOK__,!ii.isDisabled&&ii.supportsFiber))try{qi=ii.inject(_v),Jt=ii}catch{}var ii;Du.createRoot=function(t,e){if(!ud(t))throw Error(T(299));var a=!1,n=\"\",i=Bh,l=Nh,u=Hh;return e!=null&&(e.unstable_strictMode===!0&&(a=!0),e.identifierPrefix!==void 0&&(n=e.identifierPrefix),e.onUncaughtError!==void 0&&(i=e.onUncaughtError),e.onCaughtError!==void 0&&(l=e.onCaughtError),e.onRecoverableError!==void 0&&(u=e.onRecoverableError)),e=qm(t,1,!1,null,null,a,n,null,i,l,u,Qm),t[Hn]=e.current,Lo(t),new Xo(e)};Du.hydrateRoot=function(t,e,a){if(!ud(t))throw Error(T(299));var n=!1,i=\"\",l=Bh,u=Nh,s=Hh,r=null;return a!=null&&(a.unstable_strictMode===!0&&(n=!0),a.identifierPrefix!==void 0&&(i=a.identifierPrefix),a.onUncaughtError!==void 0&&(l=a.onUncaughtError),a.onCaughtError!==void 0&&(u=a.onCaughtError),a.onRecoverableError!==void 0&&(s=a.onRecoverableError),a.formState!==void 0&&(r=a.formState)),e=qm(t,1,!0,e,a??null,n,i,r,l,u,s,Qm),e.context=Lm(null),a=e.current,n=Pt(),n=Wr(n),i=oa(n),i.callback=null,ca(a,i,n),a=n,e.current.lanes=a,Gi(e,a),ke(e),t[Hn]=e.current,Lo(t),new Cu(e)};Du.version=\"19.2.6\"});var Jm=ve((bg,Km)=>{\"use strict\";function Zm(){if(!(typeof __REACT_DEVTOOLS_GLOBAL_HOOK__>\"u\"||typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE!=\"function\"))try{__REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE(Zm)}catch(t){console.error(t)}}Zm(),Km.exports=Xm()});var Ep=ve(ns=>{\"use strict\";var tg=Symbol.for(\"react.transitional.element\"),eg=Symbol.for(\"react.fragment\");function Tp(t,e,a){var n=null;if(a!==void 0&&(n=\"\"+a),e.key!==void 0&&(n=\"\"+e.key),\"key\"in e){a={};for(var i in e)i!==\"key\"&&(a[i]=e[i])}else a=e;return e=a.ref,{$$typeof:tg,type:t,key:n,ref:e!==void 0?e:null,props:a}}ns.Fragment=eg;ns.jsx=Tp;ns.jsxs=Tp});var zt=ve((M1,Mp)=>{\"use strict\";Mp.exports=Ep()});var _p=ft(Jm(),1);var it=ft(tn(),1);var Fi=t=>t.toString(16).padStart(2,\"0\"),Ko=(t,e)=>(t[e]<<24|t[e+1]<<16|t[e+2]<<8|t[e+3])>>>0,Bv={66:\"Baseline\",77:\"Main\",88:\"Extended\",100:\"High\",110:\"High 10\",122:\"High 4:2:2\",244:\"High 4:4:4 Predictive\",44:\"CAVLC 4:4:4\"},Nv={1:\"Main\",2:\"Main 10\",3:\"Main Still Picture\",4:\"Range Extensions\",5:\"High Throughput\",9:\"Screen Content\"},Fm=[\"4:0:0\",\"4:2:0\",\"4:2:2\",\"4:4:4\"];function Pm(t){return t.length<11||String.fromCharCode(t[0],t[1],t[2],t[3])!==\"nclx\"?null:{primaries:t[4]<<8|t[5],transfer:t[6]<<8|t[7],matrix:t[8]<<8|t[9],fullRange:!!(t[10]&128)}}function Ru(t,e){if(t){if(t.transfer===16)return t.primaries===9?\"HDR10 / PQ (BT.2020)\":\"PQ\";if(t.transfer===18)return\"HLG\";if(t.primaries===9&&(e||8)>8)return\"BT.2020 \\u5BBD\\u8272\\u57DF\"}}function $m(t,e,a){let n=t[1],i=t[2],l=t[3],u=8,s=\"4:2:0\";if([100,110,122,244,44,83,86,118,128,138,139,134].includes(n))try{let r=5,o=t[r++]&31;for(let h=0;h<o;h++)r+=2+(t[r]<<8|t[r+1]);let d=t[r++];for(let h=0;h<d;h++)r+=2+(t[r]<<8|t[r+1]);r+3<t.length&&(s=Fm[t[r]&3]||s,u=(t[r+1]&7)+8)}catch{}return{fourcc:e,family:\"h264\",codec:`${e===\"avc3\"?\"avc3\":\"avc1\"}.${Fi(n)}${Fi(i)}${Fi(l)}`,profile:Bv[n]||String(n),level:(l/10).toFixed(1),bitDepth:u,chroma:s,hdr:Ru(a,u),description:t}}function Wm(t,e,a){let n=t[1]>>6&3,i=t[1]>>5&1,l=t[1]&31,u=Ko(t,2),s=0;for(let b=0;b<32;b++)s=(s<<1|u&1)>>>0,u>>>=1;let r=Array.from(t.subarray(6,12));for(;r.length>1&&r[r.length-1]===0;)r.pop();let o=t[12],d=Fm[t[16]&3]||\"4:2:0\",h=(t[17]&7)+8,c=e===\"hev1\"?\"hev1\":\"hvc1\",p=`${c}.${[\"\",\"A\",\"B\",\"C\"][n]}${l}.${s.toString(16).toUpperCase()}.${i?\"H\":\"L\"}${o}.${r.map(b=>b.toString(16).toUpperCase()).join(\".\")}`;return{fourcc:e,family:\"hevc\",codec:p,profile:Nv[l]||`profile ${l}`,level:(o/30).toFixed(1)+(i?\" High tier\":\"\"),bitDepth:h,chroma:d,hdr:Ru(a,h),sampleEntryNote:c===\"hvc1\"?\"hvc1\\uFF08\\u53C2\\u6570\\u96C6\\u5728 hvcC \\u4E2D\\uFF09\":\"hev1\\uFF08\\u53C2\\u6570\\u96C6\\u53EF\\u80FD\\u5728\\u7801\\u6D41\\u5185\\uFF09\",description:t}}function Im(t,e){let a=t[1]>>5,n=t[1]&31,i=t[2]>>7&1,l=t[2]>>6&1,u=t[2]>>5&1,s=t[2]>>4&1,r=t[2]>>3&1,o=t[2]>>2&1,d=a===2&&u?12:l?10:8,h=s?\"4:0:0\":r&&o?\"4:2:0\":r?\"4:2:2\":\"4:4:4\";return{fourcc:\"av01\",family:\"av1\",codec:`av01.${a}.${String(n).padStart(2,\"0\")}${i?\"H\":\"M\"}.${String(d).padStart(2,\"0\")}`,profile:[\"Main\",\"High\",\"Professional\"][a]||String(a),level:String(n),bitDepth:d,chroma:h,hdr:Ru(e,d),description:t}}function tp(t,e,a){let n=t[4],i=t[5],l=t[6]>>4,u=t[6]>>1&7,s=u===3?\"4:4:4\":u===2?\"4:2:2\":\"4:2:0\",r=String(n).padStart(2,\"0\"),o=String(i).padStart(2,\"0\"),d=String(l).padStart(2,\"0\");return{fourcc:e,family:e===\"vp08\"?\"vp8\":\"vp9\",codec:e===\"vp08\"?`vp08.${r}.${o}.${d}`:`vp09.${r}.${o}.${d}`,profile:`Profile ${n}`,level:o,bitDepth:l,chroma:s,hdr:Ru(a,l),description:void 0}}function Zo(t,e){let a=0;for(let n=0;n<4;n++){let i=t[e.i++];if(a=a<<7|i&127,!(i&128))break}return a}function ep(t){let e={i:4},a=0,n=0,i,l=0;try{if(t[e.i++]!==3)return null;Zo(t,e),e.i+=2;let u=t[e.i++];if(u&128&&(e.i+=2),u&64&&(e.i+=1+t[e.i]),u&32&&(e.i+=2),t[e.i++]!==4)return null;if(Zo(t,e),a=t[e.i],n=Ko(t,e.i+9),e.i+=13,t[e.i]===5){e.i++;let s=Zo(t,e);i=t.slice(e.i,e.i+s),l=i[0]>>3,l===31&&(l=32+((i[0]&7)<<3|i[1]>>5))}}catch{return null}return{objectType:a,avgBitrate:n,asc:i,aot:l}}function ap(t){if(!t)return{fourcc:\"mp4a\",family:\"aac\",codec:\"mp4a.40.2\",profile:\"AAC-LC\\uFF08\\u672A\\u80FD\\u89E3\\u6790 esds\\uFF0C\\u6309\\u9ED8\\u8BA4\\u63A8\\u65AD\\uFF09\"};if(t.objectType===64||t.objectType===102||t.objectType===103||t.objectType===104){let e={1:\"AAC Main\",2:\"AAC-LC\",3:\"AAC SSR\",4:\"AAC LTP\",5:\"HE-AAC (SBR)\",29:\"HE-AAC v2 (PS)\",42:\"xHE-AAC (USAC)\"};return{fourcc:\"mp4a\",family:\"aac\",codec:`mp4a.40.${t.aot||2}`,profile:e[t.aot]||`AOT ${t.aot}`,description:t.asc}}return t.objectType===107||t.objectType===105?{fourcc:\"mp4a\",family:\"mp3\",codec:\"mp3\",profile:\"MPEG-1/2 Layer III\"}:t.objectType===221?{fourcc:\"mp4a\",family:\"unknown\",codec:\"mp4a.DD\",profile:\"Vorbis\"}:{fourcc:\"mp4a\",family:\"unknown\",codec:`mp4a.${Fi(t.objectType).toUpperCase()}`,profile:`objectType 0x${Fi(t.objectType)}`}}function np(t){let e=t[1],a=t[2]<<8|t[3],n=Ko(t,4),i=t[8]<<8|t[9],l=t[10],u=l!==0?t.subarray(11):new Uint8Array(0),s=new Uint8Array(19+u.length);return s.set([79,112,117,115,72,101,97,100,1,e,a&255,a>>8,n&255,n>>8&255,n>>16&255,n>>>24&255,i&255,i>>8,l]),s.set(u,19),{info:{fourcc:\"Opus\",family:\"opus\",codec:\"opus\",description:s},channels:e,sampleRate:n||48e3}}var ip={h264:\"H.264 / AVC\",hevc:\"HEVC / H.265\",av1:\"AV1\",vp9:\"VP9\",vp8:\"VP8\",aac:\"AAC\",opus:\"Opus\",mp3:\"MP3\",ac3:\"Dolby AC-3\",eac3:\"Dolby E-AC-3\",flac:\"FLAC\",unknown:\"\\u672A\\u77E5\\u7F16\\u7801\"};function Uu(){let t=globalThis,e=t.navigator||{};return{mediaSource:t.ManagedMediaSource||t.MediaSource||null,videoDecoder:t.VideoDecoder||null,audioDecoder:t.AudioDecoder||null,mediaCapabilities:e.mediaCapabilities||null,hasAudioContext:!!(t.AudioContext||t.webkitAudioContext),hasCanvas:typeof t.document<\"u\",cores:e.hardwareConcurrency,memoryGB:e.deviceMemory,userAgent:e.userAgent}}var Jo=t=>`${t.kind===\"video\"?\"video\":\"audio\"}/mp4; codecs=\"${t.codec.codec}\"`;async function Ou(t,e){try{return await t()}catch{return e}}async function lp(t,e,a=30){let n=Jo(t),i=[],l=t.codec.family,u=!1,s=!1,r=null;l!==\"unknown\"?(u=!!e.mediaSource&&await Ou(()=>e.mediaSource.isTypeSupported(n),!1),t.kind===\"video\"?(e.videoDecoder&&(s=!!(await Ou(()=>e.videoDecoder.isConfigSupported({codec:t.codec.codec,codedWidth:t.width,codedHeight:t.height,description:l===\"h264\"||l===\"hevc\"?t.codec.description:void 0}),{supported:!1})).supported),e.mediaCapabilities&&(r=await Ou(()=>e.mediaCapabilities.decodingInfo({type:\"media-source\",video:{contentType:n,width:t.width,height:t.height,bitrate:Math.max(t.bitrate,1e5),framerate:a}}),null),r&&r.supported===!1&&u&&(u=!1,i.push(\"MediaCapabilities \\u62A5\\u544A\\u6B64\\u914D\\u7F6E\\u4E0D\\u53D7\\u652F\\u6301\")),r&&r.supported&&!r.smooth&&i.push(\"MediaCapabilities \\u9884\\u6D4B\\u64AD\\u653E\\u53EF\\u80FD\\u4E0D\\u6D41\\u7545\"))):t.kind===\"audio\"&&e.audioDecoder&&(s=!!(await Ou(()=>e.audioDecoder.isConfigSupported({codec:t.codec.codec,sampleRate:t.sampleRate||44100,numberOfChannels:t.channels||2,description:t.codec.description}),{supported:!1})).supported)):i.push(`\\u65E0\\u6CD5\\u8BC6\\u522B\\u7684\\u7F16\\u7801 \"${t.codec.fourcc}\"`);let o=`${ip[l]}${t.codec.profile?\" \"+t.codec.profile:\"\"}${t.codec.bitDepth&&t.codec.bitDepth>8?\" \"+t.codec.bitDepth+\"-bit\":\"\"}`;return{track:t,mime:n,mse:u,webcodecs:s,capability:r,label:o,notes:i}}function up(t,e){let a=[];if(t&&!t.mse&&!t.webcodecs){let n=t.track.codec,i=`\\u89C6\\u9891\\u8F68\\u9053 ${t.label}\\uFF08${n.codec}\\uFF09\\uFF1AMSE \\u4E0E WebCodecs \\u5747\\u4E0D\\u652F\\u6301\\u6B64\\u914D\\u7F6E\\u3002`;n.family===\"hevc\"?i+=` \\u8FD9\\u662F HEVC/H.265\\uFF08${n.sampleEntryNote||n.fourcc}${n.bitDepth?\"\\uFF0C\"+n.bitDepth+\"-bit\":\"\"}${n.hdr?\"\\uFF0C\"+n.hdr:\"\"}\\uFF09\\u3002\\u662F\\u5426\\u53EF\\u64AD\\u653E\\u53D6\\u51B3\\u4E8E\\u6D4F\\u89C8\\u5668\\u4E0E\\u8BBE\\u5907\\u7684\\u786C\\u4EF6\\u89E3\\u7801\\uFF08\\u4F8B\\u5982 Windows \\u9700\\u8981 HEVC \\u89C6\\u9891\\u6269\\u5C55\\u4E14 GPU \\u652F\\u6301\\uFF1BFirefox \\u901A\\u5E38\\u4E0D\\u652F\\u6301\\uFF09\\u3002Gitpan \\u4E0D\\u8F6C\\u7801\\uFF0C\\u4E5F\\u4E0D\\u4F1A\\u628A HEVC \\u4F2A\\u88C5\\u6210 H.264\\u2014\\u2014\\u8BF7\\u4E0B\\u8F7D\\u539F\\u6587\\u4EF6\\uFF0C\\u6216\\u7528 ffmpeg \\u8F6C\\u4E3A H.264 \\u540E\\u91CD\\u65B0\\u4E0A\\u4F20\\u3002`:n.family===\"av1\"?i+=\" AV1 \\u9700\\u8981\\u8F83\\u65B0\\u7684\\u6D4F\\u89C8\\u5668\\u4E0E\\uFF08\\u786C\\u4EF6\\u6216\\u8F6F\\u4EF6\\uFF09AV1 \\u89E3\\u7801\\u5668\\u3002\":n.family===\"unknown\"&&(i+=\" \\u65E0\\u6CD5\\u8BC6\\u522B\\u7684\\u89C6\\u9891\\u7F16\\u7801\\u3002\"),a.push(i)}else t&&!t.mse&&t.webcodecs&&a.push(`\\u89C6\\u9891\\u8F68\\u9053 ${t.label}\\uFF1AMSE \\u4E0D\\u652F\\u6301\\uFF0C\\u4F46 WebCodecs \\u80FD\\u529B\\u68C0\\u6D4B\\u901A\\u8FC7\\u3002`);return e&&!e.mse&&!e.webcodecs&&a.push(`\\u97F3\\u9891\\u8F68\\u9053 ${e.label}\\uFF08${e.track.codec.codec}\\uFF09\\uFF1A\\u5F53\\u524D\\u6D4F\\u89C8\\u5668\\u4E0D\\u652F\\u6301\\u3002`),a}async function sp(t,e=Uu()){let a=t.tracks.find(E=>E.kind===\"video\")||null,n=t.tracks.filter(E=>E.kind===\"audio\"),i=a&&t.duration&&Math.round(a.sampleCount/t.duration)||30,l=a?await lp(a,e,i):null,u=await Promise.all(n.map(E=>lp(E,e))),s=!!e.hasAudioContext&&!!e.hasCanvas,r=E=>u.find(E)||null,o=[],d={backend:null,mode:\"unsupported\",reasons:o,alternatives:[]},h=r(E=>E.mse),c=r(E=>E.webcodecs),p=!!l?.mse&&(!n.length||!!h),b=!!l?.webcodecs&&s&&(!n.length||!!c),g=E=>{d.alternatives.includes(E)||d.alternatives.push(E)};return p?(d.backend=\"mse\",d.mode=\"full\",d.videoTrackId=l.track.id,d.audioTrackId=h?.track.id):b?(d.backend=\"webcodecs\",d.mode=\"full\",d.videoTrackId=l.track.id,d.audioTrackId=c?.track.id,o.push(\"MSE \\u4E0D\\u652F\\u6301\\u8BE5\\u7EC4\\u5408\\uFF0C\\u6539\\u7528 WebCodecs \\u540E\\u7AEF\\uFF08\\u672A\\u7ECF\\u6240\\u6709\\u8BBE\\u5907\\u9A8C\\u8BC1\\uFF09\\u3002\")):l?.mse&&n.length&&!h?(d.backend=\"mse\",d.mode=\"video-only\",d.videoTrackId=l.track.id,o.push(\"\\u97F3\\u9891\\u7F16\\u7801\\u4E0D\\u53D7\\u652F\\u6301\\uFF1A\\u53EA\\u80FD\\u64AD\\u653E\\u753B\\u9762\\uFF08\\u65E0\\u58F0\\u97F3\\uFF09\\u3002\")):h&&(!l||!l.mse&&!l.webcodecs)?(d.backend=\"mse\",d.mode=l?\"audio-only\":\"full\",d.audioTrackId=h.track.id):c&&s&&(!l||!l.mse&&!l.webcodecs)?(d.backend=\"webcodecs\",d.mode=l?\"audio-only\":\"full\",d.audioTrackId=c.track.id):l&&!l.mse&&!l.webcodecs&&n.length,p&&g(\"mse\"),b&&g(\"webcodecs\"),d.backend&&g(d.backend),d.mode===\"audio-only\"?o.push(...up(l,null),\"\\u5DF2\\u5207\\u6362\\u4E3A\\u4EC5\\u64AD\\u653E\\u97F3\\u9891\\uFF1A\\u753B\\u9762\\u4E0D\\u53EF\\u7528\\uFF0C\\u5C01\\u9762\\u4E0E\\u4E0B\\u8F7D\\u4ECD\\u7136\\u4FDD\\u7559\\u3002\"):(d.mode===\"unsupported\"||d.mode===\"video-only\")&&o.push(...up(l,u[0]||null)),l?.capability&&l.capability.supported&&!l.capability.smooth&&o.push(\"\\u63D0\\u793A\\uFF1A\\u8BBE\\u5907\\u89E3\\u7801\\u6B64\\u89C6\\u9891\\u53EF\\u80FD\\u4E0D\\u591F\\u6D41\\u7545\\u3002\"),!e.mediaSource&&!e.videoDecoder&&o.push(\"\\u5F53\\u524D\\u6D4F\\u89C8\\u5668\\u65E2\\u6CA1\\u6709 MSE \\u4E5F\\u6CA1\\u6709 WebCodecs\\u3002\"),{video:l,audio:u.find(E=>E.track.id===d.audioTrackId)||u[0]||null,audioCandidates:u,plan:d,env:{mse:!!e.mediaSource,videoDecoder:!!e.videoDecoder,audioDecoder:!!e.audioDecoder,mediaCapabilities:!!e.mediaCapabilities,cores:e.cores,memoryGB:e.memoryGB}}}var k=class extends Error{constructor(a,n,i=!1,l){super(n);f(this,\"code\");f(this,\"retriable\");f(this,\"detail\");this.name=\"PlayerError\",this.code=a,this.retriable=i,this.detail=l}},Ea=t=>!!t&&typeof t==\"object\"&&(t.name===\"AbortError\"||t.code===\"aborted\");var _u=class t{constructor(){f(this,\"count\",0);f(this,\"dts\");f(this,\"cts\");f(this,\"dur\");f(this,\"size\");f(this,\"off\");f(this,\"sync\",null);f(this,\"syncList\",new Int32Array(0));f(this,\"truncated\",!1);f(this,\"hasNegativeCts\",!1)}static build(e,a,n=8e6){let i=new t,l=e.sampleCount;if(l<=0)throw new k(\"empty-sample-table\",\"\\u6837\\u672C\\u8868\\u4E3A\\u7A7A\\uFF1A\\u53EF\\u80FD\\u662F\\u5206\\u7247 MP4\\uFF08fMP4\\uFF09\\u6216\\u6587\\u4EF6\\u4E0D\\u5B8C\\u6574\");if(l>n)throw new k(\"too-many-samples\",`\\u6837\\u672C\\u6570\\u91CF ${l} \\u8D85\\u8FC7\\u89E3\\u6790\\u4E0A\\u9650 ${n}`);let u=0;for(let h=0;h<e.stts.length;h+=2)u+=e.stts[h];if(u<l)throw new k(\"incomplete-sample-table\",`stts \\u53EA\\u63CF\\u8FF0\\u4E86 ${u} \\u4E2A\\u6837\\u672C\\uFF08stsz \\u6709 ${l} \\u4E2A\\uFF09\\uFF1A\\u6837\\u672C\\u8868\\u4E0D\\u5B8C\\u6574`);i.dts=new Float64Array(l),i.dur=new Uint32Array(l);let s=0,r=0;for(let h=0;h<e.stts.length&&s<l;h+=2){let c=e.stts[h],p=e.stts[h+1];for(let b=0;b<c&&s<l;b++,s++)i.dts[s]=r,i.dur[s]=p,r+=p}if(i.cts=new Int32Array(l),e.ctts){s=0;for(let h=0;h<e.ctts.length&&s<l;h+=2){let c=e.ctts[h],p=e.ctts[h+1];for(let b=0;b<c&&s<l;b++,s++)i.cts[s]=p,p<0&&(i.hasNegativeCts=!0)}}if(i.size=new Uint32Array(l),e.stsz)for(s=0;s<l;s++)i.size[s]=e.stsz[s];else i.size.fill(e.stszConst);i.off=new Float64Array(l);let o=e.chunkOffsets.length,d=0;for(let h=0;h<o&&d<l;h++){let c=0;for(;c+1<e.stsc.length/3&&e.stsc[(c+1)*3]<=h+1;)c++;let p=e.stsc[c*3+1],b=e.chunkOffsets[h];for(let g=0;g<p&&d<l;g++,d++)i.off[d]=b,b+=i.size[d]}for(d<l&&(l=d,i.truncated=!0),s=0;s<l;s++)if(i.off[s]+i.size[s]>a){l=s,i.truncated=!0;break}if(l<=0)throw new k(\"offset-out-of-range\",\"\\u6837\\u672C\\u504F\\u79FB\\u8D85\\u51FA\\u6587\\u4EF6\\u5927\\u5C0F\\uFF0C\\u6587\\u4EF6\\u53EF\\u80FD\\u4E0A\\u4F20\\u4E0D\\u5B8C\\u6574\");if(i.count=l,e.stss){i.sync=new Uint8Array(l);let h=[];for(let c=0;c<e.stss.length;c++){let p=e.stss[c]-1;p>=0&&p<l&&(i.sync[p]=1,h.push(p))}h.sort((c,p)=>c-p),i.syncList=Int32Array.from(h),h.length||(i.sync=null)}return i}isSync(e){return this.sync===null||this.sync[e]===1}ptsTicks(e){return this.dts[e]+this.cts[e]}endOffset(e){return this.off[e]+this.size[e]}indexAtTime(e,a){let n=a.toTicks(e),i=0,l=this.count-1,u=0;for(;i<=l;){let s=i+l>>1;this.dts[s]<=n?(u=s,i=s+1):l=s-1}return u}keyframeBefore(e,a){if(this.sync===null)return this.indexAtTime(e,a);let n=a.toTicks(e),i=this.syncList;if(!i.length)return 0;let l=0,u=i.length-1,s=0;for(;l<=u;){let r=l+u>>1;this.ptsTicks(i[r])<=n?(s=r,l=r+1):u=r-1}return i[s]}spanEnd(e,a,n,i){let l=this.dts[e]+a*i.timescale,u=e,s=0;for(;u<this.count&&(u===e||this.dts[u]<l&&s+this.size[u]<=n);)s+=this.size[u],u++;return u}};var Fo={mediaTime:0,delay:0,complex:!1},Bu=class{constructor(e,a=Fo){f(this,\"timescale\",e);f(this,\"edit\",a)}toSec(e){return(e-this.edit.mediaTime)/this.timescale+this.edit.delay}toTicks(e){return Math.round((e-this.edit.delay)*this.timescale)+this.edit.mediaTime}get timestampOffset(){return this.edit.delay-this.edit.mediaTime/this.timescale}durationSec(e){return e/this.timescale}};function rp(t,e,a,n){let i=t.getUint8(e),l=e+4,u=t.getUint32(l);l+=4;let s=0,r=0,o=!1,d=!1;for(let h=0;h<u&&l<a;h++){let c,p;if(i===1?(c=t.getUint32(l)*4294967296+t.getUint32(l+4),p=t.getInt32(l+8)*4294967296+t.getUint32(l+12),l+=20):(c=t.getUint32(l),p=t.getInt32(l+4),l+=12),p===-1){o||(s+=c/(n||1e3));continue}o?d=!0:(r=Math.max(0,p),o=!0)}return{mediaTime:r,delay:s,complex:d}}var Qn=(t,e)=>String.fromCharCode(t.getUint8(e),t.getUint8(e+1),t.getUint8(e+2),t.getUint8(e+3));function*Ae(t,e,a){let n=e;for(;n+8<=a;){let i=t.getUint32(n),l=Qn(t,n+4),u=8;if(i===1){if(n+16>a)return;i=t.getUint32(n+8)*4294967296+t.getUint32(n+12),u=16}else i===0&&(i=a-n);if(i<u||n+i>a){i>=u&&n+i>a&&(yield{type:l,start:n,size:a-n,header:u,end:a});return}yield{type:l,start:n,size:i,header:u,end:n+i},n+=i}}var Hv=32;function op(t,e){let a=new DataView(t.buffer,t.byteOffset,t.byteLength),n=[...Ae(a,0,t.byteLength)][0];if(!n||n.type!==\"moov\")throw new k(\"bad-moov\",\"moov \\u76D2\\u5B50\\u65E0\\u6548\");let i=1e3,l=0,u=!1,s=[];for(let r of Ae(a,n.start+n.header,n.end))if(r.type===\"mvhd\"){let o=r.start+r.header;a.getUint8(o)===1?(i=a.getUint32(o+20),l=a.getUint32(o+24)*4294967296+a.getUint32(o+28)):(i=a.getUint32(o+12),l=a.getUint32(o+16))}else if(r.type===\"mvex\")u=!0;else if(r.type===\"trak\"&&s.length<Hv){let o=qv(a,t,r,i,e);o&&s.push(o)}if(!s.length)throw new k(\"no-tracks\",\"\\u6587\\u4EF6\\u4E2D\\u6CA1\\u6709\\u53EF\\u89E3\\u6790\\u7684\\u97F3\\u89C6\\u9891\\u8F68\\u9053\");return{timescale:i,duration:i?l/i:0,tracks:s,fragmented:u}}function qv(t,e,a,n,i){let l=0,u=0,s=0,r=0,o=0,d=0,h=21956,c=\"\",p=Fo,b=null,g={},E=[],y=!1;for(let z of Ae(t,a.start+a.header,a.end)){let O=z.start+z.header;if(z.type===\"tkhd\")t.getUint8(O)===1?(l=t.getUint32(O+20),u=t.getUint32(O+88),s=t.getUint32(O+92),r=t.getUint16(O+48)/256):(l=t.getUint32(O+12),u=t.getUint32(O+76),s=t.getUint32(O+80),r=t.getUint16(O+36)/256);else if(z.type===\"edts\")for(let F of Ae(t,O,z.end))F.type===\"elst\"&&(p=rp(t,F.start+F.header,F.end,n));else if(z.type===\"mdia\")for(let F of Ae(t,O,z.end)){let Dt=F.start+F.header;if(F.type===\"mdhd\")t.getUint8(Dt)===1?(o=t.getUint32(Dt+20),d=t.getUint32(Dt+24)*4294967296+t.getUint32(Dt+28),h=t.getUint16(Dt+32)):(o=t.getUint32(Dt+12),d=t.getUint32(Dt+16),h=t.getUint16(Dt+20));else if(F.type===\"hdlr\")c=Qn(t,Dt+8);else if(F.type===\"minf\"){for(let za of Ae(t,Dt,F.end))if(za.type===\"stbl\")for(let Rt of Ae(t,za.start+za.header,za.end)){let lt=Rt.start+Rt.header,It=Rt.end-lt>=8?t.getUint32(lt+4):0;switch(Rt.type){case\"stsd\":b=Rt;break;case\"stts\":g.stts=Lv(t,lt+8,It,Rt.end);break;case\"ctts\":{let te=t.getUint8(lt),rt=new Int32Array(Math.min(It,Rt.end-lt-8>>3)*2);for(let w=0;w*2<rt.length;w++){rt[w*2]=t.getUint32(lt+8+w*8);let C=t.getUint32(lt+12+w*8);rt[w*2+1]=te===1?t.getInt32(lt+12+w*8):C>=2147483648?C-4294967296:C}g.ctts=rt;break}case\"stsc\":{let te=Math.min(It,(Rt.end-lt-8)/12|0),rt=new Uint32Array(te*3);for(let w=0;w<te;w++)rt[w*3]=t.getUint32(lt+8+w*12),rt[w*3+1]=t.getUint32(lt+12+w*12),rt[w*3+2]=t.getUint32(lt+16+w*12);g.stsc=rt;break}case\"stsz\":{y=!0;let te=t.getUint32(lt+4),rt=t.getUint32(lt+8);if(g.stszConst=te,g.sampleCount=rt,!te){let w=Math.min(rt,Rt.end-lt-12>>2);w<rt&&E.push(`stsz \\u88AB\\u622A\\u65AD\\uFF1A${w}/${rt}`);let C=new Uint32Array(rt);for(let de=0;de<w;de++)C[de]=t.getUint32(lt+12+de*4);g.stsz=C,w<rt&&(g.sampleCount=w)}break}case\"stco\":case\"co64\":{let te=Rt.type===\"co64\",rt=Math.min(It,(Rt.end-lt-8)/(te?8:4)|0),w=new Float64Array(rt);for(let C=0;C<rt;C++)w[C]=te?t.getUint32(lt+8+C*8)*4294967296+t.getUint32(lt+12+C*8):t.getUint32(lt+8+C*4);g.chunkOffsets=w;break}case\"stss\":g.stss=Gv(t,lt+8,It,Rt.end);break;case\"stz2\":E.push(\"\\u4E0D\\u652F\\u6301 stz2\\uFF08\\u7D27\\u51D1\\u6837\\u672C\\u5927\\u5C0F\\uFF09\");break}}}}}if(!b||!y)return null;if(!g.stts||!g.stsc||!g.chunkOffsets)throw new k(\"incomplete-sample-table\",`\\u8F68\\u9053 ${l} \\u7F3A\\u5C11 stts / stsc / stco\\uFF1A\\u6837\\u672C\\u8868\\u4E0D\\u5B8C\\u6574`);let m=new Bu(o||1e3,p),v;try{v=_u.build({stts:g.stts,ctts:g.ctts||null,cttsSigned:!0,stsc:g.stsc,stszConst:g.stszConst||0,stsz:g.stsz||null,sampleCount:g.sampleCount||0,chunkOffsets:g.chunkOffsets,stss:g.stss||null},i)}catch(z){if(z instanceof k&&z.code===\"empty-sample-table\")return null;throw z}v.truncated&&E.push(\"\\u6837\\u672C\\u504F\\u79FB\\u8D85\\u51FA\\u6587\\u4EF6\\u5927\\u5C0F\\uFF1A\\u53EA\\u80FD\\u64AD\\u653E\\u6587\\u4EF6\\u4E2D\\u5B58\\u5728\\u7684\\u524D\\u4E00\\u90E8\\u5206\"),p.complex&&E.push(\"\\u7F16\\u8F91\\u5217\\u8868\\u5305\\u542B\\u591A\\u4E2A\\u7247\\u6BB5\\uFF1A\\u4EC5\\u5E94\\u7528\\u7B2C\\u4E00\\u4E2A\");let S=Yv(t,b,c),A=c===\"vide\"?\"video\":c===\"soun\"?\"audio\":\"other\",x=0;for(let z=0;z<v.count;z++)x+=v.size[z];let M=o?d/o:0;return{info:{id:l,kind:A,timescale:o,duration:M,language:String.fromCharCode((h>>10&31)+96,(h>>5&31)+96,(h&31)+96),width:S.width||u>>>16,height:S.height||s>>>16,channels:S.channels,sampleRate:S.sampleRate,bitrate:M?Math.round(x*8/M):0,sampleCount:v.count,codec:S.codec},index:v,time:m,edit:p,stsdRaw:e.slice(b.start,b.end),handler:c,tkhdWidth:u,tkhdHeight:s,volume:r,language:h,warnings:E}}function Lv(t,e,a,n){let i=Math.min(a,n-e>>3),l=new Uint32Array(i*2);for(let u=0;u<i*2;u++)l[u]=t.getUint32(e+u*4);return l}function Gv(t,e,a,n){let i=Math.min(a,n-e>>2),l=new Uint32Array(i);for(let u=0;u<i;u++)l[u]=t.getUint32(e+u*4);return l}function Yv(t,e,a){let n=r=>({fourcc:r,family:\"unknown\",codec:r}),i=[...Ae(t,e.start+e.header+8,e.end)][0];if(!i)return{codec:n(\"\"),width:0,height:0,channels:0,sampleRate:0};let l=i.type,u=i.start+i.header,s=r=>new Uint8Array(t.buffer,t.byteOffset+r.start+r.header,r.size-r.header);if(a===\"vide\"){let r=t.getUint16(u+24),o=t.getUint16(u+26),d=null,h=[...Ae(t,u+78,i.end)];for(let p of h)p.type===\"colr\"&&(d=Pm(s(p)));let c=null;for(let p of h)p.type===\"avcC\"?c=$m(s(p),l,d):p.type===\"hvcC\"?c=Wm(s(p),l,d):p.type===\"av1C\"?c=Im(s(p),d):p.type===\"vpcC\"&&(c=tp(s(p),l,d));return c||(l===\"dvh1\"||l===\"dvhe\"?c={...n(l),family:\"hevc\",profile:\"Dolby Vision\",codec:l}:c=n(l)),{codec:c,width:r,height:o,channels:0,sampleRate:0}}if(a===\"soun\"){let r=t.getUint16(u+8),o=t.getUint16(u+16),d=t.getUint32(u+24)>>>16,h=u+28;r===1?h+=16:r===2&&(h+=36);let c=n(l),p=o;for(let b of Ae(t,h,i.end))if(b.type===\"esds\")c=ap(ep(s(b)));else if(b.type===\"dOps\"){let g=np(s(b));c=g.info,p=g.channels,d=g.sampleRate}return c.family===\"unknown\"&&(l===\"ac-3\"?c={fourcc:l,family:\"ac3\",codec:\"ac-3\"}:l===\"ec-3\"?c={fourcc:l,family:\"eac3\",codec:\"ec-3\"}:l===\"fLaC\"?c={fourcc:l,family:\"flac\",codec:\"flac\"}:l===\".mp3\"?c={fourcc:l,family:\"mp3\",codec:\"mp3\"}:l===\"Opus\"&&(c={fourcc:l,family:\"opus\",codec:\"opus\"})),{codec:c,width:0,height:0,channels:p,sampleRate:d}}return{codec:n(l),width:0,height:0,channels:0,sampleRate:0}}var cp=32*1024*1024,Vv=64,jv=512*1024,Nu=class{constructor(e){f(this,\"loader\",e);f(this,\"info\");f(this,\"moov\");f(this,\"byId\",new Map);f(this,\"warnings\",[])}async init(){let e=this.loader.getFileInfo().size;if(e<16)throw new k(\"file-too-small\",\"\\u6587\\u4EF6\\u592A\\u5C0F\\uFF0C\\u4E0D\\u662F\\u6709\\u6548\\u7684\\u5A92\\u4F53\\u6587\\u4EF6\");let a=await this.loader.readRange(0,Math.min(e,4096)-1,{priority:0});this.sniff(a);let n=0,i=!1,l=-1,u=0,s=[];for(let o=0;o<Vv&&n+8<=e;o++){let d=await this.loader.readRange(n,Math.min(e,n+16)-1,{priority:0}),h=new DataView(d.buffer,d.byteOffset,d.byteLength),c=h.getUint32(0),p=Qn(h,4);if(c===1){if(d.byteLength<16)break;c=h.getUint32(8)*4294967296+h.getUint32(12)}else c===0&&(c=e-n);if(c<8)throw new k(\"bad-box\",`\\u4F4D\\u4E8E ${n} \\u7684\\u76D2\\u5B50\\u957F\\u5EA6\\u65E0\\u6548\\uFF1A\\u6587\\u4EF6\\u53EF\\u80FD\\u635F\\u574F`);if(p===\"ftyp\"){let b=await this.loader.readRange(n+8,Math.min(e,n+Math.min(c,256))-1,{priority:0}),g=new DataView(b.buffer,b.byteOffset,b.byteLength);s=[Qn(g,0)];for(let E=8;E+4<=b.byteLength;E+=4)s.push(Qn(g,E))}else if(p===\"mdat\")i=!0;else if(p===\"moov\"){l=n,u=Math.min(c,e-n);break}else if(p===\"moof\")throw new k(\"fragmented-mp4\",\"\\u5206\\u7247 MP4\\uFF08fMP4\\uFF09\\u6682\\u4E0D\\u652F\\u6301\\uFF1A\\u8BF7\\u4F7F\\u7528\\u666E\\u901A MP4\\uFF08moov \\u4F4D\\u4E8E\\u6587\\u4EF6\\u5934\\u6216\\u6587\\u4EF6\\u5C3E\\uFF09\");n+=c}if(l<0)throw new k(\"no-moov\",\"\\u6CA1\\u6709\\u627E\\u5230 moov\\uFF1A\\u6587\\u4EF6\\u4E0D\\u5B8C\\u6574\\uFF08\\u4E0A\\u4F20\\u4E2D\\u65AD\\uFF09\\u6216\\u4E0D\\u662F MP4 / MOV / M4A \\u5BB9\\u5668\");if(u>cp)throw new k(\"moov-too-large\",`moov \\u76D2\\u5B50 ${(u/1048576).toFixed(1)}MB \\u8D85\\u8FC7\\u89E3\\u6790\\u4E0A\\u9650 ${cp/1048576}MB`);let r=await this.loader.readRange(l,l+u-1,{priority:0});if(this.moov=op(r,e),this.moov.fragmented)throw new k(\"fragmented-mp4\",\"\\u5206\\u7247 MP4\\uFF08fMP4\\uFF09\\u6682\\u4E0D\\u652F\\u6301\");for(let o of this.moov.tracks)this.byId.set(o.info.id,o),this.warnings.push(...o.warnings);return this.info={duration:this.moov.duration||Math.max(0,...this.moov.tracks.map(o=>o.info.duration)),brands:s,fileSize:e,moovOffset:l,moovSize:u,moovAtEnd:i,tracks:this.moov.tracks.map(o=>o.info),fragmented:!1},this.info}sniff(e){if(e[0]===26&&e[1]===69&&e[2]===223&&e[3]===163)throw new k(\"container-unsupported\",\"\\u6587\\u4EF6\\u662F Matroska / WebM \\u5BB9\\u5668\\uFF08MKV\\uFF09\\u30020.1.4b \\u7684\\u89E3\\u6790\\u5668\\u53EA\\u652F\\u6301 MP4 / MOV / M4A\\uFF0C\\u8BF7\\u4E0B\\u8F7D\\u540E\\u7528\\u672C\\u5730\\u64AD\\u653E\\u5668\\u6253\\u5F00\",!1);if(e[0]===73&&e[1]===68&&e[2]===51)throw new k(\"container-unsupported\",\"\\u6587\\u4EF6\\u662F MP3 / ID3 \\u97F3\\u9891\\uFF0C\\u8BF7\\u4F7F\\u7528\\u539F\\u751F\\u97F3\\u9891\\u9884\\u89C8\",!1);if(e[0]===82&&e[1]===73&&e[2]===70&&e[3]===70)throw new k(\"container-unsupported\",\"\\u6587\\u4EF6\\u662F RIFF \\u5BB9\\u5668\\uFF08AVI / WAV\\uFF09\\uFF0C\\u4E0D\\u53D7 MP4 \\u89E3\\u6790\\u5668\\u652F\\u6301\",!1);let a=String.fromCharCode(e[4],e[5],e[6],e[7]);if(![\"ftyp\",\"moov\",\"mdat\",\"free\",\"wide\",\"skip\",\"pnot\",\"junk\",\"styp\",\"uuid\"].includes(a))throw new k(\"not-mp4\",`\\u4E0D\\u662F MP4 / MOV \\u6587\\u4EF6\\uFF08\\u9996\\u4E2A\\u76D2\\u5B50 \"${a.replace(/[^\\x20-\\x7e]/g,\"?\")}\"\\uFF09`,!1)}get tracks(){return this.moov.tracks}getTrack(e){let a=this.byId.get(e);if(!a)throw new k(\"no-track\",`\\u8F68\\u9053 ${e} \\u4E0D\\u5B58\\u5728`);return a}firstTrack(e){return this.moov.tracks.find(a=>a.info.kind===e)}async readSamples(e,a,n,i={}){let l=this.getTrack(e),u=l.index;n=Math.min(n,u.count);let s=[],r=a;for(;r<n;){let o=r,d=u.endOffset(r);for(;o+1<n&&u.off[o+1]>=u.off[o]&&u.off[o+1]-d<=jv;)o++,d=Math.max(d,u.endOffset(o));let h=u.off[r],c=await this.loader.readRange(h,d-1,{priority:i.priority??1,generation:i.generation,signal:i.signal});if(c.byteLength<d-h)throw new k(\"short-read\",\"\\u8BFB\\u53D6\\u5230\\u7684\\u6837\\u672C\\u6570\\u636E\\u4E0D\\u8DB3\\uFF08\\u6587\\u4EF6\\u88AB\\u622A\\u65AD\\uFF1F\\uFF09\",!0);for(let p=r;p<=o;p++){let b=u.off[p]-h;s.push({trackId:e,timestamp:l.time.toSec(u.ptsTicks(p)),dts:l.time.toSec(u.dts[p]),duration:u.dur[p]/l.info.timescale,isKeyFrame:u.isSync(p),offset:u.off[p],data:c.slice(b,b+u.size[p])})}r=o+1}return s}prefetchSamples(e,a,n,i,l){let u=this.getTrack(e).index;if(n=Math.min(n,u.count),a>=n)return;let s=u.off[a],r=u.endOffset(n-1);r-s>16*1024*1024||this.loader.prefetch(s,r-1,{priority:i,generation:l})}};var Po=0;function $o(t=\"pg\"){Po=(Po+1)%16777215;let e=Math.floor(Math.random()*1048575).toString(36);return`${t}${Date.now().toString(36)}${Po.toString(36)}${e}`.slice(0,40)}var Zn=class{constructor(e=300){f(this,\"max\",e);f(this,\"items\",[])}push(e){let a={sessionId:\"\",seekGeneration:0,fileId:\"\",range:\"\",status:0,contentRange:\"\",contentLength:\"\",receivedBytes:0,outputBytes:0,ms:0,cache:\"\",fallbackFull:!1,cancelled:!1,error:\"\",priority:0,attempt:0,at:Date.now(),...e};this.items.push(a),this.items.length>this.max&&this.items.shift()}recent(e=50){return this.items.slice(-e)}clear(){this.items=[]}get size(){return this.items.length}};var fp=()=>({upstreamReceivedBytes:0,usefulBytes:0,discardedBytes:0,downstreamBytes:0,requests:0,rangeRequests:0,status206:0,status200Fallback:0,cacheHits:0,coalesced:0,cancelled:0,retries:0,http2Errors:0,networkErrors:0,failures:0,inflight:0,queued:0,cacheBytes:0,cacheLimit:0}),Pi=class t{constructor(e){f(this,\"trace\",new Zn);f(this,\"t0\",Ke());f(this,\"openAt\",Ke());f(this,\"bufferingSince\",null);f(this,\"seekSince\",new Map);f(this,\"metrics\");this.metrics=t.blank(e)}static blank(e){return{sessionId:e,backend:\"\",state:\"idle\",codec:\"\",initMs:null,metadataMs:null,firstFrameMs:null,clickToPlayMs:null,firstBufferingMs:null,bufferingCount:0,bufferingTotalMs:0,seekCount:0,seekRecoveryMs:[],decodeFailures:0,droppedFrames:0,backendSwitches:0,recoveries:0,playRejected:\"\",events:[]}}markOpen(){this.t0=this.openAt=Ke(),this.mark(\"open\")}mark(e){let a=this.metrics.events;a.push({t:Math.round(Ke()-this.t0),name:e}),a.length>200&&a.shift()}once(e){this.metrics[e]===null&&(this.metrics[e]=Math.round(Ke()-this.openAt),this.mark(e))}setState(e){this.metrics.state=e,this.mark(\"state:\"+e)}bufferingStart(){this.bufferingSince===null&&(this.bufferingSince=Ke(),this.metrics.bufferingCount++,this.once(\"firstBufferingMs\"))}bufferingEnd(){this.bufferingSince!==null&&(this.metrics.bufferingTotalMs+=Math.round(Ke()-this.bufferingSince),this.bufferingSince=null)}seekStart(e){this.metrics.seekCount++,this.seekSince.set(e,Ke())}seekDone(e){let a=this.seekSince.get(e);if(a!==void 0){this.seekSince.delete(e),this.metrics.seekRecoveryMs.push(Math.round(Ke()-a)),this.metrics.seekRecoveryMs.length>50&&this.metrics.seekRecoveryMs.shift();for(let n of[...this.seekSince.keys()])n<e&&this.seekSince.delete(n)}}};function Ke(){return typeof performance<\"u\"?performance.now():Date.now()}var B=class extends Error{constructor(a,n,i={}){super(n);f(this,\"kind\");f(this,\"retriable\");f(this,\"status\");f(this,\"retryAfterMs\");f(this,\"code\");this.kind=a,this.code=a,this.name=a===\"aborted\"||a===\"preempted\"||a===\"destroyed\"?\"AbortError\":\"LoaderError\",this.retriable=!!i.retriable,this.status=i.status||0,this.retryAfterMs=i.retryAfterMs||0}},Qv=/^bytes (\\d+)-(\\d+)\\/(\\d+|\\*)$/,Xv=32*1024*1024,Hu=class{constructor(e,a={}){f(this,\"url\",e);f(this,\"label\");f(this,\"fetchImpl\");f(this,\"timeoutMs\");this.fetchImpl=a.fetchImpl||((...n)=>fetch(...n)),this.timeoutMs=a.timeoutMs??3e4,this.label=e.replace(/[?#].*$/,\"\")}async fetchRange(e,a,n){let i=new AbortController,l=!1,u=()=>i.abort();if(n.signal.aborted)throw new B(\"aborted\",\"\\u8BF7\\u6C42\\u5DF2\\u53D6\\u6D88\");n.signal.addEventListener(\"abort\",u,{once:!0});let s=setTimeout(()=>{l=!0,i.abort()},this.timeoutMs);try{let r;try{r=await this.fetchImpl(this.url,{headers:{Range:`bytes=${e}-${a}`,\"X-Gp-Req\":n.requestId,\"X-Gp-Session\":n.sessionId,\"X-Gp-Seek\":String(n.generation)},signal:i.signal,credentials:\"same-origin\"})}catch(b){throw this.classify(b,n.signal,l)}let o=r.headers.get(\"X-Gp-Cache\")||\"\",d=r.headers.get(\"Content-Length\")||\"\",h=r.headers.get(\"Content-Range\")||\"\";if(r.status===416)throw this.drop(r),new B(\"range-not-satisfiable\",\"Range \\u8D85\\u51FA\\u6587\\u4EF6\\u8303\\u56F4 (416)\",{status:416});if(r.status===206){let b=Qv.exec(h.trim());if(!b)throw this.drop(r),new B(\"range-mismatch\",\"206 \\u54CD\\u5E94\\u7F3A\\u5C11\\u5408\\u6CD5\\u7684 Content-Range\",{status:206,retriable:!0});let g=+b[1],E=+b[2],y=b[3]===\"*\"?-1:+b[3];if(g!==e||E<g||E>a||y<0||E>=y)throw this.drop(r),new B(\"range-mismatch\",`Content-Range ${h} \\u4E0E\\u8BF7\\u6C42 bytes=${e}-${a} \\u4E0D\\u7B26`,{status:206,retriable:!0});let m;try{m=await r.arrayBuffer()}catch(S){throw this.classify(S,n.signal,l)}let v=E-g+1;if(m.byteLength!==v||d&&+d!==v)throw new B(\"length-mismatch\",`\\u671F\\u671B ${v} \\u5B57\\u8282\\uFF0C\\u5B9E\\u9645 ${m.byteLength}\\uFF08Content-Length ${d||\"\\u65E0\"}\\uFF09`,{status:206,retriable:!0});return{data:new Uint8Array(m),start:g,total:y,status:206,contentRange:h,contentLength:d,received:m.byteLength,discarded:0,fallbackFull:!1,serverCache:o}}if(r.status===200)return await this.readFullFallback(r,e,a,d,n,l,o);this.drop(r);let c=parseInt(r.headers.get(\"Retry-After\")||\"0\",10),p=r.status>=500||r.status===404||r.status===408||r.status===429;throw new B(\"http\",`HTTP ${r.status}`,{status:r.status,retriable:p,retryAfterMs:c>0?Math.min(c,10)*1e3:0})}finally{clearTimeout(s),n.signal.removeEventListener(\"abort\",u)}}async readFullFallback(e,a,n,i,l,u,s){if(a>Xv||!e.body)throw this.drop(e),new B(\"range-ignored\",\"\\u670D\\u52A1\\u5668\\u5FFD\\u7565\\u4E86 Range\\uFF0C\\u4E14\\u76EE\\u6807\\u4F4D\\u7F6E\\u8FC7\\u8FDC\\uFF0C\\u653E\\u5F03\\u6574\\u6587\\u4EF6\\u56DE\\u9000\",{status:200});let r=n-a+1,o=new Uint8Array(r),d=0,h=0,c=0,p=e.body.getReader();try{for(;h<r;){let{done:g,value:E}=await p.read();if(g)break;c+=E.byteLength;let y=E;if(d<a){let m=Math.min(a-d,y.byteLength);d+=m,y=y.subarray(m)}if(y.byteLength){let m=Math.min(r-h,y.byteLength);o.set(y.subarray(0,m),h),h+=m}}}catch(g){throw this.classify(g,l.signal,u)}finally{try{await p.cancel()}catch{}}let b=i?+i:a+h;return{data:o.subarray(0,h),start:a,total:b,status:200,contentRange:\"\",contentLength:i,received:c,discarded:Math.min(c,a),fallbackFull:!0,serverCache:s}}drop(e){try{e.body?.cancel().catch(()=>{})}catch{}}classify(e,a,n){if(e instanceof B)return e;if(n)return new B(\"timeout\",\"\\u8BF7\\u6C42\\u8D85\\u65F6\",{retriable:!0});if(a.aborted)return new B(\"aborted\",\"\\u8BF7\\u6C42\\u5DF2\\u53D6\\u6D88\");let i=String(e?.message||e);return/http2|http\\/2|protocol/i.test(i)?new B(\"http2\",\"HTTP/2 \\u534F\\u8BAE\\u9519\\u8BEF\\uFF1A\"+i,{retriable:!0}):e?.name===\"AbortError\"?new B(\"network\",\"\\u8FDE\\u63A5\\u88AB\\u4E2D\\u65AD\",{retriable:!0}):new B(\"network\",\"\\u7F51\\u7EDC\\u9519\\u8BEF\\uFF1A\"+i,{retriable:!0})}},qu=class{constructor(e,a=0){f(this,\"blob\",e);f(this,\"latencyMs\",a);f(this,\"label\",\"blob\")}async fetchRange(e,a,n){if(n.signal.aborted)throw new B(\"aborted\",\"\\u8BF7\\u6C42\\u5DF2\\u53D6\\u6D88\");this.latencyMs&&await new Promise((s,r)=>{let o=setTimeout(s,this.latencyMs);n.signal.addEventListener(\"abort\",()=>{clearTimeout(o),r(new B(\"aborted\",\"\\u8BF7\\u6C42\\u5DF2\\u53D6\\u6D88\"))},{once:!0})});let i=this.blob.size;if(e>=i)throw new B(\"range-not-satisfiable\",\"Range \\u8D85\\u51FA\\u6587\\u4EF6\\u8303\\u56F4\",{status:416});let l=Math.min(a,i-1),u=new Uint8Array(await this.blob.slice(e,l+1).arrayBuffer());return{data:u,start:e,total:i,status:206,contentRange:`bytes ${e}-${l}/${i}`,contentLength:String(u.length),received:u.length,discarded:0,fallbackFull:!1,serverCache:\"\"}}};var Wo=class{constructor(){f(this,\"flights\",[]);f(this,\"refs\",0);f(this,\"aborted\",!1);f(this,\"priority\",99);f(this,\"abortImpl\",null);f(this,\"setPriorityImpl\",null)}},Lu=class{constructor(){f(this,\"map\",new Map);f(this,\"joined\",0)}get size(){return this.map.size}find(e){return this.map.get(e)}createGroup(e){let a=new Wo;for(let n of e){let i,l,u=new Promise((r,o)=>{i=r,l=o});u.catch(()=>{});let s={key:n,promise:u,resolve:i,reject:l,refs:0,settled:!1,group:a};a.flights.push(s),this.map.set(n,s)}return a}join(e,a=!1){e.refs++,e.group.refs++,a&&this.joined++}leave(e){e.refs<=0||(e.refs--,e.group.refs--,e.group.refs<=0&&!e.group.aborted&&e.group.flights.some(a=>!a.settled)&&this.abortGroup(e.group))}settle(e,a){e.settled||(e.settled=!0,this.map.get(e.key)===e&&this.map.delete(e.key),e.resolve(a))}fail(e,a){e.settled||(e.settled=!0,this.map.get(e.key)===e&&this.map.delete(e.key),e.reject(a))}abortGroup(e,a){if(!e.aborted){e.aborted=!0;for(let n of e.flights)this.map.get(n.key)===n&&this.map.delete(n.key);if(e.abortImpl?.(),a)for(let n of e.flights)this.fail(n,a)}}clear(){for(let e of[...this.map.values()])this.abortGroup(e.group);this.map.clear()}};var Zv=\"v4\",Gu=class{constructor(e){f(this,\"limit\",e);f(this,\"map\",new Map);f(this,\"bytes\",0)}get(e){let a=this.map.get(e);return a&&(this.map.delete(e),this.map.set(e,a)),a}set(e,a){let n=this.map.get(e);n&&(this.bytes-=n.byteLength,this.map.delete(e)),this.map.set(e,a),this.bytes+=a.byteLength,this.trimTo(this.limit)}trimTo(e){for(let a of this.map.keys()){if(this.bytes<=e)break;let n=this.map.get(a);this.map.delete(a),this.bytes-=n.byteLength}}trim(e){this.trimTo(Math.floor(this.limit*e))}dropPrefix(e){for(let a of[...this.map.keys()])a.startsWith(e)&&(this.bytes-=this.map.get(a).byteLength,this.map.delete(a))}clear(){this.map.clear(),this.bytes=0}get count(){return this.map.size}};function dp(){let t=typeof navigator<\"u\"&&navigator.deviceMemory||4;return Math.min(64,Math.max(16,t*8))*1024*1024}var Kv=(t,e)=>new Promise((a,n)=>{if(e.aborted)return n(new B(\"aborted\",\"\\u5DF2\\u53D6\\u6D88\"));let i=setTimeout(()=>{e.removeEventListener(\"abort\",l),a()},t),l=()=>{clearTimeout(i),n(new B(\"aborted\",\"\\u5DF2\\u53D6\\u6D88\"))};e.addEventListener(\"abort\",l,{once:!0})}),Yu=class{constructor(e){f(this,\"o\",e);f(this,\"stats\",fp());f(this,\"total\",-1);f(this,\"blockSize\");f(this,\"maxRun\");f(this,\"maxRetries\");f(this,\"retryBase\");f(this,\"table\",new Lu);f(this,\"consumers\",new Set);f(this,\"destroyed\",!1);f(this,\"currentGen\",0);this.blockSize=e.blockSize||1024*1024,this.maxRun=e.maxRunBlocks||2,this.maxRetries=e.maxRetries??3,this.retryBase=e.retryBaseMs??250}key(e){return`${Zv}|${this.o.fileKey}|${this.total}|${e}`}async probe(e){let a=new AbortController,n=()=>a.abort();e.addEventListener(\"abort\",n,{once:!0});try{let i=await this.fetchWithRetry(0,this.blockSize-1,a.signal,0,0);this.total=i.total;let l=Math.min(this.blockSize,i.total);return i.data.byteLength>=l&&this.o.store.set(this.key(0),i.data.slice(0,l)),i}finally{e.removeEventListener(\"abort\",n)}}cancelObsolete(e){this.currentGen=Math.max(this.currentGen,e);for(let a of[...this.consumers])a.generation!==void 0&&a.generation<e&&a.cancel(new B(\"aborted\",\"\\u5DF2\\u88AB\\u66F4\\u65B0\\u7684 Seek \\u53D6\\u4EE3\"))}read(e,a,n={}){if(this.destroyed)return Promise.reject(new B(\"destroyed\",\"\\u52A0\\u8F7D\\u5668\\u5DF2\\u9500\\u6BC1\"));if(this.total<0)return Promise.reject(new B(\"network\",\"\\u6587\\u4EF6\\u5C1A\\u672A\\u6253\\u5F00\"));let i=Math.min(a,this.total-1);if(e<0||e>i)return Promise.resolve(new Uint8Array(0));let l=n.priority??1,u=this.blockSize,s=Math.floor(e/u),r=Math.floor(i/u);return new Promise((o,d)=>{let h={generation:n.generation,flights:[],done:!1,cancel:g=>{if(!h.done){h.done=!0,this.consumers.delete(h),this.stats.cancelled++;for(let E of h.flights)this.table.leave(E);n.signal?.removeEventListener(\"abort\",c),d(g)}}},c=()=>h.cancel(new B(\"aborted\",\"\\u8BF7\\u6C42\\u5DF2\\u53D6\\u6D88\"));if(n.signal){if(n.signal.aborted)return d(new B(\"aborted\",\"\\u8BF7\\u6C42\\u5DF2\\u53D6\\u6D88\"));n.signal.addEventListener(\"abort\",c,{once:!0})}this.consumers.add(h);let p=new Array(r-s+1),b=[];for(let g=s;g<=r;g++){let E=this.o.store.get(this.key(g));if(E){this.stats.cacheHits++,p[g-s]=E;continue}let y=this.table.find(this.key(g));if(y){this.table.join(y,!0),this.stats.coalesced++,h.flights.push(y),p[g-s]=y,y.group.setPriorityImpl?.(l);continue}b.push(g)}for(let g=0;g<b.length;){let E=g;for(;E+1<b.length&&b[E+1]===b[E]+1&&E+1-g<this.maxRun;)E++;let y=b.slice(g,E+1),m=this.table.createGroup(y.map(v=>this.key(v)));m.flights.forEach((v,S)=>{this.table.join(v),h.flights.push(v),p[y[S]-s]=v}),this.launch(m,y,l,n.generation??0),g=E+1}Promise.all(p.map(g=>g instanceof Uint8Array?g:g.promise)).then(g=>{if(h.done)return;h.done=!0,this.consumers.delete(h),n.signal?.removeEventListener(\"abort\",c);for(let m of h.flights)this.table.leave(m);let E=new Uint8Array(i-e+1),y=0;for(let m=0;m<g.length;m++){let v=(s+m)*u,S=Math.max(e,v)-v,A=Math.min(i+1,v+g[m].byteLength)-v,x=g[m].subarray(S,A);E.set(x,y),y+=x.byteLength}n.background||(this.stats.usefulBytes+=E.byteLength),o(E)},g=>{if(!h.done){h.done=!0,this.consumers.delete(h),n.signal?.removeEventListener(\"abort\",c);for(let E of h.flights)this.table.leave(E);d(g)}})})}launch(e,a,n,i){e.priority=n;let l=this.o.scheduler.schedule(u=>this.runGroup(e,a,u,i),n);e.abortImpl=()=>l.cancel(\"aborted\"),e.setPriorityImpl=u=>{u<e.priority&&(e.priority=u,l.setPriority(u))},l.promise.catch(u=>{for(let s of e.flights)this.table.fail(s,u)})}async runGroup(e,a,n,i){let l=this.blockSize,u=a[0],s=a[a.length-1];for(;u<=s;){if(e.aborted&&n.aborted)throw new B(\"aborted\",\"\\u5DF2\\u53D6\\u6D88\");let r=u*l,o=Math.min((s+1)*l,this.total)-1,d=await this.fetchWithRetry(r,o,n,e.priority,i),h=0,c=u;for(;h<d.data.byteLength&&c<=s;){let p=Math.min((c+1)*l,this.total)-c*l;if(d.data.byteLength-h<p)break;let b=d.data.slice(h,h+p);this.o.store.set(this.key(c),b),this.table.settle(e.flights[c-a[0]],b),h+=p,c++}if(c===u)throw new B(\"empty-response\",\"\\u670D\\u52A1\\u5668\\u8FD4\\u56DE\\u7684\\u6570\\u636E\\u4E0D\\u8DB3\\u4E00\\u4E2A\\u5B8C\\u6574\\u5757\",{retriable:!1});u=c}}async fetchWithRetry(e,a,n,i,l){let u=0;for(;;){let s=$o(\"pg\"),r=Date.now();this.stats.requests++,this.stats.rangeRequests++;try{let o=await this.o.source.fetchRange(e,a,{signal:n,requestId:s,sessionId:this.o.sessionId,generation:l});return o.status===206&&this.stats.status206++,o.fallbackFull&&this.stats.status200Fallback++,this.stats.upstreamReceivedBytes+=o.received,this.stats.downstreamBytes+=o.received,this.stats.discardedBytes+=o.discarded,o.serverCache===\"hit\"&&this.stats.cacheHits++,this.o.trace.push({requestId:s,sessionId:this.o.sessionId,seekGeneration:l,fileId:this.o.fileKey,range:`${e}-${a}`,status:o.status,contentRange:o.contentRange,contentLength:o.contentLength,receivedBytes:o.received,outputBytes:o.data.byteLength,ms:Date.now()-r,cache:o.serverCache||\"\",fallbackFull:o.fallbackFull,priority:i,attempt:u}),o}catch(o){let d=o instanceof B?o:new B(\"network\",String(o?.message||o),{retriable:!0}),h=d.kind===\"aborted\"||d.kind===\"preempted\"||d.kind===\"destroyed\";if(d.kind===\"http2\"?this.stats.http2Errors++:(d.kind===\"network\"||d.kind===\"timeout\")&&this.stats.networkErrors++,this.o.trace.push({requestId:s,sessionId:this.o.sessionId,seekGeneration:l,fileId:this.o.fileKey,range:`${e}-${a}`,status:d.status,ms:Date.now()-r,cancelled:h,error:d.kind,priority:i,attempt:u}),h||n.aborted)throw h?d:new B(\"aborted\",\"\\u5DF2\\u53D6\\u6D88\");if(!d.retriable||u>=this.maxRetries)throw this.stats.failures++,d;u++,this.stats.retries++;let c=d.retryAfterMs||this.retryBase*2**(u-1)*(.7+Math.random()*.6);await Kv(c,n)}}}snapshot(){let e=this.o.scheduler.stats;return{...this.stats,inflight:e.running,queued:e.queued,cacheBytes:this.o.store.bytes,cacheLimit:this.o.store.limit}}destroy(){if(this.destroyed)return;this.destroyed=!0;let e=new B(\"destroyed\",\"\\u52A0\\u8F7D\\u5668\\u5DF2\\u9500\\u6BC1\");for(let a of[...this.consumers])a.cancel(e);this.table.clear(),this.o.store.trim(.25)}};var Vu=class{constructor(e=6){f(this,\"concurrency\",e);f(this,\"queue\",[]);f(this,\"running\",new Set);f(this,\"seq\",0);f(this,\"preempted\",0)}setConcurrency(e){this.concurrency=Math.max(1,e),this.pump()}get stats(){return{running:this.running.size,queued:this.queue.length,concurrency:this.concurrency,preempted:this.preempted}}schedule(e,a){let n,i,l=new Promise((s,r)=>{n=s,i=r});l.catch(()=>{});let u={run:e,priority:a,seq:++this.seq,state:\"queued\",ctrl:null,resolve:n,reject:i,abortKind:\"aborted\"};return this.queue.push(u),a<=2&&this.preemptFor(),this.pump(),{promise:l,get priority(){return u.priority},get state(){return u.state},setPriority:s=>{s<u.priority&&u.state!==\"done\"&&(u.priority=s,u.state===\"queued\"&&(s<=2&&this.preemptFor(),this.pump()))},cancel:(s=\"aborted\")=>this.cancel(u,s)}}cancel(e,a){if(e.state!==\"done\"){if(e.state===\"queued\"){this.queue=this.queue.filter(n=>n!==e),e.state=\"done\",e.reject(new B(a,a===\"preempted\"?\"\\u88AB\\u66F4\\u9AD8\\u4F18\\u5148\\u7EA7\\u8BF7\\u6C42\\u62A2\\u5360\":\"\\u8BF7\\u6C42\\u5DF2\\u53D6\\u6D88\"));return}e.abortKind=a,e.ctrl?.abort()}}preemptFor(){if(this.running.size<this.concurrency)return;let e=null;for(let a of this.running)a.priority>=4&&(!e||a.priority>e.priority||a.priority===e.priority&&a.seq>e.seq)&&(e=a);e&&(this.preempted++,this.cancel(e,\"preempted\"))}allowed(e){let a=0,n=0;for(let i of this.running)i.priority>=4&&a++,i.priority>=6&&n++;return!(e.priority>=6&&n>=Math.max(1,Math.floor(this.concurrency/3))||e.priority>=4&&a>=Math.max(1,this.concurrency-1))}pump(){for(;this.running.size<this.concurrency&&this.queue.length;){let e=null;for(let a of this.queue)this.allowed(a)&&(!e||a.priority<e.priority||a.priority===e.priority&&a.seq<e.seq)&&(e=a);if(!e)return;this.queue=this.queue.filter(a=>a!==e),this.start(e)}}start(e){e.state=\"running\",e.ctrl=new AbortController,this.running.add(e);let a;try{a=e.run(e.ctrl.signal)}catch(n){a=Promise.reject(n)}a.then(n=>{e.state=\"done\",e.resolve(n)},n=>{e.state=\"done\",e.ctrl?.signal.aborted&&!(n instanceof B&&!n.retriable&&n.kind!==\"aborted\")?e.reject(new B(e.abortKind,e.abortKind===\"preempted\"?\"\\u88AB\\u66F4\\u9AD8\\u4F18\\u5148\\u7EA7\\u8BF7\\u6C42\\u62A2\\u5360\":\"\\u8BF7\\u6C42\\u5DF2\\u53D6\\u6D88\")):e.reject(n)}).finally(()=>{this.running.delete(e),this.pump()})}};var hp=null;function Jv(){return hp||(hp=new Gu(dp()))}var ju=class{constructor(e){f(this,\"opts\",e);f(this,\"rm\",null);f(this,\"info\",null);f(this,\"ctrl\",new AbortController);f(this,\"trace\");f(this,\"scheduler\");f(this,\"ownScheduler\");this.trace=e.trace||new Zn,this.ownScheduler=!e.scheduler,this.scheduler=e.scheduler||new Vu(e.concurrency??4)}async open(e){let a=this.opts.source,n;if(a)n=e.fileId||e.name||a.label;else if(e.blob)a=new qu(e.blob),n=`blob:${e.name||\"\"}:${e.blob.size}:${e.blob.lastModified||0}`;else if(e.url)a=new Hu(e.url,{fetchImpl:this.opts.fetchImpl}),n=e.fileId||e.url.replace(/[?#].*$/,\"\")+(e.fileId?\"\":e.url.match(/[?&]id=([^&]+)/)?.[1]||\"\");else throw new B(\"network\",\"\\u7F3A\\u5C11\\u5A92\\u4F53\\u5730\\u5740\");let i=new Yu({source:a,sessionId:this.opts.sessionId,scheduler:this.scheduler,store:this.opts.store||Jv(),trace:this.trace,blockSize:this.opts.blockSize,retryBaseMs:this.opts.retryBaseMs,maxRetries:this.opts.maxRetries,fileKey:n});this.rm=i;let l=await i.probe(this.ctrl.signal);return this.info={size:l.total,name:e.name||\"\",mime:e.mime||\"\",fileKey:n},this.info}readRange(e,a,n={}){return this.rm?this.rm.read(e,a,{signal:this.ctrl.signal.aborted?this.ctrl.signal:n.signal,...n}):Promise.reject(new B(\"network\",\"\\u52A0\\u8F7D\\u5668\\u5C1A\\u672A\\u6253\\u5F00\"))}prefetch(e,a,n={}){this.readRange(e,a,{priority:4,...n,background:!0}).catch(()=>{})}cancelObsolete(e){this.rm?.cancelObsolete(e)}getFileInfo(){if(!this.info)throw new B(\"network\",\"\\u6587\\u4EF6\\u5C1A\\u672A\\u6253\\u5F00\");return this.info}getStats(){return this.rm?this.rm.snapshot():{}}async destroy(){this.ctrl.abort(),this.rm?.destroy(),this.rm=null,this.ownScheduler}};var $i=class{constructor(e,a=120){f(this,\"host\",e);f(this,\"minIntervalMs\",a);f(this,\"latest\",null);f(this,\"running\",!1);f(this,\"waiters\",[]);f(this,\"timer\",null);f(this,\"lastCommit\",0);f(this,\"destroyed\",!1);f(this,\"target\",null)}request(e){if(this.destroyed)return Promise.resolve();this.latest=e,this.target=e;let a=new Promise(n=>this.waiters.push(n));return this.running?this.host.cancelObsolete(this.host.session.bumpSeek()):this.schedule(),a}schedule(){if(this.timer)return;let e=Math.max(0,this.minIntervalMs-(Date.now()-this.lastCommit));this.timer=setTimeout(()=>{this.timer=null,this.run()},e)}async run(){if(!(this.running||this.destroyed)){this.running=!0;try{for(;this.latest!==null&&!this.destroyed;){let e=this.latest;this.latest=null,this.lastCommit=Date.now();let a=this.host.session.bumpSeek();this.host.cancelObsolete(a),this.host.onSeekStart(e,a);try{await this.host.doSeek(e,a),this.latest===null&&this.host.session.isCurrentSeek(a)&&this.host.onSeekDone(e,a)}catch(n){this.latest===null&&this.host.session.isCurrentSeek(a)&&this.host.onSeekFailed(n,e,a)}}}finally{this.running=!1,this.target=null,this.waiters.splice(0).forEach(a=>a())}}}get busy(){return this.running||this.latest!==null}destroy(){this.destroyed=!0,this.latest=null,this.timer&&(clearTimeout(this.timer),this.timer=null),this.waiters.splice(0).forEach(e=>e())}};var Ma=class{static locate(e,a){let n=e.index,i=Math.max(0,a),l=n.keyframeBefore(i,e.time);return{index:l,time:e.time.toSec(n.ptsTicks(l)),offset:n.off[l]}}static locateAt(e,a){let n=e.index,i=n.indexAtTime(Math.max(0,a),e.time);return{index:i,time:e.time.toSec(n.ptsTicks(i)),offset:n.off[i]}}static byteRange(e,a,n){let i=e.index,l=i.spanEnd(a.index,n,64*1024*1024,e.time);return[a.offset,i.endOffset(Math.max(a.index,l-1))-1]}};var Qu=class{constructor(e){f(this,\"aheadSec\");f(this,\"behindSec\",20);f(this,\"maxAhead\");let a=e.memoryGB||4,n=Math.min(48,Math.max(12,a*6))*1024*1024,i=Math.max(e.bitrate,2e5);this.maxAhead=Math.min(60,Math.max(10,n*8/i)),this.aheadSec=this.maxAhead}onQuotaExceeded(){this.aheadSec=Math.max(4,this.aheadSec*.5),this.behindSec=Math.max(3,this.behindSec*.5)}relax(){this.aheadSec=Math.min(this.maxAhead,this.aheadSec+1)}async evictBehind(e,a,n=0){let i=0,l=a-this.behindSec;if(l<=1)return 0;for(let u of e){let s=u.ranges();if(!s.length||s[0].start>=l-1)continue;let r=Math.min(l,s[0].end);if(!(r-s[0].start<1))try{await u.remove(s[0].start,r,n),i+=r-s[0].start}catch{}}return i}async evictFar(e,a,n,i=0){let l=a+this.aheadSec*2+10;if(!(l>=n))for(let u of e){let s=u.ranges(),r=s[s.length-1];if(r&&r.end>l)try{await u.remove(l,Math.max(r.end,n),i)}catch{}}}};var ka=t=>Uint8Array.from(t,e=>e.charCodeAt(0));function Io(t){let e=0;for(let i of t)e+=i.byteLength;let a=new Uint8Array(e),n=0;for(let i of t)a.set(i,n),n+=i.byteLength;return a}function et(t,...e){let a=Io(e),n=new Uint8Array(8+a.byteLength);return new DataView(n.buffer).setUint32(0,n.byteLength),n.set(ka(t),4),n.set(a,8),n}var Tt=class{constructor(){f(this,\"a\",[])}u8(e){return this.a.push(e&255),this}u16(e){return this.a.push(e>>8&255,e&255),this}u32(e){return this.a.push(e>>>24&255,e>>>16&255,e>>>8&255,e&255),this}i32(e){return this.u32(e|0)}u64(e){return this.u32(Math.floor(e/4294967296)).u32(e>>>0)}zeros(e){for(let a=0;a<e;a++)this.a.push(0);return this}bytes(e){for(let a=0;a<e.length;a++)this.a.push(e[a]);return this}done(){return Uint8Array.from(this.a)}},mp=[65536,0,0,0,65536,0,0,0,1073741824];function pp(t){let e=t.info.id,a=t.handler===\"vide\",n=et(\"ftyp\",new Tt().bytes(ka(\"iso5\")).u32(512).bytes(ka(\"iso5\")).bytes(ka(\"iso6\")).bytes(ka(\"mp41\")).done()),i=et(\"mvhd\",new Tt().u32(0).u32(0).u32(0).u32(1e3).u32(0).u32(65536).u16(256).u16(0).zeros(8).bytes(mp.flatMap(b=>[b>>>24&255,b>>>16&255,b>>>8&255,b&255])).zeros(24).u32(e+1).done()),l=et(\"tkhd\",new Tt().u32(3).u32(0).u32(0).u32(e).u32(0).u32(0).zeros(8).u16(0).u16(0).u16(a?0:256).u16(0).bytes(mp.flatMap(b=>[b>>>24&255,b>>>16&255,b>>>8&255,b&255])).u32(a?t.tkhdWidth:0).u32(a?t.tkhdHeight:0).done()),u=et(\"mdhd\",new Tt().u32(0).u32(0).u32(0).u32(t.info.timescale).u32(0).u16(t.language).u16(0).done()),s=et(\"hdlr\",new Tt().u32(0).u32(0).bytes(ka(t.handler)).zeros(12).bytes(ka(a?\"VideoHandler\":\"SoundHandler\")).u8(0).done()),r=a?et(\"vmhd\",new Tt().u32(1).u16(0).zeros(6).done()):et(\"smhd\",new Tt().u32(0).u16(0).u16(0).done()),o=et(\"dinf\",et(\"dref\",new Tt().u32(0).u32(1).done(),et(\"url \",new Tt().u32(1).done()))),d=b=>et(b,new Tt().u32(0).u32(0).done()),h=et(\"stbl\",t.stsdRaw,d(\"stts\"),d(\"stsc\"),et(\"stsz\",new Tt().u32(0).u32(0).u32(0).done()),d(\"stco\")),c=et(\"trak\",l,et(\"mdia\",u,s,et(\"minf\",r,o,h))),p=et(\"mvex\",et(\"trex\",new Tt().u32(0).u32(e).u32(1).u32(0).u32(0).u32(0).done()));return Io([n,et(\"moov\",i,c,p)])}var Fv=33554432,Pv=16842752;function yp(t,e,a,n,i){let l=t.index,u=n-a;if(i.length!==u)throw new Error(`\\u6837\\u672C\\u6570\\u91CF\\u4E0D\\u4E00\\u81F4\\uFF1A${i.length} / ${u}`);let s=c=>{let p=new Tt().u32(16781057).u32(u).i32(c);for(let b=0;b<u;b++){let g=a+b;p.u32(l.dur[g]).u32(l.size[g]).u32(l.isSync(g)?Fv:Pv).i32(l.cts[g])}return et(\"moof\",et(\"mfhd\",new Tt().u32(0).u32(e).done()),et(\"traf\",et(\"tfhd\",new Tt().u32(131072).u32(t.info.id).done()),et(\"tfdt\",new Tt().u32(16777216).u64(l.dts[a]).done()),et(\"trun\",p.done())))},r=s(0),o=s(r.byteLength+8),d=0;for(let c of i)d+=c.data.byteLength;let h=new Uint8Array(8);return new DataView(h.buffer).setUint32(0,8+d),h.set(ka(\"mdat\"),4),Io([o,h,...i.map(c=>c.data)])}var Xu=class{constructor(e,a){f(this,\"sb\",e);f(this,\"name\",a);f(this,\"q\",[]);f(this,\"busy\",null);f(this,\"dead\",!1);f(this,\"aborting\",!1);f(this,\"idleWaiters\",[]);f(this,\"appendedBytes\",0);f(this,\"quotaErrors\",0);f(this,\"onEnd\",()=>{if(this.aborting){this.aborting=!1,this.pump();return}let e=this.busy;this.busy=null,e&&e.resolve(),this.pump()});f(this,\"onErr\",()=>{let e=this.busy;this.busy=null,e&&e.reject(new k(\"sourcebuffer-error\",`${this.name} SourceBuffer \\u62A5\\u544A\\u9519\\u8BEF`,!1)),this.pump()});e.addEventListener(\"updateend\",this.onEnd),e.addEventListener(\"error\",this.onErr)}get pending(){return this.q.length+(this.busy?1:0)}append(e,a=0){return this.enqueue((n,i)=>({kind:\"append\",data:e,resolve:n,reject:i,token:a}))}remove(e,a,n=0){return this.enqueue((i,l)=>({kind:\"remove\",start:e,end:a,resolve:i,reject:l,token:n}))}setTimestampOffset(e,a=0){return this.enqueue((n,i)=>({kind:\"offset\",value:e,resolve:n,reject:i,token:a}))}enqueue(e){return this.dead?Promise.reject(new k(\"destroyed\",\"\\u961F\\u5217\\u5DF2\\u9500\\u6BC1\")):new Promise((a,n)=>{this.q.push(e(a,n)),this.pump()})}pump(){if(this.dead||this.busy||this.sb.updating||this.aborting)return;let e=this.q.shift();if(!e){this.idleWaiters.splice(0).forEach(n=>n());return}this.busy=e;try{e.kind===\"append\"?(this.sb.appendBuffer(e.data),this.appendedBytes+=e.data.byteLength):e.kind===\"remove\"?this.sb.remove(e.start,e.end):(this.sb.timestampOffset=e.value,this.busy=null,e.resolve(),this.pump())}catch(a){this.busy=null;let n=a?.name;n===\"QuotaExceededError\"&&this.quotaErrors++,e.reject(new k(n===\"QuotaExceededError\"?\"quota-exceeded\":\"append-failed\",`${this.name} ${e.kind} \\u5931\\u8D25\\uFF1A${a?.message||n}`,n===\"QuotaExceededError\")),this.pump()}}dropPending(e){let a=[];for(let n of this.q)n.token<e?n.reject(new k(\"aborted\",\"\\u5DF2\\u88AB\\u65B0\\u7684 Seek \\u53D6\\u4EE3\")):a.push(n);this.q=a}abortCurrent(){try{this.sb.updating&&(this.sb.abort(),this.aborting=!0)}catch{}let e=this.busy;this.busy=null,e&&e.reject(new k(\"aborted\",\"\\u5DF2\\u88AB\\u65B0\\u7684 Seek \\u53D6\\u4EE3\"))}whenIdle(){return!this.busy&&!this.q.length&&!this.sb.updating&&!this.aborting?Promise.resolve():new Promise(e=>this.idleWaiters.push(e))}ranges(){let e=[];try{for(let a=0;a<this.sb.buffered.length;a++)e.push({start:this.sb.buffered.start(a),end:this.sb.buffered.end(a)})}catch{}return e}destroy(){if(this.dead)return;this.dead=!0;let e=new k(\"destroyed\",\"\\u961F\\u5217\\u5DF2\\u9500\\u6BC1\");for(let a of this.q)a.reject(e);this.q=[],this.busy&&(this.busy.reject(e),this.busy=null),this.sb.removeEventListener(\"updateend\",this.onEnd),this.sb.removeEventListener(\"error\",this.onErr),this.idleWaiters.splice(0).forEach(a=>a())}};var tc=t=>new Promise(e=>setTimeout(e,t)),Zu=class{constructor(e){f(this,\"d\",e);f(this,\"type\",\"mse\");f(this,\"video\",null);f(this,\"ms\",null);f(this,\"url\",\"\");f(this,\"opened\");f(this,\"listeners\",[]);f(this,\"cursors\",[]);f(this,\"buf\");f(this,\"fillGen\",0);f(this,\"pumping\",!1);f(this,\"pumpAgain\",!1);f(this,\"timer\",null);f(this,\"destroyed\",!1);f(this,\"latestSeek\",0);f(this,\"firstFrameSent\",!1);f(this,\"failures\",0);f(this,\"ended\",!1);f(this,\"tickCount\",0);f(this,\"volume\",1);f(this,\"muted\",!1);f(this,\"rate\",1)}on(e,a,n){e.addEventListener(a,n),this.listeners.push([e,a,n])}prepare(e){let a=document.createElement(\"video\");a.className=\"gpp-video\",a.playsInline=!0,a.preload=\"auto\",a.controls=!1,a.setAttribute(\"disablepictureinpicture\",\"\"),a.setAttribute(\"controlslist\",\"nodownload noremoteplayback\"),e.appendChild(a),this.video=a;let n=globalThis.ManagedMediaSource||MediaSource,i=new n;this.ms=i,this.opened=new Promise((u,s)=>{let r=setTimeout(()=>s(new k(\"mse-open-timeout\",\"MediaSource \\u672A\\u80FD\\u6253\\u5F00\",!0)),1e4);this.on(i,\"sourceopen\",()=>{clearTimeout(r),u()})}),this.opened.catch(()=>{}),this.url=URL.createObjectURL(i),a.src=this.url;let l=this.d.events;this.on(a,\"waiting\",()=>{a.seeking||l.onWaiting(\"waiting\")}),this.on(a,\"playing\",()=>{this.ended=!1,l.onPlaying()}),this.on(a,\"pause\",()=>{!a.ended&&!this.destroyed&&l.onPaused()}),this.on(a,\"ended\",()=>{this.ended=!0,l.onEnded()}),this.on(a,\"loadeddata\",()=>this.sendFirstFrame()),this.on(a,\"canplay\",()=>this.sendFirstFrame()),this.on(a,\"error\",()=>{let u=a.error;if(!u||this.destroyed)return;let s=u.code;s!==1&&(this.d.diagnostics.metrics.decodeFailures++,l.onError(new k(s===4?\"codec-unsupported\":s===3?\"decode-error\":\"media-error\",`\\u5A92\\u4F53\\u5143\\u7D20\\u9519\\u8BEF (code ${s})${u.message?\"\\uFF1A\"+u.message:\"\"}`,s!==4,u),!0))})}sendFirstFrame(){this.firstFrameSent||!this.video||this.video.readyState<2||(this.firstFrameSent=!0,this.d.events.onFirstFrame())}async init(e){let{plan:a,demuxer:n}=this.d;if(!this.video||!this.ms)throw new k(\"not-prepared\",\"MSE \\u540E\\u7AEF\\u5C1A\\u672A prepare\");await this.opened;let i=this.ms,l=[];if(a.videoTrackId!==void 0&&l.push(n.getTrack(a.videoTrackId)),a.audioTrackId!==void 0&&l.push(n.getTrack(a.audioTrackId)),!l.length)throw new k(\"no-playable-track\",\"\\u6CA1\\u6709\\u53EF\\u64AD\\u653E\\u7684\\u8F68\\u9053\");let u=l.reduce((r,o)=>r+(o.info.bitrate||0),0)||n.info.fileSize*8/Math.max(1,n.info.duration);this.buf=new Qu({bitrate:u,memoryGB:this.d.memoryGB});for(let r of l){let o=Jo(r.info);if(!MediaSource.isTypeSupported(o))throw new k(\"codec-unsupported\",`MSE \\u4E0D\\u652F\\u6301 ${o}`,!1);let d=i.addSourceBuffer(o),h=new Xu(d,r.info.kind);await h.append(pp(r)),await h.setTimestampOffset(r.time.timestampOffset),this.cursors.push({track:r,q:h,next:0,appendedEnd:0,seq:0,fragments:0})}if(isFinite(n.info.duration)&&n.info.duration>0)try{i.duration=n.info.duration}catch{}this.d.events.onMetadata?.();let s=Math.max(0,Math.min(e,Math.max(0,n.info.duration-.1)));this.position(s),this.timer=setInterval(()=>this.tick(),250),this.video.volume=this.volume,this.video.muted=this.muted,s>0&&(this.video.currentTime=s),this.kick(),await this.waitForData(s,25e3,()=>this.destroyed)}position(e){let a=this.cursors.find(i=>i.track.info.kind===\"video\"),n=a?Ma.locate(a.track,e):null;for(let i of this.cursors){let l=i===a?n:Ma.locateAt(i.track,n?Math.min(n.time,e):e);i.next=l.index,i.appendedEnd=Math.max(0,l.time)}}async waitForData(e,a,n){let i=this.video,l=Date.now();for(;;){if(n()||i.readyState>=2&&this.isBuffered(i.currentTime||e))return;if(Date.now()-l>a)throw new k(\"data-timeout\",`\\u7B49\\u5F85\\u5A92\\u4F53\\u6570\\u636E\\u8D85\\u8FC7 ${Math.round(a/1e3)} \\u79D2`,!0);await tc(40)}}isBuffered(e,a=.05){return this.cursors.length?this.cursors.every(n=>n.q.ranges().some(i=>e>=i.start-.1&&e<i.end-a)):!1}kick(){this.destroyed||this.pump()}async pump(){if(this.pumping){this.pumpAgain=!0;return}this.pumping=!0;try{do this.pumpAgain=!1,await this.pumpOnce();while(this.pumpAgain&&!this.destroyed)}finally{this.pumping=!1}}async pumpOnce(){let e=this.fillGen,a=this.video,n=this.ms;if(!(!a||!n)){for(;!this.destroyed&&e===this.fillGen;){let i=a.currentTime,l=this.cursors.filter(r=>r.next<r.track.index.count&&r.appendedEnd-i<this.buf.aheadSec);if(!l.length)break;let u=l.reduce((r,o)=>r.appendedEnd<=o.appendedEnd?r:o),s=u.appendedEnd-i;try{await this.appendNext(u,e,s<4?1:3),this.failures=0,this.buf.relax()}catch(r){if(this.destroyed||e!==this.fillGen||Ea(r)||r instanceof k&&(r.code===\"aborted\"||r.code===\"destroyed\"))return;if(r instanceof k&&r.code===\"quota-exceeded\"){this.buf.onQuotaExceeded(),await this.buf.evictBehind(this.cursors.map(h=>h.q),a.currentTime,e);continue}let o=!(r instanceof k)||r.retriable||r.retriable===!0,d=r instanceof k?r:new k(\"network-error\",String(r?.message||r),!0,r);if(!o||++this.failures>3){this.d.events.onError(d,!0);return}this.d.events.onError(d,!1),await tc(500*this.failures)}}!this.destroyed&&e===this.fillGen&&this.maybeEnd()}}async appendNext(e,a,n){let i=e.track.index,l=e.next,u=e.fragments<2?1:2,s=i.spanEnd(l,u,2*1024*1024,e.track.time),r=await this.d.demuxer.readSamples(e.track.info.id,l,s,{priority:n,generation:this.d.session.seekGeneration,signal:this.d.session.signal});if(this.destroyed||a!==this.fillGen)return;let o=yp(e.track,++e.seq,l,s,r);if(await e.q.append(o,a),this.destroyed||a!==this.fillGen)return;e.next=s,e.fragments++;let d=s-1;e.appendedEnd=e.track.time.toSec(i.dts[d]+i.dur[d]),this.sendFirstFrame()}maybeEnd(){let e=this.ms;if(!(!e||e.readyState!==\"open\")&&this.cursors.every(a=>a.next>=a.track.index.count)&&this.cursors.every(a=>!a.q.sb.updating&&a.q.pending===0))try{e.endOfStream()}catch{}}tick(){let e=this.video;if(!(!e||this.destroyed)){if(this.tickCount++,!e.seeking&&e.readyState<3&&e.buffered.length)for(let a=0;a<e.buffered.length;a++){let n=e.buffered.start(a),i=e.buffered.end(a);if(e.currentTime<n&&n-e.currentTime<.5&&i-n>.1){e.currentTime=n+.001;break}}this.tickCount%8===0&&!e.seeking&&this.buf.evictBehind(this.cursors.map(a=>a.q),e.currentTime,this.fillGen),this.kick()}}async play(){if(!this.video)throw new k(\"not-prepared\",\"\\u64AD\\u653E\\u5668\\u672A\\u5C31\\u7EEA\");return this.ended&&(this.ended=!1,await this.seek(0,this.d.session.bumpSeek())),this.video.play()}pause(){this.video?.pause()}async seek(e,a){let n=this.video;if(!n||this.destroyed||!this.cursors.length)return;this.latestSeek=a;let i=()=>this.destroyed||a!==this.latestSeek||!this.d.session.isCurrentSeek(a),l=this.d.demuxer.info.duration,u=Math.max(0,Math.min(e,Math.max(0,l-.05)));this.fillGen++,this.d.loader.cancelObsolete(a);for(let d of this.cursors)d.q.dropPending(this.fillGen);let s=Math.min(...this.cursors.map(d=>d.appendedEnd));if(this.cursors.every(d=>d.q.ranges().some(h=>u>=h.start-.1&&u<h.end-.05&&h.end>=s-.5)))n.currentTime=u;else{for(let h of this.cursors)h.q.abortCurrent();if(await Promise.all(this.cursors.map(h=>h.q.whenIdle())),i())return;let d=isFinite(l)&&l>0?l:1e9;try{await Promise.all(this.cursors.map(h=>h.q.ranges().length?h.q.remove(0,d,this.fillGen):Promise.resolve()))}catch(h){if(i())return;throw h}if(i())return;this.position(u),this.ended=!1,n.currentTime=u}this.fillGen++,this.kick();let o=Date.now();for(;;){if(i())return;if(!n.seeking&&n.readyState>=2&&this.isBuffered(u))break;if(Date.now()-o>2e4)throw new k(\"seek-timeout\",\"Seek \\u8D85\\u65F6\\uFF08\\u6570\\u636E\\u672A\\u80FD\\u53CA\\u65F6\\u5230\\u8FBE\\uFF09\",!0);await tc(30)}this.d.events.onSeeked(a)}setVolume(e){this.volume=e,this.video&&(this.video.volume=e)}setMuted(e){this.muted=e,this.video&&(this.video.muted=e)}setPlaybackRate(e){this.rate=e,this.video&&(this.video.playbackRate=e)}getCurrentTime(){return this.video?.currentTime??0}getBuffered(){let e=this.video,a=[];if(!e)return a;try{for(let n=0;n<e.buffered.length;n++)a.push({start:e.buffered.start(n),end:e.buffered.end(n)})}catch{}return a}getStats(){let e=this.video,a=e&&e.getVideoPlaybackQuality?.()||null;return{backend:\"mse\",aheadTargetSec:Math.round(this.buf?.aheadSec??0),behindSec:this.buf?.behindSec??0,appendedBytes:this.cursors.reduce((n,i)=>n+i.q.appendedBytes,0),fragments:this.cursors.reduce((n,i)=>n+i.fragments,0),quotaErrors:this.cursors.reduce((n,i)=>n+i.q.quotaErrors,0),readyState:e?.readyState??-1,droppedFrames:a?a.droppedVideoFrames:0,rate:this.rate}}async destroy(){if(this.destroyed)return;this.destroyed=!0,this.fillGen++,this.timer&&(clearInterval(this.timer),this.timer=null);for(let[n,i,l]of this.listeners)n.removeEventListener(i,l);this.listeners=[];for(let n of this.cursors)n.q.destroy();let e=this.video,a=this.ms;try{e?.pause()}catch{}if(a&&a.readyState===\"open\")for(let n of this.cursors)try{a.removeSourceBuffer(n.q.sb)}catch{}if(e){try{e.removeAttribute(\"src\"),e.load()}catch{}e.remove()}this.url&&(URL.revokeObjectURL(this.url),this.url=\"\"),this.cursors=[],this.video=null,this.ms=null}};var Ku=class{constructor(e,a,n=globalThis.AudioDecoder){f(this,\"sink\",e);f(this,\"onError\",a);f(this,\"Ctor\",n);f(this,\"decoder\",null);f(this,\"cfg\",null);f(this,\"dropBefore\",-1/0);f(this,\"live\",0);f(this,\"closedData\",0);f(this,\"decodeErrors\",0);f(this,\"closed\",!1)}async configure(e){if(this.cfg=e,!(await this.Ctor.isConfigSupported(e)).supported)throw new k(\"codec-unsupported\",`WebCodecs \\u4E0D\\u652F\\u6301\\u97F3\\u9891\\u914D\\u7F6E ${e.codec}`,!1);this.create()}create(){this.decoder=new this.Ctor({output:e=>{if(this.live++,this.closed||e.timestamp+(e.duration||0)<this.dropBefore){try{e.close()}finally{this.live--,this.closedData++}return}try{this.sink(e)}finally{this.live--,this.closedData++}},error:e=>{this.decodeErrors++,this.onError(new k(\"decode-error\",`AudioDecoder \\u9519\\u8BEF\\uFF1A${e.message}`,!0,e))}}),this.decoder.configure(this.cfg)}get queueSize(){return this.decoder?this.decoder.decodeQueueSize:0}decode(e){!this.decoder||this.decoder.state!==\"configured\"||this.decoder.decode(e)}async flush(){this.decoder&&this.decoder.state===\"configured\"&&await this.decoder.flush()}reset(e){if(this.dropBefore=e*1e6,!this.closed)try{this.decoder&&this.decoder.state!==\"closed\"?(this.decoder.reset(),this.decoder.configure(this.cfg)):this.create()}catch{try{this.decoder?.close()}catch{}this.create()}}close(){if(!this.closed){this.closed=!0;try{this.decoder&&this.decoder.state!==\"closed\"&&this.decoder.close()}catch{}this.decoder=null}}};var Wi=class{constructor(){f(this,\"base\",0);f(this,\"at\",0);f(this,\"rate\",1);f(this,\"running\",!1)}now(){return this.running?this.base+(performance.now()-this.at)/1e3*this.rate:this.base}start(e){this.base=e,this.at=performance.now(),this.running=!0}hold(){this.base=this.now(),this.running=!1}setRate(e){let a=this.now();this.rate=e,this.base=a,this.at=performance.now()}seekTo(e){this.base=e,this.at=performance.now()}},$v=.5,Ju=class{constructor(){f(this,\"ctx\");f(this,\"gain\");f(this,\"queue\",[]);f(this,\"scheduled\",new Set);f(this,\"anchorCtx\",0);f(this,\"anchorMedia\",0);f(this,\"rate\",1);f(this,\"running\",!1);f(this,\"pausedAt\",0);f(this,\"timer\",null);f(this,\"closed\",!1);f(this,\"liveAudioData\",0);f(this,\"closedAudioData\",0);f(this,\"dropped\",0);let e=globalThis.AudioContext||globalThis.webkitAudioContext;this.ctx=new e({latencyHint:\"playback\"}),this.gain=this.ctx.createGain(),this.gain.connect(this.ctx.destination),this.timer=setInterval(()=>this.tick(),50)}now(){return this.running?this.anchorMedia+Math.max(0,this.ctx.currentTime-this.anchorCtx)*this.rate:this.pausedAt}async start(e){if(!this.closed){try{this.ctx.state!==\"running\"&&await this.ctx.resume()}catch{}this.stopScheduled(),this.anchorCtx=this.ctx.currentTime+.05,this.anchorMedia=e,this.pausedAt=e,this.running=!0,this.tick()}}hold(){this.running&&(this.pausedAt=this.now(),this.running=!1,this.stopScheduled())}setRate(e){let a=this.now(),n=this.running;this.rate=e,n&&(this.stopScheduled(),this.anchorCtx=this.ctx.currentTime+.02,this.anchorMedia=a)}setVolume(e,a){this.gain.gain.value=a?0:e}setPosition(e){this.pausedAt=e,this.running&&(this.stopScheduled(),this.anchorCtx=this.ctx.currentTime+.05,this.anchorMedia=e)}push(e){this.liveAudioData++;try{let a=e.numberOfFrames,n=e.numberOfChannels;if(this.closed||a===0)return;let i=this.ctx.createBuffer(n,a,e.sampleRate);for(let l=0;l<n;l++){let u=new Float32Array(a);e.copyTo(u,{planeIndex:l,format:\"f32-planar\"}),i.copyToChannel(u,l)}this.queue.push({ts:e.timestamp/1e6,dur:a/e.sampleRate,buf:i})}finally{e.close(),this.liveAudioData--,this.closedAudioData++}this.tick()}queuedSeconds(){let e=0;for(let a of this.queue)e+=a.dur;return e}lastQueuedEnd(){let e=this.queue[this.queue.length-1];return e?e.ts+e.dur:0}flush(){this.queue=[],this.stopScheduled()}tick(){if(this.closed||!this.running)return;let e=this.ctx.currentTime;for(;this.queue.length;){let a=this.queue[0],n=this.anchorCtx+(a.ts-this.anchorMedia)/this.rate;if(n+a.dur/this.rate<e){this.queue.shift(),this.dropped++;continue}if(n>e+$v)break;this.queue.shift();let l=this.ctx.createBufferSource();l.buffer=a.buf,l.playbackRate.value=this.rate,l.connect(this.gain);let u={node:l,ts:a.ts};this.scheduled.add(u),l.onended=()=>{this.scheduled.delete(u);try{l.disconnect()}catch{}},n>=e?l.start(n):l.start(e,(e-n)*this.rate)}}stopScheduled(){for(let e of this.scheduled){e.node.onended=null;try{e.node.stop()}catch{}try{e.node.disconnect()}catch{}}this.scheduled.clear()}async destroy(){if(!this.closed){this.closed=!0,this.timer&&clearInterval(this.timer),this.timer=null,this.stopScheduled(),this.queue=[];try{this.gain.disconnect()}catch{}try{await this.ctx.close()}catch{}}}};var Fu=class{constructor(e,a,n,i,l){f(this,\"demuxer\",e);f(this,\"getGen\",i);f(this,\"signal\",l);f(this,\"v\",null);f(this,\"a\",null);a!==void 0&&(this.v={t:e.getTrack(a),next:0}),n!==void 0&&(this.a={t:e.getTrack(n),next:0})}get hasVideo(){return!!this.v}get hasAudio(){return!!this.a}get videoEof(){return!this.v||this.v.next>=this.v.t.index.count}get audioEof(){return!this.a||this.a.next>=this.a.t.index.count}get videoTrack(){return this.v?.t}get audioTrack(){return this.a?.t}position(e){let a=e;if(this.v){let n=Ma.locate(this.v.t,e);this.v.next=n.index,a=n.time}return this.a&&(this.a.next=Ma.locateAt(this.a.t,e).index),{videoStart:a}}async nextVideo(e,a=1){let n=this.v;if(!n||this.videoEof)return[];let i=n.next,l=Math.min(n.t.index.count,i+e),u=await this.demuxer.readSamples(n.t.info.id,i,l,{priority:a,generation:this.getGen(),signal:this.signal()});return n.next=Math.max(n.next,l),u.map(s=>new EncodedVideoChunk({type:s.isKeyFrame?\"key\":\"delta\",timestamp:Math.round(s.timestamp*1e6),duration:Math.round(s.duration*1e6),data:s.data}))}async nextAudio(e,a=1){let n=this.a;if(!n||this.audioEof)return[];let i=n.next,l=Math.min(n.t.index.count,i+e),u=await this.demuxer.readSamples(n.t.info.id,i,l,{priority:a,generation:this.getGen(),signal:this.signal()});return n.next=Math.max(n.next,l),u.map(s=>new EncodedAudioChunk({type:\"key\",timestamp:Math.round(s.timestamp*1e6),duration:Math.round(s.duration*1e6),data:s.data}))}};var Pu=class{constructor(e,a,n,i,l=350){f(this,\"clock\",e);f(this,\"vdm\",a);f(this,\"renderer\",n);f(this,\"hooks\",i);f(this,\"starveMs\",l);f(this,\"raf\",0);f(this,\"interval\",null);f(this,\"starvedSince\",0);f(this,\"starved\",!1);f(this,\"firstSent\",!1);f(this,\"needStill\",!0);f(this,\"presented\",0);f(this,\"videoDone\",!1);f(this,\"stopped\",!1);f(this,\"onVis\",()=>this.restart());f(this,\"loop\",()=>{this.stopped||(this.step(!0),this.raf=requestAnimationFrame(this.loop))});document.addEventListener(\"visibilitychange\",this.onVis),this.restart()}restart(){this.stopped||(cancelAnimationFrame(this.raf),this.interval&&(clearInterval(this.interval),this.interval=null),document.hidden?this.interval=setInterval(()=>this.step(!1),250):this.loop())}resetStill(){this.needStill=!0,this.starved=!1,this.starvedSince=0}step(e){let a=this.vdm;if(!a)return;if(this.clock.running){let i=this.clock.now(),l=a.takeDue(i);if(l){try{e&&(this.renderer?.draw(l),this.presented++,this.sendFirst())}finally{a.release(l)}this.starvedSince=0,this.starved&&(this.starved=!1,this.hooks.onResumed())}else if(!this.videoDone&&a.ready===0){let u=performance.now();this.starvedSince?!this.starved&&u-this.starvedSince>this.starveMs&&(this.starved=!0,this.hooks.onStarved()):this.starvedSince=u}else this.starved&&a.ready>0&&(this.starved=!1,this.starvedSince=0,this.hooks.onResumed())}else if(this.needStill&&a.ready>0&&e){let i=a.frames.shift();try{this.renderer?.draw(i),this.presented++,this.sendFirst()}finally{a.release(i)}this.needStill=!1}}get hasFrame(){return(this.vdm?.ready??0)>0||this.presented>0}sendFirst(){this.firstSent||(this.firstSent=!0,this.hooks.onFirstFrame())}destroy(){this.stopped||(this.stopped=!0,cancelAnimationFrame(this.raf),this.interval&&clearInterval(this.interval),document.removeEventListener(\"visibilitychange\",this.onVis))}};var $u=class{constructor(e,a=12,n=globalThis.VideoDecoder){f(this,\"onError\",e);f(this,\"maxFrames\",a);f(this,\"Ctor\",n);f(this,\"decoder\",null);f(this,\"cfg\",null);f(this,\"frames\",[]);f(this,\"dropBefore\",-1/0);f(this,\"live\",0);f(this,\"closedFrames\",0);f(this,\"dropped\",0);f(this,\"decodeErrors\",0);f(this,\"closed\",!1)}async configure(e){if(this.cfg=e,!(await this.Ctor.isConfigSupported(e)).supported)throw new k(\"codec-unsupported\",`WebCodecs \\u4E0D\\u652F\\u6301\\u89C6\\u9891\\u914D\\u7F6E ${e.codec}`,!1);this.create()}create(){this.decoder=new this.Ctor({output:e=>this.onOutput(e),error:e=>{this.decodeErrors++,this.onError(new k(\"decode-error\",`VideoDecoder \\u9519\\u8BEF\\uFF1A${e.message}`,!0,e))}}),this.decoder.configure(this.cfg)}onOutput(e){if(this.live++,this.closed||e.timestamp<this.dropBefore){this.release(e),this.dropped+=this.closed?0:1;return}for(this.frames.push(e);this.frames.length>this.maxFrames;)this.release(this.frames.shift()),this.dropped++}release(e){try{e.close()}finally{this.live--,this.closedFrames++}}get queueSize(){return this.decoder?this.decoder.decodeQueueSize:0}get ready(){return this.frames.length}decode(e){!this.decoder||this.decoder.state!==\"configured\"||this.decoder.decode(e)}async flush(){this.decoder&&this.decoder.state===\"configured\"&&await this.decoder.flush()}takeDue(e){let a=e*1e6,n=-1;for(let i=0;i<this.frames.length&&this.frames[i].timestamp<=a;i++)n=i;if(n<0)return null;for(let i=0;i<n;i++)this.release(this.frames.shift()),this.dropped++;return this.frames.shift()}peekTimestamp(){return this.frames.length?this.frames[0].timestamp/1e6:null}clearFrames(){for(;this.frames.length;)this.release(this.frames.shift())}reset(e){if(this.clearFrames(),this.dropBefore=e*1e6,!this.closed)try{this.decoder&&this.decoder.state!==\"closed\"?(this.decoder.reset(),this.decoder.configure(this.cfg)):this.create()}catch{try{this.decoder?.close()}catch{}this.create()}}close(){if(!this.closed){this.closed=!0,this.clearFrames();try{this.decoder&&this.decoder.state!==\"closed\"&&this.decoder.close()}catch{}this.decoder=null}}};var Wu=class{constructor(e){f(this,\"canvas\");f(this,\"ctx\");f(this,\"frames\",0);this.canvas=document.createElement(\"canvas\"),this.canvas.className=\"gpp-video gpp-canvas\",this.ctx=this.canvas.getContext(\"2d\",{alpha:!1,desynchronized:!0}),e.appendChild(this.canvas)}draw(e){let a=this.ctx;if(!a)return;let n=e.displayWidth||e.codedWidth,i=e.displayHeight||e.codedHeight;(this.canvas.width!==n||this.canvas.height!==i)&&(this.canvas.width=n,this.canvas.height=i),a.drawImage(e,0,0,n,i),this.frames++}clear(){this.ctx?.clearRect(0,0,this.canvas.width,this.canvas.height)}destroy(){this.canvas.width=0,this.canvas.height=0,this.canvas.remove(),this.ctx=null}};var Iu=t=>new Promise(e=>setTimeout(e,t)),vp=8,gp=12,Wv=3,ts=class{constructor(e){f(this,\"d\",e);f(this,\"type\",\"webcodecs\");f(this,\"container\",null);f(this,\"renderer\",null);f(this,\"audio\",null);f(this,\"clock\",new Wi);f(this,\"vdm\",null);f(this,\"adm\",null);f(this,\"adapter\");f(this,\"sync\",null);f(this,\"fillGen\",0);f(this,\"destroyed\",!1);f(this,\"wantPlaying\",!1);f(this,\"held\",!1);f(this,\"position\",0);f(this,\"duration\",0);f(this,\"volume\",1);f(this,\"muted\",!1);f(this,\"rate\",1);f(this,\"timer\",null);f(this,\"firstFrame\",!1);f(this,\"ended\",!1);f(this,\"latestSeek\",0);f(this,\"feedErrors\",0);f(this,\"videoFlushed\",!1);f(this,\"audioFlushed\",!1)}prepare(e){if(this.container=e,this.d.plan.audioTrackId!==void 0)try{this.audio=new Ju,this.clock=this.audio}catch{this.audio=null}}async init(e){let{plan:a,demuxer:n,events:i}=this.d;if(!this.container)throw new k(\"not-prepared\",\"WebCodecs \\u540E\\u7AEF\\u5C1A\\u672A prepare\");this.duration=n.info.duration,this.adapter=new Fu(n,a.videoTrackId,a.audioTrackId,()=>this.d.session.seekGeneration,()=>this.d.session.signal);let l=o=>{this.d.diagnostics.metrics.decodeFailures++,i.onError(o,!0)},u=this.adapter.videoTrack;if(u){this.renderer=new Wu(this.container),this.vdm=new $u(l,gp+8);let o=u.info.codec;await this.vdm.configure({codec:o.codec,codedWidth:u.info.width,codedHeight:u.info.height,description:o.family===\"h264\"||o.family===\"hevc\"?o.description:void 0,optimizeForLatency:!0,hardwareAcceleration:\"no-preference\"})}let s=this.adapter.audioTrack;if(s&&this.audio){let o=s.info.codec;this.adm=new Ku(d=>this.audio.push(d),l),await this.adm.configure({codec:o.codec,sampleRate:s.info.sampleRate||44100,numberOfChannels:s.info.channels||2,description:o.description})}if(this.audio?.setVolume(this.volume,this.muted),!this.vdm&&!this.adm)throw new k(\"no-playable-track\",\"\\u6CA1\\u6709\\u53EF\\u89E3\\u7801\\u7684\\u8F68\\u9053\");this.sync=new Pu(this.clock,this.vdm,this.renderer,{onFirstFrame:()=>{this.firstFrame||(this.firstFrame=!0,i.onFirstFrame())},onStarved:()=>{this.held=!0,this.clock.hold(),i.onWaiting(\"starved\")},onResumed:()=>{}}),i.onMetadata?.(),this.positionTo(Math.max(0,Math.min(e,Math.max(0,this.duration-.1)))),this.timer=setInterval(()=>this.tick(),100),this.feed(this.fillGen);let r=Date.now();for(;!this.destroyed&&!(this.vdm?this.sync.presented>0||this.vdm.ready>0:this.audio.queuedSeconds()>.1);){if(Date.now()-r>25e3)throw new k(\"data-timeout\",\"\\u7B49\\u5F85\\u9996\\u5E27\\u8D85\\u8FC7 25 \\u79D2\",!0);await Iu(30)}!this.vdm&&!this.firstFrame&&(this.firstFrame=!0,i.onFirstFrame())}positionTo(e){let{videoStart:a}=this.adapter.position(e);this.position=e,this.videoFlushed=this.audioFlushed=!1,this.vdm?.reset(e),this.adm?.reset(e),this.audio?.flush(),this.audio?.setPosition(e),this.clock instanceof Wi&&this.clock.seekTo(e),this.sync?.resetStill()}async feed(e){let a=this.adapter;for(;!this.destroyed&&e===this.fillGen;){let n=!1;try{let i=this.vdm,l=this.adm,u=i&&i.ready<3?6:8;if(i&&!a.videoEof&&i.queueSize<vp&&i.ready+i.queueSize+u<=gp){let s=i.ready<3,r=await a.nextVideo(u,s?1:3);if(this.destroyed||e!==this.fillGen)return;for(let o of r)i.decode(o);n=r.length>0,a.videoEof&&!this.videoFlushed&&(this.videoFlushed=!0,i.flush().then(()=>{e===this.fillGen&&this.sync&&(this.sync.videoDone=!0)},()=>{}))}if(l&&this.audio&&!a.audioEof&&l.queueSize<vp&&this.audio.queuedSeconds()<Wv){let s=await a.nextAudio(24,this.audio.queuedSeconds()<.5?1:3);if(this.destroyed||e!==this.fillGen)return;for(let r of s)l.decode(r);n=n||s.length>0,a.audioEof&&!this.audioFlushed&&(this.audioFlushed=!0,l.flush().catch(()=>{}))}this.feedErrors=0}catch(i){if(this.destroyed||e!==this.fillGen||Ea(i))return;let l=i instanceof k?i:new k(\"network-error\",String(i?.message||i),!0,i);if(++this.feedErrors>3||!l.retriable){this.d.events.onError(l,!0);return}this.d.events.onError(l,!1),await Iu(500*this.feedErrors)}n||await Iu(15)}}tick(){if(this.destroyed)return;let e=this.currentTime();if(this.held&&this.wantPlaying){let a=!this.vdm||this.vdm.ready>=2||this.sync?.videoDone,n=!this.audio||this.audio.queuedSeconds()>=.25||this.adapter.audioEof;a&&n&&(this.held=!1,this.clock.start(this.position),this.sync&&(this.sync.starved=!1),this.d.events.onPlaying())}this.clock.running&&(this.position=e),this.wantPlaying&&!this.held&&this.adapter.videoEof&&this.adapter.audioEof&&e>=this.duration-.05&&!this.ended&&(this.ended=!0,this.wantPlaying=!1,this.clock.hold(),this.d.events.onEnded()),!this.vdm&&this.wantPlaying&&this.adapter.audioEof&&this.audio&&this.audio.queuedSeconds()===0&&!this.ended&&e>0&&(this.ended=!0,this.wantPlaying=!1,this.clock.hold(),this.d.events.onEnded())}currentTime(){return Math.min(this.clock.now(),this.duration||1/0)}async play(){if(this.destroyed)throw new k(\"destroyed\",\"\\u64AD\\u653E\\u5668\\u5DF2\\u5173\\u95ED\");this.ended&&(this.ended=!1,await this.seek(0,this.d.session.bumpSeek())),this.wantPlaying=!0,this.held=!1,await this.clock.start(this.position),this.d.events.onPlaying()}pause(){this.wantPlaying=!1,this.position=this.currentTime(),this.clock.hold(),this.d.events.onPaused()}async seek(e,a){if(this.destroyed)return;this.latestSeek=a;let n=()=>this.destroyed||a!==this.latestSeek||!this.d.session.isCurrentSeek(a),i=Math.max(0,Math.min(e,Math.max(0,this.duration-.05))),l=this.wantPlaying;this.fillGen++,this.d.loader.cancelObsolete(a),this.clock.hold(),this.ended=!1,this.held=!1,this.positionTo(i);let u=this.fillGen;this.feed(u);let s=Date.now();for(;!n();){let r=!this.vdm||(this.sync?.presented??0)>0&&!this.sync.needStill||this.vdm.ready>0||this.adapter.videoEof,o=!this.audio||this.audio.queuedSeconds()>.1||this.adapter.audioEof;if(r&&o)break;if(Date.now()-s>2e4)throw new k(\"seek-timeout\",\"Seek \\u8D85\\u65F6\\uFF08\\u89E3\\u7801\\u6570\\u636E\\u672A\\u80FD\\u53CA\\u65F6\\u5C31\\u7EEA\\uFF09\",!0);await Iu(25)}n()||(l&&await this.clock.start(i),this.d.events.onSeeked(a))}setVolume(e){this.volume=e,this.audio?.setVolume(e,this.muted)}setMuted(e){this.muted=e,this.audio?.setVolume(this.volume,e)}setPlaybackRate(e){this.rate=e,this.clock.setRate(e)}getCurrentTime(){return this.currentTime()}getBuffered(){let e=this.currentTime(),a=this.audio?Math.max(e,this.audio.lastQueuedEnd()):e+(this.vdm?.ready||0)/30;return a>e?[{start:e,end:a}]:[]}getStats(){return{backend:\"webcodecs\",videoQueue:this.vdm?.queueSize??0,readyFrames:this.vdm?.ready??0,liveVideoFrames:this.vdm?.live??0,closedVideoFrames:this.vdm?.closedFrames??0,droppedFrames:this.vdm?.dropped??0,liveAudioData:this.audio?.liveAudioData??0,closedAudioData:this.audio?.closedAudioData??0,audioQueueSec:Number((this.audio?.queuedSeconds()??0).toFixed(2)),presented:this.sync?.presented??0,rate:this.rate}}async destroy(){this.destroyed||(this.destroyed=!0,this.fillGen++,this.timer&&clearInterval(this.timer),this.timer=null,this.sync?.destroy(),this.sync=null,this.clock.hold(),this.vdm?.close(),this.adm?.close(),this.renderer?.destroy(),await this.audio?.destroy(),this.vdm=null,this.adm=null,this.renderer=null,this.audio=null,this.container=null)}};var Ii=class Ii{static planFor(e,a){let n=e.video,i=a===\"mse\"?\"mse\":\"webcodecs\",l=e.audioCandidates.find(r=>r[i]),u=!!n&&n[i],s=e.audioCandidates.length>0;return u&&(!s||l)?{backend:a,mode:\"full\",videoTrackId:n.track.id,audioTrackId:l?.track.id,reasons:[],alternatives:e.plan.alternatives}:u&&s&&!l?{backend:a,mode:\"video-only\",videoTrackId:n.track.id,reasons:[\"\\u97F3\\u9891\\u7F16\\u7801\\u5728\\u8BE5\\u540E\\u7AEF\\u4E0D\\u53D7\\u652F\\u6301\\uFF1A\\u4EC5\\u64AD\\u653E\\u753B\\u9762\"],alternatives:e.plan.alternatives}:!n&&l?{backend:a,mode:\"full\",audioTrackId:l.track.id,reasons:[],alternatives:e.plan.alternatives}:!u&&l?{backend:a,mode:\"audio-only\",audioTrackId:l.track.id,reasons:[\"\\u89C6\\u9891\\u7F16\\u7801\\u5728\\u8BE5\\u540E\\u7AEF\\u4E0D\\u53D7\\u652F\\u6301\\uFF1A\\u4EC5\\u64AD\\u653E\\u97F3\\u9891\"],alternatives:e.plan.alternatives}:null}static available(e){return[\"mse\",\"webcodecs\"].filter(a=>Ii.planFor(e,a)?.mode===\"full\")}static fallbackFor(e,a){return Ii.available(e).find(n=>n!==a)||null}};f(Ii,\"defaultFactory\",(e,a)=>e===\"mse\"?new Zu(a):new ts(a));var Aa=Ii;var bp=0,tl=class{constructor(){f(this,\"id\");f(this,\"requestGeneration\",0);f(this,\"seekGeneration\",0);f(this,\"ctrl\",new AbortController);f(this,\"_active\",!0);bp++,this.id=`ps${Date.now().toString(36)}${bp.toString(36)}${Math.floor(Math.random()*1679616).toString(36)}`}get active(){return this._active}get signal(){return this.ctrl.signal}bumpSeek(){return++this.seekGeneration}bumpRequest(){return++this.requestGeneration}guard(){let e=this.requestGeneration;return()=>this._active&&e===this.requestGeneration}isCurrentSeek(e){return this._active&&e===this.seekGeneration}invalidate(){this._active&&(this._active=!1,this.ctrl.abort())}};function Iv(t,e,a){if(t===\"destroyed\")return null;if(e===\"CLOSE\")return\"destroyed\";if(e===\"OPEN\")return\"initializing\";if(e===\"UNSUPPORTED\")return\"unsupported\";if((e===\"DECODE_ERROR\"||e===\"NETWORK_ERROR\")&&t!==\"idle\")return\"error\";if(e===\"SWITCH_BACKEND\"&&t!==\"idle\")return\"switching-backend\";if(e===\"RETRY\")return t===\"error\"||t===\"unsupported\"?\"initializing\":null;switch(t){case\"idle\":return null;case\"initializing\":return e===\"LOAD_METADATA\"?\"loading-metadata\":e===\"METADATA_READY\"?\"loading-first-frame\":null;case\"loading-metadata\":return e===\"METADATA_READY\"?\"loading-first-frame\":null;case\"loading-first-frame\":return e===\"FIRST_FRAME\"?\"ready\":e===\"PLAY_STARTED\"?\"playing\":e===\"PAUSE\"?\"paused\":e===\"SEEK_START\"?\"seeking\":null;case\"ready\":return e===\"PLAY_STARTED\"?\"playing\":e===\"SEEK_START\"?\"seeking\":e===\"PAUSE\"?\"paused\":null;case\"playing\":return e===\"WAITING\"?\"buffering\":e===\"PAUSE\"?\"paused\":e===\"SEEK_START\"?\"seeking\":e===\"ENDED\"?\"paused\":null;case\"buffering\":return e===\"PLAY_STARTED\"?\"playing\":e===\"PAUSE\"?\"paused\":e===\"SEEK_START\"?\"seeking\":e===\"ENDED\"?\"paused\":null;case\"seeking\":return e===\"SEEK_DONE\"?a.wantPlay?\"playing\":\"paused\":e===\"SEEK_START\"?\"seeking\":null;case\"paused\":return e===\"PLAY_STARTED\"?\"playing\":e===\"SEEK_START\"?\"seeking\":null;case\"switching-backend\":return e===\"SWITCH_DONE\"?\"loading-first-frame\":null;case\"error\":case\"unsupported\":return e===\"SWITCH_BACKEND\"?\"switching-backend\":null;default:return null}}var es=class{constructor(e){f(this,\"onChange\",e);f(this,\"state\",\"idle\");f(this,\"ctx\",{wantPlay:!1});f(this,\"ignored\",[])}dispatch(e){let a=Iv(this.state,e,this.ctx);if(a===null)return this.ignored.length>50&&this.ignored.shift(),this.ignored.push(`${this.state}\\xD7${e}`),this.state;if(a!==this.state){let n=this.state;this.state=a,this.onChange(a,n,e)}return this.state}};var ec=(t,e,a)=>Math.min(a,Math.max(e,t)),as=class{constructor(e={}){f(this,\"session\",new tl);f(this,\"diag\",new Pi(this.session.id));f(this,\"machine\");f(this,\"backend\",null);f(this,\"loader\",null);f(this,\"deps\",null);f(this,\"seekMgr\",null);f(this,\"container\",null);f(this,\"source\",null);f(this,\"report\",null);f(this,\"plan\",null);f(this,\"info\",null);f(this,\"file\",null);f(this,\"error\",null);f(this,\"wantPlay\",!1);f(this,\"backendReady\",!1);f(this,\"pendingSeek\",null);f(this,\"lastTime\",0);f(this,\"autoplayBlocked\",!1);f(this,\"notice\",\"\");f(this,\"warnings\",[]);f(this,\"seekTarget\",null);f(this,\"slow\",!1);f(this,\"stateSince\",Date.now());f(this,\"volume\",1);f(this,\"muted\",!1);f(this,\"rate\",1);f(this,\"destroyed\",!1);f(this,\"listeners\",new Set);f(this,\"snap\");f(this,\"poll\",null);f(this,\"triedFallback\",!1);f(this,\"playingSeen\",!1);f(this,\"recoveries\",0);f(this,\"opts\");f(this,\"factory\");f(this,\"ok\",()=>!1);f(this,\"subscribe\",e=>(this.listeners.add(e),()=>{this.listeners.delete(e)}));f(this,\"getSnapshot\",()=>this.snap);this.opts=e,this.factory=e.factory||Aa.defaultFactory,this.machine=new es(n=>{this.stateSince=Date.now(),this.slow=!1,this.diag.setState(n),n===\"buffering\"?this.diag.bufferingStart():this.diag.bufferingEnd(),this.notify()});let a=e.storage===void 0?Sp():e.storage;if(a){let n=parseFloat(a.getItem(\"gp_pv_vol\")||\"\");isFinite(n)&&(this.volume=ec(n,0,1)),this.muted=a.getItem(\"gp_pv_muted\")===\"1\"}this.snap=this.buildSnapshot()}getState(){return this.machine.state}getDiagnostics(){return{metrics:{...this.diag.metrics,state:this.machine.state,backend:this.backend?.type||this.diag.metrics.backend},network:this.loader?this.loader.getStats():{},backendStats:this.backend?.getStats()||{},trace:this.diag.trace.recent(40)}}buildSnapshot(){let e=this.backend&&this.backendReady?this.backend:null;return{state:this.machine.state,currentTime:this.seekTarget??(e?e.getCurrentTime():this.lastTime),duration:this.info?.duration||0,buffered:e?e.getBuffered():[],volume:this.volume,muted:this.muted,rate:this.rate,backend:this.backend?.type||null,error:this.error,report:this.report,plan:this.plan,info:this.info,file:this.file,wantPlay:this.wantPlay,slow:this.slow,autoplayBlocked:this.autoplayBlocked,seekTarget:this.seekTarget,notice:this.notice,warnings:this.warnings,availableBackends:this.report?Aa.available(this.report):[],source:this.source,sessionId:this.session.id}}notify(){this.destroyed&&this.machine.state!==\"destroyed\"||(this.snap=this.buildSnapshot(),this.listeners.forEach(e=>e()))}dispatch(e){this.machine.ctx.wantPlay=this.wantPlay,this.machine.dispatch(e)}attach(e){this.container=e}async open(e,a={}){if(this.destroyed)return;if(!this.container)throw new k(\"no-container\",\"\\u64AD\\u653E\\u5668\\u5BB9\\u5668\\u672A\\u5C31\\u7EEA\");this.teardown(!1);let n=new tl;this.session=n,this.ok=n.guard();let i=this.ok;this.diag=new Pi(n.id),this.diag.markOpen(),this.source=e,this.error=null,this.report=null,this.plan=null,this.info=null,this.file=null,this.notice=\"\",this.warnings=[],this.autoplayBlocked=!1,this.triedFallback=!1,this.backendReady=!1,this.pendingSeek=null,this.seekTarget=null,this.playingSeen=!1;let l=a.startTime||0;this.lastTime=l,this.wantPlay=a.autoplay!==!1,this.dispatch(\"OPEN\");let u=new ju({sessionId:n.id,fetchImpl:this.opts.fetchImpl,trace:this.diag.trace,...this.opts.loaderOptions}),s=new Nu(u);this.loader=u;let r={loader:u,demuxer:s,plan:{backend:null,mode:\"unsupported\",reasons:[],alternatives:[]},report:null,events:this.makeEvents(i),session:n,diagnostics:this.diag,memoryGB:(this.opts.env||Uu()).memoryGB};this.deps=r,this.seekMgr=new $i({session:n,doSeek:(h,c)=>this.doSeek(h,c),cancelObsolete:h=>u.cancelObsolete(h),onSeekStart:(h,c)=>{this.seekTarget=h,this.diag.seekStart(c),this.backendReady&&this.dispatch(\"SEEK_START\"),this.notify()},onSeekDone:(h,c)=>{this.diag.seekDone(c),this.seekTarget=null,this.lastTime=h,this.dispatch(\"SEEK_DONE\"),this.notify()},onSeekFailed:(h,c)=>{this.seekTarget=null,this.recoverFromSeekFailure(h,c)}},this.opts.seekIntervalMs??120),this.startPoll(),this.dispatch(\"LOAD_METADATA\");let o=this.opts.env||Uu(),d=null;if(o.mediaSource&&a.backend!==\"webcodecs\")try{d=this.factory(\"mse\",r),d.prepare(this.container),this.backend=d,this.diag.metrics.backend=\"mse\",this.wantPlay&&this.issuePlay(d,i)}catch(h){d=null,this.backend=null,this.warnings.push(\"MSE \\u5916\\u58F3\\u521B\\u5EFA\\u5931\\u8D25\\uFF1A\"+String(h?.message||h))}this.notify();try{if(this.file=await u.open(e),!i()||(this.info=await s.init(),!i()))return;this.warnings=[...this.warnings,...s.warnings],this.diag.once(\"metadataMs\");let h=await sp(this.info,o);if(!i())return;this.report=h,r.report=h,this.diag.metrics.codec=[h.video?.track.codec.codec,h.audio?.track.codec.codec].filter(Boolean).join(\" + \");let c=h.plan;if(a.backend&&a.backend!==c.backend&&(c=Aa.planFor(h,a.backend)||c),this.plan=c,r.plan=c,this.notice=c.mode===\"audio-only\"?\"\\u89C6\\u9891\\u7F16\\u7801\\u4E0D\\u53D7\\u652F\\u6301\\uFF0C\\u4EC5\\u64AD\\u653E\\u97F3\\u9891\":c.mode===\"video-only\"?\"\\u97F3\\u9891\\u7F16\\u7801\\u4E0D\\u53D7\\u652F\\u6301\\uFF0C\\u4EC5\\u64AD\\u653E\\u753B\\u9762\":c.backend===\"webcodecs\"?\"\\u4F7F\\u7528 WebCodecs \\u540E\\u7AEF\\u64AD\\u653E\":\"\",!c.backend){await this.dropBackend(),this.error=new k(\"codec-unsupported\",c.reasons.join(`\n`)||\"\\u5F53\\u524D\\u6D4F\\u89C8\\u5668\\u65E0\\u6CD5\\u64AD\\u653E\\u6B64\\u6587\\u4EF6\\u7684\\u7F16\\u7801\",!1),this.dispatch(\"UNSUPPORTED\"),this.notify();return}if(this.dispatch(\"METADATA_READY\"),!i())return;if(!this.backend||this.backend.type!==c.backend){await this.dropBackend();let p=this.factory(c.backend,r);p.prepare(this.container),this.backend=p,this.diag.metrics.backend=c.backend,this.wantPlay&&c.backend===\"mse\"&&this.issuePlay(p,i)}this.notify(),await this.initBackend(this.backend,this.pendingSeek??l,i)}catch(h){if(!i()||Ea(h))return;await this.handleFatal(this.toPlayerError(h),l)}}async initBackend(e,a,n){if(await e.init(a),!(!n()||this.backend!==e)){if(this.backendReady=!0,this.diag.once(\"initMs\"),this.settlePlaying(),e.setVolume(this.volume),e.setMuted(this.muted),e.setPlaybackRate(this.rate),this.pendingSeek!==null){let i=this.pendingSeek;this.pendingSeek=null,this.seek(i)}this.wantPlay&&e.type===\"webcodecs\"&&this.issuePlay(e,n),this.notify()}}settlePlaying(){this.playingSeen&&this.wantPlay&&this.machine.state===\"ready\"&&this.dispatch(\"PLAY_STARTED\")}issuePlay(e,a){e.play().then(()=>{a()&&this.notify()},n=>{if(!a())return;let i=n?.name;if(!(i===\"AbortError\"||Ea(n))){if(i===\"NotAllowedError\"){this.autoplayBlocked=!0,this.wantPlay=!1,this.diag.metrics.playRejected=\"NotAllowedError\",this.dispatch(\"PAUSE\"),this.notify();return}if(i===\"NotSupportedError\"){this.handleFatal(new k(\"codec-unsupported\",\"\\u6D4F\\u89C8\\u5668\\u62D2\\u7EDD\\u64AD\\u653E\\u6B64\\u5A92\\u4F53\\uFF1A\"+n.message,!1,n),this.lastTime);return}this.diag.metrics.playRejected=String(i||n)}})}makeEvents(e){return{onMetadata:()=>{},onFirstFrame:()=>{e()&&(this.diag.once(\"firstFrameMs\"),this.dispatch(\"FIRST_FRAME\"),this.settlePlaying())},onPlaying:()=>{e()&&(this.diag.once(\"clickToPlayMs\"),this.diag.bufferingEnd(),this.wantPlay=!0,this.autoplayBlocked=!1,this.playingSeen=!0,this.dispatch(\"PLAY_STARTED\"))},onWaiting:()=>{e()&&(this.machine.state===\"playing\"&&this.dispatch(\"WAITING\"),this.notify())},onPaused:()=>{e()&&(this.playingSeen=!1,(this.machine.state===\"playing\"||this.machine.state===\"buffering\")&&(this.wantPlay=!1,this.dispatch(\"PAUSE\")))},onEnded:()=>{e()&&(this.playingSeen=!1,this.wantPlay=!1,this.dispatch(\"ENDED\"))},onSeeked:()=>{},onError:(a,n)=>{e()&&(n?this.handleFatal(a,this.safeTime()):(this.slow=!0,this.diag.metrics.recoveries++,this.notify()))}}}toPlayerError(e){if(e instanceof k)return e;let a=e?.kind,n=String(e?.message||e);if(a){let i={http2:\"\\u7F51\\u7EDC\\u4F20\\u8F93\\u9519\\u8BEF\\uFF08HTTP/2 \\u534F\\u8BAE\\u9519\\u8BEF\\uFF09\\uFF0C\\u5DF2\\u81EA\\u52A8\\u91CD\\u8BD5\\u4ECD\\u5931\\u8D25\",network:\"\\u7F51\\u7EDC\\u9519\\u8BEF\",timeout:\"\\u8BF7\\u6C42\\u8D85\\u65F6\",http:n,\"range-mismatch\":\"\\u670D\\u52A1\\u5668\\u8FD4\\u56DE\\u7684 Range \\u4E0E\\u8BF7\\u6C42\\u4E0D\\u7B26\",\"length-mismatch\":\"\\u670D\\u52A1\\u5668\\u8FD4\\u56DE\\u7684\\u6570\\u636E\\u957F\\u5EA6\\u4E0D\\u7B26\",\"range-ignored\":\"\\u670D\\u52A1\\u5668\\u4E0D\\u652F\\u6301 Range\\uFF0C\\u65E0\\u6CD5\\u6D41\\u5F0F\\u64AD\\u653E\",\"range-not-satisfiable\":\"\\u8BF7\\u6C42\\u7684\\u8303\\u56F4\\u8D85\\u51FA\\u6587\\u4EF6\\u5927\\u5C0F\"};return new k(\"network-\"+a,i[a]||n,e.retriable!==!1,e)}return new k(\"unknown\",n,!0,e)}safeTime(){try{return this.backend?.getCurrentTime()??this.lastTime}catch{return this.lastTime}}async dropBackend(){let e=this.backend;if(this.backend=null,this.backendReady=!1,e)try{await e.destroy()}catch{}}async handleFatal(e,a){if(!this.session.active||this.destroyed)return;if((e.code===\"codec-unsupported\"||e.code===\"decode-error\"||e.code===\"media-error\"||e.code===\"sourcebuffer-error\"||e.code===\"append-failed\")&&this.report&&this.backend&&!this.triedFallback){let l=Aa.fallbackFor(this.report,this.backend.type);if(l){this.triedFallback=!0,this.warnings.push(`${this.backend.type.toUpperCase()} \\u540E\\u7AEF\\u5931\\u8D25\\uFF08${e.message}\\uFF09\\uFF0C\\u56DE\\u9000\\u5230 ${l.toUpperCase()}`);try{await this.switchBackend(l,a);return}catch(u){e=this.toPlayerError(u)}}}this.error=e,this.diag.mark(\"error:\"+e.code);let i=e.code.startsWith(\"network\")||e.code===\"data-timeout\"||e.code===\"seek-timeout\"||e.code.startsWith(\"timeout\");this.lastTime=a,this.seekMgr?.destroy(),await this.dropBackend(),this.dispatch(e.code===\"codec-unsupported\"?\"UNSUPPORTED\":i?\"NETWORK_ERROR\":\"DECODE_ERROR\"),this.notify()}async recoverFromSeekFailure(e,a){if(!this.session.active)return;let n=this.toPlayerError(e);if(n.retriable&&this.recoveries<2&&this.source){this.recoveries++,this.diag.metrics.recoveries++;let i=this.source,l=this.wantPlay;await this.open(i,{autoplay:l,startTime:a});return}await this.handleFatal(n,a)}async play(){if(this.destroyed)return;let e=this.machine.state;if(e===\"error\"||e===\"unsupported\")return this.retry();this.wantPlay=!0,this.autoplayBlocked=!1,this.diag.once(\"clickToPlayMs\"),this.backend&&this.issuePlay(this.backend,this.ok),this.notify()}pause(){this.destroyed||(this.wantPlay=!1,this.backend?.pause(),(this.machine.state===\"playing\"||this.machine.state===\"buffering\")&&this.dispatch(\"PAUSE\"),this.notify())}async togglePlay(){let e=this.machine.state;e===\"playing\"||e===\"buffering\"&&this.wantPlay?this.pause():await this.play()}seek(e){if(this.destroyed||!this.seekMgr)return Promise.resolve();let a=this.info?.duration||1/0,n=ec(e,0,Math.max(0,a-.001));return this.seekTarget=n,this.lastTime=n,this.backendReady?(this.notify(),this.seekMgr.request(n)):(this.pendingSeek=n,this.notify(),Promise.resolve())}async doSeek(e,a){!this.backend||!this.backendReady||await this.backend.seek(e,a)}setVolume(e){this.volume=ec(e,0,1),this.volume>0&&this.muted&&(this.muted=!1),this.backend?.setVolume(this.volume),this.backend?.setMuted(this.muted),this.persist(),this.notify()}setMuted(e){this.muted=e,this.backend?.setMuted(e),this.persist(),this.notify()}setPlaybackRate(e){this.rate=e,this.backend?.setPlaybackRate(e),this.notify()}persist(){let e=this.opts.storage===void 0?Sp():this.opts.storage;try{e?.setItem(\"gp_pv_vol\",String(this.volume)),e?.setItem(\"gp_pv_muted\",this.muted?\"1\":\"0\")}catch{}}async switchBackend(e,a){if(this.destroyed||!this.report||!this.deps||!this.container)return;let n=Aa.planFor(this.report,e);if(!n)throw new k(\"backend-unavailable\",`${e.toUpperCase()} \\u540E\\u7AEF\\u65E0\\u6CD5\\u64AD\\u653E\\u6B64\\u6587\\u4EF6`,!1);if(this.backend?.type===e&&this.backendReady)return;let i=a??this.safeTime(),l=this.wantPlay||this.machine.state===\"playing\"||this.machine.state===\"buffering\";this.session.bumpRequest(),this.ok=this.session.guard();let u=this.ok;this.deps.events=this.makeEvents(u),this.diag.metrics.backendSwitches++,this.seekMgr?.destroy(),this.dispatch(\"SWITCH_BACKEND\"),this.lastTime=i,this.notify(),await this.dropBackend(),this.plan=n,this.deps.plan=n,this.notice=n.mode===\"full\"&&e===\"webcodecs\"?\"\\u4F7F\\u7528 WebCodecs \\u540E\\u7AEF\\u64AD\\u653E\":\"\";let s=this.deps;this.seekMgr=new $i({session:this.session,doSeek:(o,d)=>this.doSeek(o,d),cancelObsolete:o=>this.loader?.cancelObsolete(o),onSeekStart:(o,d)=>{this.seekTarget=o,this.diag.seekStart(d),this.dispatch(\"SEEK_START\"),this.notify()},onSeekDone:(o,d)=>{this.diag.seekDone(d),this.seekTarget=null,this.lastTime=o,this.dispatch(\"SEEK_DONE\"),this.notify()},onSeekFailed:(o,d)=>{this.seekTarget=null,this.recoverFromSeekFailure(o,d)}},this.opts.seekIntervalMs??120);let r=this.factory(e,s);r.prepare(this.container),this.backend=r,this.diag.metrics.backend=e,this.wantPlay=l,this.playingSeen=!1,this.dispatch(\"SWITCH_DONE\");try{l&&e===\"mse\"&&this.issuePlay(r,u),await this.initBackend(r,i,u)}catch(o){if(!u()||Ea(o))return;throw this.toPlayerError(o)}}async retry(){if(!this.source||this.destroyed)return;this.recoveries=0;let e=this.source;this.dispatch(\"RETRY\"),await this.open(e,{autoplay:!0,startTime:this.lastTime})}startPoll(){this.poll&&clearInterval(this.poll);let e={metadata:3e4,firstFrame:3e4,buffering:25e3,seeking:25e3,slow:6e3,...this.opts.timeouts};this.poll=setInterval(()=>{if(this.destroyed)return;let a=this.machine.state,n=Date.now()-this.stateSince,i=a===\"initializing\"||a===\"loading-metadata\"||a===\"loading-first-frame\"||a===\"buffering\"||a===\"seeking\"||a===\"switching-backend\",l=a===\"initializing\"||a===\"loading-metadata\"?e.metadata:a===\"loading-first-frame\"||a===\"switching-backend\"?e.firstFrame:a===\"buffering\"?e.buffering:e.seeking;if(i&&!(a===\"buffering\"&&!this.wantPlay)){if(n>l){this.handleFatal(new k(a===\"buffering\"?\"buffer-timeout\":a===\"seeking\"?\"seek-timeout\":a===\"loading-first-frame\"?\"first-frame-timeout\":\"metadata-timeout\",a===\"buffering\"?\"\\u7F13\\u51B2\\u8D85\\u65F6\\uFF1A\\u7F51\\u7EDC\\u592A\\u6162\\u6216\\u8FDE\\u63A5\\u4E2D\\u65AD\":a===\"seeking\"?\"\\u8DF3\\u8F6C\\u8D85\\u65F6\":a===\"loading-first-frame\"?\"\\u9996\\u5E27\\u8D85\\u65F6\\uFF1A\\u6570\\u636E\\u672A\\u80FD\\u53CA\\u65F6\\u5230\\u8FBE\":\"\\u8BFB\\u53D6\\u5A92\\u4F53\\u4FE1\\u606F\\u8D85\\u65F6\",!0),this.safeTime());return}n>e.slow&&!this.slow&&(this.slow=!0)}this.machine.state===\"playing\"&&(this.lastTime=this.safeTime()),this.notify()},this.opts.pollMs??250)}async teardown(e){this.poll&&(clearInterval(this.poll),this.poll=null),this.seekMgr?.destroy(),this.seekMgr=null,this.session.invalidate();let a=this.loader,n=this.backend;if(this.loader=null,this.backend=null,this.backendReady=!1,this.deps=null,n)try{await n.destroy()}catch{}if(a)try{await a.destroy()}catch{}}async destroy(){this.destroyed||(this.destroyed=!0,this.dispatch(\"CLOSE\"),await this.teardown(!0),this.listeners.clear())}};function Sp(){try{return typeof localStorage<\"u\"?localStorage:null}catch{return null}}var ac=ft(zt(),1),kp={play:\"M8 5v14l11-7z\",pause:\"M6 5h4v14H6zM14 5h4v14h-4z\",vol:\"M3 9v6h4l5 4V5L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4z\",vol0:\"M3 9v6h4l5 4V5L7 9H3zm13.6 3 2.7-2.7-1.4-1.4-2.7 2.7-2.7-2.7-1.4 1.4 2.7 2.7-2.7 2.7 1.4 1.4 2.7-2.7 2.7 2.7 1.4-1.4z\",full:\"M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z\",exit:\"M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z\",x:\"M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4 4.3 19.7 2.9 18.3 9.2 12 2.9 5.7 4.3 4.3l6.3 6.3 6.3-6.3z\",info:\"M11 7h2v2h-2zm0 4h2v6h-2zm1-9a10 10 0 1 0 0 20 10 10 0 0 0 0-20z\",retry:\"M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z\",warn:\"M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z\",download:\"M5 20h14v-2H5v2zM19 9h-4V3H9v6H5l7 7 7-7z\"};function xe({name:t}){return(0,ac.jsx)(\"svg\",{viewBox:\"0 0 24 24\",fill:\"currentColor\",\"aria-hidden\":\"true\",children:(0,ac.jsx)(\"path\",{d:kp[t]||kp.info})})}var Fa=ft(tn(),1),xa=ft(zt(),1),Kn=t=>{(!isFinite(t)||t<0)&&(t=0);let e=Math.floor(t/3600),a=Math.floor(t%3600/60),n=Math.floor(t%60);return(e?e+\":\"+String(a).padStart(2,\"0\"):String(a))+\":\"+String(n).padStart(2,\"0\")};function Ap({currentTime:t,duration:e,buffered:a,seekTarget:n,disabled:i,onPreview:l,onCommit:u}){let s=(0,Fa.useRef)(null),[r,o]=(0,Fa.useState)(null),[d,h]=(0,Fa.useState)(null),c=(0,Fa.useCallback)(g=>{let E=s.current.getBoundingClientRect();return Math.max(0,Math.min(1,(g-E.left)/Math.max(1,E.width)))*e},[e]),p=r??n??t,b=e>0?Math.min(100,p/e*100):0;return(0,xa.jsx)(\"div\",{ref:s,className:\"gpp-tl\"+(r!==null?\" drag\":\"\"),role:\"slider\",\"aria-label\":\"\\u64AD\\u653E\\u8FDB\\u5EA6\",\"aria-valuemin\":0,\"aria-valuemax\":Math.round(e),\"aria-valuenow\":Math.round(p),onPointerDown:g=>{if(i||!e)return;g.stopPropagation(),g.currentTarget.setPointerCapture(g.pointerId);let E=c(g.clientX);o(E),l?.(E)},onPointerMove:g=>{if(!e)return;let E=c(g.clientX);h(E),r!==null&&(o(E),l?.(E))},onPointerUp:g=>{if(r===null)return;let E=c(g.clientX);o(null),l?.(null),u(E)},onPointerCancel:()=>{o(null),l?.(null)},onPointerLeave:()=>h(null),onClick:g=>g.stopPropagation(),children:(0,xa.jsxs)(\"div\",{className:\"bar\",children:[e>0&&a.map((g,E)=>(0,xa.jsx)(\"div\",{className:\"buf\",style:{left:g.start/e*100+\"%\",width:Math.max(0,(g.end-g.start)/e*100)+\"%\"}},E)),(0,xa.jsx)(\"div\",{className:\"pos\",style:{width:b+\"%\"}}),(0,xa.jsx)(\"div\",{className:\"knob\",style:{left:b+\"%\"}}),(d!==null||r!==null)&&e>0&&(0,xa.jsx)(\"div\",{className:\"hint\",style:{left:(r??d)/e*100+\"%\"},children:Kn(r??d)})]})})}var wa=ft(zt(),1);function xp({snap:t,onPlay:e}){let a=t.state,n=\"\";switch(a){case\"initializing\":n=\"\\u6B63\\u5728\\u521D\\u59CB\\u5316\\u64AD\\u653E\\u5668\\u2026\";break;case\"loading-metadata\":n=\"\\u6B63\\u5728\\u8BFB\\u53D6\\u5A92\\u4F53\\u4FE1\\u606F\\u2026\";break;case\"loading-first-frame\":n=t.plan?.mode===\"audio-only\"?\"\\u6B63\\u5728\\u52A0\\u8F7D\\u97F3\\u9891\\u2026\":\"\\u6B63\\u5728\\u52A0\\u8F7D\\u9996\\u5E27\\u2026\";break;case\"buffering\":n=\"\\u7F13\\u51B2\\u4E2D\\u2026\";break;case\"seeking\":n=`\\u6B63\\u5728\\u8DF3\\u8F6C\\u5230 ${Kn(t.seekTarget??t.currentTime)}\\u2026`;break;case\"switching-backend\":n=\"\\u6B63\\u5728\\u5207\\u6362\\u64AD\\u653E\\u5F15\\u64CE\\u2026\";break}let i=!!n,l=!i&&(a===\"ready\"||a===\"paused\")&&(t.autoplayBlocked||a===\"ready\"&&!t.wantPlay||a===\"paused\"&&!t.wantPlay);return(0,wa.jsxs)(\"div\",{className:\"gpp-center\",children:[i&&(0,wa.jsx)(\"div\",{className:\"gpp-spin\",role:\"status\",\"aria-label\":n}),i&&(0,wa.jsxs)(\"div\",{className:\"gpp-status\"+(t.slow?\" slow\":\"\"),children:[n,t.slow?\"\\uFF08\\u6BD4\\u5E73\\u65F6\\u6162\\uFF0C\\u8BF7\\u7A0D\\u5019\\uFF09\":\"\"]}),l&&(0,wa.jsx)(\"button\",{className:\"gpp-bigplay\",\"aria-label\":\"\\u64AD\\u653E\",onClick:u=>{u.stopPropagation(),e()},children:(0,wa.jsx)(xe,{name:\"play\"})}),t.autoplayBlocked&&!i&&(0,wa.jsx)(\"div\",{className:\"gpp-tip\",children:\"\\u6D4F\\u89C8\\u5668\\u963B\\u6B62\\u4E86\\u81EA\\u52A8\\u64AD\\u653E\\uFF0C\\u8BF7\\u70B9\\u51FB\\u64AD\\u653E\"})]})}var Z=ft(zt(),1),wp=t=>t===null?(0,Z.jsx)(\"span\",{className:\"gpp-na\",children:\"\\u2014\"}):t?(0,Z.jsx)(\"span\",{className:\"gpp-ok\",children:\"\\u2713 \\u652F\\u6301\"}):(0,Z.jsx)(\"span\",{className:\"gpp-no\",children:\"\\u2717 \\u4E0D\\u652F\\u6301\"});function zp({s:t,kind:e}){let a=t.track.codec;return(0,Z.jsxs)(\"tr\",{children:[(0,Z.jsx)(\"th\",{children:e}),(0,Z.jsxs)(\"td\",{children:[t.label,(0,Z.jsxs)(\"div\",{className:\"gpp-na\",children:[a.codec,a.fourcc&&a.fourcc!==a.codec.split(\".\")[0]?` \\xB7 ${a.fourcc}`:\"\"]}),t.track.kind===\"video\"&&(0,Z.jsxs)(\"div\",{className:\"gpp-na\",children:[t.track.width,\"\\xD7\",t.track.height,a.bitDepth?` \\xB7 ${a.bitDepth}-bit`:\"\",a.chroma?` \\xB7 ${a.chroma}`:\"\",a.hdr?` \\xB7 ${a.hdr}`:\"\"]}),t.track.kind===\"audio\"&&(0,Z.jsxs)(\"div\",{className:\"gpp-na\",children:[t.track.sampleRate,\" Hz \\xB7 \",t.track.channels,\" ch\"]}),t.notes.map((n,i)=>(0,Z.jsx)(\"div\",{className:\"gpp-no\",children:n},i))]}),(0,Z.jsx)(\"td\",{children:wp(t.mse)}),(0,Z.jsx)(\"td\",{children:wp(t.webcodecs)})]})}function is({report:t,info:e}){return t?(0,Z.jsxs)(\"div\",{children:[(0,Z.jsxs)(\"table\",{className:\"gpp-codec\",children:[(0,Z.jsx)(\"thead\",{children:(0,Z.jsxs)(\"tr\",{children:[(0,Z.jsx)(\"th\",{}),(0,Z.jsx)(\"th\",{children:\"\\u8F68\\u9053\"}),(0,Z.jsx)(\"th\",{children:\"MSE\"}),(0,Z.jsx)(\"th\",{children:\"WebCodecs\"})]})}),(0,Z.jsxs)(\"tbody\",{children:[t.video&&(0,Z.jsx)(zp,{s:t.video,kind:\"\\u89C6\\u9891\"}),t.audioCandidates.map(a=>(0,Z.jsx)(zp,{s:a,kind:\"\\u97F3\\u9891\"},a.track.id))]})]}),e&&(0,Z.jsxs)(\"div\",{className:\"gpp-na\",style:{marginTop:6},children:[e.brands.slice(0,4).join(\" / \"),\" \\xB7 moov \\u4F4D\\u4E8E\\u6587\\u4EF6\",e.moovAtEnd?\"\\u5C3E\\u90E8\":\"\\u5934\\u90E8\",\"\\uFF08\",(e.moovSize/1024).toFixed(0),\" KB\\uFF09\",e.moovAtEnd&&e.fileSize>50*1048576?\" \\xB7 \\u5EFA\\u8BAE ffmpeg -c copy -movflags +faststart \\u91CD\\u6392\\u4EE5\\u52A0\\u5FEB\\u8D77\\u64AD\":\"\"]}),(0,Z.jsxs)(\"div\",{className:\"gpp-na\",style:{marginTop:4},children:[\"\\u73AF\\u5883\\uFF1AMSE \",t.env.mse?\"\\u6709\":\"\\u65E0\",\" \\xB7 VideoDecoder \",t.env.videoDecoder?\"\\u6709\":\"\\u65E0\",\" \\xB7 AudioDecoder \",t.env.audioDecoder?\"\\u6709\":\"\\u65E0\",\" \\xB7 MediaCapabilities \",t.env.mediaCapabilities?\"\\u6709\":\"\\u65E0\"]})]}):(0,Z.jsx)(\"div\",{className:\"gpp-na\",children:\"\\u7F16\\u7801\\u4FE1\\u606F\\u5C1A\\u672A\\u5C31\\u7EEA\"})}var Bt=ft(zt(),1),ag={\"codec-unsupported\":\"\\u65E0\\u6CD5\\u89E3\\u7801\\u6B64\\u89C6\\u9891\\u7684\\u7F16\\u7801\",\"decode-error\":\"\\u89E3\\u7801\\u51FA\\u9519\",\"media-error\":\"\\u5A92\\u4F53\\u64AD\\u653E\\u51FA\\u9519\",\"container-unsupported\":\"\\u4E0D\\u652F\\u6301\\u7684\\u6587\\u4EF6\\u683C\\u5F0F\",\"not-mp4\":\"\\u4E0D\\u662F\\u6709\\u6548\\u7684 MP4 \\u6587\\u4EF6\",\"no-moov\":\"\\u6587\\u4EF6\\u4E0D\\u5B8C\\u6574\",\"moov-too-large\":\"\\u5A92\\u4F53\\u4FE1\\u606F\\u8FC7\\u5927\",\"fragmented-mp4\":\"\\u6682\\u4E0D\\u652F\\u6301\\u5206\\u7247 MP4\",\"buffer-timeout\":\"\\u7F13\\u51B2\\u8D85\\u65F6\",\"seek-timeout\":\"\\u8DF3\\u8F6C\\u8D85\\u65F6\",\"metadata-timeout\":\"\\u8BFB\\u53D6\\u5A92\\u4F53\\u4FE1\\u606F\\u8D85\\u65F6\",\"first-frame-timeout\":\"\\u9996\\u5E27\\u52A0\\u8F7D\\u8D85\\u65F6\",\"data-timeout\":\"\\u6570\\u636E\\u52A0\\u8F7D\\u8D85\\u65F6\"};function Cp({snap:t,onRetry:e,onClose:a,downloadUrl:n,onSwitch:i}){let l=t.error,u=t.state===\"unsupported\",s=l&&ag[l.code]||(l?.code.startsWith(\"network\")?\"\\u7F51\\u7EDC\\u9519\\u8BEF\":u?\"\\u65E0\\u6CD5\\u64AD\\u653E\\u6B64\\u6587\\u4EF6\":\"\\u64AD\\u653E\\u51FA\\u9519\"),r=t.report?[\"mse\",\"webcodecs\"].filter(o=>t.availableBackends.includes(o)&&o!==t.backend):[];return(0,Bt.jsx)(\"div\",{className:\"gpp-err\",onClick:o=>o.stopPropagation(),onDoubleClick:o=>o.stopPropagation(),children:(0,Bt.jsxs)(\"div\",{className:\"box\",role:\"alert\",children:[(0,Bt.jsxs)(\"h3\",{children:[(0,Bt.jsx)(\"span\",{className:u?\"gpp-na\":\"gpp-no\",children:(0,Bt.jsx)(xe,{name:\"warn\"})}),s]}),(0,Bt.jsx)(\"p\",{children:l?.message||\"\\u672A\\u77E5\\u9519\\u8BEF\"}),l&&(0,Bt.jsxs)(\"div\",{className:\"gpp-na\",style:{fontSize:11},children:[\"\\u9519\\u8BEF\\u7801\\uFF1A\",l.code,\" \\xB7 \\u4F1A\\u8BDD \",t.sessionId]}),t.report&&(0,Bt.jsx)(is,{report:t.report,info:t.info}),(0,Bt.jsxs)(\"div\",{className:\"acts\",children:[(!u||!t.report)&&l?.retriable!==!1&&(0,Bt.jsx)(\"button\",{className:\"gpp-act pri\",onClick:e,children:\"\\u91CD\\u8BD5\"}),r.map(o=>(0,Bt.jsxs)(\"button\",{className:\"gpp-act\",onClick:()=>i?.(o),children:[\"\\u6539\\u7528 \",o===\"mse\"?\"MSE\":\"WebCodecs\"]},o)),n&&(0,Bt.jsx)(\"a\",{className:\"gpp-act\",href:n,download:!0,children:\"\\u4E0B\\u8F7D\\u539F\\u6587\\u4EF6\"}),a&&(0,Bt.jsx)(\"button\",{className:\"gpp-act\",onClick:a,children:\"\\u5173\\u95ED\"})]})]})})}var Dp=ft(tn(),1);var K=ft(zt(),1),ng=[.5,.75,1,1.25,1.5,2];function Rp({ctrl:t,snap:e,fullscreen:a,onFullscreen:n,onClose:i,onToggleInfo:l,onPreview:u}){let[s,r]=(0,Dp.useState)(\"\"),o=e.state===\"playing\"||e.state===\"buffering\"&&e.wantPlay||e.state===\"seeking\"&&e.wantPlay,d=e.duration>0&&![\"error\",\"unsupported\",\"destroyed\",\"idle\"].includes(e.state),h=e.seekTarget??e.currentTime;return(0,K.jsxs)(\"div\",{className:\"gpp-ctl\",onClick:c=>c.stopPropagation(),onDoubleClick:c=>c.stopPropagation(),children:[(0,K.jsx)(Ap,{currentTime:e.currentTime,duration:e.duration,buffered:e.buffered,seekTarget:e.seekTarget,disabled:!d,onPreview:u,onCommit:c=>{t.seek(c)}}),(0,K.jsxs)(\"div\",{className:\"gpp-row\",children:[(0,K.jsx)(\"button\",{className:\"gpp-btn\",\"aria-label\":o?\"\\u6682\\u505C\":\"\\u64AD\\u653E\",title:o?\"\\u6682\\u505C (K)\":\"\\u64AD\\u653E (K)\",onClick:()=>{t.togglePlay()},children:(0,K.jsx)(xe,{name:o?\"pause\":\"play\"})}),(0,K.jsxs)(\"div\",{className:\"gpp-vol\",children:[(0,K.jsx)(\"button\",{className:\"gpp-btn\",\"aria-label\":e.muted?\"\\u53D6\\u6D88\\u9759\\u97F3\":\"\\u9759\\u97F3\",title:\"\\u9759\\u97F3 (M)\",onClick:()=>t.setMuted(!e.muted),children:(0,K.jsx)(xe,{name:e.muted||e.volume===0?\"vol0\":\"vol\"})}),(0,K.jsx)(\"input\",{type:\"range\",min:0,max:1,step:.02,value:e.muted?0:e.volume,\"aria-label\":\"\\u97F3\\u91CF\",onChange:c=>t.setVolume(+c.target.value)})]}),(0,K.jsxs)(\"span\",{className:\"gpp-time\",children:[Kn(h),\" / \",Kn(e.duration)]}),(0,K.jsx)(\"span\",{style:{flex:1}}),e.plan&&e.plan.mode!==\"full\"&&(0,K.jsx)(\"span\",{className:\"gpp-badge warn\",children:e.plan.mode===\"audio-only\"?\"\\u4EC5\\u97F3\\u9891\":\"\\u65E0\\u58F0\"}),e.backend&&(0,K.jsxs)(\"span\",{style:{position:\"relative\"},children:[(0,K.jsx)(\"button\",{className:\"gpp-btn txt\",\"aria-label\":\"\\u64AD\\u653E\\u5F15\\u64CE\",onClick:()=>r(s===\"backend\"?\"\":\"backend\"),children:e.backend===\"mse\"?\"MSE\":\"WebCodecs\"}),s===\"backend\"&&(0,K.jsx)(\"div\",{className:\"gpp-menu\",children:[\"mse\",\"webcodecs\"].map(c=>(0,K.jsx)(\"button\",{className:e.backend===c?\"on\":\"\",disabled:!e.availableBackends.includes(c),title:e.availableBackends.includes(c)?\"\":\"\\u6B64\\u6D4F\\u89C8\\u5668 / \\u8BBE\\u5907\\u4E0D\\u652F\\u6301\\u8BE5\\u6587\\u4EF6\\u5728\\u6B64\\u5F15\\u64CE\\u4E0A\\u64AD\\u653E\",onClick:()=>{r(\"\"),c!==e.backend&&t.switchBackend(c).catch(()=>{})},children:c===\"mse\"?\"MSE\\uFF08\\u9ED8\\u8BA4\\uFF09\":\"WebCodecs\"},c))})]}),(0,K.jsxs)(\"span\",{style:{position:\"relative\"},children:[(0,K.jsx)(\"button\",{className:\"gpp-btn txt\",\"aria-label\":\"\\u500D\\u901F\",title:\"\\u64AD\\u653E\\u901F\\u5EA6\",onClick:()=>r(s===\"rate\"?\"\":\"rate\"),children:e.rate===1?\"\\u500D\\u901F\":e.rate+\"\\xD7\"}),s===\"rate\"&&(0,K.jsx)(\"div\",{className:\"gpp-menu\",children:ng.map(c=>(0,K.jsx)(\"button\",{className:c===e.rate?\"on\":\"\",onClick:()=>{t.setPlaybackRate(c),r(\"\")},children:c===1?\"\\u6B63\\u5E38\":c+\"\\xD7\"},c))})]}),(0,K.jsx)(\"button\",{className:\"gpp-btn\",\"aria-label\":\"\\u7F16\\u7801\\u4FE1\\u606F\",title:\"\\u7F16\\u7801\\u4E0E\\u8BCA\\u65AD\\u4FE1\\u606F (I)\",onClick:l,children:(0,K.jsx)(xe,{name:\"info\"})}),(0,K.jsx)(\"button\",{className:\"gpp-btn\",\"aria-label\":a?\"\\u9000\\u51FA\\u5168\\u5C4F\":\"\\u5168\\u5C4F\",title:\"\\u5168\\u5C4F (F)\",onClick:n,children:(0,K.jsx)(xe,{name:a?\"exit\":\"full\"})}),i&&(0,K.jsx)(\"button\",{className:\"gpp-btn\",\"aria-label\":\"\\u5173\\u95ED\\u64AD\\u653E\\u5668\",title:\"\\u5173\\u95ED (Esc)\",onClick:i,children:(0,K.jsx)(xe,{name:\"x\"})})]})]})}var ig=`\n.gpp{position:relative;width:100%;height:100%;min-height:200px;background:#000;color:#fff;overflow:hidden;user-select:none;-webkit-user-select:none;font:13px/1.4 system-ui,-apple-system,\"Segoe UI\",Roboto,\"PingFang SC\",\"Microsoft YaHei\",sans-serif;outline:none;touch-action:manipulation;border-radius:inherit}\n.gpp *{box-sizing:border-box}\n.gpp-host{width:100%;height:100%;display:block}\n.gpp-stage{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:#000}\n.gpp-video{width:100%;height:100%;object-fit:contain;background:#000;display:block;pointer-events:none}\n.gpp-poster{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;background:#000}\n.gpp-poster img{max-width:100%;max-height:100%;object-fit:contain;opacity:.9}\n.gpp-poster.audio img{max-width:min(320px,60%);border-radius:14px;box-shadow:0 8px 30px rgba(0,0,0,.5)}\n.gpp-poster.fade{opacity:0;transition:opacity .35s}\n.gpp-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;pointer-events:none;text-align:center;padding:16px}\n.gpp-spin{width:46px;height:46px;border-radius:50%;border:3px solid rgba(255,255,255,.25);border-top-color:#fff;animation:gppspin .8s linear infinite}\n@keyframes gppspin{to{transform:rotate(360deg)}}\n.gpp-status{background:rgba(0,0,0,.55);backdrop-filter:blur(6px);padding:5px 12px;border-radius:999px;font-size:12.5px;max-width:90%}\n.gpp-status.slow{color:#fcd34d}\n.gpp-bigplay{pointer-events:auto;width:76px;height:76px;border-radius:50%;border:0;cursor:pointer;background:rgba(0,0,0,.6);color:#fff;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(6px);transition:transform .15s,background .15s}\n.gpp-bigplay:hover{transform:scale(1.07);background:rgba(79,70,229,.9)}\n.gpp-bigplay svg{width:34px;height:34px}\n.gpp-tip{pointer-events:none;background:rgba(0,0,0,.6);padding:6px 12px;border-radius:10px;font-size:13px}\n.gpp-top{position:absolute;left:0;right:0;top:0;padding:10px 14px;background:linear-gradient(rgba(0,0,0,.65),transparent);display:flex;align-items:center;gap:10px;transition:opacity .25s;z-index:3}\n.gpp-top .t{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:14px}\n.gpp-badge{font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(255,255,255,.16);white-space:nowrap}\n.gpp-badge.warn{background:rgba(245,158,11,.35)}\n.gpp-ctl{position:absolute;left:0;right:0;bottom:0;padding:26px 12px 8px;background:linear-gradient(transparent,rgba(0,0,0,.78));transition:opacity .25s;z-index:3}\n.gpp.idle .gpp-ctl,.gpp.idle .gpp-top{opacity:0;pointer-events:none}\n.gpp.idle{cursor:none}\n.gpp-row{display:flex;align-items:center;gap:6px}\n.gpp-btn{background:none;border:0;color:#fff;cursor:pointer;width:34px;height:34px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;flex:none;position:relative}\n.gpp-btn:hover{background:rgba(255,255,255,.18)}\n.gpp-btn:focus-visible{outline:2px solid #818cf8}\n.gpp-btn svg{width:20px;height:20px}\n.gpp-btn.txt{width:auto;padding:0 9px;font-size:12.5px}\n.gpp-time{font-variant-numeric:tabular-nums;font-size:12.5px;white-space:nowrap;padding:0 4px}\n.gpp-tl{position:relative;height:22px;display:flex;align-items:center;cursor:pointer;touch-action:none;flex:1;min-width:60px}\n.gpp-tl .bar{position:relative;width:100%;height:4px;border-radius:3px;background:rgba(255,255,255,.25);transition:height .12s}\n.gpp-tl:hover .bar,.gpp-tl.drag .bar{height:6px}\n.gpp-tl .buf{position:absolute;top:0;bottom:0;background:rgba(255,255,255,.38);border-radius:3px}\n.gpp-tl .pos{position:absolute;left:0;top:0;bottom:0;background:#6366f1;border-radius:3px}\n.gpp-tl .knob{position:absolute;top:50%;width:13px;height:13px;margin:-6.5px 0 0 -6.5px;border-radius:50%;background:#fff;box-shadow:0 0 0 3px rgba(99,102,241,.45);transform:scale(0);transition:transform .12s}\n.gpp-tl:hover .knob,.gpp-tl.drag .knob{transform:scale(1)}\n.gpp-tl .hint{position:absolute;bottom:20px;transform:translateX(-50%);background:rgba(0,0,0,.8);padding:2px 7px;border-radius:6px;font-size:12px;pointer-events:none;white-space:nowrap}\n.gpp-vol{display:flex;align-items:center}\n.gpp-vol input{width:0;opacity:0;transition:width .15s,opacity .15s;accent-color:#6366f1;height:4px;margin:0}\n.gpp-vol:hover input,.gpp-vol input:focus{width:74px;opacity:1;margin:0 6px 0 2px}\n.gpp-menu{position:absolute;right:0;bottom:40px;background:rgba(24,24,32,.96);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:5px;min-width:96px;box-shadow:0 8px 30px rgba(0,0,0,.5);z-index:5}\n.gpp-menu button{display:block;width:100%;text-align:left;background:none;border:0;color:#fff;padding:6px 10px;border-radius:6px;cursor:pointer;font-size:12.5px;white-space:nowrap}\n.gpp-menu button:hover{background:rgba(255,255,255,.14)}\n.gpp-menu button.on{color:#a5b4fc}\n.gpp-menu button[disabled]{opacity:.4;cursor:not-allowed}\n.gpp-err{position:absolute;inset:0;z-index:4;background:rgba(0,0,0,.78);display:flex;align-items:center;justify-content:center;padding:16px;overflow:auto}\n.gpp-err .box{max-width:560px;width:100%;background:rgba(28,28,38,.97);border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:18px 20px}\n.gpp-err h3{margin:0 0 8px;font-size:16px;display:flex;gap:8px;align-items:center}\n.gpp-err p{margin:0 0 10px;color:#d4d4d8;white-space:pre-wrap;word-break:break-word}\n.gpp-err .acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}\n.gpp-act{border:0;border-radius:9px;padding:8px 14px;cursor:pointer;background:rgba(255,255,255,.14);color:#fff;font-size:13px;text-decoration:none;display:inline-block}\n.gpp-act:hover{background:rgba(255,255,255,.24)}\n.gpp-act.pri{background:#4f46e5}.gpp-act.pri:hover{background:#6366f1}\n.gpp-codec{width:100%;border-collapse:collapse;font-size:12px;margin-top:6px}\n.gpp-codec th,.gpp-codec td{text-align:left;padding:4px 6px;border-bottom:1px solid rgba(255,255,255,.1);vertical-align:top}\n.gpp-codec th{color:#a1a1aa;font-weight:500;white-space:nowrap}\n.gpp-ok{color:#4ade80}.gpp-no{color:#f87171}.gpp-na{color:#a1a1aa}\n.gpp-info{position:absolute;left:12px;top:48px;z-index:4;max-width:min(520px,92%);max-height:70%;overflow:auto;background:rgba(20,20,28,.94);border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:12px 14px;font-size:12px}\n.gpp-info pre{margin:6px 0 0;white-space:pre-wrap;color:#d4d4d8;font:11.5px/1.5 ui-monospace,Consolas,monospace}\n@media (max-width:560px){.gpp-vol{display:none}.gpp-time{font-size:11.5px}.gpp-btn{width:38px;height:38px}}\n@media (prefers-reduced-motion:reduce){.gpp *{animation-duration:.01ms!important;transition-duration:.01ms!important}}\n`,nc=!1;function Op(){if(nc||typeof document>\"u\")return;if(document.getElementById(\"gpp-style\")){nc=!0;return}let t=document.createElement(\"style\");t.id=\"gpp-style\",t.textContent=ig,document.head.appendChild(t),nc=!0}var Et=ft(zt(),1),lg={state:\"initializing\",currentTime:0,duration:0,buffered:[],volume:1,muted:!1,rate:1,backend:null,error:null,report:null,plan:null,info:null,file:null,wantPlay:!0,slow:!1,autoplayBlocked:!1,seekTarget:null,notice:\"\",warnings:[],availableBackends:[],source:null,sessionId:\"\"},ug=()=>()=>{},sg=()=>lg;function Up({source:t,autoplay:e=!0,onClose:a,controllerOptions:n,onController:i,poster:l}){let u=(0,it.useRef)(null),s=(0,it.useRef)(null),[r,o]=(0,it.useState)(null),[d,h]=(0,it.useState)(!0),[c,p]=(0,it.useState)(!1),[b,g]=(0,it.useState)(!1),[E,y]=(0,it.useState)(\"\"),m=(0,it.useRef)(null),v=(0,it.useRef)(null),S=(0,it.useRef)({t:0,x:0}),A=(0,it.useRef)({controllerOptions:n,autoplay:e,onController:i});A.current={controllerOptions:n,autoplay:e,onController:i},(0,it.useEffect)(()=>{Op()},[]),(0,it.useEffect)(()=>{let w=new as(A.current.controllerOptions);return w.attach(s.current),o(w),A.current.onController?.(w),w.open(t,{autoplay:A.current.autoplay}).catch(()=>{}),u.current?.focus({preventScroll:!0}),()=>{A.current.onController?.(null),w.destroy(),o(null)}},[t.url,t.blob,t.fileId,t.name]);let x=(0,it.useSyncExternalStore)(r?r.subscribe:ug,r?r.getSnapshot:sg),M=(0,it.useCallback)(w=>{y(w),v.current&&clearTimeout(v.current),v.current=setTimeout(()=>y(\"\"),1200)},[]),R=(0,it.useCallback)(()=>{h(!0),m.current&&clearTimeout(m.current),m.current=setTimeout(()=>h(!1),3e3)},[]);(0,it.useEffect)(()=>()=>{m.current&&clearTimeout(m.current),v.current&&clearTimeout(v.current)},[]),(0,it.useEffect)(()=>{let w=()=>p(!!(document.fullscreenElement||document.webkitFullscreenElement));return document.addEventListener(\"fullscreenchange\",w),document.addEventListener(\"webkitfullscreenchange\",w),()=>{document.removeEventListener(\"fullscreenchange\",w),document.removeEventListener(\"webkitfullscreenchange\",w)}},[]);let z=(0,it.useCallback)(()=>{let w=u.current,C=document;C.fullscreenElement||C.webkitFullscreenElement?(C.exitFullscreen||C.webkitExitFullscreen).call(C):(w.requestFullscreen||w.webkitRequestFullscreen)?.call(w)},[]),O=[\"initializing\",\"loading-metadata\",\"loading-first-frame\",\"buffering\",\"seeking\",\"switching-backend\"].includes(x.state),F=x.state===\"error\"||x.state===\"unsupported\",Dt=!d&&x.state===\"playing\"&&!F,za=x.plan?.mode===\"audio-only\",Rt=l||t.poster,lt=!!Rt&&([\"initializing\",\"loading-metadata\",\"loading-first-frame\",\"switching-backend\",\"unsupported\",\"error\"].includes(x.state)||za),It=w=>{if(!r)return;let C=x.seekTarget??x.currentTime;r.seek(C+w),M((w>0?\"+\":\"\")+w+\" \\u79D2\")},te=w=>{if(!r||w.target.tagName===\"INPUT\")return;R();let C=w.key,de=x.duration;if(C===\" \"||C===\"k\"||C===\"K\")w.preventDefault(),r.togglePlay();else if(C===\"ArrowLeft\")w.preventDefault(),It(-5);else if(C===\"ArrowRight\")w.preventDefault(),It(5);else if(C===\"j\"||C===\"J\")It(-10);else if(C===\"l\"||C===\"L\")It(10);else if(C===\"ArrowUp\")w.preventDefault(),r.setVolume(x.volume+.05),M(\"\\u97F3\\u91CF \"+Math.round(Math.min(1,x.volume+.05)*100)+\"%\");else if(C===\"ArrowDown\")w.preventDefault(),r.setVolume(x.volume-.05),M(\"\\u97F3\\u91CF \"+Math.round(Math.max(0,x.volume-.05)*100)+\"%\");else if(C===\"m\"||C===\"M\")r.setMuted(!x.muted);else if(C===\"f\"||C===\"F\")z();else if(C===\"i\"||C===\"I\")g(he=>!he);else if(C===\"Home\")r.seek(0);else if(C===\"End\")r.seek(de);else if(/^[0-9]$/.test(C)&&de)r.seek(de*+C/10);else if(C===\">\"||C===\".\"){let he=Math.min(2,x.rate+.25);r.setPlaybackRate(he),M(he+\"\\xD7\")}else if(C===\"<\"||C===\",\"){let he=Math.max(.25,x.rate-.25);r.setPlaybackRate(he),M(he+\"\\xD7\")}else C===\"Escape\"&&!document.fullscreenElement&&a&&a()},rt=w=>{if(r)if(R(),u.current?.focus({preventScroll:!0}),w.pointerType===\"touch\"){let C=Date.now(),de=u.current.getBoundingClientRect(),he=(w.clientX-de.left)/de.width;C-S.current.t<300?(S.current.t=0,he<.33?It(-10):he>.67?It(10):r.togglePlay()):(S.current={t:C,x:he},h(Np=>!Np))}else r.togglePlay()};return(0,Et.jsxs)(\"div\",{ref:u,className:\"gpp\"+(Dt?\" idle\":\"\"),tabIndex:0,onKeyDown:te,onMouseMove:R,onPointerDown:R,\"aria-label\":\"\\u89C6\\u9891\\u64AD\\u653E\\u5668\",children:[(0,Et.jsx)(\"div\",{ref:s,className:\"gpp-stage\",onPointerUp:rt,onDoubleClick:w=>{w.pointerType!==\"touch\"&&z()}}),lt&&(0,Et.jsx)(\"div\",{className:\"gpp-poster\"+(za?\" audio\":\"\"),children:(0,Et.jsx)(\"img\",{src:Rt,alt:\"\"})}),!F&&r&&(0,Et.jsx)(xp,{snap:x,onPlay:()=>{r.play()}}),E&&(0,Et.jsx)(\"div\",{className:\"gpp-center\",children:(0,Et.jsx)(\"div\",{className:\"gpp-tip\",children:E})}),(0,Et.jsxs)(\"div\",{className:\"gpp-top\",style:Dt?{opacity:0}:void 0,children:[(0,Et.jsx)(\"span\",{className:\"t\",children:t.name||\"\"}),x.notice&&(0,Et.jsx)(\"span\",{className:\"gpp-badge warn\",children:x.notice}),x.warnings.length>0&&(0,Et.jsxs)(\"span\",{className:\"gpp-badge\",title:x.warnings.join(`\n`),children:[x.warnings.length,\" \\u6761\\u63D0\\u793A\"]})]}),b&&(0,Et.jsxs)(\"div\",{className:\"gpp-info\",onClick:w=>w.stopPropagation(),children:[(0,Et.jsx)(is,{report:x.report,info:x.info}),(0,Et.jsx)(\"pre\",{children:r?rg(r):\"\"})]}),F&&r&&(0,Et.jsx)(Cp,{snap:x,onRetry:()=>{r.retry()},onClose:a,downloadUrl:t.downloadUrl,onSwitch:w=>{r.switchBackend(w).catch(()=>{})}}),r&&!F&&(0,Et.jsx)(Rp,{ctrl:r,snap:x,fullscreen:c,onFullscreen:z,onClose:a,onToggleInfo:()=>g(w=>!w),onPreview:()=>{}}),!r&&O&&null]})}function rg(t){let e=t.getDiagnostics(),a=e.metrics,n=e.network,i=u=>u===null?\"\\u2014\":u+\" ms\",l=u=>((u||0)/1048576).toFixed(2)+\" MB\";return[`\\u4F1A\\u8BDD ${a.sessionId} \\xB7 \\u540E\\u7AEF ${a.backend||\"\\u2014\"} \\xB7 \\u72B6\\u6001 ${a.state}`,`\\u521D\\u59CB\\u5316 ${i(a.initMs)} \\xB7 \\u5143\\u6570\\u636E ${i(a.metadataMs)} \\xB7 \\u9996\\u5E27 ${i(a.firstFrameMs)} \\xB7 \\u70B9\\u51FB\\u5230\\u64AD\\u653E ${i(a.clickToPlayMs)}`,`\\u7F13\\u51B2 ${a.bufferingCount} \\u6B21 / ${a.bufferingTotalMs} ms \\xB7 Seek ${a.seekCount} \\u6B21\\uFF08\\u6062\\u590D ${a.seekRecoveryMs.join(\",\")||\"\\u2014\"} ms\\uFF09\\xB7 \\u89E3\\u7801\\u5931\\u8D25 ${a.decodeFailures}`,n.requests!==void 0?`\\u8BF7\\u6C42 ${n.requests} \\xB7 206 ${n.status206} \\xB7 200\\u56DE\\u9000 ${n.status200Fallback} \\xB7 \\u7F13\\u5B58\\u547D\\u4E2D ${n.cacheHits} \\xB7 \\u5408\\u5E76 ${n.coalesced} \\xB7 \\u53D6\\u6D88 ${n.cancelled} \\xB7 \\u91CD\\u8BD5 ${n.retries} \\xB7 HTTP2\\u9519\\u8BEF ${n.http2Errors}`:\"\",n.requests!==void 0?`\\u5B57\\u8282\\uFF1A\\u63A5\\u6536 ${l(n.upstreamReceivedBytes)} \\xB7 \\u6709\\u7528 ${l(n.usefulBytes)} \\xB7 \\u4E22\\u5F03 ${l(n.discardedBytes)} \\xB7 \\u4E0B\\u53D1 ${l(n.downstreamBytes)} \\xB7 \\u7F13\\u5B58 ${l(n.cacheBytes)}/${l(n.cacheLimit)}`:\"\",`\\u540E\\u7AEF\\uFF1A${JSON.stringify(e.backendStats)}`].filter(Boolean).join(`\n`)}var Bp=ft(zt(),1),og=\"0.1.4b\";function cg(t,e){let a=(0,_p.createRoot)(t),n=null,i=e.poster,l=!1,u=()=>{l||a.render((0,Bp.jsx)(Up,{source:e,autoplay:e.autoplay!==!1,poster:i,onClose:e.onClose,onController:s=>{n=s}}))};return u(),{setPoster(s){i=s,u()},controller:()=>n,destroy(){if(!l){l=!0;try{a.unmount()}catch{}}}}}globalThis.GPPlayer={mount:cg,version:og};})();\n";
const SW_JS = String.raw`/* Gitpan 媒体加速（Service Worker） v3
 * 拦截 <video> / <audio> 发起的 Range 请求，拆成与 GitHub 20MB 分片对齐的小分段（1 / 2 / 4MB，由页面按设备决定），
 * 并发下载并缓存在内存里。
 *
 * v3 相比 v2 的关键变化（0.1.3b）：
 *  - 响应只包含“已经在内存里的数据”：先等第一个分段就绪，再返回一个有界的 206（Content-Range 如实描述返回的部分，
 *    浏览器会自动继续请求后面的部分）。因此响应头发出之后不会再因为后面的分段失败而被掐断；
 *  - 失败后的兜底不再是原样转发（bytes=0- 会变成整文件长流），而是有界的直连 Range，并计入统计和原因；
 *  - 每次请求有 requestId（SW 生成，随分段请求以 X-Gp-Req 发给 Worker），SW 保留最近的追踪记录，可与 Worker 日志按 id 关联；
 *  - 播放会话 sid、拖动代数 gen：旧会话的 release / seek 提示、旧请求的完成都不会改变新会话的位置与预读；
 *  - 优先级：当前位置需要 > 拖动目标 > 即将播放 > 普通预读 > 远距离；低优先级任务最多占用 并发-1 个槽位，永远给紧急请求留一个；
 *  - 分段下载有首字节超时和空闲超时，不再“整段 30 秒 × 3 次”地空等；每个响应都校验 206 / Content-Range / 长度；
 *  - 预读窗口按“码率 / 下载速度”自适应；统计新增：兜底直连、绕过原因、预读命中、被抢占、当前活动任务、SW 运行时长。
 * 缓存只在 SW 内存里，浏览器随时可能结束 SW（计数也随之清零，snapshot 里的 up 是本实例已运行毫秒数）。 */
'use strict';
var SWV = 3;
var MB = 1048576;
var TTFB_MS = 10000, IDLE_MS = 8000, READY_MS = 20000, DIRECT_MS = 20000, CAP_DIRECT = 4 * MB;
var P_NEED = 0, P_SEEK = 10, P_AHEAD = 100, P_BULK = 1000, P_FAR = 2000;
var capBytes = 48 * MB; // 缓存上限（页面可通过消息调低，例如内存紧张时）
var curConc = 4;
var files = new Map(); // 文件键 -> 文件状态
var ents = new Map(); // 文件键|分段大小|序号 -> 分段条目
var queue = []; // 等待下载的条目
var running = 0, lowRunning = 0;
var bytes = 0; // 已缓存的字节数（仅 state = done 的条目）
var pendingKf = new Map();
var st = { req: 0, seg: 0, segBytes: 0, hit: 0, miss: 0, aborted: 0, evict: 0, seeks: 0, hint: 0, hintStale: 0, workerHit: 0, workerMiss: 0, retry: 0, errors: 0, netErrors: 0, prefetch: 0, pfHit: 0, preempted: 0, ttfbMs: 0, ttfbN: 0, fallback: 0, bypass: 0, cancelReq: 0, partial: 0, started: Date.now() };
var fbReasons = {}, bypReasons = {};
var net = { kbps: 0, fails: 0, ok: 0 }; // kbps：单个分段下载速度的滑动平均（KB/s）
var traces = [], ridN = 0;
function noop() {}
function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
function sleep(ms, sig) {
  return new Promise(function (r) {
    var t = setTimeout(r, ms);
    if (sig) sig.addEventListener('abort', function () { clearTimeout(t); r(); });
  });
}
function abortErr() { var e = new Error('aborted'); e.name = 'AbortError'; return e; }
function jitter(ms) { return Math.round(ms * (0.5 + Math.random() * 0.5)); }
function count(map, k) { map[k] = (map[k] || 0) + 1; }
function newRid(tag) { ridN++; return 'sw' + (Date.now() % 1679616).toString(36) + ridN.toString(36) + (tag || ''); }
function tracePush(t) { traces.push(t); if (traces.length > 120) traces.shift(); }
function shortKey(k) { var m = /id=([0-9a-f]{6})/.exec(k); return m ? m[1] : k.slice(-12); }

self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var d = req.destination;
  // 播放器的请求，或页面显式标记（X-Gp-Sw）的 Range 读取（例如 MP4 关键帧索引分析）
  if (d !== 'video' && d !== 'audio' && req.headers.get('X-Gp-Sw') !== '1') return;
  var u = new URL(req.url);
  if (u.origin !== self.location.origin) return;
  if (u.pathname !== '/api/file' && u.pathname !== '/api/s/file') return;
  if (u.searchParams.has('dl')) { st.bypass++; count(bypReasons, 'download'); return; }
  if (!u.searchParams.has('mt')) { st.bypass++; count(bypReasons, 'no-mt'); return; }
  var rg = req.headers.get('Range');
  if (!rg) { st.bypass++; count(bypReasons, 'no-range'); return; }
  var m = /^bytes=(\d*)-(\d*)$/.exec(rg.trim());
  if (!m || (m[1] === '' && m[2] === '')) { st.bypass++; count(bypReasons, 'bad-range'); return; }
  var aux = d !== 'video' && d !== 'audio'; // 页面的辅助读取（如 MP4 分析）：可以用缓存，但不代表播放位置
  var rid = req.headers.get('X-Gp-Req') || newRid(aux ? 'x' : '');
  e.respondWith(handle(u, m, rg, aux, rid, req.signal).catch(function (err) {
    if (err && err.name === 'AbortError') return new Response(null, { status: 499 });
    return direct(u, m, rid, (err && err.message) || 'error');
  }));
});
self.addEventListener('message', function (ev) {
  var d = ev.data || {}, f;
  if (d.t === 'cfg') {
    if (d.cap) { capBytes = clamp(d.cap, 4 * MB, 96 * MB); evict(); }
  } else if (d.t === 'release') { // 预览关闭：放弃预读、解除保护，并把缓存压到较低水位
    f = files.get(d.k);
    if (f && (!d.sid || !f.sid || d.sid === f.sid)) { f.active = false; cancelAll(f); unpin(f); evict(Math.floor(capBytes / 4)); } // 旧会话迟到的 release 不能影响重新打开的新会话
  } else if (d.t === 'seek') { // 页面在 seeking 事件里给的提示，比播放器自己的 Range 请求更早
    f = files.get(d.k);
    if (f && (!d.sid || !f.sid || d.sid === f.sid)) {
      if (d.gen != null) { if (d.gen < f.hintGen) { st.hintStale++; return; } f.hintGen = d.gen; }
      seekHint(f, d.time);
    }
  } else if (d.t === 'kf') { // MP4 关键帧索引：[[秒, 字节偏移], ...] 以及时长（用于估算码率）
    f = files.get(d.k);
    if (f) { f.kf = d.idx; if (d.dur > 0 && f.total) f.rate = f.total / d.dur; else if (d.dur > 0) f.dur = d.dur; }
    else { pendingKf.set(d.k, { idx: d.idx, dur: d.dur }); if (pendingKf.size > 8) pendingKf.delete(pendingKf.keys().next().value); }
  } else if (d.t === 'stats' && ev.source) {
    ev.source.postMessage({ t: 'stats', v: snapshot() });
  }
});

function snapshot() {
  var act = [];
  ents.forEach(function (e) { if (e.state === 'run' || e.state === 'q') act.push({ f: shortKey(e.f.key), i: e.idx, s: e.state, p: e.prio, r: e.refs }); });
  return {
    v: SWV, up: Date.now() - st.started,
    st: st, bytes: bytes, cap: capBytes, ents: ents.size, running: running, lowRunning: lowRunning, queued: queue.length, files: files.size,
    kbps: Math.round(net.kbps), conc: effConc(), hitRate: st.hit + st.miss ? st.hit / (st.hit + st.miss) : 0,
    ttfbMs: st.ttfbN ? Math.round(st.ttfbMs / st.ttfbN) : 0,
    fb: fbReasons, byp: bypReasons, active: act.slice(0, 12), traces: traces.slice(-40),
    fl: Array.from(files.values()).slice(0, 6).map(function (f) { return { k: shortKey(f.key), focus: f.focus, lastSeg: f.lastSeg, gen: f.gen, sid: f.sid, total: f.total, served: f.served, active: f.active }; }),
  };
}
/** 有效并发：页面给的并发数，在网速很慢或连续出错时下调（更多并发在慢网络下只会让“当前最需要的分段”更慢） */
function effConc() {
  var c = curConc;
  if (net.kbps && net.kbps < 350) c = Math.min(c, 2);
  if (net.fails >= 3) c = Math.max(1, c - 1);
  return c;
}
function cfgFrom(u) {
  var mt = parseInt(u.searchParams.get('mt'), 10) || 4;
  var sg = parseInt(u.searchParams.get('sg'), 10);
  var cm = parseInt(u.searchParams.get('cm'), 10);
  // 分段只允许 1 / 2 / 4MB：它们都能整除 20MB 的 GitHub 分片，所以一个分段不会跨越两个 GitHub 分片
  return { conc: clamp(mt, 1, 8), seg: (sg === 1 || sg === 2 || sg === 4 ? sg : 2) * MB, cap: clamp(cm || 48, 8, 96) * MB };
}
function getFile(key, url, cfg) {
  var f = files.get(key);
  if (!f) {
    if (files.size >= 24) { // 文件状态表也要有上限：丢弃最久没用的、且没有缓存分段的
      var it = files.keys(), k;
      while (!(k = it.next()).done) {
        var o = files.get(k.value), used = false;
        ents.forEach(function (e) { if (e.f === o) used = true; });
        if (!used) { files.delete(k.value); break; }
      }
    }
    var pk = pendingKf.get(key);
    f = { key: key, url: url, seg: cfg.seg, total: 0, type: 'application/octet-stream', focus: 0, epoch: 0, gen: 0, hintGen: 0, sid: '', active: true,
      lastSeg: -1, tail: false, kf: pk ? pk.idx : null, rate: 0, dur: pk ? pk.dur : 0, served: 0 };
    pendingKf.delete(key);
    files.set(key, f);
  }
  f.active = true;
  return f;
}

/* ---------- 分段条目 ---------- */
function ekey(f, idx) { return f.key + '|' + f.seg + '|' + idx; }
function isLow(prio) { return prio >= P_AHEAD; }
/** 取得 / 创建分段。hold = 调用者将等待它（引用计数 +1）；pf = 预取（没有人在等，但属于当前位置） */
function want(f, idx, prio, hold, pf) {
  var k = ekey(f, idx), e = ents.get(k);
  if (e) {
    if (hold) e.refs++;
    if (pf) e.pf = true;
    if (e.state === 'q' && prio < e.prio) e.prio = prio;
    e.t = Date.now();
    ents.delete(k); ents.set(k, e); // 刷新 LRU 顺序
    if (e.state === 'done') { st.hit++; if (hold && e.wasPf) { st.pfHit++; e.wasPf = false; } }
    if (hold && !isLow(prio) && e.state === 'q') pump();
    return e;
  }
  e = { k: k, f: f, idx: idx, seg: f.seg, state: 'q', refs: hold ? 1 : 0, pf: !!pf, wasPf: !!pf && !hold, epoch: f.epoch, prio: prio, buf: null, size: 0,
    pin: false, cancelled: false, low: false, ac: new AbortController(), t: Date.now(), p: null, resolve: null, reject: null };
  e.p = new Promise(function (res, rej) { e.resolve = res; e.reject = rej; });
  e.p.catch(noop);
  ents.set(k, e);
  queue.push(e);
  st.miss++;
  if (pf && !hold) st.prefetch++;
  if (!isLow(prio) && running >= effConc()) preemptLow(); // 紧急请求不能被预读占满的槽位挡住
  pump();
  return e;
}
/** 所有槽位都被没人等待的低优先级预读占着时，中止其中一个，把槽位让给紧急请求 */
function preemptLow() {
  var victim = null;
  ents.forEach(function (e) { if (e.state === 'run' && e.low && e.refs <= 0 && (!victim || e.prio > victim.prio)) victim = e; });
  if (victim) { st.preempted++; victim.pf = false; maybeCancel(victim); }
}
function pump() {
  while (running < effConc() && queue.length) {
    var best = -1, i;
    for (i = 0; i < queue.length; i++) if (!queue[i].cancelled && (best < 0 || queue[i].prio < queue[best].prio)) best = i;
    if (best < 0) { queue.length = 0; break; }
    var e = queue[best];
    // 低优先级任务最多占用 并发-1 个槽位：永远给“当前位置 / 拖动目标”留一个，不会被预读堵住
    if (isLow(e.prio) && effConc() > 1 && lowRunning >= effConc() - 1) break;
    queue.splice(best, 1);
    e.state = 'run';
    e.low = isLow(e.prio);
    if (e.low) lowRunning++;
    running++;
    startRun(e);
  }
}
function finishSlot(e) { running--; if (e.low) lowRunning--; }
function startRun(e) {
  fetchSeg(e).then(function (buf) {
    finishSlot(e);
    if (e.cancelled && ents.get(e.k) !== e) { e.state = 'err'; e.reject(abortErr()); pump(); return; } // 已被放弃：丢弃结果，不记账
    e.buf = buf; e.size = buf.length; e.state = 'done'; e.t = Date.now();
    bytes += e.size; // 只在这里加一次；淘汰时只扣一次
    e.resolve(buf);
    evict();
    pump();
  }, function (err) {
    finishSlot(e);
    e.state = 'err';
    if (ents.get(e.k) === e) ents.delete(e.k);
    if (!e.cancelled) { st.errors++; net.fails++; net.ok = 0; }
    e.reject(err);
    pump();
  });
}
/** 某个等待者不再需要这个分段 */
function release(e) {
  e.refs--;
  if (e.refs <= 0) maybeCancel(e);
}
function maybeCancel(e) {
  if (e.state === 'done' || e.state === 'err' || e.refs > 0) return;
  if (e.pf && e.epoch === e.f.epoch && e.f.active) return; // 属于当前位置的预取，保留
  e.cancelled = true;
  st.aborted++;
  if (e.state === 'q') {
    var i = queue.indexOf(e);
    if (i >= 0) queue.splice(i, 1);
    if (ents.get(e.k) === e) ents.delete(e.k);
    e.state = 'err';
    e.reject(abortErr());
  } else {
    if (ents.get(e.k) === e) ents.delete(e.k); // 立即移出：之后对同一分段的新请求会创建新条目，不会拿到被中止的这个
    e.ac.abort(); // 下载中：中止网络请求，startRun 的失败分支负责收尾
  }
}
/** 位置发生跳转后：放弃旧位置上没有人等待的预读 */
function cancelStale(f) {
  Array.from(ents.values()).forEach(function (e) {
    if (e.f === f && e.state !== 'done' && e.refs <= 0 && e.epoch < f.epoch) maybeCancel(e);
  });
}
function cancelAll(f) {
  Array.from(ents.values()).forEach(function (e) { if (e.f === f && e.state !== 'done' && e.refs <= 0) { e.pf = false; maybeCancel(e); } });
}
function unpin(f) { ents.forEach(function (e) { if (e.f === f) e.pin = false; }); }
/** 文件大小与之前记录的不一致（文件被替换 / 缓存键冲突）：丢弃这个文件所有已缓存的分段，重新开始 */
function invalidateFile(f) {
  Array.from(ents.values()).forEach(function (e) {
    if (e.f !== f) return;
    if (e.state === 'done') { bytes -= e.size; e.buf = null; e.state = 'gone'; ents.delete(e.k); }
    else if (e.state !== 'err') { e.refs = 0; e.pf = false; e.epoch = -1; maybeCancel(e); }
  });
  f.total = 0; f.rate = 0; f.lastSeg = -1;
}

/* ---------- 缓存淘汰 ---------- */
function evict(limit) {
  if (limit == null) limit = capBytes;
  if (bytes <= limit) return;
  var now = Date.now(), c = [];
  ents.forEach(function (e) {
    if (e.state === 'done' && e.refs <= 0 && !(e.pin && e.f.active)) c.push(e);
  });
  function score(e) {
    if (!e.f.active) return 1e9 + (now - e.t); // 已关闭的文件：最久未用的先淘汰
    var d = e.idx - e.f.focus; // 活动文件：离播放位置越远越先淘汰，后方（已播放）按 2 倍距离算
    return d < 0 ? -d * 2 : d;
  }
  c.sort(function (a, b) { return score(b) - score(a); });
  for (var i = 0; i < c.length && bytes > limit; i++) {
    var e = c[i];
    ents.delete(e.k);
    bytes -= e.size;
    e.buf = null;
    e.state = 'gone';
    st.evict++;
  }
}

/* ---------- 下载一个分段（首字节超时 + 空闲超时 + 有限重试 + 校验 + 可中止） ---------- */
async function readBody(r, sig, idleMs, expect) {
  var rd = r.body.getReader(), parts = [], got = 0, idle = false, tm;
  function arm() { clearTimeout(tm); tm = setTimeout(function () { idle = true; try { rd.cancel(); } catch (e) {} }, idleMs); }
  arm();
  try {
    for (;;) {
      var x = await rd.read();
      if (x.done) break;
      parts.push(x.value); got += x.value.length;
      if (got > expect) throw new Error('分段数据超出预期长度');
      arm();
    }
  } finally { clearTimeout(tm); }
  if (idle) { var te = new Error('下载停滞'); te.stall = true; throw te; }
  var out = new Uint8Array(got), p = 0;
  for (var i = 0; i < parts.length; i++) { out.set(parts[i], p); p += parts[i].length; }
  return out;
}
async function fetchSeg(e) {
  var f = e.f, a = e.idx * e.seg, b = a + e.seg - 1, lastErr;
  for (var t = 0; t < 3; t++) {
    if (e.cancelled) throw abortErr();
    var rid = newRid('s' + e.idx + (t ? 'r' + t : ''));
    var tr = { rid: rid, f: shortKey(f.key), rg: 'bytes=' + a + '-' + b, t0: Date.now(), st: 0, n: 0, ms: 0, cache: '', err: '', p: e.prio };
    var timedOut = false, ac = e.ac;
    var tm = setTimeout(function () { timedOut = true; ac.abort(); }, TTFB_MS); // 首字节超时（Worker 先读完整个分段才发响应头）
    try {
      var t0 = performance.now();
      var r = await fetch(f.url, { headers: { Range: 'bytes=' + a + '-' + b, 'X-Gp-Req': rid }, credentials: 'same-origin', signal: ac.signal });
      clearTimeout(tm);
      tr.st = r.status;
      if (r.status !== 206) {
        var er = new Error('HTTP ' + r.status); er.status = r.status;
        try { await r.body.cancel(); } catch (x) {}
        throw er;
      }
      var cr = /^bytes (\d+)-(\d+)\/(\d+)\s*$/.exec(r.headers.get('Content-Range') || '');
      if (!cr || parseInt(cr[1], 10) !== a) throw new Error('Content-Range 与请求不一致');
      var total = parseInt(cr[3], 10);
      if (f.total && f.total !== total) { invalidateFile(f); throw new Error('文件大小变化'); }
      var wantLen = Math.min(e.seg, total - a);
      if (parseInt(cr[2], 10) !== a + wantLen - 1) throw new Error('Content-Range 长度与分段不符');
      var ttfb = performance.now() - t0;
      var buf = await readBody(r, ac.signal, IDLE_MS, wantLen);
      if (buf.length !== wantLen) throw new Error('分段长度不符（' + buf.length + '/' + wantLen + '）');
      f.total = total; f.type = r.headers.get('Content-Type') || f.type;
      if (f.dur && !f.rate) f.rate = total / f.dur;
      var ms = Math.max(1, performance.now() - t0);
      var kbps = buf.length / 1024 / (ms / 1000);
      net.kbps = net.kbps ? net.kbps * 0.7 + kbps * 0.3 : kbps;
      if (++net.ok >= 5) { net.fails = 0; }
      st.seg++; st.segBytes += buf.length; st.ttfbMs += ttfb; st.ttfbN++;
      var xc = r.headers.get('X-Gp-Cache'); tr.cache = xc || '';
      if (xc === 'hit') st.workerHit++; else if (xc) st.workerMiss++;
      tr.n = buf.length; tr.ms = Math.round(ms); tracePush(tr);
      return buf;
    } catch (err) {
      clearTimeout(tm);
      lastErr = err;
      tr.err = timedOut ? 'ttfb-timeout' : String((err && err.message) || err).slice(0, 80); tr.ms = Math.round(Date.now() - tr.t0); tracePush(tr);
      if (e.cancelled) throw abortErr();
      if (timedOut) e.ac = new AbortController();
      else if (err.status && err.status < 500 && err.status !== 429 && err.status !== 404) break; // 不可重试
      else if (!err.status && !(err instanceof TypeError) && !err.stall) { /* 校验类错误（长度 / Content-Range）：值得重试一次 */ }
      if (err instanceof TypeError) st.netErrors++; // 网络层错误（包括 net::ERR_HTTP2_PROTOCOL_ERROR）
      if (t < 2) { st.retry++; await sleep(jitter(300 * Math.pow(2, t)), e.ac.signal); }
    } finally { clearTimeout(tm); }
  }
  throw lastErr;
}

/* ---------- 兜底：有界直连（绝不原样转发 bytes=0- 这样的开放式请求） ---------- */
function directRange(m) {
  if (m[1] === '') return 'bytes=-' + Math.min(parseInt(m[2], 10), CAP_DIRECT);
  var s = parseInt(m[1], 10), e = m[2] ? Math.min(parseInt(m[2], 10), s + CAP_DIRECT - 1) : s + CAP_DIRECT - 1;
  return 'bytes=' + s + '-' + e;
}
function direct(u, m, rid, reason) {
  st.fallback++; count(fbReasons, String(reason).slice(0, 40));
  var clean = new URL(u.href);
  ['mt', 'sg', 'cm', 'sid'].forEach(function (k) { clean.searchParams.delete(k); });
  var ac = new AbortController(), tm = setTimeout(function () { ac.abort(); }, DIRECT_MS);
  var tr = { rid: rid + 'd', f: '', rg: directRange(m), t0: Date.now(), st: 0, n: 0, ms: 0, cache: 'direct', err: String(reason).slice(0, 60), p: -1 };
  return fetch(clean.pathname + clean.search, { headers: { Range: directRange(m), 'X-Gp-Req': rid + 'd' }, credentials: 'same-origin', signal: ac.signal })
    .then(function (r) { tr.st = r.status; tr.ms = Date.now() - tr.t0; tracePush(tr); clearTimeout(tm); return r; })
    .catch(function (err) { tr.err += ' / ' + String((err && err.message) || err).slice(0, 40); tracePush(tr); clearTimeout(tm); throw err; });
}

/* ---------- 预读窗口：按码率 / 下载速度自适应 ---------- */
function aheadSegs(f) {
  var conc = Math.max(1, effConc());
  if (f.served < 2) return Math.min(conc, 2); // 起播阶段：首帧优先，只多取一个分段，别让预读和首帧抢带宽
  if (!f.rate) return conc;
  var needSegs = Math.ceil((f.rate * 15) / f.seg); // 目标：领先播放位置约 15 秒
  var bps = net.kbps * 1024;
  if (bps && bps < f.rate * 1.3) return conc; // 下载速度勉强跟得上码率：尽量多取
  return clamp(needSegs, 1, conc);
}

/* ---------- 处理一个 Range 请求 ---------- */
function withTimeout(p, ms) {
  var tm;
  return Promise.race([p, new Promise(function (_, rej) { tm = setTimeout(function () { var e = new Error('等待分段超时'); rej(e); }, ms); })]).then(function (v) { clearTimeout(tm); return v; }, function (e) { clearTimeout(tm); throw e; });
}
async function handle(u, m, rg, aux, rid, signal) {
  var cfg = cfgFrom(u);
  var clean = new URL(u.href), sid = u.searchParams.get('sid') || '';
  ['mt', 'sg', 'cm', 'sid'].forEach(function (k) { clean.searchParams.delete(k); });
  var url = clean.pathname + clean.search, key = url;
  var f = getFile(key, url, cfg);
  curConc = cfg.conc;
  capBytes = cfg.cap;
  if (sid && f.sid !== sid) { // 新的播放会话（例如重新打开同一个视频）：旧会话的位置 / 预读 / 提示全部作废
    f.sid = sid; f.hintGen = 0; f.lastSeg = -1; f.served = 0; f.epoch++; f.gen++; cancelStale(f);
  }
  st.req++;
  var SEG = f.seg;
  if (!f.total) {
    // 第一次访问该文件：先下载起始位置所在的分段，顺便从 Content-Range 得到文件总大小
    var idx0 = m[1] === '' ? 0 : Math.floor(parseInt(m[1], 10) / SEG);
    var e0 = want(f, idx0, P_NEED, true, false);
    try { await withTimeout(e0.p, READY_MS); } finally { release(e0); }
    if (!f.total) throw new Error('无法确定文件大小');
  }
  var total = f.total, start, end;
  if (m[1] === '') {
    start = Math.max(0, total - parseInt(m[2], 10));
    end = total - 1;
  } else {
    start = parseInt(m[1], 10);
    end = m[2] ? Math.min(parseInt(m[2], 10), total - 1) : total - 1;
  }
  if (start >= total || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + total, 'X-Gp-Req': rid } });
  var first = Math.floor(start / SEG), last = Math.floor(end / SEG), tailIdx = Math.floor((total - 1) / SEG);

  // 位置判断：与上一次请求连续 → 顺序播放；否则视为拖动，放弃旧位置的预读。
  // myGen：本请求所属的“位置代数”。更晚的位置请求会让它过期，过期请求不能再改写播放位置 / 焦点 / 预读。
  var myGen = f.gen;
  if (aux) {
    // 辅助读取不改变播放位置：不触发拖动判断、不取消预读、不影响淘汰评分
  } else if (first === tailIdx && tailIdx > 1 && f.lastSeg !== tailIdx && f.lastSeg !== tailIdx - 1 && !m[2]) {
    // 常见于 moov 在文件末尾的 MP4：播放器先读尾部元数据再回到开头。头尾两个分段保护起来不被淘汰。
    f.tail = true;
    pinSeg(f, tailIdx); pinSeg(f, 0);
  } else {
    if (f.lastSeg >= 0 && first !== f.lastSeg && first !== f.lastSeg + 1) { f.epoch++; st.seeks++; cancelStale(f); }
    f.focus = first; f.gen++; myGen = f.gen;
  }
  var hdr = function (s, e2) {
    return {
      'Content-Type': f.type,
      'Content-Length': String(e2 - s + 1),
      'Content-Range': 'bytes ' + s + '-' + e2 + '/' + total,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=0',
      'X-Gp-Req': rid,
      'X-Gp-Sw': String(SWV),
    };
  };

  if (!aux) {
    /* 媒体元素的请求：只返回“已经在内存里”的数据（一个有界的 206）。
     * 先等第一个分段就绪（失败 → 抛出 → 有界直连兜底，此时响应头还没发出）；后面已经缓存好的分段顺带一起返回，
     * 没缓存的不等，由浏览器按 Content-Range 继续请求。这样响应头发出后不会再因为后续分段失败而被掐断。 */
    var held0 = want(f, first, P_NEED, true, false), aborted = false;
    var onAbort = function () { if (aborted) return; aborted = true; st.cancelReq++; release(held0); };
    if (signal) { if (signal.aborted) { onAbort(); throw abortErr(); } signal.addEventListener('abort', onAbort, { once: true }); }
    var buf0;
    try { buf0 = await withTimeout(held0.p, READY_MS); }
    catch (err) { if (!aborted) { aborted = true; release(held0); } throw err; }
    if (signal) signal.removeEventListener('abort', onAbort);
    if (aborted) throw abortErr();
    release(held0);
    var segsOut = [first];
    var maxSegs = 3;
    while (segsOut.length < maxSegs && segsOut[segsOut.length - 1] < last) {
      var nx = ents.get(ekey(f, segsOut[segsOut.length - 1] + 1));
      if (nx && nx.state === 'done') segsOut.push(nx.idx); else break;
    }
    var lastOut = segsOut[segsOut.length - 1];
    var rEnd = Math.min(end, (lastOut + 1) * SEG - 1);
    if (rEnd < end) st.partial++;
    var views = segsOut.map(function (idx) {
      var e3 = idx === first ? held0 : ents.get(ekey(f, idx)), b = idx === first ? buf0 : e3.buf;
      var s0 = idx * SEG, from = Math.max(start - s0, 0), to = Math.min(rEnd - s0 + 1, b.length);
      return from === 0 && to === b.length ? b : b.subarray(from, to);
    });
    if (myGen === f.gen) { f.lastSeg = lastOut; f.focus = Math.max(f.focus, lastOut); f.served++; }
    // 预读：紧随其后的分段（按码率 / 速度自适应）；只有“当前代”的请求才有资格预读
    if (myGen === f.gen) {
      var ah = aheadSegs(f);
      for (var q = 1; q <= ah && lastOut + q <= tailIdx; q++) {
        if (bytes + SEG * q > capBytes * 0.85) break;
        want(f, lastOut + q, q === 1 ? P_AHEAD : P_BULK + q, false, true);
      }
    }
    var body = new ReadableStream({ start: function (c) { views.forEach(function (v) { c.enqueue(v); }); c.close(); } });
    return new Response(body, { status: 206, headers: hdr(start, rEnd) });
  }

  /* 页面的辅助读取（MP4 分析等）：精确返回请求的整个范围，流式输出 */
  var nextFetch = first, nextEmit = first, held = {}, closed = false;
  function window_() { return Math.max(1, effConc()); }
  function top() {
    while (nextFetch <= last && nextFetch - nextEmit < window_()) {
      held[nextFetch] = want(f, nextFetch, P_NEED + (nextFetch - nextEmit), true, false);
      nextFetch++;
    }
    for (var k in held) if (held[k].state === 'q') held[k].prio = Math.min(held[k].prio, P_NEED + Number(k) - nextEmit);
  }
  function cleanup() {
    closed = true;
    for (var k in held) release(held[k]);
    held = {};
    nextFetch = last + 1;
  }
  var stream = new ReadableStream({
    start: function () { top(); },
    pull: async function (c) {
      if (closed) return;
      if (nextEmit > last) { c.close(); return; }
      top();
      var i = nextEmit, e = held[i], buf;
      try { buf = await e.p; } catch (err) { cleanup(); c.error(err); return; }
      if (closed) return;
      delete held[i];
      nextEmit++;
      var s = i * SEG, from = Math.max(start - s, 0), to = Math.min(end - s + 1, buf.length);
      c.enqueue(from === 0 && to === buf.length ? buf : buf.subarray(from, to)); // 视图，不复制
      release(e);
      top();
      if (nextEmit > last) { c.close(); closed = true; }
    },
    cancel: function () { cleanup(); },
  });
  return new Response(stream, { status: 206, headers: hdr(start, end) });
}
function pinSeg(f, idx) {
  var e = ents.get(ekey(f, idx));
  if (e) e.pin = true; else want(f, idx, P_FAR, false, true).pin = true;
}
/** 页面报告了拖动：先放弃旧位置的预读；有关键帧索引就直接预取目标关键帧所在分段（不做线性估算） */
function seekHint(f, time) {
  st.hint++;
  f.epoch++;
  cancelStale(f);
  var kf = f.kf;
  if (!kf || !kf.length || !(time >= 0) || !f.total) return;
  var lo = 0, hi = kf.length - 1;
  while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (kf[mid][0] <= time) lo = mid; else hi = mid - 1; }
  var idx = Math.min(Math.floor(kf[lo][1] / f.seg), Math.floor((f.total - 1) / f.seg));
  f.focus = idx;
  want(f, idx, P_SEEK, false, true);
  want(f, idx + 1, P_SEEK + 1, false, true);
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
.fi.tn img{filter:blur(2px);transform:scale(1.15)}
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
.pvc{position:relative}.pvc img.ph{position:absolute;inset:0;margin:auto;filter:blur(8px);opacity:.9}
.pvi{position:absolute;top:10px;left:50%;transform:translateX(-50%);max-width:92%;background:rgba(0,0,0,.62);color:#fff;font-size:12px;padding:4px 12px;border-radius:14px;z-index:2;display:flex;flex-direction:column;align-items:center;text-align:center;pointer-events:none}.pvi small{opacity:.85;font-size:11px;white-space:normal}
.pvf{position:absolute;top:48px;right:10px;display:flex;flex-direction:column;gap:6px;z-index:2;align-items:flex-end}.pvf .btn{padding:4px 10px;font-size:12px;background:rgba(0,0,0,.55);color:#fff;border:0}.pvf img{width:96px;height:54px;object-fit:cover;border-radius:6px;cursor:pointer;border:1px solid rgba(255,255,255,.7)}
.pvs{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none}
/* 播放器状态覆盖层：加载 / 缓冲 / 跳转 / 点击播放 / 错误 / 不支持（不遮挡底部控制条，播放中隐藏） */
.pvo{position:absolute;left:0;right:0;top:0;bottom:56px;display:none;flex-direction:column;align-items:center;justify-content:center;gap:10px;text-align:center;padding:16px;pointer-events:none;z-index:3}
.pvo.on{display:flex}.pvo.blk{background:rgba(14,17,23,.74)}
.pvo .pvom{max-width:min(560px,92%);background:rgba(0,0,0,.62);color:#fff;font-size:13px;line-height:1.65;padding:8px 14px;border-radius:12px;white-space:pre-wrap}.pvo .pvom:empty{display:none}
.pvo .spin{border-color:rgba(255,255,255,.3);border-top-color:#fff}
.pvo .pvoa{display:flex;gap:8px;flex-wrap:wrap;justify-content:center;pointer-events:auto}
.pvo .pvbig{width:68px;height:68px;border-radius:50%;background:rgba(0,0,0,.62);color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 24px rgba(0,0,0,.35);transition:transform .15s}.pvo .pvbig:hover{transform:scale(1.06)}.pvo .pvbig .ic{width:32px;height:32px}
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
<div id="version">版本0.1.4b</div>
<script src="/gp-player.js"></script>
<script>
(function () {
'use strict';
/* ================= 基础工具 ================= */
var CHUNK = 20 * 1024 * 1024;
var VER = '0.1.4b';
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
/* @@PURE-BEGIN */
/* ================= 二进制解析（无 DOM 依赖）=================
 * 图片头探测、音频内嵌封面（MP3 ID3v2.2/2.3/2.4、FLAC、M4A）、MP4 布局与关键帧索引。
 * 所有解析都通过 rd(offset, length) 按需读取，只读取必要的字节范围，绝不读取整个文件。 */
var COVER_MAX = 8 * 1024 * 1024; // 内嵌封面原图上限
function u16le(b, o) { return b[o] | (b[o + 1] << 8); }
function u32le(b, o) { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }
function u16be(b, o) { return (b[o] << 8) | b[o + 1]; }
function u32be(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
function u64be(b, o) { return u32be(b, o) * 4294967296 + u32be(b, o + 4); }
function synch(b, o) { return (b[o] & 127) * 2097152 + (b[o + 1] & 127) * 16384 + (b[o + 2] & 127) * 128 + (b[o + 3] & 127); }
function latin(b, s, e) { var t = ''; for (var i = s; i < e && i < b.length; i++) t += String.fromCharCode(b[i]); return t; }

/* ---------- 图片头：尺寸 + EXIF 方向（用于在解码前拒绝超大图、决定是否能在解码阶段缩放） ---------- */
function probeImage(b) {
  var n = b.length;
  if (n >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { t: 'png', w: u32be(b, 16), h: u32be(b, 20), o: 1 };
  if (n >= 10 && latin(b, 0, 3) === 'GIF') return { t: 'gif', w: u16le(b, 6), h: u16le(b, 8), o: 1 };
  if (n >= 26 && b[0] === 0x42 && b[1] === 0x4d) { var bh = u32le(b, 22) | 0; return { t: 'bmp', w: u32le(b, 18), h: Math.abs(bh), o: 1 }; }
  if (n >= 30 && latin(b, 0, 4) === 'RIFF' && latin(b, 8, 12) === 'WEBP') {
    var ck = latin(b, 12, 16);
    if (ck === 'VP8X') return { t: 'webp', w: (b[24] | (b[25] << 8) | (b[26] << 16)) + 1, h: (b[27] | (b[28] << 8) | (b[29] << 16)) + 1, o: 1 };
    if (ck === 'VP8 ') return { t: 'webp', w: u16le(b, 26) & 0x3fff, h: u16le(b, 28) & 0x3fff, o: 1 };
    if (ck === 'VP8L') { var v = u32le(b, 21); return { t: 'webp', w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1, o: 1 }; }
    return null;
  }
  if (n >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    var i = 2, o = 1;
    while (i + 4 < n) {
      if (b[i] !== 0xff) { i++; continue; }
      var m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      var len = u16be(b, i + 2);
      if ((m >= 0xc0 && m <= 0xcf) && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        if (i + 9 > n) break;
        return { t: 'jpeg', w: u16be(b, i + 7), h: u16be(b, i + 5), o: o };
      }
      if (m === 0xe1 && latin(b, i + 4, i + 10) === 'Exif\0\0') o = exifOrient(b, i + 10, Math.min(n, i + 2 + len)) || o;
      if (m === 0xda) break; // 扫描数据开始，之后不会再有 SOF
      i += 2 + len;
    }
    return { t: 'jpeg', w: 0, h: 0, o: o };
  }
  return null;
}
function exifOrient(b, t, end) {
  if (t + 8 > end) return 0;
  var le = b[t] === 0x49; // 'II' 小端，'MM' 大端
  var r16 = function (p) { return le ? u16le(b, p) : u16be(b, p); }, r32 = function (p) { return le ? u32le(b, p) : u32be(b, p); };
  var ifd = t + r32(t + 4);
  if (ifd + 2 > end) return 0;
  var cnt = r16(ifd);
  for (var k = 0; k < cnt && ifd + 2 + k * 12 + 12 <= end; k++) {
    var p = ifd + 2 + k * 12;
    if (r16(p) === 0x0112) { var v = r16(p + 8); return v >= 1 && v <= 8 ? v : 0; }
  }
  return 0;
}

/* ---------- 按偏移读取：本地 File 直接切片；远程文件用 Range 请求 ---------- */
/* 页面层请求追踪：每个 Range 读取都有 requestId（X-Gp-Req），可以和 Service Worker / Worker 的追踪、日志按 id 对应 */
var PG = { n: 0, reqs: [] };
function pgRid() { PG.n++; return 'pg' + (Date.now() % 1679616).toString(36) + PG.n.toString(36); }
function pgNote(rec) { PG.reqs.push(rec); if (PG.reqs.length > 60) PG.reqs.shift(); }
function pgSleep(ms, sig) {
  return new Promise(function (res) {
    var t = setTimeout(res, ms);
    if (sig) sig.addEventListener('abort', function () { clearTimeout(t); res(); }, { once: true });
  });
}
/**
 * 读取 [off, off+len) 的一部分（服务器可以返回更短的 206：这是合法的，fetchBytes 会继续读取剩余部分）。
 * 瞬时错误（网络层错误 / 5xx / 429 / 404 同步延迟）做最多 3 次的指数退避 + 随机抖动重试；其它 4xx 不重试。
 */
async function fetchPart(src, off, len, sig) {
  var last;
  for (var a = 0; a < 3; a++) {
    if (sig && sig.aborted) throw new Error('已取消');
    var rid = pgRid(), rec = { rid: rid, rg: off + '+' + len, t0: Date.now(), st: 0, n: 0, ms: 0, err: '', a: a };
    try {
      var h = { Range: 'bytes=' + off + '-' + (off + len - 1), 'X-Gp-Req': rid };
      if (src.sw) h['X-Gp-Sw'] = '1'; // 让 Service Worker 用它的分段缓存响应（与播放器共用缓存）
      var r = await fetch(src.url, { credentials: 'same-origin', headers: h, signal: sig });
      rec.st = r.status;
      var out;
      if (r.status === 416) out = new Uint8Array(0);
      else if (r.status === 206) {
        var cr = /^bytes (\d+)-/.exec(r.headers.get('Content-Range') || '');
        if (cr && parseInt(cr[1], 10) !== off) { try { await r.body.cancel(); } catch (e) {} var ce = new Error('Content-Range 与请求不一致'); ce.status = 502; throw ce; }
        out = new Uint8Array(await r.arrayBuffer());
      } else if (r.status === 200) {
        // 服务器忽略了 Range（返回 200）：只读取需要的部分，然后立即停止下载
        var rd = r.body.getReader(), skip = off, parts = [], got = 0;
        try {
          while (got < len) {
            var x = await rd.read();
            if (x.done) break;
            var v = x.value;
            if (skip > 0) { var cut = Math.min(skip, v.length); skip -= cut; v = v.subarray(cut); }
            if (!v.length) continue;
            if (v.length > len - got) v = v.subarray(0, len - got);
            parts.push(v); got += v.length;
          }
        } finally { rd.cancel().catch(function () {}); }
        out = new Uint8Array(got);
        var pp = 0; parts.forEach(function (v2) { out.set(v2, pp); pp += v2.length; });
      } else {
        try { await r.body.cancel(); } catch (e) {}
        var he = new Error('HTTP ' + r.status); he.status = r.status; throw he;
      }
      rec.n = out.length; rec.ms = Date.now() - rec.t0; pgNote(rec);
      return out;
    } catch (e) {
      rec.err = String((e && e.message) || e).slice(0, 80); rec.ms = Date.now() - rec.t0; pgNote(rec);
      if (sig && sig.aborted) throw e;
      last = e;
      var retry = !e.status || e.status >= 500 || e.status === 429 || e.status === 408 || e.status === 404; // 没有 status = 网络层错误（包括 ERR_HTTP2_PROTOCOL_ERROR）
      if (!retry || a === 2) break;
      await pgSleep(backoffMs(a), sig);
    }
  }
  throw last;
}
/** 读取恰好 len 字节（文件末尾可能更少）。服务器 / Service Worker 返回较短的 206 时继续读取剩余部分，直到读满或文件结束。 */
async function fetchBytes(src, off, len, sig) {
  if (src.file) return new Uint8Array(await src.file.slice(off, off + len).arrayBuffer());
  var parts = [], got = 0, guard = 0;
  while (got < len && guard++ < 64) {
    var p = await fetchPart(src, off + got, len - got, sig);
    if (!p.length) break;
    if (p.length > len - got) p = p.subarray(0, len - got);
    parts.push(p); got += p.length;
  }
  if (parts.length === 1) return parts[0];
  var out = new Uint8Array(got), pos = 0;
  parts.forEach(function (v) { out.set(v, pos); pos += v.length; });
  return out;
}
/** 带窗口的读取器：小读取合并成 256KB 对齐的窗口（与 Worker 的块缓存对齐），避免为了几个字节发一次请求 */
function bufReader(src, sig) {
  var WIN = 256 * 1024, win = null, wOff = 0, n = 0;
  var rd = async function (off, len) {
    if (len <= 0) return new Uint8Array(0);
    if (src.file) return fetchBytes(src, off, len, sig);
    if (len > WIN) { n++; return fetchBytes(src, off, len, sig); }
    if (win && off >= wOff && off + len <= wOff + win.length) return win.subarray(off - wOff, off - wOff + len);
    var a = Math.floor(off / WIN) * WIN, span = off + len > a + WIN ? 2 * WIN : WIN;
    var b = await fetchBytes(src, a, span, sig);
    n++;
    win = b; wOff = a;
    return b.subarray(off - a, Math.min(b.length, off - a + len));
  };
  rd.count = function () { return n; };
  return rd;
}

/* ---------- MP3：ID3v2 的 APIC（v2.2 为 PIC）帧 ---------- */
function parseApic(f, v22) {
  var enc = f[0], i = 1, type;
  if (v22) i += 3; else { while (i < f.length && f[i] !== 0) i++; i++; } // MIME / 图片格式
  type = f[i]; i++;
  if (enc === 1 || enc === 2) { while (i + 1 < f.length && !(f[i] === 0 && f[i + 1] === 0)) i += 2; i += 2; } // UTF-16 描述，以 00 00 结束
  else { while (i < f.length && f[i] !== 0) i++; i++; }
  if (i >= f.length) return null;
  return { type: type, data: f.subarray(i) };
}
function deUnsync(d) { // 还原“同步安全”转换：FF 00 → FF
  var o = [], k;
  for (k = 0; k < d.length; k++) { o.push(d[k]); if (d[k] === 0xff && d[k + 1] === 0) k++; }
  return Uint8Array.from(o);
}
/** 只读取标签头，然后逐帧跳读帧头；只有 APIC 帧才读取内容。遇到异常标签返回 null（不抛错）。 */
async function id3Cover(rd) {
  try {
    var h = await rd(0, 10);
    if (h.length < 10 || latin(h, 0, 3) !== 'ID3') return null;
    var ver = h[3], flags = h[5], size = synch(h, 6);
    if (ver < 2 || ver > 4 || size < 10) return null;
    var whole = null;
    if (flags & 0x80) { // 全局“同步安全”：必须先整体还原，再解析帧
      if (size > COVER_MAX + 64 * 1024) return null;
      whole = deUnsync(await rd(10, size));
    }
    var idLen = ver === 2 ? 3 : 4, hdLen = ver === 2 ? 6 : 10, end = whole ? whole.length : size;
    var rdt = whole ? async function (o, n) { return whole.subarray(o, o + n); } : function (o, n) { return rd(10 + o, n); };
    var p = 0;
    if (flags & 0x40) { // 扩展头
      var eh = await rdt(0, 4);
      p = ver === 4 ? synch(eh, 0) : u32be(eh, 0) + 4;
    }
    var best = null;
    for (var n = 0; n < 512 && p + hdLen <= end; n++) {
      var fh = await rdt(p, hdLen);
      if (fh.length < hdLen || fh[0] === 0) break; // 填充
      var id = latin(fh, 0, idLen), fs, fl = 0;
      if (ver === 2) fs = (fh[3] << 16) | (fh[4] << 8) | fh[5];
      else { fs = ver === 4 ? synch(fh, 4) : u32be(fh, 4); fl = (fh[8] << 8) | fh[9]; }
      if (fs <= 0 || p + hdLen + fs > end) break;
      if ((id === 'APIC' || id === 'PIC') && fs <= COVER_MAX) {
        var skipFrame = false, extra = 0, unsync = false;
        if (ver === 3) { if (fl & 0x00c0) skipFrame = true; else if (fl & 0x0020) extra = 1; } // 压缩 / 加密：无法读取；分组标识 1 字节
        if (ver === 4) { if (fl & 0x000c) skipFrame = true; if (fl & 0x0040) extra += 1; if (fl & 0x0001) extra += 4; if (fl & 0x0002) unsync = true; }
        if (!skipFrame) {
          var body = await rdt(p + hdLen, fs);
          if (unsync) body = deUnsync(body);
          var pic = parseApic(body.subarray(extra), ver === 2);
          if (pic && pic.data.length > 16 && (!best || (pic.type === 3 && best.type !== 3))) best = { type: pic.type, data: pic.data.slice() };
          if (best && best.type === 3) break;
        }
      }
      p += hdLen + fs;
    }
    return best ? best.data : null;
  } catch (e) { return null; }
}

/* ---------- FLAC：METADATA_BLOCK_PICTURE（块类型 6） ---------- */
async function flacCover(rd) {
  try {
    var off = 0, h = await rd(0, 10);
    if (h.length >= 10 && latin(h, 0, 3) === 'ID3') off = 10 + synch(h, 6); // 文件开头有 ID3 标签
    var m = await rd(off, 4);
    if (m.length < 4 || latin(m, 0, 4) !== 'fLaC') return null;
    off += 4;
    var best = null;
    for (var n = 0; n < 128; n++) {
      var b = await rd(off, 4);
      if (b.length < 4) break;
      var type = b[0] & 0x7f, last = b[0] & 0x80, len = (b[1] << 16) | (b[2] << 8) | b[3];
      if (type === 6 && len > 32 && len <= COVER_MAX + 4096) {
        var d = await rd(off + 4, len), pt = u32be(d, 0), p = 8 + u32be(d, 4);
        p += 4 + u32be(d, p); // 描述
        p += 16; // 宽、高、色深、颜色数
        var dl = u32be(d, p); p += 4;
        if (dl > 16 && dl <= COVER_MAX && p + dl <= d.length && (!best || pt === 3)) best = { pt: pt, data: d.slice(p, p + dl) };
        if (best && best.pt === 3) break;
      }
      if (last) break;
      off += 4 + len; // 非图片块：直接跳过，不读取内容
    }
    return best ? best.data : null;
  } catch (e) { return null; }
}

/* ---------- MP4 / M4A：容器索引（只读取盒子头，跳过 mdat） ---------- */
async function boxAt(rd, off, end) {
  if (off + 8 > end) return null;
  var h = await rd(off, 16);
  if (h.length < 8) return null;
  var sz = u32be(h, 0), hd = 8, type = latin(h, 4, 8);
  if (sz === 1) { if (h.length < 16) return null; sz = u64be(h, 8); hd = 16; }
  else if (sz === 0) sz = end - off;
  if (sz < hd || off + sz > end) { if (off + sz > end && sz >= hd) sz = end - off; else return null; }
  return { off: off, size: sz, hd: hd, type: type };
}
/** 沿着 path（例如 ['moov','udta','meta','ilst','covr','data']）逐层向下找盒子，每一层只读取盒子头 */
async function mp4Find(rd, off, end, path) {
  for (var n = 0; n < 256; n++) {
    var b = await boxAt(rd, off, end);
    if (!b) return null;
    if (b.type === path[0]) {
      if (path.length === 1) return b;
      var cs = b.off + b.hd;
      if (b.type === 'meta') { // meta 通常是 full box（4 字节版本 / 标志，其后第一个子盒 hdlr 的类型字段在 +8）；QuickTime 风格的没有（hdlr 在 +4）
        var pk = await rd(cs, 12);
        if (pk.length >= 12 && latin(pk, 8, 12) === 'hdlr') cs += 4;
      }
      return mp4Find(rd, cs, b.off + b.size, path.slice(1));
    }
    off += b.size;
  }
  return null;
}
async function m4aCover(rd, size) {
  try {
    var d = await mp4Find(rd, 0, size, ['moov', 'udta', 'meta', 'ilst', 'covr', 'data']); // moov 在文件末尾时也只读盒子头
    if (!d) return null;
    var len = d.size - d.hd - 8;
    if (len < 16 || len > COVER_MAX) return null;
    return (await rd(d.off + d.hd + 8, len)).slice();
  } catch (e) { return null; }
}
/** 顶层盒子布局：moov 与 mdat 的先后决定是否为 “Fast Start” */
async function mp4Layout(rd, size) {
  var off = 0, lay = { brand: '', moov: null, mdat: null, boxes: 0, fastStart: false };
  for (var n = 0; n < 64; n++) {
    var b = await boxAt(rd, off, size);
    if (!b) break;
    lay.boxes++;
    if (b.type === 'ftyp') lay.brand = latin(await rd(b.off + b.hd, 4), 0, 4);
    if (b.type === 'moov' && !lay.moov) lay.moov = { off: b.off, size: b.size };
    if (b.type === 'mdat' && !lay.mdat) lay.mdat = { off: b.off, size: b.size };
    if (lay.moov && lay.mdat) break;
    off += b.size;
  }
  lay.fastStart = !!(lay.moov && (!lay.mdat || lay.moov.off < lay.mdat.off));
  return lay;
}
function coverMime(raw) {
  return raw[0] === 0x89 ? 'image/png' : (raw[0] === 0x47 ? 'image/gif' : (raw[0] === 0x52 ? 'image/webp' : (raw[0] === 0x42 ? 'image/bmp' : 'image/jpeg')));
}
async function audioCover(rd, size, ext) {
  var head = await rd(0, 12), raw = null;
  var k = latin(head, 0, 3) === 'ID3' ? 'id3' : (latin(head, 0, 4) === 'fLaC' ? 'flac' : (latin(head, 4, 8) === 'ftyp' ? 'mp4' : ''));
  if (!k) k = ext === 'mp3' ? 'id3' : (ext === 'flac' ? 'flac' : (ext === 'm4a' || ext === 'm4b' ? 'mp4' : ''));
  if (k === 'id3') {
    raw = await id3Cover(rd);
    if (!raw && ext === 'flac') raw = await flacCover(rd); // FLAC 文件前面带 ID3
  } else if (k === 'flac') raw = await flacCover(rd);
  else if (k === 'mp4') raw = await m4aCover(rd, size);
  return raw;
}

/* ---------- MP4 / MOV：moov 解析 → 时长 / 分辨率 / 编码 / 帧率 / 关键帧（时间 + 文件内真实字节偏移） ---------- */
var MOOV_MAX = 16 * 1024 * 1024; // moov 超过它就不解析（限制内存和 CPU；播放本身不受影响）
var SAMPLES_MAX = 4000000;
function kids(b, s, e) {
  var out = [], p = s;
  while (p + 8 <= e && out.length < 4096) {
    var sz = u32be(b, p), hd = 8, t = latin(b, p + 4, p + 8);
    if (sz === 1) { if (p + 16 > e) break; sz = u64be(b, p + 8); hd = 16; } else if (sz === 0) sz = e - p;
    if (sz < hd || p + sz > e) break;
    out.push({ t: t, s: p + hd, e: p + sz });
    p += sz;
  }
  return out;
}
function kid(b, box, t) { var a = kids(b, box.s, box.e); for (var i = 0; i < a.length; i++) if (a[i].t === t) return a[i]; return null; }
function hex2(n) { return ('0' + (n & 255).toString(16)).slice(-2); }
function pad2(n) { return ('0' + n).slice(-2); }
/** 视频样本条目的编码家族：h264 / hevc / av1 / vp9 / vp8 / mpeg4 / prores / encrypted / unknown */
function codecFamily(fc) {
  if (/^avc[1-4]$/.test(fc)) return 'h264';
  if (/^(hvc1|hev1|dvh1|dvhe)$/.test(fc)) return 'hevc';
  if (fc === 'av01') return 'av1';
  if (fc === 'vp09') return 'vp9';
  if (fc === 'vp08') return 'vp8';
  if (/^(mp4v|s263)$/.test(fc)) return 'mpeg4';
  if (/^ap(ch|cn|cs|co|4h|4x)$/.test(fc)) return 'prores';
  if (fc === 'encv' || fc === 'enca') return 'encrypted';
  return 'unknown';
}
/** hvcC → RFC 6381 编码串，例如 hvc1.1.6.L93.B0（Main）/ hvc1.2.4.L120.B0（Main 10） */
function hevcCodec(fc, b, c) {
  var o = c.s;
  if (o + 13 > c.e) return { codec: fc, bitDepth: 8 };
  var sp = b[o + 1] >> 6, tier = (b[o + 1] >> 5) & 1, idc = b[o + 1] & 31, compat = u32be(b, o + 2), rev = 0, i;
  for (i = 0; i < 32; i++) if ((compat >>> i) & 1) rev |= 1 << (31 - i);
  rev = rev >>> 0;
  var cons = []; for (i = 0; i < 6; i++) cons.push(b[o + 6 + i]);
  while (cons.length && cons[cons.length - 1] === 0) cons.pop();
  var s = fc + '.' + ['', 'A', 'B', 'C'][sp] + idc + '.' + rev.toString(16).toUpperCase() + '.' + (tier ? 'H' : 'L') + b[o + 12];
  cons.forEach(function (x) { s += '.' + hex2(x).toUpperCase(); });
  return { codec: s, bitDepth: o + 18 < c.e ? (b[o + 17] & 7) + 8 : 8, profile: idc };
}
function colorInfo(b, ents) { // colr(nclx) → 传输特性：16 = PQ（HDR10）/ 18 = HLG
  for (var i = 0; i < ents.length; i++) {
    if (ents[i].t === 'colr' && ents[i].e - ents[i].s >= 10 && latin(b, ents[i].s, ents[i].s + 4) === 'nclx') {
      var tr = u16be(b, ents[i].s + 6);
      return tr === 16 ? 'PQ' : (tr === 18 ? 'HLG' : '');
    }
  }
  return '';
}
function esdsAot(b, c) { // esds → mp4a.40.<audioObjectType>；解析失败时按 AAC-LC
  try {
    var p = c.s + 4;
    if (b[p] === 3) { p++; while (b[p] & 0x80) p++; p++; p += 2; var fl = b[p]; p++; if (fl & 0x80) p += 2; if (fl & 0x40) p += 1 + b[p]; if (fl & 0x20) p += 2; }
    if (b[p] === 4) {
      p++; while (b[p] & 0x80) p++; p++;
      var oti = b[p]; p += 13;
      if (oti === 0x6b || oti === 0x69) return 'mp3';
      if (b[p] === 5) { p++; while (b[p] & 0x80) p++; p++; var aot = b[p] >> 3; if (aot === 31) aot = 32 + (((b[p] & 7) << 3) | (b[p + 1] >> 5)); return 'mp4a.40.' + aot; }
      return 'mp4a.' + hex2(oti).toUpperCase();
    }
  } catch (e) {}
  return 'mp4a.40.2';
}
/** 解析一条 trak：类型 / 样本条目 / RFC6381 编码串 / 位深 / HDR / 声道 */
function parseTrack(b, trak) {
  var md = kid(b, trak, 'mdia'), hd = md && kid(b, md, 'hdlr');
  var h = hd ? latin(b, hd.s + 8, hd.s + 12) : '';
  var t = { kind: h === 'vide' ? 'video' : (h === 'soun' ? 'audio' : (h || 'other')), fourcc: '', family: '', codec: '', bitDepth: 8, hdr: '', w: 0, h: 0, ch: 0, rate: 0, dv: false, trak: trak, mdia: md, stbl: null };
  var minf = md && kid(b, md, 'minf'), stbl = minf && kid(b, minf, 'stbl');
  t.stbl = stbl;
  var stsd = stbl && kid(b, stbl, 'stsd');
  if (!stsd || stsd.s + 16 > stsd.e) return t;
  var es = stsd.s + 8, esz = u32be(b, es);
  if (esz < 8 || es + esz > stsd.e) return t;
  t.fourcc = latin(b, es + 4, es + 8);
  var cs, cfg;
  if (t.kind === 'video') {
    t.family = codecFamily(t.fourcc); t.codec = t.fourcc;
    t.w = u16be(b, es + 8 + 24); t.h = u16be(b, es + 8 + 26);
    cs = es + 8 + 78;
    var ch = kids(b, cs, es + esz);
    t.hdr = colorInfo(b, ch);
    t.dv = /^dv/.test(t.fourcc) || ch.some(function (x) { return x.t === 'dvcC' || x.t === 'dvvC'; });
    if (t.family === 'h264' && (cfg = ch.filter(function (x) { return x.t === 'avcC'; })[0]) && cfg.s + 4 <= cfg.e) {
      t.codec = t.fourcc + '.' + hex2(b[cfg.s + 1]) + hex2(b[cfg.s + 2]) + hex2(b[cfg.s + 3]);
      t.profile = b[cfg.s + 1];
    } else if (t.family === 'hevc' && (cfg = ch.filter(function (x) { return x.t === 'hvcC'; })[0])) {
      var hv = hevcCodec(t.fourcc === 'dvh1' || t.fourcc === 'dvhe' ? 'hvc1' : t.fourcc, b, cfg);
      t.codec = hv.codec; t.bitDepth = hv.bitDepth; t.profile = hv.profile;
    } else if (t.family === 'av1' && (cfg = ch.filter(function (x) { return x.t === 'av1C'; })[0]) && cfg.s + 4 <= cfg.e) {
      var pr = b[cfg.s + 1] >> 5, lv = b[cfg.s + 1] & 31, tr2 = b[cfg.s + 2] >> 7, hb = (b[cfg.s + 2] >> 6) & 1, tw = (b[cfg.s + 2] >> 5) & 1;
      t.bitDepth = tw ? 12 : (hb ? 10 : 8);
      t.codec = 'av01.' + pr + '.' + pad2(lv) + (tr2 ? 'H' : 'M') + '.' + pad2(t.bitDepth); t.profile = pr;
    } else if (t.family === 'vp9' && (cfg = ch.filter(function (x) { return x.t === 'vpcC'; })[0]) && cfg.s + 8 <= cfg.e) {
      t.bitDepth = b[cfg.s + 6] >> 4;
      t.codec = 'vp09.' + pad2(b[cfg.s + 4]) + '.' + pad2(b[cfg.s + 5]) + '.' + pad2(t.bitDepth || 8); t.profile = b[cfg.s + 4];
      if (cfg.s + 10 <= cfg.e && !t.hdr) { var vt = b[cfg.s + 9]; t.hdr = vt === 16 ? 'PQ' : (vt === 18 ? 'HLG' : ''); }
    } else if (t.family === 'vp8') t.codec = 'vp8';
    if (t.hdr || t.dv) t.dynamic = t.dv ? 'DolbyVision' : t.hdr;
  } else if (t.kind === 'audio') {
    t.ch = u16be(b, es + 8 + 16); t.rate = u32be(b, es + 8 + 24) >>> 16;
    var fc = t.fourcc, v = u16be(b, es + 8 + 8); // 声音样本条目版本：1 / 2 的头更长
    cs = es + 8 + 28 + (v === 1 ? 16 : (v === 2 ? 36 : 0));
    var ac = kids(b, cs, es + esz);
    t.family = fc === 'mp4a' ? 'aac' : (fc === 'Opus' ? 'opus' : (fc === 'fLaC' ? 'flac' : (fc === 'ac-3' ? 'ac3' : (fc === 'ec-3' ? 'eac3' : (fc === 'alac' ? 'alac' : (fc === 'enca' ? 'encrypted' : 'unknown'))))));
    t.codec = fc === 'mp4a' ? ((cfg = ac.filter(function (x) { return x.t === 'esds'; })[0]) ? esdsAot(b, cfg) : 'mp4a.40.2') : ({ Opus: 'opus', fLaC: 'flac', 'ac-3': 'ac-3', 'ec-3': 'ec-3', alac: 'alac' }[fc] || fc);
  }
  return t;
}
/**
 * 关键帧偏移来自 stss（同步样本）+ stsc/stco(co64)/stsz（样本 → 块 → 文件偏移），时间来自 stts + ctts + elst。
 * 不做任何线性估算；片段化 MP4（moof）没有 stbl 样本表，返回 frag: true。
 * 样本表不完整 / 被截断 / 前后不一致 / 偏移超出文件时一律放弃关键帧索引（res.err 说明原因），绝不给出错误的定位。
 * moov 位于文件尾部也一样：mp4Layout 只读各层盒子头就能找到它，随后只读取 moov 本身。
 */
async function mp4Index(rd, size) {
  var lay = await mp4Layout(rd, size), res = { layout: lay, dur: 0, w: 0, h: 0, codec: '', fps: 0, kf: [], frag: false, tracks: [], video: null, audio: null, err: '' };
  if (!lay.moov) { res.err = '没有 moov'; return res; }
  if (lay.moov.size > MOOV_MAX) { res.err = 'moov 过大（' + Math.round(lay.moov.size / 1048576) + 'MB），已跳过索引'; return res; }
  var b = await rd(lay.moov.off, lay.moov.size);
  if (b.length < lay.moov.size) { res.err = 'moov 读取不完整（' + b.length + '/' + lay.moov.size + '）'; return res; }
  var moov = { s: 8, e: b.length };
  if (u32be(b, 0) === 1) moov.s = 16;
  var mvhd = kid(b, moov, 'mvhd'), mts = 1000;
  if (mvhd) { var v1 = b[mvhd.s] === 1; mts = u32be(b, mvhd.s + (v1 ? 20 : 12)) || 1000; res.dur = (v1 ? u64be(b, mvhd.s + 24) : u32be(b, mvhd.s + 16)) / mts; }
  if (kid(b, moov, 'mvex')) res.frag = true;
  var traks = kids(b, moov.s, moov.e).filter(function (x) { return x.t === 'trak'; }), tr = null;
  traks.slice(0, 32).forEach(function (x) {
    var t = parseTrack(b, x);
    res.tracks.push({ kind: t.kind, fourcc: t.fourcc, family: t.family, codec: t.codec, bitDepth: t.bitDepth, hdr: t.dynamic || '', w: t.w, h: t.h, ch: t.ch, rate: t.rate });
    if (t.kind === 'video' && !tr && t.fourcc) { tr = t; res.video = res.tracks[res.tracks.length - 1]; }
    if (t.kind === 'audio' && !res.audio) res.audio = res.tracks[res.tracks.length - 1];
  });
  if (!tr) { res.err = '没有视频轨'; return res; }
  res.codec = tr.codec;
  var tk = kid(b, tr.trak, 'tkhd');
  if (tk) { res.w = u32be(b, tk.e - 8) / 65536; res.h = u32be(b, tk.e - 4) / 65536; }
  if (!res.w) { res.w = tr.w; res.h = tr.h; }
  var mdhd = kid(b, tr.mdia, 'mdhd'), ts = 1000, mdur = 0;
  if (mdhd) { var m1 = b[mdhd.s] === 1; ts = u32be(b, mdhd.s + (m1 ? 20 : 12)) || 1000; mdur = m1 ? u64be(b, mdhd.s + 24) : u32be(b, mdhd.s + 16); }
  var stbl = tr.stbl;
  if (!stbl) { res.err = '没有样本表'; return res; }
  var stts = kid(b, stbl, 'stts'), stss = kid(b, stbl, 'stss'), ctts = kid(b, stbl, 'ctts'), stsz = kid(b, stbl, 'stsz'), stsc = kid(b, stbl, 'stsc');
  var stco = kid(b, stbl, 'stco'), co64 = kid(b, stbl, 'co64');
  if (!stts || !stsz || !stsc || !(stco || co64)) { res.err = res.frag ? '' : '样本表不完整'; return res; }
  var nSamples = u32be(b, stsz.s + 8), uniform = u32be(b, stsz.s + 4);
  if (nSamples > SAMPLES_MAX) { res.err = '样本过多'; return res; }
  if (mdur > 0 && nSamples) res.fps = +(nSamples / (mdur / ts)).toFixed(3);
  // 完整性：每张表声明的条目数必须能装进盒子里（被截断的 moov / 损坏的文件在这里被拒绝，而不是读出越界的垃圾数）
  var tc = u32be(b, stts.s + 4), cc = ctts ? u32be(b, ctts.s + 4) : 0, scc = u32be(b, stsc.s + 4), sc = stss ? u32be(b, stss.s + 4) : 0;
  var cot = co64 || stco, nChunks = u32be(b, cot.s + 4), osz = co64 ? 8 : 4;
  if (stsz.s + 12 + (uniform ? 0 : nSamples * 4) > stsz.e || stts.s + 8 + tc * 8 > stts.e || stsc.s + 8 + scc * 12 > stsc.e || cot.s + 8 + nChunks * osz > cot.e ||
      (ctts && ctts.s + 8 + cc * 8 > ctts.e) || (stss && stss.s + 8 + sc * 4 > stss.e)) { res.err = '样本表被截断或损坏'; return res; }
  var syncs = [], z;
  if (stss) { for (var q = 0; q < sc; q++) syncs.push(u32be(b, stss.s + 8 + q * 4)); }
  else for (z = 1; z <= nSamples; z++) syncs.push(z); // 没有 stss：每一帧都是关键帧
  if (syncs.length > 200000) { res.err = '样本过多'; return res; }
  for (z = 0; z < syncs.length; z++) if (syncs[z] < 1 || syncs[z] > nSamples || (z && syncs[z] <= syncs[z - 1])) { res.err = '同步样本表不一致'; return res; }
  // 1) 时间：stts（DTS）+ ctts（PTS 偏移；版本 0 为无符号，版本 1 为有符号）。同步样本号是递增的，所以两个游标只需向前走一遍
  var sttsE = [], ctE = [], e1, sumS = 0, cv = ctts ? b[ctts.s] : 0;
  for (e1 = 0; e1 < tc; e1++) { sttsE.push([u32be(b, stts.s + 8 + e1 * 8), u32be(b, stts.s + 12 + e1 * 8)]); sumS += sttsE[e1][0]; }
  if (sumS !== nSamples) { res.err = '时间表与样本数不一致'; return res; }
  for (e1 = 0; e1 < cc; e1++) { var co = u32be(b, ctts.s + 12 + e1 * 8); ctE.push([u32be(b, ctts.s + 8 + e1 * 8), cv === 0 ? co : (co | 0)]); }
  var si = 0, sStart = 1, sAcc = 0, ci = 0, cStart = 1, times = new Array(syncs.length);
  for (var k = 0; k < syncs.length; k++) {
    var no = syncs[k];
    while (si < sttsE.length && no >= sStart + sttsE[si][0]) { sAcc += sttsE[si][0] * sttsE[si][1]; sStart += sttsE[si][0]; si++; }
    var dts = si < sttsE.length ? sAcc + (no - sStart) * sttsE[si][1] : sAcc;
    while (ci < ctE.length && no >= cStart + ctE[ci][0]) { cStart += ctE[ci][0]; ci++; }
    times[k] = dts + (ci < ctE.length ? ctE[ci][1] : 0);
  }
  // 2) 编辑列表：把媒体时间换算为呈现时间（只处理最常见的“起始偏移 / 空编辑”）
  var delay = 0, shift = 0, edts = kid(b, tr.trak, 'edts'), elst = edts && kid(b, edts, 'elst');
  if (elst && elst.s + 8 <= elst.e) {
    var ev = b[elst.s], ec = u32be(b, elst.s + 4), pos = elst.s + 8, mt0 = null;
    for (var x = 0; x < Math.min(ec, 2) && pos + (ev === 1 ? 20 : 12) <= elst.e; x++) {
      var segd, mtm;
      if (ev === 1) { segd = u64be(b, pos); mtm = (u32be(b, pos + 8) === 0xffffffff && u32be(b, pos + 12) === 0xffffffff) ? -1 : u64be(b, pos + 8); pos += 20; }
      else { segd = u32be(b, pos); mtm = u32be(b, pos + 4) | 0; pos += 12; }
      if (mtm === -1) delay += segd / mts; else { mt0 = mtm; break; }
    }
    if (mt0 != null) shift = mt0;
  }
  // 3) 字节偏移：stsc / stco(co64) / stsz。64 位偏移用 Number 精确表示到 2^53（足够 8PB）
  var cOffs = function (i2) { return co64 ? u64be(b, co64.s + 8 + i2 * 8) : u32be(b, stco.s + 8 + i2 * 4); };
  var runs = []; for (var r1 = 0; r1 < scc; r1++) {
    runs.push([u32be(b, stsc.s + 8 + r1 * 12), u32be(b, stsc.s + 12 + r1 * 12)]);
    if (runs[r1][0] < 1 || runs[r1][1] < 1 || (r1 === 0 ? runs[0][0] !== 1 : runs[r1][0] <= runs[r1 - 1][0])) { res.err = '块映射表不一致'; return res; }
  }
  if (!runs.length || !nChunks) { res.err = '块映射表为空'; return res; }
  var per = 0; for (var c0 = 1, rr = 0; c0 <= nChunks; c0++) { while (rr + 1 < runs.length && runs[rr + 1][0] <= c0) rr++; per += runs[rr][1]; }
  if (per !== nSamples) { res.err = '块映射与样本数不一致'; return res; }
  var sizeOf = function (n) { return uniform || u32be(b, stsz.s + 8 + n * 4); }; // 样本号从 1 开始：第 n 个样本在 stsz.s + 12 + (n - 1) * 4
  var kf = [], chunk = 1, first = 1, ri = 0;
  for (var j = 0; j < syncs.length; j++) {
    var s = syncs[j];
    for (;;) { // 找到包含样本 s 的块
      while (ri + 1 < runs.length && runs[ri + 1][0] <= chunk) ri++;
      var spc = runs[ri][1];
      if (s < first + spc || chunk >= nChunks) break;
      first += spc; chunk++;
    }
    var off2 = cOffs(chunk - 1);
    for (var n2 = first; n2 < s; n2++) off2 += sizeOf(n2);
    if (!(off2 >= 0 && off2 < size)) { res.err = '关键帧偏移超出文件范围（文件被截断？）'; res.kf = []; return res; }
    var t = Math.max(0, (times[j] - shift) / ts + delay);
    kf.push([+t.toFixed(3), off2]);
  }
  kf.sort(function (p, q2) { return p[0] - q2[0]; });
  res.kf = kf;
  return res;
}

/* ================= 视频编码兼容性（0.1.3b） =================
 * 目标：HEVC 等浏览器无法解码的视频，不能“只有声音、一直转圈”。判断依据（按可信度）：
 *   1) MediaCapabilities.decodingInfo（带分辨率 / 位深 / HDR 配置）   2) canPlayType(video/mp4; codecs="…")   3) 播放后 videoWidth === 0
 * 绝不通过改写 MIME / Codec 字符串去“假装” HEVC 变成 H.264；Gitpan 不转码。 */
var FAMILY_NAME = { h264: 'H.264 / AVC', hevc: 'HEVC / H.265', av1: 'AV1', vp9: 'VP9', vp8: 'VP8', mpeg4: 'MPEG-4 Visual', prores: 'Apple ProRes', encrypted: '加密（DRM）', unknown: '未知编码' };
function trackLabel(t) {
  if (!t) return '';
  var p = [FAMILY_NAME[t.family] || t.fourcc || '未知编码'];
  if (t.family === 'hevc' || t.family === 'av1' || t.family === 'vp9') p.push(t.bitDepth + '-bit');
  if (t.hdr) p.push(t.hdr === 'DolbyVision' ? 'Dolby Vision' : (t.hdr === 'PQ' ? 'HDR10 / PQ' : 'HLG HDR'));
  if (t.w && t.h) p.push(Math.round(t.w) + '×' + Math.round(t.h));
  if (t.codec && t.codec !== t.fourcc) p.push(t.codec);
  return p.join(' · ');
}
/**
 * 评估视频轨能否在当前浏览器解码。env = { canPlayType(type), decodingInfo(config) }（可注入，便于测试）。
 * 返回 { state: 'supported' | 'maybe' | 'unsupported' | 'unknown' | 'none', how, label, detail }
 */
async function assessVideo(track, env, fps) {
  if (!track) return { state: 'none', how: '', label: '', detail: '没有视频轨' };
  var label = trackLabel(track);
  if (track.family === 'encrypted') return { state: 'unsupported', how: 'drm', label: label, detail: '视频轨受 DRM 加密保护，无法在网页中解码播放。' };
  if (track.family === 'unknown' || !track.codec) return { state: 'unknown', how: '', label: label, detail: '无法识别的视频编码（' + (track.fourcc || '?') + '），将交给浏览器尝试播放。' };
  var mime = 'video/mp4; codecs="' + track.codec + '"';
  var cpt = '';
  try { cpt = env.canPlayType ? env.canPlayType(mime) : ''; } catch (e) {}
  var di = null;
  if (env.decodingInfo) {
    try {
      var cfg = { type: 'file', video: { contentType: mime, width: Math.round(track.w) || 1920, height: Math.round(track.h) || 1080, bitrate: 8e6, framerate: fps || 30 } };
      if (track.hdr === 'PQ') { cfg.video.transferFunction = 'pq'; cfg.video.colorGamut = 'rec2020'; }
      else if (track.hdr === 'HLG') { cfg.video.transferFunction = 'hlg'; cfg.video.colorGamut = 'rec2020'; }
      di = await env.decodingInfo(cfg);
    } catch (e) { di = null; }
  }
  if (di && di.supported === false) return { state: 'unsupported', how: 'mediacapabilities', label: label, detail: unsupportedHelp(track) };
  if (di && di.supported) return { state: 'supported', how: 'mediacapabilities', label: label, detail: '', smooth: !!di.smooth, efficient: !!di.powerEfficient };
  if (cpt === '') return { state: 'unsupported', how: 'canPlayType', label: label, detail: unsupportedHelp(track) };
  return { state: cpt === 'probably' ? 'supported' : 'maybe', how: 'canPlayType', label: label, detail: '' };
}
function unsupportedHelp(t) {
  var name = FAMILY_NAME[t.family] || t.fourcc;
  var s = '此视频的画面轨道（' + trackLabel(t) + '）当前浏览器无法解码，所以只能听到声音、看不到画面。';
  if (t.family === 'hevc') s += '可以尝试：① 使用支持 HEVC 的浏览器（Safari；新版 Chrome / Edge 在有硬件解码的电脑上通常可用）；② Windows 上安装“HEVC 视频扩展”并确认显卡支持；③ 下载原文件，用本地播放器（VLC、PotPlayer 等）播放。' + (t.bitDepth > 8 || t.hdr ? '该视频为 ' + t.bitDepth + '-bit' + (t.hdr ? ' HDR' : '') + '，对解码器要求更高，部分设备只支持普通 8-bit HEVC。' : '');
  else if (t.family === 'av1') s += '请使用较新的 Chrome / Edge / Firefox，或下载原文件播放。';
  else s += '请下载原文件，用本地播放器播放。';
  return s + ' Gitpan 不会也无法在服务端转码。';
}
/** 播放后仍然没有画面（videoWidth === 0）但有声音 / 时间在走：视频轨没有被解码 */
function noPictureAfterPlay(vd) { return vd.readyState >= 2 && vd.videoWidth === 0 && vd.duration > 0; }

/* ================= 播放器状态机（纯函数，便于测试） =================
 * 每个播放会话有唯一 sid；事件带 sid，不属于当前会话的事件（上一个视频 / 上一次打开遗留的 loadedmetadata、canplay、seeked、error…）一律忽略。
 * 状态：idle / loading-metadata / loading-first-frame / ready / playing / buffering / seeking / paused / unsupported / error */
var PS_SPIN = { 'loading-metadata': 1, 'loading-first-frame': 1, buffering: 1, seeking: 1 };
function psNew(sid) { return { sid: sid, state: 'idle', want: false, started: false, meta: false, first: false, needClick: false, seekGen: 0, target: -1, recoveries: 0, fx: '', err: '', audioOnly: false, waits: 0, slow: false }; }
function psClassify(code) { // MediaError.code
  return code === 4 ? 'src' : (code === 3 ? 'decode' : (code === 2 ? 'network' : (code === 1 ? 'aborted' : 'unknown')));
}
function psReduce(s, ev) {
  if (ev.sid !== undefined && ev.sid !== s.sid) return s; // 旧会话的事件
  var n = {}, k; for (k in s) n[k] = s[k];
  n.fx = '';
  if (s.state === 'unsupported' && ev.t !== 'open' && ev.t !== 'retry' && ev.t !== 'error') { // 已判定视频轨不可解码：后续播放事件只更新标记，不把界面改回“播放中”
    if (ev.t === 'playing') n.started = true;
    if (ev.t === 'seeking') { n.seekGen++; n.target = ev.time; }
    return n;
  }
  switch (ev.t) {
    case 'open': n.state = 'loading-metadata'; n.want = !!ev.autoplay; break;
    case 'metadata':
      n.meta = true; n.slow = false;
      if (n.state === 'loading-metadata') n.state = 'loading-first-frame';
      break;
    case 'loadeddata':
      n.first = true; n.slow = false;
      if (n.state === 'loading-metadata' || n.state === 'loading-first-frame') n.state = n.want && !n.needClick ? 'loading-first-frame' : 'ready';
      break;
    case 'canplay':
      n.slow = false;
      if (ev.playingNow && (n.state === 'loading-metadata' || n.state === 'loading-first-frame' || n.state === 'buffering' || n.state === 'seeking')) { n.state = 'playing'; n.started = true; }
      else if (!ev.playingNow && !n.want && (n.state === 'loading-metadata' || n.state === 'loading-first-frame')) n.state = 'ready';
      break;
    case 'play-requested': n.want = true; n.needClick = false; break;
    case 'play-rejected':
      if (ev.name === 'NotAllowedError') { n.want = false; n.needClick = true; n.state = n.first || n.meta ? 'ready' : n.state; }
      else if (ev.name === 'NotSupportedError') { n.state = 'error'; n.err = '浏览器无法播放此视频（不支持的格式或编码）'; }
      // AbortError：play() 被后来的 load() / seek 打断，属于正常现象，不是错误
      break;
    case 'playing': n.state = 'playing'; n.started = true; n.want = true; n.needClick = false; n.slow = false; break;
    case 'pause': if (n.state === 'playing' || n.state === 'buffering') { n.state = 'paused'; n.want = false; } break;
    case 'ended': n.state = 'paused'; n.want = false; break;
    case 'waiting': n.waits++; if (n.state === 'playing') n.state = 'buffering'; break;
    case 'seeking': n.seekGen++; n.target = ev.time; if (n.meta && n.state !== 'unsupported' && n.state !== 'error') n.state = 'seeking'; break;
    case 'seeked':
      if (ev.gen !== undefined && ev.gen !== n.seekGen) break; // 过期代数的 seeked：连续拖动时只有最后一次有效，旧的完成事件不能改变状态 / 清除目标
      if (n.state === 'seeking') n.state = ev.playingNow ? 'playing' : (n.want ? 'buffering' : (n.started ? 'paused' : 'ready'));
      n.target = -1;
      break;
    case 'stall': if (n.state !== 'playing' && n.state !== 'paused' && n.state !== 'ready') { if (ev.level === 'hard') { n.state = 'error'; n.err = ev.msg || '长时间没有收到数据，请检查网络后重试'; } else n.slow = true; } break;
    case 'unsupported-video': n.state = 'unsupported'; n.err = ev.msg || ''; n.audioOnly = !!ev.audioOk; n.want = false; break;
    case 'error': {
      var kind = psClassify(ev.code);
      if (kind === 'aborted') break;
      if (kind === 'src' && ev.codecBad) { n.state = 'unsupported'; n.err = ev.msg || ''; break; }
      if ((kind === 'network' || kind === 'decode' || (kind === 'src' && !ev.codecBad)) && n.recoveries < 2 && n.meta) { n.recoveries++; n.fx = 'recover'; n.state = 'loading-metadata'; break; } // 受控重建：保留目标时间
      n.state = 'error'; n.err = ev.msg || (kind === 'src' ? '浏览器无法播放此视频格式' : '视频加载失败');
      break;
    }
    case 'retry': n.state = 'loading-metadata'; n.err = ''; n.recoveries = 0; n.fx = 'recover'; break;
    default: break;
  }
  return n;
}
/** 看门狗：根据当前状态已持续的毫秒数给出提示级别（soft：显示“仍在等待”，hard：转为错误并提供重试，不会无限转圈） */
function psStallLevel(state, ms) {
  var lim = { 'loading-metadata': [12000, 45000], 'loading-first-frame': [10000, 40000], buffering: [10000, 40000], seeking: [8000, 30000] }[state];
  if (!lim) return '';
  return ms >= lim[1] ? 'hard' : (ms >= lim[0] ? 'soft' : '');
}
function psLabel(s, hasMoovTail) {
  var m = { idle: '', 'loading-metadata': hasMoovTail ? '正在读取视频信息（元数据在文件末尾，需要先读取尾部）…' : '正在读取视频信息…', 'loading-first-frame': '正在加载首帧…', ready: s.needClick ? '浏览器阻止了自动播放，请点击播放' : '就绪', playing: '', buffering: '缓冲中…', seeking: '正在跳转…', paused: '', unsupported: s.err, error: s.err }[s.state] || '';
  if (s.slow && PS_SPIN[s.state]) m += '（比平时慢，仍在等待数据…）';
  return m;
}
/** 拖动代数：连续拖动时只有最后一次是有效的；用它保护所有异步续作（恢复位置、预取提示等） */
function seekTracker() {
  var gen = 0, target = -1;
  return {
    start: function (t) { gen++; target = t; return gen; },
    isCurrent: function (g) { return g === gen; },
    done: function (g) { if (g === gen) target = -1; },
    get gen() { return gen; },
    get target() { return target; },
  };
}
/** 受控重建时应该回到的时间：如果还有未完成的拖动，目标就是最后一次拖动的位置，而不是旧位置 */
function resumeTime(tracker, currentTime) { return tracker.target >= 0 ? tracker.target : (currentTime || 0); }
/** 页面端请求重试的退避：指数 + 0.5–1 倍随机抖动，有上限 */
function backoffMs(a) { return Math.round(Math.min(3000, 250 * Math.pow(2, a)) * (0.5 + Math.random() * 0.5)); }
/* @@PURE-END */
/* ================= 缩略图 =================
 * 在浏览器里生成：图片缩放、视频取帧、音频读取内嵌封面（mp3 / flac / m4a）。
 *
 * 分级：32px（即时模糊预览，data: URL，列表打开时一次性批量读取）、128px（列表默认）、256px（高清，只在预览时按需生成）。
 *       一次解码同时产出 32 + 128，不会为了多个尺寸重复下载或解码。
 * 缓存：IndexedDB（v2）。键 = 文件ID | 文件大小 | 级别 | 算法版本，文件内容变化 / 算法升级都会自动失效；
 *       总量上限 64MB，按“最近使用时间”淘汰；读写合并成批，不在每个条目上单独开事务。
 * 调度：按设备内存 / CPU / 网络动态决定并发（1–6），可视区域优先，向滚动方向预取，
 *       离开视口且尚未开始的任务会被取消，同一个文件同一时间只有一个任务，视频任务不会占满所有槽位。 */
var THUMB_VER = 2; // 缩略图格式 / 算法版本：变更后旧缓存自动失效
var THUMB_LVL = { s: 32, m: 128, l: 256 };
var THUMB_MAX_IMG = 25 * 1024 * 1024; // 超过此大小的图片不生成缩略图（避免下载过多数据）
var THUMB_CAP = 64 * 1024 * 1024; // IndexedDB 缓存总量上限
var THUMB_Q = 0.8; // WebP 质量
var THUMB_URL_MAX = 300; // 内存中同时保留的 blob: 地址数量
var THUMB_URLS = {}; // 文件ID -> blob: 地址（128px；'' 表示该文件没有缩略图）
var THUMB_TINY = {}; // 文件ID -> data: 地址（32px）
var THUMB_FAIL = {}; // 本次访问中临时失败的文件ID，避免反复重试
var THUMB_ORDER = [];
var GPM = { thumb: { jobs: 0, genMs: 0, decodeMs: 0, decodeN: 0, hit: 0, tinyHit: 0, miss: 0, fail: 0, perm: 0, netBytes: 0, byKind: {} }, media: {}, marks: {} };
/** 简单的性能记录：供“设置 → 存储 → 性能诊断”查看，也可以在控制台读取 window.GPM */
function gpMark(name) { GPM.marks[name] = performance.now(); }
function gpSpan(from, to) { return GPM.marks[to] && GPM.marks[from] ? Math.round(GPM.marks[to] - GPM.marks[from]) : null; }
try { window.GPM = GPM; } catch (e) {}
try { performance.setResourceTimingBufferSize(1500); } catch (e) {} // 诊断要统计 /api/file 请求（是否经过 SW）：默认的 250 条缓冲很快会满

/* ---------- 设备能力 ---------- */
var DEV = (function () {
  var n = navigator, c = n.connection || n.mozConnection || {};
  var mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(n.userAgent) || (n.userAgentData && n.userAgentData.mobile) === true;
  return { mem: n.deviceMemory || 0, cores: n.hardwareConcurrency || 4, mobile: mobile, save: !!c.saveData, eff: c.effectiveType || '' };
})();
function devMem() { return DEV.mem || (DEV.mobile ? 3 : 4); } // 没有 deviceMemory（Safari / Firefox）时按“普通设备”估计
function thumbBaseConc() {
  var m = devMem(), n;
  if (m <= 2) n = 1; // 低内存：一次只处理一张
  else if (m <= 4) n = DEV.mobile ? 2 : 3;
  else if (m >= 8 && DEV.cores >= 8) n = 6; // 高性能
  else n = DEV.mobile ? 3 : 4;
  n = Math.min(n, Math.max(1, DEV.cores - 1));
  if (DEV.save || /(^|-)(2g|3g)$/.test(DEV.eff)) n = Math.min(n, 2);
  return Math.max(1, n);
}
/** 单张图片允许的最大像素数：超过则不解码（防止 OOM）。RGBA 解码后约 4 字节 / 像素 */
function thumbMaxPixels() { var m = devMem(); return m <= 2 ? 24e6 : (m <= 4 ? 64e6 : 144e6); }
function memRatio() { var pm = window.performance && performance.memory; return pm && pm.jsHeapSizeLimit ? pm.usedJSHeapSize / pm.jsHeapSizeLimit : 0; }
var WEBP_OK = (function () { // Safari 的 canvas 不能编码 WebP（会悄悄返回 PNG）：检测后改用 JPEG
  try { var c = document.createElement('canvas'); c.width = c.height = 1; return c.toDataURL('image/webp').indexOf('data:image/webp') === 0; } catch (e) { return false; }
})();

/* ---------- IndexedDB（v2） ---------- */
var TDB = null, idbBytes = 0, tEvicting = false, tInited = false;
function tdb() {
  if (!TDB) TDB = new Promise(function (res) {
    try {
      var r = indexedDB.open('gitpan-thumbs', 2);
      r.onupgradeneeded = function () {
        var db = r.result;
        if (!db.objectStoreNames.contains('t')) db.createObjectStore('t'); // v1 的旧记录：保留，首次命中时迁移
        if (!db.objectStoreNames.contains('th')) db.createObjectStore('th', { keyPath: 'k' }).createIndex('a', 'a');
        if (!db.objectStoreNames.contains('kf')) db.createObjectStore('kf'); // MP4 关键帧索引（轻量 JSON）
      };
      r.onsuccess = function () { var db = r.result; db.onversionchange = function () { db.close(); TDB = null; }; res(db); };
      r.onerror = r.onblocked = function () { res(null); };
    } catch (e) { res(null); }
  });
  return TDB;
}
var rdQ = [], rdPending = false;
/** 读取（同一个 tick 内的多次读取合并为一个事务） */
function tGet(k) {
  return new Promise(function (res) {
    rdQ.push({ k: k, res: res });
    if (!rdPending) { rdPending = true; Promise.resolve().then(flushReads); }
  });
}
function flushReads() {
  rdPending = false;
  var q = rdQ; rdQ = [];
  tdb().then(function (db) {
    var fail = function () { q.forEach(function (j) { j.res(undefined); }); };
    if (!db) { fail(); return; }
    try {
      var tx = db.transaction('th', 'readonly'), st = tx.objectStore('th');
      q.forEach(function (j) { var r = st.get(j.k); r.onsuccess = function () { j.res(r.result); }; r.onerror = function () { j.res(undefined); }; });
      tx.onabort = tx.onerror = fail;
    } catch (e) { fail(); }
  });
}
var wrQ = [], wrTimer = 0;
/** 写入（合并成批，400ms 内的写入共用一个事务） */
function tPut(rec) {
  wrQ.push(rec);
  if (!wrTimer) wrTimer = setTimeout(flushWrites, 400);
}
function flushWrites() {
  wrTimer = 0;
  var q = wrQ; wrQ = [];
  if (!q.length) return;
  tdb().then(function (db) {
    if (!db) return;
    try {
      var tx = db.transaction('th', 'readwrite'), st = tx.objectStore('th');
      q.forEach(function (r) { st.put(r); idbBytes += r.z || 0; });
      tx.oncomplete = function () { if (idbBytes > THUMB_CAP) tEvict(false); };
      tx.onerror = tx.onabort = function () { tEvict(true); }; // 多半是配额不足：清掉一半最久未用的
    } catch (e) { tEvict(true); }
  });
}
/** LRU：按最近使用时间从旧到新删除，直到总量 ≤ 80%（配额不足时 ≤ 50%） */
function tEvict(force) {
  if (tEvicting) return;
  tdb().then(function (db) {
    if (!db || tEvicting) return;
    tEvicting = true;
    try {
      var tx = db.transaction('th', 'readwrite'), st = tx.objectStore('th'), total = 0, recs = [];
      st.index('a').openCursor().onsuccess = function (ev) {
        var c = ev.target.result;
        if (c) { recs.push([c.value.k, c.value.z || 0]); total += c.value.z || 0; c.continue(); return; }
        var target = THUMB_CAP * (force ? 0.5 : 0.8);
        for (var i = 0; i < recs.length && total > target; i++) { st.delete(recs[i][0]); total -= recs[i][1]; }
        idbBytes = total;
      };
      tx.oncomplete = tx.onerror = tx.onabort = function () { tEvicting = false; };
    } catch (e) { tEvicting = false; }
  });
}
/** 统计当前缓存用量（也用于在启动后做一次容量检查） */
function tUsage() {
  return tdb().then(function (db) {
    if (!db) return { bytes: 0, count: 0 };
    return new Promise(function (res) {
      try {
        var tx = db.transaction('th', 'readonly'), total = 0, n = 0;
        tx.objectStore('th').openCursor().onsuccess = function (ev) {
          var c = ev.target.result;
          if (c) { total += c.value.z || 0; n++; c.continue(); }
        };
        tx.oncomplete = function () { idbBytes = total; res({ bytes: total, count: n }); };
        tx.onerror = tx.onabort = function () { res({ bytes: 0, count: 0 }); };
      } catch (e) { res({ bytes: 0, count: 0 }); }
    });
  });
}
function tInit() {
  if (tInited) return;
  tInited = true;
  tUsage().then(function (u) { if (u.bytes > THUMB_CAP) tEvict(false); });
}
function tClear() {
  return tdb().then(function (db) {
    if (!db) return;
    return new Promise(function (res) {
      try {
        var tx = db.transaction(['th', 't', 'kf'], 'readwrite');
        ['th', 't', 'kf'].forEach(function (n) { tx.objectStore(n).clear(); });
        tx.oncomplete = tx.onerror = tx.onabort = function () { idbBytes = 0; res(); };
      } catch (e) { res(); }
    });
  });
}
function tLegacy(id) { // v1 的旧缩略图（键 = 文件ID）。文件ID 的内容不可变，所以仍然有效
  return tdb().then(function (db) {
    if (!db || !db.objectStoreNames.contains('t')) return undefined;
    return new Promise(function (res) {
      try {
        var tx = db.transaction('t', 'readonly'), r = tx.objectStore('t').get(id);
        tx.oncomplete = function () { res(r.result); };
        tx.onerror = tx.onabort = function () { res(undefined); };
      } catch (e) { res(undefined); }
    });
  });
}
function tDelLegacy(id) { tdb().then(function (db) { try { if (db && db.objectStoreNames.contains('t')) db.transaction('t', 'readwrite').objectStore('t').delete(id); } catch (e) {} }); }
function tk(it, lvl) { return it.id + '|' + it.s + '|' + lvl + '|' + THUMB_VER; } // 缓存键：文件 ID + 大小 + 级别 + 算法版本
/** 读取某一级缩略图记录；null = 没有。负缓存（“没有缩略图”）14 天后过期，以便浏览器升级后重试。 */
async function thumbRead(it, lvl) {
  var rec = await tGet(tk(it, lvl)), now = Date.now();
  if (rec) {
    if (rec.n) return rec.exp > now ? rec : null;
    if (rec.b) {
      if (now - rec.a > 3600e3) { rec.a = now; tPut(rec); } // 最多每小时更新一次“最近使用时间”，避免频繁写入
      return rec;
    }
  }
  if (lvl === 'm') { // 迁移 v1 记录
    var old = await tLegacy(it.id);
    if (old && 'b' in old) {
      var r2 = old.b ? { k: tk(it, 'm'), id: it.id, lvl: 'm', b: old.b, z: old.b.size, a: now, c: old.t || now } : { k: tk(it, 'm'), id: it.id, lvl: 'm', b: null, n: 1, exp: now + 14 * 864e5, z: 0, a: now, c: now };
      tPut(r2); tDelLegacy(it.id);
      return r2.n ? null : r2;
    }
  }
  return null;
}

function thumbable(name) { var t = ftype(name); return t === 'img' || t === 'video' || t === 'audio'; }
function extOf(n) { var i = n.lastIndexOf('.'); return i < 0 ? '' : n.slice(i + 1).toLowerCase(); }
function perm(msg) { var e = new Error(msg); e.perm = true; return e; } // 确定性失败（无封面 / 无法解码 / 过大），会写入负缓存

/* ---------- 解码与绘制 ---------- */
function loadImg(blob) { // 降级路径：<img> 解码（SVG、不支持 createImageBitmap 的浏览器）
  return new Promise(function (res, rej) {
    var u = URL.createObjectURL(blob), im = new Image();
    im.onload = function () { URL.revokeObjectURL(u); res(im); };
    im.onerror = function () { URL.revokeObjectURL(u); rej(perm('图片无法解码')); };
    im.src = u;
  });
}
/**
 * 解码图片，尽量在解码阶段就缩小到“短边 256px”：
 *  - 宽高来自文件头（probeImage），保持宽高比，不会拉伸；
 *  - 带 EXIF 旋转（方向 > 1）的图片不使用解码缩放（不同浏览器对“先旋转还是先缩放”的实现不一致），
 *    改为 imageOrientation: from-image 解码后在 canvas 上缩放——这类图片很少，且已受像素上限保护；
 *  - 缩放后的宽高比与文件头不符（浏览器忽略 / 错误处理了缩放选项）→ 丢弃并重新解码；
 *  - createImageBitmap 失败 → 不带选项重试 → 再降级为 <img>。
 * 注意：“解码阶段缩放”是否真的避免完整解码取决于浏览器和图片格式，能保证的只有：不会同时持有完整位图和缩放位图。
 */
async function decodeScaled(blob, probe, ext) {
  var MIN = 256, t0 = performance.now(), out = null, bmp;
  function wrap(b) { return { img: b, w: b.width, h: b.height, close: function () { try { b.close(); } catch (e) {} } }; }
  if (ext !== 'svg' && typeof createImageBitmap === 'function') {
    try {
      var o = { imageOrientation: 'from-image' }, rotated = probe && probe.o > 1;
      if (!rotated && probe && probe.w && probe.h) {
        var k = Math.max(MIN / probe.w, MIN / probe.h);
        if (k < 1) {
          o.resizeWidth = Math.max(1, Math.round(probe.w * k));
          o.resizeHeight = Math.max(1, Math.round(probe.h * k));
          o.resizeQuality = probe.w * probe.h > 4e6 ? 'medium' : 'high';
        }
      }
      bmp = await createImageBitmap(blob, o);
      if (o.resizeWidth) {
        var want = probe.w / probe.h, got = bmp.width / bmp.height;
        if (Math.abs(got - want) > 0.03 * want) { bmp.close(); bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
      }
      out = wrap(bmp);
    } catch (e) {
      try { out = wrap(await createImageBitmap(blob)); } catch (e2) { out = null; }
    }
  }
  if (!out) { var im = await loadImg(blob); out = { img: im, w: im.naturalWidth || 256, h: im.naturalHeight || 256, close: function () { im.removeAttribute('src'); } }; }
  GPM.thumb.decodeMs += performance.now() - t0; GPM.thumb.decodeN++;
  return out;
}
function mkCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  var c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
/** 居中裁成正方形（cover），不拉伸 */
function coverDraw(img, sw, sh, S) {
  if (!sw || !sh) throw perm('尺寸无效');
  var c = mkCanvas(S, S), g = c.getContext('2d');
  if (!WEBP_OK) { g.fillStyle = '#fff'; g.fillRect(0, 0, S, S); } // JPEG 没有透明通道
  g.imageSmoothingQuality = 'high';
  var k = Math.max(S / sw, S / sh), w = sw * k, h = sh * k;
  g.drawImage(img, (S - w) / 2, (S - h) / 2, w, h);
  return c;
}
function encodeCanvas(c, q) {
  var type = WEBP_OK ? 'image/webp' : 'image/jpeg';
  if (c.convertToBlob) return c.convertToBlob({ type: type, quality: q });
  return new Promise(function (res, rej) { c.toBlob(function (b) { b ? res(b) : rej(new Error('缩略图编码失败')); }, type, q); });
}
function blobToDataURL(b) {
  return new Promise(function (res) { var r = new FileReader(); r.onload = function () { res(String(r.result)); }; r.onerror = function () { res(''); }; r.readAsDataURL(b); });
}
/** 从同一个解码结果产出多个级别：默认 32 + 128；want.l 为真时再加 256 */
async function makeLevels(img, sw, sh, want) {
  want = want || {};
  var out = {}, c128 = coverDraw(img, sw, sh, THUMB_LVL.m);
  out.m = await encodeCanvas(c128, THUMB_Q);
  var c32 = mkCanvas(THUMB_LVL.s, THUMB_LVL.s), g = c32.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(c128, 0, 0, THUMB_LVL.s, THUMB_LVL.s);
  out.u = await blobToDataURL(await encodeCanvas(c32, 0.6));
  if (want.l) out.l = await encodeCanvas(coverDraw(img, sw, sh, THUMB_LVL.l), THUMB_Q);
  return out;
}

/* ---------- 图片 ---------- */
async function imgThumb(name, src, sig, want) {
  var ext = extOf(name), sz = src.file ? src.file.size : src.size;
  if (sz > THUMB_MAX_IMG) throw perm('图片过大');
  var buf = null, head, probe = null, blob;
  if (ext !== 'svg') {
    // ≤ 8MB 的图片一次 Range 读完（经过 Worker 块缓存），头部直接从同一份数据里取，不额外请求
    if (src.file) head = await fetchBytes(src, 0, 131072, sig);
    else if (sz <= 8 * 1024 * 1024) { buf = await fetchBytes(src, 0, sz, sig); head = buf.subarray(0, 131072); GPM.thumb.netBytes += buf.length; }
    else { head = await fetchBytes(src, 0, 131072, sig); GPM.thumb.netBytes += head.length; }
    if (head.length < 8) throw perm('文件为空或无法读取');
    probe = probeImage(head);
    if (probe && probe.w && probe.h && probe.w * probe.h > thumbMaxPixels()) throw perm('图片分辨率过大（' + probe.w + '×' + probe.h + '）');
  }
  if (src.file) blob = src.file;
  else if (buf) blob = new Blob([buf]);
  else {
    var r = await fetch(src.url, { credentials: 'same-origin', signal: sig });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    blob = await r.blob();
    GPM.thumb.netBytes += blob.size;
  }
  if (ext === 'svg') blob = new Blob([blob], { type: 'image/svg+xml' });
  var d = await decodeScaled(blob, probe, ext);
  try { return await makeLevels(d.img, d.w, d.h, want); } finally { d.close(); }
}

/* ---------- 视频 ---------- */
var VMIME = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime', mkv: 'video/x-matroska', avi: 'video/x-msvideo' };
/**
 * 取视频的某一帧（frac = 0 为第一帧，否则为时长的 frac 位置）。
 * preload = metadata（不会预读大量数据），loadedmetadata 之后 seek 到目标时间，seeked 后绘制；
 * 30 秒超时；无论成功失败都会 pause + 清空 src + load()，释放解码器与网络连接。
 * 是否支持由浏览器决定：先用 canPlayType 判断容器，再看 <video> 的 error（解码失败 → 默认封面，不拖住队列）。
 */
function videoThumb(name, src, frac, sig, want) {
  return new Promise(function (res, rej) {
    var ext = extOf(name), mime = VMIME[ext] || 'video/mp4';
    var probe = document.createElement('video');
    var cp = probe.canPlayType ? probe.canPlayType(mime) : 'maybe';
    // 浏览器明确不支持该容器：直接用默认封面，不发任何请求（MKV / MOV 的 canPlayType 不总是准确，仍然尝试一次）
    if (!cp && ext !== 'mkv' && ext !== 'mov') { rej(perm('浏览器不支持该视频格式')); return; }
    var v = probe, url = src.file ? URL.createObjectURL(src.file) : src.url, done = false, tm, seekTm;
    v.muted = true; v.defaultMuted = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.preload = 'metadata';
    function fin(err, val) {
      if (done) return;
      done = true; clearTimeout(tm); clearTimeout(seekTm);
      v.onloadedmetadata = v.onloadeddata = v.onseeked = v.onerror = null;
      if (sig) sig.removeEventListener('abort', onAbort);
      try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) {}
      if (src.file) URL.revokeObjectURL(url);
      if (err) rej(err); else res(val);
    }
    function onAbort() { fin(new Error('已取消')); }
    function grab() {
      if (done) return;
      if (!v.videoWidth || !v.videoHeight) { fin(perm('没有视频画面')); return; }
      try { makeLevels(v, v.videoWidth, v.videoHeight, want).then(function (o) { fin(null, o); }, fin); } catch (e) { fin(e); }
    }
    if (sig) { if (sig.aborted) { fin(new Error('已取消')); return; } sig.addEventListener('abort', onAbort); }
    tm = setTimeout(function () { fin(new Error('视频加载超时')); }, 30000);
    v.onerror = function () {
      var c = v.error && v.error.code; // 3 = 解码错误，4 = 格式不支持 → 确定性失败；1 / 2 = 中止 / 网络 → 临时失败
      fin(c === 3 || c === 4 ? perm('浏览器无法解码该视频') : new Error('视频加载失败'));
    };
    v.onloadedmetadata = function () {
      var dur = isFinite(v.duration) ? v.duration : 0;
      var t = frac ? Math.max(0.05, dur * frac) : Math.min(0.05, dur / 2 || 0.05);
      v.onseeked = function () { if (v.readyState >= 2) grab(); else v.onloadeddata = grab; };
      try { v.currentTime = t; } catch (e) { fin(new Error('无法定位视频')); return; }
      // 极少数浏览器（部分 iOS 版本）不触发 seeked：readyState 已就绪时直接取帧
      seekTm = setTimeout(function () { if (!done && v.readyState >= 2) grab(); }, 4000);
    };
    v.src = url;
  });
}

/* ---------- 音频封面（mp3 / flac / m4a，解析逻辑见上方“二进制解析”） ---------- */
var AUDIO_COVER_EXT = { mp3: 1, flac: 1, m4a: 1, m4b: 1, aac: 1 };
async function audioThumb(name, src, sig, want) {
  var ext = extOf(name), size = src.file ? src.file.size : src.size;
  if (!AUDIO_COVER_EXT[ext]) throw perm('该音频格式不支持读取封面');
  var rd = bufReader(src, sig);
  var raw = await audioCover(rd, size, ext);
  if (!raw || raw.length < 16) throw perm('没有封面');
  if (raw.length > COVER_MAX) throw perm('封面过大');
  var probe = probeImage(raw.subarray(0, 131072));
  if (probe && probe.w && probe.h && probe.w * probe.h > thumbMaxPixels()) throw perm('封面分辨率过大');
  var d = await decodeScaled(new Blob([raw], { type: coverMime(raw) }), probe, '');
  try { return await makeLevels(d.img, d.w, d.h, want); } finally { d.close(); }
}
function makeThumb(name, src, sig, want) {
  var t = ftype(name);
  if (t === 'img') return imgThumb(name, src, sig, want);
  if (t === 'video') return videoThumb(name, src, 0, sig, want);
  if (t === 'audio') return audioThumb(name, src, sig, want);
  return Promise.reject(perm('类型不支持'));
}

/* ---------- 显示 ---------- */
function thumbSet(id, blob) {
  if (THUMB_URLS[id]) URL.revokeObjectURL(THUMB_URLS[id]);
  THUMB_URLS[id] = blob ? URL.createObjectURL(blob) : '';
  THUMB_ORDER.push(id);
  while (THUMB_ORDER.length > THUMB_URL_MAX) { // 限制同时存在的 blob: 地址数量；被回收的下次需要时会从 IndexedDB 重新读取
    var old = THUMB_ORDER.shift();
    if (THUMB_URLS[old]) URL.revokeObjectURL(THUMB_URLS[old]);
    delete THUMB_URLS[old];
  }
}
function thumbReset() {
  Object.keys(THUMB_URLS).forEach(function (k) { if (THUMB_URLS[k]) URL.revokeObjectURL(THUMB_URLS[k]); });
  THUMB_URLS = {}; THUMB_TINY = {}; THUMB_FAIL = {}; THUMB_ORDER = [];
}
function thumbBadge(fi, it) { if (ftype(it.n) === 'video') fi.appendChild(el('span', { class: 'vb' }, icon('play'))); }
function thumbApply(fi, it) {
  var u = THUMB_URLS[it.id];
  if (!u || !fi.isConnected) return;
  var im = el('img', { alt: '', draggable: 'false' });
  im.onload = function () { fi.innerHTML = ''; fi.classList.add('th'); fi.classList.remove('tn'); fi.appendChild(im); thumbBadge(fi, it); };
  im.onerror = function () { delete THUMB_URLS[it.id]; }; // blob: 地址已被回收：下次从缓存重新读取
  im.src = u;
}
function thumbTinyApply(fi, it) { // 32px 模糊预览（data: URL，立即可显示）
  var u = THUMB_TINY[it.id];
  if (!u || !fi.isConnected || (fi.classList.contains('th') && !fi.classList.contains('tn'))) return;
  fi.innerHTML = ''; fi.classList.add('th', 'tn');
  fi.appendChild(el('img', { alt: '', draggable: 'false', src: u }));
  thumbBadge(fi, it);
}
/** 一个事务批量读取整个列表的 32px 预览 */
function thumbTinyBatch(list) {
  var todo = list.filter(function (x) { return THUMB_URLS[x.it.id] === undefined && !THUMB_TINY[x.it.id]; });
  Promise.all(todo.map(function (x) { return tGet(tk(x.it, 's')); })).then(function (recs) {
    recs.forEach(function (r, i) {
      if (r && r.u) { THUMB_TINY[todo[i].it.id] = r.u; GPM.thumb.tinyHit++; thumbTinyApply(todo[i].fi, todo[i].it); }
    });
  });
}

/* ---------- 调度器 ---------- */
var TH = { io: null, near: null, jobs: new Map(), q: [], run: 0, vrun: 0, base: 0, max: 1, pen: 0, penAt: 0, dir: 1, lastY: 0, seq: 0, scrollBound: false, swLow: false };
var KIND_W = { img: 0, audio: 1, video: 2 }; // 资源优先级：图片 > 音频封面 > 视频取帧
/** 动态调整并发：内存压力（Chrome 可读 JS 堆占比）或连续失败时降低，平静 20 秒后恢复 */
function thumbTune() {
  if (!TH.base) TH.base = thumbBaseConc();
  var max = TH.base, r = memRatio();
  if (r > 0.9) max = 1; else if (r > 0.75) max = Math.max(1, Math.floor(TH.base / 2));
  if (TH.pen && Date.now() - TH.penAt > 20000) TH.pen = 0;
  max = Math.max(1, max - TH.pen);
  TH.max = max;
  // 页面内存吃紧时，同时通知 Service Worker 把媒体缓存压到 16MB
  if (r > 0.8 && !TH.swLow) { TH.swLow = true; swPost({ t: 'cfg', cap: 16 * 1048576 }); }
  else if (r && r < 0.6 && TH.swLow) { TH.swLow = false; swPost({ t: 'cfg', cap: mediaProfile().cap }); }
}
function thumbPenalty(err) {
  var msg = String((err && (err.name + ' ' + err.message)) || '');
  if (/RangeError|memory|Quota|allocation/i.test(msg)) { TH.pen = Math.min(TH.base - 1, TH.pen + 1); TH.penAt = Date.now(); }
}
function thumbAlive(j) { return j.local || j.fis.some(function (f) { return f.isConnected && f._far !== false; }); }
function thumbScore(j, H) {
  var s = KIND_W[j.kind] * 60;
  if (j.local) return 900 + s; // 刚上传完用本地文件生成：不占网络，放在可视内容之后
  var near = false, d = 1e5;
  for (var i = 0; i < j.fis.length; i++) {
    var f = j.fis[i];
    if (!f.isConnected) continue;
    if (f._near) near = true;
    var r = f.getBoundingClientRect(), dd = r.top > H ? r.top - H : (r.bottom < 0 ? -r.bottom : 0);
    if ((r.top > H && TH.dir < 0) || (r.bottom < 0 && TH.dir > 0)) dd *= 2; // 在滚动方向的“后面”：优先级更低
    d = Math.min(d, dd);
  }
  return (near ? 0 : 1000) + s + d / 10;
}
function thumbPick() {
  var best = null, bs = Infinity, H = window.innerHeight || 800, vcap = TH.max >= 4 ? 2 : 1;
  for (var i = TH.q.length - 1; i >= 0; i--) {
    var j = TH.q[i];
    if (j.cancelled || !thumbAlive(j)) { TH.q.splice(i, 1); if (TH.jobs.get(j.id) === j) TH.jobs.delete(j.id); continue; } // 已离开视口且尚未开始：取消
    // 视频解码器很重：限制同时数量，并且并发 > 1 时始终给图片 / 音频至少留一个槽位
    if (j.kind === 'video' && (TH.vrun >= vcap || (TH.max > 1 && TH.vrun + 1 >= TH.max))) continue;
    var sc = thumbScore(j, H) + j.seq * 1e-6;
    if (sc < bs) { bs = sc; best = j; }
  }
  if (best) TH.q.splice(TH.q.indexOf(best), 1);
  return best;
}
function thumbPump() {
  thumbTune();
  while (TH.run < TH.max && !(TH.hold > 0)) { // 视频预览刚打开时暂停启动新的缩略图任务（已在运行的继续），避免和播放器抢连接
    var j = thumbPick();
    if (!j) break;
    TH.run++;
    if (j.kind === 'video') TH.vrun++;
    j.state = 'run';
    thumbRun(j);
  }
}
async function thumbRun(j) {
  var t0 = performance.now(), ac = new AbortController(), res = null, err = null;
  j.ac = ac;
  // 看门狗：即使底层任务不响应 abort，超时后也会释放并发槽位，队列不会永久卡住
  var limit = j.kind === 'video' ? 35000 : 45000, tm;
  var dog = new Promise(function (_, rej) { tm = setTimeout(function () { ac.abort(); rej(new Error('缩略图生成超时')); }, limit); });
  try {
    var src = j.local ? { file: j.file, size: j.file.size } : { url: fileURL(j.it.id), size: j.it.s };
    res = await Promise.race([makeThumb(j.it.n, src, ac.signal, j.want), dog]);
  } catch (e) { err = e; }
  clearTimeout(tm);
  TH.run--;
  if (j.kind === 'video') TH.vrun--;
  if (TH.jobs.get(j.id) === j) TH.jobs.delete(j.id);
  var ms = performance.now() - t0, G = GPM.thumb, K = G.byKind[j.kind] || (G.byKind[j.kind] = { n: 0, ms: 0 });
  if (res) {
    G.jobs++; G.genMs += ms; K.n++; K.ms += ms;
    thumbStore(j.it, res);
    j.fis.forEach(function (f) { thumbApply(f, j.it); });
  } else if (err && err.perm) {
    G.perm++;
    var now = Date.now();
    tPut({ k: tk(j.it, 'm'), id: j.it.id, lvl: 'm', b: null, n: 1, exp: now + 14 * 864e5, z: 0, a: now, c: now });
    thumbSet(j.it.id, null);
  } else if (!j.cancelled) {
    G.fail++; THUMB_FAIL[j.it.id] = 1; thumbPenalty(err); // 网络 / 超时等临时错误：本次访问不再重试，也不写缓存
  }
  thumbPump();
}
function thumbStore(it, res) {
  var now = Date.now();
  tPut({ k: tk(it, 'm'), id: it.id, lvl: 'm', b: res.m, z: res.m.size, a: now, c: now });
  tPut({ k: tk(it, 's'), id: it.id, lvl: 's', u: res.u, b: null, z: (res.u || '').length, a: now, c: now });
  if (res.l) tPut({ k: tk(it, 'l'), id: it.id, lvl: 'l', b: res.l, z: res.l.size, a: now, c: now });
  thumbSet(it.id, res.m);
  THUMB_TINY[it.id] = res.u;
}
function thumbEnqueue(fi, it, local, file) {
  var job = { id: it.id, it: it, kind: ftype(it.n), fis: fi ? [fi] : [], state: 'q', ac: null, cancelled: false, local: !!local, file: file || null, want: null, seq: ++TH.seq };
  TH.jobs.set(it.id, job);
  TH.q.push(job);
  thumbPump();
}
/** 进入“预取区”的条目：先查缓存，没有才排队（同一个文件只会有一个任务） */
async function thumbShow(fi, it) {
  if (!S.cfg.thumbs || !fi.isConnected) return;
  var id = it.id, u = THUMB_URLS[id];
  if (u !== undefined) { if (u) thumbApply(fi, it); return; }
  if (THUMB_FAIL[id]) return;
  var job = TH.jobs.get(id);
  if (job) { if (job.fis.indexOf(fi) < 0) job.fis.push(fi); return; }
  var rec = await thumbRead(it, 'm');
  if (THUMB_URLS[id] === undefined && rec && rec.n) { thumbSet(id, null); GPM.thumb.hit++; return; } // 负缓存：确定没有缩略图，不再排队
  if (THUMB_URLS[id] === undefined && rec && rec.b) { thumbSet(id, rec.b); GPM.thumb.hit++; }
  u = THUMB_URLS[id];
  if (u !== undefined) { if (u) thumbApply(fi, it); return; }
  if (!fi.isConnected || fi._far === false) return; // 等待缓存读取期间已经滚走：不排队（回来时会再次触发）
  job = TH.jobs.get(id);
  if (job) { if (job.fis.indexOf(fi) < 0) job.fis.push(fi); return; }
  GPM.thumb.miss++;
  thumbEnqueue(fi, it, false, null);
}
function thumbLeave(fi) {
  var it = fi._it, job = it && TH.jobs.get(it.id);
  if (!job || job.state !== 'q' || job.local) return;
  job.fis = job.fis.filter(function (f) { return f !== fi; });
  if (!job.fis.length) { job.cancelled = true; TH.jobs.delete(job.id); } // 尚未开始、也没有人需要：取消
}
function thumbBindScroll() {
  if (TH.scrollBound) return;
  TH.scrollBound = true;
  TH.lastY = window.scrollY || 0;
  window.addEventListener('scroll', function () { var y = window.scrollY || 0; if (y !== TH.lastY) { TH.dir = y > TH.lastY ? 1 : -1; TH.lastY = y; } }, { passive: true });
}
/** 渲染文件列表后调用：只为进入可视区域附近的条目生成缩略图 */
function thumbWatch(list) {
  if (TH.io) TH.io.disconnect();
  if (TH.near) TH.near.disconnect();
  var keep = {};
  list.forEach(function (x) { keep[x.it.id] = 1; });
  // 目录切换：不在新列表里的任务全部放弃（排队中的移除，运行中的 abort）
  TH.q = TH.q.filter(function (j) { if (j.local || keep[j.id]) return true; j.cancelled = true; TH.jobs.delete(j.id); return false; });
  TH.jobs.forEach(function (j) { if (!j.local && j.state === 'run' && !keep[j.id]) { j.cancelled = true; try { j.ac.abort(); } catch (e) {} } });
  if (!S.cfg.thumbs || !list.length) return;
  tInit(); thumbBindScroll(); thumbTune();
  thumbTinyBatch(list);
  if (!window.IntersectionObserver) { list.forEach(function (x) { x.fi._it = x.it; x.fi._near = true; thumbShow(x.fi, x.it); }); return; }
  // 两个观察器：near = 当前可见（最高优先级）；far = 可见区上下各 300px 的预取区
  TH.near = new IntersectionObserver(function (es) { es.forEach(function (e) { e.target._near = e.isIntersecting; }); thumbPump(); }, { rootMargin: '0px' });
  TH.io = new IntersectionObserver(function (es) {
    es.forEach(function (e) {
      var fi = e.target;
      fi._far = e.isIntersecting;
      if (e.isIntersecting) thumbShow(fi, fi._it); else thumbLeave(fi);
    });
  }, { rootMargin: '300px 0px 300px 0px' });
  list.forEach(function (x) { x.fi._it = x.it; TH.near.observe(x.fi); TH.io.observe(x.fi); });
}
/** 上传完成后直接用本地文件生成缩略图，省去再次下载 */
function thumbFromFile(id, name, file) {
  if (!S.cfg.thumbs || !file || !file.size || !thumbable(name) || TH.jobs.has(id)) return;
  thumbEnqueue(null, { id: id, n: name, s: file.size }, true, file);
}

/* ---------- 预览窗口使用的接口 ---------- */
var BLOB_URLS = {};
/** 取得已缓存的缩略图 blob: 地址（高清 256 优先，其次 128），没有则返回 null（不会触发下载） */
async function thumbPeek(it) {
  for (var i = 0, lv = ['l', 'm']; i < lv.length; i++) {
    var rec = await thumbRead(it, lv[i]);
    if (rec && rec.b) return { url: URL.createObjectURL(rec.b), lvl: lv[i] };
  }
  return null;
}
/** 预览里的图片已经完整加载并解码：复用它生成 256px 高清缩略图，不再额外下载 */
async function thumbFromElement(it, im) {
  try {
    if (!S.cfg.thumbs || !im.naturalWidth || im.naturalWidth * im.naturalHeight > Math.min(36e6, thumbMaxPixels())) return;
    if (await thumbRead(it, 'l')) return;
    var sw = im.naturalWidth, sh = im.naturalHeight, k = Math.max(256 / sw, 256 / sh), bmp = null, src = im;
    if (k < 1 && typeof createImageBitmap === 'function') { try { bmp = await createImageBitmap(im, { resizeWidth: Math.round(sw * k), resizeHeight: Math.round(sh * k), resizeQuality: 'medium' }); src = bmp; sw = bmp.width; sh = bmp.height; } catch (e) { bmp = null; } }
    var out = await makeLevels(src, sw, sh, { l: true });
    if (bmp) bmp.close();
    var hadM = await thumbRead(it, 'm');
    if (!hadM) thumbStore(it, out);
    else { var now = Date.now(); tPut({ k: tk(it, 'l'), id: it.id, lvl: 'l', b: out.l, z: out.l.size, a: now, c: now }); }
  } catch (e) {}
}
var FRAC = { f10: 0.1, f50: 0.5, f90: 0.9 };
/** 视频预览帧（10% / 50% / 90%）：只在用户点“预览帧”时按顺序生成，每帧缓存到 IndexedDB */
function videoFrames(it, onFrame) {
  var ac = new AbortController(), keys = ['f10', 'f50', 'f90'];
  (async function () {
    for (var i = 0; i < keys.length && !ac.signal.aborted; i++) {
      try {
        var k = keys[i], rec = await thumbRead(it, k), blob = rec && rec.b;
        if (!blob) {
          var r = await videoThumb(it.n, { url: fileURL(it.id), size: it.s }, FRAC[k], ac.signal, { l: true });
          blob = r.l;
          var now = Date.now();
          tPut({ k: tk(it, k), id: it.id, lvl: k, b: blob, z: blob.size, a: now, c: now });
        }
        if (!ac.signal.aborted) onFrame(k, FRAC[k], blob);
      } catch (e) { if (ac.signal.aborted) return; }
    }
  })();
  return function () { ac.abort(); };
}
/* ================= 预览 ================= */
/* 音量：记住手动调整后的音量与静音状态（localStorage，仅当前设备）。返回清理函数（移除监听器）。 */
function rememberVolume(m) {
  var vol = parseFloat(ls('gp_volume'));
  if (vol >= 0 && vol <= 1) m.volume = vol;
  if (ls('gp_muted') === '1') m.muted = true;
  function onv() { ls('gp_volume', String(m.volume)); ls('gp_muted', m.muted ? '1' : '0'); }
  m.addEventListener('volumechange', onv);
  return function () { m.removeEventListener('volumechange', onv); };
}
/**
 * 媒体参数：按设备决定“分段大小 / 并发数 / SW 缓存上限”。
 *   低内存手机 1MB·2·16MB；普通手机 2MB·3·32MB；普通电脑 2MB·4·48MB；高性能电脑 4MB·6·64MB。
 * 省流量 / 2G·3G 网络降低并发；页面内存紧张（Chrome 可读 JS 堆）时降低缓存。分段只能是 1 / 2 / 4MB（需整除 GitHub 的 20MB 分片）。
 * “设置 → 预览缓存线程数”仍然可以手动覆盖并发数。
 */
function mediaProfile() {
  var m = devMem(), seg, conc, cap;
  if (DEV.mobile) { if (m <= 2) { seg = 1; conc = 2; cap = 16; } else { seg = 2; conc = 3; cap = 32; } }
  else if (m >= 8 && DEV.cores >= 8) { seg = 4; conc = 6; cap = 64; }
  else { seg = 2; conc = 4; cap = 48; }
  if (DEV.save || /(^|-)(2g|3g)$/.test(DEV.eff)) { conc = Math.min(conc, 2); seg = Math.min(seg, 2); }
  if (memRatio() > 0.75) cap = Math.min(cap, 16);
  var n = parseInt(ls('gp_pthreads') || '', 10);
  if (n >= 2 && n <= 8) conc = n;
  return { seg: seg, conc: conc, cap: cap * 1048576 };
}
function swCtl() { return navigator.serviceWorker && navigator.serviceWorker.controller; }
function swPost(msg) { var c = swCtl(); if (c) { try { c.postMessage(msg); } catch (e) {} } }
function swStats() { // 向 Service Worker 请求缓存统计（1.5 秒超时）
  return new Promise(function (res) {
    if (!swCtl()) { res(null); return; }
    var tm = setTimeout(function () { navigator.serviceWorker.removeEventListener('message', on); res(null); }, 1500);
    function on(ev) { if (ev.data && ev.data.t === 'stats') { clearTimeout(tm); navigator.serviceWorker.removeEventListener('message', on); res(ev.data.v); } }
    navigator.serviceWorker.addEventListener('message', on);
    swPost({ t: 'stats' });
  });
}
/* 音视频地址：Service Worker 已接管页面时附带 mt / sg / cm 参数，由它拆分成与 GitHub 分片对齐的分段并发下载、缓存 */
function mediaURL(id, sid) {
  var u = fileURL(id);
  if (!swCtl()) return u;
  var p = mediaProfile();
  return u + '&mt=' + p.conc + '&sg=' + p.seg + '&cm=' + Math.round(p.cap / 1048576) + (sid ? '&sid=' + sid : '');
}
/** 彻底释放一个 <audio> / <video>：暂停、清空 src（中断下载）、load() 释放解码器、移出 DOM，并通知 SW 放弃预读 */
function releaseMedia(m, key, sid) {
  if (!m) return;
  try { m.pause(); } catch (e) {}
  try { m.removeAttribute('src'); m.removeAttribute('poster'); m.load(); } catch (e) {}
  if (m.parentNode) m.parentNode.removeChild(m);
  if (key) swPost({ t: 'release', k: key, sid: sid || '' }); // 带会话 id：重新打开同一个视频时，旧播放器迟到的 release 不会影响新会话
}
/* MP4 关键帧索引缓存（IndexedDB 的 kf 存储，轻量 JSON） */
function kfGet(k) {
  return tdb().then(function (db) {
    if (!db || !db.objectStoreNames.contains('kf')) return null;
    return new Promise(function (res) { try { var r = db.transaction('kf', 'readonly').objectStore('kf').get(k); r.onsuccess = function () { res(r.result || null); }; r.onerror = function () { res(null); }; } catch (e) { res(null); } });
  });
}
function kfPut(k, v) { tdb().then(function (db) { try { if (db && db.objectStoreNames.contains('kf')) db.transaction('kf', 'readwrite').objectStore('kf').put(v, k); } catch (e) {} }); }
function fmtDur(s) { s = Math.round(s); var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + ('0' + m).slice(-2) : m) + ':' + ('0' + x).slice(-2); }
/** 分析 MP4 / MOV 的 moov：布局（是否 Fast Start）、编码、分辨率、关键帧索引。结果缓存，并把关键帧索引交给 SW 用于拖动预取。 */
async function analyzeVideo(it, sig) {
  if (!/^(mp4|m4v|mov)$/.test(extOf(it.n))) return null;
  var ck = it.id + '|' + it.s + '|kf2', idx = await kfGet(ck); // 0.1.3b：解析结果增加了轨道 / 编码信息，旧缓存（kf1）自动失效并重新解析一次
  if (!idx) {
    var src = { url: mediaURL(it.id), size: it.s, sw: !!swCtl() }; // 走 SW 的分段缓存：moov 所在分段播放器已经下载过，直接命中
    var r = await mp4Index(bufReader(src, sig), it.s);
    idx = { layout: { brand: r.layout.brand, fastStart: r.layout.fastStart, moov: r.layout.moov, mdat: r.layout.mdat }, dur: r.dur, w: r.w, h: r.h, codec: r.codec, fps: r.fps, frag: r.frag, err: r.err || '', kf: r.kf.slice(0, 20000), video: r.video, audio: r.audio, tracks: r.tracks };
    if (!idx.err || idx.frag || idx.video) kfPut(ck, idx); // 即使关键帧索引不可用（例如样本表不完整），轨道 / 编码信息仍然有用
  }
  if (idx.kf && idx.kf.length) swPost({ t: 'kf', k: fileURL(it.id), idx: idx.kf, dur: idx.dur });
  return idx;
}
function videoInfo(it, idx) {
  var p = [extOf(it.n).toUpperCase()], advice = '';
  if (idx.w) p.push(Math.round(idx.w) + '×' + Math.round(idx.h));
  if (idx.video) p.push(trackLabel(idx.video)); else if (idx.codec) p.push(idx.codec);
  if (idx.audio) p.push('音频 ' + (idx.audio.codec || idx.audio.fourcc) + (idx.audio.ch ? ' ' + idx.audio.ch + 'ch' : ''));
  if (idx.fps) p.push(idx.fps + ' fps');
  if (idx.dur) p.push(fmtDur(idx.dur));
  if (idx.kf && idx.kf.length) p.push('关键帧 ' + idx.kf.length); else if (idx.err && !idx.frag) p.push('无关键帧索引（' + idx.err + '）');
  if (idx.frag) p.push('分片 MP4');
  else if (idx.layout && idx.layout.moov && !idx.layout.fastStart) {
    p.push('moov 在文件末尾');
    if (it.s > 50 * 1048576) advice = '建议上传前重排以加快起播（不重新编码）：ffmpeg -i in.mp4 -c copy -movflags +faststart out.mp4';
  }
  return { text: p.join(' · '), advice: advice };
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
  var seq = 0, cleans = [];
  /* 每次切换文件 / 关闭预览都会执行：移除监听器、释放播放器与 blob 地址、取消后台任务 */
  function runCleans() { var c = cleans; cleans = []; c.forEach(function (f) { try { f(); } catch (e) {} }); }
  function on(t, ev, fn, opt) { t.addEventListener(ev, fn, opt); cleans.push(function () { t.removeEventListener(ev, fn, opt); }); }
  function nav(d) { if (list.length < 2) return; show((idx + d + list.length) % list.length); }
  var prev = el('button', { class: 'nav l', 'aria-label': '上一个', onclick: function () { nav(-1); } }, icon('chev'));
  var next = el('button', { class: 'nav r', 'aria-label': '下一个', onclick: function () { nav(1); } }, icon('chev'));
  function onKey(e) { if (MASKS[MASKS.length - 1] !== m) return; if (e.key === 'ArrowLeft') nav(-1); else if (e.key === 'ArrowRight') nav(1); }
  document.addEventListener('keydown', onKey);
  m.onclose = function () { document.removeEventListener('keydown', onKey); runCleans(); body.innerHTML = ''; };
  function show(i) {
    runCleans(); // 先释放上一个文件的播放器 / 监听器 / 后台任务
    idx = i; var it = list[i], my = ++seq, typ = ftype(it.n), key = fileURL(it.id);
    title.textContent = ''; title.appendChild(document.createTextNode(it.n)); title.appendChild(el('small', { text: fmtSize(it.s) + (list.length > 1 ? ' · ' + (i + 1) + ' / ' + list.length : '') }));
    dlBtn.onclick = function () { download(fileURL(it.id, true)); };
    body.innerHTML = '';
    var wrap = el('div', { class: 'pvc' }), spin = el('div', { class: 'pvs' }, el('div', { class: 'spin' }));
    body.appendChild(wrap);
    if (list.length > 1) { body.appendChild(prev); body.appendChild(next); }
    function ready() { if (my !== seq) return; spin.remove(); wrap.classList.add('in'); }
    function fail(msg) { if (my !== seq) return; spin.remove(); wrap.innerHTML = ''; wrap.className = 'pvc info in'; wrap.appendChild(el('p', { text: msg || '无法预览此文件' })); wrap.appendChild(el('button', { class: 'btn pri', style: 'margin-top:12px', onclick: function () { download(fileURL(it.id, true)); } }, icon('download'), '下载文件')); }
    /** 缓存里的缩略图（如果有）作为封面 / 占位；不触发任何下载 */
    function peek(cb) { thumbPeek(it).then(function (pk) { if (!pk) return; if (my !== seq) { URL.revokeObjectURL(pk.url); return; } cleans.push(function () { URL.revokeObjectURL(pk.url); }); cb(pk.url); }).catch(function () {}); }
    var url = fileURL(it.id);
    gpMark('pv:open');
    if (typ === 'img') {
      body.appendChild(spin);
      var im = el('img', { alt: it.n });
      peek(function (u) { if (!im.complete || !im.naturalWidth) { var ph = el('img', { class: 'ph', alt: '', src: u }); wrap.insertBefore(ph, im); im._ph = ph; } }); // 先显示缓存的缩略图，原图加载完成后替换
      im.onload = function () {
        if (im._ph) im._ph.remove();
        ready();
        thumbFromElement(it, im); // 只在预览真正打开时，用已经解码的原图生成 256px 高清缩略图（不额外下载）
      };
      im.onerror = function () { fail('图片加载失败'); };
      im.src = url; wrap.appendChild(im);
      cleans.push(function () { im.onload = im.onerror = null; im.removeAttribute('src'); }); // 快速切换时中断尚未完成的大图下载
    } else if (typ === 'video' && window.GPPlayer && ls('gp_player') !== 'legacy') {
      /* 0.1.4b：自定义播放器（MSE + WebCodecs 混合引擎，不使用原生 controls）。localStorage.gp_player = 'legacy' 可退回 0.1.3b 的原生播放器 */
      wrap.className = 'pvc in gpp-host';
      var gpp = window.GPPlayer.mount(wrap, { url: url, name: it.n, size: it.s, fileId: it.id, downloadUrl: fileURL(it.id, true), autoplay: ls('gp_autoplay') !== '0', onClose: function () { m.close(); } });
      cleans.push(function () { gpp.destroy(); });
      peek(function (u) { gpp.setPoster(u); });
      ready();
    } else if (typ === 'video') {
      /* 播放会话：sid 唯一；所有事件都经过 dispatch → psReduce，不属于当前会话的事件被忽略。
       * 普通 seek 只改 currentTime，不会重设 src / 不会 load()；只有“确实需要恢复媒体管线”时才受控重建（最多 2 次，保留目标时间）。 */
      var sid = uid(), ps = psNew(sid), tracker = seekTracker(), autoplay = ls('gp_autoplay') !== '0';
      var vd = el('video', { controls: true, playsinline: true, preload: autoplay ? 'auto' : 'metadata' });
      cleans.push(rememberVolume(vd));
      var t0 = performance.now(), seekAt = 0, played = 0, firstFrame = false, stateSince = performance.now(), lastLvl = '', pend = null, info = null, verdict = null, picChk = 0;
      var md = GPM.media; md.init = md.init || []; md.first = md.first || []; md.play = md.play || []; md.seek = md.seek || []; md.waits = md.waits || 0; md.errs = md.errs || []; md.playRes = md.playRes || []; md.recovers = md.recovers || 0; md.sessions = md.sessions || [];
      var mt = { sid: sid, name: it.n, ctl: !!swCtl(), t0: Date.now(), ev: {}, playCalls: 0, playRes: '', waits: 0, state: 'idle' };
      md.sessions.push(mt); if (md.sessions.length > 8) md.sessions.shift();
      var mark = function (n) { if (mt.ev[n] === undefined) mt.ev[n] = Math.round(performance.now() - t0); };
      /* 覆盖层：加载 / 缓冲 / 跳转显示转圈 + 文字；自动播放被拒显示“点击播放”；错误 / 不支持显示原因与操作。播放中不遮挡画面。 */
      var ovSpin = el('div', { class: 'spin' }), ovMsg = el('div', { class: 'pvom' }), ovAct = el('div', { class: 'pvoa' });
      var ov = el('div', { class: 'pvo' }, ovSpin, ovMsg, ovAct);
      var hold = true; TH.hold = (TH.hold | 0) + 1; // 预览打开期间暂停启动新的缩略图任务，别和播放器抢连接
      function relHold() { if (hold) { hold = false; TH.hold--; thumbPump(); } }
      cleans.push(relHold); var holdTm = setTimeout(relHold, 10000); cleans.push(function () { clearTimeout(holdTm); });
      function dlBtn2() { return el('button', { class: 'btn', onclick: function () { download(fileURL(it.id, true)); } }, icon('download'), '下载原文件'); }
      function paint() {
        var s = ps, spin = !!PS_SPIN[s.state], blk = s.state === 'error' || (s.state === 'unsupported' && !s.audioOnly);
        var tail = !!(info && info.layout && info.layout.moov && !info.layout.fastStart);
        var msg = psLabel(s, tail), show = spin || blk || s.state === 'unsupported' || (s.state === 'ready' && s.needClick);
        mt.state = s.state;
        ov.classList.toggle('on', show); ov.classList.toggle('blk', blk);
        ovSpin.style.display = spin ? '' : 'none';
        ovMsg.textContent = show ? msg : '';
        ovAct.innerHTML = '';
        if (s.state === 'ready' && s.needClick) ovAct.appendChild(el('button', { class: 'pvbig', 'aria-label': '点击播放', title: '点击播放', onclick: function () { playNow(); } }, icon('play')));
        if (s.state === 'error') { ovAct.appendChild(el('button', { class: 'btn pri', onclick: function () { dispatch({ t: 'retry' }); } }, '重试')); ovAct.appendChild(dlBtn2()); }
        if (s.state === 'unsupported') {
          if (s.audioOnly) ovAct.appendChild(el('button', { class: 'btn', onclick: function () { ov.classList.remove('on'); if (vd.paused) playNow(); } }, '仅播放音频'));
          ovAct.appendChild(dlBtn2());
        }
      }
      function dispatch(ev) {
        if (my !== seq) return; // 预览已切换 / 关闭：整个会话作废
        ev.sid = sid;
        var prev = ps.state;
        ps = psReduce(ps, ev);
        if (ps.state !== prev) { stateSince = performance.now(); lastLvl = ''; }
        paint();
        if (ps.fx === 'recover') recover();
      }
      /** 受控重建媒体管线：同一个 <video> 元素，同一个会话；保留目标时间（连续拖动时是最后一次拖动的位置）；第 2 次起改用不经 SW 的直连地址 */
      function recover() {
        var t = resumeTime(tracker, vd.currentTime), resume = ps.want || !vd.paused;
        md.recovers++; mt.recovers = (mt.recovers || 0) + 1;
        pend = { t: t, resume: resume };
        try { vd.pause(); } catch (e) {}
        vd.src = ps.recoveries >= 2 ? fileURL(it.id) : mediaURL(it.id, sid);
        vd.load();
      }
      /** 立即进入播放流程：在用户手势有效期内同步调用 play()；Promise 的两种结局都被处理 */
      function playNow() {
        dispatch({ t: 'play-requested' });
        mt.playCalls++;
        var tp = performance.now(), p;
        try { p = vd.play(); } catch (e) { mt.playRes = (e && e.name) || 'Error'; dispatch({ t: 'play-rejected', name: mt.playRes }); return; }
        if (p && p.then) p.then(function () { mt.playRes = 'ok'; md.playRes.push('ok'); mark('play-ok'); }, function (e) {
          var n = (e && e.name) || 'Error'; mt.playRes = n; md.playRes.push(n); // NotAllowedError（自动播放被拒）与 AbortError / NotSupportedError（加载 / 编码问题）分开处理
          dispatch({ t: 'play-rejected', name: n });
        });
      }
      function noPicture() {
        if (ps.state === 'unsupported' || my !== seq) return;
        if (info && info.err === '没有视频轨') return; // 本来就是纯音频
        var v = info && info.video;
        dispatch({ t: 'unsupported-video', msg: v ? unsupportedHelp(v) : '此视频的画面轨道无法被当前浏览器解码，只能听到声音（常见于 HEVC / H.265）。可下载原文件，用支持的播放器观看。Gitpan 不会也无法在服务端转码。', audioOk: true });
      }
      var wd = setInterval(function () { // 看门狗：加载 / 缓冲 / 跳转停留过久 → 先提示“比平时慢”，再转为带重试按钮的错误，不会无限转圈
        var lvl = psStallLevel(ps.state, performance.now() - stateSince);
        if (lvl && lvl !== lastLvl) { lastLvl = lvl; dispatch({ t: 'stall', level: lvl, msg: ps.state === 'loading-metadata' ? '读取视频信息超时：文件可能很大或元数据在文件末尾，网络较慢。可以重试，或下载原文件。' : '长时间没有收到视频数据，请检查网络后重试。' }); if (lvl === 'hard') { try { vd.pause(); } catch (e) {} } }
      }, 500);
      cleans.push(function () { clearInterval(wd); });
      on(vd, 'loadstart', function () { mark('loadstart'); });
      on(vd, 'loadedmetadata', function () {
        mark('loadedmetadata'); md.init.push(Math.round(performance.now() - t0));
        if (pend) { var pp = pend; pend = null; try { if (pp.t > 0) vd.currentTime = pp.t; } catch (e) {} if (pp.resume) playNow(); }
        dispatch({ t: 'metadata' });
      });
      on(vd, 'loadeddata', function () {
        mark('loadeddata'); relHold();
        if (!firstFrame) { firstFrame = true; md.first.push(Math.round(performance.now() - t0)); }
        dispatch({ t: 'loadeddata' });
      });
      on(vd, 'canplay', function () { mark('canplay'); dispatch({ t: 'canplay', playingNow: !vd.paused && vd.readyState >= 3 }); if (seekAt && vd.readyState >= 3 && vd.paused) { md.seek.push(Math.round(performance.now() - seekAt)); seekAt = 0; } });
      on(vd, 'play', function () { if (!played) played = performance.now(); });
      on(vd, 'playing', function () {
        mark('playing');
        if (played > 0) { md.play.push(Math.round(performance.now() - played)); played = -1; }
        if (seekAt) { md.seek.push(Math.round(performance.now() - seekAt)); seekAt = 0; }
        dispatch({ t: 'playing' });
        if (!picChk) picChk = setTimeout(function () { if (my === seq && noPictureAfterPlay(vd)) noPicture(); }, 1200); // 有声音但没有画面：视频轨没有被解码（HEVC 等）
      });
      on(vd, 'waiting', function () { md.waits++; mt.waits++; dispatch({ t: 'waiting' }); });
      on(vd, 'pause', function () { dispatch({ t: 'pause' }); });
      on(vd, 'ended', function () { dispatch({ t: 'ended' }); });
      on(vd, 'seeking', function () {
        seekAt = performance.now();
        var g = tracker.start(vd.currentTime);
        dispatch({ t: 'seeking', time: vd.currentTime });
        swPost({ t: 'seek', k: key, time: vd.currentTime, sid: sid, gen: g }); // 提前告诉 SW：放弃旧位置的预读，必要时预取目标关键帧；带代数，过期提示会被忽略
      });
      on(vd, 'seeked', function () { var g = tracker.gen; dispatch({ t: 'seeked', gen: g, playingNow: !vd.paused && vd.readyState >= 3 }); tracker.done(g); });
      on(vd, 'error', function () {
        if (my !== seq) return;
        var e = vd.error, code = e ? e.code : 0;
        md.errs.push(code + ':' + String((e && e.message) || '').slice(0, 60)); mt.err = code;
        dispatch({ t: 'error', code: code, codecBad: !!(verdict && verdict.state === 'unsupported'), msg: verdict && verdict.state === 'unsupported' ? verdict.detail : '' });
        if (!analyzing) analyze(); // 不支持的编码常常在 loadedmetadata 之前就报错：马上解析 moov，把“无法播放”换成具体的编码说明（HEVC / 10-bit / HDR …）
      });
      peek(function (u) { if (!vd.currentTime && vd.readyState < 2) vd.poster = u; });
      dispatch({ t: 'open', autoplay: autoplay });
      vd.src = mediaURL(it.id, sid); wrap.appendChild(vd); wrap.appendChild(ov); requestAnimationFrame(ready);
      cleans.push(function () { clearTimeout(picChk); releaseMedia(vd, key, sid); });
      if (autoplay) playNow(); // 点击预览 → 立即进入播放流程（此时用户手势仍然有效）
      // 容器分析（布局 / 编码 / 关键帧索引）与编码兼容性评估：元数据就绪后进行一次，结果缓存
      var aac = new AbortController(), chip = null, frames = null, analyzing = false;
      cleans.push(function () { aac.abort(); });
      function analyze() { // 只做一次：元数据就绪后（空闲时），或者 <video> 在元数据之前就出错时（立刻，用来给出具体的编码说明）
        if (analyzing) return; analyzing = true;
        var go = function () {
          if (my !== seq || aac.signal.aborted) return;
          analyzeVideo(it, aac.signal).then(function (r) {
            if (!r || my !== seq) return;
            info = r; paint();
            var inf = videoInfo(it, r);
            chip = el('div', { class: 'pvi' }, el('span', { text: inf.text }), inf.advice ? el('small', { text: inf.advice }) : null);
            body.appendChild(chip);
            if (r.video) {
              var mc = navigator.mediaCapabilities;
              assessVideo(r.video, { canPlayType: function (t) { return vd.canPlayType(t); }, decodingInfo: mc && mc.decodingInfo ? function (c) { return mc.decodingInfo(c); } : null }, r.fps).then(function (v) {
                if (my !== seq) return;
                verdict = v; mt.verdict = v.state + '/' + v.how;
                if (v.state === 'unsupported') {
                  if (chip) chip.appendChild(el('small', { text: '当前浏览器无法解码此视频轨' }));
                  dispatch({ t: 'unsupported-video', msg: v.detail, audioOk: !!r.audio });
                } else if (v.state === 'maybe' && chip) chip.appendChild(el('small', { text: '浏览器对此编码的支持不确定' }));
              }).catch(function () {});
            }
          }).catch(function () {});
        };
        go();
      }
      on(vd, 'loadedmetadata', function () { if (window.requestIdleCallback) requestIdleCallback(analyze, { timeout: 1500 }); else setTimeout(analyze, 400); }, { once: true });
      // 预览帧（10% / 50% / 90%）：只在用户点击后才生成
      var fbox = el('div', { class: 'pvf' });
      var fbtn = el('button', { class: 'btn', text: '预览帧', title: '生成 10% / 50% / 90% 位置的帧，点击可跳转' });
      fbtn.onclick = function () {
        fbtn.disabled = true; fbtn.textContent = '生成中…';
        frames = videoFrames(it, function (k, frac, blob) {
          var u = URL.createObjectURL(blob); cleans.push(function () { URL.revokeObjectURL(u); });
          fbox.appendChild(el('img', { src: u, alt: Math.round(frac * 100) + '%', title: '跳转到 ' + Math.round(frac * 100) + '%', onclick: function () { if (isFinite(vd.duration)) vd.currentTime = vd.duration * frac; } }));
          fbtn.remove();
        });
        cleans.push(function () { if (frames) frames(); });
      };
      fbox.appendChild(fbtn); body.appendChild(fbox);
    } else if (typ === 'audio') {
      wrap.className = 'pvc info';
      var cov = el('span', { class: 'fi t-audio' }, icon('music'));
      wrap.appendChild(cov); wrap.appendChild(el('p', { text: it.n }));
      peek(function (u) { cov.innerHTML = ''; cov.classList.add('th'); cov.appendChild(el('img', { src: u, alt: '' })); }); // 缓存里有内嵌封面就显示
      var ad = el('audio', { controls: true, preload: 'metadata', style: 'width:min(420px,86%);margin-top:14px' });
      cleans.push(rememberVolume(ad));
      var asid = uid(), arec = 0, atrk = seekTracker(), apend = null;
      on(ad, 'loadedmetadata', function () { if (apend) { var q = apend; apend = null; try { if (q.t > 0) ad.currentTime = q.t; } catch (e) {} if (q.resume) { var pr = ad.play(); if (pr && pr.catch) pr.catch(function () {}); } } });
      on(ad, 'error', function () {
        if (my !== seq) return;
        var c = ad.error && ad.error.code;
        if (c === 1) return; // 用户中止
        GPM.media.errs = GPM.media.errs || []; GPM.media.errs.push('audio ' + c);
        if (c !== 4 && arec < 2) { // 受控恢复（最多 2 次，保留目标时间；第 2 次改用不经 SW 的直连地址），不再无条件重置播放器
          arec++; apend = { t: resumeTime(atrk, ad.currentTime), resume: !ad.paused };
          try { ad.pause(); } catch (e) {}
          ad.src = arec >= 2 ? url : mediaURL(it.id, asid); ad.load();
        } else fail(c === 4 ? '浏览器无法播放此音频格式，请下载后收听' : '音频加载失败（网络问题），请稍后重试或下载后收听');
      });
      on(ad, 'seeking', function () { var g = atrk.start(ad.currentTime); swPost({ t: 'seek', k: key, time: ad.currentTime, sid: asid, gen: g }); });
      on(ad, 'seeked', function () { atrk.done(atrk.gen); });
      ad.src = mediaURL(it.id, asid); wrap.appendChild(ad); requestAnimationFrame(ready);
      cleans.push(function () { releaseMedia(ad, key, asid); });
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
/** 设置页“性能诊断”：汇总本机缩略图 / 播放器 / Service Worker / Worker 的统计（只有实际发生过的操作才有数据） */
/** 浏览器层：/api/file 请求里有多少经过了 Service Worker（workerStart > 0）——用来回答“Worker 读了很多、SW 却是 0”是口径不同还是绕过了 SW */
function resStats() {
  var o = { n: 0, sw: 0, bytes: 0 };
  try { performance.getEntriesByType('resource').forEach(function (e) { if (e.name.indexOf('/api/file') < 0 && e.name.indexOf('/api/s/file') < 0) return; o.n++; if (e.workerStart > 0) o.sw++; o.bytes += e.encodedBodySize || 0; }); } catch (e) {}
  return o;
}
async function gpDiag() {
  var G = GPM.thumb, M = GPM.media, L = [];
  var avg = function (a) { return a && a.length ? Math.round(a.reduce(function (x, y) { return x + y; }, 0) / a.length) : null; };
  var us = await tUsage(), sw = await swStats(), ws = null;
  try { var r = await fetch('/api/media-stats', { credentials: 'same-origin' }); if (r.ok) ws = await r.json(); } catch (e) {}
  L.push('【设备】内存 ' + (DEV.mem || '未知') + 'GB · CPU ' + DEV.cores + ' 核 · ' + (DEV.mobile ? '手机' : '电脑') + ' · 缩略图并发 ' + TH.max + '/' + (TH.base || thumbBaseConc()) + ' · 媒体参数 ' + JSON.stringify(mediaProfile()));
  L.push('【缩略图】生成 ' + G.jobs + ' 张，平均 ' + (G.jobs ? Math.round(G.genMs / G.jobs) : '-') + ' ms；解码平均 ' + (G.decodeN ? Math.round(G.decodeMs / G.decodeN) : '-') + ' ms；缓存命中 ' + G.hit + ' · 32px 预览命中 ' + G.tinyHit + ' · 未命中 ' + G.miss + ' · 无缩略图 ' + G.perm + ' · 失败 ' + G.fail + '；下载 ' + (G.netBytes / 1048576).toFixed(1) + ' MB');
  Object.keys(G.byKind).forEach(function (k) { L.push('    ' + k + '：' + G.byKind[k].n + ' 张，平均 ' + Math.round(G.byKind[k].ms / G.byKind[k].n) + ' ms'); });
  L.push('【缩略图缓存】' + us.count + ' 条 · ' + (us.bytes / 1048576).toFixed(1) + ' / ' + (THUMB_CAP / 1048576) + ' MB');
  var rs = resStats(), kb = function (n) { return (n / 1048576).toFixed(1) + ' MB'; };
  L.push('【播放器】初始化(元数据) ' + (avg(M.init) == null ? '-' : avg(M.init) + ' ms') + ' · 首帧 ' + (avg(M.first) == null ? '-' : avg(M.first) + ' ms') + ' · 点击播放→开始 ' + (avg(M.play) == null ? '-' : avg(M.play) + ' ms') + ' · 拖动→恢复 ' + (avg(M.seek) == null ? '-' : avg(M.seek) + ' ms（' + M.seek.length + ' 次）') +
    ' · 等待(waiting) ' + (M.waits || 0) + ' 次 · 受控恢复 ' + (M.recovers || 0) + ' 次 · play() 结果 ' + ((M.playRes || []).slice(-5).join(',') || '-') + ' · 媒体错误 ' + ((M.errs || []).slice(-5).join(',') || '无') + ' · 本页由 SW 控制：' + (swCtl() ? '是' : '否'));
  (M.sessions || []).slice(-3).forEach(function (m) {
    L.push('    会话 ' + m.sid.slice(0, 6) + ' ' + m.name + ' · 状态 ' + m.state + ' · 事件(ms) ' + Object.keys(m.ev).map(function (k) { return k + ':' + m.ev[k]; }).join(' ') + ' · play()×' + m.playCalls + '=' + (m.playRes || '-') + (m.verdict ? ' · 编码判定 ' + m.verdict : ''));
  });
  L.push('【页面请求】/api/file 资源 ' + rs.n + ' 个（经 Service Worker ' + rs.sw + ' 个 · 未经 SW ' + (rs.n - rs.sw) + ' 个）· 页面收到 ' + kb(rs.bytes) + '（缩略图的 <video> 直链读取属于“未经 SW”）');
  if (sw) {
    var swSt = sw.st, fbk = Object.keys(sw.fb || {}).map(function (k) { return k + '×' + sw.fb[k]; }).join(' '), byk = Object.keys(sw.byp || {}).map(function (k) { return k + '×' + sw.byp[k]; }).join(' ');
    L.push('【Service Worker v' + (sw.v || 2) + '】已运行 ' + Math.round((sw.up || 0) / 1000) + ' 秒（浏览器回收 SW 后计数会清零）· 播放器请求 ' + swSt.req + ' · 分段下载 ' + swSt.seg + ' 个（' + kb(swSt.segBytes) + '）· 内存命中率 ' + (sw.hitRate * 100).toFixed(0) + '% · 预读命中 ' + (swSt.pfHit || 0) + '/' + swSt.prefetch + ' · 放弃的预读 ' + swSt.aborted + '（被抢占 ' + (swSt.preempted || 0) + '）· 拖动 ' + swSt.seeks + '（提示 ' + swSt.hint + '，过期 ' + (swSt.hintStale || 0) + '）· 淘汰 ' + swSt.evict + ' · 缓存 ' + kb(sw.bytes) + '/' + (sw.cap / 1048576) + ' MB');
    L.push('    并发 ' + sw.conc + '（运行 ' + sw.running + '，其中预读 ' + (sw.lowRunning || 0) + '，排队 ' + sw.queued + '）· 分段均速 ' + sw.kbps + ' KB/s · 首字节 ' + sw.ttfbMs + ' ms · 重试 ' + swSt.retry + ' · 网络层错误(含 HTTP2 协议错误) ' + (swSt.netErrors || 0) + ' · 失败 ' + swSt.errors + ' · 浏览器取消 ' + (swSt.cancelReq || 0) + ' · 兜底直连 ' + (swSt.fallback || 0) + (fbk ? '（' + fbk + '）' : '') + ' · 未拦截 ' + (swSt.bypass || 0) + (byk ? '（' + byk + '）' : '') + ' · Worker 命中 ' + swSt.workerHit + '/' + (swSt.workerHit + swSt.workerMiss));
    (sw.active || []).slice(0, 4).forEach(function (a) { L.push('    活动任务 文件 ' + a.f + ' 段 ' + a.i + ' ' + a.s + ' 优先级 ' + a.p + ' 等待者 ' + a.r); });
  } else L.push('【Service Worker】未接管本页面（刷新一次后生效）· 此时播放器请求不经过 SW 分段缓存，分段下载为 0 属于预期');
  if (ws) {
    var b = ws.bytes || { upstreamReceivedBytes: ws.upBytes, usefulBytes: 0, discardedBytes: 0, downstreamBytes: 0 };
    var rsn = Object.keys(ws.reasons || {}).map(function (k) { return k + '×' + ws.reasons[k]; }).join(' ');
    L.push('【Worker 实例 v' + (ws.version || '?') + '】GitHub API 请求 ' + ws.api + '（读分片 ' + ws.up + '，重试 ' + (ws.upRetry || 0) + '，错误 ' + (ws.upErr || 0) + '）· 上游接收 ' + kb(b.upstreamReceivedBytes) + '（有用 ' + kb(b.usefulBytes) + ' · 丢弃 ' + kb(b.discardedBytes) + '）· 下发给浏览器 ' + kb(b.downstreamBytes) + ' · 上游 Range 成功 ' + ws.upRange + ' 次 / 回退整片 ' + ws.upFull + ' 次' + (rsn ? '（原因：' + rsn + '）' : '') + ' · raw 通道请求 ' + (ws.upRaw || 0));
    L.push('    块缓存命中率 ' + (ws.l1HitRate * 100).toFixed(0) + '% · 合并请求 ' + ws.l1Join + ' · 取消 ' + ws.aborted + ' · 缓存 ' + kb(ws.l1Bytes) + '/' + (ws.l1Max / 1048576) + ' MB · Cache API ' + (ws.l2Enabled ? '可用（命中 ' + ws.l2Hit + '）' : '不可用（workers.dev 域名下为正常现象）') + ' · 文件请求 ' + (ws.reqTotal || 0) + '（缓存路径 ' + ws.reqCached + ' / 流式 ' + ws.reqStream + ' / 开放 Range 截断 ' + (ws.reqClamped || 0) + '）· 响应头前失败 ' + (ws.preflightFail || 0) + ' · 响应头后失败(流中断) ' + (ws.streamFail || 0) + ' · 客户端取消 ' + (ws.streamCancel || 0) + ' · 旧索引补全 ' + (ws.legacyProbe || 0) + '（仅统计当前 Worker 实例，不同实例各自计数）');
    var wtr = (ws.traces || []).slice(-4);
    wtr.forEach(function (t) { L.push('    Worker 请求 ' + t.rid + ' ' + t.rg + ' → ' + t.st + ' ' + t.ms + 'ms ' + (t.cache || '') + (t.fb ? ' 回退:' + t.fb : '') + (t.err ? ' 错误:' + t.err : '') + ' 接收/有用/丢弃/下发 ' + t.recv + '/' + t.useful + '/' + t.discarded + '/' + t.down); });
  }
  if (sw && sw.traces && sw.traces.length) sw.traces.slice(-3).forEach(function (t) { L.push('    SW 分段 ' + t.rid + ' ' + t.rg + ' → ' + t.st + ' ' + t.ms + 'ms ' + (t.cache || '') + (t.err ? ' 错误:' + t.err : '')); });
  if (PG.reqs.length) PG.reqs.slice(-3).forEach(function (t) { L.push('    页面读取 ' + t.rid + ' ' + t.rg + ' → ' + t.st + ' ' + t.ms + 'ms' + (t.err ? ' 错误:' + t.err : '')); });
  L.push('（requestId：页面 pg*、SW sw*、Worker 日志里的 rid 相同；在 Cloudflare 日志里搜索它即可关联同一次请求。日志不含 Token / Cookie。）');
  return L.join('\n');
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
  var cacheRow = row('缩略图缓存', '缩略图保存在本设备浏览器中（上限 ' + (THUMB_CAP / 1048576) + ' MB，按最近使用淘汰）；清除后会在需要时重新生成', cacheBtn, '缩略图 缓存 清除 清理');
  tUsage().then(function (u) { var sm = cacheRow.querySelector('small'); if (sm) sm.textContent = '已使用 ' + (u.bytes / 1048576).toFixed(1) + ' MB / ' + (THUMB_CAP / 1048576) + ' MB（' + u.count + ' 项，按最近使用淘汰）；清除后会在需要时重新生成'; });
  var diagBtn = el('button', { class: 'btn', onclick: async function () {
    var pre = el('pre', { style: 'white-space:pre-wrap;word-break:break-all;font:12px/1.7 ui-monospace,Menlo,Consolas,monospace;max-height:55vh;overflow:auto;margin:0', text: '统计中…' });
    var p = dialog({ title: '性能诊断', body: pre, ok: '关闭', single: true, wide: true });
    pre.textContent = await gpDiag().catch(function (e) { return '读取失败：' + e.message; });
    await p;
  } }, '查看');
  var diagRow = row('性能诊断', '缩略图耗时与命中率、播放器首帧 / 拖动耗时、媒体缓存命中率、Worker 上游读取量（仅统计本次访问）', diagBtn, '性能 诊断 统计 命中率 缓存 内存 耗时');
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
      cacheRow, diagRow),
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
