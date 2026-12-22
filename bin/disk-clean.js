#!/usr/bin/env node
// disk-clean — Windows 磁盘清理与分析 CLI
// 用法见 --help。安全默认：所有破坏性操作需 --yes 显式确认，先 --dry-run 预览。
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

// require 用字面量路径：打包器（esbuild/pkg）静态分析才能内联依赖
const { run, buildMarkdown } = require('../lib/engine.js');
const audit = require('../lib/audit.js');
const organize = require('../lib/organize.js');
const clean = require('../lib/clean.js');
const configLib = require('../lib/config.js');
const scheduleLib = require('../lib/schedule.js');
const mftLib = require('../lib/mftscan.js');
const healthLib = require('../lib/health.js');
const dedupLib = require('../lib/dedup.js');
const quotaLib = require('../lib/quota.js');
const similarLib = require('../lib/similar-images.js');
const restoreLib = require('../lib/restore.js');
const i18nLib = require('../lib/i18n.js');
const guard = require('../lib/guard.js');
const drivesLib = require('../lib/drives.js');
const { parseOpts, hasFlag, hasYes, hasDryRun } = require('../lib/cli-args.js');

// ---------- 内部引擎直跑模式（SEA 单文件环境：scan 子进程用 --internal-scan 自我调用） ----------
if (process.argv[2] === '--internal-scan') {
  const engArgs = process.argv.slice(3);
  run(engArgs).then(function(res) {
    if (res && res.error) process.stdout.write('\n' + JSON.stringify({ ok: false, error: res.error }));
    else process.stdout.write('\n' + JSON.stringify(res.data));
    process.exit(res && res.exitCode ? res.exitCode : 0);
  }).catch(function(e) {
    process.stderr.write('HELPER_ERROR: ' + (e && e.stack ? e.stack : String(e)));
    process.exit(2);
  });
  return;
}

// ---------- 内部任务子进程模式（T-03：serve/MCP 只读长任务隔离） ----------
// 协议见 lib/task-runner.js 顶部注释。只跑 lib/worker-tasks.js 的静态 allowlist；
// 未知任务 exit 2，任务异常 exit 1，结果写 result 文件 + stdout 一行 {ok:true}。
if (process.argv[2] === '--internal-task') {
  const taskName = process.argv[3];
  const workerTasks = require('../lib/worker-tasks.js');
  const parseTaskArgv = function (argv) {
    const out = {};
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (typeof a === 'string' && a.startsWith('--')) {
        const k = a.slice(2);
        const v = argv[i + 1];
        if (v !== undefined && !String(v).startsWith('--')) { out[k] = v; i++; }
        else out[k] = true;
      }
    }
    return out;
  };
  (async function () {
    let resultPath = null;
    try {
      const opts = parseTaskArgv(process.argv.slice(4));
      resultPath = typeof opts.result === 'string' ? opts.result : null;
      const reqPath = typeof opts.request === 'string' ? opts.request : null;
      const progressPath = typeof opts.progress === 'string' ? opts.progress : null;
      const cancelPath = typeof opts['cancel-file'] === 'string' ? opts['cancel-file'] : null;
      let req = {};
      if (reqPath) {
        let raw = fs.readFileSync(reqPath, 'utf8');
        if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
        req = JSON.parse(raw);
      }
      const statefile = require('../lib/statefile.js');
      const writeProgress = function (obj) {
        if (!progressPath) return;
        try { statefile.atomicWriteJson(progressPath, obj, { timeoutMs: 200 }); } catch (e) { /* ignore */ }
      };
      writeProgress({ task: taskName, phase: 'running', startedAt: new Date().toISOString() });
      const ctx = {
        isCancelled: function () { return !!(cancelPath && fs.existsSync(cancelPath)); },
        progress: writeProgress,
      };
      const out = await workerTasks.runInternal(taskName, req, ctx);
      if (resultPath) statefile.atomicWriteJson(resultPath, { ok: true, result: out });
      process.stdout.write(JSON.stringify({ ok: true }) + '\n');
      process.exitCode = 0;
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      try {
        if (resultPath) require('../lib/statefile.js').atomicWriteJson(resultPath, { ok: false, error: msg });
      } catch (e2) { /* ignore */ }
      process.stderr.write('TASK_ERROR: ' + (e && e.stack ? e.stack : msg) + '\n');
      process.stdout.write(JSON.stringify({ ok: false, error: msg }) + '\n');
      process.exitCode = (e && e.code === 'UNKNOWN_TASK') ? 2 : 1;
    }
  })();
  return;
}

const BS = '\\';
const VER = require('../lib/version.js').VERSION;
const suggest = require('../lib/suggest.js');

// 清理类型与命令清单，作为"最接近匹配"建议的候选（E2/E3）。
// 这两个清单必须与实现一致：capability-matrix 套件会断言 COMMANDS 与 switch 里的
// case 完全对应，所以不会出现"建议了一个并不存在的命令"这种更迷惑人的错误。
const CLEAN_TYPES = ['junk-temp', 'empty-dirs', 'duplicates', 'stale-large', 'recycle-bin'];
const COMMANDS = ['scan', 'report', 'organize', 'fix-shortcuts', 'clean', 'recycle', 'audit', 'config',
  'schedule', 'doctor', 'mftscan', 'health', 'drives', 'quota', 'dedup', 'similar', 'serve', 'mcp',
  'build-info', 'version', 'help'];

// SEA（单文件 exe）检测：node 环境 spawn 需带脚本路径，SEA 环境直接自我调用
let IS_SEA = false;
try { IS_SEA = !!(require('node:sea') && require('node:sea').isSea()); } catch (e) { IS_SEA = false; }

// ---------- 终端输出 ----------
const C = {
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', red: '\x1b[31m',
  green: '\x1b[32m', yellow: '\x1b[33m', blue: '\x1b[34m', cyan: '\x1b[36m', gray: '\x1b[90m'
};
function useColor() { return process.stdout.isTTY && !process.env.NO_COLOR }
function col(code, s) { return useColor() ? code + s + C.reset : s }
function fmtBytes(n) {
  if (!n || n < 0) return '0 B';
  const u = ['B','KB','MB','GB','TB'];
  let v = n, k = 0;
  while (v >= 1024 && k < u.length - 1) { v /= 1024; k++; }
  return v.toFixed(v >= 100 ? 0 : 1) + ' ' + u[k];
}

// parseOpts 已抽到 lib/cli-args.js（显式布尔/值选项表，单测见 test/cli-and-config.js）。

// ---------- 命令: scan ----------
async function cmdScan(o) {
  const roots = (o._.length ? o._ : await listDrives());
  if (roots.length === 0) return fail('未指定扫描根目录');
  const reportPath = o.values.report || audit.reportFile();
  const progressPath = path.join(os.tmpdir(), 'dsk-progress-' + process.pid + '.json');
  const ex = (o.values.exclude || '').split(';').filter(Boolean);
  const argv = ['--roots', roots.join(';'), '--suggest'];
  if (o.values.exclude) argv.push('--exclude', o.values.exclude);
  if (o.values.config) argv.push('--config', o.values.config);
  if (o.values.lang) argv.push('--lang', o.values.lang);
  if (o.flags['no-mft']) argv.push('--no-mft');
  argv.push('--report', reportPath, '--progress', progressPath);
  // ---- E6：扫描前把"将要扫描什么"说清楚 ----
  // 扫描是只读的，但**范围搞错**的代价很实在：以为在扫 D 盘、实际把 C 盘也遍历了一遍
  // （整盘遍历可达数分钟），或者反过来以为全覆盖、其实漏了。
  // GUI 一直有范围弹窗，CLI 此前只打印一行"正在扫描: C:\ D:\"就开跑——多范围时要求确认，
  // 与 GUI 的防误扫对等。
  if (roots.length > 1 && !hasYes(o)) {
    console.log(col(C.yellow, '将扫描 ' + roots.length + ' 个范围：'));
    let drives = null;
    try { drives = require('../lib/drives.js').list(); } catch (e) { drives = null; }
    for (const r of roots) {
      let extra = '';
      if (drives) {
        const key = String(r).replace(/[\\/]+$/, '').toLowerCase();
        const d = drives.filter(function (x) {
          return String(x.drive || '').replace(/[\\/]+$/, '').toLowerCase() === key;
        })[0];
        if (d) extra = '（已用 ' + d.usedText + ' / 共 ' + d.totalText + '）';
      }
      console.log('  · ' + r + col(C.gray, extra));
    }
    return fail('多范围扫描需要确认', '确认无误后加 --yes 重跑：disk-clean scan ' +
      roots.join(' ') + ' --yes');
  }
  console.log(col(C.cyan, '▶ 正在扫描:') + ' ' + col(C.bold, roots.join(', ')));
  // 后台子进程跑引擎（SEA/pkg 环境下自我调用 --internal-scan），主进程轮询进度
  const selfArgs = IS_SEA ? ['--internal-scan'] : [__filename, '--internal-scan'];
  const proc = spawn(process.execPath, selfArgs.concat(argv), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdoutBuf = '', stderrBuf = '';
  proc.stdout.on('data', function(d) { stdoutBuf += d.toString('utf8') });
  proc.stderr.on('data', function(d) { stderrBuf += d.toString('utf8') });
  const t0 = Date.now();
  // ---- E9 / E10：进度反馈 ----
  // E10：非 TTY（重定向、管道、CI 日志）时不能用 `\r` 覆盖同一行——那会把日志撑成一堆
  //      重复行，把有用的输出冲掉。这时改成每 3 秒打一行递增日志。
  // E9：进度要能回答两个问题——"在动吗"和"还要多久"。第一个能答：给出已处理量与**速率**。
  //      第二个**不假称能答**：扫描前根本不知道总量（要遍历完才知道），此时画个百分比
  //      是编造出来的。所以这里给速率而不是 ETA，并在完成时给出实测总量与耗时。
  const isTTY = !!(process.stdout && process.stdout.isTTY);
  let lastNonTtyLog = 0;
  const timer = setInterval(function() {
    let p = null;
    try { p = JSON.parse(fs.readFileSync(progressPath, 'utf8')); } catch (e) { /* 未就绪 */ }
    if (!p || p.done) return;
    const sec = Math.max(0.001, (Date.now() - t0) / 1000);
    // MFT 概览阶段的字节/文件数是 MFT 汇总，不是 walk 的进度；不能拿它算速率（会出现假尖峰）。
    const line = p.phase === 'mft'
      ? '  MFT 概览已就绪（文件 ' + (p.files || 0) + ' | ' + fmtBytes(p.bytes || 0) + '），正在遍历补全…'
      : '  文件 ' + p.files + ' | 目录 ' + p.dirs + ' | ' + fmtBytes(p.bytes || 0) +
        ' | 已用 ' + sec.toFixed(0) + 's | ' + fmtBytes((p.bytes || 0) / sec) + '/s' +
        (p.currentPath ? ' | ' + p.currentPath : '');
    if (isTTY) {
      process.stdout.write('\r' + col(C.dim, line) + '   ');
    } else if (Date.now() - lastNonTtyLog > 3000) {
      lastNonTtyLog = Date.now();
      console.log(col(C.dim, '[scan] ' + line.trim()));
    }
  }, 800);
  const code = await new Promise(function(resolve) {
    proc.on('close', resolve);
    proc.on('error', function(e) { stderrBuf += '\n' + e.message; resolve(-1) });
  });
  clearInterval(timer);
  // 进度临时文件由本进程创建，必须由本进程销毁（否则每次 scan 都在临时目录留一个残留）。
  try { fs.unlinkSync(progressPath); } catch (e) { /* 不存在或被占用：忽略 */ }
  // 只在 TTY 下清行：非 TTY 时输出里根本没有 \r，写控制字符反而会污染日志
  if (isTTY) process.stdout.write('\r\x1b[K');
  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  if (code !== 0 && code !== 3) {
    const lastLine = stdoutBuf.trim().split('\n').pop();
    let msg = stderrBuf.trim() || ('扫描失败 (exit ' + code + ')');
    try { const j = JSON.parse(lastLine); if (j && j.error) msg = j.error; } catch (e) { /* ignore */ }
    return fail('扫描失败: ' + msg);
  }
  // 读报告渲染（完整 JSON/Markdown 已由引擎写到 reportPath 与同名 .md）
  const rep = audit.readJson(reportPath);
  if (!rep) return fail('扫描完成但无法读取报告: ' + reportPath);
  if (code === 3) console.log(col(C.yellow, '（扫描已取消，以下为部分结果）'));
  const s = rep.summary || {};
  console.log(col(C.green, '✔ 扫描完成') + '  (' + elapsed + 's)');
  console.log('  根目录   : ' + (s.roots || []).join(', '));
  console.log('  总大小   : ' + col(C.bold, fmtBytes(s.totalBytes)));
  console.log('  文件     : ' + (s.totalFiles || 0) + '  目录: ' + (s.totalDirs || 0) + '  空目录: ' + (s.emptyDirs || 0));
  // T2：报告是全局单例，会一直被下一次扫描覆盖。把生成时间打在输出里，
  // 用户才可能意识到自己手里这份是新是旧（clean/organize 的候选就取自"最近报告"）。
  const prov = require('../lib/report.js').describe(rep);
  console.log('  生成时间 : ' + (prov.generatedLocal || '未知') + '（' + prov.ageText + '）');
  console.log('  报告     : ' + reportPath);
  console.log('  Markdown : ' + (rep.mdFile || reportPath.replace(/\.json$/i, '') + '.md'));
  printSuggestSummary(rep);
  if (rep.suggestions && rep.suggestions.length === 0 && !rep.suggestError) {
    console.log(col(C.gray, '  (无智能建议)'));
  }
  return 0;
}

function printSuggestSummary(rep) {
  const sugg = rep.suggestions || [];
  if (sugg.length === 0) return;
  console.log(col(C.cyan, '\n── 智能建议 ──'));
  for (const s of sugg) {
    const n = (s.items || []).length;
    let b = 0;
    for (const it of (s.items || [])) b += it.bytes || 0;
    const tag = col(C.yellow, '[' + (s.type || '?') + ']');
    const count = n + ' 项';
    // T5：这里此前读的是 `s.label`，而建议对象的字段名是 `title`（Markdown 与 MCP 都用对了，
    // 只有这一处读错），于是回落到 type，输出成 `[junk-temp] junk-temp` 这种无意义重复。
    // README 里记录的示例（`[organize-folders] 目录整理建议`）一直是对的——是代码错了。
    console.log('  ' + tag + ' ' + (s.title || s.type) + ' — ' + count + (b > 0 ? ' (' + fmtBytes(b) + ')' : ''));
  }
  const oc = rep.organizeCandidates || [];
  if (oc.length > 0) {
    console.log(col(C.cyan, '── 散落目录候选 ──'));
    for (const c of oc.slice(0, 10)) {
      console.log('  · ' + c.path + col(C.gray, ' (' + fmtBytes(c.bytes) + ', ' + c.cat + ')'));
    }
  }
}

async function listDrives() {
  // 列出本地盘（简单版：A-Z 根存在）
  const out = [];
  for (let i = 65; i <= 90; i++) {
    const ch = String.fromCharCode(i);
    try { fs.accessSync(ch + ':\\'); out.push(ch + ':\\'); } catch (e) { /* skip */ }
  }
  return out;
}

// ---------- 命令: report ----------
async function cmdReport(o) {
  // T3：报告历史入口。归档存在却没有入口，等于没做——那正是 v0.7.0 挨批的那类问题
  // （配置里写了、工具描述里承诺了，代码里从未实现）。
  if (o.flags.history) {
    const items = require('../lib/report.js').listArchives();
    if (!items.length) {
      console.log(col(C.gray, '（还没有报告历史。每次扫描都会自动归档一份到 ' + audit.reportsDir() + '）'));
      return 0;
    }
    console.log(col(C.cyan, '── 报告历史（新 → 旧，保留最近 ' + audit.maxReports() + ' 份）──'));
    for (const it of items) {
      console.log('  ' + (it.generatedLocal || '未知时间').padEnd(19) +
        fmtBytes(it.bytes).padStart(10) + '  ' + it.name);
    }
    console.log('');
    console.log(col(C.gray, '打开某一份：disk-clean report <文件名>（归档为 gzip，读取时自动解压）'));
    return 0;
  }
  let p = o._[0] || audit.reportFile();
  // help/MCP 都说 `report <文件名>` 能打开归档；旧实现只按裸路径读，不会拼 reports 目录。
  // 若参数不是已存在的路径，尝试在报告历史目录里按文件名查找（只接受 basename，防穿越）。
  if (o._[0] && !fs.existsSync(p)) {
    const name = String(o._[0]);
    if (name === path.basename(name)) {
      const cand = path.join(audit.reportsDir(), name);
      if (fs.existsSync(cand)) p = cand;
    }
  }
  const rep = audit.readJson(p);
  if (!rep) return fail('无法读取报告: ' + p + '（请先运行 scan；历史报告用 report --history 查看文件名）');
  // E16：单文件 HTML 导出（可分享、可存档）。样式内联、不引用外部资源，
  // 双击能开、发给别人也能开。数据全部来自这份报告，不重新扫描。
  if (o.flags.html) {
    const out = p.replace(/\.json(\.gz)?$/i, '') + '.html';
    try {
      const html = require('../lib/reporthtml.js').render(rep, {
        generatedAt: new Date().toISOString(),
        source: p,
      });
      fs.writeFileSync(out, html, 'utf8');
      console.log(col(C.green, '✔ HTML 报告: ') + out);
      console.log(col(C.gray, '  单文件、离线可读，可直接发给别人'));
      return 0;
    } catch (e) {
      return fail('HTML 生成失败: ' + ((e && e.message) || String(e)));
    }
  }
  const s = rep.summary || {};
  const prov = require('../lib/report.js').describe(rep);
  console.log(col(C.cyan, '── 磁盘分析报告 ──'));
  // T2：终端此前完全不显示生成时间（Markdown 里有、终端里没有，两者还不一致）。
  // 用户可能拿着三天前的报告做清理决策，界面上看不出来。这里把出处补齐。
  if (prov.generatedLocal) {
    console.log('  生成时间 : ' + prov.generatedLocal + '（' + prov.ageText + '）' +
      (prov.version ? '  ｜ 版本 v' + prov.version : '') +
      (prov.stale ? '  ' + col(C.yellow, '⚠ 已超过 ' + prov.staleHours + ' 小时，建议重新扫描') : ''));
  } else {
    console.log('  生成时间 : ' + col(C.yellow, '未知（该报告未记录生成时间）'));
  }
  console.log('  根目录   : ' + (s.roots || []).join(', '));
  console.log('  总大小   : ' + col(C.bold, fmtBytes(s.totalBytes)) + '  文件: ' + (s.totalFiles || 0) + '  目录: ' + (s.totalDirs || 0));
  if (rep.category && rep.category.length) {
    console.log(col(C.cyan, '── 类别分布 ──'));
    const max = rep.category.reduce(function(a, c) { return Math.max(a, c.bytes || 0) }, 1);
    for (const c of rep.category.slice(0, 12)) {
      const w = Math.round(((c.bytes || 0) / max) * 24);
      console.log('  ' + (c.label || '?').padEnd(8) + ' ' + col(C.blue, '█'.repeat(w)) + col(C.gray, '█'.repeat(Math.max(0, 24 - w))) + ' ' + fmtBytes(c.bytes) + '  ' + (c.count || 0) + ' 文件');
    }
  }
  printSuggestSummary(rep);
  // 生成 markdown
  try {
    const md = buildMarkdown(rep, rep.elapsedMs || 0, i18nLib.detect(o.values.lang));
    const mdPath = p.replace(/\.json(\.gz)?$/i, '') + '.md';
    fs.writeFileSync(mdPath, md, 'utf8');
    console.log(col(C.green, '✔ Markdown 报告: ') + mdPath);
  } catch (e) {
    console.log(col(C.yellow, '! Markdown 生成失败: ' + e.message));
  }
  return 0;
}

// ---------- 命令: organize ----------
async function cmdOrganize(o) {
  const sub = o._[0];
  const reportFile = o.values.report || audit.reportFile();
  if (sub === 'plan') {
    const includeProgram = o.flags['include-program'] || o.flags.includeProgram;
    const r = await organize.plan({ includeProgram: includeProgram, reportFile: reportFile });
    if (!r.ok) return fail(r.error);
    if (r.items.length === 0) { console.log(col(C.yellow, '（' + r.note + '）')); return 0; }
    console.log(col(C.cyan, '── 整理计划 ──') + ' ' + r.note);
    for (const it of r.items) {
      const tag = it.kind === 'program' ? col(C.red, '[程序]') : (it.kind === 'dir' ? col(C.blue, '[目录]') : col(C.green, '[文件]'));
      console.log('  ' + tag + ' ' + it.src + col(C.gray, ' → ' + it.dst + ' (' + fmtBytes(it.bytes) + ')'));
      if (it.kind === 'program' && it.warn) console.log('        ' + col(C.yellow, '⚠ ' + it.warn));
    }
    // 落盘计划供 apply 使用
    audit.writeJson(audit.planFile(), r.items);
    console.log(col(C.gray, '  计划已保存: ') + audit.planFile());
    console.log(col(C.gray, '  执行: disk-clean organize apply --yes'));
    return 0;
  }
  if (sub === 'apply') {
    const dryRun = o.flags['dry-run'] || o.flags.dryRun;
    const yes = o.flags.yes || o.flags.y;
    const planItems = audit.readJson(o._[1] || audit.planFile());
    if (!Array.isArray(planItems) || planItems.length === 0) return fail('缺少整理计划（先运行 organize plan）');
    const roots = await currentScanRoots(reportFile);
    // 安全默认：无 --yes 一律 dry-run 预览，绝不真实执行
    if (!dryRun && yes && o.flags['restore-point']) {
      const rp = restoreLib.create('disk-clean organize apply');
      if (rp.ok) console.log(col(C.green, '✔ ' + rp.message));
      else console.log(col(C.yellow, '⚠ ' + rp.message + '（继续执行，可在审计日志查看）'));
    }
    const r = await organize.apply(planItems, { roots: roots, dryRun: dryRun || !yes });
    if (!r.ok) return fail(r.error);
    if (r.dryRun) {
      console.log(col(C.yellow, '（dry-run 预览）' + r.note));
      console.log(col(C.gray, '  确认执行请加 --yes'));
      return 0;
    }
    console.log(col(C.green, '✔ ' + r.note));
    if (r.failed && r.failed.length) for (const f of r.failed) console.log(col(C.red, '  ✗ ' + f.src + ' → ' + f.dst + ' (' + f.reason + ')'));
    // v7-7：双份副本必须显式提示——否则用户只看到一条 fail，不知道目标盘上已经多了一份
    if (r.duplicatedCount) {
      console.log(col(C.yellow, '  ⚠ ' + r.duplicatedCount + ' 项出现「已复制但源未删除」，两份副本并存：'));
      for (const d of (r.duplicated || [])) console.log(col(C.yellow, '      ' + d.src + '\n      ' + d.dst));
      console.log(col(C.gray, '    本工具未自行删除任何一份（以免误删）。确认无误后请手动删除其一。'));
    }
    return 0;
  }
  if (sub === 'rollback') {
    const dryRun = o.flags['dry-run'] || o.flags.dryRun;
    const yes = o.flags.yes || o.flags.y;
    const r = await organize.rollback({ dryRun: dryRun || !yes });
    if (!r.ok) return fail(r.error);
    if (r.dryRun) {
      console.log(col(C.yellow, '（dry-run 预览）' + r.note));
      console.log(col(C.gray, '  确认回滚请加 --yes'));
      return 0;
    }
    console.log(col(C.green, '✔ ' + r.note));
    if (r.failed && r.failed.length) for (const f of r.failed) console.log(col(C.red, '  ✗ ' + f.src + ' (' + f.reason + ')'));
    return 0;
  }
  return fail('organize 子命令: plan | apply | rollback');
}

async function currentScanRoots(reportFile) {
  const rep = audit.readJson(reportFile);
  if (rep && rep.summary && Array.isArray(rep.summary.roots)) return rep.summary.roots;
  return [];
}

// ---------- 命令: fix-shortcuts ----------
async function cmdFixShortcuts(o) {
  const p = o._[0];
  if (!p) return fail('用法: disk-clean fix-shortcuts <pairs.json> [--yes]');
  const pairs = audit.readJson(p);
  if (!Array.isArray(pairs) || pairs.length === 0) return fail('无效的修复清单');
  // 安全默认：默认只预览（不写 map/审计、不改任何快捷方式），必须显式 --yes 才执行。
  const dryRun = hasDryRun(o) || !hasYes(o);
  if (dryRun) {
    console.log(col(C.blue, '预览（dry-run）：将按 ' + pairs.length + ' 条映射修复快捷方式'));
    for (const it of pairs.slice(0, 10)) console.log('  · ' + (it && (it.src || it.lnk || JSON.stringify(it))));
    if (pairs.length > 10) console.log(col(C.gray, '  … 共 ' + pairs.length + ' 条'));
    console.log(col(C.gray, '  确认执行请加 --yes'));
    return 0;
  }
  const r = await organize.fixShortcuts(pairs);
  if (!r.ok) return fail(r.error);
  console.log(col(C.green, '✔ 扫描 ' + r.scanned + ' 个快捷方式，修复 ' + (r.fixed || []).length + ' 个'));
  for (const f of (r.fixed || []).slice(0, 10)) console.log('  · ' + f.lnk);
  return 0;
}

// ---------- 命令: clean ----------
async function cmdClean(o) {
  const type = o._[0];
  // E1：缺类型时不要输出 `未知清理类型: undefined` —— 那既没说清问题，也没给出选项，
  // 用户甚至分不清是"没给"还是"给错了"。
  if (!type) {
    return fail('缺少清理类型', '可选：' + CLEAN_TYPES.join(' / ') +
      '\n    示例：disk-clean clean junk-temp');
  }
  // E2：类型是否合法**不需要**先有报告就能判定，所以这一条必须排在读报告之前——
  // 否则在没有报告的环境里，用户拼错类型会先收到"未找到扫描报告"，
  // 被引去跑一次扫描，回来才发现真正的问题是类型写错了。
  if (CLEAN_TYPES.indexOf(type) < 0) {
    const c = suggest.hint(type, CLEAN_TYPES);
    return fail('未知清理类型: ' + type + (c ? '。' + c : '') + '（' + CLEAN_TYPES.join(' | ') + '）');
  }
  const reportFile = o.values.report || audit.reportFile();
  const rep = audit.readJson(reportFile);
  if (!rep) return fail('未找到扫描报告（请先运行 scan）');
  let paths = [];
  if (type === 'recycle-bin') {
    paths = [];
  } else if (o._.length > 1) {
    paths = o._.slice(1);
  } else {
    // 从建议自动提取候选 —— 与 MCP/GUI 共用 lib/clean.js 的 pathsFromReport 单源
    //（过滤受保护/OneDrive/扫描根、去重、上限 500）。旧实现 CLI 对 junk-temp 只看
    // emptyDirSample，与 MCP/GUI 实际使用 suggestion.paths 不一致，真实报告上常提不到候选。
    paths = clean.pathsFromReport(type, rep);
    if (paths.length === 0) {
      if (type === 'stale-large') return fail('未从报告中提取到陈旧大文件候选，请显式传入：disk-clean clean stale-large <path1> <path2> ...');
      if (type === 'junk-temp') return fail('未从报告中提取到临时/缓存路径，请显式传入：disk-clean clean junk-temp <path1> <path2> ...');
      return fail('未从报告中提取到 ' + type + ' 候选路径（可能都被安全闸门过滤），请先重新扫描或显式传入路径');
    }
  }
  const dryRun = hasDryRun(o);
  const yes = hasYes(o);
  const v = clean.validate(type, paths, rep);
  if (!v.ok) return fail(v.error);
  // 安全默认：无 --yes 一律 dry-run 预览，绝不真实执行
  if (!dryRun && yes && o.flags['restore-point']) {
    const rp = restoreLib.create('disk-clean clean ' + type);
    if (rp.ok) console.log(col(C.green, '✔ ' + rp.message));
    else console.log(col(C.yellow, '⚠ ' + rp.message + '（继续执行，可在审计日志查看）'));
  }
  const r = await clean.execute(type, v.paths, rep, dryRun || !yes);
  if (!r.ok) return fail(r.error);
  if (r.dryRun) {
    console.log(col(C.yellow, r.note));
    // v7-4 附带：dry-run 是破坏性操作唯一的安全闸门，只说"将清理 N 个路径"却不说是哪些，
    // 用户无从判断。MCP 侧一直返回 paths 清单，CLI 此前没有 —— 这里补齐（与 MCP 一致）。
    const list = r.paths || [];
    if (list.length) {
      console.log(col(C.cyan, '  将处理以下 ' + list.length + ' 项：'));
      for (const p of list.slice(0, 20)) console.log('    ' + p);
      if (list.length > 20) console.log(col(C.gray, '    … 其余 ' + (list.length - 20) + ' 项见报告'));
    }
    console.log(col(C.gray, '  确认执行请加 --yes'));
    return 0;
  }
  console.log(col(C.green, '✔ ' + r.note));
  return 0;
}

// ---------- 命令: recycle（回收站恢复，仅本工具清理项） ----------
async function cmdRecycle(o) {
  const recyclebin = require('../lib/recyclebin.js');
  const sub = o._[0] || 'list';
  const all = recyclebin.list();
  const toolPaths = new Set();
  for (const e of audit.readAudit()) {
    if (e && Array.isArray(e.paths)) for (const p of e.paths) toolPaths.add(guard.canonKey(p));
  }
  const matched = all.filter(function (x) { return toolPaths.has(guard.canonKey(x.originalPath)); });
  if (sub === 'list') {
    if (matched.length === 0) {
      console.log(col(C.gray, '（回收站中没有本工具清理过的可恢复项' + (all.length ? '；回收站共 ' + all.length + ' 项，但未匹配到本工具审计记录' : '') + '）'));
      return 0;
    }
    console.log(col(C.cyan, '── 可恢复项（仅本工具清理过）──'));
    for (const it of matched) {
      console.log('  ' + it.key);
      console.log('    ' + fmtBytes(it.size) + '  ' + it.originalPath);
    }
    console.log(col(C.gray, '  恢复: disk-clean recycle restore <key...> --yes'));
    return 0;
  }
  if (sub === 'restore') {
    const keys = o._.slice(1);
    if (keys.length === 0) return fail('缺少 key', '先运行 disk-clean recycle list 取得可恢复项的 key');
    const allowed = new Set(matched.map(function (x) { return String(x.key).toLowerCase(); }));
    const rejected = keys.filter(function (k) { return !allowed.has(String(k).toLowerCase()); });
    if (rejected.length) return fail('只能恢复本工具清理过的项，拒绝 ' + rejected.length + ' 个 key', '先用 recycle list 确认可用 key');
    const dryRun = hasDryRun(o) || !hasYes(o);
    if (dryRun) {
      console.log(col(C.yellow, '（dry-run 预览）将恢复 ' + keys.length + ' 项：'));
      for (const k of keys) console.log('  ' + k);
      console.log(col(C.gray, '  确认执行请加 --yes'));
      return 0;
    }
    const results = recyclebin.restore(keys);
    const okResults = results.filter(function (r) { return r.ok; });
    audit.appendAudit({
      ts: new Date().toISOString(), type: 'recycle-restore', action: 'recycle-restore',
      paths: okResults.map(function (r) { return r.restoredTo; }).slice(0, 200),
      executed: okResults.length, result: okResults.length === results.length ? 'ok' : (okResults.length ? 'partial' : 'error')
    });
    for (const r of results) {
      if (r.ok) console.log(col(C.green, '✔ ') + r.restoredTo);
      else console.log(col(C.red, '✗ ') + (r.error || '恢复失败'));
    }
    if (okResults.length === 0) return fail('恢复失败（0/' + keys.length + '）', (results[0] && results[0].error) || '条目可能已被清空或原路径不可写');
    return okResults.length === results.length ? 0 : 1;
  }
  return fail('recycle 子命令: list | restore <key...>（restore 默认预览，--yes 执行）');
}

// ---------- 命令: audit ----------
async function cmdAudit() {
  const entries = audit.readAudit();
  if (entries.length === 0) { console.log('（暂无审计记录）'); return 0; }
  console.log(col(C.cyan, '── 审计日志 (' + entries.length + ' 条) ──'));
  for (const e of entries.slice(-20)) {
    const t = (e.ts || '').replace('T', ' ').slice(0, 19);
    console.log('  ' + t + '  ' + (e.type || '') + '/' + (e.action || '') + '  ' + (e.result || '') + '  ' + ((e.paths || []).length) + ' 路径');
  }
  console.log(col(C.gray, '  完整日志: ' + audit.auditFile()));
  return 0;
}

// ---------- 命令: dedup（全盘哈希去重） ----------
async function cmdDedup(o) {
  const roots = o._.length > 0 ? o._ : await listDrives();
  const minBytes = o.values.min !== undefined ? Number(o.values.min) : undefined;
  if (minBytes !== undefined && (!Number.isFinite(minBytes) || minBytes < 0)) return fail('--min 需要非负数字（字节）');
  const dryRun = hasDryRun(o) || !hasYes(o);
  const doHardlink = hasFlag(o, ['hardlink']);
  console.log(col(C.cyan, '▶ 全盘重复检测: ') + col(C.bold, roots.join(', ')) + (doHardlink ? '  (硬链接合并)' : ''));
  console.log(col(C.gray, '  排除系统/程序目录；' + (minBytes !== undefined ? '≥' + fmtBytes(minBytes) : '默认 ≥1MB') + '；哈希策略 head/tail 两阶段' + (doHardlink ? '（--hardlink 需 --yes）' : '')));
  const r = await dedupLib.scan(roots, { minBytes: minBytes });
  if (!r.ok) return fail(r.error || '去重扫描失败');
  console.log(col(C.green, '✔ 扫描完成  (' + (r.elapsedMs / 1000).toFixed(1) + 's)  候选文件: ' + r.scannedFiles));
  if (r.skippedRoots && r.skippedRoots.length) {
    console.log(col(C.yellow, '  ⚠ 跳过受保护/不可用扫描根: ' + r.skippedRoots.join(', ')));
  }
  console.log('  重复组: ' + r.groups.length + '  重复占用: ' + fmtBytes(r.totalDupBytes) + '  可释放: ' + col(C.green, fmtBytes(r.totalSaveBytes)));
  if (r.groups.length === 0) { console.log('（未发现重复文件）'); return 0; }
  console.log('');
  console.log(col(C.cyan, '── 重复组 Top 15 ──'));
  const shown = r.groups.slice(0, 15);
  for (const g of shown) {
    console.log('  ' + fmtBytes(g.size).padStart(10) + ' ×' + g.files.length + (g.approx ? ' (近似)' : '') + '  可释放 ' + fmtBytes(g.size * (g.files.length - 1)));
    for (const f of g.files.slice(0, 3)) console.log('    · ' + f.path);
    if (g.files.length > 3) console.log('    … 共 ' + g.files.length + ' 个');
  }
  if (doHardlink) {
    console.log('');
    console.log(col(C.yellow, '⚠ 硬链接合并：将每组保留 1 个，其余转为硬链接（同卷内）。'));
    if (dryRun) {
      console.log(col(C.blue, '  --dry-run 预览：'));
      let plan = 0, refusedN = 0;
      for (const g of r.groups) {
        const rr = dedupLib.hardlinkGroup(g, true);
        for (const x of rr) {
          if (x.action === 'hardlink(预览)') plan++;
          else if (x.action === 'refused') refusedN++;
        }
      }
      console.log('  将合并 ' + plan + ' 个文件为硬链接，释放约 ' + fmtBytes(r.totalSaveBytes) + '。加 --yes 执行。');
      if (refusedN > 0) {
        console.log(col(C.yellow, '  ⚠ 拒绝合并 ' + refusedN + ' 个：近似组（仅 head+tail 抽样）、内容/大小不一致或安全闸门拒绝；'));
        console.log(col(C.yellow, '    硬链接必须经全量哈希确认内容一致。请改用 clean duplicates（移入回收站，可恢复）。'));
      }
      return 0;
    }
    let ok = 0, failN = 0, refusedN = 0;
    const victims = [];
    // 逐组落盘回滚记录（含真实 keep/size）：中途崩溃时已完成组仍可回滚，
    // 回滚也能从保留副本复制而不是退化为流式复制。
    dedupLib.hardlinkGroupsPersisting(r.groups, function (rr) {
      for (const x of rr) {
        if (x.action === 'hardlink') { ok++; victims.push(x.to); }
        else if (x.action === 'refused') { refusedN++; if (refusedN <= 5) console.log(col(C.yellow, '  ⊘ ' + x.to + ': ' + (x.error || ''))); }
        else if (x.action === 'fail') { failN++; console.log(col(C.yellow, '  ✗ ' + x.to + ': ' + (x.error || ''))); }
      }
    });
    audit.appendAudit({
      ts: new Date().toISOString(), type: 'dedup', action: 'hardlink',
      paths: victims.slice(0, 200), executed: ok, freedBytes: r.totalSaveBytes,
      result: ok ? ((failN || refusedN) ? 'partial' : 'ok') : 'error'
    });
    console.log(col(C.green, '✔ 硬链接合并完成: 成功 ' + ok + '，失败 ' + failN + '，被拒绝 ' + refusedN + '，释放约 ' + fmtBytes(r.totalSaveBytes)));
    if (refusedN > 5) console.log(col(C.gray, '  （以上仅显示前 5 条拒绝明细，共 ' + refusedN + ' 条）'));
    if (ok > 0) console.log(col(C.gray, '  回滚: disk-clean dedup rollback --yes'));
  }
  return 0;
}

async function cmdDedupRollback(o) {
  // v0.7.0（v7-3）：此前本命令不接收 o、无从检查 --yes，于是
  // `dedup rollback` 会**无条件执行**（回滚会重新占用磁盘空间），
  // 而 organize rollback（:252 `dryRun: dryRun || !yes`）与 MCP 的
  // disk_dedup cmd=rollback（要求 confirm:true）都要求确认 —— 同一动作三种确认模型。
  // 现统一为：不给 --yes 只预览。注意 organize 侧本来就是对的，本次不动它。
  const yes = hasYes(o);
  const dryRun = hasDryRun(o) || !yes;
  // 统一读单一 map（评审 A6）：旧实现只读 map.merged，而 MCP 侧写的是 entries，
  // 于是"AI 合并的文件，CLI 回滚不了"（merged 为空 → 报"没有可回滚记录"）。
  const map = dedupLib.readDedupMap();
  const entries = map.entries.filter(function(e) { return e && e.victim && fs.existsSync(e.victim); });
  if (entries.length === 0) {
    if (map.entries.length === 0) return fail('没有可回滚的硬链接记录 (' + audit.dedupMapFile() + ')');
    console.log('（记录的硬链接文件都已不存在，无需还原）');
    return 0;
  }
  if (dryRun) {
    const bytes = entries.reduce(function(a, e) { return a + (e.size || 0) }, 0);
    console.log(col(C.blue, '预览（dry-run）：将把 ' + entries.length + ' 个硬链接还原为独立副本'));
    for (const e of entries.slice(0, 10)) console.log('  ' + e.victim);
    if (entries.length > 10) console.log(col(C.gray, '  … 共 ' + entries.length + ' 个'));
    if (bytes > 0) console.log('  还原后约重新占用 ' + fmtBytes(bytes) + '（硬链接此前共享同一份数据）');
    console.log(col(C.gray, '  确认执行请加 --yes'));
    return 0;
  }
  const rr = dedupLib.rollbackHardlinks(entries);
  let ok = 0, bad = 0;
  const okPaths = new Set();
  for (const x of rr) {
    if (x.action === 'restored') { ok++; okPaths.add(String(x.path).toLowerCase()); }
    else bad++;
  }
  // 锁内重读当前 map 再删除本次成功项：回滚期间可能又有新的 hardlink 写入，
  // 不能拿开始时读到的旧 map 覆盖（会丢新增回滚记录），也不能在空结果时裸 unlink 抢删新文件。
  const rem = dedupLib.removeDedupEntries(function(e) { return okPaths.has(String(e.victim).toLowerCase()); });
  if (!rem.ok) console.log(col(C.yellow, '⚠ 回滚记录更新失败：' + rem.error));
  audit.appendAudit({
    ts: new Date().toISOString(), type: 'dedup', action: 'rollback',
    paths: rr.map(function (x) { return x.path; }).slice(0, 200), executed: ok,
    result: ok ? (bad ? 'partial' : 'ok') : 'error'
  });
  console.log(col(C.green, '✔ 已还原 ' + ok + ' 个文件为独立副本，回滚完成。') + (bad ? col(C.yellow, '（' + bad + ' 个失败，已保留记录供重试）') : ''));
  return bad && !ok ? 1 : 0;
}

// ---------- 命令: drives（盘符与真实容量） ----------
// v0.7.0（v7-9）：CLI 此前没有这个命令，而 README/文档多处提到盘符信息 ——
// 同一能力 MCP(disk_drives) 与 GUI(/api/drives) 都有，只有 CLI 缺。
// 计算统一走 lib/drives.js（单一事实源），不在这里重算 statfsSync。
async function cmdDrives() {
  const drives = drivesLib.list();
  if (!drives.length) return fail('未发现任何本地盘');
  console.log(col(C.cyan, '▶ 本地盘容量') + col(C.gray, '（来自卷文件系统统计，与资源管理器一致）'));
  console.log('');
  console.log('  ' + col(C.bold, '盘符') + '  ' + col(C.bold, '已用 / 总计').padEnd(26) + col(C.bold, '可用') + '        使用率');
  for (const d of drives) {
    const bar = '█'.repeat(Math.round(d.usedPercent / 5)) + '░'.repeat(20 - Math.round(d.usedPercent / 5));
    const warn = d.usedPercent >= 90 ? col(C.red, '  ⚠ 剩余不足 10%') : '';
    console.log('  ' + d.drive.padEnd(6) + (d.usedText + ' / ' + d.totalText).padEnd(26) +
      d.availText.padStart(9) + '  ' + bar + ' ' + String(d.usedPercent).padStart(5) + '%' + warn);
  }
  return 0;
}

// ---------- 命令: quota（每用户配额分析） ----------
async function cmdQuota(o) {
  const explicit = o._[0] !== undefined;
  const drive = explicit ? drivesLib.parseDrive(o._[0]) : 'C:';
  if (!drive) return fail('无效盘符: ' + o._[0], '形如 C: 或 D:');
  if (!explicit) console.error(col(C.yellow, '未指定盘符，使用默认 C:（用法: disk-clean quota [盘符]）'));
  console.log(col(C.cyan, '▶ 配额分析: ') + col(C.bold, drive) + '  (基于 MFT 直读, 需管理员)');
  const r = quotaLib.analyze(drive);
  if (!r.ok) return fail(r.error + '（需要管理员权限且为 NTFS 卷）');
  console.log(col(C.green, '✔ MFT 扫描完成 (' + (r.elapsedMs / 1000).toFixed(1) + 's, ' + r.mftRecords + ' 条记录)'));
  const total = r.users.reduce(function(s, u) { return s + u.bytes; }, 0) + r.systemBytes;
  console.log('  卷总量: ' + fmtBytes(total) + '  系统/其他: ' + fmtBytes(r.systemBytes));
  console.log('');
  console.log(col(C.cyan, '── 用户占用排行 ──'));
  for (const u of r.users) {
    const pct = total > 0 ? (u.bytes / total * 100).toFixed(1) : '0.0';
    console.log('  ' + col(C.bold, u.name).padEnd(20) + fmtBytes(u.bytes).padStart(11) + '  (' + pct + '%)');
    for (const s of u.subdirs) {
      console.log('      ├ ' + s.name.padEnd(10) + fmtBytes(s.bytes).padStart(11));
    }
  }
  if (r.users.length > 1) {
    const top = r.users[0];
    console.log(col(C.gray, '  最大占用用户: ' + top.name + ' (' + fmtBytes(top.bytes) + ')'));
  }
  return 0;
}

// ---------- 命令: health（SMART/SSD 健康） ----------
async function cmdHealth() {
  console.log(col(C.cyan, '▶ 读取磁盘健康数据...'));
  const r = healthLib.check();
  if (!r.ok) return fail(r.error);
  for (const d of r.disks) {
    const lv = d.grade;
    const lvCol = lv === '健康' ? C.green : lv === '注意' ? C.blue : lv === '警告' ? C.yellow : C.red;
    console.log('');
    console.log('  ' + col(C.bold, d.name) + '  [' + col(lvCol, lv) + ']  ' + d.media + '  ' + (d.size ? fmtBytes(d.size) : '?'));
    console.log('    状态: ' + d.health + ' / ' + d.op +
      (d.temp !== null ? '  温度: ' + d.temp + '°C' : '') +
      (d.wear !== null ? '  寿命已用: ' + d.wear + '%' : '') +
      (d.poh !== null ? '  通电: ' + d.poh + 'h' : ''));
    // 字段名对齐 lib/health.js:137-138 的实际产出（readErrCorr/readErrUncorr/writeErrCorr/writeErrUncorr）。
    // 旧代码读 d.readErr / d.writeErr —— 这两个字段从来不存在，于是 `!== null` 恒真、
    // 打印出 `读错误: undefined 写错误: undefined`，真正的不可纠正错误计数被吞掉。
    const numOrNA = function(v) { return typeof v === 'number' ? v : 'N/A'; };
    const hasErrData = [d.readErrCorr, d.readErrUncorr, d.writeErrCorr, d.writeErrUncorr]
      .some(function(v) { return typeof v === 'number'; });
    if (hasErrData) {
      console.log('    读错误: ' + numOrNA(d.readErrCorr) + '(可纠正) / ' + numOrNA(d.readErrUncorr) + '(不可纠正)' +
        '  写错误: ' + numOrNA(d.writeErrCorr) + '(可纠正) / ' + numOrNA(d.writeErrUncorr) + '(不可纠正)');
    }
    for (const iss of d.issues) console.log('    ' + col(C.yellow, '⚠ ' + iss));
  }
  console.log(col(C.gray, '  数据: ' + r.file));
  return 0;
}

// ---------- 命令: mftscan（NTFS $MFT 直读快速扫描，实验功能） ----------
async function cmdMftScan(o) {
  const explicit = o._[0] !== undefined;
  if (!explicit) console.error(col(C.yellow, '未指定盘符，使用默认 D:（用法: disk-clean mftscan <盘符>）'));
  const drive = drivesLib.parseDrive(explicit ? o._[0] : 'D:');
  if (!drive) return fail('用法: disk-clean mftscan <盘符>（如 D:；仅 NTFS，需管理员权限）');
  console.log(col(C.cyan, '▶ MFT 直读扫描: ' + col(C.bold, drive)));
  const t0 = Date.now();
  const r = mftLib.scan(drive);
  if (!r.ok) return fail(r.error + '（需要管理员权限且为 NTFS 卷）');
  const s = r.summary;
  console.log(col(C.green, '✔ 扫描完成  (' + ((Date.now() - t0) / 1000).toFixed(1) + 's)'));
  console.log('  ' + drive + '  总大小: ' + fmtBytes(s.totalBytes) + '  文件: ' + s.totalFiles + '  目录: ' + s.totalDirs);
  console.log('  MFT 记录: ' + s.mftRecords + '（含系统文件 ' + s.sysFiles + '）  扫描时间: ' + s.scannedAt);
  console.log('');
  console.log(col(C.cyan, '── 分类 Top 10 ──'));
  for (const c of (r.category || []).slice(0, 10)) {
    console.log('  ' + c.label.padEnd(8) + ' ' + fmtBytes(c.bytes).padStart(10) + '  ' + c.count + ' 文件');
  }
  console.log('');
  console.log(col(C.cyan, '── 占用最大目录 Top 15 ──'));
  for (const t of (r.topDirs || []).slice(0, 15)) {
    console.log('  ' + fmtBytes(t.bytes).padStart(10) + '  ' + t.path + ' (' + t.files + ' 文件)');
  }
  console.log(col(C.gray, '注: MFT 直读为实验功能（需管理员），结果与常规扫描可能存在少量差异。'));
  return 0;
}

// ---------- 命令: similar（感知哈希找相似图片，只读） ----------
async function cmdSimilar(o) {
  const roots = o._.length ? o._ : ['.'];
  const r = similarLib.scan(roots, {
    threshold: o.values.threshold !== undefined ? Number(o.values.threshold) : undefined,
    minBytes: o.values['min-bytes'] !== undefined ? Number(o.values['min-bytes']) : undefined,
    maxFiles: o.values['max-files'] !== undefined ? Number(o.values['max-files']) : undefined,
    maxFileBytes: o.values['max-file-bytes'] !== undefined ? Number(o.values['max-file-bytes']) : undefined,
    maxPixels: o.values['max-pixels'] !== undefined ? Number(o.values['max-pixels']) : undefined,
  });
  if (!r.ok) return fail(r.error);
  if (o.flags.json) { console.log(JSON.stringify(r, null, 2)); return 0; }
  console.log(col(C.cyan, '▶ 相似图片扫描: ' + roots.join(' ')));
  console.log('  已比对 ' + r.scanned + ' 张图，' + r.groupCount + ' 组相似，可减少 ' +
    r.redundantFiles + ' 个冗余文件  (' + (r.elapsedMs / 1000).toFixed(1) + 's)');
  if (r.truncated) console.log(col(C.yellow, '  ⚠ 达到文件上限，结果不完整（--max-files 可调大）'));
  for (const g of r.groups.slice(0, 20)) {
    console.log('');
    console.log(col(C.bold, '  组（' + g.count + ' 张）'));
    for (const f of g.files) console.log('    ' + f.width + 'x' + f.height + '  ' + f.path);
  }
  if (r.groupCount > 20) console.log(col(C.gray, '  … 其余 ' + (r.groupCount - 20) + ' 组未显示（--json 查看全部）'));
  console.log(col(C.gray, '注：只读检查，不删除任何文件。相似 ≠ 完全相同，删除前请人工确认。'));
  return 0;
}

// ---------- 命令: schedule ----------
async function cmdSchedule(o) {
  const sub = o._[0] || 'list';
  if (sub === 'add') {
    const name = o._[1];
    if (!name) return fail('用法: disk-clean schedule add <name> --when once|daily|weekly --time HH:MM --roots "C:\\;D:\\" [--day SUN] [--config <file>]');
    const roots = (o.values.roots || '').split(';').filter(Boolean);
    const r = scheduleLib.add({
      name: name, when: o.values.when, day: o.values.day, time: o.values.time,
      roots: roots, config: o.values.config
    }, IS_SEA);
    if (!r.ok) return fail(r.error);
    console.log(col(C.green, '✔ ' + r.note));
    return 0;
  }
  if (sub === 'run') {
    const name = o._[1];
    if (!name) return fail('用法: disk-clean schedule run <name>');
    console.log(col(C.cyan, '▶ 定时扫描: ' + name));
    const r = await scheduleLib.run(name, run);
    if (!r.ok) return fail(r.error);
    console.log(col(C.green, '✔ 扫描完成'));
    if (r.summary) {
      console.log('  总大小: ' + fmtBytes(r.summary.totalBytes) + '  文件: ' + (r.summary.totalFiles || 0) + '  目录: ' + (r.summary.totalDirs || 0));
    }
    console.log('  报告  : ' + r.reportFile);
    console.log('  Markdown: ' + r.mdFile);
    return 0;
  }
  if (sub === 'list') {
    const items = scheduleLib.list();
    if (items.length === 0) { console.log('（暂无定时任务）'); return 0; }
    console.log(col(C.cyan, '── 定时任务 ──'));
    for (const it of items) {
      console.log('  ' + it.name + '  ' + it.when + (it.day ? ' ' + it.day : '') + ' ' + it.time + '  状态: ' + it.status + (it.nextRun && it.nextRun !== 'N/A' ? '  下次: ' + it.nextRun : ''));
      console.log('    扫描: ' + it.roots.join(', '));
    }
    return 0;
  }
  if (sub === 'remove') {
    const name = o._[1];
    if (!name) return fail('用法: disk-clean schedule remove <name> [--yes]');
    if (!scheduleLib.validName(name)) return fail('任务名非法');
    // 安全默认：删除系统计划任务默认只预览，必须显式 --yes 才真正删除。
    const dryRun = hasDryRun(o) || !hasYes(o);
    if (dryRun) {
      console.log(col(C.blue, '预览（dry-run）：将删除计划任务 disk-clean-' + name + ' 及本地配置'));
      console.log(col(C.gray, '  配置: ' + scheduleLib.taskFile(name)));
      console.log(col(C.gray, '  确认执行请加 --yes'));
      return 0;
    }
    const r = scheduleLib.remove(name, IS_SEA);
    if (!r.ok) return fail(r.error);
    console.log(col(C.green, '✔ ' + r.note));
    return 0;
  }
  return fail('schedule 子命令: add | run | list | remove');
}

// ---------- 命令: config ----------
async function cmdConfig(o) {
  const sub = o._[0] || 'show';
  const file = o.values.config || o.values.file || configLib.configPath();
  if (sub === 'path') { console.log(file); return 0; }
  if (sub === 'show') {
    const st = configLib.loadWithStatus(file);
    if (st.warning) console.error(col(C.yellow, '⚠ ' + st.warning));
    console.log(col(C.cyan, '── 配置 (' + file + ') ──'));
    console.log(JSON.stringify(st.config, null, 2));
    return 0;
  }
  if (sub === 'set') {
    // 用法: disk-clean config set <json-path> <value>  （如 thresholds.looseMinBytes 209715200）
    const key = o._[1];
    const value = o._[2];
    if (!key || value === undefined) return fail('用法: disk-clean config set <json路径> <值>（如 thresholds.looseMinBytes 209715200）');
    // 只允许 DEFAULT_CONFIG 已声明的标量叶子（拒绝未知键/数组对象/原型键）；
    // updateKey 在文件锁内完成 load→setKey→save，并发进程改不同键不会互相覆盖。
    const r = configLib.updateKey(file, key, value);
    if (!r.ok) return fail(r.error);
    console.log(col(C.green, '✔ ') + r.key + ' = ' + JSON.stringify(r.value) + '  (' + r.file + ')');
    return 0;
  }
  if (sub === 'reset') {
    const r = configLib.reset(file);
    if (!r.ok) return fail(r.error);
    console.log(col(C.green, '✔ 配置已重置为默认 (' + r.file + ')'));
    return 0;
  }
  return fail('config 子命令: show | set <path> <value> | reset | path');
}

// ---------- 命令: doctor（环境自检 + 首次引导，E4）----------
// 为什么产品里需要它：新用户拿到工具后，文档要求他"先 scan"——但他不知道自己这台机器
// 是否具备条件（权限、状态目录、报告新旧），也不知道下一步该敲什么。
// 这条命令把"从哪开始"变成可执行的输出，而不是要人去读文档猜。
// 逐项给**下一步命令**，这是本仓库对"拒绝/提示"的一贯要求（提示要能直接照做）。
async function cmdDoctor() {
  const rows = [];
  const add = function (level, name, detail, next) { rows.push({ level: level, name: name, detail: detail, next: next }); };

  // 1) Node 运行时（npm 安装方式用系统 Node；单文件 exe 内置运行时）
  const major = Number(process.versions.node.split('.')[0]);
  const minor = Number(process.versions.node.split('.')[1]);
  const nodeOk = major > 18 || (major === 18 && minor >= 15);
  add(nodeOk ? 'ok' : 'bad', 'Node 运行时', 'v' + process.versions.node,
    nodeOk ? null : '升级到 Node 18.15+（fs.statfsSync 与 node:sea 的下限）');

  // 2) 状态目录可写（扫描/清理/审计都写它）
  let writable = false, why = '';
  try {
    fs.mkdirSync(audit.dskDir(), { recursive: true });
    const probe = path.join(audit.dskDir(), '.doctor-probe');
    fs.writeFileSync(probe, 'x');
    fs.unlinkSync(probe);
    writable = true;
  } catch (e) { why = e.code || e.message; }
  add(writable ? 'ok' : 'bad', '状态目录可写', audit.dskDir() + (writable ? '' : '（' + why + '）'),
    writable ? null : '检查目录权限；扫描/清理/审计都依赖它');

  // 3) 管理员权限：只有 mftscan / quota / health 需要，常规扫描不需要
  // 探测统一走 lib/win.js（与 serve / MFT 预扫同一实现），避免各处结论不一致。
  const admin = require('../lib/win.js').isAdmin();
  add(admin ? 'ok' : 'warn', '管理员权限',
    admin ? '已提权' : '未提权（常规扫描不需要，mftscan / quota / health 需要）',
    admin ? null : '需要时用管理员身份重开终端；scan / report / clean 不需要');

  // 4) 最近报告的新鲜度——clean / organize 的候选路径就取自它
  const rep = audit.readJson(audit.reportFile());
  const prov = require('../lib/report.js').describe(rep);
  if (!prov.present) {
    add('warn', '最近报告', '还没有扫描过', '先跑一次：disk-clean scan D:\\');
  } else {
    add(prov.stale ? 'warn' : 'ok', '最近报告',
      prov.rootsText + '，生成于 ' + (prov.generatedLocal || '未知') + '（' + prov.ageText + '）',
      prov.stale ? '报告已超过 ' + prov.staleHours + ' 小时，建议重新扫描：disk-clean scan ' + (prov.roots[0] || 'D:\\') : null);
  }

  // 5) 回收站可访问（清理默认是"移入回收站"而不是删除）
  let binOk = false;
  try { fs.accessSync('C:\\$Recycle.Bin'); binOk = true; } catch (e) { binOk = false; }
  add(binOk ? 'ok' : 'warn', '回收站可访问', binOk ? '可读' : '不可读',
    binOk ? null : '通常需要管理员权限；不加 --yes 的预览不受影响');

  console.log(col(C.bold, 'disk-clean 环境自检') + col(C.gray, '  v' + VER));
  console.log('');
  for (const r of rows) {
    const mark = r.level === 'ok' ? col(C.green, '✓') : (r.level === 'bad' ? col(C.red, '✗') : col(C.yellow, '!'));
    console.log('  ' + mark + ' ' + r.name.padEnd(16) + col(C.gray, r.detail));
    if (r.next) console.log('      ' + col(C.yellow, '→ ' + r.next));
  }
  console.log('');
  const bad = rows.filter(function (r) { return r.level === 'bad'; });
  if (bad.length) {
    console.log('  ' + col(C.red, bad.length + ' 项需要处理') + col(C.gray, '，修好后再试'));
    return 1;
  }
  // 收尾给一条"从这里开始"的路径——自检的价值有一半在于告诉人下一步做什么
  console.log('  ' + col(C.cyan, '建议的下一步：'));
  if (!prov.present) {
    console.log('    1) disk-clean scan D:\\          扫描并生成报告（可多个盘：scan C:\\ D:\\）');
    console.log('    2) disk-clean report            查看报告与建议');
    console.log('    3) disk-clean clean junk-temp   预览清理（默认 dry-run，加 --yes 才执行）');
  } else {
    console.log('    1) disk-clean report            查看最近报告与建议');
    console.log('    2) disk-clean clean <类型>      预览清理（默认 dry-run）');
    console.log('    3) disk-clean report --history  回看历史归档');
  }
  return 0;
}

// ---------- help / version ----------
// 制品形态下带上构建短哈希（S9）：用户下载到 exe 后，这一行就能证明它是由哪个
// commit 打出来的，不必依赖发布页的说明。源码形态没有指纹，输出保持原样。
function versionLine() {
  const b = require('../lib/version.js').buildInfo();
  if (!b.fingerprint) return 'disk-clean v' + VER;
  return 'disk-clean v' + VER + ' (build ' + b.commit + (b.dirty ? '-dirty' : '') + ')';
}

function help() {
  console.log(col(C.bold, 'disk-clean v' + VER + ' — Windows 磁盘清理与分析 CLI'));
  console.log('');
  console.log('用法: disk-clean <command> [options]');
  console.log('');
  console.log('命令:');
  console.log('  scan [roots...]            扫描磁盘/目录，生成报告 (JSON+Markdown)');
  console.log('                              示例: disk-clean scan C:\\ D:\\');
  console.log('      --no-mft               关闭默认的 MFT 概览预扫（单盘符根默认尝试）');
  console.log('  report [file]              读取报告并渲染 (终端 + Markdown)');
  console.log('      --history              列出报告历史（每次扫描自动归档，保留最近 N 份）');
  console.log('      --html                 额外导出一份单文件 HTML（可分享、可存档）');
  console.log('  organize plan              生成整理计划 (目录→整理区, 可回滚)');
  console.log('      --include-program      追加程序/游戏目录候选(⚠快捷方式)');
  console.log('  organize apply [file]      执行整理 (默认预览, --yes 执行)');
  console.log('  organize rollback          回滚最后一批整理 (--yes 执行)');
  console.log('  fix-shortcuts <pairs.json> 单独修复指向旧路径的快捷方式 (默认预览, --yes 执行)');
  console.log('  clean <type> [paths...]    清理: junk-temp|empty-dirs|duplicates|stale-large|recycle-bin');
  console.log('                              (默认预览, --yes 执行; 前四类移入回收站可恢复，recycle-bin 清空回收站=永久删除)');
  console.log('  recycle list               列出可恢复项（仅本工具清理过的）');
  console.log('  recycle restore <key...>   恢复到原路径（默认预览, --yes 执行; 同名自动改名）');
  console.log('  audit                      查看操作审计日志');
  console.log('  config                     查看/设置规则配置 (show|set|reset|path)');
  console.log('  schedule                   定时扫描: add|run|list|remove (仅扫描+报告, 不做清理; remove 默认预览, --yes 执行)');
  console.log('  mftscan <盘符>             实验: NTFS MFT 直读快速扫描 (需管理员, ~8x 提速; 未指定默认 D:)');
  console.log('  similar [roots...]         相似图片检测 (感知哈希; 只读, JPEG/PNG; 默认单文件 64MB/40MP 上限;');
  console.log('                              --threshold 0-7 --min-bytes N --max-files N --max-file-bytes N --max-pixels N --json)');
  console.log('  drives                     列出本地盘符与真实容量 (总/已用/可用/使用率)');
  console.log('  health                     磁盘健康检查 (SMART/SSD Wear/温度)');
  console.log('  dedup [roots...]           全盘重复文件检测 (排除系统/程序目录; --min 最小字节)');
  console.log('      --hardlink             可选: 重复文件转硬链接省空间 (需 --yes, 可回滚)');
  console.log('  dedup rollback             回滚硬链接合并 (默认预览, --yes 执行)');
  console.log('  quota [盘符]               每用户配额分析 (MFT 直读, 需管理员; 未指定默认 C:)');
  console.log('  serve --port <p> --token <t> --web <dir>   GUI 引擎 HTTP 服务');
  console.log('                              (仅绑定 127.0.0.1, Bearer 鉴权, 常驻)');
  console.log('  mcp                         MCP Server（stdio，供 AI 客户端调用磁盘工具）');
  console.log('  build-info                  输出构建信息 JSON（版本/commit/是否脏树）');
  console.log('                              (校验下载到的 exe 是否等于已发布构建)');
  console.log('  doctor                      环境自检 + 首次引导（权限/状态目录/报告新旧）');
  console.log('                              (第一次用先跑这个，它会告诉你下一步敲什么)');
  console.log('  clean / organize apply --restore-point   执行前先建系统还原点 (失败不中断)');
  console.log('');
  console.log('通用选项:');
  console.log('  --report <file>  指定报告文件位置');
  console.log('  --exclude a;b    扫描排除路径');
  console.log('  --dry-run        只预览不执行');
  console.log('  --yes / -y       确认执行破坏性操作');
  console.log('  --help / -h      帮助   --version / -v 版本');
  return 0;
}

// hint 是"下一步怎么办"。CLI 这一侧此前只接受 msg，调用方传的第二个参数被静默丢弃
// （这次写 E1 时才发现：MCP 侧的 fail 一直支持 hint，CLI 侧不支持——同一件事两个面不一致）。
// 本仓库对"拒绝"的一贯要求是：拒绝必须带下一步。
function fail(msg, hint) {
  console.error(col(C.red, '✗ ' + msg));
  if (hint) console.error(col(C.yellow, '  → ' + hint));
  return 1;
}

// ---------- 命令: serve（GUI 引擎 HTTP 服务，常驻不退出） ----------
async function cmdServe(o) {
  const serveLib = require('../lib/serve.js');
  const port = o.values.port ? Number(o.values.port) : 0;
  const token = o.values.token || '';
  const web = o.values.web || '';
  if (!token) return fail('serve 需要 --token <随机口令>（由 GUI 壳生成传入）');
  console.log(col(C.cyan, '▶ 启动 GUI 引擎服务: ') + col(C.bold, '127.0.0.1:' + (port || '随机端口')));
  if (web) console.log(col(C.gray, '  前端目录: ' + web));
  serveLib.start({ port: port, token: token, web: web });
  // 常驻：不 resolve，由 HTTP 服务器维持事件循环
  return new Promise(function() { /* keep alive */ });
}

// ---------- 命令: mcp（MCP Server，stdio 常驻） ----------
// stdout 是 MCP 协议通道：此模式下除协议消息外不得打印任何东西。
function cmdMcp() {
  const { createServer } = require('../lib/mcp/server.js');
  const mcpTools = require('../lib/mcp/tools.js');
  const list = mcpTools.tools();
  const server = createServer({
    tools: list,
    serverInfo: { name: mcpTools.SERVER_INFO.name, version: VER },
    log: function (line) { process.stderr.write('[disk-clean-mcp] ' + line + '\n'); },
  });
  process.stderr.write('[disk-clean-mcp] ready: ' + mcpTools.SERVER_INFO.name + ' v' + VER + ' (' + list.length + ' tools)\n');
  server.start();
  // 常驻：MCP 会话由 stdin 关闭（EOF）结束，届时 server 自行 exit(0)
  return new Promise(function () {});
}

// ---------- main ----------
async function main() {
  const argv = process.argv.slice(2);
  const o = parseOpts(argv);
  const cmd = o._[0];
  o._ = o._.slice(1);
  try {
    // 子命令后的 --help 也应显示帮助，而不是继续执行（如 `scan --help` 不再启动扫描）
    if (cmd && cmd !== 'help' && hasFlag(o, ['help', 'h'])) return help();
    switch (cmd) {
      case 'scan': return await cmdScan(o);
      case 'report': return await cmdReport(o);
      case 'organize': return await cmdOrganize(o);
      case 'fix-shortcuts': return await cmdFixShortcuts(o);
      case 'clean': return await cmdClean(o);
      case 'recycle': return await cmdRecycle(o);
      case 'audit': return await cmdAudit();
      case 'config': return await cmdConfig(o);
      case 'schedule': return await cmdSchedule(o);
      case 'serve': return await cmdServe(o);
      case 'mcp': return await cmdMcp(o);
      case 'mftscan': return await cmdMftScan(o);
      case 'similar': return await cmdSimilar(o);
      case 'health': return await cmdHealth();
      case 'drives': return await cmdDrives();
      case 'quota': return await cmdQuota(o);
      case 'dedup': {
        if (o._[0] === 'rollback') return await cmdDedupRollback(o);
        return await cmdDedup(o);
      }
      case 'version': case '-v': case '--version': console.log(versionLine()); return 0;
      case 'build-info': console.log(JSON.stringify(require('../lib/version.js').buildInfo())); return 0;
      case 'help': case '-h': case '--help': case undefined:
        if (o.flags.version || o.flags.v) { console.log(versionLine()); return 0; }
        return help();
      case 'doctor': return await cmdDoctor();
      default: {
        // E3：命令拼错时给最接近的一个（`scna` → `scan`）
        const c = suggest.hint(cmd, COMMANDS);
        return fail('未知命令: ' + cmd + (c ? '。' + c : '') + '（--help 查看用法）');
      }
    }
  } catch (e) {
    return fail('运行时错误: ' + (e && e.stack ? e.stack : String(e)));
  }
}

// 设置 exitCode 让 stdout/stderr 自然 flush 后退出；直接 process.exit 在管道下可能截断输出
main().then(function(code) { process.exitCode = code || 0; });
