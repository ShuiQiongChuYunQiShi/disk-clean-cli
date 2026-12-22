// test/recyclebin.js — 回收站 $I 严格解析与 Shell fallback 纯函数（T-05/T-06）
//
// 背景：旧 parseIFile 从 offset 24 把剩余字节全解成字符串再找 ":\\"（启发式），
// 不校验 v2 pathLen，UNC / \\?\ / 截断 / 尾部垃圾都会错位；Shell fallback 只拿显示名
// 当 originalPath，导致条目不可恢复又在列表里误导。本套件用合成 buffer/JSON 守严格解析，
// 不触碰真实回收站。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const path = require('path');
const recyclebin = require('../lib/recyclebin.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const FT = 133000000000000000n; // 2026-ish FILETIME (100ns since 1601)
function makeIFile(pathStr, opts) {
  const o = opts || {};
  const version = o.version === undefined ? 2 : o.version;
  const size = o.size === undefined ? 12345n : BigInt(o.size);
  const p = Buffer.from(String(pathStr), 'utf16le');
  const head = Buffer.alloc(24);
  head.writeBigUInt64LE(BigInt(version), 0);
  head.writeBigInt64LE(size, 8);
  head.writeUInt32LE(Number(FT & 0xffffffffn), 16);
  head.writeUInt32LE(Number((FT >> 32n) & 0xffffffffn), 20);
  if (version === 2) {
    const extra = Buffer.alloc(4);
    extra.writeUInt32LE(o.pathLen !== undefined ? o.pathLen : String(pathStr).length, 0);
    let tail = Buffer.alloc(o.tailBytes || 0);
    return Buffer.concat([head, extra, p, tail]);
  }
  return Buffer.concat([head, p]);
}

let n = 0;

// 1. v2 正常解析：盘符/CJK/长路径/UNC/扩展前缀/时间/大小
{
  const drivePath = 'C:\\Users\\测试用户\\Documents\\很长很长的目录名称\\文件.txt';
  const r = recyclebin.parseIFile(makeIFile(drivePath));
  assert(r && r.version === 2 && r.originalPath === drivePath && r.size === 12345,
    'v2 盘符路径应精确解析：' + JSON.stringify(r));
  assert(typeof r.deletedAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(r.deletedAt), 'deletedAt 应为 ISO 字符串：' + r.deletedAt);

  const unc = '\\\\server\\share\\dir\\a.txt';
  const rU = recyclebin.parseIFile(makeIFile(unc));
  assert(rU && rU.originalPath === unc, 'v2 UNC 路径应精确解析：' + JSON.stringify(rU));

  const ext = '\\\\?\\C:\\very\\long\\path\\file.bin';
  const rE = recyclebin.parseIFile(makeIFile(ext));
  assert(rE && rE.originalPath === ext, 'v2 \\\\?\\C:\\ 扩展路径应精确解析：' + JSON.stringify(rE));

  const rTail0 = recyclebin.parseIFile(makeIFile(drivePath, { tailBytes: 8 }));
  assert(rTail0 && rTail0.originalPath === drivePath, 'v2 尾部 NUL 填充应允许');
  n++;
}

// 2. v1 路径（无 pathLen，路径从 offset 24 开始，遇 NUL 结束）
{
  const p = 'D:\\OldStyle\\file.log';
  const v1 = recyclebin.parseIFile(makeIFile(p, { version: 1 }));
  assert(v1 && v1.version === 1 && v1.originalPath === p, 'v1 路径应解析：' + JSON.stringify(v1));
  n++;
}

// 3. 拒绝畸形/不可信输入（fail-closed，不靠启发式猜）
{
  const good = makeIFile('C:\\Users\\a\\b.txt');
  assert(recyclebin.parseIFile(Buffer.alloc(0)) === null, '空 buffer 应拒绝');
  assert(recyclebin.parseIFile(Buffer.alloc(23)) === null, '过短 buffer 应拒绝');
  assert(recyclebin.parseIFile(makeIFile('C:\\a.txt', { version: 3 })) === null, '未知版本应拒绝');
  assert(recyclebin.parseIFile(makeIFile('C:\\a.txt', { pathLen: 0 })) === null, 'pathLen=0 应拒绝');
  assert(recyclebin.parseIFile(makeIFile('C:\\a.txt', { pathLen: 9999 })) === null, 'pathLen 越界应拒绝');
  assert(recyclebin.parseIFile(makeIFile('C:\\a.txt', { pathLen: 2 })) === null, 'pathLen 小于实际路径应拒绝（不留垃圾）');
  assert(recyclebin.parseIFile(makeIFile('relative\\path.txt')) === null, '相对路径应拒绝');
  const badTail = makeIFile('C:\\a.txt', { tailBytes: 4 });
  badTail[badTail.length - 1] = 0x41;
  assert(recyclebin.parseIFile(badTail) === null, '非 NUL 尾部垃圾应拒绝');
  assert(recyclebin.parseIFile(makeIFile('C:\\a.txt', { size: -1 })) === null, '负 size 应拒绝');
  assert(recyclebin.parseIFile(makeIFile('C:\\a.txt', { size: '9007199254740992' })) === null, '超过安全整数的 size 应拒绝（不静默丢精度）');
  assert(recyclebin.parseIFile(good).originalPath === 'C:\\Users\\a\\b.txt', '合法样本仍应正常解析');
  // 截断路径：宣称长度比 buffer 长
  const trunc = makeIFile('C:\\Users\\a\\b.txt');
  assert(recyclebin.parseIFile(trunc.slice(0, 30)) === null, '截断路径 buffer 应拒绝');
  n++;
}

// 4. Shell fallback JSON：有 DeletedFrom 才 restorable；缺失/非法只读
{
  const json = JSON.stringify([
    { Name: 'doc.pdf', Path: 'C:\\$Recycle.Bin\\S-1-5-21\\$RABC.pdf', DeletedFrom: 'D:\\Work\\Docs', DateDeleted: '2026-12-01T10:00:00.000Z', Size: 2048 },
    { Name: 'photo.jpg', Path: 'C:\\$Recycle.Bin\\S-1-5-21\\$RDEF.jpg', DeletedFrom: '', DateDeleted: null, Size: 'bad' },
    { Name: 'unc.txt', Path: 'C:\\$Recycle.Bin\\S-1-5-21\\$RGHI.txt', DeletedFrom: '\\\\server\\share\\pics', Size: 10 },
  ]);
  const items = recyclebin.parseShellFallbackJson(json);
  assert(items.length === 3, '应解析 3 条 fallback：' + JSON.stringify(items));
  assert(items[0].fallback === true && items[0].restorable === true &&
    items[0].originalPath === path.win32.join('D:\\Work\\Docs', 'doc.pdf') && items[0].size === 2048 &&
    items[0].deletedAt === '2026-12-01T10:00:00.000Z',
    '有 DeletedFrom 的 fallback 应可恢复且带原始位置/大小/时间：' + JSON.stringify(items[0]));
  assert(items[1].restorable === false && items[1].size === 0 && /只读/.test(items[1].reason || ''),
    '缺少 DeletedFrom 的 fallback 应只读且不能伪造原路径：' + JSON.stringify(items[1]));
  assert(items[2].restorable === true && items[2].originalPath === '\\\\server\\share\\pics\\unc.txt',
    'UNC DeletedFrom 应组合为可恢复的 UNC 原始路径：' + JSON.stringify(items[2]));
  assert(recyclebin.parseShellFallbackJson('{bad').length === 0, '坏 JSON 应返回空数组而非崩溃');
  assert(recyclebin.parseShellFallbackJson(JSON.stringify({ Name: 'single', Path: 'C:\\x', DeletedFrom: 'C:\\dir' })).length === 1,
    '单对象 JSON 应兼容（ConvertTo-Json 单条行为）');
  n++;
}

// 5. 源码契约：restore() 必须拒绝不可恢复 fallback / 非绝对原路径，且 fallback 使用 ExtendedProperty JSON
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'recyclebin.js'), 'utf8');
  assert(/hit\.restorable === false/.test(src), 'restore() 必须拒绝 restorable:false 的 fallback 条目');
  assert(/isAbsoluteWindowsPath\(originalPath\)/.test(src), 'restore() 必须校验原路径为绝对 Windows 路径');
  assert(/System\.Recycle\.DeletedFrom/.test(src) && /ConvertTo-Json/.test(src),
    'Shell fallback 必须通过 ExtendedProperty 取原始位置并输出 JSON');
  n++;
}

console.log('PASS recyclebin.js（' + n + ' 组断言：v2/v1 严格解析、畸形拒绝、Shell fallback JSON/只读标记、restore 源码契约）');
