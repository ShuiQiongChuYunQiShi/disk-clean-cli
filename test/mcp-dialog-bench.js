// test/mcp-dialog-bench.js — MCP 固定对话基准（v0.35.0）
//
// 守的是「占用解释 → 可释放量」的口径（18 组固定对话，合成树 + 只读）：
//   · 脚本在隔离 HOME 下生成合成树，只调 scan/report/explain/dry-run，不执行 confirm；
//   · 18 组全部 PASS（每组断言具体数字口径：junkTotal ≠ 可清理量、reclaim 分层、
//     estBytes 建议级估算 vs dry-run 计划值、review 不计入 cleanTotal、拒绝后可重试）；
//   · --json / --out 可归档，--only 可单跑，文本模式可读；
//   · 文档登记（BENCHMARKS.md 新节）与单源（executiveSummary/actionForType）。
// 不是计时门禁（耗时受机器影响）；只看口径与计数。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'mcp-dialog-bench.js');

function runBench(args, timeoutMs) {
  const r = spawnSync(process.execPath, [SCRIPT].concat(args), {
    cwd: ROOT, env: Object.assign({}, process.env), encoding: 'utf8',
    timeout: timeoutMs || 240000, windowsHide: true,
  });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-dialog-test-'));
try {
  // 1) 全量 18 组（--json --out）
  const outFile = path.join(tmp, 'result.json');
  const r = runBench(['--json', '--out', outFile]);
  assert(r.status === 0, 'mcp-dialog-bench 应成功退出：exit=' + r.status + '\n' + r.stderr.slice(0, 400));
  let out = null;
  try { out = JSON.parse(r.stdout); } catch (e) { throw new Error('FAIL: --json 输出不是合法 JSON：' + r.stdout.slice(0, 200)); }
  assert(out.mode === 'mcp-dialog-bench', 'mode 应为 mcp-dialog-bench，实际 ' + out.mode);
  assert(Array.isArray(out.groups) && out.groups.length === 18, '应有 18 组固定对话，实际 ' + (out.groups && out.groups.length));
  const ids = out.groups.map(function (g) { return g.id; });
  assert(ids.join(',') === Array.from({ length: 18 }, function (_, i) { return 'g' + (i < 9 ? '0' : '') + (i + 1); }).join(','),
    '组 id 应为 g01..g18，实际 ' + ids.join(','));
  const failed = out.groups.filter(function (g) { return !g.pass; });
  assert(failed.length === 0, '存在失败组：' + JSON.stringify(failed.map(function (g) { return { id: g.id, detail: g.detail }; })));
  assert(out.summary && out.summary.total === 18 && out.summary.passed === 18 && out.summary.failed === 0,
    'summary 应为 18/18，实际 ' + JSON.stringify(out.summary));
  assert(out.groups.every(function (g) { return typeof g.ask === 'string' && g.ask.length > 0 && typeof g.detail === 'string'; }),
    '每组应有 ask 与 detail（可读的对话问题与结论）');
  assert(out.env && out.env.node, '输出应包含环境信息（node 版本）');
  assert(fs.existsSync(outFile), '--out 应写出结果文件');
  const saved = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  assert(saved.mode === 'mcp-dialog-bench' && saved.summary.passed === 18, '--out 文件内容应与 stdout JSON 一致');

  // 2) 文本模式 + --only（夹具报告组，快速）
  const t = runBench(['--only', 'g11,g18'], 60000);
  assert(t.status === 0, '--only 文本模式应成功：exit=' + t.status + '\n' + t.stderr.slice(0, 200));
  assert(t.stdout.indexOf('PASS g11') >= 0 && t.stdout.indexOf('PASS g18') >= 0,
    '文本输出应包含 PASS g11/g18：' + t.stdout.slice(0, 300));
  assert(t.stdout.indexOf('MCP DIALOG BENCH: 2/2 passed') >= 0,
    '文本输出应包含 2/2 汇总：' + t.stdout.slice(-200));

  // 3) 单源与口径说明（静态锁：避免有人绕开 executiveSummary/reclaimBuckets 再手写一份 type→action 映射）
  const toolsSrc = fs.readFileSync(path.join(ROOT, 'lib', 'mcp', 'tools.js'), 'utf8');
  const reportSrc = fs.readFileSync(path.join(ROOT, 'lib', 'report.js'), 'utf8');
  assert(/reclaimOf\s*=\s*function\s*\(rep\)/.test(toolsSrc) && /reclaimBuckets\(rep\)/.test(toolsSrc),
    'disk_explain_usage 的 reclaim 分层必须复用 lib/report.js 的 reclaimBuckets()（v0.39.0 单源）');
  assert(/function reclaimBuckets\s*\(rep\)/.test(reportSrc) && /executiveSummary\(rep\)/.test(reportSrc),
    'lib/report.js reclaimBuckets 必须复用 executiveSummary()（单源）');
  assert(/junkTotalNote/.test(toolsSrc) && /不等于安全可清理量/.test(toolsSrc),
    'disk_explain_usage 必须输出 junkTotalNote（junkTotal 不是安全可清理量）');
  assert(toolsSrc.indexOf("'游戏资产':") >= 0, "catDirHint 应包含扩展名分类标签 '游戏资产' 的代表路径提示");

  // 4) 文档登记：BENCHMARKS.md 必须说明命令与口径（避免"有脚本无方法"）
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'BENCHMARKS.md'), 'utf8');
  assert(doc.indexOf('mcp-dialog-bench.js') >= 0, 'docs/BENCHMARKS.md 应登记 MCP 固定对话基准命令');
  assert(doc.indexOf('reclaim') >= 0 && doc.indexOf('junkTotal') >= 0,
    'docs/BENCHMARKS.md 应说明 reclaim 分层与 junkTotal 口径');
  assert(doc.indexOf('不执行 confirm') >= 0 || doc.indexOf('只读') >= 0,
    'docs/BENCHMARKS.md 应说明基准是只读的（不执行 confirm）');
  const cap = fs.readFileSync(path.join(ROOT, 'docs', 'CAPABILITY-MATRIX.md'), 'utf8');
  assert(cap.indexOf('reclaim') >= 0 && cap.indexOf('junkTotal') >= 0,
    'docs/CAPABILITY-MATRIX.md 应说明 disk_explain_usage 的 reclaim 分层与 junkTotal 口径');

  console.log('PASS mcp-dialog-bench.js（18 组固定对话全部通过；--json/--out/--only/文本模式可用；单源与文档登记已锁定）');
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* ignore */ }
}
