// scripts/host-check.js — 宿主敏感测试本地双宿主检查（v0.36.0）
//
// 背景：CI（build/compat）只在 PowerShell 宿主跑全量；本地开发在 Git Bash。
// 曾两次因宿主差异在 CI 才暴露：
//   · test/remediation-f.js 的 currentUserSid 重试测试（Git Bash 的 Unix whoami vs
//     PowerShell 的 Windows whoami.exe）→ 7f55e94 改为 spawnSync 替身注入；
//   · test/engine-smoke.js 的未知扩展名分类依赖 os.tmpdir() 路径形状（wharf TMP 重定向）→ 3cd8901。
// 这个脚本把「宿主敏感套件」在两个宿主各跑一次：
//   1) direct：process.execPath 直接跑（继承当前宿主环境，通常是 Git Bash）；
//   2) powershell：用绝对路径 powershell.exe 启动 node 子进程（模拟 CI / wharf 宿主）。
// 找不到 powershell.exe 时显式失败（不静默跳过——跳过的检查不算证据）。
// 用法：node scripts/host-check.js [--json] [--suites a.js,b.js] [--timeout ms]
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const argv = process.argv.slice(2);
const AS_JSON = argv.indexOf('--json') >= 0;
const suitesIdx = argv.indexOf('--suites');
const timeoutIdx = argv.indexOf('--timeout');
const CUSTOM_SUITES = suitesIdx >= 0 && argv[suitesIdx + 1]
  ? String(argv[suitesIdx + 1]).split(',').map(function (s) { return s.trim(); }).filter(Boolean)
  : null;
const TIMEOUT_MS = timeoutIdx >= 0 && argv[timeoutIdx + 1] ? Number(argv[timeoutIdx + 1]) : 180000;

// 宿主敏感套件清单（改动这些套件或其依赖的 lib 时，本地必须在两个宿主各跑一次）。
// 选择标准：裸 node/powershell.exe 解析、whoami/PATH、os.tmpdir() 形状、子进程 env、并发文件系统。
const DEFAULT_SUITES = [
  'remediation-f.js',   // whoami/SID + lib/ps.js PowerShell 执行器
  'engine-smoke.js',    // os.tmpdir() 路径形状（AppData 语境）
  'statefile.js',       // 并发锁 / 瞬时 EPERM
  'cli-and-config.js',  // 裸 node / TEMP / 凭据环境变量
  'release-env.js',     // PowerShell 5.1 + 窄 PATH（wharf job 形状）
  'quick-scan.js',      // os.tmpdir() 上级目录夹具
  'mcp-protocol.js',    // 裸 powershell.exe / TMP / 子进程 env
];

function findPowershell() {
  const sysRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows';
  const p = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(p) ? p : null;
}
function tail(text) {
  return String(text || '').trim().split(/\r?\n/).slice(-3).join(' | ').slice(0, 300);
}
function statusOf(r) { return r.status === null || r.status === undefined ? -1 : r.status; }

function runDirect(suite, timeoutMs) {
  const t0 = Date.now();
  const file = path.join(ROOT, 'test', suite);
  const r = spawnSync(process.execPath, [file], {
    cwd: ROOT, env: Object.assign({}, process.env), encoding: 'utf8', timeout: timeoutMs, windowsHide: true,
  });
  return { status: statusOf(r), ms: Date.now() - t0, tail: tail((r.stdout || '') + (r.stderr || '')) };
}

function runPowershell(psExe, suite, timeoutMs) {
  const t0 = Date.now();
  const file = path.join(ROOT, 'test', suite);
  const q = function (s) { return "'" + String(s).replace(/'/g, "''") + "'"; };
  const cmd = '& ' + q(process.execPath) + ' ' + q(file);
  const r = spawnSync(psExe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], {
    cwd: ROOT, env: Object.assign({}, process.env), encoding: 'utf8', timeout: timeoutMs, windowsHide: true,
  });
  return { status: statusOf(r), ms: Date.now() - t0, tail: tail((r.stdout || '') + (r.stderr || '')) };
}

(function main() {
  const psExe = findPowershell();
  const suites = CUSTOM_SUITES || DEFAULT_SUITES;
  if (!psExe) {
    const msg = '找不到 powershell.exe（' + (process.env.SystemRoot || 'C:\\Windows') + '\\System32\\WindowsPowerShell\\v1.0\\powershell.exe）—— 双宿主检查无法执行，显式失败（不静默跳过）';
    if (AS_JSON) console.log(JSON.stringify({ mode: 'host-check', ok: false, error: msg, results: [], summary: { total: 0, passed: 0, failed: 0 } }, null, 2));
    else console.error('FAIL ' + msg);
    process.exit(1);
  }
  const results = [];
  for (const suite of suites) {
    const direct = runDirect(suite, TIMEOUT_MS);
    const ps = runPowershell(psExe, suite, TIMEOUT_MS);
    const ok = direct.status === 0 && ps.status === 0;
    results.push({ suite: suite, ok: ok, direct: direct, powershell: ps });
    if (!AS_JSON) {
      console.log((ok ? 'PASS ' : 'FAIL ') + suite + '  direct=' + direct.status + '(' + direct.ms + 'ms)' +
        ' powershell=' + ps.status + '(' + ps.ms + 'ms)' + (ok ? '' : '\n      ' + (direct.status !== 0 ? 'direct: ' + direct.tail : '') + (ps.status !== 0 ? ' | powershell: ' + ps.tail : '')));
    }
  }
  const passed = results.filter(function (r) { return r.ok; }).length;
  const failed = results.length - passed;
  const out = {
    mode: 'host-check',
    ok: failed === 0,
    powershell: psExe,
    suites: suites,
    results: results,
    summary: { total: results.length, passed: passed, failed: failed },
    env: { node: process.version, platform: process.platform, arch: process.arch },
  };
  if (AS_JSON) console.log(JSON.stringify(out, null, 2));
  else console.log('\n==== HOST CHECK: ' + passed + '/' + results.length + ' suites passed (direct + PowerShell) ====');
  if (failed > 0) process.exit(1);
})();
