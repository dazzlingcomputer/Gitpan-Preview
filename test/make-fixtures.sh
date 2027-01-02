#!/usr/bin/env bash
# 用系统工具生成各种格式的测试压缩包。用法：bash test/make-fixtures.sh <输出目录>
# 需要：zip p7zip tar gzip bzip2 xz zstd lz4 gcab genisoimage cpio python3
set -euo pipefail
OUT=$(realpath -m "$1"); EXT=$(cd "$(dirname "$0")" && pwd)/fixtures/external
mkdir -p "$OUT/src/目录/子目录"
cd "$OUT/src"
printf '你好，压缩包\nline 2\n' >说明.txt
printf 'export const a = 1;\n' >目录/子目录/code.js
python3 - <<'PY'
import zlib,struct,os
def chunk(t,d): return struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d))
raw=b''.join(b'\0'+bytes([255,0,0])*8 for _ in range(8))
open('img.png','wb').write(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',8,8,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b''))
open('目录/data.bin','wb').write(os.urandom(300000))
PY
zip -qr ../a.zip .
zip -qr -P 'pass123' ../enc.zip .
7z a -bd -tzip -mem=AES256 -ppass123 ../aes.zip . >/dev/null
7z a -bd ../a.7z . >/dev/null
7z a -bd -ppass123 -mhe=on ../enc.7z . >/dev/null
tar -cf ../a.tar *; tar -czf ../a.tar.gz *; cp ../a.tar.gz ../b.tgz; tar -cjf ../a.tar.bz2 *; tar -cJf ../a.tar.xz *
tar -cf - * | zstd -q >../a.tar.zst
tar -cf - * | lz4 -q >../a.tar.lz4
gzip -c 说明.txt >../one.txt.gz; bzip2 -c 说明.txt >../one.txt.bz2; xz -c 说明.txt >../one.txt.xz
zstd -q -c 说明.txt >../one.txt.zst; lz4 -q -c 说明.txt >../one.txt.lz4
find . -type f | cpio -o -H newc --quiet >../a.cpio
genisoimage -quiet -J -R -input-charset utf-8 -o ../a.iso .
cd "$OUT/src" && gcab -c ../a.cab 说明.txt img.png 目录/data.bin
python3 - "$OUT" <<'PY'
import sys,zipfile,os
out=sys.argv[1]
with zipfile.ZipFile(out+'/zip64.zip','w',zipfile.ZIP_DEFLATED) as z:
    with z.open('大/zip64.txt','w',force_zip64=True) as f: f.write(b'zip64 entry')
with zipfile.ZipFile(out+'/evil.zip','w') as z:
    z.writestr('ok.txt','ok')
    z.writestr('../escape.txt','bad')
    i=zipfile.ZipInfo('link'); i.create_system=3; i.external_attr=(0o120777<<16); z.writestr(i,'/etc/passwd')
with zipfile.ZipFile(out+'/bomb.zip','w',zipfile.ZIP_DEFLATED) as z:
    with z.open('zeros.bin','w') as f:
        for _ in range(150): f.write(bytes(1<<20))
with zipfile.ZipFile(out+'/large.zip','w',zipfile.ZIP_STORED) as z:
    z.writestr('big.bin',os.urandom(30<<20)); z.writestr('small.txt','tail')
PY
cp "$EXT/test_read_format_rar.rar" "$OUT/rar4.rar"
cp "$EXT/test_read_format_rar5_compressed.rar" "$OUT/rar5.rar"
cp "$EXT/test_read_format_rar5_stored.rar" "$OUT/rar5-stored.rar"
cp "$EXT/test_read_format_rar5_encrypted.rar" "$OUT/rar5-enc.rar"
cp "$EXT/test_read_format_lha_lh7.lzh" "$OUT/lh7.lzh"
cp "$EXT/test_read_format_lha_header0.lzh" "$OUT/header0.lzh"
