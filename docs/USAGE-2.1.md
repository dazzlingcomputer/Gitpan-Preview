# 2.1.0(pre_release_1) 新功能使用说明

这是早期预览测试版，右下角始终显示版本号。请先在测试仓库上试用。

## 上传方式

设置 → 上传与并发：

- **上传方式**：自动选择（默认）/ REST API / Git Smart HTTP。
- **上传通道测速**：先验证 Smart HTTP 能否推送到你的仓库，再用约 20 MB 随机数据对比。结果保存后供“自动选择”使用；没测过时自动 = REST。

两种通道生成的文件完全一样，随时可以切换。Smart HTTP 使用同一个 `TOKEN`，会短暂创建 `refs/gitpan/tmp/*` 引用，上传完成后删除；中断残留的由每日定时任务清理（24 小时以上）。

## WebDAV

地址：`https://你的域名/dav/`　用户名：任意　密码：`WEBDAV_PASSWORD`（未设置时为 `PASSWORD`）

| 客户端 | 连接方法 | 测试状态 |
| --- | --- | --- |
| rclone | `rclone config` → webdav → vendor `other` | **实测通过**（上传、下载、同步、改名、复制、删除、Range） |
| Windows 10/11 | `net use Z: https://你的域名/dav/ /user:gitpan 密码` | 未实机测试 |
| Fedora KDE Dolphin | 地址栏输入 `webdavs://你的域名/dav/` | 未实机测试 |
| macOS Finder | 前往 → 连接服务器 → `https://你的域名/dav/` | 未实机测试 |

注意：

- **单个 PUT 受 Cloudflare 请求体上限限制**（Free / Pro 100 MB）。服务端把数据切成 20 MB 存储，但这**不能**绕过上限。更大的文件请用网页端上传。
- Free 套餐的 CPU 时间很少（每请求 10 ms），WebDAV 上传较大文件可能失败；线上环境未测试。
- Windows 默认只能下载约 47 MB 以内的文件，需调大注册表 `HKLM\SYSTEM\CurrentControlSet\Services\WebClient\Parameters\FileSizeLimitInBytes`。
- 覆盖、移动覆盖会永久删除旧版本（与网页“全部替换”一致）；`DELETE` 按回收站设置处理。
- `LOCK` 只是单个 Worker 实例内的建议锁；对不存在的文件加锁不会先创建空文件。`PROPPATCH` 接受但不保存属性。
- 每个写操作是一次 Git 提交，大量小文件会比较慢。

## 压缩包

点击压缩包即可浏览：搜索、排序、进入目录；点击文件预览；勾选后“下载所选”或“解压所选”；“解压全部”。可选择目标文件夹和是否建立同名子文件夹，重名时询问。进度条旁可取消（取消后不会写入索引）。解压和压缩期间请保持页面打开。

分享页可以浏览、预览、下载包内文件，不能解压到网盘。

## 在线压缩

勾选文件 / 文件夹后点右下角的压缩按钮，或在列表项上右键 → “压缩…”。设置名称、格式、等级、是否保留目录结构、输出位置。各格式限制见 [ARCHIVE-FORMATS.md](ARCHIVE-FORMATS.md)。
