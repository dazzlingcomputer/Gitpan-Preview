/* ================= 流式 ZIP(64) / TAR 写入器（同步；数据经 write 回调顺序输出，不回写） =================
 * 依赖 fflate（Deflate / Gzip）。ZIP 使用 data descriptor，因此不需要预先知道压缩后大小。 */
const GZ_CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function gzCrc(crc, u8) {
  let c = ~crc >>> 0;
  for (let i = 0; i < u8.length; i++) c = GZ_CRC[(c ^ u8[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}
function leBytes(spec) {
  const size = spec.reduce((a, s) => a + s[0], 0);
  const u = new Uint8Array(size), v = new DataView(u.buffer);
  let at = 0;
  for (const [n, val] of spec) {
    if (n === 2) v.setUint16(at, val, true);
    else if (n === 4) v.setUint32(at, val >>> 0, true);
    else { v.setUint32(at, val % 4294967296, true); v.setUint32(at + 4, Math.floor(val / 4294967296), true); }
    at += n;
  }
  return u;
}
function dosDateTime(ms) {
  const d = new Date(ms || Date.now());
  const y = Math.max(1980, d.getFullYear());
  return [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()];
}
/**
 * createZip(write, fflate, level)：level 0 = 仅存储。
 * add(name, size, mtime, read) 中 read(cb) 须同步地把文件内容分块交给 cb。目录项 name 以 / 结尾。
 * forceZip64 仅供测试。
 */
function createZip(write, fflate, level, forceZip64) {
  const enc = new TextEncoder(), central = [];
  let offset = 0;
  const out = (u) => { offset += u.length; write(u); };
  return {
    add(name, size, mtime, read) {
      const nm = enc.encode(name), dir = name.endsWith('/'), method = dir || !level ? 0 : 8;
      const z64 = forceZip64 || size >= 0xf0000000;
      const [tm, dt] = dosDateTime(mtime);
      const flags = 0x0800 | (dir ? 0 : 0x0008);
      const at = offset;
      const extra = z64 ? leBytes([[2, 1], [2, 16], [8, 0], [8, 0]]) : new Uint8Array(0);
      out(leBytes([[4, 0x04034b50], [2, z64 ? 45 : 20], [2, flags], [2, method], [2, tm], [2, dt], [4, 0], [4, z64 ? 0xffffffff : 0], [4, z64 ? 0xffffffff : 0], [2, nm.length], [2, extra.length]]));
      out(nm); out(extra);
      let crc = 0, usize = 0, csize = 0;
      if (!dir) {
        const emit = (u) => { csize += u.length; if (u.length) out(u); };
        const def = method ? new fflate.Deflate({ level }, emit) : null;
        read((u) => { crc = gzCrc(crc, u); usize += u.length; if (def) def.push(u, false); else emit(u); });
        if (def) def.push(new Uint8Array(0), true);
        if (usize !== size) throw new Error('读取到的大小与索引不一致：' + name);
        out(z64 ? leBytes([[4, 0x08074b50], [4, crc], [8, csize], [8, usize]]) : leBytes([[4, 0x08074b50], [4, crc], [4, csize], [4, usize]]));
      }
      central.push({ nm, dir, method, tm, dt, flags, crc, usize, csize, at });
    },
    end() {
      const start = offset;
      for (const e of central) {
        const ex = [];
        const big = (v) => forceZip64 || v >= 0xffffffff;
        if (big(e.usize)) ex.push([8, e.usize]);
        if (big(e.csize)) ex.push([8, e.csize]);
        if (big(e.at)) ex.push([8, e.at]);
        const extra = ex.length ? leBytes([[2, 1], [2, ex.length * 8], ...ex]) : new Uint8Array(0);
        const cap = (v) => (big(v) ? 0xffffffff : v);
        out(leBytes([[4, 0x02014b50], [2, 0x032d], [2, ex.length ? 45 : 20], [2, e.flags], [2, e.method], [2, e.tm], [2, e.dt], [4, e.crc], [4, cap(e.csize)], [4, cap(e.usize)], [2, e.nm.length], [2, extra.length], [2, 0], [2, 0], [2, 0], [4, e.dir ? (0o40755 * 65536) + 0x10 : 0o100644 * 65536], [4, cap(e.at)]]));
        out(e.nm); out(extra);
      }
      const size = offset - start, n = central.length;
      if (forceZip64 || n >= 0xffff || start >= 0xffffffff || size >= 0xffffffff) {
        const rec = offset;
        out(leBytes([[4, 0x06064b50], [8, 44], [2, 45], [2, 45], [4, 0], [4, 0], [8, n], [8, n], [8, size], [8, start]]));
        out(leBytes([[4, 0x07064b50], [4, 0], [8, rec], [4, 1]]));
        out(leBytes([[4, 0x06054b50], [2, 0], [2, 0], [2, 0xffff], [2, 0xffff], [4, 0xffffffff], [4, 0xffffffff], [2, 0]]));
      } else out(leBytes([[4, 0x06054b50], [2, 0], [2, 0], [2, n], [2, n], [4, size], [4, start], [2, 0]]));
    },
  };
}
/** POSIX ustar + PAX（长文件名 / 中文 / 超过 8GB） */
function createTar(write) {
  const enc = new TextEncoder();
  function header(name, size, mtime, type) {
    const h = new Uint8Array(512);
    const put = (s, at, len) => h.set(enc.encode(s).subarray(0, len), at);
    const oct = (v, at, len) => put(v.toString(8).padStart(len - 1, '0'), at, len - 1);
    put(name, 0, 100);
    oct(type === '5' ? 493 : 420, 100, 8); oct(0, 108, 8); oct(0, 116, 8);
    oct(size < 8589934592 ? size : 0, 124, 12);
    oct(Math.floor((mtime || Date.now()) / 1000), 136, 12);
    put('        ', 148, 8); put(type, 156, 1); put('ustar', 257, 5); put('00', 263, 2);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += h[i];
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
    write(h);
  }
  const padTo = (n) => { if (n % 512) write(new Uint8Array(512 - (n % 512))); };
  function record(k, v) {
    const base = enc.encode(' ' + k + '=' + v + '\n').length;
    let len = base + 1;
    while (len !== base + String(len).length) len = base + String(len).length;
    return len + ' ' + k + '=' + v + '\n';
  }
  return {
    add(name, size, mtime, read) {
      const dir = name.endsWith('/');
      if (dir) size = 0;
      let pax = '';
      if (enc.encode(name).length > 99 || /[^\x20-\x7e]/.test(name)) pax += record('path', name);
      if (size >= 8589934592) pax += record('size', String(size));
      if (pax) { const p = enc.encode(pax); header('PaxHeader', p.length, mtime, 'x'); write(p); padTo(p.length); }
      header(name, size, mtime, dir ? '5' : '0');
      if (dir) return;
      let n = 0;
      read((u) => { n += u.length; write(u); });
      if (n !== size) throw new Error('读取到的大小与索引不一致：' + name);
      padTo(n);
    },
    end() { write(new Uint8Array(1024)); },
  };
}
