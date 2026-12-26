// test/bench-scan.js — 性能基准脚本的合成数据集模式（R5 / L3）
//
// 不设耗时门禁（机器/缓存/负载都会影响计时）；守的是：
//   · --dataset 在隔离 HOME 里生成确定性的合成树，不读/不写真实用户目录；
//   · walk / dedup / oddities 的计数与合成数据集一致（结果正确，数字才可信）；
//   · MFT 在目录数据集模式下如实跳过（不伪造数字）；
//   · --json / --out 输出可归档，且脚本文本模式可读。
'use strict';
require('./_isolate.js');

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

function assert(cond, msg) { if (!cond) throw new Error('FAIL: ' + msg); }

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'bench-scan.js');

function runBench(args) {
  // 子进程继承覆盖率环境（NODE_V8_COVERAGE）：scripts/bench-scan.js 现纳入覆盖率测量，
  // test/bench-scan.js 通过 --dataset 覆盖其生成/测量/输出路径（MFT 盘符分支不在本地执行）。
  const env = Object.assign({}, process.env);
  const r = spawnSync(process.execPath, [SCRIPT].concat(args), {
    cwd: ROOT, env: env, encoding: 'utf8', timeout: 120000, windowsHide: true,
  });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-bench-test-'));
try {
  const outFile = path.join(tmp, 'result.json');
  const r = runBench(['--dataset', '--files', '40', '--dirs', '4', '--dup-groups', '3', '--json', '--out', outFile]);
  assert(r.status === 0, 'bench-scan --dataset 应成功退出：exit=' + r.status + '\n' + r.stderr.slice(0, 300));
  let out = null;
  try { out = JSON.parse(r.stdout); } catch (e) { throw new Error('FAIL: --json 输出不是合法 JSON：' + r.stdout.slice(0, 200)); }
  assert(out.mode === 'dataset', 'mode 应为 dataset');
  assert(out.dataset && out.dataset.files === 40 && out.dataset.dirs === 4 && out.dataset.dupGroups === 3,
    'dataset 元数据应与参数一致：' + JSON.stringify(out.dataset));
  assert(out.dataset.emptyFiles === 2, '40 文件的 5% 应为 2 个空文件，实际 ' + out.dataset.emptyFiles);
  assert(out.dataset.bytes > 0 && out.dataset.generatedMs >= 0, 'dataset 字节数/生成耗时应有值');
  assert(out.walk && out.walk.exitCode === 0 && out.walk.files === 40 && out.walk.bytes === out.dataset.bytes,
    'walk 结果应与合成数据集一致：' + JSON.stringify(out.walk));
  assert(out.walk.peakRssMb !== undefined, 'walk 应记录峰值 RSS');
  assert(out.dedup && out.dedup.ok === true && out.dedup.groups === 3,
    'dedup 应识别 3 组重复：' + JSON.stringify(out.dedup));
  assert(out.oddities && out.oddities.ok === true && out.oddities.files === 40 && out.oddities.emptyFiles === 2,
    'oddities 应检查全部 40 文件并识别 2 个空文件：' + JSON.stringify(out.oddities));
  assert(out.mft && out.mft.skipped && /目录/.test(out.mft.skipped),
    'MFT 在合成目录模式应如实跳过：' + JSON.stringify(out.mft));
  assert(out.env && out.env.node && out.env.toolVersion, '输出应包含环境信息（node/工具版本）');
  assert(fs.existsSync(outFile), '--out 应写出结果文件');
  const saved = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  assert(saved.mode === 'dataset' && saved.dataset.files === 40 && saved.walk.files === 40, '--out 文件内容应与 stdout JSON 一致');

  // 文本模式：合成数据集摘要可读（不要求 JSON）
  const t = runBench(['--dataset', '--files', '12', '--dirs', '2', '--dup-groups', '2']);
  assert(t.status === 0, 'bench-scan 文本模式应成功：exit=' + t.status + '\n' + t.stderr.slice(0, 200));
  assert(t.stdout.indexOf('dataset 12 files') >= 0 && t.stdout.indexOf('walk') >= 0 && t.stdout.indexOf('dedup') >= 0 && t.stdout.indexOf('odd') >= 0,
    '文本输出应包含 dataset/walk/dedup/oddities 摘要：' + t.stdout.slice(0, 300));
  assert(t.stdout.indexOf('竞品') >= 0 || t.stdout.indexOf('competitor') >= 0 || t.stdout.indexOf('MFT') >= 0,
    '文本输出应保留说明（MFT 口径/竞品手工）');
  // 基准库文档必须登记，并包含 dataset 复现命令（避免"有脚本无方法"）
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'BENCHMARKS.md'), 'utf8');
  assert(doc.indexOf('--dataset') >= 0 && doc.indexOf('docs/REAL-ENVIRONMENT-CHECKLIST.md') >= 0,
    'docs/BENCHMARKS.md 应说明 --dataset 复现命令并指向真实环境清单');
  assert(fs.readFileSync(path.join(ROOT, 'docs', 'README.md'), 'utf8').indexOf('BENCHMARKS.md') >= 0,
    'docs/README.md 必须登记 BENCHMARKS.md');

  console.log('PASS bench-scan.js（合成数据集 walk/dedup/oddities 计数一致；--json/--out/文本模式可用；MFT 目录模式如实跳过）');
} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}
