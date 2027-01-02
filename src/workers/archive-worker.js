/* ================= 压缩包 Web Worker：浏览 / 解压 / 压缩 =================
 * 构建时前面会拼接 shared/archive-util.js 与 shared/zipwriter.js。
 * 依赖：/gp-7z.js + /gp-7z.wasm（7-Zip 24.09）、/gp-fflate.js。按需加载。
 * 读取网盘文件用同步 Range 请求（7-Zip 需要同步随机读取），只下载实际用到的部分。 */
const CHUNK_SIZE = 20 * 1024 * 1024;
const BLOCK = 1024 * 1024;
let wasmBin = null;
let stats = { requests: 0, bytes: 0 };

function busyWait(ms) { const end = Date.now() + ms; while (Date.now() < end) { /* 同步重试退避 */ } }
function xhrSync(method, url, body, headers, type) {
  let last;
  for (let a = 0; a < 5; a++) {
    const x = new XMLHttpRequest();
    try {
      x.open(method, url, false);
      if (type) x.responseType = type;
      for (const k in headers || {}) x.setRequestHeader(k, headers[k]);
      x.send(body || null);
      if (x.status >= 200 && x.status < 300) return x;
      let msg = 'HTTP ' + x.status;
      try { msg = JSON.parse(x.responseType === 'arraybuffer' ? new TextDecoder().decode(x.response) : x.responseText).error || msg; } catch (_) {}
      last = new Error(msg);
      if (x.status >= 400 && x.status < 500 && x.status !== 429) break;
    } catch (err) { last = err; }
    busyWait(Math.min(8000, 500 * Math.pow(2, a)));
  }
  throw last;
}
/** 返回 read(pos, len, target, targetOffset)：带 1MB 分块 LRU 缓存 */
function remoteReader(url, size) {
  const cache = new Map();
  function block(i) {
    let b = cache.get(i);
    if (b) { cache.delete(i); cache.set(i, b); return b; }
    const from = i * BLOCK, to = Math.min(size, from + BLOCK) - 1;
    const x = xhrSync('GET', url, null, { Range: 'bytes=' + from + '-' + to }, 'arraybuffer');
    b = new Uint8Array(x.response);
    stats.requests++; stats.bytes += b.length;
    if (x.status === 200 && b.length === size) b = b.subarray(from, to + 1);
    if (b.length !== to - from + 1) throw new Error('读取网盘文件失败（长度不符）');
    cache.set(i, b);
    if (cache.size > 24) cache.delete(cache.keys().next().value);
    return b;
  }
  return (pos, len, target, off) => {
    while (len > 0) {
      const i = Math.floor(pos / BLOCK), b = block(i), s = pos - i * BLOCK, n = Math.min(len, b.length - s);
      target.set(b.subarray(s, s + n), off);
      pos += n; off += n; len -= n;
    }
  };
}
/** 顺序读取整个远程文件（压缩用），每次 4MB */
function streamRemote(url, size, cb) {
  const STEP = 4 * 1024 * 1024;
  for (let from = 0; from < size; from += STEP) {
    const to = Math.min(size, from + STEP) - 1;
    const x = xhrSync('GET', url, null, { Range: 'bytes=' + from + '-' + to }, 'arraybuffer');
    let b = new Uint8Array(x.response);
    stats.requests++; stats.bytes += b.length;
    if (x.status === 200 && b.length === size) b = b.subarray(from, to + 1);
    if (b.length !== to - from + 1) throw new Error('读取网盘文件失败（长度不符）');
    cb(b);
  }
}
function newId16() { return [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join(''); }
/** 把顺序写入的字节切成 20MB 分片并同步上传（REST blob 接口） */
function chunkSink(api, cap) {
  const first = Math.max(1, Math.min(CHUNK_SIZE, cap || CHUNK_SIZE));
  let buf = null, n = 0, size = 0;
  const shas = [];
  function flush() {
    if (!n) return;
    const part = buf.subarray(0, n);
    const x = xhrSync('PUT', api + 'upload/blob', new Blob([b64Bytes(part)]), { 'Content-Type': 'text/plain' });
    shas.push(JSON.parse(x.responseText).sha);
    n = 0;
  }
  return {
    write(u) {
      let at = 0;
      while (at < u.length) {
        if (!buf) buf = new Uint8Array(first);
        const k = Math.min(u.length - at, buf.length - n);
        buf.set(u.subarray(at, at + k), n);
        n += k; at += k; size += k;
        if (n === buf.length) {
          if (buf.length < CHUNK_SIZE) { const bigger = new Uint8Array(CHUNK_SIZE); bigger.set(buf); buf = bigger; } else flush();
        }
      }
    },
    end() { flush(); buf = null; return { id: newId16(), size, shas }; },
  };
}

async function sevenZip() {
  if (!self.SevenZip) importScripts('/gp-7z.js');
  if (!wasmBin) {
    const r = await fetch('/gp-7z.wasm');
    if (!r.ok) throw new Error('无法加载 7-Zip 组件');
    wasmBin = await r.arrayBuffer();
  }
  const log = [];
  const m = await self.SevenZip({ wasmBinary: wasmBin.slice(0), print: (s) => log.push(s), printErr: (s) => log.push(s), stdin: () => null });
  m.log = log;
  return m;
}
/** 运行 7z；返回退出码 */
function run7z(m, args) {
  m.log.length = 0;
  let code = 0;
  const prevQuit = m.quit;
  try { const r = m.callMain(args); if (typeof r === 'number') code = r; }
  catch (e) {
    if (m.fatal) throw m.fatal;
    if (e && typeof e.status === 'number') code = e.status;
    else if (typeof e === 'number') code = 2;
    else throw e;
  }
  m.quit = prevQuit;
  if (m.fatal) throw m.fatal;
  return code;
}
function sevenError(m, code, password) {
  const text = m.log.join('\n');
  if (/Wrong password|Cannot open encrypted archive|Data Error in encrypted|Headers Error in encrypted|Enter password/i.test(text)) {
    const e = new Error(password ? '密码错误' : '该压缩包已加密，请输入密码'); e.code = 'password'; return e;
  }
  if (/Unsupported Method/i.test(text)) return new Error('包含本解码库不支持的压缩算法');
  if (/Cannot open the file as|Is not archive|Can't open as archive|Cannot open the file as archive/i.test(text)) return new Error('无法识别该压缩包（文件损坏或格式不支持）');
  const line = m.log.find((l) => /ERROR|Error/.test(l));
  return new Error('解码失败（7-Zip ' + code + '）' + (line ? '：' + line.slice(0, 160) : ''));
}
function attachFile(m, dir, name, size, read, mtime) {
  const node = m.FS.createFile(dir, name, {}, true, true);
  const ops = Object.assign({}, node.stream_ops);
  ops.read = (stream, buffer, offset, length, position) => {
    const n = Math.max(0, Math.min(length, size - position));
    if (n) {
      try { read(position, n, buffer, offset); } catch (e) { m.fatal = e; throw e; }
    }
    return n;
  };
  ops.mmap = undefined;
  node.stream_ops = ops;
  Object.defineProperty(node, 'usedBytes', { configurable: true, get: () => size, set: () => {} });
  if (mtime) m.FS.utime((dir === '/' ? '' : dir) + '/' + name, mtime, mtime);
}
/** 拦截 /out 下的写入：数据直接交给 sink，不占用内存文件系统 */
function hookOutput(m, sink) {
  const FS = m.FS, write = FS.write.bind(FS), close = FS.close.bind(FS), trunc = FS.truncate.bind(FS), ftrunc = FS.ftruncate.bind(FS);
  const pos = new Map();
  const inOut = (p) => typeof p === 'string' && p.startsWith('/out/');
  FS.write = (stream, buffer, offset, length, position, canOwn) => {
    if (!inOut(stream.path)) return write(stream, buffer, offset, length, position, canOwn);
    const at = position === undefined ? stream.position : position;
    const done = pos.get(stream.path) || 0;
    try {
      if (at !== done) throw new Error('解码器进行了非顺序写入，无法流式处理');
      sink.write(stream.path.slice(5), new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length));
    } catch (e) { m.fatal = e; throw e; }
    pos.set(stream.path, done + length);
    if (position === undefined) stream.position += length;
    return length;
  };
  FS.close = (stream) => { const p = stream.path; const r = close(stream); if (inOut(p) && sink.close) { try { sink.close(p.slice(5)); } catch (e) { m.fatal = e; throw e; } } return r; };
  FS.truncate = (p, len) => { const path = typeof p === 'string' ? p : FS.getPath(p); if (!inOut(path)) return trunc(p, len); };
  FS.ftruncate = (fd, len) => { const s = FS.getStream(fd); if (!s || !inOut(s.path)) return ftrunc(fd, len); };
}

/* ---------- 打开压缩包 ---------- */
let opened = null; // { m, path, inner: Uint8Array|null, entries, password }
async function openArchive(q) {
  const m = await sevenZip();
  const outer = arOuter(q.name);
  attachFile(m, '/', 'src', q.size, remoteReader(q.url, q.size));
  let path = '/src', innerName = null, innerSize = q.size;
  const pw = '-p' + (q.password || '');
  if (outer) {
    const limit = q.limits.inner;
    let data;
    if (outer.outer === 'lz4') {
      if (q.size > limit) throw new Error('文件过大，超出浏览器可处理范围');
      const raw = new Uint8Array(q.size);
      remoteReader(q.url, q.size)(0, q.size, raw, 0);
      data = lz4Decode(raw, limit);
    } else {
      const parts = [];
      let total = 0;
      m.FS.mkdir('/out');
      hookOutput(m, { write: (_, u) => { total += u.length; if (total > limit) throw new Error('解压后超过 ' + Math.round(limit / 1048576) + ' MB，超出浏览器可处理范围'); parts.push(u.slice()); self.postMessage({ type: 'progress', done: total, text: '正在解开外层压缩…' }); } });
      const code = run7z(m, ['x', '-o/out', '-y', pw, '-t' + { gz: 'gzip', bz2: 'bzip2', xz: 'xz', zst: 'zstd' }[outer.outer], '/src']);
      if (code > 1) throw sevenError(m, code, q.password);
      data = new Uint8Array(total);
      let at = 0;
      for (const p of parts) { data.set(p, at); at += p.length; }
    }
    innerName = outer.inner.split('/').pop();
    innerSize = data.length;
    const isTar = data.length > 262 && new TextDecoder().decode(data.subarray(257, 262)) === 'ustar';
    const m2 = await sevenZip();
    attachFile(m2, '/', 'src', data.length, (p, n, t, o) => t.set(data.subarray(p, p + n), o));
    if (!isTar) {
      const entries = [{ raw: innerName, path: arSafePath(innerName), dir: false, link: false, size: data.length, packed: q.size, enc: false, m: 0 }];
      return { single: data, entries, innerSize, archiveSize: q.size };
    }
    const code = run7z(m2, ['l', '-slt', '-sccUTF-8', '-ttar', '/src']);
    if (code > 1) throw sevenError(m2, code, q.password);
    return { data, entries: arParseSlt(m2.log), tar: true, archiveSize: q.size };
  }
  const code = run7z(m, ['l', '-slt', '-sccUTF-8', pw, path]);
  if (code > 1) throw sevenError(m, code, q.password);
  const entries = arParseSlt(m.log);
  // 单流压缩（.gz 等）里没有文件名时补一个
  entries.forEach((e) => { if (!e.raw) { e.raw = q.name.replace(/\.[^.]+$/, ''); e.path = arSafePath(e.raw); } });
  return { entries, archiveSize: innerSize };
}

/** 解压选中的项目。want: Map<raw路径, 项目>；sink: {begin(e), write(u), end()} */
async function extractTo(q, want, sink) {
  const list = [...want.values()];
  if (opened.single) {
    for (const e of list) { sink.begin(e); sink.write(opened.single); sink.end(e); }
    return;
  }
  const m = await sevenZip();
  if (opened.data) attachFile(m, '/', 'src', opened.data.length, (p, n, t, o) => t.set(opened.data.subarray(p, p + n), o));
  else attachFile(m, '/', 'src', q.size, remoteReader(q.url, q.size));
  m.FS.mkdir('/out');
  const byOut = new Map();
  list.forEach((e) => byOut.set(e.path, e));
  let cur = null;
  const seen = new Set();
  const finish = () => { if (cur) { sink.end(cur); cur = null; } };
  const start = (name) => {
    if (cur && cur.path === name) return cur;
    finish();
    const e = byOut.get(name);
    if (!e || seen.has(name)) throw new Error('解码器输出了未选择或重复的文件：' + name);
    seen.add(name); cur = e; sink.begin(e);
    return e;
  };
  hookOutput(m, { write: (name, u) => { start(name); sink.write(u); }, close: (name) => { if (cur && cur.path === name) finish(); } });
  m.FS.writeFile('/list.txt', list.map((e) => e.raw).join('\n') + '\n');
  const args = ['x', '-o/out', '-y', '-spd', '-scsUTF-8', '-sccUTF-8', '-p' + (q.password || '')];
  if (opened.tar) args.push('-ttar');
  args.push('/src', '-i@/list.txt');
  const code = run7z(m, args);
  if (code > 1) throw sevenError(m, code, q.password);
  finish();
  // 空文件：解码器不会产生写入
  for (const e of list) {
    if (seen.has(e.path)) continue;
    if (e.size) throw new Error('文件未能解压：' + e.raw);
    sink.begin(e); sink.end(e);
  }
}
function selected(q) {
  const want = new Map();
  const set = q.paths ? new Set(q.paths) : null;
  for (const e of opened.entries) {
    if (e.dir || e.link) continue;
    if (set && !set.has(e.raw)) continue;
    if (e.path == null) throw new Error('包含不安全的路径，已拒绝：' + e.raw);
    if (want.has(e.raw)) throw new Error('压缩包内有重复路径：' + e.raw);
    want.set(e.raw, e);
  }
  return want;
}

const OPS = {
  async list(q) {
    opened = await openArchive(q);
    if (opened.entries.length > AR_LIMITS.entries) throw new Error('项目过多（' + opened.entries.length + '），超过上限 ' + AR_LIMITS.entries);
    return { entries: opened.entries, stats };
  },
  /** 解压到内存 Blob（预览 / 下载） */
  async blobs(q) {
    if (!opened) await OPS.list(q);
    const want = selected(q);
    arCheck([...want.values()], opened.archiveSize, Object.assign({}, AR_LIMITS, { total: q.limits.preview }));
    const out = [];
    let parts = [], n = 0;
    await extractTo(q, want, {
      begin: () => { parts = []; n = 0; },
      write: (u) => { n += u.length; if (n > q.limits.preview) throw new Error('超出预览大小上限'); parts.push(new Blob([u.slice()])); },
      end: (e) => { if (e.size && n !== e.size) throw new Error('解压大小与目录记录不一致：' + e.raw); out.push({ raw: e.raw, blob: new Blob(parts) }); },
    });
    return { files: out };
  },
  /** 解压并直接上传到网盘（不经过主线程） */
  async upload(q) {
    if (!opened) await OPS.list(q);
    const want = selected(q);
    const total = arCheck([...want.values()], opened.archiveSize, Object.assign({}, AR_LIMITS, { total: q.limits.total }));
    const out = [];
    let sink = null, n = 0, done = 0, last = 0;
    await extractTo(q, want, {
      begin: (e) => { sink = chunkSink(q.api, e.size); n = 0; },
      write: (u) => {
        n += u.length; done += u.length;
        const e = curEntry;
        if (e && n > e.size) throw new Error('实际解压大小超过目录记录，疑似恶意压缩包：' + e.raw);
        sink.write(u);
        if (Date.now() - last > 200) { last = Date.now(); self.postMessage({ type: 'progress', done, total, text: '正在解压并上传…' }); }
      },
      end: (e) => {
        if (n !== e.size) throw new Error('解压大小与目录记录不一致：' + e.raw);
        out.push(Object.assign(sink.end(), { raw: e.raw, path: q.names[e.raw] || e.path }));
      },
    });
    return { files: out };
  },
  async compress(q) {
    const total = q.files.reduce((a, f) => a + f.size, 0);
    let done = 0, last = 0;
    const tick = (n) => { done += n; if (Date.now() - last > 200) { last = Date.now(); self.postMessage({ type: 'progress', done, total, text: '正在压缩并上传…' }); } };
    const source = (f) => (cb) => streamRemote(f.url, f.size, (u) => { cb(u); tick(u.length); });
    const fmt = q.format, level = q.level;
    const sink = chunkSink(q.api);
    const addAll = (w) => {
      q.dirs.forEach((d) => w.add(d + '/', 0, 0, () => {}));
      q.files.forEach((f) => w.add(f.path, f.size, f.m, source(f)));
      w.end();
    };
    if (fmt === 'zip' || fmt === 'tar.gz') {
      if (total > q.limits.stream) throw new Error('所选内容超过 ' + Math.round(q.limits.stream / 1073741824) + ' GB，请分批压缩');
      if (!self.fflate) importScripts('/gp-fflate.js');
    }
    if (fmt === 'zip') addAll(createZip(sink.write, self.fflate, level));
    else if (fmt === 'tar') addAll(createTar(sink.write));
    else if (fmt === 'tar.gz') {
      const gz = new self.fflate.Gzip({ level }, (u) => { if (u.length) sink.write(u); });
      addAll(createTar((u) => gz.push(u.slice(), false)));
      gz.push(new Uint8Array(0), true);
    } else if (fmt === '7z' || fmt === 'tar.bz2' || fmt === 'tar.xz') {
      const limit = fmt === '7z' ? q.limits.sevenz : q.limits.inner;
      if (total > limit) throw new Error(fmt + ' 需要在浏览器内存中压缩，所选内容超过 ' + Math.round(limit / 1048576) + ' MB。请改用 ZIP 或 TAR.GZ（流式压缩）');
      const m = await sevenZip();
      let args;
      if (fmt === '7z') {
        m.FS.mkdir('/in');
        q.dirs.forEach((d) => m.FS.mkdirTree('/in/' + d));
        for (const f of q.files) {
          const cut = f.path.lastIndexOf('/');
          const dir = '/in' + (cut < 0 ? '' : '/' + f.path.slice(0, cut));
          m.FS.mkdirTree(dir);
          const read = remoteReader(f.url, f.size);
          let seen = 0;
          attachFile(m, dir, f.path.slice(cut + 1), f.size, (p, n, t, o) => { read(p, n, t, o); if (p + n > seen) { tick(p + n - seen); seen = p + n; } }, f.m);
        }
        m.FS.chdir('/in');
        args = ['a', '-t7z', '-mx=' + level, '-y', '/result.bin', './*'];
      } else {
        let tar = new Uint8Array(Math.ceil(total / 512) * 512 + (q.files.length + q.dirs.length) * 4096 + 65536), at = 0;
        addAll(createTar((u) => { tar.set(u, at); at += u.length; }));
        m.FS.writeFile('/t.tar', tar.subarray(0, at), { canOwn: true });
        tar = null;
        args = ['a', fmt === 'tar.xz' ? '-txz' : '-tbzip2', '-mx=' + level, '-y', '/result.bin', '/t.tar'];
      }
      self.postMessage({ type: 'progress', done, total, text: '正在压缩（' + fmt + '）…' });
      const code = run7z(m, args);
      if (code > 0) throw sevenError(m, code);
      const node = m.FS.lookupPath('/result.bin').node;
      sink.write(node.contents.subarray(0, node.usedBytes));
    } else throw new Error('不支持的格式');
    self.postMessage({ type: 'progress', done: total, total, text: '正在写入网盘…' });
    return { file: sink.end(), stats };
  },
};
let curEntry = null;
{ // 记录当前正在解压的项目（用于实时校验实际大小）
  const raw = extractTo;
  extractTo = (q, want, sink) => raw(q, want, { begin: (e) => { curEntry = e; sink.begin(e); }, write: sink.write, end: (e) => { sink.end(e); curEntry = null; } });
}
self.onmessage = async (ev) => {
  const q = ev.data;
  stats = { requests: 0, bytes: 0 };
  try { self.postMessage(Object.assign({ type: 'done', id: q.id }, await OPS[q.op](q))); }
  catch (e) { self.postMessage({ type: 'error', id: q.id, message: String((e && e.message) || e), code: e && e.code }); }
};
