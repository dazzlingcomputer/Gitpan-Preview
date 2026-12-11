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
/* ---- src/server/direct-share.js ---- */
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

/* ---- src/server/favicon-url.js ---- */
/* ============================================================================
 * 网站图标：从 URL 取图（0.1.6）
 *
 * 浏览器直接加载外部图片会让 canvas 被“污染”（无法裁剪导出），所以由 Worker 代取：
 *   · 只允许 https、默认端口、无用户名密码；
 *   · 拒绝 IP 字面量、localhost / .local / .internal / 无点主机名（Worker 本身也无法访问内网，这里是额外的纵深防御）；
 *   · 手动处理重定向（最多 3 次），每一跳都重新校验；
 *   · 8 秒超时；响应必须是图片类型；最多读取 2MB，超过立即中止；
 *   · 取回的图片经裁剪后才作为站点图标保存到仓库——站点不依赖外部 URL，也不会把外部地址写进页面。
 * ========================================================================== */
const FAV_MAX = 2 * 1024 * 1024;
const FAV_TYPES = /^image\/(png|jpeg|jpg|webp|gif|avif|x-icon|vnd\.microsoft\.icon|svg\+xml)$/i;
function faviconUrlCheck(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch (_) { throw new HttpError(400, '链接格式不正确'); }
  if (u.protocol !== 'https:') throw new HttpError(400, '只支持 https:// 图片链接');
  if (u.username || u.password) throw new HttpError(400, '链接中不能包含用户名或密码');
  if (u.port && u.port !== '443') throw new HttpError(400, '只支持默认的 https 端口');
  const h = u.hostname.toLowerCase();
  if (h.includes(':') || h.startsWith('[') || /^[0-9.]+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) throw new HttpError(400, '不允许使用 IP 地址，请使用域名');
  if (!h.includes('.') || h === 'localhost' || /\.(local|localhost|internal|lan|home|corp|intranet)$/.test(h)) throw new HttpError(400, '不允许访问内网地址');
  return u;
}
async function apiLogoFetch(R) {
  const b = await body(R);
  let u = faviconUrlCheck(b.url);
  let res = null;
  for (let hop = 0; hop < 4; hop++) {
    res = await fetch(u.href, {
      redirect: 'manual', headers: { Accept: 'image/*', 'User-Agent': 'Gitpan-Icon-Fetch/0.1.6' }, signal: AbortSignal.timeout(8000),
    }).catch(() => { throw new HttpError(502, '无法下载该图片'); });
    if (res.status >= 300 && res.status < 400 && res.headers.get('Location')) {
      await res.body?.cancel();
      u = faviconUrlCheck(new URL(res.headers.get('Location'), u).href);
      continue;
    }
    break;
  }
  if (!res || !res.ok) { await res?.body?.cancel(); throw new HttpError(502, '图片服务器返回 ' + (res ? res.status : '错误')); }
  const type = (res.headers.get('Content-Type') || '').split(';')[0].trim();
  if (!FAV_TYPES.test(type)) { await res.body?.cancel(); throw new HttpError(415, '该链接不是受支持的图片类型（' + (type || '未知') + '）'); }
  const declared = parseInt(res.headers.get('Content-Length') || '0', 10);
  if (declared > FAV_MAX) { await res.body?.cancel(); throw new HttpError(413, '图片超过 2MB'); }
  const reader = res.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > FAV_MAX) { try { await reader.cancel(); } catch (_) {} throw new HttpError(413, '图片超过 2MB'); }
    parts.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return new Response(out, { headers: { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' } });
}

/* ---- src/server/thumbs-cloud.js ---- */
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
const PLAYER_JS = "\"use strict\";(()=>{var E={META:0,KEY:1,DEPS:2,AUDIO0:3,PLAY:4,AHEAD:5,FAR:6},B=256*1024,ie=4*1024*1024,zt=class{constructor(){this.s=[],this.peak=0,this.total=0}add(t,e,i){this.s.push([t,Math.max(e,t+1),i]),this.total+=i,this.s.length>600&&this.s.shift();let s=this.rate(e,2e3);s!=null&&i>=128*1024&&s>this.peak&&(this.peak=s)}rate(t,e){let i=t-e,s=0,o=0;for(let a=this.s.length-1;a>=0;a--){let[c,d,n]=this.s[a];if(d<i){if(t-d>e*4)break;continue}let l=Math.min(d,t)-Math.max(c,i);l>0&&(s+=n*l/(d-c),o++)}return o?s/(e/1e3):null}},Rt=class{constructor(t,e,i={}){this.url=t,this.size=e,this.conc=i.conc||6,this.mobile=!!i.mobile,this.budget=i.budget||96*1024*1024,this.baseBudget=this.budget,this.blocks=new Map,this.bytes=0,this.flying=new Map,this.queue=[],this.running=0,this.lowRunning=0,this.farRunning=0,this.seq=0,this.gen=0,this.playPos=0,this.ridN=0,this.destroyed=!1,this.rx=new zt,this.cacheWin=[],this.st={reqs:0,ok:0,retries:0,fails:0,cancelled:0,rxBytes:0,wasted:0,cacheBytes:0,hitBlocks:0,missBlocks:0,joinBlocks:0,evicted:0,ttfbMs:0,ttfbN:0,last429:0},this.onError=i.onError||null,this.sid=i.sid||\"\",this._ev=0}nb(t){return Math.min(B,this.size-t*B)}setPlayPos(t){this.playPos=t}async read(t,e,i={}){if(this.destroyed)throw wt();if(e=Math.min(e,this.size-1),t>e)return new Uint8Array(0);for(let s=0;;s++){let o=this._need(t,e,i.prio??E.PLAY,i.cls||0,i.gen??this.gen,i.signal);o.length&&await Promise.all(o);try{return this._assemble(t,e,i.cls||0,o.length===0&&s===0)}catch(a){if(s>=2||this.destroyed)throw a}}}prefetch(t,e,i={}){if(this.destroyed||t>e)return Promise.resolve();e=Math.min(e,this.size-1);let s=this._need(t,e,i.prio??E.AHEAD,i.cls||0,i.gen??this.gen,i.signal);return s.length?Promise.all(s).then(Bt,Bt):Promise.resolve()}has(t,e){for(let i=Math.floor(t/B),s=Math.floor(Math.min(e,this.size-1)/B);i<=s;i++)if(!this.blocks.has(i))return!1;return!0}_need(t,e,i,s,o,a){let c=Math.floor(t/B),d=Math.floor(e/B),n=[],l=null,u=()=>{l&&(this._enqueue(l,i,s,o,n,a),l=null)};for(let f=c;f<=d;f++){let p=this.blocks.get(f);if(p){s>p.cls&&(p.cls=s),u();continue}let k=this.flying.get(f);if(k){u(),i<k.prio&&(k.prio=i,this._sortQ()),o>k.gen&&(k.gen=o),s>k.cls&&(k.cls=s),n.push(k.p),this.st.joinBlocks++;continue}l&&l.i1===f-1&&(l.i1-l.i0+1)*B<ie?l.i1=f:(u(),l={i0:f,i1:f})}return u(),n}_enqueue(t,e,i,s,o,a){let c={i0:t.i0,i1:t.i1,prio:e,cls:i,gen:s,seq:++this.seq,ac:new AbortController,state:\"q\",rx:0,t0:0};c.p=new Promise((d,n)=>{c.res=d,c.rej=n}),c.p.catch(Bt);for(let d=t.i0;d<=t.i1;d++)this.flying.set(d,c);this.st.missBlocks+=t.i1-t.i0+1,this.queue.push(c),a&&a.addEventListener(\"abort\",()=>{c.state===\"q\"&&c.prio>=E.AHEAD&&this._drop(c,wt())},{once:!0}),o.push(c.p),this._sortQ(),this._pump()}_sortQ(){this.queue.sort((t,e)=>t.prio-e.prio||t.seq-e.seq)}_pump(){if(!this.destroyed)for(;this.running<this.conc&&this.queue.length;){let t=-1,e=Math.max(1,this.conc-2);for(let s=0;s<this.queue.length;s++){let o=this.queue[s];if(!(o.prio>=E.AHEAD&&this.lowRunning>=e)&&!(o.prio>=E.FAR&&(this.farRunning>=1||this.queue.some(a=>a.prio<E.FAR&&a.prio>=E.PLAY)))){t=s;break}}if(t<0)break;let i=this.queue.splice(t,1)[0];this.running++,i.prio>=E.AHEAD&&this.lowRunning++,i.prio>=E.FAR&&this.farRunning++,i.low=i.prio>=E.AHEAD,i.far=i.prio>=E.FAR,this._run(i)}}_drop(t,e){let i=this.queue.indexOf(t);i>=0&&this.queue.splice(i,1);for(let s=t.i0;s<=t.i1;s++)this.flying.get(s)===t&&this.flying.delete(s);t.state=\"x\",t.rej(e),this.st.cancelled++}cancelStale(t){this.gen=t;for(let i of this.queue.slice())i.gen<t&&i.prio>=E.AHEAD&&this._drop(i,wt());let e=new Set;for(let i of this.flying.values())e.has(i)||(e.add(i),i.state===\"run\"&&i.gen<t&&i.prio>=E.AHEAD&&i.ac.abort())}async _run(t){t.state=\"run\",t.t0=performance.now();let e=t.i0*B,i=Math.min((t.i1+1)*B,this.size)-1,s=i-e+1,o=null,a=null;for(let c=0;c<4&&!this.destroyed;c++)try{a=await this._fetch(t,e,i,s,c),o=null;break}catch(d){if(o=d,t.ac.signal.aborted||d.fatal||this.destroyed)break;c<3&&(this.st.retries++,d.status===429&&(this.st.last429=Date.now()),await se(Math.min(4e3,(d.retryAfter||250*2**c)+Math.random()*150)))}this.running--,t.low&&this.lowRunning--,t.far&&this.farRunning--;for(let c=t.i0;c<=t.i1;c++)this.flying.get(c)===t&&this.flying.delete(c);if(a){let c=performance.now();for(let d=t.i0;d<=t.i1;d++){let n=(d-t.i0)*B;this._put(d,a.subarray(n,n+this.nb(d)),t.cls)}this.rx.add(t.t0,c,s),this.st.rxBytes+=s,this.st.ok++,t.state=\"ok\",t.res(),setTimeout(()=>{this.destroyed||this._evict()},0)}else t.state=\"err\",t.ac.signal.aborted?(this.st.cancelled++,this.st.wasted+=t.rx,t.rej(wt())):(this.st.fails++,this.st.wasted+=t.rx,this.onError&&this.onError(o),t.rej(o||new Error(\"\\u8BFB\\u53D6\\u5931\\u8D25\")));this._pump()}async _fetch(t,e,i,s,o){let a=\"pg\"+(++this.ridN).toString(36)+(o?\"r\"+o:\"\");this.st.reqs++;let c=performance.now(),d=null,n=!1,l=()=>{clearTimeout(d),d=setTimeout(()=>{n=!0,t.ac.abort()},25e3)};l();try{let u=await fetch(this.url,{headers:{Range:\"bytes=\"+e+\"-\"+i,\"X-Gp-Sw\":\"1\",\"X-Gp-Req\":a},credentials:\"same-origin\",signal:t.ac.signal});if(u.status!==206){let _=new Error(\"HTTP \"+u.status);_.status=u.status,u.status===200?(_.fatal=!0,_.message=\"\\u670D\\u52A1\\u5668\\u5FFD\\u7565\\u4E86 Range \\u8BF7\\u6C42\\uFF08\\u8FD4\\u56DE 200\\uFF09\"):(u.status===416||u.status===401||u.status===403||u.status===400)&&(_.fatal=!0);let M=parseFloat(u.headers.get(\"Retry-After\")||\"\");M>0&&(_.retryAfter=Math.min(8e3,M*1e3));try{await u.body.cancel()}catch{}throw _}let f=/^bytes (\\d+)-(\\d+)\\/(\\d+)$/.exec(u.headers.get(\"Content-Range\")||\"\");if(!f||+f[1]!==e||+f[2]!==i||+f[3]!==this.size){let _=new Error(\"Content-Range \\u4E0E\\u8BF7\\u6C42\\u4E0D\\u4E00\\u81F4\");_.fatal=!1;try{await u.body.cancel()}catch{}throw _}this.st.ttfbMs+=performance.now()-c,this.st.ttfbN++;let p=new Uint8Array(s),k=0,b=u.body.getReader();for(;;){let{done:_,value:M}=await b.read();if(_)break;if(k+M.length>s)throw new Error(\"\\u54CD\\u5E94\\u6570\\u636E\\u591A\\u4E8E\\u8BF7\\u6C42\\u8303\\u56F4\");p.set(M,k),k+=M.length,t.rx=k,l()}if(k!==s)throw new Error(\"\\u6570\\u636E\\u4E0D\\u5B8C\\u6574\\uFF08\"+k+\"/\"+s+\"\\uFF09\");return p}catch(u){if(n){let f=new Error(\"\\u8BFB\\u53D6\\u8D85\\u65F6\\uFF0825 \\u79D2\\u6CA1\\u6709\\u6570\\u636E\\uFF09\");throw f.timeout=!0,f}throw u}finally{clearTimeout(d)}}_put(t,e,i){this.blocks.has(t)||(this.blocks.set(t,{d:e,cls:i,t:performance.now()}),this.bytes+=e.length)}_assemble(t,e,i,s){let o=Math.floor(t/B),a=Math.floor(e/B),c=new Uint8Array(e-t+1),d=0;for(let n=o;n<=a;n++){let l=this.blocks.get(n);if(!l)throw new Error(\"\\u7F13\\u5B58\\u5757\\u4E22\\u5931\\uFF08\\u5185\\u5B58\\u538B\\u529B\\uFF09\");i>l.cls&&(l.cls=i),l.t=performance.now();let u=n===o?t-n*B:0,f=n===a?e-n*B+1:l.d.length;c.set(l.d.subarray(u,f),d),d+=f-u}return s&&(this.st.hitBlocks+=a-o+1,this.st.cacheBytes+=c.length,this.cacheWin.push([performance.now(),c.length]),this.cacheWin.length>300&&this.cacheWin.shift()),c}cacheRate(t){let e=t-2e3,i=0,s=0;for(let o=this.cacheWin.length-1;o>=0&&this.cacheWin[o][0]>=e;o--)i+=this.cacheWin[o][1],s++;return s?i/2:null}tuneBudget(){let t=this.baseBudget,e=performance.memory;if(e&&e.jsHeapSizeLimit){let i=e.usedJSHeapSize/e.jsHeapSizeLimit;i>.85?t*=.4:i>.7&&(t*=.65)}return this.budget=Math.max(24*1024*1024,Math.round(t)),this.budget}_evict(){if(this.bytes<=this.budget)return;let t=this.playPos,e=[];for(let[s,o]of this.blocks){if(o.cls>=2)continue;let a=s*B,c=t-a,d=c>0?1e9+c:Math.max(0,a-t)*.5;o.cls===1&&(d*=.1),e.push([d,s])}e.sort((s,o)=>o[0]-s[0]);let i=this.budget*.9;for(let[,s]of e){if(this.bytes<=i)break;let o=this.blocks.get(s);this.bytes-=o.d.length,this.blocks.delete(s),this.st.evicted++}}dropFarFrom(t,e,i){for(let[s,o]of this.blocks){if(o.cls>=1)continue;let a=s*B;(a<t-e||a>t+i)&&(this.bytes-=o.d.length,this.blocks.delete(s),this.st.evicted++)}}snapshot(t){return{cacheBytes:this.bytes,budget:this.budget,blocks:this.blocks.size,flying:this.flying.size,queued:this.queue.length,running:this.running,rxNow:this.rx.rate(t,2e3),rxAvg:this.rx.rate(t,1e4),rxPeak:this.rx.peak||null,rxTotal:this.rx.total,cacheNow:this.cacheRate(t),...this.st,hitRate:this.st.hitBlocks+this.st.missBlocks?this.st.hitBlocks/(this.st.hitBlocks+this.st.missBlocks+this.st.joinBlocks):0,ttfbAvg:this.st.ttfbN?this.st.ttfbMs/this.st.ttfbN:null}}destroy(){this.destroyed=!0;for(let e of this.queue.slice())this._drop(e,wt());let t=new Set;for(let e of this.flying.values())t.has(e)||(t.add(e),e.ac.abort());this.blocks.clear(),this.bytes=0}},Bt=()=>{},se=r=>new Promise(t=>setTimeout(t,r));function wt(){let r=new Error(\"aborted\");return r.name=\"AbortError\",r}var Vt=192*1024,ne=1536*1024,oe=192*1024*1024,re=new TextDecoder(\"latin1\"),O=class extends Error{constructor(t,e){super(t),this.code=e||\"mp4\"}},xt=(r,t)=>re.decode(r.subarray(t,t+4)),Gt=r=>new DataView(r.buffer,r.byteOffset,r.byteLength),bt=(r,t)=>r.getUint32(t)*4294967296+r.getUint32(t+4);function mt(r,t,e){if(t+8>r.length)return null;let i=Gt(r),s=i.getUint32(t),o=8,a=xt(r,t+4);if(s===1){if(t+16>r.length)return null;s=bt(i,t+8),o=16}else s===0&&(s=e-t);return{type:a,size:s,hdr:o}}function*It(r,t,e){let i=t;for(;i+8<=e;){let s=mt(r,i,e);if(!s||s.size<s.hdr||i+s.size>e){s&&s.size>=s.hdr&&(yield{type:s.type,s:i+s.hdr,e,o:i,trunc:!0});return}yield{type:s.type,s:i+s.hdr,e:i+s.size,o:i},i+=s.size}}var Z=(r,t,e,i)=>{for(let s of It(r,t,e))if(s.type===i)return s;return null};async function Xt(r,t,e={}){let i={t0:performance.now()},s=e.gen;if(!(t>16))throw new O(\"\\u6587\\u4EF6\\u4E3A\\u7A7A\\u6216\\u592A\\u5C0F\\uFF0C\\u4E0D\\u662F\\u6709\\u6548\\u7684 MP4\",\"not-mp4\");let o=Math.min(t,Vt),a=t>Vt?Math.min(t-Vt,ne):0,[c,d]=await Promise.all([r.read(0,o-1,{prio:E.META,cls:2,gen:s}),a?r.read(t-a,t-1,{prio:E.META,cls:2,gen:s}):null]);i.windows=performance.now()-i.t0;let n=mt(c,0,t);if(!n||n.type!==\"ftyp\"&&n.type!==\"moov\"&&n.type!==\"mdat\"&&n.type!==\"free\"&&n.type!==\"wide\"&&n.type!==\"skip\")throw new O(\"\\u4E0D\\u662F MP4 / MOV \\u6587\\u4EF6\\uFF08\\u6587\\u4EF6\\u5934\\u4E0D\\u662F ftyp\\uFF09\",\"not-mp4\");let l=null,u=async M=>{if(M+16<=c.length)return mt(c,M,t);if(d&&M>=t-a&&M+16<=t)return mt(d.subarray(M-(t-a)),0,t-M);let R=await r.read(M,Math.min(t-1,M+15),{prio:E.META,cls:2,gen:s});return mt(R,0,t-M)},f=0,p=null,k=!1;for(let M=0;M<24&&f<t-7;M++){let R=await u(f);if(!R||R.size<R.hdr)throw new O(\"MP4 \\u76D2\\u5B50\\u5934\\u635F\\u574F\\uFF08\\u504F\\u79FB \"+f+\"\\uFF09\",\"corrupt\");if(R.type===\"ftyp\"&&!l&&f+R.size<=c.length&&(l=xt(c,f+8)),R.type===\"moov\"){p={off:f,size:R.size};break}R.type===\"moof\"&&(k=!0),f+=R.size}if(!p)throw new O(k?\"\\u8FD9\\u662F\\u5206\\u7247 MP4\\uFF08fMP4\\uFF09\\uFF0C\\u6682\\u4E0D\\u652F\\u6301\\u7528 WebCodecs \\u89E3\\u6790\":\"\\u6CA1\\u6709\\u627E\\u5230 moov\\uFF1A\\u6587\\u4EF6\\u53EF\\u80FD\\u635F\\u574F\\u6216\\u4E0A\\u4F20\\u4E0D\\u5B8C\\u6574\",k?\"fragmented\":\"no-moov\");if(p.size>oe||p.off+p.size>t)throw new O(\"moov \\u5927\\u5C0F\\u5F02\\u5E38\\uFF08\"+p.size+\" \\u5B57\\u8282\\uFF09\\uFF1A\\u6587\\u4EF6\\u53EF\\u80FD\\u88AB\\u622A\\u65AD\",\"corrupt\");i.locate=performance.now()-i.t0;let b=await r.read(p.off,p.off+p.size-1,{prio:E.META,cls:2,gen:s});i.moovRead=performance.now()-i.t0;let _=ae(b);return _.layout={moovAt:p.off<t/2?\"head\":\"tail\",moovOffset:p.off,moovSize:p.size,fileSize:t,ftyp:l},_.timing={windowsMs:i.windows,locateMs:i.locate,moovMs:i.moovRead,parseMs:performance.now()-i.t0-i.moovRead,totalMs:performance.now()-i.t0},_}function ae(r){let t=mt(r,0,r.length);if(!t||t.type!==\"moov\")throw new O(\"moov \\u6570\\u636E\\u65E0\\u6548\",\"corrupt\");let e=t.hdr,i=Math.min(r.length,t.size),s=Gt(r),o=1e3,a=0,c=Z(r,e,i,\"mvhd\");c&&(r[c.s]===1?(o=s.getUint32(c.s+20),a=bt(s,c.s+24)):(o=s.getUint32(c.s+12),a=s.getUint32(c.s+16)));let d=[];for(let f of It(r,e,i))if(f.type===\"trak\")try{let p=he(r,s,f,o);p&&d.push(p)}catch(p){if(p instanceof O){if(p.code===\"corrupt\")throw p}else throw p}if(!d.length)throw new O(\"\\u6CA1\\u6709\\u627E\\u5230\\u53EF\\u7528\\u7684\\u97F3\\u89C6\\u9891\\u8F68\\u9053\",\"no-track\");let n=d.find(f=>f.kind===\"video\")||null,l=d.find(f=>f.kind===\"audio\")||null,u=Math.max(o?a/o:0,...d.map(f=>f.durationSec||0));return{tracks:d,video:n,audio:l,duration:u,movieTimescale:o}}function he(r,t,e,i){let s={id:0,kind:\"\",timescale:1,durationSec:0,width:0,height:0,rotation:0,entry:null,entryType:\"\",config:null,configType:\"\",codec:\"\",info:{},samples:0},o=Z(r,e.s,e.e,\"tkhd\");if(!o)return null;let a=r[o.s]===1,c=o.s;s.id=t.getUint32(c+(a?20:12));let d=c+(a?52:40),n=t.getInt32(d)/65536,l=t.getInt32(d+4)/65536;s.rotation=(Math.round(Math.atan2(l,n)*180/Math.PI)%360+360)%360,s.width=t.getUint32(c+(a?88:76))/65536,s.height=t.getUint32(c+(a?92:80))/65536;let u=Z(r,e.s,e.e,\"mdia\");if(!u)return null;let f=Z(r,u.s,u.e,\"mdhd\"),p=Z(r,u.s,u.e,\"hdlr\"),k=Z(r,u.s,u.e,\"minf\");if(!f||!p||!k)return null;r[f.s]===1?(s.timescale=t.getUint32(f.s+20),s.durationSec=bt(t,f.s+24)/s.timescale):(s.timescale=t.getUint32(f.s+12),s.durationSec=t.getUint32(f.s+16)/s.timescale);let b=xt(r,p.s+8);if(s.kind=b===\"vide\"?\"video\":b===\"soun\"?\"audio\":\"\",!s.kind)return null;let _=Z(r,k.s,k.e,\"stbl\");if(!_)throw new O(\"\\u8F68\\u9053\\u7F3A\\u5C11 stbl\",\"corrupt\");let M=x=>Z(r,_.s,_.e,x),R=M(\"stsd\"),N=M(\"stts\"),z=M(\"stsc\"),V=M(\"stsz\")||M(\"stz2\"),tt=M(\"stco\"),H=M(\"co64\");if(!R||!N||!z||!V||!(tt||H))throw new O(\"\\u6837\\u672C\\u8868\\u4E0D\\u5B8C\\u6574\\uFF08\\u7F3A\\u5C11 stsd / stts / stsc / stsz / stco\\uFF09\\uFF1A\\u6587\\u4EF6\\u53EF\\u80FD\\u88AB\\u622A\\u65AD\",\"corrupt\");ce(r,t,R,s);let T=t.getUint32(V.s+8),dt=t.getUint32(V.s+4),w=new Uint32Array(T);if(V.type===\"stz2\")throw new O(\"\\u4E0D\\u652F\\u6301\\u7D27\\u51D1\\u6837\\u672C\\u5927\\u5C0F\\u8868\\uFF08stz2\\uFF09\",\"unsupported\");if(dt)w.fill(dt);else{if(V.s+12+T*4>V.e)throw new O(\"stsz \\u88AB\\u622A\\u65AD\",\"corrupt\");for(let x=0;x<T;x++)w[x]=t.getUint32(V.s+12+x*4)}let h=t.getUint32((tt||H).s+4),v=!!H,q=(tt||H).s+8;if(q+h*(v?8:4)>(tt||H).e)throw new O(\"chunk offset \\u8868\\u88AB\\u622A\\u65AD\",\"corrupt\");let F=new Float64Array(h);for(let x=0;x<h;x++)F[x]=v?bt(t,q+x*8):t.getUint32(q+x*4);let K=t.getUint32(z.s+4),Q=[];for(let x=0;x<K;x++)Q.push([t.getUint32(z.s+8+x*12),t.getUint32(z.s+12+x*12)]);let lt=new Float64Array(T),et=0;for(let x=0;x<Q.length;x++){let D=Q[x][0]-1,L=Q[x][1],j=x+1<Q.length?Q[x+1][0]-1:h;for(let st=D;st<j&&st<h;st++){let pt=F[st];for(let ht=0;ht<L&&et<T;ht++)lt[et]=pt,pt+=w[et],et++}}if(et<T)throw new O(\"\\u6837\\u672C\\u8868\\u4E0E chunk \\u8868\\u4E0D\\u4E00\\u81F4\\uFF08stsc \\u53EA\\u8986\\u76D6\\u4E86 \"+et+\" / \"+T+\" \\u4E2A\\u6837\\u672C\\uFF09\",\"corrupt\");let $=new Float64Array(T),rt=t.getUint32(N.s+4),at=0,ut=0,J=0;for(let x=0;x<rt&&ut<T;x++){let D=t.getUint32(N.s+8+x*8),L=t.getUint32(N.s+12+x*8);for(let j=0;j<D&&ut<T;j++)$[ut++]=at,at+=L;J=L}for(;ut<T;)$[ut++]=at,at+=J;let yt=new Float64Array(T),it=M(\"ctts\");if(it){let x=r[it.s],D=t.getUint32(it.s+4),L=0;for(let j=0;j<D&&L<T;j++){let st=t.getUint32(it.s+8+j*8),pt=x===1?t.getInt32(it.s+12+j*8):t.getUint32(it.s+12+j*8);for(let ht=0;ht<st&&L<T;ht++)yt[L++]=pt}}let m=new Uint8Array(T),y=M(\"stss\");if(y){let x=t.getUint32(y.s+4);for(let D=0;D<x;D++){let L=t.getUint32(y.s+8+D*4)-1;L>=0&&L<T&&(m[L]=1)}}else m.fill(1);let P=[];for(let x=0;x<T;x++)m[x]&&P.push(x);let I=0,g=Z(r,e.s,e.e,\"edts\"),S=g&&Z(r,g.s,g.e,\"elst\");if(S){let x=r[S.s],D=t.getUint32(S.s+4),L=S.s+8,j=0;for(let st=0;st<D;st++){let pt=x===1?bt(t,L):t.getUint32(L),ht=x===1?Number(BigInt.asIntN(64,BigInt(t.getUint32(L+8))<<32n|BigInt(t.getUint32(L+12)))):t.getInt32(L+4);if(L+=x===1?20:12,ht===-1){j+=pt;continue}I=ht-j*s.timescale/(i||1e3);break}}s.samples=T,s.sizes=w,s.off=lt,s.dts=$,s.cts=yt,s.sync=m,s.syncIdx=Int32Array.from(P),s.shift=I,s.lastDelta=J;let U=0;for(let x=0;x<T;x++)U+=w[x];return s.bytes=U,s.bitrate=s.durationSec?U*8/s.durationSec:0,s.fps=s.kind===\"video\"&&T>1?T/Math.max(.001,($[T-1]-$[0]+J)/s.timescale):0,s}function ce(r,t,e,i){if(!t.getUint32(e.s+4))throw new O(\"stsd \\u4E3A\\u7A7A\",\"corrupt\");let o=e.s+8,a=t.getUint32(o),c=xt(r,o+4);if(o+a>e.e)throw new O(\"stsd \\u88AB\\u622A\\u65AD\",\"corrupt\");i.entryType=c,i.entry=r.slice(o,o+a);let d;if(i.kind===\"video\")d=o+8+78,i.info.depth=t.getUint16(o+8+74);else{let n=t.getUint16(o+8+8);i.channels=t.getUint16(o+8+16),i.sampleRate=t.getUint32(o+8+24)/65536,d=o+8+28+(n===1?16:n===2?36:0)}for(let n of It(r,d,o+a)){let l=r.slice(n.s,n.e);n.type===\"avcC\"||n.type===\"hvcC\"||n.type===\"av1C\"||n.type===\"vpcC\"||n.type===\"dOps\"||n.type===\"dfLa\"?(i.config=l,i.configType=n.type):n.type===\"esds\"?(i.config=l,i.configType=\"esds\"):n.type===\"colr\"?i.info.colr=xt(r,n.s):n.type===\"pasp\"&&(i.info.pasp=!0)}i.codec=le(i)}function de(r){let t=0;for(let e=0;e<32;e++)t=t<<1|r&1,r>>>=1;return t>>>0}function le(r){let t=r.config,e=r.entryType;if(!t)return e;if(r.configType===\"avcC\")return e+\".\"+[t[1],t[2],t[3]].map(i=>i.toString(16).padStart(2,\"0\")).join(\"\");if(r.configType===\"hvcC\"){let i=[\"\",\"A\",\"B\",\"C\"][t[1]>>6],s=t[1]&31,o=t[1]>>5&1?\"H\":\"L\",a=de((t[2]<<24|t[3]<<16|t[4]<<8|t[5])>>>0).toString(16),c=Array.from(t.subarray(6,12));for(;c.length>1&&c[c.length-1]===0;)c.pop();return r.info.profileIdc=s,r.info.bitDepth=(t[17]&7)+8,r.info.chroma=t[16]&3,r.info.lengthSize=(t[21]&3)+1,r.info.level=t[12],r.info.profile=s===1?\"Main\":s===2?\"Main 10\":s===3?\"Main Still Picture\":s===4?\"RExt\":\"profile \"+s,e+\".\"+i+s+\".\"+a+\".\"+o+t[12]+\".\"+c.map(d=>d.toString(16).toUpperCase()).join(\".\")}if(r.configType===\"av1C\"){let i=t[1]>>5,s=t[1]&31,o=t[2]>>7&1?\"H\":\"M\",a=t[2]>>6&1,c=t[2]>>5&1,d=a?c?12:10:8;return r.info.bitDepth=d,\"av01.\"+i+\".\"+String(s).padStart(2,\"0\")+o+\".\"+String(d).padStart(2,\"0\")}if(r.configType===\"vpcC\")return r.info.bitDepth=t[6]>>4,\"vp09.\"+String(t[4]).padStart(2,\"0\")+\".\"+String(t[5]).padStart(2,\"0\")+\".\"+String(t[6]>>4).padStart(2,\"0\");if(r.configType===\"esds\"){let i=ue(t);if(i){r.asc=i;let s=i[0]>>3;return r.info.aot=s,\"mp4a.40.\"+s}return\"mp4a.40.2\"}return r.configType===\"dOps\"?\"opus\":r.configType===\"dfLa\"?\"flac\":e}function ue(r){let t=4,e=()=>{let i=0,s=0,o;do o=r[t++],i=i<<7|o&127;while(o&128&&++s<4);return i};for(;t<r.length;){let i=r[t++],s=e();if(i===3){t+=2;let o=r[t++];o&128&&(t+=2),o&64&&(t+=1+r[t]),o&32&&(t+=2);continue}if(i===4){t+=13;continue}if(i===5)return r.slice(t,t+s);t+=s}return null}var Wt=(r,t)=>(r.dts[t]+r.cts[t]-r.shift)/r.timescale,Ht=(r,t)=>(r.dts[t]-r.shift)/r.timescale,jt=(r,t)=>((t+1<r.samples?r.dts[t+1]:r.dts[t]+r.lastDelta)-r.dts[t])/r.timescale;function G(r,t){let e=t*r.timescale+r.shift,i=0,s=r.samples-1;if(s<0)return 0;for(;i<s;){let o=i+s+1>>1;r.dts[o]<=e?i=o:s=o-1}return i}function kt(r,t){let e=r.syncIdx,i=0,s=e.length-1,o=-1;for(;i<=s;){let a=i+s>>1;e[a]<=t?(o=e[a],i=a+1):s=a-1}return o}function Yt(r,t){let e=r.syncIdx,i=0,s=e.length-1,o=-1;for(;i<=s;){let a=i+s>>1;e[a]>t?(o=e[a],s=a-1):i=a+1}return o}function X(r,t,e){let i=1/0,s=-1;for(let o=t;o<=e;o++){r.off[o]<i&&(i=r.off[o]);let a=r.off[o]+r.sizes[o]-1;a>s&&(s=a)}return[i,s]}function Kt(r,t,e){let i=0;for(;i+t<r.length;){let s=0;for(let c=0;c<t;c++)s=s*256+r[i+c];let o=r[i+t];if(o===void 0)break;let a=e?o>>1&63:o&31;if(e?a>=16&&a<=21:a===5)return!0;if(!e&&a===1||e&&a<16)return!1;if(i+=t+s,s<=0)break}return!1}var Pt=class{constructor(t){this.canvas=t,this.g=t.getContext(\"2d\",{alpha:!1,desynchronized:!0})||t.getContext(\"2d\"),this.q=[],this.last=null,this.vw=0,this.vh=0,this.rot=0,this.cw=0,this.ch=0,this.present=0,this.dropped=0,this.skipped=0,this.closedTotal=0,this.pw=[],this.refreshHz=0,this._raf=0,this._rafT=0,this._deltas=[],this.clock=null,this.frameDur=1/30,this.onFirst=null,this.running=!1,this.firstDrawn=!1,this.onFrame=null,this.maxOut=16,this.lastDrawTs=-1,this.ro=null,this.dpr=Math.min(2,window.devicePixelRatio||1),this._tick=this._tick.bind(this)}setVideo(t,e,i,s){this.vw=t,this.vh=e,this.rot=i||0,this.frameDur=s>0?1/s:1/30,this._layout()}observe(t){window.ResizeObserver&&(this.ro=new ResizeObserver(()=>this._layout()),this.ro.observe(t)),this.box=t}_layout(){if(!this.vw)return;let t=this.rot===90||this.rot===270,e=t?this.vh:this.vw,i=t?this.vw:this.vh,s=this.box?this.box.getBoundingClientRect():null,o=e,a=i;if(s&&s.width>0&&s.height>0){let c=Math.min(1,s.width*this.dpr/e,s.height*this.dpr/i);c<1&&(o=Math.max(2,Math.round(e*c)),a=Math.max(2,Math.round(i*c)))}o=Math.min(o,3840),a=Math.min(a,3840),(o!==this.cw||a!==this.ch)&&(this.cw=this.canvas.width=o,this.ch=this.canvas.height=a,this.lastDrawTs=-1,this.redraw())}push(t){this.q.push(t)}get queued(){return this.q.length}clear(){for(let t of this.q)this._close(t);this.q=[]}_close(t){try{t.close()}catch{}this.closedTotal++}start(t){this.clock=t,this.running||(this.running=!0,this._raf=requestAnimationFrame(this._tick))}stop(){this.running=!1,cancelAnimationFrame(this._raf)}_draw(t){let e=this.g,i=this.cw,s=this.ch;e.setTransform(1,0,0,1,0,0),this.rot===90?e.setTransform(0,1,-1,0,i,0):this.rot===180?e.setTransform(-1,0,0,-1,i,s):this.rot===270&&e.setTransform(0,-1,1,0,0,s);let o=this.rot===90||this.rot===270;e.drawImage(t,0,0,o?s:i,o?i:s),this.lastDrawTs=t.timestamp}redraw(){if(this.last)try{this._draw(this.last)}catch{}}_tick(t){if(this.running){if(this._raf=requestAnimationFrame(this._tick),this._rafT){let e=t-this._rafT;if(e>2&&e<100&&(this._deltas.push(e),this._deltas.length>90)){this._deltas.shift();let i=this._deltas.slice().sort((s,o)=>s-o);this.refreshHz=Math.round(1e3/i[i.length>>1])}}this._rafT=t,this.step(this.clock?this.clock.now():0)}}step(t,e){let i=this.q,s=-1,o=t*1e6,a=Math.max(2/Math.max(30,this.refreshHz||60),this.frameDur*2)*1e6;for(let d=0;d<i.length&&i[d].timestamp<=o+1e3;d++)s=d;if(s<0)return!1;for(let d=0;d<s;d++)o-i[d].timestamp>a?this.dropped++:this.skipped++,this._close(i[d]);let c=i[s];if(i.splice(0,s+1),!e&&c.timestamp!==this.lastDrawTs){try{this._draw(c),this.present++,this.pw.push(performance.now()),this.pw.length>240&&this.pw.shift()}catch{}this.firstDrawn||(this.firstDrawn=!0,this.onFirst&&this.onFirst())}return this.last&&this._close(this.last),this.last=c,this.onFrame&&this.onFrame(c.timestamp/1e6),!0}presentFps(){let t=performance.now(),e=0;for(let i=this.pw.length-1;i>=0&&t-this.pw[i]<1e3;i--)e++;return e}destroy(){this.stop(),this.clear(),this.last&&(this._close(this.last),this.last=null),this.ro&&this.ro.disconnect()}};var $t=2*1024*1024,Ct=class{constructor(t,e,i={}){this.L=t,this.m=e,this.mobile=!!i.mobile,this.getT=i.getT,this.getGen=i.getGen,this.fly={video:0,audio:0},this.timer=0,this.ahead=0,this.lastPlan=null,this.paused=!1}start(){this.stop(),this.timer=setInterval(()=>this.tick(),300),this.tick()}stop(){clearInterval(this.timer),this.timer=0}bitrate(){let t=this.m.video,e=this.m.audio;return(t?t.bitrate:0)+(e?e.bitrate:0)}aheadSec(){let t=this.mobile?6:8,e=this.bitrate(),i=this.L.rx.rate(performance.now(),8e3);if(i!=null&&e>0){let o=i*8/e;o<1.2?t*=2.5:o<2.5&&(t*=1.6)}e>6e7&&!this.mobile&&(t=Math.max(t,10)),t=Math.min(30,t);let s=this.L.budget*.55;return e>0&&(t=Math.min(t,s*8/e)),Math.max(2,t)}limits(){let t=this.bitrate();return this.mobile?{video:3,audio:1}:{video:t>8e7?6:5,audio:t>4e7?2:1}}bufferedEnd(t,e){if(!t||!t.samples)return e;let i=G(t,e),s=e,o=Math.max(1,Math.floor(t.fps/4)||4);for(;i<t.samples;i+=o){let a=t.off[i],c=a+t.sizes[i]-1;if(!this.L.has(a,c))break;s=(t.dts[i]-t.shift)/t.timescale}return i>=t.samples?t.durationSec:s}tick(){if(this.paused||this.L.destroyed)return;let t=this.getT(),e=this.getGen();this.L.tuneBudget(),this.ahead=this.aheadSec();let i=this.limits(),s=[[\"video\",this.m.video],[\"audio\",this.m.audio]];for(let[o,a]of s){if(!a||!a.samples)continue;let c=G(a,t),d=Math.min(a.samples-1,G(a,t+this.ahead)),[n,l]=X(a,c,d);o===\"video\"&&this.L.setPlayPos(n);let u=Math.max(1,l-n);for(let f=n;f<=l&&this.fly[o]<i[o];f+=$t){let p=Math.min(l,f+$t-1);if(this.L.has(f,p))continue;let k=(f-n)/u,b=k*this.ahead,_=b<1.5?E.PLAY:b<this.ahead*.7?E.AHEAD:E.FAR;this.fly[o]++,this.L.prefetch(f,p,{prio:_,gen:e,cls:0}).then(()=>{this.fly[o]--},()=>{this.fly[o]--})}}}};var Lt=r=>new Promise(t=>setTimeout(t,r)),Qt=class{constructor(){this.base=0,this.t0=0,this.rate=1,this.running=!1}now(){return this.running?this.base+(performance.now()-this.t0)/1e3*this.rate:this.base}set(t){this.base=t,this.t0=performance.now()}start(){this.running||(this.set(this.base),this.running=!0)}stop(){this.base=this.now(),this.running=!1}setRate(t){this.base=this.now(),this.t0=performance.now(),this.rate=t}nudge(t){this.base+=t}},fe=[96e3,88200,64e3,48e3,44100,32e3,24e3,22050,16e3,12e3,11025,8e3,7350];function pe(r,t){let e=r[0]>>3,i=(r[0]&7)<<1|r[1]>>7,s=r[1]>>3&15,o=t+7;return new Uint8Array([255,241,e-1<<6|i<<2|s>>2,(s&3)<<6|o>>11,o>>3&255,(o&7)<<5|31,252])}var Nt=r=>fe[(r[0]&7)<<1|r[1]>>7]||44100,_t=class{constructor(t){this.c=t,this.L=t.loader,this.m=t.mp4,this.tl=t.tl,this.o=t.opts,this.emit=t.emit,this.v=this.m.video,this.a=this.m.audio,this.duration=this.m.duration,this.gen=0,this.destroyed=!1,this.state=\"init\",this.wantPlay=!1,this.clock=new Qt,this.vr=new Pt(t.canvas),this.vr.observe(t.box),this.vdec=null,this.adec=null,this.vcfg=null,this.hw=\"\",this.audio=t.audio,this.audioMode=\"none\",this.audioReason=\"\",this.adts=!1,this.audioBase=0,this.audioActive=!1,this.target=0,this.held=null,this.preroll=null,this.lastOutTs=0,this.videoEnded=!1,this.audioEnded=!1,this.inWin=[],this.outWin=[],this.vcur=0,this.acur=0,this.stall={n:0,ms:0,since:0,need:.6},this.ready=!1,this.errCount=0,this.minFrames=4,this.vmax=10,this.sched=null,this.mon=0,this.lsz=this.v?this.v.configType===\"avcC\"?(this.v.config[4]&3)+1:this.v.info.lengthSize||4:4,this.hevc=!!this.v&&this.v.configType===\"hvcC\",this.fps=this.v?this.v.fps:0,this.seeks=[],this.lastSeekAt=0,this.audioStallSince=0}setState(t){this.state!==t&&(this.state=t,this.emit(\"state\",t))}currentTime(){return Math.min(this.duration||1e9,Math.max(0,this.clock.now()))}async init(){let t=this.v,e=this.tl;if(!t)throw this._err(\"\\u6CA1\\u6709\\u89C6\\u9891\\u8F68\\u9053\",\"no-video\");if(typeof VideoDecoder>\"u\"||typeof EncodedVideoChunk>\"u\")throw this._err(\"\\u6D4F\\u89C8\\u5668\\u4E0D\\u652F\\u6301 WebCodecs\",\"no-webcodecs\");let i=t.rotation===90||t.rotation===270,s=Math.round(t.width),o=Math.round(t.height);this.vr.setVideo(s,o,t.rotation,t.fps),this.vmax=Math.max(6,Math.min(this.o.mobile?8:14,Math.floor((this.o.mobile?160:360)*1048576/Math.max(1,s*o*1.5)))),this.minFrames=t.fps>90?8:4;let a=Math.max(0,Math.min(this.o.startTime||0,Math.max(0,this.duration-.5)));this.target=a,this.clock.set(a),a>0&&(this.preroll=Math.round(a*1e6));let c=this._initAudio();c.catch(()=>{}),e.begin(\"key\");let d=kt(t,G(t,a)),n=await this._readFirst(d<0?0:d,this.gen);e.end(\"key\",\"\\u5173\\u952E\\u5E27 #\"+n.i+\"\\uFF0C\"+(n.bytes/1024).toFixed(0)+\" KB\\uFF0C\\u53C2\\u6570\\u96C6\\u6765\\u81EA \"+t.configType),e.begin(\"dec\");let l=this._videoConfigs(s,o),u=null,f=!1;for(let p of l){let k=null;try{k=await VideoDecoder.isConfigSupported(p)}catch(b){u=b;continue}if(!k||!k.supported){u=this._err(\"\\u89E3\\u7801\\u5668\\u4E0D\\u652F\\u6301 \"+t.codec+\"\\uFF08\"+(p.hardwareAcceleration||\"default\")+\"\\uFF09\",\"codec-unsupported\");continue}try{await this._startVideo(p,n),f=!0,this.hw=p.hardwareAcceleration;break}catch(b){u=b,this._killVideo(),e.ev(\"video-config-failed\",p.hardwareAcceleration+\": \"+(b&&b.message))}}if(!f)throw u||this._err(\"\\u6CA1\\u6709\\u53EF\\u7528\\u7684\\u89C6\\u9891\\u89E3\\u7801\\u914D\\u7F6E\",\"codec-unsupported\");await c,e.note(\"dec\",\"video=\"+this.hw+\"\\uFF0Caudio=\"+this.audioMode+(this.audioReason?\"\\uFF08\"+this.audioReason+\"\\uFF09\":\"\")),this.sched=new Ct(this.L,this.m,{mobile:this.o.mobile,getT:()=>this.clock.now(),getGen:()=>this.gen}),this.sched.start(),this.mon=setInterval(()=>this._monitor(),80),this.vr.start(this.clock),this._bindVis(),this.ready=!0,this.setState(\"ready\"),this.audioActive&&(this.audio.setVolume(this.o.volume,this.o.muted),this.audio.setUserRate(this.o.rate||1)),this._feedVideo(this.gen,n.i,n),this._feedAudio(this.gen,a)}_err(t,e){let i=new Error(t);return i.code=e,i}_videoConfigs(t,e){let i={codec:this.v.codec,codedWidth:t,codedHeight:e,optimizeForLatency:!0};return this.v.config&&(this.v.configType===\"avcC\"||this.v.configType===\"hvcC\")&&(i.description=this.v.config),[{...i,hardwareAcceleration:\"prefer-hardware\"},{...i,hardwareAcceleration:\"no-preference\"},{...i,hardwareAcceleration:\"prefer-software\"}]}async _readFirst(t,e){let i=this.v;for(let s=0;s<4;s++){let o=t,a=0;for(;o<i.samples&&(o-t<12||a<256*1024)&&a<3*1024*1024;)a+=i.sizes[o++];o=Math.max(t,o-1);let[c,d]=X(i,t,o),n=this.a?this._readAudioFirst(this.target):null,l=await this.L.read(c,d,{prio:E.KEY,cls:1,gen:e});n&&n.catch(()=>{});let u=l.subarray(i.off[t]-c,i.off[t]-c+i.sizes[t]);if(!i.sync[t]||Kt(u,this.lsz,this.hevc)||!(this.hevc||i.configType===\"avcC\"))return{i:t,i1:o,a:c,b:d,buf:l,bytes:l.length};let f=Yt(i,t);if(this.tl.ev(\"not-random-access\",\"#\"+t),f<0)return{i:t,i1:o,a:c,b:d,buf:l,bytes:l.length};t=f}throw this._err(\"\\u627E\\u4E0D\\u5230\\u53EF\\u89E3\\u7801\\u7684\\u5173\\u952E\\u5E27\",\"no-keyframe\")}_readAudioFirst(t){let e=this.a;if(!e||!e.samples)return null;let i=G(e,t),s=Math.min(e.samples-1,i+Math.ceil(.8*e.timescale/Math.max(1,e.lastDelta||1024))),[o,a]=X(e,i,s);return this.L.read(o,a,{prio:E.AUDIO0,cls:1,gen:this.gen})}_startVideo(t,e){return new Promise((i,s)=>{this.vcfg=t;let o=!1,a=0,c=d=>{o||(o=!0,clearTimeout(a),d?s(d):i())};this._firstCb=()=>c(null),this.vdec=new VideoDecoder({output:d=>this._onFrame(d),error:d=>{o?this._onVideoError(d):c(d)}});try{this.vdec.configure(t)}catch(d){c(d);return}a=setTimeout(()=>c(this._err(\"\\u9996\\u5E27\\u89E3\\u7801\\u8D85\\u65F6\\uFF088 \\u79D2\\u5185\\u89E3\\u7801\\u5668\\u6CA1\\u6709\\u8F93\\u51FA\\u753B\\u9762\\uFF09\",\"decode-timeout\")),8e3),this.tl.end(\"dec\"),this.tl.begin(\"frame\"),this._decodeBatch(e.buf,e.a,e.i,e.i1),this.vcur=e.i1+1,e.i1+1>=this.v.samples&&this.vdec.flush().catch(()=>{})}).then(()=>{this._firstCb=null})}_killVideo(){try{this.vdec&&this.vdec.state!==\"closed\"&&this.vdec.close()}catch{}if(this.vdec=null,this.vr.clear(),this.held){try{this.held.close()}catch{}this.held=null}}async _initAudio(){let t=this.a;if(!t){this.audioMode=\"none\",this.audioReason=\"\\u65E0\\u97F3\\u8F68\";return}if(!this.audio||this.audio.failed){this.audioMode=\"none\",this.audioReason=this.audio&&this.audio.failed&&this.audio.failed.message||\"\\u97F3\\u9891\\u8F93\\u51FA\\u4E0D\\u53EF\\u7528\",this.audioDead=this.audioReason;return}if(typeof AudioDecoder>\"u\"||typeof EncodedAudioChunk>\"u\"){this.audioMode=\"none\",this.audioReason=\"\\u6D4F\\u89C8\\u5668\\u4E0D\\u652F\\u6301 AudioDecoder\",this.audioDead=this.audioReason;return}if(!t.asc||!/^mp4a\\.40\\./.test(t.codec)){this.audioMode=\"none\",this.audioReason=\"\\u97F3\\u9891\\u7F16\\u7801 \"+(t.codec||t.entryType)+\" \\u6682\\u4E0D\\u652F\\u6301 WebCodecs\",this.audioDead=this.audioReason;return}try{await this.audio.init(t.sampleRate||Nt(t.asc)),await this._configAudio(!1),this.audioMode=this.adts?\"adts\":\"raw\",this.audioActive=!0}catch(e){this.audioMode=\"none\",this.audioReason=e&&e.message||String(e),this.audioDead=this.audioReason,this.audioActive=!1}}async _configAudio(t){let e=this.a,i=e.sampleRate||Nt(e.asc),s=e.channels||2,o=t?{codec:e.codec,sampleRate:i,numberOfChannels:s}:{codec:e.codec,sampleRate:i,numberOfChannels:s,description:e.asc},a=await AudioDecoder.isConfigSupported(o);if(!a||!a.supported)throw this._err(\"AudioDecoder \\u4E0D\\u652F\\u6301 \"+e.codec+(t?\"\\uFF08ADTS\\uFF09\":\"\"),\"audio-unsupported\");if(this.adec&&this.adec.state!==\"closed\")try{this.adec.close()}catch{}this.adts=t,this.adec=new AudioDecoder({output:c=>this._onAudio(c),error:c=>this._onAudioError(c)}),this.adec.configure(o)}_decodeBatch(t,e,i,s){let o=this.v;for(let a=i;a<=s;a++){if(!this.vdec||this.vdec.state!==\"configured\")return;let c=o.off[a]-e;try{this.vdec.decode(new EncodedVideoChunk({type:o.sync[a]?\"key\":\"delta\",timestamp:Math.round(Wt(o,a)*1e6),duration:Math.round(jt(o,a)*1e6),data:t.subarray(c,c+o.sizes[a])})),this.inWin.push(performance.now())}catch(d){this._onVideoError(d);return}}this.inWin.length>600&&this.inWin.splice(0,this.inWin.length-600)}_onFrame(t){if(this.outWin.push(performance.now()),this.outWin.length>600&&this.outWin.shift(),this.lastOutTs=t.timestamp,this.preroll!=null){if(t.timestamp<this.preroll-this.vr.frameDur*5e5){if(this.held)try{this.held.close()}catch{}this.held=t,this._firstCb&&this._firstCb();return}this.preroll=null,this.held&&(this.vr.push(this.held),this.held=null)}this.vr.push(t),this._firstCb&&(this.clock.now()<t.timestamp/1e6&&!this.clock.running&&this.clock.set(t.timestamp/1e6),this._firstCb())}_onVideoError(t){if(this.destroyed)return;this.tl.ev(\"video-error\",t&&t.message),this.errCount++;let e=performance.now();this.errCount<=2&&e-(this._lastRecover||0)>1500?(this._lastRecover=e,this._recoverVideo().catch(i=>this.emit(\"fatal\",i))):this.emit(\"fatal\",this._err(\"\\u89C6\\u9891\\u89E3\\u7801\\u51FA\\u9519\\uFF1A\"+(t&&t.message||t),\"decode-error\"))}async _recoverVideo(){let t=this.currentTime();this._killVideo();let e=this.vcfg;this.vdec=new VideoDecoder({output:i=>this._onFrame(i),error:i=>this._onVideoError(i)}),this.vdec.configure(e),this._restart(t,!0)}async _feedVideo(t,e,i){let s=this.v,o=e+(i?i.i1-e+1:0),a=null,c=()=>{if(o>=s.samples)return null;let d=o,n=0,l=this.v.bitrate>6e7?4*1048576:2*1048576;for(;d<s.samples&&n<l&&d-o<240;)n+=s.sizes[d++];d--;let[u,f]=X(s,o,d),p=Ht(s,o)-this.clock.now(),k=this.L.read(u,f,{prio:p<1.5?E.PLAY:E.AHEAD,cls:0,gen:t}),b={i0:o,i1:d,a:u,p:k};return o=d+1,b};for(a=c();!this.destroyed&&t===this.gen;){if(!a){this.videoEnded=!0;try{await this.vdec.flush()}catch{}this.held&&t===this.gen&&(this.vr.push(this.held),this.held=null);return}let d;try{d=await a.p}catch(l){if(t!==this.gen||this.destroyed)return;let u=X(s,a.i0,a.i1);if(this.emit(\"io-error\",l),await Lt(500),t!==this.gen||this.destroyed)return;a={...a,p:this.L.read(u[0],u[1],{prio:E.PLAY,gen:t})};continue}if(t!==this.gen)return;let n=a;for(a=c();!this.destroyed&&t===this.gen&&this.vdec&&(this.vdec.decodeQueueSize>14||this.vr.queued>=this.vmax);)await Lt(this.vr.queued>=this.vmax?6:2);if(this.destroyed||t!==this.gen)return;this._decodeBatch(d,n.a,n.i0,n.i1)}}async _feedAudio(t,e){let i=this.a;if(!i||!this.audioActive||!i.samples)return;let s=Math.max(0,G(i,e)-1),o=null,a=()=>{if(s>=i.samples)return null;let c=s,d=0;for(;c<i.samples&&d<256*1024&&c-s<96;)d+=i.sizes[c++];c--;let[n,l]=X(i,s,c),u={i0:s,i1:c,x:n,p:this.L.read(n,l,{prio:Ht(i,s)-this.clock.now()<1.5?E.AUDIO0:E.AHEAD,cls:0,gen:t})};return s=c+1,u};for(o=a();!this.destroyed&&t===this.gen&&this.audioActive;){if(!o){this.audioEnded=!0;try{await this.adec.flush()}catch{}return}let c;try{c=await o.p}catch{if(t!==this.gen||this.destroyed)return;await Lt(400),o.p=this.L.read(o.x,X(i,o.i0,o.i1)[1],{prio:E.AUDIO0,gen:t});continue}if(t!==this.gen)return;let d=o;for(o=a();!this.destroyed&&t===this.gen&&this.audioActive&&(this.audio.bufferedFrames/this.audio.srcRate>4||this.adec&&this.adec.decodeQueueSize>24);)await Lt(30);if(t!==this.gen||!this.adec||this.adec.state!==\"configured\")return;for(let n=d.i0;n<=d.i1;n++){let l=i.off[n]-d.x,u=c.subarray(l,l+i.sizes[n]);if(this.adts){let f=pe(i.asc,u.length),p=new Uint8Array(f.length+u.length);p.set(f),p.set(u,f.length),u=p}try{this.adec.decode(new EncodedAudioChunk({type:\"key\",timestamp:Math.round(Wt(i,n)*1e6),duration:Math.round(jt(i,n)*1e6),data:u}))}catch(f){this._onAudioError(f);return}}}}_onAudio(t){if(this.destroyed||!this.audioActive){try{t.close()}catch{}return}let e=t.timestamp/1e6,i=0;if(!this.audioPushed){if(e+t.duration/1e6<=this.target){try{t.close()}catch{}return}i=Math.max(0,Math.round((this.target-e)*t.sampleRate)),this.audioBase=Math.max(e,this.target),this.audioPushed=!0}this.audioOk=!0,this.audioErrN=0,this.audio.push(t,i)}async _onAudioError(t){if(!this.destroyed&&(this.tl.ev(\"audio-error\",t&&t.message),!this._audioRecovering)){this._audioRecovering=!0;try{if(!this.adts&&/^mp4a\\.40\\./.test(this.a.codec))await this._configAudio(!0),this.audioMode=\"adts\",this._restartAudio(this.currentTime()),this.emit(\"audio-recovered\",\"adts\");else throw t}catch(e){this.audioActive=!1,this.audioMode=\"none\",this.audioDead=e&&e.message||\"\\u97F3\\u9891\\u89E3\\u7801\\u5931\\u8D25\",this.audioReason=this.audioDead;try{this.audio.play(!1)}catch{}this.emit(\"audio-dead\",this.audioDead)}finally{this._audioRecovering=!1}}}_restartAudio(t){this.audioPushed=!1,this.audioEnded=!1,this.audio.clear(),this._restart(t,!1)}play(){this.wantPlay=!0,this.emit(\"want\",!0),(this.state===\"ready\"||this.state===\"paused\"||this.state===\"ended\")&&this._startOrWait()}pause(){this.wantPlay=!1,this.emit(\"want\",!1),this.clock.running&&this.clock.stop(),this.audioActive&&this.audio.play(!1),this.state!==\"init\"&&this.setState(this.state===\"ended\"?\"ended\":\"paused\")}_canStart(){let t=this.clock.now(),e=this.vr.queued>=Math.min(this.minFrames,this.vmax>>1)||this.videoEnded&&this.vr.queued>=1||t>=this.duration-.1,i=this.sched?this.sched.bufferedEnd(this.v,t)-t:99,s=i>=Math.min(this.stall.need,2)||this.videoEnded||this.sched==null||i>=this.duration-t-.05,o=!this.audioActive||this.audioEnded||this.audio.bufferedFrames/this.audio.srcRate>=.25||!this.a||t>=this.duration-.1;return e&&s&&o}_startOrWait(){if(this.state===\"ended\"){this.seek(0);return}if(!this.wantPlay){this.state!==\"paused\"&&this.setState(\"seeking\");return}this._canStart()?this._begin():(this.setState(this.state===\"seeking\"?\"seeking\":\"buffering\"),this._stallStart())}_begin(){this.wantPlay&&(this._stallEnd(),this.clock.set(this.clock.now()),this.clock.start(),this.audioActive&&this.audio.play(!0),this.setState(\"playing\"))}_stallStart(){this.stall.since||(this.stall.since=performance.now())}_stallEnd(){this.stall.since&&(this.stall.ms+=performance.now()-this.stall.since,this.stall.since=0)}setVolume(t,e){this.o.volume=t,this.o.muted=e,this.audio&&this.audio.setVolume(t,e)}setRate(t){this.o.rate=t,this.clock.setRate(t),this.audioActive&&this.audio.setUserRate(t)}async seek(t){if(!this.ready){this.o.startTime=t;return}t=Math.max(0,Math.min(t,Math.max(0,this.duration-.05)));let e=performance.now(),i=this.wantPlay;this.clock.stop(),this.audioActive&&this.audio.play(!1),this.target=t,this.clock.set(t),this.setState(\"seeking\"),this.tl.ev(\"seek\",t.toFixed(2)),this._restart(t,!0),this.seeks.push({at:t,t0:e}),this.seeks.length>20&&this.seeks.shift(),this.wantPlay=i}_restart(t,e){let i=++this.gen;if(this.L.cancelStale(i),this.target=t,this.videoEnded=!1,this.audioEnded=!1,this.audioPushed=!1,this.vr.clear(),this.held){try{this.held.close()}catch{}this.held=null}this.preroll=Math.round(t*1e6),this.lastOutTs=0;let s=this.v,o=kt(s,G(s,t));if(o<0&&(o=0),e)try{this.vdec.reset(),this.vdec.configure(this.vcfg)}catch{try{this.vdec=new VideoDecoder({output:c=>this._onFrame(c),error:c=>this._onVideoError(c)}),this.vdec.configure(this.vcfg)}catch(c){this.emit(\"fatal\",c);return}}if(this.audioActive){this.audio.clear();try{this.adec.reset(),this._reconfigAudio()}catch{}}this.L.dropFarFrom(s.off[o],3*1048576,this.L.budget*.6),this._feedVideo(i,o,null),this._feedAudio(i,t),this._startOrWait()}_reconfigAudio(){let t=this.a,e=t.sampleRate||Nt(t.asc),i=t.channels||2;this.adec.configure(this.adts?{codec:t.codec,sampleRate:e,numberOfChannels:i}:{codec:t.codec,sampleRate:e,numberOfChannels:i,description:t.asc})}_monitor(){if(this.destroyed||!this.ready)return;let t=this.clock.now(),e=performance.now();if(this.state===\"playing\"&&this.audioActive&&this.audioPushed&&this.audio.reports){let i=this.audioBase+this.audio.playedSec()-this.audio.latency,s=i-t;this.audio.bufferedFrames>0&&(Math.abs(s)>.12?this.clock.nudge(s):this.clock.nudge(s*.08)),this.audio.bufferedFrames>0&&(this._lastPlayed===this.audio.playedFrames?this.audioStallSince?e-this.audioStallSince>2500&&(this.audioStallSince=e,this.audio.resume().then(o=>{o||(this.audioActive=!1,this.audioDead=\"AudioContext \\u65E0\\u6CD5\\u6062\\u590D\\u8F93\\u51FA\\uFF08\"+(this.audio.ctx&&this.audio.ctx.state)+\"\\uFF09\",this.emit(\"audio-dead\",this.audioDead))})):this.audioStallSince=e:this.audioStallSince=0),this._lastPlayed=this.audio.playedFrames}if(this.state===\"playing\"){if(this.videoEnded&&this.vr.queued===0&&t>=this.duration-.05){this.clock.stop(),this.audioActive&&this.audio.play(!1),this.setState(\"ended\");return}this.vr.queued===0&&!this.videoEnded&&this.lastOutTs/1e6<=t+this.vr.frameDur?this._starveAt?e-this._starveAt>150&&(this._starveAt=0,this._enterBuffering()):this._starveAt=e:this._starveAt=0,this.audioActive&&this.audio.bufferedFrames<=0&&!this.audioEnded&&this.audioPushed&&e-(this._abAt||0)>400?(this._abAt=e,this._audioUnder?e-this._audioUnder>250&&(this._audioUnder=0,this._enterBuffering()):this._audioUnder=e):this.audio.bufferedFrames>0&&(this._audioUnder=0)}else(this.state===\"buffering\"||this.state===\"seeking\")&&this.wantPlay?this._canStart()&&this._begin():this.state===\"seeking\"&&!this.wantPlay&&this.vr.firstDrawn&&this.preroll==null&&this.setState(\"paused\");if(this.state===\"seeking\"&&this.preroll==null&&this.seeks.length){let i=this.seeks[this.seeks.length-1];i.done||(i.done=performance.now()-i.t0,this.emit(\"seeked\",i.done))}}_enterBuffering(){this.state===\"playing\"&&(this.clock.stop(),this.audioActive&&this.audio.play(!1),this.stall.n++,this.stall.need=Math.min(4,1+.5*this.stall.n),this._stallStart(),this.tl.ev(\"buffering\",\"need=\"+this.stall.need),this.setState(\"buffering\"))}_bindVis(){this._vis=()=>{document.hidden?this._hid=setInterval(()=>{this.state===\"playing\"&&this.vr.step(this.clock.now(),!0)},250):(clearInterval(this._hid),this.audioActive&&this.audio&&this.audio.resume(),this.ready&&this.state===\"playing\"&&this.vr.queued===0&&this.seek(this.currentTime()))},document.addEventListener(\"visibilitychange\",this._vis)}bufferedAhead(){return this.sched?this.sched.bufferedEnd(this.v,this.clock.now()):0}bufferedRanges(){let t=this.clock.now(),e=this.bufferedAhead();return e>t?[[t,e]]:[]}stats(){let t=performance.now(),e=o=>{let a=0;for(let c=o.length-1;c>=0&&t-o[c]<1e3;c--)a++;return a},i=this.v,s=this.a;return{engine:\"WebCodecs\",codec:i.codec,hw:this.hw,res:Math.round(i.width)+\"\\xD7\"+Math.round(i.height),rot:i.rotation,fps:i.fps,bitrate:i.bitrate+(s?s.bitrate:0),decIn:e(this.inWin),decOut:e(this.outWin),present:this.vr.presentFps(),refresh:this.vr.refreshHz,dropped:this.vr.dropped,skipped:this.vr.skipped,queued:this.vr.queued,decQ:this.vdec?this.vdec.decodeQueueSize:0,audio:this.audioMode+(this.audioReason?\"\\uFF08\"+this.audioReason+\"\\uFF09\":\"\"),actx:this.audio&&this.audio.ctx?this.audio.ctx.state:\"--\",aBuf:this.audio?this.audio.bufferedFrames/(this.audio.srcRate||1):0,stalls:this.stall.n,stallMs:Math.round(this.stall.ms+(this.stall.since?performance.now()-this.stall.since:0)),ahead:this.bufferedAhead()-this.clock.now(),aheadTarget:this.sched?this.sched.ahead:0,seekMs:this.seeks.length&&this.seeks[this.seeks.length-1].done||null}}destroy(){this.destroyed=!0,this.gen++,clearInterval(this.mon),clearInterval(this._hid),this._vis&&document.removeEventListener(\"visibilitychange\",this._vis),this.sched&&this.sched.stop(),this._killVideo();try{this.adec&&this.adec.state!==\"closed\"&&this.adec.close()}catch{}this.vr.destroy(),this.audio&&this.audio.destroy()}};var gt=r=>new Promise(t=>setTimeout(t,r)),ct=r=>Uint8Array.from(r,t=>t.charCodeAt(0)),A=r=>Uint8Array.of(r>>>24,r>>>16&255,r>>>8&255,r&255),Y=r=>Uint8Array.of(r>>8&255,r&255);var Mt=r=>new Uint8Array(r);function nt(r,...t){let e=8;for(let o of t)e+=o.length;let i=new Uint8Array(e);new DataView(i.buffer).setUint32(0,e),i.set(ct(r),4);let s=8;for(let o of t)i.set(o,s),s+=o.length;return i}var W=(r,t,e,...i)=>nt(r,Uint8Array.of(t,e>>16&255,e>>8&255,e&255),...i);function Jt(r){let t=c=>A(c*65536>>>0),e={0:[1,0,0,1],90:[0,1,-1,0],180:[-1,0,0,-1],270:[0,-1,1,0]}[r]||[1,0,0,1],[i,s,o,a]=e;return Uint8Array.of(...t(i),...t(s),...A(0),...t(o),...t(a),...A(0),...A(0),...A(0),...A(1073741824))}function me(r){let t=nt(\"ftyp\",ct(\"isom\"),A(512),ct(\"isom\"),ct(\"iso6\"),ct(\"mp41\")),e=W(\"mvhd\",0,0,A(0),A(0),A(1e3),A(0),A(65536),Y(256),Y(0),Mt(8),Jt(0),Mt(24),A(2)),i=r.kind===\"video\",s=W(\"tkhd\",0,3,A(0),A(0),A(r.id),A(0),A(0),Mt(8),Y(0),Y(0),Y(i?0:256),Y(0),Jt(i?r.rotation:0),A(i?Math.round(r.width*65536):0),A(i?Math.round(r.height*65536):0)),o=W(\"mdhd\",0,0,A(0),A(0),A(r.timescale),A(0),Y(21956),Y(0)),a=W(\"hdlr\",0,0,A(0),ct(i?\"vide\":\"soun\"),Mt(12),Uint8Array.of(0)),c=i?W(\"vmhd\",0,1,Y(0),Mt(6)):W(\"smhd\",0,0,Y(0),Y(0)),d=nt(\"dinf\",W(\"dref\",0,0,A(1),W(\"url \",0,1))),n=nt(\"stbl\",W(\"stsd\",0,0,A(1),r.entry),W(\"stts\",0,0,A(0)),W(\"stsc\",0,0,A(0)),W(\"stsz\",0,0,A(0),A(0)),W(\"stco\",0,0,A(0))),l=nt(\"trak\",s,nt(\"mdia\",o,a,nt(\"minf\",c,d,n))),u=nt(\"mvex\",W(\"trex\",0,0,A(r.id),A(1),A(0),A(0),A(0))),f=nt(\"moov\",e,l,u),p=new Uint8Array(t.length+f.length);return p.set(t),p.set(f,t.length),p}function ge(r,t,e,i,s,o){let a=e-t+1,c=20+16*a,d=44+c,n=24+d,l=0;for(let b=t;b<=e;b++)l+=r.sizes[b];let u=new Uint8Array(n+8+l),f=new DataView(u.buffer),p=0,k=(b,_)=>{f.setUint32(p,b),u.set(ct(_),p+4),p+=8};k(n,\"moof\"),k(16,\"mfhd\"),f.setUint32(p,0),f.setUint32(p+4,i),p+=8,k(d,\"traf\"),k(16,\"tfhd\"),f.setUint32(p,131072),f.setUint32(p+4,r.id),p+=8,k(20,\"tfdt\"),f.setUint32(p,16777216),f.setUint32(p+4,Math.floor(r.dts[t]/4294967296)),f.setUint32(p+8,r.dts[t]%4294967296>>>0),p+=12,k(c,\"trun\"),f.setUint32(p,16781057),f.setUint32(p+4,a),f.setInt32(p+8,n+8),p+=12;for(let b=t;b<=e;b++){let _=(b+1<r.samples?r.dts[b+1]:r.dts[b]+r.lastDelta)-r.dts[b];f.setUint32(p,_),f.setUint32(p+4,r.sizes[b]),f.setUint32(p+8,r.sync[b]?33554432:16842752),f.setInt32(p+12,r.cts[b]),p+=16}f.setUint32(p,8+l),u.set(ct(\"mdat\"),p+4),p+=8;for(let b=t;b<=e;b++){let _=r.off[b]-o;u.set(s.subarray(_,_+r.sizes[b]),p),p+=r.sizes[b]}return u}var Zt=r=>(r.kind===\"video\"?\"video/mp4\":\"audio/mp4\")+'; codecs=\"'+r.codec+'\"',Ft=class{constructor(t){this.c=t,this.L=t.loader,this.m=t.mp4,this.tl=t.tl,this.o=t.opts,this.emit=t.emit,this.video=t.video,this.duration=this.m.duration,this.gen=0,this.destroyed=!1,this.state=\"init\",this.wantPlay=!1,this.sbs={},this.cur={},this.done={},this.seq=1,this.ms=null,this.url=\"\",this.stalls=0,this.stallMs=0,this.waitAt=0,this.ready=!1,this.seekMs=null}setState(t){this.state!==t&&(this.state=t,this.emit(\"state\",t))}currentTime(){return this.video.currentTime||0}async init(){let t=[this.m.video,this.m.audio].filter(Boolean),e=this.video;if(!window.MediaSource)throw Object.assign(new Error(\"\\u6D4F\\u89C8\\u5668\\u4E0D\\u652F\\u6301 MediaSource\\uFF08MSE\\uFF09\"),{code:\"no-mse\"});let i=t.filter(a=>!MediaSource.isTypeSupported(Zt(a)));for(let a of i){if(a.kind===\"video\")throw Object.assign(new Error(\"MSE \\u4E0D\\u652F\\u6301\\u8BE5\\u89C6\\u9891\\u7F16\\u7801\\uFF1A\"+a.codec+(a.info.profile?\"\\uFF08HEVC \"+a.info.profile+\"\\uFF0C\"+a.info.bitDepth+\"-bit\\uFF09\":\"\")),{code:\"mse-codec\"});this.audioSkipped=a.codec}let s=t.filter(a=>!i.includes(a));this.ms=new MediaSource,this.url=URL.createObjectURL(this.ms),e.src=this.url,await new Promise((a,c)=>{this.ms.addEventListener(\"sourceopen\",a,{once:!0}),setTimeout(()=>c(Object.assign(new Error(\"MediaSource \\u6253\\u5F00\\u8D85\\u65F6\"),{code:\"mse-open\"})),8e3)}),this.ms.duration=this.duration;for(let a of s){let c=this.ms.addSourceBuffer(Zt(a));c.mode=\"segments\",c.timestampOffset=-a.shift/a.timescale,this.sbs[a.kind]={sb:c,t:a},this.cur[a.kind]=0,c.addEventListener(\"error\",()=>this.emit(\"fatal\",Object.assign(new Error(\"SourceBuffer \\u8FFD\\u52A0\\u51FA\\u9519\\uFF08\"+a.kind+\"\\uFF0C\"+a.codec+\"\\uFF09\"),{code:\"sourcebuffer-error\"})))}for(let a of Object.keys(this.sbs))await this._append(this.sbs[a].sb,me(this.sbs[a].t));this._bind();let o=Math.max(0,Math.min(this.o.startTime||0,Math.max(0,this.duration-.5)));this._seekCursors(o),this.pumps=Object.keys(this.sbs).map(a=>this._pump(a,this.gen)),await this._waitBuffered(o,8e3),o>0&&(e.currentTime=o),e.volume=this.o.volume,e.muted=!!this.o.muted,e.playbackRate=this.o.rate||1,this.ready=!0,this.setState(\"ready\")}_seekCursors(t){for(let e of Object.keys(this.sbs)){let i=this.sbs[e].t,s=G(i,t+i.shift/i.timescale*0);e===\"video\"?(s=kt(i,s),s<0&&(s=0)):s=Math.max(0,s-1),this.cur[e]=s,this.done[e]=!1}}_append(t,e){return new Promise((i,s)=>{let o=()=>{t.removeEventListener(\"error\",a),i()},a=()=>{t.removeEventListener(\"updateend\",o),s(new Error(\"appendBuffer \\u5931\\u8D25\"))};t.addEventListener(\"updateend\",o,{once:!0}),t.addEventListener(\"error\",a,{once:!0});try{t.appendBuffer(e)}catch(c){t.removeEventListener(\"updateend\",o),t.removeEventListener(\"error\",a),s(c)}})}_bufEnd(t,e){let i=this.sbs[t].sb.buffered;for(let s=0;s<i.length;s++)if(i.start(s)<=e+.3&&i.end(s)>=e)return i.end(s);return e}async _waitBuffered(t,e){let i=performance.now();for(;performance.now()-i<e&&!this.destroyed;){if(Object.keys(this.sbs).every(o=>this._bufEnd(o,t)-t>=Math.min(1,this.duration-t-.1)||this.done[o]))return;await gt(40)}throw Object.assign(new Error(\"MSE \\u7B49\\u5F85\\u6570\\u636E\\u8D85\\u65F6\"),{code:\"mse-data-timeout\"})}async _remove(t,e,i){i<=e||t.updating||await new Promise(s=>{t.addEventListener(\"updateend\",s,{once:!0});try{t.remove(e,i)}catch{s()}})}async _pump(t,e){let{sb:i,t:s}=this.sbs[t],o=this.o.mobile?8:14;for(;!this.destroyed&&e===this.gen;){let a=this.currentTime();if(this.cur[t]>=s.samples){if(this.done[t]=!0,Object.keys(this.sbs).every(_=>this.done[_])&&this.ms.readyState===\"open\")try{this.ms.endOfStream()}catch{}await gt(300);continue}if(this._bufEnd(t,a)-a>o||i.updating){await gt(200);continue}let c=this.cur[t],d=c,n=0,l=0,u=1;for(;d<s.samples&&d-c<(t===\"video\"?360:96)&&n<6*1048576&&(n+=s.sizes[d],l+=(s.lastDelta||1)/s.timescale,d++,!(t===\"video\"&&d<s.samples&&s.sync[d]&&(s.dts[d]-s.dts[c])/s.timescale>=u||t===\"audio\"&&(s.dts[Math.min(d,s.samples-1)]-s.dts[c])/s.timescale>=u)););d--;let[f,p]=X(s,c,d),k;try{k=await this.L.read(f,p,{prio:this._bufEnd(t,a)-a<1.5?E.PLAY:E.AHEAD,gen:e})}catch(_){if(e!==this.gen||this.destroyed)return;this.emit(\"io-error\",_),await gt(500);continue}if(e!==this.gen||this.destroyed)return;let b=ge(s,c,d,this.seq++,k,f);try{await this._append(i,b)}catch(_){if(e!==this.gen)return;if(_&&_.name===\"QuotaExceededError\"){await this._remove(i,0,Math.max(0,a-5)),await gt(100);continue}this.emit(\"fatal\",Object.assign(new Error(\"\\u8FFD\\u52A0\\u5A92\\u4F53\\u7247\\u6BB5\\u5931\\u8D25\\uFF08\"+t+\"\\uFF09\\uFF1A\"+(_&&_.message||_)),{code:\"sourcebuffer-error\"}));return}e===this.gen&&(this.cur[t]=d+1),a>40&&this._remove(i,0,a-30).catch(()=>{})}}_bind(){let t=this.video;this.ev={waiting:()=>{this.state===\"playing\"&&(this.stalls++,this.waitAt=performance.now(),this.setState(\"buffering\"))},playing:()=>{this.waitAt&&(this.stallMs+=performance.now()-this.waitAt,this.waitAt=0),this.setState(\"playing\")},pause:()=>{!t.ended&&this.state!==\"seeking\"&&this.setState(\"paused\")},ended:()=>this.setState(\"ended\"),seeking:()=>this._onSeeking(),seeked:()=>{this._seekT0&&(this.seekMs=performance.now()-this._seekT0,this._seekT0=0,this.emit(\"seeked\",this.seekMs)),this.setState(t.paused?\"paused\":\"playing\")},error:()=>{let e=t.error;this.emit(\"fatal\",Object.assign(new Error(\"\\u5A92\\u4F53\\u5143\\u7D20\\u62A5\\u9519\\uFF1A\"+(e?e.message||\"code \"+e.code:\"\\u672A\\u77E5\")),{code:\"media-error\"}))}};for(let e in this.ev)t.addEventListener(e,this.ev[e])}_onSeeking(){let t=this.currentTime();if(this._seekT0=performance.now(),this.setState(\"seeking\"),Object.keys(this.sbs).every(o=>this._bufEnd(o,t)>t+.05))return;let i=++this.gen;this.L.cancelStale(i),this._seekCursors(t);let s=Object.keys(this.sbs);(async()=>{for(let o of s){let a=this.sbs[o].sb;for(;a.updating;)await gt(10);this._remove(a,0,Math.max(0,t-15)).catch(()=>{})}this.pumps=s.map(o=>this._pump(o,i))})()}play(){this.wantPlay=!0;let t=this.video.play();t&&t.catch&&t.catch(e=>{e&&e.name===\"NotAllowedError\"?(this.wantPlay=!1,this.setState(\"paused\"),this.emit(\"need-gesture\")):e&&e.name!==\"AbortError\"&&this.emit(\"fatal\",Object.assign(e,{code:\"play-failed\"}))}),this._watchPicture()}pause(){this.wantPlay=!1,this.video.pause()}seek(t){this.video.currentTime=Math.max(0,Math.min(t,this.duration))}setVolume(t,e){this.video.volume=t,this.video.muted=!!e}setRate(t){this.video.playbackRate=t}_watchPicture(){if(this._pic||!this.m.video)return;let t=this.video,e=t.currentTime;this._pic=setTimeout(()=>{if(this._pic=0,this.destroyed||t.paused)return;let i=t.getVideoPlaybackQuality?t.getVideoPlaybackQuality():null,s=i?i.totalVideoFrames:t.videoWidth?1:0;if(t.currentTime-e>1&&(!t.videoWidth||s===0)){let o=this.m.video;this.emit(\"fatal\",Object.assign(new Error(\"\\u6709\\u58F0\\u97F3\\u4F46\\u89E3\\u7801\\u5668\\u6CA1\\u6709\\u8F93\\u51FA\\u4EFB\\u4F55\\u753B\\u9762\\uFF08\"+o.codec+(o.info.profile?\"\\uFF0CHEVC \"+o.info.profile+\" \"+o.info.bitDepth+\"-bit\":\"\")+\"\\uFF09\\uFF1A\\u5F53\\u524D\\u8BBE\\u5907 / \\u6D4F\\u89C8\\u5668\\u4E0D\\u80FD\\u89E3\\u7801\\u8BE5\\u89C6\\u9891\\u7F16\\u7801\"),{code:\"mse-black\"}))}},2500)}bufferedRanges(){let t=this.sbs.video?\"video\":Object.keys(this.sbs)[0];if(!t)return[];let e=this.sbs[t].sb.buffered,i=[];for(let s=0;s<e.length;s++)i.push([e.start(s),e.end(s)]);return i}stats(){let t=this.video,e=t.getVideoPlaybackQuality?t.getVideoPlaybackQuality():null,i=this.m.video;return{engine:\"MSE\",codec:i?i.codec:\"\",hw:\"\\u6D4F\\u89C8\\u5668\\u51B3\\u5B9A\",res:i?Math.round(i.width)+\"\\xD7\"+Math.round(i.height):\"\",fps:i?i.fps:0,bitrate:(i?i.bitrate:0)+(this.m.audio?this.m.audio.bitrate:0),decOut:null,present:null,dropped:e?e.droppedVideoFrames:0,skipped:0,queued:0,decQ:0,audio:this.audioSkipped?\"\\u4E0D\\u652F\\u6301\\uFF1A\"+this.audioSkipped:\"MSE\",actx:\"--\",aBuf:0,stalls:this.stalls,stallMs:Math.round(this.stallMs),ahead:Math.max(0,this._bufAhead()),seekMs:this.seekMs,frames:e?e.totalVideoFrames:null}}_bufAhead(){let t=this.currentTime(),e=this.sbs.video?\"video\":Object.keys(this.sbs)[0];return e?this._bufEnd(e,t)-t:0}destroy(){this.destroyed=!0,this.gen++,clearTimeout(this._pic);let t=this.video;for(let e in this.ev||{})t.removeEventListener(e,this.ev[e]);try{t.pause(),t.removeAttribute(\"src\"),t.load()}catch{}try{this.ms&&this.ms.readyState===\"open\"&&this.ms.endOfStream()}catch{}this.url&&URL.revokeObjectURL(this.url),this.sbs={}}},Ut=class{constructor(t){this.c=t,this.video=t.video,this.o=t.opts,this.emit=t.emit,this.tl=t.tl,this.state=\"init\",this.duration=0,this.wantPlay=!1,this.stalls=0,this.destroyed=!1}setState(t){this.state!==t&&(this.state=t,this.emit(\"state\",t))}currentTime(){return this.video.currentTime||0}async init(){let t=this.video;this.duration=0,t.src=this.c.url,t.preload=\"auto\",this.ev={loadedmetadata:()=>{this.duration=t.duration||0,this.emit(\"duration\",this.duration)},waiting:()=>{this.state===\"playing\"&&(this.stalls++,this.setState(\"buffering\"))},playing:()=>this.setState(\"playing\"),pause:()=>{t.ended||this.setState(\"paused\")},ended:()=>this.setState(\"ended\"),seeking:()=>this.setState(\"seeking\"),seeked:()=>this.setState(t.paused?\"paused\":\"playing\"),error:()=>{let e=t.error;this.emit(\"fatal\",Object.assign(new Error(\"\\u6D4F\\u89C8\\u5668\\u65E0\\u6CD5\\u64AD\\u653E\\u8BE5\\u6587\\u4EF6\\uFF1A\"+(e?e.message||\"code \"+e.code:\"\\u672A\\u77E5\")),{code:\"media-error\"}))}};for(let e in this.ev)t.addEventListener(e,this.ev[e]);await new Promise((e,i)=>{t.addEventListener(\"loadeddata\",e,{once:!0}),t.addEventListener(\"error\",()=>i(Object.assign(new Error(\"\\u6D4F\\u89C8\\u5668\\u4E0D\\u652F\\u6301\\u8BE5\\u89C6\\u9891\\u683C\\u5F0F / \\u7F16\\u7801\"),{code:\"native-unsupported\"})),{once:!0}),setTimeout(()=>i(Object.assign(new Error(\"\\u7B49\\u5F85\\u5A92\\u4F53\\u6570\\u636E\\u8D85\\u65F6\"),{code:\"data-timeout\"})),2e4)}),t.volume=this.o.volume,t.muted=!!this.o.muted,t.playbackRate=this.o.rate||1,this.o.startTime>0&&(t.currentTime=this.o.startTime),this.duration=t.duration||0,this.setState(\"ready\")}play(){this.wantPlay=!0;let t=this.video.play();t&&t.catch&&t.catch(e=>{e&&e.name===\"NotAllowedError\"&&this.emit(\"need-gesture\")})}pause(){this.wantPlay=!1,this.video.pause()}seek(t){this.video.currentTime=t}setVolume(t,e){this.video.volume=t,this.video.muted=!!e}setRate(t){this.video.playbackRate=t}bufferedRanges(){let t=this.video.buffered,e=[];for(let i=0;i<t.length;i++)e.push([t.start(i),t.end(i)]);return e}stats(){let t=this.video,e=t.getVideoPlaybackQuality?t.getVideoPlaybackQuality():null;return{engine:\"\\u539F\\u751F <video>\",codec:\"\",hw:\"\\u6D4F\\u89C8\\u5668\\u51B3\\u5B9A\",res:t.videoWidth+\"\\xD7\"+t.videoHeight,fps:0,bitrate:0,dropped:e?e.droppedVideoFrames:0,skipped:0,queued:0,decQ:0,audio:\"\\u539F\\u751F\",actx:\"--\",aBuf:0,stalls:this.stalls,stallMs:0,ahead:0}}destroy(){this.destroyed=!0;let t=this.video;for(let e in this.ev||{})t.removeEventListener(e,this.ev[e]);try{t.pause(),t.removeAttribute(\"src\"),t.load()}catch{}}};var At=class{constructor(){this.ctx=null,this.node=null,this.gain=null,this.srcRate=48e3,this.playedFrames=0,this.bufferedFrames=0,this.under=0,this.lastReportAt=0,this.ready=!1,this.failed=null,this.volume=1,this.muted=!1,this.playing=!1,this.onPos=null,this.reports=0,this._unlock=null}prepare(){try{let t=window.AudioContext||window.webkitAudioContext;if(!t)throw new Error(\"\\u6D4F\\u89C8\\u5668\\u4E0D\\u652F\\u6301 AudioContext\");this.ctx=new t({latencyHint:\"playback\"}),this.resume();try{let e=this.ctx.createBuffer(1,1,22050),i=this.ctx.createBufferSource();i.buffer=e,i.connect(this.ctx.destination),i.start(0)}catch{}this.ctx.onstatechange=()=>{this.ctx.state!==\"running\"&&this.playing&&this.resume()}}catch(t){this.failed=t}return this}resume(){return this.ctx?this.ctx.state===\"running\"?Promise.resolve(!0):this.ctx.resume().then(()=>this.ctx.state===\"running\",()=>!1):Promise.resolve(!1)}async init(t){if(this.failed||!this.ctx)throw this.failed||new Error(\"AudioContext \\u4E0D\\u53EF\\u7528\");if(this.srcRate=t,!this.ctx.audioWorklet)throw new Error(\"\\u6D4F\\u89C8\\u5668\\u4E0D\\u652F\\u6301 AudioWorklet\");await this.ctx.audioWorklet.addModule(\"/gp-audio-worklet.js\"),this.node=new AudioWorkletNode(this.ctx,\"gp-sink\",{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[2]}),this.gain=this.ctx.createGain(),this.node.connect(this.gain),this.gain.connect(this.ctx.destination),this.node.port.onmessage=e=>{let i=e.data;i.t===\"pos\"&&(this.playedFrames=i.played,this.bufferedFrames=i.buffered,this.under=i.under,this.lastReportAt=this.ctx.currentTime,this.reports++,this.onPos&&this.onPos(i))},this._applyVolume(),this.ready=!0}_applyVolume(){this.gain&&(this.gain.gain.value=this.muted?0:Math.max(0,Math.min(1,this.volume)))}setVolume(t,e){this.volume=t,this.muted=!!e,this._applyVolume()}setRate(t){this.node&&this.node.port.postMessage({t:\"rate\",v:t})}clear(){this.node&&this.node.port.postMessage({t:\"clear\"}),this.playedFrames=0,this.bufferedFrames=0}play(t){this.playing=!!t,this.node&&this.node.port.postMessage({t:\"play\",v:!!t}),t&&this.resume()}playedSec(){let t=this.playedFrames/this.srcRate;if(!this.playing||!this.ctx)return t;let e=Math.max(0,Math.min(.1,this.ctx.currentTime-this.lastReportAt));return t+e*(this.rate||1)}get latency(){return this.ctx&&(this.ctx.outputLatency||this.ctx.baseLatency)||0}push(t,e){try{let i=t.numberOfChannels,s=t.numberOfFrames,o=[];for(let u=0;u<Math.min(i,8);u++){let f=new Float32Array(s);t.copyTo(f,{planeIndex:u,format:\"f32-planar\"}),o.push(f)}let a,c;if(i===1)a=c=o[0];else if(i>=6){a=new Float32Array(s),c=new Float32Array(s);for(let u=0;u<s;u++){let f=o[2][u]*.707,p=o[4][u]*.707,k=o[5][u]*.707;a[u]=(o[0][u]+f+p)*.6,c[u]=(o[1][u]+f+k)*.6}}else a=o[0],c=o[1];let d=e>0?a.subarray(Math.min(s,e)):a,n=e>0?c.subarray(Math.min(s,e)):c;if(!d.length)return 0;this._rateSent||(this._rateSent=!0);let l=[d.slice(),n===d?null:n.slice()];return l[1]||(l[1]=l[0]),this.node.port.postMessage({t:\"data\",ch:l},l[0]===l[1]?[l[0].buffer]:[l[0].buffer,l[1].buffer]),d.length}finally{try{t.close()}catch{}}}setUserRate(t){this.rate=t,this.setRate(t*this.srcRate/(this.ctx?this.ctx.sampleRate:this.srcRate))}destroy(){try{this.play(!1)}catch{}try{this.node&&(this.node.port.onmessage=null,this.node.disconnect())}catch{}try{this.gain&&this.gain.disconnect()}catch{}try{this.ctx&&this.ctx.state!==\"closed\"&&this.ctx.close()}catch{}this.node=null,this.gain=null,this.ctx=null,this.ready=!1}};var ve=[[\"file\",\"1. \\u6587\\u4EF6\\u4FE1\\u606F\\u8BFB\\u53D6\",\"\\u6587\\u4EF6\\u5927\\u5C0F\\u3001\\u5206\\u7247\\u6570\\u91CF\\u3001\\u7F16\\u7801\\u4FE1\\u606F\"],[\"meta\",\"2. MP4 \\u5143\\u6570\\u636E\\u89E3\\u6790\",\"\\u8BFB\\u53D6 moov\\u3001\\u8F68\\u9053\\u548C\\u6837\\u672C\\u8868\"],[\"key\",\"3. \\u9996\\u4E2A\\u5173\\u952E\\u5E27\\u8BFB\\u53D6\",\"\\u53C2\\u6570\\u96C6\\uFF08VPS/SPS/PPS\\uFF09\\u548C\\u9996\\u4E2A\\u968F\\u673A\\u8BBF\\u95EE\\u70B9\"],[\"dec\",\"4. \\u89E3\\u7801\\u5668\\u521D\\u59CB\\u5316\",\"VideoDecoder / AudioDecoder\"],[\"frame\",\"5. \\u9996\\u5E27\\u89E3\\u7801\\u4E0E\\u5448\\u73B0\",\"\\u4ECE\\u6837\\u672C\\u8F93\\u5165\\u5230\\u753B\\u9762\\u663E\\u793A\"]],Et=class{constructor(){this.t0=performance.now(),this.s={},this.events=[]}begin(t,e){this.s[t]={a:performance.now()-this.t0,b:null,note:e||\"\"}}end(t,e){let i=this.s[t]||(this.s[t]={a:performance.now()-this.t0,b:null,note:\"\"});i.b=performance.now()-this.t0,e&&(i.note=e)}fail(t,e){let i=this.s[t]||(this.s[t]={a:performance.now()-this.t0,b:null,note:\"\"});i.err=e,i.b=performance.now()-this.t0}note(t,e){this.s[t]&&(this.s[t].note=e)}ev(t,e){this.events.push({t:Math.round(performance.now()-this.t0),name:t,info:e}),this.events.length>80&&this.events.shift()}total(){let t=this.s.frame;return t&&t.b!=null?t.b:null}rows(){return ve.map(([t,e,i])=>{let s=this.s[t];return{k:t,name:e,desc:i,ms:s&&s.b!=null?Math.round(s.b-s.a):null,running:!!(s&&s.b==null),err:s&&s.err,note:s?s.note:\"\"}})}},vt=r=>r==null||!isFinite(r)?\"--\":(r*8/1e6).toFixed(r*8<1e7?2:1)+\" Mbps\",qt=r=>r==null||!isFinite(r)?\"--\":(r/1048576).toFixed(2)+\" MB/s\",St=r=>r==null?\"--\":(r/1048576).toFixed(1)+\" MB\",Tt=r=>r==null?\"--\":r>=1e3?(r/1e3).toFixed(2)+\" s\":Math.round(r)+\" ms\",Ot=class{constructor(t){this.L=t,this.sw=null,this.worker=null,this.busy=!1,this.timer=0}start(){this.stop(),this.timer=setInterval(()=>this.poll(),1500),this.poll()}stop(){clearInterval(this.timer),this.timer=0}async poll(){if(!this.busy){this.busy=!0;try{let t=navigator.serviceWorker&&navigator.serviceWorker.controller,e=t?new Promise(a=>{let c=setTimeout(()=>{navigator.serviceWorker.removeEventListener(\"message\",d),a(null)},1200);function d(n){n.data&&n.data.t===\"stats\"&&(clearTimeout(c),navigator.serviceWorker.removeEventListener(\"message\",d),a(n.data.v))}navigator.serviceWorker.addEventListener(\"message\",d);try{t.postMessage({t:\"stats\"})}catch{a(null)}}):Promise.resolve(null),i=fetch(\"/api/media-stats?trace=0\",{credentials:\"same-origin\",cache:\"no-store\"}).then(a=>a.ok?a.json():null).catch(()=>null),[s,o]=await Promise.all([e,i]);s&&s.net&&(this.sw=s),o&&(this.worker=o)}finally{this.busy=!1}}}speeds(){let t=performance.now(),e=this.L.snapshot(t),i=this.sw&&this.sw.net,s=this.worker&&this.worker.upstreamSpeed,o=!!(i&&i.rxN),a=navigator.connection||null;return{source:o?\"Service Worker\\uFF08Worker\\u2192\\u6D4F\\u89C8\\u5668\\uFF09\":\"\\u64AD\\u653E\\u5668\\uFF08\\u5B8C\\u6574\\u6709\\u6548\\u8BF7\\u6C42\\uFF09\",now:o?i.rxNow:e.rxNow,avg:o?i.rxAvg:e.rxAvg,peak:o?i.peakRx||null:e.rxPeak,validBytes:o?i.rxB:e.rxTotal,cacheNow:e.cacheNow!=null?e.cacheNow:i?i.cacheNow:null,upstream:s&&s.avgBps?s.avgBps:null,upstreamPeak:s&&s.peakBps?s.peakBps:null,upstreamTtfb:s?s.ttfbMs:null,upstreamReqs:s?s.reqs:null,conn:a?{type:a.effectiveType||\"\",down:a.downlink||null,rtt:a.rtt||null,save:!!a.saveData}:null,loader:e}}};var ye=`\n.gq{position:relative;width:100%;height:100%;min-height:220px;background:#0b0d12;color:#fff;overflow:hidden;user-select:none;-webkit-user-select:none;font:13px/1.4 system-ui,-apple-system,\"Segoe UI\",sans-serif;touch-action:manipulation}\n.gq *{box-sizing:border-box}\n.gq-stage{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:#0b0d12}\n.gq-stage canvas,.gq-stage video{max-width:100%;max-height:100%;width:100%;height:100%;object-fit:contain;background:#000;display:block}\n.gq-ld{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:#0b0d12;z-index:3;transition:opacity .2s}\n.gq-ld.mid{background:rgba(11,13,18,.35);pointer-events:none}\n.gq-ld.off{opacity:0;pointer-events:none}\n.gq-sp{width:44px;height:44px;border-radius:50%;border:3px solid rgba(255,255,255,.18);border-top-color:#fff;animation:gqs .8s linear infinite}\n@keyframes gqs{to{transform:rotate(360deg)}}\n.gq-ldt{font-size:13px;color:rgba(255,255,255,.7);max-width:80%;text-align:center}\n.gq-big{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:76px;height:76px;border-radius:50%;background:rgba(0,0,0,.55);border:0;color:#fff;display:none;align-items:center;justify-content:center;z-index:4;cursor:pointer}\n.gq-big.on{display:flex}\n.gq-bar{position:absolute;left:0;right:0;bottom:0;z-index:6;padding:28px 10px 8px;background:linear-gradient(transparent,rgba(0,0,0,.72));transition:opacity .25s;display:flex;flex-direction:column;gap:4px}\n.gq.hide .gq-bar{opacity:0;pointer-events:none}\n.gq.hide{cursor:none}\n.gq-prog{position:relative;height:22px;display:flex;align-items:center;cursor:pointer;touch-action:none}\n.gq-tr{position:relative;width:100%;height:4px;border-radius:2px;background:rgba(255,255,255,.25);transition:height .12s}\n.gq-prog:hover .gq-tr,.gq-prog.drag .gq-tr{height:6px}\n.gq-bf{position:absolute;top:0;bottom:0;background:rgba(255,255,255,.35);border-radius:2px}\n.gq-pl{position:absolute;left:0;top:0;bottom:0;background:#4f8cff;border-radius:2px;width:0}\n.gq-th{position:absolute;top:50%;width:13px;height:13px;margin:-6.5px 0 0 -6.5px;border-radius:50%;background:#fff;left:0;box-shadow:0 0 4px rgba(0,0,0,.5)}\n.gq-tip{position:absolute;bottom:22px;transform:translateX(-50%);background:rgba(0,0,0,.8);padding:2px 6px;border-radius:4px;font-size:12px;display:none;white-space:nowrap}\n.gq-row{display:flex;align-items:center;gap:4px;flex-wrap:nowrap;min-width:0}\n.gq-b{flex:0 0 auto;width:36px;height:36px;border:0;background:transparent;color:#fff;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;padding:0;font:600 12px system-ui}\n.gq-b:hover{background:rgba(255,255,255,.14)}\n.gq-b svg{width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}\n.gq-tm{flex:0 1 auto;white-space:nowrap;font-variant-numeric:tabular-nums;font-size:12.5px;padding:0 4px;overflow:hidden;text-overflow:ellipsis}\n.gq-sp1{flex:1 1 0;min-width:0}\n.gq-vol{flex:0 0 auto;display:flex;align-items:center;gap:2px;position:relative;z-index:2}\n.gq-vs{flex:0 0 auto;width:84px;min-width:56px;height:36px;margin:0;background:transparent;touch-action:none;pointer-events:auto;cursor:pointer;-webkit-appearance:none;appearance:none;accent-color:#4f8cff}\n.gq-vs::-webkit-slider-runnable-track{height:4px;border-radius:2px;background:rgba(255,255,255,.35)}\n.gq-vs::-webkit-slider-thumb{-webkit-appearance:none;width:16px;height:16px;border-radius:50%;background:#fff;margin-top:-6px}\n.gq-vs::-moz-range-track{height:4px;border-radius:2px;background:rgba(255,255,255,.35)}\n.gq-vs::-moz-range-thumb{width:16px;height:16px;border:0;border-radius:50%;background:#fff}\n.gq-rt{min-width:44px;width:auto;padding:0 6px}\n@media (max-width:560px){.gq-bar{padding:24px 6px 6px}.gq-b{width:34px;height:34px}.gq-vs{width:72px}.gq-tm{font-size:12px;padding:0 2px}.gq-rt{min-width:38px;padding:0 3px}}\n@media (max-width:380px){.gq-vs{width:56px}.gq-b{width:32px}}\n@media (max-height:420px) and (orientation:landscape){.gq-bar{padding-top:14px}.gq-b{height:32px}}\n.gq-err{position:absolute;inset:0;z-index:8;display:none;align-items:center;justify-content:center;background:rgba(11,13,18,.92);padding:16px}\n.gq-err.on{display:flex}\n.gq-eb{max-width:560px;width:100%;background:#171a22;border:1px solid rgba(255,255,255,.1);border-radius:12px;padding:18px 18px 14px;box-shadow:0 12px 40px rgba(0,0,0,.5)}\n.gq-eb h3{margin:0 0 8px;font-size:16px}\n.gq-eb p{margin:6px 0;color:rgba(255,255,255,.75);font-size:13px;word-break:break-word}\n.gq-eb .tip{color:#ffd27a}\n.gq-ea{display:flex;gap:8px;margin-top:12px;justify-content:flex-end;flex-wrap:wrap}\n.gq-eb button{border:0;border-radius:8px;padding:8px 14px;font-weight:600;cursor:pointer;background:#2b303c;color:#fff}\n.gq-eb button.pri{background:#4f8cff}\n.gq-info{position:absolute;left:8px;top:8px;z-index:7;max-width:min(520px,calc(100% - 16px));max-height:calc(100% - 90px);overflow:auto;background:rgba(10,12,18,.88);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:10px 12px;display:none;font:12px/1.65 ui-monospace,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-all;-webkit-overflow-scrolling:touch}\n.gq-info.on{display:block}\n.gq-nt{position:absolute;left:50%;top:12px;transform:translateX(-50%);z-index:7;background:rgba(0,0,0,.72);padding:6px 12px;border-radius:8px;font-size:12.5px;display:none;max-width:90%;text-align:center}\n.gq-nt.on{display:block}\n`,ot={play:'<svg viewBox=\"0 0 24 24\"><polygon points=\"6 4 20 12 6 20 6 4\" fill=\"currentColor\"/></svg>',pause:'<svg viewBox=\"0 0 24 24\"><rect x=\"6\" y=\"4\" width=\"4\" height=\"16\" fill=\"currentColor\"/><rect x=\"14\" y=\"4\" width=\"4\" height=\"16\" fill=\"currentColor\"/></svg>',vol:'<svg viewBox=\"0 0 24 24\"><polygon points=\"11 5 6 9 2 9 2 15 6 15 11 19 11 5\"/><path d=\"M15.5 8.5a5 5 0 0 1 0 7\"/><path d=\"M19 5a10 10 0 0 1 0 14\"/></svg>',mute:'<svg viewBox=\"0 0 24 24\"><polygon points=\"11 5 6 9 2 9 2 15 6 15 11 19 11 5\"/><line x1=\"22\" y1=\"9\" x2=\"16\" y2=\"15\"/><line x1=\"16\" y1=\"9\" x2=\"22\" y2=\"15\"/></svg>',fs:'<svg viewBox=\"0 0 24 24\"><path d=\"M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3\"/></svg>',info:'<svg viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"12\" r=\"10\"/><line x1=\"12\" y1=\"16\" x2=\"12\" y2=\"12\"/><line x1=\"12\" y1=\"8\" x2=\"12.01\" y2=\"8\"/></svg>'},Dt=r=>{(!isFinite(r)||r<0)&&(r=0),r=Math.floor(r);let t=Math.floor(r/3600),e=Math.floor(r%3600/60),i=r%60;return(t?t+\":\"+String(e).padStart(2,\"0\"):e)+\":\"+String(i).padStart(2,\"0\")},C=(r,t,e)=>{let i=document.createElement(r);return t&&(i.className=t),e!=null&&(i.innerHTML=e),i};function te(r,t){if(!document.getElementById(\"gq-css\")){let m=document.createElement(\"style\");m.id=\"gq-css\",m.textContent=ye,document.head.appendChild(m)}let e=C(\"div\",\"gq\"),i=C(\"div\",\"gq-stage\"),s=C(\"div\",\"gq-ld\",'<div class=\"gq-sp\"></div><div class=\"gq-ldt\"></div>'),o=s.querySelector(\".gq-ldt\"),a=C(\"button\",\"gq-big\",ot.play),c=C(\"div\",\"gq-nt\"),d=C(\"div\",\"gq-info\"),n=C(\"div\",\"gq-err\"),l=C(\"div\",\"gq-bar\"),u=C(\"div\",\"gq-prog\",'<div class=\"gq-tr\"><div class=\"gq-bfs\"></div><div class=\"gq-pl\"></div><div class=\"gq-th\"></div></div><div class=\"gq-tip\"></div>'),f=C(\"div\",\"gq-row\"),p=C(\"button\",\"gq-b\",ot.play),k=C(\"div\",\"gq-tm\",\"0:00 / 0:00\"),b=C(\"div\",\"gq-sp1\"),_=C(\"div\",\"gq-vol\"),M=C(\"button\",\"gq-b\",ot.vol),R=C(\"input\",\"gq-vs\");R.type=\"range\",R.min=\"0\",R.max=\"1\",R.step=\"0.01\",R.setAttribute(\"aria-label\",\"\\u97F3\\u91CF\");let N=C(\"button\",\"gq-b gq-rt\",\"1x\"),z=C(\"button\",\"gq-b\",ot.info),V=C(\"button\",\"gq-b\",ot.fs);p.title=\"\\u64AD\\u653E / \\u6682\\u505C\\uFF08\\u7A7A\\u683C\\uFF09\",M.title=\"\\u9759\\u97F3\\uFF08M\\uFF09\",N.title=\"\\u500D\\u901F\",z.title=\"\\u64AD\\u653E\\u4FE1\\u606F\\uFF08I\\uFF09\",V.title=\"\\u5168\\u5C4F\\uFF08F\\uFF09\",_.append(M,R),f.append(p,k,b,_,N,z,V),l.append(u,f),e.append(i,s,a,c,d,n,l),r.appendChild(e);let tt=u.querySelector(\".gq-tr\"),H=u.querySelector(\".gq-bfs\"),T=u.querySelector(\".gq-pl\"),dt=u.querySelector(\".gq-th\"),w=u.querySelector(\".gq-tip\"),h={root:e,stage:i,eng:null,act:null,ctx:null,dur:0,drag:!1,dragT:0,vol:1,muted:!1,timer:0,hideT:0,infoOn:!1,state:\"loading\",gest:null,raf:0,rate:1},v=null,q=null;h.useCanvas=m=>{if(v&&(v.remove(),v=null),q){try{q.pause()}catch{}q.remove(),q=null}return m===\"canvas\"?(v=document.createElement(\"canvas\"),v.width=16,v.height=9,i.appendChild(v),v):m===\"video\"?(q=document.createElement(\"video\"),q.playsInline=!0,q.setAttribute(\"playsinline\",\"\"),q.setAttribute(\"webkit-playsinline\",\"\"),q.controls=!1,i.appendChild(q),q):null},h.loading=(m,y)=>{s.classList.toggle(\"off\",!m),s.classList.remove(\"mid\"),y!=null&&(o.textContent=y)},h.notice=(m,y)=>{c.textContent=m,c.classList.add(\"on\"),clearTimeout(h._nt),h._nt=setTimeout(()=>c.classList.remove(\"on\"),y||3e3)},h.showBigPlay=m=>a.classList.toggle(\"on\",!!m),h.hideError=()=>n.classList.remove(\"on\"),h.showError=(m,y,P,I)=>{n.innerHTML=\"\";let g=C(\"div\",\"gq-eb\");if(g.appendChild(C(\"h3\",\"\",\"\")).textContent=m,y.forEach(D=>{let L=C(\"p\");L.textContent=D,g.appendChild(L)}),P){let D=C(\"p\",\"tip\");D.textContent=P,g.appendChild(D)}let S=C(\"div\",\"gq-ea\"),U=C(\"button\",\"\",\"\\u4E0B\\u8F7D\\u6587\\u4EF6\"),x=C(\"button\",\"pri\",\"\\u91CD\\u8BD5\");U.onclick=I.download,x.onclick=I.retry,S.append(U,x),g.appendChild(S),n.appendChild(g),n.classList.add(\"on\")},h.setDuration=m=>{h.dur=m||0,K()},h.onGesture=m=>{h.gest=m},h.setState=(m,y)=>{h.state=m,p.innerHTML=m===\"playing\"||m===\"buffering\"&&h.eng&&h.eng.wantPlay?ot.pause:ot.play,m===\"buffering\"||m===\"seeking\"?(s.classList.remove(\"off\"),s.classList.add(\"mid\"),o.textContent=\"\"):h.eng&&s.classList.add(\"off\"),m===\"playing\"&&a.classList.remove(\"on\"),F()};function F(){e.classList.remove(\"hide\"),clearTimeout(h.hideT),h.state===\"playing\"&&!h.infoOn&&(h.hideT=setTimeout(()=>{h.drag||e.classList.add(\"hide\")},3e3))}function K(){let m=h.eng;if(!m){k.textContent=\"0:00 / \"+Dt(h.dur);return}let y=h.drag?h.dragT:m.currentTime(),P=h.dur||m.duration||0,I=P?Math.min(1,y/P):0;T.style.width=I*100+\"%\",dt.style.left=I*100+\"%\",k.textContent=Dt(y)+\" / \"+Dt(P);let g=\"\";try{for(let[S,U]of m.bufferedRanges())P&&(g+='<i class=\"gq-bf\" style=\"left:'+S/P*100+\"%;width:\"+Math.max(0,(U-S)/P*100)+'%\"></i>')}catch{}H._h!==g&&(H.innerHTML=g,H._h=g)}function Q(){K(),h.infoOn&&performance.now()-(h._ip||0)>500&&(h._ip=performance.now(),it()),h.raf=requestAnimationFrame(Q)}function lt(m){let y=tt.getBoundingClientRect();return Math.max(0,Math.min(1,(m.clientX-y.left)/y.width))*(h.dur||h.eng&&h.eng.duration||0)}u.addEventListener(\"pointerdown\",m=>{if(h.eng){h.drag=!0,u.classList.add(\"drag\");try{u.setPointerCapture(m.pointerId)}catch{}h.dragT=lt(m),et(m),K()}}),u.addEventListener(\"pointermove\",m=>{h.drag&&(h.dragT=lt(m),K()),et(m)}),u.addEventListener(\"pointerup\",m=>{h.drag&&(h.drag=!1,u.classList.remove(\"drag\"),h.act&&h.act.seek(lt(m)),w.style.display=\"none\",F())}),u.addEventListener(\"pointercancel\",()=>{h.drag=!1,u.classList.remove(\"drag\")}),u.addEventListener(\"pointerleave\",()=>{h.drag||(w.style.display=\"none\")});function et(m){let y=tt.getBoundingClientRect(),P=Math.max(0,Math.min(y.width,m.clientX-y.left));w.style.display=\"block\",w.style.left=P+\"px\",w.textContent=Dt(P/y.width*(h.dur||0))}let $=()=>{h.gest&&h.gest(),h.act&&(h.state===\"playing\"||h.state===\"buffering\"&&h.eng.wantPlay?h.act.pause():h.act.play())};p.onclick=$,a.onclick=()=>{a.classList.remove(\"on\"),$()};let rt=(m,y)=>{h.vol=m,h.muted=y,R.value=String(y?0:m),M.innerHTML=y||m===0?ot.mute:ot.vol,h.act&&h.act.volume(m,y)};R.addEventListener(\"input\",()=>{let m=parseFloat(R.value);rt(m,m===0)}),M.onclick=()=>{h.muted||h.vol===0?rt(h.vol||1,!1):rt(h.vol,!0)};let at=[1,1.25,1.5,2,.5,.75];N.onclick=()=>{let m=at.indexOf(h.rate);h.rate=at[(m+1)%at.length],N.textContent=h.rate+\"x\",h.act&&h.act.rate(h.rate)};let ut=()=>document.fullscreenElement||document.webkitFullscreenElement;V.onclick=()=>{if(ut())(document.exitFullscreen||document.webkitExitFullscreen).call(document);else{let m=e.requestFullscreen||e.webkitRequestFullscreen;m&&m.call(e).catch(()=>{})}},z.onclick=()=>{h.infoOn=!h.infoOn,d.classList.toggle(\"on\",h.infoOn),h.infoOn&&(it(),h.ctx&&h.ctx.probe&&h.ctx.probe.poll()),F()};let J=0;i.addEventListener(\"click\",m=>{h.gest&&h.gest();let y=Date.now(),P=i.getBoundingClientRect(),I=m.clientX<P.left+P.width/2;if(y-J<300&&h.eng){h.act.seek(Math.max(0,Math.min(h.dur,h.eng.currentTime()+(I?-10:10)))),h.notice(I?\"\\u540E\\u9000 10 \\u79D2\":\"\\u5FEB\\u8FDB 10 \\u79D2\",700),J=0;return}J=y,setTimeout(()=>{J===y&&(t.mobile&&!e.classList.contains(\"hide\")&&h.state===\"playing\"?e.classList.add(\"hide\"):t.mobile&&e.classList.contains(\"hide\")?F():$(),J=0)},300)}),e.addEventListener(\"mousemove\",F),e.addEventListener(\"touchstart\",F,{passive:!0});let yt=m=>{if(!e.isConnected||m.target&&/INPUT|TEXTAREA|SELECT/.test(m.target.tagName)&&m.target!==R)return;let y=m.key;y===\" \"||y===\"k\"?(m.preventDefault(),$()):y===\"ArrowRight\"&&h.eng?(m.stopPropagation(),h.act.seek(Math.min(h.dur,h.eng.currentTime()+5))):y===\"ArrowLeft\"&&h.eng?(m.stopPropagation(),h.act.seek(Math.max(0,h.eng.currentTime()-5))):y===\"f\"?V.click():y===\"m\"?M.click():y===\"i\"?z.click():y===\"ArrowUp\"?(m.preventDefault(),rt(Math.min(1,h.vol+.05),!1)):y===\"ArrowDown\"&&(m.preventDefault(),rt(Math.max(0,h.vol-.05),!1))};document.addEventListener(\"keydown\",yt,!0),h.attach=(m,y,P)=>{h.eng=m,h.act=y,h.ctx=P,rt(P.volume,P.muted),h.rate=m.o&&m.o.rate||1,N.textContent=h.rate+\"x\",h.raf||Q(),K(),F()};function it(){let m=h.ctx;if(!m)return;let y=[];y.push(\"\\u3010\\u521D\\u59CB\\u5316\\u65F6\\u95F4\\u7EBF\\u3011\");for(let g of m.tl.rows())y.push(g.name+\"  \"+(g.err?\"\\u5931\\u8D25\\uFF1A\"+g.err:g.ms!=null?Tt(g.ms):g.running?\"\\u8FDB\\u884C\\u4E2D\\u2026\":\"--\")+(g.note?`\n    `+g.note:\"\")+`\n    \\xB7 `+g.desc);let P=m.tl.total();if(y.push(\"\\u5408\\u8BA1\\u5230\\u9996\\u5E27\\uFF1A\"+(P!=null?Tt(P):\"--\"),\"\"),h.eng){let g=h.eng.stats(),S=m.probe?m.probe.speeds():null;if(y.push(\"\\u3010\\u64AD\\u653E\\u3011\"+g.engine+(g.codec?\" \\xB7 \"+g.codec:\"\")+(g.hw?\" \\xB7 \\u89E3\\u7801\\uFF1A\"+g.hw:\"\"),g.res+(g.fps?\" \\xB7 \"+g.fps.toFixed(1)+\" fps\":\"\")+(g.bitrate?\" \\xB7 \\u7801\\u7387 \"+vt(g.bitrate/8):\"\")),g.decIn!=null&&y.push(\"Decoder \\u8F93\\u5165 \"+g.decIn+\" fps \\xB7 \\u8F93\\u51FA \"+g.decOut+\" fps \\xB7 \\u5448\\u73B0 \"+g.present+\" fps \\xB7 \\u663E\\u793A\\u5668 \"+(g.refresh||\"--\")+\" Hz\"),y.push(\"\\u4E22\\u5E27 \"+g.dropped+\"\\uFF08\\u8FDF\\u5230\\uFF09\\xB7 \\u663E\\u793A\\u8DF3\\u8FC7 \"+g.skipped+\"\\uFF08\\u5237\\u65B0\\u7387\\u4F4E\\u4E8E\\u5E27\\u7387\\u65F6\\u5C5E\\u6B63\\u5E38\\uFF09\"+(g.frames!=null?\" \\xB7 \\u5DF2\\u89E3\\u7801\\u5E27 \"+g.frames:\"\")),y.push(\"\\u7F13\\u51B2 \"+g.stalls+\" \\u6B21 / \\u7D2F\\u8BA1 \"+Tt(g.stallMs)+\" \\xB7 \\u524D\\u77BB \"+(g.ahead!=null?g.ahead.toFixed(1):\"--\")+\" s\"+(g.aheadTarget?\"\\uFF08\\u76EE\\u6807 \"+g.aheadTarget.toFixed(1)+\" s\\uFF09\":\"\")+(g.seekMs!=null?\" \\xB7 \\u6700\\u8FD1 Seek \"+Tt(g.seekMs):\"\")),y.push(\"\\u97F3\\u9891 \"+g.audio+(g.actx!==\"--\"?\" \\xB7 AudioContext \"+g.actx+\" \\xB7 \\u7F13\\u51B2 \"+g.aBuf.toFixed(2)+\" s\":\"\"),\"\"),S){let U=S.loader;y.push(\"\\u3010\\u7F51\\u7EDC\\u8FDE\\u63A5\\u901F\\u5EA6\\u3011\\uFF08\\u6765\\u6E90\\uFF1A\"+S.source+\"\\uFF09\"),y.push(\"\\u5B9E\\u65F6\\u901F\\u5EA6\\uFF1A\"+vt(S.now)+\"\\uFF08\"+qt(S.now)+\"\\uFF09\",\"\\u5E73\\u5747\\u901F\\u5EA6\\uFF1A\"+vt(S.avg),\"\\u5CF0\\u503C\\u901F\\u5EA6\\uFF1A\"+vt(S.peak)),y.push(\"\\u7F13\\u5B58\\u8BFB\\u53D6\\uFF1A\"+qt(S.cacheNow)+\"\\uFF08\\u5185\\u5B58\\u7F13\\u5B58\\uFF0C\\u4E0D\\u662F\\u7F51\\u7EDC\\u6D41\\u91CF\\uFF09\",\"\\u4E0A\\u6E38\\u4E0B\\u8F7D\\uFF1A\"+qt(S.upstream)+\"\\uFF08Worker\\u2192GitHub\"+(S.upstreamTtfb!=null?\"\\uFF0C\\u9996\\u5B57\\u8282 \"+S.upstreamTtfb+\" ms\":\"\")+(S.upstreamPeak?\"\\uFF0C\\u5CF0\\u503C \"+qt(S.upstreamPeak):\"\")+\"\\uFF09\",\"\\u6709\\u6548\\u6570\\u636E\\uFF1A\"+St(S.validBytes)),y.push(\"\\u89C6\\u9891\\u7801\\u7387\\uFF1A\"+(g.bitrate?vt(g.bitrate/8):\"--\")+\"  \\u2190 \\u4E0E\\u5B9E\\u65F6\\u901F\\u5EA6\\u6BD4\\u8F83\\u53EF\\u5224\\u65AD\\u662F\\u5426\\u591F\\u7528\"),S.conn&&y.push(\"\\u7CFB\\u7EDF\\u4F30\\u8BA1\\uFF08navigator.connection\\uFF0C\\u975E\\u5B9E\\u6D4B\\uFF09\\uFF1A\"+(S.conn.type||\"--\")+(S.conn.down?\" \\xB7 \\u4F30\\u8BA1\\u4E0B\\u884C \"+S.conn.down+\" Mbps\":\"\")+(S.conn.rtt?\" \\xB7 RTT \"+S.conn.rtt+\" ms\":\"\")+(S.conn.save?\" \\xB7 \\u7701\\u6D41\\u91CF\\u6A21\\u5F0F\":\"\")),y.push(\"\",\"\\u3010\\u7F13\\u5B58\\u3011\"+St(U.cacheBytes)+\" / \"+St(U.budget)+\" \\xB7 \\u547D\\u4E2D\\u7387 \"+(U.hitRate*100).toFixed(0)+\"% \\xB7 \\u8BF7\\u6C42 \"+U.reqs+\"\\uFF08\\u91CD\\u8BD5 \"+U.retries+\"\\uFF0C\\u5931\\u8D25 \"+U.fails+\"\\uFF0C\\u53D6\\u6D88 \"+U.cancelled+\"\\uFF09\\xB7 \\u88AB\\u4E22\\u5F03 \"+St(U.wasted)+\" \\xB7 \\u6DD8\\u6C70 \"+U.evicted+\" \\u5757\")}}let I=m.tl.events.slice(-6);I.length&&(y.push(\"\",\"\\u3010\\u4E8B\\u4EF6\\u3011\"),I.forEach(g=>y.push(\"+\"+g.t+\"ms \"+g.name+(g.info?\" \"+g.info:\"\")))),d.textContent=y.join(`\n`)}return h.destroy=()=>{cancelAnimationFrame(h.raf),clearTimeout(h.hideT),clearTimeout(h._nt),document.removeEventListener(\"keydown\",yt,!0),e.remove()},h}var we=20*1024*1024,ft=(r,t)=>{try{if(t===void 0)return localStorage.getItem(r);localStorage.setItem(r,t)}catch{}return null},be=()=>/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)||navigator.maxTouchPoints>1&&/Macintosh/.test(navigator.userAgent);function ee(r,t){let e=be(),i=navigator.deviceMemory||(e?3:8),s=Math.random().toString(36).slice(2,10),o=!!(navigator.serviceWorker&&navigator.serviceWorker.controller),a=e?i<=2?{seg:1,conc:3,cm:16}:{seg:2,conc:4,cm:24}:i>=8?{seg:4,conc:6,cm:48}:{seg:2,conc:5,cm:32},c=parseInt(ft(\"gp_pthreads\")||\"\",10);c>=2&&c<=8&&(a.conc=c);let d=t.url+(t.url.indexOf(\"?\")<0?\"?\":\"&\")+\"mt=\"+a.conc+\"&sg=\"+a.seg+\"&cm=\"+a.cm+\"&sid=\"+s,n={destroyed:!1,engine:null,loader:null,mp4:null,tl:new Et,audio:null,probe:null,ui:null,gen:0,volume:Math.min(1,Math.max(0,isFinite(parseFloat(ft(\"gp_volume\")))?parseFloat(ft(\"gp_volume\")):1)),muted:ft(\"gp_muted\")===\"1\",rate:1,wantPlay:t.autoplay!==!1,startTime:0,wcErr:null,mseErr:null,kind:\"\",notices:[],lastT:0,duration:0,state:\"loading\"},l=n.ui=te(r,{mobile:e,name:t.name,onClose:t.onClose});n.audio=new At().prepare();let u=()=>{n.audio&&n.audio.ctx&&n.audio.resume()};[\"pointerdown\",\"touchend\",\"keydown\"].forEach(w=>r.addEventListener(w,u,{passive:!0}));let f=(w,h)=>{n.destroyed||(w===\"state\"?(n.state=h,l.setState(h,n.engine)):w===\"fatal\"?V(h,n.engine):w===\"audio-dead\"?tt(h):w===\"audio-recovered\"?l.notice(\"\\u97F3\\u9891\\u5DF2\\u5207\\u6362\\u5230\\u517C\\u5BB9\\u6A21\\u5F0F\\uFF08\"+h+\"\\uFF09\",3e3):w===\"need-gesture\"?l.showBigPlay(!0):w===\"duration\"?(n.duration=h,l.setDuration(h)):w===\"io-error\"&&n.tl.ev(\"io-error\",h&&h.message))},p=()=>({loader:n.loader,mp4:n.mp4,tl:n.tl,emit:f,opts:{startTime:n.startTime,volume:n.volume,muted:n.muted,rate:n.rate,mobile:e},audio:n.audio});async function k(){if(n.mp4)return;let w=n.tl;w.begin(\"file\");let h=t.size;if(!(h>0)){let K=await fetch(d,{headers:{Range:\"bytes=0-0\",\"X-Gp-Sw\":\"1\"},credentials:\"same-origin\"}),Q=/\\/(\\d+)$/.exec(K.headers.get(\"Content-Range\")||\"\");try{await K.body.cancel()}catch{}h=Q?+Q[1]:0}if(!(h>0))throw Object.assign(new Error(\"\\u65E0\\u6CD5\\u83B7\\u53D6\\u6587\\u4EF6\\u5927\\u5C0F\"),{code:\"no-size\"});let v=parseInt(ft(\"gp_pcache\")||\"\",10);n.loader=new Rt(d,h,{conc:a.conc,mobile:e,sid:s,budget:(v>=24&&v<=512?v:e?i<=2?48:72:i>=8?128:96)*1048576}),w.end(\"file\",\"\\u5927\\u5C0F \"+(h/1048576).toFixed(1)+\" MB \\xB7 \"+Math.ceil(h/we)+\" \\u4E2A 20MB \\u5B58\\u50A8\\u5206\\u7247 \\xB7 \\u7ECF \"+(o?\"Service Worker\":\"\\u76F4\\u8FDE Worker\\uFF08SW \\u672A\\u63A5\\u7BA1\\uFF09\")),w.begin(\"meta\"),n.mp4=await Xt(n.loader,h,{gen:0});let q=n.mp4,F=q.video;w.end(\"meta\",\"moov \\u5728\"+(q.layout.moovAt===\"head\"?\"\\u6587\\u4EF6\\u5F00\\u5934\":\"\\u6587\\u4EF6\\u672B\\u5C3E\")+\"\\uFF08\"+(q.layout.moovSize/1024).toFixed(0)+\" KB\\uFF09\\xB7 \"+(F?F.codec+(F.info.profile?\" \"+F.info.profile+\" \"+F.info.bitDepth+\"-bit\":\"\")+\" \"+Math.round(F.width)+\"\\xD7\"+Math.round(F.height)+\" \"+F.fps.toFixed(1)+\"fps\":\"\\u65E0\\u89C6\\u9891\")+(q.audio?\" \\xB7 \"+q.audio.codec:\"\")),n.duration=q.duration,l.setDuration(q.duration),n.probe=new Ot(n.loader)}function b(){if(n.engine){try{n.lastT=n.engine.currentTime()}catch{}try{n.engine.destroy()}catch{}n.engine=null}l.useCanvas(null)}async function _(w){let h=++n.gen;l.loading(!0,\"\\u6B63\\u5728\\u8BFB\\u53D6\\u89C6\\u9891\\u4FE1\\u606F\\u2026\"),l.hideError();try{await k()}catch(v){return h!==n.gen||n.destroyed?void 0:v&&(v.code===\"not-mp4\"||v.code===\"fragmented\")?N(v):T(v,\"\\u8BFB\\u53D6\\u89C6\\u9891\\u4FE1\\u606F\\u5931\\u8D25\")}if(!(h!==n.gen||n.destroyed)){if(!n.mp4.video)return n.wcErr=Object.assign(new Error(\"\\u6587\\u4EF6\\u6CA1\\u6709\\u89C6\\u9891\\u8F68\\u9053\"),{code:\"no-video\"}),M(h);try{l.loading(!0,\"\\u6B63\\u5728\\u521D\\u59CB\\u5316\\u89E3\\u7801\\u5668\\u2026\");let v=new _t({...p(),canvas:l.useCanvas(\"canvas\"),box:l.stage,video:null});if(n.engine=v,n.kind=\"webcodecs\",v.vr.onFirst=()=>{n.tl.end(\"frame\",\"\\u9996\\u5E27\\u5DF2\\u663E\\u793A\"),l.loading(!1)},await v.init(),h!==n.gen||n.destroyed){v.destroy();return}z(v),n.wantPlay&&v.play()}catch(v){return h!==n.gen||n.destroyed?void 0:(n.wcErr=v,n.tl.fail(\"frame\",v&&v.message||String(v)),n.tl.ev(\"webcodecs-failed\",(v&&v.code)+\": \"+(v&&v.message)),b(),M(h))}}}async function M(w){l.loading(!0,\"\\u6B63\\u5728\\u5207\\u6362\\u5230\\u517C\\u5BB9\\u64AD\\u653E\\u2026\");try{let h=l.useCanvas(\"video\"),v=new Ft({...p(),video:h});if(n.engine=v,n.kind=\"mse\",await v.init(),w!==n.gen||n.destroyed){v.destroy();return}l.loading(!1),z(v),n.wantPlay&&v.play()}catch(h){if(w!==n.gen||n.destroyed)return;if(n.mseErr=h,b(),n.audioDeadFallback)return n.audioDeadFallback=!1,R(w);T(h,\"\\u65E0\\u6CD5\\u64AD\\u653E\\u8BE5\\u89C6\\u9891\")}}async function R(w){try{n.audio.destroy(),n.audio=null;let h=new _t({...p(),audio:null,canvas:l.useCanvas(\"canvas\"),box:l.stage,video:null});n.engine=h,n.kind=\"webcodecs\",h.vr.onFirst=()=>{n.tl.end(\"frame\",\"\\u9996\\u5E27\\u5DF2\\u663E\\u793A\"),l.loading(!1)},await h.init(),z(h),l.notice(\"\\u6B64\\u8BBE\\u5907\\u65E0\\u6CD5\\u8F93\\u51FA\\u58F0\\u97F3\\uFF0C\\u5DF2\\u7EE7\\u7EED\\u64AD\\u653E\\u753B\\u9762\\uFF08\"+(n.audioReason||\"\")+\"\\uFF09\",6e3),n.wantPlay&&h.play()}catch(h){T(h,\"\\u65E0\\u6CD5\\u64AD\\u653E\\u8BE5\\u89C6\\u9891\")}}async function N(w){let h=n.gen;try{l.loading(!0,\"\\u6B63\\u5728\\u52A0\\u8F7D\\u2026\");let v=l.useCanvas(\"video\"),q=new Ut({...p(),video:v,url:d});if(n.engine=q,n.kind=\"native\",await q.init(),h!==n.gen||n.destroyed){q.destroy();return}l.loading(!1),z(q),n.wantPlay&&q.play()}catch(v){n.mseErr=v,n.wcErr=w,b(),T(v,\"\\u65E0\\u6CD5\\u64AD\\u653E\\u8BE5\\u6587\\u4EF6\")}}function z(w){l.attach(w,{seek:h=>{n.engine&&n.engine.seek(h)},play:()=>{n.wantPlay=!0,u(),n.engine&&n.engine.play()},pause:()=>{n.wantPlay=!1,n.engine&&n.engine.pause()},volume:(h,v)=>{n.volume=h,n.muted=v,ft(\"gp_volume\",String(h)),ft(\"gp_muted\",v?\"1\":\"0\"),n.engine&&n.engine.setVolume(h,v),u()},rate:h=>{n.rate=h,n.engine&&n.engine.setRate(h)},retry:()=>dt(\"retry\"),download:()=>{if(t.downloadUrl){let h=document.createElement(\"a\");h.href=t.downloadUrl,h.download=\"\",document.body.appendChild(h),h.click(),h.remove()}}},{volume:n.volume,muted:n.muted,tl:n.tl,probe:n.probe,loader:n.loader,mp4:n.mp4,getKind:()=>n.kind,notices:()=>n.notices}),l.setDuration(w.duration||n.mp4.duration),n.probe&&n.probe.start()}function V(w,h){if(n.destroyed||h!==n.engine)return;let v=(()=>{try{return h.currentTime()}catch{return n.lastT}})();if(n.startTime=v,n.wantPlay=h.wantPlay||n.state===\"playing\"||n.state===\"buffering\",n.rate=n.rate||1,n.tl.ev(\"fatal:\"+n.kind,w&&w.message),n.kind===\"webcodecs\"){n.wcErr=w,b();let q=++n.gen;l.loading(!0,\"\\u6B63\\u5728\\u5207\\u6362\\u5230\\u517C\\u5BB9\\u64AD\\u653E\\u2026\"),M(q)}else n.mseErr=w,b(),T(w,\"\\u64AD\\u653E\\u51FA\\u9519\")}function tt(w){if(n.destroyed||n.kind!==\"webcodecs\"||n.audioDeadHandled)return;n.audioDeadHandled=!0,n.audioReason=w,n.tl.ev(\"audio-dead\",w);let h=n.engine;n.startTime=h.currentTime(),n.wantPlay=h.wantPlay,n.wcErr=Object.assign(new Error(\"WebCodecs \\u97F3\\u9891\\u4E0D\\u53EF\\u7528\\uFF1A\"+w),{code:\"audio-dead\"}),n.audioDeadFallback=!0,b();let v=++n.gen;l.loading(!0,\"\\u6B63\\u5728\\u5207\\u6362\\u4EE5\\u6062\\u590D\\u58F0\\u97F3\\u2026\"),M(v)}function H(w){return w?(w.code?\"[\"+w.code+\"] \":\"\")+(w.message||String(w)):\"\"}function T(w,h){l.loading(!1);let v=[];n.wcErr&&n.wcErr!==w&&v.push(\"WebCodecs\\uFF1A\"+H(n.wcErr)),n.mseErr&&n.mseErr!==w&&v.push(\"MSE\\uFF1A\"+H(n.mseErr)),v.push((n.mseErr===w?n.kind===\"native\"?\"\\u539F\\u751F\\u64AD\\u653E\\uFF1A\":\"MSE\\uFF1A\":\"\")+H(w));let F=n.mp4&&n.mp4.video&&n.mp4.video.configType===\"hvcC\"?\"\\u8FD9\\u662F H.265 / HEVC \\u89C6\\u9891\\u3002\\u82E5\\u8BBE\\u5907\\u6216\\u6D4F\\u89C8\\u5668\\u6CA1\\u6709 HEVC \\u89E3\\u7801\\u80FD\\u529B\\uFF08\\u4F8B\\u5982\\u672A\\u5B89\\u88C5 Windows \\u7684 HEVC \\u6269\\u5C55\\uFF09\\uFF0CWebCodecs \\u4E0E MSE \\u90FD\\u65E0\\u6CD5\\u89E3\\u7801\\uFF1B\\u53EF\\u4EE5\\u4E0B\\u8F7D\\u540E\\u7528\\u672C\\u5730\\u64AD\\u653E\\u5668\\u89C2\\u770B\\u3002\":\"\";l.showError(h,v,F,{retry:()=>dt(\"retry\"),download:()=>t.downloadUrl&&window.open(t.downloadUrl,\"_blank\")}),n.tl.ev(\"error\",v.join(\" | \"))}function dt(){b(),n.wcErr=n.mseErr=null,n.audioDeadHandled=!1,n.mp4=n.mp4&&n.mp4,n.tl=new Et,n.loader&&(n.loader.destroy(),n.loader=null,n.mp4=null),(!n.audio||!n.audio.ctx)&&(n.audio=new At().prepare()),_()}return l.onGesture(u),l.setNameTitle&&l.setNameTitle(t.name),_(),{destroy(){if(n.destroyed=!0,n.gen++,n.probe&&n.probe.stop(),b(),n.audio)try{n.audio.destroy()}catch{}n.loader&&n.loader.destroy(),l.destroy()},setPoster(){},getTimeline:()=>n.tl}}window.GPPlayer={mount:ee,version:\"0.1.6(b1)\"};})();\n";
const LEGACY_PLAYER_JS = "\"use strict\";(()=>{var e=Object.create,t=Object.defineProperty,n=Object.getOwnPropertyDescriptor,r=Object.getOwnPropertyNames,i=Object.getPrototypeOf,a=Object.prototype.hasOwnProperty,s=(e,t)=>()=>{try{return t||e((t={exports:{}}).exports,t),t.exports}catch(e){throw t=0,e}},l=(s,l,o)=>(o=null!=s?e(i(s)):{},((e,i,s,l)=>{if(i&&\"object\"==typeof i||\"function\"==typeof i)for(let s of r(i))!a.call(e,s)&&void 0!==s&&t(e,s,{get:()=>i[s],enumerable:!(l=n(i,s))||l.enumerable});return e})(!l&&s&&s.__esModule?o:t(o,\"default\",{value:s,enumerable:!0}),s)),o=(e,n,r)=>((e,n,r)=>n in e?t(e,n,{enumerable:!0,configurable:!0,writable:!0,value:r}):e[n]=r)(e,\"symbol\"!=typeof n?n+\"\":n,r),u=s(e=>{function t(e,t){var n=e.length;e.push(t);e:for(;0<n;){var r=n-1>>>1,a=e[r];if(!(0<i(a,t)))break e;e[r]=t,e[n]=a,n=r}}function n(e){return 0===e.length?null:e[0]}function r(e){if(0===e.length)return null;var t=e[0],n=e.pop();if(n!==t){e[0]=n;e:for(var r=0,a=e.length,s=a>>>1;r<s;){var l=2*(r+1)-1,o=e[l],u=l+1,c=e[u];if(0>i(o,n))u<a&&0>i(c,o)?(e[r]=c,e[u]=n,r=u):(e[r]=o,e[l]=n,r=l);else{if(!(u<a&&0>i(c,n)))break e;e[r]=c,e[u]=n,r=u}}}return t}function i(e,t){var n=e.sortIndex-t.sortIndex;return 0!==n?n:e.id-t.id}e.unstable_now=void 0,\"object\"==typeof performance&&\"function\"==typeof performance.now?(a=performance,e.unstable_now=function(){return a.now()}):(s=Date,l=s.now(),e.unstable_now=function(){return s.now()-l});var a,s,l,o=[],u=[],c=1,d=null,h=3,f=!1,p=!1,m=!1,g=!1,y=\"function\"==typeof setTimeout?setTimeout:null,b=\"function\"==typeof clearTimeout?clearTimeout:null,v=typeof setImmediate<\"u\"?setImmediate:null;function k(e){for(var i=n(u);null!==i;){if(null===i.callback)r(u);else{if(!(i.startTime<=e))break;r(u),i.sortIndex=i.expirationTime,t(o,i)}i=n(u)}}function w(e){if(m=!1,k(e),!p)if(null!==n(o))p=!0,C||(C=!0,S());else{var t=n(u);null!==t&&N(w,t.startTime-e)}}var S,x,E,C=!1,T=-1,P=5,M=-1;function z(){return!(!g&&e.unstable_now()-M<P)}function A(){if(g=!1,C){var t=e.unstable_now();M=t;var i=!0;try{e:{p=!1,m&&(m=!1,b(T),T=-1),f=!0;var a=h;try{t:{for(k(t),d=n(o);null!==d&&!(d.expirationTime>t&&z());){var s=d.callback;if(\"function\"==typeof s){d.callback=null,h=d.priorityLevel;var l=s(d.expirationTime<=t);if(t=e.unstable_now(),\"function\"==typeof l){d.callback=l,k(t),i=!0;break t}d===n(o)&&r(o),k(t)}else r(o);d=n(o)}if(null!==d)i=!0;else{var c=n(u);null!==c&&N(w,c.startTime-t),i=!1}}break e}finally{d=null,h=a,f=!1}i=void 0}}finally{i?S():C=!1}}}function N(t,n){T=y(function(){t(e.unstable_now())},n)}\"function\"==typeof v?S=function(){v(A)}:typeof MessageChannel<\"u\"?(x=new MessageChannel,E=x.port2,x.port1.onmessage=A,S=function(){E.postMessage(null)}):S=function(){y(A,0)},e.unstable_IdlePriority=5,e.unstable_ImmediatePriority=1,e.unstable_LowPriority=4,e.unstable_NormalPriority=3,e.unstable_Profiling=null,e.unstable_UserBlockingPriority=2,e.unstable_cancelCallback=function(e){e.callback=null},e.unstable_forceFrameRate=function(e){0>e||125<e?console.error(\"forceFrameRate takes a positive int between 0 and 125, forcing frame rates higher than 125 fps is not supported\"):P=0<e?Math.floor(1e3/e):5},e.unstable_getCurrentPriorityLevel=function(){return h},e.unstable_next=function(e){switch(h){case 1:case 2:case 3:var t=3;break;default:t=h}var n=h;h=t;try{return e()}finally{h=n}},e.unstable_requestPaint=function(){g=!0},e.unstable_runWithPriority=function(e,t){switch(e){case 1:case 2:case 3:case 4:case 5:break;default:e=3}var n=h;h=e;try{return t()}finally{h=n}},e.unstable_scheduleCallback=function(r,i,a){var s=e.unstable_now();switch(a=\"object\"==typeof a&&null!==a&&\"number\"==typeof(a=a.delay)&&0<a?s+a:s,r){case 1:var l=-1;break;case 2:l=250;break;case 5:l=1073741823;break;case 4:l=1e4;break;default:l=5e3}return r={id:c++,callback:i,priorityLevel:r,startTime:a,expirationTime:l=a+l,sortIndex:-1},a>s?(r.sortIndex=a,t(u,r),null===n(o)&&r===n(u)&&(m?(b(T),T=-1):m=!0,N(w,a-s))):(r.sortIndex=l,t(o,r),p||f||(p=!0,C||(C=!0,S()))),r},e.unstable_shouldYield=z,e.unstable_wrapCallback=function(e){var t=h;return function(){var n=h;h=t;try{return e.apply(this,arguments)}finally{h=n}}}}),c=s((e,t)=>{t.exports=u()}),d=s(e=>{var t=Symbol.for(\"react.transitional.element\"),n=Symbol.for(\"react.portal\"),r=Symbol.for(\"react.fragment\"),i=Symbol.for(\"react.strict_mode\"),a=Symbol.for(\"react.profiler\"),s=Symbol.for(\"react.consumer\"),l=Symbol.for(\"react.context\"),o=Symbol.for(\"react.forward_ref\"),u=Symbol.for(\"react.suspense\"),c=Symbol.for(\"react.memo\"),d=Symbol.for(\"react.lazy\"),h=Symbol.for(\"react.activity\"),f=Symbol.iterator,p={isMounted:function(){return!1},enqueueForceUpdate:function(){},enqueueReplaceState:function(){},enqueueSetState:function(){}},m=Object.assign,g={};function y(e,t,n){this.props=e,this.context=t,this.refs=g,this.updater=n||p}function b(){}function v(e,t,n){this.props=e,this.context=t,this.refs=g,this.updater=n||p}y.prototype.isReactComponent={},y.prototype.setState=function(e,t){if(\"object\"!=typeof e&&\"function\"!=typeof e&&null!=e)throw Error(\"takes an object of state variables to update or a function which returns an object of state variables.\");this.updater.enqueueSetState(this,e,t,\"setState\")},y.prototype.forceUpdate=function(e){this.updater.enqueueForceUpdate(this,e,\"forceUpdate\")},b.prototype=y.prototype;var k=v.prototype=new b;k.constructor=v,m(k,y.prototype),k.isPureReactComponent=!0;var w=Array.isArray;function S(){}var x={H:null,A:null,T:null,S:null},E=Object.prototype.hasOwnProperty;function C(e,n,r){var i=r.ref;return{$$typeof:t,type:e,key:n,ref:void 0!==i?i:null,props:r}}function T(e){return\"object\"==typeof e&&null!==e&&e.$$typeof===t}var P=/\\/+/g;function M(e,t){return\"object\"==typeof e&&null!==e&&null!=e.key?function(e){var t={\"=\":\"=0\",\":\":\"=2\"};return\"$\"+e.replace(/[=:]/g,function(e){return t[e]})}(\"\"+e.key):t.toString(36)}function z(e,r,i,a,s){var l=typeof e;(\"undefined\"===l||\"boolean\"===l)&&(e=null);var o=!1;if(null===e)o=!0;else switch(l){case\"bigint\":case\"string\":case\"number\":o=!0;break;case\"object\":switch(e.$$typeof){case t:case n:o=!0;break;case d:return z((o=e._init)(e._payload),r,i,a,s)}}if(o)return s=s(e),o=\"\"===a?\".\"+M(e,0):a,w(s)?(i=\"\",null!=o&&(i=o.replace(P,\"$&/\")+\"/\"),z(s,r,i,\"\",function(e){return e})):null!=s&&(T(s)&&(s=function(e,t){return C(e.type,t,e.props)}(s,i+(null==s.key||e&&e.key===s.key?\"\":(\"\"+s.key).replace(P,\"$&/\")+\"/\")+o)),r.push(s)),1;o=0;var u=\"\"===a?\".\":a+\":\";if(w(e))for(var c=0;c<e.length;c++)o+=z(a=e[c],r,i,l=u+M(a,c),s);else if(c=function(e){return null===e||\"object\"!=typeof e?null:\"function\"==typeof(e=f&&e[f]||e[\"@@iterator\"])?e:null}(e),\"function\"==typeof c)for(e=c.call(e),c=0;!(a=e.next()).done;)o+=z(a=a.value,r,i,l=u+M(a,c++),s);else if(\"object\"===l){if(\"function\"==typeof e.then)return z(function(e){switch(e.status){case\"fulfilled\":return e.value;case\"rejected\":throw e.reason;default:switch(\"string\"==typeof e.status?e.then(S,S):(e.status=\"pending\",e.then(function(t){\"pending\"===e.status&&(e.status=\"fulfilled\",e.value=t)},function(t){\"pending\"===e.status&&(e.status=\"rejected\",e.reason=t)})),e.status){case\"fulfilled\":return e.value;case\"rejected\":throw e.reason}}throw e}(e),r,i,a,s);throw r=String(e),Error(\"Objects are not valid as a React child (found: \"+(\"[object Object]\"===r?\"object with keys {\"+Object.keys(e).join(\", \")+\"}\":r)+\"). If you meant to render a collection of children, use an array instead.\")}return o}function A(e,t,n){if(null==e)return e;var r=[],i=0;return z(e,r,\"\",\"\",function(e){return t.call(n,e,i++)}),r}function N(e){if(-1===e._status){var t=e._result;(t=t()).then(function(t){(0===e._status||-1===e._status)&&(e._status=1,e._result=t)},function(t){(0===e._status||-1===e._status)&&(e._status=2,e._result=t)}),-1===e._status&&(e._status=0,e._result=t)}if(1===e._status)return e._result.default;throw e._result}var _=\"function\"==typeof reportError?reportError:function(e){if(\"object\"==typeof window&&\"function\"==typeof window.ErrorEvent){var t=new window.ErrorEvent(\"error\",{bubbles:!0,cancelable:!0,message:\"object\"==typeof e&&null!==e&&\"string\"==typeof e.message?String(e.message):String(e),error:e});if(!window.dispatchEvent(t))return}else if(\"object\"==typeof process&&\"function\"==typeof process.emit)return void process.emit(\"uncaughtException\",e);console.error(e)},L={map:A,forEach:function(e,t,n){A(e,function(){t.apply(this,arguments)},n)},count:function(e){var t=0;return A(e,function(){t++}),t},toArray:function(e){return A(e,function(e){return e})||[]},only:function(e){if(!T(e))throw Error(\"React.Children.only expected to receive a single React element child.\");return e}};e.Activity=h,e.Children=L,e.Component=y,e.Fragment=r,e.Profiler=a,e.PureComponent=v,e.StrictMode=i,e.Suspense=u,e.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE=x,e.__COMPILER_RUNTIME={__proto__:null,c:function(e){return x.H.useMemoCache(e)}},e.cache=function(e){return function(){return e.apply(null,arguments)}},e.cacheSignal=function(){return null},e.cloneElement=function(e,t,n){if(null==e)throw Error(\"The argument must be a React element, but you passed \"+e+\".\");var r=m({},e.props),i=e.key;if(null!=t)for(a in void 0!==t.key&&(i=\"\"+t.key),t)!E.call(t,a)||\"key\"===a||\"__self\"===a||\"__source\"===a||\"ref\"===a&&void 0===t.ref||(r[a]=t[a]);var a=arguments.length-2;if(1===a)r.children=n;else if(1<a){for(var s=Array(a),l=0;l<a;l++)s[l]=arguments[l+2];r.children=s}return C(e.type,i,r)},e.createContext=function(e){return(e={$$typeof:l,_currentValue:e,_currentValue2:e,_threadCount:0,Provider:null,Consumer:null}).Provider=e,e.Consumer={$$typeof:s,_context:e},e},e.createElement=function(e,t,n){var r,i={},a=null;if(null!=t)for(r in void 0!==t.key&&(a=\"\"+t.key),t)E.call(t,r)&&\"key\"!==r&&\"__self\"!==r&&\"__source\"!==r&&(i[r]=t[r]);var s=arguments.length-2;if(1===s)i.children=n;else if(1<s){for(var l=Array(s),o=0;o<s;o++)l[o]=arguments[o+2];i.children=l}if(e&&e.defaultProps)for(r in s=e.defaultProps)void 0===i[r]&&(i[r]=s[r]);return C(e,a,i)},e.createRef=function(){return{current:null}},e.forwardRef=function(e){return{$$typeof:o,render:e}},e.isValidElement=T,e.lazy=function(e){return{$$typeof:d,_payload:{_status:-1,_result:e},_init:N}},e.memo=function(e,t){return{$$typeof:c,type:e,compare:void 0===t?null:t}},e.startTransition=function(e){var t=x.T,n={};x.T=n;try{var r=e(),i=x.S;null!==i&&i(n,r),\"object\"==typeof r&&null!==r&&\"function\"==typeof r.then&&r.then(S,_)}catch(e){_(e)}finally{null!==t&&null!==n.types&&(t.types=n.types),x.T=t}},e.unstable_useCacheRefresh=function(){return x.H.useCacheRefresh()},e.use=function(e){return x.H.use(e)},e.useActionState=function(e,t,n){return x.H.useActionState(e,t,n)},e.useCallback=function(e,t){return x.H.useCallback(e,t)},e.useContext=function(e){return x.H.useContext(e)},e.useDebugValue=function(){},e.useDeferredValue=function(e,t){return x.H.useDeferredValue(e,t)},e.useEffect=function(e,t){return x.H.useEffect(e,t)},e.useEffectEvent=function(e){return x.H.useEffectEvent(e)},e.useId=function(){return x.H.useId()},e.useImperativeHandle=function(e,t,n){return x.H.useImperativeHandle(e,t,n)},e.useInsertionEffect=function(e,t){return x.H.useInsertionEffect(e,t)},e.useLayoutEffect=function(e,t){return x.H.useLayoutEffect(e,t)},e.useMemo=function(e,t){return x.H.useMemo(e,t)},e.useOptimistic=function(e,t){return x.H.useOptimistic(e,t)},e.useReducer=function(e,t,n){return x.H.useReducer(e,t,n)},e.useRef=function(e){return x.H.useRef(e)},e.useState=function(e){return x.H.useState(e)},e.useSyncExternalStore=function(e,t,n){return x.H.useSyncExternalStore(e,t,n)},e.useTransition=function(){return x.H.useTransition()},e.version=\"19.2.6\"}),h=s((e,t)=>{t.exports=d()}),f=s(e=>{var t=h();function n(e){var t=\"https://react.dev/errors/\"+e;if(1<arguments.length){t+=\"?args[]=\"+encodeURIComponent(arguments[1]);for(var n=2;n<arguments.length;n++)t+=\"&args[]=\"+encodeURIComponent(arguments[n])}return\"Minified React error #\"+e+\"; visit \"+t+\" for the full message or use the non-minified dev environment for full errors and additional helpful warnings.\"}function r(){}var i={d:{f:r,r:function(){throw Error(n(522))},D:r,C:r,L:r,m:r,X:r,S:r,M:r},p:0,findDOMNode:null},a=Symbol.for(\"react.portal\"),s=t.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;function l(e,t){return\"font\"===e?\"\":\"string\"==typeof t?\"use-credentials\"===t?t:\"\":void 0}e.__DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE=i,e.createPortal=function(e,t){var r=2<arguments.length&&void 0!==arguments[2]?arguments[2]:null;if(!t||1!==t.nodeType&&9!==t.nodeType&&11!==t.nodeType)throw Error(n(299));return function(e,t,n){var r=3<arguments.length&&void 0!==arguments[3]?arguments[3]:null;return{$$typeof:a,key:null==r?null:\"\"+r,children:e,containerInfo:t,implementation:n}}(e,t,null,r)},e.flushSync=function(e){var t=s.T,n=i.p;try{if(s.T=null,i.p=2,e)return e()}finally{s.T=t,i.p=n,i.d.f()}},e.preconnect=function(e,t){\"string\"==typeof e&&(t=t?\"string\"==typeof(t=t.crossOrigin)?\"use-credentials\"===t?t:\"\":void 0:null,i.d.C(e,t))},e.prefetchDNS=function(e){\"string\"==typeof e&&i.d.D(e)},e.preinit=function(e,t){if(\"string\"==typeof e&&t&&\"string\"==typeof t.as){var n=t.as,r=l(n,t.crossOrigin),a=\"string\"==typeof t.integrity?t.integrity:void 0,s=\"string\"==typeof t.fetchPriority?t.fetchPriority:void 0;\"style\"===n?i.d.S(e,\"string\"==typeof t.precedence?t.precedence:void 0,{crossOrigin:r,integrity:a,fetchPriority:s}):\"script\"===n&&i.d.X(e,{crossOrigin:r,integrity:a,fetchPriority:s,nonce:\"string\"==typeof t.nonce?t.nonce:void 0})}},e.preinitModule=function(e,t){if(\"string\"==typeof e)if(\"object\"==typeof t&&null!==t){if(null==t.as||\"script\"===t.as){var n=l(t.as,t.crossOrigin);i.d.M(e,{crossOrigin:n,integrity:\"string\"==typeof t.integrity?t.integrity:void 0,nonce:\"string\"==typeof t.nonce?t.nonce:void 0})}}else null==t&&i.d.M(e)},e.preload=function(e,t){if(\"string\"==typeof e&&\"object\"==typeof t&&null!==t&&\"string\"==typeof t.as){var n=t.as,r=l(n,t.crossOrigin);i.d.L(e,n,{crossOrigin:r,integrity:\"string\"==typeof t.integrity?t.integrity:void 0,nonce:\"string\"==typeof t.nonce?t.nonce:void 0,type:\"string\"==typeof t.type?t.type:void 0,fetchPriority:\"string\"==typeof t.fetchPriority?t.fetchPriority:void 0,referrerPolicy:\"string\"==typeof t.referrerPolicy?t.referrerPolicy:void 0,imageSrcSet:\"string\"==typeof t.imageSrcSet?t.imageSrcSet:void 0,imageSizes:\"string\"==typeof t.imageSizes?t.imageSizes:void 0,media:\"string\"==typeof t.media?t.media:void 0})}},e.preloadModule=function(e,t){if(\"string\"==typeof e)if(t){var n=l(t.as,t.crossOrigin);i.d.m(e,{as:\"string\"==typeof t.as&&\"script\"!==t.as?t.as:void 0,crossOrigin:n,integrity:\"string\"==typeof t.integrity?t.integrity:void 0})}else i.d.m(e)},e.requestFormReset=function(e){i.d.r(e)},e.unstable_batchedUpdates=function(e,t){return e(t)},e.useFormState=function(e,t,n){return s.H.useFormState(e,t,n)},e.useFormStatus=function(){return s.H.useHostTransitionStatus()},e.version=\"19.2.6\"}),p=s((e,t)=>{(function e(){if(!(typeof __REACT_DEVTOOLS_GLOBAL_HOOK__>\"u\"||\"function\"!=typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE))try{__REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE(e)}catch(e){console.error(e)}})(),t.exports=f()}),m=s(e=>{var t=c(),n=h(),r=p();function i(e){var t=\"https://react.dev/errors/\"+e;if(1<arguments.length){t+=\"?args[]=\"+encodeURIComponent(arguments[1]);for(var n=2;n<arguments.length;n++)t+=\"&args[]=\"+encodeURIComponent(arguments[n])}return\"Minified React error #\"+e+\"; visit \"+t+\" for the full message or use the non-minified dev environment for full errors and additional helpful warnings.\"}function a(e){return!(!e||1!==e.nodeType&&9!==e.nodeType&&11!==e.nodeType)}function s(e){var t=e,n=e;if(e.alternate)for(;t.return;)t=t.return;else{e=t;do{!!(4098&(t=e).flags)&&(n=t.return),e=t.return}while(e)}return 3===t.tag?n:null}function l(e){if(13===e.tag){var t=e.memoizedState;if(null===t&&null!==(e=e.alternate)&&(t=e.memoizedState),null!==t)return t.dehydrated}return null}function o(e){if(31===e.tag){var t=e.memoizedState;if(null===t&&null!==(e=e.alternate)&&(t=e.memoizedState),null!==t)return t.dehydrated}return null}function u(e){if(s(e)!==e)throw Error(i(188))}function d(e){var t=e.tag;if(5===t||26===t||27===t||6===t)return e;for(e=e.child;null!==e;){if(null!==(t=d(e)))return t;e=e.sibling}return null}var f=Object.assign,m=Symbol.for(\"react.element\"),g=Symbol.for(\"react.transitional.element\"),y=Symbol.for(\"react.portal\"),b=Symbol.for(\"react.fragment\"),v=Symbol.for(\"react.strict_mode\"),k=Symbol.for(\"react.profiler\"),w=Symbol.for(\"react.consumer\"),S=Symbol.for(\"react.context\"),x=Symbol.for(\"react.forward_ref\"),E=Symbol.for(\"react.suspense\"),C=Symbol.for(\"react.suspense_list\"),T=Symbol.for(\"react.memo\"),P=Symbol.for(\"react.lazy\"),M=Symbol.for(\"react.activity\"),z=Symbol.for(\"react.memo_cache_sentinel\"),A=Symbol.iterator;function N(e){return null===e||\"object\"!=typeof e?null:\"function\"==typeof(e=A&&e[A]||e[\"@@iterator\"])?e:null}var _=Symbol.for(\"react.client.reference\");function L(e){if(null==e)return null;if(\"function\"==typeof e)return e.$$typeof===_?null:e.displayName||e.name||null;if(\"string\"==typeof e)return e;switch(e){case b:return\"Fragment\";case k:return\"Profiler\";case v:return\"StrictMode\";case E:return\"Suspense\";case C:return\"SuspenseList\";case M:return\"Activity\"}if(\"object\"==typeof e)switch(e.$$typeof){case y:return\"Portal\";case S:return e.displayName||\"Context\";case w:return(e._context.displayName||\"Context\")+\".Consumer\";case x:var t=e.render;return(e=e.displayName)||(e=\"\"!==(e=t.displayName||t.name||\"\")?\"ForwardRef(\"+e+\")\":\"ForwardRef\"),e;case T:return null!==(t=e.displayName||null)?t:L(e.type)||\"Memo\";case P:t=e._payload,e=e._init;try{return L(e(t))}catch{}}return null}var R=Array.isArray,F=n.__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE,D=r.__DOM_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE,O={pending:!1,data:null,method:null,action:null},I=[],j=-1;function $(e){return{current:e}}function U(e){0>j||(e.current=I[j],I[j]=null,j--)}function q(e,t){j++,I[j]=e.current,e.current=t}var B,H,V=$(null),W=$(null),G=$(null),Q=$(null);function K(e,t){switch(q(G,t),q(W,e),q(V,null),t.nodeType){case 9:case 11:e=(e=t.documentElement)&&(e=e.namespaceURI)?bd(e):0;break;default:if(e=t.tagName,t=t.namespaceURI)e=vd(t=bd(t),e);else switch(e){case\"svg\":e=1;break;case\"math\":e=2;break;default:e=0}}U(V),q(V,e)}function Y(){U(V),U(W),U(G)}function X(e){null!==e.memoizedState&&q(Q,e);var t=V.current,n=vd(t,e.type);t!==n&&(q(W,e),q(V,n))}function Z(e){W.current===e&&(U(V),U(W)),Q.current===e&&(U(Q),dh._currentValue=O)}function J(e){if(void 0===B)try{throw Error()}catch(e){var t=e.stack.trim().match(/\\n( *(at )?)/);B=t&&t[1]||\"\",H=-1<e.stack.indexOf(\"\\n    at\")?\" (<anonymous>)\":-1<e.stack.indexOf(\"@\")?\"@unknown:0:0\":\"\"}return\"\\n\"+B+e+H}var ee=!1;function te(e,t){if(!e||ee)return\"\";ee=!0;var n=Error.prepareStackTrace;Error.prepareStackTrace=void 0;try{var r={DetermineComponentFrameRoot:function(){try{if(t){var n=function(){throw Error()};if(Object.defineProperty(n.prototype,\"props\",{set:function(){throw Error()}}),\"object\"==typeof Reflect&&Reflect.construct){try{Reflect.construct(n,[])}catch(e){var r=e}Reflect.construct(e,[],n)}else{try{n.call()}catch(e){r=e}e.call(n.prototype)}}else{try{throw Error()}catch(e){r=e}(n=e())&&\"function\"==typeof n.catch&&n.catch(function(){})}}catch(e){if(e&&r&&\"string\"==typeof e.stack)return[e.stack,r.stack]}return[null,null]}};r.DetermineComponentFrameRoot.displayName=\"DetermineComponentFrameRoot\";var i=Object.getOwnPropertyDescriptor(r.DetermineComponentFrameRoot,\"name\");i&&i.configurable&&Object.defineProperty(r.DetermineComponentFrameRoot,\"name\",{value:\"DetermineComponentFrameRoot\"});var a=r.DetermineComponentFrameRoot(),s=a[0],l=a[1];if(s&&l){var o=s.split(\"\\n\"),u=l.split(\"\\n\");for(i=r=0;r<o.length&&!o[r].includes(\"DetermineComponentFrameRoot\");)r++;for(;i<u.length&&!u[i].includes(\"DetermineComponentFrameRoot\");)i++;if(r===o.length||i===u.length)for(r=o.length-1,i=u.length-1;1<=r&&0<=i&&o[r]!==u[i];)i--;for(;1<=r&&0<=i;r--,i--)if(o[r]!==u[i]){if(1!==r||1!==i)do{if(r--,0>--i||o[r]!==u[i]){var c=\"\\n\"+o[r].replace(\" at new \",\" at \");return e.displayName&&c.includes(\"<anonymous>\")&&(c=c.replace(\"<anonymous>\",e.displayName)),c}}while(1<=r&&0<=i);break}}}finally{ee=!1,Error.prepareStackTrace=n}return(n=e?e.displayName||e.name:\"\")?J(n):\"\"}function ne(e,t){switch(e.tag){case 26:case 27:case 5:return J(e.type);case 16:return J(\"Lazy\");case 13:return e.child!==t&&null!==t?J(\"Suspense Fallback\"):J(\"Suspense\");case 19:return J(\"SuspenseList\");case 0:case 15:return te(e.type,!1);case 11:return te(e.type.render,!1);case 1:return te(e.type,!0);case 31:return J(\"Activity\");default:return\"\"}}function re(e){try{var t=\"\",n=null;do{t+=ne(e,n),n=e,e=e.return}while(e);return t}catch(e){return\"\\nError generating stack: \"+e.message+\"\\n\"+e.stack}}var ie=Object.prototype.hasOwnProperty,ae=t.unstable_scheduleCallback,se=t.unstable_cancelCallback,le=t.unstable_shouldYield,oe=t.unstable_requestPaint,ue=t.unstable_now,ce=t.unstable_getCurrentPriorityLevel,de=t.unstable_ImmediatePriority,he=t.unstable_UserBlockingPriority,fe=t.unstable_NormalPriority,pe=t.unstable_LowPriority,me=t.unstable_IdlePriority,ge=t.log,ye=t.unstable_setDisableYieldValue,be=null,ve=null;function ke(e){if(\"function\"==typeof ge&&ye(e),ve&&\"function\"==typeof ve.setStrictMode)try{ve.setStrictMode(be,e)}catch{}}var we=Math.clz32?Math.clz32:function(e){return 0==(e>>>=0)?32:31-(Se(e)/xe|0)|0},Se=Math.log,xe=Math.LN2,Ee=256,Ce=262144,Te=4194304;function Pe(e){var t=42&e;if(0!==t)return t;switch(e&-e){case 1:return 1;case 2:return 2;case 4:return 4;case 8:return 8;case 16:return 16;case 32:return 32;case 64:return 64;case 128:return 128;case 256:case 512:case 1024:case 2048:case 4096:case 8192:case 16384:case 32768:case 65536:case 131072:return 261888&e;case 262144:case 524288:case 1048576:case 2097152:return 3932160&e;case 4194304:case 8388608:case 16777216:case 33554432:return 62914560&e;case 67108864:return 67108864;case 134217728:return 134217728;case 268435456:return 268435456;case 536870912:return 536870912;case 1073741824:return 0;default:return e}}function Me(e,t,n){var r=e.pendingLanes;if(0===r)return 0;var i=0,a=e.suspendedLanes,s=e.pingedLanes;e=e.warmLanes;var l=134217727&r;return 0!==l?0!==(r=l&~a)?i=Pe(r):0!==(s&=l)?i=Pe(s):n||0!==(n=l&~e)&&(i=Pe(n)):0!==(l=r&~a)?i=Pe(l):0!==s?i=Pe(s):n||0!==(n=r&~e)&&(i=Pe(n)),0===i?0:0!==t&&t!==i&&0===(t&a)&&((a=i&-i)>=(n=t&-t)||32===a&&4194048&n)?t:i}function ze(e,t){return 0===(e.pendingLanes&~(e.suspendedLanes&~e.pingedLanes)&t)}function Ae(e,t){switch(e){case 1:case 2:case 4:case 8:case 64:return t+250;case 16:case 32:case 128:case 256:case 512:case 1024:case 2048:case 4096:case 8192:case 16384:case 32768:case 65536:case 131072:case 262144:case 524288:case 1048576:case 2097152:return t+5e3;default:return-1}}function Ne(){var e=Te;return!(62914560&(Te<<=1))&&(Te=4194304),e}function _e(e){for(var t=[],n=0;31>n;n++)t.push(e);return t}function Le(e,t){e.pendingLanes|=t,268435456!==t&&(e.suspendedLanes=0,e.pingedLanes=0,e.warmLanes=0)}function Re(e,t,n){e.pendingLanes|=t,e.suspendedLanes&=~t;var r=31-we(t);e.entangledLanes|=t,e.entanglements[r]=1073741824|e.entanglements[r]|261930&n}function Fe(e,t){var n=e.entangledLanes|=t;for(e=e.entanglements;n;){var r=31-we(n),i=1<<r;i&t|e[r]&t&&(e[r]|=t),n&=~i}}function De(e,t){var n=t&-t;return 0!==((n=42&n?1:Oe(n))&(e.suspendedLanes|t))?0:n}function Oe(e){switch(e){case 2:e=1;break;case 8:e=4;break;case 32:e=16;break;case 256:case 512:case 1024:case 2048:case 4096:case 8192:case 16384:case 32768:case 65536:case 131072:case 262144:case 524288:case 1048576:case 2097152:case 4194304:case 8388608:case 16777216:case 33554432:e=128;break;case 268435456:e=134217728;break;default:e=0}return e}function Ie(e){return 2<(e&=-e)?8<e?134217727&e?32:268435456:8:2}function je(){var e=D.p;return 0!==e?e:void 0===(e=window.event)?32:Ph(e.type)}function $e(e,t){var n=D.p;try{return D.p=e,t()}finally{D.p=n}}var Ue=Math.random().toString(36).slice(2),qe=\"__reactFiber$\"+Ue,Be=\"__reactProps$\"+Ue,He=\"__reactContainer$\"+Ue,Ve=\"__reactEvents$\"+Ue,We=\"__reactListeners$\"+Ue,Ge=\"__reactHandles$\"+Ue,Qe=\"__reactResources$\"+Ue,Ke=\"__reactMarker$\"+Ue;function Ye(e){delete e[qe],delete e[Be],delete e[Ve],delete e[We],delete e[Ge]}function Xe(e){var t=e[qe];if(t)return t;for(var n=e.parentNode;n;){if(t=n[He]||n[qe]){if(n=t.alternate,null!==t.child||null!==n&&null!==n.child)for(e=Od(e);null!==e;){if(n=e[qe])return n;e=Od(e)}return t}n=(e=n).parentNode}return null}function Ze(e){if(e=e[qe]||e[He]){var t=e.tag;if(5===t||6===t||13===t||31===t||26===t||27===t||3===t)return e}return null}function Je(e){var t=e.tag;if(5===t||26===t||27===t||6===t)return e.stateNode;throw Error(i(33))}function et(e){var t=e[Qe];return t||(t=e[Qe]={hoistableStyles:new Map,hoistableScripts:new Map}),t}function tt(e){e[Ke]=!0}var nt=new Set,rt={};function it(e,t){at(e,t),at(e+\"Capture\",t)}function at(e,t){for(rt[e]=t,e=0;e<t.length;e++)nt.add(t[e])}var st=RegExp(\"^[:A-Z_a-z\\\\u00C0-\\\\u00D6\\\\u00D8-\\\\u00F6\\\\u00F8-\\\\u02FF\\\\u0370-\\\\u037D\\\\u037F-\\\\u1FFF\\\\u200C-\\\\u200D\\\\u2070-\\\\u218F\\\\u2C00-\\\\u2FEF\\\\u3001-\\\\uD7FF\\\\uF900-\\\\uFDCF\\\\uFDF0-\\\\uFFFD][:A-Z_a-z\\\\u00C0-\\\\u00D6\\\\u00D8-\\\\u00F6\\\\u00F8-\\\\u02FF\\\\u0370-\\\\u037D\\\\u037F-\\\\u1FFF\\\\u200C-\\\\u200D\\\\u2070-\\\\u218F\\\\u2C00-\\\\u2FEF\\\\u3001-\\\\uD7FF\\\\uF900-\\\\uFDCF\\\\uFDF0-\\\\uFFFD\\\\-.0-9\\\\u00B7\\\\u0300-\\\\u036F\\\\u203F-\\\\u2040]*$\"),lt={},ot={};function ut(e,t,n){if(function(e){return!!ie.call(ot,e)||!ie.call(lt,e)&&(st.test(e)?ot[e]=!0:(lt[e]=!0,!1))}(t))if(null===n)e.removeAttribute(t);else{switch(typeof n){case\"undefined\":case\"function\":case\"symbol\":return void e.removeAttribute(t);case\"boolean\":var r=t.toLowerCase().slice(0,5);if(\"data-\"!==r&&\"aria-\"!==r)return void e.removeAttribute(t)}e.setAttribute(t,\"\"+n)}}function ct(e,t,n){if(null===n)e.removeAttribute(t);else{switch(typeof n){case\"undefined\":case\"function\":case\"symbol\":case\"boolean\":return void e.removeAttribute(t)}e.setAttribute(t,\"\"+n)}}function dt(e,t,n,r){if(null===r)e.removeAttribute(n);else{switch(typeof r){case\"undefined\":case\"function\":case\"symbol\":case\"boolean\":return void e.removeAttribute(n)}e.setAttributeNS(t,n,\"\"+r)}}function ht(e){switch(typeof e){case\"bigint\":case\"boolean\":case\"number\":case\"string\":case\"undefined\":case\"object\":return e;default:return\"\"}}function ft(e){var t=e.type;return(e=e.nodeName)&&\"input\"===e.toLowerCase()&&(\"checkbox\"===t||\"radio\"===t)}function pt(e){if(!e._valueTracker){var t=ft(e)?\"checked\":\"value\";e._valueTracker=function(e,t,n){var r=Object.getOwnPropertyDescriptor(e.constructor.prototype,t);if(!e.hasOwnProperty(t)&&typeof r<\"u\"&&\"function\"==typeof r.get&&\"function\"==typeof r.set){var i=r.get,a=r.set;return Object.defineProperty(e,t,{configurable:!0,get:function(){return i.call(this)},set:function(e){n=\"\"+e,a.call(this,e)}}),Object.defineProperty(e,t,{enumerable:r.enumerable}),{getValue:function(){return n},setValue:function(e){n=\"\"+e},stopTracking:function(){e._valueTracker=null,delete e[t]}}}}(e,t,\"\"+e[t])}}function mt(e){if(!e)return!1;var t=e._valueTracker;if(!t)return!0;var n=t.getValue(),r=\"\";return e&&(r=ft(e)?e.checked?\"true\":\"false\":e.value),(e=r)!==n&&(t.setValue(e),!0)}function gt(e){if(typeof(e=e||(typeof document<\"u\"?document:void 0))>\"u\")return null;try{return e.activeElement||e.body}catch{return e.body}}var yt=/[\\n\"\\\\]/g;function bt(e){return e.replace(yt,function(e){return\"\\\\\"+e.charCodeAt(0).toString(16)+\" \"})}function vt(e,t,n,r,i,a,s,l){e.name=\"\",null!=s&&\"function\"!=typeof s&&\"symbol\"!=typeof s&&\"boolean\"!=typeof s?e.type=s:e.removeAttribute(\"type\"),null!=t?\"number\"===s?(0===t&&\"\"===e.value||e.value!=t)&&(e.value=\"\"+ht(t)):e.value!==\"\"+ht(t)&&(e.value=\"\"+ht(t)):\"submit\"!==s&&\"reset\"!==s||e.removeAttribute(\"value\"),null!=t?wt(e,s,ht(t)):null!=n?wt(e,s,ht(n)):null!=r&&e.removeAttribute(\"value\"),null==i&&null!=a&&(e.defaultChecked=!!a),null!=i&&(e.checked=i&&\"function\"!=typeof i&&\"symbol\"!=typeof i),null!=l&&\"function\"!=typeof l&&\"symbol\"!=typeof l&&\"boolean\"!=typeof l?e.name=\"\"+ht(l):e.removeAttribute(\"name\")}function kt(e,t,n,r,i,a,s,l){if(null!=a&&\"function\"!=typeof a&&\"symbol\"!=typeof a&&\"boolean\"!=typeof a&&(e.type=a),null!=t||null!=n){if((\"submit\"===a||\"reset\"===a)&&null==t)return void pt(e);n=null!=n?\"\"+ht(n):\"\",t=null!=t?\"\"+ht(t):n,l||t===e.value||(e.value=t),e.defaultValue=t}r=\"function\"!=typeof(r=r??i)&&\"symbol\"!=typeof r&&!!r,e.checked=l?e.checked:!!r,e.defaultChecked=!!r,null!=s&&\"function\"!=typeof s&&\"symbol\"!=typeof s&&\"boolean\"!=typeof s&&(e.name=s),pt(e)}function wt(e,t,n){\"number\"===t&&gt(e.ownerDocument)===e||e.defaultValue===\"\"+n||(e.defaultValue=\"\"+n)}function St(e,t,n,r){if(e=e.options,t){t={};for(var i=0;i<n.length;i++)t[\"$\"+n[i]]=!0;for(n=0;n<e.length;n++)i=t.hasOwnProperty(\"$\"+e[n].value),e[n].selected!==i&&(e[n].selected=i),i&&r&&(e[n].defaultSelected=!0)}else{for(n=\"\"+ht(n),t=null,i=0;i<e.length;i++){if(e[i].value===n)return e[i].selected=!0,void(r&&(e[i].defaultSelected=!0));null!==t||e[i].disabled||(t=e[i])}null!==t&&(t.selected=!0)}}function xt(e,t,n){null==t||((t=\"\"+ht(t))!==e.value&&(e.value=t),null!=n)?e.defaultValue=null!=n?\"\"+ht(n):\"\":e.defaultValue!==t&&(e.defaultValue=t)}function Et(e,t,n,r){if(null==t){if(null!=r){if(null!=n)throw Error(i(92));if(R(r)){if(1<r.length)throw Error(i(93));r=r[0]}n=r}null==n&&(n=\"\"),t=n}n=ht(t),e.defaultValue=n,(r=e.textContent)===n&&\"\"!==r&&null!==r&&(e.value=r),pt(e)}function Ct(e,t){if(t){var n=e.firstChild;if(n&&n===e.lastChild&&3===n.nodeType)return void(n.nodeValue=t)}e.textContent=t}var Tt=new Set(\"animationIterationCount aspectRatio borderImageOutset borderImageSlice borderImageWidth boxFlex boxFlexGroup boxOrdinalGroup columnCount columns flex flexGrow flexPositive flexShrink flexNegative flexOrder gridArea gridRow gridRowEnd gridRowSpan gridRowStart gridColumn gridColumnEnd gridColumnSpan gridColumnStart fontWeight lineClamp lineHeight opacity order orphans scale tabSize widows zIndex zoom fillOpacity floodOpacity stopOpacity strokeDasharray strokeDashoffset strokeMiterlimit strokeOpacity strokeWidth MozAnimationIterationCount MozBoxFlex MozBoxFlexGroup MozLineClamp msAnimationIterationCount msFlex msZoom msFlexGrow msFlexNegative msFlexOrder msFlexPositive msFlexShrink msGridColumn msGridColumnSpan msGridRow msGridRowSpan WebkitAnimationIterationCount WebkitBoxFlex WebKitBoxFlexGroup WebkitBoxOrdinalGroup WebkitColumnCount WebkitColumns WebkitFlex WebkitFlexGrow WebkitFlexPositive WebkitFlexShrink WebkitLineClamp\".split(\" \"));function Pt(e,t,n){var r=0===t.indexOf(\"--\");null==n||\"boolean\"==typeof n||\"\"===n?r?e.setProperty(t,\"\"):\"float\"===t?e.cssFloat=\"\":e[t]=\"\":r?e.setProperty(t,n):\"number\"!=typeof n||0===n||Tt.has(t)?\"float\"===t?e.cssFloat=n:e[t]=(\"\"+n).trim():e[t]=n+\"px\"}function Mt(e,t,n){if(null!=t&&\"object\"!=typeof t)throw Error(i(62));if(e=e.style,null!=n){for(var r in n)!n.hasOwnProperty(r)||null!=t&&t.hasOwnProperty(r)||(0===r.indexOf(\"--\")?e.setProperty(r,\"\"):\"float\"===r?e.cssFloat=\"\":e[r]=\"\");for(var a in t)r=t[a],t.hasOwnProperty(a)&&n[a]!==r&&Pt(e,a,r)}else for(var s in t)t.hasOwnProperty(s)&&Pt(e,s,t[s])}function zt(e){if(-1===e.indexOf(\"-\"))return!1;switch(e){case\"annotation-xml\":case\"color-profile\":case\"font-face\":case\"font-face-src\":case\"font-face-uri\":case\"font-face-format\":case\"font-face-name\":case\"missing-glyph\":return!1;default:return!0}}var At=new Map([[\"acceptCharset\",\"accept-charset\"],[\"htmlFor\",\"for\"],[\"httpEquiv\",\"http-equiv\"],[\"crossOrigin\",\"crossorigin\"],[\"accentHeight\",\"accent-height\"],[\"alignmentBaseline\",\"alignment-baseline\"],[\"arabicForm\",\"arabic-form\"],[\"baselineShift\",\"baseline-shift\"],[\"capHeight\",\"cap-height\"],[\"clipPath\",\"clip-path\"],[\"clipRule\",\"clip-rule\"],[\"colorInterpolation\",\"color-interpolation\"],[\"colorInterpolationFilters\",\"color-interpolation-filters\"],[\"colorProfile\",\"color-profile\"],[\"colorRendering\",\"color-rendering\"],[\"dominantBaseline\",\"dominant-baseline\"],[\"enableBackground\",\"enable-background\"],[\"fillOpacity\",\"fill-opacity\"],[\"fillRule\",\"fill-rule\"],[\"floodColor\",\"flood-color\"],[\"floodOpacity\",\"flood-opacity\"],[\"fontFamily\",\"font-family\"],[\"fontSize\",\"font-size\"],[\"fontSizeAdjust\",\"font-size-adjust\"],[\"fontStretch\",\"font-stretch\"],[\"fontStyle\",\"font-style\"],[\"fontVariant\",\"font-variant\"],[\"fontWeight\",\"font-weight\"],[\"glyphName\",\"glyph-name\"],[\"glyphOrientationHorizontal\",\"glyph-orientation-horizontal\"],[\"glyphOrientationVertical\",\"glyph-orientation-vertical\"],[\"horizAdvX\",\"horiz-adv-x\"],[\"horizOriginX\",\"horiz-origin-x\"],[\"imageRendering\",\"image-rendering\"],[\"letterSpacing\",\"letter-spacing\"],[\"lightingColor\",\"lighting-color\"],[\"markerEnd\",\"marker-end\"],[\"markerMid\",\"marker-mid\"],[\"markerStart\",\"marker-start\"],[\"overlinePosition\",\"overline-position\"],[\"overlineThickness\",\"overline-thickness\"],[\"paintOrder\",\"paint-order\"],[\"panose-1\",\"panose-1\"],[\"pointerEvents\",\"pointer-events\"],[\"renderingIntent\",\"rendering-intent\"],[\"shapeRendering\",\"shape-rendering\"],[\"stopColor\",\"stop-color\"],[\"stopOpacity\",\"stop-opacity\"],[\"strikethroughPosition\",\"strikethrough-position\"],[\"strikethroughThickness\",\"strikethrough-thickness\"],[\"strokeDasharray\",\"stroke-dasharray\"],[\"strokeDashoffset\",\"stroke-dashoffset\"],[\"strokeLinecap\",\"stroke-linecap\"],[\"strokeLinejoin\",\"stroke-linejoin\"],[\"strokeMiterlimit\",\"stroke-miterlimit\"],[\"strokeOpacity\",\"stroke-opacity\"],[\"strokeWidth\",\"stroke-width\"],[\"textAnchor\",\"text-anchor\"],[\"textDecoration\",\"text-decoration\"],[\"textRendering\",\"text-rendering\"],[\"transformOrigin\",\"transform-origin\"],[\"underlinePosition\",\"underline-position\"],[\"underlineThickness\",\"underline-thickness\"],[\"unicodeBidi\",\"unicode-bidi\"],[\"unicodeRange\",\"unicode-range\"],[\"unitsPerEm\",\"units-per-em\"],[\"vAlphabetic\",\"v-alphabetic\"],[\"vHanging\",\"v-hanging\"],[\"vIdeographic\",\"v-ideographic\"],[\"vMathematical\",\"v-mathematical\"],[\"vectorEffect\",\"vector-effect\"],[\"vertAdvY\",\"vert-adv-y\"],[\"vertOriginX\",\"vert-origin-x\"],[\"vertOriginY\",\"vert-origin-y\"],[\"wordSpacing\",\"word-spacing\"],[\"writingMode\",\"writing-mode\"],[\"xmlnsXlink\",\"xmlns:xlink\"],[\"xHeight\",\"x-height\"]]),Nt=/^[\\u0000-\\u001F ]*j[\\r\\n\\t]*a[\\r\\n\\t]*v[\\r\\n\\t]*a[\\r\\n\\t]*s[\\r\\n\\t]*c[\\r\\n\\t]*r[\\r\\n\\t]*i[\\r\\n\\t]*p[\\r\\n\\t]*t[\\r\\n\\t]*:/i;function _t(e){return Nt.test(\"\"+e)?\"javascript:throw new Error('React has blocked a javascript: URL as a security precaution.')\":e}function Lt(){}var Rt=null;function Ft(e){return(e=e.target||e.srcElement||window).correspondingUseElement&&(e=e.correspondingUseElement),3===e.nodeType?e.parentNode:e}var Dt=null,Ot=null;function It(e){var t=Ze(e);if(t&&(e=t.stateNode)){var n=e[Be]||null;e:switch(e=t.stateNode,t.type){case\"input\":if(vt(e,n.value,n.defaultValue,n.defaultValue,n.checked,n.defaultChecked,n.type,n.name),t=n.name,\"radio\"===n.type&&null!=t){for(n=e;n.parentNode;)n=n.parentNode;for(n=n.querySelectorAll('input[name=\"'+bt(\"\"+t)+'\"][type=\"radio\"]'),t=0;t<n.length;t++){var r=n[t];if(r!==e&&r.form===e.form){var a=r[Be]||null;if(!a)throw Error(i(90));vt(r,a.value,a.defaultValue,a.defaultValue,a.checked,a.defaultChecked,a.type,a.name)}}for(t=0;t<n.length;t++)(r=n[t]).form===e.form&&mt(r)}break e;case\"textarea\":xt(e,n.value,n.defaultValue);break e;case\"select\":null!=(t=n.value)&&St(e,!!n.multiple,t,!1)}}}var jt=!1;function $t(e,t,n){if(jt)return e(t,n);jt=!0;try{return e(t)}finally{if(jt=!1,(null!==Dt||null!==Ot)&&(ec(),Dt&&(t=Dt,e=Ot,Ot=Dt=null,It(t),e)))for(t=0;t<e.length;t++)It(e[t])}}function Ut(e,t){var n=e.stateNode;if(null===n)return null;var r=n[Be]||null;if(null===r)return null;n=r[t];e:switch(t){case\"onClick\":case\"onClickCapture\":case\"onDoubleClick\":case\"onDoubleClickCapture\":case\"onMouseDown\":case\"onMouseDownCapture\":case\"onMouseMove\":case\"onMouseMoveCapture\":case\"onMouseUp\":case\"onMouseUpCapture\":case\"onMouseEnter\":(r=!r.disabled)||(r=!(\"button\"===(e=e.type)||\"input\"===e||\"select\"===e||\"textarea\"===e)),e=!r;break e;default:e=!1}if(e)return null;if(n&&\"function\"!=typeof n)throw Error(i(231,t,typeof n));return n}var qt=!(typeof window>\"u\"||typeof window.document>\"u\"||typeof window.document.createElement>\"u\"),Bt=!1;if(qt)try{Ht={},Object.defineProperty(Ht,\"passive\",{get:function(){Bt=!0}}),window.addEventListener(\"test\",Ht,Ht),window.removeEventListener(\"test\",Ht,Ht)}catch{Bt=!1}var Ht,Vt=null,Wt=null,Gt=null;function Qt(){if(Gt)return Gt;var e,t,n=Wt,r=n.length,i=\"value\"in Vt?Vt.value:Vt.textContent,a=i.length;for(e=0;e<r&&n[e]===i[e];e++);var s=r-e;for(t=1;t<=s&&n[r-t]===i[a-t];t++);return Gt=i.slice(e,1<t?1-t:void 0)}function Kt(e){var t=e.keyCode;return\"charCode\"in e?0===(e=e.charCode)&&13===t&&(e=13):e=t,10===e&&(e=13),32<=e||13===e?e:0}function Yt(){return!0}function Xt(){return!1}function Zt(e){function t(t,n,r,i,a){for(var s in this._reactName=t,this._targetInst=r,this.type=n,this.nativeEvent=i,this.target=a,this.currentTarget=null,e)e.hasOwnProperty(s)&&(t=e[s],this[s]=t?t(i):i[s]);return this.isDefaultPrevented=(null!=i.defaultPrevented?i.defaultPrevented:!1===i.returnValue)?Yt:Xt,this.isPropagationStopped=Xt,this}return f(t.prototype,{preventDefault:function(){this.defaultPrevented=!0;var e=this.nativeEvent;e&&(e.preventDefault?e.preventDefault():\"unknown\"!=typeof e.returnValue&&(e.returnValue=!1),this.isDefaultPrevented=Yt)},stopPropagation:function(){var e=this.nativeEvent;e&&(e.stopPropagation?e.stopPropagation():\"unknown\"!=typeof e.cancelBubble&&(e.cancelBubble=!0),this.isPropagationStopped=Yt)},persist:function(){},isPersistent:Yt}),t}var Jt,en,tn,nn={eventPhase:0,bubbles:0,cancelable:0,timeStamp:function(e){return e.timeStamp||Date.now()},defaultPrevented:0,isTrusted:0},rn=Zt(nn),an=f({},nn,{view:0,detail:0}),sn=Zt(an),ln=f({},an,{screenX:0,screenY:0,clientX:0,clientY:0,pageX:0,pageY:0,ctrlKey:0,shiftKey:0,altKey:0,metaKey:0,getModifierState:bn,button:0,buttons:0,relatedTarget:function(e){return void 0===e.relatedTarget?e.fromElement===e.srcElement?e.toElement:e.fromElement:e.relatedTarget},movementX:function(e){return\"movementX\"in e?e.movementX:(e!==tn&&(tn&&\"mousemove\"===e.type?(Jt=e.screenX-tn.screenX,en=e.screenY-tn.screenY):en=Jt=0,tn=e),Jt)},movementY:function(e){return\"movementY\"in e?e.movementY:en}}),on=Zt(ln),un=Zt(f({},ln,{dataTransfer:0})),cn=Zt(f({},an,{relatedTarget:0})),dn=Zt(f({},nn,{animationName:0,elapsedTime:0,pseudoElement:0})),hn=Zt(f({},nn,{clipboardData:function(e){return\"clipboardData\"in e?e.clipboardData:window.clipboardData}})),fn=Zt(f({},nn,{data:0})),pn={Esc:\"Escape\",Spacebar:\" \",Left:\"ArrowLeft\",Up:\"ArrowUp\",Right:\"ArrowRight\",Down:\"ArrowDown\",Del:\"Delete\",Win:\"OS\",Menu:\"ContextMenu\",Apps:\"ContextMenu\",Scroll:\"ScrollLock\",MozPrintableKey:\"Unidentified\"},mn={8:\"Backspace\",9:\"Tab\",12:\"Clear\",13:\"Enter\",16:\"Shift\",17:\"Control\",18:\"Alt\",19:\"Pause\",20:\"CapsLock\",27:\"Escape\",32:\" \",33:\"PageUp\",34:\"PageDown\",35:\"End\",36:\"Home\",37:\"ArrowLeft\",38:\"ArrowUp\",39:\"ArrowRight\",40:\"ArrowDown\",45:\"Insert\",46:\"Delete\",112:\"F1\",113:\"F2\",114:\"F3\",115:\"F4\",116:\"F5\",117:\"F6\",118:\"F7\",119:\"F8\",120:\"F9\",121:\"F10\",122:\"F11\",123:\"F12\",144:\"NumLock\",145:\"ScrollLock\",224:\"Meta\"},gn={Alt:\"altKey\",Control:\"ctrlKey\",Meta:\"metaKey\",Shift:\"shiftKey\"};function yn(e){var t=this.nativeEvent;return t.getModifierState?t.getModifierState(e):!!(e=gn[e])&&!!t[e]}function bn(){return yn}var vn=Zt(f({},an,{key:function(e){if(e.key){var t=pn[e.key]||e.key;if(\"Unidentified\"!==t)return t}return\"keypress\"===e.type?13===(e=Kt(e))?\"Enter\":String.fromCharCode(e):\"keydown\"===e.type||\"keyup\"===e.type?mn[e.keyCode]||\"Unidentified\":\"\"},code:0,location:0,ctrlKey:0,shiftKey:0,altKey:0,metaKey:0,repeat:0,locale:0,getModifierState:bn,charCode:function(e){return\"keypress\"===e.type?Kt(e):0},keyCode:function(e){return\"keydown\"===e.type||\"keyup\"===e.type?e.keyCode:0},which:function(e){return\"keypress\"===e.type?Kt(e):\"keydown\"===e.type||\"keyup\"===e.type?e.keyCode:0}})),kn=Zt(f({},ln,{pointerId:0,width:0,height:0,pressure:0,tangentialPressure:0,tiltX:0,tiltY:0,twist:0,pointerType:0,isPrimary:0})),wn=Zt(f({},an,{touches:0,targetTouches:0,changedTouches:0,altKey:0,metaKey:0,ctrlKey:0,shiftKey:0,getModifierState:bn})),Sn=Zt(f({},nn,{propertyName:0,elapsedTime:0,pseudoElement:0})),xn=Zt(f({},ln,{deltaX:function(e){return\"deltaX\"in e?e.deltaX:\"wheelDeltaX\"in e?-e.wheelDeltaX:0},deltaY:function(e){return\"deltaY\"in e?e.deltaY:\"wheelDeltaY\"in e?-e.wheelDeltaY:\"wheelDelta\"in e?-e.wheelDelta:0},deltaZ:0,deltaMode:0})),En=Zt(f({},nn,{newState:0,oldState:0})),Cn=[9,13,27,32],Tn=qt&&\"CompositionEvent\"in window,Pn=null;qt&&\"documentMode\"in document&&(Pn=document.documentMode);var Mn=qt&&\"TextEvent\"in window&&!Pn,zn=qt&&(!Tn||Pn&&8<Pn&&11>=Pn),An=\" \",Nn=!1;function _n(e,t){switch(e){case\"keyup\":return-1!==Cn.indexOf(t.keyCode);case\"keydown\":return 229!==t.keyCode;case\"keypress\":case\"mousedown\":case\"focusout\":return!0;default:return!1}}function Ln(e){return\"object\"==typeof(e=e.detail)&&\"data\"in e?e.data:null}var Rn=!1,Fn={color:!0,date:!0,datetime:!0,\"datetime-local\":!0,email:!0,month:!0,number:!0,password:!0,range:!0,search:!0,tel:!0,text:!0,time:!0,url:!0,week:!0};function Dn(e){var t=e&&e.nodeName&&e.nodeName.toLowerCase();return\"input\"===t?!!Fn[e.type]:\"textarea\"===t}function On(e,t,n,r){Dt?Ot?Ot.push(r):Ot=[r]:Dt=r,0<(t=id(t,\"onChange\")).length&&(n=new rn(\"onChange\",\"change\",null,n,r),e.push({event:n,listeners:t}))}var In=null,jn=null;function $n(e){Yc(e,0)}function Un(e){if(mt(Je(e)))return e}function qn(e,t){if(\"change\"===e)return t}var Bn,Hn,Vn,Wn=!1;function Gn(){In&&(In.detachEvent(\"onpropertychange\",Qn),jn=In=null)}function Qn(e){if(\"value\"===e.propertyName&&Un(jn)){var t=[];On(t,jn,e,Ft(e)),$t($n,t)}}function Kn(e,t,n){\"focusin\"===e?(Gn(),jn=n,(In=t).attachEvent(\"onpropertychange\",Qn)):\"focusout\"===e&&Gn()}function Yn(e){if(\"selectionchange\"===e||\"keyup\"===e||\"keydown\"===e)return Un(jn)}function Xn(e,t){if(\"click\"===e)return Un(t)}function Zn(e,t){if(\"input\"===e||\"change\"===e)return Un(t)}qt&&(qt?((Hn=\"oninput\"in document)||((Vn=document.createElement(\"div\")).setAttribute(\"oninput\",\"return;\"),Hn=\"function\"==typeof Vn.oninput),Bn=Hn):Bn=!1,Wn=Bn&&(!document.documentMode||9<document.documentMode));var Jn=\"function\"==typeof Object.is?Object.is:function(e,t){return e===t&&(0!==e||1/e==1/t)||e!=e&&t!=t};function er(e,t){if(Jn(e,t))return!0;if(\"object\"!=typeof e||null===e||\"object\"!=typeof t||null===t)return!1;var n=Object.keys(e),r=Object.keys(t);if(n.length!==r.length)return!1;for(r=0;r<n.length;r++){var i=n[r];if(!ie.call(t,i)||!Jn(e[i],t[i]))return!1}return!0}function tr(e){for(;e&&e.firstChild;)e=e.firstChild;return e}function nr(e,t){var n,r=tr(e);for(e=0;r;){if(3===r.nodeType){if(n=e+r.textContent.length,e<=t&&n>=t)return{node:r,offset:t-e};e=n}e:{for(;r;){if(r.nextSibling){r=r.nextSibling;break e}r=r.parentNode}r=void 0}r=tr(r)}}function rr(e,t){return!(!e||!t)&&(e===t||(!e||3!==e.nodeType)&&(t&&3===t.nodeType?rr(e,t.parentNode):\"contains\"in e?e.contains(t):!!e.compareDocumentPosition&&!!(16&e.compareDocumentPosition(t))))}function ir(e){for(var t=gt((e=null!=e&&null!=e.ownerDocument&&null!=e.ownerDocument.defaultView?e.ownerDocument.defaultView:window).document);t instanceof e.HTMLIFrameElement;){try{var n=\"string\"==typeof t.contentWindow.location.href}catch{n=!1}if(!n)break;t=gt((e=t.contentWindow).document)}return t}function ar(e){var t=e&&e.nodeName&&e.nodeName.toLowerCase();return t&&(\"input\"===t&&(\"text\"===e.type||\"search\"===e.type||\"tel\"===e.type||\"url\"===e.type||\"password\"===e.type)||\"textarea\"===t||\"true\"===e.contentEditable)}var sr=qt&&\"documentMode\"in document&&11>=document.documentMode,lr=null,or=null,ur=null,cr=!1;function dr(e,t,n){var r=n.window===n?n.document:9===n.nodeType?n:n.ownerDocument;cr||null==lr||lr!==gt(r)||(r=\"selectionStart\"in(r=lr)&&ar(r)?{start:r.selectionStart,end:r.selectionEnd}:{anchorNode:(r=(r.ownerDocument&&r.ownerDocument.defaultView||window).getSelection()).anchorNode,anchorOffset:r.anchorOffset,focusNode:r.focusNode,focusOffset:r.focusOffset},ur&&er(ur,r)||(ur=r,0<(r=id(or,\"onSelect\")).length&&(t=new rn(\"onSelect\",\"select\",null,t,n),e.push({event:t,listeners:r}),t.target=lr)))}function hr(e,t){var n={};return n[e.toLowerCase()]=t.toLowerCase(),n[\"Webkit\"+e]=\"webkit\"+t,n[\"Moz\"+e]=\"moz\"+t,n}var fr={animationend:hr(\"Animation\",\"AnimationEnd\"),animationiteration:hr(\"Animation\",\"AnimationIteration\"),animationstart:hr(\"Animation\",\"AnimationStart\"),transitionrun:hr(\"Transition\",\"TransitionRun\"),transitionstart:hr(\"Transition\",\"TransitionStart\"),transitioncancel:hr(\"Transition\",\"TransitionCancel\"),transitionend:hr(\"Transition\",\"TransitionEnd\")},pr={},mr={};function gr(e){if(pr[e])return pr[e];if(!fr[e])return e;var t,n=fr[e];for(t in n)if(n.hasOwnProperty(t)&&t in mr)return pr[e]=n[t];return e}qt&&(mr=document.createElement(\"div\").style,\"AnimationEvent\"in window||(delete fr.animationend.animation,delete fr.animationiteration.animation,delete fr.animationstart.animation),\"TransitionEvent\"in window||delete fr.transitionend.transition);var yr=gr(\"animationend\"),br=gr(\"animationiteration\"),vr=gr(\"animationstart\"),kr=gr(\"transitionrun\"),wr=gr(\"transitionstart\"),Sr=gr(\"transitioncancel\"),xr=gr(\"transitionend\"),Er=new Map,Cr=\"abort auxClick beforeToggle cancel canPlay canPlayThrough click close contextMenu copy cut drag dragEnd dragEnter dragExit dragLeave dragOver dragStart drop durationChange emptied encrypted ended error gotPointerCapture input invalid keyDown keyPress keyUp load loadedData loadedMetadata loadStart lostPointerCapture mouseDown mouseMove mouseOut mouseOver mouseUp paste pause play playing pointerCancel pointerDown pointerMove pointerOut pointerOver pointerUp progress rateChange reset resize seeked seeking stalled submit suspend timeUpdate touchCancel touchEnd touchStart volumeChange scroll toggle touchMove waiting wheel\".split(\" \");function Tr(e,t){Er.set(e,t),it(t,[e])}Cr.push(\"scrollEnd\");var Pr=\"function\"==typeof reportError?reportError:function(e){if(\"object\"==typeof window&&\"function\"==typeof window.ErrorEvent){var t=new window.ErrorEvent(\"error\",{bubbles:!0,cancelable:!0,message:\"object\"==typeof e&&null!==e&&\"string\"==typeof e.message?String(e.message):String(e),error:e});if(!window.dispatchEvent(t))return}else if(\"object\"==typeof process&&\"function\"==typeof process.emit)return void process.emit(\"uncaughtException\",e);console.error(e)},Mr=[],zr=0,Ar=0;function Nr(){for(var e=zr,t=Ar=zr=0;t<e;){var n=Mr[t];Mr[t++]=null;var r=Mr[t];Mr[t++]=null;var i=Mr[t];Mr[t++]=null;var a=Mr[t];if(Mr[t++]=null,null!==r&&null!==i){var s=r.pending;null===s?i.next=i:(i.next=s.next,s.next=i),r.pending=i}0!==a&&Fr(n,i,a)}}function _r(e,t,n,r){Mr[zr++]=e,Mr[zr++]=t,Mr[zr++]=n,Mr[zr++]=r,Ar|=r,e.lanes|=r,null!==(e=e.alternate)&&(e.lanes|=r)}function Lr(e,t,n,r){return _r(e,t,n,r),Dr(e)}function Rr(e,t){return _r(e,null,null,t),Dr(e)}function Fr(e,t,n){e.lanes|=n;var r=e.alternate;null!==r&&(r.lanes|=n);for(var i=!1,a=e.return;null!==a;)a.childLanes|=n,null!==(r=a.alternate)&&(r.childLanes|=n),22===a.tag&&(null===(e=a.stateNode)||1&e._visibility||(i=!0)),e=a,a=a.return;return 3===e.tag?(a=e.stateNode,i&&null!==t&&(i=31-we(n),null===(r=(e=a.hiddenUpdates)[i])?e[i]=[t]:r.push(t),t.lane=536870912|n),a):null}function Dr(e){if(50<Vu)throw Vu=0,Wu=null,Error(i(185));for(var t=e.return;null!==t;)t=(e=t).return;return 3===e.tag?e.stateNode:null}var Or={};function Ir(e,t,n,r){this.tag=e,this.key=n,this.sibling=this.child=this.return=this.stateNode=this.type=this.elementType=null,this.index=0,this.refCleanup=this.ref=null,this.pendingProps=t,this.dependencies=this.memoizedState=this.updateQueue=this.memoizedProps=null,this.mode=r,this.subtreeFlags=this.flags=0,this.deletions=null,this.childLanes=this.lanes=0,this.alternate=null}function jr(e,t,n,r){return new Ir(e,t,n,r)}function $r(e){return!(!(e=e.prototype)||!e.isReactComponent)}function Ur(e,t){var n=e.alternate;return null===n?((n=jr(e.tag,t,e.key,e.mode)).elementType=e.elementType,n.type=e.type,n.stateNode=e.stateNode,n.alternate=e,e.alternate=n):(n.pendingProps=t,n.type=e.type,n.flags=0,n.subtreeFlags=0,n.deletions=null),n.flags=65011712&e.flags,n.childLanes=e.childLanes,n.lanes=e.lanes,n.child=e.child,n.memoizedProps=e.memoizedProps,n.memoizedState=e.memoizedState,n.updateQueue=e.updateQueue,t=e.dependencies,n.dependencies=null===t?null:{lanes:t.lanes,firstContext:t.firstContext},n.sibling=e.sibling,n.index=e.index,n.ref=e.ref,n.refCleanup=e.refCleanup,n}function qr(e,t){e.flags&=65011714;var n=e.alternate;return null===n?(e.childLanes=0,e.lanes=t,e.child=null,e.subtreeFlags=0,e.memoizedProps=null,e.memoizedState=null,e.updateQueue=null,e.dependencies=null,e.stateNode=null):(e.childLanes=n.childLanes,e.lanes=n.lanes,e.child=n.child,e.subtreeFlags=0,e.deletions=null,e.memoizedProps=n.memoizedProps,e.memoizedState=n.memoizedState,e.updateQueue=n.updateQueue,e.type=n.type,t=n.dependencies,e.dependencies=null===t?null:{lanes:t.lanes,firstContext:t.firstContext}),e}function Br(e,t,n,r,a,s){var l=0;if(r=e,\"function\"==typeof e)$r(e)&&(l=1);else if(\"string\"==typeof e)l=function(e,t,n){if(1===n||null!=t.itemProp)return!1;switch(e){case\"meta\":case\"title\":return!0;case\"style\":if(\"string\"!=typeof t.precedence||\"string\"!=typeof t.href||\"\"===t.href)break;return!0;case\"link\":if(\"string\"!=typeof t.rel||\"string\"!=typeof t.href||\"\"===t.href||t.onLoad||t.onError)break;return\"stylesheet\"!==t.rel||(e=t.disabled,\"string\"==typeof t.precedence&&null==e);case\"script\":if(t.async&&\"function\"!=typeof t.async&&\"symbol\"!=typeof t.async&&!t.onLoad&&!t.onError&&t.src&&\"string\"==typeof t.src)return!0}return!1}(e,n,V.current)?26:\"html\"===e||\"head\"===e||\"body\"===e?27:5;else e:switch(e){case M:return(e=jr(31,n,t,a)).elementType=M,e.lanes=s,e;case b:return Hr(n.children,a,s,t);case v:l=8,a|=24;break;case k:return(e=jr(12,n,t,2|a)).elementType=k,e.lanes=s,e;case E:return(e=jr(13,n,t,a)).elementType=E,e.lanes=s,e;case C:return(e=jr(19,n,t,a)).elementType=C,e.lanes=s,e;default:if(\"object\"==typeof e&&null!==e)switch(e.$$typeof){case S:l=10;break e;case w:l=9;break e;case x:l=11;break e;case T:l=14;break e;case P:l=16,r=null;break e}l=29,n=Error(i(130,null===e?\"null\":typeof e,\"\")),r=null}return(t=jr(l,n,t,a)).elementType=e,t.type=r,t.lanes=s,t}function Hr(e,t,n,r){return(e=jr(7,e,r,t)).lanes=n,e}function Vr(e,t,n){return(e=jr(6,e,null,t)).lanes=n,e}function Wr(e){var t=jr(18,null,null,0);return t.stateNode=e,t}function Gr(e,t,n){return(t=jr(4,null!==e.children?e.children:[],e.key,t)).lanes=n,t.stateNode={containerInfo:e.containerInfo,pendingChildren:null,implementation:e.implementation},t}var Qr=new WeakMap;function Kr(e,t){if(\"object\"==typeof e&&null!==e){var n=Qr.get(e);return void 0!==n?n:(t={value:e,source:t,stack:re(t)},Qr.set(e,t),t)}return{value:e,source:t,stack:re(t)}}var Yr=[],Xr=0,Zr=null,Jr=0,ei=[],ti=0,ni=null,ri=1,ii=\"\";function ai(e,t){Yr[Xr++]=Jr,Yr[Xr++]=Zr,Zr=e,Jr=t}function si(e,t,n){ei[ti++]=ri,ei[ti++]=ii,ei[ti++]=ni,ni=e;var r=ri;e=ii;var i=32-we(r)-1;r&=~(1<<i),n+=1;var a=32-we(t)+i;if(30<a){var s=i-i%5;a=(r&(1<<s)-1).toString(32),r>>=s,i-=s,ri=1<<32-we(t)+i|n<<i|r,ii=a+e}else ri=1<<a|n<<i|r,ii=e}function li(e){null!==e.return&&(ai(e,1),si(e,1,0))}function oi(e){for(;e===Zr;)Zr=Yr[--Xr],Yr[Xr]=null,Jr=Yr[--Xr],Yr[Xr]=null;for(;e===ni;)ni=ei[--ti],ei[ti]=null,ii=ei[--ti],ei[ti]=null,ri=ei[--ti],ei[ti]=null}function ui(e,t){ei[ti++]=ri,ei[ti++]=ii,ei[ti++]=ni,ri=t.id,ii=t.overflow,ni=e}var ci=null,di=null,hi=!1,fi=null,pi=!1,mi=Error(i(519));function gi(e){throw Si(Kr(Error(i(418,1<arguments.length&&void 0!==arguments[1]&&arguments[1]?\"text\":\"HTML\",\"\")),e)),mi}function yi(e){var t=e.stateNode,n=e.type,r=e.memoizedProps;switch(t[qe]=e,t[Be]=r,n){case\"dialog\":Xc(\"cancel\",t),Xc(\"close\",t);break;case\"iframe\":case\"object\":case\"embed\":Xc(\"load\",t);break;case\"video\":case\"audio\":for(n=0;n<Qc.length;n++)Xc(Qc[n],t);break;case\"source\":Xc(\"error\",t);break;case\"img\":case\"image\":case\"link\":Xc(\"error\",t),Xc(\"load\",t);break;case\"details\":Xc(\"toggle\",t);break;case\"input\":Xc(\"invalid\",t),kt(t,r.value,r.defaultValue,r.checked,r.defaultChecked,r.type,r.name,!0);break;case\"select\":Xc(\"invalid\",t);break;case\"textarea\":Xc(\"invalid\",t),Et(t,r.value,r.defaultValue,r.children)}\"string\"!=typeof(n=r.children)&&\"number\"!=typeof n&&\"bigint\"!=typeof n||t.textContent===\"\"+n||!0===r.suppressHydrationWarning||cd(t.textContent,n)?(null!=r.popover&&(Xc(\"beforetoggle\",t),Xc(\"toggle\",t)),null!=r.onScroll&&Xc(\"scroll\",t),null!=r.onScrollEnd&&Xc(\"scrollend\",t),null!=r.onClick&&(t.onclick=Lt),t=!0):t=!1,t||gi(e,!0)}function bi(e){for(ci=e.return;ci;)switch(ci.tag){case 5:case 31:case 13:return void(pi=!1);case 27:case 3:return void(pi=!0);default:ci=ci.return}}function vi(e){if(e!==ci)return!1;if(!hi)return bi(e),hi=!0,!1;var t,n=e.tag;if((t=3!==n&&27!==n)&&((t=5===n)&&(t=!(\"form\"!==(t=e.type)&&\"button\"!==t)||kd(e.type,e.memoizedProps)),t=!t),t&&di&&gi(e),bi(e),13===n){if(!(e=null!==(e=e.memoizedState)?e.dehydrated:null))throw Error(i(317));di=Dd(e)}else if(31===n){if(!(e=null!==(e=e.memoizedState)?e.dehydrated:null))throw Error(i(317));di=Dd(e)}else 27===n?(n=di,Pd(e.type)?(e=Fd,Fd=null,di=e):di=n):di=ci?Rd(e.stateNode.nextSibling):null;return!0}function ki(){di=ci=null,hi=!1}function wi(){var e=fi;return null!==e&&(null===Nu?Nu=e:Nu.push.apply(Nu,e),fi=null),e}function Si(e){null===fi?fi=[e]:fi.push(e)}var xi=$(null),Ei=null,Ci=null;function Ti(e,t,n){q(xi,t._currentValue),t._currentValue=n}function Pi(e){e._currentValue=xi.current,U(xi)}function Mi(e,t,n){for(;null!==e;){var r=e.alternate;if((e.childLanes&t)!==t?(e.childLanes|=t,null!==r&&(r.childLanes|=t)):null!==r&&(r.childLanes&t)!==t&&(r.childLanes|=t),e===n)break;e=e.return}}function zi(e,t,n,r){var a=e.child;for(null!==a&&(a.return=e);null!==a;){var s=a.dependencies;if(null!==s){var l=a.child;s=s.firstContext;e:for(;null!==s;){var o=s;s=a;for(var u=0;u<t.length;u++)if(o.context===t[u]){s.lanes|=n,null!==(o=s.alternate)&&(o.lanes|=n),Mi(s.return,n,e),r||(l=null);break e}s=o.next}}else if(18===a.tag){if(null===(l=a.return))throw Error(i(341));l.lanes|=n,null!==(s=l.alternate)&&(s.lanes|=n),Mi(l,n,e),l=null}else l=a.child;if(null!==l)l.return=a;else for(l=a;null!==l;){if(l===e){l=null;break}if(null!==(a=l.sibling)){a.return=l.return,l=a;break}l=l.return}a=l}}function Ai(e,t,n,r){e=null;for(var a=t,s=!1;null!==a;){if(!s)if(524288&a.flags)s=!0;else if(262144&a.flags)break;if(10===a.tag){var l=a.alternate;if(null===l)throw Error(i(387));if(null!==(l=l.memoizedProps)){var o=a.type;Jn(a.pendingProps.value,l.value)||(null!==e?e.push(o):e=[o])}}else if(a===Q.current){if(null===(l=a.alternate))throw Error(i(387));l.memoizedState.memoizedState!==a.memoizedState.memoizedState&&(null!==e?e.push(dh):e=[dh])}a=a.return}null!==e&&zi(t,e,n,r),t.flags|=262144}function Ni(e){for(e=e.firstContext;null!==e;){if(!Jn(e.context._currentValue,e.memoizedValue))return!0;e=e.next}return!1}function _i(e){Ei=e,Ci=null,null!==(e=e.dependencies)&&(e.firstContext=null)}function Li(e){return Fi(Ei,e)}function Ri(e,t){return null===Ei&&_i(e),Fi(e,t)}function Fi(e,t){var n=t._currentValue;if(t={context:t,memoizedValue:n,next:null},null===Ci){if(null===e)throw Error(i(308));Ci=t,e.dependencies={lanes:0,firstContext:t},e.flags|=524288}else Ci=Ci.next=t;return n}var Di=typeof AbortController<\"u\"?AbortController:function(){var e=[],t=this.signal={aborted:!1,addEventListener:function(t,n){e.push(n)}};this.abort=function(){t.aborted=!0,e.forEach(function(e){return e()})}},Oi=t.unstable_scheduleCallback,Ii=t.unstable_NormalPriority,ji={$$typeof:S,Consumer:null,Provider:null,_currentValue:null,_currentValue2:null,_threadCount:0};function $i(){return{controller:new Di,data:new Map,refCount:0}}function Ui(e){e.refCount--,0===e.refCount&&Oi(Ii,function(){e.controller.abort()})}var qi=null,Bi=0,Hi=0,Vi=null;function Wi(){if(0===--Bi&&null!==qi){null!==Vi&&(Vi.status=\"fulfilled\");var e=qi;qi=null,Hi=0,Vi=null;for(var t=0;t<e.length;t++)(0,e[t])()}}var Gi=F.S;F.S=function(e,t){Ru=ue(),\"object\"==typeof t&&null!==t&&\"function\"==typeof t.then&&function(e,t){if(null===qi){var n=qi=[];Bi=0,Hi=Vc(),Vi={status:\"pending\",value:void 0,then:function(e){n.push(e)}}}Bi++,t.then(Wi,Wi)}(0,t),null!==Gi&&Gi(e,t)};var Qi=$(null);function Ki(){var e=Qi.current;return null!==e?e:mu.pooledCache}function Yi(e,t){q(Qi,null===t?Qi.current:t.pool)}function Xi(){var e=Ki();return null===e?null:{parent:ji._currentValue,pool:e}}var Zi=Error(i(460)),Ji=Error(i(474)),ea=Error(i(542)),ta={then:function(){}};function na(e){return\"fulfilled\"===(e=e.status)||\"rejected\"===e}function ra(e,t,n){switch(void 0===(n=e[n])?e.push(t):n!==t&&(t.then(Lt,Lt),t=n),t.status){case\"fulfilled\":return t.value;case\"rejected\":throw la(e=t.reason),e;default:if(\"string\"==typeof t.status)t.then(Lt,Lt);else{if(null!==(e=mu)&&100<e.shellSuspendCounter)throw Error(i(482));(e=t).status=\"pending\",e.then(function(e){if(\"pending\"===t.status){var n=t;n.status=\"fulfilled\",n.value=e}},function(e){if(\"pending\"===t.status){var n=t;n.status=\"rejected\",n.reason=e}})}switch(t.status){case\"fulfilled\":return t.value;case\"rejected\":throw la(e=t.reason),e}throw aa=t,Zi}}function ia(e){try{return(0,e._init)(e._payload)}catch(e){throw null!==e&&\"object\"==typeof e&&\"function\"==typeof e.then?(aa=e,Zi):e}}var aa=null;function sa(){if(null===aa)throw Error(i(459));var e=aa;return aa=null,e}function la(e){if(e===Zi||e===ea)throw Error(i(483))}var oa=null,ua=0;function ca(e){var t=ua;return ua+=1,null===oa&&(oa=[]),ra(oa,e,t)}function da(e,t){t=t.props.ref,e.ref=void 0!==t?t:null}function ha(e,t){throw t.$$typeof===m?Error(i(525)):(e=Object.prototype.toString.call(t),Error(i(31,\"[object Object]\"===e?\"object with keys {\"+Object.keys(t).join(\", \")+\"}\":e)))}function fa(e){function t(t,n){if(e){var r=t.deletions;null===r?(t.deletions=[n],t.flags|=16):r.push(n)}}function n(n,r){if(!e)return null;for(;null!==r;)t(n,r),r=r.sibling;return null}function r(e){for(var t=new Map;null!==e;)null!==e.key?t.set(e.key,e):t.set(e.index,e),e=e.sibling;return t}function a(e,t){return(e=Ur(e,t)).index=0,e.sibling=null,e}function s(t,n,r){return t.index=r,e?null!==(r=t.alternate)?(r=r.index)<n?(t.flags|=67108866,n):r:(t.flags|=67108866,n):(t.flags|=1048576,n)}function l(t){return e&&null===t.alternate&&(t.flags|=67108866),t}function o(e,t,n,r){return null===t||6!==t.tag?((t=Vr(n,e.mode,r)).return=e,t):((t=a(t,n)).return=e,t)}function u(e,t,n,r){var i=n.type;return i===b?d(e,t,n.props.children,r,n.key):null!==t&&(t.elementType===i||\"object\"==typeof i&&null!==i&&i.$$typeof===P&&ia(i)===t.type)?(da(t=a(t,n.props),n),t.return=e,t):(da(t=Br(n.type,n.key,n.props,null,e.mode,r),n),t.return=e,t)}function c(e,t,n,r){return null===t||4!==t.tag||t.stateNode.containerInfo!==n.containerInfo||t.stateNode.implementation!==n.implementation?((t=Gr(n,e.mode,r)).return=e,t):((t=a(t,n.children||[])).return=e,t)}function d(e,t,n,r,i){return null===t||7!==t.tag?((t=Hr(n,e.mode,r,i)).return=e,t):((t=a(t,n)).return=e,t)}function h(e,t,n){if(\"string\"==typeof t&&\"\"!==t||\"number\"==typeof t||\"bigint\"==typeof t)return(t=Vr(\"\"+t,e.mode,n)).return=e,t;if(\"object\"==typeof t&&null!==t){switch(t.$$typeof){case g:return da(n=Br(t.type,t.key,t.props,null,e.mode,n),t),n.return=e,n;case y:return(t=Gr(t,e.mode,n)).return=e,t;case P:return h(e,t=ia(t),n)}if(R(t)||N(t))return(t=Hr(t,e.mode,n,null)).return=e,t;if(\"function\"==typeof t.then)return h(e,ca(t),n);if(t.$$typeof===S)return h(e,Ri(e,t),n);ha(e,t)}return null}function f(e,t,n,r){var i=null!==t?t.key:null;if(\"string\"==typeof n&&\"\"!==n||\"number\"==typeof n||\"bigint\"==typeof n)return null!==i?null:o(e,t,\"\"+n,r);if(\"object\"==typeof n&&null!==n){switch(n.$$typeof){case g:return n.key===i?u(e,t,n,r):null;case y:return n.key===i?c(e,t,n,r):null;case P:return f(e,t,n=ia(n),r)}if(R(n)||N(n))return null!==i?null:d(e,t,n,r,null);if(\"function\"==typeof n.then)return f(e,t,ca(n),r);if(n.$$typeof===S)return f(e,t,Ri(e,n),r);ha(e,n)}return null}function p(e,t,n,r,i){if(\"string\"==typeof r&&\"\"!==r||\"number\"==typeof r||\"bigint\"==typeof r)return o(t,e=e.get(n)||null,\"\"+r,i);if(\"object\"==typeof r&&null!==r){switch(r.$$typeof){case g:return u(t,e=e.get(null===r.key?n:r.key)||null,r,i);case y:return c(t,e=e.get(null===r.key?n:r.key)||null,r,i);case P:return p(e,t,n,r=ia(r),i)}if(R(r)||N(r))return d(t,e=e.get(n)||null,r,i,null);if(\"function\"==typeof r.then)return p(e,t,n,ca(r),i);if(r.$$typeof===S)return p(e,t,n,Ri(t,r),i);ha(t,r)}return null}function m(o,u,c,d){if(\"object\"==typeof c&&null!==c&&c.type===b&&null===c.key&&(c=c.props.children),\"object\"==typeof c&&null!==c){switch(c.$$typeof){case g:e:{for(var v=c.key;null!==u;){if(u.key===v){if((v=c.type)===b){if(7===u.tag){n(o,u.sibling),(d=a(u,c.props.children)).return=o,o=d;break e}}else if(u.elementType===v||\"object\"==typeof v&&null!==v&&v.$$typeof===P&&ia(v)===u.type){n(o,u.sibling),da(d=a(u,c.props),c),d.return=o,o=d;break e}n(o,u);break}t(o,u),u=u.sibling}c.type===b?((d=Hr(c.props.children,o.mode,d,c.key)).return=o,o=d):(da(d=Br(c.type,c.key,c.props,null,o.mode,d),c),d.return=o,o=d)}return l(o);case y:e:{for(v=c.key;null!==u;){if(u.key===v){if(4===u.tag&&u.stateNode.containerInfo===c.containerInfo&&u.stateNode.implementation===c.implementation){n(o,u.sibling),(d=a(u,c.children||[])).return=o,o=d;break e}n(o,u);break}t(o,u),u=u.sibling}(d=Gr(c,o.mode,d)).return=o,o=d}return l(o);case P:return m(o,u,c=ia(c),d)}if(R(c))return function(i,a,l,o){for(var u=null,c=null,d=a,m=a=0,g=null;null!==d&&m<l.length;m++){d.index>m?(g=d,d=null):g=d.sibling;var y=f(i,d,l[m],o);if(null===y){null===d&&(d=g);break}e&&d&&null===y.alternate&&t(i,d),a=s(y,a,m),null===c?u=y:c.sibling=y,c=y,d=g}if(m===l.length)return n(i,d),hi&&ai(i,m),u;if(null===d){for(;m<l.length;m++)null!==(d=h(i,l[m],o))&&(a=s(d,a,m),null===c?u=d:c.sibling=d,c=d);return hi&&ai(i,m),u}for(d=r(d);m<l.length;m++)null!==(g=p(d,i,m,l[m],o))&&(e&&null!==g.alternate&&d.delete(null===g.key?m:g.key),a=s(g,a,m),null===c?u=g:c.sibling=g,c=g);return e&&d.forEach(function(e){return t(i,e)}),hi&&ai(i,m),u}(o,u,c,d);if(N(c)){if(\"function\"!=typeof(v=N(c)))throw Error(i(150));return function(a,l,o,u){if(null==o)throw Error(i(151));for(var c=null,d=null,m=l,g=l=0,y=null,b=o.next();null!==m&&!b.done;g++,b=o.next()){m.index>g?(y=m,m=null):y=m.sibling;var v=f(a,m,b.value,u);if(null===v){null===m&&(m=y);break}e&&m&&null===v.alternate&&t(a,m),l=s(v,l,g),null===d?c=v:d.sibling=v,d=v,m=y}if(b.done)return n(a,m),hi&&ai(a,g),c;if(null===m){for(;!b.done;g++,b=o.next())null!==(b=h(a,b.value,u))&&(l=s(b,l,g),null===d?c=b:d.sibling=b,d=b);return hi&&ai(a,g),c}for(m=r(m);!b.done;g++,b=o.next())null!==(b=p(m,a,g,b.value,u))&&(e&&null!==b.alternate&&m.delete(null===b.key?g:b.key),l=s(b,l,g),null===d?c=b:d.sibling=b,d=b);return e&&m.forEach(function(e){return t(a,e)}),hi&&ai(a,g),c}(o,u,c=v.call(c),d)}if(\"function\"==typeof c.then)return m(o,u,ca(c),d);if(c.$$typeof===S)return m(o,u,Ri(o,c),d);ha(o,c)}return\"string\"==typeof c&&\"\"!==c||\"number\"==typeof c||\"bigint\"==typeof c?(c=\"\"+c,null!==u&&6===u.tag?(n(o,u.sibling),(d=a(u,c)).return=o,o=d):(n(o,u),(d=Vr(c,o.mode,d)).return=o,o=d),l(o)):n(o,u)}return function(e,t,n,r){try{ua=0;var i=m(e,t,n,r);return oa=null,i}catch(t){if(t===Zi||t===ea)throw t;var a=jr(29,t,null,e.mode);return a.lanes=r,a.return=e,a}}}var pa=fa(!0),ma=fa(!1),ga=!1;function ya(e){e.updateQueue={baseState:e.memoizedState,firstBaseUpdate:null,lastBaseUpdate:null,shared:{pending:null,lanes:0,hiddenCallbacks:null},callbacks:null}}function ba(e,t){e=e.updateQueue,t.updateQueue===e&&(t.updateQueue={baseState:e.baseState,firstBaseUpdate:e.firstBaseUpdate,lastBaseUpdate:e.lastBaseUpdate,shared:e.shared,callbacks:null})}function va(e){return{lane:e,tag:0,payload:null,callback:null,next:null}}function ka(e,t,n){var r=e.updateQueue;if(null===r)return null;if(r=r.shared,2&pu){var i=r.pending;return null===i?t.next=t:(t.next=i.next,i.next=t),r.pending=t,t=Dr(e),Fr(e,null,n),t}return _r(e,r,t,n),Dr(e)}function wa(e,t,n){if(null!==(t=t.updateQueue)&&(t=t.shared,4194048&n)){var r=t.lanes;n|=r&=e.pendingLanes,t.lanes=n,Fe(e,n)}}function Sa(e,t){var n=e.updateQueue,r=e.alternate;if(null!==r&&n===(r=r.updateQueue)){var i=null,a=null;if(null!==(n=n.firstBaseUpdate)){do{var s={lane:n.lane,tag:n.tag,payload:n.payload,callback:null,next:null};null===a?i=a=s:a=a.next=s,n=n.next}while(null!==n);null===a?i=a=t:a=a.next=t}else i=a=t;return n={baseState:r.baseState,firstBaseUpdate:i,lastBaseUpdate:a,shared:r.shared,callbacks:r.callbacks},void(e.updateQueue=n)}null===(e=n.lastBaseUpdate)?n.firstBaseUpdate=t:e.next=t,n.lastBaseUpdate=t}var xa=!1;function Ea(){if(xa&&null!==Vi)throw Vi}function Ca(e,t,n,r){xa=!1;var i=e.updateQueue;ga=!1;var a=i.firstBaseUpdate,s=i.lastBaseUpdate,l=i.shared.pending;if(null!==l){i.shared.pending=null;var o=l,u=o.next;o.next=null,null===s?a=u:s.next=u,s=o;var c=e.alternate;null!==c&&(l=(c=c.updateQueue).lastBaseUpdate)!==s&&(null===l?c.firstBaseUpdate=u:l.next=u,c.lastBaseUpdate=o)}if(null!==a){var d=i.baseState;for(s=0,c=u=o=null,l=a;;){var h=-536870913&l.lane,p=h!==l.lane;if(p?(yu&h)===h:(r&h)===h){0!==h&&h===Hi&&(xa=!0),null!==c&&(c=c.next={lane:0,tag:l.tag,payload:l.payload,callback:null,next:null});e:{var m=e,g=l;h=t;var y=n;switch(g.tag){case 1:if(\"function\"==typeof(m=g.payload)){d=m.call(y,d,h);break e}d=m;break e;case 3:m.flags=-65537&m.flags|128;case 0:if(null==(h=\"function\"==typeof(m=g.payload)?m.call(y,d,h):m))break e;d=f({},d,h);break e;case 2:ga=!0}}null!==(h=l.callback)&&(e.flags|=64,p&&(e.flags|=8192),null===(p=i.callbacks)?i.callbacks=[h]:p.push(h))}else p={lane:h,tag:l.tag,payload:l.payload,callback:l.callback,next:null},null===c?(u=c=p,o=d):c=c.next=p,s|=h;if(null===(l=l.next)){if(null===(l=i.shared.pending))break;l=(p=l).next,p.next=null,i.lastBaseUpdate=p,i.shared.pending=null}}null===c&&(o=d),i.baseState=o,i.firstBaseUpdate=u,i.lastBaseUpdate=c,null===a&&(i.shared.lanes=0),Cu|=s,e.lanes=s,e.memoizedState=d}}function Ta(e,t){if(\"function\"!=typeof e)throw Error(i(191,e));e.call(t)}function Pa(e,t){var n=e.callbacks;if(null!==n)for(e.callbacks=null,e=0;e<n.length;e++)Ta(n[e],t)}var Ma=$(null),za=$(0);function Aa(e,t){q(za,e=xu),q(Ma,t),xu=e|t.baseLanes}function Na(){q(za,xu),q(Ma,Ma.current)}function _a(){xu=za.current,U(Ma),U(za)}var La=$(null),Ra=null;function Fa(e){var t=e.alternate;q($a,1&$a.current),q(La,e),null===Ra&&(null===t||null!==Ma.current||null!==t.memoizedState)&&(Ra=e)}function Da(e){q($a,$a.current),q(La,e),null===Ra&&(Ra=e)}function Oa(e){22===e.tag?(q($a,$a.current),q(La,e),null===Ra&&(Ra=e)):Ia()}function Ia(){q($a,$a.current),q(La,La.current)}function ja(e){U(La),Ra===e&&(Ra=null),U($a)}var $a=$(0);function Ua(e){for(var t=e;null!==t;){if(13===t.tag){var n=t.memoizedState;if(null!==n&&(null===(n=n.dehydrated)||_d(n)||Ld(n)))return t}else if(19!==t.tag||\"forwards\"!==t.memoizedProps.revealOrder&&\"backwards\"!==t.memoizedProps.revealOrder&&\"unstable_legacy-backwards\"!==t.memoizedProps.revealOrder&&\"together\"!==t.memoizedProps.revealOrder){if(null!==t.child){t.child.return=t,t=t.child;continue}}else if(128&t.flags)return t;if(t===e)break;for(;null===t.sibling;){if(null===t.return||t.return===e)return null;t=t.return}t.sibling.return=t.return,t=t.sibling}return null}var qa=0,Ba=null,Ha=null,Va=null,Wa=!1,Ga=!1,Qa=!1,Ka=0,Ya=0,Xa=null,Za=0;function Ja(){throw Error(i(321))}function es(e,t){if(null===t)return!1;for(var n=0;n<t.length&&n<e.length;n++)if(!Jn(e[n],t[n]))return!1;return!0}function ts(e,t,n,r,i,a){return qa=a,Ba=t,t.memoizedState=null,t.updateQueue=null,t.lanes=0,F.H=null===e||null===e.memoizedState?gl:yl,Qa=!1,a=n(r,i),Qa=!1,Ga&&(a=rs(t,n,r,i)),ns(e),a}function ns(e){F.H=ml;var t=null!==Ha&&null!==Ha.next;if(qa=0,Va=Ha=Ba=null,Wa=!1,Ya=0,Xa=null,t)throw Error(i(300));null===e||Ll||null!==(e=e.dependencies)&&Ni(e)&&(Ll=!0)}function rs(e,t,n,r){Ba=e;var a=0;do{if(Ga&&(Xa=null),Ya=0,Ga=!1,25<=a)throw Error(i(301));if(a+=1,Va=Ha=null,null!=e.updateQueue){var s=e.updateQueue;s.lastEffect=null,s.events=null,s.stores=null,null!=s.memoCache&&(s.memoCache.index=0)}F.H=bl,s=t(n,r)}while(Ga);return s}function is(){var e=F.H,t=e.useState()[0];return t=\"function\"==typeof t.then?cs(t):t,e=e.useState()[0],(null!==Ha?Ha.memoizedState:null)!==e&&(Ba.flags|=1024),t}function as(){var e=0!==Ka;return Ka=0,e}function ss(e,t,n){t.updateQueue=e.updateQueue,t.flags&=-2053,e.lanes&=~n}function ls(e){if(Wa){for(e=e.memoizedState;null!==e;){var t=e.queue;null!==t&&(t.pending=null),e=e.next}Wa=!1}qa=0,Va=Ha=Ba=null,Ga=!1,Ya=Ka=0,Xa=null}function os(){var e={memoizedState:null,baseState:null,baseQueue:null,queue:null,next:null};return null===Va?Ba.memoizedState=Va=e:Va=Va.next=e,Va}function us(){if(null===Ha){var e=Ba.alternate;e=null!==e?e.memoizedState:null}else e=Ha.next;var t=null===Va?Ba.memoizedState:Va.next;if(null!==t)Va=t,Ha=e;else{if(null===e)throw null===Ba.alternate?Error(i(467)):Error(i(310));e={memoizedState:(Ha=e).memoizedState,baseState:Ha.baseState,baseQueue:Ha.baseQueue,queue:Ha.queue,next:null},null===Va?Ba.memoizedState=Va=e:Va=Va.next=e}return Va}function cs(e){var t=Ya;return Ya+=1,null===Xa&&(Xa=[]),e=ra(Xa,e,t),t=Ba,null===(null===Va?t.memoizedState:Va.next)&&(t=t.alternate,F.H=null===t||null===t.memoizedState?gl:yl),e}function ds(e){if(null!==e&&\"object\"==typeof e){if(\"function\"==typeof e.then)return cs(e);if(e.$$typeof===S)return Li(e)}throw Error(i(438,String(e)))}function hs(e){var t=null,n=Ba.updateQueue;if(null!==n&&(t=n.memoCache),null==t){var r=Ba.alternate;null!==r&&null!==(r=r.updateQueue)&&null!=(r=r.memoCache)&&(t={data:r.data.map(function(e){return e.slice()}),index:0})}if(null==t&&(t={data:[],index:0}),null===n&&(n={lastEffect:null,events:null,stores:null,memoCache:null},Ba.updateQueue=n),n.memoCache=t,void 0===(n=t.data[t.index]))for(n=t.data[t.index]=Array(e),r=0;r<e;r++)n[r]=z;return t.index++,n}function fs(e,t){return\"function\"==typeof t?t(e):t}function ps(e){return ms(us(),Ha,e)}function ms(e,t,n){var r=e.queue;if(null===r)throw Error(i(311));r.lastRenderedReducer=n;var a=e.baseQueue,s=r.pending;if(null!==s){if(null!==a){var l=a.next;a.next=s.next,s.next=l}t.baseQueue=a=s,r.pending=null}if(s=e.baseState,null===a)e.memoizedState=s;else{var o=l=null,u=null,c=t=a.next,d=!1;do{var h=-536870913&c.lane;if(h!==c.lane?(yu&h)===h:(qa&h)===h){var f=c.revertLane;if(0===f)null!==u&&(u=u.next={lane:0,revertLane:0,gesture:null,action:c.action,hasEagerState:c.hasEagerState,eagerState:c.eagerState,next:null}),h===Hi&&(d=!0);else{if((qa&f)===f){c=c.next,f===Hi&&(d=!0);continue}h={lane:0,revertLane:c.revertLane,gesture:null,action:c.action,hasEagerState:c.hasEagerState,eagerState:c.eagerState,next:null},null===u?(o=u=h,l=s):u=u.next=h,Ba.lanes|=f,Cu|=f}h=c.action,Qa&&n(s,h),s=c.hasEagerState?c.eagerState:n(s,h)}else f={lane:h,revertLane:c.revertLane,gesture:c.gesture,action:c.action,hasEagerState:c.hasEagerState,eagerState:c.eagerState,next:null},null===u?(o=u=f,l=s):u=u.next=f,Ba.lanes|=h,Cu|=h;c=c.next}while(null!==c&&c!==t);if(null===u?l=s:u.next=o,!Jn(s,e.memoizedState)&&(Ll=!0,d&&null!==(n=Vi)))throw n;e.memoizedState=s,e.baseState=l,e.baseQueue=u,r.lastRenderedState=s}return null===a&&(r.lanes=0),[e.memoizedState,r.dispatch]}function gs(e){var t=us(),n=t.queue;if(null===n)throw Error(i(311));n.lastRenderedReducer=e;var r=n.dispatch,a=n.pending,s=t.memoizedState;if(null!==a){n.pending=null;var l=a=a.next;do{s=e(s,l.action),l=l.next}while(l!==a);Jn(s,t.memoizedState)||(Ll=!0),t.memoizedState=s,null===t.baseQueue&&(t.baseState=s),n.lastRenderedState=s}return[s,r]}function ys(e,t,n){var r=Ba,a=us(),s=hi;if(s){if(void 0===n)throw Error(i(407));n=n()}else n=t();var l=!Jn((Ha||a).memoizedState,n);if(l&&(a.memoizedState=n,Ll=!0),a=a.queue,qs(ks.bind(null,r,a,e),[e]),a.getSnapshot!==t||l||null!==Va&&1&Va.memoizedState.tag){if(r.flags|=2048,Os(9,{destroy:void 0},vs.bind(null,r,a,n,t),null),null===mu)throw Error(i(349));s||127&qa||bs(r,t,n)}return n}function bs(e,t,n){e.flags|=16384,e={getSnapshot:t,value:n},null===(t=Ba.updateQueue)?(t={lastEffect:null,events:null,stores:null,memoCache:null},Ba.updateQueue=t,t.stores=[e]):null===(n=t.stores)?t.stores=[e]:n.push(e)}function vs(e,t,n,r){t.value=n,t.getSnapshot=r,ws(t)&&Ss(e)}function ks(e,t,n){return n(function(){ws(t)&&Ss(e)})}function ws(e){var t=e.getSnapshot;e=e.value;try{var n=t();return!Jn(e,n)}catch{return!0}}function Ss(e){var t=Rr(e,2);null!==t&&Ku(t,0,2)}function xs(e){var t=os();if(\"function\"==typeof e){var n=e;if(e=n(),Qa){ke(!0);try{n()}finally{ke(!1)}}}return t.memoizedState=t.baseState=e,t.queue={pending:null,lanes:0,dispatch:null,lastRenderedReducer:fs,lastRenderedState:e},t}function Es(e,t,n,r){return e.baseState=n,ms(e,Ha,\"function\"==typeof r?r:fs)}function Cs(e,t,n,r,a){if(hl(e))throw Error(i(485));if(null!==(e=t.action)){var s={payload:a,action:e,next:null,isTransition:!0,status:\"pending\",value:null,reason:null,listeners:[],then:function(e){s.listeners.push(e)}};null!==F.T?n(!0):s.isTransition=!1,r(s),null===(n=t.pending)?(s.next=t.pending=s,Ts(t,s)):(s.next=n.next,t.pending=n.next=s)}}function Ts(e,t){var n=t.action,r=t.payload,i=e.state;if(t.isTransition){var a=F.T,s={};F.T=s;try{var l=n(i,r),o=F.S;null!==o&&o(s,l),Ps(e,t,l)}catch(n){zs(e,t,n)}finally{null!==a&&null!==s.types&&(a.types=s.types),F.T=a}}else try{Ps(e,t,a=n(i,r))}catch(n){zs(e,t,n)}}function Ps(e,t,n){null!==n&&\"object\"==typeof n&&\"function\"==typeof n.then?n.then(function(n){Ms(e,t,n)},function(n){return zs(e,t,n)}):Ms(e,t,n)}function Ms(e,t,n){t.status=\"fulfilled\",t.value=n,As(t),e.state=n,null!==(t=e.pending)&&((n=t.next)===t?e.pending=null:(n=n.next,t.next=n,Ts(e,n)))}function zs(e,t,n){var r=e.pending;if(e.pending=null,null!==r){r=r.next;do{t.status=\"rejected\",t.reason=n,As(t),t=t.next}while(t!==r)}e.action=null}function As(e){e=e.listeners;for(var t=0;t<e.length;t++)(0,e[t])()}function Ns(e,t){return t}function _s(e,t){if(hi){var n=mu.formState;if(null!==n){e:{var r=Ba;if(hi){if(di){t:{for(var i=di,a=pi;8!==i.nodeType;){if(!a){i=null;break t}if(null===(i=Rd(i.nextSibling))){i=null;break t}}i=\"F!\"===(a=i.data)||\"F\"===a?i:null}if(i){di=Rd(i.nextSibling),r=\"F!\"===i.data;break e}}gi(r)}r=!1}r&&(t=n[0])}}return(n=os()).memoizedState=n.baseState=t,r={pending:null,lanes:0,dispatch:null,lastRenderedReducer:Ns,lastRenderedState:t},n.queue=r,n=ul.bind(null,Ba,r),r.dispatch=n,r=xs(!1),a=dl.bind(null,Ba,!1,r.queue),i={state:t,dispatch:null,action:e,pending:null},(r=os()).queue=i,n=Cs.bind(null,Ba,i,a,n),i.dispatch=n,r.memoizedState=e,[t,n,!1]}function Ls(e){return Rs(us(),Ha,e)}function Rs(e,t,n){if(t=ms(e,t,Ns)[0],e=ps(fs)[0],\"object\"==typeof t&&null!==t&&\"function\"==typeof t.then)try{var r=cs(t)}catch(e){throw e===Zi?ea:e}else r=t;var i=(t=us()).queue,a=i.dispatch;return n!==t.memoizedState&&(Ba.flags|=2048,Os(9,{destroy:void 0},Fs.bind(null,i,n),null)),[r,a,e]}function Fs(e,t){e.action=t}function Ds(e){var t=us(),n=Ha;if(null!==n)return Rs(t,n,e);us(),t=t.memoizedState;var r=(n=us()).queue.dispatch;return n.memoizedState=e,[t,r,!1]}function Os(e,t,n,r){return e={tag:e,create:n,deps:r,inst:t,next:null},null===(t=Ba.updateQueue)&&(t={lastEffect:null,events:null,stores:null,memoCache:null},Ba.updateQueue=t),null===(n=t.lastEffect)?t.lastEffect=e.next=e:(r=n.next,n.next=e,e.next=r,t.lastEffect=e),e}function Is(){return us().memoizedState}function js(e,t,n,r){var i=os();Ba.flags|=e,i.memoizedState=Os(1|t,{destroy:void 0},n,void 0===r?null:r)}function $s(e,t,n,r){var i=us();r=void 0===r?null:r;var a=i.memoizedState.inst;null!==Ha&&null!==r&&es(r,Ha.memoizedState.deps)?i.memoizedState=Os(t,a,n,r):(Ba.flags|=e,i.memoizedState=Os(1|t,a,n,r))}function Us(e,t){js(8390656,8,e,t)}function qs(e,t){$s(2048,8,e,t)}function Bs(e){var t=us().memoizedState;return function(e){Ba.flags|=4;var t=Ba.updateQueue;if(null===t)t={lastEffect:null,events:null,stores:null,memoCache:null},Ba.updateQueue=t,t.events=[e];else{var n=t.events;null===n?t.events=[e]:n.push(e)}}({ref:t,nextImpl:e}),function(){if(2&pu)throw Error(i(440));return t.impl.apply(void 0,arguments)}}function Hs(e,t){return $s(4,2,e,t)}function Vs(e,t){return $s(4,4,e,t)}function Ws(e,t){if(\"function\"==typeof t){e=e();var n=t(e);return function(){\"function\"==typeof n?n():t(null)}}if(null!=t)return e=e(),t.current=e,function(){t.current=null}}function Gs(e,t,n){n=null!=n?n.concat([e]):null,$s(4,4,Ws.bind(null,t,e),n)}function Qs(){}function Ks(e,t){var n=us();t=void 0===t?null:t;var r=n.memoizedState;return null!==t&&es(t,r[1])?r[0]:(n.memoizedState=[e,t],e)}function Ys(e,t){var n=us();t=void 0===t?null:t;var r=n.memoizedState;if(null!==t&&es(t,r[1]))return r[0];if(r=e(),Qa){ke(!0);try{e()}finally{ke(!1)}}return n.memoizedState=[r,t],r}function Xs(e,t,n){return void 0===n||1073741824&qa&&!(261930&yu)?e.memoizedState=t:(e.memoizedState=n,e=Qu(),Ba.lanes|=e,Cu|=e,n)}function Zs(e,t,n,r){return Jn(n,t)?n:null!==Ma.current?(e=Xs(e,n,r),Jn(e,t)||(Ll=!0),e):42&qa&&(!(1073741824&qa)||261930&yu)?(e=Qu(),Ba.lanes|=e,Cu|=e,t):(Ll=!0,e.memoizedState=n)}function Js(e,t,n,r,i){var a=D.p;D.p=0!==a&&8>a?a:8;var s=F.T,l={};F.T=l,dl(e,!1,t,n);try{var o=i(),u=F.S;if(null!==u&&u(l,o),null!==o&&\"object\"==typeof o&&\"function\"==typeof o.then){var c=function(e,t){var n=[],r={status:\"pending\",value:null,reason:null,then:function(e){n.push(e)}};return e.then(function(){r.status=\"fulfilled\",r.value=t;for(var e=0;e<n.length;e++)(0,n[e])(t)},function(e){for(r.status=\"rejected\",r.reason=e,e=0;e<n.length;e++)(0,n[e])(void 0)}),r}(o,r);cl(e,t,c,Gu())}else cl(e,t,r,Gu())}catch(n){cl(e,t,{then:function(){},status:\"rejected\",reason:n},Gu())}finally{D.p=a,null!==s&&null!==l.types&&(s.types=l.types),F.T=s}}function el(){}function tl(e,t,n,r){if(5!==e.tag)throw Error(i(476));var a=nl(e).queue;Js(e,a,t,O,null===n?el:function(){return rl(e),n(r)})}function nl(e){var t=e.memoizedState;if(null!==t)return t;var n={};return(t={memoizedState:O,baseState:O,baseQueue:null,queue:{pending:null,lanes:0,dispatch:null,lastRenderedReducer:fs,lastRenderedState:O},next:null}).next={memoizedState:n,baseState:n,baseQueue:null,queue:{pending:null,lanes:0,dispatch:null,lastRenderedReducer:fs,lastRenderedState:n},next:null},e.memoizedState=t,null!==(e=e.alternate)&&(e.memoizedState=t),t}function rl(e){var t=nl(e);null===t.next&&(t=e.alternate.memoizedState),cl(e,t.next.queue,{},Gu())}function il(){return Li(dh)}function al(){return us().memoizedState}function sl(){return us().memoizedState}function ll(e){for(var t=e.return;null!==t;){switch(t.tag){case 24:case 3:var n=Gu(),r=ka(t,e=va(n),n);return null!==r&&(Ku(r,0,n),wa(r,t,n)),t={cache:$i()},void(e.payload=t)}t=t.return}}function ol(e,t,n){var r=Gu();n={lane:r,revertLane:0,gesture:null,action:n,hasEagerState:!1,eagerState:null,next:null},hl(e)?fl(t,n):null!==(n=Lr(e,t,n,r))&&(Ku(n,0,r),pl(n,t,r))}function ul(e,t,n){cl(e,t,n,Gu())}function cl(e,t,n,r){var i={lane:r,revertLane:0,gesture:null,action:n,hasEagerState:!1,eagerState:null,next:null};if(hl(e))fl(t,i);else{var a=e.alternate;if(0===e.lanes&&(null===a||0===a.lanes)&&null!==(a=t.lastRenderedReducer))try{var s=t.lastRenderedState,l=a(s,n);if(i.hasEagerState=!0,i.eagerState=l,Jn(l,s))return _r(e,t,i,0),null===mu&&Nr(),!1}catch{}if(null!==(n=Lr(e,t,i,r)))return Ku(n,0,r),pl(n,t,r),!0}return!1}function dl(e,t,n,r){if(r={lane:2,revertLane:Vc(),gesture:null,action:r,hasEagerState:!1,eagerState:null,next:null},hl(e)){if(t)throw Error(i(479))}else null!==(t=Lr(e,n,r,2))&&Ku(t,0,2)}function hl(e){var t=e.alternate;return e===Ba||null!==t&&t===Ba}function fl(e,t){Ga=Wa=!0;var n=e.pending;null===n?t.next=t:(t.next=n.next,n.next=t),e.pending=t}function pl(e,t,n){if(4194048&n){var r=t.lanes;n|=r&=e.pendingLanes,t.lanes=n,Fe(e,n)}}var ml={readContext:Li,use:ds,useCallback:Ja,useContext:Ja,useEffect:Ja,useImperativeHandle:Ja,useLayoutEffect:Ja,useInsertionEffect:Ja,useMemo:Ja,useReducer:Ja,useRef:Ja,useState:Ja,useDebugValue:Ja,useDeferredValue:Ja,useTransition:Ja,useSyncExternalStore:Ja,useId:Ja,useHostTransitionStatus:Ja,useFormState:Ja,useActionState:Ja,useOptimistic:Ja,useMemoCache:Ja,useCacheRefresh:Ja};ml.useEffectEvent=Ja;var gl={readContext:Li,use:ds,useCallback:function(e,t){return os().memoizedState=[e,void 0===t?null:t],e},useContext:Li,useEffect:Us,useImperativeHandle:function(e,t,n){n=null!=n?n.concat([e]):null,js(4194308,4,Ws.bind(null,t,e),n)},useLayoutEffect:function(e,t){return js(4194308,4,e,t)},useInsertionEffect:function(e,t){js(4,2,e,t)},useMemo:function(e,t){var n=os();t=void 0===t?null:t;var r=e();if(Qa){ke(!0);try{e()}finally{ke(!1)}}return n.memoizedState=[r,t],r},useReducer:function(e,t,n){var r=os();if(void 0!==n){var i=n(t);if(Qa){ke(!0);try{n(t)}finally{ke(!1)}}}else i=t;return r.memoizedState=r.baseState=i,e={pending:null,lanes:0,dispatch:null,lastRenderedReducer:e,lastRenderedState:i},r.queue=e,e=e.dispatch=ol.bind(null,Ba,e),[r.memoizedState,e]},useRef:function(e){return e={current:e},os().memoizedState=e},useState:function(e){var t=(e=xs(e)).queue,n=ul.bind(null,Ba,t);return t.dispatch=n,[e.memoizedState,n]},useDebugValue:Qs,useDeferredValue:function(e,t){return Xs(os(),e,t)},useTransition:function(){var e=xs(!1);return e=Js.bind(null,Ba,e.queue,!0,!1),os().memoizedState=e,[!1,e]},useSyncExternalStore:function(e,t,n){var r=Ba,a=os();if(hi){if(void 0===n)throw Error(i(407));n=n()}else{if(n=t(),null===mu)throw Error(i(349));127&yu||bs(r,t,n)}a.memoizedState=n;var s={value:n,getSnapshot:t};return a.queue=s,Us(ks.bind(null,r,s,e),[e]),r.flags|=2048,Os(9,{destroy:void 0},vs.bind(null,r,s,n,t),null),n},useId:function(){var e=os(),t=mu.identifierPrefix;if(hi){var n=ii;t=\"_\"+t+\"R_\"+(n=(ri&~(1<<32-we(ri)-1)).toString(32)+n),0<(n=Ka++)&&(t+=\"H\"+n.toString(32)),t+=\"_\"}else t=\"_\"+t+\"r_\"+(n=Za++).toString(32)+\"_\";return e.memoizedState=t},useHostTransitionStatus:il,useFormState:_s,useActionState:_s,useOptimistic:function(e){var t=os();t.memoizedState=t.baseState=e;var n={pending:null,lanes:0,dispatch:null,lastRenderedReducer:null,lastRenderedState:null};return t.queue=n,t=dl.bind(null,Ba,!0,n),n.dispatch=t,[e,t]},useMemoCache:hs,useCacheRefresh:function(){return os().memoizedState=ll.bind(null,Ba)},useEffectEvent:function(e){var t=os(),n={impl:e};return t.memoizedState=n,function(){if(2&pu)throw Error(i(440));return n.impl.apply(void 0,arguments)}}},yl={readContext:Li,use:ds,useCallback:Ks,useContext:Li,useEffect:qs,useImperativeHandle:Gs,useInsertionEffect:Hs,useLayoutEffect:Vs,useMemo:Ys,useReducer:ps,useRef:Is,useState:function(){return ps(fs)},useDebugValue:Qs,useDeferredValue:function(e,t){return Zs(us(),Ha.memoizedState,e,t)},useTransition:function(){var e=ps(fs)[0],t=us().memoizedState;return[\"boolean\"==typeof e?e:cs(e),t]},useSyncExternalStore:ys,useId:al,useHostTransitionStatus:il,useFormState:Ls,useActionState:Ls,useOptimistic:function(e,t){return Es(us(),0,e,t)},useMemoCache:hs,useCacheRefresh:sl};yl.useEffectEvent=Bs;var bl={readContext:Li,use:ds,useCallback:Ks,useContext:Li,useEffect:qs,useImperativeHandle:Gs,useInsertionEffect:Hs,useLayoutEffect:Vs,useMemo:Ys,useReducer:gs,useRef:Is,useState:function(){return gs(fs)},useDebugValue:Qs,useDeferredValue:function(e,t){var n=us();return null===Ha?Xs(n,e,t):Zs(n,Ha.memoizedState,e,t)},useTransition:function(){var e=gs(fs)[0],t=us().memoizedState;return[\"boolean\"==typeof e?e:cs(e),t]},useSyncExternalStore:ys,useId:al,useHostTransitionStatus:il,useFormState:Ds,useActionState:Ds,useOptimistic:function(e,t){var n=us();return null!==Ha?Es(n,0,e,t):(n.baseState=e,[e,n.queue.dispatch])},useMemoCache:hs,useCacheRefresh:sl};function vl(e,t,n,r){n=null==(n=n(r,t=e.memoizedState))?t:f({},t,n),e.memoizedState=n,0===e.lanes&&(e.updateQueue.baseState=n)}bl.useEffectEvent=Bs;var kl={enqueueSetState:function(e,t,n){e=e._reactInternals;var r=Gu(),i=va(r);i.payload=t,null!=n&&(i.callback=n),null!==(t=ka(e,i,r))&&(Ku(t,0,r),wa(t,e,r))},enqueueReplaceState:function(e,t,n){e=e._reactInternals;var r=Gu(),i=va(r);i.tag=1,i.payload=t,null!=n&&(i.callback=n),null!==(t=ka(e,i,r))&&(Ku(t,0,r),wa(t,e,r))},enqueueForceUpdate:function(e,t){e=e._reactInternals;var n=Gu(),r=va(n);r.tag=2,null!=t&&(r.callback=t),null!==(t=ka(e,r,n))&&(Ku(t,0,n),wa(t,e,n))}};function wl(e,t,n,r,i,a,s){return\"function\"==typeof(e=e.stateNode).shouldComponentUpdate?e.shouldComponentUpdate(r,a,s):!(t.prototype&&t.prototype.isPureReactComponent&&er(n,r)&&er(i,a))}function Sl(e,t,n,r){e=t.state,\"function\"==typeof t.componentWillReceiveProps&&t.componentWillReceiveProps(n,r),\"function\"==typeof t.UNSAFE_componentWillReceiveProps&&t.UNSAFE_componentWillReceiveProps(n,r),t.state!==e&&kl.enqueueReplaceState(t,t.state,null)}function xl(e,t){var n=t;if(\"ref\"in t)for(var r in n={},t)\"ref\"!==r&&(n[r]=t[r]);if(e=e.defaultProps)for(var i in n===t&&(n=f({},n)),e)void 0===n[i]&&(n[i]=e[i]);return n}function El(e){Pr(e)}function Cl(e){console.error(e)}function Tl(e){Pr(e)}function Pl(e,t){try{(0,e.onUncaughtError)(t.value,{componentStack:t.stack})}catch(e){setTimeout(function(){throw e})}}function Ml(e,t,n){try{(0,e.onCaughtError)(n.value,{componentStack:n.stack,errorBoundary:1===t.tag?t.stateNode:null})}catch(e){setTimeout(function(){throw e})}}function zl(e,t,n){return(n=va(n)).tag=3,n.payload={element:null},n.callback=function(){Pl(e,t)},n}function Al(e){return(e=va(e)).tag=3,e}function Nl(e,t,n,r){var i=n.type.getDerivedStateFromError;if(\"function\"==typeof i){var a=r.value;e.payload=function(){return i(a)},e.callback=function(){Ml(t,n,r)}}var s=n.stateNode;null!==s&&\"function\"==typeof s.componentDidCatch&&(e.callback=function(){Ml(t,n,r),\"function\"!=typeof i&&(null===Ou?Ou=new Set([this]):Ou.add(this));var e=r.stack;this.componentDidCatch(r.value,{componentStack:null!==e?e:\"\"})})}var _l=Error(i(461)),Ll=!1;function Rl(e,t,n,r){t.child=null===e?ma(t,null,n,r):pa(t,e.child,n,r)}function Fl(e,t,n,r,i){n=n.render;var a=t.ref;if(\"ref\"in r){var s={};for(var l in r)\"ref\"!==l&&(s[l]=r[l])}else s=r;return _i(t),r=ts(e,t,n,s,a,i),l=as(),null===e||Ll?(hi&&l&&li(t),t.flags|=1,Rl(e,t,r,i),t.child):(ss(e,t,i),io(e,t,i))}function Dl(e,t,n,r,i){if(null===e){var a=n.type;return\"function\"!=typeof a||$r(a)||void 0!==a.defaultProps||null!==n.compare?((e=Br(n.type,null,r,t,t.mode,i)).ref=t.ref,e.return=t,t.child=e):(t.tag=15,t.type=a,Ol(e,t,a,r,i))}if(a=e.child,!ao(e,i)){var s=a.memoizedProps;if((n=null!==(n=n.compare)?n:er)(s,r)&&e.ref===t.ref)return io(e,t,i)}return t.flags|=1,(e=Ur(a,r)).ref=t.ref,e.return=t,t.child=e}function Ol(e,t,n,r,i){if(null!==e){var a=e.memoizedProps;if(er(a,r)&&e.ref===t.ref){if(Ll=!1,t.pendingProps=r=a,!ao(e,i))return t.lanes=e.lanes,io(e,t,i);131072&e.flags&&(Ll=!0)}}return Hl(e,t,n,r,i)}function Il(e,t,n,r){var i=r.children,a=null!==e?e.memoizedState:null;if(null===e&&null===t.stateNode&&(t.stateNode={_visibility:1,_pendingMarkers:null,_retryCache:null,_transitions:null}),\"hidden\"===r.mode){if(128&t.flags){if(a=null!==a?a.baseLanes|n:n,null!==e){for(r=t.child=e.child,i=0;null!==r;)i=i|r.lanes|r.childLanes,r=r.sibling;r=i&~a}else r=0,t.child=null;return $l(e,t,a,n,r)}if(!(536870912&n))return r=t.lanes=536870912,$l(e,t,null!==a?a.baseLanes|n:n,n,r);t.memoizedState={baseLanes:0,cachePool:null},null!==e&&Yi(0,null!==a?a.cachePool:null),null!==a?Aa(t,a):Na(),Oa(t)}else null!==a?(Yi(0,a.cachePool),Aa(t,a),Ia(),t.memoizedState=null):(null!==e&&Yi(0,null),Na(),Ia());return Rl(e,t,i,n),t.child}function jl(e,t){return null!==e&&22===e.tag||null!==t.stateNode||(t.stateNode={_visibility:1,_pendingMarkers:null,_retryCache:null,_transitions:null}),t.sibling}function $l(e,t,n,r,i){var a=Ki();return a=null===a?null:{parent:ji._currentValue,pool:a},t.memoizedState={baseLanes:n,cachePool:a},null!==e&&Yi(0,null),Na(),Oa(t),null!==e&&Ai(e,t,r,!0),t.childLanes=i,null}function Ul(e,t){return(t=Jl({mode:t.mode,children:t.children},e.mode)).ref=e.ref,e.child=t,t.return=e,t}function ql(e,t,n){return pa(t,e.child,null,n),(e=Ul(t,t.pendingProps)).flags|=2,ja(t),t.memoizedState=null,e}function Bl(e,t){var n=t.ref;if(null===n)null!==e&&null!==e.ref&&(t.flags|=4194816);else{if(\"function\"!=typeof n&&\"object\"!=typeof n)throw Error(i(284));(null===e||e.ref!==n)&&(t.flags|=4194816)}}function Hl(e,t,n,r,i){return _i(t),n=ts(e,t,n,r,void 0,i),r=as(),null===e||Ll?(hi&&r&&li(t),t.flags|=1,Rl(e,t,n,i),t.child):(ss(e,t,i),io(e,t,i))}function Vl(e,t,n,r,i,a){return _i(t),t.updateQueue=null,n=rs(t,r,n,i),ns(e),r=as(),null===e||Ll?(hi&&r&&li(t),t.flags|=1,Rl(e,t,n,a),t.child):(ss(e,t,a),io(e,t,a))}function Wl(e,t,n,r,i){if(_i(t),null===t.stateNode){var a=Or,s=n.contextType;\"object\"==typeof s&&null!==s&&(a=Li(s)),a=new n(r,a),t.memoizedState=null!==a.state&&void 0!==a.state?a.state:null,a.updater=kl,t.stateNode=a,a._reactInternals=t,(a=t.stateNode).props=r,a.state=t.memoizedState,a.refs={},ya(t),s=n.contextType,a.context=\"object\"==typeof s&&null!==s?Li(s):Or,a.state=t.memoizedState,\"function\"==typeof(s=n.getDerivedStateFromProps)&&(vl(t,n,s,r),a.state=t.memoizedState),\"function\"==typeof n.getDerivedStateFromProps||\"function\"==typeof a.getSnapshotBeforeUpdate||\"function\"!=typeof a.UNSAFE_componentWillMount&&\"function\"!=typeof a.componentWillMount||(s=a.state,\"function\"==typeof a.componentWillMount&&a.componentWillMount(),\"function\"==typeof a.UNSAFE_componentWillMount&&a.UNSAFE_componentWillMount(),s!==a.state&&kl.enqueueReplaceState(a,a.state,null),Ca(t,r,a,i),Ea(),a.state=t.memoizedState),\"function\"==typeof a.componentDidMount&&(t.flags|=4194308),r=!0}else if(null===e){a=t.stateNode;var l=t.memoizedProps,o=xl(n,l);a.props=o;var u=a.context,c=n.contextType;s=Or,\"object\"==typeof c&&null!==c&&(s=Li(c));var d=n.getDerivedStateFromProps;c=\"function\"==typeof d||\"function\"==typeof a.getSnapshotBeforeUpdate,l=t.pendingProps!==l,c||\"function\"!=typeof a.UNSAFE_componentWillReceiveProps&&\"function\"!=typeof a.componentWillReceiveProps||(l||u!==s)&&Sl(t,a,r,s),ga=!1;var h=t.memoizedState;a.state=h,Ca(t,r,a,i),Ea(),u=t.memoizedState,l||h!==u||ga?(\"function\"==typeof d&&(vl(t,n,d,r),u=t.memoizedState),(o=ga||wl(t,n,o,r,h,u,s))?(c||\"function\"!=typeof a.UNSAFE_componentWillMount&&\"function\"!=typeof a.componentWillMount||(\"function\"==typeof a.componentWillMount&&a.componentWillMount(),\"function\"==typeof a.UNSAFE_componentWillMount&&a.UNSAFE_componentWillMount()),\"function\"==typeof a.componentDidMount&&(t.flags|=4194308)):(\"function\"==typeof a.componentDidMount&&(t.flags|=4194308),t.memoizedProps=r,t.memoizedState=u),a.props=r,a.state=u,a.context=s,r=o):(\"function\"==typeof a.componentDidMount&&(t.flags|=4194308),r=!1)}else{a=t.stateNode,ba(e,t),c=xl(n,s=t.memoizedProps),a.props=c,d=t.pendingProps,h=a.context,u=n.contextType,o=Or,\"object\"==typeof u&&null!==u&&(o=Li(u)),(u=\"function\"==typeof(l=n.getDerivedStateFromProps)||\"function\"==typeof a.getSnapshotBeforeUpdate)||\"function\"!=typeof a.UNSAFE_componentWillReceiveProps&&\"function\"!=typeof a.componentWillReceiveProps||(s!==d||h!==o)&&Sl(t,a,r,o),ga=!1,h=t.memoizedState,a.state=h,Ca(t,r,a,i),Ea();var f=t.memoizedState;s!==d||h!==f||ga||null!==e&&null!==e.dependencies&&Ni(e.dependencies)?(\"function\"==typeof l&&(vl(t,n,l,r),f=t.memoizedState),(c=ga||wl(t,n,c,r,h,f,o)||null!==e&&null!==e.dependencies&&Ni(e.dependencies))?(u||\"function\"!=typeof a.UNSAFE_componentWillUpdate&&\"function\"!=typeof a.componentWillUpdate||(\"function\"==typeof a.componentWillUpdate&&a.componentWillUpdate(r,f,o),\"function\"==typeof a.UNSAFE_componentWillUpdate&&a.UNSAFE_componentWillUpdate(r,f,o)),\"function\"==typeof a.componentDidUpdate&&(t.flags|=4),\"function\"==typeof a.getSnapshotBeforeUpdate&&(t.flags|=1024)):(\"function\"!=typeof a.componentDidUpdate||s===e.memoizedProps&&h===e.memoizedState||(t.flags|=4),\"function\"!=typeof a.getSnapshotBeforeUpdate||s===e.memoizedProps&&h===e.memoizedState||(t.flags|=1024),t.memoizedProps=r,t.memoizedState=f),a.props=r,a.state=f,a.context=o,r=c):(\"function\"!=typeof a.componentDidUpdate||s===e.memoizedProps&&h===e.memoizedState||(t.flags|=4),\"function\"!=typeof a.getSnapshotBeforeUpdate||s===e.memoizedProps&&h===e.memoizedState||(t.flags|=1024),r=!1)}return a=r,Bl(e,t),r=!!(128&t.flags),a||r?(a=t.stateNode,n=r&&\"function\"!=typeof n.getDerivedStateFromError?null:a.render(),t.flags|=1,null!==e&&r?(t.child=pa(t,e.child,null,i),t.child=pa(t,null,n,i)):Rl(e,t,n,i),t.memoizedState=a.state,e=t.child):e=io(e,t,i),e}function Gl(e,t,n,r){return ki(),t.flags|=256,Rl(e,t,n,r),t.child}var Ql={dehydrated:null,treeContext:null,retryLane:0,hydrationErrors:null};function Kl(e){return{baseLanes:e,cachePool:Xi()}}function Yl(e,t,n){return e=null!==e?e.childLanes&~n:0,t&&(e|=Mu),e}function Xl(e,t,n){var r,a=t.pendingProps,s=!1,l=!!(128&t.flags);if((r=l)||(r=(null===e||null!==e.memoizedState)&&!!(2&$a.current)),r&&(s=!0,t.flags&=-129),r=!!(32&t.flags),t.flags&=-33,null===e){if(hi){if(s?Fa(t):Ia(),(e=di)?null!==(e=null!==(e=Nd(e,pi))&&\"&\"!==e.data?e:null)&&(t.memoizedState={dehydrated:e,treeContext:null!==ni?{id:ri,overflow:ii}:null,retryLane:536870912,hydrationErrors:null},(n=Wr(e)).return=t,t.child=n,ci=t,di=null):e=null,null===e)throw gi(t);return Ld(e)?t.lanes=32:t.lanes=536870912,null}var o=a.children;return a=a.fallback,s?(Ia(),o=Jl({mode:\"hidden\",children:o},s=t.mode),a=Hr(a,s,n,null),o.return=t,a.return=t,o.sibling=a,t.child=o,(a=t.child).memoizedState=Kl(n),a.childLanes=Yl(e,r,n),t.memoizedState=Ql,jl(null,a)):(Fa(t),Zl(t,o))}var u=e.memoizedState;if(null!==u&&null!==(o=u.dehydrated)){if(l)256&t.flags?(Fa(t),t.flags&=-257,t=eo(e,t,n)):null!==t.memoizedState?(Ia(),t.child=e.child,t.flags|=128,t=null):(Ia(),o=a.fallback,s=t.mode,a=Jl({mode:\"visible\",children:a.children},s),(o=Hr(o,s,n,null)).flags|=2,a.return=t,o.return=t,a.sibling=o,t.child=a,pa(t,e.child,null,n),(a=t.child).memoizedState=Kl(n),a.childLanes=Yl(e,r,n),t.memoizedState=Ql,t=jl(null,a));else if(Fa(t),Ld(o)){if(r=o.nextSibling&&o.nextSibling.dataset)var c=r.dgst;r=c,(a=Error(i(419))).stack=\"\",a.digest=r,Si({value:a,source:null,stack:null}),t=eo(e,t,n)}else if(Ll||Ai(e,t,n,!1),r=0!==(n&e.childLanes),Ll||r){if(null!==(r=mu)&&0!==(a=De(r,n))&&a!==u.retryLane)throw u.retryLane=a,Rr(e,a),Ku(r,0,a),_l;_d(o)||lc(),t=eo(e,t,n)}else _d(o)?(t.flags|=192,t.child=e.child,t=null):(e=u.treeContext,di=Rd(o.nextSibling),ci=t,hi=!0,fi=null,pi=!1,null!==e&&ui(t,e),(t=Zl(t,a.children)).flags|=4096);return t}return s?(Ia(),o=a.fallback,s=t.mode,c=(u=e.child).sibling,(a=Ur(u,{mode:\"hidden\",children:a.children})).subtreeFlags=65011712&u.subtreeFlags,null!==c?o=Ur(c,o):(o=Hr(o,s,n,null)).flags|=2,o.return=t,a.return=t,a.sibling=o,t.child=a,jl(null,a),a=t.child,null===(o=e.child.memoizedState)?o=Kl(n):(null!==(s=o.cachePool)?(u=ji._currentValue,s=s.parent!==u?{parent:u,pool:u}:s):s=Xi(),o={baseLanes:o.baseLanes|n,cachePool:s}),a.memoizedState=o,a.childLanes=Yl(e,r,n),t.memoizedState=Ql,jl(e.child,a)):(Fa(t),e=(n=e.child).sibling,(n=Ur(n,{mode:\"visible\",children:a.children})).return=t,n.sibling=null,null!==e&&(null===(r=t.deletions)?(t.deletions=[e],t.flags|=16):r.push(e)),t.child=n,t.memoizedState=null,n)}function Zl(e,t){return(t=Jl({mode:\"visible\",children:t},e.mode)).return=e,e.child=t}function Jl(e,t){return(e=jr(22,e,null,t)).lanes=0,e}function eo(e,t,n){return pa(t,e.child,null,n),(e=Zl(t,t.pendingProps.children)).flags|=2,t.memoizedState=null,e}function to(e,t,n){e.lanes|=t;var r=e.alternate;null!==r&&(r.lanes|=t),Mi(e.return,t,n)}function no(e,t,n,r,i,a){var s=e.memoizedState;null===s?e.memoizedState={isBackwards:t,rendering:null,renderingStartTime:0,last:r,tail:n,tailMode:i,treeForkCount:a}:(s.isBackwards=t,s.rendering=null,s.renderingStartTime=0,s.last=r,s.tail=n,s.tailMode=i,s.treeForkCount=a)}function ro(e,t,n){var r=t.pendingProps,i=r.revealOrder,a=r.tail;r=r.children;var s=$a.current,l=!!(2&s);if(l?(s=1&s|2,t.flags|=128):s&=1,q($a,s),Rl(e,t,r,n),r=hi?Jr:0,!l&&null!==e&&128&e.flags)e:for(e=t.child;null!==e;){if(13===e.tag)null!==e.memoizedState&&to(e,n,t);else if(19===e.tag)to(e,n,t);else if(null!==e.child){e.child.return=e,e=e.child;continue}if(e===t)break e;for(;null===e.sibling;){if(null===e.return||e.return===t)break e;e=e.return}e.sibling.return=e.return,e=e.sibling}switch(i){case\"forwards\":for(n=t.child,i=null;null!==n;)null!==(e=n.alternate)&&null===Ua(e)&&(i=n),n=n.sibling;null===(n=i)?(i=t.child,t.child=null):(i=n.sibling,n.sibling=null),no(t,!1,i,n,a,r);break;case\"backwards\":case\"unstable_legacy-backwards\":for(n=null,i=t.child,t.child=null;null!==i;){if(null!==(e=i.alternate)&&null===Ua(e)){t.child=i;break}e=i.sibling,i.sibling=n,n=i,i=e}no(t,!0,n,null,a,r);break;case\"together\":no(t,!1,null,null,void 0,r);break;default:t.memoizedState=null}return t.child}function io(e,t,n){if(null!==e&&(t.dependencies=e.dependencies),Cu|=t.lanes,0===(n&t.childLanes)){if(null===e)return null;if(Ai(e,t,n,!1),0===(n&t.childLanes))return null}if(null!==e&&t.child!==e.child)throw Error(i(153));if(null!==t.child){for(n=Ur(e=t.child,e.pendingProps),t.child=n,n.return=t;null!==e.sibling;)e=e.sibling,(n=n.sibling=Ur(e,e.pendingProps)).return=t;n.sibling=null}return t.child}function ao(e,t){return 0!==(e.lanes&t)||!(null===(e=e.dependencies)||!Ni(e))}function so(e,t,n){if(null!==e)if(e.memoizedProps!==t.pendingProps)Ll=!0;else{if(!(ao(e,n)||128&t.flags))return Ll=!1,function(e,t,n){switch(t.tag){case 3:K(t,t.stateNode.containerInfo),Ti(0,ji,e.memoizedState.cache),ki();break;case 27:case 5:X(t);break;case 4:K(t,t.stateNode.containerInfo);break;case 10:Ti(0,t.type,t.memoizedProps.value);break;case 31:if(null!==t.memoizedState)return t.flags|=128,Da(t),null;break;case 13:var r=t.memoizedState;if(null!==r)return null!==r.dehydrated?(Fa(t),t.flags|=128,null):0!==(n&t.child.childLanes)?Xl(e,t,n):(Fa(t),null!==(e=io(e,t,n))?e.sibling:null);Fa(t);break;case 19:var i=!!(128&e.flags);if((r=0!==(n&t.childLanes))||(Ai(e,t,n,!1),r=0!==(n&t.childLanes)),i){if(r)return ro(e,t,n);t.flags|=128}if(null!==(i=t.memoizedState)&&(i.rendering=null,i.tail=null,i.lastEffect=null),q($a,$a.current),r)break;return null;case 22:return t.lanes=0,Il(e,t,n,t.pendingProps);case 24:Ti(0,ji,e.memoizedState.cache)}return io(e,t,n)}(e,t,n);Ll=!!(131072&e.flags)}else Ll=!1,hi&&1048576&t.flags&&si(t,Jr,t.index);switch(t.lanes=0,t.tag){case 16:e:{var r=t.pendingProps;if(e=ia(t.elementType),t.type=e,\"function\"!=typeof e){if(null!=e){var a=e.$$typeof;if(a===x){t.tag=11,t=Fl(null,t,e,r,n);break e}if(a===T){t.tag=14,t=Dl(null,t,e,r,n);break e}}throw t=L(e)||e,Error(i(306,t,\"\"))}$r(e)?(r=xl(e,r),t.tag=1,t=Wl(null,t,e,r,n)):(t.tag=0,t=Hl(null,t,e,r,n))}return t;case 0:return Hl(e,t,t.type,t.pendingProps,n);case 1:return Wl(e,t,r=t.type,a=xl(r,t.pendingProps),n);case 3:e:{if(K(t,t.stateNode.containerInfo),null===e)throw Error(i(387));r=t.pendingProps;var s=t.memoizedState;a=s.element,ba(e,t),Ca(t,r,null,n);var l=t.memoizedState;if(r=l.cache,Ti(0,ji,r),r!==s.cache&&zi(t,[ji],n,!0),Ea(),r=l.element,s.isDehydrated){if(s={element:r,isDehydrated:!1,cache:l.cache},t.updateQueue.baseState=s,t.memoizedState=s,256&t.flags){t=Gl(e,t,r,n);break e}if(r!==a){Si(a=Kr(Error(i(424)),t)),t=Gl(e,t,r,n);break e}for(e=9===(e=t.stateNode.containerInfo).nodeType?e.body:\"HTML\"===e.nodeName?e.ownerDocument.body:e,di=Rd(e.firstChild),ci=t,hi=!0,fi=null,pi=!0,n=ma(t,null,r,n),t.child=n;n;)n.flags=-3&n.flags|4096,n=n.sibling}else{if(ki(),r===a){t=io(e,t,n);break e}Rl(e,t,r,n)}t=t.child}return t;case 26:return Bl(e,t),null===e?(n=Wd(t.type,null,t.pendingProps,null))?t.memoizedState=n:hi||(n=t.type,e=t.pendingProps,(r=yd(G.current).createElement(n))[qe]=t,r[Be]=e,fd(r,n,e),tt(r),t.stateNode=r):t.memoizedState=Wd(t.type,e.memoizedProps,t.pendingProps,e.memoizedState),null;case 27:return X(t),null===e&&hi&&(r=t.stateNode=Id(t.type,t.pendingProps,G.current),ci=t,pi=!0,a=di,Pd(t.type)?(Fd=a,di=Rd(r.firstChild)):di=a),Rl(e,t,t.pendingProps.children,n),Bl(e,t),null===e&&(t.flags|=4194304),t.child;case 5:return null===e&&hi&&((a=r=di)&&(r=function(e,t,n,r){for(;1===e.nodeType;){var i=n;if(e.nodeName.toLowerCase()!==t.toLowerCase()){if(!r&&(\"INPUT\"!==e.nodeName||\"hidden\"!==e.type))break}else if(r){if(!e[Ke])switch(t){case\"meta\":if(!e.hasAttribute(\"itemprop\"))break;return e;case\"link\":if(\"stylesheet\"===(a=e.getAttribute(\"rel\"))&&e.hasAttribute(\"data-precedence\"))break;if(a!==i.rel||e.getAttribute(\"href\")!==(null==i.href||\"\"===i.href?null:i.href)||e.getAttribute(\"crossorigin\")!==(null==i.crossOrigin?null:i.crossOrigin)||e.getAttribute(\"title\")!==(null==i.title?null:i.title))break;return e;case\"style\":if(e.hasAttribute(\"data-precedence\"))break;return e;case\"script\":if(((a=e.getAttribute(\"src\"))!==(null==i.src?null:i.src)||e.getAttribute(\"type\")!==(null==i.type?null:i.type)||e.getAttribute(\"crossorigin\")!==(null==i.crossOrigin?null:i.crossOrigin))&&a&&e.hasAttribute(\"async\")&&!e.hasAttribute(\"itemprop\"))break;return e;default:return e}}else{if(\"input\"!==t||\"hidden\"!==e.type)return e;var a=null==i.name?null:\"\"+i.name;if(\"hidden\"===i.type&&e.getAttribute(\"name\")===a)return e}if(null===(e=Rd(e.nextSibling)))break}return null}(r,t.type,t.pendingProps,pi),null!==r?(t.stateNode=r,ci=t,di=Rd(r.firstChild),pi=!1,a=!0):a=!1),a||gi(t)),X(t),a=t.type,s=t.pendingProps,l=null!==e?e.memoizedProps:null,r=s.children,kd(a,s)?r=null:null!==l&&kd(a,l)&&(t.flags|=32),null!==t.memoizedState&&(a=ts(e,t,is,null,null,n),dh._currentValue=a),Bl(e,t),Rl(e,t,r,n),t.child;case 6:return null===e&&hi&&((e=n=di)&&(n=function(e,t,n){if(\"\"===t)return null;for(;3!==e.nodeType;)if((1!==e.nodeType||\"INPUT\"!==e.nodeName||\"hidden\"!==e.type)&&!n||null===(e=Rd(e.nextSibling)))return null;return e}(n,t.pendingProps,pi),null!==n?(t.stateNode=n,ci=t,di=null,e=!0):e=!1),e||gi(t)),null;case 13:return Xl(e,t,n);case 4:return K(t,t.stateNode.containerInfo),r=t.pendingProps,null===e?t.child=pa(t,null,r,n):Rl(e,t,r,n),t.child;case 11:return Fl(e,t,t.type,t.pendingProps,n);case 7:return Rl(e,t,t.pendingProps,n),t.child;case 8:case 12:return Rl(e,t,t.pendingProps.children,n),t.child;case 10:return r=t.pendingProps,Ti(0,t.type,r.value),Rl(e,t,r.children,n),t.child;case 9:return a=t.type._context,r=t.pendingProps.children,_i(t),r=r(a=Li(a)),t.flags|=1,Rl(e,t,r,n),t.child;case 14:return Dl(e,t,t.type,t.pendingProps,n);case 15:return Ol(e,t,t.type,t.pendingProps,n);case 19:return ro(e,t,n);case 31:return function(e,t,n){var r=t.pendingProps,a=!!(128&t.flags);if(t.flags&=-129,null===e){if(hi){if(\"hidden\"===r.mode)return e=Ul(t,r),t.lanes=536870912,jl(null,e);if(Da(t),(e=di)?null!==(e=null!==(e=Nd(e,pi))&&\"&\"===e.data?e:null)&&(t.memoizedState={dehydrated:e,treeContext:null!==ni?{id:ri,overflow:ii}:null,retryLane:536870912,hydrationErrors:null},(n=Wr(e)).return=t,t.child=n,ci=t,di=null):e=null,null===e)throw gi(t);return t.lanes=536870912,null}return Ul(t,r)}var s=e.memoizedState;if(null!==s){var l=s.dehydrated;if(Da(t),a)if(256&t.flags)t.flags&=-257,t=ql(e,t,n);else{if(null===t.memoizedState)throw Error(i(558));t.child=e.child,t.flags|=128,t=null}else if(Ll||Ai(e,t,n,!1),a=0!==(n&e.childLanes),Ll||a){if(null!==(r=mu)&&0!==(l=De(r,n))&&l!==s.retryLane)throw s.retryLane=l,Rr(e,l),Ku(r,0,l),_l;lc(),t=ql(e,t,n)}else e=s.treeContext,di=Rd(l.nextSibling),ci=t,hi=!0,fi=null,pi=!1,null!==e&&ui(t,e),(t=Ul(t,r)).flags|=4096;return t}return(e=Ur(e.child,{mode:r.mode,children:r.children})).ref=t.ref,t.child=e,e.return=t,e}(e,t,n);case 22:return Il(e,t,n,t.pendingProps);case 24:return _i(t),r=Li(ji),null===e?(null===(a=Ki())&&(a=mu,s=$i(),a.pooledCache=s,s.refCount++,null!==s&&(a.pooledCacheLanes|=n),a=s),t.memoizedState={parent:r,cache:a},ya(t),Ti(0,ji,a)):(0!==(e.lanes&n)&&(ba(e,t),Ca(t,null,null,n),Ea()),a=e.memoizedState,s=t.memoizedState,a.parent!==r?(a={parent:r,cache:r},t.memoizedState=a,0===t.lanes&&(t.memoizedState=t.updateQueue.baseState=a),Ti(0,ji,r)):(r=s.cache,Ti(0,ji,r),r!==a.cache&&zi(t,[ji],n,!0))),Rl(e,t,t.pendingProps.children,n),t.child;case 29:throw t.pendingProps}throw Error(i(156,t.tag))}function lo(e){e.flags|=4}function oo(e,t,n,r,i){if((t=!!(32&e.mode))&&(t=!1),t){if(e.flags|=16777216,(335544128&i)===i)if(e.stateNode.complete)e.flags|=8192;else{if(!ic())throw aa=ta,Ji;e.flags|=8192}}else e.flags&=-16777217}function uo(e,t){if(\"stylesheet\"!==t.type||4&t.state.loading)e.flags&=-16777217;else if(e.flags|=16777216,!ah(t)){if(!ic())throw aa=ta,Ji;e.flags|=8192}}function co(e,t){null!==t&&(e.flags|=4),16384&e.flags&&(t=22!==e.tag?Ne():536870912,e.lanes|=t,zu|=t)}function ho(e,t){if(!hi)switch(e.tailMode){case\"hidden\":t=e.tail;for(var n=null;null!==t;)null!==t.alternate&&(n=t),t=t.sibling;null===n?e.tail=null:n.sibling=null;break;case\"collapsed\":n=e.tail;for(var r=null;null!==n;)null!==n.alternate&&(r=n),n=n.sibling;null===r?t||null===e.tail?e.tail=null:e.tail.sibling=null:r.sibling=null}}function fo(e){var t=null!==e.alternate&&e.alternate.child===e.child,n=0,r=0;if(t)for(var i=e.child;null!==i;)n|=i.lanes|i.childLanes,r|=65011712&i.subtreeFlags,r|=65011712&i.flags,i.return=e,i=i.sibling;else for(i=e.child;null!==i;)n|=i.lanes|i.childLanes,r|=i.subtreeFlags,r|=i.flags,i.return=e,i=i.sibling;return e.subtreeFlags|=r,e.childLanes=n,t}function po(e,t,n){var r=t.pendingProps;switch(oi(t),t.tag){case 16:case 15:case 0:case 11:case 7:case 8:case 12:case 9:case 14:case 1:return fo(t),null;case 3:return n=t.stateNode,r=null,null!==e&&(r=e.memoizedState.cache),t.memoizedState.cache!==r&&(t.flags|=2048),Pi(ji),Y(),n.pendingContext&&(n.context=n.pendingContext,n.pendingContext=null),(null===e||null===e.child)&&(vi(t)?lo(t):null===e||e.memoizedState.isDehydrated&&!(256&t.flags)||(t.flags|=1024,wi())),fo(t),null;case 26:var a=t.type,s=t.memoizedState;return null===e?(lo(t),null!==s?(fo(t),uo(t,s)):(fo(t),oo(t,a,0,0,n))):s?s!==e.memoizedState?(lo(t),fo(t),uo(t,s)):(fo(t),t.flags&=-16777217):((e=e.memoizedProps)!==r&&lo(t),fo(t),oo(t,a,0,0,n)),null;case 27:if(Z(t),n=G.current,a=t.type,null!==e&&null!=t.stateNode)e.memoizedProps!==r&&lo(t);else{if(!r){if(null===t.stateNode)throw Error(i(166));return fo(t),null}e=V.current,vi(t)?yi(t):(e=Id(a,r,n),t.stateNode=e,lo(t))}return fo(t),null;case 5:if(Z(t),a=t.type,null!==e&&null!=t.stateNode)e.memoizedProps!==r&&lo(t);else{if(!r){if(null===t.stateNode)throw Error(i(166));return fo(t),null}if(s=V.current,vi(t))yi(t);else{var l=yd(G.current);switch(s){case 1:s=l.createElementNS(\"http://www.w3.org/2000/svg\",a);break;case 2:s=l.createElementNS(\"http://www.w3.org/1998/Math/MathML\",a);break;default:switch(a){case\"svg\":s=l.createElementNS(\"http://www.w3.org/2000/svg\",a);break;case\"math\":s=l.createElementNS(\"http://www.w3.org/1998/Math/MathML\",a);break;case\"script\":(s=l.createElement(\"div\")).innerHTML=\"<script><\\/script>\",s=s.removeChild(s.firstChild);break;case\"select\":s=\"string\"==typeof r.is?l.createElement(\"select\",{is:r.is}):l.createElement(\"select\"),r.multiple?s.multiple=!0:r.size&&(s.size=r.size);break;default:s=\"string\"==typeof r.is?l.createElement(a,{is:r.is}):l.createElement(a)}}s[qe]=t,s[Be]=r;e:for(l=t.child;null!==l;){if(5===l.tag||6===l.tag)s.appendChild(l.stateNode);else if(4!==l.tag&&27!==l.tag&&null!==l.child){l.child.return=l,l=l.child;continue}if(l===t)break e;for(;null===l.sibling;){if(null===l.return||l.return===t)break e;l=l.return}l.sibling.return=l.return,l=l.sibling}t.stateNode=s;e:switch(fd(s,a,r),a){case\"button\":case\"input\":case\"select\":case\"textarea\":r=!!r.autoFocus;break e;case\"img\":r=!0;break e;default:r=!1}r&&lo(t)}}return fo(t),oo(t,t.type,null===e||e.memoizedProps,t.pendingProps,n),null;case 6:if(e&&null!=t.stateNode)e.memoizedProps!==r&&lo(t);else{if(\"string\"!=typeof r&&null===t.stateNode)throw Error(i(166));if(e=G.current,vi(t)){if(e=t.stateNode,n=t.memoizedProps,r=null,null!==(a=ci))switch(a.tag){case 27:case 5:r=a.memoizedProps}e[qe]=t,(e=!!(e.nodeValue===n||null!==r&&!0===r.suppressHydrationWarning||cd(e.nodeValue,n)))||gi(t,!0)}else(e=yd(e).createTextNode(r))[qe]=t,t.stateNode=e}return fo(t),null;case 31:if(n=t.memoizedState,null===e||null!==e.memoizedState){if(r=vi(t),null!==n){if(null===e){if(!r)throw Error(i(318));if(!(e=null!==(e=t.memoizedState)?e.dehydrated:null))throw Error(i(557));e[qe]=t}else ki(),!(128&t.flags)&&(t.memoizedState=null),t.flags|=4;fo(t),e=!1}else n=wi(),null!==e&&null!==e.memoizedState&&(e.memoizedState.hydrationErrors=n),e=!0;if(!e)return 256&t.flags?(ja(t),t):(ja(t),null);if(128&t.flags)throw Error(i(558))}return fo(t),null;case 13:if(r=t.memoizedState,null===e||null!==e.memoizedState&&null!==e.memoizedState.dehydrated){if(a=vi(t),null!==r&&null!==r.dehydrated){if(null===e){if(!a)throw Error(i(318));if(!(a=null!==(a=t.memoizedState)?a.dehydrated:null))throw Error(i(317));a[qe]=t}else ki(),!(128&t.flags)&&(t.memoizedState=null),t.flags|=4;fo(t),a=!1}else a=wi(),null!==e&&null!==e.memoizedState&&(e.memoizedState.hydrationErrors=a),a=!0;if(!a)return 256&t.flags?(ja(t),t):(ja(t),null)}return ja(t),128&t.flags?(t.lanes=n,t):(n=null!==r,e=null!==e&&null!==e.memoizedState,n&&(a=null,null!==(r=t.child).alternate&&null!==r.alternate.memoizedState&&null!==r.alternate.memoizedState.cachePool&&(a=r.alternate.memoizedState.cachePool.pool),s=null,null!==r.memoizedState&&null!==r.memoizedState.cachePool&&(s=r.memoizedState.cachePool.pool),s!==a&&(r.flags|=2048)),n!==e&&n&&(t.child.flags|=8192),co(t,t.updateQueue),fo(t),null);case 4:return Y(),null===e&&ed(t.stateNode.containerInfo),fo(t),null;case 10:return Pi(t.type),fo(t),null;case 19:if(U($a),null===(r=t.memoizedState))return fo(t),null;if(a=!!(128&t.flags),null===(s=r.rendering))if(a)ho(r,!1);else{if(0!==Eu||null!==e&&128&e.flags)for(e=t.child;null!==e;){if(null!==(s=Ua(e))){for(t.flags|=128,ho(r,!1),e=s.updateQueue,t.updateQueue=e,co(t,e),t.subtreeFlags=0,e=n,n=t.child;null!==n;)qr(n,e),n=n.sibling;return q($a,1&$a.current|2),hi&&ai(t,r.treeForkCount),t.child}e=e.sibling}null!==r.tail&&ue()>Fu&&(t.flags|=128,a=!0,ho(r,!1),t.lanes=4194304)}else{if(!a)if(null!==(e=Ua(s))){if(t.flags|=128,a=!0,e=e.updateQueue,t.updateQueue=e,co(t,e),ho(r,!0),null===r.tail&&\"hidden\"===r.tailMode&&!s.alternate&&!hi)return fo(t),null}else 2*ue()-r.renderingStartTime>Fu&&536870912!==n&&(t.flags|=128,a=!0,ho(r,!1),t.lanes=4194304);r.isBackwards?(s.sibling=t.child,t.child=s):(null!==(e=r.last)?e.sibling=s:t.child=s,r.last=s)}return null!==r.tail?(e=r.tail,r.rendering=e,r.tail=e.sibling,r.renderingStartTime=ue(),e.sibling=null,n=$a.current,q($a,a?1&n|2:1&n),hi&&ai(t,r.treeForkCount),e):(fo(t),null);case 22:case 23:return ja(t),_a(),r=null!==t.memoizedState,null!==e?null!==e.memoizedState!==r&&(t.flags|=8192):r&&(t.flags|=8192),r?!!(536870912&n)&&!(128&t.flags)&&(fo(t),6&t.subtreeFlags&&(t.flags|=8192)):fo(t),null!==(n=t.updateQueue)&&co(t,n.retryQueue),n=null,null!==e&&null!==e.memoizedState&&null!==e.memoizedState.cachePool&&(n=e.memoizedState.cachePool.pool),r=null,null!==t.memoizedState&&null!==t.memoizedState.cachePool&&(r=t.memoizedState.cachePool.pool),r!==n&&(t.flags|=2048),null!==e&&U(Qi),null;case 24:return n=null,null!==e&&(n=e.memoizedState.cache),t.memoizedState.cache!==n&&(t.flags|=2048),Pi(ji),fo(t),null;case 25:case 30:return null}throw Error(i(156,t.tag))}function mo(e,t){switch(oi(t),t.tag){case 1:return 65536&(e=t.flags)?(t.flags=-65537&e|128,t):null;case 3:return Pi(ji),Y(),65536&(e=t.flags)&&!(128&e)?(t.flags=-65537&e|128,t):null;case 26:case 27:case 5:return Z(t),null;case 31:if(null!==t.memoizedState){if(ja(t),null===t.alternate)throw Error(i(340));ki()}return 65536&(e=t.flags)?(t.flags=-65537&e|128,t):null;case 13:if(ja(t),null!==(e=t.memoizedState)&&null!==e.dehydrated){if(null===t.alternate)throw Error(i(340));ki()}return 65536&(e=t.flags)?(t.flags=-65537&e|128,t):null;case 19:return U($a),null;case 4:return Y(),null;case 10:return Pi(t.type),null;case 22:case 23:return ja(t),_a(),null!==e&&U(Qi),65536&(e=t.flags)?(t.flags=-65537&e|128,t):null;case 24:return Pi(ji),null;default:return null}}function go(e,t){switch(oi(t),t.tag){case 3:Pi(ji),Y();break;case 26:case 27:case 5:Z(t);break;case 4:Y();break;case 31:null!==t.memoizedState&&ja(t);break;case 13:ja(t);break;case 19:U($a);break;case 10:Pi(t.type);break;case 22:case 23:ja(t),_a(),null!==e&&U(Qi);break;case 24:Pi(ji)}}function yo(e,t){try{var n=t.updateQueue,r=null!==n?n.lastEffect:null;if(null!==r){var i=r.next;n=i;do{if((n.tag&e)===e){r=void 0;var a=n.create,s=n.inst;r=a(),s.destroy=r}n=n.next}while(n!==i)}}catch(e){Ec(t,t.return,e)}}function bo(e,t,n){try{var r=t.updateQueue,i=null!==r?r.lastEffect:null;if(null!==i){var a=i.next;r=a;do{if((r.tag&e)===e){var s=r.inst,l=s.destroy;if(void 0!==l){s.destroy=void 0,i=t;var o=n,u=l;try{u()}catch(e){Ec(i,o,e)}}}r=r.next}while(r!==a)}}catch(e){Ec(t,t.return,e)}}function vo(e){var t=e.updateQueue;if(null!==t){var n=e.stateNode;try{Pa(t,n)}catch(t){Ec(e,e.return,t)}}}function ko(e,t,n){n.props=xl(e.type,e.memoizedProps),n.state=e.memoizedState;try{n.componentWillUnmount()}catch(n){Ec(e,t,n)}}function wo(e,t){try{var n=e.ref;if(null!==n){switch(e.tag){case 26:case 27:case 5:var r=e.stateNode;break;default:r=e.stateNode}\"function\"==typeof n?e.refCleanup=n(r):n.current=r}}catch(n){Ec(e,t,n)}}function So(e,t){var n=e.ref,r=e.refCleanup;if(null!==n)if(\"function\"==typeof r)try{r()}catch(n){Ec(e,t,n)}finally{e.refCleanup=null,null!=(e=e.alternate)&&(e.refCleanup=null)}else if(\"function\"==typeof n)try{n(null)}catch(n){Ec(e,t,n)}else n.current=null}function xo(e){var t=e.type,n=e.memoizedProps,r=e.stateNode;try{e:switch(t){case\"button\":case\"input\":case\"select\":case\"textarea\":n.autoFocus&&r.focus();break e;case\"img\":n.src?r.src=n.src:n.srcSet&&(r.srcset=n.srcSet)}}catch(t){Ec(e,e.return,t)}}function Eo(e,t,n){try{var r=e.stateNode;(function(e,t,n,r){switch(t){case\"div\":case\"span\":case\"svg\":case\"path\":case\"a\":case\"g\":case\"p\":case\"li\":break;case\"input\":var a=null,s=null,l=null,o=null,u=null,c=null,d=null;for(p in n){var h=n[p];if(n.hasOwnProperty(p)&&null!=h)switch(p){case\"checked\":case\"value\":break;case\"defaultValue\":u=h;default:r.hasOwnProperty(p)||dd(e,t,p,null,r,h)}}for(var f in r){var p=r[f];if(h=n[f],r.hasOwnProperty(f)&&(null!=p||null!=h))switch(f){case\"type\":s=p;break;case\"name\":a=p;break;case\"checked\":c=p;break;case\"defaultChecked\":d=p;break;case\"value\":l=p;break;case\"defaultValue\":o=p;break;case\"children\":case\"dangerouslySetInnerHTML\":if(null!=p)throw Error(i(137,t));break;default:p!==h&&dd(e,t,f,p,r,h)}}return void vt(e,l,o,u,c,d,s,a);case\"select\":for(s in p=l=o=f=null,n)if(u=n[s],n.hasOwnProperty(s)&&null!=u)switch(s){case\"value\":break;case\"multiple\":p=u;default:r.hasOwnProperty(s)||dd(e,t,s,null,r,u)}for(a in r)if(s=r[a],u=n[a],r.hasOwnProperty(a)&&(null!=s||null!=u))switch(a){case\"value\":f=s;break;case\"defaultValue\":o=s;break;case\"multiple\":l=s;default:s!==u&&dd(e,t,a,s,r,u)}return t=o,n=l,r=p,void(null!=f?St(e,!!n,f,!1):!!r!=!!n&&(null!=t?St(e,!!n,t,!0):St(e,!!n,n?[]:\"\",!1)));case\"textarea\":for(o in p=f=null,n)if(a=n[o],n.hasOwnProperty(o)&&null!=a&&!r.hasOwnProperty(o))switch(o){case\"value\":case\"children\":break;default:dd(e,t,o,null,r,a)}for(l in r)if(a=r[l],s=n[l],r.hasOwnProperty(l)&&(null!=a||null!=s))switch(l){case\"value\":f=a;break;case\"defaultValue\":p=a;break;case\"children\":break;case\"dangerouslySetInnerHTML\":if(null!=a)throw Error(i(91));break;default:a!==s&&dd(e,t,l,a,r,s)}return void xt(e,f,p);case\"option\":for(var m in n)f=n[m],n.hasOwnProperty(m)&&null!=f&&!r.hasOwnProperty(m)&&(\"selected\"===m?e.selected=!1:dd(e,t,m,null,r,f));for(u in r)f=r[u],p=n[u],r.hasOwnProperty(u)&&f!==p&&(null!=f||null!=p)&&(\"selected\"===u?e.selected=f&&\"function\"!=typeof f&&\"symbol\"!=typeof f:dd(e,t,u,f,r,p));return;case\"img\":case\"link\":case\"area\":case\"base\":case\"br\":case\"col\":case\"embed\":case\"hr\":case\"keygen\":case\"meta\":case\"param\":case\"source\":case\"track\":case\"wbr\":case\"menuitem\":for(var g in n)f=n[g],n.hasOwnProperty(g)&&null!=f&&!r.hasOwnProperty(g)&&dd(e,t,g,null,r,f);for(c in r)if(f=r[c],p=n[c],r.hasOwnProperty(c)&&f!==p&&(null!=f||null!=p))switch(c){case\"children\":case\"dangerouslySetInnerHTML\":if(null!=f)throw Error(i(137,t));break;default:dd(e,t,c,f,r,p)}return;default:if(zt(t)){for(var y in n)f=n[y],n.hasOwnProperty(y)&&void 0!==f&&!r.hasOwnProperty(y)&&hd(e,t,y,void 0,r,f);for(d in r)f=r[d],p=n[d],!r.hasOwnProperty(d)||f===p||void 0===f&&void 0===p||hd(e,t,d,f,r,p);return}}for(var b in n)f=n[b],n.hasOwnProperty(b)&&null!=f&&!r.hasOwnProperty(b)&&dd(e,t,b,null,r,f);for(h in r)f=r[h],p=n[h],!r.hasOwnProperty(h)||f===p||null==f&&null==p||dd(e,t,h,f,r,p)})(r,e.type,n,t),r[Be]=t}catch(t){Ec(e,e.return,t)}}function Co(e){return 5===e.tag||3===e.tag||26===e.tag||27===e.tag&&Pd(e.type)||4===e.tag}function To(e){e:for(;;){for(;null===e.sibling;){if(null===e.return||Co(e.return))return null;e=e.return}for(e.sibling.return=e.return,e=e.sibling;5!==e.tag&&6!==e.tag&&18!==e.tag;){if(27===e.tag&&Pd(e.type)||2&e.flags||null===e.child||4===e.tag)continue e;e.child.return=e,e=e.child}if(!(2&e.flags))return e.stateNode}}function Po(e,t,n){var r=e.tag;if(5===r||6===r)e=e.stateNode,t?(9===n.nodeType?n.body:\"HTML\"===n.nodeName?n.ownerDocument.body:n).insertBefore(e,t):((t=9===n.nodeType?n.body:\"HTML\"===n.nodeName?n.ownerDocument.body:n).appendChild(e),null!=(n=n._reactRootContainer)||null!==t.onclick||(t.onclick=Lt));else if(4!==r&&(27===r&&Pd(e.type)&&(n=e.stateNode,t=null),null!==(e=e.child)))for(Po(e,t,n),e=e.sibling;null!==e;)Po(e,t,n),e=e.sibling}function Mo(e,t,n){var r=e.tag;if(5===r||6===r)e=e.stateNode,t?n.insertBefore(e,t):n.appendChild(e);else if(4!==r&&(27===r&&Pd(e.type)&&(n=e.stateNode),null!==(e=e.child)))for(Mo(e,t,n),e=e.sibling;null!==e;)Mo(e,t,n),e=e.sibling}function zo(e){var t=e.stateNode,n=e.memoizedProps;try{for(var r=e.type,i=t.attributes;i.length;)t.removeAttributeNode(i[0]);fd(t,r,n),t[qe]=e,t[Be]=n}catch(t){Ec(e,e.return,t)}}var Ao=!1,No=!1,_o=!1,Lo=\"function\"==typeof WeakSet?WeakSet:Set,Ro=null;function Fo(e,t,n){var r=n.flags;switch(n.tag){case 0:case 11:case 15:Ko(e,n),4&r&&yo(5,n);break;case 1:if(Ko(e,n),4&r)if(e=n.stateNode,null===t)try{e.componentDidMount()}catch(e){Ec(n,n.return,e)}else{var i=xl(n.type,t.memoizedProps);t=t.memoizedState;try{e.componentDidUpdate(i,t,e.__reactInternalSnapshotBeforeUpdate)}catch(e){Ec(n,n.return,e)}}64&r&&vo(n),512&r&&wo(n,n.return);break;case 3:if(Ko(e,n),64&r&&null!==(e=n.updateQueue)){if(t=null,null!==n.child)switch(n.child.tag){case 27:case 5:case 1:t=n.child.stateNode}try{Pa(e,t)}catch(e){Ec(n,n.return,e)}}break;case 27:null===t&&4&r&&zo(n);case 26:case 5:Ko(e,n),null===t&&4&r&&xo(n),512&r&&wo(n,n.return);break;case 12:Ko(e,n);break;case 31:Ko(e,n),4&r&&Uo(e,n);break;case 13:Ko(e,n),4&r&&qo(e,n),64&r&&null!==(e=n.memoizedState)&&null!==(e=e.dehydrated)&&function(e,t){var n=e.ownerDocument;if(\"$~\"===e.data)e._reactRetry=t;else if(\"$?\"!==e.data||\"loading\"!==n.readyState)t();else{var r=function(){t(),n.removeEventListener(\"DOMContentLoaded\",r)};n.addEventListener(\"DOMContentLoaded\",r),e._reactRetry=r}}(e,n=Mc.bind(null,n));break;case 22:if(!(r=null!==n.memoizedState||Ao)){t=null!==t&&null!==t.memoizedState||No,i=Ao;var a=No;Ao=r,(No=t)&&!a?Xo(e,n,!!(8772&n.subtreeFlags)):Ko(e,n),Ao=i,No=a}break;case 30:break;default:Ko(e,n)}}function Do(e){var t=e.alternate;null!==t&&(e.alternate=null,Do(t)),e.child=null,e.deletions=null,e.sibling=null,5===e.tag&&null!==(t=e.stateNode)&&Ye(t),e.stateNode=null,e.return=null,e.dependencies=null,e.memoizedProps=null,e.memoizedState=null,e.pendingProps=null,e.stateNode=null,e.updateQueue=null}var Oo=null,Io=!1;function jo(e,t,n){for(n=n.child;null!==n;)$o(e,t,n),n=n.sibling}function $o(e,t,n){if(ve&&\"function\"==typeof ve.onCommitFiberUnmount)try{ve.onCommitFiberUnmount(be,n)}catch{}switch(n.tag){case 26:No||So(n,t),jo(e,t,n),n.memoizedState?n.memoizedState.count--:n.stateNode&&(n=n.stateNode).parentNode.removeChild(n);break;case 27:No||So(n,t);var r=Oo,i=Io;Pd(n.type)&&(Oo=n.stateNode,Io=!1),jo(e,t,n),jd(n.stateNode),Oo=r,Io=i;break;case 5:No||So(n,t);case 6:if(r=Oo,i=Io,Oo=null,jo(e,t,n),Io=i,null!==(Oo=r))if(Io)try{(9===Oo.nodeType?Oo.body:\"HTML\"===Oo.nodeName?Oo.ownerDocument.body:Oo).removeChild(n.stateNode)}catch(e){Ec(n,t,e)}else try{Oo.removeChild(n.stateNode)}catch(e){Ec(n,t,e)}break;case 18:null!==Oo&&(Io?(Md(9===(e=Oo).nodeType?e.body:\"HTML\"===e.nodeName?e.ownerDocument.body:e,n.stateNode),Vh(e)):Md(Oo,n.stateNode));break;case 4:r=Oo,i=Io,Oo=n.stateNode.containerInfo,Io=!0,jo(e,t,n),Oo=r,Io=i;break;case 0:case 11:case 14:case 15:bo(2,n,t),No||bo(4,n,t),jo(e,t,n);break;case 1:No||(So(n,t),\"function\"==typeof(r=n.stateNode).componentWillUnmount&&ko(n,t,r)),jo(e,t,n);break;case 21:jo(e,t,n);break;case 22:No=(r=No)||null!==n.memoizedState,jo(e,t,n),No=r;break;default:jo(e,t,n)}}function Uo(e,t){if(null===t.memoizedState&&null!==(e=t.alternate)&&null!==(e=e.memoizedState)){e=e.dehydrated;try{Vh(e)}catch(e){Ec(t,t.return,e)}}}function qo(e,t){if(null===t.memoizedState&&null!==(e=t.alternate)&&null!==(e=e.memoizedState)&&null!==(e=e.dehydrated))try{Vh(e)}catch(e){Ec(t,t.return,e)}}function Bo(e,t){var n=function(e){switch(e.tag){case 31:case 13:case 19:var t=e.stateNode;return null===t&&(t=e.stateNode=new Lo),t;case 22:return null===(t=(e=e.stateNode)._retryCache)&&(t=e._retryCache=new Lo),t;default:throw Error(i(435,e.tag))}}(e);t.forEach(function(t){if(!n.has(t)){n.add(t);var r=zc.bind(null,e,t);t.then(r,r)}})}function Ho(e,t){var n=t.deletions;if(null!==n)for(var r=0;r<n.length;r++){var a=n[r],s=e,l=t,o=l;e:for(;null!==o;){switch(o.tag){case 27:if(Pd(o.type)){Oo=o.stateNode,Io=!1;break e}break;case 5:Oo=o.stateNode,Io=!1;break e;case 3:case 4:Oo=o.stateNode.containerInfo,Io=!0;break e}o=o.return}if(null===Oo)throw Error(i(160));$o(s,l,a),Oo=null,Io=!1,null!==(s=a.alternate)&&(s.return=null),a.return=null}if(13886&t.subtreeFlags)for(t=t.child;null!==t;)Wo(t,e),t=t.sibling}var Vo=null;function Wo(e,t){var n=e.alternate,r=e.flags;switch(e.tag){case 0:case 11:case 14:case 15:Ho(t,e),Go(e),4&r&&(bo(3,e,e.return),yo(3,e),bo(5,e,e.return));break;case 1:Ho(t,e),Go(e),512&r&&(No||null===n||So(n,n.return)),64&r&&Ao&&null!==(e=e.updateQueue)&&null!==(r=e.callbacks)&&(n=e.shared.hiddenCallbacks,e.shared.hiddenCallbacks=null===n?r:n.concat(r));break;case 26:var a=Vo;if(Ho(t,e),Go(e),512&r&&(No||null===n||So(n,n.return)),4&r){var s=null!==n?n.memoizedState:null;if(r=e.memoizedState,null===n)if(null===r)if(null===e.stateNode){e:{r=e.type,n=e.memoizedProps,a=a.ownerDocument||a;t:switch(r){case\"title\":(!(s=a.getElementsByTagName(\"title\")[0])||s[Ke]||s[qe]||\"http://www.w3.org/2000/svg\"===s.namespaceURI||s.hasAttribute(\"itemprop\"))&&(s=a.createElement(r),a.head.insertBefore(s,a.querySelector(\"head > title\"))),fd(s,r,n),s[qe]=e,tt(s),r=s;break e;case\"link\":var l=rh(\"link\",\"href\",a).get(r+(n.href||\"\"));if(l)for(var o=0;o<l.length;o++)if((s=l[o]).getAttribute(\"href\")===(null==n.href||\"\"===n.href?null:n.href)&&s.getAttribute(\"rel\")===(null==n.rel?null:n.rel)&&s.getAttribute(\"title\")===(null==n.title?null:n.title)&&s.getAttribute(\"crossorigin\")===(null==n.crossOrigin?null:n.crossOrigin)){l.splice(o,1);break t}fd(s=a.createElement(r),r,n),a.head.appendChild(s);break;case\"meta\":if(l=rh(\"meta\",\"content\",a).get(r+(n.content||\"\")))for(o=0;o<l.length;o++)if((s=l[o]).getAttribute(\"content\")===(null==n.content?null:\"\"+n.content)&&s.getAttribute(\"name\")===(null==n.name?null:n.name)&&s.getAttribute(\"property\")===(null==n.property?null:n.property)&&s.getAttribute(\"http-equiv\")===(null==n.httpEquiv?null:n.httpEquiv)&&s.getAttribute(\"charset\")===(null==n.charSet?null:n.charSet)){l.splice(o,1);break t}fd(s=a.createElement(r),r,n),a.head.appendChild(s);break;default:throw Error(i(468,r))}s[qe]=e,tt(s),r=s}e.stateNode=r}else ih(a,e.type,e.stateNode);else e.stateNode=Zd(a,r,e.memoizedProps);else s!==r?(null===s?null!==n.stateNode&&(n=n.stateNode).parentNode.removeChild(n):s.count--,null===r?ih(a,e.type,e.stateNode):Zd(a,r,e.memoizedProps)):null===r&&null!==e.stateNode&&Eo(e,e.memoizedProps,n.memoizedProps)}break;case 27:Ho(t,e),Go(e),512&r&&(No||null===n||So(n,n.return)),null!==n&&4&r&&Eo(e,e.memoizedProps,n.memoizedProps);break;case 5:if(Ho(t,e),Go(e),512&r&&(No||null===n||So(n,n.return)),32&e.flags){a=e.stateNode;try{Ct(a,\"\")}catch(t){Ec(e,e.return,t)}}4&r&&null!=e.stateNode&&Eo(e,a=e.memoizedProps,null!==n?n.memoizedProps:a),1024&r&&(_o=!0);break;case 6:if(Ho(t,e),Go(e),4&r){if(null===e.stateNode)throw Error(i(162));r=e.memoizedProps,n=e.stateNode;try{n.nodeValue=r}catch(t){Ec(e,e.return,t)}}break;case 3:if(nh=null,a=Vo,Vo=qd(t.containerInfo),Ho(t,e),Vo=a,Go(e),4&r&&null!==n&&n.memoizedState.isDehydrated)try{Vh(t.containerInfo)}catch(t){Ec(e,e.return,t)}_o&&(_o=!1,Qo(e));break;case 4:r=Vo,Vo=qd(e.stateNode.containerInfo),Ho(t,e),Go(e),Vo=r;break;case 12:default:Ho(t,e),Go(e);break;case 31:case 19:Ho(t,e),Go(e),4&r&&null!==(r=e.updateQueue)&&(e.updateQueue=null,Bo(e,r));break;case 13:Ho(t,e),Go(e),8192&e.child.flags&&null!==e.memoizedState!=(null!==n&&null!==n.memoizedState)&&(Lu=ue()),4&r&&null!==(r=e.updateQueue)&&(e.updateQueue=null,Bo(e,r));break;case 22:a=null!==e.memoizedState;var u=null!==n&&null!==n.memoizedState,c=Ao,d=No;if(Ao=c||a,No=d||u,Ho(t,e),No=d,Ao=c,Go(e),8192&r)e:for(t=e.stateNode,t._visibility=a?-2&t._visibility:1|t._visibility,a&&(null===n||u||Ao||No||Yo(e)),n=null,t=e;;){if(5===t.tag||26===t.tag){if(null===n){u=n=t;try{if(s=u.stateNode,a)\"function\"==typeof(l=s.style).setProperty?l.setProperty(\"display\",\"none\",\"important\"):l.display=\"none\";else{o=u.stateNode;var h=u.memoizedProps.style,f=null!=h&&h.hasOwnProperty(\"display\")?h.display:null;o.style.display=null==f||\"boolean\"==typeof f?\"\":(\"\"+f).trim()}}catch(e){Ec(u,u.return,e)}}}else if(6===t.tag){if(null===n){u=t;try{u.stateNode.nodeValue=a?\"\":u.memoizedProps}catch(e){Ec(u,u.return,e)}}}else if(18===t.tag){if(null===n){u=t;try{var p=u.stateNode;a?zd(p,!0):zd(u.stateNode,!1)}catch(e){Ec(u,u.return,e)}}}else if((22!==t.tag&&23!==t.tag||null===t.memoizedState||t===e)&&null!==t.child){t.child.return=t,t=t.child;continue}if(t===e)break e;for(;null===t.sibling;){if(null===t.return||t.return===e)break e;n===t&&(n=null),t=t.return}n===t&&(n=null),t.sibling.return=t.return,t=t.sibling}4&r&&null!==(r=e.updateQueue)&&null!==(n=r.retryQueue)&&(r.retryQueue=null,Bo(e,n));case 30:case 21:}}function Go(e){var t=e.flags;if(2&t){try{for(var n,r=e.return;null!==r;){if(Co(r)){n=r;break}r=r.return}if(null==n)throw Error(i(160));switch(n.tag){case 27:var a=n.stateNode;Mo(e,To(e),a);break;case 5:var s=n.stateNode;32&n.flags&&(Ct(s,\"\"),n.flags&=-33),Mo(e,To(e),s);break;case 3:case 4:var l=n.stateNode.containerInfo;Po(e,To(e),l);break;default:throw Error(i(161))}}catch(t){Ec(e,e.return,t)}e.flags&=-3}4096&t&&(e.flags&=-4097)}function Qo(e){if(1024&e.subtreeFlags)for(e=e.child;null!==e;){var t=e;Qo(t),5===t.tag&&1024&t.flags&&t.stateNode.reset(),e=e.sibling}}function Ko(e,t){if(8772&t.subtreeFlags)for(t=t.child;null!==t;)Fo(e,t.alternate,t),t=t.sibling}function Yo(e){for(e=e.child;null!==e;){var t=e;switch(t.tag){case 0:case 11:case 14:case 15:bo(4,t,t.return),Yo(t);break;case 1:So(t,t.return);var n=t.stateNode;\"function\"==typeof n.componentWillUnmount&&ko(t,t.return,n),Yo(t);break;case 27:jd(t.stateNode);case 26:case 5:So(t,t.return),Yo(t);break;case 22:null===t.memoizedState&&Yo(t);break;default:Yo(t)}e=e.sibling}}function Xo(e,t,n){for(n=n&&!!(8772&t.subtreeFlags),t=t.child;null!==t;){var r=t.alternate,i=e,a=t,s=a.flags;switch(a.tag){case 0:case 11:case 15:Xo(i,a,n),yo(4,a);break;case 1:if(Xo(i,a,n),\"function\"==typeof(i=(r=a).stateNode).componentDidMount)try{i.componentDidMount()}catch(e){Ec(r,r.return,e)}if(null!==(i=(r=a).updateQueue)){var l=r.stateNode;try{var o=i.shared.hiddenCallbacks;if(null!==o)for(i.shared.hiddenCallbacks=null,i=0;i<o.length;i++)Ta(o[i],l)}catch(e){Ec(r,r.return,e)}}n&&64&s&&vo(a),wo(a,a.return);break;case 27:zo(a);case 26:case 5:Xo(i,a,n),n&&null===r&&4&s&&xo(a),wo(a,a.return);break;case 12:Xo(i,a,n);break;case 31:Xo(i,a,n),n&&4&s&&Uo(i,a);break;case 13:Xo(i,a,n),n&&4&s&&qo(i,a);break;case 22:null===a.memoizedState&&Xo(i,a,n),wo(a,a.return);break;case 30:break;default:Xo(i,a,n)}t=t.sibling}}function Zo(e,t){var n=null;null!==e&&null!==e.memoizedState&&null!==e.memoizedState.cachePool&&(n=e.memoizedState.cachePool.pool),e=null,null!==t.memoizedState&&null!==t.memoizedState.cachePool&&(e=t.memoizedState.cachePool.pool),e!==n&&(null!=e&&e.refCount++,null!=n&&Ui(n))}function Jo(e,t){e=null,null!==t.alternate&&(e=t.alternate.memoizedState.cache),(t=t.memoizedState.cache)!==e&&(t.refCount++,null!=e&&Ui(e))}function eu(e,t,n,r){if(10256&t.subtreeFlags)for(t=t.child;null!==t;)tu(e,t,n,r),t=t.sibling}function tu(e,t,n,r){var i=t.flags;switch(t.tag){case 0:case 11:case 15:eu(e,t,n,r),2048&i&&yo(9,t);break;case 1:case 31:case 13:default:eu(e,t,n,r);break;case 3:eu(e,t,n,r),2048&i&&(e=null,null!==t.alternate&&(e=t.alternate.memoizedState.cache),(t=t.memoizedState.cache)!==e&&(t.refCount++,null!=e&&Ui(e)));break;case 12:if(2048&i){eu(e,t,n,r),e=t.stateNode;try{var a=t.memoizedProps,s=a.id,l=a.onPostCommit;\"function\"==typeof l&&l(s,null===t.alternate?\"mount\":\"update\",e.passiveEffectDuration,-0)}catch(e){Ec(t,t.return,e)}}else eu(e,t,n,r);break;case 23:break;case 22:a=t.stateNode,s=t.alternate,null!==t.memoizedState?2&a._visibility?eu(e,t,n,r):ru(e,t):2&a._visibility?eu(e,t,n,r):(a._visibility|=2,nu(e,t,n,r,!!(10256&t.subtreeFlags)||!1)),2048&i&&Zo(s,t);break;case 24:eu(e,t,n,r),2048&i&&Jo(t.alternate,t)}}function nu(e,t,n,r,i){for(i=i&&(!!(10256&t.subtreeFlags)||!1),t=t.child;null!==t;){var a=e,s=t,l=n,o=r,u=s.flags;switch(s.tag){case 0:case 11:case 15:nu(a,s,l,o,i),yo(8,s);break;case 23:break;case 22:var c=s.stateNode;null!==s.memoizedState?2&c._visibility?nu(a,s,l,o,i):ru(a,s):(c._visibility|=2,nu(a,s,l,o,i)),i&&2048&u&&Zo(s.alternate,s);break;case 24:nu(a,s,l,o,i),i&&2048&u&&Jo(s.alternate,s);break;default:nu(a,s,l,o,i)}t=t.sibling}}function ru(e,t){if(10256&t.subtreeFlags)for(t=t.child;null!==t;){var n=e,r=t,i=r.flags;switch(r.tag){case 22:ru(n,r),2048&i&&Zo(r.alternate,r);break;case 24:ru(n,r),2048&i&&Jo(r.alternate,r);break;default:ru(n,r)}t=t.sibling}}var iu=8192;function au(e,t,n){if(e.subtreeFlags&iu)for(e=e.child;null!==e;)su(e,t,n),e=e.sibling}function su(e,t,n){switch(e.tag){case 26:au(e,t,n),e.flags&iu&&null!==e.memoizedState&&function(e,t,n,r){if(!(\"stylesheet\"!==n.type||\"string\"==typeof r.media&&!1===matchMedia(r.media).matches||4&n.state.loading)){if(null===n.instance){var i=Gd(r.href),a=t.querySelector(Qd(i));if(a)return null!==(t=a._p)&&\"object\"==typeof t&&\"function\"==typeof t.then&&(e.count++,e=lh.bind(e),t.then(e,e)),n.state.loading|=4,n.instance=a,void tt(a);a=t.ownerDocument||t,r=Kd(r),(i=$d.get(i))&&eh(r,i),tt(a=a.createElement(\"link\"));var s=a;s._p=new Promise(function(e,t){s.onload=e,s.onerror=t}),fd(a,\"link\",r),n.instance=a}null===e.stylesheets&&(e.stylesheets=new Map),e.stylesheets.set(n,t),(t=n.state.preload)&&!(3&n.state.loading)&&(e.count++,n=lh.bind(e),t.addEventListener(\"load\",n),t.addEventListener(\"error\",n))}}(n,Vo,e.memoizedState,e.memoizedProps);break;case 5:default:au(e,t,n);break;case 3:case 4:var r=Vo;Vo=qd(e.stateNode.containerInfo),au(e,t,n),Vo=r;break;case 22:null===e.memoizedState&&(null!==(r=e.alternate)&&null!==r.memoizedState?(r=iu,iu=16777216,au(e,t,n),iu=r):au(e,t,n))}}function lu(e){var t=e.alternate;if(null!==t&&null!==(e=t.child)){t.child=null;do{t=e.sibling,e.sibling=null,e=t}while(null!==e)}}function ou(e){var t=e.deletions;if(16&e.flags){if(null!==t)for(var n=0;n<t.length;n++){var r=t[n];Ro=r,du(r,e)}lu(e)}if(10256&e.subtreeFlags)for(e=e.child;null!==e;)uu(e),e=e.sibling}function uu(e){switch(e.tag){case 0:case 11:case 15:ou(e),2048&e.flags&&bo(9,e,e.return);break;case 3:case 12:default:ou(e);break;case 22:var t=e.stateNode;null!==e.memoizedState&&2&t._visibility&&(null===e.return||13!==e.return.tag)?(t._visibility&=-3,cu(e)):ou(e)}}function cu(e){var t=e.deletions;if(16&e.flags){if(null!==t)for(var n=0;n<t.length;n++){var r=t[n];Ro=r,du(r,e)}lu(e)}for(e=e.child;null!==e;){switch((t=e).tag){case 0:case 11:case 15:bo(8,t,t.return),cu(t);break;case 22:2&(n=t.stateNode)._visibility&&(n._visibility&=-3,cu(t));break;default:cu(t)}e=e.sibling}}function du(e,t){for(;null!==Ro;){var n=Ro;switch(n.tag){case 0:case 11:case 15:bo(8,n,t);break;case 23:case 22:if(null!==n.memoizedState&&null!==n.memoizedState.cachePool){var r=n.memoizedState.cachePool.pool;null!=r&&r.refCount++}break;case 24:Ui(n.memoizedState.cache)}if(null!==(r=n.child))r.return=n,Ro=r;else e:for(n=e;null!==Ro;){var i=(r=Ro).sibling,a=r.return;if(Do(r),r===n){Ro=null;break e}if(null!==i){i.return=a,Ro=i;break e}Ro=a}}}var hu={getCacheForType:function(e){var t=Li(ji),n=t.data.get(e);return void 0===n&&(n=e(),t.data.set(e,n)),n},cacheSignal:function(){return Li(ji).controller.signal}},fu=\"function\"==typeof WeakMap?WeakMap:Map,pu=0,mu=null,gu=null,yu=0,bu=0,vu=null,ku=!1,wu=!1,Su=!1,xu=0,Eu=0,Cu=0,Tu=0,Pu=0,Mu=0,zu=0,Au=null,Nu=null,_u=!1,Lu=0,Ru=0,Fu=1/0,Du=null,Ou=null,Iu=0,ju=null,$u=null,Uu=0,qu=0,Bu=null,Hu=null,Vu=0,Wu=null;function Gu(){return 2&pu&&0!==yu?yu&-yu:null!==F.T?Vc():je()}function Qu(){if(0===Mu)if(536870912&yu&&!hi)Mu=536870912;else{var e=Ce;!(3932160&(Ce<<=1))&&(Ce=262144),Mu=e}return null!==(e=La.current)&&(e.flags|=32),Mu}function Ku(e,t,n){(e===mu&&(2===bu||9===bu)||null!==e.cancelPendingCommit)&&(nc(e,0),Ju(e,yu,Mu,!1)),Le(e,n),(!(2&pu)||e!==mu)&&(e===mu&&(!(2&pu)&&(Tu|=n),4===Eu&&Ju(e,yu,Mu,!1)),Ic(e))}function Yu(e,t,n){if(6&pu)throw Error(i(327));for(var r=!n&&!(127&t)&&0===(t&e.expiredLanes)||ze(e,t),a=r?function(e,t){var n=pu;pu|=2;var r=ac(),a=sc();mu!==e||yu!==t?(Du=null,Fu=ue()+500,nc(e,t)):wu=ze(e,t);e:for(;;)try{if(0!==bu&&null!==gu){t=gu;var s=vu;t:switch(bu){case 1:bu=0,vu=null,fc(e,t,s,1);break;case 2:case 9:if(na(s)){bu=0,vu=null,hc(t);break}t=function(){2!==bu&&9!==bu||mu!==e||(bu=7),Ic(e)},s.then(t,t);break e;case 3:bu=7;break e;case 4:bu=5;break e;case 7:na(s)?(bu=0,vu=null,hc(t)):(bu=0,vu=null,fc(e,t,s,7));break;case 5:var l=null;switch(gu.tag){case 26:l=gu.memoizedState;case 5:case 27:var o=gu;if(l?ah(l):o.stateNode.complete){bu=0,vu=null;var u=o.sibling;if(null!==u)gu=u;else{var c=o.return;null!==c?(gu=c,pc(c)):gu=null}break t}}bu=0,vu=null,fc(e,t,s,5);break;case 6:bu=0,vu=null,fc(e,t,s,6);break;case 8:tc(),Eu=6;break e;default:throw Error(i(462))}}cc();break}catch(t){rc(e,t)}return Ci=Ei=null,F.H=r,F.A=a,pu=n,null!==gu?0:(mu=null,yu=0,Nr(),Eu)}(e,t):oc(e,t,!0),s=r;;){if(0===a){wu&&!r&&Ju(e,t,0,!1);break}if(n=e.current.alternate,!s||Zu(n)){if(2===a){if(s=t,e.errorRecoveryDisabledLanes&s)var l=0;else l=0!=(l=-536870913&e.pendingLanes)?l:536870912&l?536870912:0;if(0!==l){t=l;e:{var o=e;a=Au;var u=o.current.memoizedState.isDehydrated;if(u&&(nc(o,l).flags|=256),2!==(l=oc(o,l,!1))){if(Su&&!u){o.errorRecoveryDisabledLanes|=s,Tu|=s,a=4;break e}s=Nu,Nu=a,null!==s&&(null===Nu?Nu=s:Nu.push.apply(Nu,s))}a=l}if(s=!1,2!==a)continue}}if(1===a){nc(e,0),Ju(e,t,0,!0);break}e:{switch(r=e,s=a){case 0:case 1:throw Error(i(345));case 4:if((4194048&t)!==t)break;case 6:Ju(r,t,Mu,!ku);break e;case 2:Nu=null;break;case 3:case 5:break;default:throw Error(i(329))}if((62914560&t)===t&&10<(a=Lu+300-ue())){if(Ju(r,t,Mu,!ku),0!==Me(r,0,!0))break e;Uu=t,r.timeoutHandle=Sd(Xu.bind(null,r,n,Nu,Du,_u,t,Mu,Tu,zu,ku,s,\"Throttled\",-0,0),a)}else Xu(r,n,Nu,Du,_u,t,Mu,Tu,zu,ku,s,null,-0,0)}break}a=oc(e,t,!1),s=!1}Ic(e)}function Xu(e,t,n,r,i,a,s,l,o,u,c,d,h,f){if(e.timeoutHandle=-1,8192&(d=t.subtreeFlags)||!(16785408&~d)){su(t,a,d={stylesheets:null,count:0,imgCount:0,imgBytes:0,suspenseyImages:[],waitingForImages:!0,waitingForViewTransition:!1,unsuspend:Lt});var p=(62914560&a)===a?Lu-ue():(4194048&a)===a?Ru-ue():0;if(p=function(e,t){return e.stylesheets&&0===e.count&&uh(e,e.stylesheets),0<e.count||0<e.imgCount?function(n){var r=setTimeout(function(){if(e.stylesheets&&uh(e,e.stylesheets),e.unsuspend){var t=e.unsuspend;e.unsuspend=null,t()}},6e4+t);0<e.imgBytes&&0===sh&&(sh=62500*function(){if(\"function\"==typeof performance.getEntriesByType){for(var e=0,t=0,n=performance.getEntriesByType(\"resource\"),r=0;r<n.length;r++){var i=n[r],a=i.transferSize,s=i.initiatorType,l=i.duration;if(a&&l&&pd(s)){for(s=0,l=i.responseEnd,r+=1;r<n.length;r++){var o=n[r],u=o.startTime;if(u>l)break;var c=o.transferSize,d=o.initiatorType;c&&pd(d)&&(s+=c*((o=o.responseEnd)<l?1:(l-u)/(o-u)))}if(--r,t+=8*(a+s)/(i.duration/1e3),10<++e)break}}if(0<e)return t/e/1e6}return navigator.connection&&\"number\"==typeof(e=navigator.connection.downlink)?e:5}());var i=setTimeout(function(){if(e.waitingForImages=!1,0===e.count&&(e.stylesheets&&uh(e,e.stylesheets),e.unsuspend)){var t=e.unsuspend;e.unsuspend=null,t()}},(e.imgBytes>sh?50:800)+t);return e.unsuspend=n,function(){e.unsuspend=null,clearTimeout(r),clearTimeout(i)}}:null}(d,p),null!==p)return Uu=a,e.cancelPendingCommit=p(gc.bind(null,e,t,a,n,r,i,s,l,o,c,d,null,h,f)),void Ju(e,a,s,!u)}gc(e,t,a,n,r,i,s,l,o)}function Zu(e){for(var t=e;;){var n=t.tag;if((0===n||11===n||15===n)&&16384&t.flags&&null!==(n=t.updateQueue)&&null!==(n=n.stores))for(var r=0;r<n.length;r++){var i=n[r],a=i.getSnapshot;i=i.value;try{if(!Jn(a(),i))return!1}catch{return!1}}if(n=t.child,16384&t.subtreeFlags&&null!==n)n.return=t,t=n;else{if(t===e)break;for(;null===t.sibling;){if(null===t.return||t.return===e)return!0;t=t.return}t.sibling.return=t.return,t=t.sibling}}return!0}function Ju(e,t,n,r){t&=~Pu,t&=~Tu,e.suspendedLanes|=t,e.pingedLanes&=~t,r&&(e.warmLanes|=t),r=e.expirationTimes;for(var i=t;0<i;){var a=31-we(i),s=1<<a;r[a]=-1,i&=~s}0!==n&&Re(e,n,t)}function ec(){return!!(6&pu)||(jc(0,!1),!1)}function tc(){if(null!==gu){if(0===bu)var e=gu.return;else Ci=Ei=null,ls(e=gu),oa=null,ua=0,e=gu;for(;null!==e;)go(e.alternate,e),e=e.return;gu=null}}function nc(e,t){var n=e.timeoutHandle;-1!==n&&(e.timeoutHandle=-1,xd(n)),null!==(n=e.cancelPendingCommit)&&(e.cancelPendingCommit=null,n()),Uu=0,tc(),mu=e,gu=n=Ur(e.current,null),yu=t,bu=0,vu=null,ku=!1,wu=ze(e,t),Su=!1,zu=Mu=Pu=Tu=Cu=Eu=0,Nu=Au=null,_u=!1,8&t&&(t|=32&t);var r=e.entangledLanes;if(0!==r)for(e=e.entanglements,r&=t;0<r;){var i=31-we(r),a=1<<i;t|=e[i],r&=~a}return xu=t,Nr(),n}function rc(e,t){Ba=null,F.H=ml,t===Zi||t===ea?(t=sa(),bu=3):t===Ji?(t=sa(),bu=4):bu=t===_l?8:null!==t&&\"object\"==typeof t&&\"function\"==typeof t.then?6:1,vu=t,null===gu&&(Eu=1,Pl(e,Kr(t,e.current)))}function ic(){var e=La.current;return null===e||((4194048&yu)===yu?null===Ra:!!((62914560&yu)===yu||536870912&yu)&&e===Ra)}function ac(){var e=F.H;return F.H=ml,null===e?ml:e}function sc(){var e=F.A;return F.A=hu,e}function lc(){Eu=4,ku||(4194048&yu)!==yu&&null!==La.current||(wu=!0),!(134217727&Cu)&&!(134217727&Tu)||null===mu||Ju(mu,yu,Mu,!1)}function oc(e,t,n){var r=pu;pu|=2;var i=ac(),a=sc();(mu!==e||yu!==t)&&(Du=null,nc(e,t)),t=!1;var s=Eu;e:for(;;)try{if(0!==bu&&null!==gu){var l=gu,o=vu;switch(bu){case 8:tc(),s=6;break e;case 3:case 2:case 9:case 6:null===La.current&&(t=!0);var u=bu;if(bu=0,vu=null,fc(e,l,o,u),n&&wu){s=0;break e}break;default:u=bu,bu=0,vu=null,fc(e,l,o,u)}}uc(),s=Eu;break}catch(t){rc(e,t)}return t&&e.shellSuspendCounter++,Ci=Ei=null,pu=r,F.H=i,F.A=a,null===gu&&(mu=null,yu=0,Nr()),s}function uc(){for(;null!==gu;)dc(gu)}function cc(){for(;null!==gu&&!le();)dc(gu)}function dc(e){var t=so(e.alternate,e,xu);e.memoizedProps=e.pendingProps,null===t?pc(e):gu=t}function hc(e){var t=e,n=t.alternate;switch(t.tag){case 15:case 0:t=Vl(n,t,t.pendingProps,t.type,void 0,yu);break;case 11:t=Vl(n,t,t.pendingProps,t.type.render,t.ref,yu);break;case 5:ls(t);default:go(n,t),t=so(n,t=gu=qr(t,xu),xu)}e.memoizedProps=e.pendingProps,null===t?pc(e):gu=t}function fc(e,t,n,r){Ci=Ei=null,ls(t),oa=null,ua=0;var a=t.return;try{if(function(e,t,n,r,a){if(n.flags|=32768,null!==r&&\"object\"==typeof r&&\"function\"==typeof r.then){if(null!==(t=n.alternate)&&Ai(t,n,a,!0),null!==(n=La.current)){switch(n.tag){case 31:case 13:return null===Ra?lc():null===n.alternate&&0===Eu&&(Eu=3),n.flags&=-257,n.flags|=65536,n.lanes=a,r===ta?n.flags|=16384:(null===(t=n.updateQueue)?n.updateQueue=new Set([r]):t.add(r),Cc(e,r,a)),!1;case 22:return n.flags|=65536,r===ta?n.flags|=16384:(null===(t=n.updateQueue)?(t={transitions:null,markerInstances:null,retryQueue:new Set([r])},n.updateQueue=t):null===(n=t.retryQueue)?t.retryQueue=new Set([r]):n.add(r),Cc(e,r,a)),!1}throw Error(i(435,n.tag))}return Cc(e,r,a),lc(),!1}if(hi)return null!==(t=La.current)?(!(65536&t.flags)&&(t.flags|=256),t.flags|=65536,t.lanes=a,r!==mi&&Si(Kr(e=Error(i(422),{cause:r}),n))):(r!==mi&&Si(Kr(t=Error(i(423),{cause:r}),n)),(e=e.current.alternate).flags|=65536,a&=-a,e.lanes|=a,r=Kr(r,n),Sa(e,a=zl(e.stateNode,r,a)),4!==Eu&&(Eu=2)),!1;var s=Error(i(520),{cause:r});if(s=Kr(s,n),null===Au?Au=[s]:Au.push(s),4!==Eu&&(Eu=2),null===t)return!0;r=Kr(r,n),n=t;do{switch(n.tag){case 3:return n.flags|=65536,e=a&-a,n.lanes|=e,Sa(n,e=zl(n.stateNode,r,e)),!1;case 1:if(t=n.type,s=n.stateNode,!(128&n.flags||\"function\"!=typeof t.getDerivedStateFromError&&(null===s||\"function\"!=typeof s.componentDidCatch||null!==Ou&&Ou.has(s))))return n.flags|=65536,a&=-a,n.lanes|=a,Nl(a=Al(a),e,n,r),Sa(n,a),!1}n=n.return}while(null!==n);return!1}(e,a,t,n,yu))return Eu=1,Pl(e,Kr(n,e.current)),void(gu=null)}catch(t){if(null!==a)throw gu=a,t;return Eu=1,Pl(e,Kr(n,e.current)),void(gu=null)}32768&t.flags?(hi||1===r?e=!0:wu||536870912&yu?e=!1:(ku=e=!0,(2===r||9===r||3===r||6===r)&&null!==(r=La.current)&&13===r.tag&&(r.flags|=16384)),mc(t,e)):pc(t)}function pc(e){var t=e;do{if(32768&t.flags)return void mc(t,ku);e=t.return;var n=po(t.alternate,t,xu);if(null!==n)return void(gu=n);if(null!==(t=t.sibling))return void(gu=t);gu=t=e}while(null!==t);0===Eu&&(Eu=5)}function mc(e,t){do{var n=mo(e.alternate,e);if(null!==n)return n.flags&=32767,void(gu=n);if(null!==(n=e.return)&&(n.flags|=32768,n.subtreeFlags=0,n.deletions=null),!t&&null!==(e=e.sibling))return void(gu=e);gu=e=n}while(null!==e);Eu=6,gu=null}function gc(e,t,n,r,a,s,l,o,u){e.cancelPendingCommit=null;do{wc()}while(0!==Iu);if(6&pu)throw Error(i(327));if(null!==t){if(t===e.current)throw Error(i(177));if(s=t.lanes|t.childLanes,function(e,t,n,r,i,a){var s=e.pendingLanes;e.pendingLanes=n,e.suspendedLanes=0,e.pingedLanes=0,e.warmLanes=0,e.expiredLanes&=n,e.entangledLanes&=n,e.errorRecoveryDisabledLanes&=n,e.shellSuspendCounter=0;var l=e.entanglements,o=e.expirationTimes,u=e.hiddenUpdates;for(n=s&~n;0<n;){var c=31-we(n),d=1<<c;l[c]=0,o[c]=-1;var h=u[c];if(null!==h)for(u[c]=null,c=0;c<h.length;c++){var f=h[c];null!==f&&(f.lane&=-536870913)}n&=~d}0!==r&&Re(e,r,0),0!==a&&0===i&&0!==e.tag&&(e.suspendedLanes|=a&~(s&~t))}(e,n,s|=Ar,l,o,u),e===mu&&(gu=mu=null,yu=0),$u=t,ju=e,Uu=n,qu=s,Bu=a,Hu=r,10256&t.subtreeFlags||10256&t.flags?(e.callbackNode=null,e.callbackPriority=0,function(e){ae(e,function(){return Sc(),null})}(fe)):(e.callbackNode=null,e.callbackPriority=0),r=!!(13878&t.flags),13878&t.subtreeFlags||r){r=F.T,F.T=null,a=D.p,D.p=2,l=pu,pu|=4;try{!function(e,t){if(e=e.containerInfo,md=kh,ar(e=ir(e))){if(\"selectionStart\"in e)var n={start:e.selectionStart,end:e.selectionEnd};else e:{var r=(n=(n=e.ownerDocument)&&n.defaultView||window).getSelection&&n.getSelection();if(r&&0!==r.rangeCount){n=r.anchorNode;var a=r.anchorOffset,s=r.focusNode;r=r.focusOffset;try{n.nodeType,s.nodeType}catch{n=null;break e}var l=0,o=-1,u=-1,c=0,d=0,h=e,f=null;t:for(;;){for(var p;h!==n||0!==a&&3!==h.nodeType||(o=l+a),h!==s||0!==r&&3!==h.nodeType||(u=l+r),3===h.nodeType&&(l+=h.nodeValue.length),null!==(p=h.firstChild);)f=h,h=p;for(;;){if(h===e)break t;if(f===n&&++c===a&&(o=l),f===s&&++d===r&&(u=l),null!==(p=h.nextSibling))break;f=(h=f).parentNode}h=p}n=-1===o||-1===u?null:{start:o,end:u}}else n=null}n=n||{start:0,end:0}}else n=null;for(gd={focusedElem:e,selectionRange:n},kh=!1,Ro=t;null!==Ro;)if(e=(t=Ro).child,1028&t.subtreeFlags&&null!==e)e.return=t,Ro=e;else for(;null!==Ro;){switch(s=(t=Ro).alternate,e=t.flags,t.tag){case 0:if(4&e&&null!==(e=null!==(e=t.updateQueue)?e.events:null))for(n=0;n<e.length;n++)(a=e[n]).ref.impl=a.nextImpl;break;case 11:case 15:case 5:case 26:case 27:case 6:case 4:case 17:break;case 1:if(1024&e&&null!==s){e=void 0,n=t,a=s.memoizedProps,s=s.memoizedState,r=n.stateNode;try{var m=xl(n.type,a);e=r.getSnapshotBeforeUpdate(m,s),r.__reactInternalSnapshotBeforeUpdate=e}catch(e){Ec(n,n.return,e)}}break;case 3:if(1024&e)if(9===(n=(e=t.stateNode.containerInfo).nodeType))Ad(e);else if(1===n)switch(e.nodeName){case\"HEAD\":case\"HTML\":case\"BODY\":Ad(e);break;default:e.textContent=\"\"}break;default:if(1024&e)throw Error(i(163))}if(null!==(e=t.sibling)){e.return=t.return,Ro=e;break}Ro=t.return}}(e,t)}finally{pu=l,D.p=a,F.T=r}}Iu=1,yc(),bc(),vc()}}function yc(){if(1===Iu){Iu=0;var e=ju,t=$u,n=!!(13878&t.flags);if(13878&t.subtreeFlags||n){n=F.T,F.T=null;var r=D.p;D.p=2;var i=pu;pu|=4;try{Wo(t,e);var a=gd,s=ir(e.containerInfo),l=a.focusedElem,o=a.selectionRange;if(s!==l&&l&&l.ownerDocument&&rr(l.ownerDocument.documentElement,l)){if(null!==o&&ar(l)){var u=o.start,c=o.end;if(void 0===c&&(c=u),\"selectionStart\"in l)l.selectionStart=u,l.selectionEnd=Math.min(c,l.value.length);else{var d=l.ownerDocument||document,h=d&&d.defaultView||window;if(h.getSelection){var f=h.getSelection(),p=l.textContent.length,m=Math.min(o.start,p),g=void 0===o.end?m:Math.min(o.end,p);!f.extend&&m>g&&(s=g,g=m,m=s);var y=nr(l,m),b=nr(l,g);if(y&&b&&(1!==f.rangeCount||f.anchorNode!==y.node||f.anchorOffset!==y.offset||f.focusNode!==b.node||f.focusOffset!==b.offset)){var v=d.createRange();v.setStart(y.node,y.offset),f.removeAllRanges(),m>g?(f.addRange(v),f.extend(b.node,b.offset)):(v.setEnd(b.node,b.offset),f.addRange(v))}}}}for(d=[],f=l;f=f.parentNode;)1===f.nodeType&&d.push({element:f,left:f.scrollLeft,top:f.scrollTop});for(\"function\"==typeof l.focus&&l.focus(),l=0;l<d.length;l++){var k=d[l];k.element.scrollLeft=k.left,k.element.scrollTop=k.top}}kh=!!md,gd=md=null}finally{pu=i,D.p=r,F.T=n}}e.current=t,Iu=2}}function bc(){if(2===Iu){Iu=0;var e=ju,t=$u,n=!!(8772&t.flags);if(8772&t.subtreeFlags||n){n=F.T,F.T=null;var r=D.p;D.p=2;var i=pu;pu|=4;try{Fo(e,t.alternate,t)}finally{pu=i,D.p=r,F.T=n}}Iu=3}}function vc(){if(4===Iu||3===Iu){Iu=0,oe();var e=ju,t=$u,n=Uu,r=Hu;10256&t.subtreeFlags||10256&t.flags?Iu=5:(Iu=0,$u=ju=null,kc(e,e.pendingLanes));var i=e.pendingLanes;if(0===i&&(Ou=null),Ie(n),t=t.stateNode,ve&&\"function\"==typeof ve.onCommitFiberRoot)try{ve.onCommitFiberRoot(be,t,void 0,!(128&~t.current.flags))}catch{}if(null!==r){t=F.T,i=D.p,D.p=2,F.T=null;try{for(var a=e.onRecoverableError,s=0;s<r.length;s++){var l=r[s];a(l.value,{componentStack:l.stack})}}finally{F.T=t,D.p=i}}!!(3&Uu)&&wc(),Ic(e),i=e.pendingLanes,261930&n&&42&i?e===Wu?Vu++:(Vu=0,Wu=e):Vu=0,jc(0,!1)}}function kc(e,t){0===(e.pooledCacheLanes&=t)&&null!=(t=e.pooledCache)&&(e.pooledCache=null,Ui(t))}function wc(){return yc(),bc(),vc(),Sc()}function Sc(){if(5!==Iu)return!1;var e=ju,t=qu;qu=0;var n=Ie(Uu),r=F.T,a=D.p;try{D.p=32>n?32:n,F.T=null,n=Bu,Bu=null;var s=ju,l=Uu;if(Iu=0,$u=ju=null,Uu=0,6&pu)throw Error(i(331));var o=pu;if(pu|=4,uu(s.current),tu(s,s.current,l,n),pu=o,jc(0,!1),ve&&\"function\"==typeof ve.onPostCommitFiberRoot)try{ve.onPostCommitFiberRoot(be,s)}catch{}return!0}finally{D.p=a,F.T=r,kc(e,t)}}function xc(e,t,n){t=Kr(n,t),null!==(e=ka(e,t=zl(e.stateNode,t,2),2))&&(Le(e,2),Ic(e))}function Ec(e,t,n){if(3===e.tag)xc(e,e,n);else for(;null!==t;){if(3===t.tag){xc(t,e,n);break}if(1===t.tag){var r=t.stateNode;if(\"function\"==typeof t.type.getDerivedStateFromError||\"function\"==typeof r.componentDidCatch&&(null===Ou||!Ou.has(r))){e=Kr(n,e),null!==(r=ka(t,n=Al(2),2))&&(Nl(n,r,t,e),Le(r,2),Ic(r));break}}t=t.return}}function Cc(e,t,n){var r=e.pingCache;if(null===r){r=e.pingCache=new fu;var i=new Set;r.set(t,i)}else void 0===(i=r.get(t))&&(i=new Set,r.set(t,i));i.has(n)||(Su=!0,i.add(n),e=Tc.bind(null,e,t,n),t.then(e,e))}function Tc(e,t,n){var r=e.pingCache;null!==r&&r.delete(t),e.pingedLanes|=e.suspendedLanes&n,e.warmLanes&=~n,mu===e&&(yu&n)===n&&(4===Eu||3===Eu&&(62914560&yu)===yu&&300>ue()-Lu?!(2&pu)&&nc(e,0):Pu|=n,zu===yu&&(zu=0)),Ic(e)}function Pc(e,t){0===t&&(t=Ne()),null!==(e=Rr(e,t))&&(Le(e,t),Ic(e))}function Mc(e){var t=e.memoizedState,n=0;null!==t&&(n=t.retryLane),Pc(e,n)}function zc(e,t){var n=0;switch(e.tag){case 31:case 13:var r=e.stateNode,a=e.memoizedState;null!==a&&(n=a.retryLane);break;case 19:r=e.stateNode;break;case 22:r=e.stateNode._retryCache;break;default:throw Error(i(314))}null!==r&&r.delete(t),Pc(e,n)}var Ac,Nc,_c=null,Lc=null,Rc=!1,Fc=!1,Dc=!1,Oc=0;function Ic(e){e!==Lc&&null===e.next&&(null===Lc?_c=Lc=e:Lc=Lc.next=e),Fc=!0,Rc||(Rc=!0,Cd(function(){6&pu?ae(de,$c):Uc()}))}function jc(e,t){if(!Dc&&Fc){Dc=!0;do{for(var n=!1,r=_c;null!==r;){if(!t)if(0!==e){var i=r.pendingLanes;if(0===i)var a=0;else{var s=r.suspendedLanes,l=r.pingedLanes;a=(1<<31-we(42|e)+1)-1,a=201326741&(a&=i&~(s&~l))?201326741&a|1:a?2|a:0}0!==a&&(n=!0,Hc(r,a))}else a=yu,!(3&(a=Me(r,r===mu?a:0,null!==r.cancelPendingCommit||-1!==r.timeoutHandle)))||ze(r,a)||(n=!0,Hc(r,a));r=r.next}}while(n);Dc=!1}}function $c(){Uc()}function Uc(){Fc=Rc=!1;var e=0;0!==Oc&&function(){var e=window.event;return e&&\"popstate\"===e.type?e!==wd&&(wd=e,!0):(wd=null,!1)}()&&(e=Oc);for(var t=ue(),n=null,r=_c;null!==r;){var i=r.next,a=qc(r,t);0===a?(r.next=null,null===n?_c=i:n.next=i,null===i&&(Lc=n)):(n=r,(0!==e||!!(3&a))&&(Fc=!0)),r=i}0!==Iu&&5!==Iu||jc(e,!1),0!==Oc&&(Oc=0)}function qc(e,t){for(var n=e.suspendedLanes,r=e.pingedLanes,i=e.expirationTimes,a=-62914561&e.pendingLanes;0<a;){var s=31-we(a),l=1<<s,o=i[s];-1===o?(0===(l&n)||0!==(l&r))&&(i[s]=Ae(l,t)):o<=t&&(e.expiredLanes|=l),a&=~l}if(n=yu,n=Me(e,e===(t=mu)?n:0,null!==e.cancelPendingCommit||-1!==e.timeoutHandle),r=e.callbackNode,0===n||e===t&&(2===bu||9===bu)||null!==e.cancelPendingCommit)return null!==r&&null!==r&&se(r),e.callbackNode=null,e.callbackPriority=0;if(!(3&n)||ze(e,n)){if((t=n&-n)===e.callbackPriority)return t;switch(null!==r&&se(r),Ie(n)){case 2:case 8:n=he;break;case 32:default:n=fe;break;case 268435456:n=me}return r=Bc.bind(null,e),n=ae(n,r),e.callbackPriority=t,e.callbackNode=n,t}return null!==r&&null!==r&&se(r),e.callbackPriority=2,e.callbackNode=null,2}function Bc(e,t){if(0!==Iu&&5!==Iu)return e.callbackNode=null,e.callbackPriority=0,null;var n=e.callbackNode;if(wc()&&e.callbackNode!==n)return null;var r=yu;return 0===(r=Me(e,e===mu?r:0,null!==e.cancelPendingCommit||-1!==e.timeoutHandle))?null:(Yu(e,r,t),qc(e,ue()),null!=e.callbackNode&&e.callbackNode===n?Bc.bind(null,e):null)}function Hc(e,t){if(wc())return null;Yu(e,t,!0)}function Vc(){if(0===Oc){var e=Hi;0===e&&(e=Ee,!(261888&(Ee<<=1))&&(Ee=256)),Oc=e}return Oc}function Wc(e){return null==e||\"symbol\"==typeof e||\"boolean\"==typeof e?null:\"function\"==typeof e?e:_t(\"\"+e)}function Gc(e,t){var n=t.ownerDocument.createElement(\"input\");return n.name=t.name,n.value=t.value,e.id&&n.setAttribute(\"form\",e.id),t.parentNode.insertBefore(n,t),e=new FormData(e),n.parentNode.removeChild(n),e}for(Nc=0;Nc<Cr.length;Nc++)Tr((Ac=Cr[Nc]).toLowerCase(),\"on\"+(Ac[0].toUpperCase()+Ac.slice(1)));Tr(yr,\"onAnimationEnd\"),Tr(br,\"onAnimationIteration\"),Tr(vr,\"onAnimationStart\"),Tr(\"dblclick\",\"onDoubleClick\"),Tr(\"focusin\",\"onFocus\"),Tr(\"focusout\",\"onBlur\"),Tr(kr,\"onTransitionRun\"),Tr(wr,\"onTransitionStart\"),Tr(Sr,\"onTransitionCancel\"),Tr(xr,\"onTransitionEnd\"),at(\"onMouseEnter\",[\"mouseout\",\"mouseover\"]),at(\"onMouseLeave\",[\"mouseout\",\"mouseover\"]),at(\"onPointerEnter\",[\"pointerout\",\"pointerover\"]),at(\"onPointerLeave\",[\"pointerout\",\"pointerover\"]),it(\"onChange\",\"change click focusin focusout input keydown keyup selectionchange\".split(\" \")),it(\"onSelect\",\"focusout contextmenu dragend focusin keydown keyup mousedown mouseup selectionchange\".split(\" \")),it(\"onBeforeInput\",[\"compositionend\",\"keypress\",\"textInput\",\"paste\"]),it(\"onCompositionEnd\",\"compositionend focusout keydown keypress keyup mousedown\".split(\" \")),it(\"onCompositionStart\",\"compositionstart focusout keydown keypress keyup mousedown\".split(\" \")),it(\"onCompositionUpdate\",\"compositionupdate focusout keydown keypress keyup mousedown\".split(\" \"));var Qc=\"abort canplay canplaythrough durationchange emptied encrypted ended error loadeddata loadedmetadata loadstart pause play playing progress ratechange resize seeked seeking stalled suspend timeupdate volumechange waiting\".split(\" \"),Kc=new Set(\"beforetoggle cancel close invalid load scroll scrollend toggle\".split(\" \").concat(Qc));function Yc(e,t){t=!!(4&t);for(var n=0;n<e.length;n++){var r=e[n],i=r.event;r=r.listeners;e:{var a=void 0;if(t)for(var s=r.length-1;0<=s;s--){var l=r[s],o=l.instance,u=l.currentTarget;if(l=l.listener,o!==a&&i.isPropagationStopped())break e;a=l,i.currentTarget=u;try{a(i)}catch(e){Pr(e)}i.currentTarget=null,a=o}else for(s=0;s<r.length;s++){if(o=(l=r[s]).instance,u=l.currentTarget,l=l.listener,o!==a&&i.isPropagationStopped())break e;a=l,i.currentTarget=u;try{a(i)}catch(e){Pr(e)}i.currentTarget=null,a=o}}}}function Xc(e,t){var n=t[Ve];void 0===n&&(n=t[Ve]=new Set);var r=e+\"__bubble\";n.has(r)||(td(t,e,2,!1),n.add(r))}function Zc(e,t,n){var r=0;t&&(r|=4),td(n,e,r,t)}var Jc=\"_reactListening\"+Math.random().toString(36).slice(2);function ed(e){if(!e[Jc]){e[Jc]=!0,nt.forEach(function(t){\"selectionchange\"!==t&&(Kc.has(t)||Zc(t,!1,e),Zc(t,!0,e))});var t=9===e.nodeType?e:e.ownerDocument;null===t||t[Jc]||(t[Jc]=!0,Zc(\"selectionchange\",!1,t))}}function td(e,t,n,r){switch(Ph(t)){case 2:var i=wh;break;case 8:i=Sh;break;default:i=xh}n=i.bind(null,t,n,e),i=void 0,!Bt||\"touchstart\"!==t&&\"touchmove\"!==t&&\"wheel\"!==t||(i=!0),r?void 0!==i?e.addEventListener(t,n,{capture:!0,passive:i}):e.addEventListener(t,n,!0):void 0!==i?e.addEventListener(t,n,{passive:i}):e.addEventListener(t,n,!1)}function nd(e,t,n,r,i){var a=r;if(!(1&t||2&t||null===r))e:for(;;){if(null===r)return;var l=r.tag;if(3===l||4===l){var o=r.stateNode.containerInfo;if(o===i)break;if(4===l)for(l=r.return;null!==l;){var u=l.tag;if((3===u||4===u)&&l.stateNode.containerInfo===i)return;l=l.return}for(;null!==o;){if(null===(l=Xe(o)))return;if(5===(u=l.tag)||6===u||26===u||27===u){r=a=l;continue e}o=o.parentNode}}r=r.return}$t(function(){var r=a,i=Ft(n),l=[];e:{var o=Er.get(e);if(void 0!==o){var u=rn,c=e;switch(e){case\"keypress\":if(0===Kt(n))break e;case\"keydown\":case\"keyup\":u=vn;break;case\"focusin\":c=\"focus\",u=cn;break;case\"focusout\":c=\"blur\",u=cn;break;case\"beforeblur\":case\"afterblur\":u=cn;break;case\"click\":if(2===n.button)break e;case\"auxclick\":case\"dblclick\":case\"mousedown\":case\"mousemove\":case\"mouseup\":case\"mouseout\":case\"mouseover\":case\"contextmenu\":u=on;break;case\"drag\":case\"dragend\":case\"dragenter\":case\"dragexit\":case\"dragleave\":case\"dragover\":case\"dragstart\":case\"drop\":u=un;break;case\"touchcancel\":case\"touchend\":case\"touchmove\":case\"touchstart\":u=wn;break;case yr:case br:case vr:u=dn;break;case xr:u=Sn;break;case\"scroll\":case\"scrollend\":u=sn;break;case\"wheel\":u=xn;break;case\"copy\":case\"cut\":case\"paste\":u=hn;break;case\"gotpointercapture\":case\"lostpointercapture\":case\"pointercancel\":case\"pointerdown\":case\"pointermove\":case\"pointerout\":case\"pointerover\":case\"pointerup\":u=kn;break;case\"toggle\":case\"beforetoggle\":u=En}var d=!!(4&t),h=!d&&(\"scroll\"===e||\"scrollend\"===e),f=d?null!==o?o+\"Capture\":null:o;d=[];for(var p,m=r;null!==m;){var g=m;if(p=g.stateNode,5!==(g=g.tag)&&26!==g&&27!==g||null===p||null===f||null!=(g=Ut(m,f))&&d.push(rd(m,g,p)),h)break;m=m.return}0<d.length&&(o=new u(o,c,null,n,i),l.push({event:o,listeners:d}))}}if(!(7&t)){if(u=\"mouseout\"===e||\"pointerout\"===e,(!(o=\"mouseover\"===e||\"pointerover\"===e)||n===Rt||!(c=n.relatedTarget||n.fromElement)||!Xe(c)&&!c[He])&&(u||o)&&(o=i.window===i?i:(o=i.ownerDocument)?o.defaultView||o.parentWindow:window,u?(u=r,null!==(c=(c=n.relatedTarget||n.toElement)?Xe(c):null)&&(h=s(c),d=c.tag,c!==h||5!==d&&27!==d&&6!==d)&&(c=null)):(u=null,c=r),u!==c)){if(d=on,g=\"onMouseLeave\",f=\"onMouseEnter\",m=\"mouse\",(\"pointerout\"===e||\"pointerover\"===e)&&(d=kn,g=\"onPointerLeave\",f=\"onPointerEnter\",m=\"pointer\"),h=null==u?o:Je(u),p=null==c?o:Je(c),(o=new d(g,m+\"leave\",u,n,i)).target=h,o.relatedTarget=p,g=null,Xe(i)===r&&((d=new d(f,m+\"enter\",c,n,i)).target=p,d.relatedTarget=h,g=d),h=g,u&&c)e:{for(d=ad,m=c,p=0,g=f=u;g;g=d(g))p++;g=0;for(var y=m;y;y=d(y))g++;for(;0<p-g;)f=d(f),p--;for(;0<g-p;)m=d(m),g--;for(;p--;){if(f===m||null!==m&&f===m.alternate){d=f;break e}f=d(f),m=d(m)}d=null}else d=null;null!==u&&sd(l,o,u,d,!1),null!==c&&null!==h&&sd(l,h,c,d,!0)}if(\"select\"===(u=(o=r?Je(r):window).nodeName&&o.nodeName.toLowerCase())||\"input\"===u&&\"file\"===o.type)var b=qn;else if(Dn(o))if(Wn)b=Zn;else{b=Yn;var v=Kn}else!(u=o.nodeName)||\"input\"!==u.toLowerCase()||\"checkbox\"!==o.type&&\"radio\"!==o.type?r&&zt(r.elementType)&&(b=qn):b=Xn;switch(b&&(b=b(e,r))?On(l,b,n,i):(v&&v(e,o,r),\"focusout\"===e&&r&&\"number\"===o.type&&null!=r.memoizedProps.value&&wt(o,\"number\",o.value)),v=r?Je(r):window,e){case\"focusin\":(Dn(v)||\"true\"===v.contentEditable)&&(lr=v,or=r,ur=null);break;case\"focusout\":ur=or=lr=null;break;case\"mousedown\":cr=!0;break;case\"contextmenu\":case\"mouseup\":case\"dragend\":cr=!1,dr(l,n,i);break;case\"selectionchange\":if(sr)break;case\"keydown\":case\"keyup\":dr(l,n,i)}var k;if(Tn)e:{switch(e){case\"compositionstart\":var w=\"onCompositionStart\";break e;case\"compositionend\":w=\"onCompositionEnd\";break e;case\"compositionupdate\":w=\"onCompositionUpdate\";break e}w=void 0}else Rn?_n(e,n)&&(w=\"onCompositionEnd\"):\"keydown\"===e&&229===n.keyCode&&(w=\"onCompositionStart\");w&&(zn&&\"ko\"!==n.locale&&(Rn||\"onCompositionStart\"!==w?\"onCompositionEnd\"===w&&Rn&&(k=Qt()):(Wt=\"value\"in(Vt=i)?Vt.value:Vt.textContent,Rn=!0)),0<(v=id(r,w)).length&&(w=new fn(w,e,null,n,i),l.push({event:w,listeners:v}),(k||null!==(k=Ln(n)))&&(w.data=k))),(k=Mn?function(e,t){switch(e){case\"compositionend\":return Ln(t);case\"keypress\":return 32!==t.which?null:(Nn=!0,An);case\"textInput\":return(e=t.data)===An&&Nn?null:e;default:return null}}(e,n):function(e,t){if(Rn)return\"compositionend\"===e||!Tn&&_n(e,t)?(e=Qt(),Gt=Wt=Vt=null,Rn=!1,e):null;switch(e){case\"paste\":default:return null;case\"keypress\":if(!(t.ctrlKey||t.altKey||t.metaKey)||t.ctrlKey&&t.altKey){if(t.char&&1<t.char.length)return t.char;if(t.which)return String.fromCharCode(t.which)}return null;case\"compositionend\":return zn&&\"ko\"!==t.locale?null:t.data}}(e,n))&&0<(w=id(r,\"onBeforeInput\")).length&&(v=new fn(\"onBeforeInput\",\"beforeinput\",null,n,i),l.push({event:v,listeners:w}),v.data=k),function(e,t,n,r,i){if(\"submit\"===t&&n&&n.stateNode===i){var a=Wc((i[Be]||null).action),s=r.submitter;s&&null!==(t=(t=s[Be]||null)?Wc(t.formAction):s.getAttribute(\"formAction\"))&&(a=t,s=null);var l=new rn(\"action\",\"action\",null,r,i);e.push({event:l,listeners:[{instance:null,listener:function(){if(r.defaultPrevented){if(0!==Oc){var e=s?Gc(i,s):new FormData(i);tl(n,{pending:!0,data:e,method:i.method,action:a},null,e)}}else\"function\"==typeof a&&(l.preventDefault(),e=s?Gc(i,s):new FormData(i),tl(n,{pending:!0,data:e,method:i.method,action:a},a,e))},currentTarget:i}]})}}(l,e,r,n,i)}Yc(l,t)})}function rd(e,t,n){return{instance:e,listener:t,currentTarget:n}}function id(e,t){for(var n=t+\"Capture\",r=[];null!==e;){var i=e,a=i.stateNode;if(5!==(i=i.tag)&&26!==i&&27!==i||null===a||(null!=(i=Ut(e,n))&&r.unshift(rd(e,i,a)),null!=(i=Ut(e,t))&&r.push(rd(e,i,a))),3===e.tag)return r;e=e.return}return[]}function ad(e){if(null===e)return null;do{e=e.return}while(e&&5!==e.tag&&27!==e.tag);return e||null}function sd(e,t,n,r,i){for(var a=t._reactName,s=[];null!==n&&n!==r;){var l=n,o=l.alternate,u=l.stateNode;if(l=l.tag,null!==o&&o===r)break;5!==l&&26!==l&&27!==l||null===u||(o=u,i?null!=(u=Ut(n,a))&&s.unshift(rd(n,u,o)):i||null!=(u=Ut(n,a))&&s.push(rd(n,u,o))),n=n.return}0!==s.length&&e.push({event:t,listeners:s})}var ld=/\\r\\n?/g,od=/\\u0000|\\uFFFD/g;function ud(e){return(\"string\"==typeof e?e:\"\"+e).replace(ld,\"\\n\").replace(od,\"\")}function cd(e,t){return t=ud(t),ud(e)===t}function dd(e,t,n,r,a,s){switch(n){case\"children\":\"string\"==typeof r?\"body\"===t||\"textarea\"===t&&\"\"===r||Ct(e,r):(\"number\"==typeof r||\"bigint\"==typeof r)&&\"body\"!==t&&Ct(e,\"\"+r);break;case\"className\":ct(e,\"class\",r);break;case\"tabIndex\":ct(e,\"tabindex\",r);break;case\"dir\":case\"role\":case\"viewBox\":case\"width\":case\"height\":ct(e,n,r);break;case\"style\":Mt(e,r,s);break;case\"data\":if(\"object\"!==t){ct(e,\"data\",r);break}case\"src\":case\"href\":if(\"\"===r&&(\"a\"!==t||\"href\"!==n)){e.removeAttribute(n);break}if(null==r||\"function\"==typeof r||\"symbol\"==typeof r||\"boolean\"==typeof r){e.removeAttribute(n);break}r=_t(\"\"+r),e.setAttribute(n,r);break;case\"action\":case\"formAction\":if(\"function\"==typeof r){e.setAttribute(n,\"javascript:throw new Error('A React form was unexpectedly submitted. If you called form.submit() manually, consider using form.requestSubmit() instead. If you\\\\'re trying to use event.stopPropagation() in a submit event handler, consider also calling event.preventDefault().')\");break}if(\"function\"==typeof s&&(\"formAction\"===n?(\"input\"!==t&&dd(e,t,\"name\",a.name,a,null),dd(e,t,\"formEncType\",a.formEncType,a,null),dd(e,t,\"formMethod\",a.formMethod,a,null),dd(e,t,\"formTarget\",a.formTarget,a,null)):(dd(e,t,\"encType\",a.encType,a,null),dd(e,t,\"method\",a.method,a,null),dd(e,t,\"target\",a.target,a,null))),null==r||\"symbol\"==typeof r||\"boolean\"==typeof r){e.removeAttribute(n);break}r=_t(\"\"+r),e.setAttribute(n,r);break;case\"onClick\":null!=r&&(e.onclick=Lt);break;case\"onScroll\":null!=r&&Xc(\"scroll\",e);break;case\"onScrollEnd\":null!=r&&Xc(\"scrollend\",e);break;case\"dangerouslySetInnerHTML\":if(null!=r){if(\"object\"!=typeof r||!(\"__html\"in r))throw Error(i(61));if(null!=(n=r.__html)){if(null!=a.children)throw Error(i(60));e.innerHTML=n}}break;case\"multiple\":e.multiple=r&&\"function\"!=typeof r&&\"symbol\"!=typeof r;break;case\"muted\":e.muted=r&&\"function\"!=typeof r&&\"symbol\"!=typeof r;break;case\"suppressContentEditableWarning\":case\"suppressHydrationWarning\":case\"defaultValue\":case\"defaultChecked\":case\"innerHTML\":case\"ref\":case\"autoFocus\":break;case\"xlinkHref\":if(null==r||\"function\"==typeof r||\"boolean\"==typeof r||\"symbol\"==typeof r){e.removeAttribute(\"xlink:href\");break}n=_t(\"\"+r),e.setAttributeNS(\"http://www.w3.org/1999/xlink\",\"xlink:href\",n);break;case\"contentEditable\":case\"spellCheck\":case\"draggable\":case\"value\":case\"autoReverse\":case\"externalResourcesRequired\":case\"focusable\":case\"preserveAlpha\":null!=r&&\"function\"!=typeof r&&\"symbol\"!=typeof r?e.setAttribute(n,\"\"+r):e.removeAttribute(n);break;case\"inert\":case\"allowFullScreen\":case\"async\":case\"autoPlay\":case\"controls\":case\"default\":case\"defer\":case\"disabled\":case\"disablePictureInPicture\":case\"disableRemotePlayback\":case\"formNoValidate\":case\"hidden\":case\"loop\":case\"noModule\":case\"noValidate\":case\"open\":case\"playsInline\":case\"readOnly\":case\"required\":case\"reversed\":case\"scoped\":case\"seamless\":case\"itemScope\":r&&\"function\"!=typeof r&&\"symbol\"!=typeof r?e.setAttribute(n,\"\"):e.removeAttribute(n);break;case\"capture\":case\"download\":!0===r?e.setAttribute(n,\"\"):!1!==r&&null!=r&&\"function\"!=typeof r&&\"symbol\"!=typeof r?e.setAttribute(n,r):e.removeAttribute(n);break;case\"cols\":case\"rows\":case\"size\":case\"span\":null!=r&&\"function\"!=typeof r&&\"symbol\"!=typeof r&&!isNaN(r)&&1<=r?e.setAttribute(n,r):e.removeAttribute(n);break;case\"rowSpan\":case\"start\":null==r||\"function\"==typeof r||\"symbol\"==typeof r||isNaN(r)?e.removeAttribute(n):e.setAttribute(n,r);break;case\"popover\":Xc(\"beforetoggle\",e),Xc(\"toggle\",e),ut(e,\"popover\",r);break;case\"xlinkActuate\":dt(e,\"http://www.w3.org/1999/xlink\",\"xlink:actuate\",r);break;case\"xlinkArcrole\":dt(e,\"http://www.w3.org/1999/xlink\",\"xlink:arcrole\",r);break;case\"xlinkRole\":dt(e,\"http://www.w3.org/1999/xlink\",\"xlink:role\",r);break;case\"xlinkShow\":dt(e,\"http://www.w3.org/1999/xlink\",\"xlink:show\",r);break;case\"xlinkTitle\":dt(e,\"http://www.w3.org/1999/xlink\",\"xlink:title\",r);break;case\"xlinkType\":dt(e,\"http://www.w3.org/1999/xlink\",\"xlink:type\",r);break;case\"xmlBase\":dt(e,\"http://www.w3.org/XML/1998/namespace\",\"xml:base\",r);break;case\"xmlLang\":dt(e,\"http://www.w3.org/XML/1998/namespace\",\"xml:lang\",r);break;case\"xmlSpace\":dt(e,\"http://www.w3.org/XML/1998/namespace\",\"xml:space\",r);break;case\"is\":ut(e,\"is\",r);break;case\"innerText\":case\"textContent\":break;default:(!(2<n.length)||\"o\"!==n[0]&&\"O\"!==n[0]||\"n\"!==n[1]&&\"N\"!==n[1])&&ut(e,n=At.get(n)||n,r)}}function hd(e,t,n,r,a,s){switch(n){case\"style\":Mt(e,r,s);break;case\"dangerouslySetInnerHTML\":if(null!=r){if(\"object\"!=typeof r||!(\"__html\"in r))throw Error(i(61));if(null!=(n=r.__html)){if(null!=a.children)throw Error(i(60));e.innerHTML=n}}break;case\"children\":\"string\"==typeof r?Ct(e,r):(\"number\"==typeof r||\"bigint\"==typeof r)&&Ct(e,\"\"+r);break;case\"onScroll\":null!=r&&Xc(\"scroll\",e);break;case\"onScrollEnd\":null!=r&&Xc(\"scrollend\",e);break;case\"onClick\":null!=r&&(e.onclick=Lt);break;case\"suppressContentEditableWarning\":case\"suppressHydrationWarning\":case\"innerHTML\":case\"ref\":case\"innerText\":case\"textContent\":break;default:rt.hasOwnProperty(n)||(\"o\"!==n[0]||\"n\"!==n[1]||(a=n.endsWith(\"Capture\"),t=n.slice(2,a?n.length-7:void 0),\"function\"==typeof(s=null!=(s=e[Be]||null)?s[n]:null)&&e.removeEventListener(t,s,a),\"function\"!=typeof r)?n in e?e[n]=r:!0===r?e.setAttribute(n,\"\"):ut(e,n,r):(\"function\"!=typeof s&&null!==s&&(n in e?e[n]=null:e.hasAttribute(n)&&e.removeAttribute(n)),e.addEventListener(t,r,a)))}}function fd(e,t,n){switch(t){case\"div\":case\"span\":case\"svg\":case\"path\":case\"a\":case\"g\":case\"p\":case\"li\":break;case\"img\":Xc(\"error\",e),Xc(\"load\",e);var r,a=!1,s=!1;for(r in n)if(n.hasOwnProperty(r)){var l=n[r];if(null!=l)switch(r){case\"src\":a=!0;break;case\"srcSet\":s=!0;break;case\"children\":case\"dangerouslySetInnerHTML\":throw Error(i(137,t));default:dd(e,t,r,l,n,null)}}return s&&dd(e,t,\"srcSet\",n.srcSet,n,null),void(a&&dd(e,t,\"src\",n.src,n,null));case\"input\":Xc(\"invalid\",e);var o=r=l=s=null,u=null,c=null;for(a in n)if(n.hasOwnProperty(a)){var d=n[a];if(null!=d)switch(a){case\"name\":s=d;break;case\"type\":l=d;break;case\"checked\":u=d;break;case\"defaultChecked\":c=d;break;case\"value\":r=d;break;case\"defaultValue\":o=d;break;case\"children\":case\"dangerouslySetInnerHTML\":if(null!=d)throw Error(i(137,t));break;default:dd(e,t,a,d,n,null)}}return void kt(e,r,o,u,c,l,s,!1);case\"select\":for(s in Xc(\"invalid\",e),a=l=r=null,n)if(n.hasOwnProperty(s)&&null!=(o=n[s]))switch(s){case\"value\":r=o;break;case\"defaultValue\":l=o;break;case\"multiple\":a=o;default:dd(e,t,s,o,n,null)}return t=r,n=l,e.multiple=!!a,void(null!=t?St(e,!!a,t,!1):null!=n&&St(e,!!a,n,!0));case\"textarea\":for(l in Xc(\"invalid\",e),r=s=a=null,n)if(n.hasOwnProperty(l)&&null!=(o=n[l]))switch(l){case\"value\":a=o;break;case\"defaultValue\":s=o;break;case\"children\":r=o;break;case\"dangerouslySetInnerHTML\":if(null!=o)throw Error(i(91));break;default:dd(e,t,l,o,n,null)}return void Et(e,a,s,r);case\"option\":for(u in n)n.hasOwnProperty(u)&&null!=(a=n[u])&&(\"selected\"===u?e.selected=a&&\"function\"!=typeof a&&\"symbol\"!=typeof a:dd(e,t,u,a,n,null));return;case\"dialog\":Xc(\"beforetoggle\",e),Xc(\"toggle\",e),Xc(\"cancel\",e),Xc(\"close\",e);break;case\"iframe\":case\"object\":Xc(\"load\",e);break;case\"video\":case\"audio\":for(a=0;a<Qc.length;a++)Xc(Qc[a],e);break;case\"image\":Xc(\"error\",e),Xc(\"load\",e);break;case\"details\":Xc(\"toggle\",e);break;case\"embed\":case\"source\":case\"link\":Xc(\"error\",e),Xc(\"load\",e);case\"area\":case\"base\":case\"br\":case\"col\":case\"hr\":case\"keygen\":case\"meta\":case\"param\":case\"track\":case\"wbr\":case\"menuitem\":for(c in n)if(n.hasOwnProperty(c)&&null!=(a=n[c]))switch(c){case\"children\":case\"dangerouslySetInnerHTML\":throw Error(i(137,t));default:dd(e,t,c,a,n,null)}return;default:if(zt(t)){for(d in n)n.hasOwnProperty(d)&&void 0!==(a=n[d])&&hd(e,t,d,a,n,void 0);return}}for(o in n)n.hasOwnProperty(o)&&null!=(a=n[o])&&dd(e,t,o,a,n,null)}function pd(e){switch(e){case\"css\":case\"script\":case\"font\":case\"img\":case\"image\":case\"input\":case\"link\":return!0;default:return!1}}var md=null,gd=null;function yd(e){return 9===e.nodeType?e:e.ownerDocument}function bd(e){switch(e){case\"http://www.w3.org/2000/svg\":return 1;case\"http://www.w3.org/1998/Math/MathML\":return 2;default:return 0}}function vd(e,t){if(0===e)switch(t){case\"svg\":return 1;case\"math\":return 2;default:return 0}return 1===e&&\"foreignObject\"===t?0:e}function kd(e,t){return\"textarea\"===e||\"noscript\"===e||\"string\"==typeof t.children||\"number\"==typeof t.children||\"bigint\"==typeof t.children||\"object\"==typeof t.dangerouslySetInnerHTML&&null!==t.dangerouslySetInnerHTML&&null!=t.dangerouslySetInnerHTML.__html}var wd=null,Sd=\"function\"==typeof setTimeout?setTimeout:void 0,xd=\"function\"==typeof clearTimeout?clearTimeout:void 0,Ed=\"function\"==typeof Promise?Promise:void 0,Cd=\"function\"==typeof queueMicrotask?queueMicrotask:typeof Ed<\"u\"?function(e){return Ed.resolve(null).then(e).catch(Td)}:Sd;function Td(e){setTimeout(function(){throw e})}function Pd(e){return\"head\"===e}function Md(e,t){var n=t,r=0;do{var i=n.nextSibling;if(e.removeChild(n),i&&8===i.nodeType)if(\"/$\"===(n=i.data)||\"/&\"===n){if(0===r)return e.removeChild(i),void Vh(t);r--}else if(\"$\"===n||\"$?\"===n||\"$~\"===n||\"$!\"===n||\"&\"===n)r++;else if(\"html\"===n)jd(e.ownerDocument.documentElement);else if(\"head\"===n){jd(n=e.ownerDocument.head);for(var a=n.firstChild;a;){var s=a.nextSibling,l=a.nodeName;a[Ke]||\"SCRIPT\"===l||\"STYLE\"===l||\"LINK\"===l&&\"stylesheet\"===a.rel.toLowerCase()||n.removeChild(a),a=s}}else\"body\"===n&&jd(e.ownerDocument.body);n=i}while(n);Vh(t)}function zd(e,t){var n=e;e=0;do{var r=n.nextSibling;if(1===n.nodeType?t?(n._stashedDisplay=n.style.display,n.style.display=\"none\"):(n.style.display=n._stashedDisplay||\"\",\"\"===n.getAttribute(\"style\")&&n.removeAttribute(\"style\")):3===n.nodeType&&(t?(n._stashedText=n.nodeValue,n.nodeValue=\"\"):n.nodeValue=n._stashedText||\"\"),r&&8===r.nodeType)if(\"/$\"===(n=r.data)){if(0===e)break;e--}else\"$\"!==n&&\"$?\"!==n&&\"$~\"!==n&&\"$!\"!==n||e++;n=r}while(n)}function Ad(e){var t=e.firstChild;for(t&&10===t.nodeType&&(t=t.nextSibling);t;){var n=t;switch(t=t.nextSibling,n.nodeName){case\"HTML\":case\"HEAD\":case\"BODY\":Ad(n),Ye(n);continue;case\"SCRIPT\":case\"STYLE\":continue;case\"LINK\":if(\"stylesheet\"===n.rel.toLowerCase())continue}e.removeChild(n)}}function Nd(e,t){for(;8!==e.nodeType;)if((1!==e.nodeType||\"INPUT\"!==e.nodeName||\"hidden\"!==e.type)&&!t||null===(e=Rd(e.nextSibling)))return null;return e}function _d(e){return\"$?\"===e.data||\"$~\"===e.data}function Ld(e){return\"$!\"===e.data||\"$?\"===e.data&&\"loading\"!==e.ownerDocument.readyState}function Rd(e){for(;null!=e;e=e.nextSibling){var t=e.nodeType;if(1===t||3===t)break;if(8===t){if(\"$\"===(t=e.data)||\"$!\"===t||\"$?\"===t||\"$~\"===t||\"&\"===t||\"F!\"===t||\"F\"===t)break;if(\"/$\"===t||\"/&\"===t)return null}}return e}var Fd=null;function Dd(e){e=e.nextSibling;for(var t=0;e;){if(8===e.nodeType){var n=e.data;if(\"/$\"===n||\"/&\"===n){if(0===t)return Rd(e.nextSibling);t--}else\"$\"!==n&&\"$!\"!==n&&\"$?\"!==n&&\"$~\"!==n&&\"&\"!==n||t++}e=e.nextSibling}return null}function Od(e){e=e.previousSibling;for(var t=0;e;){if(8===e.nodeType){var n=e.data;if(\"$\"===n||\"$!\"===n||\"$?\"===n||\"$~\"===n||\"&\"===n){if(0===t)return e;t--}else\"/$\"!==n&&\"/&\"!==n||t++}e=e.previousSibling}return null}function Id(e,t,n){switch(t=yd(n),e){case\"html\":if(!(e=t.documentElement))throw Error(i(452));return e;case\"head\":if(!(e=t.head))throw Error(i(453));return e;case\"body\":if(!(e=t.body))throw Error(i(454));return e;default:throw Error(i(451))}}function jd(e){for(var t=e.attributes;t.length;)e.removeAttributeNode(t[0]);Ye(e)}var $d=new Map,Ud=new Set;function qd(e){return\"function\"==typeof e.getRootNode?e.getRootNode():9===e.nodeType?e:e.ownerDocument}var Bd=D.d;D.d={f:function(){var e=Bd.f(),t=ec();return e||t},r:function(e){var t=Ze(e);null!==t&&5===t.tag&&\"form\"===t.type?rl(t):Bd.r(e)},D:function(e){Bd.D(e),Vd(\"dns-prefetch\",e,null)},C:function(e,t){Bd.C(e,t),Vd(\"preconnect\",e,t)},L:function(e,t,n){Bd.L(e,t,n);var r=Hd;if(r&&e&&t){var i='link[rel=\"preload\"][as=\"'+bt(t)+'\"]';\"image\"===t&&n&&n.imageSrcSet?(i+='[imagesrcset=\"'+bt(n.imageSrcSet)+'\"]',\"string\"==typeof n.imageSizes&&(i+='[imagesizes=\"'+bt(n.imageSizes)+'\"]')):i+='[href=\"'+bt(e)+'\"]';var a=i;switch(t){case\"style\":a=Gd(e);break;case\"script\":a=Yd(e)}$d.has(a)||(e=f({rel:\"preload\",href:\"image\"===t&&n&&n.imageSrcSet?void 0:e,as:t},n),$d.set(a,e),null!==r.querySelector(i)||\"style\"===t&&r.querySelector(Qd(a))||\"script\"===t&&r.querySelector(Xd(a))||(fd(t=r.createElement(\"link\"),\"link\",e),tt(t),r.head.appendChild(t)))}},m:function(e,t){Bd.m(e,t);var n=Hd;if(n&&e){var r=t&&\"string\"==typeof t.as?t.as:\"script\",i='link[rel=\"modulepreload\"][as=\"'+bt(r)+'\"][href=\"'+bt(e)+'\"]',a=i;switch(r){case\"audioworklet\":case\"paintworklet\":case\"serviceworker\":case\"sharedworker\":case\"worker\":case\"script\":a=Yd(e)}if(!$d.has(a)&&(e=f({rel:\"modulepreload\",href:e},t),$d.set(a,e),null===n.querySelector(i))){switch(r){case\"audioworklet\":case\"paintworklet\":case\"serviceworker\":case\"sharedworker\":case\"worker\":case\"script\":if(n.querySelector(Xd(a)))return}fd(r=n.createElement(\"link\"),\"link\",e),tt(r),n.head.appendChild(r)}}},X:function(e,t){Bd.X(e,t);var n=Hd;if(n&&e){var r=et(n).hoistableScripts,i=Yd(e),a=r.get(i);a||((a=n.querySelector(Xd(i)))||(e=f({src:e,async:!0},t),(t=$d.get(i))&&th(e,t),tt(a=n.createElement(\"script\")),fd(a,\"link\",e),n.head.appendChild(a)),a={type:\"script\",instance:a,count:1,state:null},r.set(i,a))}},S:function(e,t,n){Bd.S(e,t,n);var r=Hd;if(r&&e){var i=et(r).hoistableStyles,a=Gd(e);t=t||\"default\";var s=i.get(a);if(!s){var l={loading:0,preload:null};if(s=r.querySelector(Qd(a)))l.loading=5;else{e=f({rel:\"stylesheet\",href:e,\"data-precedence\":t},n),(n=$d.get(a))&&eh(e,n);var o=s=r.createElement(\"link\");tt(o),fd(o,\"link\",e),o._p=new Promise(function(e,t){o.onload=e,o.onerror=t}),o.addEventListener(\"load\",function(){l.loading|=1}),o.addEventListener(\"error\",function(){l.loading|=2}),l.loading|=4,Jd(s,t,r)}s={type:\"stylesheet\",instance:s,count:1,state:l},i.set(a,s)}}},M:function(e,t){Bd.M(e,t);var n=Hd;if(n&&e){var r=et(n).hoistableScripts,i=Yd(e),a=r.get(i);a||((a=n.querySelector(Xd(i)))||(e=f({src:e,async:!0,type:\"module\"},t),(t=$d.get(i))&&th(e,t),tt(a=n.createElement(\"script\")),fd(a,\"link\",e),n.head.appendChild(a)),a={type:\"script\",instance:a,count:1,state:null},r.set(i,a))}}};var Hd=typeof document>\"u\"?null:document;function Vd(e,t,n){var r=Hd;if(r&&\"string\"==typeof t&&t){var i=bt(t);i='link[rel=\"'+e+'\"][href=\"'+i+'\"]',\"string\"==typeof n&&(i+='[crossorigin=\"'+n+'\"]'),Ud.has(i)||(Ud.add(i),e={rel:e,crossOrigin:n,href:t},null===r.querySelector(i)&&(fd(t=r.createElement(\"link\"),\"link\",e),tt(t),r.head.appendChild(t)))}}function Wd(e,t,n,r){var a=(a=G.current)?qd(a):null;if(!a)throw Error(i(446));switch(e){case\"meta\":case\"title\":return null;case\"style\":return\"string\"==typeof n.precedence&&\"string\"==typeof n.href?(t=Gd(n.href),(r=(n=et(a).hoistableStyles).get(t))||(r={type:\"style\",instance:null,count:0,state:null},n.set(t,r)),r):{type:\"void\",instance:null,count:0,state:null};case\"link\":if(\"stylesheet\"===n.rel&&\"string\"==typeof n.href&&\"string\"==typeof n.precedence){e=Gd(n.href);var s=et(a).hoistableStyles,l=s.get(e);if(l||(a=a.ownerDocument||a,l={type:\"stylesheet\",instance:null,count:0,state:{loading:0,preload:null}},s.set(e,l),(s=a.querySelector(Qd(e)))&&!s._p&&(l.instance=s,l.state.loading=5),$d.has(e)||(n={rel:\"preload\",as:\"style\",href:n.href,crossOrigin:n.crossOrigin,integrity:n.integrity,media:n.media,hrefLang:n.hrefLang,referrerPolicy:n.referrerPolicy},$d.set(e,n),s||function(e,t,n,r){e.querySelector('link[rel=\"preload\"][as=\"style\"]['+t+\"]\")?r.loading=1:(t=e.createElement(\"link\"),r.preload=t,t.addEventListener(\"load\",function(){return r.loading|=1}),t.addEventListener(\"error\",function(){return r.loading|=2}),fd(t,\"link\",n),tt(t),e.head.appendChild(t))}(a,e,n,l.state))),t&&null===r)throw Error(i(528,\"\"));return l}if(t&&null!==r)throw Error(i(529,\"\"));return null;case\"script\":return t=n.async,\"string\"==typeof(n=n.src)&&t&&\"function\"!=typeof t&&\"symbol\"!=typeof t?(t=Yd(n),(r=(n=et(a).hoistableScripts).get(t))||(r={type:\"script\",instance:null,count:0,state:null},n.set(t,r)),r):{type:\"void\",instance:null,count:0,state:null};default:throw Error(i(444,e))}}function Gd(e){return'href=\"'+bt(e)+'\"'}function Qd(e){return'link[rel=\"stylesheet\"]['+e+\"]\"}function Kd(e){return f({},e,{\"data-precedence\":e.precedence,precedence:null})}function Yd(e){return'[src=\"'+bt(e)+'\"]'}function Xd(e){return\"script[async]\"+e}function Zd(e,t,n){if(t.count++,null===t.instance)switch(t.type){case\"style\":var r=e.querySelector('style[data-href~=\"'+bt(n.href)+'\"]');if(r)return t.instance=r,tt(r),r;var a=f({},n,{\"data-href\":n.href,\"data-precedence\":n.precedence,href:null,precedence:null});return tt(r=(e.ownerDocument||e).createElement(\"style\")),fd(r,\"style\",a),Jd(r,n.precedence,e),t.instance=r;case\"stylesheet\":a=Gd(n.href);var s=e.querySelector(Qd(a));if(s)return t.state.loading|=4,t.instance=s,tt(s),s;r=Kd(n),(a=$d.get(a))&&eh(r,a),tt(s=(e.ownerDocument||e).createElement(\"link\"));var l=s;return l._p=new Promise(function(e,t){l.onload=e,l.onerror=t}),fd(s,\"link\",r),t.state.loading|=4,Jd(s,n.precedence,e),t.instance=s;case\"script\":return s=Yd(n.src),(a=e.querySelector(Xd(s)))?(t.instance=a,tt(a),a):(r=n,(a=$d.get(s))&&th(r=f({},n),a),tt(a=(e=e.ownerDocument||e).createElement(\"script\")),fd(a,\"link\",r),e.head.appendChild(a),t.instance=a);case\"void\":return null;default:throw Error(i(443,t.type))}else\"stylesheet\"===t.type&&!(4&t.state.loading)&&(r=t.instance,t.state.loading|=4,Jd(r,n.precedence,e));return t.instance}function Jd(e,t,n){for(var r=n.querySelectorAll('link[rel=\"stylesheet\"][data-precedence],style[data-precedence]'),i=r.length?r[r.length-1]:null,a=i,s=0;s<r.length;s++){var l=r[s];if(l.dataset.precedence===t)a=l;else if(a!==i)break}a?a.parentNode.insertBefore(e,a.nextSibling):(t=9===n.nodeType?n.head:n).insertBefore(e,t.firstChild)}function eh(e,t){null==e.crossOrigin&&(e.crossOrigin=t.crossOrigin),null==e.referrerPolicy&&(e.referrerPolicy=t.referrerPolicy),null==e.title&&(e.title=t.title)}function th(e,t){null==e.crossOrigin&&(e.crossOrigin=t.crossOrigin),null==e.referrerPolicy&&(e.referrerPolicy=t.referrerPolicy),null==e.integrity&&(e.integrity=t.integrity)}var nh=null;function rh(e,t,n){if(null===nh){var r=new Map,i=nh=new Map;i.set(n,r)}else(r=(i=nh).get(n))||(r=new Map,i.set(n,r));if(r.has(e))return r;for(r.set(e,null),n=n.getElementsByTagName(e),i=0;i<n.length;i++){var a=n[i];if(!(a[Ke]||a[qe]||\"link\"===e&&\"stylesheet\"===a.getAttribute(\"rel\"))&&\"http://www.w3.org/2000/svg\"!==a.namespaceURI){var s=a.getAttribute(t)||\"\";s=e+s;var l=r.get(s);l?l.push(a):r.set(s,[a])}}return r}function ih(e,t,n){(e=e.ownerDocument||e).head.insertBefore(n,\"title\"===t?e.querySelector(\"head > title\"):null)}function ah(e){return!(\"stylesheet\"===e.type&&!(3&e.state.loading))}var sh=0;function lh(){if(this.count--,0===this.count&&(0===this.imgCount||!this.waitingForImages))if(this.stylesheets)uh(this,this.stylesheets);else if(this.unsuspend){var e=this.unsuspend;this.unsuspend=null,e()}}var oh=null;function uh(e,t){e.stylesheets=null,null!==e.unsuspend&&(e.count++,oh=new Map,t.forEach(ch,e),oh=null,lh.call(e))}function ch(e,t){if(!(4&t.state.loading)){var n=oh.get(e);if(n)var r=n.get(null);else{n=new Map,oh.set(e,n);for(var i=e.querySelectorAll(\"link[data-precedence],style[data-precedence]\"),a=0;a<i.length;a++){var s=i[a];(\"LINK\"===s.nodeName||\"not all\"!==s.getAttribute(\"media\"))&&(n.set(s.dataset.precedence,s),r=s)}r&&n.set(null,r)}s=(i=t.instance).getAttribute(\"data-precedence\"),(a=n.get(s)||r)===r&&n.set(null,i),n.set(s,i),this.count++,r=lh.bind(this),i.addEventListener(\"load\",r),i.addEventListener(\"error\",r),a?a.parentNode.insertBefore(i,a.nextSibling):(e=9===e.nodeType?e.head:e).insertBefore(i,e.firstChild),t.state.loading|=4}}var dh={$$typeof:S,Provider:null,Consumer:null,_currentValue:O,_currentValue2:O,_threadCount:0};function hh(e,t,n,r,i,a,s,l,o){this.tag=1,this.containerInfo=e,this.pingCache=this.current=this.pendingChildren=null,this.timeoutHandle=-1,this.callbackNode=this.next=this.pendingContext=this.context=this.cancelPendingCommit=null,this.callbackPriority=0,this.expirationTimes=_e(-1),this.entangledLanes=this.shellSuspendCounter=this.errorRecoveryDisabledLanes=this.expiredLanes=this.warmLanes=this.pingedLanes=this.suspendedLanes=this.pendingLanes=0,this.entanglements=_e(0),this.hiddenUpdates=_e(null),this.identifierPrefix=r,this.onUncaughtError=i,this.onCaughtError=a,this.onRecoverableError=s,this.pooledCache=null,this.pooledCacheLanes=0,this.formState=o,this.incompleteTransitions=new Map}function fh(e,t,n,r,i,a,s,l,o,u,c,d){return e=new hh(e,t,n,s,o,u,c,d,l),t=1,!0===a&&(t|=24),a=jr(3,null,null,t),e.current=a,a.stateNode=e,(t=$i()).refCount++,e.pooledCache=t,t.refCount++,a.memoizedState={element:r,isDehydrated:n,cache:t},ya(a),e}function ph(e){return e?e=Or:Or}function mh(e,t,n,r,i,a){i=ph(i),null===r.context?r.context=i:r.pendingContext=i,(r=va(t)).payload={element:n},null!==(a=void 0===a?null:a)&&(r.callback=a),null!==(n=ka(e,r,t))&&(Ku(n,0,t),wa(n,e,t))}function gh(e,t){if(null!==(e=e.memoizedState)&&null!==e.dehydrated){var n=e.retryLane;e.retryLane=0!==n&&n<t?n:t}}function yh(e,t){gh(e,t),(e=e.alternate)&&gh(e,t)}function bh(e){if(13===e.tag||31===e.tag){var t=Rr(e,67108864);null!==t&&Ku(t,0,67108864),yh(e,67108864)}}function vh(e){if(13===e.tag||31===e.tag){var t=Gu(),n=Rr(e,t=Oe(t));null!==n&&Ku(n,0,t),yh(e,t)}}var kh=!0;function wh(e,t,n,r){var i=F.T;F.T=null;var a=D.p;try{D.p=2,xh(e,t,n,r)}finally{D.p=a,F.T=i}}function Sh(e,t,n,r){var i=F.T;F.T=null;var a=D.p;try{D.p=8,xh(e,t,n,r)}finally{D.p=a,F.T=i}}function xh(e,t,n,r){if(kh){var i=Eh(r);if(null===i)nd(e,t,r,Ch,n),Dh(e,r);else if(function(e,t,n,r,i){switch(t){case\"focusin\":return zh=Oh(zh,e,t,n,r,i),!0;case\"dragenter\":return Ah=Oh(Ah,e,t,n,r,i),!0;case\"mouseover\":return Nh=Oh(Nh,e,t,n,r,i),!0;case\"pointerover\":var a=i.pointerId;return _h.set(a,Oh(_h.get(a)||null,e,t,n,r,i)),!0;case\"gotpointercapture\":return a=i.pointerId,Lh.set(a,Oh(Lh.get(a)||null,e,t,n,r,i)),!0}return!1}(i,e,t,n,r))r.stopPropagation();else if(Dh(e,r),4&t&&-1<Fh.indexOf(e)){for(;null!==i;){var a=Ze(i);if(null!==a)switch(a.tag){case 3:if((a=a.stateNode).current.memoizedState.isDehydrated){var s=Pe(a.pendingLanes);if(0!==s){var l=a;for(l.pendingLanes|=2,l.entangledLanes|=2;s;){var o=1<<31-we(s);l.entanglements[1]|=o,s&=~o}Ic(a),!(6&pu)&&(Fu=ue()+500,jc(0,!1))}}break;case 31:case 13:null!==(l=Rr(a,2))&&Ku(l,0,2),ec(),yh(a,2)}if(null===(a=Eh(r))&&nd(e,t,r,Ch,n),a===i)break;i=a}null!==i&&r.stopPropagation()}else nd(e,t,r,null,n)}}function Eh(e){return Th(e=Ft(e))}var Ch=null;function Th(e){if(Ch=null,null!==(e=Xe(e))){var t=s(e);if(null===t)e=null;else{var n=t.tag;if(13===n){if(null!==(e=l(t)))return e;e=null}else if(31===n){if(null!==(e=o(t)))return e;e=null}else if(3===n){if(t.stateNode.current.memoizedState.isDehydrated)return 3===t.tag?t.stateNode.containerInfo:null;e=null}else t!==e&&(e=null)}}return Ch=e,null}function Ph(e){switch(e){case\"beforetoggle\":case\"cancel\":case\"click\":case\"close\":case\"contextmenu\":case\"copy\":case\"cut\":case\"auxclick\":case\"dblclick\":case\"dragend\":case\"dragstart\":case\"drop\":case\"focusin\":case\"focusout\":case\"input\":case\"invalid\":case\"keydown\":case\"keypress\":case\"keyup\":case\"mousedown\":case\"mouseup\":case\"paste\":case\"pause\":case\"play\":case\"pointercancel\":case\"pointerdown\":case\"pointerup\":case\"ratechange\":case\"reset\":case\"resize\":case\"seeked\":case\"submit\":case\"toggle\":case\"touchcancel\":case\"touchend\":case\"touchstart\":case\"volumechange\":case\"change\":case\"selectionchange\":case\"textInput\":case\"compositionstart\":case\"compositionend\":case\"compositionupdate\":case\"beforeblur\":case\"afterblur\":case\"beforeinput\":case\"blur\":case\"fullscreenchange\":case\"focus\":case\"hashchange\":case\"popstate\":case\"select\":case\"selectstart\":return 2;case\"drag\":case\"dragenter\":case\"dragexit\":case\"dragleave\":case\"dragover\":case\"mousemove\":case\"mouseout\":case\"mouseover\":case\"pointermove\":case\"pointerout\":case\"pointerover\":case\"scroll\":case\"touchmove\":case\"wheel\":case\"mouseenter\":case\"mouseleave\":case\"pointerenter\":case\"pointerleave\":return 8;case\"message\":switch(ce()){case de:return 2;case he:return 8;case fe:case pe:return 32;case me:return 268435456;default:return 32}default:return 32}}var Mh=!1,zh=null,Ah=null,Nh=null,_h=new Map,Lh=new Map,Rh=[],Fh=\"mousedown mouseup touchcancel touchend touchstart auxclick dblclick pointercancel pointerdown pointerup dragend dragstart drop compositionend compositionstart keydown keypress keyup input textInput copy cut paste click change contextmenu reset\".split(\" \");function Dh(e,t){switch(e){case\"focusin\":case\"focusout\":zh=null;break;case\"dragenter\":case\"dragleave\":Ah=null;break;case\"mouseover\":case\"mouseout\":Nh=null;break;case\"pointerover\":case\"pointerout\":_h.delete(t.pointerId);break;case\"gotpointercapture\":case\"lostpointercapture\":Lh.delete(t.pointerId)}}function Oh(e,t,n,r,i,a){return null===e||e.nativeEvent!==a?(e={blockedOn:t,domEventName:n,eventSystemFlags:r,nativeEvent:a,targetContainers:[i]},null!==t&&null!==(t=Ze(t))&&bh(t),e):(e.eventSystemFlags|=r,t=e.targetContainers,null!==i&&-1===t.indexOf(i)&&t.push(i),e)}function Ih(e){var t=Xe(e.target);if(null!==t){var n=s(t);if(null!==n)if(13===(t=n.tag)){if(null!==(t=l(n)))return e.blockedOn=t,void $e(e.priority,function(){vh(n)})}else if(31===t){if(null!==(t=o(n)))return e.blockedOn=t,void $e(e.priority,function(){vh(n)})}else if(3===t&&n.stateNode.current.memoizedState.isDehydrated)return void(e.blockedOn=3===n.tag?n.stateNode.containerInfo:null)}e.blockedOn=null}function jh(e){if(null!==e.blockedOn)return!1;for(var t=e.targetContainers;0<t.length;){var n=Eh(e.nativeEvent);if(null!==n)return null!==(t=Ze(n))&&bh(t),e.blockedOn=n,!1;var r=new(n=e.nativeEvent).constructor(n.type,n);Rt=r,n.target.dispatchEvent(r),Rt=null,t.shift()}return!0}function $h(e,t,n){jh(e)&&n.delete(t)}function Uh(){Mh=!1,null!==zh&&jh(zh)&&(zh=null),null!==Ah&&jh(Ah)&&(Ah=null),null!==Nh&&jh(Nh)&&(Nh=null),_h.forEach($h),Lh.forEach($h)}function qh(e,n){e.blockedOn===n&&(e.blockedOn=null,Mh||(Mh=!0,t.unstable_scheduleCallback(t.unstable_NormalPriority,Uh)))}var Bh=null;function Hh(e){Bh!==e&&(Bh=e,t.unstable_scheduleCallback(t.unstable_NormalPriority,function(){Bh===e&&(Bh=null);for(var t=0;t<e.length;t+=3){var n=e[t],r=e[t+1],i=e[t+2];if(\"function\"!=typeof r){if(null===Th(r||n))continue;break}var a=Ze(n);null!==a&&(e.splice(t,3),t-=3,tl(a,{pending:!0,data:i,method:n.method,action:r},r,i))}}))}function Vh(e){function t(t){return qh(t,e)}null!==zh&&qh(zh,e),null!==Ah&&qh(Ah,e),null!==Nh&&qh(Nh,e),_h.forEach(t),Lh.forEach(t);for(var n=0;n<Rh.length;n++){var r=Rh[n];r.blockedOn===e&&(r.blockedOn=null)}for(;0<Rh.length&&null===(n=Rh[0]).blockedOn;)Ih(n),null===n.blockedOn&&Rh.shift();if(null!=(n=(e.ownerDocument||e).$$reactFormReplay))for(r=0;r<n.length;r+=3){var i=n[r],a=n[r+1],s=i[Be]||null;if(\"function\"==typeof a)s||Hh(n);else if(s){var l=null;if(a&&a.hasAttribute(\"formAction\")){if(i=a,s=a[Be]||null)l=s.formAction;else if(null!==Th(i))continue}else l=s.action;\"function\"==typeof l?n[r+1]=l:(n.splice(r,3),r-=3),Hh(n)}}}function Wh(){function e(e){e.canIntercept&&\"react-transition\"===e.info&&e.intercept({handler:function(){return new Promise(function(e){return i=e})},focusReset:\"manual\",scroll:\"manual\"})}function t(){null!==i&&(i(),i=null),r||setTimeout(n,20)}function n(){if(!r&&!navigation.transition){var e=navigation.currentEntry;e&&null!=e.url&&navigation.navigate(e.url,{state:e.getState(),info:\"react-transition\",history:\"replace\"})}}if(\"object\"==typeof navigation){var r=!1,i=null;return navigation.addEventListener(\"navigate\",e),navigation.addEventListener(\"navigatesuccess\",t),navigation.addEventListener(\"navigateerror\",t),setTimeout(n,100),function(){r=!0,navigation.removeEventListener(\"navigate\",e),navigation.removeEventListener(\"navigatesuccess\",t),navigation.removeEventListener(\"navigateerror\",t),null!==i&&(i(),i=null)}}}function Gh(e){this._internalRoot=e}function Qh(e){this._internalRoot=e}Qh.prototype.render=Gh.prototype.render=function(e){var t=this._internalRoot;if(null===t)throw Error(i(409));mh(t.current,Gu(),e,t,null,null)},Qh.prototype.unmount=Gh.prototype.unmount=function(){var e=this._internalRoot;if(null!==e){this._internalRoot=null;var t=e.containerInfo;mh(e.current,2,null,e,null,null),ec(),t[He]=null}},Qh.prototype.unstable_scheduleHydration=function(e){if(e){var t=je();e={blockedOn:null,target:e,priority:t};for(var n=0;n<Rh.length&&0!==t&&t<Rh[n].priority;n++);Rh.splice(n,0,e),0===n&&Ih(e)}};var Kh=n.version;if(\"19.2.6\"!==Kh)throw Error(i(527,Kh,\"19.2.6\"));D.findDOMNode=function(e){var t=e._reactInternals;if(void 0===t)throw\"function\"==typeof e.render?Error(i(188)):(e=Object.keys(e).join(\",\"),Error(i(268,e)));return e=function(e){var t=e.alternate;if(!t){if(null===(t=s(e)))throw Error(i(188));return t!==e?null:e}for(var n=e,r=t;;){var a=n.return;if(null===a)break;var l=a.alternate;if(null===l){if(null!==(r=a.return)){n=r;continue}break}if(a.child===l.child){for(l=a.child;l;){if(l===n)return u(a),e;if(l===r)return u(a),t;l=l.sibling}throw Error(i(188))}if(n.return!==r.return)n=a,r=l;else{for(var o=!1,c=a.child;c;){if(c===n){o=!0,n=a,r=l;break}if(c===r){o=!0,r=a,n=l;break}c=c.sibling}if(!o){for(c=l.child;c;){if(c===n){o=!0,n=l,r=a;break}if(c===r){o=!0,r=l,n=a;break}c=c.sibling}if(!o)throw Error(i(189))}}if(n.alternate!==r)throw Error(i(190))}if(3!==n.tag)throw Error(i(188));return n.stateNode.current===n?e:t}(t),null===(e=null!==e?d(e):null)?null:e.stateNode};var Yh,Xh={bundleType:0,version:\"19.2.6\",rendererPackageName:\"react-dom\",currentDispatcherRef:F,reconcilerVersion:\"19.2.6\"};if(typeof __REACT_DEVTOOLS_GLOBAL_HOOK__<\"u\"&&!(Yh=__REACT_DEVTOOLS_GLOBAL_HOOK__).isDisabled&&Yh.supportsFiber)try{be=Yh.inject(Xh),ve=Yh}catch{}e.createRoot=function(e,t){if(!a(e))throw Error(i(299));var n=!1,r=\"\",s=El,l=Cl,o=Tl;return null!=t&&(!0===t.unstable_strictMode&&(n=!0),void 0!==t.identifierPrefix&&(r=t.identifierPrefix),void 0!==t.onUncaughtError&&(s=t.onUncaughtError),void 0!==t.onCaughtError&&(l=t.onCaughtError),void 0!==t.onRecoverableError&&(o=t.onRecoverableError)),t=fh(e,1,!1,null,0,n,r,null,s,l,o,Wh),e[He]=t.current,ed(e),new Gh(t)},e.hydrateRoot=function(e,t,n){if(!a(e))throw Error(i(299));var r=!1,s=\"\",l=El,o=Cl,u=Tl,c=null;return null!=n&&(!0===n.unstable_strictMode&&(r=!0),void 0!==n.identifierPrefix&&(s=n.identifierPrefix),void 0!==n.onUncaughtError&&(l=n.onUncaughtError),void 0!==n.onCaughtError&&(o=n.onCaughtError),void 0!==n.onRecoverableError&&(u=n.onRecoverableError),void 0!==n.formState&&(c=n.formState)),(t=fh(e,1,!0,t,0,r,s,c,l,o,u,Wh)).context=ph(null),n=t.current,(s=va(r=Oe(r=Gu()))).callback=null,ka(n,s,r),n=r,t.current.lanes=n,Le(t,n),Ic(t),e[He]=t.current,ed(e),new Qh(t)},e.version=\"19.2.6\"}),g=s((e,t)=>{(function e(){if(!(typeof __REACT_DEVTOOLS_GLOBAL_HOOK__>\"u\"||\"function\"!=typeof __REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE))try{__REACT_DEVTOOLS_GLOBAL_HOOK__.checkDCE(e)}catch(e){console.error(e)}})(),t.exports=m()}),y=s(e=>{var t=Symbol.for(\"react.transitional.element\"),n=Symbol.for(\"react.fragment\");function r(e,n,r){var i=null;if(void 0!==r&&(i=\"\"+r),void 0!==n.key&&(i=\"\"+n.key),\"key\"in n)for(var a in r={},n)\"key\"!==a&&(r[a]=n[a]);else r=n;return n=r.ref,{$$typeof:t,type:e,key:i,ref:void 0!==n?n:null,props:r}}e.Fragment=n,e.jsx=r,e.jsxs=r}),b=s((e,t)=>{t.exports=y()}),v=l(g(),1),k=l(h(),1),w=e=>e.toString(16).padStart(2,\"0\"),S=(e,t)=>(e[t]<<24|e[t+1]<<16|e[t+2]<<8|e[t+3])>>>0,x={66:\"Baseline\",77:\"Main\",88:\"Extended\",100:\"High\",110:\"High 10\",122:\"High 4:2:2\",244:\"High 4:4:4 Predictive\",44:\"CAVLC 4:4:4\"},E={1:\"Main\",2:\"Main 10\",3:\"Main Still Picture\",4:\"Range Extensions\",5:\"High Throughput\",9:\"Screen Content\"},C=[\"4:0:0\",\"4:2:0\",\"4:2:2\",\"4:4:4\"];function T(e){return e.length<11||\"nclx\"!==String.fromCharCode(e[0],e[1],e[2],e[3])?null:{primaries:e[4]<<8|e[5],transfer:e[6]<<8|e[7],matrix:e[8]<<8|e[9],fullRange:!!(128&e[10])}}function P(e,t){if(e){if(16===e.transfer)return 9===e.primaries?\"HDR10 / PQ (BT.2020)\":\"PQ\";if(18===e.transfer)return\"HLG\";if(9===e.primaries&&(t||8)>8)return\"BT.2020 \\u5bbd\\u8272\\u57df\"}}function M(e,t,n){let r=e[1],i=e[2],a=e[3],s=8,l=\"4:2:0\";if([100,110,122,244,44,83,86,118,128,138,139,134].includes(r))try{let t=5,n=31&e[t++];for(let r=0;r<n;r++)t+=2+(e[t]<<8|e[t+1]);let r=e[t++];for(let n=0;n<r;n++)t+=2+(e[t]<<8|e[t+1]);t+3<e.length&&(l=C[3&e[t]]||l,s=8+(7&e[t+1]))}catch{}return{fourcc:t,family:\"h264\",codec:`${\"avc3\"===t?\"avc3\":\"avc1\"}.${w(r)}${w(i)}${w(a)}`,profile:x[r]||String(r),level:(a/10).toFixed(1),bitDepth:s,chroma:l,hdr:P(n,s),description:e}}function z(e,t,n){let r=e[1]>>6&3,i=e[1]>>5&1,a=31&e[1],s=S(e,2),l=0;for(let e=0;e<32;e++)l=(l<<1|1&s)>>>0,s>>>=1;let o=Array.from(e.subarray(6,12));for(;o.length>1&&0===o[o.length-1];)o.pop();let u=e[12],c=C[3&e[16]]||\"4:2:0\",d=8+(7&e[17]),h=\"hev1\"===t?\"hev1\":\"hvc1\";return{fourcc:t,family:\"hevc\",codec:`${h}.${[\"\",\"A\",\"B\",\"C\"][r]}${a}.${l.toString(16).toUpperCase()}.${i?\"H\":\"L\"}${u}.${o.map(e=>e.toString(16).toUpperCase()).join(\".\")}`,profile:E[a]||`profile ${a}`,level:(u/30).toFixed(1)+(i?\" High tier\":\"\"),bitDepth:d,chroma:c,hdr:P(n,d),sampleEntryNote:\"hvc1\"===h?\"hvc1\\uff08\\u53c2\\u6570\\u96c6\\u5728 hvcC \\u4e2d\\uff09\":\"hev1\\uff08\\u53c2\\u6570\\u96c6\\u53ef\\u80fd\\u5728\\u7801\\u6d41\\u5185\\uff09\",description:e}}function A(e,t){let n=e[1]>>5,r=31&e[1],i=e[2]>>7&1,a=e[2]>>6&1,s=e[2]>>5&1,l=e[2]>>4&1,o=e[2]>>3&1,u=e[2]>>2&1,c=2===n&&s?12:a?10:8,d=l?\"4:0:0\":o&&u?\"4:2:0\":o?\"4:2:2\":\"4:4:4\";return{fourcc:\"av01\",family:\"av1\",codec:`av01.${n}.${String(r).padStart(2,\"0\")}${i?\"H\":\"M\"}.${String(c).padStart(2,\"0\")}`,profile:[\"Main\",\"High\",\"Professional\"][n]||String(n),level:String(r),bitDepth:c,chroma:d,hdr:P(t,c),description:e}}function N(e,t,n){let r=e[4],i=e[5],a=e[6]>>4,s=e[6]>>1&7,l=3===s?\"4:4:4\":2===s?\"4:2:2\":\"4:2:0\",o=String(r).padStart(2,\"0\"),u=String(i).padStart(2,\"0\"),c=String(a).padStart(2,\"0\");return{fourcc:t,family:\"vp08\"===t?\"vp8\":\"vp9\",codec:\"vp08\"===t?`vp08.${o}.${u}.${c}`:`vp09.${o}.${u}.${c}`,profile:`Profile ${r}`,level:u,bitDepth:a,chroma:l,hdr:P(n,a),description:void 0}}function _(e,t){let n=0;for(let r=0;r<4;r++){let r=e[t.i++];if(n=n<<7|127&r,!(128&r))break}return n}function L(e){let t,n={i:4},r=0,i=0,a=0;try{if(3!==e[n.i++])return null;_(e,n),n.i+=2;let s=e[n.i++];if(128&s&&(n.i+=2),64&s&&(n.i+=1+e[n.i]),32&s&&(n.i+=2),4!==e[n.i++])return null;if(_(e,n),r=e[n.i],i=S(e,n.i+9),n.i+=13,5===e[n.i]){n.i++;let r=_(e,n);t=e.slice(n.i,n.i+r),a=t[0]>>3,31===a&&(a=32+((7&t[0])<<3|t[1]>>5))}}catch{return null}return{objectType:r,avgBitrate:i,asc:t,aot:a}}function R(e){if(!e)return{fourcc:\"mp4a\",family:\"aac\",codec:\"mp4a.40.2\",profile:\"AAC-LC\\uff08\\u672a\\u80fd\\u89e3\\u6790 esds\\uff0c\\u6309\\u9ed8\\u8ba4\\u63a8\\u65ad\\uff09\"};if(64===e.objectType||102===e.objectType||103===e.objectType||104===e.objectType){let t={1:\"AAC Main\",2:\"AAC-LC\",3:\"AAC SSR\",4:\"AAC LTP\",5:\"HE-AAC (SBR)\",29:\"HE-AAC v2 (PS)\",42:\"xHE-AAC (USAC)\"};return{fourcc:\"mp4a\",family:\"aac\",codec:`mp4a.40.${e.aot||2}`,profile:t[e.aot]||`AOT ${e.aot}`,description:e.asc}}return 107===e.objectType||105===e.objectType?{fourcc:\"mp4a\",family:\"mp3\",codec:\"mp3\",profile:\"MPEG-1/2 Layer III\"}:221===e.objectType?{fourcc:\"mp4a\",family:\"unknown\",codec:\"mp4a.DD\",profile:\"Vorbis\"}:{fourcc:\"mp4a\",family:\"unknown\",codec:`mp4a.${w(e.objectType).toUpperCase()}`,profile:`objectType 0x${w(e.objectType)}`}}function F(e){let t=e[1],n=e[2]<<8|e[3],r=S(e,4),i=e[8]<<8|e[9],a=e[10],s=0!==a?e.subarray(11):new Uint8Array(0),l=new Uint8Array(19+s.length);return l.set([79,112,117,115,72,101,97,100,1,t,255&n,n>>8,255&r,r>>8&255,r>>16&255,r>>>24&255,255&i,i>>8,a]),l.set(s,19),{info:{fourcc:\"Opus\",family:\"opus\",codec:\"opus\",description:l},channels:t,sampleRate:r||48e3}}var D={h264:\"H.264 / AVC\",hevc:\"HEVC / H.265\",av1:\"AV1\",vp9:\"VP9\",vp8:\"VP8\",aac:\"AAC\",opus:\"Opus\",mp3:\"MP3\",ac3:\"Dolby AC-3\",eac3:\"Dolby E-AC-3\",flac:\"FLAC\",unknown:\"\\u672a\\u77e5\\u7f16\\u7801\"};function O(){let e=globalThis,t=e.navigator||{};return{mediaSource:e.ManagedMediaSource||e.MediaSource||null,videoDecoder:e.VideoDecoder||null,audioDecoder:e.AudioDecoder||null,mediaCapabilities:t.mediaCapabilities||null,hasAudioContext:!(!e.AudioContext&&!e.webkitAudioContext),hasCanvas:typeof e.document<\"u\",cores:t.hardwareConcurrency,memoryGB:t.deviceMemory,userAgent:t.userAgent}}var I=e=>`${\"video\"===e.kind?\"video\":\"audio\"}/mp4; codecs=\"${e.codec.codec}\"`;async function j(e,t){try{return await e()}catch{return t}}async function $(e,t,n=30){let r=I(e),i=[],a=e.codec.family,s=!1,l=!1,o=null;\"unknown\"!==a?(s=!!t.mediaSource&&await j(()=>t.mediaSource.isTypeSupported(r),!1),\"video\"===e.kind?(t.videoDecoder&&(l=!!(await j(()=>t.videoDecoder.isConfigSupported({codec:e.codec.codec,codedWidth:e.width,codedHeight:e.height,description:\"h264\"===a||\"hevc\"===a?e.codec.description:void 0}),{supported:!1})).supported),t.mediaCapabilities&&(o=await j(()=>t.mediaCapabilities.decodingInfo({type:\"media-source\",video:{contentType:r,width:e.width,height:e.height,bitrate:Math.max(e.bitrate,1e5),framerate:n}}),null),o&&!1===o.supported&&s&&(s=!1,i.push(\"MediaCapabilities \\u62a5\\u544a\\u6b64\\u914d\\u7f6e\\u4e0d\\u53d7\\u652f\\u6301\")),o&&o.supported&&!o.smooth&&i.push(\"MediaCapabilities \\u9884\\u6d4b\\u64ad\\u653e\\u53ef\\u80fd\\u4e0d\\u6d41\\u7545\"))):\"audio\"===e.kind&&t.audioDecoder&&(l=!!(await j(()=>t.audioDecoder.isConfigSupported({codec:e.codec.codec,sampleRate:e.sampleRate||44100,numberOfChannels:e.channels||2,description:e.codec.description}),{supported:!1})).supported)):i.push(`\\u65e0\\u6cd5\\u8bc6\\u522b\\u7684\\u7f16\\u7801 \"${e.codec.fourcc}\"`);let u=`${D[a]}${e.codec.profile?\" \"+e.codec.profile:\"\"}${e.codec.bitDepth&&e.codec.bitDepth>8?\" \"+e.codec.bitDepth+\"-bit\":\"\"}`;return{track:e,mime:r,mse:s,webcodecs:l,capability:o,label:u,notes:i}}function U(e,t){let n=[];if(!e||e.mse||e.webcodecs)e&&!e.mse&&e.webcodecs&&n.push(`\\u89c6\\u9891\\u8f68\\u9053 ${e.label}\\uff1aMSE \\u4e0d\\u652f\\u6301\\uff0c\\u4f46 WebCodecs \\u80fd\\u529b\\u68c0\\u6d4b\\u901a\\u8fc7\\u3002`);else{let t=e.track.codec,r=`\\u89c6\\u9891\\u8f68\\u9053 ${e.label}\\uff08${t.codec}\\uff09\\uff1aMSE \\u4e0e WebCodecs \\u5747\\u4e0d\\u652f\\u6301\\u6b64\\u914d\\u7f6e\\u3002`;\"hevc\"===t.family?r+=` \\u8fd9\\u662f HEVC/H.265\\uff08${t.sampleEntryNote||t.fourcc}${t.bitDepth?\"\\uff0c\"+t.bitDepth+\"-bit\":\"\"}${t.hdr?\"\\uff0c\"+t.hdr:\"\"}\\uff09\\u3002\\u662f\\u5426\\u53ef\\u64ad\\u653e\\u53d6\\u51b3\\u4e8e\\u6d4f\\u89c8\\u5668\\u4e0e\\u8bbe\\u5907\\u7684\\u786c\\u4ef6\\u89e3\\u7801\\uff08\\u4f8b\\u5982 Windows \\u9700\\u8981 HEVC \\u89c6\\u9891\\u6269\\u5c55\\u4e14 GPU \\u652f\\u6301\\uff1bFirefox \\u901a\\u5e38\\u4e0d\\u652f\\u6301\\uff09\\u3002Gitpan \\u4e0d\\u8f6c\\u7801\\uff0c\\u4e5f\\u4e0d\\u4f1a\\u628a HEVC \\u4f2a\\u88c5\\u6210 H.264\\u2014\\u2014\\u8bf7\\u4e0b\\u8f7d\\u539f\\u6587\\u4ef6\\uff0c\\u6216\\u7528 ffmpeg \\u8f6c\\u4e3a H.264 \\u540e\\u91cd\\u65b0\\u4e0a\\u4f20\\u3002`:\"av1\"===t.family?r+=\" AV1 \\u9700\\u8981\\u8f83\\u65b0\\u7684\\u6d4f\\u89c8\\u5668\\u4e0e\\uff08\\u786c\\u4ef6\\u6216\\u8f6f\\u4ef6\\uff09AV1 \\u89e3\\u7801\\u5668\\u3002\":\"unknown\"===t.family&&(r+=\" \\u65e0\\u6cd5\\u8bc6\\u522b\\u7684\\u89c6\\u9891\\u7f16\\u7801\\u3002\"),n.push(r)}return t&&!t.mse&&!t.webcodecs&&n.push(`\\u97f3\\u9891\\u8f68\\u9053 ${t.label}\\uff08${t.track.codec.codec}\\uff09\\uff1a\\u5f53\\u524d\\u6d4f\\u89c8\\u5668\\u4e0d\\u652f\\u6301\\u3002`),n}var q=class extends Error{constructor(e,t,n=!1,r){super(t),o(this,\"code\"),o(this,\"retriable\"),o(this,\"detail\"),this.name=\"PlayerError\",this.code=e,this.retriable=n,this.detail=r}},B=e=>!!e&&\"object\"==typeof e&&(\"AbortError\"===e.name||\"aborted\"===e.code),H=class e{constructor(){o(this,\"count\",0),o(this,\"dts\"),o(this,\"cts\"),o(this,\"dur\"),o(this,\"size\"),o(this,\"off\"),o(this,\"sync\",null),o(this,\"syncList\",new Int32Array(0)),o(this,\"truncated\",!1),o(this,\"hasNegativeCts\",!1)}static build(t,n,r=8e6){let i=new e,a=t.sampleCount;if(a<=0)throw new q(\"empty-sample-table\",\"\\u6837\\u672c\\u8868\\u4e3a\\u7a7a\\uff1a\\u53ef\\u80fd\\u662f\\u5206\\u7247 MP4\\uff08fMP4\\uff09\\u6216\\u6587\\u4ef6\\u4e0d\\u5b8c\\u6574\");if(a>r)throw new q(\"too-many-samples\",`\\u6837\\u672c\\u6570\\u91cf ${a} \\u8d85\\u8fc7\\u89e3\\u6790\\u4e0a\\u9650 ${r}`);let s=0;for(let e=0;e<t.stts.length;e+=2)s+=t.stts[e];if(s<a)throw new q(\"incomplete-sample-table\",`stts \\u53ea\\u63cf\\u8ff0\\u4e86 ${s} \\u4e2a\\u6837\\u672c\\uff08stsz \\u6709 ${a} \\u4e2a\\uff09\\uff1a\\u6837\\u672c\\u8868\\u4e0d\\u5b8c\\u6574`);i.dts=new Float64Array(a),i.dur=new Uint32Array(a);let l=0,o=0;for(let e=0;e<t.stts.length&&l<a;e+=2){let n=t.stts[e],r=t.stts[e+1];for(let e=0;e<n&&l<a;e++,l++)i.dts[l]=o,i.dur[l]=r,o+=r}if(i.cts=new Int32Array(a),t.ctts){l=0;for(let e=0;e<t.ctts.length&&l<a;e+=2){let n=t.ctts[e],r=t.ctts[e+1];for(let e=0;e<n&&l<a;e++,l++)i.cts[l]=r,r<0&&(i.hasNegativeCts=!0)}}if(i.size=new Uint32Array(a),t.stsz)for(l=0;l<a;l++)i.size[l]=t.stsz[l];else i.size.fill(t.stszConst);i.off=new Float64Array(a);let u=t.chunkOffsets.length,c=0;for(let e=0;e<u&&c<a;e++){let n=0;for(;n+1<t.stsc.length/3&&t.stsc[3*(n+1)]<=e+1;)n++;let r=t.stsc[3*n+1],s=t.chunkOffsets[e];for(let e=0;e<r&&c<a;e++,c++)i.off[c]=s,s+=i.size[c]}for(c<a&&(a=c,i.truncated=!0),l=0;l<a;l++)if(i.off[l]+i.size[l]>n){a=l,i.truncated=!0;break}if(a<=0)throw new q(\"offset-out-of-range\",\"\\u6837\\u672c\\u504f\\u79fb\\u8d85\\u51fa\\u6587\\u4ef6\\u5927\\u5c0f\\uff0c\\u6587\\u4ef6\\u53ef\\u80fd\\u4e0a\\u4f20\\u4e0d\\u5b8c\\u6574\");if(i.count=a,t.stss){i.sync=new Uint8Array(a);let e=[];for(let n=0;n<t.stss.length;n++){let r=t.stss[n]-1;r>=0&&r<a&&(i.sync[r]=1,e.push(r))}e.sort((e,t)=>e-t),i.syncList=Int32Array.from(e),e.length||(i.sync=null)}return i}isSync(e){return null===this.sync||1===this.sync[e]}ptsTicks(e){return this.dts[e]+this.cts[e]}endOffset(e){return this.off[e]+this.size[e]}indexAtTime(e,t){let n=t.toTicks(e),r=0,i=this.count-1,a=0;for(;r<=i;){let e=r+i>>1;this.dts[e]<=n?(a=e,r=e+1):i=e-1}return a}keyframeBefore(e,t){if(null===this.sync)return this.indexAtTime(e,t);let n=t.toTicks(e),r=this.syncList;if(!r.length)return 0;let i=0,a=r.length-1,s=0;for(;i<=a;){let e=i+a>>1;this.ptsTicks(r[e])<=n?(s=e,i=e+1):a=e-1}return r[s]}spanEnd(e,t,n,r){let i=this.dts[e]+t*r.timescale,a=e,s=0;for(;a<this.count&&(a===e||this.dts[a]<i&&s+this.size[a]<=n);)s+=this.size[a],a++;return a}},V={mediaTime:0,delay:0,complex:!1},W=class{constructor(e,t=V){o(this,\"timescale\",e),o(this,\"edit\",t)}toSec(e){return(e-this.edit.mediaTime)/this.timescale+this.edit.delay}toTicks(e){return Math.round((e-this.edit.delay)*this.timescale)+this.edit.mediaTime}get timestampOffset(){return this.edit.delay-this.edit.mediaTime/this.timescale}durationSec(e){return e/this.timescale}};function G(e,t,n,r){let i=e.getUint8(t),a=t+4,s=e.getUint32(a);a+=4;let l=0,o=0,u=!1,c=!1;for(let t=0;t<s&&a<n;t++){let t,n;1===i?(t=4294967296*e.getUint32(a)+e.getUint32(a+4),n=4294967296*e.getInt32(a+8)+e.getUint32(a+12),a+=20):(t=e.getUint32(a),n=e.getInt32(a+4),a+=12),-1!==n?u?c=!0:(o=Math.max(0,n),u=!0):u||(l+=t/(r||1e3))}return{mediaTime:o,delay:l,complex:c}}var Q=(e,t)=>String.fromCharCode(e.getUint8(t),e.getUint8(t+1),e.getUint8(t+2),e.getUint8(t+3));function*K(e,t,n){let r=t;for(;r+8<=n;){let t=e.getUint32(r),i=Q(e,r+4),a=8;if(1===t){if(r+16>n)return;t=4294967296*e.getUint32(r+8)+e.getUint32(r+12),a=16}else 0===t&&(t=n-r);if(t<a||r+t>n)return void(t>=a&&r+t>n&&(yield{type:i,start:r,size:n-r,header:a,end:n}));yield{type:i,start:r,size:t,header:a,end:r+t},r+=t}}function Y(e){if(!e)return 0;let t=e[0]/65536,n=e[1]/65536;return!isFinite(t)||!isFinite(n)||0===t&&0===n?0:(90*Math.round(180*Math.atan2(n,t)/Math.PI/90)%360+360)%360}function X(e,t,n,r,i){let a=null,s=0,l=0,o=0,u=0,c=0,d=0,h=21956,f=\"\",p=V,m=null,g={},y=[],b=!1;for(let t of K(e,n.start+n.header,n.end)){let n=t.start+t.header;if(\"tkhd\"===t.type){1===e.getUint8(n)?(s=e.getUint32(n+20),l=e.getUint32(n+88),o=e.getUint32(n+92),u=e.getUint16(n+48)/256):(s=e.getUint32(n+12),l=e.getUint32(n+76),o=e.getUint32(n+80),u=e.getUint16(n+36)/256);let t=1===e.getUint8(n)?52:40;a=[0,1,2,3,4,5,6,7,8].map(r=>e.getInt32(n+t+4*r))}else if(\"edts\"===t.type)for(let i of K(e,n,t.end))\"elst\"===i.type&&(p=G(e,i.start+i.header,i.end,r));else if(\"mdia\"===t.type)for(let r of K(e,n,t.end)){let t=r.start+r.header;if(\"mdhd\"===r.type)1===e.getUint8(t)?(c=e.getUint32(t+20),d=4294967296*e.getUint32(t+24)+e.getUint32(t+28),h=e.getUint16(t+32)):(c=e.getUint32(t+12),d=e.getUint32(t+16),h=e.getUint16(t+20));else if(\"hdlr\"===r.type)f=Q(e,t+8);else if(\"minf\"===r.type)for(let n of K(e,t,r.end))if(\"stbl\"===n.type)for(let t of K(e,n.start+n.header,n.end)){let n=t.start+t.header,r=t.end-n>=8?e.getUint32(n+4):0;switch(t.type){case\"stsd\":m=t;break;case\"stts\":g.stts=Z(e,n+8,r,t.end);break;case\"ctts\":{let i=e.getUint8(n),a=new Int32Array(2*Math.min(r,t.end-n-8>>3));for(let t=0;2*t<a.length;t++){a[2*t]=e.getUint32(n+8+8*t);let r=e.getUint32(n+12+8*t);a[2*t+1]=1===i?e.getInt32(n+12+8*t):r>=2147483648?r-4294967296:r}g.ctts=a;break}case\"stsc\":{let i=Math.min(r,(t.end-n-8)/12|0),a=new Uint32Array(3*i);for(let t=0;t<i;t++)a[3*t]=e.getUint32(n+8+12*t),a[3*t+1]=e.getUint32(n+12+12*t),a[3*t+2]=e.getUint32(n+16+12*t);g.stsc=a;break}case\"stsz\":{b=!0;let r=e.getUint32(n+4),i=e.getUint32(n+8);if(g.stszConst=r,g.sampleCount=i,!r){let r=Math.min(i,t.end-n-12>>2);r<i&&y.push(`stsz \\u88ab\\u622a\\u65ad\\uff1a${r}/${i}`);let a=new Uint32Array(i);for(let t=0;t<r;t++)a[t]=e.getUint32(n+12+4*t);g.stsz=a,r<i&&(g.sampleCount=r)}break}case\"stco\":case\"co64\":{let i=\"co64\"===t.type,a=Math.min(r,(t.end-n-8)/(i?8:4)|0),s=new Float64Array(a);for(let t=0;t<a;t++)s[t]=i?4294967296*e.getUint32(n+8+8*t)+e.getUint32(n+12+8*t):e.getUint32(n+8+4*t);g.chunkOffsets=s;break}case\"stss\":g.stss=J(e,n+8,r,t.end);break;case\"stz2\":y.push(\"\\u4e0d\\u652f\\u6301 stz2\\uff08\\u7d27\\u51d1\\u6837\\u672c\\u5927\\u5c0f\\uff09\")}}}}if(!m||!b)return null;if(!g.stts||!g.stsc||!g.chunkOffsets)throw new q(\"incomplete-sample-table\",`\\u8f68\\u9053 ${s} \\u7f3a\\u5c11 stts / stsc / stco\\uff1a\\u6837\\u672c\\u8868\\u4e0d\\u5b8c\\u6574`);let v,k=new W(c||1e3,p);try{v=H.build({stts:g.stts,ctts:g.ctts||null,cttsSigned:!0,stsc:g.stsc,stszConst:g.stszConst||0,stsz:g.stsz||null,sampleCount:g.sampleCount||0,chunkOffsets:g.chunkOffsets,stss:g.stss||null},i)}catch(e){if(e instanceof q&&\"empty-sample-table\"===e.code)return null;throw e}v.truncated&&y.push(\"\\u6837\\u672c\\u504f\\u79fb\\u8d85\\u51fa\\u6587\\u4ef6\\u5927\\u5c0f\\uff1a\\u53ea\\u80fd\\u64ad\\u653e\\u6587\\u4ef6\\u4e2d\\u5b58\\u5728\\u7684\\u524d\\u4e00\\u90e8\\u5206\"),p.complex&&y.push(\"\\u7f16\\u8f91\\u5217\\u8868\\u5305\\u542b\\u591a\\u4e2a\\u7247\\u6bb5\\uff1a\\u4ec5\\u5e94\\u7528\\u7b2c\\u4e00\\u4e2a\");let w=function(e,t,n){let r=e=>({fourcc:e,family:\"unknown\",codec:e}),i=[...K(e,t.start+t.header+8,t.end)][0];if(!i)return{codec:r(\"\"),width:0,height:0,channels:0,sampleRate:0};let a=i.type,s=i.start+i.header,l=t=>new Uint8Array(e.buffer,e.byteOffset+t.start+t.header,t.size-t.header);if(\"vide\"===n){let t=e.getUint16(s+24),n=e.getUint16(s+26),o=null,u=[...K(e,s+78,i.end)];for(let e of u)\"colr\"===e.type&&(o=T(l(e)));let c=null;for(let e of u)\"avcC\"===e.type?c=M(l(e),a,o):\"hvcC\"===e.type?c=z(l(e),a,o):\"av1C\"===e.type?c=A(l(e),o):\"vpcC\"===e.type&&(c=N(l(e),a,o));return c||(c=\"dvh1\"===a||\"dvhe\"===a?{...r(a),family:\"hevc\",profile:\"Dolby Vision\",codec:a}:r(a)),{codec:c,width:t,height:n,channels:0,sampleRate:0}}if(\"soun\"===n){let t=e.getUint16(s+8),n=e.getUint16(s+16),o=e.getUint32(s+24)>>>16,u=s+28;1===t?u+=16:2===t&&(u+=36);let c=r(a),d=n;for(let t of K(e,u,i.end))if(\"esds\"===t.type)c=R(L(l(t)));else if(\"dOps\"===t.type){let e=F(l(t));c=e.info,d=e.channels,o=e.sampleRate}return\"unknown\"===c.family&&(\"ac-3\"===a?c={fourcc:a,family:\"ac3\",codec:\"ac-3\"}:\"ec-3\"===a?c={fourcc:a,family:\"eac3\",codec:\"ec-3\"}:\"fLaC\"===a?c={fourcc:a,family:\"flac\",codec:\"flac\"}:\".mp3\"===a?c={fourcc:a,family:\"mp3\",codec:\"mp3\"}:\"Opus\"===a&&(c={fourcc:a,family:\"opus\",codec:\"opus\"})),{codec:c,width:0,height:0,channels:d,sampleRate:o}}return{codec:r(a),width:0,height:0,channels:0,sampleRate:0}}(e,m,f),S=\"vide\"===f?\"video\":\"soun\"===f?\"audio\":\"other\",x=0;for(let e=0;e<v.count;e++)x+=v.size[e];let E=c?d/c:0;return{info:{id:s,kind:S,timescale:c,duration:E,language:String.fromCharCode(96+(h>>10&31),96+(h>>5&31),96+(31&h)),width:w.width||l>>>16,height:w.height||o>>>16,channels:w.channels,sampleRate:w.sampleRate,bitrate:E?Math.round(8*x/E):0,sampleCount:v.count,codec:w.codec,rotation:Y(a)},index:v,time:k,edit:p,stsdRaw:t.slice(m.start,m.end),handler:f,tkhdWidth:l,tkhdHeight:o,matrix:a,rotation:Y(a),volume:u,language:h,warnings:y}}function Z(e,t,n,r){let i=Math.min(n,r-t>>3),a=new Uint32Array(2*i);for(let n=0;n<2*i;n++)a[n]=e.getUint32(t+4*n);return a}function J(e,t,n,r){let i=Math.min(n,r-t>>2),a=new Uint32Array(i);for(let n=0;n<i;n++)a[n]=e.getUint32(t+4*n);return a}var ee=class{constructor(e){o(this,\"loader\",e),o(this,\"info\"),o(this,\"moov\"),o(this,\"byId\",new Map),o(this,\"warnings\",[])}async init(){let e=this.loader.getFileInfo().size;if(e<16)throw new q(\"file-too-small\",\"\\u6587\\u4ef6\\u592a\\u5c0f\\uff0c\\u4e0d\\u662f\\u6709\\u6548\\u7684\\u5a92\\u4f53\\u6587\\u4ef6\");let t=await this.loader.readRange(0,Math.min(e,4096)-1,{priority:0});this.sniff(t);let n=0,r=!1,i=-1,a=0,s=[];for(let t=0;t<64&&n+8<=e;t++){let t=await this.loader.readRange(n,Math.min(e,n+16)-1,{priority:0}),l=new DataView(t.buffer,t.byteOffset,t.byteLength),o=l.getUint32(0),u=Q(l,4);if(1===o){if(t.byteLength<16)break;o=4294967296*l.getUint32(8)+l.getUint32(12)}else 0===o&&(o=e-n);if(o<8)throw new q(\"bad-box\",`\\u4f4d\\u4e8e ${n} \\u7684\\u76d2\\u5b50\\u957f\\u5ea6\\u65e0\\u6548\\uff1a\\u6587\\u4ef6\\u53ef\\u80fd\\u635f\\u574f`);if(\"ftyp\"===u){let t=await this.loader.readRange(n+8,Math.min(e,n+Math.min(o,256))-1,{priority:0}),r=new DataView(t.buffer,t.byteOffset,t.byteLength);s=[Q(r,0)];for(let e=8;e+4<=t.byteLength;e+=4)s.push(Q(r,e))}else if(\"mdat\"===u)r=!0;else{if(\"moov\"===u){i=n,a=Math.min(o,e-n);break}if(\"moof\"===u)throw new q(\"fragmented-mp4\",\"\\u5206\\u7247 MP4\\uff08fMP4\\uff09\\u6682\\u4e0d\\u652f\\u6301\\uff1a\\u8bf7\\u4f7f\\u7528\\u666e\\u901a MP4\\uff08moov \\u4f4d\\u4e8e\\u6587\\u4ef6\\u5934\\u6216\\u6587\\u4ef6\\u5c3e\\uff09\")}n+=o}if(i<0)throw new q(\"no-moov\",\"\\u6ca1\\u6709\\u627e\\u5230 moov\\uff1a\\u6587\\u4ef6\\u4e0d\\u5b8c\\u6574\\uff08\\u4e0a\\u4f20\\u4e2d\\u65ad\\uff09\\u6216\\u4e0d\\u662f MP4 / MOV / M4A \\u5bb9\\u5668\");if(a>33554432)throw new q(\"moov-too-large\",`moov \\u76d2\\u5b50 ${(a/1048576).toFixed(1)}MB \\u8d85\\u8fc7\\u89e3\\u6790\\u4e0a\\u9650 32MB`);let l=await this.loader.readRange(i,i+a-1,{priority:0});if(this.moov=function(e,t){let n=new DataView(e.buffer,e.byteOffset,e.byteLength),r=[...K(n,0,e.byteLength)][0];if(!r||\"moov\"!==r.type)throw new q(\"bad-moov\",\"moov \\u76d2\\u5b50\\u65e0\\u6548\");let i=1e3,a=0,s=!1,l=[];for(let o of K(n,r.start+r.header,r.end))if(\"mvhd\"===o.type){let e=o.start+o.header;1===n.getUint8(e)?(i=n.getUint32(e+20),a=4294967296*n.getUint32(e+24)+n.getUint32(e+28)):(i=n.getUint32(e+12),a=n.getUint32(e+16))}else if(\"mvex\"===o.type)s=!0;else if(\"trak\"===o.type&&l.length<32){let r=X(n,e,o,i,t);r&&l.push(r)}if(!l.length)throw new q(\"no-tracks\",\"\\u6587\\u4ef6\\u4e2d\\u6ca1\\u6709\\u53ef\\u89e3\\u6790\\u7684\\u97f3\\u89c6\\u9891\\u8f68\\u9053\");return{timescale:i,duration:i?a/i:0,tracks:l,fragmented:s}}(l,e),this.moov.fragmented)throw new q(\"fragmented-mp4\",\"\\u5206\\u7247 MP4\\uff08fMP4\\uff09\\u6682\\u4e0d\\u652f\\u6301\");for(let e of this.moov.tracks)this.byId.set(e.info.id,e),this.warnings.push(...e.warnings);return this.info={duration:this.moov.duration||Math.max(0,...this.moov.tracks.map(e=>e.info.duration)),brands:s,fileSize:e,moovOffset:i,moovSize:a,moovAtEnd:r,tracks:this.moov.tracks.map(e=>e.info),fragmented:!1},this.info}sniff(e){if(26===e[0]&&69===e[1]&&223===e[2]&&163===e[3])throw new q(\"container-unsupported\",\"\\u6587\\u4ef6\\u662f Matroska / WebM \\u5bb9\\u5668\\uff08MKV\\uff09\\u30020.1.5(b2) \\u7684\\u89e3\\u6790\\u5668\\u53ea\\u652f\\u6301 MP4 / MOV / M4A\\uff0c\\u8bf7\\u4e0b\\u8f7d\\u540e\\u7528\\u672c\\u5730\\u64ad\\u653e\\u5668\\u6253\\u5f00\",!1);if(73===e[0]&&68===e[1]&&51===e[2])throw new q(\"container-unsupported\",\"\\u6587\\u4ef6\\u662f MP3 / ID3 \\u97f3\\u9891\\uff0c\\u8bf7\\u4f7f\\u7528\\u539f\\u751f\\u97f3\\u9891\\u9884\\u89c8\",!1);if(82===e[0]&&73===e[1]&&70===e[2]&&70===e[3])throw new q(\"container-unsupported\",\"\\u6587\\u4ef6\\u662f RIFF \\u5bb9\\u5668\\uff08AVI / WAV\\uff09\\uff0c\\u4e0d\\u53d7 MP4 \\u89e3\\u6790\\u5668\\u652f\\u6301\",!1);let t=String.fromCharCode(e[4],e[5],e[6],e[7]);if(![\"ftyp\",\"moov\",\"mdat\",\"free\",\"wide\",\"skip\",\"pnot\",\"junk\",\"styp\",\"uuid\"].includes(t))throw new q(\"not-mp4\",`\\u4e0d\\u662f MP4 / MOV \\u6587\\u4ef6\\uff08\\u9996\\u4e2a\\u76d2\\u5b50 \"${t.replace(/[^\\x20-\\x7e]/g,\"?\")}\"\\uff09`,!1)}get tracks(){return this.moov.tracks}getTrack(e){let t=this.byId.get(e);if(!t)throw new q(\"no-track\",`\\u8f68\\u9053 ${e} \\u4e0d\\u5b58\\u5728`);return t}firstTrack(e){return this.moov.tracks.find(t=>t.info.kind===e)}async readSamples(e,t,n,r={}){let i=this.getTrack(e),a=i.index;n=Math.min(n,a.count);let s=[],l=t;for(;l<n;){let t=l,o=a.endOffset(l);for(;t+1<n&&a.off[t+1]>=a.off[t]&&a.off[t+1]-o<=524288;)t++,o=Math.max(o,a.endOffset(t));let u=a.off[l],c=await this.loader.readRange(u,o-1,{priority:r.priority??1,generation:r.generation,signal:r.signal});if(c.byteLength<o-u)throw new q(\"short-read\",\"\\u8bfb\\u53d6\\u5230\\u7684\\u6837\\u672c\\u6570\\u636e\\u4e0d\\u8db3\\uff08\\u6587\\u4ef6\\u88ab\\u622a\\u65ad\\uff1f\\uff09\",!0);for(let n=l;n<=t;n++){let t=a.off[n]-u;s.push({trackId:e,timestamp:i.time.toSec(a.ptsTicks(n)),dts:i.time.toSec(a.dts[n]),duration:a.dur[n]/i.info.timescale,isKeyFrame:a.isSync(n),offset:a.off[n],data:c.slice(t,t+a.size[n])})}l=t+1}return s}prefetchSamples(e,t,n,r,i){let a=this.getTrack(e).index;if(t>=(n=Math.min(n,a.count)))return;let s=a.off[t],l=a.endOffset(n-1);l-s>16777216||this.loader.prefetch(s,l-1,{priority:r,generation:i})}},te=0;function ne(e=\"pg\"){te=(te+1)%16777215;let t=Math.floor(1048575*Math.random()).toString(36);return`${e}${Date.now().toString(36)}${te.toString(36)}${t}`.slice(0,40)}var re=class{constructor(e=300){o(this,\"max\",e),o(this,\"items\",[])}push(e){let t={sessionId:\"\",seekGeneration:0,fileId:\"\",range:\"\",status:0,contentRange:\"\",contentLength:\"\",receivedBytes:0,outputBytes:0,ms:0,cache:\"\",fallbackFull:!1,cancelled:!1,error:\"\",priority:0,attempt:0,at:Date.now(),...e};this.items.push(t),this.items.length>this.max&&this.items.shift()}recent(e=50){return this.items.slice(-e)}clear(){this.items=[]}get size(){return this.items.length}},ie=class e{constructor(t){o(this,\"trace\",new re),o(this,\"t0\",ae()),o(this,\"openAt\",ae()),o(this,\"bufferingSince\",null),o(this,\"seekSince\",new Map),o(this,\"metrics\"),this.metrics=e.blank(t)}static blank(e){return{sessionId:e,backend:\"\",state:\"idle\",codec:\"\",initMs:null,metadataMs:null,firstFrameMs:null,clickToPlayMs:null,firstBufferingMs:null,bufferingCount:0,bufferingTotalMs:0,seekCount:0,seekRecoveryMs:[],decodeFailures:0,droppedFrames:0,backendSwitches:0,recoveries:0,playRejected:\"\",events:[]}}markOpen(){this.t0=this.openAt=ae(),this.mark(\"open\")}mark(e){let t=this.metrics.events;t.push({t:Math.round(ae()-this.t0),name:e}),t.length>200&&t.shift()}once(e){null===this.metrics[e]&&(this.metrics[e]=Math.round(ae()-this.openAt),this.mark(e))}setState(e){this.metrics.state=e,this.mark(\"state:\"+e)}bufferingStart(){null===this.bufferingSince&&(this.bufferingSince=ae(),this.metrics.bufferingCount++,this.once(\"firstBufferingMs\"))}bufferingEnd(){null!==this.bufferingSince&&(this.metrics.bufferingTotalMs+=Math.round(ae()-this.bufferingSince),this.bufferingSince=null)}seekStart(e){this.metrics.seekCount++,this.seekSince.set(e,ae())}seekDone(e){let t=this.seekSince.get(e);if(void 0!==t){this.seekSince.delete(e),this.metrics.seekRecoveryMs.push(Math.round(ae()-t)),this.metrics.seekRecoveryMs.length>50&&this.metrics.seekRecoveryMs.shift();for(let t of[...this.seekSince.keys()])t<e&&this.seekSince.delete(t)}}};function ae(){return typeof performance<\"u\"?performance.now():Date.now()}var se=class extends Error{constructor(e,t,n={}){super(t),o(this,\"kind\"),o(this,\"retriable\"),o(this,\"status\"),o(this,\"retryAfterMs\"),o(this,\"code\"),this.kind=e,this.code=e,this.name=\"aborted\"===e||\"preempted\"===e||\"destroyed\"===e?\"AbortError\":\"LoaderError\",this.retriable=!!n.retriable,this.status=n.status||0,this.retryAfterMs=n.retryAfterMs||0}},le=/^bytes (\\d+)-(\\d+)\\/(\\d+|\\*)$/,oe=class{constructor(e,t={}){o(this,\"url\",e),o(this,\"label\"),o(this,\"fetchImpl\"),o(this,\"timeoutMs\"),this.fetchImpl=t.fetchImpl||((...e)=>fetch(...e)),this.timeoutMs=t.timeoutMs??3e4,this.label=e.replace(/[?#].*$/,\"\")}async fetchRange(e,t,n){let r=new AbortController,i=!1,a=()=>r.abort();if(n.signal.aborted)throw new se(\"aborted\",\"\\u8bf7\\u6c42\\u5df2\\u53d6\\u6d88\");n.signal.addEventListener(\"abort\",a,{once:!0});let s=setTimeout(()=>{i=!0,r.abort()},this.timeoutMs);try{let a;try{a=await this.fetchImpl(this.url,{headers:{Range:`bytes=${e}-${t}`,\"X-Gp-Req\":n.requestId,\"X-Gp-Session\":n.sessionId,\"X-Gp-Seek\":String(n.generation)},signal:r.signal,credentials:\"same-origin\"})}catch(e){throw this.classify(e,n.signal,i)}let s=a.headers.get(\"X-Gp-Cache\")||\"\",l=a.headers.get(\"Content-Length\")||\"\",o=a.headers.get(\"Content-Range\")||\"\";if(416===a.status)throw this.drop(a),new se(\"range-not-satisfiable\",\"Range \\u8d85\\u51fa\\u6587\\u4ef6\\u8303\\u56f4 (416)\",{status:416});if(206===a.status){let r=le.exec(o.trim());if(!r)throw this.drop(a),new se(\"range-mismatch\",\"206 \\u54cd\\u5e94\\u7f3a\\u5c11\\u5408\\u6cd5\\u7684 Content-Range\",{status:206,retriable:!0});let u,c=+r[1],d=+r[2],h=\"*\"===r[3]?-1:+r[3];if(c!==e||d<c||d>t||h<0||d>=h)throw this.drop(a),new se(\"range-mismatch\",`Content-Range ${o} \\u4e0e\\u8bf7\\u6c42 bytes=${e}-${t} \\u4e0d\\u7b26`,{status:206,retriable:!0});try{u=await a.arrayBuffer()}catch(e){throw this.classify(e,n.signal,i)}let f=d-c+1;if(u.byteLength!==f||l&&+l!==f)throw new se(\"length-mismatch\",`\\u671f\\u671b ${f} \\u5b57\\u8282\\uff0c\\u5b9e\\u9645 ${u.byteLength}\\uff08Content-Length ${l||\"\\u65e0\"}\\uff09`,{status:206,retriable:!0});return{data:new Uint8Array(u),start:c,total:h,status:206,contentRange:o,contentLength:l,received:u.byteLength,discarded:0,fallbackFull:!1,serverCache:s}}if(200===a.status)return await this.readFullFallback(a,e,t,l,n,i,s);this.drop(a);let u=parseInt(a.headers.get(\"Retry-After\")||\"0\",10),c=a.status>=500||404===a.status||408===a.status||429===a.status;throw new se(\"http\",`HTTP ${a.status}`,{status:a.status,retriable:c,retryAfterMs:u>0?1e3*Math.min(u,10):0})}finally{clearTimeout(s),n.signal.removeEventListener(\"abort\",a)}}async readFullFallback(e,t,n,r,i,a,s){if(t>33554432||!e.body)throw this.drop(e),new se(\"range-ignored\",\"\\u670d\\u52a1\\u5668\\u5ffd\\u7565\\u4e86 Range\\uff0c\\u4e14\\u76ee\\u6807\\u4f4d\\u7f6e\\u8fc7\\u8fdc\\uff0c\\u653e\\u5f03\\u6574\\u6587\\u4ef6\\u56de\\u9000\",{status:200});let l=n-t+1,o=new Uint8Array(l),u=0,c=0,d=0,h=e.body.getReader();try{for(;c<l;){let{done:e,value:n}=await h.read();if(e)break;d+=n.byteLength;let r=n;if(u<t){let e=Math.min(t-u,r.byteLength);u+=e,r=r.subarray(e)}if(r.byteLength){let e=Math.min(l-c,r.byteLength);o.set(r.subarray(0,e),c),c+=e}}}catch(e){throw this.classify(e,i.signal,a)}finally{try{await h.cancel()}catch{}}let f=r?+r:t+c;return{data:o.subarray(0,c),start:t,total:f,status:200,contentRange:\"\",contentLength:r,received:d,discarded:Math.min(d,t),fallbackFull:!0,serverCache:s}}drop(e){try{e.body?.cancel().catch(()=>{})}catch{}}classify(e,t,n){if(e instanceof se)return e;if(n)return new se(\"timeout\",\"\\u8bf7\\u6c42\\u8d85\\u65f6\",{retriable:!0});if(t.aborted)return new se(\"aborted\",\"\\u8bf7\\u6c42\\u5df2\\u53d6\\u6d88\");let r=String(e?.message||e);return/http2|http\\/2|protocol/i.test(r)?new se(\"http2\",\"HTTP/2 \\u534f\\u8bae\\u9519\\u8bef\\uff1a\"+r,{retriable:!0}):new se(\"network\",\"AbortError\"===e?.name?\"\\u8fde\\u63a5\\u88ab\\u4e2d\\u65ad\":\"\\u7f51\\u7edc\\u9519\\u8bef\\uff1a\"+r,{retriable:!0})}},ue=class{constructor(e,t=0){o(this,\"blob\",e),o(this,\"latencyMs\",t),o(this,\"label\",\"blob\")}async fetchRange(e,t,n){if(n.signal.aborted)throw new se(\"aborted\",\"\\u8bf7\\u6c42\\u5df2\\u53d6\\u6d88\");this.latencyMs&&await new Promise((e,t)=>{let r=setTimeout(e,this.latencyMs);n.signal.addEventListener(\"abort\",()=>{clearTimeout(r),t(new se(\"aborted\",\"\\u8bf7\\u6c42\\u5df2\\u53d6\\u6d88\"))},{once:!0})});let r=this.blob.size;if(e>=r)throw new se(\"range-not-satisfiable\",\"Range \\u8d85\\u51fa\\u6587\\u4ef6\\u8303\\u56f4\",{status:416});let i=Math.min(t,r-1),a=new Uint8Array(await this.blob.slice(e,i+1).arrayBuffer());return{data:a,start:e,total:r,status:206,contentRange:`bytes ${e}-${i}/${r}`,contentLength:String(a.length),received:a.length,discarded:0,fallbackFull:!1,serverCache:\"\"}}},ce=class{constructor(){o(this,\"flights\",[]),o(this,\"refs\",0),o(this,\"aborted\",!1),o(this,\"priority\",99),o(this,\"abortImpl\",null),o(this,\"setPriorityImpl\",null)}},de=class{constructor(){o(this,\"map\",new Map),o(this,\"joined\",0)}get size(){return this.map.size}find(e){return this.map.get(e)}createGroup(e){let t=new ce;for(let n of e){let e,r,i=new Promise((t,n)=>{e=t,r=n});i.catch(()=>{});let a={key:n,promise:i,resolve:e,reject:r,refs:0,settled:!1,group:t};t.flights.push(a),this.map.set(n,a)}return t}join(e,t=!1){e.refs++,e.group.refs++,t&&this.joined++}leave(e){e.refs<=0||(e.refs--,e.group.refs--,e.group.refs<=0&&!e.group.aborted&&e.group.flights.some(e=>!e.settled)&&this.abortGroup(e.group))}settle(e,t){e.settled||(e.settled=!0,this.map.get(e.key)===e&&this.map.delete(e.key),e.resolve(t))}fail(e,t){e.settled||(e.settled=!0,this.map.get(e.key)===e&&this.map.delete(e.key),e.reject(t))}abortGroup(e,t){if(!e.aborted){e.aborted=!0;for(let t of e.flights)this.map.get(t.key)===t&&this.map.delete(t.key);if(e.abortImpl?.(),t)for(let n of e.flights)this.fail(n,t)}}clear(){for(let e of[...this.map.values()])this.abortGroup(e.group);this.map.clear()}},he=class{constructor(e){o(this,\"limit\",e),o(this,\"map\",new Map),o(this,\"bytes\",0)}get(e){let t=this.map.get(e);return t&&(this.map.delete(e),this.map.set(e,t)),t}set(e,t){let n=this.map.get(e);n&&(this.bytes-=n.byteLength,this.map.delete(e)),this.map.set(e,t),this.bytes+=t.byteLength,this.trimTo(this.limit)}trimTo(e){for(let t of this.map.keys()){if(this.bytes<=e)break;let n=this.map.get(t);this.map.delete(t),this.bytes-=n.byteLength}}trim(e){this.trimTo(Math.floor(this.limit*e))}dropPrefix(e){for(let t of[...this.map.keys()])t.startsWith(e)&&(this.bytes-=this.map.get(t).byteLength,this.map.delete(t))}clear(){this.map.clear(),this.bytes=0}get count(){return this.map.size}},fe=(e,t)=>new Promise((n,r)=>{if(t.aborted)return r(new se(\"aborted\",\"\\u5df2\\u53d6\\u6d88\"));let i=setTimeout(()=>{t.removeEventListener(\"abort\",a),n()},e),a=()=>{clearTimeout(i),r(new se(\"aborted\",\"\\u5df2\\u53d6\\u6d88\"))};t.addEventListener(\"abort\",a,{once:!0})}),pe=class{constructor(e){o(this,\"o\",e),o(this,\"stats\",{upstreamReceivedBytes:0,usefulBytes:0,discardedBytes:0,downstreamBytes:0,requests:0,rangeRequests:0,status206:0,status200Fallback:0,cacheHits:0,coalesced:0,cancelled:0,retries:0,http2Errors:0,networkErrors:0,failures:0,inflight:0,queued:0,cacheBytes:0,cacheLimit:0}),o(this,\"total\",-1),o(this,\"blockSize\"),o(this,\"maxRun\"),o(this,\"maxRetries\"),o(this,\"retryBase\"),o(this,\"table\",new de),o(this,\"consumers\",new Set),o(this,\"destroyed\",!1),o(this,\"currentGen\",0),this.blockSize=e.blockSize||1048576,this.maxRun=e.maxRunBlocks||4,this.maxRetries=e.maxRetries??5,this.retryBase=e.retryBaseMs??400,this.okStreak=0,this.baseConc=e.scheduler?e.scheduler.concurrency:4}key(e){return`v4|${this.o.fileKey}|${this.total}|${e}`}async probe(e){let t=new AbortController,n=()=>t.abort();e.addEventListener(\"abort\",n,{once:!0});try{let e=await this.fetchWithRetry(0,this.blockSize-1,t.signal,0,0);this.total=e.total;let n=Math.min(this.blockSize,e.total);return e.data.byteLength>=n&&this.o.store.set(this.key(0),e.data.slice(0,n)),e}finally{e.removeEventListener(\"abort\",n)}}cancelObsolete(e){this.currentGen=Math.max(this.currentGen,e);for(let t of[...this.consumers])void 0!==t.generation&&t.generation<e&&t.cancel(new se(\"aborted\",\"\\u5df2\\u88ab\\u66f4\\u65b0\\u7684 Seek \\u53d6\\u4ee3\"))}read(e,t,n={}){if(this.destroyed)return Promise.reject(new se(\"destroyed\",\"\\u52a0\\u8f7d\\u5668\\u5df2\\u9500\\u6bc1\"));if(this.total<0)return Promise.reject(new se(\"network\",\"\\u6587\\u4ef6\\u5c1a\\u672a\\u6253\\u5f00\"));let r=Math.min(t,this.total-1);if(e<0||e>r)return Promise.resolve(new Uint8Array(0));let i=n.priority??1,a=this.blockSize,s=Math.floor(e/a),l=Math.floor(r/a);return new Promise((t,o)=>{let u={generation:n.generation,flights:[],done:!1,cancel:e=>{if(!u.done){u.done=!0,this.consumers.delete(u),this.stats.cancelled++;for(let e of u.flights)this.table.leave(e);n.signal?.removeEventListener(\"abort\",c),o(e)}}},c=()=>u.cancel(new se(\"aborted\",\"\\u8bf7\\u6c42\\u5df2\\u53d6\\u6d88\"));if(n.signal){if(n.signal.aborted)return o(new se(\"aborted\",\"\\u8bf7\\u6c42\\u5df2\\u53d6\\u6d88\"));n.signal.addEventListener(\"abort\",c,{once:!0})}this.consumers.add(u);let d=new Array(l-s+1),h=[];for(let e=s;e<=l;e++){let t=this.o.store.get(this.key(e));if(t){this.stats.cacheHits++,d[e-s]=t;continue}let n=this.table.find(this.key(e));n?(this.table.join(n,!0),this.stats.coalesced++,u.flights.push(n),d[e-s]=n,n.group.setPriorityImpl?.(i)):h.push(e)}for(let e=0;e<h.length;){let t=e;for(;t+1<h.length&&h[t+1]===h[t]+1&&t+1-e<this.maxRun;)t++;let r=h.slice(e,t+1),a=this.table.createGroup(r.map(e=>this.key(e)));a.flights.forEach((e,t)=>{this.table.join(e),u.flights.push(e),d[r[t]-s]=e}),this.launch(a,r,i,n.generation??0),e=t+1}Promise.all(d.map(e=>e instanceof Uint8Array?e:e.promise)).then(i=>{if(u.done)return;u.done=!0,this.consumers.delete(u),n.signal?.removeEventListener(\"abort\",c);for(let e of u.flights)this.table.leave(e);let l=new Uint8Array(r-e+1),o=0;for(let t=0;t<i.length;t++){let n=(s+t)*a,u=Math.max(e,n)-n,c=Math.min(r+1,n+i[t].byteLength)-n,d=i[t].subarray(u,c);l.set(d,o),o+=d.byteLength}n.background||(this.stats.usefulBytes+=l.byteLength),t(l)},e=>{if(!u.done){u.done=!0,this.consumers.delete(u),n.signal?.removeEventListener(\"abort\",c);for(let e of u.flights)this.table.leave(e);o(e)}})})}launch(e,t,n,r){e.priority=n;let i=this.o.scheduler.schedule(n=>this.runGroup(e,t,n,r),n);e.abortImpl=()=>i.cancel(\"aborted\"),e.setPriorityImpl=t=>{t<e.priority&&(e.priority=t,i.setPriority(t))},i.promise.catch(t=>{for(let n of e.flights)this.table.fail(n,t)})}async runGroup(e,t,n,r){let i=this.blockSize,a=t[0],s=t[t.length-1];for(;a<=s;){if(e.aborted&&n.aborted)throw new se(\"aborted\",\"\\u5df2\\u53d6\\u6d88\");let l=a*i,o=Math.min((s+1)*i,this.total)-1,u=await this.fetchWithRetry(l,o,n,e.priority,r),c=0,d=a;for(;c<u.data.byteLength&&d<=s;){let n=Math.min((d+1)*i,this.total)-d*i;if(u.data.byteLength-c<n)break;let r=u.data.slice(c,c+n);this.o.store.set(this.key(d),r),this.table.settle(e.flights[d-t[0]],r),c+=n,d++}if(d===a)throw new se(\"empty-response\",\"\\u670d\\u52a1\\u5668\\u8fd4\\u56de\\u7684\\u6570\\u636e\\u4e0d\\u8db3\\u4e00\\u4e2a\\u5b8c\\u6574\\u5757\",{retriable:!1});a=d}}async fetchWithRetry(e,t,n,r,i){let a=0;for(;;){let s=ne(\"pg\"),l=Date.now();this.stats.requests++,this.stats.rangeRequests++;try{let o=await this.o.source.fetchRange(e,t,{signal:n,requestId:s,sessionId:this.o.sessionId,generation:i});return this.noteOk(),206===o.status&&this.stats.status206++,o.fallbackFull&&this.stats.status200Fallback++,this.stats.upstreamReceivedBytes+=o.received,this.stats.downstreamBytes+=o.received,this.stats.discardedBytes+=o.discarded,\"hit\"===o.serverCache&&this.stats.cacheHits++,this.o.trace.push({requestId:s,sessionId:this.o.sessionId,seekGeneration:i,fileId:this.o.fileKey,range:`${e}-${t}`,status:o.status,contentRange:o.contentRange,contentLength:o.contentLength,receivedBytes:o.received,outputBytes:o.data.byteLength,ms:Date.now()-l,cache:o.serverCache||\"\",fallbackFull:o.fallbackFull,priority:r,attempt:a}),o}catch(o){let u=o instanceof se?o:new se(\"network\",String(o?.message||o),{retriable:!0}),c=\"aborted\"===u.kind||\"preempted\"===u.kind||\"destroyed\"===u.kind;if(\"http2\"===u.kind?this.stats.http2Errors++:(\"network\"===u.kind||\"timeout\"===u.kind)&&this.stats.networkErrors++,this.o.trace.push({requestId:s,sessionId:this.o.sessionId,seekGeneration:i,fileId:this.o.fileKey,range:`${e}-${t}`,status:u.status,ms:Date.now()-l,cancelled:c,error:u.kind,priority:r,attempt:a}),c||n.aborted)throw c?u:new se(\"aborted\",\"\\u5df2\\u53d6\\u6d88\");if(!u.retriable||a>=this.maxRetries)throw this.stats.failures++,u;a++,this.stats.retries++,\"http\"===u.kind&&(u.status>=500||429===u.status)&&this.noteCongestion();let d=u.retryAfterMs||Math.min(6e3,this.retryBase*2**(a-1))*(.7+.6*Math.random());await fe(d,n)}}}noteOk(){let e=this.o.scheduler;++this.okStreak>=24&&e.concurrency<this.baseConc&&(e.setConcurrency(e.concurrency+1),this.okStreak=0)}noteCongestion(){let e=this.o.scheduler;this.okStreak=0,e.concurrency>2&&e.setConcurrency(e.concurrency-1)}snapshot(){let e=this.o.scheduler.stats;return{...this.stats,inflight:e.running,queued:e.queued,cacheBytes:this.o.store.bytes,cacheLimit:this.o.store.limit}}destroy(){if(this.destroyed)return;this.destroyed=!0;let e=new se(\"destroyed\",\"\\u52a0\\u8f7d\\u5668\\u5df2\\u9500\\u6bc1\");for(let t of[...this.consumers])t.cancel(e);this.table.clear(),this.o.store.trim(.25)}},me=class{constructor(e=6){o(this,\"concurrency\",e),o(this,\"queue\",[]),o(this,\"running\",new Set),o(this,\"seq\",0),o(this,\"preempted\",0)}setConcurrency(e){this.concurrency=Math.max(1,e),this.pump()}get stats(){return{running:this.running.size,queued:this.queue.length,concurrency:this.concurrency,preempted:this.preempted}}schedule(e,t){let n,r,i=new Promise((e,t)=>{n=e,r=t});i.catch(()=>{});let a={run:e,priority:t,seq:++this.seq,state:\"queued\",ctrl:null,resolve:n,reject:r,abortKind:\"aborted\"};return this.queue.push(a),t<=2&&this.preemptFor(),this.pump(),{promise:i,get priority(){return a.priority},get state(){return a.state},setPriority:e=>{e<a.priority&&\"done\"!==a.state&&(a.priority=e,\"queued\"===a.state&&(e<=2&&this.preemptFor(),this.pump()))},cancel:(e=\"aborted\")=>this.cancel(a,e)}}cancel(e,t){if(\"done\"!==e.state){if(\"queued\"===e.state)return this.queue=this.queue.filter(t=>t!==e),e.state=\"done\",void e.reject(new se(t,\"preempted\"===t?\"\\u88ab\\u66f4\\u9ad8\\u4f18\\u5148\\u7ea7\\u8bf7\\u6c42\\u62a2\\u5360\":\"\\u8bf7\\u6c42\\u5df2\\u53d6\\u6d88\"));e.abortKind=t,e.ctrl?.abort()}}preemptFor(){if(this.running.size<this.concurrency)return;let e=null;for(let t of this.running)t.priority>=4&&(!e||t.priority>e.priority||t.priority===e.priority&&t.seq>e.seq)&&(e=t);e&&(this.preempted++,this.cancel(e,\"preempted\"))}allowed(e){let t=0,n=0;for(let e of this.running)e.priority>=4&&t++,e.priority>=6&&n++;return!(e.priority>=6&&n>=Math.max(1,Math.floor(this.concurrency/3))||e.priority>=4&&t>=Math.max(1,this.concurrency-1))}pump(){for(;this.running.size<this.concurrency&&this.queue.length;){let e=null;for(let t of this.queue)this.allowed(t)&&(!e||t.priority<e.priority||t.priority===e.priority&&t.seq<e.seq)&&(e=t);if(!e)return;this.queue=this.queue.filter(t=>t!==e),this.start(e)}}start(e){let t;e.state=\"running\",e.ctrl=new AbortController,this.running.add(e);try{t=e.run(e.ctrl.signal)}catch(e){t=Promise.reject(e)}t.then(t=>{e.state=\"done\",e.resolve(t)},t=>{e.state=\"done\",!e.ctrl?.signal.aborted||t instanceof se&&!t.retriable&&\"aborted\"!==t.kind?e.reject(t):e.reject(new se(e.abortKind,\"preempted\"===e.abortKind?\"\\u88ab\\u66f4\\u9ad8\\u4f18\\u5148\\u7ea7\\u8bf7\\u6c42\\u62a2\\u5360\":\"\\u8bf7\\u6c42\\u5df2\\u53d6\\u6d88\"))}).finally(()=>{this.running.delete(e),this.pump()})}},ge=null;var ye=class{constructor(e){o(this,\"opts\",e),o(this,\"rm\",null),o(this,\"info\",null),o(this,\"ctrl\",new AbortController),o(this,\"trace\"),o(this,\"scheduler\"),o(this,\"ownScheduler\"),this.trace=e.trace||new re,this.ownScheduler=!e.scheduler,this.scheduler=e.scheduler||new me(e.concurrency??(typeof navigator<\"u\"&&/Mobi|Android/i.test(navigator.userAgent||\"\")?4:6))}async open(e){let t,n=this.opts.source;if(n)t=e.fileId||e.name||n.label;else if(e.blob)n=new ue(e.blob),t=`blob:${e.name||\"\"}:${e.blob.size}:${e.blob.lastModified||0}`;else{if(!e.url)throw new se(\"network\",\"\\u7f3a\\u5c11\\u5a92\\u4f53\\u5730\\u5740\");n=new oe(e.url,{fetchImpl:this.opts.fetchImpl}),t=e.fileId||e.url.replace(/[?#].*$/,\"\")+(e.fileId?\"\":e.url.match(/[?&]id=([^&]+)/)?.[1]||\"\")}let r=new pe({source:n,sessionId:this.opts.sessionId,scheduler:this.scheduler,store:this.opts.store||ge||(ge=new he(function(){let e=typeof navigator<\"u\"&&navigator.deviceMemory||4,t=typeof navigator<\"u\"&&/Mobi|Android/i.test(navigator.userAgent||\"\");return 1024*Math.min(t?48:96,Math.max(24,12*e))*1024}())),trace:this.trace,blockSize:this.opts.blockSize,retryBaseMs:this.opts.retryBaseMs,maxRetries:this.opts.maxRetries,fileKey:t});this.rm=r;let i=await r.probe(this.ctrl.signal);return this.info={size:i.total,name:e.name||\"\",mime:e.mime||\"\",fileKey:t},this.info}readRange(e,t,n={}){return this.rm?this.rm.read(e,t,{signal:this.ctrl.signal.aborted?this.ctrl.signal:n.signal,...n}):Promise.reject(new se(\"network\",\"\\u52a0\\u8f7d\\u5668\\u5c1a\\u672a\\u6253\\u5f00\"))}prefetch(e,t,n={}){this.readRange(e,t,{priority:4,...n,background:!0}).catch(()=>{})}cancelObsolete(e){this.rm?.cancelObsolete(e)}getFileInfo(){if(!this.info)throw new se(\"network\",\"\\u6587\\u4ef6\\u5c1a\\u672a\\u6253\\u5f00\");return this.info}getStats(){return this.rm?this.rm.snapshot():{}}async destroy(){this.ctrl.abort(),this.rm?.destroy(),this.rm=null,this.ownScheduler}},be=class{constructor(e,t=120){o(this,\"host\",e),o(this,\"minIntervalMs\",t),o(this,\"latest\",null),o(this,\"running\",!1),o(this,\"waiters\",[]),o(this,\"timer\",null),o(this,\"lastCommit\",0),o(this,\"destroyed\",!1),o(this,\"target\",null)}request(e){if(this.destroyed)return Promise.resolve();this.latest=e,this.target=e;let t=new Promise(e=>this.waiters.push(e));return this.running?this.host.cancelObsolete(this.host.session.bumpSeek()):this.schedule(),t}schedule(){if(this.timer)return;let e=Math.max(0,this.minIntervalMs-(Date.now()-this.lastCommit));this.timer=setTimeout(()=>{this.timer=null,this.run()},e)}async run(){if(!this.running&&!this.destroyed){this.running=!0;try{for(;null!==this.latest&&!this.destroyed;){let e=this.latest;this.latest=null,this.lastCommit=Date.now();let t=this.host.session.bumpSeek();this.host.cancelObsolete(t),this.host.onSeekStart(e,t);try{await this.host.doSeek(e,t),null===this.latest&&this.host.session.isCurrentSeek(t)&&this.host.onSeekDone(e,t)}catch(n){null===this.latest&&this.host.session.isCurrentSeek(t)&&this.host.onSeekFailed(n,e,t)}}}finally{this.running=!1,this.target=null,this.waiters.splice(0).forEach(e=>e())}}}get busy(){return this.running||null!==this.latest}destroy(){this.destroyed=!0,this.latest=null,this.timer&&(clearTimeout(this.timer),this.timer=null),this.waiters.splice(0).forEach(e=>e())}},ve=class{static locate(e,t){let n=e.index,r=Math.max(0,t),i=n.keyframeBefore(r,e.time);return{index:i,time:e.time.toSec(n.ptsTicks(i)),offset:n.off[i]}}static locateAt(e,t){let n=e.index,r=n.indexAtTime(Math.max(0,t),e.time);return{index:r,time:e.time.toSec(n.ptsTicks(r)),offset:n.off[r]}}static byteRange(e,t,n){let r=e.index,i=r.spanEnd(t.index,n,67108864,e.time);return[t.offset,r.endOffset(Math.max(t.index,i-1))-1]}},ke=class{constructor(e){o(this,\"aheadSec\"),o(this,\"behindSec\",20),o(this,\"maxAhead\");let t=e.memoryGB||4,n=1024*Math.min(48,Math.max(12,6*t))*1024,r=Math.max(e.bitrate,2e5);this.maxAhead=Math.min(60,Math.max(10,8*n/r)),this.aheadSec=this.maxAhead}onQuotaExceeded(){this.aheadSec=Math.max(4,.5*this.aheadSec),this.behindSec=Math.max(3,.5*this.behindSec)}relax(){this.aheadSec=Math.min(this.maxAhead,this.aheadSec+1)}async evictBehind(e,t,n=0){let r=0,i=t-this.behindSec;if(i<=1)return 0;for(let t of e){let e=t.ranges();if(!e.length||e[0].start>=i-1)continue;let a=Math.min(i,e[0].end);if(!(a-e[0].start<1))try{await t.remove(e[0].start,a,n),r+=a-e[0].start}catch{}}return r}async evictFar(e,t,n,r=0){let i=t+2*this.aheadSec+10;if(!(i>=n))for(let t of e){let e=t.ranges(),a=e[e.length-1];if(a&&a.end>i)try{await t.remove(i,Math.max(a.end,n),r)}catch{}}}},we=e=>Uint8Array.from(e,e=>e.charCodeAt(0));function Se(e){let t=0;for(let n of e)t+=n.byteLength;let n=new Uint8Array(t),r=0;for(let t of e)n.set(t,r),r+=t.byteLength;return n}function xe(e,...t){let n=Se(t),r=new Uint8Array(8+n.byteLength);return new DataView(r.buffer).setUint32(0,r.byteLength),r.set(we(e),4),r.set(n,8),r}var Ee=class{constructor(){o(this,\"a\",[])}u8(e){return this.a.push(255&e),this}u16(e){return this.a.push(e>>8&255,255&e),this}u32(e){return this.a.push(e>>>24&255,e>>>16&255,e>>>8&255,255&e),this}i32(e){return this.u32(0|e)}u64(e){return this.u32(Math.floor(e/4294967296)).u32(e>>>0)}zeros(e){for(let t=0;t<e;t++)this.a.push(0);return this}bytes(e){for(let t=0;t<e.length;t++)this.a.push(e[t]);return this}done(){return Uint8Array.from(this.a)}},Ce=[65536,0,0,0,65536,0,0,0,1073741824];function Te(e){let t=e.info.id,n=\"vide\"===e.handler,r=xe(\"ftyp\",(new Ee).bytes(we(\"iso5\")).u32(512).bytes(we(\"iso5\")).bytes(we(\"iso6\")).bytes(we(\"mp41\")).done()),i=xe(\"mvhd\",(new Ee).u32(0).u32(0).u32(0).u32(1e3).u32(0).u32(65536).u16(256).u16(0).zeros(8).bytes(Ce.flatMap(e=>[e>>>24&255,e>>>16&255,e>>>8&255,255&e])).zeros(24).u32(t+1).done()),a=xe(\"tkhd\",(new Ee).u32(3).u32(0).u32(0).u32(t).u32(0).u32(0).zeros(8).u16(0).u16(0).u16(n?0:256).u16(0).bytes((n&&e.matrix?e.matrix:Ce).flatMap(e=>[e>>>24&255,e>>>16&255,e>>>8&255,255&e])).u32(n?e.tkhdWidth:0).u32(n?e.tkhdHeight:0).done()),s=xe(\"mdhd\",(new Ee).u32(0).u32(0).u32(0).u32(e.info.timescale).u32(0).u16(e.language).u16(0).done()),l=xe(\"hdlr\",(new Ee).u32(0).u32(0).bytes(we(e.handler)).zeros(12).bytes(we(n?\"VideoHandler\":\"SoundHandler\")).u8(0).done()),o=n?xe(\"vmhd\",(new Ee).u32(1).u16(0).zeros(6).done()):xe(\"smhd\",(new Ee).u32(0).u16(0).u16(0).done()),u=xe(\"dinf\",xe(\"dref\",(new Ee).u32(0).u32(1).done(),xe(\"url \",(new Ee).u32(1).done()))),c=e=>xe(e,(new Ee).u32(0).u32(0).done()),d=xe(\"stbl\",e.stsdRaw,c(\"stts\"),c(\"stsc\"),xe(\"stsz\",(new Ee).u32(0).u32(0).u32(0).done()),c(\"stco\")),h=xe(\"trak\",a,xe(\"mdia\",s,l,xe(\"minf\",o,u,d))),f=xe(\"mvex\",xe(\"trex\",(new Ee).u32(0).u32(t).u32(1).u32(0).u32(0).u32(0).done()));return Se([r,xe(\"moov\",i,h,f)])}var Pe=class{constructor(e,t){o(this,\"sb\",e),o(this,\"name\",t),o(this,\"q\",[]),o(this,\"busy\",null),o(this,\"dead\",!1),o(this,\"aborting\",!1),o(this,\"idleWaiters\",[]),o(this,\"appendedBytes\",0),o(this,\"quotaErrors\",0),o(this,\"onEnd\",()=>{if(this.aborting)return this.aborting=!1,void this.pump();let e=this.busy;this.busy=null,e&&e.resolve(),this.pump()}),o(this,\"onErr\",()=>{let e=this.busy;this.busy=null,e&&e.reject(new q(\"sourcebuffer-error\",`${this.name} SourceBuffer \\u62a5\\u544a\\u9519\\u8bef`,!1)),this.pump()}),e.addEventListener(\"updateend\",this.onEnd),e.addEventListener(\"error\",this.onErr)}get pending(){return this.q.length+(this.busy?1:0)}append(e,t=0){return this.enqueue((n,r)=>({kind:\"append\",data:e,resolve:n,reject:r,token:t}))}remove(e,t,n=0){return this.enqueue((r,i)=>({kind:\"remove\",start:e,end:t,resolve:r,reject:i,token:n}))}setTimestampOffset(e,t=0){return this.enqueue((n,r)=>({kind:\"offset\",value:e,resolve:n,reject:r,token:t}))}enqueue(e){return this.dead?Promise.reject(new q(\"destroyed\",\"\\u961f\\u5217\\u5df2\\u9500\\u6bc1\")):new Promise((t,n)=>{this.q.push(e(t,n)),this.pump()})}pump(){if(this.dead||this.busy||this.sb.updating||this.aborting)return;let e=this.q.shift();if(e){this.busy=e;try{\"append\"===e.kind?(this.sb.appendBuffer(e.data),this.appendedBytes+=e.data.byteLength):\"remove\"===e.kind?this.sb.remove(e.start,e.end):(this.sb.timestampOffset=e.value,this.busy=null,e.resolve(),this.pump())}catch(t){this.busy=null;let n=t?.name;\"QuotaExceededError\"===n&&this.quotaErrors++,e.reject(new q(\"QuotaExceededError\"===n?\"quota-exceeded\":\"append-failed\",`${this.name} ${e.kind} \\u5931\\u8d25\\uff1a${t?.message||n}`,\"QuotaExceededError\"===n)),this.pump()}}else this.idleWaiters.splice(0).forEach(e=>e())}dropPending(e){let t=[];for(let n of this.q)n.token<e?n.reject(new q(\"aborted\",\"\\u5df2\\u88ab\\u65b0\\u7684 Seek \\u53d6\\u4ee3\")):t.push(n);this.q=t}abortCurrent(){try{this.sb.updating&&(this.sb.abort(),this.aborting=!0)}catch{}let e=this.busy;this.busy=null,e&&e.reject(new q(\"aborted\",\"\\u5df2\\u88ab\\u65b0\\u7684 Seek \\u53d6\\u4ee3\"))}whenIdle(){return this.busy||this.q.length||this.sb.updating||this.aborting?new Promise(e=>this.idleWaiters.push(e)):Promise.resolve()}ranges(){let e=[];try{for(let t=0;t<this.sb.buffered.length;t++)e.push({start:this.sb.buffered.start(t),end:this.sb.buffered.end(t)})}catch{}return e}destroy(){if(this.dead)return;this.dead=!0;let e=new q(\"destroyed\",\"\\u961f\\u5217\\u5df2\\u9500\\u6bc1\");for(let t of this.q)t.reject(e);this.q=[],this.busy&&(this.busy.reject(e),this.busy=null),this.sb.removeEventListener(\"updateend\",this.onEnd),this.sb.removeEventListener(\"error\",this.onErr),this.idleWaiters.splice(0).forEach(e=>e())}},Me=e=>new Promise(t=>setTimeout(t,e)),ze=class{constructor(e){o(this,\"d\",e),o(this,\"type\",\"mse\"),o(this,\"video\",null),o(this,\"ms\",null),o(this,\"url\",\"\"),o(this,\"opened\"),o(this,\"listeners\",[]),o(this,\"cursors\",[]),o(this,\"buf\"),o(this,\"fillGen\",0),o(this,\"pumping\",!1),o(this,\"pumpAgain\",!1),o(this,\"timer\",null),o(this,\"destroyed\",!1),o(this,\"latestSeek\",0),o(this,\"firstFrameSent\",!1),o(this,\"failures\",0),o(this,\"ended\",!1),o(this,\"tickCount\",0),o(this,\"volume\",1),o(this,\"muted\",!1),o(this,\"rate\",1)}on(e,t,n){e.addEventListener(t,n),this.listeners.push([e,t,n])}prepare(e){let t=document.createElement(\"video\");t.className=\"gpp-video\",t.playsInline=!0,t.preload=\"auto\",t.controls=!1,t.setAttribute(\"disablepictureinpicture\",\"\"),t.setAttribute(\"controlslist\",\"nodownload noremoteplayback\"),e.appendChild(t),this.video=t;let n=new(globalThis.ManagedMediaSource||MediaSource);this.ms=n,this.opened=new Promise((e,t)=>{let r=setTimeout(()=>t(new q(\"mse-open-timeout\",\"MediaSource \\u672a\\u80fd\\u6253\\u5f00\",!0)),1e4);this.on(n,\"sourceopen\",()=>{clearTimeout(r),e()})}),this.opened.catch(()=>{}),this.url=URL.createObjectURL(n),t.src=this.url;let r=this.d.events;this.on(t,\"waiting\",()=>{t.seeking||r.onWaiting(\"waiting\")}),this.on(t,\"playing\",()=>{this.ended=!1,r.onPlaying()}),this.on(t,\"pause\",()=>{!t.ended&&!this.destroyed&&r.onPaused()}),this.on(t,\"ended\",()=>{this.ended=!0,r.onEnded()}),this.on(t,\"loadeddata\",()=>this.sendFirstFrame()),this.on(t,\"canplay\",()=>this.sendFirstFrame()),this.on(t,\"error\",()=>{let e=t.error;if(!e||this.destroyed)return;let n=e.code;1!==n&&(this.d.diagnostics.metrics.decodeFailures++,r.onError(new q(4===n?\"codec-unsupported\":3===n?\"decode-error\":\"media-error\",`\\u5a92\\u4f53\\u5143\\u7d20\\u9519\\u8bef (code ${n})${e.message?\"\\uff1a\"+e.message:\"\"}`,4!==n,e),!0))})}sendFirstFrame(){this.firstFrameSent||!this.video||this.video.readyState<2||(this.firstFrameSent=!0,this.d.events.onFirstFrame())}async init(e){let{plan:t,demuxer:n}=this.d;if(!this.video||!this.ms)throw new q(\"not-prepared\",\"MSE \\u540e\\u7aef\\u5c1a\\u672a prepare\");await this.opened;let r=this.ms,i=[];if(void 0!==t.videoTrackId&&i.push(n.getTrack(t.videoTrackId)),void 0!==t.audioTrackId&&i.push(n.getTrack(t.audioTrackId)),!i.length)throw new q(\"no-playable-track\",\"\\u6ca1\\u6709\\u53ef\\u64ad\\u653e\\u7684\\u8f68\\u9053\");let a=i.reduce((e,t)=>e+(t.info.bitrate||0),0)||8*n.info.fileSize/Math.max(1,n.info.duration);this.buf=new ke({bitrate:a,memoryGB:this.d.memoryGB});let s=globalThis.ManagedMediaSource||MediaSource,l=[];for(let e of i){let t=I(e.info);if(!s.isTypeSupported(t))throw new q(\"codec-unsupported\",`MSE \\u4e0d\\u652f\\u6301 ${t}`,!1);l.push({r:e,q:new Pe(r.addSourceBuffer(t),e.info.kind)})}for(let{r:e,q:t}of l)await t.append(Te(e)),await t.setTimestampOffset(e.time.timestampOffset),this.cursors.push({track:e,q:t,next:0,appendedEnd:0,seq:0,fragments:0});if(isFinite(n.info.duration)&&n.info.duration>0)try{r.duration=n.info.duration}catch{}this.d.events.onMetadata?.();let o=Math.max(0,Math.min(e,Math.max(0,n.info.duration-.1)));this.position(o),this.timer=setInterval(()=>this.tick(),250),this.video.volume=this.volume,this.video.muted=this.muted,o>0&&(this.video.currentTime=o),this.kick(),await this.waitForData(o,25e3,()=>this.destroyed)}position(e){let t=this.cursors.find(e=>\"video\"===e.track.info.kind),n=t?ve.locate(t.track,e):null;for(let r of this.cursors){let i=r===t?n:ve.locateAt(r.track,n?Math.min(n.time,e):e);r.next=i.index,r.appendedEnd=Math.max(0,i.time)}}async waitForData(e,t,n){let r=this.video,i=Date.now();for(;;){if(n()||r.readyState>=2&&this.isBuffered(r.currentTime||e))return;if(Date.now()-i>t)throw new q(\"data-timeout\",`\\u7b49\\u5f85\\u5a92\\u4f53\\u6570\\u636e\\u8d85\\u8fc7 ${Math.round(t/1e3)} \\u79d2`,!0);await Me(40)}}isBuffered(e,t=.05){return!!this.cursors.length&&this.cursors.every(n=>n.q.ranges().some(n=>e>=n.start-.1&&e<n.end-t))}kick(){this.destroyed||this.pump()}async pump(){if(this.pumping)this.pumpAgain=!0;else{this.pumping=!0;try{do{this.pumpAgain=!1,await this.pumpOnce()}while(this.pumpAgain&&!this.destroyed)}finally{this.pumping=!1}}}async pumpOnce(){let e=this.fillGen,t=this.video,n=this.ms;if(t&&n){for(;!this.destroyed&&e===this.fillGen;){let n=t.currentTime,r=this.cursors.filter(e=>e.next<e.track.index.count&&e.appendedEnd-n<this.buf.aheadSec);if(!r.length)break;let i=r.reduce((e,t)=>e.appendedEnd<=t.appendedEnd?e:t),a=i.appendedEnd-n;try{await this.appendNext(i,e,a<4?1:3),this.failures=0,this.buf.relax()}catch(n){if(this.destroyed||e!==this.fillGen||B(n)||n instanceof q&&(\"aborted\"===n.code||\"destroyed\"===n.code))return;if(n instanceof q&&\"quota-exceeded\"===n.code){this.buf.onQuotaExceeded(),await this.buf.evictBehind(this.cursors.map(e=>e.q),t.currentTime,e);continue}let r=!(n instanceof q)||n.retriable||!0===n.retriable,i=n instanceof q?n:new q(\"network-error\",String(n?.message||n),!0,n);if(!r||++this.failures>3)return void this.d.events.onError(i,!0);this.d.events.onError(i,!1),await Me(500*this.failures)}}!this.destroyed&&e===this.fillGen&&this.maybeEnd()}}async appendNext(e,t,n){let r=e.track.index,i=e.next,a=e.fragments<2?1:2,s=r.spanEnd(i,a,2097152,e.track.time),l=(this.prefetchAhead(e,r,s),await this.d.demuxer.readSamples(e.track.info.id,i,s,{priority:n,generation:this.d.session.seekGeneration,signal:this.d.session.signal}));if(this.destroyed||t!==this.fillGen)return;let o=function(e,t,n,r,i){let a=e.index,s=r-n;if(i.length!==s)throw new Error(`\\u6837\\u672c\\u6570\\u91cf\\u4e0d\\u4e00\\u81f4\\uff1a${i.length} / ${s}`);let l=r=>{let i=(new Ee).u32(16781057).u32(s).i32(r);for(let e=0;e<s;e++){let t=n+e;i.u32(a.dur[t]).u32(a.size[t]).u32(a.isSync(t)?33554432:16842752).i32(a.cts[t])}return xe(\"moof\",xe(\"mfhd\",(new Ee).u32(0).u32(t).done()),xe(\"traf\",xe(\"tfhd\",(new Ee).u32(131072).u32(e.info.id).done()),xe(\"tfdt\",(new Ee).u32(16777216).u64(a.dts[n]).done()),xe(\"trun\",i.done())))},o=l(0),u=l(o.byteLength+8),c=0;for(let e of i)c+=e.data.byteLength;let d=new Uint8Array(8);return new DataView(d.buffer).setUint32(0,8+c),d.set(we(\"mdat\"),4),Se([u,d,...i.map(e=>e.data)])}(e.track,++e.seq,i,s,l);if(await e.q.append(o,t),this.destroyed||t!==this.fillGen)return;e.next=s,e.fragments++;let u=s-1;e.appendedEnd=e.track.time.toSec(r.dts[u]+r.dur[u]),this.sendFirstFrame()}prefetchAhead(e,t,n){if(\"video\"!==e.track.info.kind||n>=t.count)return;let r=this.d.session.seekGeneration,i=t.spanEnd(n,4,12582912,e.track.time),a=e.pfTo>n&&e.pfFrom<=n,s=a?e.pfTo:n;i>s&&(this.d.demuxer.prefetchSamples(e.track.info.id,s,i,4,r),e.pfFrom=a?e.pfFrom:n,e.pfTo=i)}maybeEnd(){let e=this.ms;if(e&&\"open\"===e.readyState&&this.cursors.every(e=>e.next>=e.track.index.count)&&this.cursors.every(e=>!e.q.sb.updating&&0===e.q.pending))try{e.endOfStream()}catch{}}tick(){let e=this.video;if(e&&!this.destroyed){if(this.tickCount++,!e.seeking&&e.readyState<3&&e.buffered.length)for(let t=0;t<e.buffered.length;t++){let n=e.buffered.start(t),r=e.buffered.end(t);if(e.currentTime<n&&n-e.currentTime<.5&&r-n>.1){e.currentTime=n+.001;break}}this.tickCount%8==0&&!e.seeking&&this.buf.evictBehind(this.cursors.map(e=>e.q),e.currentTime,this.fillGen),this.kick()}}async play(){if(!this.video)throw new q(\"not-prepared\",\"\\u64ad\\u653e\\u5668\\u672a\\u5c31\\u7eea\");return this.ended&&(this.ended=!1,await this.seek(0,this.d.session.bumpSeek())),this.video.play()}pause(){this.video?.pause()}async seek(e,t){let n=this.video;if(!n||this.destroyed||!this.cursors.length)return;this.latestSeek=t;let r=()=>this.destroyed||t!==this.latestSeek||!this.d.session.isCurrentSeek(t),i=this.d.demuxer.info.duration,a=Math.max(0,Math.min(e,Math.max(0,i-.05)));this.fillGen++,this.d.loader.cancelObsolete(t);for(let e of this.cursors)e.q.dropPending(this.fillGen);let s=Math.min(...this.cursors.map(e=>e.appendedEnd));if(this.cursors.every(e=>e.q.ranges().some(e=>a>=e.start-.1&&a<e.end-.05&&e.end>=s-.5)))n.currentTime=a;else{for(let e of this.cursors)e.q.abortCurrent();if(await Promise.all(this.cursors.map(e=>e.q.whenIdle())),r())return;let e=isFinite(i)&&i>0?i:1e9;try{await Promise.all(this.cursors.map(t=>t.q.ranges().length?t.q.remove(0,e,this.fillGen):Promise.resolve()))}catch(e){if(r())return;throw e}if(r())return;this.position(a),this.ended=!1,n.currentTime=a}this.fillGen++,this.kick();let l=Date.now();for(;;){if(r())return;if(!n.seeking&&n.readyState>=2&&this.isBuffered(a))break;if(Date.now()-l>2e4)throw new q(\"seek-timeout\",\"Seek \\u8d85\\u65f6\\uff08\\u6570\\u636e\\u672a\\u80fd\\u53ca\\u65f6\\u5230\\u8fbe\\uff09\",!0);await Me(30)}this.d.events.onSeeked(t)}setVolume(e){this.volume=e,this.video&&(this.video.volume=e)}setMuted(e){this.muted=e,this.video&&(this.video.muted=e)}setPlaybackRate(e){this.rate=e,this.video&&(this.video.playbackRate=e)}getCurrentTime(){return this.video?.currentTime??0}getBuffered(){let e=this.video,t=[];if(!e)return t;try{for(let n=0;n<e.buffered.length;n++)t.push({start:e.buffered.start(n),end:e.buffered.end(n)})}catch{}return t}getStats(){let e=this.video,t=e&&e.getVideoPlaybackQuality?.()||null;return{backend:\"mse\",aheadTargetSec:Math.round(this.buf?.aheadSec??0),behindSec:this.buf?.behindSec??0,appendedBytes:this.cursors.reduce((e,t)=>e+t.q.appendedBytes,0),fragments:this.cursors.reduce((e,t)=>e+t.fragments,0),quotaErrors:this.cursors.reduce((e,t)=>e+t.q.quotaErrors,0),readyState:e?.readyState??-1,droppedFrames:t?t.droppedVideoFrames:0,rate:this.rate}}async destroy(){if(this.destroyed)return;this.destroyed=!0,this.fillGen++,this.timer&&(clearInterval(this.timer),this.timer=null);for(let[e,t,n]of this.listeners)e.removeEventListener(t,n);this.listeners=[];for(let e of this.cursors)e.q.destroy();let e=this.video,t=this.ms;try{e?.pause()}catch{}if(t&&\"open\"===t.readyState)for(let e of this.cursors)try{t.removeSourceBuffer(e.q.sb)}catch{}if(e){try{e.removeAttribute(\"src\"),e.load()}catch{}e.remove()}this.url&&(URL.revokeObjectURL(this.url),this.url=\"\"),this.cursors=[],this.video=null,this.ms=null}},Ae=class{constructor(e,t,n=globalThis.AudioDecoder){o(this,\"sink\",e),o(this,\"onError\",t),o(this,\"Ctor\",n),o(this,\"decoder\",null),o(this,\"cfg\",null),o(this,\"dropBefore\",-1/0),o(this,\"live\",0),o(this,\"closedData\",0),o(this,\"decodeErrors\",0),o(this,\"closed\",!1)}async configure(e){if(this.cfg=e,!(await this.Ctor.isConfigSupported(e)).supported)throw new q(\"codec-unsupported\",`WebCodecs \\u4e0d\\u652f\\u6301\\u97f3\\u9891\\u914d\\u7f6e ${e.codec}`,!1);this.create()}create(){this.decoder=new this.Ctor({output:e=>{if(this.live++,this.closed||e.timestamp+(e.duration||0)<this.dropBefore)try{e.close()}finally{this.live--,this.closedData++}else try{this.sink(e)}finally{this.live--,this.closedData++}},error:e=>{this.decodeErrors++,this.onError(new q(\"decode-error\",`AudioDecoder \\u9519\\u8bef\\uff1a${e.message}`,!0,e))}}),this.decoder.configure(this.cfg)}get queueSize(){return this.decoder?this.decoder.decodeQueueSize:0}decode(e){if(this.decoder&&\"configured\"===this.decoder.state){if(this.adts){let t=e.byteLength,n=new Uint8Array(7+t),r=7+t,i=this.adts;e.copyTo(n.subarray(7)),n[0]=255,n[1]=241,n[2]=(3&i.profile)<<6|i.sfi<<2|i.ch>>2&1,n[3]=(3&i.ch)<<6|r>>11&3,n[4]=r>>3&255,n[5]=(7&r)<<5|31,n[6]=252,e=new EncodedAudioChunk({type:\"key\",timestamp:e.timestamp,duration:e.duration,data:n})}this.decoder.decode(e)}}switchToAdts(){let e=this.cfg&&this.cfg.description;if(this.adts||!e||e.length<2)return!1;let t=e[0]>>3,n=(7&e[0])<<1|e[1]>>7,r=e[1]>>3&15;if(t<1||t>4||n>12||r<1||r>7)return!1;this.adts={profile:t-1,sfi:n,ch:r};let i={...this.cfg};return delete i.description,this.cfg=i,!0}async flush(){this.decoder&&\"configured\"===this.decoder.state&&await this.decoder.flush()}reset(e){if(this.dropBefore=1e6*e,!this.closed)try{this.decoder&&\"closed\"!==this.decoder.state?(this.decoder.reset(),this.decoder.configure(this.cfg)):this.create()}catch{try{this.decoder?.close()}catch{}this.create()}}close(){if(!this.closed){this.closed=!0;try{this.decoder&&\"closed\"!==this.decoder.state&&this.decoder.close()}catch{}this.decoder=null}}},Ne=class{constructor(){o(this,\"base\",0),o(this,\"at\",0),o(this,\"rate\",1),o(this,\"running\",!1)}now(){return this.running?this.base+(performance.now()-this.at)/1e3*this.rate:this.base}start(e){this.base=e,this.at=performance.now(),this.running=!0}hold(){this.base=this.now(),this.running=!1}setRate(e){let t=this.now();this.rate=e,this.base=t,this.at=performance.now()}seekTo(e){this.base=e,this.at=performance.now()}},_e=class{constructor(){o(this,\"ctx\"),o(this,\"gain\"),o(this,\"queue\",[]),o(this,\"scheduled\",new Set),o(this,\"anchorCtx\",0),o(this,\"anchorMedia\",0),o(this,\"rate\",1),o(this,\"running\",!1),o(this,\"pausedAt\",0),o(this,\"timer\",null),o(this,\"closed\",!1),o(this,\"liveAudioData\",0),o(this,\"closedAudioData\",0),o(this,\"dropped\",0);let e=globalThis.AudioContext||globalThis.webkitAudioContext;this.ctx=new e({latencyHint:\"playback\"}),this.gain=this.ctx.createGain(),this.gain.connect(this.ctx.destination),this.timer=setInterval(()=>this.tick(),50)}now(){return this.running?this.anchorMedia+Math.max(0,this.ctx.currentTime-this.anchorCtx)*this.rate:this.pausedAt}async start(e){if(!this.closed){try{\"running\"!==this.ctx.state&&await this.ctx.resume()}catch{}this.stopScheduled(),this.anchorCtx=this.ctx.currentTime+.05,this.anchorMedia=e,this.pausedAt=e,this.running=!0,this.tick()}}hold(){this.running&&(this.pausedAt=this.now(),this.running=!1,this.stopScheduled())}setRate(e){let t=this.now(),n=this.running;this.rate=e,n&&(this.stopScheduled(),this.anchorCtx=this.ctx.currentTime+.02,this.anchorMedia=t)}setVolume(e,t){this.gain.gain.value=t?0:e}setPosition(e){this.pausedAt=e,this.running&&(this.stopScheduled(),this.anchorCtx=this.ctx.currentTime+.05,this.anchorMedia=e)}push(e){this.liveAudioData++;try{let t=e.numberOfFrames,n=e.numberOfChannels;if(this.closed||0===t)return;let r=this.ctx.createBuffer(n,t,e.sampleRate);for(let i=0;i<n;i++){let n=new Float32Array(t);e.copyTo(n,{planeIndex:i,format:\"f32-planar\"}),r.copyToChannel(n,i)}this.queue.push({ts:e.timestamp/1e6,dur:t/e.sampleRate,buf:r})}finally{e.close(),this.liveAudioData--,this.closedAudioData++}this.tick()}queuedSeconds(){let e=0;for(let t of this.queue)e+=t.dur;return e}lastQueuedEnd(){let e=this.queue[this.queue.length-1];return e?e.ts+e.dur:0}flush(){this.queue=[],this.stopScheduled()}tick(){if(this.closed||!this.running)return;let e=this.ctx.currentTime;for(;this.queue.length;){let t=this.queue[0],n=this.anchorCtx+(t.ts-this.anchorMedia)/this.rate;if(n+t.dur/this.rate<e){this.queue.shift(),this.dropped++;continue}if(n>e+.5)break;this.queue.shift();let r=this.ctx.createBufferSource();r.buffer=t.buf,r.playbackRate.value=this.rate,r.connect(this.gain);let i={node:r,ts:t.ts};this.scheduled.add(i),r.onended=()=>{this.scheduled.delete(i);try{r.disconnect()}catch{}},n>=e?r.start(n):r.start(e,(e-n)*this.rate)}}stopScheduled(){for(let e of this.scheduled){e.node.onended=null;try{e.node.stop()}catch{}try{e.node.disconnect()}catch{}}this.scheduled.clear()}async destroy(){if(!this.closed){this.closed=!0,this.timer&&clearInterval(this.timer),this.timer=null,this.stopScheduled(),this.queue=[];try{this.gain.disconnect()}catch{}try{await this.ctx.close()}catch{}}}},Le=class{constructor(e,t,n,r,i){o(this,\"demuxer\",e),o(this,\"getGen\",r),o(this,\"signal\",i),o(this,\"v\",null),o(this,\"a\",null),void 0!==t&&(this.v={t:e.getTrack(t),next:0}),void 0!==n&&(this.a={t:e.getTrack(n),next:0})}get hasVideo(){return!!this.v}get hasAudio(){return!!this.a}get videoEof(){return!this.v||this.v.next>=this.v.t.index.count}get audioEof(){return!this.a||this.a.next>=this.a.t.index.count}get videoTrack(){return this.v?.t}get audioTrack(){return this.a?.t}position(e){let t=e;if(this.v){let n=ve.locate(this.v.t,e);this.v.next=n.index,t=n.time}return this.a&&(this.a.next=ve.locateAt(this.a.t,e).index),{videoStart:t}}spanInfo(e,t,n){let r=e.index,i=0;for(let e=t;e<n;e++)i+=r.size[e];return{bytes:i,sec:n>t?(r.dts[n-1]+r.dur[n-1]-r.dts[t])/e.info.timescale:0}}reserveVideo(e){let t=this.v;if(!t||this.videoEof)return null;let n=t.next,r=Math.min(t.t.index.count,n+e);return t.next=r,{i:n,l:r}}reserveAudio(e){let t=this.a;if(!t||this.audioEof)return null;let n=t.next,r=Math.min(t.t.index.count,n+e);return t.next=r,{i:n,l:r}}async readVideo(e,t,n){let r=this.v;return(await this.demuxer.readSamples(r.t.info.id,e,t,{priority:n,generation:this.getGen(),signal:this.signal()})).map(e=>new EncodedVideoChunk({type:e.isKeyFrame?\"key\":\"delta\",timestamp:Math.round(1e6*e.timestamp),duration:Math.round(1e6*e.duration),data:e.data}))}async readAudio(e,t,n){let r=this.a;return(await this.demuxer.readSamples(r.t.info.id,e,t,{priority:n,generation:this.getGen(),signal:this.signal()})).map(e=>new EncodedAudioChunk({type:\"key\",timestamp:Math.round(1e6*e.timestamp),duration:Math.round(1e6*e.duration),data:e.data}))}async nextVideo(e,t=1){let n=this.v;if(!n||this.videoEof)return[];let r=n.next,i=Math.min(n.t.index.count,r+e),a=await this.demuxer.readSamples(n.t.info.id,r,i,{priority:t,generation:this.getGen(),signal:this.signal()});return n.next=Math.max(n.next,i),a.map(e=>new EncodedVideoChunk({type:e.isKeyFrame?\"key\":\"delta\",timestamp:Math.round(1e6*e.timestamp),duration:Math.round(1e6*e.duration),data:e.data}))}async nextAudio(e,t=1){let n=this.a;if(!n||this.audioEof)return[];let r=n.next,i=Math.min(n.t.index.count,r+e),a=await this.demuxer.readSamples(n.t.info.id,r,i,{priority:t,generation:this.getGen(),signal:this.signal()});return n.next=Math.max(n.next,i),a.map(e=>new EncodedAudioChunk({type:\"key\",timestamp:Math.round(1e6*e.timestamp),duration:Math.round(1e6*e.duration),data:e.data}))}},Re=class{constructor(e,t,n,r,i=150){o(this,\"clock\",e),o(this,\"vdm\",t),o(this,\"renderer\",n),o(this,\"hooks\",r),o(this,\"starveMs\",i),o(this,\"raf\",0),o(this,\"interval\",null),o(this,\"starvedSince\",0),o(this,\"starved\",!1),o(this,\"firstSent\",!1),o(this,\"needStill\",!0),o(this,\"presented\",0),o(this,\"videoDone\",!1),o(this,\"stopped\",!1),o(this,\"onVis\",()=>this.restart()),o(this,\"loop\",()=>{this.stopped||(this.step(!0),this.raf=requestAnimationFrame(this.loop))}),document.addEventListener(\"visibilitychange\",this.onVis),this.restart()}restart(){this.stopped||(cancelAnimationFrame(this.raf),this.interval&&(clearInterval(this.interval),this.interval=null),document.hidden?this.interval=setInterval(()=>this.step(!1),250):this.loop())}resetStill(){this.needStill=!0,this.starved=!1,this.starvedSince=0,this.lastPts=null}step(e){let t=this.vdm;if(t)if(this.clock.running){let n=this.clock.now(),r=t.takeDue(n);if(r){this.lastPts=r.timestamp/1e6;try{e&&(this.renderer?.draw(r),this.presented++,this.sendFirst())}finally{t.release(r)}this.starvedSince=0,this.starved&&(this.starved=!1,this.hooks.onResumed())}else if(this.videoDone||0!==t.ready)this.starved&&t.ready>0&&(this.starved=!1,this.starvedSince=0,this.hooks.onResumed());else{let e=performance.now();this.starvedSince?!this.starved&&e-this.starvedSince>this.starveMs&&(this.starved=!0,this.hooks.onStarved()):this.starvedSince=e}}else if(this.needStill&&t.ready>0&&e){let e=t.frames.shift();try{this.lastPts=e.timestamp/1e6,this.renderer?.draw(e),this.presented++,this.sendFirst()}finally{t.release(e)}this.needStill=!1}}get hasFrame(){return(this.vdm?.ready??0)>0||this.presented>0}sendFirst(){this.firstSent||(this.firstSent=!0,this.hooks.onFirstFrame())}destroy(){this.stopped||(this.stopped=!0,cancelAnimationFrame(this.raf),this.interval&&clearInterval(this.interval),document.removeEventListener(\"visibilitychange\",this.onVis))}},Fe=class{constructor(e,t=12,n=globalThis.VideoDecoder){o(this,\"onError\",e),o(this,\"maxFrames\",t),o(this,\"Ctor\",n),o(this,\"decoder\",null),o(this,\"cfg\",null),o(this,\"frames\",[]),o(this,\"dropBefore\",-1/0),o(this,\"live\",0),o(this,\"closedFrames\",0),o(this,\"dropped\",0),o(this,\"decodeErrors\",0),o(this,\"closed\",!1)}async configure(e){if(this.cfg=e,!(await this.Ctor.isConfigSupported(e)).supported)throw new q(\"codec-unsupported\",`WebCodecs \\u4e0d\\u652f\\u6301\\u89c6\\u9891\\u914d\\u7f6e ${e.codec}`,!1);this.create()}create(){this.decoder=new this.Ctor({output:e=>this.onOutput(e),error:e=>{this.decodeErrors++,this.onError(new q(\"decode-error\",`VideoDecoder \\u9519\\u8bef\\uff1a${e.message}`,!0,e))}}),this.decoder.configure(this.cfg)}onOutput(e){if(this.live++,this.closed||e.timestamp<this.dropBefore)return this.release(e),void(this.dropped+=this.closed?0:1);for(this.frames.push(e);this.frames.length>this.maxFrames;)this.release(this.frames.shift()),this.dropped++}release(e){try{e.close()}finally{this.live--,this.closedFrames++}}get queueSize(){return this.decoder?this.decoder.decodeQueueSize:0}get ready(){return this.frames.length}decode(e){!this.decoder||\"configured\"!==this.decoder.state||this.decoder.decode(e)}async flush(){this.decoder&&\"configured\"===this.decoder.state&&await this.decoder.flush()}takeDue(e){let t=1e6*e,n=-1;for(let e=0;e<this.frames.length&&this.frames[e].timestamp<=t;e++)n=e;if(n<0)return null;for(let e=0;e<n;e++)this.release(this.frames.shift()),this.dropped++;return this.frames.shift()}peekTimestamp(){return this.frames.length?this.frames[0].timestamp/1e6:null}clearFrames(){for(;this.frames.length;)this.release(this.frames.shift())}reset(e){if(this.clearFrames(),this.dropBefore=1e6*e,!this.closed)try{this.decoder&&\"closed\"!==this.decoder.state?(this.decoder.reset(),this.decoder.configure(this.cfg)):this.create()}catch{try{this.decoder?.close()}catch{}this.create()}}close(){if(!this.closed){this.closed=!0,this.clearFrames();try{this.decoder&&\"closed\"!==this.decoder.state&&this.decoder.close()}catch{}this.decoder=null}}},De=class{constructor(e){o(this,\"canvas\"),o(this,\"ctx\"),o(this,\"frames\",0),this.canvas=document.createElement(\"canvas\"),this.canvas.className=\"gpp-video gpp-canvas\",this.ctx=this.canvas.getContext(\"2d\",{alpha:!1,desynchronized:!0}),e.appendChild(this.canvas)}draw(e){let t=this.ctx;if(!t)return;let n=e.displayWidth||e.codedWidth,r=e.displayHeight||e.codedHeight,i=this.rot||0,a=90===i||270===i,s=a?r:n,l=a?n:r,o=Math.min(1,2560/Math.max(s,l)),u=Math.max(2,Math.round(s*o)),c=Math.max(2,Math.round(l*o));if((this.canvas.width!==u||this.canvas.height!==c)&&(this.canvas.width=u,this.canvas.height=c),0===i)t.drawImage(e,0,0,u,c);else{t.setTransform(1,0,0,1,0,0),t.translate(u/2,c/2),t.rotate(i*Math.PI/180);let n=a?c:u,r=a?u:c;t.drawImage(e,-n/2,-r/2,n,r),t.setTransform(1,0,0,1,0,0)}this.frames++}clear(){this.ctx?.clearRect(0,0,this.canvas.width,this.canvas.height)}destroy(){this.canvas.width=0,this.canvas.height=0,this.canvas.remove(),this.ctx=null}},Oe=e=>new Promise(t=>setTimeout(t,e)),Ie=class{constructor(e){o(this,\"d\",e),o(this,\"type\",\"webcodecs\"),o(this,\"container\",null),o(this,\"renderer\",null),o(this,\"audio\",null),o(this,\"clock\",new Ne),o(this,\"vdm\",null),o(this,\"adm\",null),o(this,\"adapter\"),o(this,\"sync\",null),o(this,\"fillGen\",0),o(this,\"destroyed\",!1),o(this,\"wantPlaying\",!1),o(this,\"held\",!1),o(this,\"position\",0),o(this,\"duration\",0),o(this,\"volume\",1),o(this,\"muted\",!1),o(this,\"rate\",1),o(this,\"timer\",null),o(this,\"firstFrame\",!1),o(this,\"ended\",!1),o(this,\"latestSeek\",0),o(this,\"feedErrors\",0),o(this,\"videoFlushed\",!1),o(this,\"audioFlushed\",!1)}prepare(e){if(this.container=e,void 0!==this.d.plan.audioTrackId)try{this.audio=new _e,this.clock=this.audio}catch{this.audio=null}}async init(e){let{plan:t,demuxer:n,events:r}=this.d;if(!this.container)throw new q(\"not-prepared\",\"WebCodecs \\u540e\\u7aef\\u5c1a\\u672a prepare\");this.duration=n.info.duration,this.adapter=new Le(n,t.videoTrackId,t.audioTrackId,()=>this.d.session.seekGeneration,()=>this.d.session.signal);let i=typeof navigator<\"u\"&&/Mobi|Android/i.test(navigator.userAgent||\"\"),a=typeof navigator<\"u\"&&navigator.deviceMemory||4;this.frameCap=i?8:12,this.vqCap=1048576*Math.min(i?16:40,Math.max(8,6*a)),this.vqTarget=8,this.vPar=i?2:3,this.fps=30,this.vBytesPer=4e5,this.vBatch=8,this.vq=[],this.vqBytes=0,this.vqSec=0,this.aq=[],this.aqSec=0,this.vPend=[],this.aPend=[],this.audioGen=0,this.stalls=0,this.resumeGoal=1,this.adtsTried=!1,this.audioOff=!1,this.vEnd=0;let s=e=>{this.d.diagnostics.metrics.decodeFailures++,r.onError(e,!0)},l=this.adapter.videoTrack;if(l){this.renderer=new De(this.container),this.renderer.rot=l.rotation||0,this.vdm=new Fe(s,this.frameCap+8);let e=l.info.codec;this.fps=l.info.duration>0&&l.index.count>0?Math.max(1,l.index.count/l.info.duration):30,this.vBytesPer=Math.max(1e3,(l.info.bitrate||4e6)/8/this.fps),this.vBatch=Math.max(4,Math.min(90,Math.round(4194304/this.vBytesPer)));let t={codec:e.codec,codedWidth:l.info.width,codedHeight:l.info.height,description:\"h264\"===e.family||\"hevc\"===e.family?e.description:void 0,optimizeForLatency:!0},n=\"no-preference\";try{(await globalThis.VideoDecoder.isConfigSupported({...t,hardwareAcceleration:\"prefer-hardware\"})).supported&&(n=\"prefer-hardware\")}catch{}this.hwMode=n,await this.vdm.configure({...t,hardwareAcceleration:n})}let o=this.adapter.audioTrack;if(o&&this.audio){let e=o.info.codec;this.adm=new Ae(e=>this.audio.push(e),e=>this.onAudioError(e)),await this.adm.configure({codec:e.codec,sampleRate:o.info.sampleRate||44100,numberOfChannels:o.info.channels||2,description:e.description})}if(this.audio?.setVolume(this.volume,this.muted),!this.vdm&&!this.adm)throw new q(\"no-playable-track\",\"\\u6ca1\\u6709\\u53ef\\u89e3\\u7801\\u7684\\u8f68\\u9053\");this.sync=new Re(this.clock,this.vdm,this.renderer,{onFirstFrame:()=>{this.firstFrame||(this.firstFrame=!0,r.onFirstFrame())},onStarved:()=>{this.held=!0,this.stalls++,this.resumeGoal=Math.min(4,1+.5*this.stalls),this.clock.hold(),this.rebaseToVideo(),r.onWaiting(\"starved\")},onResumed:()=>{}}),r.onMetadata?.(),this.positionTo(Math.max(0,Math.min(e,Math.max(0,this.duration-.1)))),this.timer=setInterval(()=>this.tick(),100),this.feed(this.fillGen);let u=Date.now();for(;!this.destroyed&&!(this.vdm?this.sync.presented>0||this.vdm.ready>0:this.audio.queuedSeconds()>.1);){if(Date.now()-u>25e3)throw new q(\"data-timeout\",\"\\u7b49\\u5f85\\u9996\\u5e27\\u8d85\\u8fc7 25 \\u79d2\",!0);await Oe(30)}if(this.vdm){let e=Date.now();for(;!this.destroyed&&!this.videoSettled()&&this.aheadSec()<.8&&Date.now()-e<4e3;)await Oe(40)}!this.vdm&&!this.firstFrame&&(this.firstFrame=!0,r.onFirstFrame())}positionTo(e){let{videoStart:t}=this.adapter.position(e);this.position=e,this.resetQueues&&this.resetQueues(),this.videoFlushed=this.audioFlushed=!1,this.vdm?.reset(e),this.adm?.reset(e),this.audio?.flush(),this.audio?.setPosition(e),this.clock instanceof Ne&&this.clock.seekTo(e),this.sync?.resetStill()}resetQueues(){this.vq=[],this.vqBytes=0,this.vqSec=0,this.aq=[],this.aqSec=0,this.vPend=[],this.aPend=[],this.audioGen=(this.audioGen||0)+1}videoSettled(){return!this.vdm||this.adapter.videoEof&&!this.vPend.length&&!this.vq.length}aheadSec(){return this.vdm?(this.vdm.ready+this.vdm.queueSize)/(this.fps||30)+Math.max(0,this.vqSec):0}readyToResume(){let e=this.vdm;if(!e)return!0;let t=this.videoSettled(),n=Math.min(this.resumeGoal,Math.max(.5,this.vqCap/(this.vBytesPer*this.fps)*.7));return t&&(e.ready>0||this.sync?.videoDone)||e.ready>=Math.min(3,this.frameCap)&&this.aheadSec()>=n}rebaseToVideo(){let e=this.sync?.lastPts;null==e||!isFinite(e)||this.rebaseTo(Math.max(0,e))}rebaseTo(e){this.position=e,this.audio?(this.audio.flush(),this.audio.setPosition(e)):this.clock instanceof Ne&&this.clock.seekTo(e),this.resetAudio(e)}resetAudio(e){!this.adm||!this.adapter.a||(this.audioGen++,this.aPend=[],this.aq=[],this.aqSec=0,this.audioFlushed=!1,this.adm.reset(e),this.adapter.a.next=ve.locateAt(this.adapter.audioTrack,e).index)}onAudioError(e){if(!this.destroyed&&!this.audioOff){if(!this.adtsTried&&this.adm&&this.adm.switchToAdts())return this.adtsTried=!0,this.d.events.onWarn?.(\"\\u97f3\\u9891\\u89e3\\u7801\\u5668\\u51fa\\u9519\\uff0c\\u5df2\\u6539\\u7528 ADTS \\u5c01\\u88c5\\u91cd\\u8bd5\\uff1a\"+String(e?.message||e)),this.audio?.flush(),void this.resetAudio(this.currentTime());this.disableAudio(e)}}disableAudio(e){if(!this.audioOff){this.audioOff=!0,this.d.events.onWarn?.(\"\\u97f3\\u9891\\u89e3\\u7801\\u5931\\u8d25\\uff0c\\u5df2\\u9759\\u97f3\\u64ad\\u653e\\u753b\\u9762\\uff1a\"+String(e?.message||e));try{this.adm?.close()}catch{}this.adm=null,this.audioGen++,this.aPend=[],this.aq=[],this.aqSec=0,this.adapter.a=null,this.audio?.flush()}}async feed(e){let t=this.adapter;for(;!this.destroyed&&e===this.fillGen;){let n=!1;try{let r=this.vdm,i=this.adm,a=this.audio;if(r){let i=0,a=0;for(let e of this.vPend)i+=e.bytes,a+=e.sec;for(;this.vPend.length<this.vPar&&!t.videoEof&&this.vqBytes+i<this.vqCap&&this.vqSec+a<this.vqTarget;){let e=t.reserveVideo(this.vBatch);if(!e)break;let s=t.spanInfo(t.videoTrack,e.i,e.l),l={i:e.i,l:e.l,bytes:s.bytes,sec:s.sec,done:!1,err:null,chunks:null},o=this.vqSec+(r.ready+r.queueSize)/this.fps<1.5&&0===this.vPend.length?1:3;l.p=t.readVideo(e.i,e.l,o).then(e=>{l.chunks=e,l.done=!0},e=>{l.err=e,l.done=!0}),this.vPend.push(l),i+=l.bytes,a+=l.sec,n=!0}for(;this.vPend.length&&this.vPend[0].done;){let e=this.vPend.shift();if(e.err)throw t.v&&(t.v.next=e.i),this.vPend.length=0,e.err;for(let t of e.chunks)this.vq.push(t),this.vqBytes+=t.byteLength,this.vqSec+=(t.duration||0)/1e6,this.vEnd=(t.timestamp+(t.duration||0))/1e6;n=!0}for(;this.vq.length&&r.queueSize<8&&r.ready+r.queueSize<this.frameCap;){let e=this.vq.shift();this.vqBytes-=e.byteLength,this.vqSec=Math.max(0,this.vqSec-(e.duration||0)/1e6),r.decode(e),n=!0}t.videoEof&&!this.vPend.length&&!this.vq.length&&!this.videoFlushed&&(this.videoFlushed=!0,r.flush().then(()=>{e===this.fillGen&&this.sync&&(this.sync.videoDone=!0)},()=>{}))}if(i&&a&&!this.audioOff){let e=a.queuedSeconds()+this.aqSec;if(!this.aPend.length&&!t.audioEof&&e<4){let r=t.reserveAudio(48);if(r){let i={i:r.i,gen:this.audioGen,done:!1,err:null,chunks:null};i.p=t.readAudio(r.i,r.l,e<.5?1:3).then(e=>{i.chunks=e,i.done=!0},e=>{i.err=e,i.done=!0}),this.aPend.push(i),n=!0}}for(;this.aPend.length&&this.aPend[0].done;){let e=this.aPend.shift();if(e.gen===this.audioGen){if(e.err)throw t.a&&(t.a.next=e.i),this.aPend.length=0,e.err;for(let t of e.chunks)this.aq.push(t),this.aqSec+=(t.duration||0)/1e6;n=!0}}for(;this.adm&&this.aq.length&&this.adm.queueSize<8&&a.queuedSeconds()<3;){let e=this.aq.shift();this.aqSec=Math.max(0,this.aqSec-(e.duration||0)/1e6),this.adm.decode(e),n=!0}this.adm&&t.audioEof&&!this.aPend.length&&!this.aq.length&&!this.audioFlushed&&(this.audioFlushed=!0,this.adm.flush().catch(()=>{}))}this.feedErrors=0}catch(t){if(this.destroyed||e!==this.fillGen||B(t))return;let n=t instanceof q?t:new q(\"network-error\",String(t?.message||t),!0,t);if(++this.feedErrors>6||!n.retriable)return void this.d.events.onError(n,!0);this.d.events.onError(n,!1),await Oe(Math.min(3e3,400*this.feedErrors))}n||await Oe(15)}}tick(){if(this.destroyed)return;let e=this.currentTime();if(this.held&&this.wantPlaying){let e=!this.vdm||this.sync?.videoDone||this.readyToResume(),t=!this.audio||this.audio.queuedSeconds()>=.25||this.adapter.audioEof;e&&t&&(this.held=!1,this.clock.start(this.position),this.sync&&(this.sync.starved=!1),this.d.events.onPlaying())}this.clock.running&&(this.position=e),this.wantPlaying&&!this.held&&this.adapter.videoEof&&this.adapter.audioEof&&e>=this.duration-.05&&!this.ended&&(this.ended=!0,this.wantPlaying=!1,this.clock.hold(),this.d.events.onEnded()),!this.vdm&&this.wantPlaying&&this.adapter.audioEof&&this.audio&&0===this.audio.queuedSeconds()&&!this.ended&&e>0&&(this.ended=!0,this.wantPlaying=!1,this.clock.hold(),this.d.events.onEnded())}currentTime(){return Math.min(this.clock.now(),this.duration||1/0)}async play(){if(this.destroyed)throw new q(\"destroyed\",\"\\u64ad\\u653e\\u5668\\u5df2\\u5173\\u95ed\");this.ended&&(this.ended=!1,await this.seek(0,this.d.session.bumpSeek())),this.wantPlaying=!0,this.held=!1,await this.clock.start(this.position),this.d.events.onPlaying()}pause(){this.wantPlaying=!1,this.position=this.currentTime(),this.clock.hold(),this.d.events.onPaused()}async seek(e,t){if(this.destroyed)return;this.latestSeek=t;let n=()=>this.destroyed||t!==this.latestSeek||!this.d.session.isCurrentSeek(t),r=Math.max(0,Math.min(e,Math.max(0,this.duration-.05))),i=this.wantPlaying;this.fillGen++,this.d.loader.cancelObsolete(t),this.clock.hold(),this.ended=!1,this.held=!1,this.positionTo(r);let a=this.fillGen;this.feed(a);let s=Date.now();for(;!n();){let e=!this.vdm||(this.sync?.presented??0)>0&&!this.sync.needStill||this.vdm.ready>0||this.adapter.videoEof,t=!this.audio||this.audio.queuedSeconds()>.1||this.adapter.audioEof;if(e&&t)break;if(Date.now()-s>2e4)throw new q(\"seek-timeout\",\"Seek \\u8d85\\u65f6\\uff08\\u89e3\\u7801\\u6570\\u636e\\u672a\\u80fd\\u53ca\\u65f6\\u5c31\\u7eea\\uff09\",!0);await Oe(25)}n()||(i&&await this.clock.start(r),this.d.events.onSeeked(t))}setVolume(e){this.volume=e,this.audio?.setVolume(e,this.muted)}setMuted(e){this.muted=e,this.audio?.setVolume(this.volume,e)}setPlaybackRate(e){this.rate=e,this.clock.setRate(e)}getCurrentTime(){return this.currentTime()}getBuffered(){let e=this.currentTime(),t=this.vdm?e+this.aheadSec():this.audio?Math.max(e,this.audio.lastQueuedEnd()):e;return t=Math.min(t,this.duration||t),t>e?[{start:e,end:t}]:[]}getStats(){return{backend:\"webcodecs\",videoQueue:this.vdm?.queueSize??0,readyFrames:this.vdm?.ready??0,liveVideoFrames:this.vdm?.live??0,closedVideoFrames:this.vdm?.closedFrames??0,droppedFrames:this.vdm?.dropped??0,liveAudioData:this.audio?.liveAudioData??0,closedAudioData:this.audio?.closedAudioData??0,audioQueueSec:Number((this.audio?.queuedSeconds()??0).toFixed(2)),presented:this.sync?.presented??0,rate:this.rate,vqSec:Number(Math.max(0,this.vqSec||0).toFixed(2)),vqMB:Number(((this.vqBytes||0)/1048576).toFixed(1)),pend:this.vPend?.length??0,stalls:this.stalls??0,goal:this.resumeGoal,hw:this.hwMode,rot:this.renderer?.rot??0,audioOff:!!this.audioOff,adts:!!this.adm?.adts}}async destroy(){this.destroyed||(this.destroyed=!0,this.fillGen++,this.vq=[],this.aq=[],this.vPend=[],this.aPend=[],this.timer&&clearInterval(this.timer),this.timer=null,this.sync?.destroy(),this.sync=null,this.clock.hold(),this.vdm?.close(),this.adm?.close(),this.renderer?.destroy(),await(this.audio?.destroy()),this.vdm=null,this.adm=null,this.renderer=null,this.audio=null,this.container=null)}},je=class e{static planFor(e,t){let n=e.video,r=\"mse\"===t?\"mse\":\"webcodecs\",i=e.audioCandidates.find(e=>e[r]),a=!!n&&n[r],s=e.audioCandidates.length>0;return!a||s&&!i?a&&s&&!i?{backend:t,mode:\"video-only\",videoTrackId:n.track.id,reasons:[\"\\u97f3\\u9891\\u7f16\\u7801\\u5728\\u8be5\\u540e\\u7aef\\u4e0d\\u53d7\\u652f\\u6301\\uff1a\\u4ec5\\u64ad\\u653e\\u753b\\u9762\"],alternatives:e.plan.alternatives}:!n&&i?{backend:t,mode:\"full\",audioTrackId:i.track.id,reasons:[],alternatives:e.plan.alternatives}:!a&&i?{backend:t,mode:\"audio-only\",audioTrackId:i.track.id,reasons:[\"\\u89c6\\u9891\\u7f16\\u7801\\u5728\\u8be5\\u540e\\u7aef\\u4e0d\\u53d7\\u652f\\u6301\\uff1a\\u4ec5\\u64ad\\u653e\\u97f3\\u9891\"],alternatives:e.plan.alternatives}:null:{backend:t,mode:\"full\",videoTrackId:n.track.id,audioTrackId:i?.track.id,reasons:[],alternatives:e.plan.alternatives}}static available(t){return[\"mse\",\"webcodecs\"].filter(n=>\"full\"===e.planFor(t,n)?.mode)}static fallbackFor(t,n){return e.available(t).find(e=>e!==n)||null}};o(je,\"defaultFactory\",(e,t)=>\"mse\"===e?new ze(t):new Ie(t));var $e=je,Ue=0,qe=class{constructor(){o(this,\"id\"),o(this,\"requestGeneration\",0),o(this,\"seekGeneration\",0),o(this,\"ctrl\",new AbortController),o(this,\"_active\",!0),Ue++,this.id=`ps${Date.now().toString(36)}${Ue.toString(36)}${Math.floor(1679616*Math.random()).toString(36)}`}get active(){return this._active}get signal(){return this.ctrl.signal}bumpSeek(){return++this.seekGeneration}bumpRequest(){return++this.requestGeneration}guard(){let e=this.requestGeneration;return()=>this._active&&e===this.requestGeneration}isCurrentSeek(e){return this._active&&e===this.seekGeneration}invalidate(){this._active&&(this._active=!1,this.ctrl.abort())}},Be=class{constructor(e){o(this,\"onChange\",e),o(this,\"state\",\"idle\"),o(this,\"ctx\",{wantPlay:!1}),o(this,\"ignored\",[])}dispatch(e){let t=function(e,t,n){if(\"destroyed\"===e)return null;if(\"CLOSE\"===t)return\"destroyed\";if(\"OPEN\"===t)return\"initializing\";if(\"UNSUPPORTED\"===t)return\"unsupported\";if((\"DECODE_ERROR\"===t||\"NETWORK_ERROR\"===t)&&\"idle\"!==e)return\"error\";if(\"SWITCH_BACKEND\"===t&&\"idle\"!==e)return\"switching-backend\";if(\"RETRY\"===t)return\"error\"===e||\"unsupported\"===e?\"initializing\":null;switch(e){case\"idle\":default:return null;case\"initializing\":return\"LOAD_METADATA\"===t?\"loading-metadata\":\"METADATA_READY\"===t?\"loading-first-frame\":null;case\"loading-metadata\":return\"METADATA_READY\"===t?\"loading-first-frame\":null;case\"loading-first-frame\":return\"FIRST_FRAME\"===t?\"ready\":\"PLAY_STARTED\"===t?\"playing\":\"PAUSE\"===t?\"paused\":\"SEEK_START\"===t?\"seeking\":null;case\"ready\":return\"PLAY_STARTED\"===t?\"playing\":\"SEEK_START\"===t?\"seeking\":\"PAUSE\"===t?\"paused\":null;case\"playing\":return\"WAITING\"===t?\"buffering\":\"PAUSE\"===t?\"paused\":\"SEEK_START\"===t?\"seeking\":\"ENDED\"===t?\"paused\":null;case\"buffering\":return\"PLAY_STARTED\"===t?\"playing\":\"PAUSE\"===t?\"paused\":\"SEEK_START\"===t?\"seeking\":\"ENDED\"===t?\"paused\":null;case\"seeking\":return\"SEEK_DONE\"===t?n.wantPlay?\"playing\":\"paused\":\"SEEK_START\"===t?\"seeking\":null;case\"paused\":return\"PLAY_STARTED\"===t?\"playing\":\"SEEK_START\"===t?\"seeking\":null;case\"switching-backend\":return\"SWITCH_DONE\"===t?\"loading-first-frame\":null;case\"error\":case\"unsupported\":return\"SWITCH_BACKEND\"===t?\"switching-backend\":null}}(this.state,e,this.ctx);if(null===t)return this.ignored.length>50&&this.ignored.shift(),this.ignored.push(`${this.state}\\xd7${e}`),this.state;if(t!==this.state){let n=this.state;this.state=t,this.onChange(t,n,e)}return this.state}},He=(e,t,n)=>Math.min(n,Math.max(t,e)),Ve=class{constructor(e={}){o(this,\"session\",new qe),o(this,\"diag\",new ie(this.session.id)),o(this,\"machine\"),o(this,\"backend\",null),o(this,\"loader\",null),o(this,\"deps\",null),o(this,\"seekMgr\",null),o(this,\"container\",null),o(this,\"source\",null),o(this,\"report\",null),o(this,\"plan\",null),o(this,\"info\",null),o(this,\"file\",null),o(this,\"error\",null),o(this,\"wantPlay\",!1),o(this,\"backendReady\",!1),o(this,\"pendingSeek\",null),o(this,\"lastTime\",0),o(this,\"autoplayBlocked\",!1),o(this,\"notice\",\"\"),o(this,\"warnings\",[]),o(this,\"seekTarget\",null),o(this,\"slow\",!1),o(this,\"stateSince\",Date.now()),o(this,\"volume\",1),o(this,\"muted\",!1),o(this,\"rate\",1),o(this,\"destroyed\",!1),o(this,\"listeners\",new Set),o(this,\"snap\"),o(this,\"poll\",null),o(this,\"triedFallback\",!1),o(this,\"playingSeen\",!1),o(this,\"recoveries\",0),o(this,\"opts\"),o(this,\"factory\"),o(this,\"ok\",()=>!1),o(this,\"subscribe\",e=>(this.listeners.add(e),()=>{this.listeners.delete(e)})),o(this,\"getSnapshot\",()=>this.snap),this.opts=e,this.factory=e.factory||$e.defaultFactory,this.machine=new Be(e=>{this.stateSince=Date.now(),this.slow=!1,this.diag.setState(e),\"buffering\"===e?this.diag.bufferingStart():this.diag.bufferingEnd(),this.notify()});let t=void 0===e.storage?We():e.storage;if(t){let e=parseFloat(t.getItem(\"gp_pv_vol\")||\"\");isFinite(e)&&(this.volume=He(e,0,1)),this.muted=\"1\"===t.getItem(\"gp_pv_muted\")}this.snap=this.buildSnapshot()}getState(){return this.machine.state}getDiagnostics(){return{metrics:{...this.diag.metrics,state:this.machine.state,backend:this.backend?.type||this.diag.metrics.backend},network:this.loader?this.loader.getStats():{},backendStats:this.backend?.getStats()||{},trace:this.diag.trace.recent(40)}}buildSnapshot(){let e=this.backend&&this.backendReady?this.backend:null;return{state:this.machine.state,currentTime:this.seekTarget??(e?e.getCurrentTime():this.lastTime),duration:this.info?.duration||0,buffered:e?e.getBuffered():[],volume:this.volume,muted:this.muted,rate:this.rate,backend:this.backend?.type||null,error:this.error,report:this.report,plan:this.plan,info:this.info,file:this.file,wantPlay:this.wantPlay,slow:this.slow,autoplayBlocked:this.autoplayBlocked,seekTarget:this.seekTarget,notice:this.notice,warnings:this.warnings,availableBackends:this.report?$e.available(this.report):[],source:this.source,sessionId:this.session.id}}notify(){this.destroyed&&\"destroyed\"!==this.machine.state||(this.snap=this.buildSnapshot(),this.listeners.forEach(e=>e()))}dispatch(e){this.machine.ctx.wantPlay=this.wantPlay,this.machine.dispatch(e)}attach(e){this.container=e}async open(e,t={}){if(this.destroyed)return;if(!this.container)throw new q(\"no-container\",\"\\u64ad\\u653e\\u5668\\u5bb9\\u5668\\u672a\\u5c31\\u7eea\");this.teardown(!1);let n=new qe;this.session=n,this.ok=n.guard();let r=this.ok;this.diag=new ie(n.id),this.diag.markOpen(),this.source=e,this.error=null,this.report=null,this.plan=null,this.info=null,this.file=null,this.notice=\"\",this.warnings=[],this.autoplayBlocked=!1,this.triedFallback=!1,this.backendReady=!1,this.pendingSeek=null,this.seekTarget=null,this.playingSeen=!1;let i=t.startTime||0;this.lastTime=i,this.wantPlay=!1!==t.autoplay,this.dispatch(\"OPEN\");let a=new ye({sessionId:n.id,fetchImpl:this.opts.fetchImpl,trace:this.diag.trace,...this.opts.loaderOptions}),s=new ee(a);this.loader=a;let l={loader:a,demuxer:s,plan:{backend:null,mode:\"unsupported\",reasons:[],alternatives:[]},report:null,events:this.makeEvents(r),session:n,diagnostics:this.diag,memoryGB:(this.opts.env||O()).memoryGB};this.deps=l,this.seekMgr=new be({session:n,doSeek:(e,t)=>this.doSeek(e,t),cancelObsolete:e=>a.cancelObsolete(e),onSeekStart:(e,t)=>{this.seekTarget=e,this.diag.seekStart(t),this.backendReady&&this.dispatch(\"SEEK_START\"),this.notify()},onSeekDone:(e,t)=>{this.diag.seekDone(t),this.seekTarget=null,this.lastTime=e,this.dispatch(\"SEEK_DONE\"),this.notify()},onSeekFailed:(e,t)=>{this.seekTarget=null,this.recoverFromSeekFailure(e,t)}},this.opts.seekIntervalMs??120),this.startPoll(),this.dispatch(\"LOAD_METADATA\");let o=this.opts.env||O(),u=null;if(o.mediaSource&&\"webcodecs\"!==t.backend)try{u=this.factory(\"mse\",l),u.prepare(this.container),this.backend=u,this.diag.metrics.backend=\"mse\",this.wantPlay&&this.issuePlay(u,r)}catch(e){u=null,this.backend=null,this.warnings.push(\"MSE \\u5916\\u58f3\\u521b\\u5efa\\u5931\\u8d25\\uff1a\"+String(e?.message||e))}this.notify();try{if(this.file=await a.open(e),!r()||(this.info=await s.init(),!r()))return;this.warnings=[...this.warnings,...s.warnings],this.diag.once(\"metadataMs\");let n=await async function(e,t=O()){let n=e.tracks.find(e=>\"video\"===e.kind)||null,r=e.tracks.filter(e=>\"audio\"===e.kind),i=n&&e.duration&&Math.round(n.sampleCount/e.duration)||30,a=n?await $(n,t,i):null,s=await Promise.all(r.map(e=>$(e,t))),l=!!t.hasAudioContext&&!!t.hasCanvas,o=e=>s.find(e)||null,u=[],c={backend:null,mode:\"unsupported\",reasons:u,alternatives:[]},d=o(e=>e.mse),h=o(e=>e.webcodecs),f=!(!a?.mse||r.length&&!d),p=!!a?.webcodecs&&l&&(!r.length||!!h),m=e=>{c.alternatives.includes(e)||c.alternatives.push(e)};return f?(c.backend=\"mse\",c.mode=\"full\",c.videoTrackId=a.track.id,c.audioTrackId=d?.track.id):p?(c.backend=\"webcodecs\",c.mode=\"full\",c.videoTrackId=a.track.id,c.audioTrackId=h?.track.id,u.push(\"MSE \\u4e0d\\u652f\\u6301\\u8be5\\u7ec4\\u5408\\uff0c\\u6539\\u7528 WebCodecs \\u540e\\u7aef\\uff08\\u672a\\u7ecf\\u6240\\u6709\\u8bbe\\u5907\\u9a8c\\u8bc1\\uff09\\u3002\")):a?.mse&&r.length&&!d?(c.backend=\"mse\",c.mode=\"video-only\",c.videoTrackId=a.track.id,u.push(\"\\u97f3\\u9891\\u7f16\\u7801\\u4e0d\\u53d7\\u652f\\u6301\\uff1a\\u53ea\\u80fd\\u64ad\\u653e\\u753b\\u9762\\uff08\\u65e0\\u58f0\\u97f3\\uff09\\u3002\")):!d||a&&(a.mse||a.webcodecs)?!h||!l||a&&(a.mse||a.webcodecs)?a&&!a.mse&&!a.webcodecs&&r.length:(c.backend=\"webcodecs\",c.mode=a?\"audio-only\":\"full\",c.audioTrackId=h.track.id):(c.backend=\"mse\",c.mode=a?\"audio-only\":\"full\",c.audioTrackId=d.track.id),f&&m(\"mse\"),p&&m(\"webcodecs\"),c.backend&&m(c.backend),\"audio-only\"===c.mode?u.push(...U(a,null),\"\\u5df2\\u5207\\u6362\\u4e3a\\u4ec5\\u64ad\\u653e\\u97f3\\u9891\\uff1a\\u753b\\u9762\\u4e0d\\u53ef\\u7528\\uff0c\\u5c01\\u9762\\u4e0e\\u4e0b\\u8f7d\\u4ecd\\u7136\\u4fdd\\u7559\\u3002\"):(\"unsupported\"===c.mode||\"video-only\"===c.mode)&&u.push(...U(a,s[0]||null)),a?.capability&&a.capability.supported&&!a.capability.smooth&&u.push(\"\\u63d0\\u793a\\uff1a\\u8bbe\\u5907\\u89e3\\u7801\\u6b64\\u89c6\\u9891\\u53ef\\u80fd\\u4e0d\\u591f\\u6d41\\u7545\\u3002\"),!t.mediaSource&&!t.videoDecoder&&u.push(\"\\u5f53\\u524d\\u6d4f\\u89c8\\u5668\\u65e2\\u6ca1\\u6709 MSE \\u4e5f\\u6ca1\\u6709 WebCodecs\\u3002\"),{video:a,audio:s.find(e=>e.track.id===c.audioTrackId)||s[0]||null,audioCandidates:s,plan:c,env:{mse:!!t.mediaSource,videoDecoder:!!t.videoDecoder,audioDecoder:!!t.audioDecoder,mediaCapabilities:!!t.mediaCapabilities,cores:t.cores,memoryGB:t.memoryGB}}}(this.info,o);if(!r())return;this.report=n,l.report=n,this.diag.metrics.codec=[n.video?.track.codec.codec,n.audio?.track.codec.codec].filter(Boolean).join(\" + \");let u=n.plan;if(t.backend&&t.backend!==u.backend&&(u=$e.planFor(n,t.backend)||u),this.plan=u,l.plan=u,this.notice=\"audio-only\"===u.mode?\"\\u89c6\\u9891\\u7f16\\u7801\\u4e0d\\u53d7\\u652f\\u6301\\uff0c\\u4ec5\\u64ad\\u653e\\u97f3\\u9891\":\"video-only\"===u.mode?\"\\u97f3\\u9891\\u7f16\\u7801\\u4e0d\\u53d7\\u652f\\u6301\\uff0c\\u4ec5\\u64ad\\u653e\\u753b\\u9762\":\"webcodecs\"===u.backend?\"\\u4f7f\\u7528 WebCodecs \\u540e\\u7aef\\u64ad\\u653e\":\"\",!u.backend)return await this.dropBackend(),this.error=new q(\"codec-unsupported\",u.reasons.join(\"\\n\")||\"\\u5f53\\u524d\\u6d4f\\u89c8\\u5668\\u65e0\\u6cd5\\u64ad\\u653e\\u6b64\\u6587\\u4ef6\\u7684\\u7f16\\u7801\",!1),this.dispatch(\"UNSUPPORTED\"),void this.notify();if(this.dispatch(\"METADATA_READY\"),!r())return;if(!this.backend||this.backend.type!==u.backend){await this.dropBackend();let e=this.factory(u.backend,l);e.prepare(this.container),this.backend=e,this.diag.metrics.backend=u.backend,this.wantPlay&&\"mse\"===u.backend&&this.issuePlay(e,r)}this.notify(),await this.initBackend(this.backend,this.pendingSeek??i,r)}catch(e){if(!r()||B(e))return;await this.handleFatal(this.toPlayerError(e),i)}}async initBackend(e,t,n){if(await e.init(t),n()&&this.backend===e){if(this.backendReady=!0,this.diag.once(\"initMs\"),this.settlePlaying(),e.setVolume(this.volume),e.setMuted(this.muted),e.setPlaybackRate(this.rate),null!==this.pendingSeek){let e=this.pendingSeek;this.pendingSeek=null,this.seek(e)}this.wantPlay&&\"webcodecs\"===e.type&&this.issuePlay(e,n),this.notify()}}settlePlaying(){this.playingSeen&&this.wantPlay&&\"ready\"===this.machine.state&&this.dispatch(\"PLAY_STARTED\")}issuePlay(e,t){e.play().then(()=>{t()&&this.notify()},e=>{if(!t())return;let n=e?.name;if(\"AbortError\"!==n&&!B(e)){if(\"NotAllowedError\"===n)return this.autoplayBlocked=!0,this.wantPlay=!1,this.diag.metrics.playRejected=\"NotAllowedError\",this.dispatch(\"PAUSE\"),void this.notify();if(\"NotSupportedError\"===n)return void this.handleFatal(new q(\"codec-unsupported\",\"\\u6d4f\\u89c8\\u5668\\u62d2\\u7edd\\u64ad\\u653e\\u6b64\\u5a92\\u4f53\\uff1a\"+e.message,!1,e),this.lastTime);this.diag.metrics.playRejected=String(n||e)}})}makeEvents(e){return{onMetadata:()=>{},onFirstFrame:()=>{e()&&(this.diag.once(\"firstFrameMs\"),this.dispatch(\"FIRST_FRAME\"),this.settlePlaying())},onPlaying:()=>{e()&&(this.diag.once(\"clickToPlayMs\"),this.diag.bufferingEnd(),this.wantPlay=!0,this.autoplayBlocked=!1,this.playingSeen=!0,this.dispatch(\"PLAY_STARTED\"))},onWaiting:()=>{e()&&(\"playing\"===this.machine.state&&this.dispatch(\"WAITING\"),this.notify())},onPaused:()=>{e()&&(this.playingSeen=!1,(\"playing\"===this.machine.state||\"buffering\"===this.machine.state)&&(this.wantPlay=!1,this.dispatch(\"PAUSE\")))},onEnded:()=>{e()&&(this.playingSeen=!1,this.wantPlay=!1,this.dispatch(\"ENDED\"))},onSeeked:()=>{},onWarn:t=>{e()&&(this.warnings=[...this.warnings,t],this.notify())},onError:(t,n)=>{e()&&(n?this.handleFatal(t,this.safeTime()):(this.slow=!0,this.diag.metrics.recoveries++,this.notify()))}}}toPlayerError(e){if(e instanceof q)return e;if(e&&(\"QuotaExceededError\"===e.name||\"InvalidStateError\"===e.name))return new q(\"sourcebuffer-error\",\"MSE \\u521d\\u59cb\\u5316\\u5931\\u8d25\\uff1a\"+String(e.message||e.name),!1,e);let t=e?.kind,n=String(e?.message||e);return t?new q(\"network-\"+t,{http2:\"\\u7f51\\u7edc\\u4f20\\u8f93\\u9519\\u8bef\\uff08HTTP/2 \\u534f\\u8bae\\u9519\\u8bef\\uff09\\uff0c\\u5df2\\u81ea\\u52a8\\u91cd\\u8bd5\\u4ecd\\u5931\\u8d25\",network:\"\\u7f51\\u7edc\\u9519\\u8bef\",timeout:\"\\u8bf7\\u6c42\\u8d85\\u65f6\",http:n,\"range-mismatch\":\"\\u670d\\u52a1\\u5668\\u8fd4\\u56de\\u7684 Range \\u4e0e\\u8bf7\\u6c42\\u4e0d\\u7b26\",\"length-mismatch\":\"\\u670d\\u52a1\\u5668\\u8fd4\\u56de\\u7684\\u6570\\u636e\\u957f\\u5ea6\\u4e0d\\u7b26\",\"range-ignored\":\"\\u670d\\u52a1\\u5668\\u4e0d\\u652f\\u6301 Range\\uff0c\\u65e0\\u6cd5\\u6d41\\u5f0f\\u64ad\\u653e\",\"range-not-satisfiable\":\"\\u8bf7\\u6c42\\u7684\\u8303\\u56f4\\u8d85\\u51fa\\u6587\\u4ef6\\u5927\\u5c0f\"}[t]||n,!1!==e.retriable,e):new q(\"unknown\",n,!0,e)}safeTime(){try{return this.backend?.getCurrentTime()??this.lastTime}catch{return this.lastTime}}async dropBackend(){let e=this.backend;if(this.backend=null,this.backendReady=!1,e)try{await e.destroy()}catch{}}async handleFatal(e,t){if(!this.session.active||this.destroyed)return;if((\"codec-unsupported\"===e.code||\"decode-error\"===e.code||\"media-error\"===e.code||\"sourcebuffer-error\"===e.code||\"append-failed\"===e.code)&&this.report&&this.backend&&!this.triedFallback){let n=$e.fallbackFor(this.report,this.backend.type);if(n){this.triedFallback=!0,this.warnings.push(`${this.backend.type.toUpperCase()} \\u540e\\u7aef\\u5931\\u8d25\\uff08${e.message}\\uff09\\uff0c\\u56de\\u9000\\u5230 ${n.toUpperCase()}`);try{return void await this.switchBackend(n,t)}catch(t){e=this.toPlayerError(t)}}}this.error=e,this.diag.mark(\"error:\"+e.code);let n=e.code.startsWith(\"network\")||\"data-timeout\"===e.code||\"seek-timeout\"===e.code||e.code.startsWith(\"timeout\");this.lastTime=t,this.seekMgr?.destroy(),await this.dropBackend(),this.dispatch(\"codec-unsupported\"===e.code?\"UNSUPPORTED\":n?\"NETWORK_ERROR\":\"DECODE_ERROR\"),this.notify()}async recoverFromSeekFailure(e,t){if(!this.session.active)return;let n=this.toPlayerError(e);if(n.retriable&&this.recoveries<2&&this.source){this.recoveries++,this.diag.metrics.recoveries++;let e=this.source,n=this.wantPlay;return void await this.open(e,{autoplay:n,startTime:t})}await this.handleFatal(n,t)}async play(){if(this.destroyed)return;let e=this.machine.state;if(\"error\"===e||\"unsupported\"===e)return this.retry();this.wantPlay=!0,this.autoplayBlocked=!1,this.diag.once(\"clickToPlayMs\"),this.backend&&this.issuePlay(this.backend,this.ok),this.notify()}pause(){this.destroyed||(this.wantPlay=!1,this.backend?.pause(),(\"playing\"===this.machine.state||\"buffering\"===this.machine.state)&&this.dispatch(\"PAUSE\"),this.notify())}async togglePlay(){let e=this.machine.state;\"playing\"===e||\"buffering\"===e&&this.wantPlay?this.pause():await this.play()}seek(e){if(this.destroyed||!this.seekMgr)return Promise.resolve();let t=this.info?.duration||1/0,n=He(e,0,Math.max(0,t-.001));return this.seekTarget=n,this.lastTime=n,this.backendReady?(this.notify(),this.seekMgr.request(n)):(this.pendingSeek=n,this.notify(),Promise.resolve())}async doSeek(e,t){!this.backend||!this.backendReady||await this.backend.seek(e,t)}setVolume(e){this.volume=He(e,0,1),this.volume>0&&this.muted&&(this.muted=!1),this.backend?.setVolume(this.volume),this.backend?.setMuted(this.muted),this.persist(),this.notify()}setMuted(e){this.muted=e,this.backend?.setMuted(e),this.persist(),this.notify()}setPlaybackRate(e){this.rate=e,this.backend?.setPlaybackRate(e),this.notify()}persist(){let e=void 0===this.opts.storage?We():this.opts.storage;try{e?.setItem(\"gp_pv_vol\",String(this.volume)),e?.setItem(\"gp_pv_muted\",this.muted?\"1\":\"0\")}catch{}}async switchBackend(e,t){if(this.destroyed||!this.report||!this.deps||!this.container)return;let n=$e.planFor(this.report,e);if(!n)throw new q(\"backend-unavailable\",`${e.toUpperCase()} \\u540e\\u7aef\\u65e0\\u6cd5\\u64ad\\u653e\\u6b64\\u6587\\u4ef6`,!1);if(this.backend?.type===e&&this.backendReady)return;let r=t??this.safeTime(),i=this.wantPlay||\"playing\"===this.machine.state||\"buffering\"===this.machine.state;this.session.bumpRequest(),this.ok=this.session.guard();let a=this.ok;this.deps.events=this.makeEvents(a),this.diag.metrics.backendSwitches++,this.seekMgr?.destroy(),this.dispatch(\"SWITCH_BACKEND\"),this.lastTime=r,this.notify(),await this.dropBackend(),this.plan=n,this.deps.plan=n,this.notice=\"full\"===n.mode&&\"webcodecs\"===e?\"\\u4f7f\\u7528 WebCodecs \\u540e\\u7aef\\u64ad\\u653e\":\"\";let s=this.deps;this.seekMgr=new be({session:this.session,doSeek:(e,t)=>this.doSeek(e,t),cancelObsolete:e=>this.loader?.cancelObsolete(e),onSeekStart:(e,t)=>{this.seekTarget=e,this.diag.seekStart(t),this.dispatch(\"SEEK_START\"),this.notify()},onSeekDone:(e,t)=>{this.diag.seekDone(t),this.seekTarget=null,this.lastTime=e,this.dispatch(\"SEEK_DONE\"),this.notify()},onSeekFailed:(e,t)=>{this.seekTarget=null,this.recoverFromSeekFailure(e,t)}},this.opts.seekIntervalMs??120);let l=this.factory(e,s);l.prepare(this.container),this.backend=l,this.diag.metrics.backend=e,this.wantPlay=i,this.playingSeen=!1,this.dispatch(\"SWITCH_DONE\");try{i&&\"mse\"===e&&this.issuePlay(l,a),await this.initBackend(l,r,a)}catch(e){if(!a()||B(e))return;throw this.toPlayerError(e)}}async retry(){if(!this.source||this.destroyed)return;this.recoveries=0;let e=this.source;this.dispatch(\"RETRY\"),await this.open(e,{autoplay:!0,startTime:this.lastTime})}startPoll(){this.poll&&clearInterval(this.poll);let e={metadata:3e4,firstFrame:3e4,buffering:25e3,seeking:25e3,slow:6e3,...this.opts.timeouts};this.poll=setInterval(()=>{if(this.destroyed)return;let t=this.machine.state,n=Date.now()-this.stateSince,r=\"initializing\"===t||\"loading-metadata\"===t||\"loading-first-frame\"===t||\"buffering\"===t||\"seeking\"===t||\"switching-backend\"===t,i=\"initializing\"===t||\"loading-metadata\"===t?e.metadata:\"loading-first-frame\"===t||\"switching-backend\"===t?e.firstFrame:\"buffering\"===t?e.buffering:e.seeking;if(r&&(\"buffering\"!==t||this.wantPlay)){if(n>i)return void this.handleFatal(new q(\"buffering\"===t?\"buffer-timeout\":\"seeking\"===t?\"seek-timeout\":\"loading-first-frame\"===t?\"first-frame-timeout\":\"metadata-timeout\",\"buffering\"===t?\"\\u7f13\\u51b2\\u8d85\\u65f6\\uff1a\\u7f51\\u7edc\\u592a\\u6162\\u6216\\u8fde\\u63a5\\u4e2d\\u65ad\":\"seeking\"===t?\"\\u8df3\\u8f6c\\u8d85\\u65f6\":\"loading-first-frame\"===t?\"\\u9996\\u5e27\\u8d85\\u65f6\\uff1a\\u6570\\u636e\\u672a\\u80fd\\u53ca\\u65f6\\u5230\\u8fbe\":\"\\u8bfb\\u53d6\\u5a92\\u4f53\\u4fe1\\u606f\\u8d85\\u65f6\",!0),this.safeTime());n>e.slow&&!this.slow&&(this.slow=!0)}\"playing\"===this.machine.state&&(this.lastTime=this.safeTime()),this.notify()},this.opts.pollMs??250)}async teardown(e){this.poll&&(clearInterval(this.poll),this.poll=null),this.seekMgr?.destroy(),this.seekMgr=null,this.session.invalidate();let t=this.loader,n=this.backend;if(this.loader=null,this.backend=null,this.backendReady=!1,this.deps=null,n)try{await n.destroy()}catch{}if(t)try{await t.destroy()}catch{}}async destroy(){this.destroyed||(this.destroyed=!0,this.dispatch(\"CLOSE\"),await this.teardown(!0),this.listeners.clear())}};function We(){try{return typeof localStorage<\"u\"?localStorage:null}catch{return null}}var Ge=l(b(),1),Qe={play:\"M8 5v14l11-7z\",pause:\"M6 5h4v14H6zM14 5h4v14h-4z\",vol:\"M3 9v6h4l5 4V5L7 9H3zm13.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4z\",vol0:\"M3 9v6h4l5 4V5L7 9H3zm13.6 3 2.7-2.7-1.4-1.4-2.7 2.7-2.7-2.7-1.4 1.4 2.7 2.7-2.7 2.7 1.4 1.4 2.7-2.7 2.7 2.7 1.4-1.4z\",full:\"M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z\",exit:\"M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z\",x:\"M18.3 5.7 12 12l6.3 6.3-1.4 1.4L10.6 13.4 4.3 19.7 2.9 18.3 9.2 12 2.9 5.7 4.3 4.3l6.3 6.3 6.3-6.3z\",info:\"M11 7h2v2h-2zm0 4h2v6h-2zm1-9a10 10 0 1 0 0 20 10 10 0 0 0 0-20z\",retry:\"M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.73 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z\",warn:\"M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z\",download:\"M5 20h14v-2H5v2zM19 9h-4V3H9v6H5l7 7 7-7z\"};function Ke({name:e}){return(0,Ge.jsx)(\"svg\",{viewBox:\"0 0 24 24\",fill:\"currentColor\",\"aria-hidden\":\"true\",children:(0,Ge.jsx)(\"path\",{d:Qe[e]||Qe.info})})}var Ye=l(h(),1),Xe=l(b(),1),Ze=e=>{(!isFinite(e)||e<0)&&(e=0);let t=Math.floor(e/3600),n=Math.floor(e%3600/60),r=Math.floor(e%60);return(t?t+\":\"+String(n).padStart(2,\"0\"):String(n))+\":\"+String(r).padStart(2,\"0\")};function Je({currentTime:e,duration:t,buffered:n,seekTarget:r,disabled:i,onPreview:a,onCommit:s}){let l=(0,Ye.useRef)(null),[o,u]=(0,Ye.useState)(null),[c,d]=(0,Ye.useState)(null),h=(0,Ye.useCallback)(e=>{let n=l.current.getBoundingClientRect();return Math.max(0,Math.min(1,(e-n.left)/Math.max(1,n.width)))*t},[t]),f=o??r??e,p=t>0?Math.min(100,f/t*100):0;return(0,Xe.jsx)(\"div\",{ref:l,className:\"gpp-tl\"+(null!==o?\" drag\":\"\"),role:\"slider\",\"aria-label\":\"\\u64ad\\u653e\\u8fdb\\u5ea6\",\"aria-valuemin\":0,\"aria-valuemax\":Math.round(t),\"aria-valuenow\":Math.round(f),onPointerDown:e=>{if(i||!t)return;e.stopPropagation(),e.currentTarget.setPointerCapture(e.pointerId);let n=h(e.clientX);u(n),a?.(n)},onPointerMove:e=>{if(!t)return;let n=h(e.clientX);d(n),null!==o&&(u(n),a?.(n))},onPointerUp:e=>{if(null===o)return;let t=h(e.clientX);u(null),a?.(null),s(t)},onPointerCancel:()=>{u(null),a?.(null)},onPointerLeave:()=>d(null),onClick:e=>e.stopPropagation(),children:(0,Xe.jsxs)(\"div\",{className:\"bar\",children:[t>0&&n.map((e,n)=>(0,Xe.jsx)(\"div\",{className:\"buf\",style:{left:e.start/t*100+\"%\",width:Math.max(0,(e.end-e.start)/t*100)+\"%\"}},n)),(0,Xe.jsx)(\"div\",{className:\"pos\",style:{width:p+\"%\"}}),(0,Xe.jsx)(\"div\",{className:\"knob\",style:{left:p+\"%\"}}),(null!==c||null!==o)&&t>0&&(0,Xe.jsx)(\"div\",{className:\"hint\",style:{left:(o??c)/t*100+\"%\"},children:Ze(o??c)})]})})}var et=l(b(),1);function tt({snap:e,onPlay:t}){let n=e.state,r=\"\";switch(n){case\"initializing\":r=\"\\u6b63\\u5728\\u521d\\u59cb\\u5316\\u64ad\\u653e\\u5668\\u2026\";break;case\"loading-metadata\":r=\"\\u6b63\\u5728\\u8bfb\\u53d6\\u5a92\\u4f53\\u4fe1\\u606f\\u2026\";break;case\"loading-first-frame\":r=\"audio-only\"===e.plan?.mode?\"\\u6b63\\u5728\\u52a0\\u8f7d\\u97f3\\u9891\\u2026\":\"\\u6b63\\u5728\\u52a0\\u8f7d\\u9996\\u5e27\\u2026\";break;case\"buffering\":r=\"\\u7f13\\u51b2\\u4e2d\\u2026\";break;case\"seeking\":r=`\\u6b63\\u5728\\u8df3\\u8f6c\\u5230 ${Ze(e.seekTarget??e.currentTime)}\\u2026`;break;case\"switching-backend\":r=\"\\u6b63\\u5728\\u5207\\u6362\\u64ad\\u653e\\u5f15\\u64ce\\u2026\"}let i=!!r,a=!i&&(\"ready\"===n||\"paused\"===n)&&(e.autoplayBlocked||\"ready\"===n&&!e.wantPlay||\"paused\"===n&&!e.wantPlay);return(0,et.jsxs)(\"div\",{className:\"gpp-center\",children:[i&&(0,et.jsx)(\"div\",{className:\"gpp-spin\",role:\"status\",\"aria-label\":r}),i&&(0,et.jsxs)(\"div\",{className:\"gpp-status\"+(e.slow?\" slow\":\"\"),children:[r,e.slow?\"\\uff08\\u6bd4\\u5e73\\u65f6\\u6162\\uff0c\\u8bf7\\u7a0d\\u5019\\uff09\":\"\"]}),a&&(0,et.jsx)(\"button\",{className:\"gpp-bigplay\",\"aria-label\":\"\\u64ad\\u653e\",onClick:e=>{e.stopPropagation(),t()},children:(0,et.jsx)(Ke,{name:\"play\"})}),e.autoplayBlocked&&!i&&(0,et.jsx)(\"div\",{className:\"gpp-tip\",children:\"\\u6d4f\\u89c8\\u5668\\u963b\\u6b62\\u4e86\\u81ea\\u52a8\\u64ad\\u653e\\uff0c\\u8bf7\\u70b9\\u51fb\\u64ad\\u653e\"})]})}var nt=l(b(),1),rt=e=>null===e?(0,nt.jsx)(\"span\",{className:\"gpp-na\",children:\"\\u2014\"}):e?(0,nt.jsx)(\"span\",{className:\"gpp-ok\",children:\"\\u2713 \\u652f\\u6301\"}):(0,nt.jsx)(\"span\",{className:\"gpp-no\",children:\"\\u2717 \\u4e0d\\u652f\\u6301\"});function it({s:e,kind:t}){let n=e.track.codec;return(0,nt.jsxs)(\"tr\",{children:[(0,nt.jsx)(\"th\",{children:t}),(0,nt.jsxs)(\"td\",{children:[e.label,(0,nt.jsxs)(\"div\",{className:\"gpp-na\",children:[n.codec,n.fourcc&&n.fourcc!==n.codec.split(\".\")[0]?` \\xb7 ${n.fourcc}`:\"\"]}),\"video\"===e.track.kind&&(0,nt.jsxs)(\"div\",{className:\"gpp-na\",children:[e.track.width,\"\\xd7\",e.track.height,n.bitDepth?` \\xb7 ${n.bitDepth}-bit`:\"\",n.chroma?` \\xb7 ${n.chroma}`:\"\",n.hdr?` \\xb7 ${n.hdr}`:\"\"]}),\"audio\"===e.track.kind&&(0,nt.jsxs)(\"div\",{className:\"gpp-na\",children:[e.track.sampleRate,\" Hz \\xb7 \",e.track.channels,\" ch\"]}),e.notes.map((e,t)=>(0,nt.jsx)(\"div\",{className:\"gpp-no\",children:e},t))]}),(0,nt.jsx)(\"td\",{children:rt(e.mse)}),(0,nt.jsx)(\"td\",{children:rt(e.webcodecs)})]})}function at({report:e,info:t}){return e?(0,nt.jsxs)(\"div\",{children:[(0,nt.jsxs)(\"table\",{className:\"gpp-codec\",children:[(0,nt.jsx)(\"thead\",{children:(0,nt.jsxs)(\"tr\",{children:[(0,nt.jsx)(\"th\",{}),(0,nt.jsx)(\"th\",{children:\"\\u8f68\\u9053\"}),(0,nt.jsx)(\"th\",{children:\"MSE\"}),(0,nt.jsx)(\"th\",{children:\"WebCodecs\"})]})}),(0,nt.jsxs)(\"tbody\",{children:[e.video&&(0,nt.jsx)(it,{s:e.video,kind:\"\\u89c6\\u9891\"}),e.audioCandidates.map(e=>(0,nt.jsx)(it,{s:e,kind:\"\\u97f3\\u9891\"},e.track.id))]})]}),t&&(0,nt.jsxs)(\"div\",{className:\"gpp-na\",style:{marginTop:6},children:[t.brands.slice(0,4).join(\" / \"),\" \\xb7 moov \\u4f4d\\u4e8e\\u6587\\u4ef6\",t.moovAtEnd?\"\\u5c3e\\u90e8\":\"\\u5934\\u90e8\",\"\\uff08\",(t.moovSize/1024).toFixed(0),\" KB\\uff09\",t.moovAtEnd&&t.fileSize>52428800?\" \\xb7 \\u5efa\\u8bae ffmpeg -c copy -movflags +faststart \\u91cd\\u6392\\u4ee5\\u52a0\\u5feb\\u8d77\\u64ad\":\"\"]}),(0,nt.jsxs)(\"div\",{className:\"gpp-na\",style:{marginTop:4},children:[\"\\u73af\\u5883\\uff1aMSE \",e.env.mse?\"\\u6709\":\"\\u65e0\",\" \\xb7 VideoDecoder \",e.env.videoDecoder?\"\\u6709\":\"\\u65e0\",\" \\xb7 AudioDecoder \",e.env.audioDecoder?\"\\u6709\":\"\\u65e0\",\" \\xb7 MediaCapabilities \",e.env.mediaCapabilities?\"\\u6709\":\"\\u65e0\"]})]}):(0,nt.jsx)(\"div\",{className:\"gpp-na\",children:\"\\u7f16\\u7801\\u4fe1\\u606f\\u5c1a\\u672a\\u5c31\\u7eea\"})}var st=l(b(),1),lt={\"codec-unsupported\":\"\\u65e0\\u6cd5\\u89e3\\u7801\\u6b64\\u89c6\\u9891\\u7684\\u7f16\\u7801\",\"decode-error\":\"\\u89e3\\u7801\\u51fa\\u9519\",\"media-error\":\"\\u5a92\\u4f53\\u64ad\\u653e\\u51fa\\u9519\",\"container-unsupported\":\"\\u4e0d\\u652f\\u6301\\u7684\\u6587\\u4ef6\\u683c\\u5f0f\",\"not-mp4\":\"\\u4e0d\\u662f\\u6709\\u6548\\u7684 MP4 \\u6587\\u4ef6\",\"no-moov\":\"\\u6587\\u4ef6\\u4e0d\\u5b8c\\u6574\",\"moov-too-large\":\"\\u5a92\\u4f53\\u4fe1\\u606f\\u8fc7\\u5927\",\"fragmented-mp4\":\"\\u6682\\u4e0d\\u652f\\u6301\\u5206\\u7247 MP4\",\"buffer-timeout\":\"\\u7f13\\u51b2\\u8d85\\u65f6\",\"seek-timeout\":\"\\u8df3\\u8f6c\\u8d85\\u65f6\",\"metadata-timeout\":\"\\u8bfb\\u53d6\\u5a92\\u4f53\\u4fe1\\u606f\\u8d85\\u65f6\",\"first-frame-timeout\":\"\\u9996\\u5e27\\u52a0\\u8f7d\\u8d85\\u65f6\",\"data-timeout\":\"\\u6570\\u636e\\u52a0\\u8f7d\\u8d85\\u65f6\"};function ot({snap:e,onRetry:t,onClose:n,downloadUrl:r,onSwitch:i}){let a=e.error,s=\"unsupported\"===e.state,l=a&&lt[a.code]||(a?.code.startsWith(\"network\")?\"\\u7f51\\u7edc\\u9519\\u8bef\":s?\"\\u65e0\\u6cd5\\u64ad\\u653e\\u6b64\\u6587\\u4ef6\":\"\\u64ad\\u653e\\u51fa\\u9519\"),o=e.report?[\"mse\",\"webcodecs\"].filter(t=>e.availableBackends.includes(t)&&t!==e.backend):[];return(0,st.jsx)(\"div\",{className:\"gpp-err\",onClick:e=>e.stopPropagation(),onDoubleClick:e=>e.stopPropagation(),children:(0,st.jsxs)(\"div\",{className:\"box\",role:\"alert\",children:[(0,st.jsxs)(\"h3\",{children:[(0,st.jsx)(\"span\",{className:s?\"gpp-na\":\"gpp-no\",children:(0,st.jsx)(Ke,{name:\"warn\"})}),l]}),(0,st.jsx)(\"p\",{children:a?.message||\"\\u672a\\u77e5\\u9519\\u8bef\"}),a&&(0,st.jsxs)(\"div\",{className:\"gpp-na\",style:{fontSize:11},children:[\"\\u9519\\u8bef\\u7801\\uff1a\",a.code,\" \\xb7 \\u4f1a\\u8bdd \",e.sessionId]}),e.report&&(0,st.jsx)(at,{report:e.report,info:e.info}),(0,st.jsxs)(\"div\",{className:\"acts\",children:[(!s||!e.report)&&!1!==a?.retriable&&(0,st.jsx)(\"button\",{className:\"gpp-act pri\",onClick:t,children:\"\\u91cd\\u8bd5\"}),o.map(e=>(0,st.jsxs)(\"button\",{className:\"gpp-act\",onClick:()=>i?.(e),children:[\"\\u6539\\u7528 \",\"mse\"===e?\"MSE\":\"WebCodecs\"]},e)),r&&(0,st.jsx)(\"a\",{className:\"gpp-act\",href:r,download:!0,children:\"\\u4e0b\\u8f7d\\u539f\\u6587\\u4ef6\"}),n&&(0,st.jsx)(\"button\",{className:\"gpp-act\",onClick:n,children:\"\\u5173\\u95ed\"})]})]})})}var ut=l(h(),1),ct=l(b(),1),dt=[.5,.75,1,1.25,1.5,2];function ht({ctrl:e,snap:t,fullscreen:n,onFullscreen:r,onClose:i,onToggleInfo:a,onPreview:s}){let[l,o]=(0,ut.useState)(\"\"),u=\"playing\"===t.state||\"buffering\"===t.state&&t.wantPlay||\"seeking\"===t.state&&t.wantPlay,c=t.duration>0&&![\"error\",\"unsupported\",\"destroyed\",\"idle\"].includes(t.state),d=t.seekTarget??t.currentTime;return(0,ct.jsxs)(\"div\",{className:\"gpp-ctl\",onClick:e=>e.stopPropagation(),onDoubleClick:e=>e.stopPropagation(),children:[(0,ct.jsx)(Je,{currentTime:t.currentTime,duration:t.duration,buffered:t.buffered,seekTarget:t.seekTarget,disabled:!c,onPreview:s,onCommit:t=>{e.seek(t)}}),(0,ct.jsxs)(\"div\",{className:\"gpp-row\",children:[(0,ct.jsx)(\"button\",{className:\"gpp-btn\",\"aria-label\":u?\"\\u6682\\u505c\":\"\\u64ad\\u653e\",title:u?\"\\u6682\\u505c (K)\":\"\\u64ad\\u653e (K)\",onClick:()=>{e.togglePlay()},children:(0,ct.jsx)(Ke,{name:u?\"pause\":\"play\"})}),(0,ct.jsxs)(\"div\",{className:\"gpp-vol\",children:[(0,ct.jsx)(\"button\",{className:\"gpp-btn\",\"aria-label\":t.muted?\"\\u53d6\\u6d88\\u9759\\u97f3\":\"\\u9759\\u97f3\",title:\"\\u9759\\u97f3 (M)\",onClick:()=>e.setMuted(!t.muted),children:(0,ct.jsx)(Ke,{name:t.muted||0===t.volume?\"vol0\":\"vol\"})}),(0,ct.jsx)(\"input\",{type:\"range\",min:0,max:1,step:.02,value:t.muted?0:t.volume,\"aria-label\":\"\\u97f3\\u91cf\",onChange:t=>e.setVolume(+t.target.value)})]}),(0,ct.jsxs)(\"span\",{className:\"gpp-time\",children:[Ze(d),\" / \",Ze(t.duration)]}),(0,ct.jsx)(\"span\",{style:{flex:1}}),t.plan&&\"full\"!==t.plan.mode&&(0,ct.jsx)(\"span\",{className:\"gpp-badge warn\",children:\"audio-only\"===t.plan.mode?\"\\u4ec5\\u97f3\\u9891\":\"\\u65e0\\u58f0\"}),t.backend&&(0,ct.jsxs)(\"span\",{style:{position:\"relative\"},children:[(0,ct.jsx)(\"button\",{className:\"gpp-btn txt\",\"aria-label\":\"\\u64ad\\u653e\\u5f15\\u64ce\",onClick:()=>o(\"backend\"===l?\"\":\"backend\"),children:\"mse\"===t.backend?\"MSE\":\"WebCodecs\"}),\"backend\"===l&&(0,ct.jsx)(\"div\",{className:\"gpp-menu\",children:[\"mse\",\"webcodecs\"].map(n=>(0,ct.jsx)(\"button\",{className:t.backend===n?\"on\":\"\",disabled:!t.availableBackends.includes(n),title:t.availableBackends.includes(n)?\"\":\"\\u6b64\\u6d4f\\u89c8\\u5668 / \\u8bbe\\u5907\\u4e0d\\u652f\\u6301\\u8be5\\u6587\\u4ef6\\u5728\\u6b64\\u5f15\\u64ce\\u4e0a\\u64ad\\u653e\",onClick:()=>{o(\"\"),n!==t.backend&&e.switchBackend(n).catch(()=>{})},children:\"mse\"===n?\"MSE\\uff08\\u9ed8\\u8ba4\\uff09\":\"WebCodecs\"},n))})]}),(0,ct.jsxs)(\"span\",{style:{position:\"relative\"},children:[(0,ct.jsx)(\"button\",{className:\"gpp-btn txt\",\"aria-label\":\"\\u500d\\u901f\",title:\"\\u64ad\\u653e\\u901f\\u5ea6\",onClick:()=>o(\"rate\"===l?\"\":\"rate\"),children:1===t.rate?\"\\u500d\\u901f\":t.rate+\"\\xd7\"}),\"rate\"===l&&(0,ct.jsx)(\"div\",{className:\"gpp-menu\",children:dt.map(n=>(0,ct.jsx)(\"button\",{className:n===t.rate?\"on\":\"\",onClick:()=>{e.setPlaybackRate(n),o(\"\")},children:1===n?\"\\u6b63\\u5e38\":n+\"\\xd7\"},n))})]}),(0,ct.jsx)(\"button\",{className:\"gpp-btn\",\"aria-label\":\"\\u7f16\\u7801\\u4fe1\\u606f\",title:\"\\u7f16\\u7801\\u4e0e\\u8bca\\u65ad\\u4fe1\\u606f (I)\",onClick:a,children:(0,ct.jsx)(Ke,{name:\"info\"})}),(0,ct.jsx)(\"button\",{className:\"gpp-btn\",\"aria-label\":n?\"\\u9000\\u51fa\\u5168\\u5c4f\":\"\\u5168\\u5c4f\",title:\"\\u5168\\u5c4f (F)\",onClick:r,children:(0,ct.jsx)(Ke,{name:n?\"exit\":\"full\"})}),i&&(0,ct.jsx)(\"button\",{className:\"gpp-btn\",\"aria-label\":\"\\u5173\\u95ed\\u64ad\\u653e\\u5668\",title:\"\\u5173\\u95ed (Esc)\",onClick:i,children:(0,ct.jsx)(Ke,{name:\"x\"})})]})]})}var ft=!1,pt=l(b(),1),mt={state:\"initializing\",currentTime:0,duration:0,buffered:[],volume:1,muted:!1,rate:1,backend:null,error:null,report:null,plan:null,info:null,file:null,wantPlay:!0,slow:!1,autoplayBlocked:!1,seekTarget:null,notice:\"\",warnings:[],availableBackends:[],source:null,sessionId:\"\"},gt=()=>()=>{},yt=()=>mt;function bt({source:e,autoplay:t=!0,onClose:n,controllerOptions:r,onController:i,poster:a}){let s=(0,k.useRef)(null),l=(0,k.useRef)(null),[o,u]=(0,k.useState)(null),[c,d]=(0,k.useState)(!0),[h,f]=(0,k.useState)(!1),[p,m]=(0,k.useState)(!1),[g,y]=(0,k.useState)(\"\"),b=(0,k.useRef)(null),v=(0,k.useRef)(null),w=(0,k.useRef)({t:0,x:0}),S=(0,k.useRef)({controllerOptions:r,autoplay:t,onController:i});S.current={controllerOptions:r,autoplay:t,onController:i},(0,k.useEffect)(()=>{!function(){if(ft||typeof document>\"u\")return;if(document.getElementById(\"gpp-style\"))return void(ft=!0);let e=document.createElement(\"style\");e.id=\"gpp-style\",e.textContent='\\n.gpp{position:relative;width:100%;height:100%;min-height:200px;background:#000;color:#fff;overflow:hidden;user-select:none;-webkit-user-select:none;font:13px/1.4 system-ui,-apple-system,\"Segoe UI\",Roboto,\"PingFang SC\",\"Microsoft YaHei\",sans-serif;outline:none;touch-action:manipulation;border-radius:inherit}\\n.gpp *{box-sizing:border-box}\\n.gpp-host{width:100%;height:100%;display:block}\\n.gpp-stage{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:#000}\\n.gpp-video{width:100%;height:100%;object-fit:contain;background:#000;display:block;pointer-events:none}\\n.gpp-poster{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;background:#000}\\n.gpp-poster img{max-width:100%;max-height:100%;object-fit:contain;opacity:.9}\\n.gpp-poster.audio img{max-width:min(320px,60%);border-radius:14px;box-shadow:0 8px 30px rgba(0,0,0,.5)}\\n.gpp-poster.fade{opacity:0;transition:opacity .35s}\\n.gpp-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;pointer-events:none;text-align:center;padding:16px}\\n.gpp-spin{width:46px;height:46px;border-radius:50%;border:3px solid rgba(255,255,255,.25);border-top-color:#fff;animation:gppspin .8s linear infinite}\\n@keyframes gppspin{to{transform:rotate(360deg)}}\\n.gpp-status{background:rgba(0,0,0,.55);backdrop-filter:blur(6px);padding:5px 12px;border-radius:999px;font-size:12.5px;max-width:90%}\\n.gpp-status.slow{color:#fcd34d}\\n.gpp-bigplay{pointer-events:auto;width:76px;height:76px;border-radius:50%;border:0;cursor:pointer;background:rgba(0,0,0,.6);color:#fff;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(6px);transition:transform .15s,background .15s}\\n.gpp-bigplay:hover{transform:scale(1.07);background:rgba(79,70,229,.9)}\\n.gpp-bigplay svg{width:34px;height:34px}\\n.gpp-tip{pointer-events:none;background:rgba(0,0,0,.6);padding:6px 12px;border-radius:10px;font-size:13px}\\n.gpp-top{position:absolute;left:0;right:0;top:0;padding:10px 14px;background:linear-gradient(rgba(0,0,0,.65),transparent);display:flex;align-items:center;gap:10px;transition:opacity .25s;z-index:3}\\n.gpp-top .t{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:14px}\\n.gpp-badge{font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(255,255,255,.16);white-space:nowrap}\\n.gpp-badge.warn{background:rgba(245,158,11,.35)}\\n.gpp-ctl{position:absolute;left:0;right:0;bottom:0;padding:26px 12px 8px;background:linear-gradient(transparent,rgba(0,0,0,.78));transition:opacity .25s;z-index:3}\\n.gpp.idle .gpp-ctl,.gpp.idle .gpp-top{opacity:0;pointer-events:none}\\n.gpp.idle{cursor:none}\\n.gpp-row{display:flex;align-items:center;gap:6px}\\n.gpp-btn{background:none;border:0;color:#fff;cursor:pointer;width:34px;height:34px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;flex:none;position:relative}\\n.gpp-btn:hover{background:rgba(255,255,255,.18)}\\n.gpp-btn:focus-visible{outline:2px solid #818cf8}\\n.gpp-btn svg{width:20px;height:20px}\\n.gpp-btn.txt{width:auto;padding:0 9px;font-size:12.5px}\\n.gpp-time{font-variant-numeric:tabular-nums;font-size:12.5px;white-space:nowrap;padding:0 4px}\\n.gpp-tl{position:relative;height:22px;display:flex;align-items:center;cursor:pointer;touch-action:none;flex:1;min-width:60px}\\n.gpp-tl .bar{position:relative;width:100%;height:4px;border-radius:3px;background:rgba(255,255,255,.25);transition:height .12s}\\n.gpp-tl:hover .bar,.gpp-tl.drag .bar{height:6px}\\n.gpp-tl .buf{position:absolute;top:0;bottom:0;background:rgba(255,255,255,.38);border-radius:3px}\\n.gpp-tl .pos{position:absolute;left:0;top:0;bottom:0;background:#6366f1;border-radius:3px}\\n.gpp-tl .knob{position:absolute;top:50%;width:13px;height:13px;margin:-6.5px 0 0 -6.5px;border-radius:50%;background:#fff;box-shadow:0 0 0 3px rgba(99,102,241,.45);transform:scale(0);transition:transform .12s}\\n.gpp-tl:hover .knob,.gpp-tl.drag .knob{transform:scale(1)}\\n.gpp-tl .hint{position:absolute;bottom:20px;transform:translateX(-50%);background:rgba(0,0,0,.8);padding:2px 7px;border-radius:6px;font-size:12px;pointer-events:none;white-space:nowrap}\\n.gpp-vol{display:flex;align-items:center}\\n.gpp-vol input{width:0;opacity:0;transition:width .15s,opacity .15s;accent-color:#6366f1;height:4px;margin:0}\\n.gpp-vol:hover input,.gpp-vol input:focus{width:74px;opacity:1;margin:0 6px 0 2px}\\n.gpp-menu{position:absolute;right:0;bottom:40px;background:rgba(24,24,32,.96);border:1px solid rgba(255,255,255,.12);border-radius:10px;padding:5px;min-width:96px;box-shadow:0 8px 30px rgba(0,0,0,.5);z-index:5}\\n.gpp-menu button{display:block;width:100%;text-align:left;background:none;border:0;color:#fff;padding:6px 10px;border-radius:6px;cursor:pointer;font-size:12.5px;white-space:nowrap}\\n.gpp-menu button:hover{background:rgba(255,255,255,.14)}\\n.gpp-menu button.on{color:#a5b4fc}\\n.gpp-menu button[disabled]{opacity:.4;cursor:not-allowed}\\n.gpp-err{position:absolute;inset:0;z-index:4;background:rgba(0,0,0,.78);display:flex;align-items:center;justify-content:center;padding:16px;overflow:auto}\\n.gpp-err .box{max-width:560px;width:100%;background:rgba(28,28,38,.97);border:1px solid rgba(255,255,255,.12);border-radius:14px;padding:18px 20px}\\n.gpp-err h3{margin:0 0 8px;font-size:16px;display:flex;gap:8px;align-items:center}\\n.gpp-err p{margin:0 0 10px;color:#d4d4d8;white-space:pre-wrap;word-break:break-word}\\n.gpp-err .acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}\\n.gpp-act{border:0;border-radius:9px;padding:8px 14px;cursor:pointer;background:rgba(255,255,255,.14);color:#fff;font-size:13px;text-decoration:none;display:inline-block}\\n.gpp-act:hover{background:rgba(255,255,255,.24)}\\n.gpp-act.pri{background:#4f46e5}.gpp-act.pri:hover{background:#6366f1}\\n.gpp-codec{width:100%;border-collapse:collapse;font-size:12px;margin-top:6px}\\n.gpp-codec th,.gpp-codec td{text-align:left;padding:4px 6px;border-bottom:1px solid rgba(255,255,255,.1);vertical-align:top}\\n.gpp-codec th{color:#a1a1aa;font-weight:500;white-space:nowrap}\\n.gpp-ok{color:#4ade80}.gpp-no{color:#f87171}.gpp-na{color:#a1a1aa}\\n.gpp-info{position:absolute;left:12px;top:48px;z-index:4;max-width:min(520px,92%);max-height:70%;overflow:auto;background:rgba(20,20,28,.94);border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:12px 14px;font-size:12px}\\n.gpp-info pre{margin:6px 0 0;white-space:pre-wrap;color:#d4d4d8;font:11.5px/1.5 ui-monospace,Consolas,monospace}\\n@media (max-width:560px){.gpp-vol{display:none}.gpp-time{font-size:11.5px}.gpp-btn{width:38px;height:38px}}\\n@media (prefers-reduced-motion:reduce){.gpp *{animation-duration:.01ms!important;transition-duration:.01ms!important}}\\n',document.head.appendChild(e),ft=!0}()},[]),(0,k.useEffect)(()=>{let t=new Ve(S.current.controllerOptions);return t.attach(l.current),u(t),S.current.onController?.(t),t.open(e,{autoplay:S.current.autoplay}).catch(()=>{}),s.current?.focus({preventScroll:!0}),()=>{S.current.onController?.(null),t.destroy(),u(null)}},[e.url,e.blob,e.fileId,e.name]);let x=(0,k.useSyncExternalStore)(o?o.subscribe:gt,o?o.getSnapshot:yt),E=(0,k.useCallback)(e=>{y(e),v.current&&clearTimeout(v.current),v.current=setTimeout(()=>y(\"\"),1200)},[]),C=(0,k.useCallback)(()=>{d(!0),b.current&&clearTimeout(b.current),b.current=setTimeout(()=>d(!1),3e3)},[]);(0,k.useEffect)(()=>()=>{b.current&&clearTimeout(b.current),v.current&&clearTimeout(v.current)},[]),(0,k.useEffect)(()=>{let e=()=>f(!(!document.fullscreenElement&&!document.webkitFullscreenElement));return document.addEventListener(\"fullscreenchange\",e),document.addEventListener(\"webkitfullscreenchange\",e),()=>{document.removeEventListener(\"fullscreenchange\",e),document.removeEventListener(\"webkitfullscreenchange\",e)}},[]);let T=(0,k.useCallback)(()=>{let e=s.current,t=document;t.fullscreenElement||t.webkitFullscreenElement?(t.exitFullscreen||t.webkitExitFullscreen).call(t):(e.requestFullscreen||e.webkitRequestFullscreen)?.call(e)},[]),P=[\"initializing\",\"loading-metadata\",\"loading-first-frame\",\"buffering\",\"seeking\",\"switching-backend\"].includes(x.state),M=\"error\"===x.state||\"unsupported\"===x.state,z=!c&&\"playing\"===x.state&&!M,A=\"audio-only\"===x.plan?.mode,N=a||e.poster,_=!!N&&([\"initializing\",\"loading-metadata\",\"loading-first-frame\",\"switching-backend\",\"unsupported\",\"error\"].includes(x.state)||A),L=e=>{if(!o)return;let t=x.seekTarget??x.currentTime;o.seek(t+e),E((e>0?\"+\":\"\")+e+\" \\u79d2\")};return(0,pt.jsxs)(\"div\",{ref:s,className:\"gpp\"+(z?\" idle\":\"\"),tabIndex:0,onKeyDown:e=>{if(!o||\"INPUT\"===e.target.tagName)return;C();let t=e.key,r=x.duration;if(\" \"===t||\"k\"===t||\"K\"===t)e.preventDefault(),o.togglePlay();else if(\"ArrowLeft\"===t)e.preventDefault(),L(-5);else if(\"ArrowRight\"===t)e.preventDefault(),L(5);else if(\"j\"===t||\"J\"===t)L(-10);else if(\"l\"===t||\"L\"===t)L(10);else if(\"ArrowUp\"===t)e.preventDefault(),o.setVolume(x.volume+.05),E(\"\\u97f3\\u91cf \"+Math.round(100*Math.min(1,x.volume+.05))+\"%\");else if(\"ArrowDown\"===t)e.preventDefault(),o.setVolume(x.volume-.05),E(\"\\u97f3\\u91cf \"+Math.round(100*Math.max(0,x.volume-.05))+\"%\");else if(\"m\"===t||\"M\"===t)o.setMuted(!x.muted);else if(\"f\"===t||\"F\"===t)T();else if(\"i\"===t||\"I\"===t)m(e=>!e);else if(\"Home\"===t)o.seek(0);else if(\"End\"===t)o.seek(r);else if(/^[0-9]$/.test(t)&&r)o.seek(r*+t/10);else if(\">\"===t||\".\"===t){let e=Math.min(2,x.rate+.25);o.setPlaybackRate(e),E(e+\"\\xd7\")}else if(\"<\"===t||\",\"===t){let e=Math.max(.25,x.rate-.25);o.setPlaybackRate(e),E(e+\"\\xd7\")}else\"Escape\"===t&&!document.fullscreenElement&&n&&n()},onMouseMove:C,onPointerDown:C,\"aria-label\":\"\\u89c6\\u9891\\u64ad\\u653e\\u5668\",children:[(0,pt.jsx)(\"div\",{ref:l,className:\"gpp-stage\",onPointerUp:e=>{if(o)if(C(),s.current?.focus({preventScroll:!0}),\"touch\"===e.pointerType){let t=Date.now(),n=s.current.getBoundingClientRect(),r=(e.clientX-n.left)/n.width;t-w.current.t<300?(w.current.t=0,r<.33?L(-10):r>.67?L(10):o.togglePlay()):(w.current={t:t,x:r},d(e=>!e))}else o.togglePlay()},onDoubleClick:e=>{\"touch\"!==e.pointerType&&T()}}),_&&(0,pt.jsx)(\"div\",{className:\"gpp-poster\"+(A?\" audio\":\"\"),children:(0,pt.jsx)(\"img\",{src:N,alt:\"\"})}),!M&&o&&(0,pt.jsx)(tt,{snap:x,onPlay:()=>{o.play()}}),g&&(0,pt.jsx)(\"div\",{className:\"gpp-center\",children:(0,pt.jsx)(\"div\",{className:\"gpp-tip\",children:g})}),(0,pt.jsxs)(\"div\",{className:\"gpp-top\",style:z?{opacity:0}:void 0,children:[(0,pt.jsx)(\"span\",{className:\"t\",children:e.name||\"\"}),x.notice&&(0,pt.jsx)(\"span\",{className:\"gpp-badge warn\",children:x.notice}),x.warnings.length>0&&(0,pt.jsxs)(\"span\",{className:\"gpp-badge\",title:x.warnings.join(\"\\n\"),children:[x.warnings.length,\" \\u6761\\u63d0\\u793a\"]})]}),p&&(0,pt.jsxs)(\"div\",{className:\"gpp-info\",onClick:e=>e.stopPropagation(),children:[(0,pt.jsx)(at,{report:x.report,info:x.info}),(0,pt.jsx)(\"pre\",{children:o?vt(o):\"\"})]}),M&&o&&(0,pt.jsx)(ot,{snap:x,onRetry:()=>{o.retry()},onClose:n,downloadUrl:e.downloadUrl,onSwitch:e=>{o.switchBackend(e).catch(()=>{})}}),o&&!M&&(0,pt.jsx)(ht,{ctrl:o,snap:x,fullscreen:h,onFullscreen:T,onClose:n,onToggleInfo:()=>m(e=>!e),onPreview:()=>{}}),!o&&P&&null]})}function vt(e){let t=e.getDiagnostics(),n=t.metrics,r=t.network,i=e=>null===e?\"\\u2014\":e+\" ms\",a=e=>((e||0)/1048576).toFixed(2)+\" MB\";return[`\\u4f1a\\u8bdd ${n.sessionId} \\xb7 \\u540e\\u7aef ${n.backend||\"\\u2014\"} \\xb7 \\u72b6\\u6001 ${n.state}`,`\\u521d\\u59cb\\u5316 ${i(n.initMs)} \\xb7 \\u5143\\u6570\\u636e ${i(n.metadataMs)} \\xb7 \\u9996\\u5e27 ${i(n.firstFrameMs)} \\xb7 \\u70b9\\u51fb\\u5230\\u64ad\\u653e ${i(n.clickToPlayMs)}`,`\\u7f13\\u51b2 ${n.bufferingCount} \\u6b21 / ${n.bufferingTotalMs} ms \\xb7 Seek ${n.seekCount} \\u6b21\\uff08\\u6062\\u590d ${n.seekRecoveryMs.join(\",\")||\"\\u2014\"} ms\\uff09\\xb7 \\u89e3\\u7801\\u5931\\u8d25 ${n.decodeFailures}`,void 0!==r.requests?`\\u8bf7\\u6c42 ${r.requests} \\xb7 206 ${r.status206} \\xb7 200\\u56de\\u9000 ${r.status200Fallback} \\xb7 \\u7f13\\u5b58\\u547d\\u4e2d ${r.cacheHits} \\xb7 \\u5408\\u5e76 ${r.coalesced} \\xb7 \\u53d6\\u6d88 ${r.cancelled} \\xb7 \\u91cd\\u8bd5 ${r.retries} \\xb7 HTTP2\\u9519\\u8bef ${r.http2Errors}`:\"\",void 0!==r.requests?`\\u5b57\\u8282\\uff1a\\u63a5\\u6536 ${a(r.upstreamReceivedBytes)} \\xb7 \\u6709\\u7528 ${a(r.usefulBytes)} \\xb7 \\u4e22\\u5f03 ${a(r.discardedBytes)} \\xb7 \\u4e0b\\u53d1 ${a(r.downstreamBytes)} \\xb7 \\u7f13\\u5b58 ${a(r.cacheBytes)}/${a(r.cacheLimit)}`:\"\",`\\u540e\\u7aef\\uff1a${JSON.stringify(t.backendStats)}`].filter(Boolean).join(\"\\n\")}var kt=l(b(),1);globalThis.GPPlayer={mount:function(e,t){let n=(0,v.createRoot)(e),r=null,i=t.poster,a=!1,s=()=>{a||n.render((0,kt.jsx)(bt,{source:t,autoplay:!1!==t.autoplay,poster:i,onClose:t.onClose,onController:e=>{r=e}}))};return s(),{setPoster(e){i=e,s()},controller:()=>r,destroy(){if(!a){a=!0;try{n.unmount()}catch{}}}}},version:\"0.1.5(b2)\"}})();";
const QR_JS = "\"use strict\";(()=>{var U=function(h,d){let i=h,l=j[d],e=null,t=0,c=null,p=[],y={},w=function(r,u){t=i*4+17,e=(function(n){let f=new Array(n);for(let s=0;s<n;s+=1){f[s]=new Array(n);for(let x=0;x<n;x+=1)f[s][x]=null}return f})(t),g(0,0),g(t-7,0),g(0,t-7),k(),P(),R(r,u),i>=7&&E(r),c==null&&(c=V(i,l,p)),m(c,u)},g=function(r,u){for(let n=-1;n<=7;n+=1)if(!(r+n<=-1||t<=r+n))for(let f=-1;f<=7;f+=1)u+f<=-1||t<=u+f||(0<=n&&n<=6&&(f==0||f==6)||0<=f&&f<=6&&(n==0||n==6)||2<=n&&n<=4&&2<=f&&f<=4?e[r+n][u+f]=!0:e[r+n][u+f]=!1)},B=function(){let r=0,u=0;for(let n=0;n<8;n+=1){w(!0,n);let f=O.getLostPoint(y);(n==0||r>f)&&(r=f,u=n)}return u},P=function(){for(let r=8;r<t-8;r+=1)e[r][6]==null&&(e[r][6]=r%2==0);for(let r=8;r<t-8;r+=1)e[6][r]==null&&(e[6][r]=r%2==0)},k=function(){let r=O.getPatternPosition(i);for(let u=0;u<r.length;u+=1)for(let n=0;n<r.length;n+=1){let f=r[u],s=r[n];if(e[f][s]==null)for(let x=-2;x<=2;x+=1)for(let A=-2;A<=2;A+=1)x==-2||x==2||A==-2||A==2||x==0&&A==0?e[f+x][s+A]=!0:e[f+x][s+A]=!1}},E=function(r){let u=O.getBCHTypeNumber(i);for(let n=0;n<18;n+=1){let f=!r&&(u>>n&1)==1;e[Math.floor(n/3)][n%3+t-8-3]=f}for(let n=0;n<18;n+=1){let f=!r&&(u>>n&1)==1;e[n%3+t-8-3][Math.floor(n/3)]=f}},R=function(r,u){let n=l<<3|u,f=O.getBCHTypeInfo(n);for(let s=0;s<15;s+=1){let x=!r&&(f>>s&1)==1;s<6?e[s][8]=x:s<8?e[s+1][8]=x:e[t-15+s][8]=x}for(let s=0;s<15;s+=1){let x=!r&&(f>>s&1)==1;s<8?e[8][t-s-1]=x:s<9?e[8][15-s-1+1]=x:e[8][15-s-1]=x}e[t-8][8]=!r},m=function(r,u){let n=-1,f=t-1,s=7,x=0,A=O.getMaskFunction(u);for(let _=t-1;_>0;_-=2)for(_==6&&(_-=1);;){for(let M=0;M<2;M+=1)if(e[f][_-M]==null){let T=!1;x<r.length&&(T=(r[x]>>>s&1)==1),A(f,_-M)&&(T=!T),e[f][_-M]=T,s-=1,s==-1&&(x+=1,s=7)}if(f+=n,f<0||t<=f){f-=n,n=-n;break}}},W=function(r,u){let n=0,f=0,s=0,x=new Array(u.length),A=new Array(u.length);for(let b=0;b<u.length;b+=1){let C=u[b].dataCount,L=u[b].totalCount-C;f=Math.max(f,C),s=Math.max(s,L),x[b]=new Array(C);for(let I=0;I<x[b].length;I+=1)x[b][I]=255&r.getBuffer()[I+n];n+=C;let K=O.getErrorCorrectPolynomial(L),Q=S(x[b],K.getLength()-1).mod(K);A[b]=new Array(K.getLength()-1);for(let I=0;I<A[b].length;I+=1){let F=I+Q.getLength()-A[b].length;A[b][I]=F>=0?Q.getAt(F):0}}let _=0;for(let b=0;b<u.length;b+=1)_+=u[b].totalCount;let M=new Array(_),T=0;for(let b=0;b<f;b+=1)for(let C=0;C<u.length;C+=1)b<x[C].length&&(M[T]=x[C][b],T+=1);for(let b=0;b<s;b+=1)for(let C=0;C<u.length;C+=1)b<A[C].length&&(M[T]=A[C][b],T+=1);return M},V=function(r,u,n){let f=G.getRSBlocks(r,u),s=Y();for(let A=0;A<n.length;A+=1){let _=n[A];s.put(_.getMode(),4),s.put(_.getLength(),O.getLengthInBits(_.getMode(),r)),_.write(s)}let x=0;for(let A=0;A<f.length;A+=1)x+=f[A].dataCount;if(s.getLengthInBits()>x*8)throw\"code length overflow. (\"+s.getLengthInBits()+\">\"+x*8+\")\";for(s.getLengthInBits()+4<=x*8&&s.put(0,4);s.getLengthInBits()%8!=0;)s.putBit(!1);for(;!(s.getLengthInBits()>=x*8||(s.put(236,8),s.getLengthInBits()>=x*8));)s.put(17,8);return W(s,f)};y.addData=function(r,u){u=u||\"Byte\";let n=null;switch(u){case\"Numeric\":n=z(r);break;case\"Alphanumeric\":n=tt(r);break;case\"Byte\":n=et(r);break;case\"Kanji\":n=nt(r);break;default:throw\"mode:\"+u}p.push(n),c=null},y.isDark=function(r,u){if(r<0||t<=r||u<0||t<=u)throw r+\",\"+u;return e[r][u]},y.getModuleCount=function(){return t},y.make=function(){if(i<1){let r=1;for(;r<40;r++){let u=G.getRSBlocks(r,l),n=Y();for(let s=0;s<p.length;s++){let x=p[s];n.put(x.getMode(),4),n.put(x.getLength(),O.getLengthInBits(x.getMode(),r)),x.write(n)}let f=0;for(let s=0;s<u.length;s++)f+=u[s].dataCount;if(n.getLengthInBits()<=f*8)break}i=r}w(!1,B())},y.createTableTag=function(r,u){r=r||2,u=typeof u>\"u\"?r*4:u;let n=\"\";n+='<table style=\"',n+=\" border-width: 0px; border-style: none;\",n+=\" border-collapse: collapse;\",n+=\" padding: 0px; margin: \"+u+\"px;\",n+='\">',n+=\"<tbody>\";for(let f=0;f<y.getModuleCount();f+=1){n+=\"<tr>\";for(let s=0;s<y.getModuleCount();s+=1)n+='<td style=\"',n+=\" border-width: 0px; border-style: none;\",n+=\" border-collapse: collapse;\",n+=\" padding: 0px; margin: 0px;\",n+=\" width: \"+r+\"px;\",n+=\" height: \"+r+\"px;\",n+=\" background-color: \",n+=y.isDark(f,s)?\"#000000\":\"#ffffff\",n+=\";\",n+='\"/>';n+=\"</tr>\"}return n+=\"</tbody>\",n+=\"</table>\",n},y.createSvgTag=function(r,u,n,f){let s={};typeof arguments[0]==\"object\"&&(s=arguments[0],r=s.cellSize,u=s.margin,n=s.alt,f=s.title),r=r||2,u=typeof u>\"u\"?r*4:u,n=typeof n==\"string\"?{text:n}:n||{},n.text=n.text||null,n.id=n.text?n.id||\"qrcode-description\":null,f=typeof f==\"string\"?{text:f}:f||{},f.text=f.text||null,f.id=f.text?f.id||\"qrcode-title\":null;let x=y.getModuleCount()*r+u*2,A,_,M,T,b=\"\",C;for(C=\"l\"+r+\",0 0,\"+r+\" -\"+r+\",0 0,-\"+r+\"z \",b+='<svg version=\"1.1\" xmlns=\"http://www.w3.org/2000/svg\"',b+=s.scalable?\"\":' width=\"'+x+'px\" height=\"'+x+'px\"',b+=' viewBox=\"0 0 '+x+\" \"+x+'\" ',b+=' preserveAspectRatio=\"xMinYMin meet\"',b+=f.text||n.text?' role=\"img\" aria-labelledby=\"'+H([f.id,n.id].join(\" \").trim())+'\"':\"\",b+=\">\",b+=f.text?'<title id=\"'+H(f.id)+'\">'+H(f.text)+\"</title>\":\"\",b+=n.text?'<description id=\"'+H(n.id)+'\">'+H(n.text)+\"</description>\":\"\",b+='<rect width=\"100%\" height=\"100%\" fill=\"white\" cx=\"0\" cy=\"0\"/>',b+='<path d=\"',M=0;M<y.getModuleCount();M+=1)for(T=M*r+u,A=0;A<y.getModuleCount();A+=1)y.isDark(M,A)&&(_=A*r+u,b+=\"M\"+_+\",\"+T+C);return b+='\" stroke=\"transparent\" fill=\"black\"/>',b+=\"</svg>\",b},y.createDataURL=function(r,u){r=r||2,u=typeof u>\"u\"?r*4:u;let n=y.getModuleCount()*r+u*2,f=u,s=n-u;return st(n,n,function(x,A){if(f<=x&&x<s&&f<=A&&A<s){let _=Math.floor((x-f)/r),M=Math.floor((A-f)/r);return y.isDark(M,_)?0:1}else return 1})},y.createImgTag=function(r,u,n){r=r||2,u=typeof u>\"u\"?r*4:u;let f=y.getModuleCount()*r+u*2,s=\"\";return s+=\"<img\",s+=' src=\"',s+=y.createDataURL(r,u),s+='\"',s+=' width=\"',s+=f,s+='\"',s+=' height=\"',s+=f,s+='\"',n&&(s+=' alt=\"',s+=H(n),s+='\"'),s+=\"/>\",s};let H=function(r){let u=\"\";for(let n=0;n<r.length;n+=1){let f=r.charAt(n);switch(f){case\"<\":u+=\"&lt;\";break;case\">\":u+=\"&gt;\";break;case\"&\":u+=\"&amp;\";break;case'\"':u+=\"&quot;\";break;default:u+=f;break}}return u},q=function(r){r=typeof r>\"u\"?2:r;let n=y.getModuleCount()*1+r*2,f=r,s=n-r,x,A,_,M,T,b={\"\\u2588\\u2588\":\"\\u2588\",\"\\u2588 \":\"\\u2580\",\" \\u2588\":\"\\u2584\",\"  \":\" \"},C={\"\\u2588\\u2588\":\"\\u2580\",\"\\u2588 \":\"\\u2580\",\" \\u2588\":\" \",\"  \":\" \"},L=\"\";for(x=0;x<n;x+=2){for(_=Math.floor((x-f)/1),M=Math.floor((x+1-f)/1),A=0;A<n;A+=1)T=\"\\u2588\",f<=A&&A<s&&f<=x&&x<s&&y.isDark(_,Math.floor((A-f)/1))&&(T=\" \"),f<=A&&A<s&&f<=x+1&&x+1<s&&y.isDark(M,Math.floor((A-f)/1))?T+=\" \":T+=\"\\u2588\",L+=r<1&&x+1>=s?C[T]:b[T];L+=`\n`}return n%2&&r>0?L.substring(0,L.length-n-1)+Array(n+1).join(\"\\u2580\"):L.substring(0,L.length-1)};return y.createASCII=function(r,u){if(r=r||1,r<2)return q(u);r-=1,u=typeof u>\"u\"?r*2:u;let n=y.getModuleCount()*r+u*2,f=u,s=n-u,x,A,_,M,T=Array(r+1).join(\"\\u2588\\u2588\"),b=Array(r+1).join(\"  \"),C=\"\",L=\"\";for(x=0;x<n;x+=1){for(_=Math.floor((x-f)/r),L=\"\",A=0;A<n;A+=1)M=1,f<=A&&A<s&&f<=x&&x<s&&y.isDark(_,Math.floor((A-f)/r))&&(M=0),L+=M?T:b;for(_=0;_<r;_+=1)C+=L+`\n`}return C.substring(0,C.length-1)},y.renderTo2dContext=function(r,u){u=u||2;let n=y.getModuleCount();for(let f=0;f<n;f++)for(let s=0;s<n;s++)r.fillStyle=y.isDark(f,s)?\"black\":\"white\",r.fillRect(s*u,f*u,u,u)},y};U.stringToBytes=function(h){let d=[];for(let a=0;a<h.length;a+=1){let o=h.charCodeAt(a);d.push(o&255)}return d};U.createStringToBytes=function(h,d){let a=(function(){let i=ot(h),l=function(){let c=i.read();if(c==-1)throw\"eof\";return c},e=0,t={};for(;;){let c=i.read();if(c==-1)break;let p=l(),y=l(),w=l(),g=String.fromCharCode(c<<8|p),B=y<<8|w;t[g]=B,e+=1}if(e!=d)throw e+\" != \"+d;return t})(),o=63;return function(i){let l=[];for(let e=0;e<i.length;e+=1){let t=i.charCodeAt(e);if(t<128)l.push(t);else{let c=a[i.charAt(e)];typeof c==\"number\"?(c&255)==c?l.push(c):(l.push(c>>>8),l.push(c&255)):l.push(o)}}return l}};var D={MODE_NUMBER:1,MODE_ALPHA_NUM:2,MODE_8BIT_BYTE:4,MODE_KANJI:8},j={L:1,M:0,Q:3,H:2},N={PATTERN000:0,PATTERN001:1,PATTERN010:2,PATTERN011:3,PATTERN100:4,PATTERN101:5,PATTERN110:6,PATTERN111:7},O=(function(){let h=[[],[6,18],[6,22],[6,26],[6,30],[6,34],[6,22,38],[6,24,42],[6,26,46],[6,28,50],[6,30,54],[6,32,58],[6,34,62],[6,26,46,66],[6,26,48,70],[6,26,50,74],[6,30,54,78],[6,30,56,82],[6,30,58,86],[6,34,62,90],[6,28,50,72,94],[6,26,50,74,98],[6,30,54,78,102],[6,28,54,80,106],[6,32,58,84,110],[6,30,58,86,114],[6,34,62,90,118],[6,26,50,74,98,122],[6,30,54,78,102,126],[6,26,52,78,104,130],[6,30,56,82,108,134],[6,34,60,86,112,138],[6,30,58,86,114,142],[6,34,62,90,118,146],[6,30,54,78,102,126,150],[6,24,50,76,102,128,154],[6,28,54,80,106,132,158],[6,32,58,84,110,136,162],[6,26,54,82,110,138,166],[6,30,58,86,114,142,170]],d=1335,a=7973,o=21522,i={},l=function(e){let t=0;for(;e!=0;)t+=1,e>>>=1;return t};return i.getBCHTypeInfo=function(e){let t=e<<10;for(;l(t)-l(d)>=0;)t^=d<<l(t)-l(d);return(e<<10|t)^o},i.getBCHTypeNumber=function(e){let t=e<<12;for(;l(t)-l(a)>=0;)t^=a<<l(t)-l(a);return e<<12|t},i.getPatternPosition=function(e){return h[e-1]},i.getMaskFunction=function(e){switch(e){case N.PATTERN000:return function(t,c){return(t+c)%2==0};case N.PATTERN001:return function(t,c){return t%2==0};case N.PATTERN010:return function(t,c){return c%3==0};case N.PATTERN011:return function(t,c){return(t+c)%3==0};case N.PATTERN100:return function(t,c){return(Math.floor(t/2)+Math.floor(c/3))%2==0};case N.PATTERN101:return function(t,c){return t*c%2+t*c%3==0};case N.PATTERN110:return function(t,c){return(t*c%2+t*c%3)%2==0};case N.PATTERN111:return function(t,c){return(t*c%3+(t+c)%2)%2==0};default:throw\"bad maskPattern:\"+e}},i.getErrorCorrectPolynomial=function(e){let t=S([1],0);for(let c=0;c<e;c+=1)t=t.multiply(S([1,v.gexp(c)],0));return t},i.getLengthInBits=function(e,t){if(1<=t&&t<10)switch(e){case D.MODE_NUMBER:return 10;case D.MODE_ALPHA_NUM:return 9;case D.MODE_8BIT_BYTE:return 8;case D.MODE_KANJI:return 8;default:throw\"mode:\"+e}else if(t<27)switch(e){case D.MODE_NUMBER:return 12;case D.MODE_ALPHA_NUM:return 11;case D.MODE_8BIT_BYTE:return 16;case D.MODE_KANJI:return 10;default:throw\"mode:\"+e}else if(t<41)switch(e){case D.MODE_NUMBER:return 14;case D.MODE_ALPHA_NUM:return 13;case D.MODE_8BIT_BYTE:return 16;case D.MODE_KANJI:return 12;default:throw\"mode:\"+e}else throw\"type:\"+t},i.getLostPoint=function(e){let t=e.getModuleCount(),c=0;for(let w=0;w<t;w+=1)for(let g=0;g<t;g+=1){let B=0,P=e.isDark(w,g);for(let k=-1;k<=1;k+=1)if(!(w+k<0||t<=w+k))for(let E=-1;E<=1;E+=1)g+E<0||t<=g+E||k==0&&E==0||P==e.isDark(w+k,g+E)&&(B+=1);B>5&&(c+=3+B-5)}for(let w=0;w<t-1;w+=1)for(let g=0;g<t-1;g+=1){let B=0;e.isDark(w,g)&&(B+=1),e.isDark(w+1,g)&&(B+=1),e.isDark(w,g+1)&&(B+=1),e.isDark(w+1,g+1)&&(B+=1),(B==0||B==4)&&(c+=3)}for(let w=0;w<t;w+=1)for(let g=0;g<t-6;g+=1)e.isDark(w,g)&&!e.isDark(w,g+1)&&e.isDark(w,g+2)&&e.isDark(w,g+3)&&e.isDark(w,g+4)&&!e.isDark(w,g+5)&&e.isDark(w,g+6)&&(c+=40);for(let w=0;w<t;w+=1)for(let g=0;g<t-6;g+=1)e.isDark(g,w)&&!e.isDark(g+1,w)&&e.isDark(g+2,w)&&e.isDark(g+3,w)&&e.isDark(g+4,w)&&!e.isDark(g+5,w)&&e.isDark(g+6,w)&&(c+=40);let p=0;for(let w=0;w<t;w+=1)for(let g=0;g<t;g+=1)e.isDark(g,w)&&(p+=1);let y=Math.abs(100*p/t/t-50)/5;return c+=y*10,c},i})(),v=(function(){let h=new Array(256),d=new Array(256);for(let o=0;o<8;o+=1)h[o]=1<<o;for(let o=8;o<256;o+=1)h[o]=h[o-4]^h[o-5]^h[o-6]^h[o-8];for(let o=0;o<255;o+=1)d[h[o]]=o;let a={};return a.glog=function(o){if(o<1)throw\"glog(\"+o+\")\";return d[o]},a.gexp=function(o){for(;o<0;)o+=255;for(;o>=256;)o-=255;return h[o]},a})(),S=function(h,d){if(typeof h.length>\"u\")throw h.length+\"/\"+d;let a=(function(){let i=0;for(;i<h.length&&h[i]==0;)i+=1;let l=new Array(h.length-i+d);for(let e=0;e<h.length-i;e+=1)l[e]=h[e+i];return l})(),o={};return o.getAt=function(i){return a[i]},o.getLength=function(){return a.length},o.multiply=function(i){let l=new Array(o.getLength()+i.getLength()-1);for(let e=0;e<o.getLength();e+=1)for(let t=0;t<i.getLength();t+=1)l[e+t]^=v.gexp(v.glog(o.getAt(e))+v.glog(i.getAt(t)));return S(l,0)},o.mod=function(i){if(o.getLength()-i.getLength()<0)return o;let l=v.glog(o.getAt(0))-v.glog(i.getAt(0)),e=new Array(o.getLength());for(let t=0;t<o.getLength();t+=1)e[t]=o.getAt(t);for(let t=0;t<i.getLength();t+=1)e[t]^=v.gexp(v.glog(i.getAt(t))+l);return S(e,0).mod(i)},o},G=(function(){let h=[[1,26,19],[1,26,16],[1,26,13],[1,26,9],[1,44,34],[1,44,28],[1,44,22],[1,44,16],[1,70,55],[1,70,44],[2,35,17],[2,35,13],[1,100,80],[2,50,32],[2,50,24],[4,25,9],[1,134,108],[2,67,43],[2,33,15,2,34,16],[2,33,11,2,34,12],[2,86,68],[4,43,27],[4,43,19],[4,43,15],[2,98,78],[4,49,31],[2,32,14,4,33,15],[4,39,13,1,40,14],[2,121,97],[2,60,38,2,61,39],[4,40,18,2,41,19],[4,40,14,2,41,15],[2,146,116],[3,58,36,2,59,37],[4,36,16,4,37,17],[4,36,12,4,37,13],[2,86,68,2,87,69],[4,69,43,1,70,44],[6,43,19,2,44,20],[6,43,15,2,44,16],[4,101,81],[1,80,50,4,81,51],[4,50,22,4,51,23],[3,36,12,8,37,13],[2,116,92,2,117,93],[6,58,36,2,59,37],[4,46,20,6,47,21],[7,42,14,4,43,15],[4,133,107],[8,59,37,1,60,38],[8,44,20,4,45,21],[12,33,11,4,34,12],[3,145,115,1,146,116],[4,64,40,5,65,41],[11,36,16,5,37,17],[11,36,12,5,37,13],[5,109,87,1,110,88],[5,65,41,5,66,42],[5,54,24,7,55,25],[11,36,12,7,37,13],[5,122,98,1,123,99],[7,73,45,3,74,46],[15,43,19,2,44,20],[3,45,15,13,46,16],[1,135,107,5,136,108],[10,74,46,1,75,47],[1,50,22,15,51,23],[2,42,14,17,43,15],[5,150,120,1,151,121],[9,69,43,4,70,44],[17,50,22,1,51,23],[2,42,14,19,43,15],[3,141,113,4,142,114],[3,70,44,11,71,45],[17,47,21,4,48,22],[9,39,13,16,40,14],[3,135,107,5,136,108],[3,67,41,13,68,42],[15,54,24,5,55,25],[15,43,15,10,44,16],[4,144,116,4,145,117],[17,68,42],[17,50,22,6,51,23],[19,46,16,6,47,17],[2,139,111,7,140,112],[17,74,46],[7,54,24,16,55,25],[34,37,13],[4,151,121,5,152,122],[4,75,47,14,76,48],[11,54,24,14,55,25],[16,45,15,14,46,16],[6,147,117,4,148,118],[6,73,45,14,74,46],[11,54,24,16,55,25],[30,46,16,2,47,17],[8,132,106,4,133,107],[8,75,47,13,76,48],[7,54,24,22,55,25],[22,45,15,13,46,16],[10,142,114,2,143,115],[19,74,46,4,75,47],[28,50,22,6,51,23],[33,46,16,4,47,17],[8,152,122,4,153,123],[22,73,45,3,74,46],[8,53,23,26,54,24],[12,45,15,28,46,16],[3,147,117,10,148,118],[3,73,45,23,74,46],[4,54,24,31,55,25],[11,45,15,31,46,16],[7,146,116,7,147,117],[21,73,45,7,74,46],[1,53,23,37,54,24],[19,45,15,26,46,16],[5,145,115,10,146,116],[19,75,47,10,76,48],[15,54,24,25,55,25],[23,45,15,25,46,16],[13,145,115,3,146,116],[2,74,46,29,75,47],[42,54,24,1,55,25],[23,45,15,28,46,16],[17,145,115],[10,74,46,23,75,47],[10,54,24,35,55,25],[19,45,15,35,46,16],[17,145,115,1,146,116],[14,74,46,21,75,47],[29,54,24,19,55,25],[11,45,15,46,46,16],[13,145,115,6,146,116],[14,74,46,23,75,47],[44,54,24,7,55,25],[59,46,16,1,47,17],[12,151,121,7,152,122],[12,75,47,26,76,48],[39,54,24,14,55,25],[22,45,15,41,46,16],[6,151,121,14,152,122],[6,75,47,34,76,48],[46,54,24,10,55,25],[2,45,15,64,46,16],[17,152,122,4,153,123],[29,74,46,14,75,47],[49,54,24,10,55,25],[24,45,15,46,46,16],[4,152,122,18,153,123],[13,74,46,32,75,47],[48,54,24,14,55,25],[42,45,15,32,46,16],[20,147,117,4,148,118],[40,75,47,7,76,48],[43,54,24,22,55,25],[10,45,15,67,46,16],[19,148,118,6,149,119],[18,75,47,31,76,48],[34,54,24,34,55,25],[20,45,15,61,46,16]],d=function(i,l){let e={};return e.totalCount=i,e.dataCount=l,e},a={},o=function(i,l){switch(l){case j.L:return h[(i-1)*4+0];case j.M:return h[(i-1)*4+1];case j.Q:return h[(i-1)*4+2];case j.H:return h[(i-1)*4+3];default:return}};return a.getRSBlocks=function(i,l){let e=o(i,l);if(typeof e>\"u\")throw\"bad rs block @ typeNumber:\"+i+\"/errorCorrectionLevel:\"+l;let t=e.length/3,c=[];for(let p=0;p<t;p+=1){let y=e[p*3+0],w=e[p*3+1],g=e[p*3+2];for(let B=0;B<y;B+=1)c.push(d(w,g))}return c},a})(),Y=function(){let h=[],d=0,a={};return a.getBuffer=function(){return h},a.getAt=function(o){let i=Math.floor(o/8);return(h[i]>>>7-o%8&1)==1},a.put=function(o,i){for(let l=0;l<i;l+=1)a.putBit((o>>>i-l-1&1)==1)},a.getLengthInBits=function(){return d},a.putBit=function(o){let i=Math.floor(d/8);h.length<=i&&h.push(0),o&&(h[i]|=128>>>d%8),d+=1},a},z=function(h){let d=D.MODE_NUMBER,a=h,o={};o.getMode=function(){return d},o.getLength=function(e){return a.length},o.write=function(e){let t=a,c=0;for(;c+2<t.length;)e.put(i(t.substring(c,c+3)),10),c+=3;c<t.length&&(t.length-c==1?e.put(i(t.substring(c,c+1)),4):t.length-c==2&&e.put(i(t.substring(c,c+2)),7))};let i=function(e){let t=0;for(let c=0;c<e.length;c+=1)t=t*10+l(e.charAt(c));return t},l=function(e){if(\"0\"<=e&&e<=\"9\")return e.charCodeAt(0)-48;throw\"illegal char :\"+e};return o},tt=function(h){let d=D.MODE_ALPHA_NUM,a=h,o={};o.getMode=function(){return d},o.getLength=function(l){return a.length},o.write=function(l){let e=a,t=0;for(;t+1<e.length;)l.put(i(e.charAt(t))*45+i(e.charAt(t+1)),11),t+=2;t<e.length&&l.put(i(e.charAt(t)),6)};let i=function(l){if(\"0\"<=l&&l<=\"9\")return l.charCodeAt(0)-48;if(\"A\"<=l&&l<=\"Z\")return l.charCodeAt(0)-65+10;switch(l){case\" \":return 36;case\"$\":return 37;case\"%\":return 38;case\"*\":return 39;case\"+\":return 40;case\"-\":return 41;case\".\":return 42;case\"/\":return 43;case\":\":return 44;default:throw\"illegal char :\"+l}};return o},et=function(h){let d=D.MODE_8BIT_BYTE,a=h,o=U.stringToBytes(h),i={};return i.getMode=function(){return d},i.getLength=function(l){return o.length},i.write=function(l){for(let e=0;e<o.length;e+=1)l.put(o[e],8)},i},nt=function(h){let d=D.MODE_KANJI,a=h,o=U.stringToBytes;(function(e,t){let c=o(e);if(c.length!=2||(c[0]<<8|c[1])!=t)throw\"sjis not supported.\"})(\"\\u53CB\",38726);let i=o(h),l={};return l.getMode=function(){return d},l.getLength=function(e){return~~(i.length/2)},l.write=function(e){let t=i,c=0;for(;c+1<t.length;){let p=(255&t[c])<<8|255&t[c+1];if(33088<=p&&p<=40956)p-=33088;else if(57408<=p&&p<=60351)p-=49472;else throw\"illegal char at \"+(c+1)+\"/\"+p;p=(p>>>8&255)*192+(p&255),e.put(p,13),c+=2}if(c<t.length)throw\"illegal char at \"+(c+1)},l},J=function(){let h=[],d={};return d.writeByte=function(a){h.push(a&255)},d.writeShort=function(a){d.writeByte(a),d.writeByte(a>>>8)},d.writeBytes=function(a,o,i){o=o||0,i=i||a.length;for(let l=0;l<i;l+=1)d.writeByte(a[l+o])},d.writeString=function(a){for(let o=0;o<a.length;o+=1)d.writeByte(a.charCodeAt(o))},d.toByteArray=function(){return h},d.toString=function(){let a=\"\";a+=\"[\";for(let o=0;o<h.length;o+=1)o>0&&(a+=\",\"),a+=h[o];return a+=\"]\",a},d},rt=function(){let h=0,d=0,a=0,o=\"\",i={},l=function(t){o+=String.fromCharCode(e(t&63))},e=function(t){if(t<0)throw\"n:\"+t;if(t<26)return 65+t;if(t<52)return 97+(t-26);if(t<62)return 48+(t-52);if(t==62)return 43;if(t==63)return 47;throw\"n:\"+t};return i.writeByte=function(t){for(h=h<<8|t&255,d+=8,a+=1;d>=6;)l(h>>>d-6),d-=6},i.flush=function(){if(d>0&&(l(h<<6-d),h=0,d=0),a%3!=0){let t=3-a%3;for(let c=0;c<t;c+=1)o+=\"=\"}},i.toString=function(){return o},i},ot=function(h){let d=h,a=0,o=0,i=0,l={};l.read=function(){for(;i<8;){if(a>=d.length){if(i==0)return-1;throw\"unexpected end of file./\"+i}let c=d.charAt(a);if(a+=1,c==\"=\")return i=0,-1;if(c.match(/^\\s$/))continue;o=o<<6|e(c.charCodeAt(0)),i+=6}let t=o>>>i-8&255;return i-=8,t};let e=function(t){if(65<=t&&t<=90)return t-65;if(97<=t&&t<=122)return t-97+26;if(48<=t&&t<=57)return t-48+52;if(t==43)return 62;if(t==47)return 63;throw\"c:\"+t};return l},it=function(h,d){let a=h,o=d,i=new Array(h*d),l={};l.setPixel=function(p,y,w){i[y*a+p]=w},l.write=function(p){p.writeString(\"GIF87a\"),p.writeShort(a),p.writeShort(o),p.writeByte(128),p.writeByte(0),p.writeByte(0),p.writeByte(0),p.writeByte(0),p.writeByte(0),p.writeByte(255),p.writeByte(255),p.writeByte(255),p.writeString(\",\"),p.writeShort(0),p.writeShort(0),p.writeShort(a),p.writeShort(o),p.writeByte(0);let y=2,w=t(y);p.writeByte(y);let g=0;for(;w.length-g>255;)p.writeByte(255),p.writeBytes(w,g,255),g+=255;p.writeByte(w.length-g),p.writeBytes(w,g,w.length-g),p.writeByte(0),p.writeString(\";\")};let e=function(p){let y=p,w=0,g=0,B={};return B.write=function(P,k){if(P>>>k)throw\"length over\";for(;w+k>=8;)y.writeByte(255&(P<<w|g)),k-=8-w,P>>>=8-w,g=0,w=0;g=P<<w|g,w=w+k},B.flush=function(){w>0&&y.writeByte(g)},B},t=function(p){let y=1<<p,w=(1<<p)+1,g=p+1,B=c();for(let m=0;m<y;m+=1)B.add(String.fromCharCode(m));B.add(String.fromCharCode(y)),B.add(String.fromCharCode(w));let P=J(),k=e(P);k.write(y,g);let E=0,R=String.fromCharCode(i[E]);for(E+=1;E<i.length;){let m=String.fromCharCode(i[E]);E+=1,B.contains(R+m)?R=R+m:(k.write(B.indexOf(R),g),B.size()<4095&&(B.size()==1<<g&&(g+=1),B.add(R+m)),R=m)}return k.write(B.indexOf(R),g),k.write(w,g),k.flush(),P.toByteArray()},c=function(){let p={},y=0,w={};return w.add=function(g){if(w.contains(g))throw\"dup key:\"+g;p[g]=y,y+=1},w.size=function(){return y},w.indexOf=function(g){return p[g]},w.contains=function(g){return typeof p[g]<\"u\"},w};return l},st=function(h,d,a){let o=it(h,d);for(let t=0;t<d;t+=1)for(let c=0;c<h;c+=1)o.setPixel(c,t,a(c,t));let i=J();o.write(i);let l=rt(),e=i.toByteArray();for(let t=0;t<e.length;t+=1)l.writeByte(e[t]);return l.flush(),\"data:image/gif;base64,\"+l},X=U,lt=U.stringToBytes;function Z(h){let d=X(0,\"M\");return d.addData(String(h),\"Byte\"),d.make(),d}function $(h,d){let a=Z(h),o=a.getModuleCount(),i=4,l=Math.max(2,Math.floor((d||256)/(o+i*2))),e=l*(o+i*2),t=document.createElement(\"canvas\");t.width=t.height=e;let c=t.getContext(\"2d\");c.fillStyle=\"#fff\",c.fillRect(0,0,e,e),c.fillStyle=\"#000\";for(let p=0;p<o;p++)for(let y=0;y<o;y++)a.isDark(p,y)&&c.fillRect((y+i)*l,(p+i)*l,l,l);return t}function ft(h,d){let a=$(h,d||512);return new Promise(o=>a.toBlob(i=>o(i),\"image/png\"))}function ct(h){let d=Z(h),a=d.getModuleCount(),o=[];for(let i=0;i<a;i++){let l=[];for(let e=0;e<a;e++)l.push(d.isDark(i,e)?1:0);o.push(l)}return o}window.GPQR={toCanvas:$,toPng:ft,matrix:ct};})();\n";
const AUDIO_WORKLET_JS = "/* AudioWorklet 处理器（作为 /gp-audio-worklet.js 由 Worker 提供，不经过打包）。\n * 主线程把解码后的 Float32 声道块通过 port 送进来；这里按 rate 重采样输出，并定期回报“已经真正输出的源帧数”——这是音频主时钟。 */\nclass GPSink extends AudioWorkletProcessor {\n  constructor() {\n    super();\n    this.q = []; this.pos = 0; this.played = 0; this.buffered = 0; this.playing = false; this.rate = 1;\n    this.under = 0; this.since = 0; this.frac = 0;\n    this.port.onmessage = (e) => {\n      const m = e.data;\n      if (m.t === 'data') { this.q.push(m.ch); this.buffered += m.ch[0].length; }\n      else if (m.t === 'clear') { this.q = []; this.pos = 0; this.played = 0; this.buffered = 0; this.frac = 0; this.since = 0; }\n      else if (m.t === 'play') this.playing = !!m.v;\n      else if (m.t === 'rate') this.rate = m.v > 0 ? m.v : 1;\n    };\n  }\n  process(inputs, outputs) {\n    const out = outputs[0], n = out[0].length, L = out[0], R = out[1] || out[0];\n    let w = 0;\n    if (this.playing) {\n      const step = this.rate;\n      while (w < n && this.q.length) {\n        const blk = this.q[0], len = blk[0].length, a = blk[0], b = blk[1] || blk[0];\n        while (w < n && this.pos < len) {\n          const i = this.pos | 0, f = this.pos - i, j = i + 1 < len ? i + 1 : i;\n          L[w] = a[i] + (a[j] - a[i]) * f; R[w] = b[i] + (b[j] - b[i]) * f;\n          w++; this.pos += step; this.played += step;\n        }\n        if (this.pos >= len) { this.pos -= len; this.buffered -= len; this.q.shift(); }\n      }\n      if (w < n && this.buffered <= 0) this.under++;\n    }\n    for (let i = w; i < n; i++) { L[i] = 0; R[i] = 0; }\n    this.since += n;\n    if (this.since >= 2048) { this.since = 0; this.port.postMessage({ t: 'pos', played: this.played, buffered: Math.max(0, this.buffered - this.pos), under: this.under }); }\n    return true;\n  }\n}\nregisterProcessor('gp-sink', GPSink);\n";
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
/* ---- src/client/settings-ui.js ---- */
/* ================= 设置页扩展（0.1.6）：网站图标多来源 / 缩略图保存位置 / 恢复默认设置 ================= */
var ICON_EXT = /\.(png|jpe?g|webp|ico|gif|avif|bmp|svg)$/i;
/** 从网盘选择一张图片：支持文件夹导航，只允许图片；返回 Blob（之后进入现有裁剪界面）。不会移动或修改所选文件。 */
async function pickImageFile() {
  var stack = [{ id: 'root', n: '全部文件' }], sel = null, list = el('div', { style: 'max-height:46vh;overflow:auto;border:1px solid var(--bd,#ddd);border-radius:10px' }), crumb = el('div', { style: 'font-size:12.5px;margin-bottom:8px;word-break:break-all' });
  async function go2(id) {
    list.innerHTML = ''; list.appendChild(el('div', { class: 'skel' }, el('i'), el('i')));
    try {
      var d = await api('list?dir=' + id);
      list.innerHTML = ''; sel = null;
      crumb.textContent = '位置：' + stack.map(function (x) { return x.n; }).join(' / ');
      if (stack.length > 1) list.appendChild(rowFor({ t: 'd', n: '↩ 返回上一级', up: true }));
      var shown = d.items.filter(function (x) { return x.t === 'd' || (x.t === 'f' && ICON_EXT.test(x.n)); });
      shown.sort(function (a, b) { return (a.t === 'd' ? 0 : 1) - (b.t === 'd' ? 0 : 1) || a.n.localeCompare(b.n); });
      if (!shown.length) list.appendChild(el('div', { class: 'empty', style: 'padding:18px', text: '这里没有图片，也没有子文件夹' }));
      shown.forEach(function (x) { list.appendChild(rowFor(x)); });
    } catch (e) { list.innerHTML = ''; list.appendChild(el('div', { class: 'empty', style: 'padding:18px', text: '加载失败：' + e.message })); }
  }
  function rowFor(x) {
    var tn = x.t === 'f' && THUMB_URLS[x.id] ? el('img', { src: THUMB_URLS[x.id], alt: '', style: 'width:36px;height:36px;object-fit:cover;border-radius:6px' }) : el('span', { class: 'fi t-' + (x.t === 'd' ? 'dir' : 'img') }, icon(x.t === 'd' ? ICO.dir : ICO.img));
    var r = el('div', { class: 'row', style: 'cursor:pointer;display:flex;align-items:center;gap:10px;padding:8px 10px' }, tn, el('div', { style: 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', text: x.n }), x.t === 'f' ? el('small', { text: fmtSize(x.s) }) : null);
    r.onclick = function () {
      if (x.up) { stack.pop(); go2(stack[stack.length - 1].id); return; }
      if (x.t === 'd') { stack.push({ id: x.id, n: x.n }); go2(x.id); return; }
      Array.prototype.forEach.call(list.children, function (c) { c.style.background = ''; });
      r.style.background = 'rgba(79,140,255,.16)'; sel = x;
    };
    return r;
  }
  go2('root');
  return dialog({
    title: '从网盘选择图片作为网站图标', body: el('div', null, crumb, list, el('div', { class: 'hint', style: 'margin-top:8px', text: '支持 PNG / JPEG / WebP / ICO / GIF / AVIF / SVG，单个文件不超过 8 MB。选择后进入裁剪界面，不会移动或修改原文件。' })), ok: '选择', wide: true,
    check: async function () {
      if (!sel) { toast('请先点选一张图片', 'err'); return false; }
      if (sel.s > 8 * 1048576) { toast('图片超过 8 MB，请选择更小的图片', 'err'); return false; }
      try { return await run('正在读取图片…', async function () { var r = await fetch(fileURL(sel.id), { credentials: 'same-origin' }); if (!r.ok) throw new Error('读取失败（HTTP ' + r.status + '）'); var b = await r.blob(); return b.type ? b : new Blob([b], { type: 'image/' + (extOf(sel.n) === 'jpg' ? 'jpeg' : extOf(sel.n)) }); }); }
      catch (e) { return false; }
    }
  });
}
/** 输入图片 URL：由 Worker 代取（仅 https、拒绝内网 / IP、2MB 上限、必须是图片），预览成功后进入裁剪界面 */
async function pickImageUrl() {
  var inp = el('input', { class: 'inp', type: 'url', placeholder: 'https://example.com/avatar.png', autocomplete: 'off', spellcheck: 'false' });
  var pv = el('div', { style: 'margin-top:12px;min-height:96px;display:flex;align-items:center;justify-content:center;border:1px dashed var(--bd,#ccc);border-radius:10px;font-size:12.5px;color:var(--mut,#888)', text: '输入链接后点击“预览”' });
  var got = null, urlObj = '';
  async function load() {
    var u = inp.value.trim();
    if (!/^https:\/\/[^\s]+$/i.test(u)) { toast('请输入以 https:// 开头的图片链接', 'err'); return null; }
    pv.textContent = '正在加载…';
    try {
      var r = await fetch('/api/logo/fetch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ url: u }) });
      if (!r.ok) { var d = await r.json().catch(function () { return {}; }); throw new Error(d.error || ('加载失败（HTTP ' + r.status + '）')); }
      var b = await r.blob();
      if (urlObj) URL.revokeObjectURL(urlObj);
      urlObj = URL.createObjectURL(b);
      await new Promise(function (res, rej) { var im = el('img', { alt: '', style: 'max-width:100%;max-height:160px;border-radius:8px' }); im.onload = function () { pv.innerHTML = ''; pv.appendChild(im); res(); }; im.onerror = function () { rej(new Error('图片无法解码')); }; im.src = urlObj; });
      got = b; return b;
    } catch (e) { got = null; pv.textContent = '无法加载：' + e.message; toast(e.message, 'err'); return null; }
  }
  var pb = el('button', { class: 'btn', type: 'button', text: '预览', onclick: load });
  var r = await dialog({
    title: '使用图片链接作为网站图标', body: el('div', null, el('div', { class: 'cprow' }, inp, pb), pv, el('div', { class: 'hint', style: 'margin-top:8px', text: '仅支持 HTTPS 图片链接。图片由 Gitpan 的服务端下载（不允许内网地址、最大 2 MB），经你裁剪确认后保存到仓库——网站不会依赖该外部链接。' })), ok: '下一步：裁剪', wide: true, focus: inp,
    check: async function () { return got || (await load()) || false; }
  });
  if (urlObj) URL.revokeObjectURL(urlObj);
  return r || null;
}
/** 恢复默认设置：先弹窗列出将恢复的内容；明确不会删除文件 / 分享 / Token / 索引 */
var PREF_KEYS = ['gp_threads', 'gp_upfiles', 'gp_upretry', 'gp_pthreads', 'gp_autoplay', 'gp_pcache', 'gp_thumbconc', 'gp_sort', 'gp_theme', 'gp_thumb_noask'];
async function resetDefaultsFlow(done) {
  var cbId = el('input', { type: 'checkbox' }), cbCache = el('input', { type: 'checkbox' });
  var mode = thumbMode();
  var lab = function (inp, t) { return el('label', { style: 'display:flex;gap:8px;align-items:flex-start;margin:8px 0;font-size:13px' }, inp, el('span', { text: t })); };
  var body = el('div', { style: 'font-size:13px;line-height:1.7' },
    el('div', { style: 'font-weight:600;margin-bottom:4px', text: '将恢复为默认值：' }),
    el('ul', { style: 'margin:0 0 8px 18px;padding:0' },
      el('li', { text: '站点设置：缩略图开关（开）、多文件下载方式（不超过 3 个文件）、缩略图保存位置（云盘和本地）' }),
      el('li', { text: '本设备偏好：同时上传文件数（1）、单文件分片并发（自动）、上传重试（3）、预览缓存线程数、预览自动播放、播放器缓存上限、缩略图并发、排序方式、主题（自动）' })),
    el('div', { style: 'font-weight:600;margin-bottom:4px', text: '不会发生：' }),
    el('ul', { style: 'margin:0 0 8px 18px;padding:0' },
      el('li', { text: '不会删除或修改任何网盘文件、文件夹和文件索引' }), el('li', { text: '不会删除上传的文件，也不会删除“我的分享”记录和分享链接' }), el('li', { text: '不会修改 GitHub Token、访问密码等环境变量（它们只存在于 Worker）' })),
    mode !== 'both' ? el('div', { class: 'hint', style: 'color:#b45309', text: '当前缩略图保存位置为“' + (mode === 'local' ? '仅本地' : '仅云盘') + '”，恢复后将变为“云盘和本地”；已有的云端缩略图不会被删除。' }) : null,
    lab(cbId, '同时恢复网站标题、网盘名称并移除自定义网站图标'), lab(cbCache, '同时清除本设备上的缩略图缓存（仅本地缓存，之后会重新生成）'));
  var ok = await dialog({ title: '恢复默认设置', body: body, ok: '确认恢复', wide: true, danger: true });
  if (!ok) return;
  try {
    var r = await run('正在恢复默认设置…', async function () {
      var c = await putConfig({ reset: 'site' });
      if (cbId.checked) { c = await putConfig({ title: 'Gitpan', name: 'Gitpan' }); if (S.cfg.logo) await api('logo', { method: 'DELETE' }); S.cfg.logo = 0; }
      return c;
    });
    absorbCfg(r);
    PREF_KEYS.forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
    if (cbCache.checked) { await tClear(); thumbReset(); }
    applyTheme(); renderBrand(); setMeta();
    if (S.ready && UI.rows && S.items.length) renderList(false);
    toast('已恢复默认设置', 'ok');
    if (done) done();
  } catch (e) {}
}

/* ---- src/client/share-ui.js ---- */
/* ================= 分享（0.1.6）：网盘分享 + 直链分享 + 二维码 + 统一的“我的分享” ================= */
function directLink(path) { return location.origin + path; }
function leftText(exp) {
  if (!exp) return '永久有效';
  var ms = exp - Date.now();
  if (ms <= 0) return '已过期';
  var d = Math.floor(ms / 86400000), h = Math.floor(ms % 86400000 / 3600000), m = Math.floor(ms % 3600000 / 60000);
  return '剩余 ' + (d ? d + ' 天 ' : '') + (d || h ? h + ' 小时' : m + ' 分钟');
}
/** 二维码：默认收起；内容就是完整分享 URL（普通分享不包含提取码）；本地生成，不访问任何第三方服务 */
function qrBlock(url, fname) {
  var btn = el('button', { class: 'btn', type: 'button', style: 'width:100%;margin-top:4px' }, icon('link'), '显示分享二维码');
  var box = el('div', { style: 'display:none;text-align:center;margin-top:12px' }), cv = null;
  var dl = el('button', { class: 'btn', type: 'button' }, icon('download'), '下载二维码');
  var hide = el('button', { class: 'btn', type: 'button' }, '收起二维码');
  var acts = el('div', { style: 'display:flex;gap:8px;justify-content:center;margin-top:10px;flex-wrap:wrap' }, dl, hide);
  box.appendChild(acts);
  btn.onclick = function () {
    if (!window.GPQR) { toast('二维码组件未加载，请刷新页面', 'err'); return; }
    if (!cv) {
      cv = GPQR.toCanvas(url, 240);
      cv.style.cssText = 'width:' + cv.width + 'px;height:' + cv.height + 'px;max-width:100%;image-rendering:pixelated;border-radius:8px;background:#fff;border:1px solid var(--bd,#ddd)';
      cv.setAttribute('aria-label', '分享二维码');
      box.insertBefore(cv, acts);
    }
    box.style.display = ''; btn.style.display = 'none';
  };
  hide.onclick = function () { box.style.display = 'none'; btn.style.display = ''; };
  dl.onclick = async function () {
    var b = await GPQR.toPng(url, 512);
    var a = el('a', { href: URL.createObjectURL(b), download: (fname || 'share') + '-qrcode.png' });
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  };
  return el('div', null, btn, box);
}
async function opShare() {
  var items = selItems(); if (!items.length) return;
  var one = items.length === 1 && items[0].t === 'f' ? items[0] : null;
  var ti = el('input', { class: 'inp', type: 'text', maxlength: '60', autocomplete: 'off', spellcheck: 'false', placeholder: '给这次分享起个主题' });
  ti.value = items.length === 1 ? items[0].n : items[0].n + ' 等 ' + items.length + ' 项';
  var dseg = segment([[1, '1 天'], [7, '7 天'], [30, '30 天'], [0, '永久有效']], 7);
  var kind = 'normal';
  var ci = el('input', { class: 'inp', type: 'text', maxlength: '16', autocomplete: 'off', spellcheck: 'false' });
  var rf = el('button', { class: 'ib', type: 'button', title: '重新生成', 'aria-label': '重新生成', onclick: function () { ci.value = randCode(); } }, icon('refresh'));
  var crow = el('div', { class: 'cprow' }, ci, rf), chint = el('div', { class: 'hint' }), mode = 'random';
  function setMode(m) {
    mode = m;
    if (m === 'none') { crow.style.display = 'none'; chint.textContent = '任何拿到链接的人都可以访问'; return; }
    crow.style.display = '';
    if (m === 'random') { ci.readOnly = true; rf.style.display = ''; ci.value = randCode(); chint.textContent = '已为你生成提取码，可点击右侧按钮重新生成'; }
    else { ci.readOnly = false; rf.style.display = 'none'; ci.value = ''; ci.placeholder = '4–16 位字母或数字'; chint.textContent = '请输入 4–16 位字母或数字'; ci.focus(); }
  }
  var mseg = segment([['none', '无提取码'], ['random', '随机生成'], ['custom', '自定义']], 'random', setMode);
  setMode('random');
  var codeFld = field('提取码', el('div', null, mseg.el, el('div', { style: 'height:8px' }), crow, chint));
  var dirHint = el('div', { class: 'hint', style: 'margin-bottom:12px' });
  function setKind(k) {
    kind = k;
    codeFld.style.display = k === 'normal' ? '' : 'none';
    dirHint.style.display = k === 'direct' ? '' : 'none';
    dirHint.textContent = one ? '直链：打开链接即可直接下载“' + one.n + '”，无需登录、无需提取码，支持断点续传。请只发给信任的人，并设置合适的有效期。' : '直链分享只支持选中单个文件（不含文件夹）。请改为只选择一个文件，或使用“网盘分享”。';
  }
  var kseg = segment([['normal', '网盘分享'], ['direct', '直链分享']], 'normal', function (k) { setKind(k); });
  setKind('normal');
  var body = el('div', null, field('分享方式', kseg.el), dirHint, field('分享主题', ti), field('有效期', dseg.el), codeFld);
  var r = await dialog({
    title: '分享（共 ' + items.length + ' 项）', body: body, ok: '分享', wide: true, focus: ti,
    check: async function () {
      if (kind === 'direct') {
        if (!one) { toast('直链分享只支持单个文件', 'err'); return false; }
        try { return await run('正在创建直链…', function () { return api('share/direct', { json: { id: one.id, title: ti.value.trim(), days: dseg.get() } }); }); }
        catch (e) { return false; }
      }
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
function showShareResult(r) {
  var direct = r.type === 'direct', link = direct ? directLink(r.path) : shareLink(r.id);
  var kids = [field(direct ? '直链（直接下载）' : '分享链接', cprow(link))];
  if (!direct && r.code) {
    kids.push(field('提取码', cprow(r.code)));
    kids.push(el('button', { class: 'btn', type: 'button', style: 'width:100%;margin-bottom:12px', onclick: function () { copyText(shareText(r)); } }, icon('copy'), '复制链接和提取码'));
  }
  kids.push(el('p', { style: 'font-size:12.5px', text: (r.exp ? '有效期至 ' + fmtTime(r.exp) + '（' + leftText(r.exp) + '）' : '永久有效') + '。可在主界面底部的“我的分享”中查看、修改或删除。' + (direct ? ' 删除源文件或删除该分享后，直链立即失效。' : '') }));
  kids.push(qrBlock(link, r.title || 'share'));
  dialog({ title: direct ? '直链已创建' : '分享已创建', body: el('div', null, kids), ok: '完成', single: true, wide: true });
}
function shareRowInfo(s) {
  var link = s.type === 'direct' ? directLink(s.path) : shareLink(s.id);
  return { link: link, left: leftText(s.exp), kind: s.type === 'direct' ? '直链分享' : '网盘分享' };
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
  function details(s) {
    var i = shareRowInfo(s), names = s.count ? s.names.join('、') + (s.count > s.names.length ? ' 等 ' + s.count + ' 项' : '') : '（内容已被删除）';
    var rows = [['分享名称', s.title], ['分享类型', i.kind], ['对应文件', names + (s.size != null ? '（' + fmtSize(s.size) + '）' : '')], ['创建时间', fmtTime(s.created)],
      ['有效期', s.exp ? '至 ' + fmtTime(s.exp) : '永久有效'], ['剩余有效时间', i.left], ['当前状态', s.expired ? '已过期' : (s.count ? '有效' : '源文件已删除')]];
    if (s.type !== 'direct') rows.push(['提取码', s.code || '无']);
    var kids = rows.map(function (r) { return el('div', { class: 'sr' }, el('div', { class: 'sl', text: r[0] }), el('div', { class: 'kv', text: r[1] })); });
    kids.push(field('分享链接', cprow(i.link)), qrBlock(i.link, s.title));
    dialog({ title: '分享详情', body: el('div', null, kids), ok: '关闭', single: true, wide: true });
  }
  async function edit(s) {
    var direct = s.type === 'direct';
    var ti = el('input', { class: 'inp', type: 'text', maxlength: '60' }); ti.value = s.title;
    var dseg = segment([[-1, '不修改'], [1, '1 天'], [7, '7 天'], [30, '30 天'], [0, '永久有效']], -1);
    var rg = false, regBtn = null, body = el('div', null, field('分享名称', ti), field('有效期（从现在起重新计算）', dseg.el));
    if (direct) {
      regBtn = el('button', { class: 'btn', type: 'button', style: 'width:100%;margin-top:4px' }, icon('refresh'), '重新生成直链（旧链接立即失效）');
      regBtn.onclick = function () { rg = !rg; regBtn.classList.toggle('pri', rg); regBtn.textContent = rg ? '将重新生成直链（旧链接立即失效）— 点击取消' : '重新生成直链（旧链接立即失效）'; };
      body.appendChild(regBtn);
      body.appendChild(el('div', { class: 'hint', text: '仅修改有效期不会改变链接；只有“重新生成”才会换新令牌，旧链接随即失效。' }));
    }
    var r = await dialog({ title: '修改分享', body: body, ok: '保存', wide: true, focus: ti, check: async function () {
      var p = { id: s.id, title: ti.value.trim() || s.title };
      if (dseg.get() >= 0) p.days = dseg.get();
      if (rg) p.regen = true;
      if (rg && s.expired && p.days == null) { toast('该分享已过期，重新生成时请同时选择新的有效期', 'err'); return false; }
      try { return await run('正在保存…', function () { return api('share/update', { json: p }); }); } catch (e) { return false; }
    } });
    if (!r) return;
    toast('已保存', 'ok'); await refresh();
    if (r.path && rg) showShareResult({ type: 'direct', path: r.path, id: r.id, exp: r.exp, title: r.title });
  }
  function row(s) {
    var i = shareRowInfo(s);
    var names = s.count ? s.names.join('、') + (s.count > s.names.length ? ' 等 ' + s.count + ' 项' : '') : '（内容已被删除）';
    return el('div', { class: 'shi' + (s.expired ? ' exp' : '') },
      el('span', { class: 'fi t-dir' }, icon('link')),
      el('div', { class: 'shm' },
        el('div', { class: 'sht' }, el('span', { class: 'n', text: s.title, title: s.title }), el('span', { class: 'tag ' + (s.type === 'direct' ? '' : ''), text: i.kind, style: 'background:' + (s.type === 'direct' ? '#fde68a;color:#7c4a03' : '#dbeafe;color:#1e40af') }), el('span', { class: 'tag ' + (s.expired ? 'bad' : 'ok'), text: s.expired ? '已过期' : '有效' })),
        el('div', { class: 'shs', text: '文件：' + names }),
        el('div', { class: 'shs', text: '创建于 ' + fmtTime(s.created) + ' · ' + (s.exp ? '有效期至 ' + fmtTime(s.exp) : '永久有效') + ' · ' + i.left + (s.type === 'direct' ? '' : ' · ' + (s.code ? '提取码：' + s.code : '无提取码')) }),
        el('a', { class: 'shl', href: i.link, target: '_blank', rel: 'noopener', text: i.link })),
      el('div', { class: 'sha' },
        el('button', { class: 'ib', title: s.code && s.type !== 'direct' ? '复制链接和提取码' : '复制链接', 'aria-label': '复制', onclick: function () { copyText(s.code && s.type !== 'direct' ? shareText(s) : i.link); } }, icon('copy')),
        el('button', { class: 'ib', title: '详情 / 二维码', 'aria-label': '详情', onclick: function () { details(s); } }, icon('link')),
        el('button', { class: 'ib', title: '修改', 'aria-label': '修改', onclick: function () { edit(s); } }, icon('edit')),
        el('button', { class: 'ib danger', title: '删除分享', 'aria-label': '删除分享', onclick: function () { del(s); } }, icon('trash'))));
  }
  function draw(items) {
    holder.innerHTML = '';
    if (!items.length) {
      holder.appendChild(el('div', { class: 'sc' }, el('div', { class: 'empty' }, icon('inbox'), el('div', { text: '还没有分享记录' }),
        el('div', { style: 'font-size:13px;margin-top:4px', text: '在主界面选中文件或文件夹后，点击右下角的分享按钮即可创建' }))));
      return;
    }
    var card = el('div', { class: 'sc' }, el('h3', { text: '共 ' + items.length + ' 条分享记录（网盘分享 ' + items.filter(function (x) { return x.type !== 'direct'; }).length + ' · 直链分享 ' + items.filter(function (x) { return x.type === 'direct'; }).length + '）' }));
    items.forEach(function (s) { card.appendChild(row(s)); });
    holder.appendChild(card);
  }
  refresh();
}

/* ---- src/client/thumb-cloud.js ---- */
/* ================= 云端缩略图（0.1.6）=================
 * 读取优先级：云盘 → 本地 IndexedDB → 快速生成（按设置保存）。云盘读取失败 / 超时只会回退，不会阻塞文件列表。
 * 保存位置：cloud（只云盘；本地不持久保存）/ local（只本地；不再上传）/ both（默认）。两端各自独立，一端失败不影响另一端。
 * 上传：批量（≤ 24 张 / 次 → 服务端一次 Git 提交），并且只在没有文件上传时进行——不和上传抢 GitHub 提交配额。
 * 分享页（访客）不使用云端缩略图（接口需要登录，遵循对应文件的权限）。 */
var CL = { man: null, loading: null, failAt: 0, q: [], keys: {}, timer: 0, busy: false, st: { hit: 0, miss: 0, fail: 0, up: 0, upFail: 0, readMs: 0, readN: 0 } };
function thumbMode() { var m = S.cfg && S.cfg.thumbMode; return m === 'cloud' || m === 'local' ? m : 'both'; }
function cloudOn() { return thumbMode() !== 'local' && !S.share && S.cfg.thumbs !== false; }
function localOn() { return thumbMode() !== 'cloud'; }
function cloudLoad() {
  if (CL.man) return Promise.resolve(CL.man);
  if (CL.loading) return CL.loading;
  if (Date.now() - CL.failAt < 30000) return Promise.resolve(null);
  CL.loading = api('thumbs/manifest').then(function (d) { CL.man = d; return d; }, function () { CL.failAt = Date.now(); return null; }).then(function (m) { CL.loading = null; return m; });
  return CL.loading;
}
/** 从云盘取 128px；没有 / 失败 / 超过 4 秒都返回 null（调用方继续查本地 → 生成） */
async function cloudThumb(it) {
  if (!cloudOn()) return null;
  var man = await Promise.race([cloudLoad(), sleep(1500).then(function () { return null; })]);
  if (!man) return null;
  var e = man.items[it.id];
  if (!e || e.s !== it.s || e.v !== THUMB_VER || e.l.indexOf(128) < 0) { CL.st.miss++; return null; }
  var t0 = performance.now(), ac = new AbortController(), tm = setTimeout(function () { ac.abort(); }, 4000);
  try {
    var r = await fetch('/api/thumb?id=' + it.id + '&px=128&v=' + e.v + '&s=' + e.s, { credentials: 'same-origin', signal: ac.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    var b = await r.blob();
    if (!b.size) throw new Error('empty');
    CL.st.hit++; CL.st.readMs += performance.now() - t0; CL.st.readN++;
    return b;
  } catch (er) { CL.st.fail++; return null; } finally { clearTimeout(tm); }
}
function cloudHas(it, px) { var e = CL.man && CL.man.items[it.id]; return !!(e && e.s === it.s && e.v === THUMB_VER && e.l.indexOf(px) >= 0); }
function blobB64(b) { return new Promise(function (res, rej) { var fr = new FileReader(); fr.onload = function () { var s = fr.result; res(s.slice(s.indexOf(',') + 1)); }; fr.onerror = function () { rej(fr.error); }; fr.readAsDataURL(b); }); }
function dataUrlBlob(u) { var i = u.indexOf(','), m = /data:([^;]+)/.exec(u), bin = atob(u.slice(i + 1)), a = new Uint8Array(bin.length); for (var k = 0; k < bin.length; k++) a[k] = bin.charCodeAt(k); return new Blob([a], { type: m ? m[1] : 'image/webp' }); }
/** 生成完成后调用：把 32 / 128 / 256 加入云端上传队列（同一文件同一级别只入队一次） */
function cloudEnqueue(it, res) {
  if (!cloudOn() || it.local === 'x') return;
  var add = function (px, blob) {
    if (!blob || cloudHas(it, px)) return;
    var k = it.id + '|' + px; if (CL.keys[k]) return; CL.keys[k] = 1;
    CL.q.push({ id: it.id, s: it.s, v: THUMB_VER, px: px, blob: blob, tries: 0 });
  };
  add(128, res.m); add(256, res.l);
  if (res.u) { try { add(32, dataUrlBlob(res.u)); } catch (e) {} }
  cloudKick();
}
function cloudKick() {
  clearTimeout(CL.timer);
  if (!CL.q.length) return;
  // 有文件正在上传时不提交缩略图（避免争抢 GitHub 提交 / 配额）；上传结束后 runQueue 会再次调用 cloudKick
  if (U.running) return;
  CL.timer = setTimeout(cloudFlush, CL.q.length >= 20 ? 200 : 2500);
}
async function cloudFlush() {
  if (CL.busy || U.running || !CL.q.length || !cloudOn()) return;
  CL.busy = true;
  var batch = CL.q.splice(0, 24);
  try {
    var items = [];
    for (var i = 0; i < batch.length; i++) {
      var x = batch[i], ty = x.blob.type === 'image/jpeg' ? 'jpg' : 'webp';
      items.push({ id: x.id, s: x.s, v: x.v, px: x.px, e: ty, d: await blobB64(x.blob) });
    }
    await api('thumbs/batch', { method: 'PUT', json: { items: items } });
    CL.st.up += batch.length;
    batch.forEach(function (x) {
      delete CL.keys[x.id + '|' + x.px];
      if (CL.man) { var e = CL.man.items[x.id]; if (!e || e.s !== x.s || e.v !== x.v) e = CL.man.items[x.id] = { s: x.s, v: x.v, l: [] }; if (e.l.indexOf(x.px) < 0) e.l.push(x.px); }
    });
  } catch (e) {
    CL.st.upFail += batch.length;
    batch.forEach(function (x) { delete CL.keys[x.id + '|' + x.px]; if (++x.tries < 3) { CL.keys[x.id + '|' + x.px] = 1; CL.q.push(x); } }); // 失败重试（最多 3 次），本地缓存不受影响
  } finally { CL.busy = false; if (CL.q.length) CL.timer = setTimeout(cloudFlush, 4000); }
}
/** 预览窗口里生成的 256px：本地 / 云端按设置保存 */
function thumbPutL(it, blob) {
  var now = Date.now();
  if (localOn()) tPut({ k: tk(it, 'l'), id: it.id, lvl: 'l', b: blob, z: blob.size, a: now, c: now });
  cloudEnqueue(it, { m: null, l: blob, u: null });
}
async function cloudStats(force) {
  if (force) { CL.man = null; CL.failAt = 0; }
  var m = await cloudLoad();
  return m ? m.stats : null;
}
/** 切换为“仅本地”时的浮动提示：不会未经同意删除云端缩略图 */
function floatPrompt(msg, buttons) {
  var old = document.getElementById('gp-fp'); if (old) old.remove();
  var box = el('div', { id: 'gp-fp', style: 'position:fixed;left:50%;bottom:84px;transform:translateX(-50%);z-index:9999;max-width:min(92vw,460px);background:var(--card,#fff);color:var(--fg,#111);border:1px solid var(--bd,#ddd);border-radius:12px;box-shadow:0 10px 36px rgba(0,0,0,.28);padding:14px 16px' },
    el('div', { style: 'font-size:13.5px;line-height:1.6;margin-bottom:10px', text: msg }));
  var bar = el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end' });
  buttons.forEach(function (b) { bar.appendChild(el('button', { class: 'btn' + (b.pri ? ' pri' : ''), type: 'button', text: b.text, onclick: function () { box.remove(); b.fn && b.fn(); } })); });
  box.appendChild(bar); document.body.appendChild(box);
  return box;
}
async function clearCloudThumbs() {
  var r = await run('正在清除云端缩略图…', function () { return api('thumbs/delete', { json: { all: true } }); });
  CL.man = null; CL.q = []; CL.keys = {}; CL.failAt = 0;
  toast('已清除云端缩略图（' + r.removed + ' 个文件）', 'ok');
}
function onThumbModeChanged(prev, next) {
  if (next !== 'local' || prev === 'local' || ls('gp_thumb_noask') === '1') return;
  cloudStats(true).then(function (st) {
    if (!st || !st.count) return;
    floatPrompt('当前已切换为仅保存在本地。云盘中可能仍然保留已有缩略图（' + st.files + ' 个文件，约 ' + (st.bytes / 1048576).toFixed(1) + ' MB），是否立即清除？', [
      { text: '清除云端缩略图', pri: true, fn: function () { clearCloudThumbs().catch(function () {}); } },
      { text: '暂时保留' },
      { text: '不再提示', fn: function () { ls('gp_thumb_noask', '1'); } }]);
  });
}

/* ---- 图片打开耗时分析（0.1.6）：把“慢”归因到 上游/Worker 读取 · 下载量 · 解码 · 缩略图任务阻塞 ---- */
GPM.img = GPM.img || [];
function imgTiming(it, im, url, tOpen, tReq, tRun) {
  var tLoad = performance.now(), rec = { n: it.n, size: it.s, w: im.naturalWidth, h: im.naturalHeight, open2req: Math.round(tReq - tOpen), req2load: Math.round(tLoad - tReq), ttfb: null, dl: null, decode: null, thumbJobs: tRun, cls: '' };
  try {
    var es = performance.getEntriesByName(new URL(url, location.href).href), e = es[es.length - 1];
    if (e && e.responseStart > 0) { rec.ttfb = Math.round(e.responseStart - e.requestStart); rec.dl = Math.round(e.responseEnd - e.responseStart); }
  } catch (x) {}
  var t1 = performance.now();
  (im.decode ? im.decode() : Promise.resolve()).catch(function () {}).then(function () {
    rec.decode = Math.round(performance.now() - t1);
    if (rec.ttfb != null && rec.ttfb > 1500) rec.cls = 'A/B 上游或 Worker 读取慢（首字节 ' + rec.ttfb + 'ms）';
    else if (rec.dl != null && rec.dl > 2500) rec.cls = 'C 图片数据量大 / 网络慢（下载 ' + rec.dl + 'ms）';
    else if (rec.decode > 400) rec.cls = 'D 浏览器解码慢（' + rec.decode + 'ms）';
    else if (rec.open2req > 300) rec.cls = 'E 预览窗口初始化慢（' + rec.open2req + 'ms）';
    else if (tRun > 0) rec.cls = 'F 打开时有 ' + tRun + ' 个缩略图任务在运行（已暂停新的任务）';
    else rec.cls = '正常';
    GPM.img.push(rec); if (GPM.img.length > 8) GPM.img.shift();
  });
}
function imgDiagText() {
  if (!GPM.img || !GPM.img.length) return '';
  return '\n\n【图片打开耗时】（点击→请求→首字节→下载→解码）\n' + GPM.img.map(function (r) {
    return r.n + '（' + fmtSize(r.size) + '，' + r.w + '×' + r.h + '）：点击到请求 ' + r.open2req + 'ms · 首字节 ' + (r.ttfb == null ? '--' : r.ttfb + 'ms') + ' · 下载 ' + (r.dl == null ? '--' : r.dl + 'ms') + ' · 解码 ' + (r.decode == null ? '--' : r.decode + 'ms') + ' · 请求到显示 ' + r.req2load + 'ms → ' + r.cls;
  }).join('\n');
}

/* ---- src/client/upload-manager.js ---- */
/* ================= 上传管理（0.1.6）=================
 * 同时上传文件数（1–3，默认 1）与“单文件分片并发”是两个独立的设置：
 *   总并发 = min(单文件分片并发 × 同时上传文件数, 设备上限)，由一个全局“槽位”信号量控制——不会因为多个文件而无限增加 GitHub 请求。
 *   设备上限：电脑 8、手机 4、低内存（≤2GB）2；遇到 GitHub 限流（403 / 429）自动把总并发降低并持续 60 秒。
 * 索引提交（upload/finish）在页面端串行：多个文件同时完成也不会同时提交索引。
 * 每完成一个文件就立即刷新当前目录（静默刷新：不整页重载、不清空列表、保持滚动位置与排序、不打断其他上传）。 */
function getUpFiles() { var v = parseInt(ls('gp_upfiles') || '', 10); return v >= 1 && v <= 3 ? v : 1; }
function getUpRetry() { var v = parseInt(ls('gp_upretry') || '', 10); return v >= 0 && v <= 6 ? v : 3; }
U.slots = 0; U.waiters = []; U.throttle = 0; U.throttleUntil = 0; U.active = 0; U.commitP = Promise.resolve(); U.kick = null;
function slotCap() {
  var cap = Math.min(getThreads() * getUpFiles(), DEV.mobile ? 4 : 8);
  if (devMem() <= 2) cap = Math.min(cap, 2);
  if (Date.now() < U.throttleUntil) cap = cap - U.throttle;
  return Math.max(1, cap);
}
function pumpSlots() { while (U.slots < slotCap() && U.waiters.length) { U.slots++; U.waiters.shift()(); } }
function acquireSlot() { return new Promise(function (res) { U.waiters.push(res); pumpSlots(); }); }
function releaseSlot() { U.slots = Math.max(0, U.slots - 1); pumpSlots(); }
function noteLimit() { U.throttle = Math.min(4, U.throttle + 1); U.throttleUntil = Date.now() + 60000; }
/** 索引提交串行化 */
function commitSerial(fn) {
  var p = U.commitP.then(fn, fn);
  U.commitP = p.then(noop0, noop0);
  return p;
}
function noop0() {}

/* ---- 当前目录静默刷新 ---- */
var RF = { busy: false, again: false };
function scrollSnap() {
  var a = [], n = UI.rows;
  while (n) { if (n.scrollTop) a.push([n, n.scrollTop]); n = n.parentElement; }
  a.push([window, window.scrollY]);
  return a;
}
function scrollRestore(a) { a.forEach(function (p) { try { if (p[0] === window) window.scrollTo(0, p[1]); else p[0].scrollTop = p[1]; } catch (e) {} }); }
async function refreshAfterUpload(t, parent) {
  if (!S.ready || S.share || S.mode !== 'dir' || !UI.rows) return;
  if (S.dir !== t.base && S.dir !== parent) return;
  if (RF.busy) { RF.again = true; return; }
  RF.busy = true;
  try {
    do {
      RF.again = false;
      var dir = S.dir, d = await api('list?dir=' + dir);
      if (S.dir !== dir || S.mode !== 'dir') break; // 用户已经切换目录
      var snap = scrollSnap(), have = {};
      d.items.forEach(function (x) { have[x.id] = 1; });
      S.items = d.items; S.path = d.path;
      Array.from(S.sel).forEach(function (id) { if (!have[id]) S.sel.delete(id); });
      renderAll(false);
      scrollRestore(snap);
    } while (RF.again);
  } catch (e) {} finally { RF.busy = false; }
}

/* ---- 任务栏 ---- */
function paintHead() {
  var tot = U.tasks.length, ok = 0, bad = 0, wait = 0;
  U.tasks.forEach(function (t) { if (t.status === 'ok') ok++; else if (t.status === 'err') bad++; else wait++; });
  var cls = 'ubt', txt;
  if (U.running || wait) txt = '正在上传（' + ok + ' / ' + (ok + bad + wait) + '）' + (getUpFiles() > 1 ? ' · 同时 ' + getUpFiles() + ' 个' : '');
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
  if (!UI.ubCA) {
    UI.ubCA = el('button', { class: 'btn sm', type: 'button', style: 'margin-right:4px;white-space:nowrap' });
    UI.ubT.parentNode.insertBefore(UI.ubCA, UI.ubT.nextSibling);
  }
  var live = U.tasks.some(function (t) { return t.status === 'wait' || t.status === 'up'; });
  UI.ubCA.style.display = live || bad ? '' : 'none';
  UI.ubCA.textContent = live ? '取消全部' : '全部重试';
  UI.ubCA.onclick = function () {
    if (live) { U.tasks.slice().forEach(function (t) { if (t.status === 'wait' || t.status === 'up') cancelTask(t); }); }
    else { U.tasks.forEach(function (t) { if (t.status === 'err') { t.status = 'wait'; paintTask(t); } }); runQueue(); }
  };
}

/* ---- 分片上传 ---- */
async function uploadChunk(t, i, from, to) {
  await acquireSlot();
  try {
    if (t.cancel) throw new Error('已取消');
    var blob = await chunkBlob(t, from, to), tries = getUpRetry() + 1;
    for (var a = 0; a < tries; a++) {
      try { return await putBlob(t, i, blob, to - from); }
      catch (e) {
        if (e.limit) noteLimit();
        if (t.cancel || e.fatal || a === tries - 1) throw e;
        if (t.fly[i]) t.fly[i].f = 0;
        await sleep(1200 * Math.pow(2, a) + Math.random() * 600);
      }
    }
  } finally { releaseSlot(); }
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
    await commitSerial(function () { return api('upload/finish', { json: { id: t.id, parent: parent, name: t.name, size: t.size, shas: shas } }); });
    var f = t.file;
    t.status = 'ok'; t.loaded = t.size; t.file = null;
    paintTask(t); paintHead();
    thumbFromFile(t.id, t.name, f); // 本地文件直接生成缩略图（上传进行中会被调度器推迟，不抢带宽）
    refreshAfterUpload(t, parent); // 这个文件一完成就立即出现在列表里，不等其他文件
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
async function runQueue() {
  if (U.running) { if (U.kick) U.kick(); return; }
  U.running = true; U.dirCache = {}; U.throttle = 0; U.throttleUntil = 0; U.active = 0;
  U.timer = setInterval(tick, 300);
  try { if (navigator.wakeLock) U.wl = await navigator.wakeLock.request('screen'); } catch (e) {}
  paintHead();
  await new Promise(function (done) {
    function startMore() {
      var F = getUpFiles();
      while (U.active < F) {
        var t = U.tasks.find(function (x) { return x.status === 'wait'; });
        if (!t) break;
        U.active++; t.status = 'up'; // 立即占位，避免同一个任务被启动两次
        (function (task) {
          uploadFile(task).then(function () { U.active--; paintHead(); startMore(); });
        })(t);
      }
      if (!U.active) done();
    }
    U.kick = startMore; startMore();
  });
  U.kick = null; U.running = false; clearInterval(U.timer);
  try { if (U.wl) U.wl.release(); } catch (e) {} U.wl = null;
  tick(); paintHead();
  if (typeof thumbPump === 'function') thumbPump();
  if (typeof cloudKick === 'function') cloudKick();
}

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
