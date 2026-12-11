#!/usr/bin/env node
/**
 * 构建 Gitpan Preview 0.1.6(b1) 的部署产物 gitpan/worker.js（单文件，可直接粘贴到 Cloudflare 控制台，或 wrangler deploy）
 *
 *   src/worker.core.js        Worker 核心 + 页面（PAGE）+ Service Worker（SW_JS），内含占位标记
 *   src/server/*.js           服务端模块（直链分享 / 云端缩略图 / 图标 URL 代理）→ 内联到 SERVER_MODULES 占位标记
 *   src/client/*.js           页面端模块（上传管理 / 分享 / 缩略图云端 / 设置）→ 内联到 CLIENT_MODULES 占位标记（与页面脚本共享作用域）
 *   src/player/*.js           新播放器（ESM）→ esbuild 打包成 IIFE → /gp-player.js
 *   src/qr/index.js           二维码（qrcode-generator）→ esbuild 打包 → /gp-qr.js
 *   src/player/audio-worklet.js  AudioWorklet 处理器 → /gp-audio-worklet.js（不打包）
 *   legacy/player-0.1.5b2.min.js 0.1.5(b2) 的播放器产物（无源码，仅保留）→ /gp-player-legacy.js
 *
 * 用法：node scripts/build-worker.mjs      （在 gitpan/ 目录下，或 npm run build:worker）
 */
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rd = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const dir = (d) => fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith('.js')).sort();

async function bundle(entry, name) {
  const r = await build({ entryPoints: [path.join(root, entry)], bundle: true, minify: true, format: 'iife', target: 'es2020', write: false, legalComments: 'none', logLevel: 'error' });
  return r.outputFiles[0].text;
}
let core = rd('src/worker.core.js');
const lit = (s) => JSON.stringify(s); // 作为 JS 字符串字面量嵌入，避免模板字符串转义问题

const server = dir('src/server').map((f) => '/* ---- src/server/' + f + ' ---- */\n' + rd('src/server/' + f)).join('\n');
// 页面端模块嵌在 PAGE 的 String.raw 模板里：不允许出现反引号和 ${
const client = dir('src/client').map((f) => {
  const t = rd('src/client/' + f);
  if (/`|\$\{/.test(t)) throw new Error('src/client/' + f + ' 含有反引号或 ${（PAGE 是 String.raw 模板字符串）');
  return '/* ---- src/client/' + f + ' ---- */\n' + t;
}).join('\n');
const playerJs = await bundle('src/player/index.js');
const qrJs = await bundle('src/qr/index.js');
const worklet = rd('src/player/audio-worklet.js');
const legacy = fs.readFileSync(path.join(root, 'legacy/player-0.1.5b2.min.js'), 'utf8');

const need = ['/*@@SERVER_MODULES@@*/', '/*@@CLIENT_MODULES@@*/', '/*@@PLAYER_JS@@*/""', '/*@@LEGACY_PLAYER_JS@@*/""', '/*@@QR_JS@@*/""', '/*@@AUDIO_WORKLET_JS@@*/""'];
for (const n of need) if (!core.includes(n)) throw new Error('worker.core.js 缺少占位标记：' + n);
const put = (m, v) => { core = core.split(m).join(v); };
put('/*@@SERVER_MODULES@@*/', server);
put('/*@@CLIENT_MODULES@@*/', client);
put('/*@@PLAYER_JS@@*/""', lit(playerJs));
put('/*@@LEGACY_PLAYER_JS@@*/""', lit(legacy));
put('/*@@QR_JS@@*/""', lit(qrJs));
put('/*@@AUDIO_WORKLET_JS@@*/""', lit(worklet));
fs.writeFileSync(path.join(root, 'worker.js'), core);
console.log('worker.js', (core.length / 1024).toFixed(0) + ' KB  (player ' + (playerJs.length / 1024).toFixed(0) + ' KB, qr ' + (qrJs.length / 1024).toFixed(0) + ' KB)');
