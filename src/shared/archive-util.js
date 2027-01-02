/* ================= 压缩包：格式识别 / 安全检查 / 7-Zip 列表解析 / LZ4 解码（纯函数） ================= */
const AR_LIMITS = {
  entries: 10000,           // 最多项目数
  depth: 32,                // 目录最大深度
  total: 2 * 1073741824,    // 单次解压的总大小上限
  ratio: 200,               // 总大小超过 100MB 时允许的最大压缩比
  ratioFloor: 100 * 1048576,
};
const AR_EXT = ['zip', '7z', 'rar', 'tar', 'tgz', 'tbz', 'tbz2', 'txz', 'tzst', 'gz', 'bz2', 'xz', 'zst', 'lz4', 'cab', 'iso', 'lzh', 'lha', 'cpio'];
function arIsArchive(name) {
  const e = String(name).toLowerCase().split('.').pop();
  return AR_EXT.indexOf(e) >= 0 && String(name).indexOf('.') >= 0;
}
/** 外层压缩（需要先解开才能看到内部 tar）：返回 { outer, inner } 或 null */
function arOuter(name) {
  const n = String(name).toLowerCase();
  const m = /^(.*?)(\.tar)?\.(gz|bz2|xz|zst|lz4)$/.exec(n);
  if (m) return { outer: m[3], tar: !!m[2], inner: String(name).slice(0, m[1].length) + (m[2] ? '.tar' : '') };
  const s = /^(.*)\.(tgz|tbz|tbz2|txz|tzst)$/.exec(n);
  if (s) return { outer: { tgz: 'gz', tbz: 'bz2', tbz2: 'bz2', txz: 'xz', tzst: 'zst' }[s[2]], tar: true, inner: String(name).slice(0, s[1].length) + '.tar' };
  return null;
}
/** 把压缩包内的路径规范化；危险路径返回 null（.. / 绝对路径 / 盘符 / 控制字符 / 过长） */
function arSafePath(p) {
  p = String(p).replace(/\\/g, '/');
  if (!p || p[0] === '/' || /^[a-zA-Z]:/.test(p) || /[\u0000-\u001f]/.test(p)) return null;
  const parts = [];
  for (const s of p.split('/')) {
    if (s === '' || s === '.') continue;
    if (s === '..' || s.length > 255 || s !== s.trim()) return null;
    parts.push(s);
  }
  return parts.length && parts.length <= AR_LIMITS.depth ? parts.join('/') : null;
}
/** 解析 7z l -slt 的输出 */
function arParseSlt(lines) {
  const out = [];
  let cur = null, started = false;
  const flush = () => { if (cur && cur.Path != null) out.push(cur); cur = null; };
  for (const line of lines.join('\n').split('\n')) {
    if (line.startsWith('----------')) { started = true; continue; }
    if (!started) continue;
    if (!line.trim()) { flush(); continue; }
    const i = line.indexOf(' =');
    if (i < 0) continue;
    const k = line.slice(0, i), v = line.slice(i + 3);
    if (k === 'Path') { flush(); cur = {}; }
    if (cur) cur[k] = v;
  }
  flush();
  return out.map((e) => {
    const attr = e.Attributes || '', mode = e.Mode || '';
    const dir = e.Folder === '+' || /(^|\s)D/.test(attr.split(' ')[0] || '') || /\sd[rwx-]{9}/.test(' ' + attr) || mode[0] === 'd';
    const link = !!e['Symbolic Link'] || !!e['Hard Link'] || /(^|\s)l[rwxsStT-]{9}/.test(attr) || mode[0] === 'l';
    return { raw: e.Path, path: arSafePath(e.Path), dir, link, size: Number(e.Size || 0), packed: Number(e['Packed Size'] || 0), enc: e.Encrypted === '+', m: e.Modified ? Date.parse(e.Modified.slice(0, 19).replace(' ', 'T')) || 0 : 0 };
  });
}
/** 检查待解压的项目；超限时抛错 */
function arCheck(entries, archiveSize, limits) {
  const L = limits || AR_LIMITS;
  if (entries.length > L.entries) throw new Error('项目过多（' + entries.length + '），超过上限 ' + L.entries);
  let total = 0;
  for (const e of entries) {
    if (e.path == null) throw new Error('包含不安全的路径，已拒绝：' + e.raw);
    if (!Number.isFinite(e.size) || e.size < 0) throw new Error('项目大小无效：' + e.raw);
    total += e.size;
  }
  if (total > L.total) throw new Error('解压后共 ' + (total / 1048576).toFixed(0) + ' MB，超过上限 ' + (L.total / 1048576).toFixed(0) + ' MB');
  if (total > L.ratioFloor && archiveSize > 0 && total / archiveSize > L.ratio) throw new Error('压缩比异常（' + Math.round(total / archiveSize) + ' 倍），疑似 ZIP 炸弹，已拒绝');
  return total;
}
/** LZ4 Frame 解码。limit：输出上限 */
function lz4Decode(src, limit) {
  let out = new Uint8Array(Math.min(limit, Math.max(65536, src.length * 3))), n = 0, i = 0;
  const need = (k) => {
    if (n + k <= out.length) return;
    if (n + k > limit) throw new Error('LZ4 解压结果超过上限');
    const bigger = new Uint8Array(Math.min(limit, Math.max(n + k, out.length * 2)));
    bigger.set(out.subarray(0, n)); out = bigger;
  };
  const u32 = (at) => (src[at] | (src[at + 1] << 8) | (src[at + 2] << 16) | (src[at + 3] << 24)) >>> 0;
  let frames = 0;
  while (i + 4 <= src.length) {
    const magic = u32(i); i += 4;
    if ((magic & 0xfffffff0) >>> 0 === 0x184d2a50) { i += 4 + u32(i); continue; }
    if (magic !== 0x184d2204) throw new Error('不是有效的 LZ4 Frame 文件');
    const flg = src[i]; i += 2;
    if (flg >> 6 !== 1) throw new Error('不支持的 LZ4 版本');
    if (flg & 8) i += 8;
    if (flg & 1) throw new Error('不支持带字典的 LZ4');
    i += 1;
    for (;;) {
      if (i + 4 > src.length) throw new Error('LZ4 数据不完整');
      let len = u32(i); i += 4;
      if (!len) break;
      const raw = len >= 0x80000000;
      len &= 0x7fffffff;
      const end = i + len;
      if (end > src.length) throw new Error('LZ4 数据不完整');
      if (raw) { need(len); out.set(src.subarray(i, end), n); n += len; i = end; }
      else {
        while (i < end) {
          const token = src[i++];
          let lit = token >> 4, b;
          if (lit === 15) do { b = src[i++]; lit += b; } while (b === 255);
          need(lit); out.set(src.subarray(i, i + lit), n); n += lit; i += lit;
          if (i >= end) break;
          const off = src[i] | (src[i + 1] << 8); i += 2;
          let ml = token & 15;
          if (ml === 15) do { b = src[i++]; ml += b; } while (b === 255);
          ml += 4;
          if (!off || off > n) throw new Error('LZ4 数据损坏');
          need(ml);
          for (let k = 0; k < ml; k++) { out[n] = out[n - off]; n++; }
        }
      }
      if (flg & 16) i += 4;
    }
    if (flg & 4) i += 4;
    frames++;
  }
  if (!frames) throw new Error('LZ4 数据为空');
  return out.subarray(0, n);
}
