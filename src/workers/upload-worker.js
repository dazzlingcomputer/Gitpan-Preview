/* ================= 上传 Web Worker：Base64 编码（REST）与 PACK 构造（Smart HTTP） =================
 * 构建时前面会拼接 shared/pack.js。 */
self.onmessage = async (e) => {
  const q = e.data;
  try {
    if (q.op === 'b64') {
      const PIECE = 3 * 1024 * 1024, parts = [];
      for (let p = 0; p < q.blob.size; p += PIECE) parts.push(new Blob([b64Bytes(new Uint8Array(await q.blob.slice(p, p + PIECE).arrayBuffer()))]));
      self.postMessage({ id: q.id, blob: new Blob(parts) });
    } else if (q.op === 'pack') {
      const data = [];
      for (const b of q.blobs) data.push(new Uint8Array(await b.arrayBuffer()));
      const r = await gpBuildPush(q.ref, data);
      self.postMessage({ id: q.id, blob: new Blob(r.parts), shas: r.shas, commit: r.commit });
    }
  } catch (err) {
    self.postMessage({ id: q.id, error: String((err && err.message) || err) });
  }
};
