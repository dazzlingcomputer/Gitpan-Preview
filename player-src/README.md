# 播放器源码（可读版）

`gp-player.2.1.0-pre_release_1.readable.js` 与 `src/media/player.src.js` 内容一致，是内嵌进 `worker.js`（`PLAYER_JS`）的播放器 bundle 的格式化可读版。
仓库里没有播放器的原始 TypeScript 工程，历次修改（含 2.0.1）都是直接在 bundle 上进行的。

2.0.1 起，MKV / TS 等容器的支持放在独立模块 `src/media/stream.js`，播放器 bundle 里只增加了少量接入点（`gpStreamOpen`）。
