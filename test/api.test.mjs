/* 后端集成测试：REST / Smart HTTP 上传、批量提交、WebDAV。运行：node --test test/api.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { startHost, loginCookie, ENV } from './host.mjs';

const root = path.resolve(import.meta.dirname, '..');
const pack = new Function(fs.readFileSync(path.join(root, 'src/shared/pack.js'), 'utf8') + ';return {gpBuildPush, gpObjectId, b64Bytes, gpZlibStored};')();
const h = await startHost();
const cookie = await loginCookie(h.base);
test.after(() => h.close());
const api = async (p, { method = 'GET', json, body } = {}) => {
  const r = await fetch(h.base + '/api/' + p, { method: json && method === 'GET' ? 'POST' : method, headers: { Cookie: cookie, ...(json ? { 'Content-Type': 'application/json' } : {}) }, body: json ? JSON.stringify(json) : body });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const id = () => crypto.randomBytes(8).toString('hex');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const download = async (fid) => Buffer.from(await (await fetch(h.base + '/api/file?dl=1&id=' + fid, { headers: { Cookie: cookie } })).arrayBuffer());
const list = async (dir = 'root') => (await api('list?dir=' + dir)).data.items;
const restBlob = async (data) => (await api('upload/blob', { method: 'PUT', body: data.toString('base64') })).data.sha;
const refName = () => Date.now() + '-' + id();

test('版本号与静态组件', async () => {
  assert.equal((await api('public')).data.version, '2.1.0(pre_release_1)');
  const page = await (await fetch(h.base + '/')).text();
  assert.match(page, /class="gp-ver"[^>]*>2\.1\.0\(pre_release_1\)</);
  assert.ok(!page.includes(ENV.TOKEN));
  for (const p of ['/gp-upload-worker.js', '/gp-archive-worker.js', '/gp-7z.js', '/gp-fflate.js']) assert.equal((await fetch(h.base + p)).status, 200, p);
  const wasm = Buffer.from(await (await fetch(h.base + '/gp-7z.wasm')).arrayBuffer());
  assert.equal(sha(wasm), sha(fs.readFileSync(path.join(root, 'node_modules/7z-wasm/7zz.wasm'))));
});

test('REST 通道上传并下载一致（旧接口 upload/finish）', async () => {
  const data = crypto.randomBytes(300000), fid = id();
  const r = await api('upload/finish', { json: { id: fid, name: 'rest.bin', size: data.length, shas: [await restBlob(data)] } });
  assert.equal(r.status, 200);
  assert.equal(sha(await download(fid)), sha(data));
});

test('Smart HTTP：真实 git receive-pack 接受 PACK，SHA 与 REST 一致，临时引用可清理', async () => {
  assert.equal((await api('transport/probe', { method: 'POST' })).data.ok, true);
  const a = crypto.randomBytes(2 * 1048576), b = Buffer.from('可压缩文本 '.repeat(20000)), ref = refName();
  const push = await pack.gpBuildPush('refs/gitpan/tmp/' + ref, [a, b, a]);
  assert.equal(push.shas[0], push.shas[2], '相同内容去重');
  assert.equal(push.shas[0], await restBlob(a));
  const body = Buffer.concat(push.parts);
  assert.ok(body.length < a.length + b.length, '文本部分经过 zlib 压缩');
  assert.equal((await api('upload/pack?ref=' + ref, { method: 'PUT', body })).status, 200);
  const items = [a, b].map((d, i) => ({ id: id(), name: 'smart' + i, size: d.length, shas: [push.shas[i]] }));
  assert.equal((await api('upload/finish-batch', { json: { items } })).status, 200);
  assert.equal(sha(await download(items[0].id)), sha(a));
  assert.equal(sha(await download(items[1].id)), sha(b));
  assert.equal((await api('transport/cleanup', { json: { refs: [{ ref, sha: push.commit }] } })).status, 200);
  assert.equal(await h.github.git(['for-each-ref', 'refs/gitpan']), '');
  await h.github.git(['fsck', '--no-dangling']);
});

test('Smart HTTP：拒绝向分支推送与非法引用', async () => {
  const head = await h.github.git(['rev-parse', 'main']);
  const push = await pack.gpBuildPush('refs/heads/main', [Buffer.from('x')]);
  assert.equal((await api('upload/pack?ref=' + refName(), { method: 'PUT', body: Buffer.concat(push.parts) })).status, 400);
  assert.equal(await h.github.git(['rev-parse', 'main']), head);
  const noAuth = await fetch(h.base + '/api/upload/pack?ref=' + refName(), { method: 'PUT', body: 'x' });
  assert.equal(noAuth.status, 401);
});

test('批量提交只产生一次 Git 提交，并创建子目录', async () => {
  const before = +(await h.github.git(['rev-list', '--count', 'main']));
  const items = [];
  for (let i = 0; i < 20; i++) items.push({ id: id(), name: 'f' + i, rel: ['批量', '子'], size: 3, shas: [await restBlob(Buffer.from('abc'))] });
  assert.equal((await api('upload/finish-batch', { json: { items } })).status, 200);
  assert.equal(+(await h.github.git(['rev-list', '--count', 'main'])), before + 1);
});

/* ---------- WebDAV ---------- */
const basic = 'Basic ' + Buffer.from('任意用户:' + ENV.PASSWORD).toString('base64');
const dav = (method, p, { headers = {}, body } = {}) => fetch(h.base + '/dav' + p.split('/').map(encodeURIComponent).join('/'), { method, headers: { Authorization: basic, ...headers }, body });
const dest = (p) => h.base + '/dav' + p.split('/').map(encodeURIComponent).join('/');

test('WebDAV：认证与 OPTIONS', async () => {
  assert.equal((await fetch(h.base + '/dav/', { method: 'PROPFIND' })).status, 401);
  assert.equal((await fetch(h.base + '/dav/', { method: 'PROPFIND', headers: { Authorization: 'Basic ' + btoa('a:bad') } })).status, 401);
  const o = await fetch(h.base + '/dav/', { method: 'OPTIONS' });
  assert.equal(o.headers.get('dav'), '1, 2');
  assert.equal((await fetch(h.base + '/', { method: 'OPTIONS' })).status, 200);
});

test('WebDAV：中文 / 特殊字符读写、ETag、Range、条件请求', async () => {
  assert.equal((await dav('MKCOL', '/文档 & 资料')).status, 201);
  assert.equal((await dav('MKCOL', '/文档 & 资料')).status, 405);
  assert.equal((await dav('MKCOL', '/no/such/dir')).status, 409);
  const name = '/文档 & 资料/报告 #1 (终版) 100%+.txt';
  const put = await dav('PUT', name, { body: '你好，WebDAV' });
  assert.equal(put.status, 201);
  const etag = put.headers.get('etag');
  const get = await dav('GET', name);
  assert.equal(await get.text(), '你好，WebDAV');
  assert.equal(get.headers.get('etag'), etag);
  assert.ok(Date.parse(get.headers.get('last-modified')));
  assert.equal(get.headers.get('content-length'), String(Buffer.byteLength('你好，WebDAV')));
  const rg = await dav('GET', name, { headers: { Range: 'bytes=0-5' } });
  assert.equal(rg.status, 206);
  assert.equal(await rg.text(), '你好');
  assert.equal((await dav('GET', name, { headers: { 'If-None-Match': etag } })).status, 304);
  assert.equal((await dav('PUT', name, { body: 'x', headers: { 'If-None-Match': '*' } })).status, 412);
  const over = await dav('PUT', name, { body: 'v2', headers: { 'If-Match': etag } });
  assert.equal(over.status, 204);
  assert.equal((await dav('PUT', name, { body: 'v3', headers: { 'If-Match': etag } })).status, 412, '旧 ETag 不能覆盖');
  const xml = await (await dav('PROPFIND', '/文档 & 资料', { headers: { Depth: '1' } })).text();
  assert.match(xml, /<D:collection\/>/);
  assert.match(xml, /报告 #1 \(终版\) 100%\+\.txt<\/D:displayname>/);
  assert.match(xml, /<D:getcontentlength>2</);
});

test('WebDAV ↔ 网页端共享同一份数据', async () => {
  const dir = (await list()).find((x) => x.n === '文档 & 资料');
  const file = (await list(dir.id)).find((x) => x.n.startsWith('报告'));
  assert.equal((await download(file.id)).toString(), 'v2');
  await api('rename', { json: { id: file.id, name: '网页改名.txt' } });
  assert.equal(await (await dav('GET', '/文档 & 资料/网页改名.txt')).text(), 'v2');
  await api('mkdir', { json: { parent: dir.id, name: '网页新建' } });
  assert.equal((await dav('PROPFIND', '/文档 & 资料/网页新建', { headers: { Depth: '0' } })).status, 207);
});

test('WebDAV：COPY / MOVE / DELETE 与覆盖语义', async () => {
  assert.equal((await dav('COPY', '/文档 & 资料', { headers: { Destination: dest('/副本') } })).status, 201);
  assert.equal(await (await dav('GET', '/副本/网页改名.txt')).text(), 'v2');
  assert.equal((await dav('COPY', '/副本', { headers: { Destination: dest('/副本/里面') } })).status, 409);
  await dav('PUT', '/a.txt', { body: 'AAA' });
  await dav('PUT', '/b.txt', { body: 'BBB' });
  assert.equal((await dav('MOVE', '/a.txt', { headers: { Destination: dest('/b.txt'), Overwrite: 'F' } })).status, 412);
  assert.equal((await dav('MOVE', '/a.txt', { headers: { Destination: dest('/b.txt') } })).status, 204);
  assert.equal(await (await dav('GET', '/b.txt')).text(), 'AAA');
  assert.equal((await dav('GET', '/a.txt')).status, 404);
  assert.equal((await dav('MOVE', '/b.txt', { headers: { Destination: dest('/B.TXT') } })).status, 201, '仅大小写改名');
  assert.equal((await dav('MOVE', '/副本', { headers: { Destination: dest('/改名后') } })).status, 201);
  assert.equal((await dav('DELETE', '/改名后')).status, 204);
  assert.equal((await dav('PROPFIND', '/改名后', { headers: { Depth: '0' } })).status, 404);
  assert.ok((await api('trash/list')).data.items.some((x) => x.n === '改名后'), '删除进入回收站');
});

test('WebDAV：大于 20MB 的单请求 PUT 按分片存储；LOCK / PROPPATCH', async () => {
  const data = crypto.randomBytes(21 * 1048576);
  assert.equal((await dav('PUT', '/big.bin', { body: data })).status, 201);
  assert.equal(sha(Buffer.from(await (await dav('GET', '/big.bin')).arrayBuffer())), sha(data));
  const lock = await dav('LOCK', '/big.bin', { body: '<D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockinfo>' });
  const token = lock.headers.get('lock-token');
  assert.match(token, /opaquelocktoken/);
  assert.equal((await dav('DELETE', '/big.bin')).status, 423);
  const pp = await dav('PROPPATCH', '/big.bin', { body: '<D:propertyupdate xmlns:D="DAV:" xmlns:Z="urn:schemas-microsoft-com:"><D:set><D:prop><Z:Win32LastModifiedTime>x</Z:Win32LastModifiedTime></D:prop></D:set></D:propertyupdate>' });
  assert.equal(pp.status, 207);
  assert.match(await pp.text(), /Win32LastModifiedTime/);
  assert.equal((await dav('UNLOCK', '/big.bin', { headers: { 'Lock-Token': token } })).status, 204);
  assert.equal((await dav('DELETE', '/big.bin')).status, 204);
});

test('在线压缩用目录树接口', async () => {
  const dir = (await list()).find((x) => x.n === '批量');
  const r = await api('tree?ids=' + dir.id);
  assert.equal(r.data.files.length, 20);
  assert.ok(r.data.dirs.includes('批量/子'));
});
