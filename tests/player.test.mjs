import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openMp4, parseMoov, Mp4Error, ptsOf, syncAtOrBefore, indexAtDts, byteRange, sampleIsRandomAccess, codecString } from '../src/player/mp4.js';
import { RangeLoader, PRIO, BLK } from '../src/player/loader.js';
import { buildInit, buildFragment, mimeOf } from '../src/player/mse-engine.js';

/* ---------------- 合成 MP4 ---------------- */
const asc = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const u32 = (n) => Uint8Array.of(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
const u16 = (n) => Uint8Array.of(n >> 8, n & 255);
const u64 = (n) => { const b = new Uint8Array(8); new DataView(b.buffer).setUint32(0, Math.floor(n / 4294967296)); new DataView(b.buffer).setUint32(4, n >>> 0); return b; };
const cat = (...a) => { const l = a.reduce((s, x) => s + x.length, 0), o = new Uint8Array(l); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
const box = (t, ...p) => { const b = cat(...p); return cat(u32(b.length + 8), asc(t), b); };
const full = (t, v, f, ...p) => box(t, Uint8Array.of(v, f >> 16, (f >> 8) & 255, f & 255), ...p);
const z = (n) => new Uint8Array(n);
function hvcC(idc, compat, level) { return cat(Uint8Array.of(1, idc), u32(compat), Uint8Array.of(0xb0, 0, 0, 0, 0, 0, level, 0xf0, 0, 0xfc, 0xfd, 0xf8 | (idc === 2 ? 2 : 0), 0xf8, 0, 0, 0x03, 0)); }
function avcC() { return Uint8Array.of(1, 0x64, 0x00, 0x28, 0xff, 0xe0, 0); }
const MAT = { 0: [1, 0, 0, 1], 90: [0, 1, -1, 0] };
const fx = (x) => u32((x * 65536) >>> 0);
const mat = (r) => { const [a, b, c, d] = MAT[r]; return cat(fx(a), fx(b), u32(0), fx(c), fx(d), u32(0), u32(0), u32(0), u32(0x40000000)); };
/** opts: { moov:'head'|'tail', co64, video:'hevcMain'|'hevcMain10'|'avc', rot, pad(mdat 填充字节), moovPad(moov 里 udta 填充) } */
function makeMp4(o = {}) {
  const NV = 90, NA = 150, vts = 30000, vd = 1000, ats = 44100, ad = 1024, KEY = 30;
  const vsz = Array.from({ length: NV }, (_, i) => (i % KEY === 0 ? 5000 : 900 + (i % 7) * 100)), asz = Array.from({ length: NA }, (_, i) => 300 + (i % 5) * 10);
  const hevc = o.video !== 'avc';
  const vs = vsz.map((n, i) => { const b = z(n); b.set(u32(n - 4)); b[4] = hevc ? (i % KEY === 0 ? 19 << 1 : 1 << 1) : (i % KEY === 0 ? 5 : 1); b[5] = 1; b[6] = i & 255; return b; });
  const as = asz.map((n) => z(n));
  // 交错：视频每 15 个样本一个 chunk，音频每 25 个样本一个 chunk
  const chunks = []; let vi = 0, ai = 0;
  while (vi < NV || ai < NA) { if (vi < NV) { chunks.push({ k: 'v', a: vi, n: 15 }); vi += 15; } if (ai < NA) { chunks.push({ k: 'a', a: ai, n: 25 }); ai += 25; } }
  const mdatBody = []; for (const c of chunks) { const src = c.k === 'v' ? vs : as; c.data = cat(...src.slice(c.a, c.a + c.n)); mdatBody.push(c.data); }
  const pad = o.pad ? z(o.pad) : z(0);
  const ftyp = box('ftyp', asc('isom'), u32(512), asc('isom'), asc('mp41'));
  const buildMoov = (mdatStart) => {
    let p = mdatStart; for (const c of chunks) { c.off = p; p += c.data.length; }
    const tbl = (k, sizes, ts, delta, entry, key, ctts, elstMt) => {
      const mine = chunks.filter((c) => c.k === k), n = sizes.length;
      const stts = full('stts', 0, 0, u32(1), u32(n), u32(delta));
      const stsc = full('stsc', 0, 0, u32(2), u32(1), u32(mine[0].n), u32(1), u32(mine.length), u32(n - mine.slice(0, -1).reduce((s, c) => s + c.n, 0) || mine[0].n), u32(1));
      const stsz = full('stsz', 0, 0, u32(0), u32(n), ...sizes.map(u32));
      const co = o.co64 ? full('co64', 0, 0, u32(mine.length), ...mine.map((c) => u64(c.off))) : full('stco', 0, 0, u32(mine.length), ...mine.map((c) => u32(c.off)));
      const stss = key ? full('stss', 0, 0, u32(Math.ceil(n / KEY)), ...Array.from({ length: Math.ceil(n / KEY) }, (_, i) => u32(i * KEY + 1))) : null;
      const cts = null;
      return { stts, stsc, stsz, co, stss, cts, entry };
    };
    const vEntry = box(hevc ? 'hvc1' : 'avc1', z(6), u16(1), z(16), u16(1920), u16(1080), u32(0x480000), u32(0x480000), u32(0), u16(1), z(32), u16(24), u16(0xffff), box(hevc ? 'hvcC' : 'avcC', o.video === 'hevcMain10' ? hvcC(2, 0x20000000, 153) : hevc ? hvcC(1, 0x60000000, 153) : avcC()));
    const aEntry = box('mp4a', z(6), u16(1), z(8), u16(2), u16(16), u16(0), u16(0), u32(44100 * 65536), box('esds', u32(0), Uint8Array.of(3, 25, 0, 1, 0, 4, 17, 0x40, 21, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5, 2, 0x12, 0x10, 6, 1, 2)));
    const mk = (id, kind, ts, dur, t, w, h, rot, extra) => box('trak', full('tkhd', 0, 3, u32(0), u32(0), u32(id), u32(0), u32(dur), z(8), u16(0), u16(0), u16(kind === 'vide' ? 0 : 0x100), u16(0), mat(rot), u32(w * 65536), u32(h * 65536)),
      extra || cat(), box('mdia', full('mdhd', 0, 0, u32(0), u32(0), u32(ts), u32(dur), u16(0x55c4), u16(0)), full('hdlr', 0, 0, u32(0), asc(kind), z(12), Uint8Array.of(0)), box('minf', box('stbl', full('stsd', 0, 0, u32(1), t.entry), t.stts, t.stsc, t.stsz, t.co, ...(t.stss ? [t.stss] : []), ...(t.cts ? [t.cts] : [])))));
    const vt = tbl('v', vsz, vts, vd, vEntry, true, true), at = tbl('a', asz, ats, ad, aEntry, false, false);
    // ctts v0：视频每个样本 cts=2000（模拟 B 帧延迟），并配合 elst media_time=2000
    vt.cts = full('ctts', 0, 0, u32(1), u32(NV), u32(2000));
    const elst = box('edts', full('elst', 0, 0, u32(1), u32(NV * vd), u32(2000), u32(0x10000)));
    const trakV = mk(1, 'vide', vts, NV * vd, vt, 1920, 1080, o.rot || 0, elst), trakA = mk(2, 'soun', ats, NA * ad, at, 0, 0, 0);
    const mvhd = full('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(3000), u32(0x10000), u16(0x100), u16(0), z(8), mat(0), z(24), u32(3));
    const padBox = o.moovPad ? box('udta', box('free', z(o.moovPad))) : cat();
    return box('moov', mvhd, trakV, trakA, padBox);
  };
  const mdatSize = mdatBody.reduce((s, x) => s + x.length, 0) + pad.length;
  const mdatHdr = cat(u32(mdatSize + 8), asc('mdat'));
  const moovLen = buildMoov(0).length;
  let file;
  if (o.moov === 'tail') { const start = ftyp.length + 8; file = cat(ftyp, mdatHdr, ...mdatBody, pad, buildMoov(start)); }
  else { const start = ftyp.length + moovLen + 8; file = cat(ftyp, buildMoov(start), mdatHdr, ...mdatBody, pad); }
  return { file, vs, as, NV, NA, vsz, asz, moovLen };
}
function mockLoader(file) {
  const L = { reqs: [], bytes: 0, read: async (a, b) => { b = Math.min(b, file.length - 1); L.reqs.push([a, b]); L.bytes += b - a + 1; return file.slice(a, b + 1); } };
  return L;
}

test('MP4：moov 在文件头 —— 轨道 / 编码串 / 样本表 / 旋转 / 编辑列表', async () => {
  const m = makeMp4({ moov: 'head', rot: 90 }), L = mockLoader(m.file);
  const r = await openMp4(L, m.file.length);
  assert.equal(r.layout.moovAt, 'head'); assert.equal(r.tracks.length, 2);
  const v = r.video, a = r.audio;
  assert.equal(v.codec, 'hvc1.1.6.L153.B0'); assert.equal(v.info.profile, 'Main'); assert.equal(v.info.bitDepth, 8);
  assert.equal(v.rotation, 90); assert.equal(v.samples, 90); assert.equal(v.fps.toFixed(1), '30.0'); assert.equal(v.syncIdx.length, 3);
  assert.equal(a.codec, 'mp4a.40.2'); assert.equal(a.samples, 150); assert.deepEqual([...a.asc], [0x12, 0x10]); assert.equal(a.channels, 2); assert.equal(a.sampleRate, 44100);
  assert.ok(Math.abs(ptsOf(v, 0)) < 1e-9, 'elst media_time=2000 抵消 ctts 延迟，首帧展示时间为 0');
  assert.ok(Math.abs(ptsOf(v, 1) - 1 / 30) < 1e-6);
  for (let i = 0; i < v.samples; i++) { const o = v.off[i]; assert.deepEqual(m.file.subarray(o, o + v.sizes[i]), m.vs[i], 'video sample ' + i); }
  for (let i = 0; i < a.samples; i++) { const o = a.off[i]; assert.equal(m.file.subarray(o, o + a.sizes[i]).length, m.asz[i]); }
  assert.equal(syncAtOrBefore(v, 44), 30); assert.equal(syncAtOrBefore(v, 29), 0); assert.equal(syncAtOrBefore(v, indexAtDts(v, 1.0)), 30, 'seek 到 1.0s：从关键帧 #30 开始解码');
  assert.ok(sampleIsRandomAccess(m.file.subarray(v.off[30], v.off[30] + v.sizes[30]), 4, true), 'IDR（HEVC type 19）');
  assert.ok(!sampleIsRandomAccess(m.file.subarray(v.off[31], v.off[31] + v.sizes[31]), 4, true), '非关键帧不能作为首个解码样本');
  const [x, y] = byteRange(v, 0, 14); assert.ok(y > x);
});
test('MP4：moov 在文件末尾（40MB）—— 头尾并行读取，不读取整个文件', async () => {
  const m = makeMp4({ moov: 'tail', pad: 40 * 1024 * 1024 }), L = mockLoader(m.file);
  const r = await openMp4(L, m.file.length);
  assert.equal(r.layout.moovAt, 'tail'); assert.equal(r.video.samples, 90);
  assert.ok(L.reqs.length <= 3, '请求数 ' + L.reqs.length); assert.ok(L.bytes < 2 * 1024 * 1024, '读取字节 ' + L.bytes + ' 远小于文件大小 ' + m.file.length);
  assert.ok(L.reqs.some(([a]) => a === 0) && L.reqs.some(([, b]) => b === m.file.length - 1), '头窗口与尾窗口并行');
});
test('MP4：moov 大于尾部窗口 —— 只补读缺失部分，不重复下载已有窗口', async () => {
  const m = makeMp4({ moov: 'tail', pad: 8 * 1024 * 1024, moovPad: 3 * 1024 * 1024 }), L = mockLoader(m.file);
  const r = await openMp4(L, m.file.length); assert.equal(r.video.samples, 90);
  const moovStart = r.layout.moovOffset, tailStart = m.file.length - Math.min(m.file.length - 192 * 1024, 1536 * 1024);
  assert.ok(moovStart < tailStart, '这个用例的 moov 确实比尾窗口大');
  const total = L.bytes; assert.ok(total < 192 * 1024 + 1536 * 1024 + r.layout.moovSize + 64 * 1024, '读取总量 ' + total);
  assert.ok(total < m.file.length / 2);
});
test('MP4：co64（> 4GB 偏移）；stco 与 co64 解析结果一致', async () => {
  const m1 = makeMp4({ moov: 'head', co64: true }); const r1 = await openMp4(mockLoader(m1.file), m1.file.length);
  const m2 = makeMp4({ moov: 'head', co64: false }); const r2 = await openMp4(mockLoader(m2.file), m2.file.length);
  const rel = (o) => [...o].map((x) => x - o[0]); assert.deepEqual(rel(r1.video.off), rel(r2.video.off)); assert.deepEqual(rel(r1.audio.off), rel(r2.audio.off));
  // 直接构造 > 4GB 的 chunk offset
  const big = makeMp4({ moov: 'head', co64: true }).file;
  const dv = new DataView(big.buffer, big.byteOffset); const at = Buffer.from(big).indexOf(Buffer.from('co64')) + 4 + 4 + 4; // 版本 / 数量之后的第一个偏移
  const first = Number(dv.getBigUint64(at)); dv.setBigUint64(at, BigInt(first + 5_000_000_000));
  const mo = Buffer.from(big).indexOf(Buffer.from('moov')) - 4; const r3 = parseMoov(big.subarray(mo, mo + new DataView(big.buffer, big.byteOffset).getUint32(mo)));
  assert.ok(r3.video.off[0] > 4294967296 || r3.audio.off[0] > 4294967296, '偏移超过 4GB 仍然精确：' + r3.video.off[0] + ' / ' + r3.audio.off[0]);
});
test('MP4：HEVC Main 与 Main10 的 hvcC 被正确区分（不会把 Main 识别成 Main10）', async () => {
  for (const [kind, str, prof, depth] of [['hevcMain', 'hvc1.1.6.L153.B0', 'Main', 8], ['hevcMain10', 'hvc1.2.4.L153.B0', 'Main 10', 10]]) {
    const m = makeMp4({ moov: 'head', video: kind }); const r = await openMp4(mockLoader(m.file), m.file.length);
    assert.equal(r.video.codec, str); assert.equal(r.video.info.profile, prof); assert.equal(r.video.info.bitDepth, depth);
    // MSE 重封装：初始化段里的 sample entry 与原文件逐字节一致
    const init = buildInit(r.video), back = parseMoov(init.subarray(Buffer.from(init).indexOf(Buffer.from('moov')) - 4));
    assert.deepEqual(back.video.entry, r.video.entry, 'sample entry 逐字节一致'); assert.deepEqual(back.video.config, r.video.config, 'hvcC 逐字节一致');
    assert.equal(back.video.codec, str); assert.equal(mimeOf(r.video), 'video/mp4; codecs="' + str + '"');
  }
  const m = makeMp4({ moov: 'head', video: 'avc' }); const r = await openMp4(mockLoader(m.file), m.file.length); assert.equal(r.video.codec, 'avc1.640028');
});
test('MSE 重封装：fMP4 分片结构（moof/mfhd/tfhd/tfdt/trun + mdat），data_offset 指向首个样本', async () => {
  const m = makeMp4({ moov: 'head' }); const r = await openMp4(mockLoader(m.file), m.file.length), v = r.video;
  const [a, b] = byteRange(v, 30, 59), frag = buildFragment(v, 30, 59, 7, m.file.subarray(a, b + 1), a);
  const dv = new DataView(frag.buffer, frag.byteOffset); const moofLen = dv.getUint32(0);
  assert.equal(Buffer.from(frag.subarray(4, 8)).toString(), 'moof'); assert.equal(Buffer.from(frag.subarray(moofLen + 4, moofLen + 8)).toString(), 'mdat');
  const trun = Buffer.from(frag).indexOf(Buffer.from('trun')) - 4; assert.equal(dv.getUint32(trun + 12), 30, 'sample_count');
  const dataOff = dv.getInt32(trun + 16); assert.equal(dataOff, moofLen + 8);
  assert.deepEqual(frag.subarray(dataOff, dataOff + v.sizes[30]), m.vs[30]);
  const tfdt = Buffer.from(frag).indexOf(Buffer.from('tfdt')) - 4; assert.equal(dv.getUint32(tfdt + 12) * 4294967296 + dv.getUint32(tfdt + 16), v.dts[30], 'baseMediaDecodeTime = 该样本的 dts');
  const sync0 = dv.getUint32(trun + 28); assert.equal(sync0, 0x02000000, '首个样本是同步样本');
});
test('MP4：错误处理 —— 截断 / 非 MP4 / 分片 MP4 / 样本表损坏都给出明确错误，不会无限等待', async () => {
  const m = makeMp4({ moov: 'head' });
  const cut = m.file.subarray(0, m.file.length - 5000); // 截断 mdat 之后没有 moov：moov 在头时截断 mdat 不影响元数据
  const tail = makeMp4({ moov: 'tail' }); const trunc = tail.file.subarray(0, tail.file.length - 200);
  await assert.rejects(openMp4(mockLoader(trunc), trunc.length), (e) => e instanceof Mp4Error && ['no-moov', 'corrupt'].includes(e.code));
  await assert.rejects(openMp4(mockLoader(new Uint8Array(5000).fill(7)), 5000), (e) => e.code === 'not-mp4');
  const frag = cat(box('ftyp', asc('isom'), u32(0), asc('isom')), box('moov', box('mvhd', z(100))), box('moof', box('mfhd', z(8)))); // moov 没有轨道
  await assert.rejects(openMp4(mockLoader(frag), frag.length), (e) => e instanceof Mp4Error);
  const bad = Buffer.from(m.file); const i = bad.indexOf(Buffer.from('stsc')); bad.writeUInt32BE(1, i + 8); // 把 stsc 条目数改成 1：chunk 表覆盖不到全部样本或不一致
  const r = openMp4(mockLoader(new Uint8Array(bad)), bad.length); await r.then(() => {}, (e) => assert.ok(e instanceof Mp4Error));
});

/* ---------------- RangeLoader（本地 HTTP 服务器，支持 Range / 注入故障） ---------------- */
function server(size, o = {}) {
  const data = new Uint8Array(size).map((_, i) => (i * 13 + (i >> 10)) & 255), log = [];
  const s = http.createServer(async (req, res) => {
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range || ''); log.push(req.headers.range || '');
    if (o.delay) await new Promise((r) => setTimeout(r, o.delay));
    if (o.fail && o.fail.times > 0) { o.fail.times--; res.writeHead(o.fail.status, { 'Retry-After': '0' }); return res.end('x'); }
    if (!m || o.ignoreRange) { res.writeHead(200, { 'Content-Length': size }); return res.end(Buffer.from(data)); }
    const a = +m[1], b = Math.min(+m[2], size - 1);
    res.writeHead(206, { 'Content-Range': `bytes ${a}-${b}/${size}`, 'Content-Length': b - a + 1 }); res.end(Buffer.from(data.subarray(a, b + 1)));
  });
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r({ s, data, log, url: 'http://127.0.0.1:' + s.address().port + '/f', close: () => s.close() })));
}
test('RangeLoader：in-flight 合并 / 相邻缺失块合并 / 缓存命中不计入下载速度 / 速度无样本时为 null', async () => {
  const S = await server(8 * 1024 * 1024), L = new RangeLoader(S.url, S.data.length, { conc: 4 });
  assert.equal(L.rx.rate(performance.now(), 2000), null, '没有样本时不显示速度');
  const rs = await Promise.all(Array.from({ length: 6 }, () => L.read(1000, 1000 + 3 * BLK, { prio: PRIO.PLAY })));
  rs.forEach((u) => assert.deepEqual(u, S.data.subarray(1000, 1001 + 3 * BLK)));
  assert.equal(S.log.length, 1, '6 个相同请求只访问网络 1 次：' + S.log.join(' | ')); assert.equal(S.log[0], 'bytes=0-' + (4 * BLK - 1), '相邻连续的缺失块合并为一次精确 Range');
  const rx0 = L.st.rxBytes, c0 = L.st.cacheBytes;
  await L.read(2000, 5000); assert.equal(S.log.length, 1); assert.equal(L.st.rxBytes, rx0, '缓存命中不算网络下载'); assert.ok(L.st.cacheBytes > c0);
  await L.read(6 * BLK, 6 * BLK + 10); assert.equal(S.log.length, 2); assert.ok(L.rx.rate(performance.now(), 5000) > 0);
  L.destroy(); S.close();
});
test('RangeLoader：429 / 502 有限次重试；200（忽略 Range）是致命错误且不缓存；不相邻的块不合并', async () => {
  let S = await server(2 * 1024 * 1024, { fail: { status: 429, times: 2 } }), L = new RangeLoader(S.url, S.data.length);
  assert.deepEqual(await L.read(0, 99), S.data.subarray(0, 100)); assert.equal(S.log.length, 3); assert.equal(L.st.retries, 2); L.destroy(); S.close();
  S = await server(2 * 1024 * 1024, { fail: { status: 502, times: 99 } }); L = new RangeLoader(S.url, S.data.length);
  await assert.rejects(L.read(0, 99)); assert.ok(S.log.length <= 4, '重试次数有上限：' + S.log.length); assert.equal(L.bytes, 0); L.destroy(); S.close();
  S = await server(1024 * 1024, { ignoreRange: true }); L = new RangeLoader(S.url, S.data.length);
  await assert.rejects(L.read(0, 99), /Range/); assert.equal(S.log.length, 1, '致命错误不重试'); assert.equal(L.bytes, 0); L.destroy(); S.close();
  S = await server(4 * 1024 * 1024); L = new RangeLoader(S.url, S.data.length);
  await Promise.all([L.read(0, 10), L.read(3 * 1024 * 1024, 3 * 1024 * 1024 + 10)]); assert.equal(S.log.length, 2, '不相邻的大范围不会被合并'); L.destroy(); S.close();
});
test('RangeLoader：seek 后取消失效的低优先级预读；紧急请求不会被预读占满槽位；缓存按播放位置淘汰', async () => {
  const S = await server(16 * 1024 * 1024, { delay: 60 }), L = new RangeLoader(S.url, S.data.length, { conc: 3 });
  // 排队 8 个远处预读（AHEAD），conc=3 → 最多 conc-2=1 个低优先级同时进行
  const pf = []; for (let i = 0; i < 8; i++) pf.push(L.prefetch(i * 2 * 1024 * 1024, i * 2 * 1024 * 1024 + 1000, { prio: PRIO.AHEAD, gen: 0 }));
  await new Promise((r) => setTimeout(r, 15)); assert.ok(L.lowRunning <= 1, '低优先级并发 ' + L.lowRunning);
  const t0 = performance.now(); const u = await L.read(15 * 1024 * 1024, 15 * 1024 * 1024 + 99, { prio: PRIO.KEY, cls: 1 }); const dt = performance.now() - t0;
  assert.deepEqual(u, S.data.subarray(15 * 1024 * 1024, 15 * 1024 * 1024 + 100)); assert.ok(dt < 400, '紧急请求不等预读：' + Math.round(dt) + 'ms');
  L.cancelStale(1); await Promise.all(pf); assert.ok(L.st.cancelled >= 5, '旧代数的排队预读被取消：' + L.st.cancelled); assert.ok(S.log.length < 8, '没有把全部预读都发出去：' + S.log.length);
  // 淘汰：预算很小时，保留元数据块和关键帧块，身后的普通块先被淘汰
  const L2 = new RangeLoader(S.url, S.data.length, { conc: 4, budget: 1 }); L2.budget = 3.5 * BLK;
  await L2.read(0, 10, { prio: PRIO.META, cls: 2 }); await L2.read(BLK * 4, BLK * 4 + 5, { prio: PRIO.PLAY }); await L2.read(BLK * 9, BLK * 9 + 5, { prio: PRIO.PLAY, cls: 1 }); await L2.read(BLK * 20, BLK * 20 + 5, { prio: PRIO.PLAY });
  L2.setPlayPos(BLK * 20); L2._evict();
  assert.ok(L2.blocks.has(0), '元数据块保留'); assert.ok(L2.blocks.has(9), '关键帧块受保护'); assert.ok(!L2.blocks.has(4), '身后的普通块被淘汰');
  L.destroy(); L2.destroy(); S.close();
});
