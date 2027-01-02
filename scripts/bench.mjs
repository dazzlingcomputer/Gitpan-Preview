#!/usr/bin/env node
/* 上传通道对照测试（REST vs Git Smart HTTP）
 *   本地模拟器：node scripts/bench.mjs --sizes 100,1024 --small 500
 *   真实部署：  node scripts/bench.mjs --url https://xxx.workers.dev --password *** --sizes 100,1024,5120 --small 500
 * 对真实部署运行会向存储仓库写入数据（测试文件放在 bench-* 文件夹，结束后永久删除；git 历史中的对象不会立即回收）。 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1]; };
const root = path.resolve(import.meta.dirname, '..');
const P = new Function(fs.readFileSync(path.join(root, 'src/shared/pack.js'), 'utf8') + ';return {gpBuildPush, b64Bytes};')();
const CHUNK = 20 * 1048576, MB = 1048576;
const sizes = arg('sizes', '100').split(',').map(Number);
const smallN = +arg('small', '500'), SMALL = 16 * 1024, conc = +arg('concurrency', '3');
let base = arg('url'), password = arg('password'), host = null, local = !base;
if (local) {
  password = 'pw-测试';
  host = spawn(process.execPath, [path.join(root, 'test/host.mjs')], { env: { ...process.env, PORT: '8799' }, stdio: 'ignore' });
  base = 'http://127.0.0.1:8799';
  for (let i = 0; ; i++) { try { await fetch(base + '/__bench'); break; } catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 100)); } }
}
const login = await fetch(base + '/api/login', { method: 'POST', body: JSON.stringify({ password }) });
if (!login.ok) throw new Error('登录失败 ' + login.status);
const cookie = login.headers.get('set-cookie').split(';')[0];
let requests = 0, failures = 0, recover = [];
async function api(p, method, body) {
  requests++;
  const r = await fetch(base + '/api/' + p, { method, headers: { Cookie: cookie }, body });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'HTTP ' + r.status);
  return d;
}
async function retry(fn) {
  let failedAt = 0;
  for (let a = 0; ; a++) {
    try { const r = await fn(); if (failedAt) recover.push(Date.now() - failedAt); return r; }
    catch (e) { failures++; failedAt ||= Date.now(); if (a >= 6) throw e; await new Promise((r) => setTimeout(r, Math.min(20000, 1200 * 2 ** a))); }
  }
}
const ref = () => Date.now() + '-' + crypto.randomBytes(8).toString('hex');
const refs = [];
async function smartPush(blobs) {
  return retry(async () => {
    const name = ref(), push = await P.gpBuildPush('refs/gitpan/tmp/' + name, blobs);
    await api('upload/pack?ref=' + name, 'PUT', Buffer.concat(push.parts));
    refs.push({ ref: name, sha: push.commit });
    return push.shas;
  });
}
const restBlob = (data) => retry(async () => (await api('upload/blob', 'PUT', P.b64Bytes(data))).sha);
async function pool(n, count, fn) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < count) await fn(i++); })); }
const newId = () => crypto.randomBytes(8).toString('hex');
async function measure(label, bytes, fn) {
  const metric = async () => (local ? (await fetch(base + '/__bench?reset=1')).json() : null);
  requests = 0; failures = 0; recover = [];
  const s0 = await metric(), c0 = process.cpuUsage(), t0 = performance.now();
  let peak = 0;
  const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 50);
  let error = '';
  try { await fn(); } catch (e) { error = e.message; }
  clearInterval(timer);
  const sec = (performance.now() - t0) / 1000, c = process.cpuUsage(c0), s1 = await metric();
  if (refs.length) await api('transport/cleanup', 'POST', JSON.stringify({ refs: refs.splice(0) })).then(() => requests--).catch(() => {});
  const row = { label, seconds: +sec.toFixed(2), MBps: +(bytes / MB / sec).toFixed(2), requests, githubRequests: s1 ? s1.github - s0.github : null,
    clientCpuS: +((c.user + c.system) / 1e6).toFixed(2), clientPeakMB: Math.round(peak / MB), hostCpuS: s1 ? +((s1.cpu - s0.cpu) / 1000).toFixed(2) : null, hostPeakMB: s1 ? Math.round(s1.peak / MB) : null,
    failedAttempts: failures, failRate: +(failures / Math.max(1, requests)).toFixed(3), meanRecoveryMs: recover.length ? Math.round(recover.reduce((a, b) => a + b, 0) / recover.length) : 0, error };
  console.log(JSON.stringify(row));
  return row;
}
const dir = (await api('mkdir', 'POST', JSON.stringify({ name: 'bench-' + Date.now() }))).id;
async function large(channel, mb, tag = '') {
  const size = mb * MB, n = Math.ceil(size / CHUNK), shas = new Array(n), seed = crypto.randomBytes(CHUNK);
  return measure(channel + ' 单文件 ' + mb + 'MB' + tag, size, async () => {
    await pool(conc, n, async (i) => {
      const data = Buffer.from(seed.subarray(0, Math.min(CHUNK, size - i * CHUNK)));
      data.writeUInt32LE(i, 0); data.write(channel + mb + tag, 4); // 每个分片内容唯一且不可压缩
      shas[i] = channel === 'rest' ? await restBlob(data) : (await smartPush([data]))[0];
    });
    await api('upload/finish', 'POST', JSON.stringify({ id: newId(), parent: dir, name: channel + mb + tag + '.bin', size, shas }));
  });
}
async function small(channel) {
  const files = Array.from({ length: smallN }, () => crypto.randomBytes(SMALL)), shas = new Array(smallN);
  return measure(channel + ' ' + smallN + ' 个 16KB 小文件', smallN * SMALL, async () => {
    if (channel === 'rest') await pool(6, smallN, async (i) => { shas[i] = await restBlob(files[i]); });
    else for (let i = 0; i < smallN; i += 100) (await smartPush(files.slice(i, i + 100))).forEach((s, k) => { shas[i + k] = s; });
    for (let i = 0; i < smallN; i += 200) await api('upload/finish-batch', 'POST', JSON.stringify({ items: files.slice(i, i + 200).map((f, k) => ({ id: newId(), parent: dir, name: channel + (i + k), size: f.length, shas: [shas[i + k]] })) }));
  });
}
try {
  for (const mb of sizes) for (const ch of ['rest', 'smart']) await large(ch, mb);
  if (smallN) for (const ch of ['rest', 'smart']) await small(ch);
  if (local && process.argv.includes('--faults')) {
    for (const ch of ['rest', 'smart']) { await fetch(base + '/__bench?fail=4'); await large(ch, 200, '-faults'); }
    await fetch(base + '/__bench?fail=0');
  }
} finally {
  await api('delete', 'POST', JSON.stringify({ ids: [dir], permanent: true })).catch(() => {});
  if (host) host.kill();
}
