// test/junction-guard.js — 扫描不跟随联接点/符号链接（v0.7.3）
//
// 为什么需要这个文件：
//   旧实现在 walk() 里把 `en.isSymbolicLink()` 也塞进 childDirs，于是扫描会进入 Link 目标。
//   realpath 去重（visited）确实防住了**重复计数**，但遍历顺序决定了结果：
//   C:\Documents and Settings（junction → C:\Users）按字母序先被访问，占用了 visited 里的
//   realpath，真正的 C:\Users 随后被判成 cycle 跳过。实测后果（2026-11-11 的真实 C 盘扫描）：
//     · 报告里 1422 处用户文件路径全被标成 "C:\Documents and Settings\..."，C:\Users 出现 0 次；
//     · 该联接点同时被列为「可整理的散落目录」（标称 304 GB），用户照做会去 rename 系统联接点。
//
//   本测试构造一个真实联接点，断言：目标目录只被统计一次、且路径用真实路径而非链接名。
'use strict';
require('./_isolate.js');   // T1：状态目录隔离（必须早于任何 require lib）

const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const repo = path.join(__dirname, '..');

// 建目录联接点。Windows 上可用 mklink /J（junction，无需管理员）。
// 非 Windows 或创建失败时返回 false，让测试降级为 skip 而不是假通过。
function makeJunction(linkPath, targetPath) {
  if (process.platform !== 'win32') return false;
  try {
    execFileSync('cmd', ['/c', 'mklink', '/J', linkPath, targetPath], {
      stdio: 'pipe', windowsHide: true, timeout: 30000,
    });
    return fs.existsSync(linkPath);
  } catch (e) {
    return false;
  }
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-junc-'));
  let junctionMade = false;
  try {
    // 布局（模拟 C:\Documents and Settings → C:\Users 的形状）：
    //   <tmp>\real\target\data.bin      真实数据
    //   <tmp>\aaa_link  -> <tmp>\real   联接点（名字排序在前，复现真实盘的访问顺序）
    const realDir = path.join(tmp, 'real');
    const targetDir = path.join(realDir, 'target');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, 'data.bin'), Buffer.alloc(1024 * 1024, 'x'));

    const linkPath = path.join(tmp, 'aaa_link');
    junctionMade = makeJunction(linkPath, realDir);

    if (!junctionMade) {
      // 无法建联接点时不假装通过：明确说明本平台/权限下未覆盖。
      console.log('SKIP junction-guard.js — 本环境无法创建目录联接点（非 Windows 或无权限）');
      return;
    }

    // 扫描整个 tmp（既是链接父目录，也包含真实目录）。
    // 走 CLI：engine.js 只导出 run()，扫描报告由 CLI 落盘（其他套件也是这么做的）。
    const reportFile = path.join(tmp, 'report.json');
    execFileSync('node', [path.join(repo, 'bin', 'disk-clean.js'), 'scan', tmp, '--report', reportFile], {
      encoding: 'utf8', timeout: 180000, windowsHide: true,
    });
    const rep = JSON.parse(fs.readFileSync(reportFile, 'utf8'));

    assert(rep && rep.summary, '扫描应返回 summary');
    const sk = rep.summary.skipped || {};

    // 1) 必须记录了 junction 跳过计数，且 ≥1
    assert(typeof sk.junction === 'number' && sk.junction >= 1,
      '应跳过至少 1 个联接点，实际 skipped.junction=' + sk.junction);

    // 2) 文件只被算一次：data.bin 是 1MB，总量应约 1MB（允许文件系统元数据误差）
    const totalBytes = rep.summary.totalBytes || 0;
    assert(totalBytes > 0, '总量应大于 0');
    assert(totalBytes < 1.5 * 1024 * 1024,
      '联接点不应导致数据被重复统计：期望 ≈1MB，实际 ' + (totalBytes / 1024 / 1024).toFixed(2) + 'MB');

    // 3) 文件计数：只有 1 个数据文件（不要因为跟随链接而变成 2）
    assert(rep.summary.totalFiles === 1,
      '文件应只统计 1 个，实际 ' + rep.summary.totalFiles);

    // 4) 报告里出现的路径必须是真实路径，不能是链接名
    const dump = JSON.stringify(rep);
    assert(dump.indexOf('aaa_link') < 0,
      '报告不应把联接点路径标为文件位置（旧缺陷：用户文件被标成联接点路径）');

    console.log('PASS junction-guard.js');
  } finally {
    // 必须先删联接点再删目录，否则递归删除可能穿透链接
    try {
      if (junctionMade) fs.rmSync(path.join(tmp, 'aaa_link'), { recursive: false, force: true });
    } catch (e) { /* ignore */ }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
})().catch(function (e) {
  console.error('FAIL junction-guard.js — ' + (e && e.message ? e.message : e));
  process.exit(1);
});
