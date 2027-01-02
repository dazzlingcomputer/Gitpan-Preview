/* 浏览器端到端测试（真实 Chromium + 构建后的 worker.js + 本地 GitHub 模拟器）
 * PLAYWRIGHT=/path/to/node_modules/playwright node test/e2e.mjs [upload,archive,compress,ui] */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { startHost, ENV } from './host.mjs';

const require = createRequire(import.meta.url);
const { chromium, devices } = require(process.env.PLAYWRIGHT || 'playwright');
const root = path.resolve(import.meta.dirname, '..');
const groups = (process.argv[2] || 'upload,archive,compress,ui,share').split(',');
const W = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-e2e-'));
const shots = process.env.SHOTS || path.join(W, 'shots');
fs.mkdirSync(shots, { recursive: true });
let failed = 0;
const results = [];
let afterStep = async () => {};
async function step(name, fn) {
  const t = Date.now();
  try { const info = await fn(); results.push('ok - ' + name + (info ? ' · ' + info : '') + ' (' + (Date.now() - t) + 'ms)'); }
  catch (e) { failed++; results.push('NOT OK - ' + name + ' :: ' + String(e.message || e).split('\n').slice(0, 3).join(' | ')); }
  console.log(results[results.length - 1]);
  await afterStep().catch(() => {});
}
const assert = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const h = await startHost();
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, acceptDownloads: true, serviceWorkers: 'block' });
/* 测试钩子：去掉页面脚本外层的立即执行函数，让内部状态可读；CSP 等响应头保持原样 */
const unwrap = (c) => c.route((u) => u.pathname === '/', async (route) => {
  const res = await route.fetch();
  const body = (await res.text()).replace("<script>\n(function () {\n'use strict';\n", '<script>\n').replace('\n})();\n</script>', '\n</script>');
  await route.fulfill({ response: res, body });
});
await unwrap(ctx);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push(m.text()); });
await page.goto(h.base);
await page.evaluate((pw) => fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) }), ENV.PASSWORD);
await page.reload();
await page.waitForFunction(() => window.S && S.ready);

const req = async (p, opt) => (await page.request.fetch(h.base + '/api/' + p, opt)).json();
const list = async (dir = 'root') => (await req('list?dir=' + dir)).items;
const download = async (id) => Buffer.from(await (await page.request.fetch(h.base + '/api/file?dl=1&id=' + id)).body());
async function walk(dir, prefix = '') {
  const out = {};
  for (const x of await list(dir)) {
    if (x.t === 'd') Object.assign(out, await walk(x.id, prefix + x.n + '/'));
    else out[prefix + x.n] = { id: x.id, s: x.s };
  }
  return out;
}
const findDir = async (name, parent = 'root') => (await list(parent)).find((x) => x.n === name);
const mkdir = async (name, parent = 'root') => (await req('mkdir', { method: 'POST', data: { name, parent } })).id;
const goDir = async (id) => { await page.evaluate((i) => go(i), id); await page.waitForFunction((i) => S.dir === i && S.mode === 'dir', id); await page.waitForTimeout(300); };
const waitUploads = () => page.waitForFunction(() => !U.running && U.tasks.length && U.tasks.every((t) => t.status === 'ok' || t.status === 'err'), null, { timeout: 90000 });
async function uploadDir(dirId, files) {
  await goDir(dirId);
  await page.locator('input[type=file]:not([webkitdirectory])').first().setInputFiles(files);
  await waitUploads();
  const bad = await page.evaluate(() => U.tasks.filter((t) => t.status === 'err').map((t) => t.name + ':' + t.err));
  assert(!bad.length, bad.join(';'));
  await page.evaluate(() => { U.tasks = []; UI.ub.classList.remove('show'); });
}
const local = (name, buf) => { const p = path.join(W, name); fs.writeFileSync(p, buf); return p; };
const setMode = (m) => page.evaluate(async (v) => { absorbCfg(await putConfig({ upMode: v })); }, m);

if (groups.includes('upload')) {
  for (const mode of ['rest', 'smart']) {
    await step('上传 ' + mode + '：45MB（3 分片）+ 8 个小文件，SHA-256 一致', async () => {
      await setMode(mode);
      const dir = await mkdir('up-' + mode);
      const files = [local(mode + '-big.bin', crypto.randomBytes(45 * 1048576))];
      for (let i = 0; i < 8; i++) files.push(local(mode + '-s' + i + '.txt', crypto.randomBytes(2000 + i)));
      const before = { ...h.github.stats.byRoute };
      await uploadDir(dir, files);
      const got = await walk(dir);
      for (const f of files) assert(sha(await download(got[path.basename(f)].id)) === sha(fs.readFileSync(f)), '内容不一致 ' + f);
      const diff = (k) => (h.github.stats.byRoute[k] || 0) - (before[k] || 0);
      const rp = diff('POST github.com/o/r.git/git-receive-pack'), bp = diff('POST api.github.com/repos/o/r/git/blobs');
      assert(mode === 'rest' ? rp === 0 && bp === 11 : bp === 0 && rp >= 4, '通道不符 blob=' + bp + ' receive-pack=' + rp);
      if (mode === 'smart') assert((await h.github.git(['for-each-ref', 'refs/gitpan'])) !== undefined);
      return 'blob POST ' + diff('POST api.github.com/repos/o/r/git/blobs') + '，receive-pack ' + diff('POST github.com/o/r.git/git-receive-pack') + '，提交 ' + diff('POST api.github.com/repos/o/r/git/commits');
    });
  }
  await step('失败恢复：分片中途持续失败 → 重试只补传缺失分片', async () => {
    await setMode('rest');
    await page.evaluate(async () => { absorbCfg(await putConfig({ upRetry: 0 })); ls('gp_threads', '1'); });
    const dir = await mkdir('resume');
    const file = local('resume.bin', crypto.randomBytes(50 * 1048576));
    let posts = 0;
    h.github.stats.fail = (m, u) => (m === 'POST' && u.pathname.endsWith('/git/blobs') && ++posts >= 3 ? 500 : 0);
    await goDir(dir);
    await page.locator('input[type=file]:not([webkitdirectory])').first().setInputFiles([file]);
    await waitUploads();
    assert((await page.evaluate(() => U.tasks[0].status)) === 'err', '应当失败');
    h.github.stats.fail = null;
    const before = h.github.stats.byRoute['POST api.github.com/repos/o/r/git/blobs'];
    const t0 = Date.now();
    await page.evaluate(() => { U.tasks[0].status = 'wait'; runQueue(); });
    await waitUploads();
    const ms = Date.now() - t0;
    const sent = h.github.stats.byRoute['POST api.github.com/repos/o/r/git/blobs'] - before;
    const got = await walk(dir);
    assert(sha(await download(got['resume.bin'].id)) === sha(fs.readFileSync(file)));
    assert(sent === 1, '应只补传 1 个分片，实际 ' + sent);
    await page.evaluate(async () => { absorbCfg(await putConfig({ upRetry: 'auto' })); localStorage.removeItem('gp_threads'); U.tasks = []; UI.ub.classList.remove('show'); });
    return '恢复耗时 ' + ms + 'ms，仅补传 1/3';
  });
  await step('自动模式：Smart HTTP 不可用时使用 REST；测速按钮流程可运行', async () => {
    await setMode('auto');
    assert((await page.evaluate(() => upChannel(false))) === 'rest');
    const r = await page.evaluate(() => runTransportBench(() => {}));
    assert(r.probe.ok, r.probe.error);
    assert(r.bench.restLarge > 0 && r.bench.smartLarge > 0 && !r.bench.failed);
    await page.evaluate(() => putConfig({ upBench: null }).then(absorbCfg));
    return '本地模拟器数值（不代表 GitHub）：REST ' + r.bench.restLarge + ' / Smart ' + r.bench.smartLarge + ' MB/s';
  });
}

const fx = path.join(W, 'fx');
if (groups.includes('archive')) {
  execFileSync('bash', [path.join(root, 'test/make-fixtures.sh'), fx]);
  const srcFiles = {};
  const scan = (d, p = '') => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) scan(path.join(d, e.name), p + e.name + '/'); else srcFiles[p + e.name] = sha(fs.readFileSync(path.join(d, e.name))); } };
  scan(path.join(fx, 'src'));
  const dir = await mkdir('archives');
  await setMode('rest');
  await uploadDir(dir, fs.readdirSync(fx).filter((n) => n !== 'src').map((n) => path.join(fx, n)));

  const open = async (name) => {
    await goDir(dir);
    await page.locator('.rows .row', { has: page.locator('.n', { hasText: new RegExp('^' + name.replace(/\./g, '\\.') + '$') }) }).locator('.nm').click();
    await page.waitForSelector('.pv.arx');
  };
  const ready = async (password) => {
    for (let i = 0; i < 2; i++) {
      await page.waitForFunction(() => document.querySelector('.arx-row, .arx-list .empty, input[type=password]'), null, { timeout: 30000 });
      if (!(await page.locator('input[type=password]').count())) break;
      assert(password, '意外的密码提示');
      await page.fill('input[type=password]', password);
      await page.keyboard.press('Enter');
      await page.waitForSelector('input[type=password]', { state: 'detached' });
    }
    const err = await page.locator('.arx-list .empty').count();
    assert(!err, await page.locator('.arx-list').innerText());
  };
  const close = async () => { await page.evaluate(() => { MASKS.slice().reverse().forEach((m) => m.close()); }); await page.waitForTimeout(350); };
  afterStep = async () => { await close(); await page.evaluate(() => { document.getElementById('toasts').innerHTML = ''; }); };
  async function extractAll(name, password) {
    await open(name);
    await ready(password);
    await page.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
    await page.getByRole('button', { name: '解压全部' }).click();
    await page.getByRole('button', { name: '解压到此处' }).waitFor();
    const out = await mkdir('x-' + name);
    await page.getByRole('button', { name: '解压到此处' }).click(); // 先解到根目录下的同名子文件夹
    if (password) {
      await page.waitForFunction(() => document.querySelector('input[type=password]') || /已解压/.test(document.getElementById('toasts').textContent));
      if (await page.locator('input[type=password]').count()) { await page.fill('input[type=password]', password); await page.keyboard.press('Enter'); }
    }
    await page.waitForFunction(() => [...document.querySelectorAll('.toast, [class*=toast]')].some((t) => /已解压 \d+ 个文件/.test(t.textContent)), null, { timeout: 45000 });
    const stem = name.replace(/(\.tar)?\.[^.]+$/i, '');
    const made = await findDir(stem);
    assert(made, '未找到解压目录 ' + stem);
    const got = await walk(made.id);
    for (const v of Object.values(got)) v.data = await download(v.id);
    await req('delete', { method: 'POST', data: { ids: [made.id, out], permanent: true } });
    await close();
    return got;
  }
  const sameTree = async (got, want) => {
    for (const [p, s] of Object.entries(want)) {
      assert(got[p], '缺少 ' + p + '，实际：' + Object.keys(got).join(','));
      const d = got[p].data;
      assert(sha(d) === s, '内容不同 ' + p + ' size=' + d.length + ' head=' + d.subarray(0, 16).toString('hex'));
    }
  };
  const full = process.env.ONLY ? process.env.ONLY.split(',') : ['a.zip', 'a.7z', 'a.tar', 'a.tar.gz', 'b.tgz', 'a.tar.bz2', 'a.tar.xz', 'a.tar.zst', 'a.tar.lz4', 'a.cpio', 'a.iso'];
  for (const name of full) await step('浏览 + 完整解压 ' + name, async () => { await sameTree(await extractAll(name), srcFiles); });
  await step('浏览 + 完整解压 a.cab', async () => { await sameTree(await extractAll('a.cab'), { '说明.txt': srcFiles['说明.txt'], 'img.png': srcFiles['img.png'], '目录/data.bin': srcFiles['目录/data.bin'] }); });
  await step('加密 ZIP（输入密码）', async () => { await sameTree(await extractAll('enc.zip', 'pass123'), srcFiles); });
  await step('AES-256 加密 ZIP', async () => { await sameTree(await extractAll('aes.zip', 'pass123'), srcFiles); });
  await step('加密 7Z（文件名加密）', async () => { await sameTree(await extractAll('enc.7z', 'pass123'), srcFiles); });
  for (const ext of ['gz', 'bz2', 'xz', 'zst', 'lz4']) await step('单文件 ' + ext, async () => { const got = await extractAll('one.txt.' + ext); const v = Object.values(got); assert(v.length === 1 && sha(v[0].data) === srcFiles['说明.txt'], JSON.stringify(Object.keys(got))); });
  await step('ZIP64 项目', async () => { const got = await extractAll('zip64.zip'); assert(got['大/zip64.txt'].data.toString() === 'zip64 entry'); });
  for (const name of ['rar4.rar', 'rar5.rar', 'rar5-stored.rar', 'lh7.lzh', 'header0.lzh']) {
    await step('浏览 + 解压 ' + name + '（libarchive 测试样本，与系统 7z 对比）', async () => {
      const ref = path.join(W, 'ref-' + name);
      try { execFileSync('7z', ['x', '-y', '-o' + ref, path.join(fx, name)], { stdio: 'ignore' }); } catch { /* p7zip 可能缺 rar 模块 */ }
      const got = await extractAll(name);
      assert(Object.keys(got).length > 0, '没有解出文件');
      let cmp = 0;
      for (const [p, v] of Object.entries(got)) { const f = path.join(ref, p); if (fs.existsSync(f) && fs.statSync(f).isFile() && fs.statSync(f).size === v.s) { assert(sha(v.data) === sha(fs.readFileSync(f)), p); cmp++; } }
      return Object.keys(got).length + ' 个文件，其中 ' + cmp + ' 个与系统 7z 逐字节一致';
    });
  }
  await step('加密 RAR5：提示输入密码，错误密码被拒绝', async () => {
    await open('rar5-enc.rar');
    await page.waitForFunction(() => document.querySelector('.arx-row, input[type=password]'), null, { timeout: 20000 });
    if (await page.locator('.arx-row').count()) await page.locator('.arx-row').last().click();
    await page.waitForSelector('input[type=password]', { timeout: 15000 });
    await page.fill('input[type=password]', 'wrong');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /密码错误/.test(document.body.innerText), null, { timeout: 15000 });
    await close();
  });
  await step('预览（文本 / 图片复用现有预览器）、目录浏览、搜索', async () => {
    await open('a.zip'); await ready();
    await page.locator('.arx-row', { hasText: '说明.txt' }).click();
    await page.waitForFunction(() => /你好，压缩包/.test(document.body.innerText), null, { timeout: 15000 });
    await page.screenshot({ path: path.join(shots, 'archive-preview.png') });
    await page.evaluate(() => MASKS[MASKS.length - 1].close()); await page.waitForTimeout(350);
    await page.locator('.arx-row', { hasText: 'img.png' }).click();
    await page.waitForFunction(() => { const i = document.querySelector('.pvc img:not(.ph)'); return i && i.naturalWidth === 8; }, null, { timeout: 15000 });
    await page.evaluate(() => MASKS[MASKS.length - 1].close()); await page.waitForTimeout(350);
    await page.locator('.arx-row', { hasText: '目录' }).click();
    assert((await page.locator('.arx-row').count()) === 2);
    await page.fill('.arx input[type=search]', 'code');
    assert((await page.locator('.arx-row').count()) === 1);
    await page.screenshot({ path: path.join(shots, 'archive.png') });
    await page.fill('.arx input[type=search]', '');
    const dl = page.waitForEvent('download');
    await page.locator('.arx-row input[type=checkbox]').last().check();
    await page.getByRole('button', { name: '下载所选' }).click();
    assert((await dl).suggestedFilename().length > 0);
    await close();
  });
  await step('安全：路径穿越 / 符号链接被屏蔽，“解压全部”拒绝', async () => {
    await open('evil.zip'); await ready();
    assert(/2 个不安全项目/.test(await page.locator('.arx-info').first().innerText()), await page.locator('.arx-info').first().innerText());
    await page.getByRole('button', { name: '解压全部' }).click();
    await page.waitForFunction(() => /不安全路径/.test(document.body.innerText));
    await close();
  });
  await step('安全：ZIP 炸弹（150MB 零字节）被拒绝', async () => {
    await open('bomb.zip'); await ready();
    await page.getByRole('button', { name: '解压全部' }).click();
    await page.getByRole('button', { name: '解压到此处' }).click();
    await page.waitForFunction(() => /压缩比异常/.test(document.body.innerText), null, { timeout: 20000 });
    await close();
  });
  await step('ZIP 目录浏览只用 Range 读取', async () => {
    let bytes = 0, reqs = 0;
    const on = async (r) => { if (r.url().includes('/api/file')) { reqs++; bytes += +(await r.allHeaders())['content-length'] || 0; } };
    ctx.on('response', on);
    const before = h.github.stats.bytesOut;
    await open('large.zip'); await ready();
    ctx.off('response', on);
    const read = h.github.stats.bytesOut - before;
    await close();
    assert(read < 8 * 1048576, '读取了 ' + read);
    return '30MB 的 ZIP，浏览时 Worker 从上游读取 ' + (read / 1048576).toFixed(1) + ' MB';
  });
}

afterStep = async () => {};

if (groups.includes('compress')) {
  const dir = await mkdir('czsrc');
  const sub = await mkdir('资料 夹', dir);
  await mkdir('空目录', sub);
  const a = local('甲.txt', '甲的内容\n'.repeat(5000)), b = local('b.bin', crypto.randomBytes(21 * 1048576)), c = local('c.txt', 'ccc');
  await setMode('rest');
  await uploadDir(dir, [a, b]);
  await uploadDir(sub, [c]);
  const want = { '甲.txt': sha(fs.readFileSync(a)), 'b.bin': sha(fs.readFileSync(b)), '资料 夹/c.txt': sha(fs.readFileSync(c)) };
  for (const fmt of ['zip', '7z', 'tar', 'tar.gz', 'tar.bz2', 'tar.xz']) {
    await step('在线压缩 ' + fmt + '（文件 + 文件夹，系统工具校验）', async () => {
      await goDir(dir);
      await page.evaluate(() => { while (MASKS.length) MASKS[MASKS.length - 1].close(); S.sel = new Set(S.items.filter((x) => !x.n.startsWith('out-')).map((x) => x.id)); syncSel(); });
      await page.waitForTimeout(400);
      await page.locator('.rows .row').first().click({ button: 'right' });
      await page.getByRole('menuitem', { name: '压缩…' }).click();
      await page.screenshot({ path: path.join(shots, 'dlg.png') });
      await page.fill('.cz input[type=text]', 'out-' + fmt);
      await page.locator('.cz select[aria-label=压缩格式]').waitFor({ state: 'attached' });
      await page.evaluate((f) => { const s = document.querySelector('.cz select[aria-label=压缩格式]'); s.value = f; s.onchange(); }, fmt);
      await page.waitForTimeout(450);
      await page.screenshot({ path: path.join(shots, 'dlg.png') });
      await page.getByRole('button', { name: '开始压缩' }).click();
      const name = 'out-' + fmt + '.' + fmt;
      await page.waitForFunction((n) => S.items.some((x) => x.n === n), name, { timeout: 60000 });
      const item = (await list(dir)).find((x) => x.n === name);
      const file = local(name, await download(item.id)), out = path.join(W, 'unz-' + fmt);
      fs.mkdirSync(out);
      if (fmt === 'zip') execFileSync('unzip', ['-q', file, '-d', out], { env: { ...process.env, LANG: 'C.UTF-8' } });
      else if (fmt === '7z') execFileSync('7z', ['x', '-y', '-o' + out, file], { stdio: 'ignore' });
      else execFileSync('tar', ['-xf', file, '-C', out]);
      for (const [p, s] of Object.entries(want)) assert(fs.existsSync(path.join(out, p)) && sha(fs.readFileSync(path.join(out, p))) === s, '缺失或不同：' + p + ' ' + fs.readdirSync(out));
      assert(fs.existsSync(path.join(out, '资料 夹/空目录')), '空目录缺失');
      await req('delete', { method: 'POST', data: { ids: [item.id], permanent: true } });
      return (item.s / 1048576).toFixed(1) + ' MB';
    });
  }
  await step('压缩：不保留目录结构', async () => {
    await goDir(dir);
    await page.evaluate(() => { S.sel = new Set(S.items.map((x) => x.id)); syncSel(); opCompress(); });
    await page.fill('.cz input[type=text]', 'flat');
    await page.locator('.cz input[type=checkbox]').uncheck();
    await page.screenshot({ path: path.join(shots, 'compress.png') });
    await page.getByRole('button', { name: '开始压缩' }).click();
    await page.waitForFunction(() => S.items.some((x) => x.n === 'flat.zip'), null, { timeout: 60000 });
    const names = execFileSync('python3', ['-c', 'import zipfile,sys;print("|".join(sorted(zipfile.ZipFile(sys.argv[1]).namelist())))', local('flat.zip', await download((await list(dir)).find((x) => x.n === 'flat.zip').id))]).toString().trim();
    assert(names === 'b.bin|c.txt|甲.txt', names);
  });
}

if (groups.includes('ui')) {
  await step('UI：设置搜索最后一个可见结果无底线', async () => {
    await page.evaluate(() => { while (MASKS.length) MASKS[MASKS.length - 1].close(); openSettings(); });
    await page.waitForSelector('.setv .sr');
    const state = () => page.evaluate(() => [...document.querySelectorAll('.setv .sc')].filter((s) => s.offsetParent).map((s) => [...s.querySelectorAll('.sr')].filter((r) => r.offsetParent && getComputedStyle(r).display !== 'none').map((r) => getComputedStyle(r).borderBottomWidth)).filter((x) => x.length));
    const original = JSON.stringify(await state());
    for (const q of ['上传', '主题', '提示音', '缩略图']) {
      await page.fill('.ssb input', q);
      for (const borders of await state()) {
        assert(borders[borders.length - 1] === '0px', q + ' 最后一项有底线 ' + borders);
        assert(borders.slice(0, -1).every((w) => w === '1px'), q + ' 分隔线缺失 ' + borders);
      }
    }
    await page.fill('.ssb input', '上传');
    await page.screenshot({ path: path.join(shots, 'settings-search.png') });
    await page.fill('.ssb input', '');
    assert(JSON.stringify(await state()) === original && !(await page.locator('.sr-last').count()), '清空后未恢复');
  });
  await step('UI：悬浮球波浪迟滞与振幅连续', async () => {
    const r = await page.evaluate(() => {
      const w = { on: false, amp: 0, phase: 0, hold: 0 };
      let flips = 0, max = 0, prev = 0, on = false;
      const feed = (speed, frames) => { for (let i = 0; i < frames; i++) { ballWaveStep(w, speed(i), 1 / 60); max = Math.max(max, Math.abs(w.amp - prev)); prev = w.amp; if (w.on !== on) { flips++; on = w.on; } } };
      feed(() => 4e6, 120);
      feed((i) => (i % 2 ? 2.2 : 2.0) * 1048576, 600); // 临界值附近抖动
      feed(() => 2e5, 200);
      return { flips, max, amp: w.amp };
    });
    assert(r.flips === 2 && r.max < 0.1 && r.amp === 0, JSON.stringify(r));
    return '切换 ' + r.flips + ' 次，单帧振幅变化 ≤ ' + r.max.toFixed(3);
  });
  await step('UI：手机端缩小音频预览收起音量滑块，音量与播放保持', async () => {
    const m = await browser.newContext({ ...devices['Pixel 7'] });
    await m.addCookies(await ctx.cookies());
    await unwrap(m);
    const p = await m.newPage();
    const wav = Buffer.alloc(44 + 8000 * 2 * 60);
    wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
    const dir = await mkdir('audio');
    await setMode('rest');
    await uploadDir(dir, [local('tone.wav', wav)]);
    await p.goto(h.base);
    await p.waitForFunction(() => window.S && S.ready);
    await p.evaluate((d) => go(d), dir);
    await p.locator('.rows .row .nm', { hasText: 'tone.wav' }).click();
    await p.waitForSelector('.ap-vol');
    await p.locator('.ap-vol > button').click();
    await p.evaluate(() => { const r = document.querySelector('.ap-volp input'); r.value = 0.4; r.dispatchEvent(new Event('input')); });
    await p.waitForTimeout(400);
    assert(await p.locator('.ap-volp').isVisible());
    await p.screenshot({ path: path.join(shots, 'mobile-volume-open.png') });
    await p.locator('.pvmin').click();
    await p.waitForTimeout(900);
    const s = await p.evaluate(() => { const a = MINI.mask._au; return { open: !!document.querySelector('.ap-vol.open'), vis: getComputedStyle(document.querySelector('.ap-volp')).visibility, paused: a.paused, vol: a.volume }; });
    await p.screenshot({ path: path.join(shots, 'mobile-minimized.png') });
    assert(!s.open && s.vis === 'hidden' && !s.paused && Math.abs(s.vol - 0.4) < 0.01, JSON.stringify(s));
    await p.evaluate(() => miniRestore());
    await p.waitForTimeout(700);
    await p.locator('.ap-vol > button').click();
    await p.waitForTimeout(400);
    assert(await p.locator('.ap-volp').isVisible(), '恢复后无法展开');
    await p.evaluate(() => { while (MASKS.length) MASKS[MASKS.length - 1].close(); });
    await p.waitForTimeout(400);
    const badge = await p.evaluate(() => { const e = document.querySelector('.gp-ver'), r = e.getBoundingClientRect(); return { text: e.textContent, inside: r.right <= innerWidth && r.bottom <= innerHeight, overlap: [...document.querySelectorAll('.fabs .fg:not(.hide) .fab')].some((f) => { const b = f.getBoundingClientRect(); return b.bottom > r.top && b.right > r.left; }) }; });
    await p.screenshot({ path: path.join(shots, 'mobile-home.png') });
    assert(badge.text === '2.1.0(pre_release_1)' && badge.inside && !badge.overlap, JSON.stringify(badge));
    await m.close();
  });
  await page.screenshot({ path: path.join(shots, 'desktop.png') });
}


if (groups.includes('share')) {
  const dir = await mkdir('share');
  fs.mkdirSync(path.join(W, 'm'));
  const wav = Buffer.alloc(44 + 16000 * 5);
  wav.write('RIFF', 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);
  fs.writeFileSync(path.join(W, 'm/song.wav'), wav);
  fs.writeFileSync(path.join(W, 'm/doc.pdf'), '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj trailer<</Root 1 0 R>>\n%%EOF');
  execFileSync('zip', ['-qj', path.join(W, 'media.zip'), path.join(W, 'm/song.wav'), path.join(W, 'm/doc.pdf')]);
  await setMode('rest');
  await uploadDir(dir, [path.join(W, 'media.zip'), local('plain.txt', 'plain text')]);
  await step('压缩包内音频 / PDF 预览（复用现有播放器）', async () => {
    await goDir(dir);
    await page.locator('.rows .row .nm', { hasText: 'media.zip' }).click();
    await page.locator('.arx-row', { hasText: 'song.wav' }).click();
    await page.waitForFunction(() => { const m = MASKS[MASKS.length - 1]; return m && m._au && m._au.duration > 4; }, null, { timeout: 15000 });
    await page.evaluate(() => MASKS[MASKS.length - 1].close()); await page.waitForTimeout(400);
    await page.locator('.arx-row', { hasText: 'doc.pdf' }).click();
    await page.waitForFunction(() => { const f = document.querySelector('.pvc iframe'); return f && f.src.startsWith('blob:'); });
    await page.evaluate(() => { while (MASKS.length) MASKS[MASKS.length - 1].close(); }); await page.waitForTimeout(400);
  });
  await step('分享页：可浏览压缩包与下载，不提供解压到网盘；回收站删除 / 还原', async () => {
    const items = await list(dir);
    const s = await req('share/create', { method: 'POST', data: { ids: items.map((x) => x.id), days: 1 } });
    const sid = s.id || (s.share && s.share.id);
    assert(sid, JSON.stringify(s));
    const anon = await browser.newContext();
    await unwrap(anon);
    const p = await anon.newPage();
    const errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await p.route((u) => u.pathname === '/s/' + sid, async (route) => { const res = await route.fetch(); await route.fulfill({ response: res, body: (await res.text()).replace("<script>\n(function () {\n'use strict';\n", '<script>\n').replace('\n})();\n</script>', '\n</script>') }); });
    await p.goto(h.base + '/s/' + sid);
    await p.locator('.rows .row .nm', { hasText: 'media.zip' }).click();
    await p.locator('.arx-row', { hasText: 'song.wav' }).waitFor({ timeout: 20000 });
    assert((await p.getByRole('button', { name: '解压全部' }).count()) === 0);
    assert((await p.locator('.gp-ver').innerText()) === '2.1.0(pre_release_1)');
    assert(!errs.length, errs.join(';'));
    await anon.close();
    const plain = items.find((x) => x.n === 'plain.txt');
    await req('delete', { method: 'POST', data: { ids: [plain.id] } });
    const t = (await req('trash/list')).items.find((x) => x.n === 'plain.txt');
    await req('trash/restore', { method: 'POST', data: { ids: [t.id] } });
    assert((await list(dir)).some((x) => x.n === 'plain.txt'));
  });
}

await step('页面无脚本错误', async () => assert(!errors.length, errors.slice(0, 5).join(' || ')));
await browser.close();
h.close();
console.log('\n' + (results.length - failed) + '/' + results.length + ' passed; screenshots: ' + shots);
process.exit(failed ? 1 : 0);
