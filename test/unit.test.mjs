/* 纯函数单元测试：node --test test/unit.test.mjs（需要系统 unzip / python3） */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const root = path.resolve(import.meta.dirname, '..');
const fflate = createRequire(import.meta.url)('fflate');
const src = (f) => fs.readFileSync(path.join(root, 'src/shared', f), 'utf8');
const L = new Function(src('archive-util.js') + src('zipwriter.js') + ';return {arSafePath, arCheck, arOuter, lz4Decode, createZip, createTar, AR_LIMITS};')();

test('路径与炸弹防护', () => {
  for (const bad of ['../a', 'a/../../b', '/etc/passwd', 'C:\\x', 'a\u0000b', 'a/'.repeat(40) + 'f']) assert.equal(L.arSafePath(bad), null, bad);
  assert.equal(L.arSafePath('./目录//文件.txt'), '目录/文件.txt');
  assert.throws(() => L.arCheck([{ path: 'a', size: 300 * 1048576 }], 100000), /压缩比/);
  assert.throws(() => L.arCheck([{ path: null, raw: '../a', size: 1 }], 1), /不安全/);
  assert.throws(() => L.arCheck(Array(10001).fill({ path: 'a', size: 0 }), 1), /项目过多/);
  assert.throws(() => L.arCheck([{ path: 'a', size: 3 * 1073741824 }], 3e9), /超过上限/);
});

for (const force64 of [false, true]) {
  test('ZIP 写入器输出可被 unzip / Python 校验' + (force64 ? '（ZIP64 结构）' : ''), () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-z-'));
    const parts = [];
    const z = L.createZip((u) => parts.push(Buffer.from(u)), fflate, 6, force64);
    const data = crypto.randomBytes(200000);
    z.add('空/', 0, 0, () => {});
    z.add('中文.bin', data.length, Date.now(), (cb) => { cb(data.subarray(0, 70000)); cb(data.subarray(70000)); });
    z.end();
    const file = path.join(dir, 'a.zip');
    fs.writeFileSync(file, Buffer.concat(parts));
    execFileSync('unzip', ['-tq', file]);
    const out = execFileSync('python3', ['-c', 'import zipfile,sys,hashlib;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(hashlib.sha256(z.read("中文.bin")).hexdigest())', file]).toString().trim();
    assert.equal(out, crypto.createHash('sha256').update(data).digest('hex'));
    fs.rmSync(dir, { recursive: true });
  });
}

test('LZ4 解码与 lz4 命令行一致', () => {
  for (const data of [Buffer.from('abcabcabc'.repeat(100000)), crypto.randomBytes(5 * 1048576), Buffer.alloc(0)]) {
    const packed = execFileSync('lz4', ['-q', '-c'], { input: data, maxBuffer: 1 << 26 });
    assert.ok(Buffer.from(L.lz4Decode(packed, 1 << 26)).equals(data));
  }
  assert.throws(() => L.lz4Decode(execFileSync('lz4', ['-q', '-c'], { input: Buffer.alloc(1000000) }), 1000), /上限/);
});
