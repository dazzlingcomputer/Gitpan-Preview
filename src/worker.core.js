/*!
 * Gitpan 0.1.6(b1)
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
const VERSION = '0.1.6(b1)';
const CHUNK = 20 * 1024 * 1024; // 分片大小：20MB
const ROOT = 'root';
const GH = 'https://api.github.com';
const P_INDEX = '.gitpan/index.json'; // 文件索引（不在文件列表中显示）
const P_CONFIG = '.gitpan/config.json'; // 站点配置（不在文件列表中显示）
const P_SHARES = '.gitpan/shares.json'; // 分享记录（不在文件列表中显示）
const P_LOGO = '.gitpan/logo.bin'; // 站点 Logo
// 0.1.6：.gitpan/thumbs.json + .gitpan/thumbs/**（云端缩略图，见 src/server/thumbs-cloud.js）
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
  upMs: 0, upReqN: 0, upWin: [], // 0.1.6：上游读取耗时与速率（只统计成功读完的上游 Range 请求）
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
      const tUp = Date.now();
      const up = await openUpstream(env, branch, e.id, ci, rs, re, clen, run.ac.signal, rq);
      const ttfbUp = Date.now() - tUp;
      let upB = 0;
      // 上游忽略了 Range：已经在读整片，顺带缓存目标之后一小段（有上限），让顺序播放的下一个请求不必再从分片起点读起
      let reEff = re;
      if (!up.range) reEff = Math.min(clen - 1, Math.floor((re + MEDIA.FALLBACK_AHEAD) / BLK) * BLK + BLK - 1, re + Math.floor(l1Max / 4));
      const baseKey = e.id + ':' + ci + ':';
      let q = next, cur = null, fill = 0, curJ = Math.floor(rs / BLK);
      await drain(up.res, up.skip, reEff - rs + 1, (v) => {
        upB += v.length;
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
      { // 真实上游下载耗时 / 吞吐（含首字节时间）；只在完整读完后记录
        const dt = Math.max(1, Date.now() - tUp);
        mstat.upMs += dt; mstat.upReqN++;
        mstat.upWin.push([Date.now(), upB, dt, ttfbUp]);
        if (mstat.upWin.length > 120) mstat.upWin.shift();
        if (rq) { rq.upN = (rq.upN || 0) + 1; rq.upMs = (rq.upMs || 0) + dt; rq.upB = (rq.upB || 0) + upB; rq.upT = Math.max(rq.upT || 0, ttfbUp); }
      }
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
    upstreamSpeed: (() => { // 最近 30 秒内单个上游请求的平均吞吐（字节/秒）；没有样本时为 null
      const now = Date.now(), w = mstat.upWin.filter((x) => now - x[0] < 30000);
      const b = w.reduce((a, x) => a + x[1], 0), ms = w.reduce((a, x) => a + x[2], 0);
      let peak = 0; for (const x of mstat.upWin) peak = Math.max(peak, x[1] / x[2] * 1000);
      return { samples: w.length, avgBps: ms ? Math.round(b / ms * 1000) : null, peakBps: Math.round(peak) || null, totalMs: mstat.upMs, reqs: mstat.upReqN, ttfbMs: w.length ? Math.round(w.reduce((a, x) => a + x[3], 0) / w.length) : null };
    })(),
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
    await thumbsPurgeTx(R.env, tx, files, false); // 0.1.6：云端缩略图随文件一起清理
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
    if (status === 206 && len <= MEDIA.MAX_RANGE) {
      // 小范围：块缓存（命中不访问 GitHub；缺失的块合并成一次上游 Range 请求）。全部块就绪后才发响应头。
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
      if (rq.upN) h['X-Gp-Up'] = 'n=' + rq.upN + ';b=' + rq.upB + ';ms=' + rq.upMs + ';ttfb=' + rq.upT; // 上游（Worker→GitHub）真实耗时，缓存命中时没有此头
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
        id: s.id, type: s.type === 'direct' ? 'direct' : 'normal', path: s.type === 'direct' ? directPath(s) : undefined, title: s.title, code: s.code || '', created: s.created, exp: s.exp || 0,
        size: s.type === 'direct' && alive[0] ? alive[0].s : undefined,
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
  if (!s || s.type === 'direct') throw new HttpError(404, '分享不存在或已被取消'); // 直链只能通过 /d/ 访问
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
    thumbMode: ['cloud', 'local', 'both'].includes(cfg.thumbMode) ? cfg.thumbMode : 'both', // 0.1.6：旧配置缺少该字段时默认“云盘 + 本地”
    cfgVer: 2,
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
  if ('thumbMode' in b && !['cloud', 'local', 'both'].includes(b.thumbMode)) throw new HttpError(400, '缩略图保存位置无效');
  const out = await mutate(R.env, '更新站点设置', async (tx) => {
    const cfg = await getConfig(R.env, tx.head);
    const cur = siteCfg(cfg);
    cfg.title = 'title' in b ? text(b.title) : cur.title;
    cfg.name = 'name' in b ? text(b.name) : cur.name; // 首次保存时固定下来，之后与网站标题互不影响
    if ('thumbs' in b) cfg.thumbs = !!b.thumbs;
    if ('split' in b) cfg.split = Number(b.split);
    if ('thumbMode' in b) cfg.thumbMode = b.thumbMode;
    if (b.reset === 'site') { delete cfg.thumbs; delete cfg.split; delete cfg.thumbMode; } // 恢复默认：只重置偏好类字段，不动标题 / 名称 / 图标以外的数据
    cfg.cfgVer = 2; // 可重复执行的迁移：缺失字段只在读取时补默认值，这里仅标记版本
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
/*@@SERVER_MODULES@@*/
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
  'POST share/direct': apiDirectCreate,
  'POST share/update': apiShareUpdate,
  'GET thumbs/manifest': apiThumbManifest,
  'GET thumb': apiThumbGet,
  'PUT thumbs/batch': apiThumbBatch,
  'POST thumbs/delete': apiThumbDelete,
  'POST logo/fetch': apiLogoFetch,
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
    if (url.pathname.startsWith('/d/')) {
      if (missingEnv(env).length) return plain(500, '服务尚未配置');
      try { return await directDownload(request, env, ctx, url); } catch (err) { return plain(err instanceof HttpError ? err.status : 502, err instanceof HttpError ? err.message : '读取失败，请稍后重试', err.headers); }
    }
    const asset = ASSETS[url.pathname];
    if (asset) {
      return new Response(asset, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' } });
    }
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
const PLAYER_JS = /*@@PLAYER_JS@@*/"";
const LEGACY_PLAYER_JS = /*@@LEGACY_PLAYER_JS@@*/"";
const QR_JS = /*@@QR_JS@@*/"";
const AUDIO_WORKLET_JS = /*@@AUDIO_WORKLET_JS@@*/"";
const ASSETS = { '/gp-player-legacy.js': LEGACY_PLAYER_JS, '/gp-qr.js': QR_JS, '/gp-audio-worklet.js': AUDIO_WORKLET_JS };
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
var SWV = 4;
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
var net = { kbps: 0, fails: 0, ok: 0 };
/* 0.1.6 网络统计：rx = Worker→浏览器（含 Worker 缓存命中，仍然经过用户网络）；up = Worker→GitHub（来自 X-Gp-Up，缓存命中没有）；cache = 直接从 SW 内存缓存读出（不是网络流量） */
var nw = { rx: [], up: [], cache: [], rxB: 0, upB: 0, upMs: 0, cacheB: 0, peakRx: 0 };
function nwPush(a, x) { a.push(x); if (a.length > 300) a.shift(); }
function nwSample(b, ms, xup, xc) {
  var t = Date.now(); nw.rxB += b; nwPush(nw.rx, [t, b, ms]);
  var r = b / Math.max(1, ms) * 1000; if (r > nw.peakRx && b >= 256 * 1024) nw.peakRx = r;
  var m = xc !== 'hit' && xup && /b=(\d+);ms=(\d+)/.exec(xup);
  if (m) { nw.upB += +m[1]; nw.upMs += +m[2]; nwPush(nw.up, [t, +m[1], +m[2]]); }
}
function nwRate(a, win) { var now = Date.now(), b = 0, ms = 0; for (var i = a.length - 1; i >= 0 && now - a[i][0] < win; i--) { b += a[i][1]; ms += a[i][2]; } return { b: b, ms: ms, n: 0 }; }
function nwSnap() {
  var now = Date.now(), o = { rxB: nw.rxB, upB: nw.upB, cacheB: nw.cacheB, peakRx: Math.round(nw.peakRx) };
  function span(a, win) { var b = 0, first = now, n = 0; for (var i = a.length - 1; i >= 0 && now - a[i][0] < win; i--) { b += a[i][1]; first = Math.min(first, a[i][0] - (a[i][2] || 0)); n++; } return { b: b, n: n, s: Math.max(0.5, (now - first) / 1000) }; }
  var r2 = span(nw.rx, 2500), r10 = span(nw.rx, 10000), c2 = span(nw.cache, 2500);
  o.rxNow = r2.n ? Math.round(r2.b / r2.s) : null; o.rxAvg = r10.n ? Math.round(r10.b / r10.s) : null;
  var u = nwRate(nw.up, 15000); o.upAvg = u.ms ? Math.round(u.b / u.ms * 1000) : null; o.cacheNow = c2.n ? Math.round(c2.b / c2.s) : null;
  o.rxN = nw.rx.length; return o;
} // kbps：单个分段下载速度的滑动平均（KB/s）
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
    kbps: Math.round(net.kbps), conc: effConc(), net: nwSnap(), hitRate: st.hit + st.miss ? st.hit / (st.hit + st.miss) : 0,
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
    if (e.state === 'done') { st.hit++; if (hold && e.wasPf) { st.pfHit++; e.wasPf = false; } if (hold) { nw.cacheB += e.size; nwPush(nw.cache, [Date.now(), e.size, 1]); } }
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
      nwSample(buf.length, ms, r.headers.get('X-Gp-Up'), xc);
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
<div id="version">版本0.1.6(b1)</div>
<script src="/gp-qr.js"></script>
<script src="/gp-player.js"></script>
<script>
(function () {
'use strict';
/* ================= 基础工具 ================= */
var CHUNK = 20 * 1024 * 1024;
var VER = '0.1.6(b1)';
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
function cprow(text) {
  var i = el('input', { class: 'inp', readonly: true });
  i.value = text;
  i.addEventListener('focus', function () { i.select(); });
  return el('div', { class: 'cprow' }, i, el('button', { class: 'btn pri', type: 'button', onclick: function () { copyText(text); } }, icon('copy'), '复制'));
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
      if (x.status === 403 || x.status === 429) er.limit = true; // GitHub 限流：全局上传并发会自动降低
      rej(er);
    };
    x.onerror = function () { rej(new Error('网络错误')); };
    x.onabort = function () { rej(new Error('已取消')); };
    x.send(blob);
  });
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
  if (!localOn()) return null; // 仅云盘模式：本地不持久保存也不读取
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
  if (U.running) max = 1; // 上传优先：有文件正在上传时缩略图只保留 1 个任务
  var cfgc = parseInt(ls('gp_thumbconc') || '', 10); if (cfgc >= 1 && cfgc <= 6) max = Math.min(max, cfgc);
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
    if (U.running && (j.local || j.kind === 'video' || !j.fis.some(function (f) { return f._near; }))) continue; // 上传期间：只处理可视区域附近的图片 / 音频；视频、远距离、本地补生成全部推迟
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
    if (localOn()) tPut({ k: tk(j.it, 'm'), id: j.it.id, lvl: 'm', b: null, n: 1, exp: now + 14 * 864e5, z: 0, a: now, c: now });
    THUMB_FAIL[j.it.id] = 1;
    thumbSet(j.it.id, null);
  } else if (!j.cancelled) {
    G.fail++; THUMB_FAIL[j.it.id] = 1; thumbPenalty(err); // 网络 / 超时等临时错误：本次访问不再重试，也不写缓存
  }
  thumbPump();
}
function thumbStore(it, res) {
  var now = Date.now();
  if (localOn()) { // 3) 按“缩略图保存位置”分别保存：本地失败不影响云端，云端失败不影响本地
    tPut({ k: tk(it, 'm'), id: it.id, lvl: 'm', b: res.m, z: res.m.size, a: now, c: now });
    tPut({ k: tk(it, 's'), id: it.id, lvl: 's', u: res.u, b: null, z: (res.u || '').length, a: now, c: now });
    if (res.l) tPut({ k: tk(it, 'l'), id: it.id, lvl: 'l', b: res.l, z: res.l.size, a: now, c: now });
  }
  cloudEnqueue(it, res);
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
  var cb = await cloudThumb(it); // 1) 云盘
  if (cb && THUMB_URLS[id] === undefined) {
    thumbSet(id, cb); GPM.thumb.hit++;
    if (localOn()) { var nw0 = Date.now(); tPut({ k: tk(it, 'm'), id: it.id, lvl: 'm', b: cb, z: cb.size, a: nw0, c: nw0 }); } // 回填本地
  }
  var rec = THUMB_URLS[id] !== undefined ? null : await thumbRead(it, 'm'); // 2) 本地 IndexedDB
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
    else thumbPutL(it, out.l);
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
      var im = el('img', { alt: it.n, decoding: 'async', fetchpriority: 'high' });
      var tReq = performance.now(), tOpen = GPM.marks['pv:open'] || tReq; TH.hold = (TH.hold || 0) + 1; var held = true, tRun = TH.run;
      var unhold = function () { if (held) { held = false; TH.hold = Math.max(0, (TH.hold || 1) - 1); thumbPump(); } };
      cleans.push(unhold);
      peek(function (u) { if (!im.complete || !im.naturalWidth) { var ph = el('img', { class: 'ph', alt: '', src: u }); wrap.insertBefore(ph, im); im._ph = ph; } }); // 先显示缓存的缩略图，原图加载完成后替换
      im.onload = function () {
        if (im._ph) im._ph.remove();
        ready();
        thumbFromElement(it, im); // 只在预览真正打开时，用已经解码的原图生成 256px 高清缩略图（不额外下载）
      };
      im.onerror = function () { unhold(); fail('图片无法加载或解码（文件可能损坏，或浏览器不支持该格式）'); };
      im.addEventListener('load', function () { unhold(); imgTiming(it, im, url, tOpen, tReq, tRun); });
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
async function gpDiag() { return (await gpDiag0()) + imgDiagText(); }
async function gpDiag0() {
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
  if (c.thumbMode != null) S.cfg.thumbMode = c.thumbMode;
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
    logoActs.appendChild(el('button', { class: 'btn', onclick: function () { lf.click(); } }, icon('upload'), '本地上传'));
    logoActs.appendChild(el('button', { class: 'btn', onclick: function () { logoFromNetdisk(); } }, icon('folder'), '从网盘选择'));
    logoActs.appendChild(el('button', { class: 'btn', onclick: function () { logoFromUrl(); } }, icon('link'), '图片链接'));
    if (S.cfg.logo) logoActs.appendChild(el('button', { class: 'btn', onclick: rmLogo }, '移除'));
  }
  var lf = el('input', { type: 'file', accept: 'image/*', hidden: true });
  lf.onchange = async function () {
    var f = lf._src || lf.files[0]; lf._src = null; lf.value = ''; if (!f) return;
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
  var advOpen = false;
  function filt() {
    var q = sIn.value.trim().toLowerCase(), terms = q ? q.split(/\s+/) : [], any = false;
    secs.forEach(function (s) {
      var head = s.h.toLowerCase(), shown = 0;
      s.rows.forEach(function (r) {
        var k = r.dataset.k + ' ' + head, ok = terms.every(function (t) { return k.indexOf(t) >= 0; });
        r.style.display = ok && !(s.adv && !advOpen && !terms.length) ? '' : 'none'; // 高级选项默认折叠；有搜索词时直接显示匹配项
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
  /* ---- 0.1.6 新增设置控件 ---- */
  var selOpt = function (sel, list) { list.forEach(function (o) { sel.appendChild(el('option', { value: String(o[0]), text: o[1] })); }); return sel; };
  var upSel = selOpt(el('select', { class: 'inp' }), [[1, '1 个（默认）'], [2, '2 个'], [3, '3 个']]); upSel.value = String(getUpFiles());
  upSel.onchange = function () { ls('gp_upfiles', upSel.value); pumpSlots(); if (U.kick) U.kick(); };
  var retSel = selOpt(el('select', { class: 'inp' }), [[0, '不重试'], [1, '1 次'], [2, '2 次'], [3, '3 次（默认）'], [5, '5 次']]); retSel.value = String(getUpRetry());
  retSel.onchange = function () { ls('gp_upretry', retSel.value); };
  var tmSel = selOpt(el('select', { class: 'inp' }), [['both', '云盘和本地（默认）'], ['cloud', '只保存在云盘'], ['local', '只保存在本地']]); tmSel.value = thumbMode();
  tmSel.onchange = async function () {
    var prev = thumbMode(), v = tmSel.value;
    try { var r = await run('正在保存…', function () { return putConfig({ thumbMode: v }); }); absorbCfg(r); toast('缩略图保存位置已更新', 'ok'); onThumbModeChanged(prev, v); showCloudStat(); }
    catch (e) { tmSel.value = prev; }
  };
  var cloudEl = el('div', { class: 'kv', text: '统计中…' });
  function showCloudStat(force) {
    cloudEl.textContent = '统计中…';
    cloudStats(force).then(function (st) { cloudEl.textContent = st ? st.files + ' 个文件 · ' + st.count + ' 张 · ' + (st.bytes / 1048576).toFixed(2) + ' MB' : '无法读取'; });
  }
  showCloudStat();
  var clrLocal = el('button', { class: 'btn', onclick: async function () { await tClear(); thumbReset(); if (S.ready && UI.rows && S.items.length) renderList(false); toast('已清除本设备上的缩略图缓存', 'ok'); } }, icon('trash'), '清除本地');
  var clrCloud = el('button', { class: 'btn', onclick: async function () {
    if (!(await confirmBox('清除云端缩略图', '将删除云盘（GitHub 仓库）中保存的全部缩略图，不会删除任何文件；之后会按需重新生成。', '清除', true))) return;
    try { await clearCloudThumbs(); showCloudStat(true); } catch (e) {}
  } }, icon('trash'), '清除云端');
  var apSw = toggleSwitch(ls('gp_autoplay') !== '0', function (on) { ls('gp_autoplay', on ? '1' : '0'); });
  var pcSel = selOpt(el('select', { class: 'inp' }), [['', '自动（推荐）'], [48, '48 MB'], [96, '96 MB'], [160, '160 MB'], [256, '256 MB']]); pcSel.value = ls('gp_pcache') || '';
  pcSel.onchange = function () { ls('gp_pcache', pcSel.value); };
  var tcSel = selOpt(el('select', { class: 'inp' }), [['', '自动（推荐）'], [1, '1'], [2, '2'], [4, '4']]); tcSel.value = ls('gp_thumbconc') || '';
  tcSel.onchange = function () { ls('gp_thumbconc', tcSel.value); };
  var staleBtn = el('button', { class: 'btn', onclick: async function () { try { var r = await run('正在清理…', function () { return api('thumbs/delete', { json: { stale: true } }); }); CL.man = null; toast('已清理 ' + r.removed + ' 个过期条目', 'ok'); showCloudStat(true); } catch (e) {} } }, '清理');
  var rstBtn = el('button', { class: 'btn', onclick: function () { resetDefaultsFlow(function () { close(); setTimeout(openSettings, 450); }); } }, icon('refresh'), '恢复默认');
  var sections = [
    sec(0, '基础设置',
      row('网站标题', '只显示在浏览器标签页', el('div', { class: 'acts' }, titleInp, el('button', { class: 'btn pri', onclick: saveTitle, text: '保存' })), '标题 浏览器 标签页 title tab'),
      row('网盘名称', '只显示在页面左上角、Logo 右侧', el('div', { class: 'acts' }, nameInp, el('button', { class: 'btn pri', onclick: saveName, text: '保存' })), '名称 左上角 品牌 name'),
      row('网站图标', '三种来源：本地上传 / 从网盘选择 / 图片链接（仅 HTTPS，由服务端下载后裁剪保存到仓库，网站不依赖外部地址）', el('div', { class: 'acts' }, logoBox, logoActs, lf), '图标 logo favicon 徽标 头像 裁剪 旋转 圆形 网盘 链接 url'),
      row('主题', null, seg, '主题 深色 浅色 夜间 暗色 theme'),
      row('缩略图', '在文件列表中显示图片、视频（首帧）和音频封面的缩略图', thSw, '缩略图 预览图 封面 图片 视频 音频 thumbnail')),
    sec(1, '上传与并发',
      row('同时上传文件数', '同时处理的文件个数，最多 3 个（默认 1）；总并发 = 单文件分片并发 × 同时上传文件数，且有上限，遇到 GitHub 限流会自动降低', upSel, '上传 同时 并发 多文件 文件数 队列'),
      row('单文件分片并发', '每个文件内部同时上传的 20 MB 分片数；内存较小的设备建议 1–2（仅本设备）', thSel, '上传 线程 并发 分片 线程数'),
      row('上传失败重试', '单个分片上传失败后的自动重试次数', retSel, '上传 失败 重试 retry'),
      row('分片大小', null, el('div', { class: 'kv', text: '20 MB（固定）' }), '分片 大小')),
    sec(2, '下载与预览',
      row('多文件下载方式', '同时下载的文件数量不超过该值时，分别创建多个下载任务，不打包为压缩包；包含文件夹时仍会打包', splitSel, '下载 打包 压缩包 zip 拆分 多个 文件 数量'),
      row('预览缓存线程数', '预览音频 / 视频时的多线程下载缓存，减少卡顿（仅本设备）', ptSel, '预览 播放 音频 视频 缓存 多线程 卡顿 加载'),
      row('预览时自动播放', '打开视频 / 音频预览后自动开始播放（被浏览器拦截时会显示“点击播放”）', apSw, '自动播放 视频 播放 autoplay')),
    sec(3, '缩略图与存储',
      row('缩略图保存位置', '生成缩略图后保存到哪里。读取顺序固定为：云盘 → 本地 → 重新生成。云盘缩略图可在不同设备间共享', tmSel, '缩略图 保存 位置 云盘 云端 本地 cloud local'),
      row('云端缩略图容量', '云盘（GitHub 仓库 .gitpan/thumbs）中的缩略图，不计入文件列表和文件夹大小', cloudEl, '云端 缩略图 容量 空间 用量'),
      cacheRow,
      row('清除缩略图', '清除本设备缓存，或清除云盘中的全部缩略图（均不会删除任何文件，之后按需重新生成）', el('div', { class: 'acts' }, clrLocal, clrCloud), '清除 缩略图 清理 缓存 云端 本地'),
      row('GitHub 仓库', null, repoEl, '仓库 github repo'),
      row('已存储', null, statEl, '容量 用量 文件 大小')),
    sec(4, '账户与恢复',
      row('恢复默认设置', '把站点设置和本设备偏好恢复为默认值。不会删除任何文件、分享记录，也不会修改 Token', rstBtn, '恢复 默认 重置 reset'),
      row('退出登录', '退出后需要重新输入密码', el('button', { class: 'btn', onclick: async function () { await fetch('/api/logout', { method: 'POST' }); close(); showLogin(); } }, icon('logout'), '退出'), '退出 登录 logout 账户 密码')),
    sec(5, '高级选项',
      row('播放器缓存上限', '视频播放器的内存块缓存上限；自动 = 按设备内存（页面内存紧张时会自动缩小）', pcSel, '高级 播放器 缓存 内存 参数 cache'),
      row('缩略图任务并发上限', '同时生成缩略图的最大任务数；上传进行时始终降为 1', tcSel, '高级 缩略图 并发 cpu 内存 任务'),
      row('清理过期云端缩略图', '删除算法版本过期或源文件已变化 / 不存在的云端缩略图条目', staleBtn, '高级 云端 过期 清理 缩略图 stale'),
      diagRow,
      row('版本', null, el('div', { class: 'kv', text: VER }), '高级 版本 version 诊断 调试 实验'))
  ];
  secs[secs.length - 1].adv = true;
  (function () {
    var h3 = secs[secs.length - 1].el.querySelector('h3'); h3.style.cursor = 'pointer'; h3.title = '展开 / 折叠';
    var paint = function () { h3.textContent = '高级选项 ' + (advOpen ? '▾' : '▸') + '（不常用的网络、缓存、诊断参数）'; };
    h3.onclick = function () { advOpen = !advOpen; paint(); filt(); }; paint(); filt();
  })();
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
/*@@CLIENT_MODULES@@*/
/* ================= 启动 ================= */
(async function init() {
  try {
    var r = await fetch('/api/public', { credentials: 'same-origin' });
    var d = await r.json().catch(function () { return null; });
    if (!d) throw new Error('接口返回异常（HTTP ' + r.status + '）。若为 404，请确认已部署最新版 worker.js，并通过 Worker 的域名访问。');
    if (d.setup && d.setup.length) { showSetup(d.setup); return; }
    S.cfg.title = d.title || 'Gitpan'; S.cfg.name = d.name != null ? d.name : S.cfg.title; S.cfg.logo = d.logo || 0; S.cfg.thumbs = d.thumbs !== false; S.cfg.split = d.split || 3; S.cfg.thumbMode = d.thumbMode || 'both';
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
