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
//    （这两条分支依赖真实回收站里 list() 的条目，隔离环境无法注入，因此保留源码契约断言）
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'recyclebin.js'), 'utf8');
  assert(/hit\.restorable === false/.test(src), 'restore() 必须拒绝 restorable:false 的 fallback 条目');
  assert(/isAbsoluteWindowsPath\(originalPath\)/.test(src), 'restore() 必须校验原路径为绝对 Windows 路径');
  assert(/System\.Recycle\.DeletedFrom/.test(src) && /ConvertTo-Json/.test(src),
    'Shell fallback 必须通过 ExtendedProperty 取原始位置并输出 JSON');
  n++;
}

// 6. restore() 行为：用注入的 $I/$R 夹具验证真实恢复逻辑（不触碰真实回收站）
{
  const os = require('os');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-rb-restore-'));
  try {
    // 6a. 成功恢复：$R 被移动回原路径，$I 被删除
    const target = path.join(base, 'restored', 'doc.txt');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const i1 = path.join(base, '$IAAA111.txt');
    const r1 = path.join(base, '$RAAA111.txt');
    fs.writeFileSync(i1, makeIFile(target));
    fs.writeFileSync(r1, 'payload');
    const rs1 = recyclebin.restore([i1]);
    assert(rs1.length === 1 && rs1[0].ok === true && rs1[0].restoredTo === target,
      'restore 应把 $R 恢复到原路径：' + JSON.stringify(rs1));
    assert(fs.readFileSync(target, 'utf8') === 'payload', '恢复后的内容应与 $R 一致');
    assert(!fs.existsSync(r1) && !fs.existsSync(i1), '恢复后 $R 与 $I 都不应残留');

    // 6b. 目标已存在：不覆盖，改用 uniquePath 生成 "(restored)" 名字
    fs.writeFileSync(target, 'existing');
    const i2 = path.join(base, '$IBBB222.txt');
    const r2 = path.join(base, '$RBBB222.txt');
    fs.writeFileSync(i2, makeIFile(target));
    fs.writeFileSync(r2, 'payload2');
    const rs2 = recyclebin.restore([i2]);
    assert(rs2[0].ok === true && rs2[0].restoredTo !== target && /restored/.test(rs2[0].restoredTo),
      '目标已存在时应改名为唯一路径：' + JSON.stringify(rs2));
    assert(fs.readFileSync(target, 'utf8') === 'existing', '同名冲突时绝不覆盖已有文件');
    assert(fs.readFileSync(rs2[0].restoredTo, 'utf8') === 'payload2', '改名恢复的内容应正确');

    // 6c. $R 缺失：明确失败，不假成功
    const i3 = path.join(base, '$ICCC333.txt');
    fs.writeFileSync(i3, makeIFile(path.join(base, 'missing.txt')));
    const rs3 = recyclebin.restore([i3]);
    assert(rs3[0].ok === false && /R file missing/.test(rs3[0].error),
      '$R 缺失时必须失败并说明原因：' + JSON.stringify(rs3));
    assert(!fs.existsSync(path.join(base, 'missing.txt')), '$R 缺失时不应创建目标文件');

    // 6d. 非 $I 前缀且不在回收站列表中的 key：库层必须拒绝（评审 P3-6）
    const rs4 = recyclebin.restore([path.join(base, 'plain-not-a-key.txt')]);
    assert(rs4.length === 1 && rs4[0].ok === false && /必须是回收站 \$I/.test(rs4[0].error || ''),
      '非 $I 前缀的任意路径 key 必须被拒绝：' + JSON.stringify(rs4));

    // 6e. v0.41.0：小写 $i key 必须按 $R 解析恢复，不得把 $I 元数据当文件恢复
    const i5 = path.join(base, '$iDDD444.txt');
    const r5 = path.join(base, '$RDDD444.txt');
    const target5 = path.join(base, 'restored', 'lower.txt');
    fs.writeFileSync(i5, makeIFile(target5));
    fs.writeFileSync(r5, 'payload-lower');
    const rs5 = recyclebin.restore([i5]);
    assert(rs5.length === 1 && rs5[0].ok === true, '小写 $i key 应正常恢复：' + JSON.stringify(rs5));
    assert(fs.existsSync(target5) && fs.readFileSync(target5, 'utf8') === 'payload-lower',
      '小写 $i key 恢复的应是 $R 的内容（不是 $I 元数据）：' + JSON.stringify({
        exists: fs.existsSync(target5),
        content: fs.existsSync(target5) ? fs.readFileSync(target5, 'utf8').slice(0, 24) : null,
      }));
    assert(!fs.existsSync(r5), '小写 $i key 恢复后 $R 应被移走');
    assert(!fs.existsSync(i5), '小写 $i key 恢复后 $I 元数据应被清理');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
  n++;
}

console.log('PASS recyclebin.js（' + n + ' 组断言：v2/v1 严格解析、畸形拒绝、Shell fallback JSON/只读标记、restore 源码契约与行为）');
