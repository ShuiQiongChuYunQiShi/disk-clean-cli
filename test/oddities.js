// test/oddities.js — 问题文件只读检测（空文件 / 不可读 / 失效链接）与安全边界
//
// 全部在隔离临时树里构造，不触碰真实用户数据，也不删除任何真实文件。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const os = require('os');
const path = require('path');
const oddities = require('../lib/oddities.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

let n = 0;

// 1. 临时树：空文件、正常文件、有意义的空占位、失效 junction、正常 junction、受保护目录
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-odd-'));
  try {
    fs.writeFileSync(path.join(root, 'empty.txt'), '');
    fs.writeFileSync(path.join(root, '.gitkeep'), '');
    fs.writeFileSync(path.join(root, 'normal.txt'), 'hello');
    fs.mkdirSync(path.join(root, 'real-dir'));
    fs.writeFileSync(path.join(root, 'real-dir', 'inner.txt'), 'x');
    // 正常 junction 与失效 junction（Windows 上 junction 不需要管理员）
    if (process.platform === 'win32') {
      fs.symlinkSync(path.join(root, 'real-dir'), path.join(root, 'good-junction'), 'junction');
      fs.symlinkSync(path.join(root, 'missing-target'), path.join(root, 'bad-junction'), 'junction');
    } else {
      fs.symlinkSync(path.join(root, 'real-dir'), path.join(root, 'good-link'));
      fs.symlinkSync(path.join(root, 'missing-target'), path.join(root, 'bad-link'));
    }

    const r = oddities.scan([root], { maxItems: 100 });
    assert(r.ok === true, 'scan 应成功：' + JSON.stringify(r).slice(0, 200));
    const empties = r.emptyFiles.map(function (x) { return path.basename(x.path); });
    assert(empties.indexOf('empty.txt') >= 0, '空文件应被发现：' + JSON.stringify(empties));
    assert(empties.indexOf('.gitkeep') < 0, '有意义的空占位默认不应列入：' + JSON.stringify(empties));
    assert(r.unreadable.length === 0, '正常文件不应被判不可读：' + JSON.stringify(r.unreadable));
    const broken = r.brokenLinks.map(function (x) { return path.basename(x.path); });
    assert(broken.length === 1 && /bad-(junction|link)/.test(broken[0]),
      '只应报告失效链接（正常链接不报）：' + JSON.stringify(broken));
    assert(r.counts.emptyFiles >= 1 && r.counts.brokenLinks === 1, 'counts 应与列表一致：' + JSON.stringify(r.counts));
    assert(r.scanned.files >= 3 && r.scanned.dirs >= 2, 'scanned 统计应有值：' + JSON.stringify(r.scanned));

    // 2. minAgeDays：刚创建的空文件不应被列入
    const rAge = oddities.scan([root], { minAgeDays: 30 });
    assert(rAge.emptyFiles.length === 0, 'minAgeDays=30 时刚创建的空文件应被过滤：' + JSON.stringify(rAge.emptyFiles));

    // 3. maxItems 截断：三个空文件、上限 1
    fs.writeFileSync(path.join(root, 'e2.txt'), '');
    fs.writeFileSync(path.join(root, 'e3.txt'), '');
    const rCap = oddities.scan([root], { maxItems: 1 });
    assert(rCap.emptyFiles.length === 1 && rCap.truncated === true && rCap.counts.emptyFiles >= 3,
      'maxItems 应截断列表但 counts 仍真实：' + JSON.stringify({ len: rCap.emptyFiles.length, tr: rCap.truncated, c: rCap.counts }));

    // 3b. maxFiles 是遍历上限，不只是检查数：达到上限后必须停止，scanned.files 不得继续增长
    const rFiles = oddities.scan([root], { maxFiles: 2 });
    assert(rFiles.truncated === true && rFiles.scanned.files <= 2,
      'maxFiles 应停止遍历而不是继续走完整棵树：' + JSON.stringify({ files: rFiles.scanned.files, tr: rFiles.truncated }));

    // 4. 不存在的根 → 明确失败（不返回空清单冒充“没问题”）
    const rBad = oddities.scan([path.join(root, '__nope__')]);
    assert(rBad.ok === false && /不可访问/.test(rBad.error || ''), '不存在的根应失败：' + JSON.stringify(rBad));
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  n++;
}

// 5. 受保护路径：Windows 目录（或测试树里的受保护段）必须被跳过，不列举系统文件
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-odd-guard-'));
  try {
    const winDir = path.join(root, 'Windows', 'System32');
    fs.mkdirSync(winDir, { recursive: true });
    fs.writeFileSync(path.join(winDir, 'empty.dll'), '');
    fs.writeFileSync(path.join(root, 'top-empty.txt'), '');
    const r = oddities.scan([root]);
    const paths = r.emptyFiles.map(function (x) { return x.path.toLowerCase(); });
    assert(paths.some(function (p) { return p.indexOf('top-empty.txt') >= 0; }), '根下文件应被发现');
    assert(!paths.some(function (p) { return p.indexOf('windows') >= 0; }), '受保护目录必须跳过：' + JSON.stringify(paths));
  } finally {
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  n++;
}

// 6. 源码契约：必须 lstat（不跟随链接）且逐个过 guard
{
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'oddities.js'), 'utf8');
  assert(/fs\.lstatSync\(/.test(src) && !/fs\.statSync\(/.test(src), 'oddities 必须用 lstat 不跟随链接');
  assert(/guard\.checkDestructivePath\(/.test(src), 'oddities 必须对每个路径过安全闸门');
  n++;
}

console.log('PASS oddities.js（' + n + ' 组断言：空文件/占位排除/不可读/失效链接/age/上限截断/缺失根/受保护跳过/源码契约）');
