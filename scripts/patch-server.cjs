/* 一次性迁移脚本（0.1.5(b2) → 0.1.6(b1)）：对 src/worker.core.js 做带断言的精确替换。已保留在仓库中便于审计。 */
const fs = require('fs');
const f = __dirname + '/../src/worker.core.js';
let s = fs.readFileSync(f, 'utf8');
function rep(a, b, all) {
  const n = s.split(a).length - 1;
  if (n < 1 || (!all && n !== 1)) throw new Error('anchor x' + n + ': ' + a.slice(0, 70));
  s = s.split(a).join(b);
}
rep("const VERSION = '0.1.5(b2)';", "const VERSION = '0.1.6(b1)';");
rep(" * Gitpan 0.1.5(b2)", " * Gitpan 0.1.6(b1)");
rep("var VER = '0.1.5(b2)';", "var VER = '0.1.6(b1)';");
rep("版本0.1.5(b2)</div>", "版本0.1.6(b1)</div>");
rep('<script src="/gp-player.js"></script>', '<script src="/gp-qr.js"></script>\n<script src="/gp-player.js"></script>');
rep("const P_LOGO = '.gitpan/logo.bin'; // 站点 Logo", "const P_LOGO = '.gitpan/logo.bin'; // 站点 Logo\n// 0.1.6：.gitpan/thumbs.json + .gitpan/thumbs/**（云端缩略图，见 src/server/thumbs-cloud.js）");
// 服务端模块（与核心共享作用域，由 scripts/build-worker.mjs 内联）
rep("const ROUTES = {", "/*@@SERVER_MODULES@@*/\nconst ROUTES = {");
rep("  'POST share/check': apiShareCheck,\n  'GET config'", "  'POST share/check': apiShareCheck,\n  'POST share/direct': apiDirectCreate,\n  'POST share/update': apiShareUpdate,\n  'GET thumbs/manifest': apiThumbManifest,\n  'GET thumb': apiThumbGet,\n  'PUT thumbs/batch': apiThumbBatch,\n  'POST thumbs/delete': apiThumbDelete,\n  'POST logo/fetch': apiLogoFetch,\n  'GET config'");
// 播放器 / 二维码 / 音频 worklet 资源
rep("    if (url.pathname === '/gp-player.js') {", `    if (url.pathname.startsWith('/d/')) {
      if (missingEnv(env).length) return plain(500, '服务尚未配置');
      try { return await directDownload(request, env, ctx, url); } catch (err) { return plain(err instanceof HttpError ? err.status : 502, err instanceof HttpError ? err.message : '读取失败，请稍后重试', err.headers); }
    }
    const asset = ASSETS[url.pathname];
    if (asset) {
      return new Response(asset, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' } });
    }
    if (url.pathname === '/gp-player.js') {`);
rep("const LEGACY_PLAYER_JS = /*@@LEGACY_PLAYER_JS@@*/\"\";", "const LEGACY_PLAYER_JS = /*@@LEGACY_PLAYER_JS@@*/\"\";\nconst QR_JS = /*@@QR_JS@@*/\"\";\nconst AUDIO_WORKLET_JS = /*@@AUDIO_WORKLET_JS@@*/\"\";\nconst ASSETS = { '/gp-player-legacy.js': LEGACY_PLAYER_JS, '/gp-qr.js': QR_JS, '/gp-audio-worklet.js': AUDIO_WORKLET_JS };");
// 删除文件：同一提交内清理云端缩略图
rep("    ids.forEach(kill);\n    return { shares: hits.length, files };", "    ids.forEach(kill);\n    await thumbsPurgeTx(R.env, tx, files, false); // 0.1.6：云端缩略图随文件一起清理\n    return { shares: hits.length, files };");
// 站点配置
rep("    split: SPLITS.includes(cfg.split) ? cfg.split : 3,\n  };", "    split: SPLITS.includes(cfg.split) ? cfg.split : 3,\n    thumbMode: ['cloud', 'local', 'both'].includes(cfg.thumbMode) ? cfg.thumbMode : 'both', // 0.1.6：旧配置缺少该字段时默认“云盘 + 本地”\n    cfgVer: 2,\n  };");
rep("    if ('split' in b) cfg.split = Number(b.split);\n    tx.skipIndex", "    if ('split' in b) cfg.split = Number(b.split);\n    if ('thumbMode' in b) cfg.thumbMode = b.thumbMode;\n    if (b.reset === 'site') { delete cfg.thumbs; delete cfg.split; delete cfg.thumbMode; } // 恢复默认：只重置偏好类字段，不动标题 / 名称 / 图标以外的数据\n    cfg.cfgVer = 2; // 可重复执行的迁移：缺失字段只在读取时补默认值，这里仅标记版本\n    tx.skipIndex");
rep("  if ('split' in b && !SPLITS.includes(Number(b.split))) throw new HttpError(400, '下载拆分数量无效');", "  if ('split' in b && !SPLITS.includes(Number(b.split))) throw new HttpError(400, '下载拆分数量无效');\n  if ('thumbMode' in b && !['cloud', 'local', 'both'].includes(b.thumbMode)) throw new HttpError(400, '缩略图保存位置无效');");
// 分享：列表 / 普通分享入口排除直链
rep("        id: s.id, title: s.title, code: s.code || '', created: s.created, exp: s.exp || 0,", "        id: s.id, type: s.type === 'direct' ? 'direct' : 'normal', path: s.type === 'direct' ? directPath(s) : undefined, title: s.title, code: s.code || '', created: s.created, exp: s.exp || 0,\n        size: s.type === 'direct' && alive[0] ? alive[0].s : undefined,");
rep("  if (!s) throw new HttpError(404, '分享不存在或已被取消');\n  if (s.exp && s.exp < Date.now()) throw new HttpError(410, '分享已过期');", "  if (!s || s.type === 'direct') throw new HttpError(404, '分享不存在或已被取消'); // 直链只能通过 /d/ 访问\n  if (s.exp && s.exp < Date.now()) throw new HttpError(410, '分享已过期');");
// 上游读取耗时 / 速度
rep("  reasons: {}, // 回退", "  upMs: 0, upReqN: 0, upWin: [], // 0.1.6：上游读取耗时与速率（只统计成功读完的上游 Range 请求）\n  reasons: {}, // 回退");
rep("      const up = await openUpstream(env, branch, e.id, ci, rs, re, clen, run.ac.signal, rq);", "      const tUp = Date.now();\n      const up = await openUpstream(env, branch, e.id, ci, rs, re, clen, run.ac.signal, rq);\n      const ttfbUp = Date.now() - tUp;\n      let upB = 0;");
rep("      await drain(up.res, up.skip, reEff - rs + 1, (v) => {\n        let o = 0;", "      await drain(up.res, up.skip, reEff - rs + 1, (v) => {\n        upB += v.length;\n        let o = 0;");
rep("      // 3) 写入 L2：只写完整、对齐的 1MB 单位（写入失败不影响本次响应）", "      { // 真实上游下载耗时 / 吞吐（含首字节时间）；只在完整读完后记录\n        const dt = Math.max(1, Date.now() - tUp);\n        mstat.upMs += dt; mstat.upReqN++;\n        mstat.upWin.push([Date.now(), upB, dt, ttfbUp]);\n        if (mstat.upWin.length > 120) mstat.upWin.shift();\n        if (rq) { rq.upN = (rq.upN || 0) + 1; rq.upMs = (rq.upMs || 0) + dt; rq.upB = (rq.upB || 0) + upB; rq.upT = Math.max(rq.upT || 0, ttfbUp); }\n      }\n      // 3) 写入 L2：只写完整、对齐的 1MB 单位（写入失败不影响本次响应）");
rep("      const { readable, writable } = new FixedLengthStream(len);\n      ctx.waitUntil(writeRange(env, plan, writable, rq, len));", "      if (rq.upN) h['X-Gp-Up'] = 'n=' + rq.upN + ';b=' + rq.upB + ';ms=' + rq.upMs + ';ttfb=' + rq.upT; // 上游（Worker→GitHub）真实耗时，缓存命中时没有此头\n      const { readable, writable } = new FixedLengthStream(len);\n      ctx.waitUntil(writeRange(env, plan, writable, rq, len));");
rep("    bytes: { upstreamReceivedBytes:", "    upstreamSpeed: (() => { // 最近 30 秒内单个上游请求的平均吞吐（字节/秒）；没有样本时为 null\n      const now = Date.now(), w = mstat.upWin.filter((x) => now - x[0] < 30000);\n      const b = w.reduce((a, x) => a + x[1], 0), ms = w.reduce((a, x) => a + x[2], 0);\n      let peak = 0; for (const x of mstat.upWin) peak = Math.max(peak, x[1] / x[2] * 1000);\n      return { samples: w.length, avgBps: ms ? Math.round(b / ms * 1000) : null, peakBps: Math.round(peak) || null, totalMs: mstat.upMs, reqs: mstat.upReqN, ttfbMs: w.length ? Math.round(w.reduce((a, x) => a + x[3], 0) / w.length) : null };\n    })(),\n    bytes: { upstreamReceivedBytes:");
// SW：网络 / 缓存统计
rep("var SWV = 3;", "var SWV = 4;");
rep("var net = { kbps: 0, fails: 0, ok: 0 };", "var net = { kbps: 0, fails: 0, ok: 0 };\n/* 0.1.6 网络统计：rx = Worker→浏览器（含 Worker 缓存命中，仍然经过用户网络）；up = Worker→GitHub（来自 X-Gp-Up，缓存命中没有）；cache = 直接从 SW 内存缓存读出（不是网络流量） */\nvar nw = { rx: [], up: [], cache: [], rxB: 0, upB: 0, upMs: 0, cacheB: 0, peakRx: 0 };\nfunction nwPush(a, x) { a.push(x); if (a.length > 300) a.shift(); }\nfunction nwSample(b, ms, xup, xc) {\n  var t = Date.now(); nw.rxB += b; nwPush(nw.rx, [t, b, ms]);\n  var r = b / Math.max(1, ms) * 1000; if (r > nw.peakRx && b >= 256 * 1024) nw.peakRx = r;\n  var m = xc !== 'hit' && xup && /b=(\\d+);ms=(\\d+)/.exec(xup);\n  if (m) { nw.upB += +m[1]; nw.upMs += +m[2]; nwPush(nw.up, [t, +m[1], +m[2]]); }\n}\nfunction nwRate(a, win) { var now = Date.now(), b = 0, ms = 0; for (var i = a.length - 1; i >= 0 && now - a[i][0] < win; i--) { b += a[i][1]; ms += a[i][2]; } return { b: b, ms: ms, n: 0 }; }\nfunction nwSnap() {\n  var now = Date.now(), o = { rxB: nw.rxB, upB: nw.upB, cacheB: nw.cacheB, peakRx: Math.round(nw.peakRx) };\n  function span(a, win) { var b = 0, first = now, n = 0; for (var i = a.length - 1; i >= 0 && now - a[i][0] < win; i--) { b += a[i][1]; first = Math.min(first, a[i][0] - (a[i][2] || 0)); n++; } return { b: b, n: n, s: Math.max(0.5, (now - first) / 1000) }; }\n  var r2 = span(nw.rx, 2500), r10 = span(nw.rx, 10000), c2 = span(nw.cache, 2500);\n  o.rxNow = r2.n ? Math.round(r2.b / r2.s) : null; o.rxAvg = r10.n ? Math.round(r10.b / r10.s) : null;\n  var u = nwRate(nw.up, 15000); o.upAvg = u.ms ? Math.round(u.b / u.ms * 1000) : null; o.cacheNow = c2.n ? Math.round(c2.b / c2.s) : null;\n  o.rxN = nw.rx.length; return o;\n}");
rep("    if (e.state === 'done') { st.hit++; if (hold && e.wasPf) { st.pfHit++; e.wasPf = false; } }", "    if (e.state === 'done') { st.hit++; if (hold && e.wasPf) { st.pfHit++; e.wasPf = false; } if (hold) { nw.cacheB += e.size; nwPush(nw.cache, [Date.now(), e.size, 1]); } }");
rep("      var xc = r.headers.get('X-Gp-Cache'); tr.cache = xc || '';", "      var xc = r.headers.get('X-Gp-Cache'); tr.cache = xc || '';\n      nwSample(buf.length, ms, r.headers.get('X-Gp-Up'), xc);");
rep("    kbps: Math.round(net.kbps), conc: effConc(),", "    kbps: Math.round(net.kbps), conc: effConc(), net: nwSnap(),");
fs.writeFileSync(f, s);
console.log('ok', s.length);
