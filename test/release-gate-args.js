// test/release-gate-args.js - the release gate must actually receive its arguments
//
// Why: e914ce2 joined two PowerShell statements into one line
// (`Write-Output "..."$gateArgs = @(...)`). It parses fine, but PowerShell treats the
// assignment pieces as more arguments to Write-Output, so $gateArgs stayed empty.
// The gate then ran node with no subcommand (or only --wharf-approval), and every
// release was blocked with a misleading "no valid human approval".
// release-env.js could not see it: it only runs -EnvCheck, which exits before the gate.
'use strict';
require('./_isolate.js');   // T1: state-dir isolation (must precede any lib require)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'publish-release.ps1');
const VERSION = require('../lib/version.js').VERSION;   // never hardcode: a bump must not break this test
const src = fs.readFileSync(SCRIPT, 'utf8');
const lines = src.split(/\r?\n/);

// ---- 1. static shape: no assignment may be glued onto Write-Output ----
const glued = lines.filter((l) => l.indexOf('Write-Output') >= 0 && /=\s*@\(/.test(l));
assert(glued.length === 0,
  'Write-Output 与赋值粘在同一行：PowerShell 会把赋值当成 Write-Output 的参数，变量永远不会被赋值：\n  ' +
  glued.join('\n  '));

const gateAssign = lines.findIndex((l) => /^\s*\$gateArgs\s*=\s*@\(/.test(l));
const gateRun = lines.findIndex((l) => l.indexOf('RunNative $nodeExe $gateArgs') >= 0);
assert(gateAssign >= 0, '找不到 $gateArgs 的赋值行');
assert(gateRun >= 0, '找不到 RunNative $nodeExe $gateArgs 的调用行');
assert(gateAssign < gateRun,
  '$gateArgs 必须在被使用前赋值（赋值行 ' + (gateAssign + 1) + '，调用行 ' + (gateRun + 1) + '）');

// ---- 1b. static shape: release docs gate must be called after prerequisites, before heavy steps ----
const docsGate = lines.findIndex((l) => l.indexOf("release-docs.js', '--check-guide'") >= 0);
assert(docsGate >= 0, 'publish-release.ps1 必须调用 release-docs.js --check-guide <ver>（发布文档 fail-closed 门禁）');
const prereqLine = lines.findIndex((l) => l.indexOf('release prerequisites present') >= 0);
assert(prereqLine >= 0 && prereqLine < docsGate,
  '发布文档门禁必须在 notes/guide 存在性检查之后执行（prereq=' + (prereqLine + 1) + ' docsGate=' + (docsGate + 1) + '）');
assert(/if \(\$docsGate\.code -ne 0\)/.test(src) && /Fail \("Release blocked: release docs gate failed/.test(src),
  '发布文档门禁失败必须 Fail 退出，不得继续发布');

// ---- 1c. static shape: a released tag must not be republished by accident ----
// The upload uses --clobber, so without these checks a rerun on newer HEAD could replace
// the assets of an already-released version while the tag still points at the old commit.
assert(/\[switch\]\$Rerelease/.test(src), 'publish-release.ps1 必须提供显式的 -Rerelease 开关');
assert(/if \(-not \$Rerelease -and \$tagCommit -ne \$headCommit\)/.test(src),
  '发布前必须断言 tag commit == HEAD（除非显式 -Rerelease）');
assert(/already published/.test(src) && /\$ghNow\.status -eq 'released'/.test(src),
  '已发布版本（RELEASE-STATUS.json）默认必须拒绝重发');
assert(/if \(\$Rerelease -and \$buildCommit -ne \$tagCommit\)/.test(src),
  '重发模式必须要求构建 commit == tag commit（不能把 HEAD 的新构建挂到旧 tag）');
assert(/update-release-status\.js/.test(src),
  '发布成功后必须回写 docs/RELEASE-STATUS.json');
// 回写必须用完整 40 位 tag commit：$buildCommit 是 checksums.txt 里的短 hash，
// lib/release-status.js 会拒绝（2026-12-23 v0.10.0 实际发布时因此回写失败）。
{
  const commitArg = lines.find((l) => /'--commit'/.test(l));
  assert(commitArg && commitArg.indexOf('$tagCommit') >= 0,
    "回写 RELEASE-STATUS 的 --commit 必须使用 \$tagCommit（完整 hash），实际行：" + commitArg);
}

// ---- 1d. P1-7：安装器绑定必须 fail-closed（缺 .engine.sha256 不得只 WARN 继续发） ----
assert(!/WARN \$instEngineFp missing/.test(src),
  'publish-release.ps1 不得对缺失的安装器引擎哈希只告警；缺文件必须 Fail 阻断发布');
assert(/if \(-not \(Test-Path \$instEngineFp\)\)[\s\S]{0,220}Fail \(/.test(src),
  'publish-release.ps1 必须在 $instEngineFp 缺失时调用 Fail（P1-7 fail-closed）');
assert(/\$instSha -ne \$engineSha\)[\s\S]{0,200}Fail \(/.test(src),
  'publish-release.ps1 必须在安装器内嵌引擎哈希不一致时 Fail');

// ---- 2. behaviour: the gate really receives check/--version/--wharf-approval ----
const SYSTEM_ROOT = process.env.SystemRoot || 'C:\\Windows';
const PS = path.join(SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
assert(fs.existsSync(PS), 'powershell.exe not found at ' + PS + ' (this project is Windows-only)');

// The directory deliberately contains a space: this also covers RunNative's
// Start-Process quoting (a defect fixed in 1b4d678).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release gate args '));
const approvalFile = path.join(dir, 'fake approval.json');
fs.writeFileSync(approvalFile, JSON.stringify({ kind: 'not-a-real-approval' }), 'utf8');

const r = spawnSync(PS,
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, VERSION, '-ApprovalFile', approvalFile],
  { encoding: 'utf8', timeout: 120000, windowsHide: true, env: Object.assign({}, process.env) });
const out = (r.stdout || '') + (r.stderr || '');
fs.rmSync(dir, { recursive: true, force: true });

assert(r.status !== 0, '伪审批必须被门禁拒绝，exit=' + r.status);
assert(out.indexOf('bad option') < 0,
  'node 收到了不认识的参数（--wharf-approval 被当成 node 选项）——说明 $gateArgs 没有带上 check/--version：\n' + out);
assert(out.indexOf('ArgumentList') < 0,
  'Start-Process 收到空 ArgumentList——说明 $gateArgs 为空：\n' + out);
assert(out.indexOf('not-a-real-approval') >= 0 || out.indexOf('kind') >= 0,
  '门禁应给出 approval.js 的具体拒绝理由，而不是笼统的“没有审批”：\n' + out);
assert(out.indexOf('==> 1/7') < 0, '门禁失败后不得进入 preflight：\n' + out);

// ---- 3. behaviour: no -ApprovalFile => rejected at the gate (wharf-only) ----
// 2027-01-02: release approval is wharf-only. Local approval.js confirm is retired; a
// bare `publish-release.ps1 <ver>` must stop at step 0 and point at `wharf release`.
{
  const r2 = spawnSync(PS, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT, VERSION],
    { encoding: 'utf8', timeout: 120000, windowsHide: true, env: Object.assign({}, process.env) });
  const out2 = (r2.stdout || '') + (r2.stderr || '');
  assert(r2.status !== 0, '不带 -ApprovalFile 必须被拒（发布审批只走码头），exit=' + r2.status);
  assert(out2.indexOf('wharf-only') >= 0 && out2.indexOf('wharf release') >= 0,
    '缺 -ApprovalFile 的拒绝信息应明确 wharf-only 并提示 wharf release：\n' + out2.slice(0, 500));
  assert(out2.indexOf('approval.js confirm is retired') >= 0,
    '应说明本地 approval.js confirm 已停用：\n' + out2.slice(0, 500));
  assert(out2.indexOf('==> 1/7') < 0 && out2.indexOf('==> 2/7') < 0,
    '门禁失败后不得进入 preflight/tag：\n' + out2.slice(0, 500));
}

console.log('PASS release-gate-args.js');
