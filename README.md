# Gitpan

> 把 **GitHub 私有仓库** 当作网盘：部署在 **Cloudflare Workers** 上，支持大文件分片上传、在线预览与编辑、音视频播放、文件分享和回收站等功能。

整个服务就是一个文件 `worker.js`，不需要服务器、数据库或对象存储。

当前版本：**2.1.0(pre_release_1)**（早期预览测试版）

**目录**：[功能](#功能) · [2.1.0 预览版](#210pre_release_1-更新内容) · [2.0.1 更新内容](#201-更新内容) · [升级到 2.0.1](#升级到-201) · [视频格式支持](#视频格式支持) · [播放引擎](#播放引擎) · [在线编辑](#在线编辑) · [环境变量](#环境变量) · [部署教程](#部署教程) · [Fork 自动更新](#fork-自动跟随上游更新) · [使用说明](#使用说明) · [常见问题](#常见问题) · [限制](#限制与注意事项) · [开发](#开发)

## 功能

- **文件管理**：上传文件 / 文件夹（支持拖拽）、新建文件夹、重命名、移动、复制、删除、搜索、排序、类型筛选；重名时可选自动重命名 / 全部替换（旧项目直接永久删除）/ 跳过 / 取消
- **大文件上传**：按 20 MB 分片、多线程并发；实时显示进度、速度、剩余时间；可取消、重试，失败的文件排在列表最上面；上传框可缩小为悬浮球
- **下载**：单文件支持断点续传；少量文件分别下载，数量超过设定值或含文件夹时打包为 ZIP（支持 ZIP64）
- **在线预览与编辑**：图片（可缩放，支持触控板捏合与左右滑动翻页）、视频（MP4 / MOV / WebM / MKV / TS 等）、音频、PDF、Markdown、代码高亮、在线文本编辑（UTF-8，≤ 2 MB，带语法错误提示）；Word / Excel / PowerPoint 通过微软 Office 在线查看器预览
- **音视频**：自定义视频播放器、带封面和歌词的音频播放器、多线程缓冲、记住播放进度（多设备同步）、缩小为悬浮窗 / 悬浮球继续播放
- **缩略图**：图片、视频首帧、音频内嵌封面
- **分享**：分享链接（有效期、提取码）、直链下载、二维码、随时修改
- **回收站**：保留 1 / 7 / 15 / 30 天、永久保留或直接永久删除，支持还原
- **界面**：自适应 PC / 手机、深色模式、主题色与渐变（自定义主题可重命名）、自定义网站标题 / 网盘名称 / 网站图标
- **安全**：访问密码登录（签名 Cookie，30 天）；GitHub Token 只存在于 Worker 环境变量中，不会下发到浏览器

## 2.1.0(pre_release_1) 更新内容

> 预览版。请先用测试仓库试用。

| 功能 | 说明 |
| --- | --- |
| 双通道上传 | REST API + Git Smart HTTP；默认自动（未测速时用 REST） |
| WebDAV | `/dav/`，与网页端同一份数据 |
| 压缩包管理器 | 在线浏览、预览、提取、解压 ZIP / 7Z / RAR / TAR 系列等 |
| 在线压缩 | ZIP、7Z、TAR、TAR.GZ、TAR.BZ2、TAR.XZ |
| UI 修复 | 悬浮球波浪过渡；设置搜索底部灰线；手机缩小音频时音量滑块残留 |
| 版本标识 | 右下角常驻灰色版本号 |

- [新功能使用说明](docs/USAGE-2.1.md)
- [上传性能测试报告](docs/PERFORMANCE.md)
- [压缩格式兼容性](docs/ARCHIVE-FORMATS.md)

**从 2.0.1 升级**：用新的 `worker.js` 覆盖即可，数据格式不变，旧文件和分享继续可用，环境变量无需改动。

**尚未验证**：github.com 上的真实 Smart HTTP 推送、Cloudflare 线上部署、Windows / macOS / Dolphin 的 WebDAV 实机挂载。

## 2.0.1 更新内容

| # | 内容 |
| --- | --- |
| 1 | **预览支持更多视频格式**：新增 MKV / MK3D、MPEG-TS（`.ts` `.m2ts` `.mts`）、3GP / 3G2、F4V；分片 MP4（fMP4，常见于录屏）现在也能播放，播放器界面与功能不变。播放 MKV / MK3D、TS / M2TS / MTS、分片 MP4 时，播放器设置里的“播放引擎”只显示并选中 **MSE**（这类文件无法使用 WebCodecs）。不会改动普通视频所用的引擎偏好 |
| 2 | **上传失败项置顶**：失败的文件自动移到上传列表最上面，重试后回到原来的位置 |
| 3 | **自定义主题色可重命名**：设置 → 主题色，点击色块下方的文字编辑。回车或点别处保存，Esc 取消，留空恢复默认名称；全局生效（最长 12 字） |
| 4 | **触控板看图**：捏合缩放更灵敏；放大后双指移动查看；未放大时左右滑动切换图片 |
| 5 | **“全部替换”直接永久删除**：被替换的旧项目不再进入回收站 |
| 6 | **回收站永久保留**：新增“永久保留”选项，回收站里的文件永远不会自动删除 |
| 7 | **编辑模式标题栏更简洁**：进入编辑后隐藏下载和关闭按钮，“取消 / 保存”位于标题栏最右侧 |

### 同时修复

- 播放时按 End 或把进度拖到最末尾后，时间显示停住、跳转一直不结束（MSE 引擎）
- 播放器“编码与诊断信息”面板的文字区域是白底浅字，几乎看不清
- 替换文件夹时，其内部文件单独创建的分享没有清理
- 一次上传超过 5000 个文件时，超出部分没有做重名检查
- 编辑中有未保存内容时，按 Esc、点击预览窗口外侧或按方向键会直接丢弃修改；现在关闭前会先确认，编辑时方向键不再切换文件
- 在线编辑保存后，Windows 换行（CRLF）被改成 LF、UTF-8 BOM 丢失（影响 `.bat` / `.ps1` / `.csv` 等文件）
- 保存进行中继续输入的内容会丢失；现在保存期间编辑器暂时只读，按钮不可重复点击
- 保存后标题栏仍显示旧的文件大小
- 大文件点击“编辑”后、读取完成前切换文件或连续点击，可能出现异常
- 窄屏手机上预览 Markdown 时，关闭按钮超出窗口边缘

## 升级到 2.0.1

数据格式向后兼容，**环境变量不需要改动**。用新版 `worker.js` 覆盖旧的即可（控制台粘贴，或 `npx wrangler deploy`）；Fork + 连接 Git 的部署会随同步自动更新。从 0.1.0 直接升级也可以，并建议添加 Cron Trigger `17 3 * * *` 用于清理回收站。升级后请刷新一次页面。

请留意这些行为变化：

- **“全部替换”无法撤销。** 上传、移动、复制、从回收站还原时选择它，同名旧项目会永久删除；旧项目是文件夹时，里面的全部内容一起删除。指向被替换项目本身的分享会改指向新项目。想保留旧版本请选“自动重命名”
- 为避免误删，同一次操作里刚移动、复制、还原或上传进来的同名项目之间不会互相覆盖，后来者自动加序号
- **切换到“永久保留”时，回收站里已有的项目也一并变为永久保留。** 之后改回按天保留，这些项目仍然永久保留，需要时手动删除；新删除的项目按新天数计算
- 永久保留的文件一直占用仓库空间
- 从 0.1.0 升级时注意：“删除”默认进入回收站，进入回收站的项目会解除分享
- 退回 2.0.0：永久保留的项目仍不会被自动清理（剩余天数会显示成很大的数字，回收站设置回到默认 30 天）；自定义主题名称不显示

## 视频格式支持

| 容器 | 播放方式 |
| --- | --- |
| MP4 / M4V / MOV / 3GP / 3G2 / F4V | 自定义播放器（MSE + WebCodecs） |
| WebM / OGV | 浏览器原生播放器（与 2.0.0 相同） |
| MKV / MK3D、TS / M2TS / MTS、分片 MP4 | 自定义播放器；在浏览器里实时重封装后交给 MSE，**不转码** |
| AVI / WMV / FLV / RMVB / MPG 等 | 不支持在线播放，请下载 |

能否播放最终取决于浏览器和设备的解码能力：

- 视频：H.264、VP8、VP9、AV1 通常可以；HEVC / H.265 取决于设备
- 音频：AAC、MP3、Opus、Vorbis、FLAC 通常可以；AC-3 / E-AC-3 / DTS 多数浏览器不支持，会只播画面并标注“无声”
- MKV / TS 走 MSE，需要浏览器支持 `MediaSource`（iPhone 需 iOS 17.1 或更高）；播放器设置里的“播放引擎”对它们只有 MSE 一项
- 暂不显示 MKV 内嵌字幕，也不能切换音轨
- 没有索引的 MKV（例如中断的录制）打开和跳转会明显变慢，可用 `ffmpeg -i in.mkv -c copy out.mkv` 重新封装
- `.ts` 文件按内容区分：TypeScript 源码照常按文本预览，MPEG-TS 打开后进入播放器（列表里仍显示代码图标）

## 播放引擎

播放器设置里的“播放引擎”按文件类型显示：

| 文件 | 可选引擎 |
| --- | --- |
| MP4 / M4V / MOV / 3GP / 3G2 / F4V | WebCodecs（默认）、MSE |
| MKV / MK3D、TS / M2TS / MTS、分片 MP4 | 仅 MSE |

WebM / OGV 使用浏览器原生播放器，没有此设置。选择结果保存在本设备；打开只支持 MSE 的文件不会改变它。

## 在线编辑

打开文本 / 代码 / Markdown 文件，点击标题栏的铅笔图标进入编辑（UTF-8，≤ 2 MB；分享页只读）。

- 编辑时标题栏右侧只有“取消”和“保存”；快捷键 `Ctrl / ⌘ + S` 保存
- 有未保存的修改时，取消、按 Esc 或点击窗口外侧都会先确认（刷新或关闭浏览器标签页不会提示，请先保存）
- 保存时保留原文件的 UTF-8 BOM；全部使用 CRLF 换行的文件仍以 CRLF 保存（混用换行的文件会统一为 LF）

## 看图手势

| 操作 | 效果 |
| --- | --- |
| 触控板捏合 / Ctrl + 滚轮 / 手机双指 | 缩放（最大 800%） |
| 触控板双指左右滑动（未放大） | 上一张 / 下一张图片 |
| 触控板双指移动（已放大） | 查看图片各处；在左右边缘处再滑一次可翻页 |
| 触控板双指上下滑动（未放大）、鼠标滚轮 | 缩放 |
| 拖动（已放大） | 移动图片 |
| 键盘 `← →` / `+ -` / `0` | 切换文件 / 缩放 / 还原 |

浏览器无法确切告知事件来自鼠标还是触控板，Gitpan 按滚动特征判断；个别高精度鼠标可能被当作触控板，此时放大后滚轮会变成移动图片，可用 Ctrl + 滚轮缩放。

## 环境变量

| 变量 | 必填 | 说明 | 示例 |
| --- | --- | --- | --- |
| `PASSWORD` | 是 | 访问密码（同时用于签发登录、提取码和 Office 临时链接） | `一串足够长的密码` |
| `NAME` | 是 | 存储仓库所属的 GitHub 用户名或组织名 | `your-name` |
| `REPO` | 是 | 存储仓库名称（也可以写成 `用户名/仓库名`，此时可省略 `NAME`） | `gitpan-storage` |
| `TOKEN` | 是 | GitHub API Token | `github_pat_xxxx` |
| `WEBDAV_PASSWORD` | 否 | WebDAV 单独密码（Secret）；未设置时使用 `PASSWORD` | `另一串密码` |
| `BRANCH` | 否 | 使用的分支，默认为仓库默认分支 | `main` |
| `MEDIA_CACHE_MB` | 否 | Worker 实例内的音视频块缓存上限（4–64 MB，默认 32） | `32` |
| `GP_UPSTREAM` | 否 | 读取分片的通道：`auto`（默认）/ `contents` / `raw` | `auto` |
| `MEDIA_COALESCE` | 否 | 设为 `0` 关闭跨请求合并读取（仅排查问题时使用） | `1` |
| `GP_LOG` | 否 | 设为 `0` 关闭每次文件请求的日志（日志不含 Token / Cookie） | `1` |

> `PASSWORD` 和 `TOKEN` 请设置为 **Secret（密钥）**，不要提交到代码仓库。修改 `PASSWORD` 会让已登录会话、提取码访问记录和 Office 临时链接失效，分享本身不受影响。

## 部署教程

### 第一步：准备 GitHub 存储仓库和 Token

1. 创建一个**私有仓库**，例如 `gitpan-storage`（空仓库也可以，Gitpan 会自动初始化）。
2. 创建 Token（任选一种）：
   - 推荐 **Fine-grained token**：Settings → Developer settings → Personal access tokens → Fine-grained tokens。*Repository access* 只勾选存储仓库；*Repository permissions → Contents* 设为 **Read and write**
   - 或 **Classic token**：勾选 `repo`

> 存储仓库和本项目的代码仓库是两回事，请分开。

### 第二步：部署（三种方式任选其一）

#### 方式 A：控制台手动粘贴（无需命令行）

1. 登录 [Cloudflare 控制台](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Create Worker**，命名（如 `gitpan`）后 **Deploy**
2. 点击 **Edit code**，删除原内容，粘贴本项目 `worker.js` 的全部内容，**Deploy**
3. **Settings → Variables and Secrets** 中添加 `PASSWORD`（Secret）、`NAME`、`REPO`、`TOKEN`（Secret），再次 **Deploy**
4. （推荐）**Settings → Triggers → Cron Triggers** 添加 `17 3 * * *`

#### 方式 B：命令行（wrangler）

需要 Node.js 22.19 或更高版本（新版 wrangler 的要求）。

```bash
git clone https://github.com/dazzlingcomputer/gitpan.git
cd gitpan
npm install
npx wrangler login
npx wrangler secret put PASSWORD
npx wrangler secret put TOKEN
npx wrangler secret put NAME
npx wrangler secret put REPO
npx wrangler deploy
```

部署完成后终端会给出 `https://gitpan.<你的子域>.workers.dev`。

#### 方式 C：Fork + Cloudflare 连接 Git（可自动更新）

1. Fork 本仓库
2. Cloudflare 控制台 → **Workers & Pages** → **Create** → **Import a repository**，选择你的 Fork；部署命令保持 `npx wrangler deploy`，Worker 名称填 `gitpan`
3. 在该 Worker 的 **Settings → Variables and Secrets** 中添加环境变量（`wrangler.toml` 已设置 `keep_vars = true`，重新部署不会清掉它们）
4. 按下一节启用自动同步

绑定自定义域名：Worker → **Settings → Domains & Routes → Add**。部分网络环境访问 `workers.dev` 不稳定，建议绑定。

## Fork 自动跟随上游更新

仓库内置 `.github/workflows/sync-upstream.yml`：**每天检查一次**本项目是否有更新，有更新就合并到你的 Fork。配合方式 C，Cloudflare 会随之自动重新部署。

启用步骤：

1. Fork 后打开你的仓库 → **Actions** → 点击启用工作流（GitHub 默认禁用 Fork 的定时任务）
2. 选择 **Sync Upstream** → 若显示已停用，点 **Enable workflow** → **Run workflow** 测试一次

说明：

- 只做合并，不会强制覆盖你的改动；有冲突时任务失败，请在仓库首页用 **Sync fork** 手动处理
- 尽量不要修改仓库里的文件（变量放在 Cloudflare 控制台），可避免冲突
- 当上游修改了工作流文件时，默认权限无法合并。可创建带 **Contents** 和 **Workflows** 写权限的 Token，添加为仓库 Secret `SYNC_TOKEN`
- 在本功能之前（如 0.1.0 时期）Fork 的仓库里还没有这个工作流，需要先手动点一次 **Sync fork**
- 定时任务的实际执行时间可能比计划晚一些
- 手动粘贴部署（方式 A）不会自动更新，需要重新粘贴 `worker.js`

## 使用说明

- **打开**：单击文件夹进入，单击文件预览；勾选左侧复选框才算选中
- **右下角按钮**：未选中时上传文件 / 文件夹、新建文件夹；选中后重命名、移动、复制、下载、分享、删除
- **左上角图标**：更改网站图标 / 退出登录
- **上传框**：点折叠按钮缩小为悬浮球。任务结束后悬浮球保留：对勾表示完成（或已全部取消），感叹号表示有失败任务；点击展开
- **缩小播放**：预览窗口右上角的最小化按钮。悬浮窗可拖动，点击放大（手机上的点按规则见上文），右上角关闭按钮停止播放

### 分享

勾选内容 → **分享**，设置标题、有效期（1 / 7 / 30 天或永久）、提取码（无 / 随机 / 4–16 位自定义），得到 `https://域名/s/<ID>`。单个文件还可生成直链 `https://域名/d/<令牌>`。在“我的分享”中查看二维码、修改或删除。

- 分享页只读，访问者无法访问分享范围以外的内容
- 删除源文件会同步清理对应分享；删除分享不会删除文件
- 直链无需任何验证即可下载，请谨慎发送

### Office 预览

支持 `doc docx docm xls xlsx xlsm ppt pptx pptm pps ppsx`。Worker 生成 2 小时有效的签名链接交给微软 `view.officeapps.live.com` 渲染，因此需要公网可访问，且**文件内容会被微软服务器读取**。

## 存储结构

```
.gitpan/index.json            文件 / 文件夹索引
.gitpan/config.json           网站配置
.gitpan/shares.json           分享与直链记录
.gitpan/trash.json            回收站
.gitpan/progress.json         媒体播放进度
.gitpan/logo.bin              网站图标
.gitpan/thumbs/               云端缩略图
.gitpan/blobs/<文件ID>/00000   文件分片（每片 ≤ 20 MB）
```

移动 / 重命名只修改索引，复制引用同一批分片。提取码和直链密钥以明文保存在 `shares.json` 中，**请务必保持存储仓库为私有**，也不要手动改动 `.gitpan/`。

## 常见问题

| 现象 | 处理 |
| --- | --- |
| 页面提示“还差一步：配置环境变量” | 变量名拼写有误或尚未生效 |
| 找不到仓库 | 检查 `NAME` / `REPO` 拼写；Fine-grained Token 需勾选该仓库并授予 Contents 读写 |
| TOKEN 无效 / 只读 | 重新生成 Token，权限设为 Read and write |
| 找不到分支 | 检查或删除 `BRANCH` |
| 音视频卡顿 | 首次打开可刷新一次让 Service Worker 接管；需使用 https；在设置中调整缓存线程 |
| 播放引擎里只有 MSE | 正常现象：MKV / TS / 分片 MP4 只能用 MSE，见“播放引擎” |
| 视频只有声音或无法播放 | 浏览器不支持该编码（常见于 HEVC）。Gitpan 不转码，请下载观看 |
| MKV 有画面没声音 | 音轨多半是 AC-3 / DTS，见“视频格式支持” |
| `.mp4` 提示“没有可解析的音视频轨道” | 文件不完整或已损坏，请重新上传 |
| 日志出现 `Worker exceeded resource limits` | 超出套餐 CPU / 内存限制，降低缓存线程或升级付费版 |
| 缩略图不显示 | 确认设置中已开启；浏览器无法解码或音频无内嵌封面时显示默认图标 |
| 多文件下载只下载了一个 | 允许浏览器“下载多个文件”，或在设置中关闭分别下载 |
| Actions 同步失败 | 见“Fork 自动跟随上游更新” |

## 限制与注意事项

- **Cloudflare**：免费版每请求最多 50 个子请求、CPU 时间较短，超大文件下载和大文件夹打包可能受限；多线程播放会增加请求次数
- **GitHub**：仓库建议控制在几 GB 以内；删除文件后 Git 历史仍保留数据，仓库体积不会变小；API 有限流；请遵守服务条款
- **安全**：数据没有额外加密，请使用强密码，Token 只授予存储仓库权限
- 上传文件夹时空文件夹不会被创建
- 缩略图在浏览器端生成；音量记忆只保存在本设备

## 开发

`worker.js` 是构建产物，请修改 `src/` 后重新构建。

```bash
npm install
npm run build         # 生成 worker.js
npm run build:check   # 检查 worker.js 与 src/ 是否一致
cp .dev.vars.example .dev.vars && npm run dev   # 本地调试（Office 预览在本地不可用）
```

修改 `src/media/player.src.js` 后，请把它原样复制到 `player-src/gp-player.2.1.0-pre_release_1.readable.js`，两者保持一致。

### 测试

需要系统 `git`；浏览器测试另需 Playwright，夹具生成需 `zip p7zip lz4 zstd gcab genisoimage cpio`。GitHub 由本地模拟器代替。

```bash
node --test test/unit.test.mjs test/api.test.mjs
WORKERD=1 node --test --test-force-exit test/api.test.mjs   # 在 workerd 运行时里跑
RCLONE=rclone bash test/rclone.test.sh
PLAYWRIGHT=/path/to/playwright node test/e2e.mjs            # upload,archive,compress,ui,share
```

发布前建议手动检查：分别打开一个 MP4 和一个 MKV，确认“播放引擎”选项；编辑并保存一个文本文件；在手机宽度下预览 Markdown。

`src/vendor/mediabunny.min.js` 是 mediabunny 1.66.8 的裁剪打包，仅在升级该库时需要重新生成：

```bash
npm i --no-save mediabunny@1.66.8 esbuild
npx esbuild src/vendor/mediabunny.entry.js --bundle --minify --format=iife --charset=ascii --legal-comments=none \
  --banner:js='/*! mediabunny 1.66.8 (c) Vanilagy and contributors, MPL-2.0, https://github.com/Vanilagy/mediabunny */' \
  --outfile=src/vendor/mediabunny.min.js
```

```
gitpan/
├── worker.js                  单文件 Worker（可直接部署）
├── wrangler.toml
├── .github/workflows/         Fork 自动同步
├── scripts/build-worker.mjs   构建脚本
├── src/
│   ├── core/  sharing/  storage/   后端
│   ├── upload/  webdav/         Smart HTTP 通道、WebDAV 服务端
│   ├── shared/                  PACK、ZIP/TAR 写入器、压缩包安全检查（前后端共用）
│   ├── workers/                 上传 / 压缩包 Web Worker
│   ├── page/                  页面模板、样式、前端脚本（顺序见 app/order.json）
│   ├── media/player.src.js    视频播放器
│   ├── media/stream.js        MKV / TS / 分片 MP4 播放扩展（按需加载 /gp-stream.js）
│   ├── sw/gp-sw.js            Service Worker
│   └── vendor/                语法解析器 acorn（MIT）、解封装库 mediabunny（MPL-2.0）
└── player-src/                播放器可读版
```

## 更新日志

- **2.1.0(pre_release_1)**：Smart HTTP 上传通道、WebDAV、压缩包管理与在线压缩、三个 UI 修复
- **2.0.1**：见上文
- **2.0.0**：回收站；直链分享与二维码；全新视频 / 音频播放器与缩小化播放；播放进度同步；图片缩放、Markdown 与代码高亮、在线编辑器；缩略图；主题色、网站图标等个性化；设置页重做；Fork 自动同步
- **0.1.0**：删除时同步清理分享，删除前提示
- **0.1.0b**：文件分享、Office 预览
- **0.0.1b**：初始版本

## 许可

MIT

`worker.js` 内含第三方组件：[acorn](https://github.com/acornjs/acorn)（MIT）、[mediabunny](https://github.com/Vanilagy/mediabunny)（MPL-2.0，未做修改，许可证见 `src/vendor/mediabunny.LICENSE`）。
