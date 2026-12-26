// test/version-consistency.js - 版本单一事实源一致性（评审 P2-4）
//
// 版本号曾散落在 6 处，只有一条 bump 脚本串联；漏改一处就会出现
// "安装包写 0.4.1、GUI 页脚写 0.4.0"这类漂移。本测试守住收敛结果：
//   1) 所有字面量派生源 == lib/version.js 的 VERSION
//   2) bin/disk-clean.js 与 lib/serve.js 不得再写死版本号，必须引用 version.js
'use strict';
require('./_isolate.js');   // T1：状态目录隔离（必须早于任何 require lib）
const fs = require('fs');
const path = require('path');
const { verify, VERSION } = require('../lib/version.js');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const v = verify();
if (!v.ok) {
  for (const m of v.mismatches) {
    console.error('版本源不一致: ' + m.name + ' -> ' + (m.error || ('实际 ' + m.version + ' ≠ ' + VERSION)));
  }
  throw new Error('FAIL: ' + v.mismatches.length + ' 个版本源与 lib/version.js 不一致');
}
assert(/^\d+\.\d+\.\d+$/.test(VERSION), 'VERSION 语义化：' + VERSION);
assert(v.sources.length >= 7, '至少覆盖 7 个版本源，实际 ' + v.sources.length);

// ---- GUI 壳 / 安装器最小 smoke（P2-9）----
// 真实编译安装器由 CI 执行（build-installer.ps1 + 引擎哈希断言）；这里做本机可跑的
// 结构 smoke：关键源文件存在、iss 引用的仓库源存在、构建链步骤齐全、壳配置正确。
{
  const ROOT = path.join(__dirname, '..');
  const mustExist = [
    'installer/disk-clean-ui.iss', 'scripts/build-installer.ps1', 'scripts/make-icon.ps1',
    'gui/shell/DiskCleanUi.csproj', 'gui/shell/Program.cs', 'gui/shell/MainForm.cs',
    'gui/shell/app.manifest', 'gui/shell/app.ico', 'gui/web/index.html', 'gui/web/core.js', 'LICENSE',
  ];
  for (const rel of mustExist) {
    assert(fs.existsSync(path.join(ROOT, rel)), 'installer smoke：缺少 ' + rel);
  }
  const iss = fs.readFileSync(path.join(ROOT, 'installer/disk-clean-ui.iss'), 'utf8');
  assert(/Source:\s*"\.\.\\gui\\stage\\disk-clean-ui\.exe"/.test(iss) && /Source:\s*"\.\.\\gui\\stage\\engine\.exe"/.test(iss),
    'iss 必须打包 GUI 壳与引擎（gui\\stage\\disk-clean-ui.exe / engine.exe）');
  assert(/Source:\s*"\.\.\\gui\\stage\\web\\\*"/.test(iss) && /Source:\s*"\.\.\\gui\\stage\\LICENSE"/.test(iss),
    'iss 必须打包 web/ 与 LICENSE');
  assert(fs.existsSync(path.join(ROOT, 'gui', 'web')) && fs.existsSync(path.join(ROOT, 'LICENSE')),
    'iss 引用的 web/ 与 LICENSE 源必须存在于仓库');
  const bi = fs.readFileSync(path.join(ROOT, 'scripts/build-installer.ps1'), 'utf8');
  for (const re of [/make-icon\.ps1/, /dotnet publish gui\\shell\\DiskCleanUi\.csproj/, /build-sea\.ps1/,
    /Copy-Item[^\n]*engine\.exe/, /ISCC|& \$iscc/, /\.engine\.sha256/]) {
    assert(re.test(bi), 'build-installer.ps1 缺少构建/绑定步骤：' + re);
  }
  const csproj = fs.readFileSync(path.join(ROOT, 'gui/shell/DiskCleanUi.csproj'), 'utf8');
  assert(/<OutputType>WinExe<\/OutputType>/.test(csproj) && /Microsoft\.Web\.WebView2/.test(csproj),
    'GUI 壳 csproj 应为 WinExe 并引用 WebView2');
  assert(/asInvoker/.test(fs.readFileSync(path.join(ROOT, 'gui/shell/app.manifest'), 'utf8')),
    'GUI 壳 manifest 应为 asInvoker（按需提权）');
  for (const f of ['gui/shell/Program.cs', 'gui/shell/MainForm.cs']) {
    assert(fs.readFileSync(path.join(ROOT, f), 'utf8').trim().length > 200, 'GUI 壳源码不应为空：' + f);
  }
}

console.log('PASS version-consistency: v' + VERSION + '（' + v.sources.length + ' 个版本源一致；GUI 壳/安装器结构 smoke 通过）');
