/* 本地 GitHub 模拟器：REST Git Data API + Smart HTTP，后端是一个真实的裸 git 仓库。
 * Smart HTTP 直接交给系统的 git receive-pack，因此 PACK / pkt-line 由真实 Git 校验。
 * 它不能代表 github.com 的限流、延迟和服务端策略。 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function createGitHub({ dir, owner = 'o', repo = 'r' } = {}) {
  const gitDir = dir || fs.mkdtempSync(path.join(os.tmpdir(), 'gp-repo-'));
  const stats = { requests: 0, byRoute: {}, bytesIn: 0, bytesOut: 0, fail: null };
  const git = (args, input, env) => new Promise((resolve, reject) => {
    const p = spawn('git', args, { env: { ...process.env, GIT_DIR: gitDir, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', ...env } });
    const out = [], err = [];
    p.stdout.on('data', (d) => out.push(d));
    p.stderr.on('data', (d) => err.push(d));
    p.on('close', (code) => (code ? reject(new Error('git ' + args.join(' ') + ': ' + Buffer.concat(err))) : resolve(Buffer.concat(out))));
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
  const text = async (args, input, env) => (await git(args, input, env)).toString().trim();
  let ready = null;
  const init = () => (ready ||= fs.existsSync(path.join(gitDir, 'HEAD')) ? Promise.resolve() : git(['init', '-q', '--bare', '-b', 'main']));
  const js = (status, data, headers) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  const rev = (r) => text(['rev-parse', '--verify', '-q', r]).catch(() => null);

  function fileResponse(buf, range) {
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      const a = +m[1], b = m[2] ? Math.min(+m[2], buf.length - 1) : buf.length - 1;
      const part = buf.subarray(a, b + 1);
      stats.bytesOut += part.length;
      return new Response(part, { status: 206, headers: { 'Content-Range': `bytes ${a}-${b}/${buf.length}`, 'Content-Length': String(part.length) } });
    }
    stats.bytesOut += buf.length;
    return new Response(buf, { headers: { 'Content-Length': String(buf.length) } });
  }

  async function writeTree(base, entries) {
    const index = path.join(os.tmpdir(), 'gp-idx-' + process.pid + '-' + Math.random().toString(36).slice(2));
    const env = { GIT_INDEX_FILE: index };
    try {
      if (base) await git(['read-tree', base], undefined, env);
      let info = '';
      for (const e of entries) {
        if (e.sha === null) { info += `0 ${'0'.repeat(40)}\t${e.path}\n`; continue; }
        const sha = e.sha || (await text(['hash-object', '-w', '--stdin'], e.content));
        if (e.sha) await git(['cat-file', '-e', sha]); // GitHub 对不存在的对象返回 422
        info += `${e.mode} ${sha}\t${e.path}\n`;
      }
      await git(['update-index', '--add', '--index-info'], info, env);
      return await text(['write-tree'], undefined, env);
    } finally { fs.rmSync(index, { force: true }); }
  }

  async function rest(method, p, url, headers, body) {
    const range = headers.get('range');
    if (p === '') return js(200, { default_branch: 'main', permissions: { push: true } });
    let m;
    if ((m = /^\/git\/ref\/heads\/(.+)$/.exec(p))) {
      const sha = await rev('refs/heads/' + decodeURIComponent(m[1]));
      if (sha) return js(200, { object: { sha } });
      const any = await text(['for-each-ref', '--count=1', 'refs/heads']);
      return js(any ? 404 : 409, { message: 'no ref' });
    }
    if ((m = /^\/git\/commits\/([0-9a-f]{40})$/.exec(p))) return js(200, { tree: { sha: await text(['rev-parse', m[1] + '^{tree}']) } });
    if (method === 'GET' && (m = /^\/git\/trees\/(.+)$/.exec(p))) {
      const spec = decodeURIComponent(m[1]);
      const args = ['ls-tree', '-l', '-z'];
      if (url.searchParams.get('recursive')) args.push('-r', '-t');
      let out;
      try { out = await git([...args, spec]); } catch { return js(404, { message: 'Not Found' }); }
      const tree = out.toString().split('\0').filter(Boolean).map((l) => {
        const [meta, name] = l.split('\t');
        const [mode, type, sha, size] = meta.split(/\s+/);
        return { path: name, mode, type, sha, size: +size || 0 };
      });
      return js(200, { tree, truncated: false });
    }
    if (method === 'POST' && p === '/git/trees') {
      const b = JSON.parse(body.toString());
      try { return js(201, { sha: await writeTree(b.base_tree, b.tree) }); } catch (e) { return js(422, { message: 'GitRPC::BadObjectState ' + e.message.slice(0, 100) }); }
    }
    if (method === 'POST' && p === '/git/commits') {
      const b = JSON.parse(body.toString());
      return js(201, { sha: await text(['commit-tree', b.tree, ...b.parents.flatMap((x) => ['-p', x]), '-m', b.message]) });
    }
    if (method === 'PATCH' && (m = /^\/git\/refs\/heads\/(.+)$/.exec(p))) {
      const ref = 'refs/heads/' + decodeURIComponent(m[1]);
      const { sha } = JSON.parse(body.toString());
      const old = await rev(ref);
      const parent = await rev(sha + '^');
      if (parent !== old) return js(422, { message: 'Update is not a fast forward' });
      try { await git(['update-ref', ref, sha, old]); } catch { return js(422, { message: 'Update is not a fast forward' }); }
      return js(200, { object: { sha } });
    }
    if (method === 'POST' && p === '/git/blobs') {
      const b = JSON.parse(body.toString());
      const data = b.encoding === 'base64' ? Buffer.from(b.content, 'base64') : Buffer.from(b.content);
      return js(201, { sha: await text(['hash-object', '-w', '--stdin'], data) });
    }
    if ((m = /^\/git\/blobs\/([0-9a-f]{40})$/.exec(p))) {
      let data;
      try { data = await git(['cat-file', 'blob', m[1]]); } catch { return js(404, { message: 'Not Found' }); }
      if ((headers.get('accept') || '').includes('raw')) return fileResponse(data, range);
      return js(200, { sha: m[1], size: data.length, encoding: 'base64', content: data.toString('base64') });
    }
    if ((m = /^\/git\/matching-refs\/(.+)$/.exec(p))) {
      const out = await text(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/' + m[1].replace(/\/$/, '')]);
      return js(200, out ? out.split('\n').map((l) => ({ ref: l.split(' ')[0], object: { sha: l.split(' ')[1] } })) : []);
    }
    if ((m = /^\/contents\/(.+)$/.exec(p))) {
      const file = decodeURIComponent(m[1]);
      if (method === 'PUT') {
        const b = JSON.parse(body.toString());
        const tree = await writeTree(null, [{ path: file, mode: '100644', content: Buffer.from(b.content, 'base64') }]);
        const c = await text(['commit-tree', tree, '-m', b.message]);
        await git(['update-ref', 'refs/heads/main', c]);
        return js(201, {});
      }
      let data;
      try { data = await git(['cat-file', 'blob', (url.searchParams.get('ref') || 'main') + ':' + file]); } catch { return js(404, { message: 'Not Found' }); }
      return fileResponse(data, range);
    }
    return js(404, { message: 'emulator: unsupported ' + method + ' ' + p });
  }

  async function fetchImpl(input, init_ = {}) {
    await init();
    const url = new URL(input instanceof Request ? input.url : input);
    const method = (init_.method || 'GET').toUpperCase();
    const headers = new Headers(init_.headers);
    const body = init_.body ? Buffer.from(await new Response(init_.body).arrayBuffer()) : null;
    stats.requests++;
    stats.bytesIn += body ? body.length : 0;
    const key = method + ' ' + url.host + url.pathname.replace(/[0-9a-f]{40}.*/, '*').replace(/\.gitpan\/blobs\/.*/, 'blobs/*');
    stats.byRoute[key] = (stats.byRoute[key] || 0) + 1;
    const forced = stats.fail && stats.fail(method, url);
    if (forced) return js(forced, { message: 'injected failure' }, { 'retry-after': '1' });
    const slug = `/${owner}/${repo}`;
    if (url.host === 'api.github.com') {
      if (url.pathname === '/user') return js(200, { login: owner });
      return rest(method, url.pathname.slice(('/repos' + slug).length), url, headers, body);
    }
    if (url.host === 'raw.githubusercontent.com') {
      const p = url.pathname.slice(slug.length + 1);
      return fileResponse(await git(['cat-file', 'blob', p.replace('/', ':')]), headers.get('range'));
    }
    if (url.host === 'github.com') {
      if (!/^Basic /.test(headers.get('authorization') || '')) return new Response('auth', { status: 401 });
      if (url.pathname === slug + '.git/info/refs') {
        const adv = await git(['receive-pack', '--advertise-refs', '--stateless-rpc', gitDir]);
        return new Response(Buffer.concat([Buffer.from('001f# service=git-receive-pack\n0000'), adv]));
      }
      if (url.pathname === slug + '.git/git-receive-pack') return new Response(await git(['receive-pack', '--stateless-rpc', gitDir], body));
    }
    return new Response('not found', { status: 404 });
  }
  return { gitDir, stats, git: text, gitRaw: git, fetch: fetchImpl, init };
}
