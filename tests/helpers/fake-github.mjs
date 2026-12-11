// 假 GitHub（Git Data API 的最小子集）+ Worker 加载器：用真实的 worker.js 跑集成测试
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import crypto from 'node:crypto';

export const CH = 20 * 1024 * 1024;
export const byteAt = (g) => (g * 31 + (g >>> 8)) & 255; // 全局偏移 g 处的确定性字节
export function shardBytes(ci, len) { const u = new Uint8Array(len); for (let i = 0; i < len; i++) u[i] = byteAt(ci * CH + i); return u; }
const sha = (b) => crypto.createHash('sha1').update(b).digest('hex');

export class FakeGitHub {
  constructor() {
    this.blobs = new Map(); this.trees = new Map(); this.commits = new Map(); this.head = null;
    this.log = []; this.commitsMade = 0; this.fail = []; this.ignoreRange = false; this.externalFetch = [];
    this.files = new Map(); // path -> blob sha（当前 HEAD 的树，便于测试断言）
    this._mk(new Map(), null);
  }
  _putBlob(u8) { const s = sha(Buffer.from(u8)); this.blobs.set(s, u8); return s; }
  _mk(map, parent) {
    const tsha = sha(Buffer.from(JSON.stringify([...map.entries()].sort()) + Math.random()));
    this.trees.set(tsha, map);
    const csha = sha(Buffer.from(tsha + (parent || '') + Math.random()));
    this.commits.set(csha, { tree: tsha, parent }); this.head = csha; return csha;
  }
  cur() { return this.trees.get(this.commits.get(this.head).tree); }
  seedText(p, text) { return this.seedBytes(p, new TextEncoder().encode(text)); }
  seedBytes(p, u8) { const m = new Map(this.cur()); m.set(p, this._putBlob(u8)); this._mk(m, this.head); }
  text(p) { const s = this.cur().get(p); return s ? new TextDecoder().decode(this.blobs.get(s)) : null; }
  has(p) { return this.cur().has(p); }
  paths(prefix) { return [...this.cur().keys()].filter((k) => k.startsWith(prefix)); }
  count(re) { return this.log.filter((l) => re.test(l.url)).length; }
  upstreamShards() { return this.log.filter((l) => /\/contents\/\.gitpan\/blobs\//.test(l.url)); }
  resetLog() { this.log = []; }
  async fetch(input, init = {}) {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url), method = req.method;
    if (url.hostname !== 'api.github.com') { this.externalFetch.push(req.url); return new Response('external', { status: 599 }); }
    const p = url.pathname.replace(/^\/repos\/o\/r/, '') || '/';
    const rec = { url: url.pathname + url.search, method, range: req.headers.get('Range') || '', bytes: 0 };
    this.log.push(rec);
    for (const f of this.fail) if (f.times > 0 && f.re.test(rec.url)) { f.times--; return new Response(JSON.stringify({ message: 'injected' }), { status: f.status, headers: { 'Retry-After': '0' } }); }
    const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'Content-Type': 'application/json' } });
    if (url.pathname === '/repos/o/r') return J({ default_branch: 'main', permissions: { push: true } });
    if (p === '/git/ref/heads/main') return J({ object: { sha: this.head } });
    let m;
    if ((m = /^\/git\/commits\/([0-9a-f]+)$/.exec(p))) return J({ tree: { sha: this.commits.get(m[1]).tree } });
    if ((m = /^\/git\/trees\/(.+)$/.exec(p)) && method === 'GET') { // 把扁平的路径表按目录展开（fetchFileAt 的 404 回退会逐层查询）
      let ts = m[1], prefix = ''; const sm = /^sub:([0-9a-f]+):(.*)$/.exec(ts); if (sm) { ts = sm[1]; prefix = sm[2]; }
      const map = this.trees.get(ts); if (!map) return J({ message: 'Not Found' }, 404);
      const seen = new Map();
      for (const [k, v] of map) { if (!k.startsWith(prefix)) continue; const rest = k.slice(prefix.length), seg = rest.split('/')[0]; seen.set(seg, rest.includes('/') ? { path: seg, type: 'tree', sha: 'sub:' + ts + ':' + prefix + seg + '/' } : { path: seg, type: 'blob', sha: v }); }
      return J({ tree: [...seen.values()] });
    }
    if ((m = /^\/git\/blobs\/([0-9a-f]+)$/.exec(p)) && method === 'GET') { const b = this.blobs.get(m[1]); return b ? new Response(b, { status: 200 }) : J({ message: 'Not Found' }, 404); }
    if (p === '/git/blobs' && method === 'POST') { const b = await req.json(); return J({ sha: this._putBlob(new Uint8Array(Buffer.from(b.content, b.encoding === 'base64' ? 'base64' : 'utf8'))) }, 201); }
    if (p === '/git/trees' && method === 'POST') {
      const b = await req.json(), map = new Map(this.trees.get(b.base_tree));
      for (const e of b.tree) { if (e.sha === null) map.delete(e.path); else if (e.content != null) map.set(e.path, this._putBlob(new TextEncoder().encode(e.content))); else map.set(e.path, e.sha); }
      const ts = sha(Buffer.from(JSON.stringify([...map.entries()].sort()) + Math.random())); this.trees.set(ts, map); return J({ sha: ts }, 201);
    }
    if (p === '/git/commits' && method === 'POST') { const b = await req.json(); const cs = sha(Buffer.from(b.tree + Math.random())); this.commits.set(cs, { tree: b.tree, parent: b.parents[0] }); this.commitsMade++; return J({ sha: cs }, 201); }
    if (p === '/git/refs/heads/main' && method === 'PATCH') { const b = await req.json(); if (this.commits.get(b.sha).parent !== this.head) return J({ message: 'not ff' }, 422); this.head = b.sha; return J({ ok: 1 }); }
    if ((m = /^\/contents\/(.+)$/.exec(p))) {
      const file = decodeURIComponent(m[1]), ref = url.searchParams.get('ref');
      const commit = this.commits.get(ref) || this.commits.get(this.head), map = this.trees.get(commit.tree);
      let data;
      const sm = /^\.gitpan\/blobs\/([0-9a-f]{16})\/(\d{5})$/.exec(file);
      if (sm && this.shards && this.shards[sm[1]]) { const sh = this.shards[sm[1]], i = +sm[2]; if (i >= sh.n) return J({ message: 'Not Found' }, 404); data = shardBytes(i, Math.min(CH, sh.size - i * CH)); }
      else { const bs = map.get(file); if (!bs) return J({ message: 'Not Found' }, 404); data = this.blobs.get(bs); }
      const rg = req.headers.get('Range'), rm = rg && /^bytes=(\d+)-(\d+)$/.exec(rg);
      if (rm && !this.ignoreRange) { const a = +rm[1], b = Math.min(+rm[2], data.length - 1); rec.bytes = b - a + 1; return new Response(data.subarray(a, b + 1), { status: 206, headers: { 'Content-Range': 'bytes ' + a + '-' + b + '/' + data.length, 'Content-Length': String(b - a + 1) } }); }
      rec.bytes = data.length; return new Response(data, { status: 200, headers: { 'Content-Length': String(data.length) } });
    }
    return J({ message: 'unhandled ' + method + ' ' + p }, 404);
  }
}

let n = 0;
/** 加载一份全新的 worker.js 实例（模块级缓存互不影响）并安装假 GitHub */
export async function boot(opts = {}) {
  const gh = new FakeGitHub();
  globalThis.__fakeGh = gh;
  if (!globalThis.__realFetch) globalThis.__realFetch = globalThis.fetch;
  globalThis.fetch = (i, o) => { const u = String(i instanceof Request ? i.url : i); return /^https?:\/\/(api\.github\.com|raw\.githubusercontent\.com|[^/]*\.(example|local|test))/.test(u) || /^https:\/\//.test(u) ? globalThis.__fakeGh.fetch(i, o) : globalThis.__realFetch(i, o); };
  if (!globalThis.FixedLengthStream) globalThis.FixedLengthStream = class extends TransformStream { constructor(n) { super(); this.n = n; } };
  const file = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../worker.js');
  const mod = await import(pathToFileURL(file).href + '?i=' + (++n));
  const env = { PASSWORD: 'pw123456', TOKEN: 'ghp_test', NAME: 'o', REPO: 'r', GP_LOG: '0', ...(opts.env || {}) };
  const pend = [];
  const ctx = { waitUntil: (p) => { pend.push(Promise.resolve(p).catch(() => {})); }, passThroughOnException() {} };
  const call = (url, init = {}) => mod.default.fetch(new Request('https://gp.example' + url, init), env, ctx);
  const login = await call('/api/login', { method: 'POST', body: JSON.stringify({ password: env.PASSWORD }) });
  const cookie = (login.headers.get('Set-Cookie') || '').split(';')[0];
  const authed = (url, init = {}) => call(url, { ...init, headers: { ...(init.headers || {}), Cookie: cookie } });
  const drain = async () => { while (pend.length) await Promise.all(pend.splice(0)); };
  /** 登记一个多分片大文件（内容由 byteAt 确定性生成，不占用 fake repo 内存） */
  gh.shards = {};
  const addFile = (id, name, size, parent = 'root') => {
    gh.shards[id] = { size, n: Math.ceil(size / CH) };
    const ix = JSON.parse(gh.text('.gitpan/index.json') || '{"v":1,"items":{}}');
    ix.items[id] = { id, p: parent, n: name, t: 'f', s: size, m: Date.now(), c: Math.ceil(size / CH), k: CH };
    gh.seedText('.gitpan/index.json', JSON.stringify(ix));
  };
  return { gh, env, call, authed, drain, addFile, mod };
}
export async function bytesOf(res) { return new Uint8Array(await res.arrayBuffer()); }
export function expectBytes(u8, start) { for (let i = 0; i < u8.length; i += Math.max(1, Math.floor(u8.length / 997))) if (u8[i] !== byteAt(start + i)) return false; return u8.length === 0 || u8[u8.length - 1] === byteAt(start + u8.length - 1); }
