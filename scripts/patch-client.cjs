/* 一次性迁移脚本（0.1.5(b2) → 0.1.6(b1)）：页面端补丁。带断言的精确替换；新逻辑在 src/client/*.js。 */
const fs = require('fs');
const f = __dirname + '/../src/worker.core.js';
let s = fs.readFileSync(f, 'utf8');
function rep(a, b) { const n = s.split(a).length - 1; if (n !== 1) throw new Error('anchor x' + n + ': ' + a.slice(0, 80)); s = s.replace(a, () => b); }
function removeFn(name) {
  const re = new RegExp('\\n(async )?function ' + name + '\\(');
  const m = re.exec(s); if (!m) throw new Error('fn not found ' + name);
  const start = m.index + 1, end = s.indexOf('\n}\n', start);
  s = s.slice(0, start) + s.slice(end + 3);
}
// A. 客户端模块插入点
rep('/* ================= 启动 ================= */', '/*@@CLIENT_MODULES@@*/\n/* ================= 启动 ================= */');
// B. 被新模块取代的旧函数
['runQueue', 'uploadFile', 'uploadChunk', 'paintHead', 'opShare', 'showShareResult', 'openShares'].forEach(removeFn);
// C. 限流识别
rep("      if (x.status === 400 || x.status === 413) er.fatal = true;", "      if (x.status === 400 || x.status === 413) er.fatal = true;\n      if (x.status === 403 || x.status === 429) er.limit = true; // GitHub 限流：全局上传并发会自动降低");
// D. 配置
rep("  if (c.split != null) S.cfg.split = c.split;", "  if (c.split != null) S.cfg.split = c.split;\n  if (c.thumbMode != null) S.cfg.thumbMode = c.thumbMode;");
rep("S.cfg.split = d.split || 3;", "S.cfg.split = d.split || 3; S.cfg.thumbMode = d.thumbMode || 'both';");
// F. 缩略图
rep("  var rec = await thumbRead(it, 'm');\n  if (THUMB_URLS[id] === undefined && rec && rec.n)", "  var cb = await cloudThumb(it); // 1) 云盘\n  if (cb && THUMB_URLS[id] === undefined) {\n    thumbSet(id, cb); GPM.thumb.hit++;\n    if (localOn()) { var nw0 = Date.now(); tPut({ k: tk(it, 'm'), id: it.id, lvl: 'm', b: cb, z: cb.size, a: nw0, c: nw0 }); } // 回填本地\n  }\n  var rec = THUMB_URLS[id] !== undefined ? null : await thumbRead(it, 'm'); // 2) 本地 IndexedDB\n  if (THUMB_URLS[id] === undefined && rec && rec.n)");
rep("async function thumbRead(it, lvl) {\n", "async function thumbRead(it, lvl) {\n  if (!localOn()) return null; // 仅云盘模式：本地不持久保存也不读取\n");
rep("  tPut({ k: tk(it, 'm'), id: it.id, lvl: 'm', b: res.m, z: res.m.size, a: now, c: now });\n  tPut({ k: tk(it, 's'), id: it.id, lvl: 's', u: res.u, b: null, z: (res.u || '').length, a: now, c: now });\n  if (res.l) tPut({ k: tk(it, 'l'), id: it.id, lvl: 'l', b: res.l, z: res.l.size, a: now, c: now });",
  "  if (localOn()) { // 3) 按“缩略图保存位置”分别保存：本地失败不影响云端，云端失败不影响本地\n    tPut({ k: tk(it, 'm'), id: it.id, lvl: 'm', b: res.m, z: res.m.size, a: now, c: now });\n    tPut({ k: tk(it, 's'), id: it.id, lvl: 's', u: res.u, b: null, z: (res.u || '').length, a: now, c: now });\n    if (res.l) tPut({ k: tk(it, 'l'), id: it.id, lvl: 'l', b: res.l, z: res.l.size, a: now, c: now });\n  }\n  cloudEnqueue(it, res);");
rep("    tPut({ k: tk(j.it, 'm'), id: j.it.id, lvl: 'm', b: null, n: 1, exp: now + 14 * 864e5, z: 0, a: now, c: now });", "    if (localOn()) tPut({ k: tk(j.it, 'm'), id: j.it.id, lvl: 'm', b: null, n: 1, exp: now + 14 * 864e5, z: 0, a: now, c: now });\n    THUMB_FAIL[j.it.id] = 1;");
rep("    else { var now = Date.now(); tPut({ k: tk(it, 'l'), id: it.id, lvl: 'l', b: out.l, z: out.l.size, a: now, c: now }); }", "    else thumbPutL(it, out.l);");
rep("  TH.max = max;\n", "  if (U.running) max = 1; // 上传优先：有文件正在上传时缩略图只保留 1 个任务\n  var cfgc = parseInt(ls('gp_thumbconc') || '', 10); if (cfgc >= 1 && cfgc <= 6) max = Math.min(max, cfgc);\n  TH.max = max;\n");
rep("    if (j.kind === 'video' && (TH.vrun >= vcap", "    if (U.running && (j.local || j.kind === 'video' || !j.fis.some(function (f) { return f._near; }))) continue; // 上传期间：只处理可视区域附近的图片 / 音频；视频、远距离、本地补生成全部推迟\n    if (j.kind === 'video' && (TH.vrun >= vcap");
// H. 图片预览：计时 + 解码优先 + 暂停缩略图任务
rep("      var im = el('img', { alt: it.n });", "      var im = el('img', { alt: it.n, decoding: 'async', fetchpriority: 'high' });\n      var tReq = performance.now(), tOpen = GPM.marks['pv:open'] || tReq; TH.hold = (TH.hold || 0) + 1; var held = true, tRun = TH.run;\n      var unhold = function () { if (held) { held = false; TH.hold = Math.max(0, (TH.hold || 1) - 1); thumbPump(); } };\n      cleans.push(unhold);");
rep("      im.onerror = function () { fail('图片加载失败'); };\n      im.src = url; wrap.appendChild(im);", "      im.onerror = function () { unhold(); fail('图片无法加载或解码（文件可能损坏，或浏览器不支持该格式）'); };\n      im.addEventListener('load', function () { unhold(); imgTiming(it, im, url, tOpen, tReq, tRun); });\n      im.src = url; wrap.appendChild(im);");
// G. 设置页
rep("var f = lf.files[0]; lf.value = ''; if (!f) return;", "var f = lf._src || lf.files[0]; lf._src = null; lf.value = ''; if (!f) return;");
rep("    logoActs.appendChild(el('button', { class: 'btn', onclick: function () { lf.click(); } }, icon('upload'), '上传'));", "    logoActs.appendChild(el('button', { class: 'btn', onclick: function () { lf.click(); } }, icon('upload'), '本地上传'));\n    logoActs.appendChild(el('button', { class: 'btn', onclick: function () { logoFromNetdisk(); } }, icon('folder'), '从网盘选择'));\n    logoActs.appendChild(el('button', { class: 'btn', onclick: function () { logoFromUrl(); } }, icon('link'), '图片链接'));");
// filt：高级选项折叠，但搜索时始终可搜到
s = s.replace(/  function filt\(\) \{[\s\S]*?\n  \}\n(?=  sIn\.addEventListener\('input', filt\);)/, `  var advOpen = false;
  function filt() {
    var q = sIn.value.trim().toLowerCase(), terms = q ? q.split(/\\s+/) : [], any = false;
    secs.forEach(function (s) {
      var head = s.h.toLowerCase(), shown = 0;
      s.rows.forEach(function (r) {
        var k = r.dataset.k + ' ' + head, ok = terms.every(function (t) { return k.indexOf(t) >= 0; });
        r.style.display = ok && !(s.adv && !advOpen && !terms.length) ? '' : 'none'; // 高级选项默认折叠；有搜索词时直接显示匹配项
        if (ok) shown++;
      });
      s.el.style.display = shown ? '' : 'none';
      if (shown) any = true;
    });
    empty.style.display = any ? 'none' : '';
  }
`);
if (!s.includes('var advOpen = false;')) throw new Error('filt not replaced');
const rx = /  var sections = \[\n[\s\S]*?\n  \];\n(?=  var head = el\('div', \{ class: 'sh' \})/;
if (!rx.test(s)) throw new Error('sections not found');
s = s.replace(rx, () => `  /* ---- 0.1.6 新增设置控件 ---- */
  var selOpt = function (sel, list) { list.forEach(function (o) { sel.appendChild(el('option', { value: String(o[0]), text: o[1] })); }); return sel; };
  var upSel = selOpt(el('select', { class: 'inp' }), [[1, '1 个（默认）'], [2, '2 个'], [3, '3 个']]); upSel.value = String(getUpFiles());
  upSel.onchange = function () { ls('gp_upfiles', upSel.value); pumpSlots(); if (U.kick) U.kick(); };
  var retSel = selOpt(el('select', { class: 'inp' }), [[0, '不重试'], [1, '1 次'], [2, '2 次'], [3, '3 次（默认）'], [5, '5 次']]); retSel.value = String(getUpRetry());
  retSel.onchange = function () { ls('gp_upretry', retSel.value); };
  var tmSel = selOpt(el('select', { class: 'inp' }), [['both', '云盘和本地（默认）'], ['cloud', '只保存在云盘'], ['local', '只保存在本地']]); tmSel.value = thumbMode();
  tmSel.onchange = async function () {
    var prev = thumbMode(), v = tmSel.value;
    try { var r = await run('正在保存…', function () { return putConfig({ thumbMode: v }); }); absorbCfg(r); toast('缩略图保存位置已更新', 'ok'); onThumbModeChanged(prev, v); showCloudStat(); }
    catch (e) { tmSel.value = prev; }
  };
  var cloudEl = el('div', { class: 'kv', text: '统计中…' });
  function showCloudStat(force) {
    cloudEl.textContent = '统计中…';
    cloudStats(force).then(function (st) { cloudEl.textContent = st ? st.files + ' 个文件 · ' + st.count + ' 张 · ' + (st.bytes / 1048576).toFixed(2) + ' MB' : '无法读取'; });
  }
  showCloudStat();
  var clrLocal = el('button', { class: 'btn', onclick: async function () { await tClear(); thumbReset(); if (S.ready && UI.rows && S.items.length) renderList(false); toast('已清除本设备上的缩略图缓存', 'ok'); } }, icon('trash'), '清除本地');
  var clrCloud = el('button', { class: 'btn', onclick: async function () {
    if (!(await confirmBox('清除云端缩略图', '将删除云盘（GitHub 仓库）中保存的全部缩略图，不会删除任何文件；之后会按需重新生成。', '清除', true))) return;
    try { await clearCloudThumbs(); showCloudStat(true); } catch (e) {}
  } }, icon('trash'), '清除云端');
  var apSw = toggleSwitch(ls('gp_autoplay') !== '0', function (on) { ls('gp_autoplay', on ? '1' : '0'); });
  var pcSel = selOpt(el('select', { class: 'inp' }), [['', '自动（推荐）'], [48, '48 MB'], [96, '96 MB'], [160, '160 MB'], [256, '256 MB']]); pcSel.value = ls('gp_pcache') || '';
  pcSel.onchange = function () { ls('gp_pcache', pcSel.value); };
  var tcSel = selOpt(el('select', { class: 'inp' }), [['', '自动（推荐）'], [1, '1'], [2, '2'], [4, '4']]); tcSel.value = ls('gp_thumbconc') || '';
  tcSel.onchange = function () { ls('gp_thumbconc', tcSel.value); };
  var staleBtn = el('button', { class: 'btn', onclick: async function () { try { var r = await run('正在清理…', function () { return api('thumbs/delete', { json: { stale: true } }); }); CL.man = null; toast('已清理 ' + r.removed + ' 个过期条目', 'ok'); showCloudStat(true); } catch (e) {} } }, '清理');
  var rstBtn = el('button', { class: 'btn', onclick: function () { resetDefaultsFlow(function () { close(); setTimeout(openSettings, 450); }); } }, icon('refresh'), '恢复默认');
  var sections = [
    sec(0, '基础设置',
      row('网站标题', '只显示在浏览器标签页', el('div', { class: 'acts' }, titleInp, el('button', { class: 'btn pri', onclick: saveTitle, text: '保存' })), '标题 浏览器 标签页 title tab'),
      row('网盘名称', '只显示在页面左上角、Logo 右侧', el('div', { class: 'acts' }, nameInp, el('button', { class: 'btn pri', onclick: saveName, text: '保存' })), '名称 左上角 品牌 name'),
      row('网站图标', '三种来源：本地上传 / 从网盘选择 / 图片链接（仅 HTTPS，由服务端下载后裁剪保存到仓库，网站不依赖外部地址）', el('div', { class: 'acts' }, logoBox, logoActs, lf), '图标 logo favicon 徽标 头像 裁剪 旋转 圆形 网盘 链接 url'),
      row('主题', null, seg, '主题 深色 浅色 夜间 暗色 theme'),
      row('缩略图', '在文件列表中显示图片、视频（首帧）和音频封面的缩略图', thSw, '缩略图 预览图 封面 图片 视频 音频 thumbnail')),
    sec(1, '上传与并发',
      row('同时上传文件数', '同时处理的文件个数，最多 3 个（默认 1）；总并发 = 单文件分片并发 × 同时上传文件数，且有上限，遇到 GitHub 限流会自动降低', upSel, '上传 同时 并发 多文件 文件数 队列'),
      row('单文件分片并发', '每个文件内部同时上传的 20 MB 分片数；内存较小的设备建议 1–2（仅本设备）', thSel, '上传 线程 并发 分片 线程数'),
      row('上传失败重试', '单个分片上传失败后的自动重试次数', retSel, '上传 失败 重试 retry'),
      row('分片大小', null, el('div', { class: 'kv', text: '20 MB（固定）' }), '分片 大小')),
    sec(2, '下载与预览',
      row('多文件下载方式', '同时下载的文件数量不超过该值时，分别创建多个下载任务，不打包为压缩包；包含文件夹时仍会打包', splitSel, '下载 打包 压缩包 zip 拆分 多个 文件 数量'),
      row('预览缓存线程数', '预览音频 / 视频时的多线程下载缓存，减少卡顿（仅本设备）', ptSel, '预览 播放 音频 视频 缓存 多线程 卡顿 加载'),
      row('预览时自动播放', '打开视频 / 音频预览后自动开始播放（被浏览器拦截时会显示“点击播放”）', apSw, '自动播放 视频 播放 autoplay')),
    sec(3, '缩略图与存储',
      row('缩略图保存位置', '生成缩略图后保存到哪里。读取顺序固定为：云盘 → 本地 → 重新生成。云盘缩略图可在不同设备间共享', tmSel, '缩略图 保存 位置 云盘 云端 本地 cloud local'),
      row('云端缩略图容量', '云盘（GitHub 仓库 .gitpan/thumbs）中的缩略图，不计入文件列表和文件夹大小', cloudEl, '云端 缩略图 容量 空间 用量'),
      cacheRow,
      row('清除缩略图', '清除本设备缓存，或清除云盘中的全部缩略图（均不会删除任何文件，之后按需重新生成）', el('div', { class: 'acts' }, clrLocal, clrCloud), '清除 缩略图 清理 缓存 云端 本地'),
      row('GitHub 仓库', null, repoEl, '仓库 github repo'),
      row('已存储', null, statEl, '容量 用量 文件 大小')),
    sec(4, '账户与恢复',
      row('恢复默认设置', '把站点设置和本设备偏好恢复为默认值。不会删除任何文件、分享记录，也不会修改 Token', rstBtn, '恢复 默认 重置 reset'),
      row('退出登录', '退出后需要重新输入密码', el('button', { class: 'btn', onclick: async function () { await fetch('/api/logout', { method: 'POST' }); close(); showLogin(); } }, icon('logout'), '退出'), '退出 登录 logout 账户 密码')),
    sec(5, '高级选项',
      row('播放器缓存上限', '视频播放器的内存块缓存上限；自动 = 按设备内存（页面内存紧张时会自动缩小）', pcSel, '高级 播放器 缓存 内存 参数 cache'),
      row('缩略图任务并发上限', '同时生成缩略图的最大任务数；上传进行时始终降为 1', tcSel, '高级 缩略图 并发 cpu 内存 任务'),
      row('清理过期云端缩略图', '删除算法版本过期或源文件已变化 / 不存在的云端缩略图条目', staleBtn, '高级 云端 过期 清理 缩略图 stale'),
      diagRow,
      row('版本', null, el('div', { class: 'kv', text: VER }), '高级 版本 version 诊断 调试 实验'))
  ];
  secs[secs.length - 1].adv = true;
  (function () {
    var h3 = secs[secs.length - 1].el.querySelector('h3'); h3.style.cursor = 'pointer'; h3.title = '展开 / 折叠';
    var paint = function () { h3.textContent = '高级选项 ' + (advOpen ? '▾' : '▸') + '（不常用的网络、缓存、诊断参数）'; };
    h3.onclick = function () { advOpen = !advOpen; paint(); filt(); }; paint(); filt();
  })();
`);
// 诊断：图片打开耗时
rep("async function gpDiag() {", "async function gpDiag() { return (await gpDiag0()) + imgDiagText(); }\nasync function gpDiag0() {");
fs.writeFileSync(f, s);
console.log('client patch ok');
