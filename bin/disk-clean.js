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
const odditiesLib = require('../lib/oddities.js');
const restoreLib = require('../lib/restore.js');
const i18nLib = require('../lib/i18n.js');
const guard = require('../lib/guard.js');
const recycleIndex = require('../lib/recycle-index.js');
const drivesLib = require('../lib/drives.js');
const { parseOpts, hasFlag, hasYes, hasDryRun } = require('../lib/cli-args.js');
const { fmtBytes } = require('../lib/format.js');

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
const CLEAN_TYPES = ['junk-temp', 'empty-dirs', 'duplicates', 'stale-large', 'old-files', 'recycle-bin'];
const COMMANDS = ['scan', 'report', 'organize', 'fix-shortcuts', 'clean', 'recycle', 'audit', 'config',
  'schedule', 'doctor', 'mftscan', 'health', 'drives', 'quota', 'dedup', 'similar', 'oddities', 'serve', 'mcp',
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

// CLI 界面语言：显式 --lang en|zh 才切换，默认中文（保持既有输出与测试不变）。
// 文案以中文原文为键（lib/i18n.js 的 CLI_EN 只维护英文映射），缺翻译回落中文。
let CLI_LANG = 'zh';
function L(zh, vars) { return i18nLib.cliText(zh, CLI_LANG, vars); }

// MFT 派生命令（mftscan/quota/scan 概览）的缓存模式行：必须如实显示走了哪条路径。
function cacheText(c) {
  if (!c) return '';
  if (c.mode === 'hit') return L('  缓存: 命中（未重读 MFT）');
  if (c.mode === 'incremental') return L('  缓存: 增量（重放 {n} 条变更）', { n: c.dirtyRecords || 0 });
  return L('  缓存: 全量（{reason}）', { reason: c.reason || 'n/a' });
}

// parseOpts 已抽到 lib/cli-args.js（显式布尔/值选项表，单测见 test/cli-and-config.js）。

// ---------- 命令: scan ----------
async function cmdScan(o) {
  const roots = (o._.length ? o._ : await listDrives());
  if (roots.length === 0) return fail(L('未指定扫描根目录'));
  const quick = !!o.flags.quick;
  if (quick && roots.length !== 1) return fail(L('--quick 需要且仅需要一个扫描根（如 C:）'), L('用法：disk-clean scan C: --quick'));
  const reportPath = o.values.report || audit.reportFile();
  const progressPath = path.join(os.tmpdir(), 'dsk-progress-' + process.pid + '.json');
  const ex = (o.values.exclude || '').split(';').filter(Boolean);
  // 用 JSON 传根：路径可能含分号（Windows 允许），';' 拼接会被拆成多个不存在的根。
  const argv = ['--roots-json', JSON.stringify(roots), '--suggest'];
  if (o.values.exclude) argv.push('--exclude', o.values.exclude);
  if (o.values.config) argv.push('--config', o.values.config);
  if (o.values.lang) argv.push('--lang', o.values.lang);
  if (o.flags['no-mft']) argv.push('--no-mft');
  // --refresh：MFT 概览忽略增量缓存，强制全量重读（walk 本来就不读缓存）。
  if (o.flags.refresh) argv.push('--refresh');
  // --quick：定向快速垃圾扫描（枚举垃圾根，只遍历这些目录；仍用同一套 walk/schema）
  if (quick) argv.push('--quick');
  // --oddities：扫描后附带一次只读“问题文件”体检，结果写进报告（默认关闭）。
  if (o.flags.oddities) argv.push('--oddities');
  argv.push('--report', reportPath, '--progress', progressPath);
  // ---- E6：扫描前把"将要扫描什么"说清楚 ----
  // 扫描是只读的，但**范围搞错**的代价很实在：以为在扫 D 盘、实际把 C 盘也遍历了一遍
  // （整盘遍历可达数分钟），或者反过来以为全覆盖、其实漏了。
  // GUI 一直有范围弹窗，CLI 此前只打印一行"正在扫描: C:\ D:\"就开跑——多范围时要求确认，
  // 与 GUI 的防误扫对等。
  if (roots.length > 1 && !hasYes(o)) {
    console.log(col(C.yellow, L('将扫描 {n} 个范围：', { n: roots.length })));
    let drives = null;
    try { drives = require('../lib/drives.js').list(); } catch (e) { drives = null; }
    for (const r of roots) {
      let extra = '';
      if (drives) {
        const key = String(r).replace(/[\\/]+$/, '').toLowerCase();
        const d = drives.filter(function (x) {
          return String(x.drive || '').replace(/[\\/]+$/, '').toLowerCase() === key;
        })[0];
        if (d) extra = L('（已用 {used} / 共 {total}）', { used: d.usedText, total: d.totalText });
      }
      console.log('  · ' + r + col(C.gray, extra));
    }
    return fail(L('多范围扫描需要确认'), L('确认无误后加 --yes 重跑：disk-clean scan {roots} --yes', { roots: roots.join(' ') }));
  }
  console.log(col(C.cyan, L('▶ 正在扫描:')) + ' ' + col(C.bold, roots.join(', ')));
  if (quick) console.log(col(C.cyan, '  ' + L('▶ 定向快速垃圾扫描：枚举垃圾根并只遍历这些目录（不扫全盘）')));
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
      ? L('  MFT 概览已就绪（文件 {files} | {bytes}），正在遍历补全…', { files: p.files || 0, bytes: fmtBytes(p.bytes || 0) })
      : L('  文件 {files} | 目录 {dirs} | {bytes} | 已用 {sec}s | {rate}/s', { files: p.files, dirs: p.dirs, bytes: fmtBytes(p.bytes || 0), sec: sec.toFixed(0), rate: fmtBytes((p.bytes || 0) / sec) }) +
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
    let msg = stderrBuf.trim() || L('扫描失败 (exit {code})', { code: code });
    try { const j = JSON.parse(lastLine); if (j && j.error) msg = j.error; } catch (e) { /* ignore */ }
    return fail(L('扫描失败: {msg}', { msg: msg }));
  }
  // 读报告渲染（完整 JSON/Markdown 已由引擎写到 reportPath 与同名 .md）
  const rep = audit.readJson(reportPath);
  if (!rep) return fail(L('扫描完成但无法读取报告: {path}', { path: reportPath }));
  if (code === 3) console.log(col(C.yellow, L('（扫描已取消，以下为部分结果）')));
  const s = rep.summary || {};
  console.log(col(C.green, '✔ ' + L('扫描完成')) + '  (' + elapsed + 's)');
  console.log('  ' + L('根目录') + '   : ' + (s.roots || []).join(', '));
  console.log('  ' + L('总大小') + '   : ' + col(C.bold, fmtBytes(s.totalBytes)));
  console.log('  ' + L('文件') + '     : ' + (s.totalFiles || 0) + '  ' + L('目录') + ': ' + (s.totalDirs || 0) + '  ' + L('空目录') + ': ' + (s.emptyDirs || 0));
  if (rep.quick && rep.quickScope) {
    console.log(col(C.gray, '  ' + L('定向范围：{n} 个垃圾根（{p} 个用户 profile）', {
      n: rep.quickScope.rootsFound || (Array.isArray(s.roots) ? s.roots.length : 0),
      p: rep.quickScope.profiles || 0,
    })));
    if (rep.quickScope.browserProfilesTruncated || rep.quickScope.truncated) {
      console.log(col(C.yellow, '  ⚠ ' + L('快速扫描范围可能不完整（浏览器 profile 截断 {b} 处，结果截断={t}）', {
        b: rep.quickScope.browserProfilesTruncated || 0, t: rep.quickScope.truncated === true,
      })));
    }
  }
  // T2：报告是全局单例，会一直被下一次扫描覆盖。把生成时间打在输出里，
  // 用户才可能意识到自己手里这份是新是旧（clean/organize 的候选就取自"最近报告"）。
  const prov = require('../lib/report.js').describe(rep);
  console.log('  ' + L('生成时间') + ' : ' + (prov.generatedLocal || L('未知')) + '（' + prov.ageText + '）');
  console.log('  ' + L('报告') + '     : ' + reportPath);
  console.log('  Markdown : ' + (rep.mdFile || reportPath.replace(/\.json$/i, '') + '.md'));
  printSuggestSummary(rep);
  if (rep.suggestions && rep.suggestions.length === 0 && !rep.suggestError) {
    console.log(col(C.gray, '  ' + L('(无智能建议)')));
  }
  return 0;
}

function printSuggestSummary(rep) {
  const sugg = rep.suggestions || [];
  if (sugg.length === 0) return;
  const reportLib = require('../lib/report.js');
  // 动作与摘要同源（lib/report.js），终端只做展示。
  const ACTION_TXT = {
    'clean': L('清理'),
    'empty-recycle-bin': L('清空回收站'),
    'organize': L('整理'),
    'review': L('人工确认'),
  };
  console.log(col(C.cyan, '\n' + L('── 智能建议 ──')));
  console.log(col(C.gray, '  ' + L('（括号内为估算大小，非实际可释放）')));
  for (const s of sugg) {
    let n = (s.items || []).length;
    let b = 0;
    for (const it of (s.items || [])) b += it.bytes || 0;
    // v0.18：duplicates 建议的候选在 groups[]（不在 items[]）——旧实现显示「0 项」且无大小；
    // 改为统计可移除副本数与 estBytes，与 HTTP/Markdown 的语义一致。
    if (s.type === 'duplicates' && Array.isArray(s.groups)) {
      n = s.groups.reduce(function (a, g) { return a + ((g && g.removable) ? g.removable.length : 0); }, 0);
      if (!b && typeof s.estBytes === 'number') b = s.estBytes;
    }
    const tag = col(C.yellow, '[' + (s.type || '?') + ']');
    const count = L('{n} 项', { n: n });
    const act = ACTION_TXT[reportLib.actionForType(s.type)] || '';
    // T5：这里此前读的是 `s.label`，而建议对象的字段名是 `title`（Markdown 与 MCP 都用对了，
    // 只有这一处读错），于是回落到 type，输出成 `[junk-temp] junk-temp` 这种无意义重复。
    // README 里记录的示例（`[organize-folders] 目录整理建议`）一直是对的——是代码错了。
    console.log('  ' + tag + ' ' + (s.title || s.type) + ' — ' + count + (b > 0 ? ' (' + fmtBytes(b) + ')' : '') +
      (act ? col(C.gray, ' → ' + act) : ''));
  }
  const oc = rep.organizeCandidates || [];
  if (oc.length > 0) {
    console.log(col(C.cyan, L('── 散落目录候选 ──')));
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
      console.log(col(C.gray, L('（还没有报告历史。每次扫描都会自动归档一份到 {dir}）', { dir: audit.reportsDir() })));
      return 0;
    }
    console.log(col(C.cyan, L('── 报告历史（新 → 旧，保留最近 {n} 份）──', { n: audit.maxReports() })));
    for (const it of items) {
      console.log('  ' + (it.generatedLocal || L('未知时间')).padEnd(19) +
        fmtBytes(it.bytes).padStart(10) + '  ' + it.name);
    }
    console.log('');
    console.log(col(C.gray, L('打开某一份：disk-clean report <文件名>（归档为 gzip，读取时自动解压）')));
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
  if (!rep) return fail(L('无法读取报告: {path}（请先运行 scan；历史报告用 report --history 查看文件名）', { path: p }));
  // 顺手体检（--oddities）：在 HTML 导出之前执行，保证终端/Markdown/HTML 三种输出都能带上结果。
  // 只读检测、不写回 JSON 报告、不动任何文件。
  if (o.flags.oddities) {
    const roots = (rep.summary && rep.summary.roots) || [];
    if (!roots.length) {
      console.log(col(C.yellow, '! ' + L('报告没有扫描范围，跳过问题文件检测')));
    } else {
      const od = require('../lib/oddities.js').scan(roots, { maxItems: 50 });
      if (!od.ok) {
        console.log(col(C.yellow, '! ' + od.error));
      } else {
        rep.oddities = {
          counts: od.counts, scanned: od.scanned, truncated: od.truncated,
          emptyFiles: od.emptyFiles.slice(0, 5), unreadable: od.unreadable.slice(0, 5),
          brokenLinks: od.brokenLinks.slice(0, 5),
        };
        console.log(col(C.cyan, L('── 问题文件（只读）──')));
        console.log('  ' + L('空文件 {a} ｜ 不可读 {b} ｜ 失效链接 {c}{trunc}', {
          a: od.counts.emptyFiles, b: od.counts.unreadable, c: od.counts.brokenLinks,
          trunc: od.truncated ? L('（已达上限）') : '',
        }));
      }
    }
  }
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
      console.log(col(C.green, '✔ ' + L('HTML 报告: ')) + out);
      console.log(col(C.gray, '  ' + L('单文件、离线可读，可直接发给别人')));
      return 0;
    } catch (e) {
      return fail(L('HTML 生成失败: {msg}', { msg: (e && e.message) || String(e) }));
    }
  }
  const s = rep.summary || {};
  const prov = require('../lib/report.js').describe(rep);
  console.log(col(C.cyan, L('── 磁盘分析报告 ──')));
  // T2：终端此前完全不显示生成时间（Markdown 里有、终端里没有，两者还不一致）。
  // 用户可能拿着三天前的报告做清理决策，界面上看不出来。这里把出处补齐。
  if (prov.generatedLocal) {
    console.log('  ' + L('生成时间') + ' : ' + prov.generatedLocal + '（' + prov.ageText + '）' +
      (prov.version ? '  ｜ ' + L('版本') + ' v' + prov.version : '') +
      (prov.stale ? '  ' + col(C.yellow, L('⚠ 已超过 {h} 小时，建议重新扫描', { h: prov.staleHours })) : ''));
  } else {
    console.log('  ' + L('生成时间') + ' : ' + col(C.yellow, L('未知（该报告未记录生成时间）')));
  }
  console.log('  ' + L('根目录') + '   : ' + (s.roots || []).join(', '));
  if (rep.quick && rep.quickScope) {
    console.log(col(C.gray, '  ' + L('定向范围：{n} 个垃圾根（{p} 个用户 profile）', {
      n: rep.quickScope.rootsFound || (Array.isArray(s.roots) ? s.roots.length : 0),
      p: rep.quickScope.profiles || 0,
    })));
    if (rep.quickScope.browserProfilesTruncated || rep.quickScope.truncated) {
      console.log(col(C.yellow, '  ⚠ ' + L('快速扫描范围可能不完整（浏览器 profile 截断 {b} 处，结果截断={t}）', {
        b: rep.quickScope.browserProfilesTruncated || 0, t: rep.quickScope.truncated === true,
      })));
    }
  }
  console.log('  ' + L('总大小') + '   : ' + col(C.bold, fmtBytes(s.totalBytes)) + '  ' + L('文件') + ': ' + (s.totalFiles || 0) + '  ' + L('目录') + ': ' + (s.totalDirs || 0));
  if (rep.category && rep.category.length) {
    console.log(col(C.cyan, L('── 类别分布 ──')));
    const max = rep.category.reduce(function(a, c) { return Math.max(a, c.bytes || 0) }, 1);
    for (const c of rep.category.slice(0, 12)) {
      const w = Math.round(((c.bytes || 0) / max) * 24);
      console.log('  ' + (c.label || '?').padEnd(8) + ' ' + col(C.blue, '█'.repeat(w)) + col(C.gray, '█'.repeat(Math.max(0, 24 - w))) + ' ' + fmtBytes(c.bytes) + '  ' + L('{n} 文件', { n: c.count || 0 }));
    }
  }
  printSuggestSummary(rep);
  // 生成 markdown
  try {
    const md = buildMarkdown(rep, rep.elapsedMs || 0, i18nLib.detect(o.values.lang));
    const mdPath = p.replace(/\.json(\.gz)?$/i, '') + '.md';
    fs.writeFileSync(mdPath, md, 'utf8');
    console.log(col(C.green, '✔ ' + L('Markdown 报告: ')) + mdPath);
  } catch (e) {
    console.log(col(C.yellow, '! ' + L('Markdown 生成失败: {msg}', { msg: e.message })));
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
    console.log(col(C.cyan, L('── 整理计划 ──')) + ' ' + r.note);
    for (const it of r.items) {
      const tag = it.kind === 'program' ? col(C.red, '[' + L('程序') + ']') : (it.kind === 'dir' ? col(C.blue, '[' + L('目录') + ']') : col(C.green, '[' + L('文件') + ']'));
      console.log('  ' + tag + ' ' + it.src + col(C.gray, ' → ' + it.dst + ' (' + fmtBytes(it.bytes) + ')'));
      if (it.kind === 'program' && it.warn) console.log('        ' + col(C.yellow, '⚠ ' + it.warn));
    }
    // 落盘计划供 apply 使用
    audit.writeJson(audit.planFile(), r.items);
    console.log(col(C.gray, '  ' + L('计划已保存: ')) + audit.planFile());
    console.log(col(C.gray, '  ' + L('执行: disk-clean organize apply --yes')));
    return 0;
  }
  if (sub === 'apply') {
    const dryRun = o.flags['dry-run'] || o.flags.dryRun;
    const yes = o.flags.yes || o.flags.y;
    const planItems = audit.readJson(o._[1] || audit.planFile());
    if (!Array.isArray(planItems) || planItems.length === 0) return fail(L('缺少整理计划（先运行 organize plan）'));
    const roots = await currentScanRoots(reportFile);
    // 安全默认：无 --yes 一律 dry-run 预览，绝不真实执行
    if (!dryRun && yes && o.flags['restore-point']) {
      const rp = restoreLib.create('disk-clean organize apply');
      if (rp.ok) console.log(col(C.green, '✔ ' + rp.message));
      else console.log(col(C.yellow, '⚠ ' + rp.message + L('（继续执行，可在审计日志查看）')));
    }
    const r = await organize.apply(planItems, { roots: roots, dryRun: dryRun || !yes });
    if (!r.ok) return fail(r.error);
    if (r.dryRun) {
      console.log(col(C.yellow, L('（dry-run 预览）') + r.note));
      console.log(col(C.gray, '  ' + L('确认执行请加 --yes')));
      return 0;
    }
    console.log(col(C.green, '✔ ' + r.note));
    if (r.failed && r.failed.length) for (const f of r.failed) console.log(col(C.red, '  ✗ ' + f.src + ' → ' + f.dst + ' (' + f.reason + ')'));
    // v7-7：双份副本必须显式提示——否则用户只看到一条 fail，不知道目标盘上已经多了一份
    if (r.duplicatedCount) {
      console.log(col(C.yellow, L('  ⚠ {n} 项出现「已复制但源未删除」，两份副本并存：', { n: r.duplicatedCount })));
      for (const d of (r.duplicated || [])) console.log(col(C.yellow, '      ' + d.src + '\n      ' + d.dst));
      console.log(col(C.gray, '    ' + L('本工具未自行删除任何一份（以免误删）。确认无误后请手动删除其一。')));
    }
    // 部分完成：有失败项就不能用成功退出码。
    if (r.failed && r.failed.length) return 2;
    return 0;
  }
  if (sub === 'rollback') {
    const dryRun = o.flags['dry-run'] || o.flags.dryRun;
    const yes = o.flags.yes || o.flags.y;
    const r = await organize.rollback({ dryRun: dryRun || !yes });
    if (!r.ok) return fail(r.error);
    if (r.dryRun) {
      console.log(col(C.yellow, L('（dry-run 预览）') + r.note));
      console.log(col(C.gray, '  ' + L('确认回滚请加 --yes')));
      return 0;
    }
    console.log(col(C.green, '✔ ' + r.note));
    if (r.failed && r.failed.length) for (const f of r.failed) console.log(col(C.red, '  ✗ ' + f.src + ' (' + f.reason + ')'));
    // v0.41.0：部分失败退出码 2（与 clean/organize apply/契约一致，不再返回 0 假成功）
    if (r.failed && r.failed.length) return 2;
    return 0;
  }
  return fail(L('organize 子命令: plan | apply | rollback'));
}

async function currentScanRoots(reportFile) {
  const rep = audit.readJson(reportFile);
  if (rep && rep.summary && Array.isArray(rep.summary.roots)) return rep.summary.roots;
  return [];
}

// ---------- 命令: fix-shortcuts ----------
async function cmdFixShortcuts(o) {
  const p = o._[0];
  if (!p) return fail(L('用法: disk-clean fix-shortcuts <pairs.json> [--yes]'));
  const pairs = audit.readJson(p);
  if (!Array.isArray(pairs) || pairs.length === 0) return fail(L('无效的修复清单'));
  // 安全默认：默认只预览（不写 map/审计、不改任何快捷方式），必须显式 --yes 才执行。
  const dryRun = hasDryRun(o) || !hasYes(o);
  if (dryRun) {
    console.log(col(C.blue, L('预览（dry-run）：将按 {n} 条映射修复快捷方式', { n: pairs.length })));
    for (const it of pairs.slice(0, 10)) console.log('  · ' + (it && (it.src || it.lnk || JSON.stringify(it))));
    if (pairs.length > 10) console.log(col(C.gray, L('  … 共 {n} 条', { n: pairs.length })));
    console.log(col(C.gray, '  ' + L('确认执行请加 --yes')));
    return 0;
  }
  const r = await organize.fixShortcuts(pairs);
  if (!r.ok) return fail(r.error);
  console.log(col(C.green, '✔ ' + L('扫描 {scanned} 个快捷方式，修复 {fixed} 个', { scanned: r.scanned, fixed: (r.fixed || []).length })));
  for (const f of (r.fixed || []).slice(0, 10)) console.log('  · ' + f.lnk);
  return 0;
}

// ---------- 命令: clean ----------
async function cmdClean(o) {
  const type = o._[0];
  // E1：缺类型时不要输出 `未知清理类型: undefined` —— 那既没说清问题，也没给出选项，
  // 用户甚至分不清是"没给"还是"给错了"。
  if (!type) {
    return fail(L('缺少清理类型'), L('可选：') + CLEAN_TYPES.join(' / ') +
      '\n    ' + L('示例：') + 'disk-clean clean junk-temp');
  }
  // E2：类型是否合法**不需要**先有报告就能判定，所以这一条必须排在读报告之前——
  // 否则在没有报告的环境里，用户拼错类型会先收到"未找到扫描报告"，
  // 被引去跑一次扫描，回来才发现真正的问题是类型写错了。
  if (CLEAN_TYPES.indexOf(type) < 0) {
    const c = suggest.hint(type, CLEAN_TYPES);
    return fail(L('未知清理类型: ') + type + (c ? '。' + c : '') + '（' + CLEAN_TYPES.join(' | ') + '）');
  }
  const reportFile = o.values.report || audit.reportFile();
  const rep = audit.readJson(reportFile);
  // 清空回收站不依赖扫描报告（clean.validate 也不依赖），新用户不该被迫先扫盘。
  if (!rep && type !== 'recycle-bin') return fail(L('未找到扫描报告（请先运行 scan）'));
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
      if (type === 'stale-large') return fail(L('未从报告中提取到陈旧大文件候选，请显式传入：disk-clean clean stale-large <path1> <path2> ...'));
      if (type === 'old-files') return fail(L('未从报告中提取到老旧文件候选，请显式传入：disk-clean clean old-files <path1> <path2> ...'));
      if (type === 'junk-temp') return fail(L('未从报告中提取到临时/缓存路径，请显式传入：disk-clean clean junk-temp <path1> <path2> ...'));
      return fail(L('未从报告中提取到 {type} 候选路径（可能都被安全闸门过滤），请先重新扫描或显式传入路径', { type: type }));
    }
  }
  const dryRun = hasDryRun(o);
  const yes = hasYes(o);
  const olderThan = o.values['older-than'];
  const ageOpts = olderThan !== undefined ? { olderThan: olderThan } : undefined;
  const doContinue = hasFlag(o, ['continue']);
  if (doContinue && type === 'recycle-bin') return fail(L('recycle-bin 不支持 --continue（清空回收站是一次性操作）'));
  // v0.19：先算一份完整的清理计划（cutoff 快照 + 排序候选 + 每批 500 项上限）。
  // --continue 时复用同一份计划逐批切片执行，不重复遍历磁盘，也不重算年龄阈值。
  const planOpts = ageOpts ? Object.assign({}, ageOpts) : {};
  const fullPlan = clean.buildPlan(type, paths, rep, planOpts);
  if (!fullPlan.ok) return fail(fullPlan.error);
  // 安全默认：无 --yes 一律 dry-run 预览，绝不真实执行
  if (!dryRun && yes && o.flags['restore-point']) {
    const rp = restoreLib.create('disk-clean clean ' + type);
    if (rp.ok) console.log(col(C.green, '✔ ' + rp.message));
    else console.log(col(C.yellow, '⚠ ' + rp.message + L('（继续执行，可在审计日志查看）')));
  }
  if (dryRun || !yes) {
    const r = await clean.execute(type, fullPlan.paths, rep, true, Object.assign({}, planOpts, { plan: fullPlan }));
    if (!r.ok) return fail(r.error);
    console.log(col(C.yellow, r.note));
    // v7-4 附带：dry-run 是破坏性操作唯一的安全闸门，只说"将清理 N 个路径"却不说是哪些，
    // 用户无从判断。MCP 侧一直返回 paths 清单，CLI 此前没有 —— 这里补齐（与 MCP 一致）。
    const list = r.paths || [];
    if (list.length) {
      console.log(col(C.cyan, L('  将处理以下 {n} 项：', { n: list.length })));
      for (const p of list.slice(0, 20)) console.log('    ' + p);
      if (list.length > 20) console.log(col(C.gray, L('    … 其余 {n} 项见报告', { n: list.length - 20 })));
    }
    if (fullPlan.truncated) {
      console.log(col(C.yellow, L('  共 {total} 项候选：本批 {batch} 项，剩余 {rem} 项。', { total: fullPlan.totalCount, batch: list.length, rem: fullPlan.remaining }) +
        (doContinue
          ? L('加 --yes 将自动分批续跑（每批最多 {max} 项，最多 {batches} 批）。', { max: clean.MAX_CLEAN_PATHS, batches: clean.MAX_CLEAN_BATCHES })
          : L('加 --continue --yes 可分批续跑。'))));
    }
    console.log(col(C.gray, '  ' + L('确认执行请加 --yes')));
    return 0;
  }
  // 执行：默认只执行当前一批；--continue 按 nextCursor 逐批续跑（最多 MAX_CLEAN_BATCHES 批）。
  // C 整改：清空回收站不是“无路径的普通批”，必须单独走一次执行（旧实现因 paths=[] 跳过循环，
  // 模拟执行 0 次却退出 0 并打印 0/0）。
  if (type === 'recycle-bin') {
    const r = await clean.execute('recycle-bin', [], rep, false, Object.assign({}, planOpts, { plan: fullPlan }));
    if (r.ok && r.noop) {
      console.log(col(C.gray, L('回收站当前为空，未执行清空')));
      return 0;
    }
    if (!r.ok) {
      const failed = Array.isArray(r.failedPaths) ? r.failedPaths : [];
      if (failed.length) {
        console.log(col(C.yellow, L('仍需确认/处理的回收站项 {n} 项：', { n: failed.length })));
        for (const p of failed.slice(0, 20)) console.log('    ' + p);
        if (failed.length > 20) console.log(col(C.gray, L('    … 其余 {n} 项请手动检查回收站', { n: failed.length - 20 })));
      }
      if (r.partial || r.outcome === 'partial' || r.outcome === 'unknown') {
        console.log(col(C.yellow, '⚠ ' + (r.note || r.error)));
        return 2;
      }
      return fail(r.error || L('清空回收站失败'));
    }
    console.log(col(C.green, '✔ ' + r.note));
    return 0;
  }
  let page = fullPlan;
  const total = fullPlan.totalCount || fullPlan.paths.length;
  let done = 0, freed = 0, batches = 0, anyPartial = false, batchTotal = 0, incomplete = false, anyUnverified = false;
  const allFailed = [];
  let spaceMeasured = null, spaceDelta = 0, spaceUnknown = false;
  while (page && page.paths.length) {
    batches++;
    const r = await clean.execute(type, page.paths, rep, false, Object.assign({}, planOpts, { plan: page }));
    if (!r.ok && !r.partial) {
      if (batches === 1) return fail(r.error);
      return fail(L('第 {b} 批清理失败：{msg}', { b: batches, msg: r.error }));
    }
    done += r.executed || 0;
    freed += r.logicalRemovedBytes !== undefined ? r.logicalRemovedBytes : (r.freedBytes || 0);
    batchTotal += r.total || page.paths.length;
    if (r.partial) anyPartial = true;
    if (r.recoveryUnverified) anyUnverified = true;
    if (r.freedBytesPartial) incomplete = true;
    if (Array.isArray(r.failedPaths)) for (const p of r.failedPaths) allFailed.push(p);
    if (r.space && r.space.status === 'measured' && typeof r.space.deltaBytes === 'number') {
      spaceMeasured = r.space; spaceDelta += r.space.deltaBytes;
    } else spaceUnknown = true;
    if (r.auditFailed) {
      console.log(col(C.red, '✖ ' + (r.error || L('审计写入失败'))));
      return 2;
    }
    if (!page.nextCursor) break;
    if (batches >= clean.MAX_CLEAN_BATCHES) {
      console.log(col(C.yellow, L('⚠ 已达到单次 --continue 最大批次数（{max}）：已处理 {done}/{total}，剩余 {rem} 项；再次运行可继续。',
        { max: clean.MAX_CLEAN_BATCHES, done: done, total: total, rem: page.remaining })));
      return 2;
    }
    if (!doContinue) {
      console.log(col(C.yellow, L('⚠ 本次只处理了第一批 {b} 项，剩余 {rem} 项未处理（共 {total} 项）；加 --continue 可分批续跑。',
        { b: page.paths.length, rem: page.remaining, total: total })));
      return 2;
    }
    console.log(col(C.gray, L('  批次 {b} 完成：已处理 {d}/{t}，剩余 {r} 项', { b: batches, d: done, t: total, r: page.remaining })));
    const next = clean.pagePlan(fullPlan, { cursor: page.nextCursor });
    if (!next.ok) return fail(next.error);
    page = next;
  }
  const spaceText = (batches === 1 && spaceMeasured && !spaceUnknown)
    ? L('；卷可用空间变化 {bytes}', { bytes: (spaceDelta >= 0 ? '+' : '') + fmtBytes(spaceDelta) })
    : L('；卷可用空间变化 未知');
  if (incomplete) console.log(col(C.yellow, '⚠ ' + L('部分路径大小无法完整测量，原路径逻辑大小可能不完整（freedBytesPartial）')));
  if (anyPartial) {
    // 部分成功必须以非 0 退出码上报：脚本和用户都不该把它当成全部完成。
    console.log(col(C.yellow, '⚠ ' + (anyUnverified
      ? L('已执行 {exec}/{tot} 项，但无法确认已移入回收站（可能已永久删除）；其余 {fail} 项失败（可能被占用或权限不足），未全部完成',
        { exec: done, tot: batchTotal, fail: batchTotal - done })
      : L('已移入回收站 {exec}/{tot} 项；其余 {fail} 项失败（可能被占用或权限不足），未全部完成',
        { exec: done, tot: batchTotal, fail: batchTotal - done })) +
      L('；原路径逻辑大小减少约 {bytes}', { bytes: fmtBytes(freed) }) + spaceText));
    if (anyUnverified) console.log(col(C.yellow, '⚠ ' + L('无法确认已移入回收站（可能已永久删除；recoveryKey 缺失）')));
    if (allFailed.length) {
      console.log(col(C.yellow, L('待核/可重试项（只对失败项重新预览后重试）{n} 项：', { n: allFailed.length })));
      for (const p of allFailed.slice(0, 20)) console.log('    ' + p);
      if (allFailed.length > 20) console.log(col(C.gray, L('    … 其余 {n} 项见审计日志', { n: allFailed.length - 20 })));
    }
    return 2;
  }
  if (anyUnverified) {
    console.log(col(C.yellow, '⚠ ' + L('无法确认已移入回收站（可能已永久删除）：{exec}/{tot} 项；recoveryKey 缺失', { exec: done, tot: batchTotal }) +
      L('；原路径逻辑大小减少约 {bytes}', { bytes: fmtBytes(freed) }) + spaceText));
    return 2;
  }
  console.log(col(C.green, '✔ ' + L('已移入回收站 {exec}/{tot} 项', { exec: done, tot: batchTotal }) +
    (batches > 1 ? L('（{b} 批）', { b: batches }) : '') +
    L('；原路径逻辑大小减少约 {bytes}', { bytes: fmtBytes(freed) }) + spaceText));
  return 0;
}

// ---------- 命令: recycle（回收站恢复，仅本工具清理项） ----------
async function cmdRecycle(o) {
  const recyclebin = require('../lib/recyclebin.js');
  const sub = o._[0] || 'list';
  const all = recyclebin.list();
  const matched = recycleIndex.matchToolCleaned(all);
  if (sub === 'list') {
    if (matched.length === 0) {
      console.log(col(C.gray, L('（回收站中没有本工具清理过的可恢复项{n}）', { n: all.length ? L('；回收站共 {n} 项，但未匹配到本工具审计记录', { n: all.length }) : '' })));
      return 0;
    }
    console.log(col(C.cyan, L('── 可恢复项（仅本工具清理过）──')));
    for (const it of matched) {
      console.log('  ' + it.key);
      console.log('    ' + fmtBytes(it.size) + '  ' + it.originalPath);
    }
    console.log(col(C.gray, '  ' + L('恢复: disk-clean recycle restore <key...> --yes')));
    return 0;
  }
  if (sub === 'restore') {
    const keys = o._.slice(1);
    if (keys.length === 0) return fail(L('缺少 key'), L('先运行 disk-clean recycle list 取得可恢复项的 key'));
    const allowed = new Set(matched.map(function (x) { return String(x.key).toLowerCase(); }));
    const rejected = keys.filter(function (k) { return !allowed.has(String(k).toLowerCase()); });
    if (rejected.length) return fail(L('只能恢复本工具清理过的项，拒绝 {n} 个 key', { n: rejected.length }), L('先用 recycle list 确认可用 key'));
    const dryRun = hasDryRun(o) || !hasYes(o);
    if (dryRun) {
      console.log(col(C.yellow, L('（dry-run 预览）将恢复 {n} 项：', { n: keys.length })));
      for (const k of keys) console.log('  ' + k);
      console.log(col(C.gray, '  ' + L('确认执行请加 --yes')));
      return 0;
    }
    const results = recyclebin.restore(keys);
    recycleIndex.forgetRestored(results);
    const okResults = results.filter(function (r) { return r.ok; });
    audit.appendAudit({
      ts: new Date().toISOString(), type: 'recycle-restore', action: 'recycle-restore',
      paths: okResults.map(function (r) { return r.restoredTo; }).slice(0, 200),
      executed: okResults.length, result: okResults.length === results.length ? 'ok' : (okResults.length ? 'partial' : 'error')
    });
    for (const r of results) {
      if (r.ok) console.log(col(C.green, '✔ ') + r.restoredTo);
      else console.log(col(C.red, '✗ ') + (r.error || L('恢复失败')));
    }
    if (okResults.length === 0) return fail(L('恢复失败（0/{n}）', { n: keys.length }), (results[0] && results[0].error) || L('条目可能已被清空或原路径不可写'));
    return okResults.length === results.length ? 0 : 1;
  }
  return fail(L('recycle 子命令: list | restore <key...>（restore 默认预览，--yes 执行）'));
}

// ---------- 命令: audit ----------
async function cmdAudit() {
  const entries = audit.readAudit();
  if (entries.length === 0) { console.log(L('（暂无审计记录）')); return 0; }
  console.log(col(C.cyan, L('── 审计日志 ({n} 条) ──', { n: entries.length })));
  for (const e of entries.slice(-20)) {
    const t = (e.ts || '').replace('T', ' ').slice(0, 19);
    console.log('  ' + t + '  ' + (e.type || '') + '/' + (e.action || '') + '  ' + (e.result || '') + '  ' + L('{n} 路径', { n: (e.paths || []).length }));
  }
  console.log(col(C.gray, '  ' + L('完整日志: ') + audit.auditFile()));
  return 0;
}

// ---------- 命令: dedup（全盘哈希去重） ----------
async function cmdDedup(o) {
  const roots = o._.length > 0 ? o._ : await listDrives();
  const minBytes = o.values.min !== undefined ? Number(o.values.min) : undefined;
  if (minBytes !== undefined && (!Number.isFinite(minBytes) || minBytes < 0)) return fail(L('--min 需要非负数字（字节）'));
  const dryRun = hasDryRun(o) || !hasYes(o);
  const doHardlink = hasFlag(o, ['hardlink']);
  console.log(col(C.cyan, L('▶ 全盘重复检测: ')) + col(C.bold, roots.join(', ')) + (doHardlink ? '  ' + L('(硬链接合并)') : ''));
  console.log(col(C.gray, '  ' + L('排除系统/程序目录；{min}；哈希策略 head/tail 两阶段{hl}', { min: minBytes !== undefined ? '≥' + fmtBytes(minBytes) : L('默认 ≥1MB'), hl: doHardlink ? L('（--hardlink 需 --yes）') : '' })));
  const r = await dedupLib.scan(roots, { minBytes: minBytes });
  if (!r.ok) return fail(r.error || L('去重扫描失败'));
  console.log(col(C.green, '✔ ' + L('扫描完成  ({sec}s)  候选文件: {n}', { sec: (r.elapsedMs / 1000).toFixed(1), n: r.scannedFiles })));
  if (r.skippedRoots && r.skippedRoots.length) {
    console.log(col(C.yellow, L('  ⚠ 跳过受保护/不可用扫描根: {roots}', { roots: r.skippedRoots.join(', ') })));
  }
  console.log('  ' + L('重复组: {n}', { n: r.groups.length }) + '  ' + L('重复占用: ') + fmtBytes(r.totalDupBytes) + '  ' + L('可释放: ') + col(C.green, fmtBytes(r.totalSaveBytes)));
  if (r.crossVolumeGroups > 0) {
    console.log(col(C.yellow, L('  ⚠ 跨卷重复组 {n} 个（{bytes}）：硬链接只能同卷，仅报告；可人工移盘后再合并。同卷可硬链接释放 {same}', { n: r.crossVolumeGroups, bytes: fmtBytes(r.crossVolumeBytes), same: fmtBytes(r.sameVolumeSaveBytes) })));
    // 移盘预览（只读）：把每组的副本集中到文件最多的盘，之后即可同卷硬链接。
    for (const x of dedupLib.crossVolumePlan(r.groups || [])) {
      console.log(col(C.gray, '    ' + L('移到 {drive} 后可合并 {n} 组 / 约 {bytes}（需移动 {moves} 个副本）', { drive: x.target, n: x.groups, bytes: fmtBytes(x.mergeableBytes), moves: x.moves })));
    }
  }
  if (r.groups.length === 0) { console.log(L('（未发现重复文件）')); return 0; }
  console.log('');
  console.log(col(C.cyan, L('── 重复组 Top 15 ──')));
  const shown = r.groups.slice(0, 15);
  for (const g of shown) {
    console.log('  ' + fmtBytes(g.size).padStart(10) + ' ×' + g.files.length + (g.approx ? ' ' + L('(近似)') : '') +
      (g.crossVolume ? col(C.yellow, ' ' + L('(跨卷{vols}，仅报告)', { vols: (g.volumes || []).join('/') })) : '') +
      '  ' + L('可释放 ') + fmtBytes(g.size * (g.files.length - 1)));
    for (const f of g.files.slice(0, 3)) console.log('    · ' + f.path);
    if (g.files.length > 3) console.log(L('    … 共 {n} 个', { n: g.files.length }));
  }
  if (doHardlink) {
    console.log('');
    console.log(col(C.yellow, '⚠ ' + L('硬链接合并：将每组保留 1 个，其余转为硬链接（同卷内）。')));
    if (dryRun) {
      console.log(col(C.blue, '  ' + L('--dry-run 预览：')));
      let plan = 0, refusedN = 0;
      for (const g of r.groups) {
        const rr = dedupLib.hardlinkGroup(g, true);
        for (const x of rr) {
          if (x.action === 'hardlink(预览)') plan++;
          else if (x.action === 'refused') refusedN++;
        }
      }
      console.log('  ' + L('将合并 {n} 个文件为硬链接，释放约 {bytes}。加 --yes 执行。', { n: plan, bytes: fmtBytes(r.totalSaveBytes) }));
      if (refusedN > 0) {
        console.log(col(C.yellow, L('  ⚠ 拒绝合并 {n} 个：近似组（仅 head+tail 抽样）、内容/大小不一致或安全闸门拒绝；', { n: refusedN })));
        console.log(col(C.yellow, '    ' + L('硬链接必须经全量哈希确认内容一致。请改用 clean duplicates（移入回收站，可恢复）。')));
      }
      return 0;
    }
    let ok = 0, failN = 0, refusedN = 0, mapWriteFailed = 0;
    const victims = [];
    const mapWarnings = [];
    // 逐组落盘回滚记录（含真实 keep/size）：中途崩溃时已完成组仍可回滚，
    // 回滚也能从保留副本复制而不是退化为流式复制。
    dedupLib.hardlinkGroupsPersisting(r.groups, function (rr) {
      for (const x of rr) {
        if (x.action === 'hardlink') {
          ok++; victims.push(x.to);
          if (x.warning) { mapWriteFailed++; mapWarnings.push({ path: x.to, warning: x.warning }); }
        }
        else if (x.action === 'refused') { refusedN++; if (refusedN <= 5) console.log(col(C.yellow, '  ⊘ ' + x.to + ': ' + (x.error || ''))); }
        else if (x.action === 'fail') { failN++; console.log(col(C.yellow, '  ✗ ' + x.to + ': ' + (x.error || ''))); }
      }
    });
    audit.appendAudit({
      ts: new Date().toISOString(), type: 'dedup', action: 'hardlink',
      paths: victims.slice(0, 200), executed: ok, freedBytes: r.totalSaveBytes,
      result: ok ? ((failN || refusedN || mapWriteFailed) ? 'partial' : 'ok') : 'error',
      ...(mapWriteFailed ? { detail: L('硬链接回滚映射写入失败：{n} 项', { n: mapWriteFailed }) } : {}),
    });
    console.log(col(C.green, '✔ ' + L('硬链接合并完成: 成功 {ok}，失败 {fail}，被拒绝 {refused}，释放约 {bytes}', { ok: ok, fail: failN, refused: refusedN, bytes: fmtBytes(r.totalSaveBytes) })));
    if (refusedN > 5) console.log(col(C.gray, L('  （以上仅显示前 5 条拒绝明细，共 {n} 条）', { n: refusedN })));
    if (mapWriteFailed) {
      console.log(col(C.yellow, '  ⚠ ' + L('硬链接回滚映射写入失败 {n} 项：无法完整回滚，请检查状态目录权限/磁盘', { n: mapWriteFailed })));
      for (const w of mapWarnings.slice(0, 5)) console.log(col(C.gray, '    · ' + w.path));
    }
    if (ok > 0 && !mapWriteFailed) console.log(col(C.gray, '  ' + L('回滚: disk-clean dedup rollback --yes')));
    // 部分完成或映射失败：有失败/拒绝/无法回滚项时不能返回成功退出码。
    if (failN || refusedN || mapWriteFailed) return 2;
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
    if (map.entries.length === 0) return fail(L('没有可回滚的硬链接记录 ({file})', { file: audit.dedupMapFile() }));
    console.log(L('（记录的硬链接文件都已不存在，无需还原）'));
    return 0;
  }
  if (dryRun) {
    const bytes = entries.reduce(function(a, e) { return a + (e.size || 0) }, 0);
    console.log(col(C.blue, L('预览（dry-run）：将把 {n} 个硬链接还原为独立副本', { n: entries.length })));
    for (const e of entries.slice(0, 10)) console.log('  ' + e.victim);
    if (entries.length > 10) console.log(col(C.gray, L('  … 共 {n} 个', { n: entries.length })));
    if (bytes > 0) console.log('  ' + L('还原后约重新占用 {bytes}（硬链接此前共享同一份数据）', { bytes: fmtBytes(bytes) }));
    console.log(col(C.gray, '  ' + L('确认执行请加 --yes')));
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
  if (!rem.ok) console.log(col(C.yellow, L('⚠ 回滚记录更新失败：{msg}', { msg: rem.error })));
  audit.appendAudit({
    ts: new Date().toISOString(), type: 'dedup', action: 'rollback',
    paths: rr.map(function (x) { return x.path; }).slice(0, 200), executed: ok,
    result: ok ? (bad ? 'partial' : 'ok') : 'error'
  });
  console.log(col(C.green, '✔ ' + L('已还原 {n} 个文件为独立副本，回滚完成。', { n: ok })) + (bad ? col(C.yellow, L('（{n} 个失败，已保留记录供重试）', { n: bad })) : ''));
  // v0.41.0：部分失败退出码 2（全失败 1，全部成功 0）
  if (!bad) return 0;
  return ok ? 2 : 1;
}

// ---------- 命令: drives（盘符与真实容量） ----------
// v0.7.0（v7-9）：CLI 此前没有这个命令，而 README/文档多处提到盘符信息 ——
// 同一能力 MCP(disk_drives) 与 GUI(/api/drives) 都有，只有 CLI 缺。
// 计算统一走 lib/drives.js（单一事实源），不在这里重算 statfsSync。
async function cmdDrives() {
  const drives = drivesLib.list();
  if (!drives.length) return fail(L('未发现任何本地盘'));
  console.log(col(C.cyan, L('▶ 本地盘容量')) + col(C.gray, L('（来自卷文件系统统计，与资源管理器一致）')));
  console.log('');
  console.log('  ' + col(C.bold, L('盘符')) + '  ' + col(C.bold, L('已用 / 总计')).padEnd(26) + col(C.bold, L('可用')) + '        ' + L('使用率'));
  for (const d of drives) {
    const bar = '█'.repeat(Math.round(d.usedPercent / 5)) + '░'.repeat(20 - Math.round(d.usedPercent / 5));
    const warn = d.usedPercent >= 90 ? col(C.red, '  ⚠ ' + L('剩余不足 10%')) : '';
    console.log('  ' + d.drive.padEnd(6) + (d.usedText + ' / ' + d.totalText).padEnd(26) +
      d.availText.padStart(9) + '  ' + bar + ' ' + String(d.usedPercent).padStart(5) + '%' + warn);
  }
  return 0;
}

// ---------- 命令: quota（每用户配额分析） ----------
async function cmdQuota(o) {
  const explicit = o._[0] !== undefined;
  const drive = explicit ? drivesLib.parseDrive(o._[0]) : 'C:';
  if (!drive) return fail(L('无效盘符: ') + o._[0], L('形如 C: 或 D:'));
  if (!explicit) console.error(col(C.yellow, L('未指定盘符，使用默认 C:（用法: disk-clean quota [盘符]）')));
  console.log(col(C.cyan, L('▶ 配额分析: ')) + col(C.bold, drive) + L('  (基于 MFT 直读, 需管理员)'));
  const r = quotaLib.analyze(drive, { refresh: o.flags.refresh });
  if (!r.ok) return fail(r.error + L('（需要管理员权限且为 NTFS 卷）'));
  console.log(col(C.green, '✔ ' + L('MFT 扫描完成 ({sec}s, {n} 条记录)', { sec: (r.elapsedMs / 1000).toFixed(1), n: r.mftRecords })));
  if (r.cache) console.log(col(C.gray, cacheText(r.cache)));
  if (Array.isArray(r.warnings)) for (const w of r.warnings) console.log(col(C.yellow, '⚠ ' + w));
  const total = r.users.reduce(function(s, u) { return s + u.bytes; }, 0) + r.systemBytes;
  console.log('  ' + L('卷总量: {bytes}  系统/其他: {sys}', { bytes: fmtBytes(total), sys: fmtBytes(r.systemBytes) }));
  console.log('');
  console.log(col(C.cyan, L('── 用户占用排行 ──')));
  for (const u of r.users) {
    const pct = total > 0 ? (u.bytes / total * 100).toFixed(1) : '0.0';
    console.log('  ' + col(C.bold, u.name).padEnd(20) + fmtBytes(u.bytes).padStart(11) + '  (' + pct + '%)');
    for (const s of u.subdirs) {
      console.log('      ├ ' + s.name.padEnd(10) + fmtBytes(s.bytes).padStart(11));
    }
  }
  if (r.users.length > 1) {
    const top = r.users[0];
    console.log(col(C.gray, '  ' + L('最大占用用户: {name} ({bytes})', { name: top.name, bytes: fmtBytes(top.bytes) })));
  }
  return 0;
}

// ---------- 命令: health（SMART/SSD 健康） ----------
async function cmdHealth() {
  console.log(col(C.cyan, L('▶ 读取磁盘健康数据...')));
  const r = healthLib.check();
  if (!r.ok) return fail(r.error);
  for (const d of r.disks) {
    const lv = d.grade;
    const lvCol = d.gradeCode === 'healthy' ? C.green : d.gradeCode === 'notice' ? C.blue : d.gradeCode === 'warning' ? C.yellow : C.red;
    console.log('');
    console.log('  ' + col(C.bold, d.name) + '  [' + col(lvCol, lv) + ']  ' + d.media + '  ' + (d.size ? fmtBytes(d.size) : '?'));
    console.log('    ' + L('状态') + ': ' + d.health + ' / ' + d.op +
      (d.temp !== null ? '  ' + L('温度') + ': ' + d.temp + '°C' : '') +
      (d.wear !== null ? '  ' + L('寿命已用') + ': ' + d.wear + '%' : '') +
      (d.poh !== null ? '  ' + L('通电') + ': ' + d.poh + 'h' : ''));
    // 字段名对齐 lib/health.js:137-138 的实际产出（readErrCorr/readErrUncorr/writeErrCorr/writeErrUncorr）。
    // 旧代码读 d.readErr / d.writeErr —— 这两个字段从来不存在，于是 `!== null` 恒真、
    // 打印出 `读错误: undefined 写错误: undefined`，真正的不可纠正错误计数被吞掉。
    const numOrNA = function(v) { return typeof v === 'number' ? v : 'N/A'; };
    const hasErrData = [d.readErrCorr, d.readErrUncorr, d.writeErrCorr, d.writeErrUncorr]
      .some(function(v) { return typeof v === 'number'; });
    if (hasErrData) {
      console.log('    ' + L('读错误: {c}(可纠正) / {u}(不可纠正)  写错误: {wc}(可纠正) / {wu}(不可纠正)', { c: numOrNA(d.readErrCorr), u: numOrNA(d.readErrUncorr), wc: numOrNA(d.writeErrCorr), wu: numOrNA(d.writeErrUncorr) }));
    }
    for (const iss of d.issues) console.log('    ' + col(C.yellow, '⚠ ' + iss));
  }
  console.log(col(C.gray, '  ' + L('数据') + ': ' + r.file));
  return 0;
}

// ---------- 命令: mftscan（NTFS $MFT 直读快速扫描，实验功能） ----------
async function cmdMftScan(o) {
  const explicit = o._[0] !== undefined;
  if (!explicit) console.error(col(C.yellow, L('未指定盘符，使用默认 D:（用法: disk-clean mftscan <盘符>）')));
  const drive = drivesLib.parseDrive(explicit ? o._[0] : 'D:');
  if (!drive) return fail(L('用法: disk-clean mftscan <盘符>（如 D:；仅 NTFS，需管理员权限）'));
  console.log(col(C.cyan, L('▶ MFT 直读扫描: ') + col(C.bold, drive)));
  const t0 = Date.now();
  const r = mftLib.scan(drive, { refresh: o.flags.refresh });
  if (!r.ok) return fail(r.error + L('（需要管理员权限且为 NTFS 卷）'));
  const s = r.summary;
  console.log(col(C.green, '✔ ' + L('扫描完成  ({sec}s)', { sec: ((Date.now() - t0) / 1000).toFixed(1) })));
  if (r.cache) console.log(col(C.gray, cacheText(r.cache)));
  if (Array.isArray(r.warnings)) for (const w of r.warnings) console.log(col(C.yellow, '⚠ ' + w));
  console.log('  ' + drive + '  ' + L('总大小: {bytes}  文件: {files}  目录: {dirs}', { bytes: fmtBytes(s.totalBytes), files: s.totalFiles, dirs: s.totalDirs }));
  console.log('  ' + L('MFT 记录: {n}（含系统文件 {sys}）  扫描时间: {at}', { n: s.mftRecords, sys: s.sysFiles, at: s.scannedAt }));
  console.log('');
  console.log(col(C.cyan, L('── 分类 Top 10 ──')));
  for (const c of (r.category || []).slice(0, 10)) {
    console.log('  ' + c.label.padEnd(8) + ' ' + fmtBytes(c.bytes).padStart(10) + '  ' + L('{n} 文件', { n: c.count }));
  }
  console.log('');
  console.log(col(C.cyan, L('── 占用最大目录 Top 15 ──')));
  for (const t of (r.topDirs || []).slice(0, 15)) {
    console.log('  ' + fmtBytes(t.bytes).padStart(10) + '  ' + t.path + ' (' + L('{n} 文件', { n: t.files }) + ')');
  }
  console.log(col(C.gray, L('注: MFT 直读为实验功能（需管理员），结果与常规扫描可能存在少量差异。')));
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
  console.log(col(C.cyan, L('▶ 相似图片扫描: ') + roots.join(' ')));
  console.log('  ' + L('已比对 {n} 张图，{groups} 组相似，可减少 {redundant} 个冗余文件  ({sec}s)', { n: r.scanned, groups: r.groupCount, redundant: r.redundantFiles, sec: (r.elapsedMs / 1000).toFixed(1) }));
  if (r.truncated) console.log(col(C.yellow, '  ⚠ ' + L('达到文件上限，结果不完整（--max-files 可调大）')));
  for (const g of r.groups.slice(0, 20)) {
    console.log('');
    console.log(col(C.bold, '  ' + L('组（{n} 张）', { n: g.count })));
    for (const f of g.files) console.log('    ' + f.width + 'x' + f.height + '  ' + f.path);
  }
  if (r.groupCount > 20) console.log(col(C.gray, L('  … 其余 {n} 组未显示（--json 查看全部）', { n: r.groupCount - 20 })));
  console.log(col(C.gray, L('注：只读检查，不删除任何文件。相似 ≠ 完全相同，删除前请人工确认。')));
  return 0;
}

// ---------- 命令: oddities（问题文件只读检测） ----------
async function cmdOddities(o) {
  const roots = o._.length ? o._ : ['.'];
  const r = odditiesLib.scan(roots, {
    maxItems: o.values['max-items'] !== undefined ? Number(o.values['max-items']) : undefined,
    maxFiles: o.values['max-files'] !== undefined ? Number(o.values['max-files']) : undefined,
    maxMs: o.values['max-ms'] !== undefined ? Number(o.values['max-ms']) : undefined,
    minAgeDays: o.values['min-age-days'] !== undefined ? Number(o.values['min-age-days']) : undefined,
  });
  if (!r.ok) return fail(r.error);
  if (o.flags.json) { console.log(JSON.stringify(r, null, 2)); return 0; }
  console.log(col(C.cyan, L('▶ 问题文件检测（只读）: ') + r.roots.join(' ')));
  console.log('  ' + L('已检查 {files} 个文件 / {dirs} 个目录 / {links} 个链接  ({sec}s)', { files: r.scanned.files, dirs: r.scanned.dirs, links: r.scanned.links, sec: (r.elapsedMs / 1000).toFixed(1) }));
  const sections = [
    [L('空文件'), r.emptyFiles, 'emptyFiles', function (x) { return x.path + col(C.gray, '  0 B  ' + (x.mtime || '').slice(0, 10)); }],
    [L('不可读文件'), r.unreadable, 'unreadable', function (x) { return x.path + col(C.gray, '  ' + (x.code || '') + '  ' + fmtBytes(x.size)); }],
    [L('失效链接'), r.brokenLinks, 'brokenLinks', function (x) { return x.path + col(C.gray, x.target ? '  → ' + x.target : ''); }],
  ];
  for (const [label, list, countKey, line] of sections) {
    console.log('');
    console.log(col(C.bold, L('── {label}（{n}）──', { label: label, n: r.counts[countKey] })));
    if (!list.length) { console.log(col(C.gray, '  ' + L('（无）'))); continue; }
    for (const it of list.slice(0, 20)) console.log('  · ' + line(it));
    if (list.length > 20) console.log(col(C.gray, L('  … 共 {n} 条（--max-items 调整上限，--json 查看全部）', { n: list.length })));
  }
  if (r.timedOut) console.log(col(C.yellow, '\n  ⚠ ' + L('达到时间预算提前停止，结果不完整（--max-ms 可调大）')));
  else if (r.truncated) console.log(col(C.yellow, '\n  ⚠ ' + L('结果达到上限被截断（--max-items / --max-files 可调大）')));
  console.log(col(C.gray, '\n' + L('注：') + r.note));
  return 0;
}

// ---------- 命令: schedule ----------
async function cmdSchedule(o) {
  const sub = o._[0] || 'list';
  if (sub === 'add') {
    const name = o._[1];
    if (!name) return fail(L('用法: disk-clean schedule add <name> --when once|daily|weekly --time HH:MM --roots "C:\\;D:\\" [--day SUN] [--config <file>] [--oddities]'));
    const roots = (o.values.roots || '').split(';').filter(Boolean);
    const r = scheduleLib.add({
      name: name, when: o.values.when, day: o.values.day, time: o.values.time,
      roots: roots, config: o.values.config, oddities: o.flags.oddities
    }, IS_SEA);
    if (!r.ok) return fail(r.error);
    console.log(col(C.green, '✔ ' + r.note));
    return 0;
  }
  if (sub === 'run') {
    const name = o._[1];
    if (!name) return fail(L('用法: disk-clean schedule run <name>'));
    console.log(col(C.cyan, L('▶ 定时扫描: ') + name));
    const r = await scheduleLib.run(name, run);
    if (!r.ok) return fail(r.error);
    console.log(col(C.green, '✔ ' + L('扫描完成')));
    if (r.summary) {
      console.log('  ' + L('总大小: {bytes}  文件: {files}  目录: {dirs}', { bytes: fmtBytes(r.summary.totalBytes), files: r.summary.totalFiles || 0, dirs: r.summary.totalDirs || 0 }));
    }
    console.log('  ' + L('报告') + '  : ' + r.reportFile);
    console.log('  Markdown: ' + r.mdFile);
    return 0;
  }
  if (sub === 'list') {
    const items = scheduleLib.list();
    if (items.length === 0) { console.log(L('（暂无定时任务）')); return 0; }
    console.log(col(C.cyan, L('── 定时任务 ──')));
    for (const it of items) {
      console.log('  ' + it.name + '  ' + it.when + (it.day ? ' ' + it.day : '') + ' ' + it.time + '  ' + L('状态: ') + it.status + (it.nextRun && it.nextRun !== 'N/A' ? '  ' + L('下次: ') + it.nextRun : ''));
      console.log('    ' + L('扫描: ') + it.roots.join(', '));
    }
    return 0;
  }
  if (sub === 'remove') {
    const name = o._[1];
    if (!name) return fail(L('用法: disk-clean schedule remove <name> [--yes]'));
    if (!scheduleLib.validName(name)) return fail(L('任务名非法'));
    // 安全默认：删除系统计划任务默认只预览，必须显式 --yes 才真正删除。
    const dryRun = hasDryRun(o) || !hasYes(o);
    if (dryRun) {
      console.log(col(C.blue, L('预览（dry-run）：将删除计划任务 disk-clean-{name} 及本地配置', { name: name })));
      console.log(col(C.gray, '  ' + L('配置: ') + scheduleLib.taskFile(name)));
      console.log(col(C.gray, '  ' + L('确认执行请加 --yes')));
      return 0;
    }
    const r = scheduleLib.remove(name, IS_SEA);
    if (!r.ok) return fail(r.error);
    console.log(col(C.green, '✔ ' + r.note));
    return 0;
  }
  return fail(L('schedule 子命令: add | run | list | remove'));
}

// ---------- 命令: config ----------
async function cmdConfig(o) {
  const sub = o._[0] || 'show';
  const file = o.values.config || o.values.file || configLib.configPath();
  if (sub === 'path') { console.log(file); return 0; }
  if (sub === 'show') {
    const st = configLib.loadWithStatus(file);
    if (st.warning) console.error(col(C.yellow, '⚠ ' + st.warning));
    console.log(col(C.cyan, L('── 配置 (') + file + ') ──'));
    console.log(JSON.stringify(st.config, null, 2));
    return 0;
  }
  if (sub === 'set') {
    // 用法: disk-clean config set <json-path> <value>  （如 thresholds.looseMinBytes 209715200）
    const key = o._[1];
    const value = o._[2];
    if (!key || value === undefined) return fail(L('用法: disk-clean config set <json路径> <值>（如 thresholds.looseMinBytes 209715200）'));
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
    console.log(col(C.green, '✔ ' + L('配置已重置为默认 (') + r.file + ')'));
    return 0;
  }
  return fail(L('config 子命令: show | set <path> <value> | reset | path'));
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
  add(nodeOk ? 'ok' : 'bad', L('Node 运行时'), 'v' + process.versions.node,
    nodeOk ? null : L('升级到 Node 18.15+（fs.statfsSync 与 node:sea 的下限）'));

  // 2) 状态目录可写（扫描/清理/审计都写它）
  let writable = false, why = '';
  try {
    fs.mkdirSync(audit.dskDir(), { recursive: true });
    const probe = path.join(audit.dskDir(), '.doctor-probe');
    fs.writeFileSync(probe, 'x');
    fs.unlinkSync(probe);
    writable = true;
  } catch (e) { why = e.code || e.message; }
  add(writable ? 'ok' : 'bad', L('状态目录可写'), audit.dskDir() + (writable ? '' : '（' + why + '）'),
    writable ? null : L('检查目录权限；扫描/清理/审计都依赖它'));

  // 3) 管理员权限：只有 mftscan / quota / health 需要，常规扫描不需要
  // 探测统一走 lib/win.js（与 serve / MFT 预扫同一实现），避免各处结论不一致。
  const admin = require('../lib/win.js').isAdmin();
  add(admin ? 'ok' : 'warn', L('管理员权限'),
    admin ? L('已提权') : L('未提权（常规扫描不需要，mftscan / quota / health 需要）'),
    admin ? null : L('需要时用管理员身份重开终端；scan / report / clean 不需要'));

  // 4) 最近报告的新鲜度——clean / organize 的候选路径就取自它
  const rep = audit.readJson(audit.reportFile());
  const prov = require('../lib/report.js').describe(rep);
  if (!prov.present) {
    add('warn', L('最近报告'), L('还没有扫描过'), L('先跑一次：disk-clean scan D:\\'));
  } else {
    add(prov.stale ? 'warn' : 'ok', L('最近报告'),
      L('{roots}，生成于 {time}（{age}）', { roots: prov.rootsText, time: prov.generatedLocal || L('未知'), age: prov.ageText }),
      prov.stale ? L('报告已超过 {h} 小时，建议重新扫描：disk-clean scan {root}', { h: prov.staleHours, root: prov.roots[0] || 'D:\\' }) : null);
  }

  // 5) 回收站可访问（清理默认是"移入回收站"而不是删除）
  let binOk = false;
  try { fs.accessSync('C:\\$Recycle.Bin'); binOk = true; } catch (e) { binOk = false; }
  add(binOk ? 'ok' : 'warn', L('回收站可访问'), binOk ? L('可读') : L('不可读'),
    binOk ? null : L('通常需要管理员权限；不加 --yes 的预览不受影响'));

  console.log(col(C.bold, L('disk-clean 环境自检')) + col(C.gray, '  v' + VER));
  console.log('');
  for (const r of rows) {
    const mark = r.level === 'ok' ? col(C.green, '✓') : (r.level === 'bad' ? col(C.red, '✗') : col(C.yellow, '!'));
    console.log('  ' + mark + ' ' + r.name.padEnd(16) + col(C.gray, r.detail));
    if (r.next) console.log('      ' + col(C.yellow, '→ ' + r.next));
  }
  console.log('');
  const bad = rows.filter(function (r) { return r.level === 'bad'; });
  if (bad.length) {
    console.log('  ' + col(C.red, L('{n} 项需要处理', { n: bad.length })) + col(C.gray, L('，修好后再试')));
    return 1;
  }
  // 收尾给一条"从这里开始"的路径——自检的价值有一半在于告诉人下一步做什么
  console.log('  ' + col(C.cyan, L('建议的下一步：')));
  if (!prov.present) {
    console.log(L('    1) disk-clean scan D:\\          扫描并生成报告（可多个盘：scan C:\\ D:\\）'));
    console.log(L('    2) disk-clean report            查看报告与建议'));
    console.log(L('    3) disk-clean clean junk-temp   预览清理（默认 dry-run，加 --yes 才执行）'));
  } else {
    console.log(L('    1) disk-clean report            查看最近报告与建议'));
    console.log(L('    2) disk-clean clean <类型>      预览清理（默认 dry-run）'));
    console.log(L('    3) disk-clean report --history  回看历史归档'));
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
  console.log(col(C.bold, 'disk-clean v' + VER + ' — ' + L('Windows 磁盘清理与分析 CLI')));
  console.log('');
  console.log(L('用法: disk-clean <command> [options]'));
  console.log('');
  console.log(L('命令:'));
  console.log(col(C.bold, L('── 扫描与分析 ──')));
  console.log(L('  scan [roots...]            扫描磁盘/目录，生成报告 (JSON+Markdown)'));
  console.log(L('                              示例: disk-clean scan C:\\ D:\\'));
  console.log(L('      --no-mft               关闭默认的 MFT 概览预扫（单盘符根默认尝试）'));
  console.log(L('      --refresh              忽略 MFT 增量缓存与程序证据缓存，强制全量重读/重采（mftscan/quota/scan 概览）'));
  console.log(L('      --quick                定向快速垃圾扫描: 只遍历按规则锚点枚举的现存垃圾根 (不扫全盘; 仅单根)'));
  console.log(L('  report [file]              读取报告并渲染 (终端 + Markdown)'));
  console.log(L('      --history              列出报告历史（每次扫描自动归档，保留最近 N 份）'));
  console.log(L('      --html                 额外导出一份单文件 HTML（可分享、可存档）'));
  console.log(L('  mftscan <盘符>             实验: NTFS MFT 直读快速扫描 (需管理员, 单机实测约 8x 提速; 未指定默认 D:; --refresh 忽略缓存)'));
  console.log(L('  quota [盘符]               每用户配额分析 (MFT 直读, 需管理员; 未指定默认 C:; --refresh 忽略缓存)'));
  console.log(L('  similar [roots...]         相似图片检测 (感知哈希; 只读, JPEG/PNG; 默认单文件 64MB/40MP 上限;'));
  console.log('                              --threshold 0-7 --min-bytes N --max-files N --max-file-bytes N --max-pixels N --json)');
  console.log(L('  oddities [roots...]        问题文件只读检测: 空文件/不可读文件/失效链接 (--json --max-items N --min-age-days N)'));
  console.log(L('  drives                     列出本地盘符与真实容量 (总/已用/可用/使用率)'));
  console.log(col(C.bold, L('── 清理与回收站 ──')));
  console.log(L('  clean <type> [paths...]    清理: junk-temp|empty-dirs|duplicates|stale-large|old-files|recycle-bin'));
  console.log(L('                              (默认预览, --yes 执行; 前五类移入回收站可恢复，recycle-bin 清空回收站=永久删除; 无报告也可清空回收站)'));
  console.log(L('      --older-than <dur>     只清理早于该年龄的项 (如 24h / 7d / 30d / 1y; 仅 junk-temp/stale-large/old-files)'));
  console.log(L('      --continue             候选超过每批 500 项上限时自动分批续跑 (需配 --yes 才执行; 逐批显示已处理/剩余)'));
  console.log(L('  clean / organize apply --restore-point   执行前先建系统还原点 (失败不中断)'));
  console.log(L('  recycle list               列出可恢复项（仅本工具清理过的）'));
  console.log(L('  recycle restore <key...>   恢复到原路径（默认预览, --yes 执行; 同名自动改名）'));
  console.log(col(C.bold, L('── 整理与去重 ──')));
  console.log(L('  organize plan              生成整理计划 (目录→整理区, 可回滚)'));
  console.log(L('      --include-program      追加程序/游戏目录候选(⚠快捷方式)'));
  console.log(L('  organize apply [file]      执行整理 (默认预览, --yes 执行)'));
  console.log(L('  organize rollback          回滚最后一批整理 (--yes 执行)'));
  console.log(L('  fix-shortcuts <pairs.json> 单独修复指向旧路径的快捷方式 (默认预览, --yes 执行)'));
  console.log(L('  dedup [roots...]           全盘重复文件检测 (排除系统/程序目录; --min 最小字节)'));
  console.log(L('      --hardlink             可选: 重复文件转硬链接省空间 (需 --yes, 可回滚)'));
  console.log(L('  dedup rollback             回滚硬链接合并 (默认预览, --yes 执行)'));
  console.log(col(C.bold, L('── 健康、配置与定时 ──')));
  console.log(L('  health                     磁盘健康检查 (SMART/SSD Wear/温度)'));
  console.log(L('  config                     查看/设置规则配置 (show|set|reset|path)'));
  console.log(L('  schedule                   定时扫描: add|run|list|remove (仅扫描+报告, 不做清理; add/remove 会注册/删除 Windows 计划任务; remove 默认预览, --yes 执行)'));
  console.log(L('  audit                      查看操作审计日志'));
  console.log(col(C.bold, L('── 服务与诊断 ──')));
  console.log(L('  serve --port <p> --token <t> --web <dir>   GUI 引擎 HTTP 服务'));
  console.log(L('                              (仅绑定 127.0.0.1, Bearer 鉴权, 常驻)'));
  console.log(L('  mcp                         MCP Server（stdio，供 AI 客户端调用磁盘工具）'));
  console.log(L('  build-info                  输出构建信息 JSON（版本/commit/是否脏树）'));
  console.log(L('                              (校验下载到的 exe 是否等于已发布构建)'));
  console.log(L('  doctor                      环境自检 + 首次引导（权限/状态目录/报告新旧）'));
  console.log(L('                              (第一次用先跑这个，它会告诉你下一步敲什么)'));
  console.log('');
  console.log(L('通用选项:'));
  console.log(L('  --report <file>  指定报告文件位置'));
  console.log(L('  --exclude a;b    扫描排除路径'));
  console.log(L('  --dry-run        只预览不执行'));
  console.log(L('  --yes / -y       确认执行破坏性操作'));
  console.log(L('  --help / -h      帮助   --version / -v 版本'));
  console.log(L('  --lang en|zh    界面与报告语言（默认 zh；en 为英文）'));
  console.log('');
  console.log(L('退出码:'));
  console.log(L('  0  成功'));
  console.log(L('  1  错误（参数错误或运行失败）'));
  console.log(L('  2  部分完成或结果未知（有项失败/无法核实，见输出）'));
  console.log(L('  3  扫描被取消（部分报告）'));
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
  if (!token) return fail(L('serve 需要 --token <随机口令>（由 GUI 壳生成传入）'));
  console.log(col(C.cyan, L('▶ 启动 GUI 引擎服务: ')) + col(C.bold, '127.0.0.1:' + (port || L('随机端口'))));
  if (web) console.log(col(C.gray, '  ' + L('前端目录: ') + web));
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
  // CLI 界面语言：只认显式 --lang（默认中文，保持既有行为与测试）。
  CLI_LANG = (o.values.lang === 'en') ? 'en' : 'zh';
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
      case 'oddities': return await cmdOddities(o);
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
        return fail(L('未知命令: ') + cmd + (c ? '。' + c : '') + L('（--help 查看用法）'));
      }
    }
  } catch (e) {
    return fail(L('运行时错误: ') + (e && e.stack ? e.stack : String(e)));
  }
}

// 设置 exitCode 让 stdout/stderr 自然 flush 后退出；直接 process.exit 在管道下可能截断输出
main().then(function(code) { process.exitCode = code || 0; });
