# 0.1.6(b1) 更新说明

- 播放器重写：默认 WebCodecs，失败自动回退 MSE，MSE 也失败才弹错误窗口；5 段初始化时间线；网络连接速度（四个口径）；自适应预读与优先级；seek 代数；移动端音频与音量滑块；去掉引擎菜单 / 黄色提示 / 右下角关闭按钮 / 加载期缩略图。
- MSE：fMP4 初始化段逐字节复用原 sample entry；播放后做“有声无画面”检测。
- Worker：上游真实耗时 / 吞吐统计（`X-Gp-Up`、`/api/media-stats.upstreamSpeed`）；Service Worker v4：网络 / 缓存读取统计。
- 缩略图：云盘 / 本地 / 两者；批量单次提交；上传期间降级与推迟；图片打开耗时诊断。
- 上传：同时 1–3 个文件、全局槽位限并发、限流自动降级、索引提交串行、完成即刷新。
- 分享：直链分享（`/d/…`）、二维码（本地生成）、统一的“我的分享”（详情 / 修改 / 重新生成）。
- 设置：重新分组、高级选项（可搜索）、恢复默认设置、网站图标三种来源（本地 / 网盘 / 链接）。
- 新增接口：`POST /api/share/direct` · `POST /api/share/update` · `GET /api/thumbs/manifest` · `GET /api/thumb` · `PUT /api/thumbs/batch` · `POST /api/thumbs/delete` · `POST /api/logo/fetch`；公开：`GET|HEAD /d/<令牌>` · `/gp-qr.js` · `/gp-audio-worklet.js` · `/gp-player-legacy.js`。
- 数据：向后兼容，无需迁移操作（见 README）。
