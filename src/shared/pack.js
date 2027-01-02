/* ================= Git 对象 / PACK（纯函数：Worker 后端、浏览器 Web Worker、测试脚本共用） ================= */
const GP_ZERO = '0000000000000000000000000000000000000000';
const gpTe = new TextEncoder();
const gpHex = (u) => { let s = ''; for (let i = 0; i < u.length; i++) s += (u[i] < 16 ? '0' : '') + u[i].toString(16); return s; };
const gpUnhex = (h) => { const u = new Uint8Array(h.length / 2); for (let i = 0; i < u.length; i++) u[i] = parseInt(h.substr(i * 2, 2), 16); return u; };
const GP_B64 = gpTe.encode('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/');
/** 直接编码为 Base64 字节（不经过 JS 字符串） */
function b64Bytes(u8) {
  const n = u8.length, out = new Uint8Array(Math.ceil(n / 3) * 4);
  let at = 0, i = 0;
  for (; i + 2 < n; i += 3) {
    const v = (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2];
    out[at++] = GP_B64[v >>> 18]; out[at++] = GP_B64[(v >>> 12) & 63]; out[at++] = GP_B64[(v >>> 6) & 63]; out[at++] = GP_B64[v & 63];
  }
  if (i < n) {
    const v = (u8[i] << 16) | ((i + 1 < n ? u8[i + 1] : 0) << 8);
    out[at++] = GP_B64[v >>> 18]; out[at++] = GP_B64[(v >>> 12) & 63]; out[at++] = i + 1 < n ? GP_B64[(v >>> 6) & 63] : 61; out[at++] = 61;
  }
  return out;
}
function gpConcat(list) {
  let n = 0;
  for (const a of list) n += a.length;
  const out = new Uint8Array(n);
  let at = 0;
  for (const a of list) { out.set(a, at); at += a.length; }
  return out;
}
const gpSha1 = async (u8) => new Uint8Array(await crypto.subtle.digest('SHA-1', u8));
/** Git 对象 ID：sha1("<type> <len>\0" + data) */
async function gpObjectId(type, data) {
  return gpHex(await gpSha1(gpConcat([gpTe.encode(type + ' ' + data.length + '\0'), data])));
}
function gpAdler32(u8) {
  let a = 1, b = 0;
  for (let i = 0; i < u8.length;) {
    const end = Math.min(u8.length, i + 3800);
    for (; i < end; i++) { a += u8[i]; b += a; }
    a %= 65521; b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}
/** 不压缩的 zlib 流（stored 块）：用于已经压缩过的数据，省掉无效的压缩开销 */
function gpZlibStored(u8) {
  const blocks = Math.max(1, Math.ceil(u8.length / 65535));
  const out = new Uint8Array(2 + blocks * 5 + u8.length + 4);
  out[0] = 0x78; out[1] = 0x01;
  let at = 2;
  for (let i = 0; i < blocks; i++) {
    const part = u8.subarray(i * 65535, (i + 1) * 65535);
    out[at++] = i === blocks - 1 ? 1 : 0;
    out[at++] = part.length & 255; out[at++] = part.length >>> 8;
    out[at++] = ~part.length & 255; out[at++] = (~part.length >>> 8) & 255;
    out.set(part, at); at += part.length;
  }
  new DataView(out.buffer).setUint32(at, gpAdler32(u8));
  return out;
}
async function gpZlib(u8) {
  const s = new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
/** 抽样 64KB 判断是否值得压缩 */
async function gpZlibAuto(u8) {
  if (u8.length > 65536) {
    const mid = (u8.length - 65536) >> 1;
    const sample = await gpZlib(u8.subarray(mid, mid + 65536));
    if (sample.length > 65536 * 0.92) return gpZlibStored(u8);
  }
  return gpZlib(u8);
}
function gpObjHeader(type, size) {
  const t = { commit: 1, tree: 2, blob: 3 }[type];
  const out = [];
  let c = (t << 4) | (size % 16);
  size = Math.floor(size / 16);
  while (size > 0) { out.push(c | 0x80); c = size % 128; size = Math.floor(size / 128); }
  out.push(c);
  return new Uint8Array(out);
}
function gpPktLine(str) {
  const b = gpTe.encode(str);
  return gpConcat([gpTe.encode((b.length + 4).toString(16).padStart(4, '0')), b]);
}
/**
 * 构造一次 git-receive-pack 请求：新建 ref -> commit -> tree -> N 个 blob。
 * blobs: Uint8Array[]（相同内容自动去重）。返回 { parts, length, shas, commit }。
 */
async function gpBuildPush(ref, blobs) {
  const shas = [], uniq = new Map();
  for (const data of blobs) {
    const sha = await gpObjectId('blob', data);
    shas.push(sha);
    if (!uniq.has(sha)) uniq.set(sha, data);
  }
  const treeData = gpConcat([...uniq.keys()].sort().map((sha) => gpConcat([gpTe.encode('100644 ' + sha + '\0'), gpUnhex(sha)])));
  const tree = await gpObjectId('tree', treeData);
  const who = 'Gitpan <gitpan@users.noreply.github.com> ' + Math.floor(Date.now() / 1000) + ' +0000';
  const commitData = gpTe.encode('tree ' + tree + '\nauthor ' + who + '\ncommitter ' + who + '\n\ngitpan upload\n');
  const commit = await gpObjectId('commit', commitData);
  const head = new Uint8Array(12);
  head.set(gpTe.encode('PACK'));
  new DataView(head.buffer).setUint32(4, 2);
  new DataView(head.buffer).setUint32(8, uniq.size + 2);
  const pack = [head];
  pack.push(gpObjHeader('commit', commitData.length), await gpZlib(commitData));
  pack.push(gpObjHeader('tree', treeData.length), await gpZlib(treeData));
  for (const data of uniq.values()) pack.push(gpObjHeader('blob', data.length), await gpZlibAuto(data));
  const body = gpConcat(pack);
  const parts = [gpPktLine(GP_ZERO + ' ' + commit + ' ' + ref + '\0 report-status\n'), gpTe.encode('0000'), body, await gpSha1(body)];
  return { parts, length: parts.reduce((a, p) => a + p.length, 0), shas, commit };
}
/** 删除若干 ref（一次请求，无需 PACK） */
function gpBuildDelete(list) {
  const out = list.map((x, i) => gpPktLine(x.sha + ' ' + GP_ZERO + ' ' + x.ref + (i ? '' : '\0 report-status delete-refs') + '\n'));
  out.push(gpTe.encode('0000'));
  return gpConcat(out);
}
/** 解析 report-status 应答 */
function gpParseReport(u8) {
  const td = new TextDecoder();
  const out = { unpack: '', ok: [], ng: [] };
  for (let i = 0; i + 4 <= u8.length;) {
    const n = parseInt(td.decode(u8.subarray(i, i + 4)), 16);
    if (!n) { i += 4; continue; }
    if (!(n >= 4)) break;
    const line = td.decode(u8.subarray(i + 4, i + n)).replace(/\n$/, '');
    if (line.startsWith('unpack ')) out.unpack = line.slice(7);
    else if (line.startsWith('ok ')) out.ok.push(line.slice(3));
    else if (line.startsWith('ng ')) out.ng.push(line.slice(3));
    i += n;
  }
  return out;
}
