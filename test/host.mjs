/* 在 Node 里原样运行构建好的 worker.js（GitHub 由本地模拟器代替） */
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createGitHub } from './github-emulator.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ENV = { PASSWORD: 'pw-测试', NAME: 'o', REPO: 'r', TOKEN: 'secret-token-never-exposed', GP_LOG: '0' };

/** WORKERD=1：用 Cloudflare 的 workerd 运行时（Miniflare）运行 worker.js，出站请求交给模拟器 */
async function startWorkerd(listen) {
  const { Miniflare, Response: MfResponse, convertV4MiniflareOptions } = await import('miniflare');
  const github = createGitHub();
  await github.init();
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true,
    scriptPath: path.join(root, 'worker.js'),
    compatibilityDate: '2025-01-01',
    bindings: ENV,
    port: listen,
    outboundService: async (request) => {
      const body = ['GET', 'HEAD'].includes(request.method) ? undefined : Buffer.from(await request.arrayBuffer());
      const res = await github.fetch(request.url, { method: request.method, headers: [...request.headers], body });
      return new MfResponse(res.body ? Buffer.from(await res.arrayBuffer()) : null, { status: res.status, headers: [...res.headers] });
    },
  }));
  const base = String(await mf.ready).replace(/\/$/, '');
  return { base, github, close: () => { mf.dispose(); fs.rmSync(github.gitDir, { recursive: true, force: true }); } };
}
export async function startHost({ port = 0 } = {}) {
  if (process.env.WORKERD) return startWorkerd(port);
  const github = createGitHub();
  await github.init();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const u = String(input instanceof Request ? input.url : input);
    return /^https:\/\/(api\.github\.com|raw\.githubusercontent\.com|github\.com)\//.test(u) ? github.fetch(input, init) : realFetch(input, init);
  };
  globalThis.FixedLengthStream ||= class extends TransformStream { constructor() { super(); } };
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-w-')), 'worker.mjs');
  fs.copyFileSync(path.join(root, 'worker.js'), tmp);
  const worker = (await import(pathToFileURL(tmp).href)).default;
  let peak = 0;
  setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 50).unref();
  const server = http.createServer(async (req, res) => {
    try {
      // 仅测试用：读取 / 重置宿主进程指标、注入 GitHub 端失败
      if (req.url.startsWith('/__bench')) {
        const q = new URL(req.url, 'http://x').searchParams;
        const cpu = process.cpuUsage();
        const out = { cpu: (cpu.user + cpu.system) / 1000, peak, github: github.stats.requests };
        if (q.has('reset')) peak = process.memoryUsage().rss;
        if (q.has('fail')) {
          const every = +q.get('fail');
          let n = 0;
          github.stats.fail = every ? (m, u) => ((m === 'POST' && /git\/blobs$|git-receive-pack$/.test(u.pathname)) && ++n % every === 0 ? 500 : 0) : null;
        }
        res.end(JSON.stringify(out));
        return;
      }
      const url = 'http://' + req.headers.host + req.url;
      const hasBody = req.headers['content-length'] > 0 || req.headers['transfer-encoding'];
      const chunks = [];
      if (hasBody) for await (const c of req) chunks.push(c);
      const body = hasBody && !['GET', 'HEAD'].includes(req.method) ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (k !== 'connection') headers.set(k, Array.isArray(v) ? v.join(',') : v);
      const request = new Request(url, { method: req.method, headers, body });
      const pending = [];
      const out = await worker.fetch(request, ENV, { waitUntil: (p) => pending.push(p.catch(() => {})) });
      const h = {};
      out.headers.forEach((v, k) => { h[k] = v; });
      res.writeHead(out.status, h);
      if (out.body && req.method !== 'HEAD') for await (const c of out.body) { if (!res.write(c)) await new Promise((r) => res.once('drain', r)); }
      res.end();
    } catch (e) {
      console.error('[host]', e);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  return { base, github, worker, close: () => { server.closeAllConnections(); server.close(); fs.rmSync(github.gitDir, { recursive: true, force: true }); } };
}
export async function loginCookie(base, password = ENV.PASSWORD) {
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
  if (!r.ok) throw new Error('login failed ' + r.status);
  return r.headers.get('set-cookie').split(';')[0];
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const h = await startHost({ port: +process.env.PORT || 8787 });
  console.log(h.base, 'password:', ENV.PASSWORD);
}
