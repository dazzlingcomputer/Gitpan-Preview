import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, bytesOf, expectBytes, CH, byteAt } from './helpers/fake-github.mjs';

const MB = 1024 * 1024, ID = '0123456789abcdef', ID2 = 'fedcba9876543210';
const range = (a, b) => ({ headers: { Range: 'bytes=' + a + '-' + b } });
async function read(t, a, b, id = ID) { const r = await t.authed('/api/file?id=' + id, range(a, b)); return { r, u: await bytesOf(r) }; }

test('20MB 分片：开头 / 中间 / 末尾 / 跨边界 / 文件末尾不足 20MB', async () => {
  const cases = [[0, 1023], [10 * MB, 10 * MB + 600000], [CH - 4096, CH - 1], [CH - 100, CH + 100], [2 * CH - 50, 2 * CH + 50], [45 * MB + 100, 45 * MB + 122]];
  for (const [a, b] of cases) {
    const t = await boot(); t.addFile(ID, 'v.mp4', 45 * MB + 123); // 每个用例一个全新实例：缓存互不影响
    t.gh.resetLog();
    const { r, u } = await read(t, a, b);
    assert.equal(r.status, 206); assert.equal(r.headers.get('Content-Range'), 'bytes ' + a + '-' + b + '/' + (45 * MB + 123));
    assert.equal(u.length, b - a + 1); assert.ok(expectBytes(u, a), 'bytes ' + a + '-' + b);
    await t.drain();
    const up = t.gh.upstreamShards(), got = up.reduce((s, x) => s + x.bytes, 0);
    const crossing = Math.floor(a / CH) !== Math.floor(b / CH);
    assert.equal(up.length, crossing ? 2 : 1, '上游请求数 ' + a + '-' + b + '：' + up.map((x) => x.range));
    assert.ok(got <= (b - a + 1) + 2 * 256 * 1024, '没有为少量数据下载整个分片：' + got);
  }
});
test('同一个 Range 同时被 8 个请求读取 → 每个分片只有 1 次上游请求；再次读取全部命中缓存', async () => {
  const t = await boot(); t.addFile(ID, 'v.mp4', 45 * MB);
  t.gh.resetLog();
  const rs = await Promise.all(Array.from({ length: 8 }, () => read(t, CH - 300000, CH + 300000)));
  rs.forEach(({ u }) => assert.ok(expectBytes(u, CH - 300000)));
  await t.drain();
  assert.equal(t.gh.upstreamShards().length, 2, '8 个并发请求合并为 2 次（每分片 1 次）');
  t.gh.resetLog(); await read(t, CH - 300000, CH + 300000); await t.drain();
  assert.equal(t.gh.upstreamShards().length, 0, '第二次完全命中 L1');
});
test('Seek 到另一个分片 + 连续读取多个分片', async () => {
  const t = await boot(); t.addFile(ID, 'v.mp4', 100 * MB);
  for (let s = 0; s < 5; s++) { const a = s * CH + 777; const { u } = await read(t, a, a + 2 * MB - 1); assert.ok(expectBytes(u, a)); }
  await t.drain();
  t.gh.resetLog(); const a = 3 * CH + 5 * MB; const { u } = await read(t, a, a + MB - 1); assert.ok(expectBytes(u, a));
  assert.equal(t.gh.upstreamShards().length, 1);
});
test('上游 429 / 502 → 有限次重试后成功；持续失败 → 502/504 JSON 错误（不是半截流）', async () => {
  const t = await boot(); t.addFile(ID, 'v.mp4', 30 * MB);
  t.gh.fail.push({ re: /blobs\/0123456789abcdef\/00000/, status: 429, times: 1 });
  let { r, u } = await read(t, 0, 99999); assert.equal(r.status, 206); assert.ok(expectBytes(u, 0));
  t.gh.fail.push({ re: /blobs\/0123456789abcdef\/00001/, status: 502, times: 2 });
  ({ r, u } = await read(t, CH + 10, CH + 99999)); assert.equal(r.status, 206); assert.ok(expectBytes(u, CH + 10));
  t.gh.fail.push({ re: /blobs\/0123456789abcdef\/00000/, status: 502, times: 99 });
  r = await t.authed('/api/file?id=' + ID, range(5 * MB, 5 * MB + 1000)); assert.ok(r.status >= 500, '失败要返回错误状态：' + r.status);
  const j = await r.json().catch(() => null); assert.ok(j && j.rid, '带 requestId 的 JSON 错误');
});
test('上游忽略 Range（返回 200 整片）→ 仍然得到正确字节，且不会把 200 包装成错误数据', async () => {
  const t = await boot(); t.addFile(ID, 'v.mp4', 25 * MB); t.gh.ignoreRange = true;
  const { r, u } = await read(t, 3 * MB, 3 * MB + 5000);
  assert.equal(r.status, 206); assert.equal(u.length, 5001); assert.ok(expectBytes(u, 3 * MB));
});
test('HEAD / 非法 Range / 越界 Range', async () => {
  const t = await boot(); t.addFile(ID, 'v.mp4', 5 * MB);
  const h = await t.authed('/api/file?id=' + ID, { method: 'HEAD' });
  assert.equal(h.status, 200); assert.equal(h.headers.get('Content-Length'), String(5 * MB)); assert.equal(h.headers.get('Accept-Ranges'), 'bytes');
  const bad = await t.authed('/api/file?id=' + ID, range(9 * MB, 9 * MB + 5)); assert.equal(bad.status, 416);
  const nf = await t.authed('/api/file?id=' + ID2); assert.equal(nf.status, 404);
});

/* ------------------------------ 直链分享 ------------------------------ */
async function makeDirect(t, days = 7, id = ID) {
  const r = await t.authed('/api/share/direct', { method: 'POST', body: JSON.stringify({ id, days }) });
  assert.equal(r.status, 200); return r.json();
}
test('直链：无需登录下载 / Range / HEAD / 文件名编码 / 不可预测令牌', async () => {
  const t = await boot(); t.addFile(ID, '测试 视频 "a".mp4', 25 * MB);
  const d = await makeDirect(t); assert.match(d.path, /^\/d\/[0-9a-f]{16}\.[0-9a-f]{48}$/);
  const g = await t.call(d.path, range(CH - 10, CH + 10)); // 注意：不带 Cookie
  assert.equal(g.status, 206); const u = await bytesOf(g); assert.ok(expectBytes(u, CH - 10)); assert.equal(g.headers.get('Cache-Control'), 'no-store');
  const cd = g.headers.get('Content-Disposition'); assert.match(cd, /^attachment; filename="/); assert.match(cd, /filename\*=UTF-8''%E6%B5%8B%E8%AF%95/); assert.ok(!/["\\]a["\\]/.test(cd.split(';')[1]));
  const h = await t.call(d.path, { method: 'HEAD' }); assert.equal(h.status, 200); assert.equal(h.headers.get('Content-Length'), String(25 * MB));
  const g2 = await t.call(d.path + '/whatever.mp4', range(0, 9)); assert.equal(g2.status, 206);
  const d2 = await makeDirect(t); assert.notEqual(d2.path, d.path);
  assert.ok(!JSON.stringify(g.headers) .includes('ghp_test'));
});
test('直链：错误令牌 / 过期 / 撤销 / 重新生成 / 删除源文件 / 不能当普通分享访问', async () => {
  const t = await boot(); t.addFile(ID, 'a.bin', 3 * MB); t.addFile(ID2, 'b.bin', 3 * MB);
  const d = await makeDirect(t);
  const wrong = d.path.slice(0, -1) + (d.path.endsWith('0') ? '1' : '0');
  assert.equal((await t.call(wrong)).status, 404);
  assert.equal((await t.call('/d/' + d.id + '.' + '0'.repeat(48))).status, 404);
  assert.equal((await t.call('/d/../api/list')).status === 200, false);
  // 当普通分享打开 → 404
  assert.equal((await t.call('/api/s/info?s=' + d.id)).status, 404);
  // 重新生成：旧链接立即失效
  const rg = await (await t.authed('/api/share/update', { method: 'POST', body: JSON.stringify({ id: d.id, regen: true }) })).json();
  assert.notEqual(rg.path, d.path); assert.equal((await t.call(d.path)).status, 404); assert.equal((await t.call(rg.path)).status, 200);
  // 过期
  const sh = JSON.parse(t.gh.text('.gitpan/shares.json')); sh.items[d.id].exp = Date.now() - 1000; t.gh.seedText('.gitpan/shares.json', JSON.stringify(sh));
  await new Promise((r) => setTimeout(r, 4300)); // Worker 的 HEAD 短缓存 4 秒：绕过 API 直接改仓库文件的修改需要等缓存过期（通过 API 的撤销 / 重新生成是即时的，见上）
  assert.equal((await t.call(rg.path)).status, 410);
  // 重新设置有效期后恢复
  const up = await t.authed('/api/share/update', { method: 'POST', body: JSON.stringify({ id: d.id, days: 1 }) }); assert.equal(up.status, 200);
  assert.equal((await t.call(rg.path)).status, 200);
  // “我的分享”里类型清晰
  const lst = await (await t.authed('/api/share/list')).json(); assert.equal(lst.items[0].type, 'direct'); assert.equal(lst.items[0].path, rg.path);
  // 删除源文件 → 直链失效 + 分享记录同步清理
  const del = await t.authed('/api/delete', { method: 'POST', body: JSON.stringify({ ids: [ID] }) }); assert.equal(del.status, 200);
  assert.equal((await t.call(rg.path)).status, 404);
  assert.equal((await (await t.authed('/api/share/list')).json()).items.length, 0);
  // 删除分享
  const d3 = await makeDirect(t, 7, ID2); assert.equal((await t.call(d3.path)).status, 200);
  await t.authed('/api/share/delete', { method: 'POST', body: JSON.stringify({ ids: [d3.id] }) }); assert.equal((await t.call(d3.path)).status, 404);
});
test('直链只支持单个文件；普通分享（旧格式记录）保持兼容', async () => {
  const t = await boot(); t.addFile(ID, 'a.bin', 1 * MB);
  const mk = await t.authed('/api/mkdir', { method: 'POST', body: JSON.stringify({ parent: 'root', name: 'dir' }) });
  const ix = JSON.parse(t.gh.text('.gitpan/index.json')); const dirId = Object.values(ix.items).find((x) => x.t === 'd').id;
  assert.equal((await t.authed('/api/share/direct', { method: 'POST', body: JSON.stringify({ id: dirId, days: 1 }) })).status, 400);
  assert.equal((await t.authed('/api/share/direct', { method: 'POST', body: JSON.stringify({ id: ID, days: 5 }) })).status, 400);
  // 0.1.5 格式的分享记录（没有 type 字段）
  t.gh.seedText('.gitpan/shares.json', JSON.stringify({ v: 1, items: { aaaaaaaaaaaaaaaa: { id: 'aaaaaaaaaaaaaaaa', title: '旧分享', items: [ID], code: '', created: Date.now(), exp: 0 } } }));
  const info = await t.call('/api/s/info?s=aaaaaaaaaaaaaaaa'); assert.equal(info.status, 200);
  const lst = await (await t.authed('/api/share/list')).json(); assert.equal(lst.items[0].type, 'normal');
  assert.equal((await t.call('/api/s/file?s=aaaaaaaaaaaaaaaa&id=' + ID, range(0, 9))).status, 206);
});

/* ------------------------------ 云端缩略图 ------------------------------ */
const b64 = (n, seed) => Buffer.from(new Uint8Array(n).map((_, i) => (i * 7 + seed) & 255)).toString('base64');
test('云端缩略图：批量上传只产生 1 次提交；读取 / 清单 / 不进入文件列表 / 文件删除时清理', async () => {
  const t = await boot(); t.addFile(ID, 'p.jpg', 1 * MB); t.addFile(ID2, 'q.jpg', 2 * MB);
  const before = t.gh.commitsMade;
  const items = [[ID, 1 * MB, 32], [ID, 1 * MB, 128], [ID, 1 * MB, 256], [ID2, 2 * MB, 128]].map(([id, s, px], i) => ({ id, s, v: 2, px, e: 'webp', d: b64(300 + i, i) }));
  items.push({ id: ID2, s: 999, v: 2, px: 128, e: 'webp', d: b64(300, 9) }); // 大小不符（文件已被替换）：跳过
  const r = await (await t.authed('/api/thumbs/batch', { method: 'PUT', body: JSON.stringify({ items }) })).json();
  assert.deepEqual(r, { saved: 4, skipped: 1 }); assert.equal(t.gh.commitsMade - before, 1, '一次批量 = 一次提交');
  const man = await (await t.authed('/api/thumbs/manifest')).json();
  assert.deepEqual(man.items[ID].l.sort((a, b) => a - b), [32, 128, 256]); assert.equal(man.stats.count, 4); assert.ok(man.stats.bytes > 1000);
  const th = await t.authed('/api/thumb?id=' + ID + '&px=128'); assert.equal(th.status, 200); assert.equal(th.headers.get('Content-Type'), 'image/webp');
  assert.equal(Buffer.from(await th.arrayBuffer()).toString('base64'), b64(301, 1));
  assert.equal((await t.authed('/api/thumb?id=' + ID2 + '&px=256')).status, 404);
  assert.equal((await t.call('/api/thumb?id=' + ID + '&px=128')).status, 401, '未登录不能读取');
  const list = await (await t.authed('/api/list?dir=root')).json(); assert.equal(list.items.length, 2, '缩略图不出现在文件列表');
  assert.ok(t.gh.paths('.gitpan/thumbs/').length === 4);
  await t.authed('/api/delete', { method: 'POST', body: JSON.stringify({ ids: [ID] }) });
  assert.equal(t.gh.paths('.gitpan/thumbs/' + ID).length, 0, '删除文件时同步清理缩略图');
  const m2 = await (await t.authed('/api/thumbs/manifest')).json(); assert.ok(!m2.items[ID] && m2.items[ID2]);
  const c = await (await t.authed('/api/thumbs/delete', { method: 'POST', body: JSON.stringify({ all: true }) })).json(); assert.equal(c.removed, 1);
  assert.equal(t.gh.paths('.gitpan/thumbs/').length, 0);
  // 非法输入
  const bad = await (await t.authed('/api/thumbs/batch', { method: 'PUT', body: JSON.stringify({ items: [{ id: '../x', s: 1, v: 2, px: 128, e: 'webp', d: 'AAAA' }, { id: ID2, s: 2 * MB, v: 2, px: 64, e: 'webp', d: b64(100, 1) }] }) })).json();
  assert.equal(bad.saved, 0);
});
test('云端缩略图：算法版本升级后旧条目被识别为过期并可清理', async () => {
  const t = await boot(); t.addFile(ID, 'p.jpg', 1 * MB);
  await t.authed('/api/thumbs/batch', { method: 'PUT', body: JSON.stringify({ items: [{ id: ID, s: MB, v: 1, px: 128, e: 'webp', d: b64(200, 1) }] }) });
  const r = await (await t.authed('/api/thumbs/delete', { method: 'POST', body: JSON.stringify({ stale: true }) })).json(); assert.equal(r.removed, 1);
});

/* ------------------------------ 配置 / 迁移 / 图标 ------------------------------ */
test('旧配置迁移：缺少新字段使用默认值，可重复执行；thumbMode 校验；恢复默认', async () => {
  const t = await boot(); t.gh.seedText('.gitpan/config.json', JSON.stringify({ title: 'Old', thumbs: true, split: 5 })); // 0.1.1 之前的配置：没有 name / thumbMode
  const c1 = await (await t.authed('/api/config')).json();
  assert.equal(c1.thumbMode, 'both'); assert.equal(c1.name, 'Old'); assert.equal(c1.split, 5);
  assert.equal((await t.authed('/api/config', { method: 'PUT', body: JSON.stringify({ thumbMode: 'nope' }) })).status, 400);
  const c2 = await (await t.authed('/api/config', { method: 'PUT', body: JSON.stringify({ thumbMode: 'local' }) })).json(); assert.equal(c2.thumbMode, 'local');
  const c3 = await (await t.authed('/api/config', { method: 'PUT', body: JSON.stringify({ thumbMode: 'local' }) })).json(); assert.equal(c3.thumbMode, 'local'); // 幂等
  const c4 = await (await t.authed('/api/config', { method: 'PUT', body: JSON.stringify({ reset: 'site' }) })).json();
  assert.equal(c4.thumbMode, 'both'); assert.equal(c4.split, 3); assert.equal(c4.thumbs, true); assert.equal(c4.title, 'Old', '恢复默认不改标题');
  const pub = await (await t.call('/api/public')).json(); assert.equal(pub.thumbMode, 'both');
});
test('图标 URL 代理：拒绝 http / IP / 内网 / 凭据 / 非图片，且不会发出外部请求', async () => {
  const t = await boot();
  const bad = ['http://example.com/a.png', 'https://127.0.0.1/a.png', 'https://localhost/a.png', 'https://[::1]/a.png', 'https://10.0.0.5/a.png', 'https://u:p@example.com/a.png', 'https://printer.local/a.png', 'https://intranet/a.png', 'javascript:alert(1)', 'https://example.com:8443/a.png', 'not a url', 'https://0x7f000001/a.png'];
  for (const u of bad) { const r = await t.authed('/api/logo/fetch', { method: 'POST', body: JSON.stringify({ url: u }) }); assert.equal(r.status, 400, u); }
  assert.equal(t.gh.externalFetch.length, 0);
  assert.equal((await t.call('/api/logo/fetch', { method: 'POST', body: JSON.stringify({ url: 'https://example.com/a.png' }) })).status, 401);
});
test('页面 / Service Worker / 播放器 / 二维码资源可访问，页面脚本语法正确', async () => {
  const t = await boot(); const vm = await import('node:vm');
  const page = await (await t.call('/')).text();
  const scripts = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]); assert.ok(scripts.length >= 1);
  scripts.forEach((s) => new vm.Script(s, { filename: 'page-inline.js' }));
  for (const p of ['/gp-sw.js', '/gp-player.js', '/gp-player-legacy.js', '/gp-qr.js', '/gp-audio-worklet.js']) { const r = await t.call(p); assert.equal(r.status, 200, p); new vm.Script(await r.text(), { filename: p }); }
  assert.match(page, /0\.1\.6\(b1\)/);
});
