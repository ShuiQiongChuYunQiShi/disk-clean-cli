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

// 4. scan --oddities 把体检写进报告；不带时默认没有该字段
{
  const { spawnSync } = require('child_process');
  const cli = path.join(__dirname, '..', 'bin', 'disk-clean.js');
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-od-scan-'));
  try {
    fs.writeFileSync(path.join(tree, 'empty.txt'), '');
    const repWith = path.join(tree, 'with.json');
    const repWithout = path.join(tree, 'without.json');
    const env = Object.assign({}, process.env);
    const a = spawnSync(process.execPath, [cli, 'scan', tree, '--oddities', '--report', repWith], { encoding: 'utf8', env: env, windowsHide: true });
    assert(a.status === 0, 'scan --oddities 应成功：' + (a.stdout || '') + (a.stderr || ''));
    const r1 = JSON.parse(fs.readFileSync(repWith, 'utf8'));
    assert(r1.oddities && r1.oddities.counts.emptyFiles >= 1,
      '--oddities 应把体检写进报告：' + JSON.stringify(r1.oddities));
    const b = spawnSync(process.execPath, [cli, 'scan', tree, '--report', repWithout], { encoding: 'utf8', env: env, windowsHide: true });
    assert(b.status === 0, 'scan 应成功：' + (b.stdout || '') + (b.stderr || ''));
    const r2 = JSON.parse(fs.readFileSync(repWithout, 'utf8'));
    assert(!r2.oddities, '默认扫描不应附带 oddities（额外 IO 必须显式开启）');
  } finally { fs.rmSync(tree, { recursive: true, force: true }); }
  n++;
}

// 7. 目录级 guard 校验（评审 P2-6）：目录/根/链接走完整 checkDestructivePath；
//    目录内普通文件只做词法级受保护/云同步检查（不再每文件 realpath），行为不变
{
  const guard = require('../lib/guard.js');
  const orig = guard.checkDestructivePath;
  let calls = 0;
  guard.checkDestructivePath = function () { calls++; return orig.apply(guard, arguments); };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-odd-guard-level-'));
  try {
    fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
    for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(root, 'e' + i + '.txt'), '');
    for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(root, 'sub', 's' + i + '.txt'), '');
    // 受保护后缀名（windows）：旧实现逐文件 checkDestructivePath 会拒绝，新实现词法检查同样拒绝
    fs.writeFileSync(path.join(root, 'windows'), '');
    const r = oddities.scan([root]);
    assert(r.ok === true && r.counts.emptyFiles === 35, '35 个普通空文件应被发现（windows 名被保护规则跳过）：' + JSON.stringify(r.counts));
    assert(!r.emptyFiles.some(function (x) { return path.basename(x.path).toLowerCase() === 'windows'; }), '受保护文件名 windows 仍必须被跳过');
    assert(calls <= 5, '目录级 guard 校验：普通文件不应逐文件调用 checkDestructivePath，实际调用 ' + calls + ' 次');
  } finally {
    guard.checkDestructivePath = orig;
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  n++;
}

console.log('PASS oddities.js（' + n + ' 组断言：空文件/占位排除/不可读/失效链接/age/上限截断/缺失根/受保护跳过/目录级 guard/源码契约/scan --oddities）');