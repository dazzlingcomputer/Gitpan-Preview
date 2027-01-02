#!/usr/bin/env bash
# 用真实的 rclone 客户端测试 WebDAV。RCLONE=/path/to/rclone bash test/rclone.test.sh
set -euo pipefail
cd "$(dirname "$0")/.."
RCLONE=${RCLONE:-rclone}
PORT=8791
W=$(mktemp -d)
PORT=$PORT node test/host.mjs >"$W/host.log" 2>&1 &
HOST=$!
trap 'kill $HOST 2>/dev/null; rm -rf "$W"' EXIT
for i in $(seq 50); do curl -s -o /dev/null "http://127.0.0.1:$PORT/dav/" -X OPTIONS && break; sleep 0.2; done
export RCLONE_CONFIG=$W/none RCLONE_CONFIG_GP_TYPE=webdav RCLONE_CONFIG_GP_URL="http://127.0.0.1:$PORT/dav/" RCLONE_CONFIG_GP_VENDOR=other RCLONE_CONFIG_GP_USER=me
RCLONE_CONFIG_GP_PASS=$($RCLONE obscure 'pw-测试'); export RCLONE_CONFIG_GP_PASS
mkdir -p "$W/src/子目录 A/深层" "$W/back"
head -c 3000000 /dev/urandom >"$W/src/随机.bin"
head -c 22000000 /dev/urandom >"$W/src/子目录 A/两个分片.bin"
echo "内容" >"$W/src/子目录 A/深层/特殊 #%&+=[] 名称.txt"
: >"$W/src/空文件"
Q="--retries 1 --low-level-retries 1 -q"
step() { echo "ok - $1"; }
$RCLONE $Q copy "$W/src" gp:rc; step "copy 上传（含中文、特殊字符、空文件、>20MB）"
$RCLONE $Q check --download "$W/src" gp:rc; step "check --download 内容一致"
$RCLONE $Q copy gp:rc "$W/back"; diff -r "$W/src" "$W/back"; step "下载回本地与原始一致"
echo "新版本内容更长" >"$W/src/子目录 A/深层/特殊 #%&+=[] 名称.txt"
$RCLONE $Q sync "$W/src" gp:rc; $RCLONE $Q check --download "$W/src" gp:rc; step "sync 覆盖更新"
$RCLONE $Q moveto "gp:rc/随机.bin" "gp:rc/子目录 A/改名.bin"; test "$($RCLONE lsf gp:rc/子目录\ A | grep -c 改名.bin)" = 1; step "moveto 改名"
$RCLONE $Q copyto "gp:rc/子目录 A/改名.bin" "gp:rc/副本.bin"; test "$($RCLONE cat gp:rc/副本.bin | sha256sum)" = "$(sha256sum <"$W/src/随机.bin")"; step "copyto 服务端复制"
test "$($RCLONE cat gp:rc/副本.bin --offset 100 --count 50 | sha256sum)" = "$(tail -c +101 "$W/src/随机.bin" | head -c 50 | sha256sum)"; step "Range 读取"
$RCLONE $Q deletefile gp:rc/副本.bin; $RCLONE $Q purge gp:rc; test -z "$($RCLONE lsf gp: )"; step "deletefile / purge 删除"
