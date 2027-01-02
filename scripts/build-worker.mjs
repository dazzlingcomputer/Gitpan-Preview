#!/usr/bin/env node
/**
 * Gitpan 构建脚本：把 src/ 里的模块组装成可直接部署的单文件 worker.js
 *
 *   node scripts/build-worker.mjs            # 生成 ./worker.js（播放器经 terser 压缩）
 *   node scripts/build-worker.mjs --check    # 只构建到内存并与现有 worker.js 比较（CI 用）
 *
 * 组装顺序：src/core/order.json 里列出的后端模块（按顺序拼接，共享同一个模块作用域）
 *          → PLAYER_JS（src/media/player.src.js 压缩）→ SW_JS（src/sw/gp-sw.js）
 *          → PAGE（src/page/index.template.html + src/page/app/*.js，顺序见 order.json）
 * 版本号唯一来源：src/core/meta.json 的 "version"，构建时替换所有 @@VERSION@@。
 * 约束：SW_JS / PAGE 是 String.raw 模板字符串，源文件里不能出现反引号和 ${ 。构建会检查。
 * 产物是单个自包含的 worker.js：部署时不依赖 src/、node_modules 或任何构建工具。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rd = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const check = process.argv.includes('--check');
const meta = JSON.parse(rd('src/core/meta.json'));
const VERSION = meta.version;

function rawSafe(name, s) {
  if (s.includes('`')) throw new Error(`${name}: 源码里不能包含反引号（会终止 String.raw 模板）`);
  if (s.includes('${')) throw new Error(`${name}: 源码里不能包含 \${（会被模板插值）`);
  return s;
}
const sub = (s) => s.replaceAll('@@VERSION@@', VERSION);

async function minifyPlayer() {
  const src = sub(rd('src/media/player.src.js'));
  let terser;
  try { terser = createRequire(import.meta.url)('terser'); }
  catch { throw new Error('需要 terser：npm i -D terser（仅构建时需要，部署产物不依赖它）'); }
  const out = await terser.minify(src, { compress: { passes: 2 }, mangle: true, format: { ascii_only: true } });
  if (out.error) throw out.error;
  return out.code;
}

const coreFiles = JSON.parse(rd('src/core/order.json'));
const core = sub(coreFiles.map((f) => rd(path.join('src/core', f))).join(''));
const sw = rawSafe('SW', sub(rd('src/sw/gp-sw.js')));
const between = rd('src/core/assets-between.txt');
const order = JSON.parse(rd('src/page/app/order.json'));
const app = order.map((f) => rd('src/page/app/' + f)).join('');
const tpl = rd('src/page/index.template.html');
const page = rawSafe('PAGE', sub(tpl.replace('/*@@V2CSS@@*/\n', () => rd('src/page/v2.css')).replace('/*@@APP@@*/\n', () => app)));
const player = await minifyPlayer();
// 第三方：acorn（MIT），在线编辑器检查 JavaScript 语法错误用
const terser = createRequire(import.meta.url)('terser');
const lint = (await terser.minify(rd('src/vendor/acorn.js'), { compress: true, mangle: true, format: { ascii_only: true, comments: false } })).code;

// MKV / MPEG-TS 播放扩展：mediabunny（MPL-2.0，预打包，见 src/vendor/mediabunny.entry.js）+ src/media/stream.js
const streamOut = await terser.minify(sub(rd('src/media/stream.js')), { compress: { passes: 2 }, mangle: true, format: { ascii_only: true } });
const stream = rd('src/vendor/mediabunny.min.js') + '\n' + streamOut.code;

// 2.1.0：Web Worker 与解压 / 压缩依赖
const req = createRequire(import.meta.url);
async function mini(code) {
  const r = await terser.minify(code, { compress: true, mangle: true, format: { ascii_only: true, comments: false } });
  if (r.error) throw r.error;
  return r.code;
}
const shared = (...files) => files.map((f) => sub(rd(f))).join('\n');
const uploadWorker = await mini(shared('src/shared/pack.js', 'src/workers/upload-worker.js'));
const archiveWorker = await mini(shared('src/shared/pack.js', 'src/shared/archive-util.js', 'src/shared/zipwriter.js', 'src/workers/archive-worker.js'));
const sevenDir = path.dirname(req.resolve('7z-wasm'));
const sevenJs = fs.readFileSync(path.join(sevenDir, '7zz.umd.js'), 'utf8');
const sevenWasm = zlib.gzipSync(fs.readFileSync(path.join(sevenDir, '7zz.wasm')), { level: 9 });
sevenWasm[9] = 3; // gzip 头里的系统标识固定，保证不同系统上构建结果一致
const fflateJs = fs.readFileSync(path.join(path.dirname(req.resolve('fflate')), '..', 'umd', 'index.js'), 'utf8');

const out =
  core +
  'const UPLOAD_WORKER_JS = ' + JSON.stringify(uploadWorker) + ';\n' +
  'const ARCHIVE_WORKER_JS = ' + JSON.stringify(archiveWorker) + ';\n' +
  '/** 7-Zip 24.09 via 7z-wasm (GNU LGPL + unRAR restriction, https://github.com/use-strict/7z-wasm) */\n' +
  'const SEVENZ_JS = ' + JSON.stringify(sevenJs) + ';\n' +
  'const SEVENZ_WASM_GZ = \'' + sevenWasm.toString('base64') + '\';\n' +
  '/** fflate (MIT, https://github.com/101arrowz/fflate) */\n' +
  'const FFLATE_JS = ' + JSON.stringify(fflateJs) + ';\n' +
  meta.playerComment + '\n' +
  'const PLAYER_JS = ' + JSON.stringify(player) + ';\n' +
  '/** acorn (MIT License, https://github.com/acornjs/acorn) */\n' +
  'const LINT_JS = ' + JSON.stringify(lint) + ';\n' +
  '/** mediabunny (MPL-2.0, https://github.com/Vanilagy/mediabunny) + Gitpan stream player */\n' +
  'const STREAM_JS = ' + JSON.stringify(stream) + ';\n' +
  'const SW_JS = String.raw`' + sw + '`;\n' +
  between + '\n' +
  'const PAGE = String.raw`' + page + '`;\n' + meta.tail;

const dest = path.join(root, 'worker.js');
if (check) {
  const cur = fs.existsSync(dest) ? fs.readFileSync(dest, 'utf8') : '';
  if (cur !== out) { console.error('worker.js 与 src/ 构建结果不一致，请运行 node scripts/build-worker.mjs'); process.exit(1); }
  console.log('OK worker.js 与 src/ 一致');
} else {
  fs.writeFileSync(dest, out);
  console.log(`built worker.js  version=${VERSION}  ${out.length} bytes  (player ${player.length}, sw ${sw.length}, page ${page.length})`);
}
