// test/host-check.js — 宿主敏感测试的双宿主检查（v0.36.0）
//
// 守的是：CI 只覆盖 PowerShell 宿主，本地（Git Bash）必须能在两个宿主都验证宿主敏感套件：
//   · scripts/host-check.js --json --suites engine-smoke.js：direct + powershell 两个宿主都 exit 0；
//   · 失败/不存在的套件必须让脚本非 0（不静默跳过、不吞失败）；
//   · dev.js verify 必须包含双宿主检查步骤（且提供 host-check 子命令）；
//   · 流程文档（MAINTENANCE 的 flaky 登记/双宿主行、PLAYBOOK 的候选重建规则、AGENTS 工作规则）已固化。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'host-check.js');

function run(args, timeoutMs) {
  const r = spawnSync(process.execPath, [SCRIPT].concat(args), {
    cwd: ROOT, env: Object.assign({}, process.env), encoding: 'utf8',
    timeout: timeoutMs || 180000, windowsHide: true,
  });
  return { status: r.status === null ? -1 : r.status, stdout: r.stdout || '', out: (r.stdout || '') + (r.stderr || '') };
}

// 1) 单套件（engine-smoke.js，最快）在直接宿主 + PowerShell 宿主都应通过
{
  const r = run(['--json', '--suites', 'engine-smoke.js']);
  assert(r.status === 0, 'host-check engine-smoke 应通过：exit=' + r.status + '\n' + r.out.slice(0, 400));
  let j = null;
  try { j = JSON.parse(r.stdout); } catch (e) { throw new Error('FAIL: --json 输出不可解析：' + r.stdout.slice(0, 200)); }
  assert(j.mode === 'host-check' && j.ok === true, 'mode 应为 host-check 且 ok=true');
  assert(Array.isArray(j.suites) && j.suites.length === 1 && j.suites[0] === 'engine-smoke.js', 'suites 应只含 engine-smoke.js：' + JSON.stringify(j.suites));
  const it = (j.results || [])[0];
  assert(it && it.ok === true && it.direct.status === 0 && it.powershell.status === 0,
    'direct 与 powershell 两个宿主都应 exit 0：' + JSON.stringify(it).slice(0, 320));
  assert(typeof it.direct.ms === 'number' && typeof it.powershell.ms === 'number', '应记录两宿主耗时');
  assert(j.powershell && /powershell\.exe$/i.test(j.powershell), '应记录绝对路径 powershell.exe：' + j.powershell);
  assert(j.summary && j.summary.total === 1 && j.summary.passed === 1 && j.summary.failed === 0, 'summary 应为 1/1：' + JSON.stringify(j.summary));
}

// 2) 失败不得被吞：不存在的套件 → 非 0（且两个宿主都失败）
{
  const bad = run(['--json', '--suites', '__definitely_missing__.js'], 60000);
  assert(bad.status !== 0, '不存在的套件必须让 host-check 非 0（失败不得被吞）');
  let j = null;
  try { j = JSON.parse(bad.stdout); } catch (e) { j = null; }
  assert(j && j.ok === false && j.summary.failed === 1, '失败结果应写入 JSON（ok=false, failed=1）');
  const it = (j.results || [])[0];
  assert(it && it.ok === false && it.direct.status !== 0 && it.powershell.status !== 0,
    '两个宿主都应报非 0：' + JSON.stringify(it).slice(0, 240));
}

// 3) 静态：dev.js verify 包含双宿主检查步骤 + host-check 子命令；默认清单覆盖已知宿主敏感套件
{
  const devSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'dev.js'), 'utf8');
  assert(/host-check\.js/.test(devSrc) && /双宿主检查/.test(devSrc), 'dev.js verify 应包含双宿主检查步骤（scripts/host-check.js）');
  assert(/cmd === 'host-check'/.test(devSrc), "dev.js 应提供 host-check 子命令");
  const hostSrc = fs.readFileSync(SCRIPT, 'utf8');
  assert(/remediation-f\.js/.test(hostSrc) && /engine-smoke\.js/.test(hostSrc) && /statefile\.js/.test(hostSrc),
    'host-check 默认清单应包含 remediation-f / engine-smoke / statefile');
  assert(/powershell\.exe/.test(hostSrc) && /不静默跳过/.test(hostSrc),
    'host-check 应显式使用 powershell.exe 并在缺失时显式失败（不静默跳过）');
}

// 4) 流程文档固化（v0.36.0）
{
  const maint = fs.readFileSync(path.join(ROOT, 'docs', 'MAINTENANCE.md'), 'utf8');
  assert(/## 已知 flaky 登记/.test(maint), 'docs/MAINTENANCE.md 应包含「## 已知 flaky 登记」');
  assert(/statefile\.js/.test(maint) && /remediation-f\.js/.test(maint), 'flaky 登记应包含 statefile 并发 EPERM 与 remediation-f SID 宿主依赖');
  assert(/task-runner\.js/.test(maint), 'flaky 登记应包含 task-runner TTL 偶发记录');
  assert(/host-check|双宿主/.test(maint), 'MAINTENANCE 周期表应登记双宿主检查');
  assert(/发布指南新鲜度/.test(maint) && /每个内部迭代/.test(maint), 'MAINTENANCE 周期表应登记「每个内部迭代后查发布指南新鲜度」');
  assert(/候选重建/.test(maint), 'MAINTENANCE 周期表应登记候选重建规则');
  const play = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASE-PLAYBOOK.md'), 'utf8');
  assert(/候选重建规则/.test(play) && /只重建一次/.test(play), 'RELEASE-PLAYBOOK 应包含候选重建规则（只重建一次）');
  assert(/本地双宿主检查/.test(play), 'RELEASE-PLAYBOOK §4.4 应包含本地双宿主检查铁律');
  const agents = fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8');
  assert(/双宿主/.test(agents) && /候选重建/.test(agents) && /flaky/.test(agents),
    'AGENTS.md 工作规则应包含双宿主、候选重建、flaky 登记');
}

console.log('PASS host-check.js（双宿主引擎冒烟通过；失败非 0；dev.js verify 接线与流程文档已锁定）');
