# Gitpan Preview 0.1.6(b1)

把 **GitHub 私有仓库** 当作网盘，部署在 **Cloudflare Workers** 上。本版本在 0.1.5(b2) 基础上重构了播放器与 20 MB 分片读取链路，重做了缩略图调度并新增云端缩略图，新增多文件上传、直链分享、分享二维码、网站图标多来源和新版设置页。

> 重要说明：仓库里 0.1.5(b2) 的播放器只有一份压缩后的产物（没有 `player-src/`、构建脚本和测试），因此 0.1.6(b1) 的播放器是**重新编写**的（`src/player/`）；旧产物原样保留为 `legacy/player-0.1.5b2.min.js`（Worker 以 `/gp-player-legacy.js` 提供）。
> 哪些内容**已经验证**、哪些**只是模拟测试**、哪些**尚未在真实浏览器 / 设备上验证**，见 [docs/TEST-REPORT.md](docs/TEST-REPORT.md)。请不要把未验证的项目当作“已修复”。

## 目录结构

```
gitpan/
├── worker.js                 构建产物（单文件，可直接粘贴到 Cloudflare 控制台 / wrangler deploy）
├── wrangler.toml
├── package.json              npm run build:worker | test | deploy
├── scripts/build-worker.mjs  构建：esbuild 打包播放器与二维码，内联服务端 / 页面端模块
├── scripts/patch-*.cjs       0.1.5(b2) → 0.1.6(b1) 的迁移脚本（带断言的精确替换，仅作审计）
├── src/
│   ├── worker.core.js        Worker 核心 + 页面（PAGE）+ Service Worker（SW_JS），含占位标记
│   ├── server/               direct-share.js 直链 · thumbs-cloud.js 云端缩略图 · favicon-url.js 图标 URL 代理
│   ├── client/               upload-manager.js 多文件上传 · share-ui.js 分享 / 二维码 · thumb-cloud.js · settings-ui.js
│   ├── player/               loader.js · mp4.js · webcodecs-engine.js · mse-engine.js · audio-renderer.js · audio-worklet.js
│   │                         video-renderer.js · prefetch-scheduler.js · diagnostics.js · player-ui.js · player-controller.js
│   └── qr/index.js           本地二维码（qrcode-generator）
├── legacy/player-0.1.5b2.min.js
├── tests/                    node --test（假 GitHub + 真实 worker.js；播放器核心单元测试）
└── docs/                     TEST-REPORT.md · 0.1.5 的文档
```

构建：`cd gitpan && npm install && npm run build:worker`（产物 `worker.js`，**不依赖任何开发环境文件**，Service Worker、播放器、AudioWorklet、二维码都内嵌在其中，由 Worker 的 `/gp-sw.js` `/gp-player.js` `/gp-audio-worklet.js` `/gp-qr.js` 提供）。

## 部署

与 0.1.5 完全相同：环境变量 `PASSWORD`（Secret）、`NAME`、`REPO`、`TOKEN`（Secret，Contents 读写）、可选 `BRANCH` `MEDIA_CACHE_MB` `GP_UPSTREAM` `GP_LOG`。

```bash
cd gitpan
npm install
npm run build:worker
npx wrangler login
npx wrangler secret put PASSWORD
npx wrangler secret put TOKEN
npx wrangler deploy          # 或把 worker.js 整个粘贴到控制台的 Edit code
```

升级：直接覆盖 `worker.js` 即可，**不需要重新上传文件，也不需要手动迁移数据**（见“数据兼容”）。升级后浏览器可能还持有旧的 Service Worker / 播放器脚本，刷新一到两次即可（SW 版本号 3 → 4，自动更新）。

## 0.1.6(b1) 新增 / 变更

**播放器（默认 WebCodecs，失败自动回退 MSE）** — 无引擎选择菜单；WebCodecs 正常播放没有任何提示；首帧前只显示播放器背景和居中加载动画（不显示缩略图）；右下角关闭按钮已移除（保留窗口顶部关闭）。
- 初始化：文件头与文件尾**并行**读取（头 192 KB + 尾 1.5 MB），在两个窗口里沿顶层盒子定位 moov（只读盒子头）；moov 更大时只补读缺失部分，已下载的块不会重复下载；`moov` 在头 / 尾、`co64`、`ctts` v0/v1、`elst`、`stss`、HEVC `hvcC` / H.264 `avcC` / AAC `esds` 均支持；损坏 / 截断 / 分片 MP4 给出明确错误。
- 首帧：直接定位首个真正的随机访问点（并校验 NAL 类型：H.264 IDR、HEVC BLA/IDR/CRA），一次读取关键帧 + 依赖样本，同时并行读取起播音频；解码器配置依次尝试 `prefer-hardware` → `no-preference` → `prefer-software`，并**必须解出第一帧**才算成功（不是只检查 `VideoDecoder` 是否存在）。
- 信息面板（`I` 键 / ⓘ）：**5 段初始化时间线**（文件信息 / MP4 元数据 / 首个关键帧 / 解码器 / 首帧）+ 播放统计（Decoder 输入 / 输出 / 呈现 fps、显示器刷新率、丢帧与显示跳过分开、缓冲次数与累计时长、Seek 耗时）+ **网络连接速度**（实时 / 平均 / 峰值 Mbps、缓存读取 MB/s、上游下载 MB/s、有效数据 MB、视频码率；没有有效样本显示“--”；`navigator.connection` 单独标注为系统估计值）。
- 网络口径分开：用户网络吞吐（SW 统计，缓存命中不计）· Worker→GitHub 上游吞吐（Worker 对每个上游 Range 的真实计时，`/api/media-stats` 的 `upstreamSpeed`、响应头 `X-Gp-Up`）· 缓存读取 · 视频码率。
- 请求优先级：元数据 > 首个随机访问点 > 首帧依赖 > 起播音频 > 播放 > 预读 > 远距离预读；低优先级最多占 `并发-2` 个槽位，FAR 同时最多 1 个；seek 使用代数（gen）取消旧预读。
- 缓存：256 KB 块，元数据块 / 关键帧块受保护，其余按“离播放位置的距离”淘汰，预算随设备内存与 JS 堆压力动态调整；同一块只下载一次（in-flight 合并）。
- 高帧率：`VideoFrame` 及时 `close()`、解码队列与已解码帧数双重背压、canvas 只在尺寸变化时调整并按容器像素限制分辨率、rAF 呈现、时钟以单调时钟为主并用音频已输出帧数做软校正（>120 ms 才硬校正，不为追音频批量丢帧）。
- 音频（手机）：AudioContext 在点击手势里同步创建并 `resume()`；`statechange` / 触摸 / 回到前台再次 `resume()`；Worklet 已输出帧数作为输出验证；AAC 解码失败先改用 ADTS 重试；仍失败 → 视频静音继续，并尝试 MSE 获得声音；MSE 也失败 → 回到有画面的 WebCodecs 并提示。
- MSE：fMP4 初始化段**逐字节复用原文件的 sample entry**（hvcC / avcC / esds），codecs 串由同一份 hvcC 计算（Main = `hvc1.1.6.L…`，Main10 = `hvc1.2.4.L…`）；播放后检查 `getVideoPlaybackQuality().totalVideoFrames`，“有声音没画面”会明确报错而不是黑屏。
- 手机音量滑块：控制栏两行布局、`touch-action:none`、最小宽度，横竖屏都可见。

**20 MB 分片读取链路** — 保持 `.gitpan/blobs/<id>/<nnnnn>` 与索引结构不变；Worker 记录每个上游请求的真实耗时 / 字节 / 首字节时间（`X-Gp-Up`、`/api/media-stats`）；SW 新增网络 / 缓存统计（SWV 4）；跨 20 MB 边界的读取只产生每分片 1 次上游请求且只取需要的 256 KB 块（见测试）。

**缩略图** — 新增“缩略图保存位置”（云盘 / 本地 / 云盘和本地，默认后者）；读取顺序：云盘 → 本地 IndexedDB → 快速生成；云端存放在 `.gitpan/thumbs/<文件ID>/<算法版本>.<文件大小>/<边长>.webp` + 清单 `.gitpan/thumbs.json`（不在文件索引里，不计入文件数 / 文件夹大小）；**批量上传（≤24 张 / 一次 Git 提交）**，并且只在没有文件上传时提交；切换为“仅本地”时弹出浮动提示询问是否清除云端缩略图（清除 / 暂时保留 / 不再提示）；删除文件时同一次提交清理其缩略图；可清理过期条目。上传期间缩略图并发降为 1，只处理可视区域附近的图片 / 音频，视频与远距离任务推迟。

**上传** — 同时上传文件数 1 / 2 / 3（默认 1），与“单文件分片并发”分开；总并发 = 分片并发 × 文件数，设备上限（电脑 8 / 手机 4 / 低内存 2），遇到限流自动降低 60 秒；每个文件独立进度 / 速度 / 剩余时间，总进度，取消单个 / 全部取消，失败重试 / 全部重试；索引提交在页面端串行；**每个文件完成后立即静默刷新当前目录**（不重载页面、保持滚动位置与排序、不打断其他上传）。

**分享** — 分享窗口新增“网盘分享 / 直链分享”；直链：`/d/<分享ID>.<48 位十六进制随机密钥>`，无需登录和提取码，支持 Range / 断点续传 / HEAD，`Content-Disposition` 同时带 ASCII 回退名和 RFC 5987 名，令牌绑定文件和有效期，可撤销 / 重新生成（旧令牌立即失效），删除源文件时同步失效，`Cache-Control: no-store`。“我的分享”统一显示两类并可复制 / 详情 / 修改 / 删除 / 重新生成。重新生成后旧令牌在服务端校验逻辑上立即失效；由于 Worker 的 HEAD 元数据缓存，极端情况下旧链接最多可能在缓存过期前（≤4 秒）仍可访问。**二维码**默认收起，点击“显示分享二维码”展开，可下载 PNG / 收起；本地生成，内容就是完整分享 URL（普通分享不含提取码）。

**设置** — 重新分组：基础设置 / 上传与并发 / 下载与预览 / 缩略图与存储 / 账户与恢复 / 高级选项（折叠，但搜索框仍能搜到）；新增“恢复默认设置”（先弹窗列出内容，明确不会删除文件 / 分享 / Token / 索引；清除本地缓存与恢复标题图标需单独勾选）；网站图标三种来源：本地上传 / 从网盘选择（可导航文件夹，仅图片）/ 图片链接（HTTPS，由 Worker 代取，拒绝 IP / 内网 / 凭据 / 非图片 / >2 MB，裁剪确认后才保存到仓库，因此站点**不依赖**外部地址）。

## 实现状态与使用前检查

- **已由自动化测试覆盖：** 20 MB 分片 Range 读取、跨分片边界、并发请求合并、有限重试、直链鉴权 / 有效期 / 撤销、云端缩略图服务端接口、旧配置兼容、图标 URL SSRF 拦截、播放器 MP4 解析与 RangeLoader 核心逻辑。
- **已写入代码但未完成真实设备验收：** WebCodecs / MSE 实际播放切换、H.265 Main 画面、移动端 AAC 音频、音量滑块、上传与设置 UI、二维码扫码、图片打开速度和缩略图生成性能。
- **不是性能保证：** 600 Mbps 是用户接入网络的理论条件，不代表 Worker 到 GitHub 的上游链路也有相同吞吐。4K 120FPS 是否流畅还取决于源视频码率、GitHub 响应、Cloudflare 限额、浏览器解码器和设备散热。
- **上线前建议：** 使用独立测试仓库部署；先测普通 1080p，再测 4K HEVC Main / Main10 和 4K120；检查 `/api/media-stats` 与播放器信息面板；确认分享、缩略图、图标和上传功能后再切换生产环境。

## 数据兼容

- 20 MB 分片、文件索引、旧分享记录（没有 `type` 字段 = 网盘分享）、站点配置全部沿用；新增字段（`thumbMode`、`cfgVer`）缺失时读取处补默认值，迁移可重复执行，不需要重新上传。
- 新增仓库文件：`.gitpan/thumbs.json`、`.gitpan/thumbs/**`（可随时在设置里清除，不影响文件）。
- IndexedDB 缩略图缓存键（文件 ID + 大小 + 级别 + 算法版本）不变，旧缓存继续有效。
- 回退：把 0.1.5(b2) 的 `worker.js` 部署回去即可；新增的 `type:'direct'` 分享在旧版里会表现为打不开的普通分享（旧版不识别 `/d/`），删除即可。

## 已知限制（如实）

- WebCodecs 引擎在倍速 ≠ 1 时音调会随速度变化（重采样，没有变速不变调）。
- 只有 MP4 / MOV / M4A 走 WebCodecs / MSE；WebM / MKV 等直接用原生 `<video>`（仍经 Service Worker）；分片 MP4（fMP4）暂不支持 WebCodecs 解析。
- 视频缩略图仍沿用 0.1.5(b2) 的 `<video>` 取帧方案（未改成 Demuxer + VideoDecoder 的轻量任务）。
- 直链没有下载次数统计（Worker 没有可靠的持久计数器，宁可不显示）；已撤销的直链在 Worker 的 4 秒 HEAD 缓存内可能仍可访问。
- 实际带宽受 GitHub API、Cloudflare Worker（子请求 / CPU / 128 MB 内存）限制，不保证 4K 120FPS 在任何网络下都流畅。

## 测试

```bash
cd gitpan
npm install
npm test
```

`npm test` 会先用 esbuild 重新构建 `worker.js`，再运行 24 项 Node 自动化测试（假 GitHub + 当前 Worker + 播放器核心单元测试）。如果只想运行测试用例而不重新构建，可执行：

```bash
node --test --test-timeout=120000 tests/*.test.mjs
```

**验证边界：** 这 24 项测试通过不等于播放器已在真实 Chrome / Edge、Android 手机或 Cloudflare 线上环境验证。4K/120FPS、HEVC Main 实际画面、手机 AAC 声音、真实 GitHub 上游吞吐、缩略图生成性能和完整 UI 交互仍需真实环境测试。请先在测试 Worker 和备份仓库上验证，再替换生产 Worker。

详见 [docs/TEST-REPORT.md](docs/TEST-REPORT.md) 和 [docs/REVIEW-0.1.6b1.md](docs/REVIEW-0.1.6b1.md)。许可：MIT。
