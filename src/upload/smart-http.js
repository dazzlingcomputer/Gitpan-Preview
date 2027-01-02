

/* ============================================================================
 * 2.1.0：Git Smart HTTP 上传通道 / 批量提交 / 目录树
 *
 * 浏览器（Web Worker）构造 PACK（blob -> tree -> commit），本 Worker 只校验第一条 ref 命令，
 * 然后把请求体原样流式转发给 github.com 的 git-receive-pack（Worker 端不做 zlib / base64）。
 * 分片先挂在临时引用 refs/gitpan/tmp/* 上；随后仍由 upload/finish 用 REST 提交索引，
 * blob SHA 与 REST 通道完全一致，两种通道的文件没有任何区别。
 * ========================================================================== */
const GIT_HOST = 'https://github.com';
const TMP_REF = 'refs/gitpan/tmp/';
const REF_NAME_RE = /^\d{13}-[0-9a-f]{16}$/;
const PACK_BODY_MAX = CHUNK + 2 * 1024 * 1024;
const gitHeaders = (env, extra) => ({ Authorization: 'Basic ' + btoa('x-access-token:' + String(env.TOKEN || '').trim()), 'User-Agent': 'git/Gitpan', ...extra });
async function receivePack(env, body, length) {
  mstat.api++;
  const res = await fetch(GIT_HOST + '/' + repoSlug(env) + '.git/git-receive-pack', {
    method: 'POST',
    headers: gitHeaders(env, { 'Content-Type': 'application/x-git-receive-pack-request', Accept: 'application/x-git-receive-pack-result', ...(length && typeof FixedLengthStream === 'undefined' ? { 'Content-Length': String(length) } : {}) }),
    body,
    duplex: 'half',
  });
  if (!res.ok) {
    try { await res.body.cancel(); } catch (_) {}
    if (res.status === 429 || res.status === 403) throw new HttpError(429, 'GitHub Smart HTTP 拒绝访问或限流（' + res.status + '）', { 'Retry-After': res.headers.get('retry-after') || '30' });
    throw new HttpError(502, 'GitHub Smart HTTP 返回 ' + res.status);
  }
  const report = gpParseReport(new Uint8Array(await res.arrayBuffer()));
  if (report.unpack !== 'ok' || report.ng.length) throw new HttpError(502, 'Smart HTTP 推送被拒绝：' + (report.ng.join('; ') || report.unpack || '无有效应答'));
  return report;
}
/** 读取请求开头的命令部分（必须恰好一条“新建临时引用”命令 + flush），返回拼接回去的流 */
async function checkedPushStream(request, ref) {
  const reader = request.body.getReader();
  let head = new Uint8Array(0);
  const fill = async (n) => {
    while (head.length < n) {
      const { value, done } = await reader.read();
      if (done) throw new HttpError(400, 'PACK 请求不完整');
      head = gpConcat([head, value]);
    }
  };
  await fill(4);
  const len = parseInt(new TextDecoder().decode(head.subarray(0, 4)), 16);
  if (!(len > 90 && len < 300)) throw new HttpError(400, 'PACK 命令无效');
  await fill(len + 8);
  const cmd = new TextDecoder().decode(head.subarray(4, len));
  const m = /^0{40} [0-9a-f]{40} ([^\0\n]+)\0 report-status\n$/.exec(cmd);
  if (!m || m[1] !== TMP_REF + ref || new TextDecoder().decode(head.subarray(len, len + 8)) !== '0000PACK')
    throw new HttpError(400, '只允许向临时引用推送');
  let total = head.length;
  return new ReadableStream({
    start(c) { c.enqueue(head); },
    async pull(c) {
      const { value, done } = await reader.read();
      if (done) { c.close(); return; }
      total += value.length;
      if (total > PACK_BODY_MAX) { c.error(new Error('PACK 过大')); return; }
      c.enqueue(value);
    },
    cancel(r) { return reader.cancel(r); },
  });
}
async function apiUploadPack(R) {
  const { request, env, ctx, url } = R;
  const ref = url.searchParams.get('ref') || '';
  if (!REF_NAME_RE.test(ref) || !request.body) throw new HttpError(400, '参数错误');
  const len = parseInt(request.headers.get('content-length') || '0', 10);
  if (len > PACK_BODY_MAX) throw new HttpError(413, '分片过大');
  let body = await checkedPushStream(request, ref);
  if (len > 0 && typeof FixedLengthStream !== 'undefined') {
    const fixed = new FixedLengthStream(len);
    ctx.waitUntil(body.pipeTo(fixed.writable).catch(() => {}));
    body = fixed.readable;
  }
  await receivePack(env, body, len);
  return json({ ok: true });
}
async function deleteTmpRefs(env, list) {
  if (!list.length) return;
  await receivePack(env, gpBuildDelete(list));
}
async function apiTransportCleanup(R) {
  const b = await body(R);
  const list = (Array.isArray(b.refs) ? b.refs : []).slice(0, 500)
    .filter((x) => x && REF_NAME_RE.test(x.ref) && /^[0-9a-f]{40}$/.test(x.sha))
    .map((x) => ({ ref: TMP_REF + x.ref, sha: x.sha }));
  await deleteTmpRefs(R.env, list);
  return json({ ok: true, count: list.length });
}
/** 定时任务：清理超过 24 小时的临时引用（中断的上传会留下） */
async function purgeTmpRefs(env) {
  try {
    const refs = await ghJson(env, 'GET', '/git/matching-refs/gitpan/tmp/');
    const old = (refs || []).filter((r) => Date.now() - Number(r.ref.slice(TMP_REF.length).split('-')[0]) > 86400000).slice(0, 200);
    await deleteTmpRefs(env, old.map((r) => ({ ref: r.ref, sha: r.object.sha })));
  } catch (e) { console.error('[gitpan] 清理临时引用失败：' + (e && e.message)); }
}
/** 在当前部署环境里真实验证完整推送流程：广告 → 推送 → REST 读回 → 删除引用 */
async function apiTransportProbe(R) {
  const { env } = R;
  const started = Date.now();
  const steps = [];
  try {
    await getBranch(env);
    await getHead(env); // 空仓库会在这里初始化
    mstat.api++;
    const adv = await fetch(GIT_HOST + '/' + repoSlug(env) + '.git/info/refs?service=git-receive-pack', { headers: gitHeaders(env) });
    const text = adv.ok ? await adv.text() : '';
    if (!adv.ok || text.indexOf('report-status') < 0) throw new Error('receive-pack 广告不可用（HTTP ' + adv.status + '）');
    steps.push('advertise');
    const ref = Date.now() + '-' + newId();
    const data = crypto.getRandomValues(new Uint8Array(4096));
    const push = await gpBuildPush(TMP_REF + ref, [data]);
    await receivePack(env, gpConcat(push.parts));
    steps.push('push');
    const back = await ghJson(env, 'GET', '/git/blobs/' + push.shas[0]);
    if (back.sha !== push.shas[0]) throw new Error('REST 读回的对象不一致');
    steps.push('read-back');
    await deleteTmpRefs(env, [{ ref: TMP_REF + ref, sha: push.commit }]);
    steps.push('delete-ref');
    return json({ ok: true, steps, ms: Date.now() - started });
  } catch (e) {
    return json({ ok: false, steps, error: String((e && e.message) || e), ms: Date.now() - started });
  }
}

/* ---------- 批量提交：多个文件 / 目录只产生一次 Git 提交 ---------- */
async function apiFinishBatch(R) {
  const b = await body(R);
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length || items.length > 2000) throw new HttpError(400, '参数错误');
  const list = items.map((it) => {
    const rel = Array.isArray(it.rel) ? it.rel.map(cleanName) : [];
    if (rel.length > 40) throw new HttpError(400, '目录层级过深');
    if (it.dir) return { dir: true, rel, parent: it.parent || ROOT };
    const name = cleanName(it.name);
    if (!validId(it.id) || !Number.isSafeInteger(it.size) || it.size < 0) throw new HttpError(400, '参数错误');
    if (!Array.isArray(it.shas) || it.shas.length !== Math.ceil(it.size / CHUNK) || !it.shas.every((s) => /^[0-9a-f]{40}$/.test(s)))
      throw new HttpError(400, '分片信息不完整');
    return { id: it.id, name, size: it.size, shas: it.shas, rel, parent: it.parent || ROOT, mode: conflictMode(it.conflict) };
  });
  const results = await mutate(R.env, '上传 ' + list.length + ' 个项目', async (tx) => {
    const ix = tx.index;
    const out = [];
    const made = new Set();
    for (const it of list) {
      assertDir(ix, it.parent);
      const dir = it.rel.length ? ensureDirs(ix, it.parent, it.rel).id : it.parent;
      if (it.dir) { out.push({ id: dir }); continue; }
      if (ix.items[it.id]) { out.push({ id: it.id, name: ix.items[it.id].n }); continue; }
      const hit = findChild(ix, dir, it.name);
      if (hit && it.mode === 'skip') { out.push({ name: hit.n, skipped: true }); continue; }
      if (hit && it.mode === 'replace' && hit.t === 'f' && !made.has(hit.id)) await replaceItem(R.env, tx, hit.id, it.id);
      const name = uniqueName(ix, dir, it.name, null, false);
      ix.items[it.id] = { id: it.id, p: dir, n: name, t: 'f', s: it.size, m: Date.now(), c: it.shas.length, k: CHUNK };
      made.add(it.id);
      it.shas.forEach((sha, i) => tx.tree.push({ path: chunkPath(it.id, i), mode: '100644', type: 'blob', sha }));
      out.push({ id: it.id, name, parent: dir });
    }
    return out;
  });
  return json({ items: results });
}
/** 递归列出若干项目下的所有文件（在线压缩用） */
async function apiTree(R) {
  const ids = uniqIds(String(R.url.searchParams.get('ids') || '').split(',').filter(Boolean));
  const { index } = await snapshot(R.env);
  const cm = childMap(index);
  const files = [], dirs = [], top = new Set();
  const walk = (e, prefix, name) => {
    const path = prefix + name;
    if (files.length + dirs.length >= 10000) throw new HttpError(413, '项目过多（超过 10000），请分批操作');
    if (e.t === 'f') { files.push({ id: e.id, path, size: e.s || 0, m: e.m }); return; }
    dirs.push(path);
    (cm.get(e.id) || []).forEach((c) => walk(c, path + '/', c.n));
  };
  for (const id of ids) {
    const e = getItem(index, id);
    let name = e.n;
    for (let i = 2; top.has(name.toLowerCase()); i++) name = e.n.replace(/(\.[^.]*)?$/, ' (' + i + ')$1');
    top.add(name.toLowerCase());
    walk(e, '', name);
  }
  return json({ files, dirs });
}
