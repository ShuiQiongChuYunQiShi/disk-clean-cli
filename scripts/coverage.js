// scripts/coverage.js — 零依赖的覆盖率基线（v0.7.3）
//
// 为什么不用 `node --experimental-test-coverage`：本项目 runner 是自研的，
// test/all.js 用 execFileSync 起**子进程**跑每个套件，主进程内置的覆盖率收不到子进程。
//
// 为什么不用 c8/nyc：本项目宣称「零运行期依赖」，devDependency 也要克制
// （当前只有 esbuild + postject 两个构建必需项）。加一个覆盖率框架不划算。
//
// 做法：用 Node 内置的 NODE_V8_COVERAGE 环境变量（Node 12+ 自带）。
// 它会让**每个** node 进程在退出时把 V8 原始覆盖率写到指定目录 —— 环境变量天然
// 继承给子进程，正好覆盖 execFileSync 的场景。本脚本负责：
//   1) 以 NODE_V8_COVERAGE 指向临时目录，跑 test/all.js
//   2) 把各进程的 V8 range 数据按文件合并（同一文件的多个进程副本取并集）
//   3) 用 V8 的 range 语义把「已执行字节区间」映射回行，算每文件的行覆盖率
//   4) 输出人类可读摘要 + 机器可读的 coverage-summary.json
//
// 用法：
//   node scripts/coverage.js                 # 跑全量测试并出覆盖率（只记录，不判定）
//   node scripts/coverage.js --quiet         # 只输出汇总
//   node scripts/coverage.js --check         # 跑完后断言行覆盖率 >= 76% 且每文件达标
//   node scripts/coverage.js --check --min 75  # 临时覆盖全局阈值（用于验证门禁真的会红）
//   node scripts/coverage.js --check --min-file 99  # 临时覆盖每文件底线（注入验证）
//
// 门槛策略（2026-12-22 版本 L 后重校准）：默认 76%。
//   2026-12-21 修正统计器后实测 69.09%；2026-12-22 纳入 serve 后 73.84%；
//   版本 R（mutating 任务隔离、MCP 进度/取消、回收站/还原点/MFT 聚合测试）后实测 76.70%；
//   版本 L（MFT 增量缓存：usn/mftcache 与合成卷镜像套件）后实测 78.41%，阈值取
//   floor(78.41)-2 = 76。后续版本实测已升至 80%+（套件数以 test/_suites.js 为准，
//   每轮原始数值见 docs/COVERAGE-BASELINE.md），阈值未上调以留环境抖动缓冲。
// 76% 不是"够了"的证明，只是底线：低于它说明大面积未测，必须先解释再提交。
// 全局阈值对单个未测分支近乎无感（2.4pp 余量），所以 --check 同时做
// 每文件底线（默认 25%）和关键模块阈值（KEY_FILES）：一个模块整体裸奔会被拦住，
// 而不是被别处的高覆盖平均掉。阈值都可被命令行覆盖，因此"门禁是否真的会红"
// 可以被注入验证，而不必改源码。
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const repo = path.join(__dirname, '..');
const quiet = process.argv.indexOf('--quiet') >= 0;
const check = process.argv.indexOf('--check') >= 0;
const minIdx = process.argv.indexOf('--min');
const MIN_LINES_PCT = minIdx >= 0 && process.argv[minIdx + 1] ? Number(process.argv[minIdx + 1]) : 76;
const minFileIdx = process.argv.indexOf('--min-file');
const MIN_FILE_PCT = minFileIdx >= 0 && process.argv[minFileIdx + 1] ? Number(process.argv[minFileIdx + 1]) : 25;
// 关键模块：它们的缺陷会直接造成数据损坏或门禁失效，所以底线高于普通文件。
// 数值取 2026-12-22 纳入 serve.js 后的实测覆盖率向下取整再留缓冲；调低需要在本行写明理由。
const KEY_FILES = {
  'lib/organize.js': 55,       // 实测 61.4%（大量失败分支未测）
  'lib/clean.js': 80,          // 实测 84.3%
  'lib/guard.js': 90,          // 实测 98.2%（安全单源，必须保持高覆盖）
  'lib/engine-core.js': 70,    // 实测 75.3%
  'lib/serve.js': 75,          // 实测 82.2%
  'lib/statefile.js': 70,      // 实测 79.0%（锁/CAS/原子写单源）
  'lib/task-runner.js': 70,    // 实测 86.9%（子进程协议/取消/任务表）
  // 版本 L：增量缓存的正确性核心（快照校验/失效判定/脏记录应用）与 USN 解析。
  'lib/mftcache.js': 90,       // 实测 99.6%
  'lib/mftscan.js': 85,        // 实测 93.2%（真实卷错误分支不可在 CI 复现）
  'lib/usn.js': 80,            // 实测 88.8%（PowerShell/C# 真实调用路径只在管理员环境执行）
  // V3：安全与写操作相关、但此前只受 25% 每文件底线保护的模块。
  'lib/mcp/token.js': 90,      // 实测 97.2%（两阶段确认 token）
  'lib/dedup.js': 80,          // 实测 86.4%（硬链接合并/回滚）
  'lib/recyclebin.js': 55,     // 实测 61.6%（真实回收站路径不可在 CI 复现）
  'lib/restore.js': 80,        // 实测 85.0%（还原点）
  'lib/audit.js': 90,          // 实测 98.1%（审计是"动过什么"的证据）
  // v0.16 复盘：v0.12–v0.15 新增的安全/协议模块纳入关键清单（实测 97–99%，阈值 85 留余量）
  'lib/age.js': 85,            // 实测 97.3%（年龄判定 + duration 解析单源）
  'lib/programs.js': 85,       // 实测 99.7%（程序使用证据：注册表/Prefetch/UserAssist）
  'lib/mcp/ledger.js': 85,     // 实测 97.1%（MCP 会话路径账本）
  'lib/mcp/job-store.js': 85,  // 实测 98.8%（MCP 任务持久化）
  'bin/disk-clean.js': 50,     // 实测 58.4%（命令分发壳，大量分支靠集成测试）
  'scripts/approval.js': 55,   // 实测 58.7%
  // v0.22：定向快速垃圾扫描的垃圾根枚举纳入关键清单（实测 100%，阈值 85 留余量）
  'lib/quick-roots.js': 85,    // 实测 100%
  // v0.23：发布/运维脚本按实测补阈值（此前只有 25% 每文件底线，回归无人察觉）
  'scripts/fingerprint.js': 40,  // 实测 47.6%（构建指纹校验，发布链依赖）
  'scripts/release-docs.js': 45, // 实测 52.6%（发布指南新鲜度，fail-closed）
  'scripts/mcp-e2e.js': 25,      // 实测 28.7%（真实 stdio 双阶段端到端；失败路径由 test/e2e-cleanup 覆盖）
};
function fileThreshold(file) {
  return Math.max(MIN_FILE_PCT, KEY_FILES[file] || 0);
}

// 未采集覆盖率的文件白名单：默认失败（fail-closed），只有登记了原因的文件才放行。
// “未采集”不记 0 分是对的，但不能因此从门禁里消失：一个关键模块若因加载路径变化
// 不再被测量，覆盖率会长期绿灯却完全没有数据。登记项一旦被实际采集到，
// 会按“登记过期”失败，避免白名单变成永久借口。
const NOT_MEASURED_ALLOW = {
  // scripts/bench-scan.js 已由 test/bench-scan.js 以 --dataset 子进程运行进入采集（R5），
  // 因测量到非零覆盖已按“登记过期”规则移出白名单。
  'scripts/bump-version.js': '人工发布入口，测试不加载',
  'scripts/check-syntax.js': '由测试/CI 以子进程运行，主进程不 require',
  'scripts/dev.js': '人工研发入口，以子进程方式调用',
  'scripts/capture-demo.js': '人工生成 README 截图，需要真实浏览器，测试不加载',
  // scripts/coverage.js 已由 test/safety-gates.js 直接 require 做算法单测，进入采集
};

// 只统计项目自己的代码。node:internal/* 与 node_modules 一律排除 ——
// 把 Node 标准库算进覆盖率的分母只会得到一个漂亮但无意义的数字。
const INCLUDE_PREFIX = ['lib', 'bin', 'scripts'];

function isProjectFile(url) {
  if (!url || url.indexOf('file://') !== 0) return false;
  let p;
  try { p = decodeURIComponent(url.replace(/^file:\/\//, '')); } catch (e) { return false; }
  // Windows 上是 /D:/path 形态
  p = p.replace(/^\//, '').replace(/\//g, path.sep);
  const rel = path.relative(repo, p);
  if (!rel || rel.startsWith('..')) return false;
  if (rel.indexOf('node_modules') >= 0) return false;
  const top = rel.split(path.sep)[0];
  return INCLUDE_PREFIX.indexOf(top) >= 0;
}

// 把 V8 的 functions[].ranges 归约成「已执行区间」。
//
// V8 的语义是嵌套的：外层（模块包装函数）range count=1 覆盖整份脚本，内层函数/分支
// range count=0 覆盖其中未执行的部分。旧实现把所有 count>0 的区间直接并集——
// 于是模块包装函数那一整段 [0, len] count=1 让**整份文件都算覆盖**，覆盖率系统性虚高。
// 正确做法：把所有 range 按区间套叠扫一遍，每个位置取最内层 range 的 count；
// 只有最内层 count>0 的位置才算已执行。相同跨度取 count 较小者（保守）。
function executedRanges(funcs) {
  const all = [];
  for (const fn of (funcs || [])) {
    for (const r of ((fn && fn.ranges) || [])) {
      if (!r || !(r.endOffset > r.startOffset)) continue;
      all.push({ start: r.startOffset, end: r.endOffset, count: r.count });
    }
  }
  if (!all.length) return [];
  const byPos = new Map();
  for (const r of all) {
    let e = byPos.get(r.start);
    if (!e) { e = { starts: [], ends: [] }; byPos.set(r.start, e); }
    e.starts.push(r);
    e = byPos.get(r.end);
    if (!e) { e = { starts: [], ends: [] }; byPos.set(r.end, e); }
    e.ends.push(r);
  }
  const positions = Array.from(byPos.keys()).sort(function (a, b) { return a - b; });
  let active = [];
  const covered = [];
  for (let i = 0; i < positions.length; i++) {
    const pos = positions[i];
    const ev = byPos.get(pos);
    if (ev.ends.length) active = active.filter(function (r) { return ev.ends.indexOf(r) < 0; });
    for (const r of ev.starts) active.push(r);
    const next = positions[i + 1];
    if (next === undefined || next <= pos || !active.length) continue;
    let inner = active[0];
    for (const r of active) {
      const span = r.end - r.start;
      const innerSpan = inner.end - inner.start;
      // 最内层（跨度最小）优先；同跨度时取 count 较小者，避免把未覆盖判成覆盖
      if (span < innerSpan || (span === innerSpan && r.count < inner.count)) inner = r;
    }
    if (inner.count > 0) {
      if (covered.length && covered[covered.length - 1][1] === pos) covered[covered.length - 1][1] = next;
      else covered.push([pos, next]);
    }
  }
  return covered;
}

// 把「已执行区间」映射到源码行：一行只要有任意字符被执行，就算该行覆盖。
// V8 的 startOffset/endOffset 是 UTF-16 字符单位（JS 字符串下标），不是 UTF-8 字节；
// 旧实现按 Buffer.byteLength 与固定 +1 算行起点，含中文/CRLF 时整份行号错位。
function lineCoverage(src, spans) {
  const lines = src.split('\n').map(function (l) { return l.endsWith('\r') ? l.slice(0, -1) : l; });
  const covered = new Array(lines.length).fill(false);
  const lineStart = [0];
  for (let i = 0; i < src.length; i++) {
    if (src.charCodeAt(i) === 10) lineStart.push(i + 1);
  }
  for (const [s, e] of spans) {
    if (!(e > s)) continue;
    // 二分找到 s 所在行，逐行标记到 e
    let lo = 0, hi = lineStart.length - 1, idx = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lineStart[mid] <= s) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    for (let i = idx; i < lines.length && lineStart[i] < e; i++) covered[i] = true;
  }
  // 只统计「有效行」：跳过空行与纯注释行，否则分母被注释拉低、数字没有指导意义
  let total = 0, hit = 0;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t) continue;
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) continue;
    total++;
    if (covered[i]) hit++;
  }
  return { total: total, hit: hit };
}

// 失败诊断：coverage.js 把 test/all.js 的 stdout/stderr 收进 spawnSync 结果，
// 失败时不打印就会被门禁吞掉，CI 只剩一句"测试未全部通过"，无法知道哪个套件红。
// 只抽取失败块（FAIL / SUMMARY / evaluated 及其后续行），限制行数避免日志爆炸。
function failureTail(out, maxLines) {
  const max = (typeof maxLines === 'number' && maxLines > 0) ? maxLines : 120;
  const lines = String(out || '').split(/\r?\n/);
  const picked = [];
  let capture = false;
  for (const line of lines) {
    if (/^FAIL\b/.test(line) || /^==== SUMMARY/.test(line) || /^evaluated:/.test(line)) capture = true;
    else if (/^PASS\b/.test(line)) capture = false;
    if (capture && line.trim() !== '') picked.push(line);
    if (picked.length >= max) break;
  }
  if (picked.length > 0) {
    if (picked.length >= max) picked.push('…（失败输出过长，已截断到 ' + max + ' 行）');
    return picked.join('\n');
  }
  const nonEmpty = lines.filter(function (l) { return l.trim() !== ''; });
  return nonEmpty.slice(-max).join('\n');
}

function main() {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsk-cov-'));
  const childEnv = Object.assign({}, process.env, { NODE_V8_COVERAGE: outDir });
  // 清掉可能干扰的既有设置
  delete childEnv.NODE_OPTIONS;

  if (!quiet) console.log('▶ 以 NODE_V8_COVERAGE 运行全量测试…');
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join(repo, 'test', 'all.js')], {
    cwd: repo, env: childEnv, encoding: 'utf8', timeout: 15 * 60 * 1000,
    windowsHide: true,
  });
  const elapsed = Date.now() - t0;

  // 从子进程输出里取用例数，让覆盖率与"跑了多少用例"能对上
  const out = String(r.stdout || '') + '\n' + String(r.stderr || '');
  const m = /evaluated:\s*(\d+)\s+blocker:\s*(\d+)/.exec(out);
  const evaluated = m ? Number(m[1]) : null;
  const blockers = m ? Number(m[2]) : null;

  if (r.status !== 0) {
    console.error('✗ 测试未全部通过（exit=' + r.status + '），覆盖率数字不可信，已中止。');
    console.error('  先修测试再统计覆盖率 —— 在红灯状态下报覆盖率会掩盖真正的问题。');
    const tail = failureTail(out, 120);
    if (tail) console.error('--- 测试失败输出 ---\n' + tail);
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    return 1;
  }

  // 合并所有进程的覆盖率：同一文件取已执行区间的并集
  const perFile = new Map();   // absPath -> { spans: [], funcMap: Map<key, hit> }
  const files = fs.readdirSync(outDir).filter(function (f) { return /\.json$/.test(f); });
  for (const f of files) {
    let d;
    try { d = JSON.parse(fs.readFileSync(path.join(outDir, f), 'utf8')); } catch (e) { continue; }
    for (const res of (d.result || [])) {
      if (!isProjectFile(res.url)) continue;
      const p = decodeURIComponent(res.url.replace(/^file:\/\//, ''))
        .replace(/^\//, '').replace(/\//g, path.sep);
      if (!perFile.has(p)) perFile.set(p, { spans: [], funcMap: new Map() });
      const entry = perFile.get(p);
      for (const s of executedRanges(res.functions)) entry.spans.push(s);
      // 函数覆盖率：每个函数取其根 range（ranges[0]）。同一函数会在多个进程的覆盖率里
      // 重复出现，按 start:end 去重，任一进程执行过即算覆盖。
      for (const fn of (res.functions || [])) {
        const root = fn && fn.ranges && fn.ranges[0];
        if (!root) continue;
        const k = root.startOffset + ':' + root.endOffset;
        entry.funcMap.set(k, entry.funcMap.get(k) === true || root.count > 0);
      }
    }
  }

  // 算每文件行覆盖率与函数覆盖率
  const rows = [];
  let totalLines = 0, totalHit = 0, totalFuncs = 0, hitFuncs = 0;
  for (const [p, v] of perFile) {
    let src;
    try { src = fs.readFileSync(p, 'utf8'); } catch (e) { continue; }
    const c = lineCoverage(src, v.spans);
    if (c.total === 0) continue;
    const fTotal = v.funcMap.size;
    const fHit = Array.from(v.funcMap.values()).filter(Boolean).length;
    totalLines += c.total; totalHit += c.hit;
    totalFuncs += fTotal; hitFuncs += fHit;
    rows.push({ file: path.relative(repo, p).replace(/\\/g, '/'), total: c.total, hit: c.hit, pct: c.hit / c.total * 100,
      funcs: { total: fTotal, hit: fHit, pct: fTotal ? Number((fHit / fTotal * 100).toFixed(2)) : 0 } });
  }
  rows.sort(function (a, b) { return a.pct - b.pct; });

  const pct = totalLines ? (totalHit / totalLines * 100) : 0;
  const funcPct = totalFuncs ? (hitFuncs / totalFuncs * 100) : 0;

  // ---- 覆盖缺口披露 ----
  // 被 proc.kill() 强制终止的子进程写不出覆盖率：Windows 上 Node 的 SIGTERM 实际走
  // TerminateProcess（实测：优雅首选 SIGTERM 与默认 kill 都是 0 个文件），进程没有机会
  // 在退出前 flush。lib/serve.js 正是这样一个文件 —— 它只在 serve 子进程里被 require，
  // 而那个进程由测试 kill 掉。
  //
  // 这里不假装统计不到的文件"未覆盖"（那会把 83% 拉成假的更低值），也不假装"覆盖了"。
  // 做法：把「仓库里存在、但本次完全没有覆盖率数据」的项目文件单独列出，
  // 明确标注为"未采集"并从分母剔除，与棱镜框架的 unavailable→不记 0 分 同理。
  const seen = new Set(rows.map(function (r) { return r.file; }));
  const untracked = [];
  (function walkDir(rel) {
    const abs = path.join(repo, rel);
    let ents;
    try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const childRel = rel + '/' + e.name;
      if (e.isDirectory()) { walkDir(childRel); continue; }
      if (!/\.js$/.test(e.name)) continue;
      if (seen.has(childRel)) continue;
      let lines = 0;
      try {
        lines = fs.readFileSync(path.join(repo, childRel), 'utf8')
          .split(/\r?\n/)
          .filter(function (l) { const t = l.trim(); return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); })
          .length;
      } catch (e2) { /* ignore */ }
      untracked.push({ file: childRel, total: lines });
    }
  })('lib');
  // bin/scripts 也递归：只扫顶层时，未来 scripts/<subdir>/*.js 若完全未被 require，
  // 既不在分母、也不会触发 NOT_MEASURED_ALLOW 门禁（等于从门禁里消失）。
  (function () {
    for (const dir of ['bin', 'scripts']) {
      const abs = path.join(repo, dir);
      let ents;
      try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch (e) { continue; }
      for (const e of ents) {
        if (e.isDirectory()) {
          if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
          (function walkDir(rel) {
            let list;
            try { list = fs.readdirSync(path.join(repo, rel), { withFileTypes: true }); } catch (e2) { return; }
            for (const x of list) {
              const childRel = rel + '/' + x.name;
              if (x.isDirectory()) { if (x.name !== 'node_modules' && !x.name.startsWith('.')) walkDir(childRel); continue; }
              if (!/\.js$/.test(x.name) || seen.has(childRel)) continue;
              let lines = 0;
              try {
                lines = fs.readFileSync(path.join(repo, childRel), 'utf8')
                  .split(/\r?\n/)
                  .filter(function (l) { const t = l.trim(); return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); })
                  .length;
              } catch (e3) { /* ignore */ }
              untracked.push({ file: childRel, total: lines });
            }
          })(dir + '/' + e.name);
          continue;
        }
        if (!e.isFile() || !/\.js$/.test(e.name)) continue;
        const rel = dir + '/' + e.name;
        if (seen.has(rel)) continue;
        let lines = 0;
        try {
          lines = fs.readFileSync(path.join(repo, rel), 'utf8')
            .split(/\r?\n/)
            .filter(function (l) { const t = l.trim(); return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); })
            .length;
        } catch (e2) { /* ignore */ }
        untracked.push({ file: rel, total: lines });
      }
    }
  })();
  untracked.sort(function (a, b) { return a.file < b.file ? -1 : 1; });

  // 机器可读汇总。
  // 输出到 coverage/coverage-summary.json 并采用 **istanbul-summary 兼容形状**，
  // 这样棱镜（wharf prism prepare）的覆盖率采集器能直接读到 —— 它只认
  // `coverage/coverage-summary.json` 且按 `total.lines.pct` 取值。
  // 我们额外保留了 files/notMeasured/tests 等自有字段；对 istanbul 消费者而言多出的键无害。
  const covDir = path.join(repo, 'coverage');
  try { fs.mkdirSync(covDir, { recursive: true }); } catch (e) { /* ignore */ }
  const baseline = path.join(covDir, 'coverage-summary.json');
  const emptyMetric = { total: 0, covered: 0, skipped: 0, pct: 0 };
  const linesMetric = { total: totalLines, covered: totalHit, skipped: 0, pct: Number(pct.toFixed(2)) };
  // 函数覆盖率：V8 的 functions[].ranges[0].count > 0 的比例（与行覆盖率同一次运行）。
  const funcMetric = { total: totalFuncs, covered: hitFuncs, skipped: 0, pct: Number(funcPct.toFixed(2)) };
  const summary = {
    // ---- istanbul 兼容段（棱镜/CI 消费者读这里）----
    total: {
      lines: linesMetric,
      statements: Object.assign({}, linesMetric),
      branches: Object.assign({}, emptyMetric, { note: '未统计分支覆盖率：V8 range 无法直接映射到分支' }),
      functions: funcMetric,
    },
    // ---- 本工具自有段 ----
    generatedAt: new Date().toISOString(),
    tool: 'scripts/coverage.js (NODE_V8_COVERAGE)',
    note: '行覆盖率的近似值：按 V8 range 映射到行，跳过空行与纯注释行。只统计 lib/ bin/ scripts/。',
    tests: { evaluated: evaluated, blockers: blockers, elapsedMs: elapsed },
    lines: { total: totalLines, covered: totalHit, pct: Number(pct.toFixed(2)) },
    functions: funcMetric,
    files: rows.slice().sort(function (a, b) { return a.file < b.file ? -1 : 1 }),
    // 仓库里存在、但本次没有覆盖率数据的文件（多为被 kill 掉的长驻子进程）。
    // 不记入分母、不记 0 分 —— 让「没测量」与「测量了但没覆盖」可以区分。
    notMeasured: untracked,
  };
  fs.writeFileSync(baseline, JSON.stringify(summary, null, 2), 'utf8');

  try {
    if (check) {
      let failed = false;
      if (!(pct >= MIN_LINES_PCT)) {
        console.error('FAIL coverage: ' + pct.toFixed(2) + '% < threshold ' + MIN_LINES_PCT + '% (lines)');
        failed = true;
      }
      const lowFiles = rows.filter(function (r) { return r.pct < fileThreshold(r.file); });
      if (lowFiles.length) {
        failed = true;
        console.error('FAIL coverage: ' + lowFiles.length + ' file(s) below their line threshold:');
        for (const r of lowFiles) {
          console.error('  ' + r.pct.toFixed(1) + '% < ' + fileThreshold(r.file) + '%  ' +
            r.hit + '/' + r.total + '  ' + r.file + (KEY_FILES[r.file] ? '  (key module)' : ''));
        }
      }
      // 未采集 ≠ 未覆盖：不记 0 分，但也不能从门禁里消失（见 NOT_MEASURED_ALLOW）。
      const notMeasured = untracked.map(function (u) { return u.file; });
      const keyMissing = notMeasured.filter(function (f) { return KEY_FILES[f]; });
      if (keyMissing.length) {
        failed = true;
        console.error('FAIL coverage: key module(s) have no coverage data at all: ' + keyMissing.join(', '));
      }
      const unregistered = notMeasured.filter(function (f) { return !NOT_MEASURED_ALLOW[f]; });
      if (unregistered.length) {
        failed = true;
        console.error('FAIL coverage: file(s) not measured and not registered in NOT_MEASURED_ALLOW: ' + unregistered.join(', '));
      }
      const measuredSet = new Set(rows.map(function (r) { return r.file; }));
      const staleAllow = Object.keys(NOT_MEASURED_ALLOW).filter(function (f) { return measuredSet.has(f); });
      if (staleAllow.length) {
        failed = true;
        console.error('FAIL coverage: NOT_MEASURED_ALLOW entry is stale (file is measured now): ' + staleAllow.join(', '));
      }
      if (failed) return 1;
      console.log('PASS coverage: ' + pct.toFixed(2) + '% >= threshold ' + MIN_LINES_PCT +
        '% (lines); functions ' + funcPct.toFixed(2) + '% (' + hitFuncs + '/' + totalFuncs +
        '); every measured file >= ' + MIN_FILE_PCT + '% (key modules >= their own threshold)');
    }

    if (!quiet) {
    console.log('');
    console.log('── 覆盖率（行）──');
    console.log('  总行数 ' + totalLines + '，已覆盖 ' + totalHit + '，合计 ' + pct.toFixed(1) + '%');
    console.log('  用例 ' + (evaluated === null ? '?' : evaluated) + '（失败 ' + (blockers === null ? '?' : blockers) + '），耗时 ' + (elapsed / 1000).toFixed(1) + 's');
    console.log('');
    console.log('  最低的 10 个文件：');
    for (const row of rows.slice(0, 10)) {
      console.log('    ' + row.pct.toFixed(1).padStart(5) + '%  ' + String(row.hit).padStart(4) + '/' + String(row.total).padEnd(4) + '  ' + row.file);
    }
    console.log('');
    console.log('  基线已写入 coverage-summary.json' + (check ? '（--check：阈值 ' + MIN_LINES_PCT + '%）' : '（本次未启用 --check，不做判定）'));
    if (untracked.length > 0) {
      console.log('');
      console.log('  ⚠ 以下 ' + untracked.length + ' 个文件本次**没有覆盖率数据**（不计入分母，不记 0 分）：');
      for (const u of untracked.slice(0, 8)) {
        console.log('      ' + u.file + '（' + u.total + ' 行）');
      }
      if (untracked.length > 8) console.log('      …共 ' + untracked.length + ' 个，见 coverage-summary.json 的 notMeasured');
      console.log('    原因：这些文件只被长驻子进程 require，而测试用 proc.kill() 结束它们。');
      console.log('    Windows 上 Node 的 SIGTERM 实际走 TerminateProcess，进程来不及 flush 覆盖率。');
      console.log('    这不是"未覆盖"，是"未采集"——两者不应混为一谈。');
    }
  }
    return 0;
  } finally {
    // 门禁失败时也要清理临时覆盖率目录（此前 `if (failed) return 1` 在清理之前）。
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
}

if (require.main === module) process.exit(main());

module.exports = { executedRanges, lineCoverage, fileThreshold, failureTail, KEY_FILES, MIN_LINES_PCT, MIN_FILE_PCT, NOT_MEASURED_ALLOW };
